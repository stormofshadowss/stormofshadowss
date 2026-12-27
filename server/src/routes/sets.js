import { lockItemOfSet } from '../lib/sets.js';
import { checkPurchaseLimit } from '../lib/claim-create.js';
import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { withTx, withRollback } from '../db.js';
import { fillAllGaps } from '../lib/fill-gaps.js';
import { STAGES } from '../lib/incoming.js';
import { bad, conflict, notFound, HttpError } from '../errors.js';
import { normalizeHandle, isValidHandle } from '../lib/handles.js';
import { lockJoiner, sweepCredit, addLedger } from '../lib/ledger.js';
import { cancelClaim } from '../lib/cancel.js';
import { addClaimCosts } from '../lib/ledger.js';
import { withMarkup } from '../lib/markup.js';
import { round2, splitAmount } from '../lib/money.js';

export function setRoutes(app, { pool, notifier }) {
  const admin = [requireAdmin];

  // Every set, with who holds each part.
  // FILL GAPS ("Fill gaps…" on the Sets tab): preview who would move up into every existing open spot, then do it. The preview runs the real thing and rolls it back, so it can't disagree with what then happens.
  // (Registered first so "fill-gaps" is never read as a set id.)
  const planSummary = (moves) => ({ moves, total: moves.length, items: [...new Map(moves.map((m) => [m.itemId, { itemId: m.itemId, itemTitle: m.itemTitle, orderTitle: m.orderTitle, count: 0 }])).values()].map((it) => ({ ...it, count: moves.filter((m) => m.itemId === it.itemId).length })) });
  app.get('/api/admin/sets/fill-gaps', admin, wrap(async (req, res) => {
    res.json(planSummary(await withRollback(pool, (conn) => fillAllGaps(conn, { accountId: req.account.id }))));
  }));
  app.post('/api/admin/sets/fill-gaps', admin, wrap(async (req, res) => {
    const moves = await withTx(pool, async (conn) => {
      const done = await fillAllGaps(conn, { accountId: req.account.id });
      await audit(conn, req.account.id, 'sets.fill_gaps', 'sets', null, { moves: done.length });
      return done;
    });
    res.json({ ok: true, ...planSummary(moves) });
  }));

  app.get('/api/admin/sets', admin, wrap(async (req, res) => {
    const where = ['1=1']; const params = [];
    if (req.query.order) { where.push('go.id = ?'); params.push(Number(req.query.order)); }
    if (req.query.decision) { where.push('s.admin_decision = ?'); params.push(String(req.query.decision)); }
    const [sets] = await pool.query(
      `SELECT s.id, s.set_number AS number, s.admin_decision AS decision, s.part_price AS partPrice, i.id AS itemId, i.title AS itemTitle, i.price, i.price_tbc AS itemTbc, i.requires_full_set AS requiresFullSet,
              go.id AS orderId, go.title AS orderTitle
         FROM item_sets s JOIN items i ON i.id = s.item_id JOIN group_orders go ON go.id = i.order_id
        WHERE ${where.join(' AND ')} AND i.cancelled_at IS NULL AND go.cancelled_at IS NULL ORDER BY go.id, i.id, s.set_number`, params);
    if (!sets.length) return res.json({ sets: [] });
    const itemIds = [...new Set(sets.map((s) => s.itemId))];
    const [members] = await pool.query('SELECT item_id, name, price FROM item_members WHERE item_id IN (?) ORDER BY sort_order, id', [itemIds]);
    const [slots] = await pool.query(
      `SELECT sl.set_id, sl.member_name, sl.is_fixed AS isFixed, sl.state AS slotState, sl.raffle_status AS raffleStatus, sl.raffle_share AS raffleShare, j.instagram_handle AS handle, c.id AS claimId, c.status, c.pipeline, c.price_tbc AS tbc, EXISTS (SELECT 1 FROM cancel_requests cr WHERE cr.claim_id = c.id AND cr.status = 'pending') AS asked
         FROM set_slots sl LEFT JOIN joiners j ON j.id = sl.joiner_id LEFT JOIN claims c ON c.slot_id = sl.id WHERE sl.set_id IN (?)`, [sets.map((s) => s.id)]);
    res.json({
      sets: sets.map((s) => {
        const parts = members.filter((m) => m.item_id === s.itemId).map((m) => {
          const slot = slots.find((x) => x.set_id === s.id && x.member_name === m.name);
          return { member: m.name, price: m.price ?? (s.partPrice !== null ? Number(s.partPrice) : s.itemTbc ? null : s.price), priceTbc: !!slot?.tbc, cancelAsked: !!slot?.asked, skipped: slot?.slotState === 'skipped', handle: slot?.handle ?? null, claimId: slot?.claimId ?? null, status: slot?.status ?? null, pipeline: slot?.pipeline ?? null, fixed: !!slot?.isFixed,
            raffle: slot && slot.raffleStatus !== 'none' ? { status: slot.raffleStatus, share: slot.raffleShare } : null };
        });
        return { ...s, partPrice: s.partPrice === null ? null : Number(s.partPrice), itemTbc: !!s.itemTbc, hasTbc: parts.some((p) => p.priceTbc), hasRequests: parts.some((p) => p.cancelAsked), requiresFullSet: !!s.requiresFullSet, ordered: s.decision === 'secured' && parts.some((p) => !p.skipped) && parts.filter((p) => !p.skipped).every((p) => p.handle && p.claimId && p.status === 'confirmed' && STAGES.indexOf(p.pipeline) >= STAGES.indexOf('ordered via proxy / warehouse')), parts, filled: parts.filter((p) => p.handle).length, total: parts.filter((p) => !p.skipped).length };
      }),
    });
  }));

  // Secure a set: its claims become real (confirmed) and what each person owes starts to count.
  // A set that needs every part can't be secured until it's full. Any parts still open stay open.
  // With `claimIds` only those parts are secured now (e.g. a full set is claimed but only some members could be bought): the set becomes secured, those claims are confirmed, and the rest
  // stay "requested" in their places — in the order they claimed — until they are secured one by one (Sets tab, or Claims tab) or given up.
  app.post('/api/admin/sets/:id/secure', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const only = z.object({ claimIds: z.array(z.number().int().positive()).min(1).max(200).optional() }).parse(req.body || {}).claimIds;
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[exists]] = await conn.query('SELECT id FROM item_sets WHERE id = ?', [id]);
      if (!exists) throw notFound('No such set');
      // people first (lowest id first), then the set and its claims — the same order every money flow uses
      const [who] = await conn.query("SELECT DISTINCT joiner_id FROM claims WHERE set_id = ? AND status = 'requested' ORDER BY joiner_id", [id]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
      const [[s]] = await conn.query('SELECT s.admin_decision AS decision, i.requires_full_set AS full FROM item_sets s JOIN items i ON i.id = s.item_id WHERE s.id = ? FOR UPDATE', [id]);
      if (s.decision !== 'none') throw conflict(`That set is already ${s.decision}`, 'bad_state');
      const [[n]] = await conn.query('SELECT COUNT(*) AS filled, (SELECT COUNT(*) FROM item_members WHERE item_id = (SELECT item_id FROM item_sets WHERE id = ?)) - (SELECT COUNT(*) FROM set_slots WHERE set_id = ? AND state = \'skipped\') AS total FROM set_slots WHERE set_id = ? AND joiner_id IS NOT NULL', [id, id, id]);
      if (n.filled === 0) throw bad('Nobody has claimed anything in this set yet', 'set_empty');
      if (s.full && n.filled < n.total) throw conflict(`Every part of this set has to be claimed before it can go ahead (${n.filled}/${n.total} so far).`, 'set_incomplete');
      const [claims] = await conn.query("SELECT id, joiner_id, price_tbc FROM claims WHERE set_id = ? AND status = 'requested' FOR UPDATE", [id]);
      if (only && only.some((x) => !claims.some((c) => c.id === x))) throw bad('Pick parts of this set that are waiting to be secured', 'not_in_set');
      if (only) claims.splice(0, claims.length, ...claims.filter((c) => only.includes(c.id)));
      const tbc = claims.filter((c) => c.price_tbc).length;
      if (tbc) throw conflict(`This set can't be secured yet — the price of ${tbc} of its parts is still TBC. Set the item's price first.`, 'price_tbc');
      if (claims.length) {
        const [[asked]] = await conn.query("SELECT COUNT(*) AS n FROM cancel_requests WHERE claim_id IN (?) AND status = 'pending'", [claims.map((c) => c.id)]);
        if (asked.n) throw conflict(`This set can't be secured yet — ${asked.n} of its parts ${asked.n === 1 ? 'has' : 'have'} a request to cancel waiting. Answer ${asked.n === 1 ? 'it' : 'them'} first (Claims tab).`, 'cancel_pending');
      }
      if (claims.length) await conn.query("UPDATE claims SET status = 'confirmed' WHERE id IN (?)", [claims.map((c) => c.id)]);
      for (const jid of [...new Set(claims.map((c) => c.joiner_id))].sort((a, b) => a - b)) await sweepCredit(conn, jid);
      await conn.query("UPDATE item_sets SET admin_decision = 'secured' WHERE id = ?", [id]);
      await audit(conn, req.account.id, 'set.secure', 'set', id, { claims: claims.length, open: n.total - n.filled });
      return { secured: claims.length, openParts: n.total - n.filled, claimIds: claims.map((c) => c.id) };
    });
    notifier.claimsSecured(out.claimIds);
    const { claimIds, ...pub } = out;
    res.json({ ok: true, ...pub });
  }));

  // UNSECURE: a part (or several) was secured by mistake — back to a request. Whatever they had paid towards it goes back to their credit (and is used again when it's secured), nothing is emailed.
  // Only while nothing has been done with it: the set isn't on a proxy payment and the claim hasn't been ordered / packed.
  app.post('/api/admin/sets/:id/unsecure', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ claimIds: z.array(z.number().int().positive()).min(1).max(200) }).parse(req.body);
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[exists]] = await conn.query('SELECT id FROM item_sets WHERE id = ?', [id]);
      if (!exists) throw notFound('No such set');
      const [claims] = await conn.query("SELECT id, joiner_id AS joinerId, label, status, pipeline FROM claims WHERE set_id = ? AND id IN (?) ORDER BY joiner_id, id", [id, b.claimIds]);
      for (const jid of [...new Set(claims.map((c) => c.joinerId))]) await lockJoiner(conn, jid);
      const [[st]] = await conn.query('SELECT admin_decision AS decision, included_in_proxy_payment AS logged FROM item_sets WHERE id = ? FOR UPDATE', [id]);
      if (st.decision !== 'secured') throw conflict(`That set isn't secured (it is ${st.decision === 'none' ? 'still waiting' : st.decision}).`, 'bad_state');
      if (st.logged) throw conflict('This set is already on a proxy payment — take it off that first, then un-secure.', 'on_proxy_payment');
      if (claims.length !== new Set(b.claimIds).size) throw bad('Pick parts that belong to this set', 'not_in_set');
      for (const c of claims) {
        if (c.status !== 'confirmed') throw conflict(`"${c.label}" isn't secured, so there's nothing to undo.`, 'bad_state');
        if (c.pipeline !== 'awaiting fulfillment') throw conflict(`"${c.label}" has already moved on (${c.pipeline}), so it can't be un-secured.`, 'already_moving');
      }
      let credited = 0;
      for (const c of claims) {
        const [lines] = await conn.query('SELECT category, cost, paid FROM claim_costs WHERE claim_id = ? FOR UPDATE', [c.id]);
        for (const l of lines) {
          if (Number(l.paid) > 0) { credited += Number(l.paid); await addLedger(conn, { joinerId: c.joinerId, kind: 'credit', amount: Number(l.paid), effect: Number(l.paid), reason: `Moved back to a request by the GOM: "${c.label}" (what you'd paid is back in your credit)`, source: 'Un-secured', claimId: c.id, category: l.category }); }
        }
        await conn.query('UPDATE claim_costs SET paid = 0, paid_date = NULL WHERE claim_id = ?', [c.id]);
        await conn.query("UPDATE claims SET status = 'requested' WHERE id = ?", [c.id]);
      }
      const [[left]] = await conn.query("SELECT COUNT(*) AS n FROM claims WHERE set_id = ? AND status = 'confirmed'", [id]);
      if (!left.n) await conn.query("UPDATE item_sets SET admin_decision = 'none' WHERE id = ?", [id]);          // nothing secured any more: the set is waiting again
      for (const jid of [...new Set(claims.map((c) => c.joinerId))]) await sweepCredit(conn, jid);
      await audit(conn, req.account.id, 'set.unsecure', 'set', id, { claims: claims.length, credited: round2(credited) });
      return { unsecured: claims.length, credited: round2(credited), setWaiting: !left.n };
    });
    res.json({ ok: true, ...out });
  }));

  // GIVE A SECURED PART TO SOMEONE ELSE, in one go: the card has been bought (even ordered / on a proxy payment) but belongs to a different joiner than the one who claimed it.
  // The first holder's payment on it goes back to their credit; the part keeps its place, its stage and its price, becomes the new person's confirmed claim, and their credit (if any) is applied.
  app.post('/api/admin/sets/:id/give', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ claimId: z.number().int().positive(), handle: z.string().min(1).max(40) }).parse(req.body);
    const handle = normalizeHandle(b.handle); if (!isValidHandle(handle)) throw bad('That is not a valid Instagram handle');
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[c]] = await conn.query('SELECT id, joiner_id AS joinerId, label, status, slot_id AS slotId, is_fixed AS fixed, item_id AS itemId, member_name AS member FROM claims WHERE id = ? AND set_id = ?', [b.claimId, id]);
      if (!c) throw bad('Pick a part that belongs to this set', 'not_in_set');
      await conn.query('INSERT IGNORE INTO joiners (instagram_handle) VALUES (?)', [handle]);
      const [[to]] = await conn.query('SELECT id, is_blocked AS blocked FROM joiners WHERE instagram_handle = ?', [handle]);
      if (to.blocked) throw new HttpError(403, 'That handle is blocked', 'handle_blocked');
      if (to.id === c.joinerId) throw conflict('That part already belongs to them.', 'same_person');
      for (const jid of [c.joinerId, to.id].sort((x, y) => x - y)) await lockJoiner(conn, jid);
      const [[st]] = await conn.query('SELECT admin_decision AS decision FROM item_sets WHERE id = ? FOR UPDATE', [id]);
      if (st.decision !== 'secured') throw conflict("That set isn't secured.", 'bad_state');
      if (c.status !== 'confirmed') throw conflict(`"${c.label}" isn't secured — change who holds it with the usual tools.`, 'bad_state');
      const [[ask]] = await conn.query("SELECT COUNT(*) AS n FROM cancel_requests WHERE claim_id = ? AND status = 'pending'", [c.id]);
      if (ask.n) throw conflict('They have asked to cancel it — answer that request first.', 'cancel_pending');
      const [[par]] = await conn.query("SELECT COUNT(*) AS n FROM parcel_items pi JOIN parcels p ON p.id = pi.parcel_id WHERE pi.claim_id = ? AND p.status <> 'cancelled'", [c.id]);
      if (par.n) throw conflict('It is already in a parcel — use the Packing tab to change that first.', 'in_parcel');
      if (c.fixed) {
        const [[dup]] = await conn.query('SELECT COUNT(*) AS n FROM fixed_claims WHERE item_id = ? AND joiner_id = ? AND member_name = ? AND ended_at IS NULL', [c.itemId, to.id, c.member]);
        if (dup.n) throw conflict('They already have a fixed claim on that member.', 'fixed_exists');
        await conn.query('UPDATE fixed_claims SET joiner_id = ? WHERE item_id = ? AND joiner_id = ? AND member_name = ? AND set_id = ? AND ended_at IS NULL', [to.id, c.itemId, c.joinerId, c.member, id]);
      }
      let credited = 0;
      const [lines] = await conn.query('SELECT category, paid FROM claim_costs WHERE claim_id = ? FOR UPDATE', [c.id]);
      for (const l of lines) if (Number(l.paid) > 0) { credited += Number(l.paid); await addLedger(conn, { joinerId: c.joinerId, kind: 'credit', amount: Number(l.paid), effect: Number(l.paid), reason: `Part given to someone else by the GOM: "${c.label}" (what you'd paid is back in your credit)`, source: 'Given to someone else', claimId: c.id, category: l.category }); }
      await conn.query('UPDATE claim_costs SET paid = 0, paid_date = NULL WHERE claim_id = ?', [c.id]);
      if (c.slotId) await conn.query('UPDATE set_slots SET joiner_id = ? WHERE id = ?', [to.id, c.slotId]);
      await conn.query('UPDATE claims SET joiner_id = ? WHERE id = ?', [to.id, c.id]);
      await sweepCredit(conn, c.joinerId); await sweepCredit(conn, to.id);
      await audit(conn, req.account.id, 'set.give', 'set', id, { claim: c.id, to: handle, credited: round2(credited) });
      return { given: 1, credited: round2(credited) };
    });
    res.json({ ok: true, ...out });
  }));

  // Cancel a set: every claim in it is cancelled, anything already paid goes back as credit (unless the handle is blocked),
  // and the parts are free again.
  app.post('/api/admin/sets/:id/cancel', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[exists]] = await conn.query('SELECT id FROM item_sets WHERE id = ?', [id]);
      if (!exists) throw notFound('No such set');
      const [claims] = await conn.query("SELECT id, joiner_id FROM claims WHERE set_id = ? AND status <> 'cancelled' ORDER BY joiner_id, id", [id]);
      for (const jid of [...new Set(claims.map((c) => c.joiner_id))]) await lockJoiner(conn, jid);
      const [[s]] = await conn.query('SELECT admin_decision AS decision FROM item_sets WHERE id = ? FOR UPDATE', [id]);
      if (s.decision === 'cancelled') throw conflict('That set is already cancelled', 'bad_state');
      const results = [];
      for (const c of claims) results.push(await cancelClaim(conn, c.id, 'Set cancelled', { fillGaps: false }));
      await conn.query('DELETE FROM set_slots WHERE set_id = ? AND joiner_id IS NULL', [id]);   // a pending raffle goes with the set
      await conn.query("UPDATE item_sets SET admin_decision = 'cancelled' WHERE id = ?", [id]);
      await audit(conn, req.account.id, 'set.cancel', 'set', id, { claims: claims.length });
      return { cancelled: results.filter((r) => r.cancelled).length, refunded: round2(results.reduce((t, r) => t + r.refunded, 0)), forfeited: round2(results.reduce((t, r) => t + r.forfeited, 0)) };
    });
    res.json({ ok: true, ...out });
  }));

  // Put someone into an open part by hand (e.g. to fill a gap). In a set that's already secured the claim is confirmed straight away.
  app.post('/api/admin/sets/:id/slots', admin, wrap(async (req, res) => {
    const b = z.object({ member: z.string().min(1).max(80), handle: z.string().min(1).max(40), overrideLimit: z.boolean().optional() }).parse(req.body);
    const id = Number(req.params.id);
    const handle = normalizeHandle(b.handle);
    if (!isValidHandle(handle)) throw bad('That is not a valid Instagram handle');
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[s0]] = await conn.query('SELECT s.id, s.item_id FROM item_sets s WHERE s.id = ?', [id]);
      if (!s0) throw notFound('No such set');
      await conn.query('INSERT IGNORE INTO joiners (instagram_handle) VALUES (?)', [handle]);
      const [[j]] = await conn.query('SELECT id, is_blocked FROM joiners WHERE instagram_handle = ?', [handle]);
      if (j.is_blocked) throw new HttpError(403, 'That handle is blocked', 'handle_blocked');
      await lockJoiner(conn, j.id);
      const [[s]] = await conn.query('SELECT s.admin_decision AS decision, s.part_price AS setPrice, i.id AS itemId, i.item_type, i.purchase_limit, i.limit_scope, i.title, i.price, i.price_tbc AS itemTbc, i.order_id AS orderId, i.size_bucket AS sizeBucket FROM item_sets s JOIN items i ON i.id = s.item_id WHERE s.id = ? FOR UPDATE', [id]);
      if (s.decision === 'cancelled') throw conflict('That set is cancelled', 'bad_state');
      const [[m]] = await conn.query('SELECT price FROM item_members WHERE item_id = ? AND name = ?', [s.itemId, b.member]);
      if (!m) throw bad(`"${b.member}" isn't part of "${s.title}"`);
      // adding someone takes one of the item's limited places: refused unless you knowingly go past it (the same rule as adding a claim)
      await checkPurchaseLimit(conn, { id: s.itemId, title: s.title, item_type: s.item_type, purchase_limit: s.purchase_limit, limit_scope: s.limit_scope }, { [b.member]: 1 }, { asAdmin: true, overrideLimit: !!b.overrideLimit });
      const tbc = m.price === null && s.setPrice === null && s.itemTbc;                       // a set that already has its own price isn't TBC
      if (tbc && s.decision === 'secured') throw conflict("That part's price is still TBC, so it can't be added to a secured set yet. Set the item's price first.", 'price_tbc');
      const [taken] = await conn.query('SELECT joiner_id, state FROM set_slots WHERE set_id = ? AND member_name = ?', [id, b.member]);
      if (taken.some((t) => t.state === 'skipped')) throw conflict("That part is marked as not needed in this set — use 'Needed after all' first.", 'part_skipped');
      if (taken.length) throw taken[0].joiner_id ? conflict('Somebody already has that part', 'slot_taken') : conflict('A raffle is under way for that part — pick its winner instead', 'raffle_pending');
      const [slot] = await conn.query("INSERT INTO set_slots (set_id, member_name, joiner_id, state) VALUES (?, ?, ?, 'held')", [id, b.member, j.id]);
      const status = s.decision === 'secured' ? 'confirmed' : 'requested';
      const label = `${s.title} — ${b.member} (Set ${(await conn.query('SELECT set_number FROM item_sets WHERE id = ?', [id]))[0][0].set_number})`;
      const [c] = await conn.query(
        `INSERT INTO claims (joiner_id, order_id, item_id, set_id, slot_id, label, member_name, size_bucket, status, is_direct, price_tbc) VALUES (?,?,?,?,?,?,?,?,?,1,?)`,
        [j.id, s.orderId, s.itemId, id, slot.insertId, label, b.member, s.sizeBucket, status, tbc ? 1 : 0]);
      await addClaimCosts(conn, c.insertId, tbc ? 0 : m.price ?? (s.setPrice === null ? s.price : Number(s.setPrice)));          // the part costs what the SET costs
      if (status === 'confirmed') await sweepCredit(conn, j.id);
      await audit(conn, req.account.id, 'set.assign', 'set', id, { handle, member: b.member });
      return { claimId: c.insertId, status };
    });
    if (out.status === 'confirmed') notifier.claimsSecured([out.claimId]);
    res.status(201).json({ ok: true, ...out });
  }));

  // A part this set doesn't need (the GOM secured extra cards that aren't a full set of members and fills these by hand): nobody can be put in it, it isn't "open", and it can be put back.
  app.post('/api/admin/sets/:id/skip', admin, wrap(async (req, res) => {
    const { member, needed } = z.object({ member: z.string().min(1).max(80), needed: z.boolean().optional() }).parse(req.body);
    const id = Number(req.params.id);
    await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[s]] = await conn.query('SELECT s.admin_decision AS decision, s.item_id AS itemId FROM item_sets s WHERE s.id = ? FOR UPDATE', [id]);
      if (!s) throw notFound('No such set');
      if (s.decision === 'cancelled') throw conflict('That set is cancelled', 'bad_state');
      const [[m]] = await conn.query('SELECT 1 AS x FROM item_members WHERE item_id = ? AND name = ?', [s.itemId, member]);
      if (!m) throw bad(`"${member}" isn't part of this set`);
      const [slot] = await conn.query('SELECT id, state FROM set_slots WHERE set_id = ? AND member_name = ? FOR UPDATE', [id, member]);
      if (needed) {                                                         // put it back
        if (!slot.length || slot[0].state !== 'skipped') throw conflict('That part is not marked as not needed', 'not_skipped');
        await conn.query('DELETE FROM set_slots WHERE id = ?', [slot[0].id]);
        return audit(conn, req.account.id, 'set.part_needed', 'set', id, { member });
      }
      if (slot.length) throw conflict(slot[0].state === 'skipped' ? 'That part is already marked as not needed' : 'That part is held, or a split is under way for it — it can only be skipped while it is open', 'slot_taken');
      await conn.query("INSERT INTO set_slots (set_id, member_name, joiner_id, state) VALUES (?, ?, NULL, 'skipped')", [id, member]);
      await audit(conn, req.account.id, 'set.part_skipped', 'set', id, { member });
    });
    res.json({ ok: true });
  }));

  // A part is still open in a secured set: share its cost across the claims in the set (to the penny). Each claim's item cost goes up
  // by its share (what's already paid is untouched, so it simply shows as owed), and the part is held for a raffle among those people.
  app.post('/api/admin/sets/:id/split', admin, wrap(async (req, res) => {
    const { member } = z.object({ member: z.string().min(1).max(80) }).parse(req.body);
    const id = Number(req.params.id);
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[exists]] = await conn.query('SELECT id FROM item_sets WHERE id = ?', [id]);
      if (!exists) throw notFound('No such set');
      const [who] = await conn.query("SELECT DISTINCT joiner_id FROM claims WHERE set_id = ? AND status <> 'cancelled' ORDER BY joiner_id", [id]);
      for (const { joiner_id } of who) await lockJoiner(conn, joiner_id);
      const [[s]] = await conn.query('SELECT s.admin_decision AS decision, s.part_price AS setPrice, i.id AS itemId, i.price, i.price_tbc AS itemTbc FROM item_sets s JOIN items i ON i.id = s.item_id WHERE s.id = ? FOR UPDATE', [id]);
      if (s.decision !== 'secured') throw conflict('Only a secured set can have an open part split', 'bad_state');
      const [[m]] = await conn.query('SELECT price FROM item_members WHERE item_id = ? AND name = ?', [s.itemId, member]);
      if (!m) throw bad(`"${member}" isn't part of this set`);
      if (m.price === null && s.setPrice === null && s.itemTbc) throw conflict("That part's price is TBC, so its cost can't be shared out yet. Set the item's price first.", 'price_tbc');
      const [taken] = await conn.query('SELECT 1 FROM set_slots WHERE set_id = ? AND member_name = ?', [id, member]);
      if (taken.length) throw conflict('That part is already held, or a split is already under way for it', 'slot_taken');
      const [claims] = await conn.query("SELECT c.id, c.joiner_id, (SELECT markup_pct FROM claim_costs WHERE claim_id = c.id AND category = 'initials') AS pct FROM claims c WHERE c.set_id = ? AND c.status <> 'cancelled' AND c.slot_id IS NOT NULL ORDER BY c.id FOR UPDATE", [id]);
      if (!claims.length) throw bad('Nobody is in this set to share the cost', 'set_empty');
      const price = m.price ?? (s.setPrice === null ? s.price : Number(s.setPrice));                      // shared at the price of THIS set
      const shares = splitAmount(price, claims.map(() => 1));
      for (const [i, c] of claims.entries()) {
        const share = withMarkup(shares[i], c.pct);                                                  // each holder's share carries the markup they were charged at
        await conn.query("UPDATE claim_costs SET cost = ROUND(cost + ?, 2) WHERE claim_id = ? AND category = 'initials'", [share, c.id]);
        await conn.query('UPDATE claims SET split_share = ROUND(split_share + ?, 2) WHERE id = ?', [share, c.id]);
      }
      await conn.query("INSERT INTO set_slots (set_id, member_name, joiner_id, state, raffle_status, raffle_share) VALUES (?, ?, NULL, 'open', 'pending', ?)", [id, member, Math.max(...shares)]);
      for (const jid of [...new Set(claims.map((c) => c.joiner_id))].sort((a, b) => a - b)) await sweepCredit(conn, jid);
      await audit(conn, req.account.id, 'set.split', 'set', id, { member, price, holders: claims.length });
      return { price, holders: claims.length, share: Math.max(...shares) };
    });
    res.json({ ok: true, ...out });
  }));

  // Pick the raffle winner among the people in the set. They receive the raffled part at no further cost — they've already paid their share of it.
  app.post('/api/admin/sets/:id/raffle', admin, wrap(async (req, res) => {
    const b = z.object({ member: z.string().min(1).max(80), handle: z.string().min(1).max(40) }).parse(req.body);
    const id = Number(req.params.id);
    const handle = normalizeHandle(b.handle);
    const out = await withTx(pool, async (conn) => {
      await lockItemOfSet(conn, id);
      const [[exists]] = await conn.query('SELECT id FROM item_sets WHERE id = ?', [id]);
      if (!exists) throw notFound('No such set');
      const [[j]] = await conn.query('SELECT id FROM joiners WHERE instagram_handle = ?', [handle]);
      if (!j) throw bad('Pick someone who is in this set', 'not_in_set');
      await lockJoiner(conn, j.id);
      const [[s]] = await conn.query('SELECT s.admin_decision AS decision, s.set_number AS setNumber, i.id AS itemId, i.title, i.order_id AS orderId, i.size_bucket AS sizeBucket FROM item_sets s JOIN items i ON i.id = s.item_id WHERE s.id = ? FOR UPDATE', [id]);
      if (s.decision !== 'secured') throw conflict('Only a secured set can have a raffle', 'bad_state');
      const [[ph]] = await conn.query('SELECT id, raffle_status FROM set_slots WHERE set_id = ? AND member_name = ? FOR UPDATE', [id, b.member]);
      if (!ph || ph.raffle_status !== 'pending') throw conflict('There is no raffle waiting for that part', 'no_raffle');
      const [in_set] = await conn.query("SELECT 1 FROM claims WHERE set_id = ? AND joiner_id = ? AND status <> 'cancelled' LIMIT 1", [id, j.id]);
      if (!in_set.length) throw bad('Pick someone who is in this set', 'not_in_set');
      await conn.query("UPDATE set_slots SET joiner_id = ?, state = 'held', raffle_status = 'resolved', raffle_winner_joiner_id = ? WHERE id = ?", [j.id, j.id, ph.id]);
      const label = `${s.title} — ${b.member} (Set ${s.setNumber}) — raffle win`;
      const [c] = await conn.query(
        "INSERT INTO claims (joiner_id, order_id, item_id, set_id, slot_id, label, member_name, size_bucket, status) VALUES (?,?,?,?,?,?,?,?, 'confirmed')",
        [j.id, s.orderId, s.itemId, id, ph.id, label, b.member, s.sizeBucket]);
      await addClaimCosts(conn, c.insertId, 0);            // already paid for, through the split
      await audit(conn, req.account.id, 'set.raffle', 'set', id, { member: b.member, winner: handle });
      return { claimId: c.insertId };
    });
    res.json({ ok: true, ...out });
  }));
}
