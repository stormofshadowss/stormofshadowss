import { bad } from '../errors.js';

// What a joiner pastes into "Request items by link": one product link per line, with an optional quantity and note next to it.
//   https://shop.example/products/pages?variant=123 x2
//   2x https://shop.example/products/sleeves pink, 100 pack
// Every line needs a link — a line without one is refused, with its line number, so nothing is silently dropped.
export const MAX_LINES = 60, MAX_QTY = 20;
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const TRACKING = /^(utm_|fbclid$|gclid$|igshid$|igsh$|mc_|_ga$|ref$|ref_$|srsltid$)/i;

// One address per product: lower-case host, no #fragment, no tracking parameters, no trailing slash — so the same link pasted twice is the same link.
export function normalizeUrl(raw) {
  let u; try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return null;
  u.hash = '';
  u.pathname = u.pathname.replace(/^\/collections\/[^/]+(\/products\/)/i, '$1');            // the same product reached through a collection page
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  let s = u.toString();
  if (u.pathname.length > 1 && s.endsWith('/') && !u.search) s = s.slice(0, -1);
  return s.length <= 1000 ? s : null;
}

export function parseLinkLines(text) {
  const rows = String(text || '').split(/\r?\n/).map((raw, i) => ({ raw: raw.trim(), n: i + 1 })).filter((r) => r.raw);
  if (!rows.length) throw bad('Paste at least one product link.', 'no_links');
  if (rows.length > MAX_LINES) throw bad(`That's ${rows.length} lines — please send up to ${MAX_LINES} at a time.`, 'too_many_lines');
  const merged = new Map();
  for (const { raw, n } of rows) {
    const found = raw.match(URL_RE) || [];
    if (!found.length) throw bad(`Line ${n} has no link: “${raw.slice(0, 60)}”. Each line needs the product's web address.`, 'line_no_link', { line: n });
    if (found.length > 1) throw bad(`Line ${n} has more than one link — put each on its own line.`, 'line_many_links', { line: n });
    const url = normalizeUrl(found[0].replace(/[).,;:!?]+$/, ''));
    if (!url) throw bad(`Line ${n}: that link doesn't look right.`, 'line_bad_link', { line: n });
    let rest = raw.replace(found[0], ' ').replace(/^\s*(?:\d+[.)]|[-*•])\s+/, ' ');
    let qty = 1;
    const q = /(?:^|\s)(?:x|×)\s*(\d{1,2})(?=\s|$|[,;.])|(?:^|\s)(\d{1,2})\s*(?:x|×)(?=\s|$)|(?:^|\s)qty\s*[:=]?\s*(\d{1,2})(?=\s|$|[,;.])/i.exec(rest);
    if (q) { qty = Number(q[1] || q[2] || q[3]); rest = rest.replace(q[0], ' '); }
    if (qty < 1 || qty > MAX_QTY) throw bad(`Line ${n}: the quantity must be between 1 and ${MAX_QTY}.`, 'line_bad_qty', { line: n });
    const note = rest.replace(/\s+/g, ' ').replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '').slice(0, 255) || null;
    const key = `${url}\n${(note || '').toLowerCase()}`, prev = merged.get(key);
    if (prev) { prev.qty += qty; if (prev.qty > MAX_QTY) throw bad(`Line ${n}: that adds up to more than ${MAX_QTY} of one thing.`, 'line_bad_qty', { line: n }); }
    else merged.set(key, { url, host: new URL(url).hostname.replace(/^www\./, '').slice(0, 190), qty, note });
  }
  return [...merged.values()];
}

// The product a link points at: its address without any ?variant=…; and the variant it named, if it named one.
export const productKeyOf = (url) => String(url).split('?')[0];
export const variantOf = (url) => { try { const v = new URL(url).searchParams.get('variant'); return /^\d{1,40}$/.test(v || '') ? v : null; } catch { return null; } };
