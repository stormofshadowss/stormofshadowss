// "Request items by link": on a group order that allows it, paste product links (one per line, optional "x2" and notes); the GOM checks the price and approves.
// shop.js draws the box inside an order page (SITE.linkBox) and then asks for the person's list (SITE.linkBoxLoad). No sign-in is needed to ask; the list needs one.
(function () {
  const { esc, api, errText, normalizeHandle, store, $ } = SITE;
  const READ = { ok: '', partial: ' <span class="sub">(price to be checked)</span>', failed: ' <span class="sub">(couldn\'t read this one — the GOM will check it)</span>' };
  const STATUS = { pending: '<span class="pill warn">waiting for approval</span>', approved: '<span class="pill ok">approved — it\'s in My orders</span>', declined: '<span class="pill">not going ahead</span>' };

  SITE.linkBox = (o) => `<div class="card" data-link-box="${o.id}"><h2 style="margin:0 0 4px">Can't see what you want? Request it by link</h2>
    <p class="sub" style="margin:0 0 8px">Paste the product's web address, one per line. Add <strong>x2</strong> for more than one, or a note like <em>pink, 100 pack</em> after the link. The GOM checks each one and confirms the price before anything is claimed.</p>
    <form data-lr-form="${o.id}"><label for="lr-text-${o.id}">Links</label>
      <textarea id="lr-text-${o.id}" name="text" rows="5" maxlength="20000" placeholder="https://…/products/binder-pages?variant=123 x2&#10;https://…/products/sleeves pink" style="width:100%"></textarea>
      <label for="lr-ig-${o.id}">Your Instagram ID</label><input id="lr-ig-${o.id}" name="handle" value="${esc(store.get('sos_handle', ''))}" maxlength="40" autocomplete="off" style="max-width:260px">
      <div class="btn-row"><button type="submit">Send my requests</button></div><p class="msg" data-lr-msg hidden></p></form>
    <div data-lr-sent></div><div data-lr-list></div></div>`;

  const line = (r) => `<div class="itemrow" data-lr-row="${r.id}"><div class="grow"><strong>${esc(r.title || r.host)}</strong>${r.variant ? ` — ${esc(r.variant)}` : ''}${r.qty > 1 ? ` × ${r.qty}` : ''}${r.note ? ` <span class="sub">“${esc(r.note)}”</span>` : ''}
    <div class="sub">${esc(r.host)}${r.readState ? READ[r.readState] || '' : ''}${r.status ? ` ${STATUS[r.status] || ''}` : ''}${r.decisionNote ? ` — ${esc(r.decisionNote)}` : ''}</div></div>
    ${r.status === 'pending' ? `<button class="sm secondary" data-lr-withdraw="${r.id}">Take back</button>` : ''}</div>`;

  SITE.linkBoxLoad = async (orderId) => {
    const el = $(`[data-link-box="${orderId}"] [data-lr-list]`); if (!el) return;
    const r = await api('GET', `/api/my/link-requests?order=${orderId}`);
    if (!r.ok || !r.json?.requests?.length) { el.innerHTML = ''; return; }                    // signed out: only the confirmation after sending is shown
    el.innerHTML = `<h3 style="margin:14px 0 4px">Your requests</h3>${r.json.requests.map(line).join('')}`;
  };

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest?.('form[data-lr-form]'); if (!form) return;
    e.preventDefault();
    const orderId = Number(form.dataset.lrForm), msg = $('[data-lr-msg]', form), btn = $('button[type="submit"]', form);
    const say = (t, ok) => { msg.textContent = t; msg.className = `msg${ok ? ' ok' : ''}`; msg.hidden = false; };
    const handle = normalizeHandle(form.elements.handle.value);
    if (!handle) return say('Enter your Instagram ID first.');
    const bad = form.elements.text.value.split(/\r?\n/).map((t, i) => [t.trim(), i + 1]).find(([t]) => t && !/https?:\/\//i.test(t));
    if (bad) return say(`Line ${bad[1]} has no link — each line needs the product's web address.`);
    if (!form.elements.text.value.trim()) return say('Paste at least one product link.');
    btn.disabled = true; btn.textContent = 'Reading the links…'; msg.hidden = true;
    const r = await api('POST', '/api/link-requests', { handle, orderId, text: form.elements.text.value });
    btn.disabled = false; btn.textContent = 'Send my requests';
    if (!r.ok) return say(errText(r));
    store.set('sos_handle', handle); form.elements.text.value = '';
    const n = r.json.requests.length, dup = r.json.alreadyRequested;
    $('[data-lr-sent]', form.closest('[data-link-box]')).innerHTML = `<div class="msg ok" data-lr-done><strong>✓ Sent to the GOM</strong> — ${n} request${n === 1 ? '' : 's'}${dup ? ` (${dup} already requested, so not added again)` : ''}. Nothing is claimed until the GOM approves and confirms the price.</div>${r.json.requests.map((x) => line({ ...x, status: 'pending' })).join('')}`;
    SITE.linkBoxLoad(orderId);
  });

  document.addEventListener('click', async (e) => {
    const b = e.target.closest?.('[data-lr-withdraw]'); if (!b) return;
    b.disabled = true;
    const r = await api('DELETE', `/api/my/link-requests/${b.dataset.lrWithdraw}`);
    if (!r.ok) { b.disabled = false; return SITE.toast(errText(r), true); }
    b.closest('[data-lr-row]')?.remove();
  });
})();
