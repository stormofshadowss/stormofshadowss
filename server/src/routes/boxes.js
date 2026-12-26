import { stampFeeDue } from '../lib/due.js';
import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { withTx, withRollback } from '../db.js';
import { removeFromBox } from '../lib/removals.js';
import { bad, conflict, notFound } from '../errors.js';
import { lockJoiner, sweepCredit, reduceCost } from '../lib/ledger.js';
import { boxSplit, splitCustoms } from '../lib/box.js';
import { round2, splitAmount } from '../lib/money.js';

const ARRIVED = 'arrived at proxy / warehouse';
const money = z.number().min(0).max(100000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');
// A box can hold a lot of small things (a bag of photocards is dozens of items): up to 1000 at once. Past that, split it into two boxes.
export const MAX_BOX_ITEMS = 1000;
const TOO_MANY = `A box can hold at most ${MAX_BOX_ITEMS} items — split it into two boxes.`;
const ids = z.array(z.number().int().positive()).min(1).max(MAX_BOX_ITEMS, TOO_MANY);
const PRICE = "(SELECT ROUND(cost / (1 + COALESCE(markup_pct, 0) / 100), 2) FROM claim_costs WHERE claim_id = c.id AND category = 'initials')";          // the goods' real value (cost price), for customs

export function boxRoutes(app, { pool }) {
  const admin = [requireAdmin];

  // Items that have reached the proxy/warehouse and can go into a box.
  app.get('/api/admin/boxes/candidates', admin, wrap(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT c.id AS claimId, j.instagram_handle AS handle, c.label, COALESCE(go.title, 'Shop (on hand)') AS orderTitle,
              COALESCE(c.weight_g, it.weight_g) AS weightG, c.weight_g AS ownWeightG, it.weight_g AS itemWeightG, c.size_bucket AS size, ${PRICE} AS price, COALESCE(it.no_ems, 0) AS noEms, COALESCE(it.no_customs, 0) AS noCustoms
         FROM claims c JOIN joiners j ON j.id = c.joiner_id LEFT JOIN group_orders go ON go.id = c.order_id LEFT JOIN items it ON it.id = c.item_id
        WHERE c.status = 'confirmed' AND c.pipeline = ? AND c.box_id IS NULL ORDER BY go.id, j.instagram_handle, c.id`, [ARRIVED]);
    res.json({ candidates: rows.map((c) => ({ ...c, noEms: !!c.noEms, noCustoms: !!c.noCustoms })) });
  }));

  // Loads and checks the items for a box. Locks the people first, then the claims (the order every money flow uses).
  async function loadItems(conn, claimIds, lock) {
    const sorted = [...new Set(claimIds)].sort((a, b) => a - b);
    if (lock) {
      const [who] = await conn.query('SELECT DISTINCT joiner_id FROM claims WHERE id IN (?) ORDER BY joiner_id', [sorted]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
    }
    const [rows] = await conn.query(
      `SELECT c.id, c.joiner_id AS joinerId, c.status, c.pipeline, c.box_id AS boxId, COALESCE(c.weight_g, it.weight_g) AS weight, c.size_bucket AS size, c.label, ${PRICE} AS price, COALESCE(it.no_ems, 0) AS noEms, COALESCE(it.no_customs, 0) AS noCustoms
         FROM claims c LEFT JOIN items it ON it.id = c.item_id WHERE c.id IN (?) ORDER BY c.id ${lock ? 'FOR UPDATE' : ''}`, [sorted]);
    if (rows.length !== sorted.length) throw notFound('One of those items doesn\'t exist');
    const notOk = rows.filter((r) => r.status !== 'confirmed' || r.pipeline !== ARRIVED || r.boxId);
    if (notOk.length) throw conflict(`Not ready to box (it must have arrived at the proxy and not be in a box already): ${notOk.map((r) => r.label).join(', ')}`, 'not_boxable');
    return rows.map((r) => ({ ...r, noEms: !!r.noEms, noCustoms: !!r.noCustoms }));
  }
  const dueDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();                           // when the EMS / customs fees are due (the GOM picks it)
  const splitBody = z.object({ claimIds: ids, emsTotal: money.optional(),   // optional: a box can be made before the EMS quote is known (add it later with POST /boxes/:id/ems)
     customsTotal: money.optional(), totalWeightG: z.number().int().min(0).max(1_000_000).optional(), dueDate,
    exclusions: z.array(z.object({ claimId: z.number().int().positive(), noEms: z.boolean().optional(), noCustoms: z.boolean().optional() })).max(1000).optional() });   // per-box: change an item's standing "no EMS" / "no customs" for THIS box
  // the item's standing ticks, changed where the GOM changed them for this box
  const withExclusions = (items, b) => items.map((it) => { const o = b.exclusions?.find((e) => e.claimId === it.id); return { ...it, noEms: o?.noEms ?? it.noEms, noCustoms: o?.noCustoms ?? it.noCustoms }; });
  const splitFor = (items, b) => boxSplit(items, { emsTotal: b.emsTotal || 0, customsTotal: b.customsTotal || 0, boxTotal: b.totalWeightG || 0 });

  // What the split WOULD be, before anything is saved.
  app.post('/api/admin/boxes/preview', admin, wrap(async (req, res) => {
    const b = splitBody.parse(req.body);
    const items = withExclusions(await withTx(pool, (conn) => loadItems(conn, b.claimIds, false)), b);
    const s = splitFor(items, b);
    res.json({ note: s.note, rows: items.map((it, i) => ({ claimId: it.id, label: it.label, weightUsedG: Math.round(s.weights[it.id]), estimated: !it.weight, noEms: it.noEms, noCustoms: it.noCustoms, emsShare: s.emsShares[i], customsShare: s.customsShares[i] })) });
  }));

  // Create a box: the EMS (and customs, if known) are added to each item's costs, and they all move to "shipping requested". The EMS can be left out and added later — the box then shows as "waiting for EMS" (EMS total 0) and the joiners see their items are boxed.
  app.post('/api/admin/boxes', admin, wrap(async (req, res) => {
    const b = splitBody.extend({ trackingId: z.string().trim().max(80).optional() }).parse(req.body);
    const out = await withTx(pool, async (conn) => {
      const items = withExclusions(await loadItems(conn, b.claimIds, true), b);
      const s = splitFor(items, b);
      const [box] = await conn.query('INSERT INTO boxes (tracking_id, ems_total, customs_total, total_weight_g, status) VALUES (?,?,?,?,?)',
        [b.trackingId || null, b.emsTotal || 0, b.customsTotal || 0, b.totalWeightG || null, 'shipping_requested']);
      for (const [i, it] of items.entries()) {
        await conn.query('INSERT INTO box_items (box_id, claim_id, weight_used_g, ems_share, customs_share, ems_excluded, customs_excluded) VALUES (?,?,?,?,?,?,?)', [box.insertId, it.id, Math.round(s.weights[it.id]), s.emsShares[i], s.customsShares[i], it.noEms ? 1 : 0, it.noCustoms ? 1 : 0]);        // what was used is remembered, so customs added later is split the same way
        await conn.query("UPDATE claim_costs SET cost = ROUND(cost + ? * (1 + COALESCE(markup_pct, 0) / 100), 2) WHERE claim_id = ? AND category = 'ems'", [s.emsShares[i], it.id]);
        if (s.customsShares[i] > 0) await conn.query("UPDATE claim_costs SET cost = ROUND(cost + ? * (1 + COALESCE(markup_pct, 0) / 100), 2) WHERE claim_id = ? AND category = 'customs'", [s.customsShares[i], it.id]);
        if (s.emsShares[i] > 0) await stampFeeDue(conn, it.id, 'ems', b.dueDate);
        if (s.customsShares[i] > 0) await stampFeeDue(conn, it.id, 'customs', b.dueDate);
        await conn.query("UPDATE claims SET pipeline = 'shipping requested', box_id = ? WHERE id = ?", [box.insertId, it.id]);
      }
      for (const jid of [...new Set(items.map((i) => i.joinerId))].sort((x, y) => x - y)) await sweepCredit(conn, jid);   // credit meets the new costs
      await audit(conn, req.account.id, 'box.create', 'box', box.insertId, { items: items.length, ems: b.emsTotal || 0 });
      return { id: box.insertId, items: items.length, note: s.note };
    });
    res.status(201).json({ ok: true, ...out });
  }));

  async function boxesWithItems(where, params) {
    const [boxes] = await pool.query(`SELECT id, tracking_id AS trackingId, ems_total AS emsTotal, customs_total AS customsTotal, total_weight_g AS totalWeightG, status, created_at AS createdAt FROM boxes ${where} ORDER BY id DESC LIMIT 500`, params);
    if (!boxes.length) return [];
    const [items] = await pool.query(
      `SELECT bi.box_id, bi.claim_id AS claimId, j.instagram_handle AS handle, c.label, c.pipeline, bi.weight_used_g AS weightUsedG, bi.ems_share AS emsShare, bi.customs_share AS customsShare, bi.ems_excluded AS emsExcluded, bi.customs_excluded AS customsExcluded, bi.item_status AS itemStatus, COALESCE(go.title, 'Shop (on hand)') AS orderTitle
         FROM box_items bi JOIN claims c ON c.id = bi.claim_id JOIN joiners j ON j.id = c.joiner_id LEFT JOIN group_orders go ON go.id = c.order_id WHERE bi.box_id IN (?) ORDER BY bi.claim_id`, [boxes.map((x) => x.id)]);
    return boxes.map((x) => {
      const its = items.filter((i) => i.box_id === x.id).map(({ box_id, ...rest }) => ({ ...rest, emsExcluded: !!rest.emsExcluded, customsExcluded: !!rest.customsExcluded }));
      // done with once it has arrived and every item has been checked as ready
      return { ...x, items: its, archived: x.status === 'arrived' && its.length > 0 && its.every((i) => i.itemStatus === 'ready') };
    });
  }

  app.get('/api/admin/boxes', admin, wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase().replace(/^@/, '');
    let list = await boxesWithItems('', []);
    if (q) list = list.filter((x) => [String(x.id), x.trackingId || '', ...x.items.flatMap((i) => [i.handle, i.label])].join(' ').toLowerCase().includes(q));
    res.json({ boxes: list });
  }));

  app.patch('/api/admin/boxes/:id', admin, wrap(async (req, res) => {
    const { trackingId } = z.object({ trackingId: z.string().trim().max(80) }).parse(req.body);
    const [r] = await pool.query('UPDATE boxes SET tracking_id = ? WHERE id = ?', [trackingId || null, Number(req.params.id)]);
    if (r.affectedRows !== 1) throw notFound('No such box');
    res.json({ ok: true });
  }));

  // Moving a box along: its items follow.
  const advance = (name, from, to, itemPipeline) => app.post(`/api/admin/boxes/:id/${name}`, admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[bx]] = await conn.query('SELECT status FROM boxes WHERE id = ? FOR UPDATE', [id]);
      if (!bx) throw notFound('No such box');
      if (bx.status !== from) throw conflict(`That box is ${bx.status.replace('_', ' ')}, so it can't be marked ${name === 'enroute' ? 'en route' : name}`, 'bad_state');
      if (to === 'enroute') {                                    // a box can't leave without its EMS — nobody would be charged for it
        const [[e]] = await conn.query('SELECT ems_total FROM boxes WHERE id = ?', [id]);
        if (!(Number(e.ems_total) > 0)) throw conflict("This box has no EMS total yet — add it first so everyone is charged their share, then mark it en route.", 'ems_missing');
      }
      await conn.query('UPDATE boxes SET status = ? WHERE id = ?', [to, id]);
      await conn.query('UPDATE claims SET pipeline = ? WHERE id IN (SELECT claim_id FROM box_items WHERE box_id = ?)', [itemPipeline, id]);
      if (to === 'arrived') await conn.query("UPDATE box_items SET item_status = 'pending' WHERE box_id = ?", [id]);
      await audit(conn, req.account.id, `box.${name}`, 'box', id);
    });
    res.json({ ok: true });
  }));
  advance('enroute', 'shipping_requested', 'enroute', 'enroute to GOM');
  advance('arrived', 'enroute', 'arrived', 'arrived at GOM');

  // After it arrives: tick what's actually fine (it becomes ready to pack, which starts its storage clock); anything you leave
  // unticked stays at "checking parcel". Can be run again later as problems get sorted.
  app.post('/api/admin/boxes/:id/ready', admin, wrap(async (req, res) => {
    const b = z.object({ ready: z.array(z.number().int().positive()).max(MAX_BOX_ITEMS, TOO_MANY), checking: z.array(z.number().int().positive()).max(MAX_BOX_ITEMS, TOO_MANY) }).parse(req.body);
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[bx]] = await conn.query('SELECT status FROM boxes WHERE id = ? FOR UPDATE', [id]);
      if (!bx) throw notFound('No such box');
      if (bx.status !== 'arrived') throw conflict('Mark the box as arrived before checking its items', 'bad_state');
      const [mine] = await conn.query('SELECT claim_id FROM box_items WHERE box_id = ?', [id]);
      const inBox = new Set(mine.map((m) => m.claim_id));
      if ([...b.ready, ...b.checking].some((c) => !inBox.has(c))) throw notFound('One of those items is not in this box');
      // never move something backwards once it has gone on to packing
      const live = "pipeline IN ('arrived at GOM', 'checking parcel', 'ready to pack / on hand')";
      if (b.ready.length) {
        await conn.query("UPDATE box_items SET item_status = 'ready' WHERE box_id = ? AND claim_id IN (?)", [id, b.ready]);
        await conn.query(`UPDATE claims SET pipeline = 'ready to pack / on hand', ready_to_pack_date = COALESCE(ready_to_pack_date, CURDATE()) WHERE id IN (?) AND ${live}`, [b.ready]);
      }
      if (b.checking.length) {
        await conn.query("UPDATE box_items SET item_status = 'checking' WHERE box_id = ? AND claim_id IN (?)", [id, b.checking]);
        await conn.query(`UPDATE claims SET pipeline = 'checking parcel' WHERE id IN (?) AND ${live}`, [b.checking]);
      }
      await audit(conn, req.account.id, 'box.ready', 'box', id, { ready: b.ready.length, checking: b.checking.length });
    });
    res.json({ ok: true });
  }));

  // The EMS quote often arrives a day or more AFTER the box was made. Adding it splits it by the weights remembered from when the box was made, as a CHANGE from whatever was added
  // before — so the first time adds it, and correcting it later is safe (anyone who has paid more than their new share gets the difference as credit).
  app.post('/api/admin/boxes/:id/ems', admin, wrap(async (req, res) => {
    const { emsTotal, dueDate: emsDue } = z.object({ emsTotal: money, dueDate }).parse(req.body);
    if (!(emsTotal > 0)) throw bad('Enter an EMS total first.', 'ems_required');
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[bx]] = await conn.query('SELECT id FROM boxes WHERE id = ?', [id]);
      if (!bx) throw notFound('No such box');
      const [who] = await conn.query('SELECT DISTINCT c.joiner_id FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY c.joiner_id', [id]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
      await conn.query('SELECT id FROM boxes WHERE id = ? FOR UPDATE', [id]);
      const [items] = await conn.query('SELECT bi.claim_id AS id, bi.ems_share AS old, bi.ems_excluded AS noEms, bi.weight_used_g AS w, c.joiner_id AS joinerId FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY bi.claim_id', [id]);
      const weights = items.map((i) => (i.noEms ? 0 : Number(i.w) || 0));
      if (weights.every((w) => !(w > 0))) throw conflict('Every item in this box is set to carry no EMS — nothing to share it across.', 'no_ems_carrier');
      const shares = splitAmount(emsTotal, weights);
      for (const [i, it] of items.entries()) {
        const delta = round2(shares[i] - Number(it.old));
        if (delta > 0) await conn.query("UPDATE claim_costs SET cost = ROUND(cost + ? * (1 + COALESCE(markup_pct, 0) / 100), 2) WHERE claim_id = ? AND category = 'ems'", [delta, it.id]);
        if (shares[i] > 0 && (delta > 0 || emsDue)) await stampFeeDue(conn, it.id, 'ems', emsDue);
        if (delta < 0) await reduceCost(conn, it.joinerId, it.id, 'ems', -delta, 'EMS reduced', 'EMS correction');
        await conn.query('UPDATE box_items SET ems_share = ? WHERE box_id = ? AND claim_id = ?', [shares[i], id, it.id]);
      }
      await conn.query('UPDATE boxes SET ems_total = ? WHERE id = ?', [emsTotal, id]);
      for (const jid of [...new Set(items.map((i) => i.joinerId))].sort((x, y) => x - y)) await sweepCredit(conn, jid);
      await audit(conn, req.account.id, 'box.ems', 'box', id, { emsTotal });
    });
    res.json({ ok: true });
  }));

  // Customs often arrives long after the box. Same value-based split as at creation, applied as a CHANGE from whatever was added
  // before — so it works the same five minutes or five months later, and correcting it later is safe.
  app.post('/api/admin/boxes/:id/customs', admin, wrap(async (req, res) => {
    const { customsTotal, dueDate: customsDue } = z.object({ customsTotal: money, dueDate }).parse(req.body);
    if (!(customsTotal > 0)) throw bad('Enter a customs total first.', 'customs_required');
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[bx]] = await conn.query('SELECT id FROM boxes WHERE id = ?', [id]);
      if (!bx) throw notFound('No such box');
      const [who] = await conn.query('SELECT DISTINCT c.joiner_id FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY c.joiner_id', [id]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
      await conn.query('SELECT id FROM boxes WHERE id = ? FOR UPDATE', [id]);
      const [items] = await conn.query(`SELECT bi.claim_id AS id, bi.customs_share AS old, bi.customs_excluded AS noCustoms, c.joiner_id AS joinerId, ${PRICE} AS price FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY bi.claim_id`, [id]);
      const shares = splitCustoms(items.map((i) => ({ ...i, noCustoms: !!i.noCustoms })), customsTotal);          // the same rule as when the box was made (items that carry no customs stay at nothing)
      for (const [i, it] of items.entries()) {
        const delta = round2(shares[i] - it.old);
        if (delta > 0) await conn.query("UPDATE claim_costs SET cost = ROUND(cost + ? * (1 + COALESCE(markup_pct, 0) / 100), 2) WHERE claim_id = ? AND category = 'customs'", [delta, it.id]);
        if (shares[i] > 0 && (delta > 0 || customsDue)) await stampFeeDue(conn, it.id, 'customs', customsDue);
        if (delta < 0) await reduceCost(conn, it.joinerId, it.id, 'customs', -delta, 'Customs reduced', 'Customs correction');   // paid beyond the new figure becomes credit
        await conn.query('UPDATE box_items SET customs_share = ? WHERE box_id = ? AND claim_id = ?', [shares[i], id, it.id]);
      }
      await conn.query('UPDATE boxes SET customs_total = ? WHERE id = ?', [customsTotal, id]);
      for (const jid of [...new Set(items.map((i) => i.joinerId))].sort((x, y) => x - y)) await sweepCredit(conn, jid);
      await audit(conn, req.account.id, 'box.customs', 'box', id, { customsTotal });
    });
    res.json({ ok: true });
  }));

  // SEE AND ADJUST THE SPLIT OF A BOX THAT IS ALREADY MADE. Each item can be given a different weight (EMS follows weight) and ticked "no EMS" / "no customs" (customs follows item value, so a tick is
  // how you adjust it). The box's EMS and customs totals are then shared out again and applied as a CHANGE from what each item already carries — anyone who has paid more than their new share gets the
  // difference back as credit, as with the totals. The weight is also saved on the item itself, so a later "remove from box" re-split keeps it. `preview: true` returns the new split and changes nothing.
  const resplitBody = z.object({ preview: z.boolean().optional(), items: z.array(z.object({ claimId: z.number().int().positive(), weightG: z.number().int().min(1).max(1000000).optional(), noEms: z.boolean().optional(), noCustoms: z.boolean().optional() })).max(MAX_BOX_ITEMS) });
  app.post('/api/admin/boxes/:id/resplit', admin, wrap(async (req, res) => {
    const b = resplitBody.parse(req.body), id = Number(req.params.id);
    const run = async (conn) => {
      const [[bx]] = await conn.query('SELECT ems_total AS emsTotal, customs_total AS customsTotal FROM boxes WHERE id = ?', [id]);
      if (!bx) throw notFound('No such box');
      const [who] = await conn.query('SELECT DISTINCT c.joiner_id FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY c.joiner_id', [id]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
      await conn.query('SELECT id FROM boxes WHERE id = ? FOR UPDATE', [id]);
      const [items] = await conn.query(`SELECT bi.claim_id AS id, bi.weight_used_g AS w, bi.ems_share AS oldEms, bi.customs_share AS oldCustoms, bi.ems_excluded AS noEms, bi.customs_excluded AS noCustoms, c.joiner_id AS joinerId, c.label, ${PRICE} AS price FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY bi.claim_id`, [id]);
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const ch of b.items) if (!byId.has(ch.claimId)) throw bad('One of those items is not in this box.', 'not_in_box');
      for (const it of items) {
        const ch = b.items.find((x) => x.claimId === it.id) || {};
        it.w = ch.weightG ?? Number(it.w) ?? 0; it.noEms = ch.noEms ?? !!it.noEms; it.noCustoms = ch.noCustoms ?? !!it.noCustoms; it.weightChanged = ch.weightG != null;
      }
      const emsW = items.map((i) => (i.noEms ? 0 : Number(i.w) || 0));
      if (bx.emsTotal > 0 && emsW.every((w) => !(w > 0))) throw conflict('Every item in this box is set to carry no EMS — untick at least one, or the EMS has nowhere to go.', 'no_ems_carrier');
      const emsShares = splitAmount(Number(bx.emsTotal) || 0, emsW), customsShares = splitCustoms(items, Number(bx.customsTotal) || 0);
      for (const [i, it] of items.entries()) {
        for (const [cat, shares, old, label] of [['ems', emsShares, it.oldEms, 'EMS'], ['customs', customsShares, it.oldCustoms, 'Customs']]) {
          const delta = round2(shares[i] - Number(old));
          if (delta > 0) { await conn.query('UPDATE claim_costs SET cost = ROUND(cost + ? * (1 + COALESCE(markup_pct, 0) / 100), 2) WHERE claim_id = ? AND category = ?', [delta, it.id, cat]); await stampFeeDue(conn, it.id, cat, null); }
          if (delta < 0) await reduceCost(conn, it.joinerId, it.id, cat, -delta, `${label} re-shared`, `${label} correction`);
        }
        await conn.query('UPDATE box_items SET weight_used_g = ?, ems_share = ?, customs_share = ?, ems_excluded = ?, customs_excluded = ? WHERE box_id = ? AND claim_id = ?', [Math.round(it.w), emsShares[i], customsShares[i], it.noEms ? 1 : 0, it.noCustoms ? 1 : 0, id, it.id]);
        if (it.weightChanged) await conn.query('UPDATE claims SET weight_g = ? WHERE id = ?', [Math.round(it.w), it.id]);
      }
      for (const jid of [...new Set(items.map((i) => i.joinerId))].sort((x, y) => x - y)) await sweepCredit(conn, jid);
      await audit(conn, req.account.id, 'box.resplit', 'box', id, { items: b.items.length });
      return { rows: items.map((it, i) => ({ claimId: it.id, label: it.label, weightUsedG: Math.round(it.w), noEms: !!it.noEms, noCustoms: !!it.noCustoms, emsShare: emsShares[i], customsShare: customsShares[i], oldEmsShare: Number(it.oldEms), oldCustomsShare: Number(it.oldCustoms) })) };
    };
    if (b.preview) return res.json({ preview: true, ...(await withRollback(pool, run)) });
    res.json({ ok: true, ...(await withTx(pool, run)) });
  }));

  // Undo a box (until it has arrived): the EMS and customs it added come off again — anything already paid towards them returns as credit —
  // and its items go back to "arrived at proxy / warehouse".
  app.delete('/api/admin/boxes/:id', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[bx0]] = await conn.query('SELECT status FROM boxes WHERE id = ?', [id]);
      if (!bx0) throw notFound('No such box');
      const [who] = await conn.query('SELECT DISTINCT c.joiner_id FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY c.joiner_id', [id]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
      const [[bx]] = await conn.query('SELECT status FROM boxes WHERE id = ? FOR UPDATE', [id]);
      if (bx.status === 'arrived') throw conflict("A box that has arrived can't be undone — its items are already being checked.", 'bad_state');
      const [items] = await conn.query('SELECT bi.claim_id AS id, bi.ems_share AS ems, bi.customs_share AS customs, c.joiner_id AS joinerId FROM box_items bi JOIN claims c ON c.id = bi.claim_id WHERE bi.box_id = ? ORDER BY bi.claim_id', [id]);
      for (const it of items) {
        if (it.ems > 0) await reduceCost(conn, it.joinerId, it.id, 'ems', it.ems, 'EMS removed — box undone', 'Box undone');
        if (it.customs > 0) await reduceCost(conn, it.joinerId, it.id, 'customs', it.customs, 'Customs removed — box undone', 'Box undone');
        await conn.query("UPDATE claims SET pipeline = ?, box_id = NULL WHERE id = ?", [ARRIVED, it.id]);
      }
      await conn.query('DELETE FROM boxes WHERE id = ?', [id]);       // its box_items go with it
      await audit(conn, req.account.id, 'box.undo', 'box', id, { items: items.length });
    });
    res.json({ ok: true });
  }));

  // Take one item out of a box it was marked as being in by mistake (works before or after the box arrives). The box's EMS and customs totals are shared out again among what's left; the item goes back to the stage you pick.
  // `preview: true` shows what would happen and changes nothing.
  app.post('/api/admin/boxes/:id/remove-item', admin, wrap(async (req, res) => {
    const b = z.object({ claimId: z.number().int().positive(), stage: z.string().max(60).optional(), preview: z.boolean().optional() }).parse(req.body);
    const run = (conn) => removeFromBox(conn, { boxId: Number(req.params.id), claimId: b.claimId, stage: b.stage, adminId: req.account.id });
    if (b.preview) return res.json({ preview: true, ...(await withRollback(pool, run)) });
    res.json({ ok: true, ...(await withTx(pool, run)) });
  }));
}
