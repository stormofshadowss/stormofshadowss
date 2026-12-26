// MARKUP: price × (1 + pct). Worked in whole pence so a quantity of 3 is always 3 × one, and the cost price is worked back from what was charged.
export const withMarkup = (price, pct) => {
  const p = Number(pct) || 0;
  return p > 0 ? Math.round(Math.round(Number(price) * 100) * (100 + p) / 100) / 100 : Math.round(Number(price) * 100) / 100;
};
export const costPrice = (charged, pct) => {
  const p = Number(pct) || 0;
  return p > 0 ? Math.round(Math.round(Number(charged) * 100) * 100 / (100 + p)) / 100 : Math.round(Number(charged) * 100) / 100;
};

export const DEFAULT_NOTICE = 'Prices on this site include a small service charge that helps cover the costs of running the group orders and the time they take.';
export async function markupSettings(conn) {
  const [rows] = await conn.query("SELECT k, v FROM gom_settings WHERE k IN ('markup_enabled', 'markup_pct', 'markup_notice_on', 'markup_notice_text', 'markup_fees')");
  const m = Object.fromEntries(rows.map((r) => [r.k, r.v]));
  const pct = Number(m.markup_pct) || 0;
  return { enabled: m.markup_enabled === '1', pct: pct > 0 ? pct : 0, feesToo: m.markup_fees === '1', noticeOn: m.markup_notice_on === '1', noticeText: m.markup_notice_text || DEFAULT_NOTICE };
}

// The percentage a claim is charged at: nothing unless markup is on, the person isn't exempt, and the order doesn't switch it off (or use its own). Card orders (stock on hand, like the Shop) never get it.
export function pctFor(settings, order, exempt) {
  if (!settings.enabled || exempt || !order || order.is_cards) return 0;
  if (order.markup_mode === 'off') return 0;
  if (order.markup_mode === 'custom') return Number(order.markup_pct) > 0 ? Number(order.markup_pct) : 0;
  return settings.pct;
}
// SQL for "what this claim's item cost is at cost price" (what the proxy is paid): used wherever the real value of the goods matters
export const COST_PRICE_SQL = (alias = 'cc') => `ROUND(${alias}.cost / (1 + COALESCE(${alias}.markup_pct, 0) / 100), 2)`;
