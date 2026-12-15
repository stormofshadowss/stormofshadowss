import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

// Reading a product page for its name, variant and price. This sends the SERVER to an address a stranger typed, so it is locked down: only ordinary web addresses
// (http/https, port 80/443), never anything on a private network or this machine (checked again at the moment of connecting, so a name that changes can't slip through),
// a few redirects at most, a short time limit and a size limit. Whatever it can't read is simply left blank — the GOM fills the gap by hand.
const MAX_BYTES = 1_500_000, MAX_IMAGE_BYTES = 8 * 1024 * 1024, TIMEOUT_MS = 6000, MAX_REDIRECTS = 3;

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v); if (mapped) return isPrivateIp(mapped[1]);
    return /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
  }
  return true;
}

export function safeLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return cb(Object.assign(new Error('That address is not allowed'), { code: 'EBLOCKED' }));
    if (options && options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

function checkUrl(u) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only web links');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('Only ordinary web ports');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? isPrivateIp(host) : (!host.includes('.') || /\.(local|internal|localhost)$/i.test(host))) throw new Error('That address is not allowed');
}

// GET a page (following a few redirects) as bytes. `lookup` is replaceable for tests.
export async function fetchBody(url, { lookup = safeLookup, accept = 'text/html,application/json;q=0.9,*/*;q=0.5', maxBytes = MAX_BYTES } = {}) {
  let cur = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    checkUrl(cur);
    const res = await new Promise((resolve, reject) => {
      const lib = cur.protocol === 'https:' ? https : http;
      const req = lib.request(cur, { method: 'GET', lookup, timeout: TIMEOUT_MS, headers: { 'user-agent': 'Mozilla/5.0 (compatible; StormGroupOrderBot/1.0)', accept, 'accept-encoding': 'gzip', 'accept-language': 'en' } }, (r) => {
        const loc = r.headers.location;
        if (r.statusCode >= 300 && r.statusCode < 400 && loc) { r.resume(); return resolve({ redirect: new URL(loc, cur) }); }
        if (r.statusCode !== 200) { r.resume(); return reject(new Error(`The page answered ${r.statusCode}`)); }
        const stream = /gzip/.test(r.headers['content-encoding'] || '') ? r.pipe(zlib.createGunzip()) : r;
        const chunks = []; let size = 0;
        stream.on('data', (c) => { size += c.length; if (size > maxBytes) { req.destroy(new Error('The page is too big')); } else chunks.push(c); });
        stream.on('end', () => resolve({ body: Buffer.concat(chunks) }));
        stream.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('The page took too long')));
      req.on('error', reject); req.end();
    });
    if (res.redirect) { cur = res.redirect; continue; }
    return res.body;
  }
  throw new Error('Too many redirects');
}
export const getText = async (url, o) => (await fetchBody(url, o)).toString('utf8');
// a product picture: only ordinary public addresses, a size limit, and it must really be a picture (the caller decodes it)
export const getImage = (url, o = {}) => fetchBody(url, { ...o, accept: 'image/*', maxBytes: MAX_IMAGE_BYTES });

const decode = (s) => String(s || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()];
}).replace(/\s+/g, ' ').trim();
const num = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) && n > 0 && n < 100000 ? Math.round(n * 100) / 100 : null; };
const meta = (html, key) => { const m = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, 'i').exec(html); const c = m && /content=["']([^"']*)["']/i.exec(m[0]); return c ? decode(c[1]) : null; };

// Shopify-style shops serve /products/<handle>.js: name, variants and prices as data. The best case.
const absUrl = (u, base) => { if (!u || !String(u).trim()) return null; try { const x = new URL(String(u).trim(), base); return /^https?:$/.test(x.protocol) && x.href.length <= 1000 ? x.href : null; } catch { return null; } };
function fromShopify(json, variantId, base) {
  if (!json || typeof json.title !== 'string' || !Array.isArray(json.variants) || !json.variants.length) return null;
  const vs = json.variants, chosen = variantId ? vs.find((v) => String(v.id) === String(variantId)) : (vs.length === 1 ? vs[0] : null);
  const vname = chosen && chosen.title && chosen.title !== 'Default Title' ? decode(chosen.title) : null;
  const prices = vs.map((v) => Number(v.price)).filter((p) => p > 0);
  const cents = chosen ? Number(chosen.price) : (prices.length ? Math.min(...prices) : NaN);
  const pic = (chosen && (chosen.featured_image?.src || chosen.featured_image)) || json.featured_image || (Array.isArray(json.images) ? json.images[0] : null);
  const variants = vs.length > 1 ? vs.slice(0, 100).map((v) => ({ id: String(v.id), title: decode(v.title).slice(0, 120), price: Number(v.price) > 0 ? Math.round(Number(v.price)) / 100 : null, image: absUrl(v.featured_image?.src || (typeof v.featured_image === 'string' ? v.featured_image : null), base) })) : [];
  return { image: absUrl(typeof pic === 'string' ? pic : pic?.src, base), title: decode(json.title), variant: vname, variantId: chosen ? String(chosen.id) : null, variants, price: Number.isFinite(cents) && cents > 0 ? Math.round(cents) / 100 : null, currency: 'USD', complete: !!chosen, many: vs.length };
}

function fromHtml(html, base) {
  let title = null, price = null, currency = null, many = 0;
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(m[1]); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const x = stack.pop(); if (!x || typeof x !== 'object') continue;
      if (Array.isArray(x)) { stack.push(...x); continue; }
      if (x['@graph']) stack.push(x['@graph']);
      const t = [].concat(x['@type'] || []);
      if (t.includes('Product') && !title) {
        title = decode(x.name);
        const offers = [].concat(x.offers || []).flatMap((o) => (o && o.offers ? [].concat(o.offers) : [o]));
        const ps = offers.map((o) => num(o?.price ?? o?.lowPrice)).filter(Boolean);
        if (ps.length) { many = new Set(ps).size; price = Math.min(...ps); currency = offers.find((o) => o?.priceCurrency)?.priceCurrency || null; }
      }
    }
  }
  title = title || meta(html, 'og:title') || decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1]) || null;
  if (price === null) { price = num(meta(html, 'product:price:amount') || meta(html, 'og:price:amount')); currency = currency || meta(html, 'product:price:currency') || meta(html, 'og:price:currency'); }
  if (!many && price) many = 2;                                                           // a price from the page's meta tags is just the FIRST variant's: never call that a certain read
  return title || price ? { image: absUrl(meta(html, 'og:image'), base), title, variant: null, price, currency: currency || (price ? 'USD' : null), complete: false, many } : null;
}

// → { title, variant, price, currency, state: 'ok' | 'partial' | 'failed', error? }
export async function readProduct(url, deps = {}) {
  const get = deps.getText || getText;                                                   // replaceable, so tests never touch the internet
  try {
    const u = new URL(url); let got = null;
    if (/\/products\/[^/]+/.test(u.pathname)) {
      try {
        const js = new URL(u.origin + u.pathname.replace(/\/+$/, '') + '.js');
        got = fromShopify(JSON.parse(await get(js.toString(), { ...deps, accept: 'application/json' })), u.searchParams.get('variant'), u.origin);
      } catch (e) { if (e.code === 'EBLOCKED') throw e; }
      if (got) {                                                                          // the Shopify data doesn't say which currency it is in (a shop can show £ to a UK visitor and $ to a US one): ask the page
        try { const html = await get(url, deps); got.currency = meta(html, 'og:price:currency') || meta(html, 'product:price:currency') || got.currency; got.image = got.image || absUrl(meta(html, 'og:image'), url); } catch (e) { if (e.code === 'EBLOCKED') throw e; }
      }
    }
    if (!got) got = fromHtml(await get(url, deps), url);
    if (!got || !got.title) return { title: got?.title || null, variant: null, price: got?.price ?? null, currency: got?.currency ?? null, state: 'failed', error: "Couldn't read this page" };
    const title = got.title.slice(0, 255), variant = got.variant ? got.variant.slice(0, 255) : null;
    return { image: got.image || null, title, variant, variantId: got.variantId || null, variants: got.variants || [], price: got.price, currency: got.currency, state: got.price && (got.complete || got.many <= 1) ? 'ok' : 'partial' };
  } catch (e) { return { title: null, variant: null, price: null, currency: null, state: 'failed', error: e.code === 'EBLOCKED' ? 'That address is not allowed' : String(e.message || e).slice(0, 120) }; }
}
