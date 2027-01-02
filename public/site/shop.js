// The shop: browse group orders, fill a basket, claim with just an Instagram handle.
// Claiming never needs an account. Afterwards we offer to add an email so people can see their orders and pay.
(function () {
  const { esc, money, fmtDate, $, $$, api, errText, normalizeHandle, store } = SITE;
  const MAX_QTY = 20;
  let notice = null, orders = [], shopItems = [], shopGroups = [], shopGroup = null, loaded = false;       // shopGroup: the artist filter on the Shop page (null = all, an artist's id, or 'other')
  let basket = store.sget('sos_basket', []);   // [{ key, itemId, orderTitle, title, label, price, qty, member, variant }]
  let together = store.sget('sos_together', {});  // { itemId: true } — "keep these together in the same set"
  let done = null;                              // result of the last submit, shown as the confirmation page
  let sending = false;                          // a claim is on its way: the button is locked and a second press does nothing
  let typedHandle = '';                         // the handle they typed, kept if the claim didn't go through
  let dup = null;                               // { have, handle } — "You already have … — claim another?" shown on the basket page, waiting for their answer
  // The confirmation is KEPT for half an hour (this tab): Back, Refresh or wandering off never makes people wonder whether their claim went through — and it is what stops them claiming it again.
  const RECENT_MS = 30 * 60 * 1000;
  const recentClaim = () => { const r = store.sget('sos_done', null); return r && r.done && !r.dismissed && Date.now() - r.at < RECENT_MS ? r : null; };
  const recentBanner = () => {
    const r = recentClaim(); if (!r) return ''; const n = r.done.lines.reduce((x, l) => x + l.qty, 0), at = new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `<div class="card" data-recent-claim style="border:2px solid var(--ok-line); background:var(--ok-bg); color:var(--ok-ink)"><div class="row"><div><strong>✓ Your claim went through</strong> — ${n} item${n === 1 ? '' : 's'} for @${esc(r.done.handle.name)}, at ${esc(at)}. <a href="#/done">See what you claimed</a></div><button type="button" class="sm secondary" data-act="dismiss-recent" aria-label="Dismiss this message">✕</button></div></div>`;
  };
  // They asked to claim something their handle already has: the question, and what each answer does
  const dupCard = () => `<div class="card" data-dup style="border:2px solid var(--warn-line); background:var(--warn-bg); color:var(--warn-ink)"><p style="margin:0 0 6px"><strong>You already have ${esc(dup.have.map((h) => `${h.count} × ${h.label}`).join(', '))} — claim another?</strong></p>
    <p style="margin:0 0 10px">If you were just making sure your claim went through — it did. Only claim another if you really want a second one.</p><div class="btn-row"><button type="button" data-act="dup-yes">Yes, claim another</button><button type="button" class="secondary" data-act="dup-no">No, take ${dup.have.length === 1 ? 'it' : 'them'} out of my basket</button></div></div>`;
  const view = $('#view');

  const saveBasket = () => { store.sset('sos_basket', basket); store.sset('sos_together', together); drawHeader(); };

  // The same rules the server applies (kept identical on purpose): a set holds ONE of each part, so asking for the same part
  // more than once spreads it across sets; "together" goes round by round. Only a preview here — the server places for real.
  function planSet(roster, parts, tog, held) {
    const taken = held.map((s) => new Set(s)); const at = (i) => (taken[i] ||= new Set()); const out = [];
    const place = (group) => { let i = 0; while (group.some((m) => at(i).has(m))) i++; group.forEach((m) => { at(i).add(m); out.push({ member: m, setIdx: i }); }); };
    if (tog && parts.length > 1) {
      const qty = {}; parts.forEach((m) => { qty[m] = (qty[m] || 0) + 1; });
      const rounds = Math.max(...Object.values(qty));
      for (let r = 0; r < rounds; r++) place(roster.filter((m) => qty[m] > r));
    } else parts.forEach((m) => place([m]));
    return out;
  }
  // ── open spots: where a part would go, and a grid of the sets (a set the GOM has already secured still has real open spots) ──
  const candidateSets = (it) => it.sets.filter((s) => s.decision !== 'cancelled');             // the same sets the server places into
  const openIn = (it, name) => candidateSets(it).filter((s) => !s.taken.includes(name)).map((s) => s.number);
  const spotText = (nums) => (nums.length ? `open in Set ${nums.slice(0, 3).join(', ')}${nums.length > 3 ? ` +${nums.length - 3} more` : ''}` : 'next one starts a new set');
  const moreSets = new Set();                                                                   // item ids showing ALL their sets with room (the page redraws on every click)
  const SETS_SHOWN = 5, SETS_MAX = 40;
  // Where the open spots are: one row per set that still has room, like the GOM's Sets tab — a dot per part (a RINGED dot is an open spot, a filled one is taken), how many are taken,
  // and the open members written out. A set the GOM has already secured still has real open spots (its taken dots are green). Display only: a part always goes in the earliest set where it's open.
  function setGrid(it) {
    const cand = candidateSets(it); if (!cand.length) return '';
    const names = it.members.map((m) => m.name), room = cand.filter((x) => names.some((n) => !x.taken.includes(n))), full = cand.length - room.length;
    const all = moreSets.has(it.id), shown = room.slice(0, all ? SETS_MAX : SETS_SHOWN);
    const row = (x) => {
      const open = names.filter((n) => !x.taken.includes(n)), takenN = names.length - open.length;
      return `<div class="spotrow" data-set="${x.number}"><strong>Set ${x.number}</strong>${x.decision === 'secured' ? ' <span class="pill ok">secured</span>' : ''}
        <span class="dots lg" role="img" aria-label="${takenN} of ${names.length} taken">${names.map((n) => (x.taken.includes(n) ? `<i class="dot ${x.decision === 'secured' ? 'lock' : 'gone'}" data-taken title="${esc(n)} — taken"></i>` : `<i class="dot free" data-open title="${esc(n)} — open"></i>`)).join('')}</span>
        <span class="sub" data-count>${takenN} of ${names.length} taken</span><span class="spotopen" data-open-names><strong>Open:</strong> ${open.map(esc).join(', ')}</span></div>`;
    };
    return `<div class="spotmap" data-spotmap="${it.id}"><div class="row" style="margin-bottom:2px"><strong>Where the open spots are</strong><span class="sub legend"><i class="dot free"></i> open <i class="dot gone"></i> taken${shown.some((x) => x.decision === 'secured') ? ' <i class="dot lock"></i> taken, set secured' : ''}</span></div>
      ${room.length ? shown.map(row).join('') : '<p class="sub">Every set so far is full — a new one starts when you claim.</p>'}
      ${room.length > SETS_SHOWN ? `<button type="button" class="sm secondary" data-act="moresets" data-item="${it.id}" style="margin:6px 0">${all ? 'Show fewer sets' : `Show ${room.length - SETS_SHOWN} more set${room.length - SETS_SHOWN === 1 ? '' : 's'}`}</button>` : ''}
      ${all && room.length > SETS_MAX ? `<p class="sub">…and ${room.length - SETS_MAX} more sets with room.</p>` : ''}${full ? `<p class="sub">${full} full set${full === 1 ? '' : 's'} not shown.</p>` : ''}
      <p class="sub">A part you claim goes in the earliest set where it's open. Sets marked <em>secured</em> are already bought — a spot there is confirmed by the GOM after you claim it.</p></div>`;
  }
  function placementText(it) {
    const lines = basket.filter((l) => l.itemId === it.id);
    const parts = it.members.map((m) => m.name).flatMap((n) => Array(lines.filter((l) => l.member === n).reduce((s, l) => s + l.qty, 0)).fill(n));
    if (!parts.length) return '';
    const open = candidateSets(it);
    const maxAll = Math.max(0, ...it.sets.map((s) => s.number));
    const plan = planSet(it.members.map((m) => m.name), parts, !!together[it.id] && parts.length > 1, open.map((s) => s.taken));
    const bySet = {}; plan.forEach((p) => { (bySet[p.setIdx] = bySet[p.setIdx] || []).push(p.member); });
    return Object.keys(bySet).map(Number).sort((a, b) => a - b).map((i) => {
      const fresh = i >= open.length;
      return `Set ${fresh ? maxAll + (i - open.length) + 1 : open[i].number}${fresh ? ' (new set)' : open[i].decision === 'secured' ? ' (already secured — the GOM confirms yours)' : ''}: ${bySet[i].map(esc).join(', ')}`;
    }).join(' · ');
  }
  const lineKey = (itemId, member, variant) => `${itemId}|${member || ''}|${variant || ''}`;
  const count = () => basket.reduce((n, l) => n + l.qty, 0);
  // A price that is still "to be confirmed" is null — it is never shown or added up as £0.00.
  const priceText = (pr) => (pr == null ? 'Price TBC' : money(pr));
  const eachText = (pr) => (pr == null ? 'Price TBC' : `${money(pr)} each`);
  const known = (ls) => ls.reduce((s, l) => (l.price == null ? s : s + l.qty * l.price), 0);
  const tbcN = (ls) => ls.reduce((n, l) => (l.price == null ? n + l.qty : n), 0);
  const totalText = (ls = basket) => { const k = known(ls), t = tbcN(ls); return t ? (k ? `${money(k)} + ${t} TBC` : `${t} TBC`) : money(k); };
  const total = () => known(basket);

  function drawHeader() {
    $('#hdr').innerHTML = SITE.header('shop');
    $('#basketPill').innerHTML = count() ? `<a href="#/basket" class="pillbtn">Basket (${count()}) · ${totalText()}</a>` : '';
    if (SITE.refreshBottomBar) SITE.refreshBottomBar();
  }

  async function load() {
    const [r, s, cd] = await Promise.all([api('GET', '/api/orders'), api('GET', '/api/shop'), api('GET', '/api/cards')]);
    notice = r.json?.notice || null; orders = r.json?.orders || []; shopItems = s.json?.items || []; shopGroups = s.json?.groups || []; loaded = true;
    SITE.cardsData = cd.json || { groups: [], bundles: [] };                       // the open photocard bundles (the Cards pages, site/cards.js)
    // forget basket lines for things that no longer exist or whose order has closed; shop lines are trimmed to what's still in stock
    const live = new Map(orders.filter((o) => o.status === 'open').flatMap((o) => o.items.filter((i) => !i.closed).map((i) => [i.id, i])));
    const closedNow = new Set(orders.flatMap((o) => o.items.filter((i) => i.closed || o.status !== 'open').map((i) => i.id)));
    const droppedClosed = basket.filter((l) => !l.shopId && closedNow.has(l.itemId)).length;
    const liveShop = new Map(shopItems.map((i) => [i.id, i]));
    const before = JSON.stringify(basket);
    basket = basket.filter((l) => (l.shopId ? liveShop.has(l.shopId) && (!l.option || !!shopOpt(liveShop.get(l.shopId), l.option)) : live.has(l.itemId)))
      .map((l) => {
        if (l.shopId) { const si = liveShop.get(l.shopId), o = shopOpt(si, l.option); return { ...l, qty: Math.min(l.qty, o ? o.left : si.left), ...(o ? { price: o.price } : {}) }; }
        const it = live.get(l.itemId);
        return { ...l, price: l.member ? (it.members?.find((m) => m.name === l.member)?.price ?? it.price) : it.price };
      }).filter((l) => l.qty > 0);
    let trimmed = 0;
    for (const [id, it] of live) {
      if (!it.limit) continue; const lines = basket.filter((l) => !l.shopId && l.itemId === id);
      if (it.limit.scope === 'item') { let room = it.limit.left; for (const l of lines) { const keep = Math.max(0, Math.min(l.qty, room)); if (keep < l.qty) trimmed += 1; l.qty = keep; room -= keep; } }
      for (const l of lines) { const o = it.limit.options?.[l.member || l.variant]; if (o && l.qty > o.left) { trimmed += 1; l.qty = Math.max(0, o.left); } }
    }
    basket = basket.filter((l) => l.qty > 0);
    if (JSON.stringify(basket) !== before) saveBasket();
    if (trimmed) setTimeout(() => SITE.toast(`${trimmed} item${trimmed === 1 ? '' : 's'} in your basket ${trimmed === 1 ? 'was' : 'were'} reduced or taken out — the purchase limit has been reached.`, true), 60);
    if (droppedClosed) setTimeout(() => SITE.toast(`${droppedClosed} item${droppedClosed === 1 ? '' : 's'} in your basket ${droppedClosed === 1 ? 'has' : 'have'} closed for claims, so ${droppedClosed === 1 ? 'it was' : 'they were'} taken out.`, true), 50);
  }

  const findItem = (id) => { for (const o of orders) for (const i of o.items) if (i.id === id) return { order: o, item: i }; return null; };
  // PURCHASE LIMITS (a store limit, a bulky item): at most N across everyone, first come first served. `limit` is { n, scope:'item', left } for the whole item together, or { n, scope:'option', options:{ name:{left} } }
  // for each version / member / size on its own. What's already in YOUR basket counts against what's left.
  const inBasket = (itemId) => basket.filter((l) => !l.shopId && l.itemId === itemId).reduce((n, l) => n + l.qty, 0);
  const roomFor = (it, member, variant) => {
    const lim = it?.limit; if (!lim) return Infinity;
    const o = lim.options?.[member || variant]; let room = o ? o.left - qtyOf(it.id, member, variant) : Infinity;       // this option's own number (or the "each option" one)…
    if (lim.scope === 'item') room = Math.min(room, lim.left - inBasket(it.id));                                      // …and the whole-item total, if there is one: the stricter wins
    return room;
  };
  const limitNote = (it) => { const l = it.limit; if (!l || it.closed) return ''; if (l.scope === 'option') return l.n ? `<p class="sub" data-limit style="margin:6px 0 0">Limit ${l.n} of each</p>` : ''; return l.left > 0 ? `<p class="sub" data-limit style="margin:6px 0 0">Limit ${l.n} in total · ${l.left} left</p>` : '<p style="margin:6px 0 0"><span class="pill warn" data-limit-reached>Limit reached</span></p>'; };
  const optLimit = (it, name) => { const o = it.limit?.options?.[name]; return o ? (o.left > 0 ? ` · ${o.left} left` : ' · <span data-limit-reached>limit reached</span>') : ''; };
  const qtyOf = (itemId, member, variant) => basket.find((l) => l.key === lineKey(itemId, member, variant))?.qty || 0;

  function bump(itemId, member, variant, delta) {
    const f = findItem(itemId); if (!f || f.order.status !== 'open') return;
    if (delta > 0 && roomFor(f.item, member, variant) < delta) { SITE.toast(`“${f.item.title}${member ? ` — ${member}` : variant ? ` (${variant})` : ''}” has reached its purchase limit${(() => { const o = f.item.limit.options?.[member || variant]; return o?.own && o.left - qtyOf(itemId, member, variant) < delta ? ` (limit ${o.n})` : f.item.limit.scope === 'option' ? ` (${f.item.limit.n} of each)` : ` (${f.item.limit.n} in total)`; })()}.`, true); return; }
    const key = lineKey(itemId, member, variant);
    let line = basket.find((l) => l.key === key);
    if (!line) {
      if (delta < 0) return;
      const price = member ? (f.item.members.find((m) => m.name === member)?.price ?? f.item.price) : f.item.price;
      line = { key, itemId, orderTitle: f.order.title, title: f.item.title, price, qty: 0, member: member || null, variant: variant || null, isSet: f.item.type === 'set', thumb: f.order.isCards ? (f.item.image?.thumb || null) : null,
        label: `${f.item.title}${member ? ` — ${member}` : ''}${variant ? ` (${variant})` : ''}` };
      basket.push(line);
    }
    line.qty = Math.max(0, Math.min(MAX_QTY, line.qty + delta));
    if (!line.qty) basket = basket.filter((l) => l !== line);
    if (f.item.type === 'set' && !basket.some((l) => l.itemId === itemId && l.qty)) delete together[itemId];
    saveBasket();
  }

  // ── shop (items already on hand) ──
  // A shop item can have OPTIONS (a member, a size, a version): each has its own stock and maybe its own price, and a basket line is for one option.
  const shopOpt = (it, name) => (name ? it?.options?.find((o) => o.name === name) || null : null);
  const shopLine = (id, option) => basket.find((l) => l.shopId === id && (l.option || '') === (option || ''));
  const shopQty = (id, option) => shopLine(id, option)?.qty || 0;
  const shopLeft = (l) => { const it = shopItems.find((x) => x.id === l.shopId); const o = shopOpt(it, l.option); return o ? o.left : (it?.left ?? 0); };
  function bumpShop(id, delta, option) {
    const it = shopItems.find((x) => x.id === id); if (!it) return;
    const opt = shopOpt(it, option); if (it.options && !opt) return;                                   // an item with options is claimed one option at a time
    const room = opt ? opt.left : it.left; let line = shopLine(id, option);
    if (!line) { if (delta < 0 || room < 1) return; line = { key: `shop:${id}${opt ? `:${opt.name}` : ''}`, shopId: id, ...(opt ? { option: opt.name } : {}), orderTitle: 'Shop (on hand)', title: it.title, label: opt ? `${it.title} — ${opt.name}` : it.title, price: opt ? opt.price : it.price, qty: 0, payDays: it.payDays }; basket.push(line); }
    line.qty = Math.max(0, Math.min(MAX_QTY, room, line.qty + delta));
    if (!line.qty) basket = basket.filter((l) => l !== line);
    saveBasket();
  }
  // the artist avatars on the Shop page — the same look as the home page, but they filter in place: tap one to see just their items, tap it again (or "All") to clear. Items with no artist are under "Other".
  function shopArtists() {
    const count = (id) => shopItems.filter((i) => i.groupId === id).length, withItems = shopGroups.filter((g) => count(g.id)), otherN = shopItems.filter((i) => !i.groupId).length;
    if (withItems.length + (otherN ? 1 : 0) < 2) return '';                                            // one lot of items: nothing to choose between
    const plural = (n) => `${n} item${n === 1 ? '' : 's'}`;
    const avatar = (key, name, cover, n, on) => `<button type="button" class="avatar-link ${on ? 'on' : ''}" data-act="shopgroup" data-g="${key}" aria-pressed="${on}"><span class="avatar-ring">${cover ? `<img src="${esc(cover.thumb)}" alt="" loading="lazy">` : `<span class="ph" data-i="${esc(key === 'all' ? 'All' : key === 'other' ? '…' : SITE.initials(name))}" style="--h:${key === 'all' ? 20 : key === 'other' ? 220 : SITE.hue(name)}" aria-hidden="true"></span>`}</span>${esc(name)}<span class="avatar-sub">${plural(n)}</span></button>`;
    return `<div class="avatars" id="shopArtists" role="group" aria-label="Show items by artist">${avatar('all', 'All', null, shopItems.length, shopGroup === null)}${withItems.map((g) => avatar(g.id, g.name, g.cover, count(g.id), shopGroup === g.id)).join('')}${otherN ? avatar('other', 'Other', null, otherN, shopGroup === 'other') : ''}</div>`;
  }
  // What of this item is already in the basket (the card itself stays short — the options are chosen in the pop-up).
  const shopBasketNote = (it) => { const mine = basket.filter((l) => l.shopId === it.id && l.qty > 0); return mine.length ? `<div class="sub" data-shop-in-basket style="margin-top:6px">In your basket: ${mine.map((l) => `${esc(l.option || it.title)} ×${l.qty}`).join(', ')}</div>` : ''; };

  // THE CHOOSER for an item with options: nothing is chosen for you — pick the member / size / version, say how many, then add it. It only adds; the basket is where amounts are changed or removed.
  let pickPop = null;
  const closePick = () => { if (!pickPop) return; document.removeEventListener('keydown', pickPop.onKey); pickPop.el.remove(); pickPop = null; };
  function paintPick() {
    const { el, id, option, qty } = pickPop, it = shopItems.find((x) => x.id === id), what = it.optionLabel || 'option', chosen = shopOpt(it, option);
    const room = chosen ? Math.min(MAX_QTY, chosen.left - shopQty(id, option)) : 0;                       // how many more can still go in the basket
    el.innerHTML = `<div class="pcpop-box"><button type="button" class="pcpop-x" data-pick="close" aria-label="Close">×</button>
      ${it.image ? `<img src="${esc(it.image.thumb)}" alt="" style="max-height:110px; margin:0 0 8px">` : ''}
      <h2 style="margin:0 0 2px">${esc(it.title)}</h2><p class="sub" data-pick-prompt style="margin:0 0 8px">Choose a ${esc(what.toLowerCase())}</p>
      <div class="shoppick" role="radiogroup" aria-label="Choose a ${esc(what)}">${it.options.map((o) => { const inB = shopQty(id, o.name), out = o.left < 1, full = !out && o.left - inB < 1;
        return `<label class="shoppick-opt${option === o.name ? ' on' : ''}${out || full ? ' out' : ''}" data-pick-option="${esc(o.name)}"><input type="radio" name="shoppick" value="${esc(o.name)}" ${option === o.name ? 'checked' : ''} ${out || full ? 'disabled' : ''}><span class="grow">${esc(o.name)}<span class="sub" style="display:block">${o.price !== it.price ? `${money(o.price)} · ` : ''}${out ? 'Sold out' : full ? 'All of them are in your basket' : `${o.left} left`}${inB && !full ? ` · ${inB} in your basket` : ''}</span></span></label>`; }).join('')}</div>
      ${chosen ? `<div class="stepper" style="margin:10px 0"><button type="button" class="secondary" data-pick="dec" aria-label="One fewer" ${qty <= 1 ? 'disabled' : ''}>−</button><span data-pick-qty>${qty}</span><button type="button" data-pick="inc" aria-label="One more" ${qty >= room ? 'disabled' : ''}>+</button></div>` : ''}
      <div class="btn-row"><button type="button" data-pick="add" ${chosen && room > 0 ? '' : 'disabled'}>${chosen ? `Add to basket · ${money(chosen.price * qty)}` : `Choose a ${esc(what.toLowerCase())} first`}</button><button type="button" class="secondary" data-pick="close">Cancel</button></div></div>`;
  }
  function openPick(id) {
    const it = shopItems.find((x) => x.id === id); if (!it?.options) return; closePick();
    const el = document.createElement('div'); el.className = 'pcpop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', `Add ${it.title} to your basket`);
    pickPop = { el, id, option: null, qty: 1, onKey: (e) => { if (e.key === 'Escape') closePick(); } };
    document.addEventListener('keydown', pickPop.onKey); document.body.appendChild(el); paintPick();
    el.addEventListener('change', (e) => { if (e.target.name !== 'shoppick') return; pickPop.option = e.target.value; pickPop.qty = 1; paintPick(); });
    el.addEventListener('click', (e) => {
      if (e.target === el) return closePick();
      const t = e.target.closest('[data-pick]')?.dataset.pick; if (!t) return;
      if (t === 'close') return closePick();
      if (t === 'inc' || t === 'dec') { pickPop.qty = Math.max(1, pickPop.qty + (t === 'inc' ? 1 : -1)); return paintPick(); }
      if (t === 'add') { const { id: sid, option, qty } = pickPop; if (!option) return; bumpShop(sid, qty, option); closePick(); SITE.toast(`Added ${qty > 1 ? `${qty} × ` : ''}“${it.title}” — ${option} to your basket.`); route(); }
    });
  }

  function shopPage() {
    // an artist (or Other) that no longer has anything can't stay selected
    if (shopGroup === 'other' ? !shopItems.some((i) => !i.groupId) : shopGroup !== null && !shopItems.some((i) => i.groupId === shopGroup)) shopGroup = null;
    const shown = shopItems.filter((i) => shopGroup === null || (shopGroup === 'other' ? !i.groupId : i.groupId === shopGroup));
    view.innerHTML = `<div class="crumb"><a href="#/">← Group orders</a></div><h1 style="margin:4px 0 6px">Shop</h1>
      <p class="muted">Items we already have on hand — no waiting for an order to arrive. They're held for you as soon as you claim them, and you pay afterwards; once paid they're ready to send.</p>
      ${shopArtists()}
      ${shopItems.length ? shown.map((it) => { const q = shopQty(it.id), out = it.left < 1, prices = it.options ? it.options.map((o) => o.price) : [], from = prices.length && Math.min(...prices) !== Math.max(...prices);
        return `<div class="card" data-shop-item="${it.id}">${it.image ? picbox(it.image, it.title) : ''}<div class="itemrow" style="border:0; padding:0"><div class="grow"><strong>${esc(it.title)}</strong>
          <div class="sub">${from ? `from ${money(Math.min(...prices))}` : money(it.price)} · ${out ? '<strong>Sold out</strong>' : `${it.left} left`} · pay within ${it.payDays} day${it.payDays === 1 ? '' : 's'} of claiming</div></div>
          ${out || it.options ? '' : `<span class="stepper"><button class="secondary" data-act="shopdec" data-shop="${it.id}" ${q ? '' : 'disabled'} aria-label="One fewer">−</button><span>${q}</span><button data-act="shopinc" data-shop="${it.id}" ${q >= it.left || q >= MAX_QTY ? 'disabled' : ''} aria-label="One more">+</button></span>`}${it.options && !out ? `<button type="button" data-act="shoppick" data-shop="${it.id}">Add to basket</button>` : ''}</div>
          ${it.options ? shopBasketNote(it) : ''}
          ${it.notes ? `<p class="itemdesc">${esc(it.notes)}</p>` : ''}</div>`; }).join('')
        : '<div class="card"><p class="muted">Nothing in the shop right now — check back soon.</p></div>'}`;
  }

  const stepper = (itemId, member, variant, closed) => {
    const q = qtyOf(itemId, member, variant);
    const attrs = `data-item="${itemId}" ${member ? `data-member="${esc(member)}"` : ''} ${variant ? `data-variant="${esc(variant)}"` : ''}`;
    return closed ? '' : `<span class="stepper"><button class="secondary" data-act="dec" ${attrs} ${q ? '' : 'disabled'} aria-label="One fewer">−</button><span>${q}</span><button data-act="inc" ${attrs} ${q >= MAX_QTY || roomFor(findItem(itemId)?.item, member, variant) <= 0 ? 'disabled' : ''} aria-label="One more">+</button></span>`;
  };

  // ── pages ──
  function home() {
    const open = orders.filter((o) => !o.isCards && o.status === 'open'), closed = orders.filter((o) => !o.isCards && o.status !== 'open');
    const byGroup = new Map();
    open.forEach((o) => { if (!byGroup.has(o.group)) byGroup.set(o.group, []); byGroup.get(o.group).push(o); });
    const card = (o) => `<a class="gocard" href="#/order/${o.id}">${o.cover ? `<img class="thumb sm" src="${esc(o.cover.thumb)}" alt="">` : ''}<strong>${esc(o.title)}</strong><span class="sub">${o.items.length} item${o.items.length === 1 ? '' : 's'}${o.closeDate ? ` · closes ${fmtDate(o.closeDate)}` : ''}${o.paymentDeadline ? ` · pay by ${fmtDate(o.paymentDeadline)}` : ''}</span></a>`;
    const shopCard = shopItems.length ? `<h2 style="margin:18px 0 8px">Shop</h2><div class="cards"><a class="gocard" href="#/shop"><strong>Shop — on hand now</strong><span class="sub">${shopItems.filter((i) => i.left > 0).length} item${shopItems.filter((i) => i.left > 0).length === 1 ? '' : 's'} available · held for you as soon as you claim</span></a></div>` : '';
    view.innerHTML = `<h1 style="margin:18px 0 6px">Group orders</h1>
      <p class="muted">Pick what you want and claim it with just your Instagram handle — no password, no sign-up. Storm will confirm claims, then you pay.</p>
      ${shopCard}
      ${open.length ? [...byGroup.entries()].map(([g, os]) => `<h2 style="margin:18px 0 8px">${os[0].groupCover ? `<img class="avatar" src="${esc(os[0].groupCover.thumb)}" alt="">` : ''}${esc(g)}</h2><div class="cards">${os.map(card).join('')}</div>`).join('') : '<div class="card"><p class="muted">No group orders are open right now — check back soon.</p></div>'}
      ${closed.length ? `<details style="margin-top:22px"><summary>Closed orders (${closed.length})</summary><div class="cards" style="margin-top:8px">${closed.map(card).join('')}</div></details>` : ''}`;
  }

  // a picture sits to the left of its item; tapping it opens the full-size one
  const picbox = (img, alt) => `<a class="picbox" href="${esc(img.url)}" target="_blank" rel="noopener"><img class="thumb" src="${esc(img.thumb)}" width="84" height="84" loading="lazy" alt="${esc(alt)}"></a>`;
  // Options are drawn as little boxes you can tap (member names, set parts) and horizontal pills (sizes). A box or pill is highlighted once you've picked some.
  const tile = (it, name, sub, closed) => `<div class="opt${qtyOf(it.id, name, null) ? ' on' : ''}" data-opt="${esc(name)}"><span class="opt-name">${esc(name)}</span> <span class="opt-sub">${sub}${closed ? '' : optLimit(it, name)}</span>${stepper(it.id, name, null, closed)}</div>`;
  const sizePill = (it, v, closed) => `<div class="sizepill${qtyOf(it.id, null, v) ? ' on' : ''}" data-opt="${esc(v)}"><span class="sz">Size ${esc(v)}</span>${closed ? '' : ` <span class="opt-sub">${optLimit(it, v).replace(/^ · /, '')}</span>`} ${stepper(it.id, null, v, closed)}</div>`;

  const pairMember = (it) => (it.pairGroup && it.title.endsWith(` — ${it.pairGroup}`) ? it.title.slice(0, -(it.pairGroup.length + 3)) : it.title);
  // A set for every member is ONE item to joiners: one card, a section per member (each member's own parts), and no "claim the whole set" — that is usually its own listing.
  function pairCard(o, list) {
    const first = list[0];
    const closedAll = o.status !== 'open' || list.every((x) => x.closed);
    const html = `<div class="card"><div class="row"><div><strong>${esc(first.pairGroup)}</strong>${first.requiresFullSet ? '<div class="sub"><strong>every part must be claimed for it to go ahead</strong></div>' : ''}</div></div>
      ${first.description ? `<p class="itemdesc">${esc(first.description)}</p>` : ''}
      <p class="sub" data-pair-note>Pick the member(s) you want and press + on the part(s) you need. Each part goes in the first set with a free space for it, or a new set starts.</p>
      ${list.map((x) => itemBlockRaw(o, x, true)).join('')}</div>`;
    return wrapCard(html, list.find((x) => x.image) || first, first.pairGroup, `data-pair-card="${esc(first.pairGroup)}"`, closedAll, true);
  }
  function wrapCard(html, it, title, attrs, closed, wide) {
    const pic = it.image ? picbox(it.image, title) : `<div class="picbox ph" data-i="${esc(SITE.initials(title))}" style="--h:${SITE.hue(title)}" aria-hidden="true"></div>`;
    return `<div class="card item${wide ? ' wide' : ''}${closed ? ' closed' : ''}" ${attrs}>${pic}<div class="item-body">${html.slice('<div class="card">'.length, html.lastIndexOf('</div>'))}</div></div>`;
  }
  function itemsHtml(o) {
    const done = new Set();
    return o.items.map((it) => {
      if (!it.pairGroup || it.type !== 'set') return itemBlock(o, it);
      if (done.has(it.pairGroup)) return '';
      done.add(it.pairGroup);
      const list = o.items.filter((x) => x.type === 'set' && x.pairGroup === it.pairGroup);
      return list.length > 1 ? pairCard(o, list) : itemBlock(o, it);
    }).join('');
  }
  function itemBlock(o, it) {
    const html = itemBlockRaw(o, it);                                                              // one <div class="card">…</div>
    if (!html.startsWith('<div class="card">')) return html;
    const wide = it.type !== 'normal' || /class="(opts|pills)"/.test(html);                      // sets, member options and sizes need room; a simple item is a small card
    const pic = it.image ? picbox(it.image, it.title) : `<div class="picbox ph" data-i="${esc(SITE.initials(it.title))}" style="--h:${SITE.hue(it.title)}" aria-hidden="true"></div>`;
    return `<div class="card item${wide ? ' wide' : ''}${it.closed ? ' closed' : ''}" data-item-card="${it.id}">${pic}<div class="item-body">${html.slice('<div class="card">'.length, html.lastIndexOf('</div>'))}</div></div>`;
  }
  // 1 Choose · 2 Check · 3 Claim — where you are in claiming
  const stepsHtml = (n) => `<ol class="steps" aria-label="Claiming steps">${['Choose', 'Check', 'Claim'].map((l, i) => `<li class="${i + 1 === n ? 'on' : i + 1 < n ? 'done' : ''}" ${i + 1 === n ? 'aria-current="step"' : ''}><span class="stepno">${i + 1}</span>${l}</li>`).join('')}</ol>`;
  function itemBlockRaw(o, it, nested) {
    const closed = o.status !== 'open' || it.closed;
    const d = it.description ? `<p class="itemdesc">${esc(it.description)}</p>` : '';   // the GOM's own words; line breaks kept, nothing run
    const meta = `<span class="sub">${it.claimed} claimed${it.payBy ? ` · pay by ${fmtDate(it.payBy)}` : ''}${!it.closed && it.closeDate ? ` · closes ${fmtDate(it.closeDate)}` : ''}</span>${it.closed ? ' <span class="pill dim" data-item-closed>Closed for claims</span>' : ''}`;
    if (it.type === 'set') {
      const mine = basket.filter((l) => l.itemId === it.id && l.qty);
      const count = mine.reduce((s, l) => s + l.qty, 0);
      const multi = mine.some((l) => l.qty > 1);
      const summary = it.members.filter((m) => mine.some((l) => l.member === m.name)).map((m) => { const q = mine.find((l) => l.member === m.name).qty; return q > 1 ? `${q} × ${esc(m.name)}` : esc(m.name); }).join(', ');
      const tiles = `<div class="opts">${it.members.map((m) => tile(it, m.name, `${priceText(m.price)} · ${it.partsClaimed[m.name] || 0} claimed${closed || !candidateSets(it).length ? '' : ` · <span data-spot>${spotText(openIn(it, m.name))}</span>`}`, closed)).join('')}</div>`;
      const picked = count ? `<div class="sub" style="margin-top:10px"><strong>Selected:</strong> ${summary} — ${totalText(mine)}</div>
          <div class="sub"><strong>Where they'll go:</strong> ${placementText(it)} <em>(this can shift if someone else claims first)</em></div>
          ${count >= 2 ? `<label class="chk" style="margin-top:6px"><input type="checkbox" data-act="together" data-item="${it.id}" ${together[it.id] ? 'checked' : ''}> Keep these together in the same set</label>${multi ? '<div class="sub">With this on, one of each part goes in the same set, then the next one of each in the next set, and so on.</div>' : ''}` : ''}` : '';
      if (nested) {                                                                                      // one member's section inside the shared card (a set for every member)
        return `<div class="pairmember" data-pair-member="${it.id}" style="border-top:1px solid var(--line); padding-top:12px; margin-top:12px"><div class="row"><strong>${esc(pairMember(it))}</strong>${meta}</div>
          ${limitNote(it)}${tiles}${closed || !candidateSets(it).length ? '' : `<details class="spots"><summary class="sub">Where the open spots are</summary>${setGrid(it)}</details>`}${picked}</div>`;
      }
      return `<div class="card"><div class="row"><div><strong>${esc(it.title)}</strong><div class="sub">${it.wholeSetPrice == null ? 'Price TBC' : `${money(it.wholeSetPrice)} for the whole set`}${it.requiresFullSet ? ' · <strong>every part must be claimed for it to go ahead</strong>' : ''}</div></div>${meta}</div>
        ${d}${limitNote(it)}<p class="sub">Press + on the members you want. Each goes in the first available set with a free space for it, or a new set starts if there isn’t one. You can also choose to keep your members in the same set but this may affect if your claim goes through or not.</p>
        ${it.requiresFullSet ? '' : `<p class="sub" data-set-short-note>If a set is one member short (for example 7 of 8 claimed), it may still go through. If no buyer is found for the remaining member before the payment deadline, its cost is split amongst everyone in the set and the card is raffled to the set.</p>`}
        ${tiles}
        ${closed ? '' : setGrid(it)}
        ${closed || it.pairGroup ? '' : `<div class="btn-row"><button class="secondary" data-act="whole" data-item="${it.id}">Claim the whole set (${it.wholeSetPrice == null ? 'price TBC' : money(it.wholeSetPrice)}, all in one set)</button></div>`}
        ${picked}</div>`;
    }
    if (it.type === 'independent') {
      return `<div class="card"><div class="row"><div><strong>${esc(it.title)}</strong></div>${meta}</div>${d}${limitNote(it)}
        <div class="opts">${it.members.map((m) => tile(it, m.name, priceText(m.price), closed)).join('')}</div></div>`;
    }
    if (it.type === 'size') {
      return `<div class="card"><div class="row"><div><strong>${esc(it.title)}</strong> <span class="sub">${eachText(it.price)}</span></div>${meta}</div>${d}${limitNote(it)}
        <div class="pills">${it.variants.map((v) => sizePill(it, v, closed)).join('')}</div></div>`;
    }
    return `<div class="card"><div class="itemrow" style="border:0; padding:0"><div class="grow"><strong>${esc(it.title)}</strong><div class="sub">${it.isKuji ? `${priceText(it.price)} per pull` : eachText(it.price)}</div>${meta}</div>${stepper(it.id, null, null, closed)}</div>${d}${limitNote(it)}</div>`;
  }

  function orderPage(id) {
    const o = orders.find((x) => x.id === id);
    if (o && o.isCards) { view.innerHTML = `<div class="card"><p>“${esc(o.title)}” is a photocard bundle.</p><a href="#/cards/bundle/${o.cardBundleId}">See the cards →</a></div>`; return; }
    if (!o) { view.innerHTML = '<div class="card"><p>That group order isn\'t available.</p><a href="#/">← All group orders</a></div>'; return; }
    view.innerHTML = `<div class="crumb"><a href="${SITE.groupPages && o.groupId ? SITE.groupPages.href({ id: o.groupId, name: o.group }) : '#/'}">← ${SITE.groupPages && o.groupId ? esc(o.group) : 'All group orders'}</a></div>
      ${o.cover ? `<img class="banner" src="${esc(o.cover.url)}" alt="${esc(o.title)}">` : ''}
      <h1 style="margin:4px 0">${esc(o.title)}</h1>
      <p class="muted">${esc(o.group)}${o.closeDate ? ` · closes ${fmtDate(o.closeDate)}` : ''}${o.paymentDeadline ? ` · payment due ${fmtDate(o.paymentDeadline)}` : ''}</p>
      <div data-order-updates></div>
      ${o.status !== 'open' ? '<div class="msg">This group order has closed, so it can\'t be claimed any more.</div>' : ''}
      ${o.status === 'open' ? stepsHtml(1) : ''}
      ${o.items.length ? `<div class="itemgrid">${itemsHtml(o)}</div>` : '<div class="card"><p class="muted">No items have been added yet.</p></div>'}
      ${count() ? `<p><a class="pillbtn" href="#/basket">Review basket (${count()}) · ${totalText()}</a></p>` : ''}
      ${o.acceptsLinks && o.status === 'open' && SITE.linkBox ? SITE.linkBox(o) : ''}`;
    api('GET', `/api/updates?order=${o.id}`).then((r) => { const box = view.querySelector('[data-order-updates]'), list = (r.json?.updates || []).slice(0, 3); if (box && list.length) box.innerHTML = `<div style="margin:8px 0"><strong>Latest updates</strong>${SITE.updateGroups(list, { titles: false })}<a class="sub" href="/updates.html">All updates →</a></div>`; });
    if (o.acceptsLinks && o.status === 'open' && SITE.linkBoxLoad) SITE.linkBoxLoad(o.id);
  }

  function basketPage(message) {
    const handle = typedHandle || store.get('sos_handle', '');
    view.innerHTML = `<div class="crumb"><a href="#/">← Keep browsing</a></div>${basket.length ? stepsHtml(2) : ''}<h1 style="margin:4px 0 10px">Your selections</h1>
      ${basket.length ? `<div class="card">${basket.map((l) => `<div class="itemrow">${l.thumb ? `<img class="thumb sm" src="${esc(l.thumb)}" alt="" width="40" data-card-thumb style="margin-right:10px; border-radius:4px">` : ''}<div class="grow">${esc(l.label)}<div class="sub">${esc(l.orderTitle)} · ${eachText(l.price)}</div></div>
        <span class="stepper">${l.shopId ? `<button class="secondary" data-act="shopdec" data-shop="${l.shopId}" ${l.option ? `data-option="${esc(l.option)}"` : ''} aria-label="One fewer">−</button><span>${l.qty}</span><button data-act="shopinc" data-shop="${l.shopId}" ${l.option ? `data-option="${esc(l.option)}"` : ''} ${l.qty >= shopLeft(l) ? 'disabled' : ''} aria-label="One more">+</button>` : `<button class="secondary" data-act="dec" data-item="${l.itemId}" ${l.member ? `data-member="${esc(l.member)}"` : ''} ${l.variant ? `data-variant="${esc(l.variant)}"` : ''} aria-label="One fewer">−</button><span>${l.qty}</span><button data-act="inc" data-item="${l.itemId}" ${l.member ? `data-member="${esc(l.member)}"` : ''} ${l.variant ? `data-variant="${esc(l.variant)}"` : ''} ${l.qty >= MAX_QTY ? 'disabled' : ''} aria-label="One more">+</button>`}</span>
        <strong class="nowrap" style="min-width:70px; text-align:right">${l.price == null ? 'TBC' : money(l.qty * l.price)}</strong></div>`).join('')}
        <div class="itemrow" style="font-weight:700"><div class="grow">Total</div><div>${totalText()}</div></div>
        ${tbcN(basket) ? `<p class="sub" style="margin:6px 0 0"><strong>Price TBC:</strong> the price of ${tbcN(basket) === 1 ? 'one item is' : `${tbcN(basket)} items are`} still to be confirmed. You won't owe anything for ${tbcN(basket) === 1 ? 'it' : 'them'} until the price is set and the GOM confirms your claim.</p>` : ''}
        ${[...new Set(basket.filter((l) => l.isSet).map((l) => l.itemId))].map((id) => { const f = findItem(id); return f ? `<div class="sub" style="margin-top:6px"><strong>${esc(f.item.title)} — where they'll go:</strong> ${placementText(f.item)}${together[id] ? ' <em>(kept together)</em>' : ''}</div>` : ''; }).join('')}</div>
        ${dup ? dupCard() : ''}<form class="card" data-form="claim"><h2 class="stephead"><span class="stepno">3</span> Who's claiming?</h2><label for="ig">Your Instagram ID</label><input id="ig" name="handle" value="${esc(handle)}" placeholder="@yourhandle" autocomplete="off" autocapitalize="none" spellcheck="false">
        <p class="sub">No password needed. ${basket.some((l) => l.shopId) ? `Shop items are held for you straight away and you'll owe for them right away (you have ${Math.min(...basket.filter((l) => l.shopId).map((l) => l.payDays))} day${Math.min(...basket.filter((l) => l.shopId).map((l) => l.payDays)) === 1 ? '' : 's'} to pay).${basket.some((l) => !l.shopId) ? ' Group-order items are requests: nothing is owed for those until the GOM confirms them, and their price is final once they do.' : ''}` : 'These are requests: nothing is owed until the GOM confirms them, and the price is final once they do.'}</p>
        <p class="msg" data-msg ${message ? '' : 'hidden'}>${esc(message || '')}</p>
        <button type="submit">Submit claims</button></form>` : `${message ? `<div class="msg">${esc(message)}</div>` : ''}<div class="card"><p class="muted">Nothing selected yet — pick items from a group order.</p><a href="#/">Browse group orders</a></div>`}`;
  }

  function donePage() {
    const d = done, h = d.handle;
    let follow;
    if (h.canLinkEmail) {
      follow = `<div class="card"><h2>Want to see your orders and pay?</h2>
        <p>Add your email and we'll send a one-time sign-in link. You'll use it to see <strong>My orders</strong>, pay, and confirm your delivery address. It works from any device and you don't need a password.</p>
        <form data-form="email"><label for="em">Your email</label><input id="em" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
        <p class="msg" data-msg hidden></p><div class="btn-row"><button type="submit">Send me the link</button><button type="button" class="secondary" data-act="skip-email">Not now</button></div></form></div>`;
    } else if (h.hasAccount) {
      follow = `<div class="card"><h2>Welcome back</h2><p>@${esc(h.name)} already has an account. <a href="/my.html">Sign in to see your orders</a>.</p></div>`;
    } else {
      follow = `<div class="card"><h2>See your orders</h2><p>To see your orders and pay, <a href="/my.html">sign in with your email</a>.</p></div>`;
    }
    view.innerHTML = `${stepsHtml(4)}<h1 style="margin:8px 0 6px">Claims submitted</h1>
      <div class="card"><p>Thanks, <strong>@${esc(h.name)}</strong>! Your claims are in:</p><ul style="margin:0; padding-left:20px">${d.lines.map((l) => `<li>${l.qty} × ${esc(l.label)} <span class="sub">${l.price == null ? 'Price TBC' : money(l.qty * l.price)}</span></li>`).join('')}</ul>
      ${d.placements.length ? `<p class="sub" style="margin:10px 0 0"><strong>Where your set parts went:</strong> ${d.placements.map((x) => `${esc(x.member)} — Set ${x.setNumber}`).join(' · ')}</p>` : ''}
      ${d.payBy ? `<p class="sub" data-pay-by style="margin:10px 0 0"><strong>Pay by ${fmtDate(d.payBy)}</strong> for what is held for you right away (cards in hand and shop items) — My orders shows how to pay.</p>` : ''}
      <p class="sub" style="margin-bottom:0">Total ${totalText(d.lines)}.${tbcN(d.lines) ? ' Items marked Price TBC cost nothing until their price is confirmed — you\'ll see it in My orders once it is.' : ''} ${d.lines.some((l) => l.shopId) ? `Your shop items are held for you — pay within ${Math.min(...d.lines.filter((l) => l.shopId).map((l) => l.payDays))} day${Math.min(...d.lines.filter((l) => l.shopId).map((l) => l.payDays)) === 1 ? '' : 's'} (you'll find how in My orders).${d.lines.some((l) => !l.shopId) ? ' The rest are requests for now — the GOM will confirm them, then you can pay.' : ''}` : "They're requests for now — the GOM will confirm them, then you'll be able to pay."}</p></div>
      <div id="follow">${follow}</div><p><a href="#/">← Back to group orders</a></p>`;
  }

  async function route() {
    await routePage();                                                                                           // the home page draws asynchronously — wait for it, or it would wipe the reminder
    const h = location.hash || '#/';
    if (loaded && notice && h !== '#/done') view.insertAdjacentHTML('afterbegin', `<p class="sub" data-price-notice style="margin:0 0 12px">${esc(notice)}</p>`);          // the price notice (only if the GOM has switched it on)
    if (loaded && h !== '#/done') { const banner = recentBanner(); if (banner) view.insertAdjacentHTML('afterbegin', banner); }       // "your claim went through" stays in view while they might still wonder
  }
  function routePage() {
    if (!loaded) { view.innerHTML = '<p class="muted">Loading…</p>'; return; }
    const h = location.hash || '#/';
    drawHeader();
    if (h.startsWith('#/order/')) return orderPage(Number(h.slice(8)));
    if (h === '#/shop') return shopPage();
    if (h === '#/basket') return basketPage();
    if (h === '#/done' && !done) { const r = store.sget('sos_done', null); if (r && r.done && Date.now() - r.at < RECENT_MS) done = r.done; }          // after a refresh
    if (h === '#/done' && done) return donePage();
    if (h.startsWith('#/cards') && SITE.cardPages) return SITE.cardPages.show(h);
    if (SITE.groupPages) return SITE.groupPages.show({ view, orders: orders.filter((o) => !o.isCards), shopItems }, h);       // the home page and the group pages (site/shop-groups.js)
    home();
  }

  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'inc' || b.dataset.act === 'dec') {
      bump(Number(b.dataset.item), b.dataset.member || null, b.dataset.variant || null, b.dataset.act === 'inc' ? 1 : -1);
      return route();
    }
    if (b.dataset.act === 'moresets') { const id = Number(b.dataset.item); if (moreSets.has(id)) moreSets.delete(id); else moreSets.add(id); return route(); }
    if (b.dataset.act === 'shopgroup') { const g = b.dataset.g === 'all' ? null : b.dataset.g === 'other' ? 'other' : Number(b.dataset.g); shopGroup = g === shopGroup ? null : g; return shopPage(); }
    if (b.dataset.act === 'shoppick') return openPick(Number(b.dataset.shop));
    if (b.dataset.act === 'shopinc' || b.dataset.act === 'shopdec') { bumpShop(Number(b.dataset.shop), b.dataset.act === 'shopinc' ? 1 : -1, b.dataset.option); return route(); }
    if (b.dataset.act === 'whole') {                        // one of every part, kept together
      const f = findItem(Number(b.dataset.item));
      if (f.item.members.some((m) => roomFor(f.item, m.name, null) < 1)) { SITE.toast(`“${f.item.title}” can't be claimed as a whole set — part of it has reached its purchase limit.`, true); return; }
      f.item.members.forEach((m) => bump(f.item.id, m.name, null, 1));
      together[f.item.id] = true; saveBasket(); return route();
    }
    if (b.dataset.act === 'dup-yes') return submitClaims(dup.handle, true);
    if (b.dataset.act === 'dup-no') {                                                                             // take just the repeats out of the basket
      const same = (l, h) => (h.leftoverId ? l.shopId === h.leftoverId && (!h.option || l.option === h.option) : l.itemId === h.itemId && (!h.option || l.member === h.option || l.variant === h.option));
      basket = basket.filter((l) => !dup.have.some((h) => same(l, h))); together = {}; dup = null; saveBasket(); return basketPage();
    }
    if (b.dataset.act === 'dismiss-recent') { const r = store.sget('sos_done', null); if (r) store.sset('sos_done', { ...r, dismissed: true }); return route(); }
    if (b.dataset.act === 'skip-email') { $('#follow').innerHTML = '<div class="card"><p>No problem. Whenever you want to see your orders, use <a href="/my.html">My orders</a>.</p></div>'; }
  });

  view.addEventListener('change', (e) => {
    if (e.target.dataset.act === 'together') { together[Number(e.target.dataset.item)] = e.target.checked; saveBasket(); route(); }
  });

  // Send the claims. Pressing again while it is sending does nothing (the button says "Sending…"); if their handle already has any of it, the site asks first instead of quietly adding a second.
  async function submitClaims(handle, allowDuplicates = false) {
    if (sending) return; sending = true; dup = null; typedHandle = handle;
    const btn = $('form[data-form="claim"] button[type="submit"]', view); if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    try {
      const lines = basket.filter((l) => !l.isSet && !l.shopId).map((l) => ({ itemId: l.itemId, qty: l.qty, ...(l.member ? { member: l.member } : {}), ...(l.variant ? { variant: l.variant } : {}) }));
      for (const l of basket.filter((x) => x.shopId)) lines.push({ leftoverId: l.shopId, ...(l.option ? { member: l.option } : {}), qty: l.qty });
      for (const id of [...new Set(basket.filter((l) => l.isSet).map((l) => l.itemId))]) {
        lines.push({ itemId: id, parts: basket.filter((l) => l.itemId === id).map((l) => ({ member: l.member, qty: l.qty })), together: !!together[id] });
      }
      const r = await api('POST', '/api/claims', { handle, lines, ...(allowDuplicates ? { allowDuplicates: true } : {}) });
      if (!r.ok) {
        if (r.json?.code === 'already_claimed') { dup = { have: r.json.have || [], handle }; return basketPage(); }
        if (r.status === 404 || ['order_closed', 'item_closed', 'sold_out', 'limit_reached'].includes(r.json?.code)) await load();
        return basketPage(errText(r));
      }
      store.set('sos_handle', handle); typedHandle = '';
      done = { handle: r.json.handle, lines: basket.slice(), total: total(), placements: r.json.placements || [], payBy: r.json.payBy || null };
      store.sset('sos_done', { at: Date.now(), done });
      basket = []; together = {}; saveBasket();
      location.hash = '#/done';
      route();
    } finally { sending = false; }
  }

  view.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target, msg = $('[data-msg]', form);
    const say = (t) => { msg.textContent = t; msg.hidden = !t; msg.className = 'msg'; };
    if (form.dataset.form === 'claim') {
      const handle = normalizeHandle(form.elements.handle.value);
      if (!handle) return say('Enter your Instagram ID first.');
      say('');
      return submitClaims(handle);
    } else if (form.dataset.form === 'email') {
      const r = await api('POST', '/api/auth/request-link', { email: form.elements.email.value, handle: done.handle.name });
      if (!r.ok) return say(errText(r));
      $('#follow').innerHTML = `<div class="card"><h2>Check your email</h2><p>${esc(r.json.message)}</p>${r.json.willLinkHandle ? `<p>Opening the link signs you in and connects <strong>@${esc(done.handle.name)}</strong> to your email, from any device.</p>` : `<p class="sub">This device can't connect @${esc(done.handle.name)} automatically, so after signing in you may be asked to confirm it's you.</p>`}</div>`;
    }
  });

  // What the Cards pages (site/cards.js) use of the basket: a card is just an item with a purchase limit, so adding it works exactly like adding any item.
  SITE.shopApi = { qtyOf: (itemId) => qtyOf(itemId, null, null), setQty(itemId, n) { const cur = qtyOf(itemId, null, null); if (n !== cur) bump(itemId, null, null, n - cur); }, count: () => count(), totalText: () => totalText() };
  window.addEventListener('hashchange', closePick);
  window.addEventListener('hashchange', route);
  drawHeader();
  route();
  load().then(route);
})();
