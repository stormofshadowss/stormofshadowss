// Updates tab: post how a group order (or one item in it) is getting on — joiners read it on the Updates page, the order page and My orders; optionally email the people with a claim on it.
(function () {
  const { esc, api, errText, $ } = GOM;
  let root = null, openOwn = false, search = '', postOpen = false, openOrders = new Set(), bound = false, editingAuto = null, ups = [], autos = [], statuses = [], orders = [], editing = null, orderSel = '';
  const when = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const statusOptions = (sel) => statuses.map((s) => `<option value="${s.key}" ${s.key === sel ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
  const ownNames = () => [...new Set([...ups.filter((u) => !u.orderId).map((u) => u.groupName), ...orders.map((o) => o.updateName)].filter(Boolean))];
  const itemOptions = () => { const o = orders.find((x) => String(x.id) === String(orderSel)); return `<option value="">The whole group order</option>${(o?.items || []).map((i) => `<option value="${i.id}">${esc(i.title)}</option>`).join('')}`; };

  const postCard = () => `<div>
    <form data-form="post"><div class="formgrid">
      <div><label>Group order</label><select name="orderId" required><option value="">Choose…</option><option value="__name" ${orderSel === '__name' ? 'selected' : ''}>✎ A name of my own…</option>${orders.map((o) => `<option value="${o.id}" ${String(o.id) === String(orderSel) ? 'selected' : ''}>${esc(o.title)}</option>`).join('')}</select></div>
      <div ${orderSel === '__name' ? '' : 'hidden'} data-own-name><label>Your name for it <span class="sub">(e.g. Suiatsu — covers several group orders)</span></label><input name="groupName" maxlength="160" list="ownNames" autocomplete="off" placeholder="Type a name"><datalist id="ownNames">${ownNames().map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist></div>
      <div ${orderSel === '__name' ? 'hidden' : ''} data-item-pick><label>About <span class="sub">(optional)</span></label><select name="itemId">${itemOptions()}</select></div>
      <div><label>Status</label><select name="status">${statusOptions('waiting_supplier')}</select></div>
      <div class="full"><label>Note <span class="sub">(optional — e.g. "the supplier says the photocards ship next week")</span></label><textarea name="note" rows="2" maxlength="1000"></textarea></div>
      <div class="full"><label class="chk" style="display:flex; gap:8px; align-items:center"><input type="checkbox" name="email"> Also email the people who have a claim on it <span class="sub">(only those with emails on)</span></label></div>
    </div><p class="msg" data-msg hidden></p><div class="btn-row"><button type="submit">Post update</button></div></form></div>`;

  const autoCard = (u) => editingAuto === u.orderId
    ? `<div class="card" data-auto="${u.orderId}" style="margin:10px 0"><strong>${esc(u.realTitle || u.orderTitle)}</strong><form data-form="auto" data-order="${u.orderId}" style="margin-top:8px"><div class="formgrid">
        <div><label>Status</label><select name="status"><option value="">Automatic${u.derivedStatus ? ` (now: ${esc(statuses.find((x) => x.key === u.derivedStatus)?.label || '')})` : ''}</option>${statusOptions(u.moved ? u.status : '')}</select></div>
        <div class="full"><label>Your note <span class="sub">(optional — shown with the update)</span></label><textarea name="note" rows="2" maxlength="1000">${esc(u.note || '')}</textarea></div></div><p class="msg" data-msg hidden></p>
        <div class="btn-row"><button type="submit" class="sm">Save</button><button type="button" class="sm secondary" data-act="cancel-auto">Cancel</button></div></form></div>`
    : `<div class="card" data-auto="${u.orderId}" style="margin:10px 0"><strong>${esc(u.realTitle || u.orderTitle)}</strong> <span class="pill">${esc(u.label)}</span>${u.moved ? ' <span class="sub">(set by you)</span>' : ''}
        <div class="sub">${when(u.at)}${u.detail ? ` · ${esc(u.detail)}` : ''}</div>${u.note ? `<div style="white-space:pre-wrap; margin-top:4px">${esc(u.note)}</div>` : ''}
        <div class="btn-row" style="margin:6px 0 0"><button class="sm secondary" data-act="edit-auto" data-order="${u.orderId}">Add a note / change status</button>${u.moved || u.note ? `<button class="sm secondary" data-act="reset-auto" data-order="${u.orderId}">Back to automatic</button>` : ''}
        <button class="sm secondary" data-act="hide-auto" data-order="${u.orderId}" title="Stop showing automatic updates for this whole group order — you write its updates yourself">Hide from automatic updates</button></div></div>`;

  const row = (u) => editing === u.id
    ? `<div class="card" data-up="${u.id}" style="margin:10px 0"><form data-form="edit" data-id="${u.id}"><div class="formgrid"><div><label>Status</label><select name="status">${statusOptions(u.status)}</select></div>
        <div class="full"><label>Note</label><textarea name="note" rows="2" maxlength="1000">${esc(u.note || '')}</textarea></div></div><p class="msg" data-msg hidden></p>
        <div class="btn-row"><button type="submit" class="sm">Save</button><button type="button" class="sm secondary" data-act="cancel-edit">Cancel</button></div></form></div>`
    : `<div class="card" data-up="${u.id}" style="margin:10px 0"><div class="row"><div class="grow"><strong>${esc(u.itemTitle ? `${u.itemTitle}` : (u.realTitle || u.orderTitle))}</strong> <span class="pill">${esc(u.label)}</span>
        <div class="sub">${u.itemTitle ? `${esc(u.realTitle || u.orderTitle)} · ` : ''}${when(u.at)}${u.editedAt ? ' · edited' : ''}${u.emailed ? ` · emailed ${u.emailed}` : ''}</div>
        ${u.note ? `<div style="white-space:pre-wrap; margin-top:4px">${esc(u.note)}</div>` : ''}</div>
        <div class="btn-row" style="margin:0"><button class="sm secondary" data-act="edit" data-id="${u.id}">Edit</button><button class="sm secondary" data-act="delete" data-id="${u.id}">Delete</button></div></div></div>`;

  async function render(el) {
    root = el;
    const [l, o] = await Promise.all([api('GET', '/api/admin/updates'), api('GET', '/api/admin/updates/options')]);
    ups = l.json?.updates || []; autos = l.json?.auto || []; statuses = l.json?.statuses || statuses; orders = o.json?.orders || [];
    draw();
  }
  const matches = (o) => { const q = search.trim().toLowerCase(); if (!q) return true; const hay = [o.title, o.updateName || "", ...(o.items || []).map((i) => i.title), ...ups.filter((u) => u.orderId === o.id).map((u) => `${u.note || ''} ${u.itemTitle || ''} ${u.label}`)].join(' ').toLowerCase(); return q.split(/\s+/).every((w) => hay.includes(w)); };
  const orderBody = (o) => {
    const a = autos.find((x) => x.orderId === o.id), mine = ups.filter((u) => u.orderId === o.id);
    return `<form data-form="name" data-order="${o.id}" class="btn-row" style="margin:0 0 8px; align-items:flex-end"><div class="grow"><label class="sub">Name on the Updates page <span class="sub">(blank = "${esc(o.title)}"; orders given the same name share one card)</span></label><input name="name" maxlength="160" value="${esc(o.updateName || '')}" placeholder="${esc(o.title)}"></div><button type="submit" class="sm secondary">Save name</button><span class="msg" data-msg hidden></span></form>
      ${o.offPublic && !o.showPublic ? `<div class="card" style="margin:0 0 8px; padding:8px 12px"><strong>Not on the public Updates page.</strong> <span class="sub">This order is private or in a hidden group, so its updates only reach people who claimed in it (My orders).</span> <button class="sm secondary" data-act="show-public" data-order="${o.id}">Show on the public page</button></div>` : o.offPublic ? `<div class="card" style="margin:0 0 8px; padding:8px 12px"><span class="sub">Shown on the public Updates page even though it is private / hidden.</span> <button class="sm secondary" data-act="hide-public" data-order="${o.id}">Keep it off the public page</button></div>` : ''}
      <div class="sub" style="margin:0 0 6px">${o.hideAuto ? 'Automatic updates are hidden for this order — you write its updates yourself.' : 'The automatic update comes from your item stages.'}</div>
      ${o.hideAuto ? `<div class="btn-row" style="margin:0 0 6px"><button class="sm secondary" data-act="show-auto" data-order="${o.id}">Show automatic updates again</button></div>` : a ? autoCard(a) : '<p class="sub" style="margin:0 0 6px">Nothing ordered or in transit yet, so no automatic update. <button class="sm secondary" data-act="hide-auto" data-order="' + o.id + '" title="Stop showing automatic updates for this whole group order">Hide from automatic updates</button></p>'}
      ${mine.length ? mine.map(row).join('') : '<p class="muted" style="margin:6px 0">Nothing posted by hand yet.</p>'}
      <div class="btn-row" style="margin:8px 0 0"><button class="sm" data-act="post-for" data-order="${o.id}">Post an update for this order</button></div>`;
  };
  const accordion = () => {
    const list = orders.filter(matches), own = ups.filter((u) => !u.orderId && matches({ title: u.groupName, items: [] }));
    return `${list.length ? list.map((o) => { const a = autos.find((x) => x.orderId === o.id), n = ups.filter((u) => u.orderId === o.id).length, isOpen = openOrders.has(o.id) || (search.trim() && list.length <= 3);
      return `<details class="card" data-acc="${o.id}" style="margin:8px 0; padding:10px 14px" ${isOpen ? 'open' : ''}><summary style="cursor:pointer"><strong>${esc(o.title)}</strong>${o.updateName ? ` <span class="sub">→ shown as “${esc(o.updateName)}”</span>` : ''}
        ${a ? `<span class="pill">${esc(a.label)}</span>` : ''}${o.hideAuto ? '<span class="pill dim">auto hidden</span>' : ''}${n ? `<span class="sub"> · ${n} posted</span>` : ''}</summary><div style="margin-top:8px">${orderBody(o)}</div></details>`; }).join('') : '<p class="muted">No group orders match that.</p>'}
      ${own.length ? `<details class="card" style="margin:8px 0; padding:10px 14px" data-acc="own" ${search.trim() || openOwn ? 'open' : ''}><summary style="cursor:pointer"><strong>Updates under my own names</strong> <span class="sub">· ${own.length} posted</span></summary><div style="margin-top:8px">${own.map(row).join('')}</div></details>` : ''}`;
  };
  const drawList = () => { const el = $('#updList', root); if (el) el.innerHTML = accordion(); };
  const draw = () => { root.innerHTML = `<h1 style="margin:18px 0 6px">Updates</h1><p class="sub" style="margin-top:0">Tell joiners how an order is getting on. They show on the public <a href="/updates.html" target="_blank" rel="noopener">Updates page</a>, on the group order, and in My orders for people with a claim on it. Completed and archived orders aren't listed.</p>
    <details class="card" id="postBox" ${postOpen ? 'open' : ''} style="padding:10px 14px"><summary style="cursor:pointer"><strong>Post an update</strong></summary><div style="margin-top:8px">${postCard()}</div></details>
    <div style="margin:14px 0 6px"><label for="updSearch" class="sub">Find a group order</label><input id="updSearch" type="search" placeholder="Search group orders, items or notes…" value="${esc(search)}" autocomplete="off"></div>
    <div id="updList">${accordion()}</div>`; };

  async function onChange(e) {
    if (e.target.name === 'orderId' && e.target.form?.dataset.form === 'post') {
      const f = e.target.form; orderSel = e.target.value; f.elements.itemId.innerHTML = itemOptions();
      $('[data-own-name]', f).hidden = orderSel !== '__name'; $('[data-item-pick]', f).hidden = orderSel === '__name';
    }
  }
  async function onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b) return; const act = b.dataset.act;
    if (act === 'show-public' || act === 'hide-public') {
      const r = await api('PUT', `/api/admin/updates/public/${b.dataset.order}`, { show: act === 'show-public' }); if (!r.ok) return GOM.toast(errText(r), true);
      await render(root); return GOM.toast(act === 'show-public' ? 'Now on the public Updates page.' : 'Kept off the public page.');
    }
    if (act === 'hide-auto' || act === 'show-auto') {
      const r = await api('PUT', `/api/admin/updates/auto-hidden/${b.dataset.order}`, { hidden: act === 'hide-auto' }); if (!r.ok) return GOM.toast(errText(r), true);
      await render(root); return GOM.toast(act === 'hide-auto' ? 'Hidden — write that order\'s updates yourself.' : 'Showing its automatic updates again.');
    }
    if (act === 'post-for') {
      orderSel = b.dataset.order; postOpen = true; draw(); const f = $('form[data-form="post"]', root); f.elements.orderId.value = orderSel; f.elements.itemId.innerHTML = itemOptions(); f.scrollIntoView?.({ block: 'center' }); f.elements.note.focus(); return;
    }
    if (act === 'edit-auto') { editingAuto = Number(b.dataset.order); return draw(); }
    if (act === 'cancel-auto') { editingAuto = null; return draw(); }
    if (act === 'reset-auto') {
      const r = await api('PUT', `/api/admin/updates/auto/${b.dataset.order}`, { status: null, note: '' }); if (!r.ok) return GOM.toast(errText(r), true);
      await render(root); return GOM.toast('Back to automatic.');
    }
    if (act === 'edit') { editing = Number(b.dataset.id); return draw(); }
    if (act === 'cancel-edit') { editing = null; return draw(); }
    if (act === 'delete') {
      if (!await GOM.confirm('Delete this update? Joiners will no longer see it (anyone already emailed keeps their email).', { ok: 'Delete it', cancel: 'Keep it' })) return;
      const r = await api('DELETE', `/api/admin/updates/${b.dataset.id}`); if (!r.ok) return GOM.toast(errText(r), true);
      await render(root); return GOM.toast('Deleted.');
    }
  }
  async function onSubmit(e) {
    e.preventDefault(); const f = e.target, m = $('[data-msg]', f), say = (t) => { m.textContent = t; m.className = 'msg'; m.hidden = false; };
    if (f.dataset.form === 'post') {
      const own = f.elements.orderId.value === '__name', orderId = own ? null : Number(f.elements.orderId.value), groupName = own ? f.elements.groupName.value.trim() : '';
      if (own ? !groupName : !orderId) return say(own ? 'Type the name you want it to appear under.' : 'Choose the group order it is about.');
      const r = await api('POST', '/api/admin/updates', { ...(own ? { groupName } : { orderId }), itemId: !own && f.elements.itemId.value ? Number(f.elements.itemId.value) : null, status: f.elements.status.value, note: f.elements.note.value, email: f.elements.email.checked });
      if (!r.ok) return say(errText(r));
      await render(root); return GOM.toast(`Posted.${f.elements.email.checked ? ` Emailed ${r.json.emailed}.` : ''}`);
    }
    if (f.dataset.form === 'name') {
      const r = await api('PUT', `/api/admin/updates/name/${f.dataset.order}`, { name: f.elements.name.value }); if (!r.ok) return say(errText(r));
      await render(root); return GOM.toast('Saved.');
    }
    if (f.dataset.form === 'auto') {
      const r = await api('PUT', `/api/admin/updates/auto/${f.dataset.order}`, { status: f.elements.status.value || null, note: f.elements.note.value });
      if (!r.ok) return say(errText(r)); editingAuto = null; await render(root); return GOM.toast('Saved.');
    }
    if (f.dataset.form === 'edit') {
      const r = await api('PATCH', `/api/admin/updates/${f.dataset.id}`, { status: f.elements.status.value, note: f.elements.note.value });
      if (!r.ok) return say(errText(r)); editing = null; await render(root); return GOM.toast('Saved.');
    }
  }
  const onInput = (e) => { if (e.target.id === 'updSearch') { search = e.target.value; drawList(); } };
  const onToggle = (e) => { const d = e.target; if (d.id === 'postBox') postOpen = d.open; else if (d.dataset?.acc === 'own') openOwn = d.open; else if (d.dataset?.acc && d.dataset.acc !== 'older') { const id = Number(d.dataset.acc); if (d.open) openOrders.add(id); else openOrders.delete(id); } };
  GOM.registerTab({ id: 'updates', label: 'Updates', async render(el) { await render(el); el.onclick = onClick; el.onchange = onChange; el.onsubmit = onSubmit; el.oninput = onInput; if (!bound) { bound = true; } el.addEventListener('toggle', onToggle, true); } });
})();
