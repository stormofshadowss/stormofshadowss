import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, claimAndSecure, joinerSession } from './helpers.js';
import { gomPage, openPage } from './ui.helpers.js';

// UPDATES: the GOM posts how a group order (or one item) is getting on; joiners read it (public page, order page, My orders); optional email to those with a claim on it.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c) => app.api(m, p, b, c === undefined ? admin : c);
const fresh = (p = 'up') => `${p}${++N}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mails = (email) => app.mailer.outbox.filter((m) => m.to === email && /Update:/.test(m.subject));
async function order(opts = {}) {
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: fresh('Upd GO '), proxy: 'Sam', ...opts })).json.id;
  const a = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: fresh('Card A '), price: 5 })).json.id, b = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: fresh('Card B '), price: 5 })).json.id;
  return { go, a, b };
}
async function joiner(opt = true) { const h = fresh(), email = `${h}@x.com`, cookie = await joinerSession(app, email, h); if (opt) await app.api('PUT', '/api/my/notifications', { enabled: true }, cookie); return { h, email, cookie }; }

test('POSTING: order-wide or about one item, a status and a note; edited and deleted; validated; the GOM only', async () => {
  const { go, a, b } = await order(), other = await order();
  assert.equal((await api('POST', '/api/admin/updates', { orderId: go, status: 'to_proxy' }, null)).status, 401);
  const r1 = await api('POST', '/api/admin/updates', { orderId: go, status: 'waiting_supplier', note: 'Supplier says next week' }); assert.equal(r1.status, 201, r1.text);
  const r2 = await api('POST', '/api/admin/updates', { orderId: go, itemId: a, status: 'shipped_supplier' }); assert.equal(r2.status, 201);
  for (const bad of [{ orderId: go, status: 'nonsense' }, { orderId: go, itemId: other.a, status: 'info', note: 'x' }, { orderId: go, status: 'info' }, { orderId: go, status: 'delayed', note: 'x'.repeat(1001) }]) assert.equal((await api('POST', '/api/admin/updates', bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal((await api('POST', '/api/admin/updates', { orderId: 99999999, status: 'delayed' })).status, 404);
  const list = (await api('GET', '/api/admin/updates')).json.updates.filter((u) => u.orderId === go); assert.deepEqual(list.map((u) => [u.label, u.itemId]), [['Shipped out by the supplier', a], ['Waiting on the supplier', null]]);
  assert.equal((await api('PATCH', `/api/admin/updates/${r1.json.id}`, { status: 'at_proxy', note: 'Arrived!' })).status, 200);
  const u1 = (await api('GET', '/api/admin/updates')).json.updates.find((u) => u.id === r1.json.id); assert.deepEqual([u1.status, u1.note, !!u1.editedAt], ['at_proxy', 'Arrived!', true]);
  assert.equal((await api('PATCH', `/api/admin/updates/${r1.json.id}`, {})).status, 400); assert.equal((await api('PATCH', `/api/admin/updates/${r1.json.id}`, { itemId: other.a })).status, 400);
  assert.equal((await api('DELETE', `/api/admin/updates/${r2.json.id}`)).status, 200); assert.equal((await api('DELETE', `/api/admin/updates/${r2.json.id}`)).status, 404);
  const c = (await joiner(false)).cookie; assert.equal((await api('GET', '/api/admin/updates', undefined, c)).status, 403); assert.equal((await api('GET', '/api/admin/updates/options')).json.orders.find((o) => o.id === go).items.length, 2); void b;
});

test('WHO SEES WHAT: the public feed hides private, cancelled and hidden-group orders; My orders shows an update only to people with a live claim on that order (and that item, if it is about one item)', async () => {
  const pub = await order(), priv = await order({ isPrivate: true });
  const mk = (o, body) => api('POST', '/api/admin/updates', { orderId: o.go, ...body });
  const pu = (await mk(pub, { status: 'delayed', note: 'public one' })).json.id, pa = (await mk(pub, { itemId: pub.a, status: 'at_proxy' })).json.id, pr = (await mk(priv, { status: 'info', note: 'private one' })).json.id;
  const feed = async () => (await api('GET', '/api/updates', undefined, null)).json.updates.map((u) => u.id);
  let f = await feed(); assert.deepEqual([f.includes(pu), f.includes(pa), f.includes(pr)], [true, true, false]);
  const only = (await api('GET', `/api/updates?order=${pub.go}`, undefined, null)).json.updates; assert.deepEqual(only.map((u) => u.id).sort(), [pa, pu].sort()); assert.equal('emailed' in only[0], false, 'public rows do not carry GOM-only fields');
  const x = await joiner(false), y = await joiner(false), z = await joiner(false);
  await claimAndSecure(app, admin, x.h, pub.a); await claimAndSecure(app, admin, y.h, pub.b); { const cr = await api('POST', '/api/admin/claims/add', { handle: z.h, status: 'confirmed', lines: [{ itemId: priv.a }] }); assert.equal(cr.status, 201, cr.text); }
  const my = async (j) => (await api('GET', '/api/my/updates', undefined, j.cookie)).json.updates.map((u) => u.id);
  assert.deepEqual((await my(x)).sort(), [pa, pu].sort(), 'claimed item A: order-wide + item A'); assert.deepEqual(await my(y), [pu], 'claimed item B: the order-wide one only'); assert.deepEqual(await my(z), [pr], 'private orders show to the people in them');
  assert.equal((await api('GET', '/api/my/updates', undefined, null)).status, 401);
  const title = (await api('GET', '/api/admin/updates/options')).json.orders.find((o) => o.id === pub.go).title; assert.equal((await api('POST', `/api/admin/orders/${pub.go}/cancel`, { confirm: title })).status, 200, 'cancel'); f = await feed(); assert.equal(f.includes(pu), false, 'a cancelled order\'s updates are gone from the feed');
});

test('EMAIL: only when ticked; only people with a live claim on it (item updates: that item); only if they have emails on and have not switched this kind off; once per address; the count is recorded', async () => {
  const { go, a, b } = await order(); const x = await joiner(), y = await joiner(), off = await joiner(), none = await joiner(false);
  for (const [j, it] of [[x, a], [y, b], [off, a], [none, a]]) await claimAndSecure(app, admin, j.h, it);
  await app.api('PUT', '/api/my/notifications', { enabled: true, events: { orderUpdate: false } }, off.cookie);
  const quiet = await api('POST', '/api/admin/updates', { orderId: go, status: 'on_hand' }); assert.equal(quiet.json.emailed, 0); await app.notifier.idle(); assert.equal(mails(x.email).length, 0, 'not ticked, not emailed');
  const r = await api('POST', '/api/admin/updates', { orderId: go, itemId: a, status: 'to_me', note: 'Posted today', email: true }); await app.notifier.idle();
  assert.equal(r.json.emailed, 1, 'x only: y claimed another item, off switched it off, none has emails off'); assert.equal(mails(x.email).length, 1); assert.match(mails(x.email)[0].text, /On its way to me[\s\S]*Posted today/); assert.deepEqual([mails(y.email).length, mails(off.email).length, mails(none.email).length], [0, 0, 0]);
  const r2 = await api('POST', '/api/admin/updates', { orderId: go, status: 'delayed', email: true }); await app.notifier.idle(); assert.equal(r2.json.emailed, 2, 'order-wide: x and y'); assert.equal((await api('GET', '/api/admin/updates')).json.updates.find((u) => u.id === r2.json.id).emailed, 2);
});

test('SCREENS: the GOM tab posts and deletes; the public page lists and filters; the order page and My orders show it', async () => {
  const one = await order(), two = await order(); const j = await joiner(false); await claimAndSecure(app, admin, j.h, one.a);
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Updates')); await sleep(300); await g.settle();
  const f = g.q('form[data-form="post"]'); g.choose(f.elements.orderId, String(one.go)); await sleep(50); g.choose(f.elements.itemId, String(one.a)); g.choose(f.elements.status, 'shipped_supplier'); f.elements.note.value = 'Supplier shipped it today'; await g.submit(f); await sleep(500); await g.settle();
  assert.match(g.text(g.q('body')), /Supplier shipped it today/); const posted = (await api('GET', '/api/admin/updates')).json.updates.find((u) => u.note === 'Supplier shipped it today'); assert.deepEqual([posted.orderId, posted.itemId, posted.status], [one.go, one.a, 'shipped_supplier']);
  await api('POST', '/api/admin/updates', { orderId: two.go, status: 'delayed', note: 'Other order note' });
  const pub = await openPage(app, '/updates.html'); await sleep(400); await pub.settle();
  const col = (k) => pub.q(`.ucol[data-col="${k}"]`); assert.ok(col('shipped_supplier').querySelector(`[data-uopen="${one.go}"]`), 'the order sits in the column of its status'); assert.ok(col('trouble').querySelector(`[data-uopen="${two.go}"]`), 'delayed orders go to Delayed / problem');
  assert.doesNotMatch(pub.text(pub.q('.uboard')), /Supplier shipped it today/, 'notes are not on the board itself');
  await pub.click(col('shipped_supplier').querySelector(`[data-uopen="${one.go}"]`)); const modal = pub.q('#updModal'); assert.ok(modal, 'clicking a card opens its notes'); assert.match(pub.text(modal), /Supplier shipped it today/); assert.match(pub.text(modal), /Card A/); await pub.click(modal.querySelector('[data-close]')); assert.equal(pub.q('#updModal'), null);
  pub.close();
  const shop = await openPage(app, `/#/order/${one.go}`); await sleep(500); await shop.settle(); assert.match(shop.text(shop.q('[data-order-updates]')), /Supplier shipped it today/); shop.close();
  const my = await openPage(app, '/my.html#/updates', { cookies: [j.cookie] }); await sleep(500); await my.settle(); assert.ok(my.q(`#myUpdates [data-uopen="${one.go}"]`), 'the board in My orders'); assert.equal(my.q(`#myUpdates [data-uopen="${two.go}"]`), null, 'only orders they claimed in'); await my.click(my.q(`#myUpdates [data-uopen="${one.go}"]`)); assert.match(my.text(my.q('#updModal')), /Supplier shipped it today/); my.close();
  await g.click(g.q(`[data-up="${posted.id}"] [data-act="delete"]`)); await (await import('./ui.helpers.js')).press(g, 'Delete it'); await sleep(400); assert.equal((await api('GET', '/api/admin/updates')).json.updates.some((u) => u.id === posted.id), false);
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('AUTOMATIC UPDATES — ONE PER GROUP ORDER (never per item): ordered → "Waiting on the supplier"; arrived → "Arrived at the proxy/warehouse"; gone once everything is on hand; the detail says how many items are where; privacy respected', async () => {
  const one = await order(), priv = await order({ isPrivate: true }); const x = await joiner(false), y = await joiner(false);
  const [c1] = await claimAndSecure(app, admin, x.h, one.a), [c2] = await claimAndSecure(app, admin, y.h, one.a), [c3] = await claimAndSecure(app, admin, x.h, one.b);
  const move = (ids, pipeline) => api('POST', '/api/admin/claims/pipeline', { claimIds: ids, pipeline });
  const auto = async (o = one, path = `/api/updates?order=${o.go}`, c = null) => (await api('GET', path, undefined, c)).json.updates.filter((u) => u.auto && u.orderId === o.go);
  assert.deepEqual(await auto(), [], 'nothing until something is ordered');
  await move([c1, c2], 'ordered via proxy / warehouse');
  let u = await auto(); assert.deepEqual(u.map((r) => [r.itemId, r.itemTitle, r.label, r.detail]), [[null, null, 'Waiting on the supplier', '1 item waiting on the supplier']], 'one entry for the group order, not one per item');
  await move([c3], 'ordered via proxy / warehouse'); u = await auto(); assert.equal(u.length, 1); assert.equal(u[0].detail, '2 items waiting on the supplier');
  await move([c1, c2], 'arrived at proxy / warehouse'); u = await auto(); assert.deepEqual([u[0].label, u[0].detail], ['Waiting on the supplier', '1 item waiting on the supplier · 1 arrived at the proxy/warehouse']);
  await move([c3], 'arrived at proxy / warehouse'); u = await auto(); assert.deepEqual([u[0].label, u[0].detail], ['Arrived at the proxy/warehouse', '2 arrived at the proxy/warehouse']);
  assert.equal((await auto(one, '/api/my/updates', y.cookie)).length, 1, 'y has a claim in the order'); assert.equal((await api('GET', '/api/admin/updates')).json.auto.some((r) => r.orderId === one.go), true);
  await move([c1, c2], 'ready to pack / on hand'); assert.equal((await auto()).length, 1, 'item B still at the proxy'); await move([c3], 'ready to pack / on hand'); assert.deepEqual(await auto(), [], 'gone once everything is on hand');
  const [c4] = await claimAndSecure(app, admin, x.h, one.a); await app.q("UPDATE claims SET pipeline = 'enroute to GOM' WHERE id = ?", [c4]); assert.deepEqual((await auto()).map((r) => r.label), ['On its way to me']); await move([c4], 'arrived at GOM'); assert.deepEqual(await auto(), []);
  const pc = await api('POST', '/api/admin/claims/add', { handle: x.h, status: 'confirmed', pipeline: 'ordered via proxy / warehouse', lines: [{ itemId: priv.a }] }); assert.equal(pc.status, 201, pc.text);
  assert.deepEqual((await auto(priv)).length, 0, 'a private order never shows on the public page'); assert.equal((await auto(priv, '/api/my/updates', x.cookie)).length, 1, 'but does in My orders for a person in it');
});

test('THE GOM CAN ADD A NOTE TO AN AUTOMATIC UPDATE AND MOVE ITS STATUS ON HERSELF; "back to automatic" undoes it; a moved order stays even with nothing in the item stages; GOM only', async () => {
  const o = await order(); const x = await joiner(false); const [c1] = await claimAndSecure(app, admin, x.h, o.a);
  const get = async () => (await api('GET', `/api/updates?order=${o.go}`, undefined, null)).json.updates.find((u) => u.auto);
  await api('POST', '/api/admin/claims/pipeline', { claimIds: [c1], pipeline: 'ordered via proxy / warehouse' });
  const put = (b, c) => api('PUT', `/api/admin/updates/auto/${o.go}`, b, c);
  assert.equal((await put({ status: null, note: '' }, x.cookie)).status, 403); assert.equal((await put({ status: 'bogus', note: '' })).status, 400); assert.equal((await api('PUT', '/api/admin/updates/auto/99999999', { status: null, note: '' })).status, 404);
  assert.equal((await put({ status: null, note: 'Supplier says mid-January' })).status, 200); let u = await get(); assert.deepEqual([u.label, u.note, u.moved], ['Waiting on the supplier', 'Supplier says mid-January', false]);
  assert.equal((await put({ status: 'to_proxy', note: 'Posted to the proxy' })).status, 200); u = await get(); assert.deepEqual([u.label, u.note, u.moved, u.derivedStatus], ['On its way to the proxy/warehouse', 'Posted to the proxy', true, 'waiting_supplier']);
  await api('POST', '/api/admin/claims/pipeline', { claimIds: [c1], pipeline: 'ready to pack / on hand' }); u = await get(); assert.equal(u.label, 'On its way to the proxy/warehouse', 'a status you set stays until you clear it, even though nothing is in the item stages');
  assert.equal((await put({ status: null, note: '' })).status, 200); assert.equal(await get(), undefined, 'back to automatic: on hand, so gone');
});

test('HIDING A GROUP ORDER FROM AUTOMATIC UPDATES: its automatic entries vanish everywhere (public, My orders, admin list); your own posted updates stay; showing it again brings them back; private orders can be hidden too; GOM only', async () => {
  const o = await order(), p = await order({ isPrivate: true }); const x = await joiner(false);
  const [c1] = await claimAndSecure(app, admin, x.h, o.a); await api('POST', '/api/admin/claims/pipeline', { claimIds: [c1], pipeline: 'ordered via proxy / warehouse' });
  const pc = await api('POST', '/api/admin/claims/add', { handle: x.h, status: 'confirmed', pipeline: 'ordered via proxy / warehouse', lines: [{ itemId: p.a }] }); assert.equal(pc.status, 201);
  const manual = (await api('POST', '/api/admin/updates', { orderId: o.go, status: 'info', note: 'Written by hand' })).json.id;
  const seen = async () => ({ pub: (await api('GET', `/api/updates?order=${o.go}`, undefined, null)).json.updates, mine: (await api('GET', '/api/my/updates', undefined, x.cookie)).json.updates, adm: (await api('GET', '/api/admin/updates')).json.auto });
  let s = await seen(); assert.equal(s.pub.filter((u) => u.auto && u.orderId === o.go).length, 1); assert.equal(s.mine.filter((u) => u.auto && u.orderId === p.go).length, 1, 'private: in My orders');
  assert.equal((await api('PUT', `/api/admin/updates/auto-hidden/${o.go}`, { hidden: true }, x.cookie)).status, 403); assert.equal((await api('PUT', `/api/admin/updates/auto-hidden/${o.go}`, { hidden: 'yes' })).status, 400); assert.equal((await api('PUT', '/api/admin/updates/auto-hidden/99999999', { hidden: true })).status, 404);
  assert.equal((await api('PUT', `/api/admin/updates/auto-hidden/${o.go}`, { hidden: true })).status, 200); assert.equal((await api('PUT', `/api/admin/updates/auto-hidden/${p.go}`, { hidden: true })).status, 200);
  s = await seen(); assert.deepEqual([s.pub.filter((u) => u.auto && u.orderId === o.go).length, s.mine.filter((u) => u.auto && (u.orderId === o.go || u.orderId === p.go)).length, s.adm.filter((u) => u.orderId === o.go || u.orderId === p.go).length], [0, 0, 0]);
  assert.equal(s.pub.some((u) => u.id === manual), true, 'hand-written updates still show'); assert.equal((await api('GET', '/api/admin/updates/options')).json.orders.find((q) => q.id === o.go).hideAuto, true);
  assert.equal((await api('PUT', `/api/admin/updates/auto-hidden/${o.go}`, { hidden: false })).status, 200); s = await seen(); assert.equal(s.pub.filter((u) => u.auto && u.orderId === o.go).length, 1, 'back again');
});

test('SCREEN: the automatic card (one per order) opens a form for a note / status, saves it, and "Back to automatic" clears it', async () => {
  const o = await order(); const x = await joiner(false); const [c1] = await claimAndSecure(app, admin, x.h, o.a);
  await api('POST', '/api/admin/claims/pipeline', { claimIds: [c1], pipeline: 'ordered via proxy / warehouse' });
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Updates')); await sleep(300); await g.settle();
  const card = () => g.q(`[data-auto="${o.go}"]`); assert.ok(card(), 'one card for the order'); assert.equal(g.qa(`[data-auto="${o.go}"]`).length, 1); assert.doesNotMatch(g.text(card()), /Card A/, 'no item names');
  await g.click(card().querySelector('[data-act="edit-auto"]')); const f = card().querySelector('form[data-form="auto"]'); assert.ok(f); g.choose(f.elements.status, 'delayed'); f.elements.note.value = 'Supplier delayed it'; await g.submit(f); await sleep(500); await g.settle();
  assert.match(g.text(card()), /Delayed[\s\S]*Supplier delayed it/); const u = (await api('GET', `/api/updates?order=${o.go}`, undefined, null)).json.updates.find((r) => r.auto); assert.deepEqual([u.status, u.note], ['delayed', 'Supplier delayed it']);
  await g.click(card().querySelector('[data-act="reset-auto"]')); await sleep(400); await g.settle(); assert.match(g.text(card()), /Waiting on the supplier/); assert.equal((await api('GET', `/api/updates?order=${o.go}`, undefined, null)).json.updates.find((r) => r.auto).note, null);
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('THE GOM\'S PICKER LEAVES OUT COMPLETED, ARCHIVED AND CANCELLED ORDERS; the public feed drops archived ones; new orders with no claims are listed', async () => {
  const live = await order(), done = await order(), arch = await order(), x = await joiner(false);
  const [c] = await claimAndSecure(app, admin, x.h, done.a); await app.q("UPDATE claims SET pipeline = 'completed' WHERE id = ?", [c]);
  const ids = async () => (await api('GET', '/api/admin/updates/options')).json.orders.map((o) => o.id);
  const one = await ids(); assert.deepEqual([one.includes(live.go), one.includes(done.go), one.includes(arch.go)], [true, false, true], 'all claims completed → left out; no claims → listed');
  const up = (await api('POST', '/api/admin/updates', { orderId: arch.go, status: 'delayed' })).json.id; const pub = async () => (await api('GET', '/api/updates', undefined, null)).json.updates.some((u) => u.id === up);
  assert.equal(await pub(), true); await app.q('UPDATE group_orders SET archived_at = NOW(), status = ? WHERE id = ?', ['closed', arch.go]);
  assert.equal((await ids()).includes(arch.go), false, 'archived: left out'); assert.equal(await pub(), false, 'and off the public feed');
  assert.equal((await api('GET', '/api/admin/updates')).json.updates.some((u) => u.id === up), true, 'but still in your list of everything posted');
});

test('SCREEN: the back end is a searchable accordion — one collapsed section per group order; searching narrows it; "Post an update for this order" fills the form', async () => {
  const a = await order(), b = await order(); await api('POST', '/api/admin/updates', { orderId: a.go, status: 'delayed', note: 'Unique banana note' });
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Updates')); await sleep(300); await g.settle();
  assert.ok(g.q(`details[data-acc="${a.go}"]`) && g.q(`details[data-acc="${b.go}"]`)); assert.equal(g.q(`details[data-acc="${a.go}"]`).open, false, 'collapsed by default');
  const s = g.q('#updSearch'); s.value = 'banana'; s.dispatchEvent(new g.window.Event('input', { bubbles: true })); await sleep(100);
  assert.ok(g.q(`details[data-acc="${a.go}"]`)); assert.equal(g.q(`details[data-acc="${b.go}"]`), null, 'search narrows the list (it looks in notes too)');
  s.value = 'no such order anywhere'; s.dispatchEvent(new g.window.Event('input', { bubbles: true })); await sleep(100); assert.match(g.text(g.q('#updList')), /No group orders match/);
  s.value = ''; s.dispatchEvent(new g.window.Event('input', { bubbles: true })); await sleep(100);
  await g.click(g.q(`details[data-acc="${b.go}"] [data-act="post-for"]`)); await sleep(100); assert.equal(g.q('form[data-form="post"]').elements.orderId.value, String(b.go)); assert.equal(g.q('#postBox').open, true);
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('ITEM UPDATES YOU WROTE ARE CARDS ON THE BOARD TOO (in their own status column), and a group order can go by another name on the Updates page — orders given the same name share one card', async () => {
  const one = await order(), two = await order();
  const title = async (o) => (await api('GET', '/api/admin/updates/options')).json.orders.find((q) => q.id === o.go).title;
  const [t1, t2] = [await title(one), await title(two)];
  await api('POST', '/api/admin/updates', { orderId: one.go, itemId: one.a, status: 'to_proxy', note: 'Slow shipping in batches' }); await api('POST', '/api/admin/updates', { orderId: two.go, status: 'at_proxy', note: 'Albums are in' });
  const name = (o, n, c) => api('PUT', `/api/admin/updates/name/${o.go}`, { name: n }, c);
  assert.equal((await name(one, 'Shared name', (await joiner(false)).cookie)).status, 403); assert.equal((await name(one, 'x'.repeat(161))).status, 400); assert.equal((await api('PUT', '/api/admin/updates/name/99999999', { name: 'x' })).status, 404);
  const feed = async () => (await api('GET', '/api/updates', undefined, null)).json.updates;
  let f = await feed(); assert.equal(f.find((u) => u.orderId === one.go).orderTitle, t1, 'real title by default');
  assert.equal((await name(one, 'Shared name')).status, 200); assert.equal((await name(two, ' shared NAME ')).status, 200);
  f = await feed(); assert.deepEqual([f.find((u) => u.orderId === one.go).orderTitle, f.find((u) => u.orderId === two.go).orderTitle], ['Shared name', 'shared NAME']);
  const adm = (await api('GET', '/api/admin/updates')).json.updates.find((u) => u.orderId === one.go); assert.deepEqual([adm.realTitle, adm.updateName], [t1, 'Shared name']);
  const pub = await openPage(app, '/updates.html'); await sleep(400); await pub.settle();
  const cards = (k) => pub.qa(`.ucol[data-col="${k}"] .ucard`).map((c) => pub.text(c));
  assert.ok(cards('to_proxy').some((t) => /Card A/.test(t) && /Shared name/.test(t)), 'the item you wrote about is a card in its own column'); assert.equal(cards('at_proxy').filter((t) => /shared name/i.test(t)).length, 1, 'the two orders with one name make ONE order card (the item card is separate)');
  assert.equal(pub.qa('.ucard:not(.uitem)').filter((c) => /shared name/i.test(pub.text(c))).length, 1);
  await pub.click(pub.q(`.ucol[data-col="at_proxy"] [data-uopen]`)); assert.match(pub.text(pub.q('#updModal')), /Albums are in[\s\S]*|Slow shipping in batches/); assert.match(pub.text(pub.q('#updModal')), /Slow shipping in batches/, 'the one modal covers both orders'); pub.close();
  assert.equal((await name(one, '')).status, 200); f = await feed(); assert.equal(f.find((u) => u.orderId === one.go).orderTitle, t1, 'blank goes back to the real title'); void t2;
});

test('YOUR OWN NAME: an update can be posted under a heading you type (no group order): it is a card on the board, merges with orders that go by that name, is shown to the people who claimed in those orders, and can be emailed to them; validation', async () => {
  const o = await order(); const x = await joiner(), y = await joiner(); await claimAndSecure(app, admin, x.h, o.a);
  const nm = `Own ${fresh('n')}`; assert.equal((await api('PUT', `/api/admin/updates/name/${o.go}`, { name: nm })).status, 200);
  for (const bad of [{ status: 'delayed' }, { orderId: o.go, groupName: nm, status: 'delayed' }, { groupName: nm, itemId: o.a, status: 'delayed' }, { groupName: 'x'.repeat(161), status: 'delayed' }, { groupName: nm, status: 'info' }]) assert.equal((await api('POST', '/api/admin/updates', bad)).status, 400, JSON.stringify(bad).slice(0, 50));
  const r = await api('POST', '/api/admin/updates', { groupName: nm, status: 'shipped_supplier', note: 'All Suiatsu albums shipped', email: true }); assert.equal(r.status, 201, r.text); await app.notifier.idle();
  assert.equal(r.json.emailed, 1, 'x (claimed in an order with that name) only'); assert.equal(mails(x.email).length, 1); assert.equal(mails(y.email).length, 0); assert.match(mails(x.email)[0].text, /All Suiatsu albums shipped/);
  const pub = (await api('GET', '/api/updates', undefined, null)).json.updates.find((u) => u.id === r.json.id); assert.deepEqual([pub.orderId, pub.orderTitle, pub.label], [null, nm, 'Shipped out by the supplier']);
  assert.equal((await api('GET', '/api/my/updates', undefined, x.cookie)).json.updates.some((u) => u.id === r.json.id), true); assert.equal((await api('GET', '/api/my/updates', undefined, y.cookie)).json.updates.some((u) => u.id === r.json.id), false, 'only people in a matching order');
  const adm = (await api('GET', '/api/admin/updates')).json.updates.find((u) => u.id === r.json.id); assert.deepEqual([adm.groupName, adm.realTitle], [nm, nm]);
  assert.equal((await api('PATCH', `/api/admin/updates/${r.json.id}`, { note: 'Edited' })).status, 200); assert.equal((await api('PATCH', `/api/admin/updates/${r.json.id}`, { itemId: o.a })).status, 400);
  const page = await openPage(app, '/updates.html'); await sleep(400); await page.settle(); const card = page.q('.ucol[data-col="shipped_supplier"] .ucard'); assert.ok([...page.qa('.ucol[data-col="shipped_supplier"] .ucard')].some((c) => page.text(c).includes(nm))); page.close();
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Updates')); await sleep(300); await g.settle();
  const f = g.q('form[data-form="post"]'); g.choose(f.elements.orderId, '__name'); await sleep(50); assert.equal(g.q('[data-own-name]').hidden, false); f.elements.groupName.value = nm + ' b'; g.choose(f.elements.status, 'delayed'); f.elements.note.value = 'typed in'; await g.submit(f); await sleep(500); await g.settle();
  assert.ok((await api('GET', '/api/admin/updates')).json.updates.some((u) => u.groupName === nm + ' b' && u.note === 'typed in')); assert.match(g.text(g.q('details[data-acc="own"]')), /typed in/); assert.deepEqual([g.errors, g.native], [[], 0]); g.close(); void card;
});

test('PRIVATE / HIDDEN-GROUP orders: their updates stay off the public page unless the GOM switches "show on the public page" on; the admin list says why', async () => {
  const o = await order(); await app.q('UPDATE group_orders SET is_private = 1 WHERE id = ?', [o.go]);
  await api('POST', '/api/admin/updates', { orderId: o.go, itemId: o.a, status: 'to_proxy', note: 'private one' });
  const seen = async () => (await api('GET', '/api/updates', undefined, null)).json.updates.some((u) => u.orderId === o.go);
  const opt = async () => (await api('GET', '/api/admin/updates/options')).json.orders.find((q) => q.id === o.go);
  assert.equal(await seen(), false); assert.equal((await opt()).offPublic, 1);
  assert.equal((await api('PUT', `/api/admin/updates/public/${o.go}`, { show: true }, (await joiner(false)).cookie)).status, 403); assert.equal((await api('PUT', '/api/admin/updates/public/99999999', { show: true })).status, 404);
  assert.equal((await api('PUT', `/api/admin/updates/public/${o.go}`, { show: true })).status, 200); assert.equal(await seen(), true); assert.equal((await opt()).showPublic, 1);
  await api('PUT', `/api/admin/updates/public/${o.go}`, { show: false }); assert.equal(await seen(), false);
});

test('ADMIN LIST: only live group orders — a closed order (status or closing date) with nothing left in progress, completed, archived and cancelled ones are all gone; a closed order still being shipped stays', async () => {
  const done = await order(), empty = await order(), shipping = await order(), dated = await order();
  const ids = async () => (await api('GET', '/api/admin/updates/options')).json.orders.map((q) => q.id);
  assert.ok((await ids()).includes(empty.go));
  const x = await joiner(); await claimAndSecure(app, admin, x.h, shipping.a);
  await app.q("UPDATE group_orders SET status = 'closed' WHERE id IN (?, ?)", [empty.go, shipping.go]);
  await app.q('UPDATE group_orders SET close_date = ? WHERE id = ?', ['2020-01-01', dated.go]);
  const got = await ids(); assert.equal(got.includes(empty.go), false, 'closed and empty'); assert.equal(got.includes(dated.go), false, 'closing date passed, nothing in progress'); assert.equal(got.includes(shipping.go), true, 'closed but still being shipped'); assert.equal(got.includes(done.go), true); void done;
});
