import { round2 } from './money.js';
import { markupSettings } from './markup.js';

// THE MONEY PICTURE (initials only — fees are tracked as owed/collected, their real costs as expenses / postage costs).
// For every confirmed claim on an item a proxy has to be paid for: its COST PRICE (what the proxy is owed), what the joiner has paid towards it, and whether a PAID proxy payment already covers it.
// A proxy payment records how MANY claims of an item it covered (not which), so — like the "Ordered from" history — coverage is worked out oldest claim first. A member set is one unit covered when its set is in a paid payment.
export async function financeSummary(conn) {
  const [claims] = await conn.query(
    `SELECT c.id, c.item_id AS itemId, c.set_id AS setId, c.status, cc.cost, cc.paid, cc.markup_pct AS pct,
            (COALESCE(pi.is_self, po.is_self, 0) = 0 AND i.no_proxy = 0 AND go.no_proxy = 0 AND go.is_cards = 0 AND NOT EXISTS (SELECT 1 FROM import_records ir WHERE ir.kind = 'item' AND ir.entity_id = i.id)) AS proxyBound
       FROM claims c JOIN claim_costs cc ON cc.claim_id = c.id AND cc.category = 'initials' JOIN items i ON i.id = c.item_id JOIN group_orders go ON go.id = i.order_id
       LEFT JOIN proxies pi ON pi.id = i.proxy_id LEFT JOIN proxies po ON po.id = go.proxy_id
      WHERE c.status <> 'cancelled' AND go.cancelled_at IS NULL ORDER BY c.id`);
  const [paidPays] = await conn.query('SELECT ppi.item_id AS itemId, ppi.set_id AS setId, ppi.claim_count AS n FROM proxy_payment_items ppi JOIN proxy_payments pp ON pp.id = ppi.proxy_payment_id WHERE pp.is_paid = 1');
  const paidItemCount = new Map(), paidSets = new Set();
  for (const r of paidPays) { if (r.setId) paidSets.add(r.setId); else paidItemCount.set(r.itemId, (paidItemCount.get(r.itemId) || 0) + Number(r.n || 0)); }
  const seen = new Map();                                                                       // item → how many of its confirmed non-set claims we've gone past (oldest first)
  const cost = (x) => (x.pct ? Math.round(Math.round(Number(x.cost) * 100) * 100 / (100 + Number(x.pct))) / 100 : round2(x.cost));
  let owedToProxies = 0, heldForProxies = 0, margin = 0, owedClaims = 0;
  for (const c of claims) {
    const basis = cost(c), paid = Number(c.paid);
    if (Number(c.pct) > 0 && paid > basis) margin += paid - basis;                              // markup is only "earned" once they've paid past the cost price
    if (c.status !== 'confirmed' || !c.proxyBound) continue;
    let covered;
    if (c.setId) covered = paidSets.has(c.setId);
    else { const k = seen.get(c.itemId) || 0; seen.set(c.itemId, k + 1); covered = k < (paidItemCount.get(c.itemId) || 0); }
    if (covered) continue;
    owedToProxies += basis; heldForProxies += Math.min(paid, basis); owedClaims += 1;
  }
  const [[owing]] = await conn.query("SELECT COALESCE(SUM(IF(cc.category = 'initials', GREATEST(cc.cost - cc.paid, 0), 0)), 0) AS initials, COALESCE(SUM(IF(cc.category <> 'initials', GREATEST(cc.cost - cc.paid, 0), 0)), 0) AS fees FROM claim_costs cc JOIN claims c ON c.id = cc.claim_id WHERE c.status = 'confirmed'");
  const [[cr]] = await conn.query('SELECT COALESCE(SUM(balance_effect), 0) AS n FROM credit_ledger');
  const [[pay]] = await conn.query("SELECT COALESCE(SUM(amount), 0) AS received, COALESCE(SUM(fee), 0) AS fees FROM payments WHERE status = 'confirmed'");
  return {
    owedToProxies: round2(owedToProxies), heldForProxies: round2(heldForProxies), shortfallForProxies: round2(Math.max(0, owedToProxies - heldForProxies)), claimsToPay: owedClaims,
    margin: round2(margin), outstandingInitials: round2(owing.initials), outstandingFees: round2(owing.fees), outstanding: round2(Number(owing.initials) + Number(owing.fees)),
    joinerCredit: round2(cr.n), received: round2(pay.received), paymentFees: round2(pay.fees),
    markup: await markupSettings(conn),
  };
}

// MONEY IN AND OUT between two dates (inclusive), for the bank check and the downloads. In: payments confirmed. Out: proxy payments marked paid (their £ amount), payment fees, expenses, parcel postage costs.
export async function moneyBetween(conn, from, to) {
  const f = from || '1970-01-01', t = to || '2999-12-31';
  const [[inn]] = await conn.query("SELECT COALESCE(SUM(amount), 0) AS n, COALESCE(SUM(fee), 0) AS fees FROM payments WHERE status = 'confirmed' AND DATE(verified_at) BETWEEN ? AND ?", [f, t]);
  const [[px]] = await conn.query('SELECT COALESCE(SUM(amount), 0) AS n, COALESCE(SUM(fee), 0) AS fees, SUM(amount IS NULL) AS missing FROM proxy_payments WHERE is_paid = 1 AND DATE(COALESCE(paid_at, created_at)) BETWEEN ? AND ?', [f, t]);
  const [[ex]] = await conn.query('SELECT COALESCE(SUM(amount), 0) AS n FROM expenses WHERE spent_on BETWEEN ? AND ?', [f, t]);
  const [[po]] = await conn.query("SELECT COALESCE(SUM(postage_cost), 0) AS n FROM parcels WHERE shipped_date BETWEEN ? AND ?", [f, t]);
  const [[rf]] = await conn.query('SELECT COALESCE(SUM(amount), 0) AS n FROM refunds WHERE refunded_on BETWEEN ? AND ?', [f, t]);
  return { received: round2(inn.n), paymentFees: round2(inn.fees), proxyPaid: round2(px.n), proxyFees: round2(px.fees), proxyPaidMissingAmount: Number(px.missing || 0), expenses: round2(ex.n), postage: round2(po.n), refunds: round2(rf.n),
    out: round2(Number(inn.fees) + Number(px.fees) + Number(px.n) + Number(ex.n) + Number(po.n) + Number(rf.n)), net: round2(Number(inn.n) - Number(inn.fees) - Number(px.fees) - Number(px.n) - Number(ex.n) - Number(po.n) - Number(rf.n)) };
}
