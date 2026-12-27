import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, seed, joinerSession, claimAndSecure } from './helpers.js';
import { gomPage, press } from './ui.helpers.js';

// FINANCE: what's held for proxies / owed to them / outstanding / margin; money out (proxy amounts, fees, expenses, postage); the bank check.
let app, admin, w, N = 0;
before(async () => { app = await startApp(); admin = await app.adminLogin(); w = await seed(app, admin); });
after(async () => { await app.stop(); });
const api = (m, p, b, c = admin) => app.api(m, p, b, c);
const u = (x = 'fn') => `${x}${++N}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sum = async () => (await api('GET', '/api/admin/finance/summary')).json;
const delta = (a, b) => Object.fromEntries(['heldForProxies', 'owedToProxies', 'outstanding', 'margin', 'joinerCredit'].map((k) => [k, Math.round((b.summary[k] - a.summary[k]) * 100) / 100]));
const payIn = async (cookie, handle, amount) => { const p = await api('POST', `/api/my/payments?handle=${handle}`, { method: 'PayPal', amount, reference: u('TXN') }, cookie); assert.equal(p.status, 201, p.text); const v = await api('POST', `/api/admin/payments/${p.json.id}/verify`); assert.equal(v.status, 200, v.text); return p.json.id; };

test('THE MONEY PICTURE: held for proxies, owed to proxies, outstanding and margin move as people pay and as the proxy is paid; the proxy is owed the COST price', async () => {
  const before0 = await sum();
  await api('PUT', '/api/admin/markup', { pct: 10, enabled: true });
  try {
    const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Fin GO '), proxy: 'FinProxy' })).json.id;
    const it = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('Thing '), price: 10 })).json.id;
    const h = u('fj'), cookie = await joinerSession(app, `${h}@x.com`, h);
    await claimAndSecure(app, admin, h, it);                                                       // charged £11 (cost £10 + 10%)
    let d = delta(before0, await sum()); assert.deepEqual([d.owedToProxies, d.heldForProxies, d.outstanding, d.margin], [10, 0, 11, 0], 'owed at cost price; nothing paid yet');
    await payIn(cookie, h, 11);
    d = delta(before0, await sum()); assert.deepEqual([d.owedToProxies, d.heldForProxies, d.outstanding, d.margin], [10, 10, 0, 1], 'paid: £10 is held for the proxy, £1 is margin');
    const cand = (await api('GET', '/api/admin/proxy/candidates')).json.candidates.find((c) => c.itemId === it); assert.equal(cand.cost, 10, 'the suggested amount is the cost price');
    const lp = await api('POST', '/api/admin/proxy/payments', { proxy: 'FinProxy', keys: [`item:${it}`], paid: false, amount: 9.5 }); assert.equal(lp.status, 201, lp.text);
    d = delta(before0, await sum()); assert.equal(d.owedToProxies, 10, 'logged but not paid: still owed');
    assert.equal((await api('PATCH', `/api/admin/proxy/payments/${lp.json.id}`, { paid: true })).status, 200);
    d = delta(before0, await sum()); assert.deepEqual([d.owedToProxies, d.heldForProxies, d.margin], [0, 0, 1], 'proxy paid: nothing owed or held; the margin stays yours');
    const pays = (await api('GET', '/api/admin/proxy/payments')).json.payments.find((p) => p.id === lp.json.id); assert.equal(pays.amount, 9.5);
    assert.equal((await api('PATCH', `/api/admin/proxy/payments/${lp.json.id}`, { amount: 9.75 })).status, 200); assert.equal((await api('GET', '/api/admin/proxy/payments')).json.payments.find((p) => p.id === lp.json.id).amount, 9.75);
    assert.equal((await api('PATCH', `/api/admin/proxy/payments/${lp.json.id}`, { amount: -1 })).status, 400);
  } finally { await api('PUT', '/api/admin/markup', { enabled: false }); }
});

test('BANK CHECK: opening balance + payments in − fees − proxy payments − expenses − postage = what it should be; the difference against your actual balance; refused for non-GOMs', async () => {
  const h = u('bk'), cookie = await joinerSession(app, `${h}@x.com`, h);
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Bank GO '), proxy: 'FinProxy' })).json.id;
  const it = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('B '), price: 20 })).json.id; await claimAndSecure(app, admin, h, it);
  assert.equal((await api('PUT', '/api/admin/finance/bank', { opening: 100 }, cookie)).status, 403);
  assert.equal((await api('PUT', '/api/admin/finance/bank', { opening: 100, openingDate: '2020-01-01', actual: null })).status, 200);
  const e0 = (await sum()).check.expected;
  const pid = await payIn(cookie, h, 20);
  assert.equal((await sum()).check.expected, Math.round((e0 + 20) * 100) / 100, 'a payment received adds');
  assert.equal((await api('PUT', `/api/admin/finance/payments/${pid}/fee`, { fee: 0.8 })).status, 200); assert.equal((await sum()).check.expected, Math.round((e0 + 19.2) * 100) / 100, 'a fee comes off');
  assert.equal((await api('PUT', `/api/admin/finance/payments/${pid}/fee`, { fee: 99 })).status, 400, 'a fee can\'t exceed the payment');
  const ex = await api('POST', '/api/admin/finance/expenses', { spentOn: new Date().toISOString().slice(0, 10), category: 'packaging', description: 'Mailers', amount: 5 }); assert.equal(ex.status, 201, ex.text);
  assert.equal((await sum()).check.expected, Math.round((e0 + 14.2) * 100) / 100, 'an expense comes off');
  const lp = await api('POST', '/api/admin/proxy/payments', { proxy: 'FinProxy', keys: [`item:${it}`], paid: true, amount: 12 }); assert.equal(lp.status, 201);
  assert.equal((await sum()).check.expected, Math.round((e0 + 2.2) * 100) / 100, 'a paid proxy payment comes off');
  const nopay = await api('POST', '/api/admin/proxy/payments', { proxy: 'FinProxy', keys: [`item:${(await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('C '), price: 3 })).json.id}`], paid: true });
  assert.equal(nopay.status, 409, 'no confirmed claims on it — nothing to log');
  // a shipped parcel's postage
  await app.q("INSERT INTO parcels (joiner_id, method, status, shipped_date, doms_total) SELECT id, 'Royal Mail', 'shipped', CURDATE(), 4 FROM joiners WHERE instagram_handle = ?", [h]);
  const parcel = (await api('GET', '/api/admin/finance/parcels')).json.parcels.find((p) => p.handle === h); assert.deepEqual([parcel.charged, parcel.cost], [4, null]);
  assert.equal((await api('PUT', `/api/admin/finance/parcels/${parcel.id}/postage`, { cost: 3.2 })).status, 200); assert.equal((await sum()).check.expected, Math.round((e0 + 2.2 - 3.2) * 100) / 100, 'postage comes off');
  assert.equal((await api('PUT', '/api/admin/finance/parcels/999999/postage', { cost: 1 })).status, 404);
  const exp = (await sum()).check.expected;
  await api('PUT', '/api/admin/finance/bank', { actual: exp - 2.5, actualDate: '2027-01-02' }); const c = (await sum()).check; assert.equal(c.difference, -2.5);
  await api('PUT', '/api/admin/finance/bank', { actual: exp }); assert.equal((await sum()).check.difference, 0);
});

test('EXPENSES: add, edit, delete; bad input refused', async () => {
  const mk = (b = {}) => api('POST', '/api/admin/finance/expenses', { spentOn: '2027-01-05', category: 'supplies', description: 'Tape', amount: 2.5, ...b });
  const id = (await mk()).json.id; assert.ok(id);
  for (const bad of [{ amount: 0 }, { amount: -2 }, { description: '' }, { spentOn: 'yesterday' }, { category: 'holiday' }]) assert.equal((await mk(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await api('PUT', `/api/admin/finance/expenses/${id}`, { spentOn: '2027-01-06', category: 'other', description: 'Tape and glue', amount: 4 })).status, 200);
  const list = (await api('GET', '/api/admin/finance/expenses')).json.expenses.find((x) => x.id === id); assert.deepEqual([list.description, list.amount, list.spentOn, list.category], ['Tape and glue', 4, '2027-01-06', 'other']);
  assert.equal((await api('DELETE', `/api/admin/finance/expenses/${id}`)).status, 200); assert.equal((await api('DELETE', `/api/admin/finance/expenses/${id}`)).status, 404);
});

test('SCREEN: the Finance tab shows the tiles and the bank check, adds an expense, saves a fee, and the Proxy tab takes an amount', async () => {
  const h = u('sc'), cookie = await joinerSession(app, `${h}@x.com`, h);
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Scr GO '), proxy: 'FinProxy' })).json.id;
  const it = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('S '), price: 6 })).json.id; await claimAndSecure(app, admin, h, it); const pid = await payIn(cookie, h, 6);
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Finance')); await sleep(500); await g.settle();
  for (const t of ['held', 'owed', 'outstanding', 'credit', 'margin']) assert.ok(g.q(`[data-tile="${t}"]`), `tile ${t}`);
  assert.match(g.text(g.q('[data-tile="owed"]')), /£\d/); assert.ok(g.q('[data-nocheck]') || g.q('[data-check]'));
  g.q('#bkOpen').value = '50'; g.q('#bkOpenDate').value = '2020-01-01'; g.q('#bkActual').value = '40'; await g.click(g.q('[data-act="save-bank"]')); await sleep(500); await g.settle();
  assert.ok(g.q('[data-expected]'), 'the check appears'); assert.ok(g.q('[data-difference]'));
  g.q('#exDesc').value = 'Sleeves'; g.q('#exAmt').value = '7.5'; await g.click(g.q('[data-act="save-expense"]')); await sleep(500); await g.settle();
  assert.match(g.text(g.q('[data-exp]')), /Sleeves/); const ex = (await api('GET', '/api/admin/finance/expenses')).json.expenses.find((x) => x.description === 'Sleeves'); assert.equal(ex.amount, 7.5);
  await g.click(g.q(`[data-exp="${ex.id}"] [data-act="delete-expense"]`)); await press(g, 'Delete it'); await sleep(300); await g.settle(); assert.equal(g.q(`[data-exp="${ex.id}"]`), null, 'deleted');
  const fee = g.q(`[data-fee-row="${pid}"] input`); fee.value = '0.3'; await g.change?.(fee); fee.dispatchEvent(new g.window.Event('change', { bubbles: true })); await sleep(500); await g.settle();
  assert.equal((await api('GET', '/api/admin/finance/payments')).json.payments.find((p) => p.id === pid).fee, 0.3);
  await g.click(g.byText('#tabs button', 'Proxy')); await sleep(500); await g.settle(); assert.ok(g.q('#pxAmount'), 'amount box on the log form');
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

const csv = async (kind, q = '', cookie = admin) => app.api('GET', `/api/admin/finance/export/${kind}${q}`, undefined, cookie);

test('DOWNLOADS: every file is a CSV with its headings; dates filter; a cell that looks like a formula is kept as text; GOM only; bad requests refused', async () => {
  const h = u('dl'), cookie = await joinerSession(app, `${h}@x.com`, h);
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('DL GO '), proxy: 'FinProxy' })).json.id;
  const it = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('D '), price: 10 })).json.id;
  await api('PUT', '/api/admin/markup', { pct: 10, enabled: true });
  try { await claimAndSecure(app, admin, h, it); } finally { await api('PUT', '/api/admin/markup', { enabled: false }); }
  const pid = await payIn(cookie, h, 11); await api('PUT', `/api/admin/finance/payments/${pid}/fee`, { fee: 0.4 });
  await api('POST', '/api/admin/finance/expenses', { spentOn: '2027-02-03', category: 'other', description: '=HYPERLINK("x")', amount: 3, reference: 'a,b' });
  for (const k of ['summary', 'payments-received', 'proxy-payments', 'sales-and-markup', 'credit-and-tips', 'expenses', 'postage']) {
    const r = await csv(k); assert.equal(r.status, 200, `${k}: ${r.text}`); assert.match(r.headers.get('content-type'), /text\/csv/); assert.match(r.headers.get('content-disposition'), /attachment/);
  }
  const rec = (await csv('payments-received')).text; assert.match(rec, new RegExp(`${h},PayPal,[^,]*,11\\.00,0\\.40,10\\.60`));
  const sales = (await csv('sales-and-markup')).text; assert.match(sales, new RegExp(`${h},[^\\n]*,11\\.00,10\\.00,1\\.00,10,`), 'charged 11.00, cost 10.00, markup 1.00 at 10%');
  const ex = (await csv('expenses', '?from=2027-02-01&to=2027-02-28')).text; assert.match(ex, /"'=HYPERLINK\(""x""\)"/, 'formula neutralised and quoted'); assert.match(ex, /"a,b"/);
  assert.ok(!(await csv('expenses', '?from=2030-01-01&to=2030-12-31')).text.includes('HYPERLINK'), 'outside the dates');
  assert.ok(!(await csv('payments-received', '?from=2020-01-01&to=2020-12-31')).text.includes(h), 'a payment outside the dates is left out');
  const sm = (await csv('summary', '?from=2020-01-01&to=2999-12-31')).text; assert.match(sm, /Payments received,\d/); assert.match(sm, /Cash in minus cash out/);
  assert.equal((await csv('summary', '', cookie)).status, 403); assert.equal((await csv('nonsense')).status, 404); assert.equal((await csv('expenses', '?from=2027-05-01&to=2027-01-01')).status, 400); assert.equal((await csv('expenses', '?from=garbage')).status, 400);
});

test('NOTICE: off unless the GOM turns it on AND markup is on; exempt people are not shown it; the text can be changed; the reminder badge', async () => {
  const notice = async (cookie = null) => (await app.api('GET', '/api/orders', undefined, cookie)).json.notice;
  await api('PUT', '/api/admin/markup', { pct: 5, enabled: true });
  try {
    assert.equal(await notice(), null, 'markup on, notice not switched on: nothing shown');
    assert.equal((await api('PUT', '/api/admin/markup', { noticeOn: true })).status, 200); assert.match(await notice(), /service charge/);
    assert.equal((await api('PUT', '/api/admin/markup', { noticeText: '   ' })).status, 400);
    await api('PUT', '/api/admin/markup', { noticeText: 'Prices include 5% to cover costs.' }); assert.equal(await notice(), 'Prices include 5% to cover costs.');
    const h = u('nt'), cookie = await joinerSession(app, `${h}@x.com`, h); await api('PUT', '/api/admin/markup/exempt', { handle: h, exempt: true }); assert.equal(await notice(cookie), null, 'exempt people pay no markup, so see no notice');
    await api('PUT', '/api/admin/markup', { enabled: false }); assert.equal(await notice(), null, 'markup off: no notice even though it is ticked');
  } finally { await api('PUT', '/api/admin/markup', { enabled: false, noticeOn: false }); }
  // the reminder: nothing until a bank check is set up; due when it has been over a month
  await api('PUT', '/api/admin/finance/bank', { opening: null, openingDate: null, actual: null, actualDate: null }); assert.equal((await api('GET', '/api/admin/finance/count')).json.due, 0);
  await api('PUT', '/api/admin/finance/bank', { opening: 10, openingDate: '2020-01-01', actualDate: new Date().toISOString().slice(0, 10) }); assert.equal((await api('GET', '/api/admin/finance/count')).json.due, 0, 'checked today');
  await api('PUT', '/api/admin/finance/bank', { actualDate: '2020-02-01' }); assert.equal((await api('GET', '/api/admin/finance/count')).json.due, 1, 'over a month ago');
  assert.equal((await api('GET', '/api/admin/finance/count', undefined, null)).status, 401);
});

test('SCREEN: the downloads follow the dates you pick; markup and the notice are set from the Finance tab; the shop shows the notice (and the marked-up price) only when switched on', async () => {
  const { openPage } = await import('./ui.helpers.js');
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('Notice GO '), proxy: 'FinProxy' })).json.id; await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('Mug '), price: 10 });
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Finance')); await sleep(500); await g.settle();
  const a = () => g.q('[data-dl="expenses"]').getAttribute('href'); assert.equal(a(), '/api/admin/finance/export/expenses');
  await g.click(g.q('[data-act="range"][data-r="this"]')); assert.match(a(), /\?from=\d{4}-04-06&to=\d{4}-04-05/); await g.click(g.q('[data-act="range"][data-r="all"]')); assert.equal(a(), '/api/admin/finance/export/expenses');
  g.q('#dlFrom').value = '2027-01-01'; g.q('#dlTo').value = '2027-03-31'; g.q('#dlTo').dispatchEvent(new g.window.Event('change', { bubbles: true })); assert.equal(a(), '/api/admin/finance/export/expenses?from=2027-01-01&to=2027-03-31');
  g.q('#mkPct').value = '10'; g.q('#mkOn').checked = true; g.q('#mkNoticeOn').checked = true; g.q('#mkNotice').value = 'Prices include a 10% service charge.'; await g.click(g.q('[data-act="save-markup"]')); await sleep(500); await g.settle();
  try {
    const p = await openPage(app, '/'); await sleep(500); await p.settle(); p.window.location.hash = `#/order/${go}`; await sleep(300); await p.settle();
    assert.match(p.text(p.q('[data-price-notice]')), /10% service charge/); assert.match(p.text(p.q('#view') || p.window.document.body), /£11\.00/); p.close();
    g.q('#mkNoticeOn').checked = false; await g.click(g.q('[data-act="save-markup"]')); await sleep(500); await g.settle();
    const p2 = await openPage(app, '/'); await sleep(500); await p2.settle(); p2.window.location.hash = `#/order/${go}`; await sleep(300); await p2.settle(); assert.equal(p2.q('[data-price-notice]'), null, 'switched off: nothing shown'); assert.match(p2.text(p2.window.document.body), /£11\.00/, 'the price still includes the markup'); p2.close();
  } finally { await api('PUT', '/api/admin/markup', { enabled: false, noticeOn: false }); }
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('REFUNDS: paying credit back takes it off their balance and counts as money out; more than they have unspent is refused; undoing puts it back; they appear in the downloads', async () => {
  const h = u('rf'), cookie = await joinerSession(app, `${h}@x.com`, h);
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('RF GO '), proxy: 'FinProxy' })).json.id; await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('R '), price: 5 });
  await api('POST', '/api/admin/credit/add', { handle: h, amount: 20, reason: 'test credit' }).catch(() => null);
  const bal = async () => (await app.q('SELECT COALESCE(SUM(balance_effect), 0) AS b FROM credit_ledger l JOIN joiners j ON j.id = l.joiner_id WHERE j.instagram_handle = ?', [h]))[0].b;
  if (Number(await bal()) === 0) await app.q("INSERT INTO credit_ledger (joiner_id, kind, amount, balance_effect, reason, source) SELECT id, 'credit', 20, 20, 'test', 'test' FROM joiners WHERE instagram_handle = ?", [h]);
  assert.equal(Number(await bal()), 20);
  await api('PUT', '/api/admin/finance/bank', { opening: 100, openingDate: '2020-01-01' }); const e0 = (await sum()).check.expected;
  const mk = (b = {}) => api('POST', '/api/admin/finance/refunds', { handle: h, amount: 8, refundedOn: new Date().toISOString().slice(0, 10), method: 'PayPal', ...b });
  assert.equal((await mk({ amount: 21 })).status, 409, 'more than they have'); assert.equal((await mk({ handle: 'nobody_zz_9' })).status, 404); assert.equal((await mk({ amount: 0 })).status, 400); assert.equal((await mk({ refundedOn: 'x' })).status, 400);
  assert.equal((await api('POST', '/api/admin/finance/refunds', { handle: h, amount: 1, refundedOn: '2027-01-01' }, cookie)).status, 403);
  const r = await mk(); assert.equal(r.status, 201, r.text);
  assert.equal(Number(await bal()), 12, 'credit comes off'); assert.equal((await sum()).check.expected, Math.round((e0 - 8) * 100) / 100, 'and counts as money out');
  assert.match((await csv('refunds')).text, new RegExp(`${h},8\\.00,PayPal`)); assert.match((await csv('summary')).text, /Credit paid back to joiners \(refunds\),[\d.]+/);
  assert.equal((await api('DELETE', `/api/admin/finance/refunds/${r.json.id}`)).status, 200); assert.equal(Number(await bal()), 20, 'undone: the credit is back'); assert.equal((await sum()).check.expected, e0); assert.equal((await api('DELETE', `/api/admin/finance/refunds/${r.json.id}`)).status, 404);
});

test('SCREEN: the Refunds section records and undoes a refund; the fees-as-well tick saves', async () => {
  const h = u('rs'); await joinerSession(app, `${h}@x.com`, h); await app.q("INSERT INTO credit_ledger (joiner_id, kind, amount, balance_effect, reason, source) SELECT id, 'credit', 9, 9, 'test', 'test' FROM joiners WHERE instagram_handle = ?", [h]);
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Finance')); await sleep(500); await g.settle();
  g.q('#rfHandle').value = h; g.q('#rfAmt').value = '15'; await g.click(g.q('[data-act="save-refund"]')); await sleep(400); assert.match(g.text(g.q('[data-rmsg]')), /only have £9\.00/);
  g.q('#rfAmt').value = '4'; await g.click(g.q('[data-act="save-refund"]')); await sleep(500); await g.settle(); assert.match(g.text(g.q('[data-refund]')), new RegExp(`@${h}`));
  await g.click(g.q('[data-refund] [data-act="undo-refund"]')); await press(g, 'Undo it'); await sleep(400); await g.settle(); assert.ok(!(g.q('[data-no-refunds]') === null && g.qa('[data-refund]').some((r) => g.text(r).includes(`@${h}`))), 'the refund is gone');
  g.q('#mkPct').value = '5'; g.q('#mkFees').checked = true; g.q('#mkOn').checked = false; await g.click(g.q('[data-act="save-markup"]')); await sleep(500); await g.settle(); assert.equal((await api('GET', '/api/admin/markup')).json.fees, true);
  await api('PUT', '/api/admin/markup', { fees: false });
  assert.deepEqual([g.errors, g.native], [[], 0]); g.close();
});

test('FEES ON PROXY PAYMENTS: a fee on a payment to a proxy counts as money out once it is paid, shows in the bank check and the download, can be set on screen; refused for non-GOMs or too many pennies', async () => {
  const h = u('pf'), cookie = await joinerSession(app, `${h}@x.com`, h);
  const go = (await api('POST', '/api/admin/orders', { groupId: w.group, title: u('PF GO '), proxy: 'FinProxy' })).json.id;
  const it = (await api('POST', `/api/admin/orders/${go}/items`, { type: 'normal', title: u('PF '), price: 8 })).json.id; await claimAndSecure(app, admin, h, it);
  assert.equal((await api('PUT', '/api/admin/finance/bank', { opening: 100, openingDate: '2020-01-01', actual: null })).status, 200);
  const lp = await api('POST', '/api/admin/proxy/payments', { proxy: 'FinProxy', keys: [`item:${it}`], paid: false, amount: 8 }); assert.equal(lp.status, 201, lp.text);
  const sum = async () => (await api('GET', '/api/admin/finance/summary')).json;
  assert.equal((await api('PUT', `/api/admin/finance/proxy-payments/${lp.json.id}/fee`, { fee: 0.5 }, cookie)).status, 403);
  assert.equal((await api('PUT', `/api/admin/finance/proxy-payments/${lp.json.id}/fee`, { fee: -1 })).status, 400);
  assert.equal((await api('PUT', '/api/admin/finance/proxy-payments/99999999/fee', { fee: 1 })).status, 404);
  const before = (await sum()).check.expected;
  assert.equal((await api('PUT', `/api/admin/finance/proxy-payments/${lp.json.id}/fee`, { fee: 0.5 })).status, 200);
  assert.equal((await sum()).check.expected, before, 'not counted while the payment is not paid');
  assert.equal((await api('PATCH', `/api/admin/proxy/payments/${lp.json.id}`, { paid: true })).status, 200);
  const after = await sum(); assert.equal(after.check.expected, Math.round((before - 8 - 0.5) * 100) / 100, 'amount and fee both come off'); assert.equal(after.check.proxyFees >= 0.5, true);
  const row = (await api('GET', '/api/admin/finance/proxy-payments')).json.payments.find((p) => p.id === lp.json.id); assert.deepEqual([row.fee, row.amount, row.paid], [0.5, 8, true]);
  const csv = (await app.api('GET', '/api/admin/finance/export/proxy-payments', undefined, admin)); assert.match(csv.text, /Fee \(GBP\)/); assert.match(csv.text, /,8\.00,0\.50/);
  const g = await gomPage(app, admin); await sleep(100); await g.settle(); await g.click(g.byText('#tabs button', 'Finance')); await sleep(400); await g.settle();
  const d = g.q('details[data-sec="fees"]') || g.q('[data-pxfee-row]')?.closest('details'); if (d) d.open = true;
  const inp = g.q(`[data-pxfee-row="${lp.json.id}"] input`); assert.ok(inp, 'the fee box is on screen'); inp.value = '0.75'; inp.dispatchEvent(new g.window.Event('change', { bubbles: true })); await sleep(500); await g.settle();
  assert.equal((await api('GET', '/api/admin/finance/proxy-payments')).json.payments.find((p) => p.id === lp.json.id).fee, 0.75); g.close();
});
