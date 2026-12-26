// Group Orders tab: create and edit group orders, add and edit their items.
(function () {
  const { esc, money, fmtDate, api, errText, $, $$ } = GOM;
  let orders = [], groups = [], root = null, cancelFlow = null, orderQ = '', closedOpen = false, archivedOpen = false;     // orderQ: the search box; closedOpen: whether the Closed section is unfolded
  document.addEventListener('gom:picture', (e) => {            // a picture changed: keep what this tab remembers in step, so the next redraw is right
    const { kind, id, image } = e.detail;
    if (kind === 'item') orders.forEach((x) => x.items.forEach((i) => { if (i.id === id) i.image = image; }));
    if (kind === 'order') orders.forEach((x) => { if (x.id === id) x.cover = image; });
    if (kind === 'group') groups.forEach((g) => { if (g.id === id) g.cover = image; });
  });
  // ticking "price to be confirmed" switches the price box off (and back on)
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name !== 'priceTbc' || !t.form) return;
    const price = t.form.elements.price; price.disabled = t.checked; price.required = !t.checked; if (t.checked) price.value = '';
    scopeChoice(t.form);
  });
  document.addEventListener('change', (e) => { if (e.target.name === 'markupMode' && e.target.form) { const b = e.target.form.elements.markupPct; b.hidden = e.target.value !== 'custom'; } });
  document.addEventListener('input', (e) => { if (e.target.name === 'price' && e.target.form?.dataset.form === 'edit-item') scopeChoice(e.target.form); });
  // An item that already has sets: once the price has really changed, ask where the new price applies (a set is bought at one price)
  const scopeChoice = (form) => {
    const box = form.querySelector('[data-price-scope]'); if (!box) return;
    const price = form.elements.price, now = form.elements.priceTbc.checked, was = price.dataset.orig === '';
    box.hidden = !(now !== was || (!now && Math.round(Number(price.value) * 100) !== Math.round(Number(price.dataset.orig) * 100)));
  };
  const priceBody = (form) => (form.elements.priceTbc.checked ? { priceTbc: true } : { price: Number(val(form, 'price')) });
  let showNew = false, editingId = null, itemsFor = null, editingItem = null, fixedFor = null, fixedList = [], addItemOpen = false;

  const TYPES = [
    ['normal', 'Normal item'], ['independent', 'Independent — claim any member, any quantity'],
    ['size', 'Sizes (hoodies, shirts…)'], ['set', 'Member set — one of each part per set'], ['random', 'Random'],
    ['kuji', 'Kuji pulls — priced per pull; you record what each wins after the draw'],
    ['pair-sets', 'A set for every member — e.g. pouch + photocard for each member (makes one set per member)'],
  ];
  const typeName = Object.fromEntries(TYPES.map(([k, v]) => [k, v.split(' —')[0].split(' (')[0]]));
  const SPLIT = /^(.*\S)\s*=\s*(\d+(?:\.\d{1,2})?)$/;          // a name that already has its price typed into it: 70x110=0.70
  const EXTRA = {
    independent: ['Members — give one its own price like 70x110=0.70', 'Bang Chan, Han, 70x110=0.70, 80x120=0.90'], size: ['Sizes', 'S, M, L, XL'],
    set: ['Parts — give a part its own price like Diary=2', 'Bang Chan, Han, Diary=2, Washi tape=1'],
    'pair-sets': ['Members — each gets their own set (comma-separated)', 'Bang Chan, Lee Know, …'],
  };
  const NOT_PAIR = 'pair-sets';                                                    // fields that don't apply when making a set for every member carry data-not="pair-sets"

  async function render(el) {
    root = el;
    const [o, g] = await Promise.all([api('GET', '/api/admin/orders'), api('GET', '/api/admin/groups')]);
    orders = o.json?.orders || []; groups = g.json?.groups || [];
    draw();
  }

  const dateInput = (name, v, label) => `<div><label>${label}</label><input type="date" name="${name}" value="${esc(v || '')}"></div>`;

  function orderForm(o) {
    const editing = !!o;
    return `<form data-form="${editing ? 'edit-order' : 'new-order'}" ${editing ? `data-id="${o.id}"` : ''}>
      <div class="formgrid">
        ${editing ? `<div><label>Group</label><div>${esc(o.group)}</div></div><div class="full">${GOM.pictureControl('order', o.id, o.cover, 'Cover picture for this group order')}</div>` : `
          <div><label>Group</label><select name="group"><option value="">Choose…</option>${groups.filter((g) => !g.hidden).map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
          <div><label>…or a new group</label><input name="newGroup" placeholder="e.g. Stray Kids" maxlength="80"></div>
          <div class="span2"><label>New group's members (optional, comma-separated)</label><input name="newGroupMembers" placeholder="Bang Chan, Lee Know, …"></div>`}
        <div class="span2"><label>Title</label><input name="title" value="${esc(o?.title || '')}" maxlength="160" required></div>
        <div><label>Status</label><select name="status"><option value="open" ${o?.status !== 'closed' ? 'selected' : ''}>Open</option><option value="closed" ${o?.status === 'closed' ? 'selected' : ''}>Closed</option></select></div>
        ${dateInput('closeDate', o?.closeDate, 'Closes')}${dateInput('paymentDeadline', o?.paymentDeadline, 'Payment due')}${dateInput('expectedShipDate', o?.expectedShipDate, 'Expected ship date')}
        <div><label>Proxy</label><input name="proxy" list="proxyList" value="${esc(o?.proxy || '')}" maxlength="80"></div>
        <div class="full"><label class="chk"><input type="checkbox" name="isPrivate" ${o?.isPrivate ? 'checked' : ''}> Private — not listed publicly (for off-site orders you assign by hand)</label></div>
        <div class="full"><label class="chk"><input type="checkbox" name="acceptsLinks" ${o?.acceptsLinks ? 'checked' : ''}> Let joiners request items by pasting product links</label><div class="sub">For a shop with too many items to list (binder pages, sleeves…). Joiners paste links on this order's page; the requests wait in the Claims tab for you to check the price and approve.</div></div>
        <div class="full"><label class="chk"><input type="checkbox" name="noProxy" ${o?.noProxy ? 'checked' : ''}> Ordered direct / on hand — not via a proxy</label><div class="sub">Leaves all its items off the Proxy tab's “Log a proxy payment” list.</div></div>
        ${editing ? `<div class="full" data-markup-box><label>Markup on this order <span class="sub">(only matters once markup is switched on in the Finance tab)</span></label><div class="btn-row" style="margin:0; gap:10px; align-items:center"><select name="markupMode"><option value="default" ${(o?.markupMode || 'default') === 'default' ? 'selected' : ''}>Follow the site setting</option><option value="off" ${o?.markupMode === 'off' ? 'selected' : ''}>No markup on this order</option><option value="custom" ${o?.markupMode === 'custom' ? 'selected' : ''}>Its own percentage…</option></select><input name="markupPct" type="number" step="0.01" min="0.01" max="50" value="${o?.markupPct ?? ''}" placeholder="%" style="width:90px" ${o?.markupMode === 'custom' ? '' : 'hidden'}></div><div class="sub">Claims already made keep the price they were made at.</div></div>` : ''}
        <div class="full"><label class="chk"><input type="checkbox" name="isTest" ${o?.isTest ? 'checked' : ''}> Test order — can be deleted with everything on it (payments, parcels…) from the Launch tab, until you go live</label></div>
      </div>
      <p class="msg" data-msg hidden></p>
      <div class="btn-row"><button type="submit">${editing ? 'Save changes' : 'Create group order'}</button>
      <button type="button" class="secondary" data-act="${editing ? 'cancel-edit' : 'toggle-new'}">Cancel</button></div>
    </form>`;
  }

  const itemSummary = (it) => itemSummaryCore(it) + (it.weightG ? `<div class="sub" data-item-weight>${it.weightG} g each</div>` : '');
  function itemSummaryCore(it) {
    if (it.type === 'set') {
      const mixed = it.members.some((m) => m.price !== it.price);
      return `${it.members.length} parts${mixed && it.wholeSetPrice != null ? ' · ' + money(it.wholeSetPrice) + ' whole set' : ''}${it.requiresFullSet ? ' · <span class="pill warn">every part required</span>' : ''}
        <div class="sub">${it.members.map((m) => `${esc(m.name)}${m.price !== it.price ? ' ' + money(m.price) : ''}`).join(', ')}</div>`;
    }
    if (it.type === 'independent') return `<span class="sub">${it.members.map((m) => `${esc(m.name)}${m.ownPrice != null ? ` ${money(m.ownPrice)}` : ''}`).join(', ')}</span>`;
    if (it.type === 'size') return `<span class="sub">${it.variants.map(esc).join(', ')}</span>`;
    return '';
  }

  const ukToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
  // when does this item stop taking claims? (its own date, or closed by hand; otherwise it follows its group order)
  function closesCell(it) {
    if (it.cancelled) return '—';
    if (it.closedByHand) return `<span class="pill dim" data-item-state="hand">Closed by hand</span><div><button class="sm secondary" data-act="item-reopen" data-id="${it.id}">Reopen</button>${it.hidden ? '' : ` <button class="sm secondary" data-act="item-hide" data-id="${it.id}" title="Take it off the joiners\' order page. Claims already on it stay.">Hide</button>`}</div>`;
    if (it.closed) return `<span class="pill dim" data-item-state="date">Closed ${fmtDate(it.closeDate)}</span><div><button class="sm secondary" data-act="item-reopen" data-id="${it.id}">Reopen</button>${it.hidden ? '' : ` <button class="sm secondary" data-act="item-hide" data-id="${it.id}" title="Take it off the joiners\' order page. Claims already on it stay.">Hide</button>`}</div>`;
    return `${it.closeDate ? `<span data-item-state="dated">${fmtDate(it.closeDate)}</span>` : '<span class="sub">with the order</span>'}<div><button class="sm secondary" data-act="item-close" data-id="${it.id}">Close now</button></div>`;
  }
  // A handle to drag the row, and ▲ ▼ to move it one place: the order of this list is the order joiners see the items in.
  const reorderCell = (it) => {
    if (currentOrder()?.isCards) return '<td></td>';
    const list = currentOrder().items || [], at = list.findIndex((x) => x.id === it.id);
    return `<td class="reorder-cell"><span class="drag-handle" draggable="true" data-drag="${it.id}" title="Drag to move this item" aria-label="Drag to move">⠿</span><button type="button" class="sm secondary" data-act="item-up" data-id="${it.id}" aria-label="Move up" title="Move up" ${at <= 0 ? 'disabled' : ''}>▲</button><button type="button" class="sm secondary" data-act="item-down" data-id="${it.id}" aria-label="Move down" title="Move down" ${at === list.length - 1 ? 'disabled' : ''}>▼</button></td>`;
  };
  // Move an item (and its claims) to another group order: a choice of the group orders it can go to.
  const moveField = (it) => {
    if (currentOrder()?.isCards || it.cancelled) return '';
    const targets = orders.filter((x) => x.id !== itemsFor && !x.cancelled && !x.archivedAt && !x.isCards);
    if (!targets.length) return '';
    return `<div class="full" data-move-item><label>Move to another group order</label><div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center"><select data-move-target aria-label="Group order to move to"><option value="">Choose a group order…</option>${targets.map((x) => `<option value="${x.id}">${esc(x.group)} — ${esc(x.title)}${x.status === 'closed' ? ' (closed)' : ''}</option>`).join('')}</select><button type="button" class="sm secondary" data-act="item-move" data-id="${it.id}">Move it…</button></div><div class="sub">Moves this item and all its claims there, to the end of that group order's list — nothing is deleted or re-made.</div></div>`;
  };
  function itemRow(it) {
    if (editingItem === it.id) {
      return `<tr><td colspan="10"><form data-form="edit-item" data-id="${it.id}"><div class="formgrid">
        <div class="span2"><label>Title</label><input name="title" value="${esc(it.title)}" maxlength="160" required></div>
        <div><label>Price (£)</label><input name="price" type="number" step="0.01" min="0" value="${it.priceTbc ? '' : it.price}" data-orig="${it.priceTbc ? '' : it.price}" ${it.priceTbc ? 'disabled' : 'required'}><label class="chk" style="display:flex; margin-top:6px"><input type="checkbox" name="priceTbc" ${it.priceTbc ? 'checked' : ''}> Price to be confirmed (TBC)</label><div class="sub" data-price-note>Claims that haven't been secured yet will switch to the new price. Anything already secured keeps the price it was secured at. Tick TBC if the price isn't final yet: people can still claim, but nothing can be secured until you set a price.</div>
          ${it.type === 'set' && it.setCount > 0 ? `<div data-price-scope hidden style="margin-top:8px"><strong>This item already has ${it.setCount} set${it.setCount === 1 ? '' : 's'}. Apply the new price to:</strong>
            <label class="chk" style="display:flex; margin-top:4px"><input type="radio" name="priceScope" value="newSets" checked> Only new sets — the ${it.setCount} already started keep their price (recommended)</label>
            <label class="chk" style="display:flex"><input type="radio" name="priceScope" value="all"> Everything that isn't secured yet, including the sets already started</label></div>` : ''}</div>
        <div class="full"><label>Description (optional)</label><textarea name="description" rows="3" maxlength="2000" style="width:100%; padding:10px 12px; border:1.5px solid var(--line); border-radius:8px; font:inherit" placeholder="Anything joiners should know…">${esc(it.description || '')}</textarea></div>
        ${['independent', 'set'].includes(it.type) && it.members.length ? `<div class="full" data-members-edit><label>Member names${it.type === 'independent' ? ', prices and limits' : ' and prices'}</label>
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(230px, 1fr)); gap:8px">${it.members.map((m) => `<div style="display:flex; gap:6px"><input data-member-id="${m.id}" data-orig="${esc(m.name)}" data-orig-price="${m.ownPrice ?? ''}" value="${esc(m.name)}" maxlength="80" aria-label="Member name" style="flex:1; min-width:0"><input data-member-price type="number" step="0.01" min="0" inputmode="decimal" value="${m.ownPrice ?? ''}" placeholder="${it.priceTbc ? 'TBC' : money(it.price).replace('£', '')}" aria-label="Price (blank = the item's price)" style="width:84px">${it.type === 'independent' ? `<input data-member-limit type="number" min="1" max="9999" inputmode="numeric" value="${m.ownLimit ?? ''}" data-orig-limit="${m.ownLimit ?? ''}" placeholder="limit" aria-label="Limit for this member (blank = no number of its own)" style="width:72px">` : ''}</div>`).join('')}</div>
          <div class="sub">Fix a spelling, or give a size its own price (blank = the item's price) — the new name is carried through to any claims already made, and unsecured claims on a changed price switch to it (secured ones keep theirs). To add or remove members, make a new item.${it.type === 'independent' ? ' <strong>Limit</strong> is how many of that member can be claimed in total (blank = none of its own): it replaces the item’s “each member” limit for that member, and the whole-item limit above still caps the total. Lowering one never cancels claims already made.' : ''}</div>
          ${it.members.some((m) => SPLIT.test(m.name)) ? '<div class="btn-row" style="margin-top:6px"><button type="button" class="sm secondary" data-act="split-prices">Move “name=price” into the name and price boxes</button></div>' : ''}</div>` : ''}
        ${it.type === 'size' && it.variantLimits?.length ? `<div class="full" data-variants-edit><label>Limit for each size</label><div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:8px">${it.variantLimits.map((v) => `<div style="display:flex; gap:6px; align-items:center"><span style="min-width:34px">${esc(v.label)}</span><input data-variant-id="${v.id}" data-orig-limit="${v.ownLimit ?? ''}" type="number" min="1" max="9999" inputmode="numeric" value="${v.ownLimit ?? ''}" placeholder="limit" aria-label="Limit for size ${esc(v.label)} (blank = no number of its own)" style="width:80px"></div>`).join('')}</div><div class="sub">How many of each size can be claimed in total (blank = none of its own). It replaces the item’s “each size” limit for that size, and the whole-item limit above still caps the total. Lowering one never cancels claims already made.</div></div>` : ''}
        <div class="full">${GOM.pictureControl('item', it.id, it.image, 'Item picture')}</div>
        <div><label>Weight of one (g), optional</label><input name="weightG" type="number" min="1" max="100000" step="1" value="${it.weightG ?? ''}" placeholder="e.g. 120" style="max-width:130px"><div class="sub">Carries over to the Warehouse. Changing it reaches every claim that isn't in a box yet (one you typed a weight on keeps its own).</div></div>
        ${dateInput('paymentDeadline', it.ownPaymentDeadline, "Pay by (blank = the GO's date)")}
        <div>${dateInput('closeDate', it.closeDate, "Closes (blank = when the group order closes)")}<div class="sub">Claims on this item stop after this day (UK time).${currentOrder().closeDate ? ` It can't be later than the group order's ${fmtDate(currentOrder().closeDate)}.` : ''}</div></div>
        <div class="full" data-box-ticks><label class="chk" style="margin:4px 0"><input type="checkbox" name="noEms" ${it.noEms ? 'checked' : ''}> No EMS when boxed</label> <label class="chk" style="margin:4px 0 4px 14px"><input type="checkbox" name="noCustoms" ${it.noCustoms ? 'checked' : ''}> No customs when boxed</label><div class="sub">For things like free bonus cards: when this goes in a box it carries no share of the EMS or customs (the other items carry it). You can still change it for a particular box in the Warehouse.</div></div>
        <div class="full"><label class="chk" style="margin:4px 0"><input type="checkbox" name="hidden" ${it.hidden ? 'checked' : ''}> Hide from joiners</label><div class="sub">They can't see it or claim it — only you can add it for people (for example a free bonus photocard).</div></div>
        <div class="full"><label class="chk" style="margin:4px 0"><input type="checkbox" name="noProxy" ${it.noProxy ? 'checked' : ''}> Ordered direct / on hand — not via a proxy</label><div class="sub">Leaves just this item off the Proxy tab's “Log a proxy payment” list.</div></div>
        <div><label>Purchase limit (blank = none)</label><input name="purchaseLimit" type="number" min="1" max="9999" inputmode="numeric" placeholder="e.g. 5" value="${it.limit ? it.limit.n : ''}"><div class="sub">At most this many across everyone, first come first served. Lowering it never cancels claims people already have — it only stops new ones.</div></div>
        ${['set', 'independent', 'size'].includes(it.type) ? `<div><label>The limit counts</label><select name="limitScope"><option value="item" ${it.limit?.scope === 'option' ? '' : 'selected'}>The whole item together</option><option value="option" ${it.limit?.scope === 'option' ? 'selected' : ''}>Each member / size separately</option></select></div>` : ''}
        <div><label>Proxy (blank = the GO's)</label><input name="proxy" list="proxyList" value="${esc(it.proxy && it.proxy !== currentOrder().proxy ? it.proxy : '')}"></div>
        ${moveField(it)}
      </div>
      <p class="sub">Changing the price only affects future claims — existing claims keep the price they were made at.</p>
      <p class="msg" data-msg hidden></p>
      <div class="btn-row"><button type="submit" class="sm">Save</button><button type="button" class="sm secondary" data-act="cancel-item-edit">Cancel</button></div></form></td></tr>`;
    }
    return `<tr data-row-id="${it.id}">${reorderCell(it)}<td>${it.image ? `<img class="thumb sm" src="${esc(it.image.thumb)}" alt="" style="float:left; margin-right:10px">` : ''}${esc(it.title)}${it.sourceUrl ? ` <a class="sub" href="${esc(it.sourceUrl)}" target="_blank" rel="noopener noreferrer" data-item-link>Open in the shop ↗</a>` : ''}${it.hidden ? ` <span class="pill warn" data-hidden-item title="Joiners can't see or claim this — only you can add it for people">Hidden from joiners</span> <button class="sm secondary" data-act="item-show" data-id="${it.id}" title="Let joiners see it again">Show</button>` : ''}${it.noEms ? ' <span class="pill" data-no-ems title="Carries no share of the EMS when it is boxed">no EMS</span>' : ''}${it.noCustoms ? ' <span class="pill" data-no-customs title="Carries no share of the customs when it is boxed">no customs</span>' : ''}${it.description ? `<div class="sub" style="white-space:pre-line">${esc(it.description.length > 140 ? it.description.slice(0, 140) + '…' : it.description)}</div>` : ''}</td><td>${esc(typeName[it.type])}</td><td class="nowrap">${it.priceTbc ? '<span class="pill warn">TBC</span>' : money(it.price)}</td>
      <td class="nowrap">${fmtDate(it.payBy)}${it.ownPaymentDeadline ? ' <span class="sub">(own)</span>' : ''}</td>
      <td class="nowrap" data-closes>${closesCell(it)}</td><td>${esc(it.proxy || '—')}${it.noProxy ? ' <span class="pill" data-no-proxy title="Ordered direct or on hand — left off the Proxy tab\'s Log a proxy payment list">not via a proxy</span>' : ''}</td>
      <td>${itemSummary(it)}</td><td>${it.claimed}${limitCell(it)}</td><td>${currentOrder()?.isCards ? '' : `<button class="sm secondary" data-act="edit-item" data-id="${it.id}">Edit</button> <button class="sm secondary danger" data-act="delete-item" data-id="${it.id}">Delete</button>`}${it.cancelled ? ' <span class="pill warn" data-cancelled>Cancelled</span>' : ` <button class="sm secondary danger" data-act="cancel-item" data-id="${it.id}">Cancel…</button>`}${it.type === 'set' ? ` <button class="sm secondary" data-act="fixed" data-id="${it.id}">Fixed claimers</button>` : ''}</td></tr>`;
  }

  const currentOrder = () => orders.find((o) => o.id === itemsFor) || {};
  // open group orders whose closing date has passed no longer take claims — easy to miss for imported ones, so say so
  function dateNotice() {
    const late = orders.filter((o) => !o.cancelled && o.closedByDate); if (!late.length) return '';
    return `<div class="card" data-date-notice style="border:2px solid var(--warn-line); background:var(--warn-bg); color:var(--warn-ink)"><strong>${late.length} open group order${late.length === 1 ? ' is' : 's are'} past ${late.length === 1 ? 'its' : 'their'} closing date, so ${late.length === 1 ? 'it no longer takes' : 'they no longer take'} claims</strong>
      <div style="color:inherit">${late.map((o) => `${esc(o.title)} (${fmtDate(o.closeDate)})`).join(' · ')}</div><div class="sub" style="color:inherit">To reopen one, edit it and change or clear its closing date. Or set its status to Closed to tidy it up.</div></div>`;
  }

  function itemsPanel() {
    const o = currentOrder();
    return `<div class="card" id="itemsPanel"><div class="row"><h2 style="margin:0">Items — ${esc(o.title)}</h2><div class="btn-row" style="margin:0"><button class="sm secondary" data-act="benefits" title="Spend £X on these items, get N photocards">Purchase benefits</button><button class="sm secondary" data-act="close-items">Close</button></div></div>
      <div class="scroll"><table class="grid"><thead><tr><th></th><th>Item</th><th>Type</th><th>Price</th><th>Pay by</th><th>Closes</th><th>Proxy</th><th>Parts / sizes</th><th>Claimed</th><th></th></tr></thead>
      <tbody>${o.items.length ? o.items.map(itemRow).join('') : '<tr><td colspan="10" class="muted">No items yet — add the first one below.</td></tr>'}</tbody></table></div>
      ${o.isCards ? '<p class="sub" data-cards-note style="margin-top:14px">This is a photocard bundle — its cards (prices, copies, pictures) are changed from the Cards tab, not here.</p>' : ''}<details id="addItemBox" class="add-item" data-order="${o.id}" ${addItemOpen ? 'open' : ''} ${o.isCards ? 'hidden' : ''} style="margin-top:16px"><summary class="btn-like">＋ Add an item</summary>
      <form data-form="new-item" data-id="${o.id}" ${o.isCards ? 'hidden' : ''} style="margin-top:12px"><div class="formgrid">
        <div class="span2"><label>Type</label><select name="type">${TYPES.map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
        <div class="span2"><label>Title</label><input name="title" maxlength="160" required></div>
        <div data-not="pair-sets"><label>Price (£)</label><input name="price" type="number" step="0.01" min="0" required><label class="chk" style="display:flex; margin-top:6px"><input type="checkbox" name="priceTbc" > Price to be confirmed (TBC)</label><div class="sub">Tick TBC if you're hosting before the price is final — people can claim, and you set the price later.</div></div>
        <div class="full" data-not="pair-sets"><label>Description (optional — shown to joiners on the item)</label><textarea name="description" rows="3" maxlength="2000" style="width:100%; padding:10px 12px; border:1.5px solid var(--line); border-radius:8px; font:inherit" placeholder="Contents, size, edition, release notes, anything joiners should know…"></textarea></div>
        <div data-only="size,normal,random,independent,set"><label>Size (for postage)</label><select name="sizeBucket"><option>XS</option><option>S</option><option selected>M</option><option>L</option><option>XL</option></select></div>
        <div data-not="pair-sets" data-only="size,normal,random,independent,set"><label>Weight of one (g), optional</label><input name="weightG" type="number" min="1" max="100000" step="1" placeholder="e.g. 120" style="max-width:130px"><div class="sub">If you know it. It carries over to the Warehouse (the box's EMS split) so you don't type it again — you can still change it for one claim there.</div></div>
        ${dateInput('paymentDeadline', '', "Pay by (blank = the GO's date)")}
        <div>${dateInput('closeDate', '', "Closes (blank = when the group order closes)")}<div class="sub">Claims on this item stop after this day (UK time) — use it when an item closes before the rest of the order.</div></div>
        <div class="full" data-not="pair-sets" data-box-ticks><label class="chk" style="margin:4px 0"><input type="checkbox" name="noEms"> No EMS when boxed</label> <label class="chk" style="margin:4px 0 4px 14px"><input type="checkbox" name="noCustoms"> No customs when boxed</label><div class="sub">For things like free bonus cards: when this goes in a box it carries no share of the EMS or customs (the other items carry it). You can still change it for a particular box in the Warehouse.</div></div>
        <div class="full" data-not="pair-sets"><label class="chk" style="margin:4px 0"><input type="checkbox" name="hidden" > Hide from joiners</label><div class="sub">They can't see it or claim it — only you can add it for people (for example a free bonus photocard).</div></div>
        <div class="full" data-not="pair-sets"><label class="chk" style="margin:4px 0"><input type="checkbox" name="noProxy"> Ordered direct / on hand — not via a proxy</label><div class="sub">Leaves just this item off the Proxy tab's “Log a proxy payment” list.</div></div>
        <div data-not="pair-sets"><label>Purchase limit (blank = none)</label><input name="purchaseLimit" type="number" min="1" max="9999" inputmode="numeric" placeholder="e.g. 5"><div class="sub">At most this many across everyone, first come first served — for a store limit or a bulky item.</div></div>
        <div data-limit-scope hidden><label>The limit counts</label><select name="limitScope"><option value="item">The whole item together</option><option value="option">Each member / size separately</option></select></div>
        <div><label>Proxy (blank = the GO's)</label><input name="proxy" list="proxyList" maxlength="80"></div>
        <div class="full" data-extra hidden><label data-extra-label></label><input name="extra"><div class="btn-row" style="margin-top:6px"><button type="button" class="sm secondary" data-act="fill-members">Use the group's members</button></div></div>
        <div class="full" data-kujionly hidden><label>Prize tiers <span class="sub">(optional, comma-separated — suggestions when you record results)</span></label><input name="kujiTiers" maxlength="200" placeholder="A, B, C, D, E, F, G"><label style="margin-top:8px">Prizes <span class="sub">(optional — one per line as <strong>Tier: Prize</strong>; you then pick from this list when recording results and listing extras)</span></label><textarea name="kujiPrizes" rows="5" maxlength="6000" placeholder="A: Signed polaroid&#10;B: Hoodie&#10;C: Skzoo keyring&#10;D: Bang Chan photocard"></textarea><label style="margin-top:8px">Last One prize <span class="sub">(optional)</span></label><input name="kujiLastOne" maxlength="160" placeholder="e.g. Last One figure"><div class="sub">The price above is <strong>per pull</strong>. People claim a number of pulls; record the results on the Kuji tab.</div></div>
        <div class="full" data-paironly hidden><label>The parts and their prices (comma-separated, Name=price)</label><input name="parts" placeholder="Pouch=8, Photocard=3"><div class="sub">The same for every member's set. A pair needs at least two parts, each with a price. Only that member's own parts depend on each other — so Lee Know's set can go ahead without Bang Chan's.</div></div>
        <div class="full" data-setonly hidden><label class="chk"><input type="checkbox" name="requiresFullSet"> Every part must be claimed — a set that doesn't fill can't go ahead</label></div>
      </div>
      <p class="msg" data-msg hidden></p>
      <div class="btn-row"><button type="submit">Add item</button></div></form></details>
</div>`;
  }

  // Fixed claimers: regulars who always want a particular member of a set item. Each gets that part reserved in the earliest set that has it free.
  function fixedPanel() {
    const it = currentOrder().items.find((x) => x.id === fixedFor);
    if (!it) return '';
    const others = orders.flatMap((o) => o.items.filter((x) => x.type === 'set' && x.id !== it.id).map((x) => ({ id: x.id, label: `${o.title} — ${x.title}` })));
    return `<div class="card" id="fixedPanel"><div class="row"><h2 style="margin:0">Fixed claimers — ${esc(it.title)}</h2><button class="sm secondary" data-act="close-fixed">Close</button></div>
      <p class="sub">Regulars who always take the same member. Each gets that part reserved in the earliest set that has it free, so two people fixed on one member land in different sets and everyone else's claims skip their part.</p>
      <div class="scroll"><table class="grid"><thead><tr><th>Person</th><th>Member</th><th>Set</th><th>State</th><th></th></tr></thead><tbody>
      ${fixedList.length ? fixedList.map((f) => `<tr data-fixed="${f.id}"><td>@${esc(f.handle)}</td><td>${esc(f.member)}</td><td>Set ${f.setNumber}</td>
        <td><span class="pill ${f.setDecision === 'secured' ? 'ok' : 'warn'}">${f.setDecision === 'secured' ? 'set secured' : 'not secured yet'}</span></td>
        <td><button class="sm secondary" data-act="remove-fixed" data-id="${f.id}" data-handle="${esc(f.handle)}" data-member="${esc(f.member)}">Remove</button></td></tr>`).join('') : '<tr><td colspan="5" class="muted">No fixed claimers yet.</td></tr>'}</tbody></table></div>
      <form data-form="add-fixed" data-id="${it.id}" style="margin-top:12px"><div class="formgrid"><div><label>Instagram handle</label><input name="handle" list="fixedHandles" placeholder="@handle" autocomplete="off"><datalist id="fixedHandles"></datalist><div class="sub" data-fixed-hint hidden></div></div>
        <div><label>Member</label><select name="member">${it.members.map((m) => `<option>${esc(m.name)}</option>`).join('')}</select></div><div><button type="submit" class="sm">Add fixed claimer</button></div></div><p class="msg" data-msg hidden></p></form>
      ${others.length ? `<form data-form="copy-fixed" data-id="${it.id}" style="margin-top:12px"><div class="formgrid"><div class="span2"><label>Copy the regulars from another comeback</label><select name="from">${others.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select></div><div><button type="submit" class="sm secondary">Copy them over</button></div></div><p class="msg" data-msg hidden></p></form>` : ''}</div>`;
  }
  // PURCHASE BENEFITS ("spend £X on these items, get N photocards"): you define the offer (what counts, the free bonus item); the site shows who qualifies; you press Add. Repeating, per person (all their handles together).
  let benefitsFor = null, benefitOffers = [], benefitEdit = null, benefitOpen = null, benefitData = null, benefitAll = false;
  const loadBenefits = async () => { const r = await api('GET', `/api/admin/orders/${benefitsFor}/benefits`); benefitOffers = r.json?.offers || []; };
  const loadWho = async () => { if (!benefitOpen) { benefitData = null; return; } const r = await api('GET', `/api/admin/benefits/${benefitOpen}${benefitAll ? '?all=1' : ''}`); benefitData = r.ok ? r.json : null; };
  function whoTable(b) {
    const d = benefitData; if (!d) return '<p class="sub">Loading…</p>';
    const rows = d.people.map((p) => `<tr data-bp="${p.key}"><td>@${esc(p.handles[0])}${p.handles.length > 1 ? ` <span class="sub">(also ${p.handles.slice(1).map((h) => `@${esc(h)}`).join(', ')})</span>` : ''}${p.blocked ? ' <span class="pill err">blocked</span>' : ''}</td>
      <td>${money(p.spend)}</td><td>${p.entitled}</td><td>${p.given}</td><td>${p.toAdd ? `<strong>${p.toAdd}</strong>` : p.over ? `<span class="pill warn" title="They have more than they now qualify for (a claim was probably cancelled). Nothing is taken away automatically — review it in Claims.">${p.over} too many</span>` : `<span class="sub">${money(p.toGo)} to go</span>`}</td>
      <td>${p.toAdd ? `<button class="sm" data-act="benefit-add" data-id="${b.id}" data-key="${p.key}">Add ${p.toAdd}</button>` : ''}</td></tr>`).join('');
    return `<div class="scroll" style="margin-top:8px"><table class="grid" data-who><thead><tr><th>Person</th><th>Spent</th><th>Earned</th><th>Added</th><th>To add</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="6" class="muted">Nobody qualifies yet.</td></tr>`}</tbody></table></div>
      <div class="row" style="margin-top:8px"><label class="chk" style="margin:0"><input type="checkbox" data-act="benefit-all" ${benefitAll ? 'checked' : ''}> Show everyone with spend (${d.everyone})</label>${d.totals.toAdd ? `<button class="sm" data-act="benefit-add-all" data-id="${b.id}">Add everyone (${d.totals.qualifying} ${d.totals.qualifying === 1 ? 'person' : 'people'}, ${d.totals.toAdd})</button>` : ''}</div>`;
  }
  function benefitCard(b) {
    return `<div class="card" style="margin:10px 0" data-benefit="${b.id}"><div class="row"><div><strong>${esc(b.title)}</strong>
      <div class="sub">Spend <strong>${money(b.threshold)}</strong> on ${b.items.map((i) => esc(i.title)).join(', ')} → get <strong>${b.quantity} × ${esc(b.bonusTitle)}</strong>, again for every ${money(b.threshold)} spent.</div></div>
      <div class="btn-row" style="margin:0"><button class="sm" data-act="benefit-who" data-id="${b.id}">${benefitOpen === b.id ? 'Hide' : 'Who qualifies'}${b.qualifying ? ` (${b.qualifying})` : ''}</button><button class="sm secondary" data-act="benefit-edit" data-id="${b.id}">Edit</button><button class="sm secondary danger" data-act="benefit-delete" data-id="${b.id}">Delete</button></div></div>
      ${b.bonusHidden ? '' : `<div class="sub" data-bonus-public style="margin-top:6px">⚠ The bonus item “${esc(b.bonusTitle)}” is <strong>visible to joiners</strong> — they could claim it themselves. <button class="sm secondary" data-act="benefit-hide-bonus" data-id="${b.id}" data-item="${b.bonusItemId}">Hide it from joiners</button></div>`}
      <div class="sub" data-benefit-summary>${b.qualifying ? `<strong>${b.qualifying} ${b.qualifying === 1 ? 'person qualifies' : 'people qualify'}</strong> — ${b.toAdd} to add` : 'Nobody has anything to add right now.'}${b.over ? ` · ${b.over} ${b.over === 1 ? 'person has' : 'people have'} more than they now qualify for (see Claims)` : ''}</div>
      ${benefitOpen === b.id ? whoTable(b) : ''}</div>`;
  }
  function benefitForm() {
    const o = currentOrder(), cur = benefitEdit === 'new' ? null : benefitOffers.find((x) => x.id === benefitEdit);
    const live = o.items.filter((i) => !i.cancelled), free = live.filter((i) => ['normal', 'random'].includes(i.type) && i.price === 0), counts = live.filter((i) => i.price !== 0);
    const ticked = new Set(cur ? cur.items.map((i) => i.id) : []);
    return `<form data-form="benefit" data-id="${cur ? cur.id : ''}" class="card" style="margin:10px 0"><strong>${cur ? 'Edit the offer' : 'New offer'}</strong><div class="formgrid" style="margin-top:8px">
      <div class="span2"><label>Name</label><input name="title" maxlength="120" required value="${esc(cur?.title || '')}" placeholder="e.g. Spend £30, get a photocard"></div>
      <div><label>Spend (£)</label><input name="threshold" type="number" step="0.01" min="0.01" required inputmode="decimal" value="${cur ? cur.threshold : ''}"></div>
      <div><label>Get (quantity)</label><input name="quantity" type="number" min="1" max="99" required inputmode="numeric" value="${cur ? cur.quantity : 1}"></div>
      <div class="span2"><label>The bonus item people receive</label><select name="bonusItemId">${cur ? '' : '<option value="new" selected>＋ Create a new bonus item (hidden from joiners)</option>'}${free.map((i) => `<option value="${i.id}" ${cur?.bonusItemId === i.id ? 'selected' : ''}>${esc(i.title)}${i.hidden ? '' : ' — visible to joiners'}</option>`).join('')}</select><div class="sub">A free item that only you can add for people. “Create a new bonus item” makes one for you and hides it from joiners.</div></div>
      <div class="span2" data-new-bonus ${cur ? 'hidden' : ''}><label>Name of the new bonus item</label><input name="newBonusTitle" maxlength="160" value="Store benefit photocard"></div></div>
      <div class="row" style="margin:10px 0 4px"><span class="sub">What counts toward the spend — tick the items that are part of the offer:</span><button type="button" class="sm secondary" data-act="benefit-tick-all">Tick all</button></div>
      <div data-benefit-items>${counts.length ? counts.map((i) => `<label class="chk" style="display:flex; margin:2px 0"><input type="checkbox" name="items" value="${i.id}" ${ticked.has(i.id) ? 'checked' : ''}> ${esc(i.title)} <span class="sub">&nbsp;${money(i.price)}</span></label>`).join('') : '<p class="sub">This order has no priced items yet.</p>'}</div>
      <p class="msg err" data-msg hidden></p><div class="btn-row"><button type="submit">Save offer</button><button type="button" class="secondary" data-act="benefit-cancel">Cancel</button></div></form>`;
  }
  function benefitsPanel() {
    return `<div class="card" id="benefitsPanel"><div class="row"><h2 style="margin:0">Purchase benefits — ${esc(currentOrder().title)}</h2><div class="btn-row" style="margin:0">${benefitEdit ? '' : '<button class="sm" data-act="benefit-new">+ New offer</button>'}<button class="sm secondary" data-act="close-benefits">Close</button></div></div>
      <p class="sub">“Spend £X on these items, get N photocards.” You choose what counts and the free bonus item; the site then shows <strong>who qualifies</strong> and you press <strong>Add</strong>. It repeats for every full amount spent. A person's handles count together, only <strong>secured</strong> claims count, and postage and fees never do.</p>
      ${benefitOffers.length ? benefitOffers.map(benefitCard).join('') : (benefitEdit ? '' : '<p class="muted">No offers on this group order yet.</p>')}${benefitEdit ? benefitForm() : ''}</div>`;
  }
  async function grantBenefit(offerId, people) {
    const r = await api('POST', `/api/admin/benefits/${offerId}/grant`, { people }); if (!r.ok) return GOM.toast(errText(r), true);
    const j = r.json, offer = benefitOffers.find((x) => x.id === offerId); await loadBenefits(); await loadWho(); draw();
    const said = j.added ? `Added ${j.added} × “${offer?.bonusTitle || 'bonus'}” to ${j.granted.length === 1 ? `@${j.granted[0].handle}` : `${j.granted.length} people`}.` : 'Nothing to add — they already have it.';
    GOM.toast(j.failed.length ? `${said} Couldn't add for ${j.failed.map((f) => `@${f.handle} (${f.error})`).join('; ')}` : said, !!j.failed.length);
  }
  async function loadFixed() { const r = await api('GET', `/api/admin/items/${fixedFor}/fixed`); fixedList = r.json?.fixed || []; }

  // Cancelling a group order or an item that can't be fulfilled: first the impact, then the exact name typed, then one last "are you sure".
  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  function cancelPanel() {
    if (!cancelFlow) return '';
    const { kind, plan: p } = cancelFlow, s = p.summary, what = kind === 'order' ? 'group order' : 'item';
    const blocked = p.blockers.length > 0;
    return `<div class="card" id="cancelPanel" style="border:2px solid var(--accent)"><h2>Cancel the ${what} “${esc(p.title)}”?</h2>
      ${s.claims ? `<p data-impact>This will cancel <strong>${s.claims} claim${s.claims === 1 ? '' : 's'}</strong> (${s.confirmed} confirmed, ${s.requested} unconfirmed) from <strong>${s.people} ${s.people === 1 ? 'person' : 'people'}</strong>${s.paid > 0 ? ` and return the <strong>${money(s.credit)}</strong> they've paid to them as credit` : ''}.${s.forfeited > 0 ? ` <strong>${money(s.forfeited)}</strong> paid by blocked handles will <em>not</em> be credited.` : ''}</p>
        <ul style="margin:0 0 8px; padding-left:20px" data-claims>${p.claims.map((c) => `<li>@${esc(c.handle)} — ${esc(c.label)} <span class="sub">(${c.status}${c.paid > 0 ? `, paid ${money(c.paid)}` : ''})</span></li>`).join('')}${s.claims > p.claims.length ? `<li class="sub">…and ${s.claims - p.claims.length} more</li>` : ''}</ul>`
        : '<p data-impact>Nobody has a live claim on it, so no claims change.</p>'}
      <p class="sub" style="margin-top:0">${kind === 'order' ? 'The order closes and disappears from the shop (all its items go with it).' : 'The item disappears from the shop and can no longer be claimed.'} <strong>Nothing is emailed</strong> — you'll need to tell people yourself.</p>
      ${blocked ? `<div class="msg" data-blockers><strong>It can't be cancelled yet:</strong>${p.blockers.map((b) => `<div style="margin-top:4px">“${esc(b.label)}” (@${esc(b.handle)}) — ${esc(b.reason)}</div>`).join('')}</div>` : `<label for="cancelTyped">To confirm, type the name: <strong>${esc(p.title)}</strong></label><input id="cancelTyped" autocomplete="off" style="max-width:420px">`}
      <p class="msg" data-msg hidden></p>
      <div class="btn-row"><button class="danger" data-act="cancel-go" disabled ${blocked ? 'hidden' : ''}>Cancel the ${what}…</button><button class="secondary" data-act="cancel-close">${blocked ? 'Close' : 'Keep it'}</button></div></div>`;
  }
  // a group order is CLOSED when it was closed by hand, its closing date has passed, or it was cancelled
  const isClosedOrder = (o) => o.cancelled || o.status !== 'open' || o.closedByDate;
  const isArchived = (o) => !!o.archivedAt && isClosedOrder(o);                                  // tucked away by hand (only ever a closed or cancelled order)
  const orderRow = (o) => `<tr data-order="${o.id}"><td>${o.cover ? `<img class="thumb sm" src="${esc(o.cover.thumb)}" alt="" style="float:left; margin-right:10px">` : ''}<strong>${esc(o.title)}</strong></td><td>${esc(o.group)}</td>
        <td>${o.cancelled ? '<span class="pill warn" data-cancelled>Cancelled</span>' : o.closedByDate ? '<span class="pill warn" data-closed-by-date title="Its closing date has passed, so it no longer takes claims">Closed (date passed)</span>' : `<span class="pill ${o.status === 'open' ? 'ok' : 'dim'}">${o.status === 'open' ? 'Open' : 'Closed'}</span>`}${isClosedOrder(o) && !o.cancelled && !isArchived(o) && o.outstanding === 0 ? ' <span class="pill ok" data-ready-archive title="Every claim in this order is completed — it is ready to archive">✓ all completed</span>' : ''}</td>
        <td>${o.isPrivate ? '<span class="pill warn">Private</span>' : 'Public'}${o.isTest ? ' <span class="pill" data-test>Test</span>' : ''}</td><td>${fmtDate(o.closeDate)}</td><td>${fmtDate(o.paymentDeadline)}</td><td>${esc(o.proxy || '—')}${o.noProxy ? ' <span class="pill" data-no-proxy title="Ordered direct or on hand — left off the Proxy tab\'s Log a proxy payment list">not via a proxy</span>' : ''}</td>
        <td class="nowrap">${isArchived(o) ? `<button class="sm" data-act="open-items" data-id="${o.id}">Items (${o.items.length})</button> <button class="sm secondary" data-act="unarchive-order" data-id="${o.id}">Unarchive</button>` : `${o.isCards ? '<span class="pill" data-cards-managed title="Change a photocard bundle from the Cards tab">Managed in the Cards tab</span>' : `<button class="sm secondary" data-act="edit-order" data-id="${o.id}">Edit</button>`} <button class="sm" data-act="open-items" data-id="${o.id}">Items (${o.items.length})</button>${o.isCards ? '' : ` <button class="sm secondary danger" data-act="delete-order" data-id="${o.id}">Delete</button>`}${o.cancelled ? '' : ` <button class="sm secondary danger" data-act="cancel-order" data-id="${o.id}">Cancel…</button>`}${isClosedOrder(o) ? ` <button class="sm secondary" data-act="archive-order" data-id="${o.id}" title="Tuck this finished order away (every claim in it must be completed)">Archive</button>` : ''}`}</td></tr>
        ${editingId === o.id ? `<tr><td colspan="8">${orderForm(o)}</td></tr>` : ''}`;
  const orderTable = (list) => `<div class="scroll"><table class="grid"><thead><tr><th>Title</th><th>Group</th><th>Status</th><th>Listing</th><th>Closes</th><th>Payment due</th><th>Proxy</th><th></th></tr></thead><tbody>${list.map(orderRow).join('')}</tbody></table></div>`;
  // the list: open orders in a table, everything closed folded away underneath; the search box filters both
  // The open group orders come first, then (after the items panel, if one is open) the Closed and Archived sections.
  function listParts() {
    const q = orderQ.trim().toLowerCase(), hit = (o) => !q || [o.title, o.group, o.proxy].some((v) => (v || '').toLowerCase().includes(q));
    const open = orders.filter((o) => !isClosedOrder(o) && hit(o)), closed = orders.filter((o) => isClosedOrder(o) && !isArchived(o) && hit(o)), closedAll = orders.filter((o) => isClosedOrder(o) && !isArchived(o)).length;
    const archived = orders.filter((o) => isArchived(o) && hit(o)), archivedAll = orders.filter(isArchived).length, unfoldArchived = archivedOpen || (q && archived.length > 0);
    const unfold = closedOpen || (q && closed.length > 0) || closed.some((o) => o.id === editingId);                // searching, or editing one of them, opens it
    const openHtml = `<div class="card" id="openOrders">${open.length ? orderTable(open) : `<p class="muted" style="margin:0">${orders.length ? (q ? `No open group orders match “${esc(orderQ.trim())}”.` : 'No open group orders right now.') : 'No group orders yet. Create your first one above.'}</p>`}</div>`;
    const othersHtml = `${closedAll ? `<details class="card" id="closedOrders" ${unfold ? 'open' : ''}><summary><strong>Closed</strong> (${closedAll}${q ? `, ${closed.length} match` : ''}) <span class="sub">— closed, past their closing date, or cancelled</span></summary>${closed.length ? orderTable(closed) : `<p class="muted">No closed group orders match “${esc(orderQ.trim())}”.</p>`}</details>` : ''}
      ${archivedAll ? `<details class="card" id="archivedOrders" ${unfoldArchived ? 'open' : ''}><summary><strong>Archived</strong> (${archivedAll}${q ? `, ${archived.length} match` : ''}) <span class="sub">— finished and tucked away</span></summary>${archived.length ? orderTable(archived) : `<p class="muted">No archived group orders match “${esc(orderQ.trim())}”.</p>`}</details>` : ''}`;
    return { open: openHtml, others: othersHtml };
  }

  function draw() {
    { const d = $('#closedOrders', root); if (d) closedOpen = d.open; const a = $('#archivedOrders', root); if (a) archivedOpen = a.open; const ab = $('#addItemBox', root); if (ab && ab.dataset.order === String(itemsFor)) addItemOpen = ab.open; }          // only if that form is for the group order still showing                  // remember whether the Closed section was unfolded across redraws
    const proxies = [...new Set(orders.flatMap((o) => [o.proxy, ...o.items.map((i) => i.proxy)]).filter(Boolean))], parts = listParts();
    root.innerHTML = `
      <div class="row" style="margin:18px 0 10px"><h1 style="margin:0">Group orders</h1>
        <button data-act="toggle-new" class="${showNew ? 'secondary' : ''}">${showNew ? 'Close' : '＋ New group order'}</button></div>
      <details class="card" id="groupPics"><summary>Artist / group pictures and type (${groups.length})</summary>${groups.length ? '<p class="sub" style="margin:0 0 6px">The type is what the shop\'s filter chips (Boy bands, Girl groups…) use. Leave it blank and the group only shows under All.</p>' + groups.map((g) => `<div data-group-row="${g.id}">${GOM.pictureControl('group', g.id, g.cover, g.name)}<label class="sub" style="display:inline-block; margin:0 8px 0 0">Type</label><select data-kind-for="${g.id}" style="width:auto; display:inline-block"><option value="">— none —</option>${[['boy band', 'Boy band'], ['girl group', 'Girl group'], ['solo', 'Solo'], ['duo', 'Duo']].map(([v, l]) => `<option value="${v}" ${g.kind === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`).join('') : '<p class="muted">No artist groups yet — one is created with your first group order.</p>'}</details>
      <datalist id="proxyList">${proxies.map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
      ${showNew ? `<div class="card"><h2>New group order</h2>${orderForm(null)}</div>` : ''}
      ${dateNotice()}
      ${cancelPanel()}
      <div class="card"><input id="orderSearch" type="search" placeholder="Search group orders by name…" value="${esc(orderQ)}" aria-label="Search group orders" autocomplete="off"></div>
      <div id="orderList">${parts.open}</div>
      <div id="itemsArea">${itemsFor ? itemsPanel() : ''}${itemsFor && fixedFor ? fixedPanel() : ''}${itemsFor && benefitsFor === itemsFor ? benefitsPanel() : ''}</div>
      <div id="orderOthers">${parts.others}</div>`;
    $$('form[data-form="new-item"]', root).forEach(syncTypeFields);
  }

  // under "Claimed" in the items list: the purchase limit and how much of it is used (whole item, or the options that are full)
  const limitCell = (it) => {
    const l = it.limit; if (!l) return '';
    if (l.options && Object.values(l.options).some((x) => x.own)) {                                              // some option has a number of its own: say what is left of each
      const bits = Object.entries(l.options).map(([nm, x]) => `${esc(nm)} ${x.left > 0 ? `${x.left} left` : '<strong>full</strong>'}`);
      const head = l.scope === 'item' ? `Limit ${l.n} in total · ${l.left > 0 ? `${l.left} left` : '<strong>full</strong>'} · ` : l.n ? `Limit ${l.n} of each unless set · ` : '';
      return `<div class="sub" data-item-limit>${head}${bits.join(' · ')}</div>`;
    }
    if (l.scope === 'item') return `<div class="sub" data-item-limit>Limit ${l.n} · ${l.left > 0 ? `${l.left} left` : l.used > l.n ? `<strong>full (${l.used - l.n} over)</strong>` : '<strong>full</strong>'}</div>`;
    const full = Object.entries(l.options).filter(([, o]) => o.left === 0).map(([n]) => n);
    return `<div class="sub" data-item-limit>Limit ${l.n} of each${full.length ? ` · full: ${full.map(esc).join(', ')}` : ''}</div>`;
  };

  function syncTypeFields(form) {
    const type = form.elements.type.value;
    const extra = EXTRA[type];
    $('[data-extra]', form).hidden = !extra;
    if (extra) { $('[data-extra-label]', form).textContent = extra[0]; form.elements.extra.placeholder = extra[1]; }
    const pair = type === NOT_PAIR, wasPair = form.dataset.pair === '1';
    $('[data-setonly]', form).hidden = !(type === 'set' || pair);
    $('[data-paironly]', form).hidden = !pair;
    $('[data-kujionly]', form).hidden = type !== 'kuji';
    $$('[data-not]', form).forEach((el) => { el.hidden = pair; $$('input, select, textarea', el).forEach((i) => { i.disabled = pair; }); });          // what doesn't apply to a set for every member is hidden (and can't block the form)
    if (pair !== wasPair) form.elements.requiresFullSet.checked = pair;                                                                               // a set for every member starts with "every part must be claimed" ticked
    form.dataset.pair = pair ? '1' : '0';
    $('button[type="submit"]', form).textContent = pair ? 'Add a set for each member' : 'Add item';
    $('[data-limit-scope]', form).hidden = !['set', 'independent', 'size'].includes(type);
  }

  const showMsg = (form, text) => { const m = $('[data-msg]', form); m.textContent = text; m.className = 'msg'; m.hidden = !text; };
  const val = (form, name) => (form.elements[name].value || '').trim();
  // Deleting asks the server what depends on it first. If something real does (confirmed orders, money, a parcel…) it explains and stops; otherwise it says exactly what will go.
  async function deleteIt(kind, id, name = 'this') {
    const what = kind === 'orders' ? 'group order' : 'item';
    const c = await api('GET', `/api/admin/${kind}/${id}/delete-check`);
    if (!c.ok) return GOM.toast(errText(c), true);
    if (!c.json.canDelete) return GOM.alert(`“${name}” can't be deleted yet.\n\n${c.json.blockers.map((b) => `• ${b.message}`).join('\n')}`);
    const r = c.json.removes, n = (x, one, many) => `${x} ${x === 1 ? one : many}`, bits = [];
    if (kind === 'orders' && r.items) bits.push(n(r.items, 'item', 'items'));
    if (r.claims) bits.push(`${n(r.claims, 'unconfirmed request', 'unconfirmed requests')} from ${n(r.people, 'person', 'people')}`);
    if (r.fixed) bits.push(n(r.fixed, 'fixed claimer', 'fixed claimers'));
    if (r.pictures) bits.push(n(r.pictures, 'picture', 'pictures'));
    const ok = await GOM.confirm(`Delete the ${what} “${name}”?\n\n${bits.length ? `This also removes ${bits.join(', ')}.` : 'Nothing else depends on it.'}\n\nThis can't be undone.`, { ok: 'Delete it', cancel: 'Keep it' });
    if (!ok) return;
    const d = await api('DELETE', `/api/admin/${kind}/${id}`);
    if (!d.ok) return GOM.toast(errText(d), true);
    if (kind === 'orders' && itemsFor === id) itemsFor = null;
    editingItem = null; editingId = null;
    await reload(true); GOM.toast(`Deleted “${name}”.`);
  }

  const idsNow = () => (currentOrder().items || []).map((i) => i.id);
  async function saveOrder(ids) {                                                                              // the whole new order goes in one go; a changed list says so and refreshes
    const r = await api('POST', `/api/admin/orders/${itemsFor}/items/reorder`, { itemIds: ids });
    if (!r.ok) { GOM.toast(errText(r), true); if (r.json?.code === 'stale_list') await reload(true); return false; }
    await reload(true); return true;
  }
  let dragId = null;
  const rowOf = (e) => e.target.closest?.('tr[data-row-id]');
  const clearDrag = () => { dragId = null; root.querySelectorAll('tr.dragging, tr.drop-before, tr.drop-after').forEach((r) => r.classList.remove('dragging', 'drop-before', 'drop-after')); };
  const isAfter = (e, row) => { const r = row.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  function onDragStart(e) {
    const h = e.target.closest?.('[data-drag]'); if (!h) return;
    if (editingItem) { e.preventDefault?.(); return GOM.toast('Finish or cancel the edit first, then move items.', true); }
    dragId = Number(h.dataset.drag); try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragId)); } catch { /* some browsers need this, some don't have it */ }
    h.closest('tr').classList.add('dragging');
  }
  function onDragOver(e) {
    if (dragId === null) return; const row = rowOf(e); if (!row) return; e.preventDefault();
    root.querySelectorAll('tr.drop-before, tr.drop-after').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
    if (Number(row.dataset.rowId) !== dragId) row.classList.add(isAfter(e, row) ? 'drop-after' : 'drop-before');
  }
  async function onDrop(e) {
    if (dragId === null) return; const row = rowOf(e), from = dragId, after = row ? isAfter(e, row) : false; clearDrag(); if (!row) return; e.preventDefault();
    const target = Number(row.dataset.rowId); if (target === from) return;
    const before = idsNow(), ids = before.filter((x) => x !== from); ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, from);
    if (ids.join() !== before.join()) await saveOrder(ids);
  }
  async function reload(keepOpen) { const keep = itemsFor; await render(root); if (keepOpen) { itemsFor = keep; draw(); } }

  function parseExtra(type, raw) {
    const tokens = raw.split(',').map((t) => t.trim()).filter(Boolean);
    if (type === 'size') return { variants: tokens };
    if (type === 'independent' || type === 'set') {                                      // "Name=price" gives that member its own price (otherwise it uses the item's price)
      return { members: tokens.map((t) => {
        const i = t.lastIndexOf('=');
        if (i === -1) return t;
        const price = Number(t.slice(i + 1));
        if (!t.slice(i + 1).trim() || Number.isNaN(price)) throw new Error(`"${t.slice(0, i).trim()}" has a price that isn't a number — write it like Diary=2.`);
        return { name: t.slice(0, i).trim(), price };
      }) };
    }
    return {};
  }

  async function onSubmit(e) {
    e.preventDefault();
    const form = e.target, kind = form.dataset.form;
    showMsg(form, '');
    if (kind === 'new-order') {
      let groupId = Number(form.elements.group.value);
      const newName = val(form, 'newGroup');
      if (newName) {
        const members = val(form, 'newGroupMembers').split(',').map((s) => s.trim()).filter(Boolean);
        const g = await api('POST', '/api/admin/groups', { name: newName, members });
        if (!g.ok) return showMsg(form, errText(g));
        groupId = g.json.id;
      }
      if (!groupId) return showMsg(form, 'Choose a group, or type a new group name.');
      const r = await api('POST', '/api/admin/orders', {
        groupId, title: val(form, 'title'), status: val(form, 'status'), isPrivate: form.elements.isPrivate.checked, acceptsLinks: form.elements.acceptsLinks.checked, noProxy: form.elements.noProxy.checked, isTest: form.elements.isTest.checked,
        closeDate: val(form, 'closeDate') || null, paymentDeadline: val(form, 'paymentDeadline') || null,
        expectedShipDate: val(form, 'expectedShipDate') || null, proxy: val(form, 'proxy') || null,
      });
      if (!r.ok) return showMsg(form, errText(r));
      showNew = false; itemsFor = r.json.id; addItemOpen = true; await render(root); GOM.toast('Group order created — now add its items.');
    } else if (kind === 'edit-order') {
      const r = await api('PATCH', `/api/admin/orders/${form.dataset.id}`, {
        title: val(form, 'title'), status: val(form, 'status'), isPrivate: form.elements.isPrivate.checked, acceptsLinks: form.elements.acceptsLinks.checked, noProxy: form.elements.noProxy.checked, isTest: form.elements.isTest.checked,
        closeDate: val(form, 'closeDate') || null, paymentDeadline: val(form, 'paymentDeadline') || null,
        expectedShipDate: val(form, 'expectedShipDate') || null, proxy: val(form, 'proxy') || null,
      });
      if (!r.ok) return showMsg(form, errText(r));
      const mode = val(form, 'markupMode'), cur = orders.find((x) => x.id === Number(form.dataset.id));
      if (mode && (mode !== (cur?.markupMode || 'default') || (mode === 'custom' && Number(val(form, 'markupPct')) !== Number(cur?.markupPct)))) {
        const m = await api('PUT', `/api/admin/orders/${form.dataset.id}/markup`, { mode, ...(mode === 'custom' ? { pct: Number(val(form, 'markupPct')) } : {}) });
        if (!m.ok) return showMsg(form, `Saved, but the markup setting wasn't: ${errText(m)}`);
      }
      editingId = null; await reload(true); GOM.toast('Saved.');
    } else if (kind === 'benefit') {
      const itemIds = $$('input[name="items"]:checked', form).map((c) => Number(c.value)); if (!itemIds.length) return showMsg(form, 'Tick at least one item that counts toward the spend.');
      const bonusVal = val(form, 'bonusItemId'), data = { title: val(form, 'title'), threshold: Number(val(form, 'threshold')), quantity: Number(val(form, 'quantity')), itemIds, ...(bonusVal === 'new' ? { newBonusTitle: val(form, 'newBonusTitle') } : { bonusItemId: Number(bonusVal) }) };
      const r = form.dataset.id ? await api('PATCH', `/api/admin/benefits/${form.dataset.id}`, data) : await api('POST', `/api/admin/orders/${benefitsFor}/benefits`, data);
      if (!r.ok) return showMsg(form, errText(r));
      if (data.newBonusTitle) await render(root);                                                              // the offer just created a bonus item: show it in your items list
      benefitEdit = null; await loadBenefits(); if (benefitOpen) await loadWho(); draw(); GOM.toast('Offer saved.');
    } else if (kind === 'new-item' && val(form, 'type') === 'pair-sets') {                                  // a set for every member: one small member set per member, all at once
      let parts; try { parts = parseExtra('set', val(form, 'parts')).members.map((m) => (typeof m === 'string' ? { name: m, price: null } : m)); } catch (err) { return showMsg(form, err.message); }
      if (parts.length < 2 || parts.some((x) => x.price === null)) return showMsg(form, 'Give at least two parts, each with a price — for example Pouch=8, Photocard=3.');
      const members = val(form, 'extra').split(',').map((t) => t.trim()).filter(Boolean); if (!members.length) return showMsg(form, 'Add at least one member.');
      const r = await api('POST', `/api/admin/orders/${form.dataset.id}/paired-sets`, { title: val(form, 'title'), members, parts, requiresFullSet: form.elements.requiresFullSet.checked, sizeBucket: val(form, 'sizeBucket'), paymentDeadline: val(form, 'paymentDeadline') || null, closeDate: val(form, 'closeDate') || null, proxy: val(form, 'proxy') || null });
      if (!r.ok) return showMsg(form, errText(r));
      await reload(true); GOM.toast(`Made ${r.json.ids.length} set${r.json.ids.length === 1 ? '' : 's'}.`);
    } else if (kind === 'new-item') {
      if (!form.elements.priceTbc.checked && val(form, 'price') === '') return showMsg(form, 'Enter a price, or tick "price to be confirmed".');   // an empty box must never become £0.00
      const type = val(form, 'type');
      let extra;
      let kujiPrizes = []; if (type === 'kuji') { kujiPrizes = String(form.elements.kujiPrizes?.value || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf(':'); return i > 0 ? { tier: l.slice(0, i).trim(), name: l.slice(i + 1).trim() } : { tier: '', name: l }; }); const badLine = kujiPrizes.find((x) => !x.tier || !x.name); if (badLine) return showMsg(form, `Write each prize as “Tier: Prize” (for example “A: Signed polaroid”) — “${badLine.name}” has no tier.`); }
      try { extra = type === 'kuji' ? {} : parseExtra(type, val(form, 'extra')); } catch (err) { return showMsg(form, err.message); }
      const body = {
        type: type === 'kuji' ? 'normal' : type, ...(type === 'kuji' ? { kuji: { tiers: val(form, 'kujiTiers'), lastOne: val(form, 'kujiLastOne'), prizes: kujiPrizes } } : {}), title: val(form, 'title'), description: val(form, 'description'), ...priceBody(form), sizeBucket: val(form, 'sizeBucket'), weightG: val(form, 'weightG') === '' ? null : Number(val(form, 'weightG')),
        paymentDeadline: val(form, 'paymentDeadline') || null, closeDate: val(form, 'closeDate') || null, proxy: val(form, 'proxy') || null, ...extra,
        noEms: form.elements.noEms.checked, noCustoms: form.elements.noCustoms.checked, hidden: form.elements.hidden.checked, noProxy: form.elements.noProxy.checked, purchaseLimit: val(form, 'purchaseLimit') === '' ? null : Number(val(form, 'purchaseLimit')), limitScope: ['set', 'independent', 'size'].includes(type) ? val(form, 'limitScope') : 'item',
      };
      if (type === 'set') body.requiresFullSet = form.elements.requiresFullSet.checked;
      const r = await api('POST', `/api/admin/orders/${form.dataset.id}/items`, body);
      if (!r.ok) return showMsg(form, errText(r));
      await reload(true); GOM.toast('Item added.');
    } else if (kind === 'add-fixed') {
      const r = await api('POST', `/api/admin/items/${form.dataset.id}/fixed`, { handle: val(form, 'handle'), member: val(form, 'member') });
      if (!r.ok) return showMsg(form, errText(r));
      await loadFixed(); draw(); GOM.toast(`Added — reserved in Set ${r.json.setNumber}.`);
    } else if (kind === 'copy-fixed') {
      const r = await api('POST', `/api/admin/items/${form.dataset.id}/fixed/copy`, { fromItemId: Number(val(form, 'from')) });
      if (!r.ok) return showMsg(form, errText(r));
      await loadFixed(); draw();
      GOM.toast(`Copied ${r.json.added} regular${r.json.added === 1 ? '' : 's'}.`);
      if (r.json.skipped.length) await GOM.alert(`Some weren't copied:\n\n${r.json.skipped.join('\n')}`);
    } else if (kind === 'edit-item') {
      scopeChoice(form);                                                                                   // is the price different from what it was? then the choice must be showing
      if (!form.elements.priceTbc.checked && val(form, 'price') === '') return showMsg(form, 'Enter a price, or tick "price to be confirmed".');
      const renames = [], prices = [], memberLimits = [], variantLimits = [];
      for (const inp of $$('input[data-member-id]', form)) {
        const name = inp.value.trim(); if (!name) return showMsg(form, "A member's name can't be blank."); if (name !== inp.dataset.orig) renames.push({ id: Number(inp.dataset.memberId), name });
        const raw = inp.parentElement.querySelector('[data-member-price]').value.trim(), price = raw === '' ? null : Number(raw); if (price !== null && (Number.isNaN(price) || price < 0)) return showMsg(form, `“${name}” has a price that isn't a number.`);
        if ((price === null ? '' : String(price)) !== (inp.dataset.origPrice === '' ? '' : String(Number(inp.dataset.origPrice)))) prices.push({ id: Number(inp.dataset.memberId), price });
        const lbox = inp.parentElement.querySelector('[data-member-limit]');                                         // a number for just this member (blank = none of its own)
        if (lbox) { const lraw = lbox.value.trim(), lim = lraw === '' ? null : Number(lraw); if (lim !== null && (!Number.isInteger(lim) || lim < 1)) return showMsg(form, `“${name}” needs a limit that's a whole number, 1 or more — or leave it blank.`); if ((lim === null ? '' : String(lim)) !== lbox.dataset.origLimit) memberLimits.push({ id: Number(inp.dataset.memberId), limit: lim }); }
      }
      for (const inp of $$('input[data-variant-id]', form)) {                                                      // …and for each size
        const lraw = inp.value.trim(), lim = lraw === '' ? null : Number(lraw), label = inp.getAttribute('aria-label').replace(/^Limit for size /, '').replace(/ \(blank.*$/, '');
        if (lim !== null && (!Number.isInteger(lim) || lim < 1)) return showMsg(form, `Size ${label} needs a limit that's a whole number, 1 or more — or leave it blank.`);
        if ((lim === null ? '' : String(lim)) !== inp.dataset.origLimit) variantLimits.push({ id: Number(inp.dataset.variantId), limit: lim });
      }
      const r = await api('PATCH', `/api/admin/items/${form.dataset.id}`, {
        ...(renames.length ? { renameMembers: renames } : {}), ...(prices.length ? { memberPrices: prices } : {}), ...(memberLimits.length ? { memberLimits } : {}), ...(variantLimits.length ? { variantLimits } : {}),
        title: val(form, 'title'), ...priceBody(form), ...(form.querySelector('[data-price-scope]') && !form.querySelector('[data-price-scope]').hidden ? { priceScope: form.elements.priceScope.value } : {}), description: val(form, 'description'), weightG: val(form, 'weightG') === '' ? null : Number(val(form, 'weightG')),
        paymentDeadline: val(form, 'paymentDeadline') || null, closeDate: val(form, 'closeDate') || null, proxy: val(form, 'proxy') || null,
        noEms: form.elements.noEms.checked, noCustoms: form.elements.noCustoms.checked, hidden: form.elements.hidden.checked, noProxy: form.elements.noProxy.checked, purchaseLimit: val(form, 'purchaseLimit') === '' ? null : Number(val(form, 'purchaseLimit')), ...(form.elements.limitScope ? { limitScope: val(form, 'limitScope') } : {}),
      });
      if (!r.ok) return showMsg(form, errText(r));
      const keptSets = form.querySelector('[data-price-scope]') && !form.querySelector('[data-price-scope]').hidden && form.elements.priceScope.value === 'newSets', wasPrice = form.elements.price.dataset.orig;
      editingItem = null; await reload(true);
      const n = r.json.repriced, mr = r.json.memberRepriced || 0, ren = r.json.renamed || [], mp = r.json.memberPriced || [];
      const changes = [...ren.map((c) => `“${c.from}” is now “${c.to}”${c.claims ? ` (${c.claims} claim${c.claims === 1 ? '' : 's'} updated)` : ''}`), ...mp.map((c) => `“${c.name}” is now ${c.to === null ? "the item's price" : money(c.to)}`)];
      const memberNote = mp.length && mr ? ` ${mr} unsecured claim${mr === 1 ? '' : 's'} now use${mr === 1 ? 's' : ''} it; secured claims keep theirs.` : '';
      const itemNote = !n ? '' : form.elements.priceTbc.checked ? ` ${n} unsecured claim${n === 1 ? ' is' : 's are'} now marked price TBC. Secured claims keep theirs.` : ` ${n} unsecured claim${n === 1 ? ' now uses' : 's now use'} the new price. Secured claims keep theirs.`;
      const setNote = keptSets && wasPrice !== '' ? ` Sets already started stay at ${money(Number(wasPrice))}; new sets use the new price.` : '';
      GOM.toast(!changes.length && !n && !setNote ? 'Saved.' : `Saved —${changes.length ? ` ${changes.join('; ')}.` : ''}${memberNote}${itemNote}${setNote}`);
    }
  }

  async function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = Number(b.dataset.id);
    switch (b.dataset.act) {
      case 'toggle-new': showNew = !showNew; editingId = null; draw(); break;
      case 'edit-order': editingId = id; showNew = false; draw(); break;
      case 'cancel-edit': editingId = null; draw(); break;
      case 'benefits': benefitsFor = itemsFor; benefitEdit = null; benefitOpen = null; benefitData = null; benefitAll = false; await loadBenefits(); draw(); $('#benefitsPanel', root)?.scrollIntoView?.(); break;
      case 'close-benefits': benefitsFor = null; benefitEdit = null; benefitOpen = null; draw(); break;
      case 'benefit-new': benefitEdit = 'new'; draw(); break;
      case 'benefit-edit': benefitEdit = id; draw(); break;
      case 'benefit-cancel': benefitEdit = null; draw(); break;
      case 'benefit-tick-all': $$('[data-benefit-items] input[type="checkbox"]', root).forEach((c) => { c.checked = true; }); break;
      case 'benefit-who': benefitOpen = benefitOpen === id ? null : id; benefitData = null; draw(); await loadWho(); draw(); break;
      case 'benefit-all': benefitAll = b.checked; await loadWho(); draw(); break;
      case 'benefit-add': await grantBenefit(id, [b.dataset.key]); break;
      case 'benefit-add-all': {
        const t = benefitData?.totals, offer = benefitOffers.find((x) => x.id === id); if (!t?.toAdd) break;
        if (await GOM.confirm(`Add ${t.toAdd} × “${offer?.bonusTitle}” to ${t.qualifying} ${t.qualifying === 1 ? 'person' : 'people'}?\n\nEach person gets what their spend has earned, as a free claim waiting to be ordered.`, { ok: 'Add them all', cancel: 'Not yet' })) await grantBenefit(id, 'all');
        break;
      }
      case 'benefit-hide-bonus': {
        const offer = benefitOffers.find((x) => x.id === id); const r = await api('PATCH', `/api/admin/items/${b.dataset.item}`, { hidden: true, noEms: true, noCustoms: true }); if (!r.ok) { GOM.toast(errText(r), true); break; }
        await render(root); await loadBenefits(); if (benefitOpen) await loadWho(); draw(); GOM.toast(`“${offer?.bonusTitle}” is now hidden from joiners.`); break;
      }
      case 'benefit-delete': {
        const offer = benefitOffers.find((x) => x.id === id); if (!(await GOM.confirm(`Delete the offer “${offer?.title}”?`, { ok: 'Delete it', cancel: 'Keep it' }))) break;
        const r = await api('DELETE', `/api/admin/benefits/${id}`); if (!r.ok) { GOM.toast(errText(r), true); break; }
        if (benefitOpen === id) { benefitOpen = null; benefitData = null; } await loadBenefits(); draw(); GOM.toast('Offer deleted.'); break;
      }
      case 'archive-order': {
        const o = orders.find((x) => x.id === id); const r = await api('POST', `/api/admin/orders/${id}/archive`, {});
        if (!r.ok) { await GOM.alert(r.json?.error || errText(r)); break; }                                        // not completed yet / still open: said plainly, with what's left
        await render(root); GOM.toast(`Archived “${o?.title}”.`); break;
      }
      case 'unarchive-order': {
        const o = orders.find((x) => x.id === id); const r = await api('POST', `/api/admin/orders/${id}/unarchive`, {}); if (!r.ok) { GOM.toast(errText(r), true); break; }
        await render(root); GOM.toast(`“${o?.title}” is back in Closed.`); break;
      }
      case 'split-prices': {                                       // names like "70x110=0.70": move the price into the price box (you still press Save)
        let n = 0; for (const inp of $$('input[data-member-id]', root)) { const m = SPLIT.exec(inp.value.trim()); if (!m) continue; inp.value = m[1].trim(); inp.parentElement.querySelector('[data-member-price]').value = String(Number(m[2])); n += 1; }
        b.closest('[data-members-edit]').insertAdjacentHTML('beforeend', `<p class="sub" data-split-note>Moved ${n} price${n === 1 ? '' : 's'} into the price boxes — check them, then press Save.</p>`); b.hidden = true; break;
      }
      case 'open-items': benefitsFor = null; benefitEdit = null; if (itemsFor !== id) addItemOpen = false; itemsFor = id; editingItem = null; draw(); $('#itemsPanel', root)?.scrollIntoView?.(); break;
      case 'close-items': addItemOpen = false; itemsFor = null; editingItem = null; fixedFor = null; benefitsFor = null; benefitEdit = null; draw(); break;
      case 'fixed': fixedFor = id; await loadFixed(); draw(); break;
      case 'close-fixed': fixedFor = null; draw(); break;
      case 'remove-fixed': {
        const ok = await GOM.confirm(`Remove @${b.dataset.handle}'s fixed claim on ${b.dataset.member}?\n\nTheir claim is cancelled, anything they've already paid goes back to them as credit (unless their handle is blocked), and the part opens up for others.`, { ok: 'Remove it', cancel: 'Keep it' });
        if (!ok) return;
        const r = await api('DELETE', `/api/admin/fixed/${id}`);
        if (!r.ok) return GOM.toast(errText(r), true);
        await loadFixed(); draw(); GOM.toast(r.json.refunded > 0 ? `Removed. £${r.json.refunded.toFixed(2)} returned as credit.` : 'Removed.');
        break;
      }
      case 'cancel-order': case 'cancel-item': {
        const kind = b.dataset.act === 'cancel-order' ? 'order' : 'item';
        const r = await api('GET', `/api/admin/${kind}s/${id}/cancel-plan`);
        if (!r.ok) return GOM.toast(errText(r), true);
        cancelFlow = { kind, id, plan: r.json }; draw();
        const panel = $('#cancelPanel', root); panel?.scrollIntoView?.({ block: 'center' }); $('#cancelTyped', root)?.focus(); break;
      }
      case 'cancel-close': cancelFlow = null; draw(); break;
      case 'cancel-go': {
        const { kind, id: cid, plan: p } = cancelFlow, typed = $('#cancelTyped', root).value, s = p.summary;
        if (norm(typed) !== norm(p.title)) return;
        const ok = await GOM.confirm(`Really cancel “${p.title}”?\n\n${s.claims ? `${s.claims} claim${s.claims === 1 ? '' : 's'} will be cancelled${s.credit > 0 ? ` and ${money(s.credit)} returned to people as credit` : ''}.` : 'No claims will change.'} Nobody is emailed. This can't be undone.`, { ok: 'Yes, cancel it', cancel: 'Go back' });
        if (!ok) return;
        const r = await api('POST', `/api/admin/${kind}s/${cid}/cancel`, { confirm: typed });
        if (!r.ok) return GOM.toast(errText(r), true);
        cancelFlow = null; await reload(true); GOM.toast(`Cancelled “${r.json.title}” — ${r.json.claims} claim${r.json.claims === 1 ? '' : 's'}${r.json.credit > 0 ? `, ${money(r.json.credit)} returned as credit` : ''}.`); break;
      }
      case 'delete-item': await deleteIt('items', id, currentOrder().items?.find((x) => x.id === id)?.title); break;
      case 'delete-order': await deleteIt('orders', id, orders.find((x) => x.id === id)?.title); break;
      case 'edit-item': editingItem = id; draw(); break;
      case 'item-close': {
        const it = currentOrder().items.find((i) => i.id === id);
        if (!(await GOM.confirm(`Close “${it.title}” for claims now?\n\nJoiners will see it greyed out, saying “Closed for claims”. The rest of the group order stays open, anything already claimed is untouched, and you can reopen it any time.`, { ok: 'Close it', cancel: 'Not yet' }))) break;
        const r = await api('PATCH', `/api/admin/items/${id}`, { closed: true }); if (!r.ok) return GOM.toast(errText(r), true); await reload(true); GOM.toast('Closed for claims.'); break;
      }
      case 'item-up': case 'item-down': {                                                                          // one place up or down
        if (editingItem) return GOM.toast('Finish or cancel the edit first, then move items.', true);
        const ids = idsNow(), i = ids.indexOf(id), j = b.dataset.act === 'item-up' ? i - 1 : i + 1; if (i < 0 || j < 0 || j >= ids.length) break;
        [ids[i], ids[j]] = [ids[j], ids[i]]; await saveOrder(ids); break;
      }
      case 'item-move': {                                                                                          // to another group order: say what changes, then ask
        const toId = Number(b.closest('[data-move-item]').querySelector('[data-move-target]').value); if (!toId) return GOM.toast('Choose the group order to move it to.', true);
        const pv = await api('POST', `/api/admin/items/${id}/move`, { toOrderId: toId, preview: true }); if (!pv.ok) return GOM.toast(errText(pv), true);
        const p = pv.json, day = (d) => (d ? fmtDate(d) : 'no date'), today = new Date().toISOString().slice(0, 10);
        const lines = [`Move “${p.item}” from “${p.from.title}” to “${p.to.title}”?`, p.claims ? `Its ${p.claims} claim${p.claims === 1 ? '' : 's'} (${p.liveClaims} not cancelled) move with it — nothing is deleted or re-made.` : 'It has no claims yet.', "It goes to the end of that group order's list."];
        if (p.payBy.changes) lines.push(`Pay-by date: ${day(p.payBy.from)} → ${day(p.payBy.to)} for claims secured from now on (claims already secured keep theirs).`);
        if (p.proxy.changes) lines.push(`Proxy: ${p.proxy.from || 'none'} → ${p.proxy.to || 'none'}.`);
        if (p.to.status === 'closed' || (p.to.closeDate && p.to.closeDate < today)) lines.push(`“${p.to.title}” is closed, so joiners won't be able to claim this item there.`);
        if (!(await GOM.confirm(lines.join('\n\n'), { ok: 'Move it', cancel: 'Not yet' }))) break;
        const r = await api('POST', `/api/admin/items/${id}/move`, { toOrderId: toId }); if (!r.ok) return GOM.toast(errText(r), true);
        editingItem = null; await reload(true); GOM.toast(`Moved “${p.item}” to “${p.to.title}”.`); break;
      }
      case 'item-hide': {                                                           // one click: off the joiners' order page. Claims already on it are untouched, and Show brings it back.
        const r = await api('PATCH', `/api/admin/items/${id}`, { hidden: true }); if (!r.ok) return GOM.toast(errText(r), true); await reload(true); GOM.toast('Hidden from joiners. Claims already on it are untouched.'); break;
      }
      case 'item-show': {                                                           // asks first: a hidden item may be a bonus you keep hidden on purpose
        const it = currentOrder().items.find((i) => i.id === id);
        if (!(await GOM.confirm(`Show “${it.title}” to joiners again?\n\n${it.closed ? 'It is closed, so they will see it greyed out, saying “Closed for claims”.' : 'They will be able to see it and claim it.'}`, { ok: 'Show it', cancel: 'Not yet' }))) break;
        const r = await api('PATCH', `/api/admin/items/${id}`, { hidden: false }); if (!r.ok) return GOM.toast(errText(r), true); await reload(true); GOM.toast('Showing it to joiners again.'); break;
      }
      case 'item-reopen': {
        const it = currentOrder().items.find((i) => i.id === id), clears = !!it.closeDate && it.closeDate < ukToday();           // its own date has passed: reopening clears it too
        if (!(await GOM.confirm(`Reopen “${it.title}” for claims?${clears ? `\n\nIts closing date (${fmtDate(it.closeDate)}) has passed, so that date is cleared as well — it will then follow the group order.` : ''}`, { ok: 'Reopen it', cancel: 'Not yet' }))) break;
        const r = await api('PATCH', `/api/admin/items/${id}`, { closed: false }); if (!r.ok) return GOM.toast(errText(r), true); await reload(true); GOM.toast('Reopened.'); break;
      }
      case 'cancel-item-edit': editingItem = null; draw(); break;
      case 'fill-members': {
        const form = b.closest('form');
        const g = groups.find((x) => x.name === currentOrder().group);
        if (!g || !g.members.length) return GOM.alert(`There's no member list saved for ${currentOrder().group || 'this group'} yet. Type the names in, separated by commas.`);
        form.elements.extra.value = g.members.join(', ');
        break;
      }
      default:
    }
  }

  async function onChange(e) {
    if (e.target.dataset.kindFor) {                                                      // a group's type (Boy band / Girl group / Solo / Duo)
      const r = await api('PATCH', `/api/admin/groups/${e.target.dataset.kindFor}`, { kind: e.target.value || null });
      if (!r.ok) return GOM.toast(errText(r), true);
      const g = groups.find((x) => x.id === Number(e.target.dataset.kindFor)); if (g) g.kind = e.target.value || null;
      return GOM.toast('Saved.');
    }
    if (e.target.name === 'type' && e.target.form) syncTypeFields(e.target.form);
    if (e.target.matches?.('form[data-form="benefit"] select[name="bonusItemId"]')) $('[data-new-bonus]', e.target.form).hidden = e.target.value !== 'new';          // naming the new bonus item
  }

  // Fixed claimers: as you type a handle, people already signed up to the site are suggested. Anyone else is fine too — they're added as a new person. Updated IN PLACE, so the cursor never moves.
  let fixedLook = { for: '', exact: false, blocked: false, matches: [] }, fixedTimer = null;
  const fixedHandle = (v) => String(v || '').trim().replace(/^@+/, '').toLowerCase();
  function fixedHint(form) {
    const h = fixedHandle(form.elements.handle.value), hint = $('[data-fixed-hint]', form), fresh = h && fixedLook.for === h;                   // only once the server has answered for exactly what is typed
    const text = fresh && fixedLook.blocked ? `@${h} is blocked — unblock them on the People tab first.` : fresh && !fixedLook.exact ? `@${h} isn't on the site yet — that's fine, they'll be added as a new person.` : '';
    hint.hidden = !text; hint.textContent = text;
    // a browser only offers suggestions that match what's typed, so if you type or paste "@maiju" the suggestions carry the "@" too (the server accepts either)
    const at = /^\s*@/.test(form.elements.handle.value) ? '@' : '', dl = $('#fixedHandles', form); if (dl) dl.innerHTML = fixedLook.matches.map((x) => `<option value="${at}${esc(x)}">`).join('');
  }
  function fixedLookupLater(form) {
    clearTimeout(fixedTimer);
    fixedTimer = setTimeout(async () => {
      const h = fixedHandle(form.elements.handle.value);
      if (!h) { fixedLook = { for: '', exact: false, blocked: false, matches: [] }; return fixedHint(form); }
      const r = await api('GET', `/api/admin/joiners/lookup?q=${encodeURIComponent(h)}`);
      if (!r.ok || fixedHandle(form.elements.handle.value) !== h) return;                                      // the answer is for something no longer typed
      fixedLook = { for: h, exact: !!r.json.exact, blocked: !!r.json.blocked, matches: r.json.matches || [] }; fixedHint(form);
    }, 160);
  }

  GOM.registerTab({
    id: 'orders', label: 'Group Orders',
    async render(el) { await render(el); el.onclick = onClick; el.onsubmit = onSubmit; el.onchange = onChange; el.ondragstart = onDragStart; el.ondragover = onDragOver; el.ondrop = onDrop; el.ondragend = clearDrag; el.oninput = (e) => {
      if (e.target.matches?.('form[data-form="add-fixed"] input[name="handle"]')) { fixedHint(e.target.form); fixedLookupLater(e.target.form); return; }
      if (e.target.id === 'orderSearch') {                                                   // only the LIST is redrawn, so the cursor stays in the box
        { const d = $('#closedOrders', root); if (d) closedOpen = d.open; const a = $('#archivedOrders', root); if (a) archivedOpen = a.open; }
        orderQ = e.target.value; { const parts = listParts(); $('#orderList', root).innerHTML = parts.open; $('#orderOthers', root).innerHTML = parts.others; } return;
      }
      if (e.target.id === 'cancelTyped' && cancelFlow) $('[data-act="cancel-go"]', root).disabled = norm(e.target.value) !== norm(cancelFlow.plan.title); }; },
  });
})();
