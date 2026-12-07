import { storageDeadlineOf, storageStatusOf } from '../lib/storage.js';
import { NOTIFY_EVENTS, EVENT_KEYS, offSet, offString, optInString } from '../lib/notify-events.js';
import { CANCEL_NOTICE_DAYS } from '../lib/cancel-order.js';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { wrap } from '../lib/http.js';
import { requireLogin, audit } from '../auth.js';
import { withTx } from '../db.js';
import { shareAddress } from '../lib/address-share.js';
import { bad, conflict, forbidden, notFound, HttpError } from '../errors.js';
import { resolveJoiner } from '../lib/joiner.js';
import { owedInScope, owingPlan, lockJoiner, creditBalance } from '../lib/ledger.js';
import { queuePosition, markParcelReceived, applyFee, feeDueOf, PAUSE_KEEPS_PLACE_DAYS } from '../lib/parcels.js';
import { trackingUrl } from '../lib/tracking.js';
import { validateShippable, inviteCompanions, acceptCompanion, declineCompanion, withdrawInvitation, leaveParcel } from '../lib/combine.js';
import { feeModeOf } from '../lib/parcels.js';
import { CATS, round2 } from '../lib/money.js';

const READY = 'ready to pack / on hand';
const twoDp = (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
// Most items one request may name (a parcel, a payment, adding to a parcel). Not meant to be reachable by a real person — it only stops a runaway request from naming millions of ids.
const MAX_CLAIMS = 1000;

// "@a, @b @c" or ["@a", "@b"] → the handles named
const handlesOf = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map((h) => h.trim()).filter(Boolean);

export function meRoutes(app, { pool }) {
  const auth = [requireLogin];

  // The landing page numbers: what you owe by category, credit, and each GO's claims.
  // A person's handles: all of them, or the one asked for (?handle=@x). ?handle=all means every handle together (read-only views).
  const accountHandles = async (accountId) => (await pool.query('SELECT id, instagram_handle AS handle, is_blocked AS blocked FROM joiners WHERE account_id = ? AND account_deleted_at IS NULL ORDER BY id', [accountId]))[0];
  const scopeOf = async (req) => {
    const all = await accountHandles(req.account.id);
    if (!all.length) throw new HttpError(403, 'Link your Instagram handle first', 'no_handle');
    if (String(req.query.handle || '').trim().toLowerCase() === 'all' && !all.some((h) => h.handle === 'all')) return { all: true, joiners: all };
    return { all: false, joiners: [await resolveJoiner(pool, req)] };
  };

  async function summaryOf(joiner, today) {
    const [claims] = await pool.query(
      `SELECT c.id, c.label, c.status, c.pipeline, c.order_id, c.is_fixed, c.received_date, c.split_share, c.price_tbc, c.size_bucket, c.ready_to_pack_date, c.storage_deadline_override,
              go.title AS order_title, COALESCE(c.pay_by, i.payment_deadline, go.payment_deadline) AS pay_by
         FROM claims c LEFT JOIN group_orders go ON go.id = c.order_id LEFT JOIN items i ON i.id = c.item_id
        WHERE c.joiner_id = ? AND c.status <> 'cancelled' ORDER BY c.id`, [joiner.id]);
    const costs = claims.length ? (await pool.query('SELECT claim_id, category, cost, paid, paid_date, due_date FROM claim_costs WHERE claim_id IN (?)', [claims.map((c) => c.id)]))[0] : [];
    const asks = claims.length ? (await pool.query('SELECT id, claim_id, status, reason, decision_note, requested_at, decided_at FROM cancel_requests WHERE claim_id IN (?) ORDER BY id', [claims.map((c) => c.id)]))[0] : [];
    const owed = Object.fromEntries(CATS.map((c) => [c, 0]));
    const orders = new Map();
    for (const c of claims) {
      const lines = Object.fromEntries(costs.filter((x) => x.claim_id === c.id).map((x) => [x.category, { cost: x.cost, paid: x.paid, paidDate: x.paid_date, due: (x.category === 'initials' ? c.pay_by : x.due_date) || null }]));        // each line's own due date: the item cost follows the claim's pay-by, a FEE has its own
      const claimOwed = c.status === 'confirmed' ? round2(CATS.reduce((s, cat) => s + Math.max(0, (lines[cat]?.cost || 0) - (lines[cat]?.paid || 0)), 0)) : 0;
      if (c.status === 'confirmed') for (const cat of CATS) owed[cat] = round2(owed[cat] + Math.max(0, (lines[cat]?.cost || 0) - (lines[cat]?.paid || 0)));
      // "overdue" is worked out LINE by LINE: a fee added today is never overdue because of an old item date
      const owingOf = (cat) => Math.max(0, (lines[cat]?.cost || 0) - (lines[cat]?.paid || 0));
      const lateOf = (cat) => c.status === 'confirmed' && owingOf(cat) > 0.004 && !!lines[cat]?.due && lines[cat].due < today;
      for (const cat of CATS) if (lines[cat]) lines[cat].overdue = lateOf(cat);
      const overdueOwed = round2(CATS.reduce((s, cat) => s + (lateOf(cat) ? owingOf(cat) : 0), 0));
      const dues = CATS.filter((cat) => c.status === 'confirmed' && owingOf(cat) > 0.004 && lines[cat]?.due).map((cat) => lines[cat].due).sort(), lateDues = CATS.filter(lateOf).map((cat) => lines[cat].due).sort();
      // the STORAGE DEADLINE: only for an item that is ready to pack (the client hides it once the item is in a parcel)
      const storageDeadline = c.status === 'confirmed' && c.pipeline === 'ready to pack / on hand' ? storageDeadlineOf({ size: c.size_bucket, readyDate: c.ready_to_pack_date, override: c.storage_deadline_override }) : null;
      const key = c.order_id || 0;
      if (!orders.has(key)) orders.set(key, { id: c.order_id, title: c.order_title || 'Shop (on hand)', owed: 0, claims: [] });
      const o = orders.get(key);
      o.owed = round2(o.owed + claimOwed);
      o.claims.push({
        id: c.id, handle: joiner.handle, label: c.label, status: c.status, pipeline: c.pipeline, isFixed: !!c.is_fixed, receivedDate: c.received_date, splitShare: c.split_share, priceTbc: !!c.price_tbc,
        payBy: claimOwed > 0 ? (lateDues[0] || dues[0] || null) : null, storageDeadline, storageStatus: storageStatusOf(storageDeadline, today), overdue: overdueOwed > 0, overdueOwed, owed: claimOwed, costs: lines,
        cancelRequest: (() => { const last = asks.filter((a) => a.claim_id === c.id).at(-1); return last && ['pending', 'declined'].includes(last.status) ? { id: last.id, status: last.status, reason: last.reason, note: last.decision_note, requestedAt: last.requested_at, decidedAt: last.decided_at } : null; })(),
      });
    }
    return { handle: joiner.handle, owed: { ...owed, total: round2(CATS.reduce((s, c) => s + owed[c], 0)) }, credit: await creditBalance(pool, joiner.id), orders: [...orders.values()] };
  }

  app.get('/api/my/summary', auth, wrap(async (req, res) => {
    const scope = await scopeOf(req);
    const [[{ today }]] = await pool.query('SELECT CURDATE() AS today');
    const parts = []; for (const j of scope.joiners) parts.push(await summaryOf(j, today));
    if (!scope.all) return res.json(parts[0]);
    // every handle together: the totals are the sums, the orders are merged (each claim still says which handle it belongs to), and each handle's own figures are listed
    const owed = Object.fromEntries(CATS.map((c) => [c, round2(parts.reduce((n, p) => n + p.owed[c], 0))]));
    const orders = new Map();
    for (const p of parts) for (const o of p.orders) {
      const key = o.id || 0; if (!orders.has(key)) orders.set(key, { id: o.id, title: o.title, owed: 0, claims: [] });
      const m = orders.get(key); m.owed = round2(m.owed + o.owed); m.claims.push(...o.claims);
    }
    for (const o of orders.values()) o.claims.sort((a, b) => a.id - b.id);
    res.json({ handle: 'all', handles: parts.map((p) => ({ handle: p.handle, owed: p.owed.total, credit: p.credit })), owed: { ...owed, total: round2(CATS.reduce((n, c) => n + owed[c], 0)) },
      credit: round2(parts.reduce((n, p) => n + p.credit, 0)), orders: [...orders.values()] });
  }));

  // ── delivery details ──
  app.get('/api/my/address', auth, wrap(async (req, res) => {
    const joiner = await resolveJoiner(pool, req);
    if (!req.viewAs) await withTx(pool, (conn) => shareAddress(conn, req.account.id));         // a person with several handles has ONE address: bring them into line (never when the GOM is just looking)
    const [[a]] = await pool.query('SELECT full_name AS fullName, address, email, phone, confirmed_at AS confirmedAt FROM addresses WHERE joiner_id = ?', [joiner.id]);
    res.json({ address: a || null });
  }));
  app.put('/api/my/address', auth, wrap(async (req, res) => {
    const b = z.object({ fullName: z.string().trim().min(1).max(120), address: z.string().trim().min(5).max(600), email: z.string().trim().email().max(254), phone: z.string().trim().min(3).max(40) }).parse(req.body);
    const joiner = await resolveJoiner(pool, req);
    await withTx(pool, async (conn) => {
      await conn.query(
        `INSERT INTO addresses (joiner_id, full_name, address, email, phone, confirmed_at) VALUES (?,?,?,?,?, NOW(3))
         ON DUPLICATE KEY UPDATE full_name = VALUES(full_name), address = VALUES(address), email = VALUES(email), phone = VALUES(phone), confirmed_at = NOW(3)`,
        [joiner.id, b.fullName, b.address, b.email, b.phone]);
      await shareAddress(conn, req.account.id);                                                // …and all their handles get it
    });
    res.json({ ok: true });
  }));

  // ── payments ──
  app.post('/api/my/payments', auth, wrap(async (req, res) => {
    const b = z.object({
      orderId: z.number().int().positive().nullable().optional(),
      amount: z.number().positive().max(100000).refine(twoDp, 'At most 2 decimal places'),
      method: z.string().trim().min(1).max(40),
      reference: z.string().trim().max(255).optional(),
      payerChoice: z.enum(['address', 'other']).optional(),
      payerName: z.string().trim().max(120).optional(),
      overpay: z.object({ choice: z.enum(['credit', 'tip']), note: z.string().trim().max(255).optional() }).optional(),
    }).parse(req.body);
    const scope = await scopeOf(req);
    const payers = scope.joiners.filter((j) => !j.blocked);                                  // a blocked handle is not paid for
    if (scope.all && payers.length > 1) return payCombined(req, res, b, payers);
    const joiner = scope.all ? payers[0] : scope.joiners[0];                                    // all handles but one are blocked: the one that isn't
    if (!joiner) throw forbidden("Payments can't be made for your handles right now — please message the GOM.", 'blocked');
    const orderId = b.orderId || null;

    const [methods] = await pool.query('SELECT method FROM payment_methods');
    if (methods.length && !methods.some((m) => m.method === b.method)) throw bad('Choose one of the listed payment methods', 'bad_method');

    const owed = await owedInScope(pool, joiner.id, orderId);
    if (owed <= 0.004) throw bad('Nothing is owing right now', 'nothing_owed');

    // Whose name was it paid under? Their delivery-address name, or someone else's.
    const [[addr]] = await pool.query('SELECT full_name FROM addresses WHERE joiner_id = ?', [joiner.id]);
    const addrName = addr?.full_name?.trim() || null;
    let payerName = null, payerIsAddr = null;
    if (addrName) {
      if ((b.payerChoice || 'address') === 'address') { payerName = addrName; payerIsAddr = true; }
      else {
        if (!b.payerName) throw bad('Type the name the payment was made under.', 'payer_name_required');
        payerName = b.payerName; payerIsAddr = b.payerName.toLowerCase() === addrName.toLowerCase();
      }
    } else if (b.payerName) payerName = b.payerName;
    // The reference can be blank once the payer is named; otherwise something has to identify the payment.
    if (!b.reference && !payerName) throw bad("Add a transaction ID or the payer's name so it can be matched.", 'reference_required');

    // Paying more than is owing: the JOINER decides credit or tip.
    const extra = round2(b.amount - owed);
    if (extra > 0.004 && !b.overpay) throw bad(`You're paying £${extra.toFixed(2)} more than you owe — choose whether that's credit for next time or a tip.`, 'overpay_choice_required');

    // A double-tap or a retry must not record the same payment twice: look for an exact repeat (and wait our turn, so two taps at once can't both slip past the look).
    const out = await withTx(pool, async (conn) => {
      await lockJoiner(conn, joiner.id);
      const [[dup]] = await conn.query(
        `SELECT id, status FROM payments WHERE joiner_id = ? AND batch_key IS NULL AND status NOT IN ('rejected', 'reversed') AND method = ? AND order_id <=> ? AND ABS(amount - ?) < 0.005
            AND ((? IS NOT NULL AND reference = ? AND created_at > NOW() - INTERVAL 7 DAY) OR (reference <=> ? AND payer_name <=> ? AND created_at > NOW() - INTERVAL 2 MINUTE)) ORDER BY id DESC LIMIT 1`,
        [joiner.id, b.method, orderId, b.amount, b.reference || null, b.reference || null, b.reference || null, payerName]);
      if (dup) return { id: dup.id, status: dup.status, extra: 0, duplicate: true };
      const [ins] = await conn.query(
        `INSERT INTO payments (joiner_id, order_id, amount, method, reference, payer_name, payer_is_address_name, address_name_snapshot,
                               overpay_amount, overpay_choice, overpay_note)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [joiner.id, orderId, b.amount, b.method, b.reference || null, payerName, payerIsAddr, addrName,
          extra > 0.004 ? extra : null, extra > 0.004 ? b.overpay.choice : null, extra > 0.004 ? (b.overpay.note || null) : null]);
      return { id: ins.insertId, status: 'pending', extra: extra > 0.004 ? extra : 0 };
    });
    res.status(out.duplicate ? 200 : 201).json(out);
  }));

  // ONE payment for all of a person's handles: it is split across the handles in proportion to what each owes (oldest handle first), stored as one row per handle tied together
  // by a batch key — so the GOM verifies it as one payment, and each handle's own books still balance. Any extra over what they owe is an overpayment on the first row,
  // handled the way the person chose (credit is shared across their handles anyway).
  async function payCombined(req, res, b, payers) {
    const orderId = b.orderId || null;
    const [methods] = await pool.query('SELECT method FROM payment_methods');
    if (methods.length && !methods.some((m) => m.method === b.method)) throw bad('Choose one of the listed payment methods', 'bad_method');
    const owes = []; for (const j of payers) owes.push({ j, owed: await owedInScope(pool, j.id, orderId) });
    const total = round2(owes.reduce((n, x) => n + x.owed, 0));
    if (total <= 0.004) throw bad('Nothing is owing right now', 'nothing_owed');
    const [[addr]] = await pool.query('SELECT full_name FROM addresses WHERE joiner_id IN (?) ORDER BY confirmed_at DESC LIMIT 1', [payers.map((p) => p.id)]);
    const addrName = addr?.full_name?.trim() || null;
    let payerName = null, payerIsAddr = null;
    if (addrName) {
      if ((b.payerChoice || 'address') === 'address') { payerName = addrName; payerIsAddr = true; }
      else { if (!b.payerName) throw bad('Type the name the payment was made under.', 'payer_name_required'); payerName = b.payerName; payerIsAddr = b.payerName.toLowerCase() === addrName.toLowerCase(); }
    } else if (b.payerName) payerName = b.payerName;
    if (!b.reference && !payerName) throw bad("Add a transaction ID or the payer's name so it can be matched.", 'reference_required');
    const extra = round2(b.amount - total);
    if (extra > 0.004 && !b.overpay) throw bad(`You're paying £${extra.toFixed(2)} more than you owe — choose whether that's credit for next time or a tip.`, 'overpay_choice_required');
    // split the money across the handles in the order it would be PAID — what is due first, on whichever handle — so an overdue item on one handle is cleared before a newer item on another
    let remaining = round2(Math.min(b.amount, total)); const share = new Map();
    for (const line of await owingPlan(pool, payers.map((p) => p.id), orderId)) { if (remaining <= 0.004) break; const a = round2(Math.min(round2(line.cost - line.paid), remaining)); share.set(line.joinerId, round2((share.get(line.joinerId) || 0) + a)); remaining = round2(remaining - a); }
    const parts = payers.filter((p) => share.has(p.id)).map((p) => ({ j: p, amount: share.get(p.id) }));
    if (extra > 0.004) parts[0].amount = round2(parts[0].amount + extra);
    const batchKey = randomBytes(8).toString('hex');
    const made = await withTx(pool, async (conn) => {
      await lockJoiner(conn, payers[0].id);                                                   // all their handles are locked together: two taps at once wait their turn
      const [cands] = await conn.query(
        `SELECT batch_key, SUM(amount) AS total FROM payments WHERE joiner_id IN (?) AND batch_key IS NOT NULL AND status NOT IN ('rejected', 'reversed') AND method = ? AND order_id <=> ?
            AND ((? IS NOT NULL AND reference = ? AND created_at > NOW() - INTERVAL 7 DAY) OR (reference <=> ? AND payer_name <=> ? AND created_at > NOW() - INTERVAL 2 MINUTE)) GROUP BY batch_key ORDER BY MAX(id) DESC`,
        [payers.map((p) => p.id), b.method, orderId, b.reference || null, b.reference || null, b.reference || null, payerName]);
      const same = cands.find((c) => Math.abs(Number(c.total) - b.amount) < 0.005);
      if (same) {
        const [rows] = await conn.query('SELECT p.id, p.amount, j.instagram_handle AS handle FROM payments p JOIN joiners j ON j.id = p.joiner_id WHERE p.batch_key = ? ORDER BY p.id', [same.batch_key]);
        return { duplicate: true, batchKey: same.batch_key, ids: rows.map((r) => r.id), split: rows.map((r) => ({ handle: r.handle, amount: Number(r.amount) })) };
      }
      const out = [];
      for (const [i, p] of parts.entries()) {
        const over = i === 0 && extra > 0.004;
        const [ins] = await conn.query(
          `INSERT INTO payments (joiner_id, order_id, amount, method, reference, payer_name, payer_is_address_name, address_name_snapshot, overpay_amount, overpay_choice, overpay_note, batch_key)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [p.j.id, orderId, p.amount, b.method, b.reference || null, payerName, payerIsAddr, addrName, over ? extra : null, over ? b.overpay.choice : null, over ? (b.overpay.note || null) : null, batchKey]);
        out.push(ins.insertId);
      }
      return { ids: out, batchKey, split: parts.map((p) => ({ handle: p.j.handle, amount: p.amount })) };
    });
    res.status(made.duplicate ? 200 : 201).json({ id: made.ids[0], ids: made.ids, batchKey: made.batchKey, status: 'pending', extra: made.duplicate ? 0 : (extra > 0.004 ? extra : 0), split: made.split, ...(made.duplicate ? { duplicate: true } : {}) });
  }

  app.get('/api/my/payments', auth, wrap(async (req, res) => {
    const scope = await scopeOf(req);
    const [rows] = await pool.query(
      `SELECT p.id, jo.instagram_handle AS handle, p.amount, p.method, p.reference, p.payer_name AS payerName, p.status, p.order_id AS orderId, p.created_at AS createdAt, go.title AS orderTitle
         FROM payments p JOIN joiners jo ON jo.id = p.joiner_id LEFT JOIN group_orders go ON go.id = p.order_id WHERE p.joiner_id IN (?) ORDER BY p.id DESC`, [scope.joiners.map((j) => j.id)]);
    res.json({ payments: rows });
  }));

  // ── parcels: request shipping, see the queue, confirm it arrived ──
  app.post('/api/my/parcels', auth, wrap(async (req, res) => {
    const b = z.object({
      claimIds: z.array(z.number().int().positive()).min(1).max(MAX_CLAIMS), method: z.string().trim().min(1).max(60),
      declaredValue: z.enum(['true', 'reduced']).optional(), notes: z.string().trim().max(1000).optional(), bias: z.string().trim().max(80).optional(),
      lomoName: z.string().trim().max(80).optional(), shareWith: z.union([z.string().trim().max(400), z.array(z.string().trim().max(60)).max(4)]).optional(),
      addressConfirmed: z.literal(true, { errorMap: () => ({ message: 'Please confirm your address is still correct' }) }),
    }).parse(req.body);
    if (/^ww\b/i.test(b.method) && !b.declaredValue) throw bad('Choose a declared value for customs', 'declared_value_required');
    // A person's items from ALL their handles can go in one parcel: it is posted as one handle (the one asked for, or — viewing all — the owner of the first item) and their other handles join it automatically.
    const scope = await scopeOf(req), handlesAll = await accountHandles(req.account.id), handleIds = new Set(handlesAll.map((h) => h.id));
    const ids = [...new Set(b.claimIds)];
    const [owned] = await pool.query('SELECT id, joiner_id FROM claims WHERE id IN (?)', [ids]);
    const ownerOf = new Map(owned.map((c) => [c.id, c.joiner_id]));
    if (ids.some((id) => !handleIds.has(ownerOf.get(id)))) throw forbidden("One of those items isn't yours");
    const joiner = scope.all ? handlesAll.find((h) => h.id === ownerOf.get(ids[0])) : scope.joiners[0];
    if (joiner.blocked) throw forbidden("A parcel can't be sent to a blocked handle.", 'blocked');

    const out = await withTx(pool, async (conn) => {
      await lockJoiner(conn, joiner.id);
      await shareAddress(conn, req.account.id);
      const [[addr]] = await conn.query('SELECT joiner_id, full_name FROM addresses WHERE joiner_id = ?', [joiner.id]);
      if (!addr) throw bad('Add your delivery details first', 'address_required');
      // Personalised Lomo: the name they typed; otherwise the name from their delivery details; otherwise none.
      const deliveryName = (addr.full_name || '').trim();
      const lomoName = b.lomoName || deliveryName || null;
      const lomoSource = !lomoName ? null : (!b.lomoName || b.lomoName.toLowerCase() === deliveryName.toLowerCase()) ? 'delivery' : 'custom';
      const byHandle = new Map();                                                                  // the items, grouped by which of their handles owns each
      for (const id of ids) { const j = ownerOf.get(id); if (!byHandle.has(j)) byHandle.set(j, []); byHandle.get(j).push(id); }
      const own = byHandle.get(joiner.id) || [];
      if (own.length) await validateShippable(conn, joiner.id, own);
      await conn.query('UPDATE addresses SET confirmed_at = NOW(3) WHERE joiner_id = ?', [joiner.id]);
      const [ins] = await conn.query('INSERT INTO parcels (joiner_id, method, declared_value, notes, bias, lomo_name, lomo_source) VALUES (?,?,?,?,?,?,?)',
        [joiner.id, b.method, b.declaredValue || null, b.notes || null, b.bias || null, lomoName, lomoSource]);
      for (const id of own) await conn.query('INSERT INTO parcel_items (parcel_id, claim_id) VALUES (?,?)', [ins.insertId, id]);
      // their OTHER handles with items in it join automatically (no invitation to answer): the same mechanism as a friend sharing, with how = 'own'
      for (const [jid, claimIds] of byHandle) {
        if (jid === joiner.id) continue;
        const sib = handlesAll.find((h) => h.id === jid);
        await inviteCompanions(conn, { parcelId: ins.insertId, recipientId: joiner.id, handles: [sib.handle], how: 'own', createdBy: req.account.id });
        await acceptCompanion(conn, { parcelId: ins.insertId, friendId: jid, claimIds, bias: b.bias, lomoName: b.lomoName, notes: b.notes });
        // it is the same person: their Lomo name and bias are the parcel's (the owner's), so there is nothing separate for the GOM to check for this handle
        await conn.query('UPDATE parcel_companions SET bias = NULL, lomo_name = NULL, lomo_source = NULL, notes = NULL WHERE parcel_id = ? AND joiner_id = ?', [ins.insertId, jid]);
      }
      // optionally: share this parcel with a friend (they must say yes before it can be packed)
      const friends = handlesOf(b.shareWith);
      const companions = friends.length ? await inviteCompanions(conn, { parcelId: ins.insertId, recipientId: joiner.id, handles: friends, createdBy: req.account.id }) : [];
      const [[parcel]] = await conn.query('SELECT id, status, requested_at FROM parcels WHERE id = ?', [ins.insertId]);
      return { id: ins.insertId, queuePosition: await queuePosition(conn, parcel), companions: companions.map((c) => ({ handle: c.handle, status: 'invited' })) };
    });
    if (out.companions.length) app.locals.notifier?.companionInvited(out.id);
    res.status(201).json(out);
  }));

  // ADD ITEMS to a request that hasn't been packed: more of your items have arrived and could go out together. Your own items only (any of your handles); the request keeps its place in the queue.
  // If the GOM has already put postage / packaging on it, the SAME totals are re-shared across all the items (only the differences move) and the parcel is flagged for the GOM to check the postage.
  app.post('/api/my/parcels/:id/items', auth, wrap(async (req, res) => {
    const b = z.object({ claimIds: z.array(z.number().int().positive()).min(1).max(MAX_CLAIMS) }).parse(req.body);
    const parcelId = Number(req.params.id), ids = [...new Set(b.claimIds)];
    const handlesAll = await accountHandles(req.account.id), handleIds = new Set(handlesAll.map((h) => h.id));
    const [owned] = await pool.query('SELECT id, joiner_id FROM claims WHERE id IN (?)', [ids]); const ownerOf = new Map(owned.map((c) => [c.id, c.joiner_id]));
    if (ids.some((id) => !handleIds.has(ownerOf.get(id)))) throw forbidden("One of those items isn't yours");
    const out = await withTx(pool, async (conn) => {
      const [[peek]] = await conn.query('SELECT joiner_id FROM parcels WHERE id = ?', [parcelId]);
      if (!peek) throw notFound('No such parcel');
      // The person the parcel is posted to can add to it, and so can a friend who has JOINED it (accepted) — each only their own items. Someone merely invited (not yet accepted) can't.
      const ownerIsMine = handleIds.has(peek.joiner_id);
      const [joined] = ownerIsMine ? [[]] : await conn.query("SELECT joiner_id FROM parcel_companions WHERE parcel_id = ? AND status = 'accepted' AND joiner_id IN (?) ORDER BY joiner_id", [parcelId, [...handleIds]]);
      if (!ownerIsMine && !joined.length) throw notFound('No such parcel');
      await lockJoiner(conn, ownerIsMine ? peek.joiner_id : joined[0].joiner_id);                           // joiner first, then the parcel — the order everything else uses
      const [[p]] = await conn.query('SELECT id, joiner_id, status, doms_total, packaging_total FROM parcels WHERE id = ? FOR UPDATE', [parcelId]);
      if (p.status !== 'requested') throw conflict("This request has already been packed, so it's too late to add items — ask for a new parcel for them instead.", 'parcel_not_open');
      if (handlesAll.find((h) => h.id === p.joiner_id)?.blocked) throw forbidden("A parcel can't be sent to a blocked handle.", 'blocked');
      const byHandle = new Map(); for (const id of ids) { const j = ownerOf.get(id); if (!byHandle.has(j)) byHandle.set(j, []); byHandle.get(j).push(id); }
      if (handlesAll.some((h) => h.blocked && byHandle.has(h.id))) throw forbidden("A blocked handle's items can't be added to a parcel.", 'blocked');
      for (const [jid, claimIds] of [...byHandle].sort((x, y) => x[0] - y[0])) {
        if (jid !== p.joiner_id) await lockJoiner(conn, jid);
        await validateShippable(conn, jid, claimIds);                                                         // confirmed, ready to pack, not already in a parcel, no pending cancel
        if (jid !== p.joiner_id) {                                                                           // their other handle joins the parcel (the same person — no invitation to answer)
          const [[ex]] = await conn.query('SELECT status FROM parcel_companions WHERE parcel_id = ? AND joiner_id = ? FOR UPDATE', [parcelId, jid]);
          if (!ex || ex.status !== 'accepted') {
            if (ex) await conn.query('DELETE FROM parcel_companions WHERE parcel_id = ? AND joiner_id = ?', [parcelId, jid]);
            await conn.query("INSERT INTO parcel_companions (parcel_id, joiner_id, status, how, created_by, responded_at) VALUES (?, ?, 'accepted', 'own', ?, NOW(3))", [parcelId, jid, req.account.id]);
          }
        }
      }
      for (const id of ids) await conn.query('INSERT INTO parcel_items (parcel_id, claim_id, added_at) VALUES (?, ?, NOW(3))', [parcelId, id]);
      let feesResplit = false;
      for (const fee of ['doms', 'packaging']) {                                                             // the totals stay the same; they are shared out again across ALL the items
        const total = p[`${fee}_total`]; if (total === null || total === undefined) continue;
        await applyFee(conn, parcelId, fee, Number(total), await feeDueOf(conn, parcelId, fee)); feesResplit = true;
      }
      if (feesResplit) await conn.query('UPDATE parcels SET fees_check_needed = 1 WHERE id = ?', [parcelId]);
      await audit(conn, req.account.id, 'parcel.add_items', 'parcel', parcelId, { claimIds: ids, feesResplit, as: ownerIsMine ? 'owner' : 'friend' });
      const [[parcel]] = await conn.query('SELECT id, status, requested_at, paused_at FROM parcels WHERE id = ?', [parcelId]);
      return { ok: true, added: ids.length, feesResplit, queuePosition: await queuePosition(conn, parcel) };          // (a paused request has no place in the queue)
    });
    res.status(201).json(out);
  }));

  // Your parcels: the ones you asked for AND the ones you share with friends, plus any invitations to share someone else's.
  // PAUSE a shipping request that hasn't been packed (they are waiting for more items): it leaves the packing queue, its items stay. Only the person it is posted to. RESUME it: within PAUSE_KEEPS_PLACE_DAYS it keeps its
  // original place in the queue; after that it goes to the end. (The 'add items' feature keeps working while it is paused.)
  const ownerOnly = async (conn, req, parcelId) => {
    const handleIds = new Set((await accountHandles(req.account.id)).map((h) => h.id));
    const [[p]] = await conn.query('SELECT id, joiner_id, status, paused_at FROM parcels WHERE id = ? FOR UPDATE', [parcelId]);
    if (!p) throw notFound('No such parcel');
    if (!handleIds.has(p.joiner_id)) {
      const [[c]] = await conn.query("SELECT COUNT(*) AS n FROM parcel_companions WHERE parcel_id = ? AND status = 'accepted' AND joiner_id IN (?)", [parcelId, [...handleIds]]);
      if (Number(c.n)) throw forbidden('Only the person this parcel is being posted to can pause or resume it.'); throw notFound('No such parcel');
    }
    return p;
  };
  app.post('/api/my/parcels/:id/pause', auth, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const p = await ownerOnly(conn, req, id);
      if (p.status !== 'requested') throw conflict(p.status === 'cancelled' ? "This request was cancelled, so it can't be paused." : "This request has already been packed, so it can't be paused.", 'parcel_not_open');
      if (p.paused_at) throw conflict('This request is already paused.', 'already_paused');
      await conn.query('UPDATE parcels SET paused_at = NOW(3), pause_reminded_at = NULL WHERE id = ?', [id]);
      await audit(conn, req.account.id, 'parcel.pause', 'parcel', id);
    });
    res.json({ ok: true });
  }));
  app.post('/api/my/parcels/:id/resume', auth, wrap(async (req, res) => {
    const id = Number(req.params.id); let keptPlace = true;
    await withTx(pool, async (conn) => {
      const p = await ownerOnly(conn, req, id);
      if (!p.paused_at) throw conflict("This request isn't paused.", 'not_paused');
      const [[d]] = await conn.query('SELECT TIMESTAMPDIFF(DAY, paused_at, NOW(3)) AS days FROM parcels WHERE id = ?', [id]); keptPlace = Number(d.days) < PAUSE_KEEPS_PLACE_DAYS;
      await conn.query(`UPDATE parcels SET paused_at = NULL, pause_reminded_at = NULL${keptPlace ? '' : ', requested_at = NOW(3)'} WHERE id = ?`, [id]);          // paused for a month or more: it goes to the end of the queue
      await audit(conn, req.account.id, 'parcel.resume', 'parcel', id, { keptPlace });
    });
    const [[q]] = await pool.query('SELECT id, status, requested_at, paused_at FROM parcels WHERE id = ?', [id]);
    res.json({ ok: true, keptPlace, queuePosition: await queuePosition(pool, q) });
  }));

  // THE JOINER'S ITEMS ON THEIR WAY TO THE GOM: confirmed claims whose box has been marked en route ('enroute to GOM'), grouped by group order, the same item twice shown as one with a count.
  // Names only — a box's tracking number is internal and never shown to joiners. (Parcels the GOM has shipped TO them are in /api/my/parcels.)
  app.get('/api/my/in-transit', auth, wrap(async (req, res) => {
    const scope = await scopeOf(req), ids = scope.joiners.map((j) => j.id); if (!ids.length) return res.json({ toGom: [], boxed: [] });
    const [rows] = await pool.query(`SELECT c.id, c.label, c.order_id AS orderId, go.title AS orderTitle, j.instagram_handle AS handle, c.pipeline
                                       FROM claims c JOIN joiners j ON j.id = c.joiner_id LEFT JOIN group_orders go ON go.id = c.order_id LEFT JOIN boxes b ON b.id = c.box_id
                                      WHERE c.joiner_id IN (?) AND c.status = 'confirmed' AND (c.pipeline = 'enroute to GOM' OR (c.pipeline = 'shipping requested' AND b.status = 'shipping_requested' AND b.ems_total = 0)) ORDER BY go.title, c.order_id, c.id`, [ids]);
    const group = (list) => {
      const groups = new Map();
      for (const r of list) {
        if (!groups.has(r.orderId)) groups.set(r.orderId, { orderId: r.orderId, orderTitle: r.orderTitle || 'Group order', items: new Map() });
        const g = groups.get(r.orderId), key = `${r.handle}|${r.label}`; const it = g.items.get(key) || { label: r.label, handle: r.handle, count: 0 }; it.count += 1; g.items.set(key, it);
      }
      return [...groups.values()].map((g) => ({ ...g, items: [...g.items.values()] }));
    };
    // `boxed` = in a box the GOM has made but is still waiting on the EMS quote for (nothing about the box itself is shown)
    res.json({ toGom: group(rows.filter((r) => r.pipeline === 'enroute to GOM')), boxed: group(rows.filter((r) => r.pipeline === 'shipping requested')) });
  }));

  // CANCELLED ORDERS AND ITEMS — the ones the GOM cancelled ("could not go ahead"): shown at the top of My orders for CANCEL_NOTICE_DAYS days, unless the person says "Got it". One notice per cancelled claim; grouped here by what was cancelled.
  app.get('/api/my/cancelled', auth, wrap(async (req, res) => {
    const scope = await scopeOf(req), ids = scope.joiners.map((j) => j.id); if (!ids.length) return res.json({ notices: [], days: CANCEL_NOTICE_DAYS });
    const [rows] = await pool.query(`SELECT n.id, n.kind, n.order_id AS orderId, n.order_title AS orderTitle, n.item_id AS itemId, n.item_title AS itemTitle, n.label, n.refunded, n.forfeited, n.cancelled_at AS cancelledAt, TIMESTAMPDIFF(DAY, n.cancelled_at, NOW(3)) AS daysAgo, j.instagram_handle AS handle
                                       FROM cancel_notices n JOIN joiners j ON j.id = n.joiner_id WHERE n.joiner_id IN (?) AND n.dismissed_at IS NULL AND n.cancelled_at >= NOW(3) - INTERVAL ? DAY ORDER BY n.cancelled_at DESC, n.id`, [ids, CANCEL_NOTICE_DAYS]);
    const groups = new Map();
    for (const r of rows) {
      const key = `${r.kind}:${r.kind === 'order' ? r.orderId : r.itemId}`; if (!groups.has(key)) groups.set(key, { key, kind: r.kind, title: r.kind === 'order' ? r.orderTitle : r.itemTitle, orderTitle: r.orderTitle, cancelledAt: new Date(r.cancelledAt).toISOString(), daysAgo: Number(r.daysAgo), ids: [], claims: [] });
      const g = groups.get(key); g.ids.push(r.id); g.claims.push({ id: r.id, label: r.label, handle: r.handle, refunded: r.refunded === null ? null : Number(r.refunded), forfeited: r.forfeited === null ? null : Number(r.forfeited) });
    }
    res.json({ notices: [...groups.values()], days: CANCEL_NOTICE_DAYS });
  }));
  app.post('/api/my/cancelled/dismiss', auth, wrap(async (req, res) => {
    const b = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200) }).parse(req.body); const scope = await scopeOf(req), mine = scope.joiners.map((j) => j.id);
    const [r] = mine.length ? await pool.query('UPDATE cancel_notices SET dismissed_at = NOW(3) WHERE id IN (?) AND joiner_id IN (?) AND dismissed_at IS NULL', [b.ids, mine]) : [{ affectedRows: 0 }];          // only their own
    res.json({ ok: true, dismissed: r.affectedRows });
  }));

  app.get('/api/my/parcels', auth, wrap(async (req, res) => {
    const scope = await scopeOf(req), mine_ids = new Set(scope.joiners.map((j) => j.id)), idList = [...mine_ids];
    const [parcels] = await pool.query(
      `SELECT p.id, p.joiner_id AS ownerId, jo.instagram_handle AS ownerHandle, p.method, CASE WHEN p.status IN ('shipped', 'received') THEN p.tracking_no END AS trackingNo, p.status, p.requested_at, p.paused_at, TIMESTAMPDIFF(DAY, p.paused_at, NOW(3)) AS pausedDays, p.lomo_name AS ownLomoName, p.lomo_source AS ownLomoSource, p.fee_split,
              p.doms_total AS domsTotal, p.packaging_total AS packagingTotal, p.packed_date AS packedDate, p.shipped_date AS shippedDate, p.received_date AS receivedDate
         FROM parcels p JOIN joiners jo ON jo.id = p.joiner_id
        WHERE p.status <> 'cancelled' AND (p.joiner_id IN (?) OR EXISTS (SELECT 1 FROM parcel_companions pc WHERE pc.parcel_id = p.id AND pc.joiner_id IN (?) AND pc.status = 'accepted')) ORDER BY p.id DESC`, [idList, idList]);
    const ids = parcels.map((p) => p.id);
    const items = ids.length ? (await pool.query(
      'SELECT pi.parcel_id, c.id AS claimId, c.label, c.joiner_id AS ownerId, jc.instagram_handle AS owner, pi.doms_share AS doms, pi.packaging_share AS packaging FROM parcel_items pi JOIN claims c ON c.id = pi.claim_id JOIN joiners jc ON jc.id = c.joiner_id WHERE pi.parcel_id IN (?) ORDER BY c.id', [ids]))[0] : [];
    const comps = ids.length ? (await pool.query(
      'SELECT pc.parcel_id AS parcelId, pc.joiner_id AS joinerId, pc.status, pc.how, pc.lomo_name AS lomoName, pc.lomo_source AS lomoSource, j.instagram_handle AS handle FROM parcel_companions pc JOIN joiners j ON j.id = pc.joiner_id WHERE pc.parcel_id IN (?) ORDER BY pc.id', [ids]))[0] : [];
    for (const p of parcels) {
      const mine = mine_ids.has(p.ownerId), all = items.filter((i) => i.parcel_id === p.id), cs = comps.filter((c) => c.parcelId === p.id);
      p.queuePosition = await queuePosition(pool, p); p.trackingUrl = trackingUrl(p.method, p.trackingNo);
      p.paused = !!p.paused_at; p.pausedAt = p.paused_at ? new Date(p.paused_at).toISOString() : null; delete p.paused_at; p.pausedDays = p.paused ? Number(p.pausedDays) : null;
      p.canPause = mine && p.status === 'requested' && !p.paused; p.canResume = mine && p.paused; p.resumeKeepsPlace = p.paused ? p.pausedDays < PAUSE_KEEPS_PLACE_DAYS : null; p.keepsPlaceDays = PAUSE_KEEPS_PLACE_DAYS;          // only the person it's posted to can pause or resume it
      p.canAddItems = (mine || cs.some((c) => mine_ids.has(c.joinerId) && c.status === 'accepted')) && p.status === 'requested';      // more of your items can be added until it is packed — by the person it's posted to, or a friend who has joined it
      p.items = all.map((i) => ({ claimId: i.claimId, label: i.label, mine: mine_ids.has(i.ownerId), owner: i.owner }));
      p.myDoms = Math.round(all.filter((i) => mine_ids.has(i.ownerId)).reduce((s, i) => s + Number(i.doms), 0) * 100) / 100;
      p.myPackaging = Math.round(all.filter((i) => mine_ids.has(i.ownerId)).reduce((s, i) => s + Number(i.packaging), 0) * 100) / 100;
      p.role = mine ? 'recipient' : 'friend';
      p.recipient = p.ownerHandle;                                                       // whose address it goes to (for tagging in the all-handles view)
      const me = cs.find((c) => mine_ids.has(c.joinerId));
      p.lomoName = mine ? p.ownLomoName : me?.lomoName; p.lomoSource = mine ? p.ownLomoSource : me?.lomoSource;
      // everyone else on the parcel, as seen from here: the recipient sees all their friends (with how each answered); a friend sees the recipient and the other friends who joined
      const people = mine ? cs.filter((c) => !mine_ids.has(c.joinerId)).map((c) => ({ handle: c.handle, status: c.status, how: c.how }))
        : [{ handle: p.ownerHandle, status: 'recipient' }, ...cs.filter((c) => !mine_ids.has(c.joinerId) && c.status === 'accepted').map((c) => ({ handle: c.handle, status: 'accepted', how: c.how }))];
      p.shared = cs.some((c) => !mine_ids.has(c.joinerId)) || !mine ? { active: cs.some((c) => c.status === 'accepted' && !mine_ids.has(c.joinerId)) || !mine, people } : null;
      p.feeSplit = cs.some((c) => c.status === 'accepted') ? feeModeOf(p) : null;
      p.canConfirm = mine;                                  // only the person it is posted to presses "It's arrived" — for everyone in it
      p.requestedAt = p.requested_at;
      for (const k of ['requested_at', 'ownLomoName', 'ownLomoSource', 'fee_split', 'ownerId', 'ownerHandle']) delete p[k];
    }
    // invitations to share someone else's parcel — for every handle linked to this account
    const [invites] = await pool.query(
      `SELECT pc.parcel_id AS parcelId, p.method, p.requested_at AS requestedAt, jr.instagram_handle AS fromHandle, jf.instagram_handle AS forHandle
         FROM parcel_companions pc JOIN parcels p ON p.id = pc.parcel_id JOIN joiners jr ON jr.id = p.joiner_id JOIN joiners jf ON jf.id = pc.joiner_id
        WHERE jf.account_id = ? AND pc.status = 'invited' AND p.status = 'requested' ORDER BY pc.created_at`, [req.account.id]);
    res.json({ parcels, invites });
  }));

  // ── sharing a parcel with friends ──
  app.post('/api/my/parcels/:id/companion/accept', auth, wrap(async (req, res) => {
    const b = z.object({ claimIds: z.array(z.number().int().positive()).min(1, 'Choose at least one of your items to put in the parcel').max(MAX_CLAIMS), bias: z.string().trim().max(80).optional(), lomoName: z.string().trim().max(80).optional(), notes: z.string().trim().max(1000).optional() }).parse(req.body);
    const joiner = await resolveJoiner(pool, req);
    await withTx(pool, (conn) => acceptCompanion(conn, { parcelId: Number(req.params.id), friendId: joiner.id, ...b }));
    res.json({ ok: true });
  }));
  app.post('/api/my/parcels/:id/companion/decline', auth, wrap(async (req, res) => {
    const joiner = await resolveJoiner(pool, req);
    await withTx(pool, (conn) => declineCompanion(conn, { parcelId: Number(req.params.id), friendId: joiner.id }));
    res.json({ ok: true });
  }));
  app.post('/api/my/parcels/:id/companion/leave', auth, wrap(async (req, res) => {
    const joiner = await resolveJoiner(pool, req);
    await withTx(pool, (conn) => leaveParcel(conn, { parcelId: Number(req.params.id), friendId: joiner.id }));
    res.json({ ok: true });
  }));
  // the recipient asks more friends to join (up to the limit), or takes back an invitation nobody has accepted — `friend` says which when there are several
  app.post('/api/my/parcels/:id/companion/invite', auth, wrap(async (req, res) => {
    const b = z.object({ handles: z.union([z.string().trim().max(400), z.array(z.string().trim().max(60)).max(4)]) }).parse(req.body);
    const joiner = await resolveJoiner(pool, req);
    const out = await withTx(pool, (conn) => inviteCompanions(conn, { parcelId: Number(req.params.id), recipientId: joiner.id, handles: handlesOf(b.handles), createdBy: req.account.id }));
    app.locals.notifier?.companionInvited(Number(req.params.id), out.map((o) => o.joinerId));
    res.status(201).json({ ok: true, invited: out.map((o) => o.handle) });
  }));
  app.delete('/api/my/parcels/:id/companion', auth, wrap(async (req, res) => {
    const joiner = await resolveJoiner(pool, req);
    const out = await withTx(pool, (conn) => withdrawInvitation(conn, { parcelId: Number(req.params.id), recipientId: joiner.id, handle: req.query.friend || null }));
    res.json({ ok: true, ...out });
  }));

  // The joiner confirms it arrived: its items become Completed (archived).
  app.post('/api/my/parcels/:id/received', auth, wrap(async (req, res) => {
    const joiner = await resolveJoiner(pool, req);
    await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT id, status FROM parcels WHERE id = ? AND joiner_id = ? FOR UPDATE', [Number(req.params.id), joiner.id]);
      if (!p) throw notFound('No such parcel');
      if (p.status === 'received') return;
      if (p.status !== 'shipped') throw bad('That parcel hasn\'t been shipped yet', 'not_shipped');
      await markParcelReceived(conn, p.id);
    });
    res.json({ ok: true });
  }));

  // Email notifications are OFF until the person turns them on. One setting per account (all the handles linked to it).
  const eventsOut = (offStr, optStr) => { const off = offSet(offStr), opt = offSet(optStr); return NOTIFY_EVENTS.map((e) => ({ ...e, enabled: e.optIn ? opt.has(e.key) : !off.has(e.key) })); };          // an opt-in kind is on only if they switched it on
  app.get('/api/my/notifications', auth, wrap(async (req, res) => {
    const [[a]] = await pool.query('SELECT email, notify_email, notify_off, notify_optin FROM accounts WHERE id = ?', [req.account.id]);
    res.json({ enabled: !!a.notify_email, email: a.email, events: eventsOut(a.notify_off, a.notify_optin) });
  }));
  // `enabled` is the master switch; `events` switches individual kinds of email on/off ({ parcelShipped: false }). Either or both can be sent.
  app.put('/api/my/notifications', auth, wrap(async (req, res) => {
    const b = z.object({ enabled: z.boolean().optional(), events: z.record(z.string(), z.boolean()).optional() }).refine((x) => x.enabled !== undefined || x.events, 'Nothing to change').parse(req.body);
    for (const k of Object.keys(b.events || {})) if (!EVENT_KEYS.includes(k)) throw bad(`Unknown kind of email: ${k}`, 'unknown_event');
    await withTx(pool, async (conn) => {
      const [[a]] = await conn.query('SELECT notify_off, notify_optin FROM accounts WHERE id = ? FOR UPDATE', [req.account.id]);
      const off = offSet(a.notify_off), opt = offSet(a.notify_optin);
      for (const [k, on] of Object.entries(b.events || {})) { if (NOTIFY_EVENTS.find((e) => e.key === k).optIn) (on ? opt.add(k) : opt.delete(k)); else (on ? off.delete(k) : off.add(k)); }
      await conn.query('UPDATE accounts SET notify_email = COALESCE(?, notify_email), notify_off = ?, notify_optin = ? WHERE id = ?', [b.enabled === undefined ? null : (b.enabled ? 1 : 0), offString(off), optInString(opt), req.account.id]);
    });
    const [[a]] = await pool.query('SELECT notify_email, notify_off, notify_optin FROM accounts WHERE id = ?', [req.account.id]);
    res.json({ ok: true, enabled: !!a.notify_email, events: eventsOut(a.notify_off, a.notify_optin) });
  }));
}
