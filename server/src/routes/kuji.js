import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { withTx } from '../db.js';
import { bad, conflict, notFound } from '../errors.js';
import { prizeList, parsePrizes, tiersFrom } from '../lib/kuji-prizes.js';

// KUJI: after the GOM draws the paid pulls, she records what each pull won. A pull is a claim of the kuji item (one claim each, in the order people claimed);
// recording a result names the prize on that claim (its label), so it shows to the joiner and ships like any claim. One pull can also take the Last One prize.
export function kujiRoutes(app, { pool }) {
  const admin = [requireAdmin];

  app.get('/api/admin/kuji', admin, wrap(async (req, res) => {
    const [items] = await pool.query(`SELECT i.id, i.title, i.price, i.kuji_tiers AS tiers, i.kuji_prizes AS prizes, i.kuji_last_one AS lastOne, i.order_id AS orderId, go.title AS orderTitle, i.cancelled_at AS cancelledAt
        FROM items i JOIN group_orders go ON go.id = i.order_id WHERE i.is_kuji = 1 AND go.archived_at IS NULL AND go.cancelled_at IS NULL ORDER BY go.id DESC, i.id`);
    res.json({ items: items.map((i) => ({ id: i.id, title: i.title, price: Number(i.price), tiers: (i.tiers || '').split(',').map((t) => t.trim()).filter(Boolean), prizes: parsePrizes(i.prizes), lastOne: i.lastOne || '', orderId: i.orderId, orderTitle: i.orderTitle, cancelled: !!i.cancelledAt })) });
  }));
  app.get('/api/admin/kuji/count', admin, wrap(async (req, res) => {          // pulls waiting for a result
    const [[n]] = await pool.query("SELECT COUNT(*) AS n FROM claims c JOIN items i ON i.id = c.item_id WHERE i.is_kuji = 1 AND i.cancelled_at IS NULL AND c.status = 'confirmed' AND c.prize_tier IS NULL AND c.prize_name IS NULL AND c.prize_last_one = 0");
    res.json({ waiting: n.n });
  }));
  app.get('/api/admin/kuji/:id/pulls', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const [[it]] = await pool.query('SELECT id FROM items WHERE id = ? AND is_kuji = 1', [id]); if (!it) throw notFound('No such kuji item');
    const [rows] = await pool.query("SELECT c.id AS claimId, c.status, j.instagram_handle AS handle, c.prize_tier AS tier, c.prize_name AS name, c.prize_last_one AS lastOne FROM claims c JOIN joiners j ON j.id = c.joiner_id WHERE c.item_id = ? AND c.status <> 'cancelled' ORDER BY c.id", [id]);
    res.json({ pulls: rows.map((r, i) => ({ ...r, pull: i + 1, lastOne: !!r.lastOne })) });
  }));


  // The prize list: replaces it; any new tier is added to the tier suggestions.
  app.put('/api/admin/kuji/:id/prizes', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ prizes: prizeList }).parse(req.body);
    await withTx(pool, async (conn) => {
      const [[it]] = await conn.query('SELECT id, kuji_tiers AS tiers FROM items WHERE id = ? AND is_kuji = 1 FOR UPDATE', [id]); if (!it) throw notFound('No such kuji item');
      const tiers = tiersFrom((it.tiers || '').split(',').map((t) => t.trim()).filter(Boolean), b.prizes);
      await conn.query('UPDATE items SET kuji_prizes = ?, kuji_tiers = ? WHERE id = ?', [b.prizes.length ? JSON.stringify(b.prizes) : null, tiers || null, id]);
      await audit(conn, req.account.id, 'kuji.prizes', 'item', id, { prizes: b.prizes.length });
    });
    res.json({ ok: true });
  }));

  // EXTRAS: prizes from extra pulls, each put up as an ordinary item (with a stock limit). Putting up a prize that is already listed adds to its stock.
  const extraTitle = (k, x) => `${k.title} — ${x.tier ? `${x.tier}: ` : ''}${x.name}`.slice(0, 160);
  app.post('/api/admin/kuji/:id/extras', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ rows: z.array(z.object({ tier: z.string().trim().max(30).optional(), name: z.string().trim().min(1).max(120), qty: z.number().int().min(1).max(999), price: z.number().positive().max(99999) })).min(1).max(100) }).parse(req.body);
    const out = await withTx(pool, async (conn) => {
      const [[k]] = await conn.query('SELECT i.id, i.title, i.order_id AS orderId, go.cancelled_at AS gc, go.archived_at AS ga FROM items i JOIN group_orders go ON go.id = i.order_id WHERE i.id = ? AND i.is_kuji = 1 FOR UPDATE', [id]);
      if (!k) throw notFound('No such kuji item');
      if (k.gc || k.ga) throw conflict('That group order is cancelled or archived, so prizes can\'t be added to it.', 'bad_target');
      let made = 0, added = 0;
      for (const x of b.rows) {
        const title = extraTitle(k, x);
        const [[ex]] = await conn.query('SELECT id, purchase_limit AS lim FROM items WHERE kuji_parent = ? AND title = ? AND cancelled_at IS NULL LIMIT 1 FOR UPDATE', [id, title]);
        if (ex) { await conn.query('UPDATE items SET purchase_limit = ? WHERE id = ?', [Math.min(9999, Number(ex.lim || 0) + x.qty), ex.id]); added += 1; continue; }
        const [[mx]] = await conn.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM items WHERE order_id = ?', [k.orderId]);
        const [r] = await conn.query("INSERT INTO items (order_id, item_type, title, price, size_bucket, purchase_limit, limit_scope, sort_order, kuji_parent) VALUES (?, 'normal', ?, ?, 'M', ?, 'item', ?, ?)", [k.orderId, title, x.price, x.qty, mx.n, id]);
        await audit(conn, req.account.id, 'item.create', 'item', r.insertId); made += 1;
      }
      await audit(conn, req.account.id, 'kuji.extras', 'item', id, { made, added });
      return { made, added };
    });
    res.status(201).json({ ok: true, ...out });
  }));

  // STOCK of the extras: only what's left unclaimed — pulls people paid for are already assigned. Each extra is a fixed amount that counts down as people claim.
  app.get('/api/admin/kuji/:id/stock', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const [[k]] = await pool.query('SELECT id, title FROM items WHERE id = ? AND is_kuji = 1', [id]); if (!k) throw notFound('No such kuji item');
    const [rows] = await pool.query(`SELECT i.id, i.title, i.price, i.purchase_limit AS total, i.hidden_from_public AS hidden,
        (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id AND c.status <> 'cancelled') AS claimed FROM items i WHERE i.kuji_parent = ? AND i.cancelled_at IS NULL ORDER BY i.id`, [id]);
    const prefix = `${k.title} — `;
    res.json({ extras: rows.map((r) => ({ itemId: r.id, prize: r.title.startsWith(prefix) ? r.title.slice(prefix.length) : r.title, price: Number(r.price), total: Number(r.total || 0), claimed: Number(r.claimed), left: Math.max(0, Number(r.total || 0) - Number(r.claimed)), hidden: !!r.hidden })) });
  }));

  // Save results for a list of pulls. A pull with no tier, no name and no Last One is cleared (back to just the item's name). Only one pull can hold the Last One prize.
  app.post('/api/admin/kuji/:id/results', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ results: z.array(z.object({ claimId: z.number().int().positive(), tier: z.string().trim().max(30).optional(), name: z.string().trim().max(160).optional(), lastOne: z.boolean().optional() })).min(1).max(500) }).parse(req.body);
    const out = await withTx(pool, async (conn) => {
      const [[it]] = await conn.query('SELECT id, title, kuji_last_one AS lastOne FROM items WHERE id = ? AND is_kuji = 1 FOR UPDATE', [id]);
      if (!it) throw notFound('No such kuji item');
      if (b.results.filter((r) => r.lastOne).length > 1) throw bad('Only one pull can win the Last One prize.');
      const [claims] = await conn.query("SELECT id, prize_last_one AS lastOne FROM claims WHERE item_id = ? AND status <> 'cancelled' FOR UPDATE", [id]);
      const known = new Map(claims.map((c) => [c.id, c]));
      if (b.results.some((r) => !known.has(r.claimId))) throw bad('One of those pulls isn\'t on this kuji (or was cancelled).', 'not_in_item');
      const wantsLast = b.results.find((r) => r.lastOne);
      if (wantsLast) {                                                         // moving the Last One prize: the previous holder (if not in this save) loses it
        const holder = claims.find((c) => c.lastOne && c.id !== wantsLast.claimId);
        if (holder && !b.results.some((r) => r.claimId === holder.id)) await relabel(conn, it, holder.id, { tier: undefined, name: undefined, lastOne: false }, true);
      }
      let n = 0;
      for (const r of b.results) { await relabel(conn, it, r.claimId, r); n += 1; }
      await audit(conn, req.account.id, 'kuji.results', 'item', id, { pulls: n });
      return n;
    });
    res.json({ ok: true, saved: out });
  }));

  async function relabel(conn, it, claimId, r, keepPrize = false) {
    let tier = r.tier || null, name = r.name || null, last = r.lastOne ? 1 : 0;
    if (keepPrize) {                                                           // only drop the Last One part, keep whatever ordinary prize it has
      const [[c]] = await conn.query('SELECT prize_tier AS t, prize_name AS n FROM claims WHERE id = ?', [claimId]); tier = c.t; name = c.n;
    }
    const bits = [];
    if (tier || name) bits.push(`${tier ? `${tier}: ` : ''}${name || ''}`.trim());
    if (last) bits.push(`Last One${it.lastOne ? `: ${it.lastOne}` : ''}`);
    const label = bits.length ? `${it.title} — ${bits.join(' + ')}`.slice(0, 255) : it.title;
    await conn.query('UPDATE claims SET prize_tier = ?, prize_name = ?, prize_last_one = ?, label = ? WHERE id = ?', [tier, name, last, label, claimId]);
  }
}
