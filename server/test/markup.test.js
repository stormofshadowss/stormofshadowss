import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession } from './helpers.js';

// MARKUP (off by default): a % on top of an item's price. A claim remembers the % it was charged at; exempt people and orders that switch it off pay the plain price; what a proxy is paid stays the cost price.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const u = (x = 'mk') => `${x}${++N}`;
const order = async (extra = {}) => (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('MK GO '), proxy: 'Sam', ...extra })).json.id;
const item = async (go, price, extra = {}) => { const r = await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('Thing '), price, ...extra }); assert.equal(r.status, 201, r.text); return r.json.id; };
const claim = async (it, handle, qty = 1) => { const r = await app.api('POST', '/api/claims', { handle, allowDuplicates: true, lines: [{ itemId: it, qty }] }); assert.equal(r.status, 201, r.text); return r.json; };
const costs = async (it) => (await app.q("SELECT cc.cost, cc.markup_pct AS pct FROM claim_costs cc JOIN claims c ON c.id = cc.claim_id WHERE c.item_id = ? AND cc.category = 'initials' ORDER BY c.id", [it])).map((r) => [Number(r.cost), r.pct === null ? null : Number(r.pct)]);
const setMarkup = async (b) => { const r = await api('PUT', '/api/admin/markup', b); assert.equal(r.status, 200, r.text); };
const shown = async (go, it, cookie) => (await app.api('GET', '/api/orders', undefined, cookie)).json.orders.find((o) => o.id === go).items.find((i) => i.id === it);

test('OFF BY DEFAULT: nothing changes until it is switched on; it cannot be switched on without a percentage; the settings are validated', async () => {
  const s = (await api('GET', '/api/admin/markup')).json; assert.deepEqual([s.enabled, s.pct], [false, null]);
  const go = await order(), it = await item(go, 10); await claim(it, u()); assert.deepEqual(await costs(it), [[10, null]]);
  assert.equal((await shown(go, it, null)).price, 10);
  assert.equal((await api('PUT', '/api/admin/markup', { enabled: true })).status, 400, 'a percentage first');
  for (const pct of [0, -3, 51, 2.555]) assert.equal((await api('PUT', '/api/admin/markup', { pct })).status, 400, `bad pct ${pct}`);
  const j = await joinerSession(app, `${u('mj')}@x.com`, u('mj')); assert.equal((await api('PUT', '/api/admin/markup', { enabled: true, pct: 5 }, j)).status, 403);
});

test('ON: a claim is charged cost + %, remembers the %, rounds per unit (3 × one); the shop price shown includes it; changing the % later leaves existing claims alone; claims made while off stay plain', async () => {
  const go = await order(), before = await item(go, 10); await claim(before, u());
  await setMarkup({ pct: 5, enabled: true });
  try {
    const it = await item(go, 3.33); await claim(it, u(), 3);
    assert.deepEqual(await costs(it), [[3.5, 5], [3.5, 5], [3.5, 5]], '3.33 + 5% = 3.50 each');
    assert.equal((await shown(go, it, null)).price, 3.5, 'the public price includes it');
    assert.equal((await shown(go, before, null)).price, 10.5);
    assert.deepEqual(await costs(before), [[10, null]], 'a claim made while it was off is untouched');
    await setMarkup({ pct: 10 }); const later = await item(go, 20); await claim(later, u());
    assert.deepEqual(await costs(later), [[22, 10]]); assert.deepEqual(await costs(it), [[3.5, 5], [3.5, 5], [3.5, 5]], 'existing claims keep their %');
    await setMarkup({ pct: 5 });
    // an admin changing the listing's price re-prices requested claims with THEIR own %
    await api('PATCH', `/api/admin/items/${it}`, { price: 4 }); assert.deepEqual(await costs(it), [[4.2, 5], [4.2, 5], [4.2, 5]]);
  } finally { await setMarkup({ enabled: false }); }
});

test('EXEMPT PEOPLE and ORDERS: an exempt handle pays the plain price and sees it; an order can switch it off or use its own %; cards and the shop are never marked up', async () => {
  const exemptHandle = u('ex'), other = u('ot');
  await setMarkup({ pct: 10, enabled: true });
  try {
    const go = await order(), it = await item(go, 20);
    await claim(it, exemptHandle); await claim(it, other);                                          // both exist as people now
    assert.equal((await api('PUT', '/api/admin/markup/exempt', { handle: `@${exemptHandle}`, exempt: true })).status, 200);
    assert.equal((await api('PUT', '/api/admin/markup/exempt', { handle: 'nobody_here_x', exempt: true })).status, 404);
    await claim(it, exemptHandle); await claim(it, other);
    const rows = await app.q("SELECT j.instagram_handle AS h, cc.cost, cc.markup_pct AS pct FROM claims c JOIN joiners j ON j.id = c.joiner_id JOIN claim_costs cc ON cc.claim_id = c.id AND cc.category = 'initials' WHERE c.item_id = ? ORDER BY c.id", [it]);
    assert.deepEqual(rows.map((r) => [r.h === exemptHandle ? 'ex' : 'ot', Number(r.cost), r.pct === null ? null : Number(r.pct)]), [['ex', 22, 10], ['ot', 22, 10], ['ex', 20, null], ['ot', 22, 10]], 'only claims made AFTER the tick are plain');
    assert.ok((await api('GET', '/api/admin/markup')).json.exempt.includes(exemptHandle));
    // the exempt person SEES the plain price when signed in; someone else signed in sees the marked-up one
    const eh = u('ey'), ec = await joinerSession(app, `${eh}@x.com`, eh); await api('PUT', '/api/admin/markup/exempt', { handle: eh, exempt: true });
    assert.equal((await shown(go, it, ec)).price, 20, 'exempt: plain'); assert.equal((await shown(go, it, await joinerSession(app, `${u('nn')}@x.com`, u('nn')))).price, 22, 'not exempt: marked up');
    // order switches
    const off = await order(), offItem = await item(off, 20); assert.equal((await api('PUT', `/api/admin/orders/${off}/markup`, { mode: 'off' })).status, 200);
    await claim(offItem, other); assert.deepEqual(await costs(offItem), [[20, null]]); assert.equal((await shown(off, offItem, null)).price, 20);
    const own = await order(), ownItem = await item(own, 20); await api('PUT', `/api/admin/orders/${own}/markup`, { mode: 'custom', pct: 2.5 });
    await claim(ownItem, other); assert.deepEqual(await costs(ownItem), [[20.5, 2.5]]); assert.equal((await shown(own, ownItem, null)).price, 20.5);
    assert.equal((await api('PUT', `/api/admin/orders/${own}/markup`, { mode: 'custom' })).status, 400);
    const adminOrders = (await api('GET', '/api/admin/orders')).json.orders; assert.deepEqual([adminOrders.find((o) => o.id === own).markupMode, adminOrders.find((o) => o.id === own).markupPct], ['custom', 2.5]);
    assert.equal((await shown(go, it, null)).price, 22);
  } finally { await setMarkup({ enabled: false }); }
});

test('COST PRICE: what a proxy is owed is worked back from the charge (22.00 at 10% = 20.00), and an exempt person sees plain prices', async () => {
  const { costPrice, withMarkup } = await import('../src/lib/markup.js');
  assert.deepEqual([costPrice(22, 10), costPrice(3.5, 5), costPrice(10, 0), costPrice(10, null), withMarkup(3.33, 5), withMarkup(0, 5), withMarkup(10, 0)], [20, 3.33, 10, 10, 3.5, 0, 10]);
});

test('MEMBER AND SET PRICES: each part shows its marked-up price and the whole-set price is the sum of them; a claim on a part is charged the same', async () => {
  await setMarkup({ pct: 10, enabled: true });
  try {
    const go = await order();
    const ind = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'independent', title: u('Ind '), price: 5, members: ['A', { name: 'B', price: 8 }] })).json.id;
    const set = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'set', title: u('Set '), price: 3, members: ['X', 'Y', { name: 'Z', price: 7 }] })).json.id;
    const i = await shown(go, ind, null), s = await shown(go, set, null);
    assert.deepEqual([i.price, i.members.map((m) => m.price)], [5.5, [5.5, 8.8]]);
    assert.deepEqual([s.members.map((m) => m.price), s.wholeSetPrice], [[3.3, 3.3, 7.7], 14.3]);
    const r = await app.api('POST', '/api/claims', { handle: u(), lines: [{ itemId: ind, member: 'B' }] }); assert.equal(r.status, 201, r.text);
    assert.deepEqual(await costs(ind), [[8.8, 10]]);
  } finally { await setMarkup({ enabled: false }); }
});

test('SCREEN: the Finance tab switches markup on with a percentage, lists and edits exempt people; an order\'s edit form can switch it off', async () => {
  const { gomPage } = await import('./ui.helpers.js'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const h = u('fx'), go = await order(), it = await item(go, 10); await claim(it, h);
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Finance')); await sleep(300); await g.settle();
  assert.match(g.text(g.q('[data-state]')), /off/);
  g.q('#mkPct').value = '6'; g.q('#mkOn').checked = true; await g.click(g.q('[data-act="save-markup"]')); await sleep(350); await g.settle();
  try {
    assert.match(g.text(g.q('[data-state]')), /on — 6%/); assert.equal((await api('GET', '/api/admin/markup')).json.pct, 6);
    g.q('#exHandle').value = `@${h}`; await g.click(g.q('[data-act="exempt"]')); await sleep(350); await g.settle(); assert.ok(g.q(`[data-exempt-handle="${h}"]`), 'listed');
    await g.click(g.q(`[data-exempt-handle="${h}"] [data-act="unexempt"]`)); await sleep(350); await g.settle(); assert.equal(g.q(`[data-exempt-handle="${h}"]`), null, 'removed');
    g.q('#exHandle').value = 'not_a_person_zz'; await g.click(g.q('[data-act="exempt"]')); await sleep(300); assert.match(g.text(g.q('[data-emsg]')), /no @not_a_person_zz/i);
  } finally { await setMarkup({ enabled: false }); }
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('SCREEN: a group order\'s Edit form can follow the site setting, switch markup off, or use its own percentage', async () => {
  const { gomPage } = await import('./ui.helpers.js'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const go = await order(); const g = await gomPage(app, admin); await sleep(100); await g.settle();
  await g.click(g.q(`tr[data-order="${go}"] [data-act="edit-order"]`)); await sleep(100);
  const f = g.q('form[data-form="edit-order"]'); assert.equal(f.elements.markupMode.value, 'default'); assert.equal(f.elements.markupPct.hidden, true);
  await g.choose(f.elements.markupMode, 'custom'); assert.equal(f.elements.markupPct.hidden, false); f.elements.markupPct.value = '3'; await g.submit(f); await sleep(500); await g.settle();
  assert.deepEqual((await api('GET', '/api/admin/orders')).json.orders.filter((o) => o.id === go).map((o) => [o.markupMode, o.markupPct]), [['custom', 3]]);
  await g.click(g.q(`tr[data-order="${go}"] [data-act="edit-order"]`)); await sleep(100);
  const f2 = g.q('form[data-form="edit-order"]'); assert.equal(f2.elements.markupMode.value, 'custom'); await g.choose(f2.elements.markupMode, 'off'); await g.submit(f2); await sleep(500); await g.settle();
  assert.equal((await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === go).markupMode, 'off');
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('FEES AS WELL (a separate switch, off by default): with it on, EMS added to a claim carries the same %, and comes off at the same size when the box is undone; with it off, fees stay at cost', async () => {
  const arrivedClaim = async (go, price) => { const h = u('fb'), it = await item(go, price); const r = await app.api('POST', '/api/claims', { handle: h, allowDuplicates: true, lines: [{ itemId: it }] }); await api('POST', '/api/admin/claims/secure', { claimIds: r.json.claimIds });
    assert.equal((await api('PATCH', `/api/admin/claims/${r.json.claimIds[0]}`, { pipeline: 'arrived at proxy / warehouse', weightG: 100 })).status, 200); return r.json.claimIds[0]; };
  const line = async (id, cat) => (await app.q('SELECT cost, markup_pct AS pct FROM claim_costs WHERE claim_id = ? AND category = ?', [id, cat]))[0];
  const box = async (id) => { const r = await api('POST', '/api/admin/boxes', { claimIds: [id], emsTotal: 10 }); assert.equal(r.status, 201, r.text); return r.json.id; };
  const go = await order();
  assert.equal((await api('GET', '/api/admin/markup')).json.fees, false, 'off by default');
  await setMarkup({ pct: 10, enabled: true });
  try {
    const plain = await arrivedClaim(go, 10); const b0 = await box(plain); assert.deepEqual([Number((await line(plain, 'ems')).cost), (await line(plain, 'ems')).pct], [10, null], 'items-only: EMS stays at cost');
    assert.equal((await api('PUT', '/api/admin/markup', { fees: true })).status, 200);
    const withFees = await arrivedClaim(go, 10); const b1 = await box(withFees);
    assert.deepEqual([Number((await line(withFees, 'ems')).cost), Number((await line(withFees, 'ems')).pct)], [11, 10], 'EMS £10 + 10%');
    assert.equal(Number((await line(plain, 'ems')).cost), 10, 'a claim made before keeps plain fees');
    assert.equal((await api('DELETE', `/api/admin/boxes/${b1}`)).status, 200); assert.equal(Number((await line(withFees, 'ems')).cost), 0, 'undoing the box takes the marked-up EMS off in full');
    await api('DELETE', `/api/admin/boxes/${b0}`);
    await api('PUT', '/api/admin/markup/exempt', { handle: (await app.q('SELECT j.instagram_handle AS h FROM claims c JOIN joiners j ON j.id = c.joiner_id WHERE c.id = ?', [withFees]))[0].h, exempt: true });
  } finally { await setMarkup({ enabled: false }); await api('PUT', '/api/admin/markup', { fees: false }); }
});
