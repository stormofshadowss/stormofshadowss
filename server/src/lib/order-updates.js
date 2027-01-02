// The kinds of update the GOM can post (key → what joiners read). Order here is the order of the picker.
export const UPDATE_STATUSES = [
  { key: 'waiting_supplier', label: 'Waiting on the supplier' },
  { key: 'shipped_supplier', label: 'Shipped out by the supplier' },
  { key: 'to_proxy', label: 'On its way to the proxy/warehouse' },
  { key: 'at_proxy', label: 'Arrived at the proxy/warehouse' },
  { key: 'to_me', label: 'On its way to me' },
  { key: 'on_hand', label: 'On hand — ready to ship' },
  { key: 'delayed', label: 'Delayed' },
  { key: 'problem', label: 'Problem — needs attention' },
  { key: 'info', label: 'General update' },
];
export const STATUS_KEYS = UPDATE_STATUSES.map((s) => s.key);
export const statusLabel = (k) => UPDATE_STATUSES.find((s) => s.key === k)?.label || k;

export const SHAPE = `u.id, u.order_id AS orderId, u.item_id AS itemId, u.status, u.note, u.emailed, u.created_at AS at, u.updated_at AS editedAt, COALESCE(u.group_name, NULLIF(go.update_name, ''), go.title) AS orderTitle, COALESCE(go.title, u.group_name) AS realTitle, go.update_name AS updateName, u.group_name AS groupName, i.title AS itemTitle`;
export const shape = (r) => ({ ...r, label: statusLabel(r.status), at: new Date(r.at).toISOString(), editedAt: r.editedAt ? new Date(r.editedAt).toISOString() : null, emailed: Number(r.emailed) });

// AUTOMATIC UPDATES — ONE PER GROUP ORDER, worked out live from the stages of its items' confirmed claims (nothing stored but the GOM's own note / status override):
//   ordered → "Waiting on the supplier"; arrived at proxy/warehouse → "Arrived at the proxy/warehouse"; shipping requested / on its way → "On its way to me".
// An order drops off as soon as none of its items has a claim in one of those stages (everything is on hand / not yet ordered). While any item is still ordered the order reads "Waiting on the supplier"
// and the detail line says how many items are where. The GOM can add a note and can move the status on herself (auto_status); "back to automatic" clears it. Overridden orders stay until cleared.
const ON_WAY = ['shipping requested', 'enroute to GOM'];
export async function autoUpdates(pool, { order = null, publicOnly = false, accountId = null, includeHidden = false } = {}) {
  const where = ["c.status = 'confirmed'", 'i.cancelled_at IS NULL', 'go.cancelled_at IS NULL'], params = [];
  if (!includeHidden) where.push('go.hide_auto_updates = 0');
  if (publicOnly) where.push('(go.show_updates_public = 1 OR (go.is_private = 0 AND ag.is_hidden = 0))');
  if (order) { where.push('c.order_id = ?'); params.push(order); }
  const mine = accountId ? "AND EXISTS (SELECT 1 FROM claims m JOIN joiners mj ON mj.id = m.joiner_id WHERE mj.account_id = ? AND mj.account_deleted_at IS NULL AND m.order_id = c.order_id AND m.status IN ('requested', 'confirmed'))" : '';
  if (accountId) params.push(accountId);
  const [rows] = await pool.query(`SELECT c.item_id AS itemId, c.order_id AS orderId, COALESCE(NULLIF(go.update_name, ''), go.title) AS orderTitle, go.title AS realTitle, go.auto_status AS autoStatus, go.auto_note AS autoNote,
        SUM(c.pipeline = 'ordered via proxy / warehouse') AS ordered, SUM(c.pipeline = 'arrived at proxy / warehouse') AS arrived, SUM(c.pipeline IN (?)) AS onway,
        MAX(IF(c.pipeline IN ('ordered via proxy / warehouse', 'arrived at proxy / warehouse', ?), c.updated_at, NULL)) AS at
      FROM claims c JOIN items i ON i.id = c.item_id JOIN group_orders go ON go.id = c.order_id JOIN artist_groups ag ON ag.id = go.group_id
     WHERE ${where.join(' AND ')} ${mine} GROUP BY c.item_id, c.order_id, go.title, go.update_name, go.auto_status, go.auto_note HAVING ordered + arrived + onway > 0`, [ON_WAY, ON_WAY, ...params]);
  const byOrder = new Map();
  for (const r of rows) {
    const o = byOrder.get(r.orderId) || { orderId: r.orderId, orderTitle: r.orderTitle, realTitle: r.realTitle, autoStatus: r.autoStatus, autoNote: r.autoNote, waiting: 0, arrived: 0, onway: 0, at: null };
    if (Number(r.ordered)) o.waiting++; else if (Number(r.arrived)) o.arrived++; else o.onway++;          // an item counts once, by its furthest-behind claim
    if (r.at && (!o.at || r.at > o.at)) o.at = r.at;
    byOrder.set(r.orderId, o);
  }
  // orders the GOM has moved on herself that have nothing in those stages any more: shown until she clears it
  const [forced] = await pool.query(`SELECT go.id AS orderId, COALESCE(NULLIF(go.update_name, ''), go.title) AS orderTitle, go.title AS realTitle, go.auto_status AS autoStatus, go.auto_note AS autoNote, go.created_at AS at FROM group_orders go JOIN artist_groups ag ON ag.id = go.group_id
     WHERE go.auto_status IS NOT NULL AND go.cancelled_at IS NULL ${includeHidden ? '' : 'AND go.hide_auto_updates = 0'} ${publicOnly ? 'AND (go.show_updates_public = 1 OR (go.is_private = 0 AND ag.is_hidden = 0))' : ''} ${order ? 'AND go.id = ?' : ''}
       ${accountId ? "AND EXISTS (SELECT 1 FROM claims m JOIN joiners mj ON mj.id = m.joiner_id WHERE mj.account_id = ? AND mj.account_deleted_at IS NULL AND m.order_id = go.id AND m.status IN ('requested', 'confirmed'))" : ''}`, [...(order ? [order] : []), ...(accountId ? [accountId] : [])]);
  for (const f of forced) if (!byOrder.has(f.orderId)) byOrder.set(f.orderId, { ...f, waiting: 0, arrived: 0, onway: 0 });
  return [...byOrder.values()].map((o) => {
    const derived = o.waiting ? 'waiting_supplier' : o.arrived ? 'at_proxy' : o.onway ? 'to_me' : null;
    const status = o.autoStatus || derived || 'info';
    const parts = [o.waiting && `${o.waiting} item${o.waiting === 1 ? '' : 's'} waiting on the supplier`, o.arrived && `${o.arrived} arrived at the proxy/warehouse`, o.onway && `${o.onway} on its way to me`].filter(Boolean);
    return { id: `auto-${o.orderId}`, auto: true, moved: !!o.autoStatus, derivedStatus: derived, orderId: o.orderId, itemId: null, status, label: statusLabel(status), note: o.autoNote || null, detail: parts.join(' · '), emailed: 0, at: new Date(o.at || Date.now()).toISOString(), editedAt: null, orderTitle: o.orderTitle, realTitle: o.realTitle, itemTitle: null };
  });
}
export const byNewest = (list) => [...list].sort((x, y) => (y.at > x.at ? 1 : y.at < x.at ? -1 : 0));
