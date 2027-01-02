import { LINE_DUE } from './due.js';
import { offSet, NOTIFY_EVENTS } from './notify-events.js';
import { CANCEL_NOTICE_DAYS } from './cancel-order.js';
import { round2 } from './money.js';
import { withTx } from '../db.js';
import { READY } from './combine.js';
import { PAUSE_KEEPS_PLACE_DAYS } from './parcels.js';
import { statusLabel } from './order-updates.js';

const pounds = (n) => `£${Number(n).toFixed(2)}`;
const ukDate = (d) => { const s = d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };

// Email notifications. Opt-in: nothing is ever sent unless the person turned them on in My orders, and only to the email their handle is linked to.
// A failed email must never break the thing that caused it, so every send swallows (and logs) its own errors; callers fire it after their change is saved.
export function createNotifier({ pool, mailer, cfg }) {
  const inflight = new Set();
  const myOrders = `${cfg.publicUrl}/my.html`;
  const footer = `\n\n—\nYou're getting this because you turned on email notifications for your orders. You can turn them off any time: ${myOrders}#/notifications`;

  function deliver(to, subject, text) {
    const p = (async () => { try { await mailer.send({ to, subject, text: text + footer }); return true; } catch (e) { console.error('notification email failed:', e.message); return false; } })();
    inflight.add(p); p.finally(() => inflight.delete(p));
    return p;
  }
  // Wraps a trigger so it can never throw into the caller; returns a promise (tests await idle(), servers just let it run).
  const safe = (fn) => (...args) => { const p = (async () => { try { await fn(...args); } catch (e) { console.error('notification failed:', e.message); } })(); inflight.add(p); p.finally(() => inflight.delete(p)); return p; };

  // Who to email, if they've turned emails on — and, when `event` is given, haven't switched off that kind of email.
  async function recipient(joinerId, event = null) {
    const [[r]] = await pool.query('SELECT j.instagram_handle AS handle, a.email, a.notify_off AS off, a.notify_optin AS optin FROM joiners j JOIN accounts a ON a.id = j.account_id WHERE j.id = ? AND a.notify_email = 1', [joinerId]);
    if (!r) return null;
    if (event && (NOTIFY_EVENTS.find((e) => e.key === event)?.optIn ? !offSet(r.optin).has(event) : offSet(r.off).has(event))) return null;          // an OPT-IN kind is sent only to people who switched it on
    return { handle: r.handle, email: r.email };
  }
  async function owedNow(joinerId) {
    const [[r]] = await pool.query("SELECT COALESCE(SUM(cc.cost - cc.paid), 0) AS n FROM claim_costs cc JOIN claims c ON c.id = cc.claim_id WHERE c.joiner_id = ? AND c.status = 'confirmed' AND cc.cost > cc.paid", [joinerId]);
    return round2(r.n);
  }
  async function creditNow(joinerId) {
    const [[r]] = await pool.query('SELECT COALESCE(SUM(balance_effect), 0) AS n FROM credit_ledger WHERE joiner_id = ?', [joinerId]);
    return round2(r.n);
  }

  // 1. Claims were secured: what's now confirmed, and what they owe in total.
  const claimsSecured = safe(async (claimIds) => {
    if (!claimIds?.length) return;
    const [rows] = await pool.query(
      `SELECT c.joiner_id AS joinerId, c.label, (SELECT COALESCE(SUM(cost), 0) FROM claim_costs WHERE claim_id = c.id) AS cost FROM claims c WHERE c.id IN (?) AND c.status = 'confirmed' ORDER BY c.joiner_id, c.id`, [claimIds]);
    for (const joinerId of [...new Set(rows.map((r) => r.joinerId))]) {
      const to = await recipient(joinerId, 'claimsSecured'); if (!to) continue;
      const mine = rows.filter((r) => r.joinerId === joinerId);
      const owed = await owedNow(joinerId);
      const lines = mine.map((r) => `  • ${r.label} — ${pounds(r.cost)}`).join('\n');
      await deliver(to.email, `Your order is confirmed (@${to.handle})`,
        `Hi @${to.handle},\n\nGood news — ${mine.length === 1 ? 'this claim is' : 'these claims are'} now secured:\n\n${lines}\n\n${owed > 0 ? `You now owe ${pounds(owed)} in total across your orders.` : 'Nothing is owing right now.'}\n\nSee what you owe and how to pay: ${myOrders}#/pay`);
    }
  });

  // The GOM changed the price of some claims (e.g. a last-minute service fee): say what each one was and is, and what they now owe. changes: [{ joinerId, label, from, to }].
  const claimPriceChanged = safe(async (changes) => {
    for (const joinerId of [...new Set((changes || []).map((c) => c.joinerId))]) {
      const to = await recipient(joinerId, 'priceChanged'); if (!to) continue;
      const mine = changes.filter((c) => c.joinerId === joinerId), owed = await owedNow(joinerId), credit = await creditNow(joinerId);
      const lines = mine.map((c) => `  • ${c.label} — ${pounds(c.from)} → ${pounds(c.to)} (${c.to >= c.from ? '+' : '−'}${pounds(Math.abs(c.to - c.from))})`).join('\n');
      await deliver(to.email, `The price of your order has changed (@${to.handle})`,
        `Hi @${to.handle},\n\nThe price of ${mine.length === 1 ? 'one of your claims has' : 'some of your claims have'} changed:\n\n${lines}\n\n${owed > 0 ? `You now owe ${pounds(owed)} in total across your orders.` : 'Nothing is owing right now.'}${credit > 0 ? ` You have ${pounds(credit)} credit on your account.` : ''}\n\nYou can see the details in My orders: ${myOrders}`);
    }
  });

  // 2. A payment was verified or rejected.
  const paymentDecided = safe(async (paymentId) => {
    const [[p]] = await pool.query('SELECT joiner_id AS joinerId, amount, method, reference, status, batch_key AS batchKey FROM payments WHERE id = ?', [paymentId]);
    if (!p || !['confirmed', 'rejected'].includes(p.status)) return;
    const to = await recipient(p.joinerId, 'paymentDecided'); if (!to) return;
    // one payment covering several of a person's handles is stored as several rows: say it ONCE, with the whole amount, when the last of them has been decided
    let total = Number(p.amount), owedIds = [p.joinerId];
    if (p.batchKey) {
      const [parts] = await pool.query('SELECT joiner_id AS joinerId, amount, status FROM payments WHERE batch_key = ?', [p.batchKey]);
      if (parts.some((x) => x.status === 'pending')) return;
      if (parts.every((x) => x.status === p.status)) { total = parts.reduce((t, x) => t + Number(x.amount), 0); owedIds = [...new Set(parts.map((x) => x.joinerId))]; }
    }
    const what = `${pounds(total)} via ${p.method}${p.reference ? ` (ref: ${p.reference})` : ''}`;
    if (p.status === 'confirmed') {
      const [owed, credit] = [(await Promise.all(owedIds.map((id) => owedNow(id)))).reduce((t, x) => t + x, 0), (await Promise.all(owedIds.map((id) => creditNow(id)))).reduce((t, x) => t + x, 0)];
      await deliver(to.email, `Payment received — thank you (@${to.handle})`,
        `Hi @${to.handle},\n\nYour payment of ${what} has been verified — thank you!\n\n${owed > 0 ? `You still owe ${pounds(owed)}.` : "You're all paid up."}${credit > 0 ? ` You have ${pounds(credit)} credit on your account.` : ''}\n\nSee your orders: ${myOrders}`);
    } else {
      await deliver(to.email, `We couldn't verify your payment (@${to.handle})`,
        `Hi @${to.handle},\n\nWe weren't able to verify your payment of ${what}, so it hasn't been applied to your orders.\n\nIf you've sent it, please get in touch with us and we'll sort it out. You can also record a payment again: ${myOrders}#/pay`);
    }
  });

  // 3. A parcel was shipped.
  // "@a", "@a and @b", "@a, @b and @c"
  const names = (hs) => { const t = hs.map((h) => `@${h}`); return t.length <= 1 ? t.join('') : `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}`; };

  // Shipped: everyone with items in the parcel is told. For a shared parcel the recipient is asked to press "It's arrived" (for everyone), and each friend is told it's on its way to the recipient.
  const parcelShipped = safe(async (parcelId) => {
    const [[p]] = await pool.query('SELECT joiner_id AS joinerId, method, shipped_date AS shipped FROM parcels WHERE id = ?', [parcelId]);
    if (!p) return;
    const [mine] = await pool.query('SELECT c.joiner_id AS joinerId, j.instagram_handle AS handle, COUNT(*) AS n FROM parcel_items pi JOIN claims c ON c.id = pi.claim_id JOIN joiners j ON j.id = c.joiner_id WHERE pi.parcel_id = ? GROUP BY c.joiner_id, j.instagram_handle ORDER BY c.joiner_id', [parcelId]);
    const shared = mine.length > 1, on = p.shipped ? ` on ${ukDate(p.shipped)}` : '';
    const rcpt = mine.find((x) => x.joinerId === p.joinerId)?.handle;
    for (const m of mine) {
      const to = await recipient(m.joinerId, 'parcelShipped'); if (!to) continue;
      const items = `${m.n} item${m.n === 1 ? '' : 's'}`;
      const others = mine.filter((x) => x.joinerId !== m.joinerId).map((x) => x.handle);
      if (!shared) {
        await deliver(to.email, `Your parcel is on its way (@${to.handle})`,
          `Hi @${to.handle},\n\nYour parcel (${items}, ${p.method}) has been shipped${on}.\n\nWhen it arrives, please press "It's arrived" in My orders so we know it got to you: ${myOrders}#/ongoing`);
      } else if (m.joinerId === p.joinerId) {
        await deliver(to.email, `Your parcel is on its way (@${to.handle})`,
          `Hi @${to.handle},\n\nYour parcel (${items}, ${p.method}) has been shipped${on}. It's shared with ${names(others)}, whose items are in the same parcel.\n\nWhen it arrives, please press "It's arrived" in My orders — that confirms it for all of you: ${myOrders}#/ongoing`);
      } else {
        const also = others.filter((h) => h !== rcpt);
        await deliver(to.email, `Your items are on their way (@${to.handle})`,
          `Hi @${to.handle},\n\nYour ${items} ${m.n === 1 ? 'has' : 'have'} been shipped${on}, in a parcel with @${rcpt}'s items${also.length ? ` (and ${names(also)}'s)` : ''} to @${rcpt}'s address (${p.method}).\n\n@${rcpt} will confirm when it arrives. You can follow it in My orders: ${myOrders}#/ongoing`);
      }
    }
  });

  // Friends have been asked to share someone's parcel (all the ones still waiting to answer, or just the people named).
  const companionInvited = safe(async (parcelId, friendIds = null) => {
    const [rows] = await pool.query("SELECT pc.joiner_id AS friendId, p.joiner_id AS recipientId FROM parcel_companions pc JOIN parcels p ON p.id = pc.parcel_id WHERE pc.parcel_id = ? AND pc.status = 'invited'", [parcelId]);
    for (const c of rows.filter((r) => !friendIds || friendIds.includes(r.friendId))) {
      const to = await recipient(c.friendId, 'companionInvited'); if (!to) continue;
      const [[r]] = await pool.query('SELECT instagram_handle AS h FROM joiners WHERE id = ?', [c.recipientId]);
      await deliver(to.email, `@${r.h} would like to ship together with you`,
        `Hi @${to.handle},\n\n@${r.h} has asked to ship their parcel together with yours — one parcel to their address. Nothing happens unless you say yes: you choose which of your items go in, and you can decline.\n\nPlease look at it in My orders: ${myOrders}#/ship`);
    }
  });

  // The GOM has answered a joiner's request to cancel an item.
  const cancelDecided = safe(async (requestId) => {
    const [[r]] = await pool.query('SELECT r.status, r.decision_note AS note, r.kept, r.refunded, c.label, c.joiner_id AS joinerId FROM cancel_requests r JOIN claims c ON c.id = r.claim_id WHERE r.id = ?', [requestId]);
    if (!r || !['approved', 'declined'].includes(r.status)) return;
    const to = await recipient(r.joinerId, 'cancelDecided'); if (!to) return;
    const note = r.note ? `\n\nMessage from the GOM: ${r.note}` : '';
    if (r.status === 'declined') {
      await deliver(to.email, `Your cancellation request wasn't approved (@${to.handle})`,
        `Hi @${to.handle},\n\nThe GOM hasn't approved your request to cancel "${r.label}", so it stays as it was.${note}\n\nYou can see it in My orders: ${myOrders}#/ongoing`);
      return;
    }
    const money = Number(r.refunded) > 0 ? `${pounds(r.refunded)} has been returned to your account as credit.` : "You hadn't paid anything towards it, so there's nothing to return.";
    const fee = Number(r.kept) > 0 ? ` ${pounds(r.kept)} was kept as a cancellation fee.` : '';
    await deliver(to.email, `Your cancellation was approved (@${to.handle})`,
      `Hi @${to.handle},\n\nThe GOM has approved your request to cancel "${r.label}". ${money}${fee}${note}\n\nYou can see your credit in My orders: ${myOrders}`);
  });

  // 4. ONE reminder per overdue claim, after its pay-by date. A claim already reminded is never reminded again. The log row is claimed BEFORE sending
  // (so two runs at once can't both email) and released if sending fails (so the next run tries again).
  async function sendOverdueReminders() {
    // Per claim, only the LINES that are themselves overdue count: the item cost (its pay-by date) and any FEE — EMS, customs, postage, packaging — (its own due date, picked by the GOM). A fee is
    // never "overdue" because of an old item date. The two are reminded about separately: one reminder each, per claim.
    const [rows] = await pool.query(
      `SELECT c.id AS claimId, c.joiner_id AS joinerId, c.label,
              MIN(CASE WHEN cc.category = 'initials' THEN ${LINE_DUE} END) AS dueItem, SUM(CASE WHEN cc.category = 'initials' THEN cc.cost - cc.paid ELSE 0 END) AS owedItem,
              MIN(CASE WHEN cc.category <> 'initials' THEN cc.due_date END) AS dueFee, SUM(CASE WHEN cc.category <> 'initials' THEN cc.cost - cc.paid ELSE 0 END) AS owedFee
         FROM claims c JOIN joiners j ON j.id = c.joiner_id JOIN accounts a ON a.id = j.account_id AND a.notify_email = 1 JOIN claim_costs cc ON cc.claim_id = c.id AND cc.cost > cc.paid
         LEFT JOIN items i ON i.id = c.item_id LEFT JOIN group_orders go ON go.id = c.order_id
        WHERE c.status = 'confirmed' AND (${LINE_DUE}) < CURDATE()
        GROUP BY c.id, c.joiner_id, c.label ORDER BY c.joiner_id, c.id`);
    const [logged] = rows.length ? await pool.query("SELECT kind, ref_id AS refId FROM notification_log WHERE kind IN ('overdue_reminder', 'overdue_fee_reminder') AND ref_id IN (?)", [rows.map((r) => r.claimId)]) : [[]];
    const done = new Set(logged.map((l) => `${l.kind}:${l.refId}`));
    const wanted = rows.flatMap((r) => [
      Number(r.owedItem) > 0 && !done.has(`overdue_reminder:${r.claimId}`) ? { kind: 'overdue_reminder', joinerId: r.joinerId, claimId: r.claimId, label: r.label, owed: r.owedItem, due: r.dueItem, fee: false } : null,
      Number(r.owedFee) > 0 && !done.has(`overdue_fee_reminder:${r.claimId}`) ? { kind: 'overdue_fee_reminder', joinerId: r.joinerId, claimId: r.claimId, label: r.label, owed: r.owedFee, due: r.dueFee, fee: true } : null,
    ]).filter(Boolean);
    let emails = 0, claims = 0;
    for (const joinerId of [...new Set(wanted.map((r) => r.joinerId))]) {
      const mine = [];
      for (const r of wanted.filter((x) => x.joinerId === joinerId)) {
        const [ins] = await pool.query('INSERT IGNORE INTO notification_log (joiner_id, kind, ref_id) VALUES (?, ?, ?)', [joinerId, r.kind, r.claimId]);
        if (ins.affectedRows === 1) mine.push(r);
      }
      if (!mine.length) continue;
      const to = await recipient(joinerId, 'overdue');
      const ok = to && await deliver(to.email, `A friendly reminder: payment is overdue (@${to.handle})`,
        `Hi @${to.handle},\\n\\nJust a friendly reminder — ${mine.length === 1 ? 'this item is' : 'these items are'} past the pay-by date:\\n\\n${mine.map((r) => `  • ${r.label} — ${pounds(r.owed)} ${r.fee ? 'in postage / fees ' : ''}still to pay (was due ${ukDate(r.due)})`).join('\\n')}\\n\\nIf you've already paid, thank you — it may just not have been checked yet. Otherwise you can pay here: ${myOrders}#/pay\\n\\nThis is the only reminder we'll send for these items.`);
      if (!ok) { for (const r of mine) await pool.query('DELETE FROM notification_log WHERE kind = ? AND ref_id = ?', [r.kind, r.claimId]); continue; }
      emails += 1; claims += mine.length;
    }
    return { emails, claims };
  }

  // 8. Claims have become "ready to pack / on hand": tell each person who has a shipping request that HASN'T BEEN PACKED yet, so they can add them. Straight away, ONE email per person per call.
  // Each claim is considered ONCE (ready_notified_at is set whether or not an email goes), so calling this often is harmless. A claim must be the person's own, confirmed, and not already in a parcel; "has a request" = they own one,
  // or are a friend who has joined one, that is still 'requested'. Nothing here mentions postage.
  const itemsReady = safe(async () => {
    const rows = await withTx(pool, async (conn) => {
      const [r] = await conn.query("SELECT c.id, c.joiner_id AS joinerId FROM claims c WHERE c.pipeline = ? AND c.status = 'confirmed' AND c.ready_notified_at IS NULL ORDER BY c.joiner_id, c.id FOR UPDATE", [READY]);
      if (r.length) await conn.query('UPDATE claims SET ready_notified_at = NOW(3) WHERE id IN (?)', [r.map((x) => x.id)]);
      return r;
    });
    for (const joinerId of [...new Set(rows.map((r) => r.joinerId))]) {
      const to = await recipient(joinerId, 'itemsReady'); if (!to) continue;
      const [[open]] = await pool.query("SELECT COUNT(*) AS n FROM parcels p WHERE p.status = 'requested' AND (p.joiner_id = ? OR EXISTS (SELECT 1 FROM parcel_companions pc WHERE pc.parcel_id = p.id AND pc.joiner_id = ? AND pc.status = 'accepted'))", [joinerId, joinerId]); if (!Number(open.n)) continue;
      const [free] = await pool.query("SELECT c.id, c.label FROM claims c WHERE c.id IN (?) AND NOT EXISTS (SELECT 1 FROM parcel_items pi JOIN parcels p ON p.id = pi.parcel_id WHERE pi.claim_id = c.id AND p.status IN ('requested', 'packed', 'shipped')) ORDER BY c.id", [rows.filter((r) => r.joinerId === joinerId).map((r) => r.id)]);
      if (!free.length) continue;
      const lines = free.map((c) => `  • ${c.label}`).join('\n'), many = free.length > 1;
      await deliver(to.email, `More of your items have arrived (@${to.handle})`,
        `Hi @${to.handle},\n\n${many ? `${free.length} more of your items are` : 'Another of your items is'} now ready with the GOM:\n\n${lines}\n\nYour shipping request hasn't been packed yet, so you can add ${many ? 'them' : 'it'} to it: ${myOrders}#/ship\n\nIf you'd rather ${many ? 'they' : 'it'} went in a later parcel, you don't need to do anything.`);
    }
  });

  // 9. A shipping request paused for PAUSE_KEEPS_PLACE_DAYS (30) days or more: ONE reminder (pause_reminded_at is stamped first, so it can't go twice; it is cleared each time the request is paused again). It says that resuming now puts it
  // at the END of the queue (a request only keeps its place if resumed within those days), and that there's no rush. Called on a timer with the overdue reminders; returns what was sent.
  async function sendPauseReminders() {
    const [rows] = await pool.query("SELECT p.id, p.joiner_id AS joinerId, TIMESTAMPDIFF(DAY, p.paused_at, NOW(3)) AS days FROM parcels p WHERE p.status = 'requested' AND p.paused_at IS NOT NULL AND p.pause_reminded_at IS NULL AND TIMESTAMPDIFF(DAY, p.paused_at, NOW(3)) >= ? ORDER BY p.id", [PAUSE_KEEPS_PLACE_DAYS]);
    let emails = 0;
    for (const r of rows) {
      try {
        const [m] = await pool.query('UPDATE parcels SET pause_reminded_at = NOW(3) WHERE id = ? AND pause_reminded_at IS NULL', [r.id]); if (m.affectedRows !== 1) continue;
        const to = await recipient(r.joinerId, 'pauseReminder'); if (!to) continue;
        await deliver(to.email, `Your shipping request is still paused (@${to.handle})`,
          `Hi @${to.handle},\n\nYour shipping request (parcel #${r.id}) has been paused for ${r.days} days.\n\nWhen you're ready, you can resume it from your shipping page: ${myOrders}#/ship\n\nA paused request keeps its place in the queue for ${PAUSE_KEEPS_PLACE_DAYS} days. It has now been longer than that, so if you resume it now it will join the end of the queue.\n\nIf you're still waiting for more items there's no rush — it stays paused until you resume it, and you can still add items to it.`);
        emails += 1;
      } catch (e) { console.error('pause reminder failed:', e.message); }
    }
    return { emails, parcels: rows.length };
  }

  // 10. The GOM cancelled a whole group order or one item ("could not go ahead"): ONE email per affected person, listing their items and what happened to their money — only to people who have switched THIS kind on
  // (it is opt-in: off unless they ask). The ids are the cancel_notices rows made by cancelNow. The same thing shows at the top of their My orders for CANCEL_NOTICE_DAYS days whether or not they get the email.
  const orderCancelled = safe(async (noticeIds) => {
    if (!noticeIds?.length) return;
    const [rows] = await pool.query('SELECT id, joiner_id AS joinerId, kind, order_title AS orderTitle, item_title AS itemTitle, label, refunded, forfeited FROM cancel_notices WHERE id IN (?) ORDER BY id', [noticeIds]);
    for (const joinerId of [...new Set(rows.map((r) => r.joinerId))]) {
      const to = await recipient(joinerId, 'orderCancelled'); if (!to) continue;
      const mine = rows.filter((r) => r.joinerId === joinerId), first = mine[0], order = first.kind === 'order', many = mine.length > 1;
      const money = (r) => (r.refunded === null ? '' : Number(r.refunded) > 0 ? ` — ${pounds(r.refunded)} credited to your account` : Number(r.forfeited) > 0 ? ` — ${pounds(r.forfeited)} paid, not credited` : " — you hadn't paid anything yet");
      await deliver(to.email, `${order ? 'A group order you joined' : 'An item you claimed'} was cancelled (@${to.handle})`,
        `Hi @${to.handle},\n\nThe GOM has had to cancel ${order ? 'the group order' : 'the item'} “${order ? first.orderTitle : first.itemTitle}” — it couldn't go ahead.\n\nYour ${many ? 'items' : 'item'} on it:\n\n${mine.map((r) => `  • ${r.label}${money(r)}`).join('\n')}\n\nYou may want to buy ${many ? 'them' : 'it'} somewhere else. This will also show at the top of My orders for the next ${CANCEL_NOTICE_DAYS} days: ${myOrders}`);
    }
  });

  // The GOM answered a sourcing request: found it (with her note, link and price) or couldn't.
  const sourcingDecided = safe(async (requestId) => {
    const [[r]] = await pool.query('SELECT id, joiner_id AS joinerId, name, link, status, result_note AS note, result_url AS url, result_price AS price FROM sourcing_requests WHERE id = ?', [requestId]);
    if (!r || !['found', 'cannot'].includes(r.status)) return;
    const to = await recipient(r.joinerId, 'sourcingDecided'); if (!to) return;
    const what = r.name || r.link || 'the item you sent';
    const body = r.status === 'found'
      ? `Good news — I've found “${what}”.\n${r.price !== null ? `\nPrice: ${pounds(r.price)}` : ''}${r.url ? `\nLink: ${r.url}` : ''}${r.note ? `\n\n${r.note}` : ''}\n\nYou can see it any time under Sourcing requests: ${myOrders}#/sourcing`
      : `I'm sorry — I couldn't source “${what}” this time.${r.note ? `\n\n${r.note}` : ''}\n\nYou can see your requests any time under Sourcing requests: ${myOrders}#/sourcing`;
    await deliver(to.email, r.status === 'found' ? `I found what you asked me to source (@${to.handle})` : `About your sourcing request (@${to.handle})`, `Hi @${to.handle},\n\n${body}`);
  });

  // The GOM posted an update and ticked "email them": everyone with a live claim on that order (or item), once each (per email address), if they've emails on and haven't switched this kind off. Returns how many were emailed.
  async function orderUpdate(updateId) {
    try {
      const [[u]] = await pool.query('SELECT u.order_id AS orderId, u.item_id AS itemId, u.status, u.note, u.group_name AS groupName, COALESCE(u.group_name, go.title) AS orderTitle, i.title AS itemTitle FROM order_updates u LEFT JOIN group_orders go ON go.id = u.order_id LEFT JOIN items i ON i.id = u.item_id WHERE u.id = ?', [updateId]);
      if (!u) return 0;
      const [people] = await pool.query(`SELECT DISTINCT c.joiner_id AS joinerId FROM claims c ${u.orderId ? '' : 'JOIN group_orders g2 ON g2.id = c.order_id'} WHERE ${u.orderId ? 'c.order_id = ?' : "COALESCE(NULLIF(g2.update_name, ''), g2.title) COLLATE utf8mb4_general_ci = ? COLLATE utf8mb4_general_ci AND g2.cancelled_at IS NULL"} AND c.status IN ('requested', 'confirmed') ${u.itemId ? 'AND c.item_id = ?' : ''} ORDER BY c.joiner_id`, [u.orderId || u.groupName, ...(u.itemId ? [u.itemId] : [])]);
      const sent = new Set(); let n = 0;
      for (const { joinerId } of people) {
        const to = await recipient(joinerId, 'orderUpdate'); if (!to || sent.has(to.email)) continue;
        sent.add(to.email);
        const what = u.itemTitle ? `${u.itemTitle} (${u.orderTitle})` : u.orderTitle;
        if (await deliver(to.email, `Update: ${u.itemTitle || u.orderTitle}`,
          `Hi @${to.handle},\n\nAn update on ${what}:\n\n${statusLabel(u.status)}${u.note ? `\n\n${u.note}` : ''}\n\nAll updates: ${cfg.publicUrl}/updates.html`)) n++;
      }
      return n;
    } catch (e) { console.error('order update email failed:', e.message); return 0; }
  }

  return { orderUpdate, sourcingDecided, claimsSecured, claimPriceChanged, paymentDecided, itemsReady, sendPauseReminders, orderCancelled, parcelShipped, companionInvited, cancelDecided, sendOverdueReminders, idle: async () => { while (inflight.size) await Promise.allSettled([...inflight]); } };
}
