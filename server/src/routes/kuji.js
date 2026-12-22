import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { withTx } from '../db.js';
import { bad, conflict, notFound } from '../errors.js';

// KUJI: after the GOM draws the paid pulls, she records what each pull won. A pull is a claim of the kuji item (one claim each, in the order people claimed);
// recording a result names the prize on that claim (its label), so it shows to the joiner and ships like any claim. One pull can also take the Last One prize.
export function kujiRoutes(app, { pool }) {
  const admin = [requireAdmin];

  app.get('/api/admin/kuji', admin, wrap(async (req, res) => {
    const [items] = await pool.query(`SELECT i.id, i.title, i.price, i.kuji_tiers AS tiers, i.kuji_last_one AS lastOne, i.order_id AS orderId, go.title AS orderTitle, i.cancelled_at AS cancelledAt
        FROM items i JOIN group_orders go ON go.id = i.order_id WHERE i.is_kuji = 1 AND go.archived_at IS NULL AND go.cancelled_at IS NULL ORDER BY go.id DESC, i.id`);
    res.json({ items: items.map((i) => ({ id: i.id, title: i.title, price: Number(i.price), tiers: (i.tiers || '').split(',').map((t) => t.trim()).filter(Boolean), lastOne: i.lastOne || '', orderId: i.orderId, orderTitle: i.orderTitle, cancelled: !!i.cancelledAt })) });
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
