import { LINE_DUE } from '../lib/due.js';
import { imageOut } from '../lib/images.js';
import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { withTx, withRollback } from '../db.js';
import { removeFromParcel } from '../lib/removals.js';
import { trackingField, trackingUrl } from '../lib/tracking.js';
import { bad, conflict, notFound } from '../errors.js';
import { distribute, lockJoiner, recordOverpayment, sweepCredit, creditBalance, addLedger } from '../lib/ledger.js';
import { applyFee, removeFees, markParcelReceived, queuePosition, personWeights, resplitFees, feeModeOf } from '../lib/parcels.js';
import { combineParcels, uncombineParcel, withdrawInvitation, feesSet, MAX_PEOPLE } from '../lib/combine.js';
import { normalizeHandle, isValidHandle } from '../lib/handles.js';
import { round2 } from '../lib/money.js';
import { storageCase } from '../lib/storage.js';
import { reversePayments, reapplyPayments, DryRunDone } from '../lib/payment-reverse.js';

export function adminRoutes(app, { pool, notifier }) {
  const admin = [requireAdmin];

  // ── payments ──
  app.get('/api/admin/payments', admin, wrap(async (req, res) => {
    const status = ['pending', 'confirmed', 'rejected', 'reversed'].includes(req.query.status) ? req.query.status : null;
    const [rows] = await pool.query(
      `SELECT p.id, j.instagram_handle AS handle, go.title AS orderTitle, p.amount, p.method, p.reference, p.payer_name AS payerName,
              p.payer_is_address_name AS payerIsAddressName, p.address_name_snapshot AS addressName,
              p.overpay_amount AS overpayAmount, p.overpay_choice AS overpayChoice, p.overpay_note AS overpayNote, p.status, p.batch_key AS batchKey, p.created_at AS createdAt, p.reversed_at AS reversedAt, p.reverse_reason AS reverseReason
         FROM payments p JOIN joiners j ON j.id = p.joiner_id LEFT JOIN group_orders go ON go.id = p.order_id
        ${status ? 'WHERE p.status = ?' : ''} ORDER BY p.id DESC LIMIT 500`, status ? [status] : []);
    res.json({ payments: rows.map((r) => ({ ...r, payerIsAddressName: r.payerIsAddressName === null ? null : !!r.payerIsAddressName })) });
  }));

  // Verifying splits the payment across whatever's owing (no category needed),
  // records exactly which lines it settled, and handles any extra the way the
  // JOINER said when they paid. Then any credit they hold is applied.
  // Verifying is two steps so a combined payment can do the first step for EVERY part before the second: 1) mark it received and apply it to what that handle owes;
  // 2) record any extra the way the person chose, then use any credit they hold. (Doing step 2 between the parts would spend one part's extra on another handle's debt too early.)
  async function applyPayment(conn, id, adminId) {
    const [[who]] = await conn.query('SELECT joiner_id FROM payments WHERE id = ?', [id]);
    if (!who) throw notFound('No such payment');
    await lockJoiner(conn, who.joiner_id);                    // person first, then the payment
    const [[p]] = await conn.query('SELECT * FROM payments WHERE id = ? FOR UPDATE', [id]);
    if (p.status !== 'pending') throw conflict('That payment has already been dealt with', 'not_pending');
    await conn.query("UPDATE payments SET status = 'confirmed', verified_at = NOW(3), verified_by = ? WHERE id = ?", [adminId, p.id]);
    const leftover = await distribute(conn, p.joiner_id, p.order_id, p.amount, p.id);
    return { p, leftover };
  }
  async function settlePayment(conn, { p, leftover }, adminId) {
    if (leftover > 0.004) {
      await recordOverpayment(conn, { joinerId: p.joiner_id, amount: leftover, choice: p.overpay_choice, note: p.overpay_note, source: 'Payment verification overpayment', paymentId: p.id });
    }
    const spent = await sweepCredit(conn, p.joiner_id);
    await audit(conn, adminId, 'payment.verify', 'payment', p.id, { leftover });
    return { applied: round2(p.amount - leftover), leftover, creditApplied: spent, creditBalance: await creditBalance(conn, p.joiner_id) };
  }
  const verifyPaymentTx = async (conn, id, adminId) => settlePayment(conn, await applyPayment(conn, id, adminId), adminId);

  app.post('/api/admin/payments/:id/verify', admin, wrap(async (req, res) => {
    const out = await withTx(pool, (conn) => verifyPaymentTx(conn, Number(req.params.id), req.account.id));
    notifier.paymentDecided(Number(req.params.id));          // after it's saved; never holds up or breaks the response
    res.json({ ok: true, ...out });
  }));

  app.post('/api/admin/payments/:id/reject', admin, wrap(async (req, res) => {
    const [r] = await pool.query("UPDATE payments SET status = 'rejected', verified_at = NOW(3), verified_by = ? WHERE id = ? AND status = 'pending'", [req.account.id, Number(req.params.id)]);
    if (r.affectedRows !== 1) throw conflict('That payment has already been dealt with', 'not_pending');
    notifier.paymentDecided(Number(req.params.id));
    res.json({ ok: true });
  }));

  // A payment that FAILED after you verified it (a bank transfer that bounced days later): what it paid off is owed again, and the credit it created is taken back (see lib/payment-reverse.js).
  // {dryRun:true} says exactly what would change, then rolls it back. For a combined payment this covers every part of it (any part still waiting is rejected). No email is sent.
  app.post('/api/admin/payments/:id/reverse', admin, wrap(async (req, res) => {
    const b = z.object({ reason: z.string().trim().max(255).optional(), dryRun: z.boolean().optional() }).parse(req.body || {});
    const id = Number(req.params.id);
    try {
      const out = await withTx(pool, async (conn) => {
        const [[p]] = await conn.query('SELECT id, batch_key FROM payments WHERE id = ?', [id]); if (!p) throw notFound('No such payment');
        let ids = [id], waiting = [];
        if (p.batch_key) {
          const [rows] = await conn.query('SELECT id, status FROM payments WHERE batch_key = ? ORDER BY id', [p.batch_key]);
          const confirmed = rows.filter((r) => r.status === 'confirmed').map((r) => r.id); waiting = rows.filter((r) => r.status === 'pending').map((r) => r.id);
          if (confirmed.length) ids = confirmed;
        }
        const result = await reversePayments(conn, ids, { reason: b.reason || null, adminId: req.account.id });
        if (waiting.length) await conn.query("UPDATE payments SET status = 'rejected', verified_at = NOW(3), verified_by = ? WHERE id IN (?) AND status = 'pending'", [req.account.id, waiting]);
        await audit(conn, req.account.id, 'payment.reverse', 'payment', id, { ids, owedAgain: result.owedAgainTotal, creditRemoved: result.creditRemoved, spentUndone: result.creditSpentUndone, notRecovered: result.notRecovered, reason: b.reason || null });
        const full = { ...result, rejectedParts: waiting.length };
        if (b.dryRun) throw new DryRunDone(full);
        return full;
      });
      res.json({ ok: true, ...out });
    } catch (e) { if (e instanceof DryRunDone) return res.json({ ok: true, dryRun: true, ...e.result }); throw e; }
  }));

  // RE-APPLY a verified payment: put the same money where the due-first order would send it now (see lib/payment-reverse.js). {dryRun:true} shows what would move, then rolls back. For a combined payment this covers every verified part.
  app.post('/api/admin/payments/:id/reapply', admin, wrap(async (req, res) => {
    const b = z.object({ dryRun: z.boolean().optional() }).parse(req.body || {}); const id = Number(req.params.id);
    try {
      const out = await withTx(pool, async (conn) => {
        const [[p]] = await conn.query('SELECT id, batch_key FROM payments WHERE id = ?', [id]); if (!p) throw notFound('No such payment');
        let ids = [id];
        if (p.batch_key) { const [rows] = await conn.query("SELECT id FROM payments WHERE batch_key = ? AND status = 'confirmed' ORDER BY id", [p.batch_key]); if (rows.length) ids = rows.map((r) => r.id); }
        const result = await reapplyPayments(conn, ids);
        if (result.changed && !b.dryRun) await audit(conn, req.account.id, 'payment.reapply', 'payment', id, { ids, moved: result.movedTotal, lines: result.moves.map((m) => ({ claimId: m.claimId, category: m.category, change: m.change })) });
        if (b.dryRun) throw new DryRunDone(result);
        return result;
      });
      res.json({ ok: true, ...out });
    } catch (e) { if (e instanceof DryRunDone) return res.json({ ok: true, dryRun: true, ...e.result }); throw e; }
  }));

  // A combined payment (one transfer covering several of a person's handles) is several rows with one batch key: verify or reject them all at once.
  app.post('/api/admin/payments/batch/:key/verify', admin, wrap(async (req, res) => {
    const out = await withTx(pool, async (conn) => {
      const [rows] = await conn.query("SELECT id FROM payments WHERE batch_key = ? AND status = 'pending' ORDER BY id", [req.params.key]);
      if (!rows.length) throw conflict('That payment has already been dealt with', 'not_pending');
      const applied = []; for (const r of rows) applied.push(await applyPayment(conn, r.id, req.account.id));      // every part first…
      const results = []; for (const a of applied) results.push({ id: a.p.id, ...(await settlePayment(conn, a, req.account.id)) });   // …then the extras and credit
      return results;
    });
    notifier.paymentDecided(out[0].id);                       // once, for the whole payment
    res.json({ ok: true, verified: out.length, parts: out });
  }));
  app.post('/api/admin/payments/batch/:key/reject', admin, wrap(async (req, res) => {
    const [rows] = await pool.query("SELECT id FROM payments WHERE batch_key = ? AND status = 'pending' ORDER BY id", [req.params.key]);
    const [r] = await pool.query("UPDATE payments SET status = 'rejected', verified_at = NOW(3), verified_by = ? WHERE batch_key = ? AND status = 'pending'", [req.account.id, req.params.key]);
    if (!r.affectedRows) throw conflict('That payment has already been dealt with', 'not_pending');
    notifier.paymentDecided(rows[0].id);
    res.json({ ok: true, rejected: r.affectedRows });
  }));

  // ── credit ──
  app.get('/api/admin/ledger', admin, wrap(async (req, res) => {
    const handle = normalizeHandle(req.query.handle || '');
    const [rows] = await pool.query(
      `SELECT l.id, j.instagram_handle AS handle, l.kind, l.amount, l.balance_effect AS balanceEffect, l.reason, l.source, l.created_at AS createdAt
         FROM credit_ledger l JOIN joiners j ON j.id = l.joiner_id ${handle ? 'WHERE j.instagram_handle = ?' : ''} ORDER BY l.id DESC LIMIT 500`, handle ? [handle] : []);
    const [[tips]] = await pool.query("SELECT COALESCE(SUM(amount),0) AS total FROM credit_ledger WHERE kind = 'tip'");
    res.json({ entries: rows, tipsTotal: round2(tips.total) });
  }));

  app.post('/api/admin/credit/remove', admin, wrap(async (req, res) => {
    const b = z.object({ handle: z.string().min(1), amount: z.number().positive().max(100000), reason: z.string().trim().max(255).optional() }).parse(req.body);
    await withTx(pool, async (conn) => {
      const [[j]] = await conn.query('SELECT id FROM joiners WHERE instagram_handle = ?', [normalizeHandle(b.handle)]);
      if (!j) throw notFound('No such handle');
      await lockJoiner(conn, j.id);
      const balance = await creditBalance(conn, j.id);
      if (b.amount > balance + 0.004) throw bad(`They only have £${balance.toFixed(2)} unspent — credit already applied to costs can't be removed.`, 'credit_already_spent');
      await addLedger(conn, { joinerId: j.id, kind: 'removed', amount: b.amount, effect: -b.amount, reason: b.reason, source: 'Admin override' });
      await audit(conn, req.account.id, 'credit.remove', 'joiner', j.id, b);
    });
    res.json({ ok: true });
  }));

  // Turn unspent credit into a tip — only the GOM can, and only when the person has asked. Two rows keep the books honest: the credit
  // leaves their balance, and the same amount is recorded as a tip (which never touches a balance).
  app.post('/api/admin/credit/tip', admin, wrap(async (req, res) => {
    const b = z.object({
      handle: z.string().min(1), reason: z.string().trim().max(255).optional(),
      amount: z.number().positive().max(100000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places'),
    }).parse(req.body);
    await withTx(pool, async (conn) => {
      const [[j]] = await conn.query('SELECT id FROM joiners WHERE instagram_handle = ?', [normalizeHandle(b.handle)]);
      if (!j) throw notFound('No such handle');
      await lockJoiner(conn, j.id);
      const balance = await creditBalance(conn, j.id);
      if (b.amount > balance + 0.004) throw bad(`They only have £${balance.toFixed(2)} unspent credit, so £${b.amount.toFixed(2)} can't be turned into a tip.`, 'not_enough_credit');
      const reason = b.reason || 'Converted to a tip at their request';
      await addLedger(conn, { joinerId: j.id, kind: 'removed', amount: b.amount, effect: -b.amount, reason, source: 'Converted to tip' });
      await addLedger(conn, { joinerId: j.id, kind: 'tip', amount: b.amount, effect: 0, reason, source: 'Converted from credit' });
      await audit(conn, req.account.id, 'credit.tip', 'joiner', j.id, b);
    });
    res.json({ ok: true });
  }));

  // ── packing queue ──
  app.get('/api/admin/packing', admin, wrap(async (req, res) => {
    const status = ['requested', 'paused', 'packed', 'shipped', 'received'].includes(req.query.status) ? req.query.status : 'requested';          // 'paused' = requests the joiner has parked (not in the queue)
    // ?q= searches EVERY parcel (whatever its status): by parcel number, the person's handle, or the tracking number
    const q = String(req.query.q || '').trim().replace(/^@/, '').slice(0, 40), like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const [parcels] = await pool.query(
      `SELECT p.id, p.joiner_id AS joinerId, j.instagram_handle AS handle, (j.verified_at IS NOT NULL) AS handleVerified, p.method, p.tracking_no AS trackingNo, p.declared_value AS declaredValue, p.notes, p.bias, p.lomo_name AS lomoName, p.lomo_source AS lomoSource, p.status,
              p.requested_at, p.paused_at, TIMESTAMPDIFF(DAY, p.paused_at, NOW(3)) AS pausedDays, p.doms_total AS domsTotal, p.packaging_total AS packagingTotal, p.packed_date AS packedDate, p.shipped_date AS shippedDate, p.received_date AS receivedDate,
              p.address_checked_at AS addressCheckedAt, p.lomo_checked_at AS lomoCheckedAt, p.bias_checked_at AS biasCheckedAt, p.fee_split AS feeSplitSetting, p.weight_g AS weightG, p.package_weight_g AS packageWeightG, p.fees_check_needed AS feesCheckNeeded,
              ad.full_name AS deliveryName, ad.address AS deliveryAddress, ad.phone AS deliveryPhone, ad.email AS deliveryEmail
         FROM parcels p JOIN joiners j ON j.id = p.joiner_id LEFT JOIN addresses ad ON ad.joiner_id = j.id
        WHERE ${q ? "p.status <> 'cancelled' AND (p.id = ? OR j.instagram_handle LIKE ? OR p.tracking_no LIKE ?)" : status === 'paused' ? "p.status = 'requested' AND p.paused_at IS NOT NULL" : status === 'requested' ? 'p.status = ? AND p.paused_at IS NULL' : 'p.status = ?'} ORDER BY ${q ? '(p.id = ?) DESC, p.id DESC' : 'p.requested_at, p.id'}`, q ? [Number(q) || 0, like, like, Number(q) || 0] : status === 'paused' ? [] : [status]);   // a search puts the exact parcel number first
    const ids = parcels.map((p) => p.id);
    const items = ids.length ? (await pool.query(
      'SELECT pi.parcel_id, c.id AS claimId, c.joiner_id AS ownerId, c.label, pi.packed_at AS packedAt, pi.added_at AS addedAt, jc.instagram_handle AS owner, pi.doms_share AS doms, pi.packaging_share AS packaging, COALESCE(go.title, \'Shop (on hand)\') AS orderTitle, im.filename AS imgFile, im.width AS imgW, im.height AS imgH FROM parcel_items pi JOIN claims c ON c.id = pi.claim_id JOIN joiners jc ON jc.id = c.joiner_id LEFT JOIN items it ON it.id = c.item_id LEFT JOIN group_orders go ON go.id = c.order_id LEFT JOIN leftover_items lo ON lo.id = c.leftover_item_id LEFT JOIN images im ON im.id = COALESCE(it.image_id, lo.image_id) WHERE pi.parcel_id IN (?) ORDER BY c.id', [ids]))[0] : [];
    for (const i of items) { i.image = imageOut(i.imgFile, i.imgW, i.imgH); delete i.imgFile; delete i.imgW; delete i.imgH; }
    // Money still owing on the claims in each parcel — a HEADS-UP for the GOM, never a block: people often pay the last balance together with the postage.
    // Per person (a shared parcel can hold a friend's items), by cost category, plus any payment of theirs that is waiting for the GOM to verify.
    const [owingRows] = ids.length ? await pool.query(
      `SELECT pi.parcel_id AS parcelId, c.joiner_id AS joinerId, j.instagram_handle AS handle, cc.category, SUM(cc.cost - cc.paid) AS owed
         FROM parcel_items pi JOIN claims c ON c.id = pi.claim_id AND c.status = 'confirmed' JOIN joiners j ON j.id = c.joiner_id
         JOIN claim_costs cc ON cc.claim_id = c.id AND cc.cost > cc.paid
        WHERE pi.parcel_id IN (?) GROUP BY pi.parcel_id, c.joiner_id, j.instagram_handle, cc.category ORDER BY pi.parcel_id, j.instagram_handle, FIELD(cc.category, 'initials', 'ems', 'customs', 'doms', 'packaging')`, [ids]) : [[]];
    const owingJoiners = [...new Set(owingRows.map((r) => r.joinerId))];
    const [pendingRows] = owingJoiners.length ? await pool.query("SELECT joiner_id AS joinerId, SUM(amount) AS pending FROM payments WHERE status = 'pending' AND joiner_id IN (?) GROUP BY joiner_id", [owingJoiners]) : [[]];
    const pendingOf = new Map(pendingRows.map((r) => [r.joinerId, Number(r.pending)]));
    const owingOf = (parcelId) => {
      const by = new Map();
      for (const r of owingRows.filter((x) => x.parcelId === parcelId)) {
        if (!by.has(r.joinerId)) by.set(r.joinerId, { handle: r.handle, total: 0, categories: [], pending: pendingOf.get(r.joinerId) || 0 });
        const e = by.get(r.joinerId); e.total = round2(e.total + Number(r.owed)); e.categories.push({ category: r.category, owed: round2(Number(r.owed)) });
      }
      return [...by.values()];
    };      // the item's picture (or null), for the packing list
    const comps = ids.length ? (await pool.query(
      `SELECT pc.parcel_id, pc.joiner_id AS joinerId, pc.status, pc.how, pc.bias, pc.lomo_name AS lomoName, pc.lomo_source AS lomoSource, pc.notes, pc.lomo_checked_at AS lomoChecked, pc.bias_checked_at AS biasChecked, pc.weight_g AS weightG, jf.instagram_handle AS handle
         FROM parcel_companions pc JOIN joiners jf ON jf.id = pc.joiner_id WHERE pc.parcel_id IN (?) ORDER BY pc.id`, [ids]))[0] : [];
    for (const p of parcels) {
      p.handleVerified = !!p.handleVerified;
      p.queuePosition = await queuePosition(pool, p);
      const mine = items.filter((i) => i.parcel_id === p.id);
      p.items = mine.map((i) => ({ claimId: i.claimId, label: i.label, orderTitle: i.orderTitle, addedLater: !!i.addedAt, packed: !!i.packedAt, owner: i.owner, image: i.image }));
      p.owing = owingOf(p.id);
      p.addressChecked = !!p.addressCheckedAt; p.lomoChecked = !!p.lomoCheckedAt; p.biasChecked = !!p.biasCheckedAt;
      p.feesSet = feesSet({ doms_total: p.domsTotal, packaging_total: p.packagingTotal });
      p.companions = comps.filter((c) => c.parcel_id === p.id).map((c) => ({ handle: c.handle, status: c.status, how: c.how, bias: c.bias, lomoName: c.lomoName, lomoSource: c.lomoSource, notes: c.notes, lomoChecked: !!c.lomoChecked, biasChecked: !!c.biasChecked }));
      p.maxPeople = MAX_PEOPLE;
      // who is in it, what each person's things weigh, and what each owes of the fees — so the GOM can see how the split works out
      const live = p.companions.filter((c) => c.status === 'accepted');
      if (live.length) {
        const w = await personWeights(pool, p.id);
        const who = [{ handle: p.handle, role: 'recipient', joinerId: p.joinerId, explicit: p.weightG }, ...comps.filter((c) => c.parcel_id === p.id && c.status === 'accepted').map((c) => ({ handle: c.handle, role: 'friend', joinerId: c.joinerId, explicit: c.weightG }))];
        p.people = who.map((x) => ({ handle: x.handle, role: x.role, items: mine.filter((i) => i.ownerId === x.joinerId).length, weightG: x.explicit ?? null, estimatedG: w.get(x.joinerId)?.estimated ?? 0, usedG: w.get(x.joinerId)?.used ?? 0,
          doms: Math.round(mine.filter((i) => i.ownerId === x.joinerId).reduce((s, i) => s + Number(i.doms), 0) * 100) / 100, packaging: Math.round(mine.filter((i) => i.ownerId === x.joinerId).reduce((s, i) => s + Number(i.packaging), 0) * 100) / 100 }));
        p.feeSplit = { mode: feeModeOf({ fee_split: p.feeSplitSetting, method: p.method }), auto: !p.feeSplitSetting };
      } else { p.people = []; p.feeSplit = null; }
      for (const k of ['feeSplitSetting', 'weightG', 'joinerId']) delete p[k];
      p.requestedAt = p.requested_at; delete p.requested_at;
      p.paused = !!p.paused_at; p.pausedAt = p.paused_at ? new Date(p.paused_at).toISOString() : null; delete p.paused_at; p.pausedDays = p.paused ? Number(p.pausedDays) : null;
      p.trackingUrl = trackingUrl(p.method, p.trackingNo);
      delete p.addressCheckedAt; delete p.lomoCheckedAt; delete p.biasCheckedAt;
    }
    const [[pc]] = await pool.query("SELECT COUNT(*) AS n FROM parcels WHERE status = 'requested' AND paused_at IS NOT NULL");
    res.json({ parcels, pausedCount: Number(pc.n) });
  }));

  const parcelAction = (name, from, apply) => app.post(`/api/admin/parcels/:id/${name}`, admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT id, status, paused_at FROM parcels WHERE id = ? FOR UPDATE', [id]);
      if (!p) throw notFound('No such parcel');
      if (!from.includes(p.status)) throw conflict(`That parcel is ${p.status}, so it can't be marked ${name}`, 'bad_state');
      if (name === 'packed' && p.paused_at) throw conflict("This request is paused — they're waiting for more items — so it can't be packed until they resume it.", 'paused');
      await apply(conn, id, req);
      await audit(conn, req.account.id, `parcel.${name}`, 'parcel', id);
    });
    if (name === 'shipped') notifier.parcelShipped(id);
    res.json({ ok: true });
  }));
  // A parcel can only be marked packed once everything that applies is ticked off: every item, the address, and the
  // Lomo name / bias name when the parcel has them.
  async function requireChecklist(conn, id) {
    const [[p]] = await conn.query('SELECT lomo_name, bias, address_checked_at, lomo_checked_at, bias_checked_at FROM parcels WHERE id = ?', [id]);
    const [[t]] = await conn.query('SELECT COUNT(*) AS total, COALESCE(SUM(packed_at IS NOT NULL), 0) AS ticked FROM parcel_items WHERE parcel_id = ?', [id]);
    const missing = [];
    if (t.ticked < t.total) missing.push(`${t.total - t.ticked} item${t.total - t.ticked === 1 ? '' : 's'}`);
    if (p.lomo_name && !p.lomo_checked_at) missing.push('the Lomo name');
    if (p.bias && !p.bias_checked_at) missing.push('the bias name');
    const [cs] = await conn.query('SELECT pc.status, pc.bias, pc.lomo_name, pc.lomo_checked_at, pc.bias_checked_at, j.instagram_handle AS handle FROM parcel_companions pc JOIN joiners j ON j.id = pc.joiner_id WHERE pc.parcel_id = ? ORDER BY pc.id', [id]);
    const waiting = cs.filter((c) => c.status === 'invited');
    if (waiting.length) throw conflict(`${waiting.map((c) => `@${c.handle}`).join(', ')} ${waiting.length === 1 ? "hasn't" : "haven't"} answered the invitation to share this parcel yet — wait for ${waiting.length === 1 ? 'them' : 'them'}, or remove the invitation${waiting.length === 1 ? '' : 's'}.`, 'companion_pending');
    for (const c of cs.filter((x) => x.status === 'accepted')) {
      if (c.lomo_name && !c.lomo_checked_at) missing.push(`the Lomo name for @${c.handle}`);
      if (c.bias && !c.bias_checked_at) missing.push(`the bias name for @${c.handle}`);
    }
    if (missing.length) throw conflict(`Not everything is ticked off yet: ${missing.join(', ')}.`, 'checklist_incomplete');
  }
  const setStage = (status, dateCol, pipeline) => async (conn, id) => {
    await conn.query(`UPDATE parcels SET status = ?, ${dateCol} = CURDATE() WHERE id = ?`, [status, id]);
    await conn.query('UPDATE claims SET pipeline = ? WHERE id IN (SELECT claim_id FROM parcel_items WHERE parcel_id = ?)', [pipeline, id]);
  };
  parcelAction('packed', ['requested'], async (conn, id) => { await requireChecklist(conn, id); await setStage('packed', 'packed_date', 'packed')(conn, id); });
  parcelAction('shipped', ['packed'], async (conn, id, req) => {            // an optional tracking number can go with it (blank = none)
    const { trackingNo } = z.object({ trackingNo: trackingField.optional() }).parse(req.body || {});
    await setStage('shipped', 'shipped_date', 'shipped')(conn, id);
    if (trackingNo !== undefined) await conn.query('UPDATE parcels SET tracking_no = ? WHERE id = ?', [trackingNo, id]);
  });
  // Add, fix or remove the tracking number afterwards (once it is packed). Joiners see it once it is shipped. Nothing is emailed.
  app.patch('/api/admin/parcels/:id/tracking', admin, wrap(async (req, res) => {
    const { trackingNo } = z.object({ trackingNo: trackingField }).parse(req.body);
    const id = Number(req.params.id); let method = null;
    await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT id, status, method FROM parcels WHERE id = ? FOR UPDATE', [id]);
      if (!p) throw notFound('No such parcel');
      if (!['packed', 'shipped', 'received'].includes(p.status)) throw conflict(`That parcel is ${p.status} — a tracking number can be added once it is packed.`, 'bad_state');
      await conn.query('UPDATE parcels SET tracking_no = ? WHERE id = ?', [trackingNo, id]); method = p.method;
      await audit(conn, req.account.id, 'parcel.tracking', 'parcel', id, { trackingNo });
    });
    res.json({ ok: true, trackingNo, trackingUrl: trackingUrl(method, trackingNo) });
  }));
  parcelAction('received', ['shipped'], (conn, id) => markParcelReceived(conn, id)); // on the joiner's behalf
  parcelAction('cancel', ['requested'], async (conn, id) => {
    await removeFees(conn, id);
    await conn.query("UPDATE parcels SET status = 'cancelled' WHERE id = ?", [id]);
  });

  // ── combined shipping: two friends' items in one parcel, to one address ──
  // Which other parcels in the queue could be folded into this one (same postage method and customs value, someone else's, nothing shared, no fees yet).
  app.get('/api/admin/parcels/:id/combine-candidates', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const [[p]] = await pool.query('SELECT id, joiner_id, method, declared_value, status, doms_total, packaging_total FROM parcels WHERE id = ?', [id]);
    if (!p) throw notFound('No such parcel');
    const [rows] = await pool.query(
      `SELECT o.id, j.instagram_handle AS handle, o.method, o.requested_at AS requestedAt,
              (SELECT GROUP_CONCAT(c.label ORDER BY c.id SEPARATOR ' | ') FROM parcel_items pi JOIN claims c ON c.id = pi.claim_id WHERE pi.parcel_id = o.id) AS labels
         FROM parcels o JOIN joiners j ON j.id = o.joiner_id
        WHERE o.status = 'requested' AND o.paused_at IS NULL AND o.id <> ? AND o.joiner_id <> ? AND LOWER(o.method) = LOWER(?) AND o.declared_value <=> ? AND COALESCE(o.doms_total, 0) = 0 AND COALESCE(o.packaging_total, 0) = 0
          AND NOT EXISTS (SELECT 1 FROM parcel_companions pc WHERE pc.parcel_id = o.id)
          AND o.joiner_id NOT IN (SELECT joiner_id FROM parcel_companions WHERE parcel_id = ?) ORDER BY o.requested_at, o.id`, [id, p.joiner_id, p.method, p.declared_value, id]);
    const [[people]] = await pool.query("SELECT 1 + COUNT(*) AS n FROM parcel_companions WHERE parcel_id = ? AND status <> 'declined'", [id]);
    const eligible = p.status === 'requested' && !feesSet(p) && people.n < MAX_PEOPLE;
    res.json({ eligible, candidates: eligible ? rows.map((r) => ({ id: r.id, handle: r.handle, method: r.method, requestedAt: r.requestedAt, items: (r.labels || '').split(' | ').filter(Boolean) })) : [] });
  }));
  app.post('/api/admin/parcels/:id/combine', admin, wrap(async (req, res) => {
    const b = z.object({ withParcelId: z.number().int().positive(), confirmed: z.literal(true, { errorMap: () => ({ message: "Please confirm that you've checked this with both people" }) }) }).parse(req.body);
    const out = await withTx(pool, (conn) => combineParcels(conn, { parcelId: Number(req.params.id), withParcelId: b.withParcelId, adminId: req.account.id }));
    res.json({ ok: true, ...out });
  }));
  app.post('/api/admin/parcels/:id/uncombine', admin, wrap(async (req, res) => {
    const b = z.object({ friend: z.string().max(60).optional() }).parse(req.body || {});
    const out = await withTx(pool, (conn) => uncombineParcel(conn, { parcelId: Number(req.params.id), adminId: req.account.id, handle: b.friend || null }));
    res.json({ ok: true, ...out });
  }));
  app.delete('/api/admin/parcels/:id/companion', admin, wrap(async (req, res) => {          // take back an invitation nobody has accepted
    await withTx(pool, async (conn) => { await withdrawInvitation(conn, { parcelId: Number(req.params.id), handle: req.query.friend || null }); await audit(conn, req.account.id, 'parcel.invitation_removed', 'parcel', Number(req.params.id)); });
    res.json({ ok: true });
  }));

  // What the whole parcel weighed (grams) — noted while packing so the postage quote can be done later without weighing it again. null clears it.
  app.put('/api/admin/parcels/:id/weight', admin, wrap(async (req, res) => {
    const b = z.object({ grams: z.number().int().min(1).max(5_000_000).nullable() }).parse(req.body);
    const id = Number(req.params.id);
    const [[p]] = await pool.query('SELECT id, status FROM parcels WHERE id = ?', [id]);
    if (!p) throw notFound('No such parcel');
    if (p.status === 'cancelled') throw conflict('That parcel is cancelled', 'bad_state');
    await pool.query('UPDATE parcels SET package_weight_g = ? WHERE id = ?', [b.grams, id]);
    await audit(pool, req.account.id, 'parcel.weight', 'parcel', id, { grams: b.grams });
    res.json({ ok: true, grams: b.grams });
  }));

  // How a shared parcel's fees are split between its people, and each person's weight. mode: "auto" (by weight for worldwide postage, equally for UK), "equal", or "weight".
  // weights: { handle: grams | null } — what you weighed for that person (blank = estimated from their items). Fees already on the parcel are shared out again.
  app.post('/api/admin/parcels/:id/split', admin, wrap(async (req, res) => {
    const b = z.object({ mode: z.enum(['auto', 'equal', 'weight']).optional(), weights: z.record(z.string().max(60), z.number().int().min(1).max(5_000_000).nullable()).optional() })
      .refine((v) => v.mode !== undefined || (v.weights && Object.keys(v.weights).length), 'Say how to split the fees or give a weight').parse(req.body);
    const id = Number(req.params.id);
    const out = await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT id, joiner_id, status FROM parcels WHERE id = ? FOR UPDATE', [id]);
      if (!p) throw notFound('No such parcel');
      if (p.status !== 'requested') throw conflict("That parcel has already been packed, so how its fees are split can't change", 'bad_state');
      const [people] = await conn.query("SELECT j.instagram_handle AS handle, j.id AS joinerId FROM joiners j WHERE j.id = ? UNION SELECT j.instagram_handle, j.id FROM parcel_companions pc JOIN joiners j ON j.id = pc.joiner_id WHERE pc.parcel_id = ? AND pc.status = 'accepted'", [p.joiner_id, id]);
      if (b.mode !== undefined) await conn.query('UPDATE parcels SET fee_split = ? WHERE id = ?', [b.mode === 'auto' ? null : b.mode, id]);
      for (const [raw, grams] of Object.entries(b.weights || {})) {
        const who = people.find((x) => x.handle === normalizeHandle(raw));
        if (!who) throw bad(`@${normalizeHandle(raw)} isn't one of the people on this parcel`);
        if (who.joinerId === p.joiner_id) await conn.query('UPDATE parcels SET weight_g = ? WHERE id = ?', [grams, id]);
        else await conn.query('UPDATE parcel_companions SET weight_g = ? WHERE parcel_id = ? AND joiner_id = ?', [grams, id, who.joinerId]);
      }
      await resplitFees(conn, id);
      await audit(conn, req.account.id, 'parcel.split', 'parcel', id, b);
      return { ok: true };
    });
    res.json(out);
  }));

  // Set postage (Doms) and/or the packaging fee for a parcel — typed in by hand each time, before it's marked packed.
  // One request saves both, so a parcel never ends up with half its fees.
  app.post('/api/admin/parcels/:id/fees', admin, wrap(async (req, res) => {
    const fee = z.number().min(0).max(10000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');
    const b = z.object({ doms: fee.optional(), packaging: fee.optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).refine((v) => v.doms !== undefined || v.packaging !== undefined, 'Give a postage and/or packaging amount').parse(req.body);          // dueDate: when these fees are due
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT status FROM parcels WHERE id = ?', [id]);
      if (!p) throw notFound('No such parcel');
      if (p.status !== 'requested') throw conflict('Fees can only be set while the parcel is still in the queue, before it is marked packed', 'bad_state');
      if (b.doms !== undefined) await applyFee(conn, id, 'doms', round2(b.doms), b.dueDate);
      if (b.packaging !== undefined) await applyFee(conn, id, 'packaging', round2(b.packaging), b.dueDate);
      await conn.query('UPDATE parcels SET fees_check_needed = 0 WHERE id = ?', [id]);                           // you've looked at the fees
      await audit(conn, req.account.id, 'parcel.fees', 'parcel', id, b);
    });
    res.json({ ok: true });
  }));

  // (older, postage-only form of the same thing)
  // "Postage is fine": items were added after the fees were set, you've checked them and want the reminder gone.
  app.post('/api/admin/parcels/:id/fees-checked', admin, wrap(async (req, res) => {
    const [r] = await pool.query('UPDATE parcels SET fees_check_needed = 0 WHERE id = ?', [Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such parcel');
    res.json({ ok: true });
  }));

  app.post('/api/admin/parcels/:id/doms', admin, wrap(async (req, res) => {
    const { total } = z.object({ total: z.number().min(0).max(10000) }).parse(req.body);
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT status FROM parcels WHERE id = ?', [id]);
      if (!p) throw notFound('No such parcel');
      if (p.status !== 'requested') throw conflict('Postage can only be set while the parcel is still in the queue', 'bad_state');
      await applyFee(conn, id, 'doms', round2(total));
      await audit(conn, req.account.id, 'parcel.doms', 'parcel', id, { total });
    });
    res.json({ ok: true });
  }));

  // ── blocked ("blacklisted") handles, and people who deleted their account ──
  const handleField = z.string().min(1).max(40);
  app.post('/api/admin/joiners/block', admin, wrap(async (req, res) => {
    const b = z.object({ handle: handleField, reason: z.string().trim().min(1).max(255) }).parse(req.body);
    const handle = normalizeHandle(b.handle);
    if (!isValidHandle(handle)) throw bad('That is not a valid Instagram handle');
    await withTx(pool, async (conn) => {
      // works on handles that have never claimed too, so you can block someone in advance
      await conn.query('INSERT INTO joiners (instagram_handle, is_blocked, blocked_reason, blocked_at) VALUES (?,1,?,NOW(3)) ON DUPLICATE KEY UPDATE is_blocked = 1, blocked_reason = VALUES(blocked_reason), blocked_at = NOW(3)', [handle, b.reason]);
      await audit(conn, req.account.id, 'joiner.block', 'joiner', null, { handle, reason: b.reason });
    });
    res.json({ ok: true });
  }));
  app.post('/api/admin/joiners/unblock', admin, wrap(async (req, res) => {
    const { handle } = z.object({ handle: handleField }).parse(req.body);
    const [r] = await pool.query('UPDATE joiners SET is_blocked = 0, blocked_reason = NULL, blocked_at = NULL WHERE instagram_handle = ?', [normalizeHandle(handle)]);
    if (r.affectedRows !== 1) throw notFound('No such handle');
    await audit(pool, req.account.id, 'joiner.unblock', 'joiner', null, { handle });
    res.json({ ok: true });
  }));
  // Who needs your attention: blocked handles, and handles whose owner deleted their account — with what's still owed or held.
  app.get('/api/admin/joiners/flagged', admin, wrap(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT j.instagram_handle AS handle, j.is_blocked AS blocked, j.blocked_reason AS blockedReason, j.account_deleted_at AS accountDeletedAt,
              (SELECT COALESCE(SUM(cc.cost - cc.paid), 0) FROM claim_costs cc JOIN claims c ON c.id = cc.claim_id
                WHERE c.joiner_id = j.id AND c.status = 'confirmed' AND cc.cost > cc.paid) AS owed,
              (SELECT COALESCE(SUM(balance_effect), 0) FROM credit_ledger WHERE joiner_id = j.id) AS credit,
              (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE joiner_id = j.id AND kind = 'forfeited') AS forfeited,
              (SELECT COUNT(*) FROM claims WHERE joiner_id = j.id AND status = 'confirmed' AND pipeline <> 'completed') AS openClaims
         FROM joiners j WHERE j.is_blocked = 1 OR (j.account_deleted_at IS NOT NULL AND j.anonymised_at IS NULL) ORDER BY j.instagram_handle`);   // (anonymised people have nothing left to settle)
    res.json({ joiners: rows.map((r) => ({ ...r, blocked: !!r.blocked, owed: round2(r.owed), credit: round2(r.credit), forfeited: round2(r.forfeited) })) });
  }));

  // Goodwill / correction: add credit by hand (e.g. putting back something forfeited when a person turns up).
  app.post('/api/admin/credit/add', admin, wrap(async (req, res) => {
    const b = z.object({ handle: handleField, amount: z.number().positive().max(100000), reason: z.string().trim().min(1).max(255) }).parse(req.body);
    await withTx(pool, async (conn) => {
      const [[j]] = await conn.query('SELECT id FROM joiners WHERE instagram_handle = ?', [normalizeHandle(b.handle)]);
      if (!j) throw notFound('No such handle');
      await lockJoiner(conn, j.id);
      await addLedger(conn, { joinerId: j.id, kind: 'credit', amount: b.amount, effect: b.amount, reason: b.reason, source: 'Admin credit' });
      await sweepCredit(conn, j.id);
      await audit(conn, req.account.id, 'credit.add', 'joiner', j.id, b);
    });
    res.json({ ok: true });
  }));

  // Tick (or untick) items as they go in the box. No claimIds = every item in the parcel. Saved straight away.
  // Take one item out of a shipping request that hasn't been packed (say it was marked "on hand" by mistake): it goes back to the stage you pick, its postage and packaging come off and the parcel's totals are shared out again.
  // `preview: true` runs exactly the same thing and rolls it back, so you see who it changes before anything does.
  app.post('/api/admin/parcels/:id/remove-item', admin, wrap(async (req, res) => {
    const b = z.object({ claimId: z.number().int().positive(), stage: z.string().max(60).optional(), preview: z.boolean().optional() }).parse(req.body);
    const run = (conn) => removeFromParcel(conn, { parcelId: Number(req.params.id), claimId: b.claimId, stage: b.stage, adminId: req.account.id });
    if (b.preview) return res.json({ preview: true, ...(await withRollback(pool, run)) });
    res.json({ ok: true, ...(await withTx(pool, run)) });
  }));

  app.post('/api/admin/parcels/:id/items-packed', admin, wrap(async (req, res) => {
    const b = z.object({ packed: z.boolean(), claimIds: z.array(z.number().int().positive()).max(1000, 'At most 1000 items at a time').optional() }).parse(req.body);
    const id = Number(req.params.id);
    const out = await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT status FROM parcels WHERE id = ? FOR UPDATE', [id]);
      if (!p) throw notFound('No such parcel');
      if (p.status !== 'requested') throw conflict(`That parcel is ${p.status}, so its checklist can't be changed`, 'bad_state');
      if (b.claimIds?.length) {
        const [mine] = await conn.query('SELECT claim_id FROM parcel_items WHERE parcel_id = ? AND claim_id IN (?)', [id, b.claimIds]);
        if (mine.length !== new Set(b.claimIds).size) throw notFound('One of those items is not in this parcel');
      }
      await conn.query(`UPDATE parcel_items SET packed_at = ${b.packed ? 'COALESCE(packed_at, NOW(3))' : 'NULL'} WHERE parcel_id = ?${b.claimIds?.length ? ' AND claim_id IN (?)' : ''}`,
        b.claimIds?.length ? [id, b.claimIds] : [id]);
      const [[t]] = await conn.query('SELECT COUNT(*) AS total, COALESCE(SUM(packed_at IS NOT NULL), 0) AS ticked FROM parcel_items WHERE parcel_id = ?', [id]);
      return { ticked: Number(t.ticked), total: t.total };
    });
    res.json({ ok: true, ...out });
  }));

  // Confirm the delivery address / Lomo name / bias name for a parcel.
  app.post('/api/admin/parcels/:id/checks', admin, wrap(async (req, res) => {
    const b = z.object({ address: z.boolean().optional(), lomo: z.boolean().optional(), bias: z.boolean().optional(), friend: z.union([z.boolean(), z.string().max(60)]).optional() })
      .refine((v) => Object.keys(v).filter((k) => k !== 'friend').length > 0, 'Say which check to change').parse(req.body);
    if (b.friend && b.address !== undefined) throw bad("The delivery address belongs to the person it's posted to, not their friend");
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      const [[p]] = await conn.query('SELECT status FROM parcels WHERE id = ? FOR UPDATE', [id]);
      if (!p) throw notFound('No such parcel');
      if (p.status !== 'requested') throw conflict(`That parcel is ${p.status}, so its checklist can't be changed`, 'bad_state');
      const set = [];
      for (const [key, col] of [['address', 'address_checked_at'], ['lomo', 'lomo_checked_at'], ['bias', 'bias_checked_at']]) {
        if (b[key] !== undefined) set.push(`${col} = ${b[key] ? 'COALESCE(' + col + ', NOW(3))' : 'NULL'}`);
      }
      if (b.friend) {                                                                   // a friend's own Lomo name / bias name — `true` = every friend, or one friend's handle
        const only = typeof b.friend === 'string' ? normalizeHandle(b.friend) : null;
        const [r] = await conn.query(`UPDATE parcel_companions SET ${set.join(', ')} WHERE parcel_id = ? AND status = 'accepted'${only ? ' AND joiner_id = (SELECT id FROM joiners WHERE instagram_handle = ?)' : ''}`, only ? [id, only] : [id]);
        if (!r.affectedRows && !(await conn.query("SELECT 1 FROM parcel_companions WHERE parcel_id = ? AND status = 'accepted'", [id]))[0].length) throw notFound('That parcel is not shared with anyone');
        if (!r.affectedRows && only) throw notFound(`@${only} isn't sharing this parcel`);
      } else await conn.query(`UPDATE parcels SET ${set.join(', ')} WHERE id = ?`, [id]);
    });
    res.json({ ok: true });
  }));

  // ── what is overdue ──
  // Payments: confirmed claims still owing after their pay-by date (the item's own date, else its group order's). A date lives all day,
  // so something due today is not overdue until tomorrow. Storage: items sitting ready to pack past their keep-until date.
  app.get('/api/admin/overdue', admin, wrap(async (req, res) => {
    const [pay] = await pool.query(
      `SELECT c.id AS claimId, j.instagram_handle AS handle, c.label, COALESCE(go.title, 'Shop (on hand)') AS orderTitle,
              MIN(${LINE_DUE}) AS due, (c.pay_by IS NOT NULL OR i.payment_deadline IS NOT NULL) AS ownDate,
              SUM(cc.cost - cc.paid) AS owed, SUM(CASE WHEN cc.category <> 'initials' THEN cc.cost - cc.paid ELSE 0 END) AS feesOwed,
              DATEDIFF(CURDATE(), MIN(${LINE_DUE})) AS daysOverdue,
              (SELECT n.sent_at FROM notification_log n WHERE n.kind = 'overdue_reminder' AND n.ref_id = c.id) AS remindedAt
         FROM claims c JOIN joiners j ON j.id = c.joiner_id JOIN claim_costs cc ON cc.claim_id = c.id AND cc.cost > cc.paid
         LEFT JOIN items i ON i.id = c.item_id LEFT JOIN group_orders go ON go.id = c.order_id
        WHERE c.status = 'confirmed' AND (${LINE_DUE}) < CURDATE()
        GROUP BY c.id, j.instagram_handle, c.label, go.title, c.pay_by, i.payment_deadline
       ORDER BY daysOverdue DESC, handle, c.id LIMIT 1000`);                // only the lines that are themselves overdue: a fee has its own due date
    const [sto] = await pool.query(
      `SELECT c.id AS claimId, j.instagram_handle AS handle, c.label, COALESCE(go.title, 'Shop (on hand)') AS orderTitle, c.size_bucket AS size,
              c.ready_to_pack_date AS readyDate, (c.storage_deadline_override IS NOT NULL) AS overridden,
              COALESCE(c.storage_deadline_override, DATE_ADD(c.ready_to_pack_date, INTERVAL ${storageCase()} DAY)) AS deadline,
              DATEDIFF(CURDATE(), COALESCE(c.storage_deadline_override, DATE_ADD(c.ready_to_pack_date, INTERVAL ${storageCase()} DAY))) AS daysOverdue
         FROM claims c JOIN joiners j ON j.id = c.joiner_id LEFT JOIN group_orders go ON go.id = c.order_id
        WHERE c.status = 'confirmed' AND c.pipeline NOT IN ('packed', 'shipped', 'completed')
          AND (c.ready_to_pack_date IS NOT NULL OR c.storage_deadline_override IS NOT NULL)
       HAVING deadline < CURDATE() ORDER BY daysOverdue DESC, handle, c.id LIMIT 1000`);
    const [prox] = await pool.query(
      `SELECT pp.id, p.name AS proxy, pp.summary, pp.deadline, DATEDIFF(CURDATE(), pp.deadline) AS daysOverdue
         FROM proxy_payments pp JOIN proxies p ON p.id = pp.proxy_id WHERE pp.is_paid = 0 AND pp.deadline < CURDATE() ORDER BY daysOverdue DESC, pp.id`);
    const payments = pay.map((r) => ({ ...r, owed: round2(r.owed), feesOwed: round2(r.feesOwed), ownDate: !!r.ownDate }));
    res.json({
      payments, storage: sto.map((r) => ({ ...r, overridden: !!r.overridden })), proxy: prox,
      totals: { paymentsOwed: round2(payments.reduce((t, r) => t + r.owed, 0)), people: new Set(payments.map((r) => r.handle)).size, storageItems: sto.length, proxyPayments: prox.length },
    });
  }));
}
