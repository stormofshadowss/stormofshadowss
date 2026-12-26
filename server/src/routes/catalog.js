import { renameMembers, setMemberPrices } from '../lib/rename-members.js';
import { requireNotLive } from '../lib/launch.js';
import { todayUK, datePassed, dayOf, ukDate } from '../lib/closing.js';
import { hasOptions } from '../lib/claim-create.js';
import { cancelPlan, cancelNow } from '../lib/cancel-order.js';
import { z } from 'zod';
import { deletionPlan, deleteCatalog, itemsOfOrder } from '../lib/delete-catalog.js';
import { imageOut, removeFiles } from '../lib/images.js';
import { wrap } from '../lib/http.js';
import { requireAdmin, requireLogin, audit } from '../auth.js';
import { withTx, withRollback } from '../db.js';
import { bad, conflict, notFound } from '../errors.js';
import { prizeList, parsePrizes, tiersFrom } from '../lib/kuji-prizes.js';
import { withMarkup, markupSettings, pctFor } from '../lib/markup.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional();
const money = z.number().min(0).max(100000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');

async function proxyIdFor(conn, name) {
  if (!name) return null;
  await conn.query('INSERT INTO proxies (name) VALUES (?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)', [name]);
  const [[r]] = await conn.query('SELECT LAST_INSERT_ID() AS id');
  return r.id;
}

// An item can close EARLIER than its group order, never later (the order closing closes everything in it).
function checkItemCloseDate(itemDate, orderDate) {
  if (itemDate && orderDate && dayOf(itemDate) > dayOf(orderDate)) throw bad(`The group order closes on ${ukDate(dayOf(orderDate))}, so an item can't stay open longer than that — leave the date blank, or choose that day or earlier.`, 'close_after_order');
}

async function loadOrders(pool, whereSql, params, { admin, viewer }) {
  const today = todayUK();
  const [orders] = await pool.query(
    `SELECT go.id, go.title, go.status, go.is_private, go.is_cards, go.markup_mode, go.markup_pct, go.no_proxy, go.accepts_links, (SELECT b.id FROM card_bundles b WHERE b.order_id = go.id) AS card_bundle_id, go.is_test, go.cancelled_at, go.archived_at, go.created_at, go.close_date, go.payment_deadline, go.expected_ship_date,
            go.group_id, ag.name AS group_name, p.name AS proxy_name, oi.filename AS cover_file, oi.width AS cover_w, oi.height AS cover_h, gi.filename AS gcover_file, gi.width AS gcover_w, gi.height AS gcover_h
       FROM group_orders go JOIN artist_groups ag ON ag.id = go.group_id LEFT JOIN proxies p ON p.id = go.proxy_id
       LEFT JOIN images oi ON oi.id = go.cover_image_id LEFT JOIN images gi ON gi.id = ag.cover_image_id
      ${whereSql} ORDER BY go.id DESC`, params);
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const [items] = await pool.query(
    `SELECT i.id, i.source_url, i.pair_group, i.is_kuji, i.kuji_tiers, i.kuji_last_one, i.kuji_prizes, i.no_ems, i.no_customs, i.no_proxy, (SELECT COUNT(*) FROM item_sets st WHERE st.item_id = i.id AND st.admin_decision <> 'cancelled') AS set_count, i.weight_g, i.order_id, i.item_type, i.title, i.cancelled_at, i.description, i.price, i.price_tbc, i.payment_deadline, i.close_date, i.closed_by_hand, i.requires_full_set, i.purchase_limit, i.limit_scope, i.hidden_from_public, p.name AS proxy_name, im.filename AS image_file, im.width AS image_w, im.height AS image_h
       FROM items i LEFT JOIN proxies p ON p.id = i.proxy_id LEFT JOIN images im ON im.id = i.image_id WHERE i.order_id IN (?) ${admin ? '' : 'AND i.cancelled_at IS NULL AND i.hidden_from_public = 0'} ORDER BY i.sort_order, i.id`, [ids]);          // hidden items are for the GOM only
  const itemIds = items.map((i) => i.id);
  const [members] = itemIds.length ? await pool.query('SELECT id, item_id, name, price, qty_limit FROM item_members WHERE item_id IN (?) ORDER BY sort_order, id', [itemIds]) : [[]];
  const [variants] = itemIds.length ? await pool.query('SELECT id, item_id, label, qty_limit FROM item_variants WHERE item_id IN (?) ORDER BY sort_order, id', [itemIds]) : [[]];
  const [counts] = itemIds.length ? await pool.query("SELECT item_id, COUNT(*) AS n FROM claims WHERE item_id IN (?) AND status <> 'cancelled' GROUP BY item_id", [itemIds]) : [[]];
  const countOf = Object.fromEntries(counts.map((c) => [c.item_id, c.n]));
  // for items whose purchase limit counts each version / member / size on its own: how many of each are claimed
  // …and an option can have a limit of its own (washi tape: Green 3, Red 2) — member items and size items
  const ownOf = {}; for (const m of members) if (m.qty_limit !== null && m.qty_limit !== undefined) (ownOf[m.item_id] ||= {})[m.name] = Number(m.qty_limit);
  for (const v of variants) if (v.qty_limit !== null && v.qty_limit !== undefined) (ownOf[v.item_id] ||= {})[v.label] = Number(v.qty_limit);
  const typeOf = Object.fromEntries(items.map((i) => [i.id, i.item_type]));
  for (const id of Object.keys(ownOf)) if (!['independent', 'size'].includes(typeOf[id])) delete ownOf[id];
  const byOptionIds = items.filter((i) => (i.purchase_limit && i.limit_scope === 'option' && hasOptions(i.item_type)) || ownOf[i.id]).map((i) => i.id);
  const [optCounts] = byOptionIds.length ? await pool.query("SELECT item_id, COALESCE(member_name, variant_label) AS opt, COUNT(*) AS n FROM claims WHERE item_id IN (?) AND status <> 'cancelled' GROUP BY item_id, opt", [byOptionIds]) : [[]];
  const limitOf = (i, names) => {
    const own = ownOf[i.id], hasOwn = !!own && Object.keys(own).length > 0;
    if (!i.purchase_limit && !hasOwn) return null;
    const n = i.purchase_limit ? Number(i.purchase_limit) : null, left = (lim, used) => Math.max(0, lim - Number(used || 0)), byOpt = i.limit_scope === 'option' && hasOptions(i.item_type);
    // per option: its own number, else the item's "each option" number; an option with neither has no limit and isn't listed. (n / own are only added when some option has a number of its own, so the older shape is unchanged.)
    const options = (byOpt || hasOwn) ? Object.fromEntries(names.map((nm) => { const lim = own?.[nm] ?? (byOpt ? n : null); if (lim === null || lim === undefined) return null; const used = Number(optCounts.find((o) => o.item_id === i.id && o.opt === nm)?.n || 0); return [nm, { used, left: left(lim, used), ...(hasOwn ? { n: lim, own: own?.[nm] !== undefined } : {}) }]; }).filter(Boolean)) : undefined;
    if (n && !byOpt) { const used = countOf[i.id] || 0; return { n, scope: 'item', used, left: left(n, used), ...(options ? { options } : {}) }; }
    return { n, scope: 'option', options };
  };
  const setItemIds = items.filter((i) => i.item_type === 'set').map((i) => i.id);
  const [partCounts] = setItemIds.length ? await pool.query("SELECT item_id, member_name, COUNT(*) AS n FROM claims WHERE item_id IN (?) AND set_id IS NOT NULL AND status <> 'cancelled' GROUP BY item_id, member_name", [setItemIds]) : [[]];
  const [setRows] = setItemIds.length ? await pool.query('SELECT id, item_id, set_number, admin_decision FROM item_sets WHERE item_id IN (?) ORDER BY set_number', [setItemIds]) : [[]];
  const [takenRows] = setRows.length ? await pool.query('SELECT set_id, member_name FROM set_slots WHERE set_id IN (?)', [setRows.map((s) => s.id)]) : [[]];
  // the GOM's archive button: how many claims in each order are NOT yet completed (cancelled ones are ignored)
  const [outRows] = admin ? await pool.query("SELECT order_id, COUNT(*) AS n FROM claims WHERE order_id IN (?) AND status <> 'cancelled' AND NOT (status = 'confirmed' AND pipeline = 'completed') GROUP BY order_id", [orders.map((o) => o.id)]) : [[]];
  const outstandingOf = Object.fromEntries(outRows.map((r) => [r.order_id, Number(r.n)]));
  const out = orders.map((o) => ({
    id: o.id, title: o.title, groupId: o.group_id, group: o.group_name, cover: imageOut(o.cover_file, o.cover_w, o.cover_h), groupCover: imageOut(o.gcover_file, o.gcover_w, o.gcover_h), status: !admin && o.status === 'open' && datePassed(o.close_date, today) ? 'closed' : o.status, closedByDate: o.status === 'open' && datePassed(o.close_date, today), isPrivate: !!o.is_private, acceptsLinks: !!o.accepts_links, isCards: !!o.is_cards, cardBundleId: o.card_bundle_id || null, ...(admin ? { noProxy: !!o.no_proxy } : {}), cancelled: !!o.cancelled_at, ...(admin ? { archivedAt: o.archived_at ? new Date(o.archived_at).toISOString() : null, outstanding: outstandingOf[o.id] || 0 } : {}), createdAt: o.created_at ? new Date(o.created_at).toISOString() : null,
    closeDate: o.close_date, paymentDeadline: o.payment_deadline, expectedShipDate: o.expected_ship_date,
    ...(admin ? { proxy: o.proxy_name, isTest: !!o.is_test } : {}),
    items: items.filter((i) => i.order_id === o.id).map((i) => {
      // each part carries its effective price: its own if it has one, else the item's
      const parts = members.filter((m) => m.item_id === i.id).map((m) => ({ ...(admin ? { id: m.id, ownPrice: m.price === null || m.price === undefined ? null : Number(m.price), ownLimit: m.qty_limit ?? null } : {}), name: m.name, price: m.price ?? (i.price_tbc ? null : i.price) }));   // null = price still TBC
      return {
      id: i.id, type: i.item_type, title: i.title, pairGroup: i.pair_group || null, isKuji: !!i.is_kuji, ...(admin && i.is_kuji ? { kujiTiers: i.kuji_tiers || '', kujiLastOne: i.kuji_last_one || '', kujiPrizes: parsePrizes(i.kuji_prizes) } : {}), cancelled: !!i.cancelled_at, ...(admin ? { sourceUrl: i.source_url || null, hidden: !!i.hidden_from_public, noEms: !!i.no_ems, noCustoms: !!i.no_customs, noProxy: !!i.no_proxy, setCount: Number(i.set_count), weightG: i.weight_g ?? null } : {}), description: i.description || '', image: imageOut(i.image_file, i.image_w, i.image_h), price: i.price_tbc ? null : i.price, priceTbc: !!i.price_tbc,
      // an item's own pay-by date wins; otherwise the GO's applies
      payBy: i.payment_deadline || o.payment_deadline,
      // an item can close before the rest of its group order: on a date of its own, or when the GOM closes it by hand
      closeDate: dayOf(i.close_date), closedByHand: !!i.closed_by_hand, closed: !!i.closed_by_hand || datePassed(i.close_date, today), closedReason: i.closed_by_hand ? 'hand' : datePassed(i.close_date, today) ? 'date' : null,
      members: parts,
      ...(i.item_type === 'set' ? {
        // how many of each part are claimed, and which parts each set has taken — never who by
        partsClaimed: Object.fromEntries(partCounts.filter((p) => p.item_id === i.id).map((p) => [p.member_name, p.n])),
        sets: setRows.filter((s) => s.item_id === i.id).map((s) => ({ number: s.set_number, decision: s.admin_decision, taken: takenRows.filter((t) => t.set_id === s.id).map((t) => t.member_name) })),
        requiresFullSet: !!i.requires_full_set, wholeSetPrice: parts.some((m) => m.price === null) ? null : Math.round(parts.reduce((s, m) => s + m.price, 0) * 100) / 100 } : {}),
      variants: variants.filter((v) => v.item_id === i.id).map((v) => v.label),
      ...(admin && i.item_type === 'size' ? { variantLimits: variants.filter((v) => v.item_id === i.id).map((v) => ({ id: v.id, label: v.label, ownLimit: v.qty_limit ?? null })) } : {}),
      claimed: countOf[i.id] || 0,
      limit: limitOf(i, i.item_type === 'size' ? variants.filter((v) => v.item_id === i.id).map((v) => v.label) : parts.map((m) => m.name)),
      ...(admin ? { proxy: i.proxy_name || o.proxy_name, ownPaymentDeadline: i.payment_deadline } : {}),
      };
    }),
  }));
  if (admin) return out.map((o, n) => ({ ...o, markupMode: orders[n].markup_mode, markupPct: orders[n].markup_pct === null ? null : Number(orders[n].markup_pct) }));
  if (!viewer?.settings?.enabled) return out;
  // what a joiner sees: each price with the markup that THEY would be charged (none for an exempt person, an order that switches it off, or a card order)
  return out.map((o, n) => {
    const pct = pctFor(viewer.settings, orders[n], viewer.exempt);
    if (!pct) return o;
    return { ...o, items: o.items.map((it) => {
      const members = it.members.map((m) => (m.price === null ? m : { ...m, price: withMarkup(m.price, pct) }));
      return { ...it, price: it.price === null ? null : withMarkup(it.price, pct), members,
        ...(it.type === 'set' ? { wholeSetPrice: members.some((m) => m.price === null) ? null : Math.round(members.reduce((a, m) => a + m.price, 0) * 100) / 100 } : {}) };
    }) };
  });
}

export function catalogRoutes(app, { pool, cfg }) {
  // ───────── cancelling a group order (or one item) that can't be fulfilled ─────────
  // "cancel-plan" is the preview the screen shows first; "cancel" needs the exact name typed. No emails are sent.
  const planReply = (p) => ({ kind: p.kind, id: p.id, title: p.title, summary: p.summary, blockers: p.blockers,
    claims: p.claims.slice(0, 12).map((x) => ({ handle: x.handle, label: x.label, status: x.status, paid: Number(x.paid) })) });
  app.get('/api/admin/orders/:id/cancel-plan', requireAdmin, wrap(async (req, res) => res.json(planReply(await withTx(pool, (conn) => cancelPlan(conn, { orderId: Number(req.params.id) }))))));
  // PUT THE ITEMS OF A GROUP ORDER IN A NEW ORDER (the order joiners see them in, and the order of your list). The whole list is sent, so it is saved in one go; if the list has changed since you opened it you are told to refresh.
  app.post('/api/admin/orders/:id/items/reorder', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ itemIds: z.array(z.number().int().positive()).min(1).max(500) }).parse(req.body), orderId = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[o]] = await conn.query('SELECT id, is_cards FROM group_orders WHERE id = ? FOR UPDATE', [orderId]); if (!o) throw notFound('No such group order');
      if (o.is_cards) throw conflict('This is a card bundle — change it from the Cards tab.', 'managed_in_cards');
      const [rows] = await conn.query('SELECT id FROM items WHERE order_id = ? ORDER BY id FOR UPDATE', [orderId]);
      const have = rows.map((r) => r.id), want = [...b.itemIds].sort((x, y) => x - y);
      if (have.length !== want.length || have.some((id, i) => id !== want[i])) throw conflict('This list has changed since you opened it — refresh and try again.', 'stale_list');
      for (const [i, id] of b.itemIds.entries()) await conn.query('UPDATE items SET sort_order = ? WHERE id = ?', [i + 1, id]);
      await audit(conn, req.account.id, 'order.reorder_items', 'order', orderId, { itemIds: b.itemIds });
    });
    res.json({ ok: true });
  }));

  // MOVE AN ITEM TO ANOTHER GROUP ORDER — with all its claims, to the end of that order's list. Nothing is deleted or re-made. Its pay-by date and proxy follow the new group order unless the item has its own;
  // claims already secured keep the pay-by date they were given. Refused for card bundles, cancelled / archived orders, a cancelled item, and an item in a purchase benefit. `preview: true` says what would happen and changes nothing.
  app.post('/api/admin/items/:id/move', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ toOrderId: z.number().int().positive(), preview: z.boolean().optional() }).parse(req.body), itemId = Number(req.params.id);
    const run = async (conn) => {
      const [[it]] = await conn.query('SELECT i.id, i.title, i.order_id, i.proxy_id, i.payment_deadline, i.cancelled_at, px.name AS proxy_name FROM items i LEFT JOIN proxies px ON px.id = i.proxy_id WHERE i.id = ? FOR UPDATE', [itemId]); if (!it) throw notFound('No such item');
      if (it.order_id === b.toOrderId) throw bad('That item is already in that group order.', 'same_order');
      const GO = 'SELECT go.id, go.title, go.status, go.close_date, go.payment_deadline, go.is_cards, go.cancelled_at, go.archived_at, px.name AS proxy_name FROM group_orders go LEFT JOIN proxies px ON px.id = go.proxy_id WHERE go.id = ?';
      const [[from]] = await conn.query(`${GO} FOR UPDATE`, [it.order_id]), [[to]] = await conn.query(`${GO} FOR UPDATE`, [b.toOrderId]); if (!to) throw notFound('No such group order');
      if (from.is_cards || to.is_cards) throw conflict('A card bundle is managed from the Cards tab — items can\'t be moved in or out of one.', 'managed_in_cards');
      if (to.cancelled_at || to.archived_at) throw conflict(`“${to.title}” is ${to.cancelled_at ? 'cancelled' : 'archived'}, so nothing can be moved into it.`, 'bad_target');
      if (it.cancelled_at) throw conflict('A cancelled item can\'t be moved.', 'cancelled');
      const [[ben]] = await conn.query('SELECT (SELECT COUNT(*) FROM benefit_offer_items WHERE item_id = ?) + (SELECT COUNT(*) FROM benefit_offers WHERE bonus_item_id = ?) AS n', [itemId, itemId]);
      if (Number(ben.n)) throw conflict('This item is part of a purchase benefit — take it out of the benefit before moving it.', 'in_benefit');
      const [[cl]] = await conn.query("SELECT COUNT(*) AS total, COALESCE(SUM(status <> 'cancelled'), 0) AS live FROM claims WHERE item_id = ?", [itemId]);
      const payFrom = dayOf(it.payment_deadline) || dayOf(from.payment_deadline) || null, payTo = dayOf(it.payment_deadline) || dayOf(to.payment_deadline) || null;
      const proxyFrom = it.proxy_name || from.proxy_name || null, proxyTo = it.proxy_name || to.proxy_name || null;
      if (!b.preview) {
        const [[mx]] = await conn.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM items WHERE order_id = ?', [b.toOrderId]);
        await conn.query('UPDATE items SET order_id = ?, sort_order = ? WHERE id = ?', [b.toOrderId, mx.n, itemId]);
        await conn.query('UPDATE claims SET order_id = ? WHERE item_id = ?', [b.toOrderId, itemId]);
        await audit(conn, req.account.id, 'item.move', 'item', itemId, { from: from.id, to: to.id, claims: Number(cl.total) });
      }
      return { item: it.title, from: { id: from.id, title: from.title }, to: { id: to.id, title: to.title, status: to.status, closeDate: dayOf(to.close_date) }, claims: Number(cl.total), liveClaims: Number(cl.live), payBy: { from: payFrom, to: payTo, changes: payFrom !== payTo, own: !!it.payment_deadline }, proxy: { from: proxyFrom, to: proxyTo, changes: proxyFrom !== proxyTo, own: !!it.proxy_id } };
    };
    if (b.preview) return res.json({ preview: true, ...(await withRollback(pool, run)) });
    res.json({ ok: true, ...(await withTx(pool, run)) });
  }));

  app.get('/api/admin/items/:id/cancel-plan', requireAdmin, wrap(async (req, res) => res.json(planReply(await withTx(pool, (conn) => cancelPlan(conn, { itemId: Number(req.params.id) }))))));
  const doCancel = (what) => wrap(async (req, res) => {
    const { confirm } = z.object({ confirm: z.string().max(300) }).parse(req.body || {});
    const id = Number(req.params.id);
    const out = await withTx(pool, async (conn) => {
      const r = await cancelNow(conn, { ...(what === 'order' ? { orderId: id } : { itemId: id }), confirm, adminId: req.account.id });
      await audit(conn, req.account.id, `${what}.cancel`, what, id, { claims: r.claims, people: r.people, credit: r.credit, forfeited: r.forfeited });
      return r;
    });
    const { noticeIds, ...rest } = out; req.app.locals.notifier.orderCancelled(noticeIds);                       // an email to those who have switched that kind on
    res.json({ ok: true, ...rest });
  });
  app.post('/api/admin/orders/:id/cancel', requireAdmin, doCancel('order'));
  app.post('/api/admin/items/:id/cancel', requireAdmin, doCancel('item'));

  // ───────── deleting an item or a whole group order ─────────
  // "check" says exactly what would be removed (and what stops it) — the screen shows that before you confirm. See lib/delete-catalog.js for the rules.
  const checkReply = (plan) => ({ canDelete: !plan.blockers.length, blockers: plan.blockers, removes: plan.removes });
  app.get('/api/admin/items/:id/delete-check', requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const [[it]] = await pool.query('SELECT id FROM items WHERE id = ?', [id]);
    if (!it) throw notFound('No such item');
    res.json(checkReply(await withTx(pool, (conn) => deletionPlan(conn, { itemIds: [id] }))));
  }));
  app.get('/api/admin/orders/:id/delete-check', requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    res.json(checkReply(await withTx(pool, async (conn) => deletionPlan(conn, { itemIds: await itemsOfOrder(conn, id), orderId: id }))));
  }));
  const doDelete = (what) => wrap(async (req, res) => {
    const id = Number(req.params.id);
    const { plan, files } = await withTx(pool, async (conn) => {
      const itemIds = what === 'order' ? await itemsOfOrder(conn, id) : [id];
      if (what === 'item') { const [[it]] = await conn.query('SELECT id, title FROM items WHERE id = ?', [id]); if (!it) throw notFound('No such item'); }
      const [[t]] = what === 'order' ? await conn.query('SELECT title FROM group_orders WHERE id = ?', [id]) : await conn.query('SELECT title FROM items WHERE id = ?', [id]);
      const out = await deleteCatalog(conn, { itemIds, orderId: what === 'order' ? id : null });
      await audit(conn, req.account.id, `${what}.delete`, what, id, { title: t.title, ...out.plan.removes });
      return out;
    });
    for (const f of files) await removeFiles(cfg.uploadsDir, f);       // the pictures' files go once the database has committed
    res.json({ ok: true, removes: plan.removes });
  });
  app.delete('/api/admin/items/:id', requireAdmin, doDelete('item'));
  app.delete('/api/admin/orders/:id', requireAdmin, doDelete('order'));

  // What anyone can browse: open GOs that aren't private.
  // Each artist/group that is shown on the site, with how many public group orders it has open or closed (a group with none still has its page).
  app.get('/api/groups', wrap(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT g.id, g.name, g.kind, im.filename AS file, im.width AS w, im.height AS h,
              (SELECT COUNT(*) FROM group_orders go WHERE go.group_id = g.id AND go.is_private = 0 AND go.is_cards = 0 AND go.cancelled_at IS NULL AND go.status = 'open' AND (go.close_date IS NULL OR go.close_date >= ?)) AS open_orders,
              (SELECT COUNT(*) FROM group_orders go WHERE go.group_id = g.id AND go.is_private = 0 AND go.is_cards = 0 AND go.cancelled_at IS NULL AND (go.status <> 'open' OR go.close_date < ?)) AS closed_orders
         FROM artist_groups g LEFT JOIN images im ON im.id = g.cover_image_id WHERE g.is_hidden = 0 ORDER BY g.sort_order, g.name`, [todayUK(), todayUK()]);
    res.json({ groups: rows.map((g) => ({ id: g.id, name: g.name, kind: g.kind || null, cover: imageOut(g.file, g.w, g.h), openOrders: Number(g.open_orders), closedOrders: Number(g.closed_orders) })) });
  }));

  app.get('/api/orders', wrap(async (req, res) => {
    const settings = await markupSettings(pool); let exempt = false;                                    // an exempt person sees (and is charged) the plain prices; the public sees the marked-up ones
    if (settings.enabled && req.account && !req.account.isAdmin) { const [js] = await pool.query('SELECT markup_exempt AS e FROM joiners WHERE account_id = ? AND account_deleted_at IS NULL', [req.account.id]); exempt = js.length > 0 && js.every((x) => x.e); }
    res.json({ orders: await loadOrders(pool, 'WHERE go.is_private = 0 AND ag.is_hidden = 0 AND go.cancelled_at IS NULL', [], { admin: false, viewer: { settings, exempt } }), notice: settings.enabled && settings.noticeOn && !exempt ? settings.noticeText : null });
  }));

  app.get('/api/payment-methods', requireLogin, wrap(async (req, res) => {
    const [rows] = await pool.query('SELECT method, account_info AS accountInfo FROM payment_methods ORDER BY sort_order, id');
    res.json({ methods: rows });
  }));

  // ── GOM side ──
  app.get('/api/admin/groups', requireAdmin, wrap(async (req, res) => {
    const [groups] = await pool.query('SELECT g.id, g.name, g.kind, g.is_hidden AS hidden, im.filename AS file, im.width AS w, im.height AS h FROM artist_groups g LEFT JOIN images im ON im.id = g.cover_image_id ORDER BY g.sort_order, g.name');
    const [members] = await pool.query('SELECT group_id, name FROM group_members ORDER BY sort_order, id');
    res.json({ groups: groups.map((g) => ({ id: g.id, name: g.name, kind: g.kind || null, cover: imageOut(g.file, g.w, g.h), hidden: !!g.hidden, members: members.filter((m) => m.group_id === g.id).map((m) => m.name) })) });
  }));

  app.get('/api/admin/orders', requireAdmin, wrap(async (req, res) => {
    res.json({ orders: await loadOrders(pool, '', [], { admin: true }) });
  }));

  app.put('/api/admin/payment-methods', requireAdmin, wrap(async (req, res) => {
    const { methods } = z.object({ methods: z.array(z.object({ method: z.string().trim().min(1).max(40), accountInfo: z.string().trim().min(1).max(255) })).max(10) }).parse(req.body);
    await withTx(pool, async (conn) => {
      await conn.query('DELETE FROM payment_methods');
      for (const [i, m] of methods.entries()) await conn.query('INSERT INTO payment_methods (method, account_info, sort_order) VALUES (?,?,?)', [m.method, m.accountInfo, i]);
      await audit(conn, req.account.id, 'payment_methods.update');
    });
    res.json({ ok: true });
  }));

  // Postage options joiners choose from when they request shipping, in two groups. A worldwide name always starts "WW " (that is what makes the site ask for a declared value and split fees by weight),
  // so it is added if the GOM leaves it off; a UK name can't start with WW. Parcels already requested keep the name they were requested with.
  app.get('/api/postage-options', requireLogin, wrap(async (req, res) => {
    const [rows] = await pool.query('SELECT region, name FROM postage_options ORDER BY sort_order, id');
    res.json({ uk: rows.filter((r) => r.region === 'uk').map((r) => r.name), world: rows.filter((r) => r.region === 'world').map((r) => r.name) });
  }));
  app.put('/api/admin/postage-options', requireAdmin, wrap(async (req, res) => {
    const list = z.array(z.string().trim().max(57, 'Each name can be up to 57 characters.')).max(20, 'Up to 20 in each group.');
    const b = z.object({ uk: list, world: list }).parse(req.body);
    const clean = (a) => a.map((x) => x.replace(/\s+/g, ' ')).filter(Boolean);
    const uk = clean(b.uk), world = clean(b.world).map((x) => (/^ww\b/i.test(x) ? x : `WW ${x}`));
    if (uk.some((x) => /^ww\b/i.test(x))) throw bad('A name starting with "WW" is a worldwide option — put it in the other group, or rename it.');
    const all = [...uk, ...world];
    if (new Set(all.map((x) => x.toLowerCase())).size !== all.length) throw bad('Each postage option can only be listed once.');
    await withTx(pool, async (conn) => {
      await conn.query('DELETE FROM postage_options');
      for (const [i, n] of uk.entries()) await conn.query("INSERT INTO postage_options (region, name, sort_order) VALUES ('uk',?,?)", [n, i]);
      for (const [i, n] of world.entries()) await conn.query("INSERT INTO postage_options (region, name, sort_order) VALUES ('world',?,?)", [n, i]);
      await audit(conn, req.account.id, 'postage_options.update');
    });
    res.json({ uk, world });
  }));

  const KINDS = ['boy band', 'girl group', 'solo', 'duo'];
  app.patch('/api/admin/groups/:id', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ kind: z.enum(KINDS).nullable() }).parse(req.body);
    const [r] = await pool.query('UPDATE artist_groups SET kind = ? WHERE id = ?', [b.kind, Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such group');
    res.json({ ok: true, kind: b.kind });
  }));
  app.post('/api/admin/groups', requireAdmin, wrap(async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(80), members: z.array(z.string().trim().min(1).max(80)).max(30).optional(), hidden: z.boolean().optional(), kind: z.enum(KINDS).optional() }).parse(req.body);
    const id = await withTx(pool, async (conn) => {
      const [r] = await conn.query('INSERT INTO artist_groups (name, is_hidden, kind) VALUES (?, ?, ?)', [b.name, b.hidden ? 1 : 0, b.kind || null]);
      for (const [i, m] of (b.members || []).entries()) await conn.query('INSERT INTO group_members (group_id, name, sort_order) VALUES (?,?,?)', [r.insertId, m, i]);
      return r.insertId;
    });
    res.status(201).json({ id });
  }));

  app.post('/api/admin/orders', requireAdmin, wrap(async (req, res) => {
    const b = z.object({
      groupId: z.number().int().positive(), title: z.string().trim().min(1).max(160),
      isPrivate: z.boolean().optional(), isTest: z.boolean().optional(), noProxy: z.boolean().optional(), acceptsLinks: z.boolean().optional(), status: z.enum(['open', 'closed']).optional(),
      closeDate: date, paymentDeadline: date, expectedShipDate: date, proxy: z.string().trim().max(80).nullable().optional(),
    }).parse(req.body);
    const id = await withTx(pool, async (conn) => {
      if (b.isTest) await requireNotLive(conn);
      const proxyId = await proxyIdFor(conn, b.proxy);
      const [r] = await conn.query(
        `INSERT INTO group_orders (group_id, title, status, is_private, is_test, close_date, payment_deadline, expected_ship_date, proxy_id, no_proxy, accepts_links)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [b.groupId, b.title, b.status || 'open', b.isPrivate ? 1 : 0, b.isTest ? 1 : 0, b.closeDate || null, b.paymentDeadline || null, b.expectedShipDate || null, proxyId, b.noProxy ? 1 : 0, b.acceptsLinks ? 1 : 0]);
      await audit(conn, req.account.id, 'order.create', 'order', r.insertId);
      return r.insertId;
    });
    res.status(201).json({ id });
  }));

  app.patch('/api/admin/orders/:id', requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({
      title: z.string().trim().min(1).max(160).optional(), isPrivate: z.boolean().optional(), isTest: z.boolean().optional(), noProxy: z.boolean().optional(), acceptsLinks: z.boolean().optional(), status: z.enum(['open', 'closed']).optional(),
      closeDate: date, paymentDeadline: date, expectedShipDate: date, proxy: z.string().trim().max(80).nullable().optional(),
    }).parse(req.body);
    await withTx(pool, async (conn) => {
      const [[o]] = await conn.query('SELECT id FROM group_orders WHERE id = ? FOR UPDATE', [id]);
      if (!o) throw notFound('No such order');
      const set = []; const vals = [];
      const add = (col, v) => { set.push(`${col} = ?`); vals.push(v); };
      if (b.title !== undefined) add('title', b.title);
      if (b.isPrivate !== undefined) add('is_private', b.isPrivate ? 1 : 0);
      if (b.isTest !== undefined) { if (b.isTest) await requireNotLive(conn); add('is_test', b.isTest ? 1 : 0); }      // a test tick can't be added once the site is live
      if (b.acceptsLinks !== undefined) add('accepts_links', b.acceptsLinks ? 1 : 0);                           // joiners may request items by pasting product links
      if (b.noProxy !== undefined) add('no_proxy', b.noProxy ? 1 : 0);                                         // ordered directly / on hand: never listed under "Log a proxy payment"
      if (b.status !== undefined) add('status', b.status);
      if (b.closeDate !== undefined) add('close_date', b.closeDate);
      if (b.status !== undefined || b.closeDate !== undefined) add('archived_at', null);                // reopening it, or moving its closing date, brings an archived order back to the normal lists
      if (b.paymentDeadline !== undefined) add('payment_deadline', b.paymentDeadline);
      if (b.expectedShipDate !== undefined) add('expected_ship_date', b.expectedShipDate);
      if (b.proxy !== undefined) add('proxy_id', await proxyIdFor(conn, b.proxy));
      if (set.length) await conn.query(`UPDATE group_orders SET ${set.join(', ')} WHERE id = ?`, [...vals, id]);
      await audit(conn, req.account.id, 'order.update', 'order', id, b);
    });
    res.json({ ok: true });
  }));

  // Creates one item (and its members / variants) inside the caller's transaction. Used by the single-item route and the 'a set for every member' route, so both follow the same rules.
  async function createItem(conn, req, orderId, b, parts) {
      const [[o]] = await conn.query('SELECT id, title, close_date, cancelled_at, archived_at FROM group_orders WHERE id = ?', [orderId]);
      if (!o) throw notFound('No such order');
      if (o.cancelled_at || o.archived_at) throw conflict(`“${o.title}” is ${o.cancelled_at ? 'cancelled' : 'archived'}, so items can't be added to it.`, 'bad_target');          // (e.g. from a page that was left open)
      checkItemCloseDate(b.closeDate, o.close_date);
      const proxyId = await proxyIdFor(conn, b.proxy);
      const [[mx]] = await conn.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM items WHERE order_id = ?', [orderId]);            // a new item goes to the end of the list
      const [r] = await conn.query(
        'INSERT INTO items (order_id, item_type, title, description, price, price_tbc, size_bucket, weight_g, payment_deadline, close_date, proxy_id, requires_full_set, purchase_limit, limit_scope, hidden_from_public, no_ems, no_customs, sort_order, no_proxy, pair_group, is_kuji, kuji_tiers, kuji_last_one, kuji_prizes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [orderId, b.type, b.title, b.description || null, b.priceTbc ? 0 : b.price, b.priceTbc ? 1 : 0, b.sizeBucket || 'M', b.weightG ?? null, b.paymentDeadline || null, b.closeDate || null, proxyId, b.requiresFullSet ? 1 : 0, b.purchaseLimit || null, hasOptions(b.type) && b.limitScope === 'option' ? 'option' : 'item', b.hidden ? 1 : 0, b.noEms ? 1 : 0, b.noCustoms ? 1 : 0, mx.n, b.noProxy ? 1 : 0, b.pairGroup || null, b.kuji ? 1 : 0, b.kuji ? (b.kuji.tiers || tiersFrom([], b.kuji.prizes)) || null : null, b.kuji?.lastOne || null, b.kuji?.prizes?.length ? JSON.stringify(b.kuji.prizes) : null]);
      for (const [i, m] of parts.entries()) await conn.query('INSERT INTO item_members (item_id, name, price, sort_order) VALUES (?,?,?,?)', [r.insertId, m.name, m.price, i]);
      for (const [i, v] of (b.variants || []).entries()) await conn.query('INSERT INTO item_variants (item_id, label, sort_order) VALUES (?,?,?)', [r.insertId, v, i]);
      await audit(conn, req.account.id, 'item.create', 'item', r.insertId);
      return r.insertId;
  }

  app.post('/api/admin/orders/:id/items', requireAdmin, wrap(async (req, res) => {
    const orderId = Number(req.params.id);
    const b = z.object({
      type: z.enum(['set', 'independent', 'size', 'normal', 'random']), title: z.string().trim().min(1).max(160), price: money.optional(), priceTbc: z.boolean().optional(),
      description: z.string().trim().max(2000).optional(),
      // a member is a name, or { name, price } when that part costs something different (e.g. a Diary at £2 in a £3-a-card set)
      members: z.array(z.union([z.string().trim().min(1).max(80), z.object({ name: z.string().trim().min(1).max(80), price: money.optional() })])).max(30).optional(),
      requiresFullSet: z.boolean().optional(), variants: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      sizeBucket: z.enum(['XS', 'S', 'M', 'L', 'XL']).optional(), weightG: z.number().int().min(1).max(100000).nullable().optional(), paymentDeadline: date, closeDate: date, proxy: z.string().trim().max(80).nullable().optional(),
      kuji: z.object({ tiers: z.string().trim().max(200).optional(), lastOne: z.string().trim().max(160).optional(), prizes: prizeList.optional() }).optional(),
      purchaseLimit: z.number().int().min(1).max(9999).nullable().optional(), limitScope: z.enum(['item', 'option']).optional(), hidden: z.boolean().optional(), noEms: z.boolean().optional(), noCustoms: z.boolean().optional(), noProxy: z.boolean().optional(),          // hidden: not shown to joiners, and only the GOM can add claims to it; noEms / noCustoms: carries no EMS / customs when boxed
    }).parse(req.body);
    if (b.kuji && b.type !== 'normal') throw bad('Kuji pulls are an ordinary item priced per pull');
    if (b.priceTbc && b.price !== undefined) throw bad('Either enter a price or tick "price to be confirmed" — not both.');
    if (!b.priceTbc && b.price === undefined) throw bad('Enter a price, or tick "price to be confirmed".');
    const parts = (b.members || []).map((m) => (typeof m === 'string' ? { name: m, price: null } : { name: m.name, price: m.price ?? null }));
    if ((b.type === 'set' || b.type === 'independent') && !parts.length) throw bad('This item type needs a member list');
    if (new Set(parts.map((p) => p.name.toLowerCase())).size !== parts.length) throw bad('Each part needs its own name');
    if (parts.some((p) => p.price !== null) && b.type !== 'set' && b.type !== 'independent') throw bad('Member prices only apply to member sets and member items');          // a size of an independent item can have its own price
    if (b.requiresFullSet && b.type !== 'set') throw bad('"Every part must be claimed" only applies to sets');
    if (b.type === 'size' && !(b.variants || []).length) throw bad('Size items need at least one size');
    const id = await withTx(pool, (conn) => createItem(conn, req, orderId, b, parts));
    res.status(201).json({ id });
  }));

  // A SET FOR EVERY MEMBER (e.g. each member's pouch + photocard, both needed, nothing else depends on it): one small member set per member, all made together or not at all.
  // The part list is the same for every set (a name and a price each), "every part must be claimed" is on unless switched off, and the titles read "Bang Chan — Laptop pouch + photocard".
  app.post('/api/admin/orders/:id/paired-sets', requireAdmin, wrap(async (req, res) => {
    const orderId = Number(req.params.id);
    const b = z.object({
      title: z.string().trim().min(1).max(120), members: z.array(z.string().trim().min(1).max(40)).min(1).max(30),
      parts: z.array(z.object({ name: z.string().trim().min(1).max(80), price: money })).min(2, 'A pair needs at least two parts (for example pouch and photocard).').max(10),
      requiresFullSet: z.boolean().optional(), sizeBucket: z.enum(['XS', 'S', 'M', 'L', 'XL']).optional(), paymentDeadline: date, closeDate: date, proxy: z.string().trim().max(80).nullable().optional(),
    }).parse(req.body);
    if (new Set(b.members.map((m) => m.toLowerCase())).size !== b.members.length) throw bad('Each member can only be listed once.');
    if (new Set(b.parts.map((x) => x.name.toLowerCase())).size !== b.parts.length) throw bad('Each part needs its own name.');
    const ids = await withTx(pool, async (conn) => {
      const out = [];
      for (const member of b.members) {
        const item = { type: 'set', title: `${member} — ${b.title}`.slice(0, 160), price: b.parts[0].price, requiresFullSet: b.requiresFullSet !== false, sizeBucket: b.sizeBucket, paymentDeadline: b.paymentDeadline, closeDate: b.closeDate, proxy: b.proxy, pairGroup: b.title.slice(0, 160) };
        out.push(await createItem(conn, req, orderId, item, b.parts.map((x) => ({ name: x.name, price: x.price }))));
      }
      return out;
    });
    res.status(201).json({ ids });
  }));

  // Per-item proxy and pay-by date (blank = use the GO's).
  app.patch('/api/admin/items/:id', requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    let repriced = 0, memberRepriced = 0, renamed = [], memberPriced = [];
    const b = z.object({ paymentDeadline: date, closeDate: date, closed: z.boolean().optional(), proxy: z.string().trim().max(80).nullable().optional(), price: money.optional(), priceTbc: z.boolean().optional(), priceScope: z.enum(['newSets', 'all']).optional(), purchaseLimit: z.number().int().min(1).max(9999).nullable().optional(), memberLimits: z.array(z.object({ id: z.number().int().positive(), limit: z.number().int().min(1).max(9999).nullable() })).max(200).optional(), variantLimits: z.array(z.object({ id: z.number().int().positive(), limit: z.number().int().min(1).max(9999).nullable() })).max(200).optional(), limitScope: z.enum(['item', 'option']).optional(), hidden: z.boolean().optional(), noEms: z.boolean().optional(), noCustoms: z.boolean().optional(), weightG: z.number().int().min(1).max(100000).nullable().optional(), renameMembers: z.array(z.object({ id: z.number().int().positive(), name: z.string().trim().max(80) })).max(30).optional(), memberPrices: z.array(z.object({ id: z.number().int().positive(), price: money.nullable() })).max(30).optional(),  title: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(2000).nullable().optional(), noProxy: z.boolean().optional() }).parse(req.body);
    await withTx(pool, async (conn) => {
      const [[it]] = await conn.query('SELECT i.id, i.item_type, i.price, i.price_tbc, i.close_date, go.close_date AS go_close_date FROM items i JOIN group_orders go ON go.id = i.order_id WHERE i.id = ? FOR UPDATE', [id]);
      if (!it) throw notFound('No such item');
      // the purchase limit: a number (or null/blank = none) and what it counts. Lowering it never cancels anything already claimed — it only stops NEW claims.
      if (b.renameMembers?.length) {                                                                                 // fix a spelling: carried through to every claim, set slot and fixed claim already made
        if (!['independent', 'set'].includes(it.item_type)) throw bad('Only a member item or a member set has member names.', 'no_members');
        renamed = await renameMembers(conn, id, b.renameMembers);
        for (const c of renamed) await audit(conn, req.account.id, 'item.rename_member', 'item', id, { from: c.from, to: c.to, claims: c.claims });
      }
      if (b.memberPrices?.length) {                                                                                  // a size can have its own price (null = the item's price)
        if (!['independent', 'set'].includes(it.item_type)) throw bad('Only a member item or a member set has member prices.', 'no_members');
        memberPriced = await setMemberPrices(conn, id, b.memberPrices);
        for (const c of memberPriced) await audit(conn, req.account.id, 'item.member_price', 'item', id, { member: c.name, from: c.from, to: c.to });
      }
      if (b.memberLimits?.length || b.variantLimits?.length) {                                                       // a number for ONE option (washi tape: Green 3, Red 2). Lowering never cancels claims already made.
        const isSize = it.item_type === 'size', list = isSize ? b.variantLimits : b.memberLimits;
        if (!['independent', 'size'].includes(it.item_type) || !list?.length) throw bad('Only a member item or a size item can have a limit on each option.', 'no_options');
        for (const { id: oid, limit } of list) {
          const [[row]] = await conn.query(isSize ? 'SELECT id, label AS name FROM item_variants WHERE id = ? AND item_id = ?' : 'SELECT id, name FROM item_members WHERE id = ? AND item_id = ?', [oid, id]);
          if (!row) throw bad("That option isn't on this item.", 'no_such_option');
          await conn.query(`UPDATE ${isSize ? 'item_variants' : 'item_members'} SET qty_limit = ? WHERE id = ?`, [limit, oid]);
          await audit(conn, req.account.id, 'item.option_limit', 'item', id, { option: row.name, limit });
        }
      }
      if (b.weightG !== undefined) {                                                                                   // what ONE of these weighs, in grams — claims with no weight of their own use it (Warehouse, postage sharing)
        await conn.query('UPDATE items SET weight_g = ? WHERE id = ?', [b.weightG, id]);
        await audit(conn, req.account.id, 'item.weight', 'item', id, { weightG: b.weightG });
      }
      if (b.noEms !== undefined || b.noCustoms !== undefined) {                                                      // carries no EMS / customs when it is boxed (boxes already made keep what they used)
        await conn.query('UPDATE items SET no_ems = COALESCE(?, no_ems), no_customs = COALESCE(?, no_customs) WHERE id = ?', [b.noEms === undefined ? null : b.noEms ? 1 : 0, b.noCustoms === undefined ? null : b.noCustoms ? 1 : 0, id]);
        await audit(conn, req.account.id, 'item.box_ticks', 'item', id, { noEms: b.noEms, noCustoms: b.noCustoms });
      }
      if (b.noProxy !== undefined) {                                                                                 // ordered directly / on hand: never listed under "Log a proxy payment"
        const [[cur]] = await conn.query('SELECT no_proxy FROM items WHERE id = ?', [id]);
        if (!!cur.no_proxy !== b.noProxy) { await conn.query('UPDATE items SET no_proxy = ? WHERE id = ?', [b.noProxy ? 1 : 0, id]); await audit(conn, req.account.id, 'item.no_proxy', 'item', id, { noProxy: b.noProxy }); }          // (saving an item with the tick unchanged records nothing)
      }
      if (b.hidden !== undefined) {                                                                                  // hide it from joiners (or show it again). Claims already on it are untouched.
        await conn.query('UPDATE items SET hidden_from_public = ? WHERE id = ?', [b.hidden ? 1 : 0, id]);
        await audit(conn, req.account.id, b.hidden ? 'item.hide' : 'item.unhide', 'item', id, null);
      }
      if (b.purchaseLimit !== undefined || b.limitScope !== undefined) {
        const sets = [], vals = [];
        if (b.purchaseLimit !== undefined) { sets.push('purchase_limit = ?'); vals.push(b.purchaseLimit || null); }
        if (b.limitScope !== undefined) { sets.push('limit_scope = ?'); vals.push(hasOptions(it.item_type) && b.limitScope === 'option' ? 'option' : 'item'); }
        await conn.query(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
        await audit(conn, req.account.id, 'item.limit', 'item', id, { limit: b.purchaseLimit, scope: b.limitScope });
      }
      if (b.closeDate !== undefined) { checkItemCloseDate(b.closeDate, it.go_close_date); await conn.query('UPDATE items SET close_date = ? WHERE id = ?', [b.closeDate, id]); }
      if (b.closed !== undefined) {
        await conn.query('UPDATE items SET closed_by_hand = ? WHERE id = ?', [b.closed ? 1 : 0, id]);
        // reopening an item whose OWN closing date has already passed would otherwise leave it closed: clear that date too (unless you gave it a new one)
        if (!b.closed && b.closeDate === undefined && datePassed(it.close_date)) await conn.query('UPDATE items SET close_date = NULL WHERE id = ?', [id]);
      }
      if (b.closeDate !== undefined || b.closed !== undefined) await audit(conn, req.account.id, 'item.closing', 'item', id, { closeDate: b.closeDate, closed: b.closed });
      if (b.paymentDeadline !== undefined) await conn.query('UPDATE items SET payment_deadline = ? WHERE id = ?', [b.paymentDeadline, id]);
      if (b.proxy !== undefined) await conn.query('UPDATE items SET proxy_id = ? WHERE id = ?', [await proxyIdFor(conn, b.proxy), id]);
      // Price states: a real price, or "to be confirmed" (stored as a placeholder 0 that is never used). Entering a price on a TBC item confirms it.
      if (b.priceTbc === true && b.price !== undefined) throw bad('Either enter a price or tick "price to be confirmed" — not both.');
      if (b.priceTbc === false && b.price === undefined) throw bad('Enter the price to finish confirming it.');
      if (b.priceTbc !== undefined || b.price !== undefined) {
        const nextTbc = b.priceTbc === true, nextPrice = nextTbc ? 0 : b.price ?? it.price;
        const changed = nextTbc !== !!it.price_tbc || Math.round(nextPrice * 100) !== Math.round(it.price * 100);
        // An item with SETS: a set is bought at one price, so a new price must say where it applies. 'newSets': the sets already started keep the price they have (each is pinned at the old price) and only new sets get the new one;
        // 'all': every set follows the item again, and whatever isn't secured yet is re-priced. (Secured claims are never touched either way.)
        if (changed && it.item_type === 'set') {
          const [[sc]] = await conn.query("SELECT COUNT(*) AS n FROM item_sets WHERE item_id = ? AND admin_decision <> 'cancelled'", [id]);
          if (Number(sc.n)) {
            if (!b.priceScope) throw bad('This item already has sets. Choose whether the new price applies to new sets only (sets already started keep their price), or to everything that is not secured yet.', 'price_scope_needed');
            if (b.priceScope === 'newSets') { if (!it.price_tbc) await conn.query("UPDATE item_sets SET part_price = ? WHERE item_id = ? AND part_price IS NULL AND admin_decision <> 'cancelled'", [it.price, id]); }
            else await conn.query('UPDATE item_sets SET part_price = NULL WHERE item_id = ?', [id]);
          }
        }
        await conn.query('UPDATE items SET price = ?, price_tbc = ? WHERE id = ?', [nextPrice, nextTbc ? 1 : 0, id]);
        // The price is confirmed when a claim is SECURED. Until then a claim is only a request, so it follows the listing (or goes back to TBC);
        // once secured it keeps the price it was secured at. (A part with its own price in a mixed-price set keeps that.)
        if (changed) repriced = await repriceUnsecured(conn, id, nextTbc ? null : nextPrice);
      }
      // a member's own price changed (and the item's price didn't re-price already): unsecured claims on it follow; secured ones keep what they were secured at
      if (memberPriced.length) {
        if (!repriced) { const [[cur]] = await conn.query('SELECT price, price_tbc FROM items WHERE id = ?', [id]); await repriceUnsecured(conn, id, cur.price_tbc ? null : Number(cur.price)); }
        [[{ n: memberRepriced }]] = await conn.query("SELECT COUNT(*) AS n FROM claims WHERE item_id = ? AND status = 'requested' AND member_name IN (?)", [id, memberPriced.map((m) => m.name)]);         // only the claims on the sizes whose price changed
      }
      if (b.title !== undefined) await conn.query('UPDATE items SET title = ? WHERE id = ?', [b.title, id]);
      if (b.description !== undefined) await conn.query('UPDATE items SET description = ? WHERE id = ?', [b.description || null, id]);   // blank clears it
      await audit(conn, req.account.id, 'item.update', 'item', id, b);
    });
    res.json({ ok: true, repriced, memberRepriced, renamed, memberPriced });
  }));
}

// Re-prices every claim on this item that is still only a request. Claims are locked first (lowest id first) — the same order securing uses —
// so a price edit and a "secure" at the same moment can't tangle: whichever goes first wins cleanly, and a secured claim is never touched.
async function repriceUnsecured(conn, itemId, itemPrice) {          // itemPrice null = the item is now "to be confirmed"
  const [claims] = await conn.query("SELECT id, member_name, set_id, price_tbc FROM claims WHERE item_id = ? AND status = 'requested' ORDER BY id FOR UPDATE", [itemId]);
  if (!claims.length) return 0;
  const [parts] = await conn.query('SELECT name, price FROM item_members WHERE item_id = ?', [itemId]);
  const own = new Map(parts.filter((p) => p.price !== null).map((p) => [p.name, p.price]));
  const [setRows] = await conn.query('SELECT id, part_price FROM item_sets WHERE item_id = ? AND part_price IS NOT NULL', [itemId]);
  const ofSet = new Map(setRows.map((r) => [r.id, Number(r.part_price)]));                  // a set bought at its own price keeps it: a part costs its own price, else its SET's price, else the item's
  const [was] = await conn.query("SELECT claim_id, cost, markup_pct FROM claim_costs WHERE category = 'initials' AND claim_id IN (?)", [claims.map((c) => c.id)]);
  const before = new Map(was.map((r) => [r.claim_id, Math.round(Number(r.cost) * 100)]));
  const pctOf = new Map(was.map((r) => [r.claim_id, r.markup_pct === null ? 0 : Number(r.markup_pct)]));          // each claim keeps the markup it was charged at
  let moved = 0;                                                                               // only the claims whose price really changed are counted (a set kept at its old price isn't "re-priced")
  const byPrice = new Map();
  for (const c of claims) {
    const base = own.get(c.member_name) ?? ofSet.get(c.set_id) ?? itemPrice, price = base === null ? null : withMarkup(base, pctOf.get(c.id));
    const key = price === null ? 'tbc' : String(price); if (!byPrice.has(key)) byPrice.set(key, { price, ids: [] }); byPrice.get(key).ids.push(c.id);
    if ((before.get(c.id) ?? 0) !== Math.round((price ?? 0) * 100) || !!c.price_tbc !== (price === null)) moved += 1;
  }
  for (const { price, ids } of byPrice.values()) {
    await conn.query("UPDATE claim_costs SET cost = ? WHERE category = 'initials' AND claim_id IN (?)", [price ?? 0, ids]);
    await conn.query('UPDATE claims SET price_tbc = ? WHERE id IN (?)', [price === null ? 1 : 0, ids]);
  }
  return moved;
}
