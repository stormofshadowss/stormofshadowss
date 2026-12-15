import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession } from './helpers.js';
import { openPage, gomPage, modal, press, toast } from './ui.helpers.js';

// REQUEST ITEMS BY LINK, on the screen: the joiner's box on the order page, and the GOM's queue at the top of the Claims tab.
let app, admin, w, shopOrder, N = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const L1 = 'https://shop.example/products/pages-9?variant=11', L2 = 'https://shop.example/products/sleeves';
before(async () => {
  app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin);
  app.locals.readProduct = async (url) => ({ [L1]: { title: 'Binder pages 9-pocket', variant: 'Pink / 10 pack', price: 10, currency: 'USD', state: 'ok' }, [L2]: { title: 'CPP sleeves', variant: null, price: 4, currency: 'USD', state: 'partial' } }[url]
    || { title: null, variant: null, price: null, currency: null, state: 'failed' });
  shopOrder = (await app.api('POST', '/api/admin/orders', { groupId: w.group, title: 'Meow Cafe order', acceptsLinks: true }, admin)).json.id;
});
after(async () => { await app.stop(); });
const api = (m, p, b) => app.api(m, p, b, admin);
const handle = () => `uil${++N}`;
const orderPage = async (id, opts) => { const p = await openPage(app, '/', opts); p.window.location.hash = `#/order/${id}`; await sleep(60); await p.settle(); return p; };
const claimsTab = async () => { const p = await gomPage(app, admin); await sleep(100); await p.settle(); await p.click(p.byText('#tabs button', 'Claims')); await sleep(300); await p.settle(); return p; };
const send = async (p, h, text) => { const f = p.q('form[data-lr-form]'); f.elements.handle.value = h; f.elements.text.value = text; await p.submit(f); await sleep(250); await p.settle(); };

test('THE JOINER\'S BOX appears only on an order that allows links; a line with no link is stopped on the page (nothing sent); a good list is confirmed with what was read', async () => {
  const plain = await orderPage(w.order); assert.equal(plain.q('[data-link-box]'), null, 'an ordinary order has no box'); plain.close();
  const p = await orderPage(shopOrder); assert.ok(p.q(`[data-link-box="${shopOrder}"]`), 'the box is on the shop order');
  const h = handle();
  let posts = 0; const realFetch = p.window.fetch; p.window.fetch = (u, o) => { if (o?.method === 'POST' && String(u).includes('/api/link-requests')) posts++; return realFetch(u, o); };
  await send(p, h, `${L1} x2\nthree pink sleeves please`);
  assert.equal(posts, 0, 'caught on the page: the request is not even sent');
  assert.match(p.text(p.q('[data-lr-msg]')), /Line 2 has no link/); assert.equal(p.q('[data-lr-done]'), null);
  assert.equal((await api('GET', '/api/admin/link-requests')).json.requests.filter((r) => r.handle === h).length, 0, 'nothing was sent');
  await send(p, h, `${L1} x2\n${L2} 100 pack\nhttps://unknown.example/products/mystery`);
  const done = p.text(p.q('[data-lr-done]')); assert.match(done, /3 requests/); assert.match(done, /Nothing is claimed until the GOM approves/);
  const rows = p.text(p.q('[data-link-box] [data-lr-sent]')); assert.match(rows, /Binder pages 9-pocket.*Pink \/ 10 pack.*× 2/); assert.match(rows, /price to be checked/); assert.match(rows, /couldn't read this one/);
  assert.doesNotMatch(rows, /\$10|£/, 'the joiner is not shown a price');
  assert.equal(p.q('[data-lr-form]').elements.text.value, '', 'the box is emptied');
  assert.deepEqual(p.errors, []); p.close();
});

test('A SIGNED-IN JOINER sees their list with its status, and can take a waiting one back', async () => {
  const h = handle(), cookie = await joinerSession(app, `${h}@example.com`, h);
  await app.api('POST', '/api/link-requests', { handle: h, orderId: shopOrder, text: `${L1}\n${L2}` });
  const [first] = (await api('GET', '/api/admin/link-requests')).json.requests.filter((r) => r.handle === h);
  await api('POST', `/api/admin/link-requests/${first.id}/decline`, { note: 'Out of stock at the shop' });
  const p = await orderPage(shopOrder, { cookies: [cookie] });
  const list = p.text(p.q('[data-lr-list]')); assert.match(list, /Your requests/); assert.match(list, /not going ahead/); assert.match(list, /Out of stock at the shop/); assert.match(list, /waiting for approval/);
  await p.click(p.q('[data-lr-withdraw]')); await sleep(150); await p.settle();
  assert.equal(p.q('[data-lr-withdraw]'), null, 'taken back'); assert.equal((await api('GET', '/api/admin/link-requests')).json.requests.filter((r) => r.handle === h).length, 0);
  p.close();
});

test('THE GOM\'S QUEUE: the card on the Claims tab shows each request with the page price and a £ price from the rate; a new rate refreshes untouched prices; a price she typed stays; approving makes the claim', async () => {
  const h = handle(); await app.api('POST', '/api/link-requests', { handle: h, orderId: shopOrder, text: `${L1} x2\nhttps://unknown.example/products/mystery` });
  const p = await claimsTab(); const card = p.q('#linkRequests'); assert.ok(card, 'the queue is on the Claims tab');
  const row = (n) => p.qa('[data-link-req]').filter((r) => p.text(r).includes(`@${h}`))[n];
  const good = row(0), blank = row(1);
  assert.equal(p.q('[data-lr-title]', good).value, 'Binder pages 9-pocket — Pink / 10 pack'); assert.match(p.text(good), /page: \$10\.00/); assert.equal(p.q('[data-lr-qty]', good).value, '2');
  assert.equal(p.q('[data-lr-price]', good).value, '8.00', 'the default rate is 0.80');
  assert.match(p.text(blank), /Couldn't read this page/); assert.equal(p.q('[data-lr-price]', blank).value, '');
  await p.type(p.q('[data-lr-rate]'), '0.75'); assert.equal(p.q('[data-lr-price]', row(0)).value, '7.50', 'a new rate re-prices what she has not typed');
  await p.type(p.q('[data-lr-price]', row(0)), '6.20'); await p.type(p.q('[data-lr-rate]'), '0.9'); assert.equal(p.q('[data-lr-price]', row(0)).value, '6.20', 'a price she typed is left alone');
  await p.click(p.q('[data-act="lr-approve"]', blank)); assert.match(toast(p), /Give the item a name/);
  await p.type(p.q('[data-lr-title]', row(1)), 'Mystery sleeves'); await p.click(p.q('[data-act="lr-approve"]', row(1))); assert.match(toast(p), /Enter the price in £/);
  assert.equal((await api('GET', `/api/admin/claims?handle=${h}`)).json.claims.length, 0, 'nothing was made by the refused tries');
  await p.click(p.q('[data-act="lr-approve"]', row(0))); await sleep(300); await p.settle();
  assert.match(toast(p), /Approved — 2 claims for @/); assert.match(toast(p), /confirmed/);
  const claims = (await api('GET', `/api/admin/claims?handle=${h}`)).json.claims; assert.equal(claims.length, 2); assert.ok(claims.every((c) => c.status === 'confirmed'));
  const it = (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === shopOrder).items.find((i) => i.title === 'Binder pages 9-pocket — Pink / 10 pack'); assert.equal(it.price, 6.2);
  assert.equal(p.qa('[data-link-req]').filter((r) => p.text(r).includes(`@${h}`)).length, 1, 'the approved one has left the queue');
  assert.deepEqual(p.errors, []); assert.equal(p.native, 0); p.close();
});

test('THE GOM CAN DECLINE WITH A MESSAGE (after confirming), leave claims unconfirmed by untick, and see an existing item for the same link', async () => {
  const a = handle(), b = handle(); await app.api('POST', '/api/link-requests', { handle: a, orderId: shopOrder, text: L2 });
  let p = await claimsTab(); const mine = (x) => p.qa('[data-link-req]').find((r) => p.text(r).includes(`@${x}`));
  await p.type(p.q('[data-lr-note]', mine(a)), 'Not stocked any more'); await p.click(p.q('[data-act="lr-decline"]', mine(a))); assert.ok(modal(p), 'asks first'); await press(p, 'Decline it'); await sleep(250); await p.settle();
  assert.equal(mine(a), undefined); assert.match(p.text(p.q('#linkRequests')), /Not stocked any more/); p.close();
  await app.api('POST', '/api/link-requests', { handle: a, orderId: shopOrder, text: L2 }); await app.api('POST', '/api/link-requests', { handle: b, orderId: shopOrder, text: L2 });
  p = await claimsTab(); p.q('[data-lr-secure]').checked = false;
  await p.type(p.q('[data-lr-title]', mine(a)), 'CPP sleeves'); await p.type(p.q('[data-lr-price]', mine(a)), '3.10'); await p.click(p.q('[data-act="lr-approve"]', mine(a))); await sleep(300); await p.settle();
  assert.match(toast(p), /left as requests/); assert.deepEqual((await api('GET', `/api/admin/claims?handle=${a}`)).json.claims.map((c) => c.status), ['requested']);
  const later = mine(b); assert.match(p.text(later), /Already an item in this order.*CPP sleeves.*£3\.10/); assert.equal(p.q('[data-lr-title]', later).disabled, true); assert.equal(p.q('[data-lr-price]', later).disabled, true);
  p.close();
});

test('A PAGE PRICE IN £ IS USED AS IT IS (no $ rate applied); another currency suggests nothing', async () => {
  const gbp = 'https://uk.example/products/gbp', eur = 'https://eu.example/products/eur', h = handle();
  const was = app.locals.readProduct;
  app.locals.readProduct = async (u) => (u === gbp ? { title: 'UK sleeves', variant: null, price: 8.99, currency: 'GBP', state: 'ok' } : u === eur ? { title: 'EU sleeves', variant: null, price: 9, currency: 'EUR', state: 'ok' } : was(u));
  await app.api('POST', '/api/link-requests', { handle: h, orderId: shopOrder, text: `${gbp}\n${eur}` });
  const p = await claimsTab(); const row = (n) => p.qa('[data-link-req]').filter((r) => p.text(r).includes(`@${h}`))[n];
  assert.match(p.text(row(0)), /page: £8\.99/); assert.equal(p.q('[data-lr-price]', row(0)).value, '8.99');
  await p.type(p.q('[data-lr-rate]'), '0.5'); assert.equal(p.q('[data-lr-price]', row(0)).value, '8.99', 'the $ rate does not touch a £ price');
  assert.match(p.text(row(1)), /page: 9\.00 EUR \(not \$ or £/); assert.equal(p.q('[data-lr-price]', row(1)).value, '');
  p.close(); app.locals.readProduct = was;
});

test('GROUPED BY PRODUCT: everyone who asked for the same product sits in one card with each option counted and a total ("350 sleeves"); the option is chosen where the link didn\'t say; a price typed for an option goes to the others on it; Approve all does the lot', async () => {
  const SLP = 'https://shop.example/products/holo-sleeve', V = [{ id: '1', title: '50 Sleeves (1 Pack)', price: 6.99 }, { id: '2', title: '100 Sleeves (2 Packs)', price: 12.99 }];
  const o2 = (await app.api('POST', '/api/admin/orders', { groupId: w.group, title: 'Grouped shop', acceptsLinks: true }, admin)).json.id;
  const was = app.locals.readProduct;
  app.locals.readProduct = async (u) => (u.startsWith(SLP) ? { title: 'Holo sleeve', variant: null, variantId: /variant=(\d)/.exec(u)?.[1] || null, variants: V, price: u.includes('variant=2') ? 12.99 : 6.99, currency: 'USD', state: u.includes('variant=') ? 'ok' : 'partial' } : was(u));
  const [A, B, C, D] = [handle(), handle(), handle(), handle()], ask1 = (h, t) => app.api('POST', '/api/link-requests', { handle: h, orderId: o2, text: t });
  await ask1(A, `${SLP}?variant=1`); await ask1(B, `${SLP}?variant=2 x2`); await ask1(C, `${SLP} 100`); await ask1(D, SLP);
  const p = await claimsTab(); const groups = () => p.qa('[data-link-group]').filter((g) => p.text(g).includes('Grouped shop'));
  assert.equal(groups().length, 1, 'one card for the one product'); const g = () => groups()[0]; const row = (h) => p.qa('[data-link-req]', g()).find((r) => p.text(r).includes(`@${h}`));
  assert.equal(p.qa('[data-link-req]', g()).length, 4); assert.match(p.text(p.q('[data-lr-product]', g())), /Holo sleeve/);
  assert.match(p.text(p.q('[data-lr-summary]', g())), /4 people.*50 Sleeves \(1 Pack\) × 1.*100 Sleeves \(2 Packs\) × 3.*variant not chosen yet × 1/);
  assert.match(p.text(p.q('[data-lr-total]', g())), /350 sleeves so far — some options not chosen yet/, '50 + 3 × 100 = 350 for the options chosen; the unchosen one is not guessed');
  assert.equal(p.q('[data-lr-variant]', row(C)).value, '2', 'their note "100" pointed at the 100-sleeve option'); assert.equal(p.q('[data-lr-variant]', row(D)).value, '', 'nothing to go on: she chooses');
  await p.click(p.q('[data-act="lr-approve-all"]', g())); assert.match(toast(p), new RegExp(`@${D}: choose which option`)); assert.equal((await app.q('SELECT COUNT(*) AS n FROM items WHERE order_id = ?', [o2]))[0].n, 0, 'nothing was made');
  await p.choose(p.q('[data-lr-variant]', row(D)), '1');
  assert.match(p.text(p.q('[data-lr-total]', g())), /400 sleeves in total/); assert.equal(p.q('[data-lr-price]', row(D)).value, '5.59'); assert.equal(p.q('[data-lr-title]', row(D)).value, 'Holo sleeve — 50 Sleeves (1 Pack)');
  assert.equal(p.q('[data-lr-price]', row(B)).value, '10.39');
  await p.type(p.q('[data-lr-price]', row(A)), '5.00'); assert.equal(p.q('[data-lr-price]', row(D)).value, '5.00', 'typed for one option, applied to the others on it'); assert.equal(p.q('[data-lr-price]', row(B)).value, '10.39', 'the other option is untouched');
  await p.choose(p.q('[data-lr-variant]', row(C)), '2'); assert.equal(p.q('[data-lr-price]', row(D)).value, '5.00', 'still there after the card is redrawn');
  await p.click(p.q('[data-act="lr-approve-all"]', g())); await sleep(500); await p.settle();
  assert.match(toast(p), /Approved all 4 — 5 claims \(confirmed\)/); assert.equal(groups().length, 0, 'the card is gone');
  const items = (await app.api('GET', '/api/admin/orders', undefined, admin)).json.orders.find((o) => o.id === o2).items;
  assert.deepEqual(items.map((i) => [i.title, i.price]).sort(), [['Holo sleeve — 100 Sleeves (2 Packs)', 10.39], ['Holo sleeve — 50 Sleeves (1 Pack)', 5]], 'one item per option, at the prices set');
  for (const [h, n] of [[A, 1], [B, 2], [C, 1], [D, 1]]) assert.equal((await api('GET', `/api/admin/claims?handle=${h}`)).json.claims.length, n);
  assert.deepEqual(p.errors, []); p.close(); app.locals.readProduct = was;
});

test('A LONG SHOP TITLE no longer breaks approval: the suggested name is shortened to fit (the option is kept whole), and a name that is too long is stopped with a clear message', async () => {
  const LONG = 'https://shop.example/products/long-one', prod = '[For TCG Card] [66x91 mm] Meowcafe Premium Holographic CPP Photocard Sleeve - [Hologram Rainbow] (SR-09) '.repeat(2).trim();
  const was = app.locals.readProduct, h = handle();
  app.locals.readProduct = async (u) => (u.startsWith(LONG) ? { title: prod, variant: null, variantId: '9', variants: [{ id: '9', title: '400 Sleeves (8 Packs)', price: 28.99 }, { id: '8', title: '50 Sleeves (1 Pack)', price: 6.99 }], price: 28.99, currency: 'USD', state: 'ok' } : was(u));
  const o3 = (await app.api('POST', '/api/admin/orders', { groupId: w.group, title: 'Long titles', acceptsLinks: true }, admin)).json.id;
  await app.api('POST', '/api/link-requests', { handle: h, orderId: o3, text: `${LONG}?variant=9` });
  const p = await claimsTab(); const row = p.qa('[data-link-req]').find((r) => p.text(r).includes(`@${h}`)); const name = p.q('[data-lr-title]', row).value;
  assert.ok(prod.length > 160 && name.length <= 160, `the name fits (${name.length})`); assert.ok(name.endsWith('— 400 Sleeves (8 Packs)'), 'the option is kept whole'); assert.ok(name.includes('…'), 'and the product part is what was shortened');
  await p.type(p.q('[data-lr-title]', row), 'x'.repeat(170)); await p.click(p.q('[data-act="lr-approve"]', row)); assert.match(toast(p), /170 characters — it can be up to 160/);
  await p.type(p.q('[data-lr-title]', row), name); await p.click(p.q('[data-act="lr-approve"]', row)); await sleep(400); await p.settle();
  assert.match(toast(p), /Approved — 1 claim/); assert.equal((await app.q('SELECT COUNT(*) AS n FROM items WHERE order_id = ?', [o3]))[0].n, 1);
  const r2 = await app.api('POST', '/api/admin/link-requests/999999/approve', { title: 'x'.repeat(161), price: 1 }, admin); assert.equal(r2.status, 400); assert.match(r2.json.issues[0].message, /Item names can be up to 160 characters/, 'and the server says it in plain words if one gets through');
  p.close(); app.locals.readProduct = was;
});

test('THE LINK IS KEPT: an item made from a request carries its shop link (the exact option), shown in the order\'s items and on the To order list, and in the text copied from it — for the GOM only', async () => {
  const LK = 'https://shop.example/products/keeps-link', was = app.locals.readProduct, h = handle();
  app.locals.readProduct = async (u) => (u.startsWith(LK) ? { title: 'Keeps link', variant: 'Pink', variantId: '77', variants: [{ id: '77', title: 'Pink', price: 5 }, { id: '78', title: 'Blue', price: 5 }], price: 5, currency: 'USD', state: 'ok' } : was(u));
  const o4 = (await app.api('POST', '/api/admin/orders', { groupId: w.group, title: 'Link kept', acceptsLinks: true }, admin)).json.id;
  await app.api('POST', '/api/link-requests', { handle: h, orderId: o4, text: `${LK}?variant=77&utm_source=ig x2` });
  const [rq] = (await app.api('GET', '/api/admin/link-requests', undefined, admin)).json.requests.filter((r) => r.handle === h);
  const ok = await app.api('POST', `/api/admin/link-requests/${rq.id}/approve`, { title: 'Keeps link — Pink', price: 4 }, admin); assert.equal(ok.status, 200);
  const item = (await app.api('GET', '/api/admin/orders', undefined, admin)).json.orders.find((o) => o.id === o4).items[0];
  assert.equal(item.sourceUrl, `${LK}?variant=77`, 'the option\'s own link, without the tracking');
  assert.equal((await app.api('GET', '/api/orders', undefined, null)).json.orders.find((o) => o.id === o4)?.items?.[0]?.sourceUrl, undefined, 'joiners are not shown it');
  const row = (await app.api('GET', '/api/admin/incoming/to-order', undefined, admin)).json.rows.find((r) => r.itemId === item.id);
  assert.equal(row?.sourceUrl, `${LK}?variant=77`, 'and it is on the To order list');
  const p = await gomPage(app, admin); await sleep(100); await p.settle();
  await p.click(p.q(`[data-act="open-items"][data-id="${o4}"]`)); await sleep(150); await p.settle();
  const link = p.qa('[data-item-link]').find((a) => a.href === `${LK}?variant=77`); assert.ok(link, 'the order\'s item row has the link'); assert.equal(link.target, '_blank'); assert.match(link.rel, /noopener/);
  await p.click(p.byText('#tabs button', 'Warehouse')); await sleep(150); await p.settle(); await p.click(p.q('[data-act="wh-view"][data-view="unordered"]')); await sleep(400); await p.settle();
  const tl = p.qa('[data-to-order-item] [data-item-link]').find((a) => a.href === `${LK}?variant=77`); assert.ok(tl, 'the To order list has the link next to the item');
  assert.ok(p.qa('[data-act="copy"]').some((b) => (b.dataset.text || '').includes(`${LK}?variant=77`)), 'and the copied list carries it');
  p.close(); app.locals.readProduct = was;
});

test('THE PICTURE ON THE SCREEN: the queue says a picture was found; approving copies it onto the item (shown with the item); if it can\'t be copied the GOM is told and the item is still made', async () => {
  const sharp = (await import('sharp')).default, png = await sharp({ create: { width: 30, height: 30, channels: 3, background: '#cccccc' } }).png().toBuffer();
  const SP = 'https://shop.example/products/screen-pic', wasR = app.locals.readProduct, wasF = app.locals.fetchImage, h = handle();
  app.locals.readProduct = async (u) => (u.startsWith(SP) ? { title: 'Screen pic', variant: null, variantId: null, variants: [], image: 'https://cdn.example/p.png', price: 5, currency: 'USD', state: 'ok' } : wasR(u));
  let fail = false; app.locals.fetchImage = async () => { if (fail) throw new Error('down'); return png; };
  const o6 = (await app.api('POST', '/api/admin/orders', { groupId: w.group, title: 'Screen pics', acceptsLinks: true }, admin)).json.id;
  await app.api('POST', '/api/link-requests', { handle: h, orderId: o6, text: SP }); await app.api('POST', '/api/link-requests', { handle: handle(), orderId: o6, text: `${SP}?v=2` });
  const p = await claimsTab(); const row = () => p.qa('[data-link-req]').find((r) => p.text(r).includes(`@${h}`));
  assert.match(p.text(p.q('[data-link-pic]', row())), /A picture was found/);
  await p.click(p.q('[data-act="lr-approve"]', row())); await sleep(500); await p.settle(); assert.doesNotMatch(toast(p), /picture couldn't/);
  const it = (await app.api('GET', '/api/admin/orders', undefined, admin)).json.orders.find((o) => o.id === o6).items[0]; assert.ok(it.image?.url, 'the item has its picture');
  assert.equal((await app.api('GET', '/api/orders', undefined, null)).json.orders.find((o) => o.id === o6).items[0].image.url, it.image.url, 'and joiners see it');
  fail = true; const h3 = handle(); await app.api('POST', '/api/link-requests', { handle: h3, orderId: o6, text: 'https://shop.example/products/screen-pic2' });
  app.locals.readProduct = async (u) => ({ title: 'Second', variant: null, variantId: null, variants: [], image: 'https://cdn.example/q.png', price: 5, currency: 'USD', state: 'ok' });
  await app.api('POST', '/api/link-requests', { handle: h3, orderId: o6, text: 'https://shop.example/products/other' });
  const p2 = await claimsTab(); const r3 = p2.qa('[data-link-req]').find((r) => p2.text(r).includes(`@${h3}`));
  await p2.type(p2.q('[data-lr-title]', r3), 'Second'); await p2.type(p2.q('[data-lr-price]', r3), '4'); await p2.click(p2.q('[data-act="lr-approve"]', r3)); await sleep(500); await p2.settle();
  assert.match(toast(p2), /Approved — 1 claim.*The picture couldn't be copied — add one under Items/); p.close(); p2.close();
  app.locals.readProduct = wasR; app.locals.fetchImage = wasF;
});
