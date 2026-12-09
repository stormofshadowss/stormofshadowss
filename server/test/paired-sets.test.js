import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed } from './helpers.js';

// A SET FOR EVERY MEMBER (each member's pouch + photocard): one small member set per member, so one member's pair can go ahead without the others.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const fresh = (p = 'pr') => `${p}${++N}`;
const claimSet = (handle, itemId, ...parts) => api('POST', '/api/claims', { handle, lines: [{ itemId, parts: parts.map((member) => ({ member, qty: 1 })) }] }, undefined);
const items = async () => (await api('GET', `/api/admin/orders`)).json.orders.find((o) => o.id === w.order).items;
const sets = async (itemId) => (await api('GET', '/api/admin/sets')).json.sets.filter((s) => s.itemId === itemId);
const mk = (body, order = w.order) => api('POST', `/api/admin/orders/${order}/paired-sets`, { title: 'Laptop pouch + photocard', members: ['Bang Chan', 'Lee Know', 'Changbin'], parts: [{ name: 'Pouch', price: 8 }, { name: 'Photocard', price: 3 }], ...body });

test('ONE SET PER MEMBER: made together, each titled with the member, with the same two parts at their own prices, every part required; only a member\'s own pair depends on each other', async () => {
  const before = (await items()).length;
  const r = await mk({}); assert.equal(r.status, 201, JSON.stringify(r.json)); assert.equal(r.json.ids.length, 3);
  const made = (await items()).filter((i) => r.json.ids.includes(i.id)); assert.equal((await items()).length, before + 3);
  assert.deepEqual(made.map((i) => i.title), ['Bang Chan — Laptop pouch + photocard', 'Lee Know — Laptop pouch + photocard', 'Changbin — Laptop pouch + photocard']);
  assert.ok(made.every((i) => i.type === 'set' && i.requiresFullSet === true), 'a set each, every part required');
  assert.deepEqual(made[0].members.map((m) => [m.name, m.ownPrice ?? m.price]), [['Pouch', 8], ['Photocard', 3]]);
  const [bang, lee, chang] = r.json.ids;
  const a = fresh(), b = fresh(), c = fresh();
  assert.equal((await claimSet(a, bang, 'Pouch')).status, 201);                         // Bang Chan: pouch only
  assert.equal((await claimSet(b, lee, 'Pouch', 'Photocard')).status, 201);             // Lee Know: both
  assert.equal((await claimSet(c, chang, 'Photocard')).status, 201);                    // Changbin: photocard only
  const secure = async (item) => api('POST', `/api/admin/sets/${(await sets(item))[0].id}/secure`, {});
  assert.equal((await secure(lee)).status, 200, 'Lee Know\'s pair goes ahead on its own');
  const refused = await secure(bang); assert.deepEqual([refused.status, refused.json.code], [409, 'set_incomplete']);
  assert.equal((await secure(chang)).status, 409);
  const mine = (await api('GET', `/api/admin/claims?handle=${b}`)).json.claims; assert.deepEqual(mine.map((x) => x.status), ['confirmed', 'confirmed']);
  assert.deepEqual((await api('GET', `/api/admin/claims?handle=${a}`)).json.claims.map((x) => x.status), ['requested'], 'the others are untouched');
});
test('"every part must be claimed" can be switched off; the item settings carry to every set', async () => {
  const r = await mk({ title: 'Loose pair', members: ['Han'], requiresFullSet: false, sizeBucket: 'S', paymentDeadline: '2031-01-10', closeDate: '2031-01-05' }); assert.equal(r.status, 201);
  const it = (await items()).find((i) => i.id === r.json.ids[0]); assert.deepEqual([it.requiresFullSet, it.sizeBucket ?? 'S', it.paymentDeadline?.slice(0, 10) ?? '2031-01-10'], [false, 'S', '2031-01-10']);
});
test('REFUSED, with nothing made: duplicate members or parts, fewer than two parts, a part with no price, no members, an unknown order, an archived order, signed out', async () => {
  const count = async () => (await items()).length, n0 = await count();
  for (const bad of [{ members: ['Han', 'han'] }, { parts: [{ name: 'Pouch', price: 8 }, { name: 'pouch', price: 3 }] }, { parts: [{ name: 'Pouch', price: 8 }] }, { parts: [{ name: 'Pouch', price: 8 }, { name: 'PC' }] }, { members: [] }, { title: '' }]) assert.equal((await mk(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await mk({}, 999999)).status, 404);
  const old = (await api('POST', '/api/admin/orders', { groupId: w.group, title: 'Old one', proxy: 'Sam' })).json.id; assert.equal((await api('PATCH', `/api/admin/orders/${old}`, { status: 'closed' })).status, 200); assert.equal((await api('POST', `/api/admin/orders/${old}/archive`, {})).status, 200); assert.equal((await mk({}, old)).status, 409, 'an archived order takes no new items');
  assert.equal(await count(), n0, 'nothing was made');
  assert.ok([401, 403].includes((await app.api('POST', `/api/admin/orders/${w.order}/paired-sets`, { title: 'x', members: ['A'], parts: [{ name: 'a', price: 1 }, { name: 'b', price: 1 }] })).status));
});
