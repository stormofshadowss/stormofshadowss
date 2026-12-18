import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession, claimAndSecure } from './helpers.js';
import { openPage, gomPage } from './ui.helpers.js';

// POSTAGE OPTIONS THE GOM CAN EDIT: two groups (UK / outside the UK), shown as groups in the joiner's dropdown.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const go = async (p, hash) => { p.window.location.hash = hash; await sleep(30); await p.settle(); };
const DEFAULTS = { uk: ['UK Royal Mail Tracked 48', 'UK Royal Mail Tracked 24', 'UK Inpost to Shop', 'UK Inpost to House'], world: ['WW Tracked', 'WW Stamped'] };

test('STARTS WITH THE OLD LIST, in two groups; needs sign-in; only the GOM can change it', async () => {
  assert.deepEqual((await api('GET', '/api/postage-options')).json, DEFAULTS);
  assert.equal((await api('GET', '/api/postage-options', undefined, null)).status, 401);
  const j = await joinerSession(app, `po${++N}@x.com`, `po${N}`);
  assert.equal((await api('PUT', '/api/admin/postage-options', DEFAULTS, j)).status, 403);
});

test('EDIT: add, remove and reorder; a worldwide name gets "WW " added; blanks and spaces are tidied; the joiner list follows', async () => {
  const r = await api('PUT', '/api/admin/postage-options', { uk: ['Royal Mail 2nd Class', '  Evri   Parcelshop ', ''], world: ['Royal Mail International Tracked', 'WW Stamped'] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const want = { uk: ['Royal Mail 2nd Class', 'Evri Parcelshop'], world: ['WW Royal Mail International Tracked', 'WW Stamped'] };
  assert.deepEqual(r.json, want); assert.deepEqual((await api('GET', '/api/postage-options')).json, want);
  assert.equal((await api('PUT', '/api/admin/postage-options', { uk: [], world: [] })).status, 200, 'a group can be empty');
  assert.deepEqual((await api('GET', '/api/postage-options')).json, { uk: [], world: [] });
});

test('REFUSED: a UK name starting WW, the same name twice, too many, too long', async () => {
  const bad = async (b) => (await api('PUT', '/api/admin/postage-options', b)).status;
  assert.equal(await bad({ uk: ['WW Tracked'], world: [] }), 400);
  assert.equal(await bad({ uk: ['Evri'], world: ['evri'] }), 200, 'world gets WW so these are different');
  assert.equal(await bad({ uk: ['Evri', 'evri'], world: [] }), 400);
  assert.equal(await bad({ uk: Array.from({ length: 21 }, (_, i) => `O${i}`), world: [] }), 400);
  assert.equal(await bad({ uk: ['x'.repeat(58)], world: [] }), 400);
  await api('PUT', '/api/admin/postage-options', DEFAULTS);
});

test('SCREEN: the joiner\'s dropdown has two groups; the GOM edits the list in the Packing tab and the joiner sees it; a worldwide pick still asks for a declared value', async () => {
  const h = `po${++N}`, cookie = await joinerSession(app, `${h}@x.com`, h);
  await api('PUT', '/api/my/address', { fullName: 'P O', address: '1 Road', email: `${h}@x.com`, phone: '0700' }, cookie);
  const go_ = (await api('POST', '/api/admin/orders', { groupId: w.group, title: 'Postage GO' })).json.id;
  const item = (await api('POST', `/api/admin/orders/${go_}/items`, { type: 'normal', title: 'Thing', price: 5 })).json.id;
  const [cid] = await claimAndSecure(app, admin, h, item); await api('PATCH', `/api/admin/claims/${cid}`, { pipeline: 'ready to pack / on hand' });
  const g = await gomPage(app, admin); await g.click(g.byText('#tabs button', 'Packing')); await sleep(80); await g.settle();
  const box = g.q('[data-postage-box]'); assert.ok(box, 'the editor is there'); const f = g.q('form[data-form="postage"]');
  assert.equal(f.elements.uk.value, DEFAULTS.uk.join('\n'));
  f.elements.uk.value = 'Royal Mail 2nd Class\nEvri'; f.elements.world.value = 'International Tracked'; await g.submit(f); await sleep(300); await g.settle();
  assert.deepEqual((await api('GET', '/api/postage-options')).json, { uk: ['Royal Mail 2nd Class', 'Evri'], world: ['WW International Tracked'] });
  assert.equal(g.q('form[data-form="postage"]').elements.world.value, 'WW International Tracked', 'shown back with the WW');
  g.close();
  const p = await openPage(app, '/my.html', { cookies: [cookie] }); await go(p, '#/ship');
  const sel = p.q('form[data-form="ship"] select[name="method"]');
  const groups = [...sel.querySelectorAll('optgroup')].map((o) => [o.label, [...o.querySelectorAll('option')].map((x) => x.textContent)]);
  assert.deepEqual(groups, [['UK postage', ['Royal Mail 2nd Class', 'Evri']], ['Outside the UK postage', ['WW International Tracked']]]);
  assert.equal(p.q('[data-declared]').hidden, true);
  await p.choose(sel, 'WW International Tracked'); assert.equal(p.q('[data-declared]').hidden, false, 'worldwide asks for the declared value');
  assert.deepEqual(p.errors, []); p.close();
  await api('PUT', '/api/admin/postage-options', DEFAULTS);
});
