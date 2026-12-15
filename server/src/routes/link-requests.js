import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { wrap } from '../lib/http.js';
import { requireLogin, requireAdmin, audit } from '../auth.js';
import { withTx } from '../db.js';
import { bad, conflict, notFound } from '../errors.js';
import { normalizeHandle, isValidHandle } from '../lib/handles.js';
import { ensureDevice, grantProof } from '../lib/device.js';
import { closedReason } from '../lib/closing.js';
import { parseLinkLines, productKeyOf, variantOf } from '../lib/link-lines.js';
import { readProduct, getImage } from '../lib/link-meta.js';
import { processImage, saveFiles, removeFiles } from '../lib/images.js';
import { lockJoiner } from '../lib/ledger.js';
import { placeItemLine, lockLineItems } from '../lib/claim-create.js';
import { secureClaims } from './claims.js';
import { HttpError } from '../errors.js';

const MAX_OPEN = 100;                                                                   // most waiting requests one person can have on one order
const money = z.number().min(0.01).max(100000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');
const SELECT = `r.id, r.order_id AS orderId, go.title AS orderTitle, r.url, r.host, r.qty, r.note, r.title, r.variant, r.price_usd AS priceUsd, r.currency, r.read_state AS readState, r.product_key AS productKey, r.variant_id AS variantId, r.variants, (r.image_url IS NOT NULL) AS hasImage,
  r.status, r.item_id AS itemId, r.decision_note AS decisionNote, r.requested_at AS requestedAt, r.decided_at AS decidedAt, j.instagram_handle AS handle, j.is_blocked AS blocked`;
const out = (r) => ({ ...r, hasImage: !!r.hasImage, priceUsd: r.priceUsd === null || r.priceUsd === undefined ? null : Number(r.priceUsd), ...(r.blocked !== undefined ? { blocked: !!r.blocked } : {}) });

// "Request items by link": on an order that allows it, a joiner pastes product links; the site reads each page; the GOM checks the list, sets the £ price and approves.
// Approving adds the item to the order (once per link — the next person who asks for the same link joins that item) and places the joiner's claim.
export function linkRequestRoutes(app, { pool, cfg }) {
  const limiter = rateLimit({ windowMs: 600_000, limit: Math.max(10, Math.floor((cfg.rateLimits?.claimsPer10MinPerIp || 30) / 3)), standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests from here — please wait a few minutes.' } });
  const read = (url) => (app.locals.readProduct || readProduct)(url);               // replaced in tests: they never touch the internet

  // The product's picture is copied onto OUR server (the site only ever shows its own pictures): fetched from the shop's address, decoded for real, shrunk and re-saved like any upload.
  // It never stops an approval — if the picture can't be had, the item is simply made without one.
  const fetchImage = (url) => (app.locals.fetchImage || getImage)(url);
  async function attachImage(itemId, imageUrl) {
    if (!imageUrl) return 'none';
    const [[it]] = await pool.query('SELECT image_id FROM items WHERE id = ?', [itemId]);
    if (!it || it.image_id) return 'kept';
    let filename = null;
    try {
      const proc = await processImage(await fetchImage(imageUrl));
      filename = await saveFiles(cfg.uploadsDir, proc);
      const ok = await withTx(pool, async (conn) => {
        const [[t]] = await conn.query('SELECT image_id FROM items WHERE id = ? FOR UPDATE', [itemId]);
        if (!t || t.image_id) return false;
        const [ins] = await conn.query('INSERT INTO images (filename, mime, width, height, bytes) VALUES (?,?,?,?,?)', [filename, 'image/webp', proc.width, proc.height, proc.full.length]);
        await conn.query('UPDATE items SET image_id = ? WHERE id = ?', [ins.insertId, itemId]);
        return true;
      });
      if (!ok) await removeFiles(cfg.uploadsDir, filename);
      return ok ? 'added' : 'kept';
    } catch { if (filename) await removeFiles(cfg.uploadsDir, filename); return 'failed'; }
  }

  // read several pages at once (a few at a time, within a time budget); a page that isn't read in time is left blank for the GOM to fill in
  async function readAll(urls) {
    const results = new Map(), queue = [...new Set(urls)], deadline = Date.now() + 20_000;
    await Promise.all(Array.from({ length: Math.min(5, queue.length) }, async () => {
      while (queue.length) {
        const u = queue.shift();
        results.set(u, Date.now() > deadline ? { title: null, variant: null, price: null, currency: null, state: 'failed', error: 'Not read in time' } : await read(u));
      }
    }));
    return results;
  }
  const cols = (m) => [m.title || null, m.variant || null, m.price ?? null, m.currency || null, m.state || 'failed', m.variantId || null, m.variants?.length ? JSON.stringify(m.variants) : null, m.image || null];

  // ── the joiner ──
  app.post('/api/link-requests', limiter, wrap(async (req, res) => {
    const b = z.object({ handle: z.string().min(1).max(40), orderId: z.number().int().positive(), text: z.string().max(20000) }).parse(req.body);
    const handle = normalizeHandle(b.handle);
    if (!isValidHandle(handle)) throw bad('Instagram handles use letters, numbers, full stops and underscores (up to 30 characters).');
    const lines = parseLinkLines(b.text);
    const [[o]] = await pool.query('SELECT id, title, status, close_date, is_private, cancelled_at, archived_at, accepts_links FROM group_orders WHERE id = ?', [b.orderId]);
    if (!o || o.is_private || o.cancelled_at || o.archived_at || !o.accepts_links) throw notFound("That group order isn't taking requests by link");
    if (closedReason({ orderStatus: o.status, orderCloseDate: o.close_date })) throw bad('That order has closed', 'order_closed');
    const deviceToken = ensureDevice(req, res, cfg);
    const metas = await readAll(lines.map((l) => l.url));
    const result = await withTx(pool, async (conn) => {
      const [[blocked]] = await conn.query('SELECT is_blocked FROM joiners WHERE instagram_handle = ?', [handle]);
      if (blocked?.is_blocked) throw new HttpError(403, "This handle can't place orders right now. Please message the GOM.", 'handle_blocked');
      const [ins] = await conn.query('INSERT IGNORE INTO joiners (instagram_handle) VALUES (?)', [handle]);
      const [[row]] = await conn.query('SELECT id FROM joiners WHERE instagram_handle = ?', [handle]);
      if (ins.affectedRows === 1) await grantProof(conn, cfg, deviceToken, row.id);
      await lockJoiner(conn, row.id);
      const [mine] = await conn.query("SELECT url, COALESCE(note, '') AS note FROM item_link_requests WHERE joiner_id = ? AND order_id = ? AND status = 'pending'", [row.id, o.id]);
      const have = new Set(mine.map((m) => `${m.url}\n${m.note.toLowerCase()}`));
      const fresh = lines.filter((l) => !have.has(`${l.url}\n${(l.note || '').toLowerCase()}`));
      if (mine.length + fresh.length > MAX_OPEN) throw bad(`You can have up to ${MAX_OPEN} requests waiting on one order — wait for some to be approved first.`, 'too_many_open');
      const made = [];
      for (const l of fresh) {
        const m = metas.get(l.url) || { state: 'failed' };
        const [r] = await conn.query('INSERT INTO item_link_requests (order_id, joiner_id, url, host, qty, note, product_key, title, variant, price_usd, currency, read_state, variant_id, variants, image_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [o.id, row.id, l.url, l.host, l.qty, l.note, productKeyOf(l.url), ...cols(m)]);
        made.push({ id: r.insertId, url: l.url, host: l.host, qty: l.qty, note: l.note, title: m.title || null, variant: m.variant || null, readState: m.state || 'failed' });
      }
      return { made, skipped: lines.length - fresh.length };
    });
    res.status(201).json({ ok: true, handle, requests: result.made, alreadyRequested: result.skipped });
  }));

  // what the signed-in person has asked for on an order, and what became of it
  app.get('/api/my/link-requests', requireLogin, wrap(async (req, res) => {
    const orderId = Number(req.query.order) || null;
    const [rows] = await pool.query(`SELECT ${SELECT} FROM item_link_requests r JOIN joiners j ON j.id = r.joiner_id JOIN group_orders go ON go.id = r.order_id
      WHERE j.account_id = ? AND j.account_deleted_at IS NULL ${orderId ? 'AND r.order_id = ?' : ''} AND (r.status = 'pending' OR r.decided_at > NOW() - INTERVAL 30 DAY) AND r.status <> 'withdrawn' ORDER BY r.id DESC LIMIT 200`, orderId ? [req.account.id, orderId] : [req.account.id]);
    res.json({ requests: rows.map(out).map(({ blocked, priceUsd, currency, itemId, productKey, variantId, variants, hasImage, ...r }) => r) });          // a joiner never sees the page's price: the £ price is the GOM's
  }));
  app.delete('/api/my/link-requests/:id', requireLogin, wrap(async (req, res) => {
    const [r] = await pool.query("UPDATE item_link_requests r JOIN joiners j ON j.id = r.joiner_id SET r.status = 'withdrawn', r.decided_at = NOW(3) WHERE r.id = ? AND j.account_id = ? AND r.status = 'pending'", [Number(req.params.id), req.account.id]);
    if (!r.affectedRows) throw notFound('No such waiting request');
    res.json({ ok: true });
  }));

  // ── the GOM ──
  app.get('/api/admin/link-requests', requireAdmin, wrap(async (req, res) => {
    const decided = req.query.status === 'decided';
    const [rows] = await pool.query(`SELECT ${SELECT} FROM item_link_requests r JOIN joiners j ON j.id = r.joiner_id JOIN group_orders go ON go.id = r.order_id
      WHERE ${decided ? "r.status IN ('approved','declined')" : "r.status = 'pending'"} ORDER BY ${decided ? 'r.decided_at DESC, r.id DESC LIMIT 30' : 'go.id, r.id'}`);
    // items of that order already made from the same product (each variant is its own item, remembered by its link): approving joins one instead of adding another
    const made = rows.length ? (await pool.query("SELECT id, order_id, title, price, source_url FROM items WHERE source_url IS NOT NULL AND cancelled_at IS NULL AND order_id IN (?)", [[...new Set(rows.map((r) => r.orderId))]]))[0] : [];
    res.json({ requests: rows.map((r) => {
      let variants = []; try { variants = r.variants ? JSON.parse(r.variants) : []; } catch { /* unreadable: no list */ }
      const productItems = made.filter((i) => i.order_id === r.orderId && productKeyOf(i.source_url) === (r.productKey || productKeyOf(r.url))).map((i) => ({ id: i.id, title: i.title, price: Number(i.price), variantId: variantOf(i.source_url) }));
      return { ...out(r), variants, productItems, existing: productItems.find((i) => ((r.variantId || variantOf(r.url)) ? i.variantId === (r.variantId || variantOf(r.url)) : !i.variantId)) || null, variantId: r.variantId || variantOf(r.url) };
    }) });
  }));

  // fix what was read (or fill it in, when the page couldn't be read)
  app.patch('/api/admin/link-requests/:id', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ title: z.string().trim().max(255).optional(), variant: z.string().trim().max(255).nullable().optional(), priceUsd: money.nullable().optional(), qty: z.number().int().min(1).max(20).optional() }).parse(req.body);
    const set = [], vals = [], add = (c, v) => { set.push(`${c} = ?`); vals.push(v); };
    if (b.title !== undefined) add('title', b.title || null);
    if (b.variant !== undefined) add('variant', b.variant || null);
    if (b.priceUsd !== undefined) add('price_usd', b.priceUsd);
    if (b.qty !== undefined) add('qty', b.qty);
    if (!set.length) return res.json({ ok: true });
    const [r] = await pool.query(`UPDATE item_link_requests SET ${set.join(', ')} WHERE id = ? AND status = 'pending'`, [...vals, Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such waiting request');
    res.json({ ok: true });
  }));
  app.post('/api/admin/link-requests/:id/reread', requireAdmin, wrap(async (req, res) => {
    const [[r]] = await pool.query("SELECT id, url FROM item_link_requests WHERE id = ? AND status = 'pending'", [Number(req.params.id)]);
    if (!r) throw notFound('No such waiting request');
    const m = await read(r.url);
    await pool.query('UPDATE item_link_requests SET title = ?, variant = ?, price_usd = ?, currency = ?, read_state = ?, variant_id = ?, variants = ?, image_url = ? WHERE id = ?', [...cols(m), r.id]);
    res.json({ ok: true, state: m.state });
  }));

  app.post('/api/admin/link-requests/:id/approve', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ title: z.string().trim().max(160, 'Item names can be up to 160 characters — please shorten this one.').optional(), price: money.optional(), qty: z.number().int().min(1).max(20).optional(), itemId: z.number().int().positive().optional(), variantId: z.string().regex(/^\d{1,40}$/).optional(), secure: z.boolean().optional() }).parse(req.body || {});
    const id = Number(req.params.id);
    const done = await withTx(pool, async (conn) => {
      const [[r]] = await conn.query('SELECT * FROM item_link_requests WHERE id = ? FOR UPDATE', [id]);
      if (!r || r.status !== 'pending') throw notFound('No such waiting request');
      const [[o]] = await conn.query('SELECT id, title, cancelled_at, archived_at FROM group_orders WHERE id = ?', [r.order_id]);
      if (!o || o.cancelled_at || o.archived_at) throw conflict(`“${o?.title || 'That order'}” is cancelled or archived, so nothing can be added to it.`, 'bad_target');
      const vid = b.variantId || r.variant_id || variantOf(r.url) || null, link = vid ? `${r.product_key || productKeyOf(r.url)}?variant=${vid}` : r.url;          // an item is remembered by product + variant, however the link was typed
      let itemId = b.itemId || null;
      if (itemId) {
        const [[it]] = await conn.query('SELECT id, item_type FROM items WHERE id = ? AND order_id = ? AND cancelled_at IS NULL', [itemId, r.order_id]);
        if (!it) throw bad("That item isn't in this order.", 'bad_item');
        if (it.item_type !== 'normal') throw bad('Pick a plain item (not a set, member or size item).', 'bad_item');
      } else {
        const [[same]] = await conn.query('SELECT id FROM items WHERE order_id = ? AND source_url = ? AND cancelled_at IS NULL ORDER BY id LIMIT 1', [r.order_id, link]);
        itemId = same?.id || null;
      }
      if (!itemId) {
        if (!b.title) throw bad('Give the item a name.', 'title_required');
        if (b.price === undefined) throw bad('Enter the price in £.', 'price_required');
        const [[mx]] = await conn.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM items WHERE order_id = ?', [r.order_id]);
        itemId = (await conn.query("INSERT INTO items (order_id, item_type, title, price, size_bucket, sort_order, source_url) VALUES (?, 'normal', ?, ?, 'S', ?, ?)", [r.order_id, b.title, b.price, mx.n, link]))[0].insertId;
        await audit(conn, req.account.id, 'item.create', 'item', itemId, { fromLink: r.host });
      }
      await lockLineItems(conn, [{ itemId }]);
      await lockJoiner(conn, r.joiner_id);
      const placed = await placeItemLine(conn, { joinerId: r.joiner_id, line: { itemId, qty: b.qty ?? r.qty }, asAdmin: true });
      let confirmed = 0;
      if (b.secure !== false) confirmed = (await secureClaims(conn, { claimIds: placed.ids }, req.account.id)).ids.length;
      await conn.query("UPDATE item_link_requests SET status = 'approved', item_id = ?, decided_at = NOW(3) WHERE id = ?", [itemId, id]);
      await audit(conn, req.account.id, 'link_request.approve', 'item_link_request', id, { itemId, claims: placed.ids.length, confirmed });
      let pic = r.image_url || null;                                                       // the chosen option's own picture, if the page gave one
      try { pic = (JSON.parse(r.variants || '[]').find((v) => v.id === vid)?.image) || pic; } catch { /* no list */ }
      return { itemId, claimIds: placed.ids, confirmed, pic };
    });
    const { pic, ...result } = done;
    res.json({ ok: true, ...result, image: await attachImage(done.itemId, pic) });
  }));

  app.post('/api/admin/link-requests/:id/decline', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ note: z.string().trim().max(255).optional() }).parse(req.body || {});
    const [r] = await pool.query("UPDATE item_link_requests SET status = 'declined', decision_note = ?, decided_at = NOW(3) WHERE id = ? AND status = 'pending'", [b.note || null, Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such waiting request');
    await audit(pool, req.account.id, 'link_request.decline', 'item_link_request', Number(req.params.id));
    res.json({ ok: true });
  }));
}
