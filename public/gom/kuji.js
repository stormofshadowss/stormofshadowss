// Kuji tab: paid pulls (one claim each, in the order people claimed) — after you draw, record what each won; and extra pulls — their prizes become ordinary items people can claim.
(function () {
  const { esc, api, errText, $, $$ } = GOM;
  let root = null, kujis = [], current = null, pulls = [], stock = [], extraRows = 3;

  async function load(id) {
    current = id ? Number(id) : (current && kujis.some((k) => k.id === current) ? current : kujis[0]?.id || null);
    pulls = current ? (await api('GET', `/api/admin/kuji/${current}/pulls`)).json?.pulls || [] : [];
    stock = current ? (await api('GET', `/api/admin/kuji/${current}/stock`)).json?.extras || [] : [];
  }
  const item = () => kujis.find((k) => k.id === current);

  const prizeText = (k) => (k.prizes || []).map((x) => `${x.tier}: ${x.name}`).join('\n');
  // a prize picker: pick from the list (sets the tier and name), or "Something else" to type one
  const picker = (k, tier, name) => {
    const list = k.prizes || []; if (!list.length) return '';
    const at = list.findIndex((x) => x.tier === (tier || '') && x.name === (name || ''));
    const other = (tier || name) && at < 0;
    const tiers = [...new Set(list.map((x) => x.tier))];
    return `<select data-f="pick" aria-label="Prize"><option value="">— choose a prize —</option>${tiers.map((t) => `<optgroup label="Tier ${esc(t)}">${list.map((x, i) => (x.tier === t ? `<option value="${i}" ${i === at ? 'selected' : ''}>${esc(x.name)}</option>` : '')).join('')}</optgroup>`).join('')}<option value="other" ${other ? 'selected' : ''}>Something else…</option></select>`;
  };
  const showTyped = (k, tr) => { const sel = $('[data-f="pick"]', tr); const typed = !sel || sel.value === 'other'; $$('[data-typed]', tr).forEach((e) => { e.hidden = !typed; }); };

  function draw() {
    const k = item();
    root.innerHTML = `<h1 style="margin:18px 0 10px">Kuji</h1>
      ${!kujis.length ? '<p class="muted" data-empty>No kuji yet — on a group order choose <strong>Add item → Type → Kuji pulls (priced per pull)</strong>.</p>' : `
      <div class="card"><label>Which kuji?</label><select id="kujiPick">${kujis.map((x) => `<option value="${x.id}" ${x.id === current ? 'selected' : ''}>${esc(x.orderTitle)} — ${esc(x.title)}</option>`).join('')}</select>
        <div class="sub" style="margin-top:6px">£${k.price.toFixed(2)} per pull · ${pulls.length} pull${pulls.length === 1 ? '' : 's'} claimed${k.tiers.length ? ` · prizes: ${esc(k.tiers.join(', '))}` : ''}${k.lastOne ? ` · Last One: ${esc(k.lastOne)}` : ''}</div></div>
      <div class="card" data-prizelist style="margin-top:12px"><h2 style="margin:0 0 4px">Prize list</h2>
        <p class="sub" style="margin-top:0">One prize per line as <strong>Tier: Prize</strong> (e.g. “D: Bang Chan photocard”). Once it's saved you pick from it below instead of typing.</p>
        <textarea data-prizes rows="${Math.min(14, Math.max(4, (k.prizes || []).length + 1))}" maxlength="6000" placeholder="A: Signed polaroid&#10;B: Hoodie&#10;C: Skzoo keyring">${esc(prizeText(k))}</textarea>
        <p class="msg" data-pmsg hidden></p><div class="btn-row"><button class="secondary" data-act="save-prizes">Save prize list</button></div></div>
      <div class="card" data-pulls style="margin-top:12px"><h2 style="margin:0 0 4px">Paid pulls — record what each one won</h2>
        <p class="sub" style="margin-top:0">One row per pull, in the order people claimed. Tick <strong>Last One</strong> on the pull that drew the final ticket. A prize you enter here names that claim, so people see it in My orders and it ships like any item. Leave a row empty to clear it.</p>
        ${pulls.length ? `<datalist id="kujiTiers">${k.tiers.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
        <div class="tablewrap"><table><thead><tr><th>#</th><th>Who</th><th>Tier</th><th>Prize</th><th>Last One</th></tr></thead><tbody>${pulls.map((p) => `<tr data-pull="${p.claimId}" data-t0="${esc(p.tier || '')}" data-n0="${esc(p.name || '')}" data-l0="${p.lastOne ? 1 : 0}">
          <td>${p.pull}</td><td>@${esc(p.handle)}${p.status === 'requested' ? ' <span class="pill warn">not confirmed</span>' : ''}</td>
          <td><input data-f="tier" list="kujiTiers" maxlength="30" value="${esc(p.tier || '')}" style="width:90px" ${picker(k, p.tier, p.name) && !((p.tier || p.name) && !(k.prizes || []).some((x) => x.tier === p.tier && x.name === p.name)) ? 'readonly' : ''}></td><td>${picker(k, p.tier, p.name)}<input data-f="name" data-typed maxlength="160" value="${esc(p.name || '')}" style="width:100%; min-width:200px" ${picker(k, p.tier, p.name) && !((p.tier || p.name) && !(k.prizes || []).some((x) => x.tier === p.tier && x.name === p.name)) ? 'hidden' : ''}></td>
          <td style="text-align:center"><input type="checkbox" data-f="last" ${p.lastOne ? 'checked' : ''} aria-label="Won the Last One prize"></td></tr>`).join('')}</tbody></table></div>
        <p class="msg" data-msg hidden></p><div class="btn-row"><button data-act="save-results">Save results</button></div>` : '<p class="muted" data-no-pulls>No pulls claimed yet.</p>'}</div>
      <div class="card" data-extras style="margin-top:12px"><h2 style="margin:0 0 4px">Extra pulls — put the prizes up for claim</h2>
        <p class="sub" style="margin-top:0">Each prize becomes a normal item in <strong>${esc(k.orderTitle)}</strong> at the price you set, named “${esc(k.title)} — Tier: Prize”. Put a number in <em>How many</em> when you have several of the same prize. Unclaimed ones stay as ordinary items — hide, re-price or delete them from the order as usual.</p>
        <div class="tablewrap"><table><thead><tr><th>Tier</th><th>Prize</th><th>How many</th><th>Price (£)</th></tr></thead><tbody>${Array.from({ length: extraRows }, () => `<tr data-extra><td><input data-f="tier" list="kujiTiers" maxlength="30" style="width:90px" ${(k.prizes || []).length ? 'readonly' : ''}></td><td>${picker(k, '', '')}<input data-f="name" data-typed maxlength="120" style="width:100%; min-width:200px" ${(k.prizes || []).length ? 'hidden' : ''}></td><td><input data-f="qty" type="number" min="1" max="999" value="1" style="width:80px"></td><td><input data-f="price" type="number" min="0.01" step="0.01" style="width:100px"></td></tr>`).join('')}</tbody></table></div>
        <p class="msg" data-xmsg hidden></p><div class="btn-row"><button class="secondary" data-act="more-rows">Add more rows</button><button data-act="list-extras">Put these up for claim</button></div></div>
      <div class="card" data-stock style="margin-top:12px"><h2 style="margin:0 0 4px">Extras still unclaimed</h2>
        <p class="sub" style="margin-top:0">Only the extras you put up for claim count as stock — pulls people paid for are already theirs. Putting up a prize that's already listed adds to its stock.</p>
        ${stock.length ? `<div class="tablewrap"><table><thead><tr><th>Prize</th><th>Price</th><th>Listed</th><th>Claimed</th><th>Left</th></tr></thead><tbody>${stock.map((x) => `<tr data-stock-row="${x.itemId}"><td>${esc(x.prize)}${x.hidden ? ' <span class="pill">hidden</span>' : ''}</td><td>£${x.price.toFixed(2)}</td><td>${x.total}</td><td>${x.claimed}</td><td><strong>${x.left}</strong>${x.left === 0 ? ' <span class="pill">gone</span>' : ''}</td></tr>`).join('')}</tbody></table></div><div class="sub" data-stock-total>${stock.reduce((n, x) => n + x.left, 0)} left in total</div>` : '<p class="muted" data-no-stock>No extras listed yet.</p>'}</div>`}`;
  }

  async function render(el) {
    root = el || root;
    kujis = (await api('GET', '/api/admin/kuji')).json?.items || [];
    await load(); draw();
  }
  const say = (sel, t) => { const m = $(sel, root); if (!m) return; m.textContent = t; m.className = 'msg'; m.hidden = !t; };

  const onChange = async (e) => {
    if (e.target.dataset?.f === 'pick') {
      const tr = e.target.closest('tr'), k = item(), v = e.target.value, tier = $('[data-f="tier"]', tr), name = $('[data-f="name"]', tr);
      if (v === 'other') { tier.readOnly = false; } else { const x = v === '' ? null : k.prizes[Number(v)]; tier.value = x ? x.tier : ''; name.value = x ? x.name : ''; tier.readOnly = true; }
      showTyped(k, tr); return;
    }
    if (e.target.id === 'kujiPick') { await load(e.target.value); draw(); } };
  const onClick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const k = item();
    if (b.dataset.act === 'more-rows') {
      const tb = $('[data-extras] tbody', root); const proto = tb.lastElementChild.cloneNode(true); $$('input', proto).forEach((i) => { i.value = i.dataset.f === 'qty' ? '1' : ''; }); $$('select', proto).forEach((x) => { x.value = ''; }); for (let i = 0; i < 3; i++) tb.appendChild(proto.cloneNode(true)); extraRows += 3; return;
    }
    if (b.dataset.act === 'save-prizes') {
      const lines = $('[data-prizes]', root).value.split('\n').map((l) => l.trim()).filter(Boolean);
      const prizes = lines.map((l) => { const i = l.indexOf(':'); return i > 0 ? { tier: l.slice(0, i).trim(), name: l.slice(i + 1).trim() } : { tier: '', name: l }; });
      const badLine = prizes.find((x) => !x.tier || !x.name); if (badLine) return say('[data-pmsg]', `Write each prize as “Tier: Prize” — “${badLine.name}” has no tier.`);
      const r = await api('PUT', `/api/admin/kuji/${k.id}/prizes`, { prizes });
      if (!r.ok) return say('[data-pmsg]', errText(r));
      kujis = (await api('GET', '/api/admin/kuji')).json?.items || []; await load(); draw(); return GOM.toast(`Prize list saved (${prizes.length} prize${prizes.length === 1 ? '' : 's'}).`);
    }
    if (b.dataset.act === 'save-results') {
      const rows = $$('tr[data-pull]', root), changed = [];
      for (const tr of rows) {
        const tier = $('[data-f="tier"]', tr).value.trim(), name = $('[data-f="name"]', tr).value.trim(), last = $('[data-f="last"]', tr).checked;
        if (tier !== tr.dataset.t0 || name !== tr.dataset.n0 || (last ? 1 : 0) !== Number(tr.dataset.l0)) changed.push({ claimId: Number(tr.dataset.pull), tier, name, lastOne: last });
      }
      if (!changed.length) return say('[data-msg]', 'Nothing has changed.');
      const r = await api('POST', `/api/admin/kuji/${k.id}/results`, { results: changed });
      if (!r.ok) return say('[data-msg]', errText(r));
      await load(); draw(); GOM.refreshBadges(); return GOM.toast(`Saved ${r.json.saved} result${r.json.saved === 1 ? '' : 's'}.`);
    }
    if (b.dataset.act === 'list-extras') {
      const rows = $$('tr[data-extra]', root).map((tr) => ({ tier: $('[data-f="tier"]', tr).value.trim(), name: $('[data-f="name"]', tr).value.trim(), qty: Number($('[data-f="qty"]', tr).value) || 1, price: $('[data-f="price"]', tr).value })).filter((x) => x.tier || x.name || x.price !== '');
      if (!rows.length) return say('[data-xmsg]', 'Fill in at least one prize.');
      const bad = rows.find((x) => !x.name || !(Number(x.price) > 0));
      if (bad) return say('[data-xmsg]', 'Each prize needs a name and a price.');
      const r = await api('POST', `/api/admin/kuji/${k.id}/extras`, { rows: rows.map((x) => ({ tier: x.tier, name: x.name, qty: x.qty, price: Number(x.price) })) });
      if (!r.ok) return say('[data-xmsg]', errText(r));
      extraRows = 3; await load(); draw(); GOM.refreshBadges?.();
      return GOM.toast(`${r.json.made} prize${r.json.made === 1 ? '' : 's'} put up for claim${r.json.added ? `; stock added to ${r.json.added} already listed` : ''}.`);
    }
  };

  GOM.registerTab({
    id: 'kuji', label: 'Kuji',
    badgeCount: async () => (await api('GET', '/api/admin/kuji/count')).json?.waiting || 0,
    async render(el) { await render(el); el.onclick = onClick; el.onchange = onChange; },
  });
})();
