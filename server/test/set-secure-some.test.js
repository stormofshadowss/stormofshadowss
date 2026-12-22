import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed } from './helpers.js';
import { gomPage, modal, press } from './ui.helpers.js';

// A FULL SET IS CLAIMED but only some members could be bought: secure just those parts; the others keep their place (still "requested", in claim order) until secured one by one.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b) => app.api(m, p, b, admin);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const u = (x = 'ss') => `${x}${++N}`;
const newSet = async (members = ['A', 'B', 'C'], extra = {}) => { const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Some GO '), proxy: 'Sam' })).json.id; return { go, item: (await api('POST', `/api/admin/orders/${go}/items`, { type: 'set', title: u('Some set '), price: 10, members, ...extra })).json.id }; };
const claim = async (item, handle, members) => { const r = await app.api('POST', '/api/claims', { handle, allowDuplicates: true, lines: [{ itemId: item, parts: members.map((m) => ({ member: m, qty: 1 })) }] }); assert.equal(r.status, 201, r.text); };
const theSet = async (item, n = 1) => (await api('GET', '/api/admin/sets')).json.sets.find((s) => s.itemId === item && s.number === n);
const full = async (extra) => { const { item, go } = await newSet(['A', 'B', 'C'], extra); const h = [u(), u(), u()]; await claim(item, h[0], ['A']); await claim(item, h[1], ['B']); await claim(item, h[2], ['C']); return { item, go, h }; };
const status = (s) => Object.fromEntries(s.parts.map((p) => [p.member, [p.handle, p.status]]));

test('SECURE SOME: the chosen parts are confirmed, the set is secured, the rest keep their holders and stay requested; the rest can be secured one at a time later', async () => {
  const { item, h } = await full(); let s = await theSet(item); const ids = Object.fromEntries(s.parts.map((p) => [p.member, p.claimId]));
  const r = await api('POST', `/api/admin/sets/${s.id}/secure`, { claimIds: [ids.A, ids.C] }); assert.equal(r.status, 200, r.text); assert.equal(r.json.secured, 2);
  s = await theSet(item); assert.equal(s.decision, 'secured');
  assert.deepEqual(status(s), { A: [h[0], 'confirmed'], B: [h[1], 'requested'], C: [h[2], 'confirmed'] }, 'B keeps its holder and place, still waiting');
  assert.equal(s.ordered, false, 'not ordered while B is not secured');
  assert.equal((await api('POST', '/api/admin/claims/secure', { claimIds: [ids.B] })).status, 200);
  assert.deepEqual(Object.values(status(await theSet(item))).map((x) => x[1]), ['confirmed', 'confirmed', 'confirmed']);
});

test('REFUSED: a claim that is not in this set, or not waiting; and with no claimIds the whole set is still secured as before', async () => {
  const a = await full(), b = await full(); const sa = await theSet(a.item), sb = await theSet(b.item);
  assert.equal((await api('POST', `/api/admin/sets/${sa.id}/secure`, { claimIds: [sb.parts[0].claimId] })).status, 400, 'someone else\'s set');
  assert.equal((await api('POST', `/api/admin/sets/${sa.id}/secure`, { claimIds: [] })).status, 400);
  const all = await api('POST', `/api/admin/sets/${sa.id}/secure`, {}); assert.equal(all.status, 200); assert.equal(all.json.secured, 3);
});

test('TBC AND CANCEL REQUESTS only hold back the parts you pick, not the others', async () => {
  const { item } = await full(); let s = await theSet(item);
  await app.q("UPDATE claims SET price_tbc = 1 WHERE id = ?", [s.parts[1].claimId]);
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/secure`, {})).status, 409, 'the whole set is held back by the TBC part');
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/secure`, { claimIds: [s.parts[0].claimId] })).status, 200, 'but A alone is fine');
});

test('SCREEN: tick parts, "Secure the 2 ticked parts only"; the third part then has its own Secure button', async () => {
  const { item, go } = await full(); const s0 = await theSet(item);
  const p = await gomPage(app, admin); await sleep(100); await p.settle(); await p.click(p.byText('#tabs button', 'Sets')); await sleep(250); await p.settle();
  await p.choose(p.q('[data-filter="order"]'), String(go)); await sleep(300); await p.settle(); await p.click(p.byText('#setChips .chip', 'Ready to secure')); await sleep(80);
  const row = () => p.q(`.setrow[data-set="${s0.id}"]`); if (!row().querySelector('.setbody')) { await p.click(row().querySelector('[data-act="toggle-set"]')); await sleep(60); }
  assert.ok(row().querySelector('[data-tick-hint]')); assert.equal(row().querySelector('[data-act="secure-ticked"]'), null);
  await p.click(row().querySelector('input[data-act="tick-part"][data-claim="' + s0.parts[0].claimId + '"]')); await p.click(row().querySelector('input[data-act="tick-part"][data-claim="' + s0.parts[2].claimId + '"]'));
  const btn = row().querySelector('[data-act="secure-ticked"]'); assert.match(p.text(btn), /Secure the 2 ticked parts only/);
  await p.click(btn); await sleep(100); assert.match(p.text(modal(p)), /The other 1 part stays where it is, waiting/); await press(p, 'Secure'); await sleep(400); await p.settle();
  const s = await theSet(item); assert.deepEqual(Object.values(status(s)).map((x) => x[1]), ['confirmed', 'requested', 'confirmed']);
  await p.click(p.byText('#setChips .chip', 'Secured')); await sleep(80);
  const row2 = () => p.q(`.setrow[data-set="${s0.id}"]`); if (!row2().querySelector('.setbody')) { await p.click(row2().querySelector('[data-act="toggle-set"]')); await sleep(60); }
  assert.equal(row2().querySelectorAll('[data-act="secure-part"]').length, 1, 'only B has a Secure button'); assert.equal(row2().querySelector('tr[data-part="B"] [data-act="secure-part"]') !== null, true);
  assert.deepEqual([p.errors, p.native], [[], 0]); p.close();
});
