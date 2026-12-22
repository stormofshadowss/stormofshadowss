// Sourcing tab: what joiners have asked the GOM to find (a link, a name and/or photos). Mark each found (note, link, price — and optionally add it to a group order) or can't-source; they're emailed if they've turned that on.
(function () {
  const { esc, api, errText, $, $$ } = GOM;
  let root = null, view = 'open', reqs = [], orders = [], answering = null;       // answering: { id, mode: 'found' | 'cannot' }
  const money = (n) => `£${Number(n).toFixed(2)}`;
  const when = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

  const form = (r) => (answering?.id !== r.id ? '' : answering.mode === 'found'
    ? `<form data-form="found" data-id="${r.id}" style="margin-top:10px; border-top:1px solid var(--line); padding-top:10px"><div class="formgrid">
        <div class="full"><label>Note for them <span class="sub">(optional)</span></label><input name="note" maxlength="500" placeholder="e.g. Found it at a UK seller, ships in a week"></div>
        <div><label>Link <span class="sub">(optional)</span></label><input name="url" maxlength="1000" placeholder="https://…"></div>
        <div><label>Price (£) <span class="sub">(optional)</span></label><input name="price" type="number" step="0.01" min="0"></div>
        <div class="full"><label>Also add it as an item to a group order <span class="sub">(optional — needs a price)</span></label><select name="orderId"><option value="">No, just tell them</option>${orders.map((o) => `<option value="${o.id}">${esc(o.title)}</option>`).join('')}</select></div>
        <div class="full" data-item-title hidden><label>Item name</label><input name="title" maxlength="160" value="${esc(r.name || '')}"></div></div>
        <p class="msg" data-msg hidden></p><div class="btn-row"><button type="submit">Mark found</button><button type="button" class="secondary" data-act="cancel-answer">Cancel</button></div></form>`
    : `<form data-form="cannot" data-id="${r.id}" style="margin-top:10px; border-top:1px solid var(--line); padding-top:10px"><label>Note for them <span class="sub">(optional)</span></label><input name="note" maxlength="500" placeholder="e.g. Sold out everywhere I can reach">
        <p class="msg" data-msg hidden></p><div class="btn-row"><button type="submit">Can't source it</button><button type="button" class="secondary" data-act="cancel-answer">Cancel</button></div></form>`);

  const card = (r) => `<div class="card" data-sr="${r.id}" style="margin:10px 0">
    <div class="row"><div class="grow"><strong>${esc(r.name || (r.link ? 'A link' : 'Photos only'))}</strong> <span class="sub">from @${esc(r.handle)} · ${when(r.requestedAt)}${r.blocked ? ' · blocked' : ''}</span>
      ${r.link ? `<div class="sub"><a href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${esc(r.link.length > 80 ? `${r.link.slice(0, 80)}…` : r.link)}</a></div>` : ''}
      ${r.note ? `<div style="white-space:pre-wrap">${esc(r.note)}</div>` : ''}</div>
      ${r.status === 'open' && answering?.id !== r.id ? `<div class="btn-row" style="margin:0"><button class="sm" data-act="found" data-id="${r.id}">Found it…</button><button class="sm secondary" data-act="cannot" data-id="${r.id}">Can't source…</button></div>` : r.status === 'found' ? '<span class="pill ok">found</span>' : r.status === 'cannot' ? '<span class="pill">couldn\'t source</span>' : ''}</div>
    ${r.photos.length ? `<div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px">${r.photos.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.thumb)}" alt="Photo from the requester" style="height:96px; border-radius:8px; border:1px solid var(--line)"></a>`).join('')}</div>` : ''}
    ${r.status !== 'open' ? `<div class="sub" style="margin-top:8px" data-answered>${r.status === 'found' ? `Found${r.resultPrice !== null ? ` — ${money(r.resultPrice)}` : ''}` : 'Couldn\'t source'}${r.resultNote ? ` — ${esc(r.resultNote)}` : ''}${r.resultUrl ? ` · <a href="${esc(r.resultUrl)}" target="_blank" rel="noopener noreferrer">link</a>` : ''}</div>` : ''}
    ${form(r)}</div>`;

  async function render(el) {
    root = el || root;
    const [a, o] = await Promise.all([api('GET', `/api/admin/sourcing${view === 'done' ? '?status=decided' : ''}`), api('GET', '/api/admin/orders')]);
    reqs = a.json?.requests || []; orders = (o.json?.orders || []).filter((x) => x.status === 'open');
    root.innerHTML = `<h1 style="margin:18px 0 10px">Sourcing requests</h1>
      <div class="chips" id="srChips"><button class="chip ${view === 'open' ? 'on' : ''}" data-act="view" data-v="open">Waiting</button><button class="chip ${view === 'done' ? 'on' : ''}" data-act="view" data-v="done">Answered</button></div>
      ${reqs.length ? reqs.map(card).join('') : `<p class="muted" data-empty>${view === 'open' ? 'Nothing waiting — requests joiners send from My orders → Sourcing requests show up here.' : 'Nothing answered yet.'}</p>`}`;
  }

  const onClick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    if (act === 'view') { view = b.dataset.v; answering = null; return render(); }
    if (act === 'found' || act === 'cannot') { answering = { id: Number(b.dataset.id), mode: act }; return render(); }
    if (act === 'cancel-answer') { answering = null; return render(); }
  };
  const onChange = (e) => { if (e.target.name === 'orderId') $('[data-item-title]', e.target.form).hidden = !e.target.value; };
  const onSubmit = async (e) => {
    const f = e.target.closest('form[data-form]'); if (!f) return;
    e.preventDefault();
    const id = Number(f.dataset.id), msg = $('[data-msg]', f), say = (t) => { msg.textContent = t; msg.className = 'msg'; msg.hidden = !t; };
    const r0 = reqs.find((x) => x.id === id);
    if (f.dataset.form === 'cannot') {
      const r = await api('POST', `/api/admin/sourcing/${id}/cannot`, { note: f.elements.note.value });
      if (!r.ok) return say(errText(r));
      answering = null; await render(); GOM.refreshBadges(); return GOM.toast('Answered — they\'ll be emailed if they have emails on.');
    }
    const price = f.elements.price.value === '' ? null : Number(f.elements.price.value), orderId = Number(f.elements.orderId.value) || null;
    if (orderId && (price === null || !(price > 0))) return say('Enter a price to add it to a group order.');
    if (orderId && !f.elements.title.value.trim()) return say('Give the item a name.');
    const r = await api('POST', `/api/admin/sourcing/${id}/found`, { note: f.elements.note.value, url: f.elements.url.value, price });
    if (!r.ok) return say(errText(r));
    let extra = '';
    if (orderId) {                                              // one click to add it to an order: the item gets the GOM's price; the joiner then claims it like anything else
      const it = await api('POST', `/api/admin/orders/${orderId}/items`, { type: 'normal', title: f.elements.title.value.trim(), price, description: r0?.note || undefined });
      extra = it.ok ? ' Added to the group order.' : ` (It couldn't be added to the order: ${errText(it)})`;
    }
    answering = null; await render(); GOM.refreshBadges(); GOM.toast(`Marked found.${extra}`, !!extra && extra.startsWith(' ('));
  };

  GOM.registerTab({
    id: 'sourcing', label: 'Sourcing',
    badgeCount: async () => (await api('GET', '/api/admin/sourcing/count')).json?.open || 0,
    async render(el) { await render(el); el.onclick = onClick; el.onchange = onChange; el.onsubmit = onSubmit; },
  });
})();
