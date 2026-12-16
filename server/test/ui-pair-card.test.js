import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed } from './helpers.js';
import { openPage } from './ui.helpers.js';

// A SET FOR EVERY MEMBER, as joiners see it: ONE item card with a section per member, and no "claim the whole set" button (that is usually its own listing).
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b) => app.api(m, p, b, admin);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const go = async (p, hash) => { p.window.location.hash = hash; await sleep(30); await p.settle(); };
const order = async () => (await api('POST', '/api/admin/orders', { groupId: w.group, title: `Pair card ${++N}` })).json.id;
const parts = [{ name: 'Pouch', price: 15 }, { name: 'PC', price: 12.5 }];

test('ONE CARD: the members of a set-for-every-member are sections of one item, each with its own parts; no whole-set button; an ordinary set still has it', async () => {
  const o = await order();
  const r = await api('POST', `/api/admin/orders/${o}/paired-sets`, { title: 'Skzoo Laptop Pouch', members: ['Lee Know', 'Changbin', 'Han'], parts });
  assert.equal(r.status, 201);
  const plain = (await api('POST', `/api/admin/orders/${o}/items`, { type: 'set', title: 'Plain set', price: 5, members: ['A', 'B'] })).json.id;
  const items = (await api('GET', `/api/admin/orders`)).json.orders.find((x) => x.id === o).items;
  assert.deepEqual(items.filter((i) => r.json.ids.includes(i.id)).map((i) => i.pairGroup), ['Skzoo Laptop Pouch', 'Skzoo Laptop Pouch', 'Skzoo Laptop Pouch']);
  assert.equal(items.find((i) => i.id === plain).pairGroup, null);
  const p = await openPage(app, '/'); await go(p, `#/order/${o}`);
  const cards = [...p.qa('[data-pair-card]')]; assert.equal(cards.length, 1, 'one card for the three members');
  assert.equal(p.qa('[data-pair-member]').length, 3, 'a section for each member');
  const t = p.text(cards[0]);
  assert.match(t, /Skzoo Laptop Pouch/); assert.doesNotMatch(t, /27\.50|per member|whole set/i, 'no joined price'); assert.match(t, /Pouch £15\.00[\s\S]*PC £12\.50/, 'each part shows its own price');
  assert.match(t, /Lee Know[\s\S]*Pouch[\s\S]*PC[\s\S]*Changbin[\s\S]*Pouch[\s\S]*PC[\s\S]*Han/);
  assert.doesNotMatch(t, /Lee Know — Skzoo/, 'the member is a heading, not a separate item title');
  const whole = p.qa('button[data-act="whole"]'); assert.deepEqual([...whole].map((b) => b.dataset.item), [String(plain)], 'only the ordinary set keeps "claim the whole set"');
  const solo = (await api('POST', `/api/admin/orders/${o}/paired-sets`, { title: 'Solo pouch', members: ['Felix'], parts })).json.ids[0];
  p.close(); const p2 = await openPage(app, '/'); await go(p2, `#/order/${o}`);
  assert.equal(p2.q(`button[data-act="whole"][data-item="${solo}"]`), null, 'a lone member has no whole-set button either');
  p2.close(); const p3 = await openPage(app, '/'); await go(p3, `#/order/${o}`);
  // a part can still be claimed from its member's section
  const lee = r.json.ids[0];
  await p3.click(p3.q(`[data-act="inc"][data-item="${lee}"][data-member="Pouch"]`));
  assert.match(p3.text(p3.q(`[data-pair-member="${lee}"]`)), /Selected:\s*Pouch/);
  assert.deepEqual(p3.errors, []); p3.close();
});
