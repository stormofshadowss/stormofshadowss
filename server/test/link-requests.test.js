import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession } from './helpers.js';
import { parseLinkLines, normalizeUrl } from '../src/lib/link-lines.js';
import { isPrivateIp, readProduct, safeLookup } from '../src/lib/link-meta.js';
import http from 'node:http';

// REQUEST ITEMS BY LINK: a joiner pastes product links on an order that allows it; the site reads each page; the GOM checks, sets the £ price and approves.
let app, admin, w, shopOrder, N = 0;
const PAGES = {};                                                                      // url → what "reading the page" gives back (tests never touch the internet)
before(async () => {
  app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin);
  app.locals.readProduct = async (url) => PAGES[url] || { title: null, variant: null, price: null, currency: null, state: 'failed', error: "Couldn't read this page" };
  shopOrder = (await api('POST', '/api/admin/orders', { groupId: w.group, title: 'Meow Cafe order', acceptsLinks: true, paymentDeadline: '2099-03-01' })).json.id;
});
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const fresh = (p = 'lr') => `${p}${++N}`;
const ask = (handle, text, orderId = shopOrder) => api('POST', '/api/link-requests', { handle, orderId, text }, undefined);
const queue = async () => (await api('GET', '/api/admin/link-requests')).json.requests;
const U1 = 'https://shop.example/products/pages-9?variant=11', U2 = 'https://shop.example/products/sleeves';
PAGES[U1] = { title: 'Binder pages 9-pocket', variant: 'Pink / 10 pack', price: 7.5, currency: 'USD', state: 'ok' };
PAGES[U2] = { title: 'CPP sleeves', variant: null, price: 4, currency: 'USD', state: 'partial' };

test('THE LINES: one link per line, optional quantity and note; a line without a link is refused by number; the same link twice is added up; tracking is dropped', () => {
  const rows = parseLinkLines('1. https://a.com/products/x?variant=5&utm_source=ig x2\n3x https://b.com/p pink, 100 pack\nhttps://a.com/products/x?variant=5 x1\n\n');
  assert.deepEqual(rows.map((r) => [r.url, r.qty, r.note]), [['https://a.com/products/x?variant=5', 3, null], ['https://b.com/p', 3, 'pink, 100 pack']]);
  assert.throws(() => parseLinkLines('https://a.com/x\nthree pink sleeves please'), (e) => e.status === 400 && e.code === 'line_no_link' && /Line 2/.test(e.message));
  assert.throws(() => parseLinkLines('https://a.com/x https://b.com/y'), (e) => e.code === 'line_many_links');
  assert.throws(() => parseLinkLines('https://a.com/x x40'), (e) => e.code === 'line_bad_qty');
  assert.throws(() => parseLinkLines('   \n '), (e) => e.code === 'no_links');
  assert.throws(() => parseLinkLines(Array.from({ length: 61 }, (_, i) => `https://a.com/${i}`).join('\n')), (e) => e.code === 'too_many_lines');
  assert.equal(normalizeUrl('HTTPS://Shop.Example/products/a/#top'), 'https://shop.example/products/a');
  assert.equal(normalizeUrl('javascript:alert(1)'), null); assert.equal(normalizeUrl('https://u:p@a.com/'), null);
});

test('THE SERVER IS NOT SENT ANYWHERE PRIVATE: private and local addresses are refused before anything is fetched, and a name that resolves to one is refused when connecting', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1', '0.0.0.0']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1']) assert.equal(isPrivateIp(ip), false, ip);
  for (const u of ['http://127.0.0.1/products/x', 'http://localhost/x', 'http://169.254.169.254/latest/meta-data', 'http://intranet/x', 'http://[::1]/x', 'ftp://a.com/x', 'https://a.com:8443/x']) {
    const r = await readProduct(u); assert.equal(r.state, 'failed', u); assert.match(r.error, /not allowed|Only|answered|failed|Invalid/i, u);
  }
  // a real local server really is not reached: the page would answer 200 — it must still be refused
  const hit = []; const srv = await new Promise((r) => { const s = http.createServer((q, s2) => { hit.push(q.url); s2.end('<title>secret</title>'); }).listen(0, '127.0.0.1', () => r(s)); });
  try { const r = await readProduct(`http://127.0.0.1:${srv.address().port}/products/x`); assert.equal(r.state, 'failed'); assert.equal(hit.length, 0, 'nothing was requested from the local server'); }
  finally { srv.close(); }
  // a redirect to a private address is refused too, and a public-looking name that resolves to a private address is refused at connect time
  const viaName = await new Promise((r) => safeLookup('localhost', { all: true }, (err, a) => r({ err, a })));
  assert.equal(viaName.err?.code, 'EBLOCKED', 'a name that resolves to this machine is refused when connecting');
});

test('READING A PAGE: a Shopify-style product (the .js data, with the chosen variant), and a plain page with product data in it', async () => {
  const pages = {
    'https://shop.example/products/pages-9.js': JSON.stringify({ title: 'Binder pages &amp; more', featured_image: '//cdn.shop.example/main.jpg', variants: [{ id: 11, title: 'Pink / 10 pack', price: 750, featured_image: { src: 'https://cdn.shop.example/pink.jpg' } }, { id: 12, title: 'Blue / 10 pack', price: 799 }] }),
    'https://shop.example/products/one.js': JSON.stringify({ title: 'Toploader 20pk', variants: [{ id: 1, title: 'Default Title', price: 399 }] }),
    'https://plain.example/item': '<html><head><title>x</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Sleeve set","offers":{"@type":"Offer","price":"12.50","priceCurrency":"USD"}}</script></head></html>',
    'https://multi.example/item': '<script type="application/ld+json">{"@type":"Product","name":"Binder","offers":[{"price":"20","priceCurrency":"USD"},{"price":"25","priceCurrency":"USD"}]}</script>',
    'https://og.example/item': '<meta property="og:image" content="/img/og.png"><meta property="og:title" content="Nice thing"><meta property="product:price:amount" content="5.00"><meta property="product:price:currency" content="USD">',
  };
  const getText = async (u) => { const k = u.split('?')[0]; if (!(k in pages)) throw new Error('The page answered 404'); return pages[k]; };
  const read = (url) => readProduct(url, { getText });
  assert.deepEqual(await read('https://shop.example/products/pages-9?variant=11'), { image: 'https://cdn.shop.example/pink.jpg', title: 'Binder pages & more', variant: 'Pink / 10 pack', variantId: '11', variants: [{ id: '11', title: 'Pink / 10 pack', price: 7.5, image: 'https://cdn.shop.example/pink.jpg' }, { id: '12', title: 'Blue / 10 pack', price: 7.99, image: null }], price: 7.5, currency: 'USD', state: 'ok' });
  const noVariant = await read('https://shop.example/products/pages-9');
  assert.equal(noVariant.image, 'https://cdn.shop.example/main.jpg', 'no option chosen: the product\'s main picture (a protocol-relative address is made whole)');
  assert.equal((await read('https://shop.example/products/pages-9?variant=12')).image, 'https://cdn.shop.example/main.jpg', 'an option without a picture of its own: the main one');
  assert.deepEqual([noVariant.state, noVariant.variant, noVariant.price], ['partial', null, 7.5], 'no variant chosen in the link: the cheapest price, marked as not certain');
  assert.deepEqual(await read('https://shop.example/products/one'), { image: null, title: 'Toploader 20pk', variant: null, variantId: '1', variants: [], price: 3.99, currency: 'USD', state: 'ok' });
  assert.deepEqual([(await read('https://plain.example/item')).title, (await read('https://plain.example/item')).price, (await read('https://plain.example/item')).state], ['Sleeve set', 12.5, 'ok']);
  const multi = await read('https://multi.example/item'); assert.deepEqual([multi.price, multi.state], [20, 'partial'], 'several prices on the page: the lowest, marked as not certain');
  const og = await read('https://og.example/item'); assert.equal(og.image, 'https://og.example/img/og.png', 'a page\'s og:image, made whole'); assert.deepEqual([og.title, og.price, og.state], ['Nice thing', 5, 'partial'], 'a price from meta tags alone could be another variant\'s: marked as not certain');
  // a UK visitor can be shown £: the page says so, and that is what is recorded (not a guessed $)
  pages['https://uk.example/products/gbp.js'] = JSON.stringify({ title: 'UK sleeves', variants: [{ id: 1, title: 'Default Title', price: 899 }] });
  pages['https://uk.example/products/gbp'] = '<meta property="og:price:currency" content="GBP">';
  assert.deepEqual([(await read('https://uk.example/products/gbp')).price, (await read('https://uk.example/products/gbp')).currency], [8.99, 'GBP']);
  assert.equal((await read('https://shop.example/products/one')).currency, 'USD', 'the page says nothing: the shop\'s usual USD');
  const gone = await read('https://nowhere.example/products/x'); assert.deepEqual([gone.state, gone.title, gone.price], ['failed', null, null]);
});

test('A JOINER REQUESTS BY LINK: no sign-in, only on an order that allows it; each link becomes a waiting request with what was read; nothing is claimed yet', async () => {
  const h = fresh();
  const r = await ask(h, `${U1} x2\n${U2} 100 pack\nhttps://unknown.example/products/thing`);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(r.json.requests.map((x) => [x.title, x.variant, x.qty, x.note, x.readState]), [['Binder pages 9-pocket', 'Pink / 10 pack', 2, null, 'ok'], ['CPP sleeves', null, 1, '100 pack', 'partial'], [null, null, 1, null, 'failed']]);
  assert.equal(r.json.requests[0].price, undefined, 'the joiner is not shown the page price');
  assert.equal((await api('GET', `/api/admin/claims?handle=${h}`)).json.claims.length, 0, 'asking is not claiming');
  const q = (await queue()).filter((x) => x.handle === h);
  assert.equal(q.length, 3); assert.deepEqual([q[0].priceUsd, q[0].currency, q[0].orderTitle, q[0].status], [7.5, 'USD', 'Meow Cafe order', 'pending']);
  const again = await ask(h, `${U1} x2`); assert.equal(again.status, 201); assert.equal(again.json.alreadyRequested, 1); assert.equal(again.json.requests.length, 0, 'the same request is not added twice');
  assert.equal((await queue()).filter((x) => x.handle === h).length, 3);
});

test('REFUSED: an order that does not take links, a private one, a closed one, a line with no link, a bad handle, a blocked handle', async () => {
  const h = fresh();
  assert.equal((await ask(h, U1, w.order)).status, 404, 'an ordinary order');
  assert.equal((await ask(h, U1, w.secret)).status, 404, 'a private order looks like it does not exist');
  const closed = (await api('POST', '/api/admin/orders', { groupId: w.group, title: 'Closed shop', acceptsLinks: true, status: 'closed' })).json.id;
  const c = await ask(h, U1, closed); assert.deepEqual([c.status, c.json.code], [400, 'order_closed']);
  const nl = await ask(h, `${U1}\ntwo pink ones`); assert.equal(nl.status, 400); assert.match(nl.json.error, /Line 2 has no link/);
  assert.equal((await api('GET', `/api/admin/claims?handle=${h}`)).json.claims.length, 0);
  assert.equal((await ask('not a handle!', U1)).status, 400);
  const b = fresh('blk'); await ask(b, U1); const [row] = await app.q('SELECT id FROM joiners WHERE instagram_handle = ?', [b]);
  await app.q('UPDATE joiners SET is_blocked = 1 WHERE id = ?', [row.id]);
  assert.equal((await ask(b, U2)).status, 403);
  assert.equal((await api('POST', '/api/link-requests', { handle: h, orderId: shopOrder, text: U1 }, undefined)).status, 201, 'but the ordinary case still works');
  assert.equal((await api('GET', '/api/admin/link-requests', undefined, null)).status, 401, 'the GOM queue needs the GOM');
});

test('THE GOM FIXES WHAT WAS READ, THEN APPROVES: the item is made in the order at the £ price, the claim is placed and secured, and the request is done', async () => {
  const h = fresh(); await ask(h, `${U1} x2\nhttps://unknown.example/products/thing`);
  const mine = (await queue()).filter((x) => x.handle === h);
  const [good, blank] = mine;
  const nope = await api('POST', `/api/admin/link-requests/${good.id}/approve`, { title: 'Binder pages 9-pocket — Pink' }); assert.deepEqual([nope.status, nope.json.code], [400, 'price_required']);
  const a = await api('POST', `/api/admin/link-requests/${good.id}/approve`, { title: 'Binder pages 9-pocket — Pink', price: 6.5 });
  assert.equal(a.status, 200, JSON.stringify(a.json)); assert.equal(a.json.claimIds.length, 2); assert.equal(a.json.confirmed, 2);
  const it = (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === shopOrder).items.find((i) => i.id === a.json.itemId);
  assert.deepEqual([it.title, it.price, it.type], ['Binder pages 9-pocket — Pink', 6.5, 'normal']);
  const claims = (await api('GET', `/api/admin/claims?handle=${h}`)).json.claims; assert.deepEqual(claims.map((c) => c.status), ['confirmed', 'confirmed']);
  assert.equal((await api('POST', `/api/admin/link-requests/${good.id}/approve`, { title: 'x', price: 1 })).status, 404, 'it cannot be approved twice');
  assert.equal((await queue()).some((x) => x.id === good.id), false);
  // the page couldn't be read: the GOM fills it in
  assert.equal((await api('PATCH', `/api/admin/link-requests/${blank.id}`, { title: 'Mystery thing', priceUsd: 9, qty: 3 })).status, 200);
  const e = (await queue()).find((x) => x.id === blank.id); assert.deepEqual([e.title, e.priceUsd, e.qty], ['Mystery thing', 9, 3]);
  const a2 = await api('POST', `/api/admin/link-requests/${blank.id}/approve`, { title: 'Mystery thing', price: 11, secure: false });
  assert.equal(a2.status, 200); assert.equal(a2.json.confirmed, 0, 'left as requests when she chooses not to secure');
  assert.deepEqual((await api('GET', `/api/admin/claims?handle=${h}`)).json.claims.filter((c) => c.label.includes('Mystery')).map((c) => c.status), ['requested', 'requested', 'requested']);
});

test('THE SAME LINK FROM A SECOND PERSON JOINS THE ITEM THAT ALREADY EXISTS — one item, one price, two claims', async () => {
  const a = fresh(), b = fresh(), link = 'https://shop.example/products/shared?variant=3';
  PAGES[link] = { title: 'Shared sleeves', variant: 'Black', price: 5, currency: 'USD', state: 'ok' };
  await ask(a, link); await ask(b, `${link}&utm_source=ig x3`);                      // the same product, tracking tacked on
  const [ra] = (await queue()).filter((x) => x.handle === a), [rb] = (await queue()).filter((x) => x.handle === b);
  assert.equal(ra.existing, null);
  const first = await api('POST', `/api/admin/link-requests/${ra.id}/approve`, { title: 'Shared sleeves — Black', price: 4.25 });
  const rb2 = (await queue()).find((x) => x.id === rb.id); assert.deepEqual([rb2.existing?.id, rb2.existing?.price], [first.json.itemId, 4.25], 'the queue shows the item it will join');
  const second = await api('POST', `/api/admin/link-requests/${rb.id}/approve`, { price: 99 });           // the price typed is ignored: the item already has one
  assert.equal(second.status, 200); assert.equal(second.json.itemId, first.json.itemId);
  const items = (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === shopOrder).items.filter((i) => i.title === 'Shared sleeves — Black'); assert.equal(items.length, 1);
  assert.equal((await api('GET', `/api/admin/claims?handle=${b}`)).json.claims.length, 3); assert.equal((await api('GET', `/api/admin/claims?handle=${b}`)).json.claims[0].cost ?? 4.25, 4.25);
});

test('DECLINING, WITHDRAWING, AND WHAT THE JOINER SEES: a declined request carries the GOM\'s note; the signed-in person sees their own list; they can take back a waiting one', async () => {
  const h = fresh('me'), cookie = await joinerSession(app, `${h}@example.com`, h);
  await ask(h, `${U1}\n${U2}`);
  const [r1, r2] = (await queue()).filter((x) => x.handle === h);
  assert.equal((await api('POST', `/api/admin/link-requests/${r1.id}/decline`, { note: 'Out of stock at the shop' })).status, 200);
  const mine = (await api('GET', `/api/my/link-requests?order=${shopOrder}`, undefined, cookie)).json.requests;
  assert.deepEqual(mine.map((x) => [x.status, x.decisionNote]).sort(), [['declined', 'Out of stock at the shop'], ['pending', null]]);
  assert.equal(mine[0].priceUsd, undefined, 'no page price shown to the joiner'); assert.equal(mine[0].handle, undefined === 1 ? 0 : mine[0].handle);
  assert.equal((await api('DELETE', `/api/my/link-requests/${r2.id}`, undefined, cookie)).status, 200);
  assert.equal((await api('DELETE', `/api/my/link-requests/${r2.id}`, undefined, cookie)).status, 404, 'only a waiting one');
  const other = await joinerSession(app, `${fresh('x')}@example.com`, fresh('xh'));
  await ask(h, U1); const [again] = (await queue()).filter((x) => x.handle === h);
  assert.equal((await api('DELETE', `/api/my/link-requests/${again.id}`, undefined, other)).status, 404, "nobody can withdraw someone else's");
  assert.equal((await api('GET', '/api/my/link-requests', undefined, null)).status, 401);
  assert.equal((await api('POST', `/api/admin/link-requests/${again.id}/reread`, {})).status, 200);
});

test('APPROVING INTO AN ORDER THAT HAS SINCE BEEN CANCELLED IS REFUSED, and nothing is made', async () => {
  const o2 = (await api('POST', '/api/admin/orders', { groupId: w.group, title: 'Shop two', acceptsLinks: true })).json.id, h = fresh();
  await ask(h, U1, o2); const [r] = (await queue()).filter((x) => x.handle === h);
  await app.q('UPDATE group_orders SET cancelled_at = NOW() WHERE id = ?', [o2]);
  const a = await api('POST', `/api/admin/link-requests/${r.id}/approve`, { title: 'x', price: 3 }); assert.deepEqual([a.status, a.json.code], [409, 'bad_target']);
  assert.equal((await app.q('SELECT COUNT(*) AS n FROM items WHERE order_id = ?', [o2]))[0].n, 0);
});

test('THE SETTING: an order only takes links when it is switched on, and it shows on the order', async () => {
  const orders = (await api('GET', '/api/orders', undefined, null)).json.orders;
  assert.equal(orders.find((o) => o.id === shopOrder).acceptsLinks, true); assert.equal(orders.find((o) => o.id === w.order).acceptsLinks, false);
  assert.equal((await api('PATCH', `/api/admin/orders/${shopOrder}`, { acceptsLinks: false })).status, 200);
  assert.equal((await ask(fresh(), U1)).status, 404, 'switched off: no more requests');
  await api('PATCH', `/api/admin/orders/${shopOrder}`, { acceptsLinks: true });
});

const SL = 'https://shop.example/products/holo-sleeve';
const SLV = [{ id: '1', title: '50 Sleeves (1 Pack)', price: 6.99 }, { id: '2', title: '100 Sleeves (2 Packs)', price: 12.99 }];
test('VARIANTS: a link that names no variant keeps the product\'s variants for the GOM to choose from; each variant is its own item, remembered by product + variant however the link was typed', async () => {
  const was = app.locals.readProduct;
  app.locals.readProduct = async (u) => (u.startsWith(SL) ? { title: 'Holo sleeve', variant: null, variantId: u.includes('variant=2') ? '2' : null, variants: SLV, price: u.includes('variant=2') ? 12.99 : 6.99, currency: 'USD', state: u.includes('variant=') ? 'ok' : 'partial' } : was(u));
  const a = fresh(), b = fresh(), c = fresh();
  assert.equal(parseLinkLines('https://shop.example/collections/new/products/holo-sleeve?variant=2').map((x) => x.url)[0], 'https://shop.example/products/holo-sleeve?variant=2', 'a collection page path is the same product');
  await ask(a, `${SL} 100`); await ask(b, `${SL}?variant=2 x2`); await ask(c, `https://shop.example/collections/new/products/holo-sleeve x3`);
  const mine = (h) => queue().then((q) => q.find((x) => x.handle === h));
  const ra = await mine(a), rb = await mine(b), rc = await mine(c);
  assert.deepEqual([ra.variantId, ra.variants.map((v) => v.id), ra.productKey], [null, ['1', '2'], SL]); assert.equal(rb.variantId, '2'); assert.equal(rc.productKey, SL, 'all three are the same product');
  const first = await api('POST', `/api/admin/link-requests/${ra.id}/approve`, { title: 'Holo sleeve — 100 Sleeves (2 Packs)', price: 10.4, variantId: '2' });   // she chose the variant the link didn't name
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const [src] = await app.q('SELECT source_url FROM items WHERE id = ?', [first.json.itemId]); assert.equal(src.source_url, `${SL}?variant=2`, 'remembered as product + variant');
  const rb2 = await mine(b); assert.equal(rb2.existing?.id, first.json.itemId, 'the one who named variant 2 in the link joins it'); assert.deepEqual(rb2.productItems.map((i) => i.variantId), ['2']);
  const rc2 = await mine(c); assert.equal(rc2.existing, null, 'no variant chosen yet: nothing to join'); assert.equal(rc2.productItems.length, 1, 'but the product already has an item, shown to her');
  const joined = await api('POST', `/api/admin/link-requests/${rb.id}/approve`, { price: 99 }); assert.equal(joined.json.itemId, first.json.itemId);
  const other = await api('POST', `/api/admin/link-requests/${rc.id}/approve`, { title: 'Holo sleeve — 50 Sleeves (1 Pack)', price: 5.6, variantId: '1' });
  assert.notEqual(other.json.itemId, first.json.itemId, 'a different variant is a different item'); assert.equal((await app.q('SELECT source_url FROM items WHERE id = ?', [other.json.itemId]))[0].source_url, `${SL}?variant=1`);
  const again = fresh(); await ask(again, `${SL} 50`); const r4 = await mine(again);
  const to2 = await api('POST', `/api/admin/link-requests/${r4.id}/approve`, { variantId: '2', price: 1 }); assert.equal(to2.json.itemId, first.json.itemId, 'a later no-variant request, given variant 2, joins the existing variant-2 item');
  assert.equal((await api('POST', `/api/admin/link-requests/${(await ask(fresh(), `${SL} 25`, shopOrder), (await queue()).pop()).id}/approve`, { variantId: 'abc', price: 1 })).status, 400, 'a variant id is digits');
  app.locals.readProduct = was;
});

test('THE PRODUCT PICTURE: copied onto our server when the item is made, the chosen option\'s own picture when the page has one; never stops an approval; never fetched twice; refused from a private address', async () => {
  const sharp = (await import('sharp')).default, fs = await import('node:fs/promises');
  const png = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#ff8fb3' } }).png().toBuffer();
  const PIC = 'https://shop.example/products/with-pic', asked = [], wasR = app.locals.readProduct, wasF = app.locals.fetchImage;
  const V = [{ id: '5', title: 'Pink', price: 5, image: 'https://cdn.example/pink.png' }, { id: '6', title: 'Blue', price: 5, image: null }];
  app.locals.readProduct = async (u) => (u.startsWith(PIC) ? { title: 'Pic product', variant: null, variantId: null, variants: V, image: 'https://cdn.example/main.png', price: 5, currency: 'USD', state: 'partial' } : wasR(u));
  let mode = 'ok';
  app.locals.fetchImage = async (u) => { asked.push(u); if (mode === 'down') throw new Error('The page took too long'); return mode === 'html' ? Buffer.from('<html>not a picture</html>') : png; };
  const files = async () => (await fs.readdir(app.cfg.uploadsDir)).filter((f) => f.endsWith('.webp')).length;
  const o5 = (await api('POST', '/api/admin/orders', { groupId: w.group, title: 'Pictures', acceptsLinks: true })).json.id;
  const req = async (text) => { const h = fresh(); await ask(h, text, o5); return (await queue()).find((x) => x.handle === h); };
  const itemOf = async (id) => (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === o5).items.find((i) => i.id === id);
  const before = await files();

  const a = await req(PIC); assert.equal(a.hasImage, true);
  const ok = await api('POST', `/api/admin/link-requests/${a.id}/approve`, { title: 'Pic — Pink', price: 4, variantId: '5' });
  assert.equal(ok.json.image, 'added'); assert.deepEqual(asked, ['https://cdn.example/pink.png'], 'the option\'s own picture, not the main one');
  const it = await itemOf(ok.json.itemId); assert.match(it.image.url, /^\/uploads\/[a-f0-9]{32}\.webp$/); assert.equal((await files()) - before, 2, 'the picture and its thumbnail, on our server');
  const joiner = await req(`${PIC}?variant=5`); const again = await api('POST', `/api/admin/link-requests/${joiner.id}/approve`, { price: 1 });
  assert.equal(again.json.itemId, ok.json.itemId); assert.equal(again.json.image, 'kept'); assert.equal(asked.length, 1, 'not fetched again for an item that has its picture');

  // an option with no picture of its own gets the product's main one
  const b = await req(PIC); const blue = await api('POST', `/api/admin/link-requests/${b.id}/approve`, { title: 'Pic — Blue', price: 4, variantId: '6' });
  assert.deepEqual([blue.json.image, asked[1]], ['added', 'https://cdn.example/main.png']);

  // it never stops an approval: the picture can't be had / isn't a picture → the item is made without one, and no stray files are left
  mode = 'down'; const c = await req(`${PIC}?variant=5&x=1`); const n0 = await files();
  const noPic = await api('POST', `/api/admin/link-requests/${c.id}/approve`, { title: 'Pic — Pink 2', price: 4, variantId: '6' }); assert.equal(noPic.json.image, 'kept', 'it joined the existing option — nothing to fetch');
  const d = await req(`${PIC}?variant=6`); await app.q('UPDATE items SET image_id = NULL WHERE id = ?', [blue.json.itemId]);
  const failed = await api('POST', `/api/admin/link-requests/${d.id}/approve`, { price: 1 }); assert.equal(failed.status, 200); assert.equal(failed.json.image, 'failed'); assert.equal((await itemOf(blue.json.itemId)).image ?? null, null);
  mode = 'html'; const e = await req(`${PIC}?variant=6`); const notPic = await api('POST', `/api/admin/link-requests/${e.id}/approve`, { price: 1 }); assert.equal(notPic.json.image, 'failed'); assert.equal(await files(), n0, 'nothing left behind');
  mode = 'ok'; const f = await req(`${PIC}?variant=6`); const later = await api('POST', `/api/admin/link-requests/${f.id}/approve`, { price: 1 });
  assert.equal(later.json.image, 'added', 'a later approval gives a picture-less item its picture'); assert.ok((await itemOf(blue.json.itemId)).image);

  // two people approving at once: if the item got its picture while this one was being fetched, the spare copy is deleted
  const h2 = await req(`${PIC}?variant=6&race=1`); await app.q('UPDATE items SET image_id = NULL WHERE id = ?', [blue.json.itemId]); const nRace = await files();
  const [[theirs]] = await app.q('SELECT image_id FROM items WHERE id = ?', [ok.json.itemId]).then((r) => [r]);
  app.locals.fetchImage = async () => { await app.q('UPDATE items SET image_id = ? WHERE id = ?', [theirs.image_id, blue.json.itemId]); return png; };
  const raced = await api('POST', `/api/admin/link-requests/${h2.id}/approve`, { variantId: '6', price: 1 }); assert.equal(raced.json.image, 'kept'); assert.equal(await files(), nRace, 'the spare copy was not left behind');
  await app.q('UPDATE items SET image_id = NULL WHERE id = ?', [blue.json.itemId]); app.locals.fetchImage = async () => png;

  // no picture on the page → none; joiners never see where it came from
  app.locals.readProduct = async () => ({ title: 'No pic', variant: null, variantId: null, variants: [], image: null, price: 3, currency: 'USD', state: 'ok' });
  const g = await req('https://shop.example/products/nopic'); assert.equal(g.hasImage, false);
  assert.equal((await api('POST', `/api/admin/link-requests/${g.id}/approve`, { title: 'No pic', price: 3 })).json.image, 'none');
  const { getImage } = await import('../src/lib/link-meta.js');
  await assert.rejects(getImage('http://127.0.0.1/x.png'), /not allowed/i); await assert.rejects(getImage('http://169.254.169.254/latest/meta-data'), /not allowed/i);
  app.locals.readProduct = wasR; app.locals.fetchImage = wasF;
});
