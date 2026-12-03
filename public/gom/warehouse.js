// Warehouse tab: boxes coming in from your proxy. Pick the items that have arrived at the proxy, enter what EMS (and customs) actually charged,
// and the cost is shared between them — EMS by weight, customs by value. Then take the box through en route → arrived → ready to pack.
(function () {
  const { esc, money, api, errText, $, $$ } = GOM;
  let root = null, candidates = [], boxes = [], search = '', selected = new Set(), preview = null, note = '';
  // "No EMS" / "No customs" for THIS box: starts from the item's own standing ticks and can be changed here (kept when the list reloads)
  const excl = new Map();
  const flagsOf = (c) => ({ noEms: excl.get(c.claimId)?.noEms ?? c.noEms, noCustoms: excl.get(c.claimId)?.noCustoms ?? c.noCustoms });
  const exclusionsBody = () => [...selected].map((id) => candidates.find((x) => x.claimId === id)).filter(Boolean).map((c) => ({ claimId: c.claimId, ...flagsOf(c) }));
  const val = (id) => ($(`#${id}`, root) || {}).value || '';
  const num = (id) => Number(val(id)) || 0;

  async function render(el) {
    root = el;
    const [c, b] = await Promise.all([api('GET', '/api/admin/boxes/candidates'), api('GET', `/api/admin/boxes${search ? `?q=${encodeURIComponent(search)}` : ''}`), GOM.loadWhCounts ? GOM.loadWhCounts() : null]);
    candidates = c.json?.candidates || []; boxes = b.json?.boxes || [];
    selected = new Set([...selected].filter((id) => candidates.some((x) => x.claimId === id)));
    draw(); await refreshPreview();
  }

  const STATUS = { shipping_requested: ['warn', 'Shipping requested'], enroute: ['info', 'En route to GOM'], arrived: ['ok', 'Arrived at GOM'] };
  const ITEM = { ready: ['ok', 'Ready to pack'], checking: ['warn', 'Checking parcel'] };

  // The long list of items waiting to be boxed can be FOLDED (it starts folded; the choice is remembered on this device) so the boxes underneath aren't pushed to the bottom. Ticks survive folding.
  const OPEN_KEY = 'sos_wh_items_open';
  let candOpen = (() => { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } })();
  const candSummary = () => `${candOpen ? '▾' : '▸'} ${candidates.length} item${candidates.length === 1 ? '' : 's'} waiting to be boxed${selected.size ? ` · ${selected.size} ticked` : ''}`;
  const syncCandSummary = () => { const b = $('#candToggle', root); if (b) { b.textContent = candSummary(); b.setAttribute('aria-expanded', String(candOpen)); } };
  function candidatesCard() {
    return `<div class="card"><h2>New box</h2>
      <p class="sub">Tick the items going in this box (only items that have arrived at your proxy appear). Enter an exact weight where you have one — items without one share the box's real weight by size.</p>
      ${candidates.length ? `<div class="btn-row" id="candPicks" style="margin:0 0 8px; flex-wrap:wrap; gap:6px"><button class="sm secondary" data-act="cand-all">Select all ${candidates.length}</button>
        ${[...new Set(candidates.map((c) => c.orderTitle))].map((t) => `<button class="sm secondary" data-act="cand-order" data-order="${esc(t)}">Select all in “${esc(t)}” (${candidates.filter((c) => c.orderTitle === t).length})</button>`).join('')}
        <button class="sm secondary" data-act="cand-none">Clear</button></div>` : ''}
      ${candidates.length ? `<div style="margin:0 0 8px"><button type="button" class="ghost" id="candToggle" data-act="toggle-cands" aria-expanded="${candOpen}" aria-controls="candBody" style="font-weight:700">${esc(candSummary())}</button></div>` : ''}
      <div class="scroll" id="candBody" data-cands-body ${candOpen || !candidates.length ? '' : 'hidden'}><table class="grid"><thead><tr><th></th><th>Person</th><th>Item</th><th>Size</th><th>Weight (g)</th><th>Price</th><th>Not charged</th></tr></thead><tbody>
      ${candidates.length ? candidates.map((c) => `<tr data-cand="${c.claimId}"><td><input type="checkbox" data-act="pick" data-id="${c.claimId}" ${selected.has(c.claimId) ? 'checked' : ''}></td>
        <td>@${esc(c.handle)}</td><td>${esc(c.label)} <span class="sub">${esc(c.orderTitle)}</span></td>
        <td><select data-act="size" data-id="${c.claimId}" style="width:auto">${['XS', 'S', 'M', 'L', 'XL'].map((s) => `<option ${s === c.size ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
        <td><input type="number" min="1" step="1" data-act="weight" data-id="${c.claimId}" value="${c.weightG ?? ''}" placeholder="est." ${c.itemWeightG != null && c.ownWeightG == null ? 'data-from-item title="From the item\'s weight — type a different number to give just this one its own"' : ''} style="width:90px${c.itemWeightG != null && c.ownWeightG == null ? '; font-style:italic' : ''}"></td><td>${money(c.price)}</td>
        <td style="white-space:nowrap"><label class="chk" style="display:inline-flex; margin:0 8px 0 0"><input type="checkbox" data-act="noems" data-id="${c.claimId}" ${flagsOf(c).noEms ? 'checked' : ''}> No EMS</label><label class="chk" style="display:inline-flex; margin:0"><input type="checkbox" data-act="nocustoms" data-id="${c.claimId}" ${flagsOf(c).noCustoms ? 'checked' : ''}> No customs</label></td></tr>`).join('')
        : '<tr><td colspan="7" class="muted">Nothing is waiting to be boxed. Items appear here once their pipeline stage is "arrived at proxy / warehouse".</td></tr>'}</tbody></table></div>
      <div class="formgrid" style="margin-top:12px">
        <div><label for="boxEms">EMS total (£) — leave blank if you don't have the quote yet</label><input id="boxEms" type="number" step="0.01" min="0"></div>
        <div><label for="boxDue">EMS &amp; customs due by</label><input id="boxDue" type="date" value="${GOM.inDays(14)}"></div>
        <div><label for="boxCustoms">Customs total (£), if you already know it</label><input id="boxCustoms" type="number" step="0.01" min="0"></div>
        <div><label for="boxWeight">Total box weight (g), optional</label><input id="boxWeight" type="number" min="0" step="1"></div>
        <div><label for="boxTracking">Tracking ID (internal only)</label><input id="boxTracking" maxlength="80"></div></div>
      <div id="boxPreview"></div>
      <div class="btn-row"><button data-act="create">Create box</button><span class="msg" id="boxMsg" hidden></span></div></div>`;
  }

  function previewHtml() {
    if (!selected.size) return '<p class="sub" style="margin-top:12px">Select at least one item above to see the split.</p>';
    if (!preview) return '';
    if (preview.error) return `<p class="msg" style="margin-top:12px">${esc(preview.error)}</p>`;
    return `<div class="scroll"><table class="grid" style="margin-top:12px"><thead><tr><th>Person</th><th>Item</th><th>Weight used</th><th>EMS share</th><th>Customs share</th></tr></thead><tbody>
      ${preview.rows.map((r) => { const c = candidates.find((x) => x.claimId === r.claimId); return `<tr><td>@${esc(c?.handle || '')}</td><td>${esc(r.label)}</td><td>${r.weightUsedG}g${r.estimated ? ' <span class="sub">(est.)</span>' : ''}</td><td>${r.noEms ? '<span class="sub" data-not-charged>not charged</span>' : money(r.emsShare)}</td><td>${r.noCustoms ? '<span class="sub" data-not-charged>not charged</span>' : money(r.customsShare)}</td></tr>`; }).join('')}</tbody></table></div>
      ${preview.note ? `<p class="sub" style="margin-top:6px">${esc(preview.note)}</p>` : ''}`;
  }

  // A box that is EN ROUTE folds to one line — its number and the group orders its items are from (e.g. "Box #21 — This & That Merch, Ateez Golden Hour Part 6") — and opens for everything inside.
  const boxOpen = new Set(), splitOpen = new Set();
  const foldBox = (b, cls = 'info', label = 'En route to GOM') => { const names = [...new Set(b.items.map((i) => i.orderTitle).filter(Boolean))], open = boxOpen.has(b.id) || !!search;
    return `<details class="box-fold" data-box-fold="${b.id}" ${open ? 'open' : ''}><summary><strong>Box #${b.id}</strong> <span class="pill ${cls}">${label}</span> <span class="sub" data-box-orders>— ${names.length ? names.map(esc).join(', ') : 'no items'} · ${b.items.length} item${b.items.length === 1 ? '' : 's'}</span></summary>${boxCard(b)}</details>`; };
  // HOW A BOX'S EMS AND CUSTOMS ARE SPLIT, for a box that is already made: each item's weight (EMS follows weight), its EMS share and customs share (customs follows item value), and the No EMS / No customs ticks.
  // Change a weight or a tick and the new split is previewed straight away (what it was → what it would be); "Apply split" applies it.
  const splitPanel = (b) => {
    const has = b.emsTotal > 0 || b.customsTotal > 0, open = splitOpen.has(b.id);
    const sumE = b.items.reduce((t, i) => t + i.emsShare, 0), sumC = b.items.reduce((t, i) => t + i.customsShare, 0);
    return `<details class="box-split" data-box-split="${b.id}" ${open ? 'open' : ''} style="margin-top:10px"><summary data-split-sum="${b.id}" style="cursor:pointer"><strong style="font-size:.85rem">How the EMS &amp; customs are split</strong> <span class="sub">${has ? `· EMS ${money(sumE)} · customs ${money(sumC)}` : '· nothing to split yet'}</span></summary>
      <p class="sub" style="margin:6px 0">EMS is shared by <strong>weight</strong>, customs by <strong>item value</strong>. Change a weight, or tick <em>No EMS / No customs</em>, to re-share it — you'll see the new amounts before anything is saved.</p>
      <div class="scroll"><table class="grid"><thead><tr><th>Person</th><th>Item</th><th>Weight used (g)</th><th>EMS share</th><th>Customs share</th><th></th></tr></thead><tbody>
      ${b.items.map((i) => `<tr data-split-row="${i.claimId}"><td>@${esc(i.handle)}</td><td>${esc(i.label)}</td><td><input type="number" min="1" step="1" data-split-w="${b.id}" data-claim="${i.claimId}" value="${i.weightUsedG ?? ''}" style="width:90px"></td>
        <td data-split-ems>${i.emsExcluded ? '<span class="sub" data-not-charged>not charged</span>' : money(i.emsShare)}</td><td data-split-customs>${i.customsExcluded ? '<span class="sub" data-not-charged>not charged</span>' : money(i.customsShare)}</td>
        <td style="white-space:nowrap"><label class="chk" style="display:inline-flex; margin:0 8px 0 0"><input type="checkbox" data-split-ne="${b.id}" data-claim="${i.claimId}" ${i.emsExcluded ? 'checked' : ''}> No EMS</label><label class="chk" style="display:inline-flex; margin:0"><input type="checkbox" data-split-nc="${b.id}" data-claim="${i.claimId}" ${i.customsExcluded ? 'checked' : ''}> No customs</label></td></tr>`).join('')}</tbody></table></div>
      <p class="sub" data-split-note="${b.id}" style="margin:6px 0 0"></p>
      <div class="btn-row" style="margin-top:6px"><button class="sm" data-act="split-save" data-id="${b.id}" disabled>Apply split</button><button class="sm secondary" data-act="split-reset" data-id="${b.id}" disabled>Discard changes</button></div></details>`;
  };
  function boxCard(b) {
    const [cls, label] = STATUS[b.status];
    return `<div class="card" data-box="${b.id}" style="background:var(--paper)"><div class="row"><div><strong>Box #${b.id}</strong> <span class="pill ${cls}">${label}</span>
        <div class="sub" style="margin-top:6px">${b.items.map((i) => `@${esc(i.handle)} — ${esc(i.label)}${i.emsExcluded ? ' <span class="pill" data-no-ems>no EMS</span>' : ''}${i.customsExcluded ? ' <span class="pill" data-no-customs>no customs</span>' : ''}${i.itemStatus && ITEM[i.itemStatus] ? ` <span class="pill ${ITEM[i.itemStatus][0]}">${ITEM[i.itemStatus][1]}</span>` : ''} <button type="button" class="ghost sm" data-act="box-remove" data-id="${b.id}" data-claim="${i.claimId}" data-handle="${esc(i.handle)}" data-label="${esc(i.label)}" title="It wasn't in this box — take it out">remove</button>`).join(' · ')}</div>
        <div class="sub">${b.emsTotal > 0 ? `EMS total: ${money(b.emsTotal)}` : '<span class="pill warn" data-ems-waiting>EMS: waiting for the quote</span>'}${b.totalWeightG ? ` · Box weight: ${b.totalWeightG}g` : ''}${b.customsTotal > 0 ? ` · Customs total: ${money(b.customsTotal)}` : ' · Customs: not added yet'}</div>
        ${splitPanel(b)}</div>
      <div class="btn-row" style="margin:0">${b.status === 'shipping_requested' ? `<button class="sm" data-act="enroute" data-id="${b.id}" ${b.emsTotal > 0 ? '' : 'disabled title="Add the EMS total first"'}>Mark en route</button>` : ''}${b.status === 'enroute' ? `<button class="sm" data-act="arrived" data-id="${b.id}">Mark arrived</button>` : ''}${b.status !== 'arrived' ? `<button class="sm secondary" data-act="undo" data-id="${b.id}">Undo box</button>` : ''}</div></div>
      ${b.status === 'arrived' ? `<div style="margin-top:12px; padding-top:12px; border-top:1px solid var(--line)"><strong style="font-size:.85rem">Mark ready to pack</strong>
        <p class="sub">Untick anything that isn't actually fine before saving — those stay at "checking parcel" instead of moving on.</p>
        ${b.items.map((i) => `<label class="chk" style="display:flex; margin-bottom:6px"><input type="checkbox" data-ready="${b.id}" data-claim="${i.claimId}" ${i.itemStatus !== 'checking' ? 'checked' : ''}> @${esc(i.handle)} — ${esc(i.label)}</label>`).join('')}
        <button class="sm" data-act="ready" data-id="${b.id}">Save ready-to-pack selections</button></div>` : ''}
      <div class="formgrid" style="margin-top:12px; align-items:end"><div><label>Tracking ID (internal only)</label><input data-track="${b.id}" value="${esc(b.trackingId || '')}" placeholder="not yet known" maxlength="80"></div>
        <div><button class="sm secondary" data-act="track" data-id="${b.id}">Save</button></div>
        <div><label>${b.emsTotal > 0 ? 'Update EMS total (£)' : 'Add EMS total (£)'}</label><input type="number" step="0.01" min="0" data-ems="${b.id}" value="${b.emsTotal > 0 ? b.emsTotal : ''}" placeholder="e.g. 32.00"></div>
        <div><label>EMS due by</label><input type="date" data-ems-due="${b.id}" value="${GOM.inDays(14)}"></div>
        <div><button class="sm secondary" data-act="ems" data-id="${b.id}">${b.emsTotal > 0 ? 'Update' : 'Apply'} EMS split</button></div>
        <div><label>${b.customsTotal > 0 ? 'Update customs total (£)' : 'Add customs total (£)'}</label><input type="number" step="0.01" min="0" data-customs="${b.id}" value="${b.customsTotal > 0 ? b.customsTotal : ''}" placeholder="e.g. 14.50"></div>
        <div><label>Customs due by</label><input type="date" data-customs-due="${b.id}" value="${GOM.inDays(14)}"></div>
        <div><button class="sm secondary" data-act="customs" data-id="${b.id}">${b.customsTotal > 0 ? 'Update' : 'Apply'} customs split</button></div></div></div>`;
  }

  // THE FIVE SUB-TABS of the Warehouse (the first two — Unordered, Incoming — are drawn by incoming.js): ARRIVED = items waiting to be boxed + boxes being made; ENROUTE = boxes on their way (folded to a line);
  // ON HAND = boxes that have arrived: "To check" first (the ready-to-pack checklist), then "Checked and ready" (the archive, folded to a line each).
  const searchBox = () => `<input id="boxSearch" placeholder="Search box #, tracking, person or item" value="${esc(search)}" style="max-width:280px">`;
  const none = (text) => `<p class="muted" style="margin:10px 0 0">${search ? 'No boxes match that search.' : text}</p>`;
  function makingCard() {
    const list = boxes.filter((b) => b.status === 'shipping_requested');
    return `<div class="card" data-boxes-making><div class="row"><h2 style="margin:0">Boxes being made</h2>${searchBox()}</div><p class="sub" style="margin:6px 0 0">Created, but not yet marked en route.</p>${list.length ? '' : none('No boxes waiting to go — create one above.')}<div style="margin-top:10px">${list.map(boxCard).join('')}</div></div>`;
  }
  function enrouteCard() {
    const list = boxes.filter((b) => b.status === 'enroute');
    return `<div class="card" data-boxes-enroute><div class="row"><h2 style="margin:0">En route to you</h2>${searchBox()}</div>${list.length ? '' : none('No boxes are on their way.')}<div style="margin-top:10px">${list.map((b) => foldBox(b)).join('')}</div></div>`;
  }
  function onHandCard() {
    const toCheck = boxes.filter((b) => b.status === 'arrived' && !b.archived), done = boxes.filter((b) => b.archived);
    return `<div class="card" data-boxes-to-check><div class="row"><h2 style="margin:0">To check${toCheck.length ? ` (${toCheck.length})` : ''}</h2>${searchBox()}</div><p class="sub" style="margin:6px 0 0">Arrived at you. Tick off what's fine and save — anything unticked stays at “checking parcel”.</p>${toCheck.length ? '' : none('Nothing to check.')}<div style="margin-top:10px">${toCheck.map(boxCard).join('')}</div></div>
      <div class="card" data-boxes-checked><h2 style="margin:0">Checked and ready (${done.length})</h2><p class="sub" style="margin:6px 0 0">Fully checked and on hand — kept for reference.</p>${done.length ? '' : none('Nothing here yet.')}<div style="margin-top:10px">${done.map((b) => foldBox(b, 'ok', 'On hand')).join('')}</div></div>`;
  }

  function draw() {
    root.querySelectorAll('details[data-box-fold]').forEach((d) => { const id = Number(d.dataset.boxFold); if (d.open) boxOpen.add(id); else if (!search) boxOpen.delete(id); });          // which en-route boxes were open, across redraws
    const keep = { ems: val('boxEms'), due: val('boxDue'), customs: val('boxCustoms'), weight: val('boxWeight'), track: val('boxTracking'), q: search };
    if (!GOM.whView || GOM.whView === 'boxes') GOM.whView = 'arrived';                      // the Warehouse opens on Arrived: what is ready to box
    const view = GOM.whView;
    root.innerHTML = `<h1 style="margin:18px 0 10px">Warehouse</h1>${GOM.whSwitch ? GOM.whSwitch(view) : ''}${view === 'arrived' ? candidatesCard() + makingCard() : view === 'enroute' ? enrouteCard() : onHandCard()}`;
    if (view === 'arrived') {
      $('#boxEms', root).value = keep.ems; $('#boxDue', root).value = keep.due || GOM.inDays(14); $('#boxCustoms', root).value = keep.customs; $('#boxWeight', root).value = keep.weight; $('#boxTracking', root).value = keep.track;
      $('#boxPreview', root).innerHTML = previewHtml();
    }
  }

  async function refreshPreview() {
    syncCandSummary();
    if (!selected.size) { preview = null; const el = $('#boxPreview', root); if (el) el.innerHTML = previewHtml(); return; }
    const r = await api('POST', '/api/admin/boxes/preview', { claimIds: [...selected], emsTotal: num('boxEms'), customsTotal: num('boxCustoms'), totalWeightG: Math.round(num('boxWeight')), exclusions: exclusionsBody() });
    preview = r.ok ? r.json : { error: errText(r) };
    const el = $('#boxPreview', root); if (el) el.innerHTML = previewHtml();
  }
  const msg = (t, ok) => { const m = $('#boxMsg', root); m.textContent = t; m.className = `msg${ok ? ' ok' : ''}`; m.hidden = false; };

  // Live preview of an edited split on a made box: read the box's inputs, ask the server what the new split would be, and show it (was → would be).
  async function splitPreview(bid) {
    const box = $(`[data-box-split="${bid}"]`, root); if (!box) return;
    const items = $$('tr[data-split-row]', box).map((tr) => { const cid = Number(tr.dataset.splitRow), w = Number($('[data-split-w]', tr).value); return { claimId: cid, ...(w > 0 ? { weightG: Math.round(w) } : {}), noEms: $('[data-split-ne]', tr).checked, noCustoms: $('[data-split-nc]', tr).checked }; });
    const note = $(`[data-split-note="${bid}"]`, box), save = $(`[data-act="split-save"]`, box), reset = $(`[data-act="split-reset"]`, box);
    const r = await api('POST', `/api/admin/boxes/${bid}/resplit`, { preview: true, items });
    if (!r.ok) { note.textContent = errText(r); save.disabled = true; reset.disabled = false; return; }
    let changed = 0;
    for (const row of r.json.rows) {
      const tr = $(`tr[data-split-row="${row.claimId}"]`, box), was = (a, b2, ex) => (ex ? '<span class="sub" data-not-charged>not charged</span>' : `${Math.abs(a - b2) > 0.004 ? `<span class="sub" data-was style="text-decoration:line-through">${money(b2)}</span> ` : ''}${money(a)}`);
      $('[data-split-ems]', tr).innerHTML = was(row.emsShare, row.oldEmsShare, row.noEms); $('[data-split-customs]', tr).innerHTML = was(row.customsShare, row.oldCustomsShare, row.noCustoms);
      if (Math.abs(row.emsShare - row.oldEmsShare) > 0.004 || Math.abs(row.customsShare - row.oldCustomsShare) > 0.004) changed += 1;
    }
    note.textContent = changed ? `${changed} item${changed === 1 ? '' : 's'} would change. Anyone who has already paid more than their new share gets the difference back as credit.` : 'No change to the amounts.';
    save.disabled = false; reset.disabled = false;
  }

  async function onClick(e) {
    const sum = e.target.closest?.('summary[data-split-sum]'); if (sum) { const bid = Number(sum.dataset.splitSum); splitOpen.has(bid) ? splitOpen.delete(bid) : splitOpen.add(bid); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, id = Number(b.dataset.id);
    if (act === 'box-remove') { if (await GOM.removeItem({ kind: 'box', id, claimId: Number(b.dataset.claim), label: b.dataset.label, handle: b.dataset.handle })) await render(root); return; }
    if (act === 'wh-view') { GOM.whView = b.dataset.view; return GOM.showTab('warehouse'); }
    if (act === 'toggle-cands') { candOpen = !candOpen; try { localStorage.setItem(OPEN_KEY, candOpen ? '1' : '0'); } catch { /* ignore */ } const body = $('#candBody', root); if (body) body.hidden = !candOpen; return syncCandSummary(); }
    if (act === 'cand-all' || act === 'cand-order' || act === 'cand-none') {       // tick every item, every item in one group order, or none
      for (const c of candidates) {
        if (act === 'cand-none') selected.delete(c.claimId);
        else if (act === 'cand-all' || c.orderTitle === b.dataset.order) selected.add(c.claimId);
      }
      $$('input[data-act="pick"]', root).forEach((i) => { i.checked = selected.has(Number(i.dataset.id)); });
      return refreshPreview();
    }
    if (act === 'create') {
      if (!selected.size) return msg('Select at least one item first.');
      const hadCustoms = num('boxCustoms') > 0, num_ems = num('boxEms') > 0;                          // read before the form is cleared
      const r = await api('POST', '/api/admin/boxes', { claimIds: [...selected], dueDate: val('boxDue') || GOM.inDays(14), emsTotal: num('boxEms') || undefined, customsTotal: num('boxCustoms'), totalWeightG: Math.round(num('boxWeight')), trackingId: val('boxTracking'), exclusions: exclusionsBody() });
      if (!r.ok) return msg(errText(r));
      for (const id of selected) excl.delete(id);
      selected.clear(); preview = null;
      ['boxEms', 'boxCustoms', 'boxWeight', 'boxTracking'].forEach((i) => { $(`#${i}`, root).value = ''; });
      await render(root); GOM.refreshBadges();
      return msg(`Box #${r.json.id} created — ${r.json.items} item${r.json.items === 1 ? '' : 's'} marked "shipping requested"${num_ems ? ` and their EMS${hadCustoms ? '/customs' : ''} added` : ' — waiting for the EMS quote (add it on the box when you have it)'}.`, true);
    }
    if (act === 'enroute' || act === 'arrived') { const r = await api('POST', `/api/admin/boxes/${id}/${act}`, {}); await render(root); return GOM.toast(r.ok ? (act === 'arrived' ? 'Marked arrived.' : 'Marked en route.') : errText(r), !r.ok); }
    if (act === 'undo') {
      const ok = await GOM.confirm(`Undo box #${id}?\n\nIts items go back to "arrived at proxy / warehouse", the EMS and customs it added come off again (anything already paid towards them is returned to each person as credit), and the box record is deleted.`, { ok: 'Undo the box', cancel: 'Keep it' });
      if (!ok) return;
      const r = await api('DELETE', `/api/admin/boxes/${id}`); await render(root); GOM.refreshBadges();
      return GOM.toast(r.ok ? `Box #${id} undone.` : errText(r), !r.ok);
    }
    if (act === 'ready') {
      const boxes_ = $$(`input[data-ready="${id}"]`, root);
      const r = await api('POST', `/api/admin/boxes/${id}/ready`, { ready: boxes_.filter((x) => x.checked).map((x) => Number(x.dataset.claim)), checking: boxes_.filter((x) => !x.checked).map((x) => Number(x.dataset.claim)) });
      await render(root); return GOM.toast(r.ok ? 'Saved.' : errText(r), !r.ok);
    }
    if (act === 'split-reset') { await render(root); return; }
    if (act === 'split-save') {
      const box = $(`[data-box-split="${id}"]`, root);
      const items = $$('tr[data-split-row]', box).map((tr) => { const w = Number($('[data-split-w]', tr).value); return { claimId: Number(tr.dataset.splitRow), ...(w > 0 ? { weightG: Math.round(w) } : {}), noEms: $('[data-split-ne]', tr).checked, noCustoms: $('[data-split-nc]', tr).checked }; });
      const ok = await GOM.confirm(`Apply this split to box #${id}?\n\nThe new EMS and customs amounts are charged to each person; anyone who has already paid more than their new share gets the difference back as credit.`, { ok: 'Apply split' });
      if (!ok) return;
      const r = await api('POST', `/api/admin/boxes/${id}/resplit`, { items }); await render(root);
      return GOM.toast(r.ok ? 'Split saved.' : errText(r), !r.ok);
    }
    if (act === 'track') { const r = await api('PATCH', `/api/admin/boxes/${id}`, { trackingId: $(`input[data-track="${id}"]`, root).value }); await render(root); return GOM.toast(r.ok ? 'Tracking saved.' : errText(r), !r.ok); }
    if (act === 'ems') {
      const total = Number($(`input[data-ems="${id}"]`, root).value) || 0;
      if (!(total > 0)) return GOM.alert('Enter an EMS total first.');
      const ok = await GOM.confirm(`Set the EMS total for box #${id} to ${money(total)}?\n\nIt's shared across the items by weight (items marked "no EMS" are left out). Each person's EMS charge is added or recalculated; anyone who has already paid more than a new share gets the difference back as credit.`, { ok: 'Apply EMS' });
      if (!ok) return;
      const r = await api('POST', `/api/admin/boxes/${id}/ems`, { emsTotal: total, dueDate: $(`[data-ems-due="${id}"]`, root)?.value || GOM.inDays(14) }); await render(root);
      return GOM.toast(r.ok ? 'EMS applied.' : errText(r), !r.ok);
    }
    if (act === 'customs') {
      const total = Number($(`input[data-customs="${id}"]`, root).value) || 0;
      if (!(total > 0)) return GOM.alert('Enter a customs total first.');
      const ok = await GOM.confirm(`Set the customs total for box #${id} to ${money(total)}?\n\nIt's shared across the items by their value (items marked \"no customs\" are left out). Each person's customs charge is recalculated; anyone who has already paid more than their new share gets the difference back as credit.`, { ok: 'Apply customs' });
      if (!ok) return;
      const r = await api('POST', `/api/admin/boxes/${id}/customs`, { customsTotal: total, dueDate: $(`[data-customs-due="${id}"]`, root)?.value || GOM.inDays(14) }); await render(root);
      return GOM.toast(r.ok ? 'Customs applied.' : errText(r), !r.ok);
    }
  }

  async function onChange(e) {
    const t = e.target, act = t.dataset.act;
    if (t.dataset.splitW !== undefined || t.dataset.splitNe !== undefined || t.dataset.splitNc !== undefined) return splitPreview(Number(t.dataset.splitW ?? t.dataset.splitNe ?? t.dataset.splitNc));
    if (act === 'pick') { t.checked ? selected.add(Number(t.dataset.id)) : selected.delete(Number(t.dataset.id)); return refreshPreview(); }
    if (act === 'noems' || act === 'nocustoms') {                                         // for THIS box only
      const id = Number(t.dataset.id), c = candidates.find((x) => x.claimId === id); if (!c) return;
      excl.set(id, { ...flagsOf(c), [act === 'noems' ? 'noEms' : 'noCustoms']: t.checked }); return refreshPreview();
    }
    if (act === 'size' || act === 'weight') {
      const body = act === 'size' ? { sizeBucket: t.value } : { weightG: t.value ? Math.round(Number(t.value)) : null };
      const r = await api('PATCH', `/api/admin/claims/${t.dataset.id}`, body);
      if (!r.ok) GOM.toast(errText(r), true);
      const c = await api('GET', '/api/admin/boxes/candidates'); candidates = c.json?.candidates || candidates; draw(); return refreshPreview();
    }
  }
  const onInput = (e) => {
    if (['boxEms', 'boxCustoms', 'boxWeight'].includes(e.target.id)) refreshPreview();
    if (e.target.id === 'boxSearch') { search = e.target.value.trim(); clearTimeout(onInput.t); onInput.t = setTimeout(async () => { const r = await api('GET', `/api/admin/boxes?q=${encodeURIComponent(search)}`); boxes = r.json?.boxes || []; const pos = e.target.selectionStart; draw(); const s = $('#boxSearch', root); s.focus(); s.setSelectionRange(pos, pos); await refreshPreview(); }, 120); }
  };

  GOM.registerTab({
    id: 'warehouse', label: 'Warehouse',
    badgeCount: async () => ((await api('GET', '/api/admin/boxes/candidates')).json?.candidates || []).length,
    async render(el) { if ((GOM.whView === 'unordered' || GOM.whView === 'incoming') && GOM.incoming) return GOM.incoming.render(el); await render(el); el.onclick = onClick; el.onchange = onChange; el.oninput = onInput; },
  });
})();
