import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession } from './helpers.js';
import { gomPage } from './ui.helpers.js';

// A PART THE SET DOESN'T NEED: the GOM secured extra cards that aren't a full set of members, so the members she didn't get are marked "not needed" —
// they stop counting as open, nobody can be placed in them, and the set can reach "ordered".
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const u = (x = 'sk') => `${x}${++N}`;
const newSet = async (members = ['A', 'B', 'C'], extra = {}) => { const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Skip GO '), proxy: 'Sam' })).json.id; return { go, item: (await api('POST', `/api/admin/orders/${go}/items`, { type: 'set', title: u('Skip set '), price: 10, members, ...extra })).json.id }; };
const claim = async (item, handle, members) => { const r = await app.api('POST', '/api/claims', { handle, allowDuplicates: true, lines: [{ itemId: item, parts: members.map((m) => ({ member: m, qty: 1 })) }] }); assert.equal(r.status, 201, r.text); };
const theSet = async (item, n = 1) => (await api('GET', '/api/admin/sets')).json.sets.find((s) => s.itemId === item && s.number === n);
const skip = async (s, member, needed) => api('POST', `/api/admin/sets/${s.id}/skip`, { member, needed });
const order = async (s) => { for (const p of s.parts.filter((x) => x.claimId)) assert.equal((await api('PATCH', `/api/admin/claims/${p.claimId}`, { pipeline: 'ordered via proxy / warehouse' })).status, 200); };

test('THE SET MOVES ON: a secured set with two parts marked not needed counts only the others, and is ordered once those are', async () => {
  const { item } = await newSet(['A', 'B', 'C', 'D']);
  await claim(item, u(), ['C']); await claim(item, u(), ['D']);
  let s = await theSet(item); assert.equal((await api('POST', `/api/admin/sets/${s.id}/secure`, {})).status, 200);
  s = await theSet(item); assert.deepEqual([s.filled, s.total, s.ordered], [2, 4, false]);
  assert.equal((await skip(s, 'A')).status, 200); assert.equal((await skip(s, 'B')).status, 200);
  s = await theSet(item); assert.deepEqual([s.filled, s.total], [2, 2], 'not-needed parts are not counted as open'); assert.deepEqual(s.parts.filter((p) => p.skipped).map((p) => p.member), ['A', 'B']);
  assert.equal(s.ordered, false, 'nothing is ordered yet');
  await order(s); assert.equal((await theSet(item)).ordered, true, 'ordered');
});

test('NOBODY CAN BE PUT IN IT: not by the GOM, not by joiners claiming, and fill-gaps leaves it; "needed after all" puts it back', async () => {
  const { item } = await newSet(['A', 'B']); await claim(item, u(), ['A']);
  let s = await theSet(item); assert.equal((await skip(s, 'B')).status, 200);
  assert.equal((await skip(s, 'B')).status, 409, 'already marked');
  const add = await api('POST', `/api/admin/sets/${s.id}/slots`, { member: 'B', handle: u('x') }); assert.equal(add.status, 409); assert.equal(add.json.code ?? add.json.error?.code, 'part_skipped');
  await claim(item, u(), ['B']); s = await theSet(item); assert.equal(s.parts.find((p) => p.member === 'B' && !p.skipped && p.claimId), undefined, 'a joiner claiming B does not land in the set with the not-needed B');
  assert.equal((await theSet(item, 2)).parts.find((p) => p.member === 'B').handle !== null, true, 'they went into the next set instead');
  assert.equal((await skip(s, 'B', true)).status, 200); s = await theSet(item); assert.deepEqual([s.total, s.parts.some((p) => p.skipped)], [2, false]);
  assert.equal((await skip(s, 'B', true)).status, 409, 'nothing to put back');
});

test('ONLY AN OPEN PART CAN BE SKIPPED, a set that needs every part counts only the needed ones, and a stranger can\'t', async () => {
  const { item } = await newSet(['A', 'B'], { requiresFullSet: true }); await claim(item, u(), ['A']);
  let s = await theSet(item);
  assert.equal((await skip(s, 'A')).status, 409, 'A is held'); assert.equal((await skip(s, 'Z')).status, 400, 'not a part of this set');
  assert.equal((await api('POST', `/api/admin/sets/${s.id}/secure`, {})).status, 409, 'needs every part');
  assert.equal((await skip(s, 'B')).status, 200); assert.equal((await api('POST', `/api/admin/sets/${s.id}/secure`, {})).status, 200, 'with B not needed it is full');
  const j = await joinerSession(app, `${u('sj')}@x.com`, u('sj')); assert.equal((await api('POST', `/api/admin/sets/${s.id}/skip`, { member: 'B' }, j)).status, 403);
});

test('SCREEN: "Not needed" on an open part; it shows as not needed, drops out of the open count and the dots, and "Needed after all" brings it back', async () => {
  const { item, go } = await newSet(['A', 'B', 'C']); await claim(item, u(), ['C']);
  const s0 = await theSet(item); assert.equal((await api('POST', `/api/admin/sets/${s0.id}/secure`, {})).status, 200);
  const p = await gomPage(app, admin); await sleep(100); await p.settle(); await p.click(p.byText('#tabs button', 'Sets')); await sleep(250); await p.settle(); await p.choose(p.q('[data-filter="order"]'), String(go)); await sleep(300); await p.settle(); await p.click(p.byText('#setChips .chip', 'Secured')); await sleep(80);
  const row = () => p.q(`.setrow[data-set="${s0.id}"]`); if (!row().querySelector('.setbody')) { await p.click(row().querySelector('[data-act="toggle-set"]')); await sleep(60); }
  assert.match(p.text(row()), /2 open/);
  await p.click(row().querySelector('tr[data-part="A"] [data-act="skip"]')); await sleep(300); await p.settle();
  assert.match(p.text(row()), /1 open/); assert.ok(row().querySelector('tr[data-part="A"] [data-skipped]'), 'shown as not needed'); assert.equal(row().querySelectorAll('.dot').length, 2, 'one dot fewer');
  assert.equal(row().querySelector('tr[data-part="A"] [data-act="add"]'), null, 'no Add someone on it');
  await p.click(row().querySelector('tr[data-part="B"] [data-act="skip"]')); await sleep(300); await p.settle(); assert.doesNotMatch(p.text(row()), /\d open/, 'nothing open any more');
  await p.click(row().querySelector('tr[data-part="A"] [data-act="needed"]')); await sleep(300); await p.settle();
  assert.match(p.text(row()), /1 open/); assert.ok(row().querySelector('tr[data-part="A"] [data-act="skip"]'), 'back to normal');
  assert.deepEqual([p.errors, p.native], [[], 0]); p.close();
});
