// Finance tab: the money picture (what's held for proxies, owed, outstanding, your margin), the bank check, then — folded away — markup, payment fees, postage costs and expenses.
(function () {
  const { esc, api, errText, $, $$ } = GOM;
  const gbp = (n) => GOM.money(n);
  const today = () => new Date().toISOString().slice(0, 10);
  const taxYear = (back = 0) => { const n = new Date(), y = (n.getMonth() > 3 || (n.getMonth() === 3 && n.getDate() >= 6) ? n.getFullYear() : n.getFullYear() - 1) - back; return { from: `${y}-04-06`, to: `${y + 1}-04-05` }; };
  const FILES = [['summary', 'One-page summary', 'totals for the period'], ['payments-received', 'Payments received', 'every confirmed payment, with fees'], ['proxy-payments', 'Paid to proxies', 'with amounts'], ['sales-and-markup', 'Claims and markup', 'charged, cost price and markup per claim'], ['credit-and-tips', 'Credit and tips', 'credit added, applied, tips'], ['expenses', 'Expenses', ''], ['refunds', 'Refunds', 'credit paid back to joiners'], ['postage', 'Postage', 'charged against what it cost']];
  const CATS = { packaging: 'Packaging', postage: 'Postage', supplies: 'Supplies', fees: 'Fees', other: 'Other' };
  let range = { from: '', to: '' }, root = null, mk = null, fin = null, pays = [], pxPays = [], parcels = [], expenses = [], refunds = [], editExp = null;

  async function render(el) {
    root = el || root;
    const [m, f, p, pc, ex, rf, pp] = await Promise.all([api('GET', '/api/admin/markup'), api('GET', '/api/admin/finance/summary'), api('GET', '/api/admin/finance/payments'), api('GET', '/api/admin/finance/parcels'), api('GET', '/api/admin/finance/expenses'), api('GET', '/api/admin/finance/refunds'), api('GET', '/api/admin/finance/proxy-payments')]);
    mk = m.json || { enabled: false, pct: null, exempt: [] }; fin = f.json; pays = p.json?.payments || []; pxPays = pp.json?.payments || []; parcels = pc.json?.parcels || []; expenses = ex.json?.expenses || []; refunds = rf.json?.refunds || [];
    draw();
  }

  function draw() {
    const open = new Set($$('details[open]', root).map((d) => d.dataset.sec));
    const sec = (id, title, body) => `<details data-sec="${id}" ${open.has(id) ? 'open' : ''} style="margin-top:12px"><summary style="cursor:pointer; font-weight:600; padding:6px 0">${title}</summary>${body}</details>`;
    root.innerHTML = `<h1 style="margin:18px 0 10px">Finance</h1>${dashboard()}${bankCard()}
      ${sec('markup', `Markup <span class="pill ${mk.enabled ? 'ok' : ''}" data-state2>${mk.enabled ? `on — ${mk.pct}%` : 'off'}</span>`, markupCards())}
      ${sec('downloads', 'Downloads for your records', downloadsCard())}
      ${sec('fees', 'Payment fees', feesCard())}${sec('postage', 'Postage costs', postageCard())}${sec('expenses', 'Expenses', expensesCard())}${sec('refunds', 'Refunds of credit', refundsCard())}`;
  }

  const tile = (id, label, value, sub) => `<div class="card" data-tile="${id}" style="flex:1 1 200px; margin:0"><div class="sub">${label}</div><div style="font-size:1.6em; font-weight:700; margin:2px 0">${value}</div><div class="sub">${sub}</div></div>`;
  function dashboard() {
    const s = fin.summary;
    return `<div style="display:flex; flex-wrap:wrap; gap:12px; margin-bottom:12px" data-dash>
      ${tile('held', 'Held for proxies', gbp(s.heldForProxies), `joiners have paid this towards items you haven't paid the proxy for yet`)}
      ${tile('owed', 'Owed to proxies', gbp(s.owedToProxies), `${s.claimsToPay} confirmed claim${s.claimsToPay === 1 ? '' : 's'} at cost price${s.shortfallForProxies ? ` — ${gbp(s.shortfallForProxies)} of it not collected yet` : ''}`)}
      ${tile('outstanding', 'Still to be paid by joiners', gbp(s.outstanding), `${gbp(s.outstandingInitials)} items · ${gbp(s.outstandingFees)} fees`)}
      ${tile('credit', 'Joiner credit you hold', gbp(s.joinerCredit), 'money that is theirs, sitting in your account')}
      ${tile('margin', 'Your margin so far', gbp(s.margin), s.markup.enabled || s.margin ? 'markup collected, once they have paid past the cost price' : 'markup is off')}</div>
      <p class="sub" style="margin:0 0 4px" data-dash-note>Items only: shipping and customs fees are shown as owed/collected, and their real costs go in Postage costs and Expenses.</p>`;
  }
  function bankCard() {
    const b = fin.bank, c = fin.check;
    return `<div class="card" data-bank style="margin-top:12px"><h2 style="margin:0 0 4px">Bank check</h2>
      <p class="sub" style="margin-top:0">Type your bank balance on a date you trust (opening balance). From then on the site adds up payments received and everything you've recorded going out, and tells you what your balance should be. Type your actual balance any time to see the difference.</p>
      <div class="formgrid"><div><label>Opening balance (£)</label><input id="bkOpen" type="number" step="0.01" min="0" value="${b.opening ?? ''}"></div><div><label>…on this date</label><input id="bkOpenDate" type="date" value="${b.openingDate || ''}"></div>
        <div><label>Actual balance now (£)</label><input id="bkActual" type="number" step="0.01" min="0" value="${b.actual ?? ''}"></div><div><label>…on this date</label><input id="bkActualDate" type="date" value="${b.actualDate || today()}"></div></div>
      <p class="msg" data-bmsg hidden></p><div class="btn-row"><button data-act="save-bank">Save and check</button></div>
      ${c ? `<table class="grid" style="margin-top:8px" data-check><tbody>
        <tr><td>Opening balance (${esc(c.since)})</td><td>${gbp(b.opening)}</td></tr>
        <tr><td>+ Payments received</td><td>${gbp(c.received)}</td></tr><tr><td>− Payment fees</td><td>${gbp(c.paymentFees)}</td></tr>
        <tr><td>− Paid to proxies</td><td>${gbp(c.proxyPaid)}</td></tr><tr><td>− Fees on paying proxies</td><td>${gbp(c.proxyFees)}</td></tr><tr><td>− Expenses</td><td>${gbp(c.expenses)}</td></tr><tr><td>− Credit paid back</td><td>${gbp(c.refunds)}</td></tr><tr><td>− Postage</td><td>${gbp(c.postage)}</td></tr>
        <tr><th>Should be in the bank</th><th data-expected>${gbp(c.expected)}</th></tr>
        ${c.difference === null ? '' : `<tr><th>Your actual balance is</th><th data-difference>${c.difference === 0 ? 'exactly right' : `${gbp(Math.abs(c.difference))} ${c.difference > 0 ? 'more' : 'less'} than expected`}</th></tr>`}</tbody></table>
        ${c.proxyPaidMissingAmount ? `<p class="msg" data-missing>${c.proxyPaidMissingAmount} proxy payment${c.proxyPaidMissingAmount === 1 ? ' is' : 's are'} marked paid with no amount — add them on the Proxy tab or the check will be out by that much.</p>` : ''}
        <div class="sub">A difference usually means a payment, fee, refund or purchase that hasn't been recorded here. Record credit you pay back under Refunds below.</div>` : '<p class="muted" data-nocheck>Enter an opening balance and its date to start checking.</p>'}</div>`;
  }
  const link = (k) => `/api/admin/finance/export/${k}${range.from || range.to ? `?${new URLSearchParams({ ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) })}` : ''}`;
  function downloadsCard() {
    return `<div class="card" data-downloads><p class="sub" style="margin-top:0">CSV files that open in Excel or Google Sheets, for the dates you choose. The UK tax year runs 6 April to 5 April.</p>
      <div class="btn-row" style="margin:0 0 8px; gap:10px; align-items:end"><div><label>From</label><input id="dlFrom" type="date" value="${range.from}"></div><div><label>To</label><input id="dlTo" type="date" value="${range.to}"></div>
        <button class="sm secondary" data-act="range" data-r="this">This tax year</button><button class="sm secondary" data-act="range" data-r="last">Last tax year</button><button class="sm secondary" data-act="range" data-r="all">All time</button></div>
      <ul style="margin:6px 0; padding-left:18px">${FILES.map(([k, t, d]) => `<li><a data-dl="${k}" href="${link(k)}" download>${t}</a>${d ? ` <span class="sub">— ${d}</span>` : ''}</li>`).join('')}</ul></div>`;
  }
  function feesCard() {
    return `<div class="card"><p class="sub" style="margin-top:0">If PayPal or a bank took a fee off a payment, enter it here. It counts as a cost, and the bank check expects the smaller amount in your account.</p>
      ${pays.length ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Date</th><th>Who</th><th>Method</th><th>Amount</th><th>Fee (£)</th></tr></thead><tbody>${pays.map((p) => `<tr data-fee-row="${p.id}"><td>${p.confirmedAt ? esc(String(p.confirmedAt).slice(0, 10)) : ''}</td><td>@${esc(p.handle)}</td><td>${esc(p.method)}</td><td>${gbp(p.amount)}</td><td><input type="number" step="0.01" min="0" data-act="fee" data-id="${p.id}" value="${p.fee || ''}" placeholder="0.00" style="width:90px"></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No confirmed payments yet.</p>'}
      <h3 style="margin:14px 0 4px">Fees on payments to proxies</h3><p class="sub" style="margin-top:0">If PayPal or a bank charged you a fee when you paid a proxy, enter it here. It counts as money out once the payment is marked paid.</p>
      ${pxPays.length ? `<div class="tablewrap"><table class="grid" data-pxfees><thead><tr><th>Logged</th><th>Proxy</th><th>What</th><th>Amount</th><th>Paid?</th><th>Fee (£)</th></tr></thead><tbody>${pxPays.map((p) => `<tr data-pxfee-row="${p.id}"><td>${esc(String(p.paidAt || p.logged || '').slice(0, 10))}</td><td>${esc(p.proxy)}</td><td>${esc(String(p.summary || '').slice(0, 60))}</td><td>${p.amount === null ? '—' : gbp(p.amount)}</td><td>${p.paid ? 'Yes' : 'Not yet'}</td><td><input type="number" step="0.01" min="0" data-act="pxfee" data-id="${p.id}" value="${p.fee || ''}" placeholder="0.00" style="width:90px"></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No proxy payments logged yet.</p>'}</div>`;
  }
  function postageCard() {
    const rows = parcels.filter((p) => p.charged !== null || p.cost !== null);
    const diff = rows.filter((p) => p.cost !== null && p.charged !== null).reduce((n, p) => n + (p.charged - p.cost), 0);
    return `<div class="card"><p class="sub" style="margin-top:0">What each parcel really cost you to post, against the postage you charged. Positive means you charged more than it cost.</p>
      ${parcels.length ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Parcel</th><th>Who</th><th>Method</th><th>Weight</th><th>Charged</th><th>It cost (£)</th><th>Difference</th></tr></thead><tbody>${parcels.map((p) => `<tr data-parcel-row="${p.id}"><td>#${p.id}</td><td>@${esc(p.handle)}</td><td>${esc(p.method)}</td><td>${p.weightG ? `${p.weightG} g` : '—'}</td><td>${p.charged === null ? '—' : gbp(p.charged)}</td><td><input type="number" step="0.01" min="0" data-act="postage" data-id="${p.id}" value="${p.cost ?? ''}" style="width:90px"></td><td>${p.cost !== null && p.charged !== null ? gbp(p.charged - p.cost) : ''}</td></tr>`).join('')}</tbody></table></div><div class="sub" data-postage-total>Net on parcels with both figures: ${gbp(diff)}</div>` : '<p class="muted">No shipped parcels yet.</p>'}</div>`;
  }
  function expensesCard() {
    const e = editExp;
    const total = expenses.reduce((n, x) => n + x.amount, 0);
    return `<div class="card"><p class="sub" style="margin-top:0">Packaging, tape, sleeves, ink… anything you buy for the business.</p>
      <div class="formgrid" data-exp-form><div><label>Date</label><input id="exDate" type="date" value="${e ? esc(e.spentOn) : today()}"></div><div><label>Type</label><select id="exCat">${Object.entries(CATS).map(([k, v]) => `<option value="${k}" ${e?.category === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="span2"><label>What for</label><input id="exDesc" maxlength="160" value="${e ? esc(e.description) : ''}" placeholder="e.g. Bubble mailers x100"></div>
        <div><label>Amount (£)</label><input id="exAmt" type="number" step="0.01" min="0.01" value="${e ? e.amount : ''}"></div><div><label>Receipt / reference <span class="sub">(optional)</span></label><input id="exRef" maxlength="160" value="${e ? esc(e.reference || '') : ''}"></div></div>
      <p class="msg" data-xmsg hidden></p><div class="btn-row"><button data-act="save-expense">${e ? 'Save changes' : 'Add expense'}</button>${e ? '<button class="secondary" data-act="cancel-expense">Cancel</button>' : ''}</div>
      ${expenses.length ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Date</th><th>Type</th><th>What for</th><th>Amount</th><th></th></tr></thead><tbody>${expenses.map((x) => `<tr data-exp="${x.id}"><td>${esc(x.spentOn)}</td><td>${CATS[x.category]}</td><td>${esc(x.description)}${x.reference ? ` <span class="sub">${esc(x.reference)}</span>` : ''}</td><td>${gbp(x.amount)}</td><td><button class="sm secondary" data-act="edit-expense" data-id="${x.id}">Edit</button> <button class="sm secondary" data-act="delete-expense" data-id="${x.id}">Delete</button></td></tr>`).join('')}</tbody></table></div><div class="sub">${expenses.length} expense${expenses.length === 1 ? '' : 's'} listed — ${gbp(total)}</div>` : '<p class="muted" data-no-exp>No expenses yet.</p>'}</div>`;
  }

  function refundsCard() {
    return `<div class="card"><p class="sub" style="margin-top:0">When you pay someone back the credit they had on the site, record it here: it comes off their credit balance and counts as money out in the bank check. (Credit already used on their orders can't be paid back.)</p>
      <div class="formgrid"><div><label>Instagram handle</label><input id="rfHandle" maxlength="40"></div><div><label>Amount (£)</label><input id="rfAmt" type="number" step="0.01" min="0.01"></div>
        <div><label>Date paid back</label><input id="rfDate" type="date" value="${today()}"></div><div><label>How <span class="sub">(optional)</span></label><input id="rfMethod" maxlength="40" placeholder="e.g. PayPal"></div>
        <div class="span2"><label>Note <span class="sub">(optional)</span></label><input id="rfNote" maxlength="255"></div></div>
      <p class="msg" data-rmsg hidden></p><div class="btn-row"><button data-act="save-refund">Record refund</button></div>
      ${refunds.length ? `<div class="tablewrap"><table class="grid"><thead><tr><th>Date</th><th>Who</th><th>Amount</th><th>How</th><th></th></tr></thead><tbody>${refunds.map((r) => `<tr data-refund="${r.id}"><td>${esc(r.refundedOn)}</td><td>@${esc(r.handle)}</td><td>${gbp(r.amount)}</td><td>${esc(r.method || '')}${r.note ? ` <span class="sub">${esc(r.note)}</span>` : ''}</td><td><button class="sm secondary" data-act="undo-refund" data-id="${r.id}">Undo</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted" data-no-refunds>No refunds recorded.</p>'}</div>`;
  }
  function markupCards() {
    return `
      <div class="card" data-markup>
        <h2 style="margin:0 0 4px">Markup <span class="pill ${mk.enabled ? 'ok' : ''}" data-state>${mk.enabled ? `on — ${mk.pct}%` : 'off'}</span></h2>
        <p class="sub" style="margin-top:0">A small percentage added on top of each item's price to cover costs and your time. Enter items at what they cost <strong>you</strong>; joiners see one price with the percentage built in. It doesn't touch the Shop or card orders, and proxies are always paid the cost price. Shipping, EMS, customs and packing fees stay at cost unless you tick “fees as well” below.</p>
        <div class="btn-row" style="margin:0 0 8px; gap:10px; align-items:end">
          <div><label>Percentage</label><input id="mkPct" type="number" step="0.01" min="0.01" max="50" value="${mk.pct ?? ''}" placeholder="e.g. 5" style="width:110px"> %</div>
          <label class="chk" style="margin-bottom:6px"><input type="checkbox" id="mkOn" ${mk.enabled ? 'checked' : ''}> Markup is switched on</label>
          <button data-act="save-markup">Save</button></div>
        <div style="margin:4px 0 8px"><label class="chk"><input type="checkbox" id="mkFees" ${mk.fees ? 'checked' : ''}> Add it to shipping, EMS, customs and packing fees as well <span class="sub">(off — applies to claims made from now on)</span></label></div>
        <div style="margin:4px 0 8px"><label class="chk"><input type="checkbox" id="mkNoticeOn" ${mk.noticeOn ? 'checked' : ''}> Show joiners a notice about the service charge <span class="sub">(off — nothing is shown unless you tick this and markup is on)</span></label>
          <textarea id="mkNotice" rows="2" maxlength="400" style="margin-top:6px">${esc(mk.noticeText || '')}</textarea></div>
        <p class="msg" data-msg hidden></p>
        <div class="sub">Each claim remembers the percentage it was made at, so changing or switching this off later never alters claims already made${mk.claimsWithMarkup ? ` (${mk.claimsWithMarkup} claim${mk.claimsWithMarkup === 1 ? '' : 's'} so far carry a markup)` : ''}. A single group order can follow this, switch it off, or use its own percentage — in that order's Edit form.</div>
      </div>
      <div class="card" data-exempt style="margin-top:12px"><h2 style="margin:0 0 4px">People who don't pay the markup</h2>
        <p class="sub" style="margin-top:0">You, friends — anyone you choose. They see and pay the plain price. It applies to claims they make from now on.</p>
        ${mk.exempt.length ? `<div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:10px">${mk.exempt.map((h) => `<span class="pill" data-exempt-handle="${esc(h)}">@${esc(h)} <button class="sm secondary" data-act="unexempt" data-handle="${esc(h)}" aria-label="Remove @${esc(h)}" style="padding:0 6px">×</button></span>`).join('')}</div>` : '<p class="muted" data-none>Nobody is exempt.</p>'}
        <div class="btn-row" style="margin:0; gap:8px"><input id="exHandle" maxlength="40" placeholder="Instagram handle" style="width:220px"><button class="secondary" data-act="exempt">Make exempt</button></div>
        <p class="msg" data-emsg hidden></p></div>`;
  }

  const say = (sel, t) => { const m = $(sel, root); if (!m) return; m.textContent = t; m.className = 'msg'; m.hidden = !t; };
  const numOrNull = (id) => { const v = $(id, root).value.trim(); return v === '' ? null : Number(v); };
  const onChange = async (e) => {
    if (e.target.id === 'dlFrom' || e.target.id === 'dlTo') { range = { from: $('#dlFrom', root).value, to: $('#dlTo', root).value }; return $$('[data-dl]', root).forEach((a) => { a.href = link(a.dataset.dl); }); }
    const t = e.target, a = t.dataset?.act; if (a !== 'fee' && a !== 'postage' && a !== 'pxfee') return;
    const v = t.value.trim() === '' ? null : Number(t.value);
    const r = a === 'pxfee' ? await api('PUT', `/api/admin/finance/proxy-payments/${t.dataset.id}/fee`, { fee: v ?? 0 }) : a === 'fee' ? await api('PUT', `/api/admin/finance/payments/${t.dataset.id}/fee`, { fee: v ?? 0 }) : await api('PUT', `/api/admin/finance/parcels/${t.dataset.id}/postage`, { cost: v });
    if (!r.ok) { GOM.toast(errText(r), true); return render(); }
    await render(); GOM.toast('Saved.');
  };
  const onClick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'range') {
      range = b.dataset.r === 'this' ? taxYear(0) : b.dataset.r === 'last' ? taxYear(1) : { from: '', to: '' };
      $('#dlFrom', root).value = range.from; $('#dlTo', root).value = range.to; return $$('[data-dl]', root).forEach((a) => { a.href = link(a.dataset.dl); });
    }
    if (b.dataset.act === 'save-bank') {
      const r = await api('PUT', '/api/admin/finance/bank', { opening: numOrNull('#bkOpen'), openingDate: $('#bkOpenDate', root).value || null, actual: numOrNull('#bkActual'), actualDate: $('#bkActualDate', root).value || null });
      if (!r.ok) return say('[data-bmsg]', errText(r));
      return render();
    }
    if (b.dataset.act === 'save-expense') {
      const body = { spentOn: $('#exDate', root).value, category: $('#exCat', root).value, description: $('#exDesc', root).value, amount: Number($('#exAmt', root).value), reference: $('#exRef', root).value };
      const r = editExp ? await api('PUT', `/api/admin/finance/expenses/${editExp.id}`, body) : await api('POST', '/api/admin/finance/expenses', body);
      if (!r.ok) return say('[data-xmsg]', errText(r));
      editExp = null; await render(); return GOM.toast('Expense saved.');
    }
    if (b.dataset.act === 'save-refund') {
      const r = await api('POST', '/api/admin/finance/refunds', { handle: $('#rfHandle', root).value, amount: Number($('#rfAmt', root).value), refundedOn: $('#rfDate', root).value, method: $('#rfMethod', root).value || undefined, note: $('#rfNote', root).value || undefined });
      if (!r.ok) return say('[data-rmsg]', errText(r)); await render(); return GOM.toast('Refund recorded.');
    }
    if (b.dataset.act === 'undo-refund') {
      const x = refunds.find((y) => y.id === Number(b.dataset.id)); if (!(await GOM.confirm(`Undo this refund?\n\n@${x.handle} — ${gbp(x.amount)}\n\nThe credit goes back on their balance. Only do this if you recorded it by mistake.`, { ok: 'Undo it', cancel: 'Keep it' }))) return;
      const r = await api('DELETE', `/api/admin/finance/refunds/${x.id}`); await render(); return GOM.toast(r.ok ? 'Undone.' : errText(r), !r.ok);
    }
    if (b.dataset.act === 'edit-expense') { editExp = expenses.find((x) => x.id === Number(b.dataset.id)); draw(); const d = $('details[data-sec="expenses"]', root); if (d) d.open = true; return; }
    if (b.dataset.act === 'cancel-expense') { editExp = null; return draw(); }
    if (b.dataset.act === 'delete-expense') {
      const x = expenses.find((y) => y.id === Number(b.dataset.id)); if (!(await GOM.confirm(`Delete this expense?\n\n${x.description} — ${gbp(x.amount)}`, { ok: 'Delete it', cancel: 'Keep it' }))) return;
      const r = await api('DELETE', `/api/admin/finance/expenses/${x.id}`); await render(); return GOM.toast(r.ok ? 'Deleted.' : errText(r), !r.ok);
    }
    if (b.dataset.act === 'save-markup') {
      const raw = $('#mkPct', root).value.trim(), on = $('#mkOn', root).checked;
      const body = { enabled: on, fees: $('#mkFees', root).checked, noticeOn: $('#mkNoticeOn', root).checked, noticeText: $('#mkNotice', root).value.trim() || undefined }; if (raw !== '') body.pct = Number(raw);
      const r = await api('PUT', '/api/admin/markup', body); if (!r.ok) return say('[data-msg]', errText(r));
      await render(); return GOM.toast(on ? 'Markup is on.' : 'Markup is off.');
    }
    if (b.dataset.act === 'exempt' || b.dataset.act === 'unexempt') {
      const handle = b.dataset.act === 'exempt' ? $('#exHandle', root).value.trim() : b.dataset.handle;
      if (!handle) return say('[data-emsg]', 'Type their Instagram handle.');
      const r = await api('PUT', '/api/admin/markup/exempt', { handle, exempt: b.dataset.act === 'exempt' }); if (!r.ok) return say('[data-emsg]', errText(r));
      await render(); GOM.toast(b.dataset.act === 'exempt' ? 'Done.' : 'Removed.');
    }
  };

  GOM.registerTab({ id: 'finance', label: 'Finance', badgeCount: async () => (await api('GET', '/api/admin/finance/count')).json?.due || 0, async render(el) { await render(el); el.onclick = onClick; el.onchange = onChange; } });
})();
