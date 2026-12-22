// Sourcing tab: what joiners have asked the GOM to find (a link, a name and/or photos). Mark each found (note, link, price — and optionally add it to a group order) or can't-source; they're emailed if they've turned that on.
(function () {
  const { esc, api, errText, $, $$ } = GOM;
  let root = null, view = 'open', reqs = [], orders = [], groups = [], answering = null;       // answering: { id, mode: 'found' | 'cannot' }
  const money = (n) => `£${Number(n).toFixed(2)}`;
  const when = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

  const form = (r) => (answering?.id !== r.id ? '' : answering.mode === 'found'
    ? `<form data-form="found" data-id="${r.id}" style="margin-top:10px; border-top:1px solid var(--line); padding-top:10px"><div class="formgrid">
        <div class="full"><label>Note for them <span class="sub">(optional)</span></label><input name="note" maxlength="500" placeholder="e.g. Found it at a UK seller, ships in a week"></div>
        <div><label>Link <span class="sub">(optional)</span></label><input name="url" maxlength="1000" placeholder="https://…"></div>
        <div><label>Price (£) <span class="sub">(optional)</span></label><input name="price" type="number" step="0.01" min="0"></div>
        <div class="full"><label>Also add it as a new item to a group order <span class="sub">(optional — needs a price)</span></label><select name="orderId"><option value="">No, just tell them</option>${orders.map((o) => `<option value="${o.id}">${esc(o.title)}${o.status === 'closed' ? ' (closed)' : ''}</option>`).join('')}<option value="new">＋ A new group order…</option></select></div>
        <div class="full" data-new-order hidden><div class="formgrid"><div><label>New group order name</label><input name="newOrderTitle" maxlength="160" value="Sourcing requests"></div>
          <div><label>Artist / group</label><select name="newOrderGroup">${groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div></div>
          <div class="sub">If you already have a “Sourcing requests” order, pick it in the list above instead.</div></div>
        <div class="full" data-item-title hidden><label>Item name</label><input name="title" maxlength="160" value="${esc(r.name || '')}">
          <label style="margin-top:8px; display:flex; gap:8px; align-items:center; font-weight:normal"><input type="checkbox" name="claimIt"> Also add it to @${esc(r.handle)}'s claims <span class="sub">(waiting for your OK, like a claim they made themselves)</span></label></div></div>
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
    const [a, o, gr] = await Promise.all([api('GET', `/api/admin/sourcing${view === 'done' ? '?status=decided' : ''}`), api('GET', '/api/admin/orders'), api('GET', '/api/admin/groups')]);
    reqs = a.json?.requests || []; orders = (o.json?.orders || []).filter((x) => !x.cancelled && !x.archivedAt && !x.isCards); groups = gr.json?.groups || [];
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
  const onChange = (e) => { if (e.target.name === 'orderId') { $('[data-item-title]', e.target.form).hidden = !e.target.value; $('[data-new-order]', e.target.form).hidden = e.target.value !== 'new'; } };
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
    const price = f.elements.price.value === '' ? null : Number(f.elements.price.value), pick = f.elements.orderId.value, adding = !!pick;
    const title = f.elements.title.value.trim();
    if (adding && (price === null || !(price > 0))) return say('Enter a price to add it to a group order.');
    if (adding && !title) return say('Give the item a name.');
    if (pick === 'new' && (!f.elements.newOrderTitle.value.trim() || !f.elements.newOrderGroup.value)) return say('Give the new group order a name and an artist / group.');
    let extra = '', itemId = null;
    if (adding) {                                               // the item first, so if it can't be added nothing is marked found by mistake
      let orderId = Number(pick) || null;
      if (pick === 'new') {
        const o = await api('POST', '/api/admin/orders', { groupId: Number(f.elements.newOrderGroup.value), title: f.elements.newOrderTitle.value.trim() });
        if (!o.ok) return say(`The new group order couldn't be made: ${errText(o)}`);
        orderId = o.json.id;
      }
      const desc = [r0?.note, f.elements.url.value.trim()].filter(Boolean).join('\n');
      const it = await api('POST', `/api/admin/orders/${orderId}/items`, { type: 'normal', title, price, description: desc ? desc.slice(0, 2000) : undefined });
      if (!it.ok) return say(`It couldn't be added to the order: ${errText(it)}`);
      itemId = it.json.id; extra = pick === 'new' ? ' Added to a new group order.' : ' Added to the group order.';
    }
    const r = await api('POST', `/api/admin/sourcing/${id}/found`, { note: f.elements.note.value, url: f.elements.url.value, price });
    if (!r.ok) return say(errText(r));
    if (itemId && f.elements.claimIt.checked) {
      const c = await api('POST', '/api/admin/claims/add', { handle: r0.handle, status: 'requested', lines: [{ itemId, qty: 1 }] });
      extra += c.ok ? ` Added to @${r0.handle}'s claims.` : ` (Couldn't add the claim: ${errText(c)})`;
    }
    answering = null; await render(); GOM.refreshBadges(); GOM.toast(`Marked found.${extra}`, /\(/.test(extra));
  };

  GOM.registerTab({
    id: 'sourcing', label: 'Sourcing',
    badgeCount: async () => (await api('GET', '/api/admin/sourcing/count')).json?.open || 0,
    async render(el) { await render(el); el.onclick = onClick; el.onchange = onChange; el.onsubmit = onSubmit; },
  });
})();
