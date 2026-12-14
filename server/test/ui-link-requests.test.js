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
