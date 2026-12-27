import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed } from './helpers.js';
import { gomPage, press } from './ui.helpers.js';

// A set was secured by mistake (or one part shouldn't have been): put the part back to a request. Money paid towards it goes back to credit; refused once it has moved on.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b) => app.api(m, p, b, admin);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const u = (x = 'us') => `${x}${++N}`;
const claim = async (item, handle, m) => { const r = await app.api('POST', '/api/claims', { handle, allowDuplicates: true, lines: [{ itemId: item, parts: [{ member: m, qty: 1 }] }] }); assert.equal(r.status, 201, r.text); };
const theSet = async (item) => (await api('GET', '/api/admin/sets')).json.sets.find((s) => s.itemId === item && s.number === 1);
const full = async () => {
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Un GO '), proxy: 'Sam' })).json.id;
  const item = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'set', title: u('Set '), price: 5, members: ['A', 'B', 'C'] })).json.id;
  const h = [u(), u(), u()]; for (const [i, m] of ['A', 'B', 'C'].entries()) await claim(item, h[i], m);
  const s = await theSet(item); assert.equal((await api('POST', `/api/admin/sets/${s.id}/secure`)).status, 200);
  const sec = await theSet(item); return { go, item, h, s: sec, ids: Object.fromEntries(sec.parts.map((p) => [p.member, p.claimId])) };
};
const st = (s) => Object.fromEntries(s.parts.map((p) => [p.member, p.status]));
const bal = async (h) => Number((await app.q('SELECT COALESCE(SUM(l.balance_effect), 0) AS b FROM credit_ledger l JOIN joiners j ON j.id = l.joiner_id WHERE j.instagram_handle = ?', [h]))[0].b);

test('UNSECURE ONE PART: it goes back to requested in its place, the set stays secured with the others, what was paid goes back to their credit, and it can be secured again', async () => {
  const { item, h, s, ids } = await full();
  await app.q("UPDATE claim_costs SET paid = cost WHERE claim_id = ? AND category = 'initials'", [ids.B]);
  const r = await api('POST', `/api/admin/sets/${s.id}/unsecure`, { claimIds: [ids.B] }); assert.equal(r.status, 200, r.text); assert.deepEqual([r.json.unsecured, r.json.credited, r.json.setWaiting], [1, 5, false]);
  let now = await theSet(item); assert.deepEqual(st(now), { A: 'confirmed', B: 'requested', C: 'confirmed' }); assert.equal(now.decision, 'secured'); assert.equal(now.parts.find((p) => p.member === 'B').handle, h[1], 'still their place');
  assert.equal(await bal(h[1]), 5, 'what they paid is back in their credit'); assert.equal(Number((await app.q("SELECT paid FROM claim_costs WHERE claim_id = ? AND category = 'initials'", [ids.B]))[0].paid), 0);
  assert.equal((await api('POST', '/api/admin/claims/secure', { claimIds: [ids.B] })).status, 200); assert.deepEqual(Object.values(st(await theSet(item))), ['confirmed', 'confirmed', 'confirmed']);
  assert.equal(await bal(h[1]), 0, 'securing again spends the credit on it, as always'); assert.equal(Number((await app.q("SELECT paid FROM claim_costs WHERE claim_id = ? AND category = 'initials'", [ids.B]))[0].paid), 5);
});

test('UNSECURE EVERYTHING: when no part is secured any more the set is waiting again; refused: not secured, already moved on, on a proxy payment, not in the set, GOM only', async () => {
  const { item, s, ids } = await full();
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/unsecure`, { claimIds: [ids.A, ids.B, ids.C] })).json.setWaiting, true); assert.equal((await theSet(item)).decision, 'none');
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/unsecure`, { claimIds: [ids.A] })).status, 409, 'not secured any more');
  const b = await full(); await api('PATCH', `/api/admin/claims/${b.ids.A}`, { pipeline: 'ordered via proxy / warehouse' });
  const moved = await api('POST', `/api/admin/sets/${b.s.id}/unsecure`, { claimIds: [b.ids.A] }); assert.equal(moved.status, 409); assert.match(moved.json.error, /already moved on/); assert.equal((await theSet(b.item)).parts.find((p) => p.member === 'A').status, 'confirmed', 'nothing changed');
  assert.equal((await api('POST', `/api/admin/sets/${b.s.id}/unsecure`, { claimIds: [b.ids.B, b.ids.A] })).status, 409, 'all or nothing');
  assert.equal((await theSet(b.item)).parts.find((p) => p.member === 'B').status, 'confirmed', 'B untouched when A was refused');
  const c = await full(); await app.q('UPDATE item_sets SET included_in_proxy_payment = 1 WHERE id = ?', [c.s.id]); const lg = await api('POST', `/api/admin/sets/${c.s.id}/unsecure`, { claimIds: [c.ids.A] }); assert.equal(lg.status, 409); assert.match(lg.json.error, /proxy payment/);
  const d = await full(), e = await full(); assert.equal((await api('POST', `/api/admin/sets/${d.s.id}/unsecure`, { claimIds: [e.ids.A] })).status, 400, 'a claim from another set');
  assert.equal((await app.api('POST', `/api/admin/sets/${d.s.id}/unsecure`, { claimIds: [d.ids.A] }, null)).status, 401); assert.equal((await api('POST', `/api/admin/sets/${d.s.id}/unsecure`, { claimIds: [] })).status, 400);
});

test('SCREEN: a secured part has an Un-secure button that asks first, and the part goes back to waiting', async () => {
  const { go, item, s, ids } = await full();
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Sets')); await sleep(400); await g.settle();
  await g.choose(g.q('[data-filter="order"]'), String(go)); await sleep(300); await g.settle(); await g.click(g.byText('#setChips .chip', 'Secured')); await sleep(80);
  const row = () => g.q(`.setrow[data-set="${s.id}"]`); if (!row().querySelector('.setbody')) { await g.click(row().querySelector('[data-act="toggle-set"]')); await sleep(80); }
  const btn = () => row().querySelector(`[data-act="unsecure-part"][data-claim="${ids.B}"]`); assert.ok(btn(), 'button on a secured part');
  await g.click(btn()); await press(g, 'Keep it secured'); await sleep(200); assert.equal((await theSet(item)).parts.find((p) => p.member === 'B').status, 'confirmed', 'kept');
  await g.click(btn()); await press(g, 'Un-secure it'); await sleep(500); await g.settle();
  assert.equal((await theSet(item)).parts.find((p) => p.member === 'B').status, 'requested');
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('GIVE A PART TO SOMEONE ELSE: even once ordered / on a proxy payment — the first person\'s payment goes back to credit, the new person holds it confirmed in the same place and stage; refused for a part that is not secured, the same person, a bad handle, a blocked handle, a parcel', async () => {
  const { item, h, s, ids } = await full(); const to = u('new');
  await app.q("UPDATE claim_costs SET paid = cost WHERE claim_id = ? AND category = 'initials'", [ids.B]);
  await app.q("UPDATE claims SET pipeline = 'ordered via proxy / warehouse' WHERE id = ?", [ids.B]); await app.q('UPDATE item_sets SET included_in_proxy_payment = 1 WHERE id = ?', [s.id]);
  assert.equal((await app.api('POST', `/api/admin/sets/${s.id}/give`, { claimId: ids.B, handle: to }, null)).status, 401);
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/give`, { claimId: ids.B, handle: h[1] })).status, 409, 'same person');
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/give`, { claimId: ids.B, handle: 'bad handle!!' })).status, 400);
  const r = await api('POST', `/api/admin/sets/${s.id}/give`, { claimId: ids.B, handle: to }); assert.equal(r.status, 200, r.text); assert.equal(r.json.credited, 5);
  const now = await theSet(item); const b = now.parts.find((p) => p.member === 'B'); assert.deepEqual([b.handle, b.status, now.decision], [to, 'confirmed', 'secured']);
  assert.equal((await app.q('SELECT pipeline FROM claims WHERE id = ?', [ids.B]))[0].pipeline, 'ordered via proxy / warehouse', 'its stage is kept');
  assert.equal(await bal(h[1]), 5, 'first person has their payment back as credit'); assert.equal(await bal(to), 0);
  assert.equal(Number((await app.q("SELECT cost - paid AS owed FROM claim_costs WHERE claim_id = ? AND category = 'initials'", [ids.B]))[0].owed), 5, 'the new person owes it');
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/give`, { claimId: ids.A, handle: to })).status, 200, 'a second part to the same person is fine');
  await app.q('INSERT INTO joiners (instagram_handle, is_blocked) VALUES (?, 1)', ['blk' + N]); assert.equal((await api('POST', `/api/admin/sets/${s.id}/give`, { claimId: ids.C, handle: 'blk' + N })).status, 403);
  const w2 = await full(); await api('POST', `/api/admin/sets/${w2.s.id}/unsecure`, { claimIds: [w2.ids.A] }); assert.equal((await api('POST', `/api/admin/sets/${w2.s.id}/give`, { claimId: w2.ids.A, handle: to })).status, 409, 'not secured');
});

test('SCREEN: "Give to someone else" opens a box for the handle and hands the part over', async () => {
  const { go, item, s, ids } = await full(); const to = u('scr');
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Sets')); await sleep(400); await g.settle();
  await g.choose(g.q('[data-filter="order"]'), String(go)); await sleep(300); await g.settle(); await g.click(g.byText('#setChips .chip', 'Secured')); await sleep(80);
  const row = () => g.q(`.setrow[data-set="${s.id}"]`); if (!row().querySelector('.setbody')) { await g.click(row().querySelector('[data-act="toggle-set"]')); await sleep(80); }
  await g.click(row().querySelector(`[data-act="give-part"][data-claim="${ids.C}"]`)); await sleep(80);
  const f = row().querySelector('form[data-form="give"]'); assert.ok(f, 'the handle box opens'); f.elements.handle.value = '@' + to; await g.submit(f); await sleep(500); await g.settle();
  assert.equal((await theSet(item)).parts.find((p) => p.member === 'C').handle, to);
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});
