import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireLogin, requireAdmin, audit } from '../auth.js';
import { bad, notFound } from '../errors.js';
import { isClosedNow } from '../lib/archive.js';
import { UPDATE_STATUSES, STATUS_KEYS, SHAPE, shape, autoUpdates, byNewest } from '../lib/order-updates.js';

// "Updates": the GOM posts how a group order (or one item in it) is getting on; joiners read them on the Updates page, the order page and My orders, and she can email the people with a claim on it.
export function updateRoutes(app, { pool }) {
  const admin = requireAdmin;
  const FROM = 'FROM order_updates u LEFT JOIN group_orders go ON go.id = u.order_id LEFT JOIN items i ON i.id = u.item_id';
  const body = z.object({ orderId: z.number().int().positive().nullable().optional(), groupName: z.string().trim().max(160).optional(), itemId: z.number().int().positive().nullable().optional(), status: z.enum(STATUS_KEYS), note: z.string().trim().max(1000).optional(), email: z.boolean().optional() });

  async function checkItem(orderId, itemId) {
    if (!itemId) return;
    const [[i]] = await pool.query('SELECT id FROM items WHERE id = ? AND order_id = ?', [itemId, orderId]);
    if (!i) throw bad('That item is not in that group order', 'item_not_in_order');
  }

  // ── the GOM ──
  app.get('/api/admin/updates', admin, wrap(async (req, res) => {
    const [rows] = await pool.query(`SELECT ${SHAPE} ${FROM} ORDER BY u.id DESC LIMIT 300`);
    res.json({ updates: rows.map(shape), auto: await autoUpdates(pool), statuses: UPDATE_STATUSES });
  }));
  app.get('/api/admin/updates/options', admin, wrap(async (req, res) => {
    const [orderRows] = await pool.query(`SELECT go.id, go.title, go.update_name AS updateName, go.status, go.close_date, go.cancelled_at, go.hide_auto_updates AS hideAuto, go.show_updates_public AS showPublic, (go.is_private = 1 OR EXISTS (SELECT 1 FROM artist_groups ag WHERE ag.id = go.group_id AND ag.is_hidden = 1)) AS offPublic FROM group_orders go WHERE go.cancelled_at IS NULL AND go.archived_at IS NULL
        AND NOT (EXISTS (SELECT 1 FROM claims c WHERE c.order_id = go.id AND c.status <> 'cancelled') AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = go.id AND c.status <> 'cancelled' AND NOT (c.status = 'confirmed' AND c.pipeline = 'completed')))
      ORDER BY go.id DESC LIMIT 300`);
    // Only orders still in play: drop anything closed (status / closing date) that has no claim left in progress — completed, finished or empty.
    const [live] = orderRows.length ? await pool.query(`SELECT DISTINCT order_id FROM claims WHERE order_id IN (?) AND status <> 'cancelled' AND NOT (status = 'confirmed' AND pipeline = 'completed')`, [orderRows.map((o) => o.id)]) : [[]];
    const inProgress = new Set(live.map((r) => r.order_id));
    const orders = orderRows.filter((o) => !isClosedNow(o) || inProgress.has(o.id)).map(({ status, close_date, cancelled_at, ...o }) => o);
    const [items] = orders.length ? await pool.query('SELECT id, order_id AS orderId, title FROM items WHERE order_id IN (?) AND cancelled_at IS NULL ORDER BY id', [orders.map((o) => o.id)]) : [[]];
    res.json({ orders: orders.map((o) => ({ ...o, hideAuto: !!o.hideAuto, items: items.filter((i) => i.orderId === o.id).map((i) => ({ id: i.id, title: i.title })) })) });
  }));
  // The automatic update of one group order: add your own note and/or move its status on yourself (status null = follow the item stages again; note '' = none).
  app.put('/api/admin/updates/auto/:orderId', admin, wrap(async (req, res) => {
    const b = z.object({ status: z.enum(STATUS_KEYS).nullable(), note: z.string().trim().max(1000) }).parse(req.body);
    const [r] = await pool.query('UPDATE group_orders SET auto_status = ?, auto_note = ? WHERE id = ?', [b.status, b.note || null, Number(req.params.orderId)]);
    if (!r.affectedRows) throw notFound('No such group order');
    await audit(pool, req.account.id, 'update.auto_edit', 'group_order', Number(req.params.orderId), { status: b.status });
    res.json({ ok: true });
  }));
  // The name a group order goes by on the Updates page (blank = its real title). Orders given the same name share one card there.
  app.put('/api/admin/updates/name/:orderId', admin, wrap(async (req, res) => {
    const b = z.object({ name: z.string().trim().max(160) }).parse(req.body);
    const [r] = await pool.query('UPDATE group_orders SET update_name = ? WHERE id = ?', [b.name || null, Number(req.params.orderId)]);
    if (!r.affectedRows) throw notFound('No such group order');
    await audit(pool, req.account.id, 'update.name', 'group_order', Number(req.params.orderId), { name: b.name || null });
    res.json({ ok: true });
  }));
  app.put('/api/admin/updates/public/:orderId', admin, wrap(async (req, res) => {
    const b = z.object({ show: z.boolean() }).parse(req.body);
    const [r] = await pool.query('UPDATE group_orders SET show_updates_public = ? WHERE id = ?', [b.show ? 1 : 0, Number(req.params.orderId)]);
    if (!r.affectedRows) throw notFound('No such group order');
    await audit(pool, req.account.id, 'update.public', 'group_order', Number(req.params.orderId), { show: b.show });
    res.json({ ok: true });
  }));
  // Hide (or show again) the AUTOMATIC updates of one group order — for orders that hold several different things, where you'd rather write the updates yourself. Your own posted updates are never affected.
  app.put('/api/admin/updates/auto-hidden/:orderId', admin, wrap(async (req, res) => {
    const b = z.object({ hidden: z.boolean() }).parse(req.body);
    const [r] = await pool.query('UPDATE group_orders SET hide_auto_updates = ? WHERE id = ?', [b.hidden ? 1 : 0, Number(req.params.orderId)]);
    if (!r.affectedRows) throw notFound('No such group order');
    await audit(pool, req.account.id, 'update.auto_hidden', 'group_order', Number(req.params.orderId), { hidden: b.hidden });
    res.json({ ok: true });
  }));
  app.post('/api/admin/updates', admin, wrap(async (req, res) => {
    const b = body.parse(req.body);
    if (!!b.orderId === !!b.groupName) throw bad('Pick a group order, or type a name of your own (not both)', 'order_or_name');
    if (b.orderId) {
      const [[o]] = await pool.query('SELECT id FROM group_orders WHERE id = ? AND cancelled_at IS NULL', [b.orderId]); if (!o) throw notFound('No such group order');
      await checkItem(b.orderId, b.itemId);
    } else if (b.itemId) throw bad('An update under your own name can\'t be about one item', 'item_needs_order');
    if (b.status === 'info' && !b.note) throw bad('Write a note for a general update', 'note_required');
    const [r] = await pool.query('INSERT INTO order_updates (order_id, group_name, item_id, status, note) VALUES (?, ?, ?, ?, ?)', [b.orderId || null, b.orderId ? null : b.groupName, b.itemId || null, b.status, b.note || null]);
    await audit(pool, req.account.id, 'update.create', 'order_update', r.insertId, { order: b.orderId || null, name: b.groupName || null, item: b.itemId || null, status: b.status, email: !!b.email });
    let emailed = 0;
    if (b.email) { emailed = (await app.locals.notifier?.orderUpdate(r.insertId)) || 0; await pool.query('UPDATE order_updates SET emailed = ? WHERE id = ?', [emailed, r.insertId]); }
    res.status(201).json({ id: r.insertId, emailed });
  }));
  app.patch('/api/admin/updates/:id', admin, wrap(async (req, res) => {
    const b = z.object({ status: z.enum(STATUS_KEYS).optional(), note: z.string().trim().max(1000).optional(), itemId: z.number().int().positive().nullable().optional() }).parse(req.body);
    const id = Number(req.params.id);
    const [[u]] = await pool.query('SELECT id, order_id AS orderId FROM order_updates WHERE id = ?', [id]); if (!u) throw notFound('No such update');
    if (b.itemId !== undefined) { if (!u.orderId && b.itemId) throw bad('An update under your own name can\'t be about one item', 'item_needs_order'); await checkItem(u.orderId, b.itemId); }
    const sets = [], vals = [];
    if (b.status !== undefined) { sets.push('status = ?'); vals.push(b.status); }
    if (b.note !== undefined) { sets.push('note = ?'); vals.push(b.note || null); }
    if (b.itemId !== undefined) { sets.push('item_id = ?'); vals.push(b.itemId); }
    if (!sets.length) throw bad('Nothing to change');
    await pool.query(`UPDATE order_updates SET ${sets.join(', ')}, updated_at = NOW(3) WHERE id = ?`, [...vals, id]);
    await audit(pool, req.account.id, 'update.edit', 'order_update', id);
    res.json({ ok: true });
  }));
  app.delete('/api/admin/updates/:id', admin, wrap(async (req, res) => {
    const [r] = await pool.query('DELETE FROM order_updates WHERE id = ?', [Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such update');
    await audit(pool, req.account.id, 'update.delete', 'order_update', Number(req.params.id));
    res.json({ ok: true });
  }));

  // ── everyone: updates on orders anyone can see (not private, not hidden, not cancelled) ──
  app.get('/api/updates', wrap(async (req, res) => {
    const order = Number(req.query.order) || null;
    const [rows] = await pool.query(`SELECT ${SHAPE} ${FROM} LEFT JOIN artist_groups ag ON ag.id = go.group_id
                                      WHERE (u.order_id IS NULL OR ((go.show_updates_public = 1 OR (go.is_private = 0 AND ag.is_hidden = 0)) AND go.cancelled_at IS NULL AND go.archived_at IS NULL)) ${order ? 'AND u.order_id = ?' : ''} ORDER BY u.id DESC LIMIT ${order ? 20 : 150}`, order ? [order] : []);
    const manual = rows.map((r) => { const s = shape(r); delete s.emailed; return s; });
    res.json({ updates: byNewest([...manual, ...(await autoUpdates(pool, { order, publicOnly: true }))]).slice(0, order ? 20 : 150) });
  }));

  // ── a signed-in joiner: updates on what they've claimed (private orders included) ──
  app.get('/api/my/updates', requireLogin, wrap(async (req, res) => {
    const [rows] = await pool.query(`SELECT ${SHAPE} ${FROM}
      WHERE (u.order_id IS NULL OR (go.cancelled_at IS NULL AND go.archived_at IS NULL)) AND EXISTS (SELECT 1 FROM claims c JOIN joiners j ON j.id = c.joiner_id JOIN group_orders g2 ON g2.id = c.order_id
                 WHERE j.account_id = ? AND j.account_deleted_at IS NULL AND c.status IN ('requested', 'confirmed') AND g2.cancelled_at IS NULL
                   AND ((u.order_id IS NULL AND COALESCE(NULLIF(g2.update_name, ''), g2.title) COLLATE utf8mb4_general_ci = u.group_name COLLATE utf8mb4_general_ci) OR (u.order_id IS NOT NULL AND c.order_id = u.order_id AND (u.item_id IS NULL OR c.item_id = u.item_id))))
      ORDER BY u.id DESC LIMIT 150`, [req.account.id]);
    const manual = rows.map((r) => { const s = shape(r); delete s.emailed; return s; });
    res.json({ updates: byNewest([...manual, ...(await autoUpdates(pool, { accountId: req.account.id }))]) });
  }));
}
