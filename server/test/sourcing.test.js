import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { startApp, seed, joinerSession } from './helpers.js';
import { gomPage, openPage } from './ui.helpers.js';

// SOURCING REQUESTS: a signed-in joiner asks for something (a link, a name and/or up to 3 photos); the GOM marks it found (note, link, price) or can't-source; they're emailed (if on) and see it on their page.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const png = (c = '#3a7bd5') => sharp({ create: { width: 640, height: 480, channels: 3, background: c } }).png().toBuffer();
const joiner = async (optIn = false) => { const h = `sr${++N}`, email = `${h}@x.com`, cookie = await joinerSession(app, email, h); if (optIn) await api('PUT', '/api/my/notifications', { enabled: true }, cookie); return { h, email, cookie }; };
const put = async (j, id, buf) => fetch(`${app.base}/api/my/sourcing/${id}/photos`, { method: 'PUT', headers: { cookie: j.cookie, 'X-Requested-With': 'sos', 'content-type': 'image/png' }, body: buf });
const mails = (email) => app.mailer.outbox.filter((m) => m.to === email && !/auth\/confirm/.test(m.text));
const uploadsCount = () => fs.readdirSync(app.cfg.uploadsDir).length;

test('SEND: a name, a link, or just photos is enough; nothing at all, a bad link, or signed out is refused', async () => {
  const j = await joiner();
  const ok = await api('POST', '/api/my/sourcing', { name: 'Skzoo plush', link: 'https://shop.example/p/1', note: 'pink if possible' }, j.cookie); assert.equal(ok.status, 201, ok.text);
  assert.equal((await api('POST', '/api/my/sourcing', { withPhotos: true }, j.cookie)).status, 201, 'photos only');
  assert.equal((await api('POST', '/api/my/sourcing', {}, j.cookie)).status, 400, 'nothing to go on');
  assert.equal((await api('POST', '/api/my/sourcing', { link: 'not a link' }, j.cookie)).status, 400);
  assert.equal((await api('POST', '/api/my/sourcing', { link: 'javascript:alert(1)' }, j.cookie)).status, 400);
  assert.equal((await api('POST', '/api/my/sourcing', { name: 'x' }, null)).status, 401);
  const list = (await api('GET', '/api/my/sourcing', undefined, j.cookie)).json.requests; assert.equal(list.length, 2); assert.equal(list.find((r) => r.name).status, 'open');
});

test('PHOTOS: up to 3, re-saved as real pictures; a fourth, a non-picture, someone else\'s request, and an answered request are refused; taking the request back removes the files', async () => {
  const j = await joiner(), other = await joiner();
  const id = (await api('POST', '/api/my/sourcing', { name: 'With photos', withPhotos: true }, j.cookie)).json.id;
  const before_ = uploadsCount();
  for (let i = 0; i < 3; i++) assert.equal((await put(j, id, await png(['#a33', '#3a3', '#33a'][i]))).status, 201);
  assert.equal((await put(j, id, await png())).status, 409, 'a fourth');
  assert.equal((await put(j, id, Buffer.from('not a picture'))).status, 400);
  assert.equal((await put(other, id, await png())).status, 404, 'not theirs');
  const r = (await api('GET', '/api/my/sourcing', undefined, j.cookie)).json.requests[0]; assert.equal(r.photos.length, 3); assert.match(r.photos[0].url, /^\/uploads\/[a-f0-9]{32}\.webp$/);
  assert.equal((await fetch(`${app.base}${r.photos[0].url}`)).status, 200);
  assert.equal(uploadsCount() - before_, 6, 'three pictures, each with a thumbnail');
  assert.equal((await api('GET', '/api/my/sourcing', undefined, other.cookie)).json.requests.length, 0, 'others never see it');
  assert.equal((await api('DELETE', `/api/my/sourcing/${id}`, undefined, other.cookie)).status, 404);
  assert.equal((await api('DELETE', `/api/my/sourcing/${id}`, undefined, j.cookie)).status, 200);
  assert.equal(uploadsCount(), before_, 'the files are gone'); assert.equal((await api('GET', '/api/my/sourcing', undefined, j.cookie)).json.requests.length, 0);
  const done = (await api('POST', '/api/my/sourcing', { name: 'Answered' }, j.cookie)).json.id; await api('POST', `/api/admin/sourcing/${done}/cannot`, {});
  assert.equal((await put(j, done, await png())).status, 409);
});

test('THE GOM ANSWERS: found (note, link, price) emails them if they have emails on; can\'t-source too; answered ones leave the waiting list; only the GOM can answer; once only', async () => {
  const on = await joiner(true), off = await joiner(false);
  const a = (await api('POST', '/api/my/sourcing', { name: 'Hyunjin plush' }, on.cookie)).json.id, b = (await api('POST', '/api/my/sourcing', { name: 'Rare thing' }, on.cookie)).json.id, c = (await api('POST', '/api/my/sourcing', { name: 'Quiet one' }, off.cookie)).json.id;
  assert.equal((await api('POST', `/api/admin/sourcing/${a}/found`, { note: 'x' }, on.cookie)).status, 403);
  assert.equal((await api('POST', `/api/admin/sourcing/${a}/found`, {})).status, 400, 'say something about what you found');
  assert.equal((await api('POST', `/api/admin/sourcing/${a}/found`, { url: 'nope' })).status, 400);
  const waiting = (await api('GET', '/api/admin/sourcing')).json.requests; assert.ok(waiting.some((r) => r.id === a && r.handle === on.h));
  assert.equal((await api('POST', `/api/admin/sourcing/${a}/found`, { note: 'UK seller, a week', url: 'https://seller.example/x', price: 12.5 })).status, 200); await app.notifier.idle();
  assert.equal((await api('POST', `/api/admin/sourcing/${a}/found`, { note: 'again' })).status, 404, 'already answered');
  assert.equal((await api('POST', `/api/admin/sourcing/${b}/cannot`, { note: 'Sold out' })).status, 200);
  assert.equal((await api('POST', `/api/admin/sourcing/${c}/cannot`, {})).status, 200); await app.notifier.idle();
  const m = mails(on.email); assert.equal(m.length, 2); assert.match(m[0].text, /Hyunjin plush[\s\S]*£12\.50[\s\S]*seller\.example[\s\S]*UK seller, a week/); assert.match(m[1].text, /couldn't source[\s\S]*Rare thing[\s\S]*Sold out/);
  assert.equal(mails(off.email).length, 0, 'emails are off for them');
  const mine = (await api('GET', '/api/my/sourcing', undefined, on.cookie)).json.requests; const fa = mine.find((r) => r.id === a);
  assert.deepEqual([fa.status, fa.resultPrice, fa.resultUrl, fa.resultNote], ['found', 12.5, 'https://seller.example/x', 'UK seller, a week']);
  assert.ok(!(await api('GET', '/api/admin/sourcing')).json.requests.some((r) => [a, b, c].includes(r.id)));
  assert.equal((await api('GET', '/api/admin/sourcing?status=decided')).json.requests.filter((r) => [a, b, c].includes(r.id)).length, 3);
  assert.ok((await api('GET', '/api/admin/sourcing/count')).json.open >= 0);
});

test('LIMITS: 20 waiting at a time per person', async () => {
  const j = await joiner(); for (let i = 0; i < 20; i++) assert.equal((await api('POST', '/api/my/sourcing', { name: `n${i}` }, j.cookie)).status, 201);
  assert.equal((await api('POST', '/api/my/sourcing', { name: 'one too many' }, j.cookie)).status, 409);
});

test('SCREENS: the joiner sends a request with a photo and sees it; the GOM sees it with the photo and marks it found; the joiner then sees the result', async () => {
  const j = await joiner();
  const p = await openPage(app, '/my.html', { cookies: [j.cookie] }); p.window.location.hash = '#/sourcing'; await sleep(250); await p.settle();
  const f = p.q('form[data-sr-form]'); assert.ok(f, 'the form is there');
  assert.match(p.text(p.q('[data-sr-empty]')), /Nothing yet/);
  await p.submit(f); assert.match(p.text(p.q('[data-sr-msg]')), /Add a link, a name, or a photo/);
  f.elements.name.value = 'Lee Know acrylic stand'; f.elements.note.value = 'two please';
  Object.defineProperty(f.elements.photos, 'files', { value: [new p.window.File([await png()], 'a.png', { type: 'image/png' })] });          // the file picker
  await p.submit(f); await sleep(700); await p.settle();
  const mine = (await api('GET', '/api/my/sourcing', undefined, j.cookie)).json.requests; assert.equal(mine.length, 1, 'sent'); assert.equal(mine[0].photos.length, 1, 'with its photo');
  assert.match(p.text(p.q(`[data-sr-row="${mine[0].id}"]`)), /Lee Know acrylic stand[\s\S]*two please/); assert.ok(p.q(`[data-sr-row="${mine[0].id}"] img`));
  const id = mine[0].id;
  p.close();
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Sourcing')); await sleep(300); await g.settle();
  const card = () => g.q(`[data-sr="${id}"]`); assert.match(g.text(card()), /Lee Know acrylic stand[\s\S]*two please/); assert.ok(card().querySelector('img'), 'the photo is shown');
  await g.click(card().querySelector('[data-act="found"]')); await sleep(80);
  const ff = card().querySelector('form[data-form="found"]'); ff.elements.note.value = 'Found one'; ff.elements.price.value = '9.5'; await g.submit(ff); await sleep(400); await g.settle();
  assert.equal(g.q(`[data-sr="${id}"]`), null, 'gone from Waiting'); g.close();
  const p2 = await openPage(app, '/my.html', { cookies: [j.cookie] }); p2.window.location.hash = '#/sourcing'; await sleep(250); await p2.settle();
  assert.match(p2.text(p2.q(`[data-sr-row="${id}"] [data-sr-result]`)), /Found it\.\s*£9\.50[\s\S]*Found one/); assert.deepEqual(p2.errors, []); p2.close();
});

test('FOUND → NEW ITEM: pick any group order (a closed one too) or make a new "Sourcing requests" order on the spot; the item is added first; optionally claimed for the requester', async () => {
  const j = await joiner(); const mk = async (name) => (await api('POST', '/api/my/sourcing', { name }, j.cookie)).json.id;
  const closed = (await api('POST', '/api/admin/orders', { groupId: w.group, title: `Closed GO ${++N}`, proxy: 'Sam' })).json.id; await api('PATCH', `/api/admin/orders/${closed}`, { status: 'closed' });
  const a = await mk('Han keyring'), b = await mk('Felix lightstick');
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Sourcing')); await sleep(300); await g.settle();
  const card = (id) => g.q(`[data-sr="${id}"]`);
  // 1) an existing order that is closed is offered
  await g.click(card(a).querySelector('[data-act="found"]')); await sleep(80);
  let ff = card(a).querySelector('form[data-form="found"]'); assert.ok([...ff.elements.orderId.options].some((o) => o.value === String(closed) && /closed/.test(o.textContent)), 'a closed order can be chosen');
  assert.ok([...ff.elements.orderId.options].some((o) => o.value === 'new'), 'and a new one');
  await g.choose(ff.elements.orderId, String(closed)); ff.elements.price.value = '8'; ff.elements.note.value = 'ok'; await g.submit(ff); await sleep(500); await g.settle();
  const items = async (go) => (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.id === go).items;
  assert.ok((await items(closed)).some((i) => i.title === 'Han keyring' && i.price === 8), 'added to the closed order');
  // 2) a brand new order + claimed for the requester
  await g.click(card(b).querySelector('[data-act="found"]')); await sleep(80);
  ff = card(b).querySelector('form[data-form="found"]'); await g.choose(ff.elements.orderId, 'new');
  assert.equal(ff.querySelector('[data-new-order]').hidden, false); assert.equal(ff.elements.newOrderTitle.value, 'Sourcing requests');
  ff.elements.newOrderTitle.value = `Sourcing requests ${N}`; ff.elements.price.value = '15'; ff.elements.note.value = 'found'; ff.elements.claimIt.checked = true; await g.submit(ff); await sleep(700); await g.settle();
  const made = (await api('GET', '/api/admin/orders')).json.orders.find((o) => o.title === `Sourcing requests ${N}`); assert.ok(made, 'a new group order'); assert.equal(made.groupId, w.group);
  const it = made.items.find((i) => i.title === 'Felix lightstick'); assert.ok(it);
  const cl = await app.q("SELECT c.status FROM claims c JOIN joiners jj ON jj.id = c.joiner_id WHERE c.item_id = ? AND jj.instagram_handle = ?", [it.id, j.h]); assert.deepEqual(cl.map((x) => x.status), ['requested'], 'claimed for them, waiting for the GOM\'s OK');
  assert.ok(!(await api('GET', '/api/admin/sourcing')).json.requests.some((r) => r.id === a || r.id === b), 'both left the waiting list');
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});
