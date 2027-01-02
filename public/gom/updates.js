// Updates tab: post how a group order (or one item in it) is getting on — joiners read it on the Updates page, the order page and My orders; optionally email the people with a claim on it.
(function () {
  const { esc, api, errText, $ } = GOM;
  let root = null, editingAuto = null, ups = [], autos = [], statuses = [], orders = [], editing = null, orderSel = '';
  const when = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const statusOptions = (sel) => statuses.map((s) => `<option value="${s.key}" ${s.key === sel ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
  const itemOptions = () => { const o = orders.find((x) => String(x.id) === String(orderSel)); return `<option value="">The whole group order</option>${(o?.items || []).map((i) => `<option value="${i.id}">${esc(i.title)}</option>`).join('')}`; };

  const postCard = () => `<div class="card"><h2 style="margin-top:0">Post an update</h2>
    <form data-form="post"><div class="formgrid">
      <div><label>Group order</label><select name="orderId" required><option value="">Choose…</option>${orders.map((o) => `<option value="${o.id}" ${String(o.id) === String(orderSel) ? 'selected' : ''}>${esc(o.title)}</option>`).join('')}</select></div>
      <div><label>About <span class="sub">(optional)</span></label><select name="itemId">${itemOptions()}</select></div>
      <div><label>Status</label><select name="status">${statusOptions('waiting_supplier')}</select></div>
      <div class="full"><label>Note <span class="sub">(optional — e.g. "the supplier says the photocards ship next week")</span></label><textarea name="note" rows="2" maxlength="1000"></textarea></div>
      <div class="full"><label class="chk" style="display:flex; gap:8px; align-items:center"><input type="checkbox" name="email"> Also email the people who have a claim on it <span class="sub">(only those with emails on)</span></label></div>
    </div><p class="msg" data-msg hidden></p><div class="btn-row"><button type="submit">Post update</button></div></form></div>`;

  const autoCard = (u) => editingAuto === u.orderId
    ? `<div class="card" data-auto="${u.orderId}" style="margin:10px 0"><strong>${esc(u.orderTitle)}</strong><form data-form="auto" data-order="${u.orderId}" style="margin-top:8px"><div class="formgrid">
        <div><label>Status</label><select name="status"><option value="">Automatic${u.derivedStatus ? ` (now: ${esc(statuses.find((x) => x.key === u.derivedStatus)?.label || '')})` : ''}</option>${statusOptions(u.moved ? u.status : '')}</select></div>
        <div class="full"><label>Your note <span class="sub">(optional — shown with the update)</span></label><textarea name="note" rows="2" maxlength="1000">${esc(u.note || '')}</textarea></div></div><p class="msg" data-msg hidden></p>
        <div class="btn-row"><button type="submit" class="sm">Save</button><button type="button" class="sm secondary" data-act="cancel-auto">Cancel</button></div></form></div>`
    : `<div class="card" data-auto="${u.orderId}" style="margin:10px 0"><strong>${esc(u.orderTitle)}</strong> <span class="pill">${esc(u.label)}</span>${u.moved ? ' <span class="sub">(set by you)</span>' : ''}
        <div class="sub">${when(u.at)}${u.detail ? ` · ${esc(u.detail)}` : ''}</div>${u.note ? `<div style="white-space:pre-wrap; margin-top:4px">${esc(u.note)}</div>` : ''}
        <div class="btn-row" style="margin:6px 0 0"><button class="sm secondary" data-act="edit-auto" data-order="${u.orderId}">Add a note / change status</button>${u.moved || u.note ? `<button class="sm secondary" data-act="reset-auto" data-order="${u.orderId}">Back to automatic</button>` : ''}
        <button class="sm secondary" data-act="hide-auto" data-order="${u.orderId}" title="Stop showing automatic updates for this whole group order — you write its updates yourself">Hide from automatic updates</button></div></div>`;

  const row = (u) => editing === u.id
    ? `<div class="card" data-up="${u.id}" style="margin:10px 0"><form data-form="edit" data-id="${u.id}"><div class="formgrid"><div><label>Status</label><select name="status">${statusOptions(u.status)}</select></div>
        <div class="full"><label>Note</label><textarea name="note" rows="2" maxlength="1000">${esc(u.note || '')}</textarea></div></div><p class="msg" data-msg hidden></p>
        <div class="btn-row"><button type="submit" class="sm">Save</button><button type="button" class="sm secondary" data-act="cancel-edit">Cancel</button></div></form></div>`
    : `<div class="card" data-up="${u.id}" style="margin:10px 0"><div class="row"><div class="grow"><strong>${esc(u.itemTitle ? `${u.itemTitle}` : u.orderTitle)}</strong> <span class="pill">${esc(u.label)}</span>
        <div class="sub">${u.itemTitle ? `${esc(u.orderTitle)} · ` : ''}${when(u.at)}${u.editedAt ? ' · edited' : ''}${u.emailed ? ` · emailed ${u.emailed}` : ''}</div>
        ${u.note ? `<div style="white-space:pre-wrap; margin-top:4px">${esc(u.note)}</div>` : ''}</div>
        <div class="btn-row" style="margin:0"><button class="sm secondary" data-act="edit" data-id="${u.id}">Edit</button><button class="sm secondary" data-act="delete" data-id="${u.id}">Delete</button></div></div></div>`;

  async function render(el) {
    root = el;
    const [l, o] = await Promise.all([api('GET', '/api/admin/updates'), api('GET', '/api/admin/updates/options')]);
    ups = l.json?.updates || []; autos = l.json?.auto || []; statuses = l.json?.statuses || statuses; orders = o.json?.orders || [];
    draw();
  }
  const draw = () => { root.innerHTML = `<h1 style="margin:18px 0 6px">Updates</h1><p class="sub" style="margin-top:0">Tell joiners how an order is getting on. They show on the public <a href="/updates.html" target="_blank" rel="noopener">Updates page</a>, on the group order, and in My orders for people with a claim on it.</p>${postCard()}
    <h2 style="margin:18px 0 0">Automatic <span class="sub">— from your item stages, nothing to do</span></h2>${autos.length ? `<p class="sub" style="margin:0">One per group order, from your item stages. Joiners see these until everything in the order is on hand. Add a note, or move the status on yourself.</p>${autos.map(autoCard).join('')}` : '<p class="muted">Nothing at the moment — no confirmed items are ordered or waiting to be collected.</p>'}
    ${orders.some((o) => o.hideAuto) ? `<div class="card" data-auto-hidden style="margin:10px 0"><strong>Hidden from automatic updates</strong><div class="sub">You write these by hand; your own posted updates still show.</div>${orders.filter((o) => o.hideAuto).map((o) => `<div class="row" style="margin-top:6px"><span class="grow">${esc(o.title)}</span><button class="sm secondary" data-act="show-auto" data-order="${o.id}">Show again</button></div>`).join('')}</div>` : ''}
    <h2 style="margin:18px 0 0">Posted</h2>${ups.length ? ups.map(row).join('') : '<p class="muted">Nothing posted yet.</p>'}`; };

  async function onChange(e) { if (e.target.name === 'orderId' && e.target.form?.dataset.form === 'post') { orderSel = e.target.value; const sel = e.target.form.elements.itemId; sel.innerHTML = itemOptions(); } }
  async function onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b) return; const act = b.dataset.act;
    if (act === 'hide-auto' || act === 'show-auto') {
      const r = await api('PUT', `/api/admin/updates/auto-hidden/${b.dataset.order}`, { hidden: act === 'hide-auto' }); if (!r.ok) return GOM.toast(errText(r), true);
      await render(root); return GOM.toast(act === 'hide-auto' ? 'Hidden — write that order\'s updates yourself.' : 'Showing its automatic updates again.');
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
      const orderId = Number(f.elements.orderId.value); if (!orderId) return say('Choose the group order it is about.');
      const r = await api('POST', '/api/admin/updates', { orderId, itemId: f.elements.itemId.value ? Number(f.elements.itemId.value) : null, status: f.elements.status.value, note: f.elements.note.value, email: f.elements.email.checked });
      if (!r.ok) return say(errText(r));
      await render(root); return GOM.toast(`Posted.${f.elements.email.checked ? ` Emailed ${r.json.emailed}.` : ''}`);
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
  GOM.registerTab({ id: 'updates', label: 'Updates', async render(el) { await render(el); el.onclick = onClick; el.onchange = onChange; el.onsubmit = onSubmit; } });
})();
