import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession, claimAndSecure, tickParcel } from './helpers.js';
import { gomPage } from './ui.helpers.js';

// PARCEL WEIGHT: weigh the packed parcel once, keep it for when the postage quote is done later.
const READY = 'ready to pack / on hand';
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c) => app.api(m, p, b, c === undefined ? admin : c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function makeParcel() {
  const h = `pw${++N}${Date.now() % 100000}`, c = await joinerSession(app, `${h}@x.com`, h);
  await api('PUT', '/api/my/address', { fullName: 'Pat W', address: '12 Test Street, Leeds, LS1 1AA', email: `${h}@x.com`, phone: '07700 900123' }, c);
  const [id] = await claimAndSecure(app, admin, h, w.keyring); await api('PATCH', `/api/admin/claims/${id}`, { pipeline: READY });
  return (await api('POST', '/api/my/parcels', { claimIds: [id], method: 'UK Royal Mail Tracked 48', addressConfirmed: true }, c)).json.id;
}
const weightOf = async (id) => (await api('GET', '/api/admin/packing?status=requested')).json.parcels.find((p) => p.id === id)?.packageWeightG;

test('the weight is saved on the parcel, can be changed and cleared, and bad values / non-GOMs are refused', async () => {
  const id = await makeParcel();
  assert.equal(await weightOf(id), null);
  assert.equal((await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: 850 })).status, 200); assert.equal(await weightOf(id), 850);
  assert.equal((await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: 1200 })).status, 200); assert.equal(await weightOf(id), 1200);
  for (const bad of [0, -5, 1.5, 6000000, 'heavy']) assert.equal((await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: bad })).status, 400, String(bad));
  assert.equal((await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: 500 }, null)).status, 401);
  assert.equal((await api('PUT', '/api/admin/parcels/99999999/weight', { grams: 500 })).status, 404);
  assert.equal((await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: null })).status, 200); assert.equal(await weightOf(id), null);
});

test('it is still there after the parcel is packed and shipped, and shows in Finance → Postage costs', async () => {
  const id = await makeParcel(); await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: 640 });
  await tickParcel(app, admin, id);
  const fr = await api('POST', `/api/admin/parcels/${id}/fees`, { doms: 4, packaging: 1 }); assert.equal(fr.status, 200, fr.text);
  { const rr = await api('POST', `/api/admin/parcels/${id}/packed`, {}); assert.equal(rr.status, 200, rr.text); };
  assert.equal((await api('GET', '/api/admin/packing?status=packed')).json.parcels.find((p) => p.id === id).packageWeightG, 640, 'visible once packed, when the fees are done');
  assert.equal((await api('PUT', `/api/admin/parcels/${id}/weight`, { grams: 655 })).status, 200, 'can still be corrected');
  { const rr = await api('POST', `/api/admin/parcels/${id}/shipped`, {}); assert.equal(rr.status, 200, rr.text); };
  assert.equal((await api('GET', '/api/admin/finance/parcels')).json.parcels.find((p) => p.id === id).weightG, 655);
});

test('SCREEN: type 1.2kg or 850 in the Parcel weight box and it saves without redrawing; nonsense is not saved', async () => {
  const id = await makeParcel();
  const g = await gomPage(app, admin); await g.click(g.byText('#tabs button', 'Packing')); await sleep(300); await g.settle();
  const inp = () => g.q(`[data-parcel="${id}"] input[data-pkgweight]`); assert.ok(inp(), 'the box is on the parcel');
  const type = async (v) => { inp().value = v; inp().dispatchEvent(new g.window.Event('change', { bubbles: true })); await sleep(400); await g.settle(); };
  await type('1.2kg'); assert.equal(await weightOf(id), 1200); assert.match(g.text(g.q(`[data-parcel="${id}"] [data-pkgweight-show]`)), /1\.2 kg — saved/);
  await type('850'); assert.equal(await weightOf(id), 850);
  await type('lots'); assert.equal(await weightOf(id), 850, 'not saved'); assert.match(g.text(g.q(`[data-parcel="${id}"] [data-pkgweight-show]`)), /like 850 or 1.2kg/);
  await type(''); assert.equal(await weightOf(id), null);
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});
