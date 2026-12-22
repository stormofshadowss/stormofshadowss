// "Sourcing requests": ask the GOM to find something — a link, a name and/or up to 3 photos — and see what became of each request.
(function () {
  const { esc, api, errText } = SITE;
  const MAX_PHOTOS = 3;
  const STATUS = { open: '<span class="pill warn">waiting</span>', found: '<span class="pill ok">found</span>', cannot: '<span class="pill">couldn\'t source it</span>' };
  const money = (n) => `£${Number(n).toFixed(2)}`;

  const upload = async (id, file) => {
    const bytes = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsArrayBuffer(file); });
    const r = await fetch(`/api/my/sourcing/${id}/photos`, { method: 'PUT', headers: { 'X-Requested-With': 'sos', 'Content-Type': file.type || 'application/octet-stream' }, body: new Uint8Array(bytes) });
    let json = null; try { json = await r.json(); } catch { /* no body */ }
    return { ok: r.ok, status: r.status, json, text: json?.error || '' };
  };

  const row = (r) => `<div class="card" data-sr-row="${r.id}" style="margin:10px 0">
    <div class="row"><div class="grow"><strong>${esc(r.name || (r.link ? 'A link' : 'A photo'))}</strong> ${STATUS[r.status] || ''}
      ${r.link ? `<div class="sub"><a href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${esc(r.link.length > 70 ? `${r.link.slice(0, 70)}…` : r.link)}</a></div>` : ''}
      ${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}</div>
      ${r.status === 'open' ? `<button class="sm secondary" data-sr-withdraw="${r.id}">Take back</button>` : ''}</div>
    ${r.photos.length ? `<div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px">${r.photos.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.thumb)}" alt="Photo you sent" style="height:84px; border-radius:8px; border:1px solid var(--line)"></a>`).join('')}</div>` : ''}
    ${r.status === 'found' ? `<div style="margin-top:10px; padding:10px 12px; border:1.5px solid var(--ok-line, var(--line)); border-radius:8px" data-sr-result><strong>Found it.</strong>${r.resultPrice !== null ? ` ${money(r.resultPrice)}` : ''}
        ${r.resultNote ? `<div>${esc(r.resultNote)}</div>` : ''}${r.resultUrl ? `<div><a href="${esc(r.resultUrl)}" target="_blank" rel="noopener noreferrer">Open the link</a></div>` : ''}</div>` : ''}
    ${r.status === 'cannot' ? `<div class="sub" style="margin-top:8px" data-sr-result>${r.resultNote ? esc(r.resultNote) : 'The GOM couldn\'t source this one.'}</div>` : ''}</div>`;

  SITE.views.sourcing = async (view) => {
    const S = SITE.my;
    let list = [];
    const load = async () => { const r = await api('GET', '/api/my/sourcing'); list = r.json?.requests || []; };
    const draw = (msg = '') => {
      view.innerHTML = `${S.crumb}<h1 style="margin:4px 0 6px">Sourcing requests</h1>
        <p class="muted">Looking for something you can't find? Send a link, a name and/or up to ${MAX_PHOTOS} photos and the GOM will try to source it. ${S.notify?.enabled ? 'You\'ll get an email when she answers.' : 'Turn on email notifications if you want an email when she answers.'}</p>
        <div class="card"><form data-sr-form>
          <label for="sr-name">What is it? <span class="sub">(a name or description)</span></label><input id="sr-name" name="name" maxlength="160" autocomplete="off" placeholder="e.g. Skzoo plush, Hyunjin, 2024 pop-up edition">
          <label for="sr-link">A link <span class="sub">(optional)</span></label><input id="sr-link" name="link" maxlength="1000" autocomplete="off" inputmode="url" placeholder="https://…">
          <label for="sr-photos">Photos <span class="sub">(optional, up to ${MAX_PHOTOS})</span></label><input id="sr-photos" name="photos" type="file" accept="image/*" multiple>
          <label for="sr-note">Anything else the GOM should know? <span class="sub">(size, colour, how many, a budget…)</span></label><textarea id="sr-note" name="note" rows="3" maxlength="1000" style="width:100%"></textarea>
          <div class="btn-row"><button type="submit">Send request</button></div><p class="msg" data-sr-msg ${msg ? '' : 'hidden'}>${esc(msg)}</p></form></div>
        <h2 style="margin:18px 0 4px">Your requests</h2>
        ${list.length ? list.map(row).join('') : '<p class="muted" data-sr-empty>Nothing yet.</p>'}`;
    };
    await load(); draw();

    view.onsubmit = async (e) => {
      const form = e.target.closest('form[data-sr-form]'); if (!form) return;
      e.preventDefault();
      const msg = form.querySelector('[data-sr-msg]'), btn = form.querySelector('button[type="submit"]');
      const say = (t) => { msg.textContent = t; msg.className = 'msg'; msg.hidden = !t; };
      const files = [...form.elements.photos.files];
      if (files.length > MAX_PHOTOS) return say(`Up to ${MAX_PHOTOS} photos, please.`);
      if (!form.elements.name.value.trim() && !form.elements.link.value.trim() && !files.length) return say('Add a link, a name, or a photo of what you\'re after.');
      btn.disabled = true; say('');
      const r = await api('POST', '/api/my/sourcing', { handle: S.one?.() || undefined, name: form.elements.name.value, link: form.elements.link.value, note: form.elements.note.value, withPhotos: files.length > 0 });
      if (!r.ok) { btn.disabled = false; return say(errText(r)); }
      for (const f of files) {
        const u = await upload(r.json.id, f);
        if (!u.ok) { await api('DELETE', `/api/my/sourcing/${r.json.id}`); btn.disabled = false; return say(`${u.text || 'A photo couldn\'t be uploaded.'} Your request wasn't sent — please try again.`); }
      }
      await load(); draw(); SITE.toast('Sent — the GOM will take a look.');
    };
    view.onclick = async (e) => {
      const b = e.target.closest('[data-sr-withdraw]'); if (!b) return;
      const r = await api('DELETE', `/api/my/sourcing/${b.dataset.srWithdraw}`);
      if (!r.ok) return SITE.toast(errText(r), true);
      await load(); draw(); SITE.toast('Request taken back.');
    };
  };
})();
