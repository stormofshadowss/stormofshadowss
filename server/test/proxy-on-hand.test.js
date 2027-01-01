import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, claimAndSecure } from './helpers.js';
import { gomPage } from './ui.helpers.js';

// "ON HAND" OVERRIDE on a proxy payment's lines: for things that did arrive but whose stages weren't moved along properly.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c) => app.api(m, p, b, c === undefined ? admin : c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = (p) => `${p}${++N}`;
const payOf = async (id) => (await api('GET', '/api/admin/proxy/history')).json.proxies.flatMap((p) => p.payments).find((p) => p.id === id);
async function paid(n = 2) {
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: fresh('OH GO '), proxy: 'Sam' })).json.id;
  const item = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: fresh('OH item '), price: 10 })).json.id;
  for (let i = 0; i < n; i++) await claimAndSecure(app, admin, fresh('oh'), item);
  const r = await api('POST', '/api/admin/proxy/payments', { proxy: 'Sam', keys: [`item:${item}`], paid: true, amount: 20 }); assert.equal(r.status, 201, r.text);
  return { item, id: r.json.id };
}

test('TICKING A LINE ON HAND counts all it covered as arrived (payment complete, nothing to chase); unticking puts it back; claims themselves are untouched; GOM only; unknown line 404', async () => {
  const { item, id } = await paid(2);
  await app.q('UPDATE proxy_payments SET paid_at = ? WHERE id = ?', [new Date(Date.now() - 21 * 86_400_000).toISOString().slice(0, 19).replace('T', ' '), id]);
  let p = await payOf(id); assert.deepEqual([p.arrived, p.covered, p.chase, p.items[0].onHand], [0, 2, true, false]);
  assert.equal((await api('PUT', `/api/admin/proxy/payments/${id}/items/${item}/on-hand`, { onHand: true }, null)).status, 401);
  assert.equal((await api('PUT', `/api/admin/proxy/payments/${id}/items/${item}/on-hand`, { onHand: 'yes' })).status, 400);
  assert.equal((await api('PUT', `/api/admin/proxy/payments/${id}/items/99999999/on-hand`, { onHand: true })).status, 404);
  assert.equal((await api('PUT', `/api/admin/proxy/payments/${id}/items/${item}/on-hand`, { onHand: true })).status, 200);
  p = await payOf(id); assert.deepEqual([p.arrived, p.complete, p.chase, p.waiting, p.items[0].onHand], [2, true, false, 0, true]);
  const stages = await app.q("SELECT DISTINCT pipeline FROM claims WHERE item_id = ?", [item]); assert.equal(stages.length, 1); assert.notEqual(stages[0].pipeline, 'arrived at proxy / warehouse', 'the claims were not moved');
  assert.equal((await api('PUT', `/api/admin/proxy/payments/${id}/items/${item}/on-hand`, { onHand: false })).status, 200);
  p = await payOf(id); assert.deepEqual([p.arrived, p.chase, p.items[0].onHand], [0, true, false]);
});

test('A SET LINE can be ticked on hand too, and one line being ticked does not affect the other lines of the payment', async () => {
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: fresh('OH2 GO '), proxy: 'Sam' })).json.id;
  const a = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: fresh('A '), price: 5 })).json.id, b = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: fresh('B '), price: 5 })).json.id;
  await claimAndSecure(app, admin, fresh('oh'), a); await claimAndSecure(app, admin, fresh('oh'), b);
  const id = (await api('POST', '/api/admin/proxy/payments', { proxy: 'Sam', keys: [`item:${a}`, `item:${b}`], paid: true, amount: 10 })).json.id;
  await api('PUT', `/api/admin/proxy/payments/${id}/items/${a}/on-hand`, { onHand: true });
  const p = await payOf(id); assert.deepEqual([p.arrived, p.covered, p.complete], [1, 2, false]); assert.deepEqual(p.items.map((i) => [i.itemId, i.onHand]).sort((x, y) => x[0] - y[0]), [[a, true], [b, false]].sort((x, y) => x[0] - y[0]));
});

test('SCREEN: each line on "Ordered from" has an On hand tick; ticking it updates the card without a reload and keeps the details open', async () => {
  const { item, id } = await paid(1);
  const g = await gomPage(app, admin); await g.click(g.byText('#tabs button', 'Proxy')); await sleep(300); await g.settle();
  await g.click(g.byText('#pxView button', 'Ordered from')); await sleep(200); await g.settle();
  const card = () => g.q(`[data-hist="${id}"]`); assert.match(g.text(card()), /0 of 1 arrived/);
  card().querySelector('details').open = true;
  const tick = card().querySelector('input[data-px-onhand]'); assert.ok(tick, 'the tick is there'); tick.checked = true; tick.dispatchEvent(new g.window.Event('change', { bubbles: true })); await sleep(500); await g.settle();
  assert.match(g.text(card()), /All 1 arrived/); assert.equal(card().querySelector('details').open, true); assert.equal(card().querySelector('input[data-px-onhand]').checked, true);
  assert.equal((await payOf(id)).items[0].onHand, true); assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});
