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

export const SHAPE = `u.id, u.order_id AS orderId, u.item_id AS itemId, u.status, u.note, u.emailed, u.created_at AS at, u.updated_at AS editedAt, go.title AS orderTitle, i.title AS itemTitle`;
export const shape = (r) => ({ ...r, label: statusLabel(r.status), at: new Date(r.at).toISOString(), editedAt: r.editedAt ? new Date(r.editedAt).toISOString() : null, emailed: Number(r.emailed) });

// AUTOMATIC UPDATES, worked out live from the stages of each item's confirmed claims (nothing is stored, so they can never go stale):
//   ordered → "Waiting on the supplier"; arrived at proxy/warehouse → "Arrived at the proxy/warehouse"; shipping requested / on its way → "On its way to me".
// An item drops off the moment none of its claims is in one of those stages (i.e. everything is on hand or not yet ordered). If some are ordered and some have arrived, the ordered ones win and the note says how many are where.
const ON_WAY = ['shipping requested', 'enroute to GOM'];
export async function autoUpdates(pool, { order = null, publicOnly = false, accountId = null, includeHidden = false } = {}) {
  const where = ["c.status = 'confirmed'", 'i.cancelled_at IS NULL', 'go.cancelled_at IS NULL'], params = [];
  if (!includeHidden) where.push('go.hide_auto_updates = 0');
  if (publicOnly) where.push('go.is_private = 0', 'ag.is_hidden = 0');
  if (order) { where.push('c.order_id = ?'); params.push(order); }
  const mineJoin = accountId ? "AND EXISTS (SELECT 1 FROM claims m JOIN joiners mj ON mj.id = m.joiner_id WHERE mj.account_id = ? AND mj.account_deleted_at IS NULL AND m.item_id = c.item_id AND m.status IN ('requested', 'confirmed'))" : '';
  if (accountId) params.push(accountId);
  const [rows] = await pool.query(`SELECT c.item_id AS itemId, c.order_id AS orderId, go.title AS orderTitle, i.title AS itemTitle,
        SUM(c.pipeline = 'ordered via proxy / warehouse') AS ordered, SUM(c.pipeline = 'arrived at proxy / warehouse') AS arrived, SUM(c.pipeline IN (?)) AS onway,
        MAX(IF(c.pipeline IN ('ordered via proxy / warehouse', 'arrived at proxy / warehouse', ?), c.updated_at, NULL)) AS at
      FROM claims c JOIN items i ON i.id = c.item_id JOIN group_orders go ON go.id = c.order_id JOIN artist_groups ag ON ag.id = go.group_id
     WHERE ${where.join(' AND ')} ${mineJoin} GROUP BY c.item_id, c.order_id, go.title, i.title HAVING ordered + arrived + onway > 0 ORDER BY at DESC`, [ON_WAY, ON_WAY, ...params]);
  return rows.map((r) => {
    const o = Number(r.ordered), a = Number(r.arrived), t = Number(r.onway);
    const status = o ? 'waiting_supplier' : a ? 'at_proxy' : 'to_me';
    const parts = [o && `${o} waiting on the supplier`, a && `${a} arrived at the proxy/warehouse`, t && `${t} on its way to me`].filter(Boolean);
    return { id: `auto-${r.itemId}`, auto: true, orderId: r.orderId, itemId: r.itemId, status, label: statusLabel(status), note: parts.length > 1 || status !== 'to_me' ? parts.join(' · ') : parts[0], emailed: 0, at: new Date(r.at).toISOString(), editedAt: null, orderTitle: r.orderTitle, itemTitle: r.itemTitle };
  });
}
export const byNewest = (list) => [...list].sort((x, y) => (y.at > x.at ? 1 : y.at < x.at ? -1 : 0));
