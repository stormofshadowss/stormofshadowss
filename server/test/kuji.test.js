import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession } from './helpers.js';
import { gomPage, openPage } from './ui.helpers.js';

// KUJI: paid pulls are claims of a per-pull item; after the draw the GOM records each pull's prize (the claim's label names it, one pull may take the Last One prize);
// extra pulls' prizes are ordinary items people claim.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const u = (x = 'kj') => `${x}${++N}`;
const kujiItem = async (extra = {}) => { const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Kuji GO '), proxy: 'Sam' })).json.id; const r = await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('Ichiban '), price: 9.5, kuji: { tiers: 'A, B, C', lastOne: 'Last One figure' }, ...extra }); assert.equal(r.status, 201, r.text); return { go, item: r.json.id }; };
const pull = async (item, handle, qty = 1) => { const r = await app.api('POST', '/api/claims', { handle, allowDuplicates: true, lines: [{ itemId: item, qty }] }); assert.equal(r.status, 201, r.text); return r.json; };
const pulls = async (item) => (await api('GET', `/api/admin/kuji/${item}/pulls`)).json.pulls;
const label = async (claimId) => (await app.q('SELECT label FROM claims WHERE id = ?', [claimId]))[0].label;

test('A KUJI ITEM: made as a normal item priced per pull; listed for the GOM with its tiers and Last One; joiners see isKuji; others aren\'t kuji', async () => {
  const { go, item } = await kujiItem(); const plain = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: 'Plain', price: 3 })).json.id;
  const k = (await api('GET', '/api/admin/kuji')).json.items.find((x) => x.id === item); assert.deepEqual([k.price, k.tiers, k.lastOne], [9.5, ['A', 'B', 'C'], 'Last One figure']);
  assert.ok(!(await api('GET', '/api/admin/kuji')).json.items.some((x) => x.id === plain));
  assert.equal((await api('POST', `/api/admin/orders/${go}/items`, { type: 'size', title: 'Bad', price: 3, variants: ['S'], kuji: {} })).status, 400, 'only a normal item can be kuji');
  const pub = (await app.api('GET', '/api/orders', undefined, null)).json.orders.find((o) => o.id === go).items; assert.equal(pub.find((i) => i.id === item).isKuji, true); assert.equal(pub.find((i) => i.id === plain).isKuji, false);
  assert.equal(pub.find((i) => i.id === item).kujiTiers, undefined, 'tiers are the GOM\'s');
});

test('RECORD RESULTS: pulls come in claim order; a result names the claim (so joiners see it); Last One goes to one pull; clearing restores the plain name; duplicates are separate lines', async () => {
  const { item } = await kujiItem(); const a = u(), b = u();
  await pull(item, a, 2); await pull(item, b, 1);
  let p = await pulls(item); assert.deepEqual(p.map((x) => [x.pull, x.handle]), [[1, a], [2, a], [3, b]]);
  const r = await api('POST', `/api/admin/kuji/${item}/results`, { results: [{ claimId: p[0].claimId, tier: 'A', name: 'Hyunjin figure' }, { claimId: p[1].claimId, tier: 'C', name: 'Towel' }, { claimId: p[2].claimId, tier: 'C', name: 'Towel', lastOne: true }] });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.saved, 3);
  const title = (await app.q('SELECT title FROM items WHERE id = ?', [item]))[0].title;
  assert.equal(await label(p[0].claimId), `${title} — A: Hyunjin figure`); assert.equal(await label(p[2].claimId), `${title} — C: Towel + Last One: Last One figure`);
  assert.ok(JSON.stringify((await api('GET', '/api/admin/claims')).json).includes('A: Hyunjin figure'), 'the prize shows wherever the claim does');
  assert.equal((await api('POST', `/api/admin/kuji/${item}/results`, { results: [{ claimId: p[0].claimId, lastOne: true }, { claimId: p[1].claimId, lastOne: true }] })).status, 400, 'only one Last One');
  await api('POST', `/api/admin/kuji/${item}/results`, { results: [{ claimId: p[0].claimId, tier: 'A', name: 'Hyunjin figure', lastOne: true }] });
  p = await pulls(item); assert.deepEqual(p.map((x) => x.lastOne), [true, false, false], 'the Last One prize moved to the new pull');
  assert.equal(await label(p[2].claimId), `${title} — C: Towel`, 'and was taken off the old one, keeping its ordinary prize');
  await api('POST', `/api/admin/kuji/${item}/results`, { results: [{ claimId: p[1].claimId, tier: '', name: '' }] }); assert.equal(await label(p[1].claimId), title, 'cleared');
});

test('REFUSED: a claim of another item, a cancelled pull, a non-GOM; the count is pulls waiting for a result', async () => {
  const { item } = await kujiItem(), other = await kujiItem(); await pull(item, u()); await pull(other.item, u());
  const mine = (await pulls(item))[0], theirs = (await pulls(other.item))[0];
  assert.equal((await api('POST', `/api/admin/kuji/${item}/results`, { results: [{ claimId: theirs.claimId, tier: 'A', name: 'x' }] })).status, 400);
  const j = await joinerSession(app, `${u('kx')}@x.com`, u('kx')); assert.equal((await api('POST', `/api/admin/kuji/${item}/results`, { results: [{ claimId: mine.claimId, tier: 'A', name: 'x' }] }, j)).status, 403);
  assert.equal((await api('GET', '/api/admin/kuji/count')).status, 200);
  await app.q("UPDATE claims SET status = 'cancelled' WHERE id = ?", [mine.claimId]); assert.equal((await pulls(item)).length, 0, 'a cancelled pull isn\'t a pull');
});

test('SCREEN: the Kuji tab shows the pulls; results are saved from the table; extra prizes become claimable items with a stock limit', async () => {
  const { go, item } = await kujiItem(); const a = u(), b = u(); await pull(item, a); await pull(item, b);
  await app.q("UPDATE claims SET status = 'confirmed' WHERE item_id = ?", [item]);
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Kuji')); await sleep(300); await g.settle();
  const pick = g.q('#kujiPick'); await g.choose(pick, String(item)); await sleep(200); await g.settle();
  const rows = () => g.qa('tr[data-pull]'); assert.equal(rows().length, 2);
  const set = (tr, f, v) => { const i = tr.querySelector(`[data-f="${f}"]`); i.value = v; }; set(rows()[0], 'tier', 'B'); set(rows()[0], 'name', 'Acrylic stand'); rows()[1].querySelector('[data-f="last"]').checked = true;
  await g.click(g.q('[data-act="save-results"]')); await sleep(400); await g.settle();
  const p = await pulls(item); assert.deepEqual([p[0].tier, p[0].name, p[1].lastOne], ['B', 'Acrylic stand', true]);
  const ex = g.qa('tr[data-extra]')[0]; set(ex, 'tier', 'A'); set(ex, 'name', 'Big figure'); set(ex, 'qty', '3'); set(ex, 'price', '24');
  await g.click(g.q('[data-act="list-extras"]')); await sleep(600); await g.settle();
  const items = (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === go).items; const made = items.find((i) => /A: Big figure/.test(i.title));
  assert.ok(made, 'a new item'); assert.deepEqual([made.price, made.limit?.n, made.isKuji], [24, 3, false]);
  assert.equal((await pull(made.id, u('claimer'), 3)).ok ?? true, true, 'three can be claimed');
  const over = await app.api('POST', '/api/claims', { handle: u('c'), lines: [{ itemId: made.id, qty: 1 }] }); assert.equal(over.status, 409, 'a fourth is over the stock');
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});
