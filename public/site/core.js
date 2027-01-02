// Shared bits for the joiner pages: API calls, dialogs, toasts. No build step.
(function () {
  const SITE = (window.SITE = {});

  // Small line icons (they take the text colour of whatever holds them, so they follow light and dark mode). Each drawing has a SIZE OF ITS OWN (width/height 26) — an inline SVG with none fills the whole width of its container, which is what happens if the browser still has an old stylesheet. SITE.icon('shop') is the rounded tile used on the home page cards.
  const svg = (inner) => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
  SITE.icons = {
    shop: svg('<path d="M5.5 8h13l-1 12h-11z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>'),
    cards: svg('<rect x="3.5" y="5" width="11" height="15" rx="2" transform="rotate(-8 9 12.5)"/><rect x="9.5" y="4" width="11" height="15" rx="2" transform="rotate(8 15 11.5)"/><path d="M15 8.4l.8 1.6 1.8.3-1.3 1.2.3 1.8-1.6-.9-1.6.9.3-1.8-1.3-1.2 1.8-.3z"/>'),
  };
  SITE.icon = (name) => `<span class="gicon" data-icon="${name}" aria-hidden="true">${SITE.icons[name] || ''}</span>`;
  SITE.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  SITE.money = (n) => '£' + Number(n || 0).toFixed(2);
  SITE.fmtDate = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : ''); // stored ISO, shown UK style
  SITE.$ = (sel, root) => (root || document).querySelector(sel);
  SITE.$$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  SITE.fmtDateTime = (iso) => (iso ? `${SITE.fmtDate(iso.slice(0, 10))} ${iso.slice(11, 16)}` : '');
  SITE.views = {};   // joiner sub-pages register themselves here (pay, address, ship, …)
  SITE.normalizeHandle = (v) => String(v || '').trim().toLowerCase().replace(/^@/, '');

  // READ-ONLY "VIEW AS" (the GOM looking at a person's dashboard from People → look up): /my.html?viewAs=<account>. Reads of /api/me and /api/my/… go through the GOM-only view-as route (the real
  // joiner endpoints, as that person); anything that would CHANGE something is refused right here (and again by the server).
  SITE.viewAs = (() => { const v = new URLSearchParams(location.search).get('viewAs'); return /^\d+$/.test(v || '') ? Number(v) : null; })();
  if (SITE.viewAs) {
    document.documentElement.classList.add('viewas');
    const banner = () => { const b = document.createElement('div'); b.className = 'viewas-banner'; b.setAttribute('role', 'status'); b.textContent = "Read-only view — you're seeing this person's dashboard exactly as they see it. Nothing here can be changed."; document.body.prepend(b); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', banner); else banner();
  }
  SITE.api = async (method, path, body) => {
    if (SITE.viewAs) {
      if (method !== 'GET') return { ok: false, status: 403, json: { error: 'This is a read-only view — nothing can be changed from here.', code: 'read_only' } };
      if (/^\/api\/(me|my)(\/|\?|$)/.test(path)) path = path.replace(/^\/api\//, `/api/admin/view-as/${SITE.viewAs}/`);
    }
    const res = await fetch(path, {
      method,
      headers: { 'X-Requested-With': 'sos', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null; try { json = await res.json(); } catch { /* no body */ }
    return { ok: res.ok, status: res.status, json };
  };
  SITE.errText = (r) => {
    const j = r.json || {};
    if (j.issues && j.issues.length) return j.issues.map((i) => `${i.path ? i.path + ': ' : ''}${i.message}`).join('; ');
    return j.error || 'Something went wrong — please try again.';
  };

  // In-page dialogs, never the browser's own pop-ups.
  function dialog(message, buttons) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'ui-backdrop';
      back.innerHTML = '<div class="ui-modal" role="dialog" aria-modal="true"><p class="ui-text"></p><div class="ui-actions"></div></div>';
      back.querySelector('.ui-text').textContent = message;
      const done = (v) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      buttons.forEach((b) => {
        const el = document.createElement('button');
        el.textContent = b.label; if (!b.primary) el.className = 'secondary';
        el.addEventListener('click', () => done(b.value));
        back.querySelector('.ui-actions').appendChild(el);
      });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(back);
      const primary = back.querySelector('button:not(.secondary)'); if (primary) primary.focus();
    });
  }
  SITE.alert = (m) => dialog(m, [{ label: 'OK', value: true, primary: true }]);
  SITE.confirm = (m, o = {}) => dialog(m, [{ label: o.cancel || 'Cancel', value: false }, { label: o.ok || 'Yes, continue', value: true, primary: true }]);

  let timer;
  SITE.toast = (text, isError) => {
    let t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = text; t.className = isError ? 'err' : ''; t.hidden = false;
    clearTimeout(timer); timer = setTimeout(() => { t.hidden = true; }, isError ? 6000 : 3000);
  };

  // Safe wrappers: storage can be blocked (private browsing), and that must never break the page.
  SITE.store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
    sget(k, d) { try { const v = sessionStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    sset(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  };

  // A "Privacy notice" link at the foot of every page that uses this file.
  if (!document.getElementById('siteFoot')) document.body.insertAdjacentHTML('beforeend', '<footer id="siteFoot" style="text-align:center; padding:6px 20px 28px; font-size:.85rem"><a href="/privacy.html" style="color:inherit">Privacy notice</a><div><button type="button" class="themebtn" data-theme-toggle></button></div></footer>');
  if (window.SOS_THEME) window.SOS_THEME.sync();

  // The header: brand, links, and (on the shop) the basket.
  // A colour and initials for anything without a picture, so a missing picture still looks designed (the same name always gets the same colour).
  SITE.hue = (str) => { let h = 0; for (const ch of String(str)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
  SITE.initials = (str) => String(str).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

  // On a phone the main links live in a bar along the bottom (thumb reach): Home, Basket (with a count), My orders. It's hidden on wider screens by the stylesheet.
  const ICONS = {
    home: '<svg class="ic" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
    bag: '<svg class="ic" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 7h12l1 13H5L6 7z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>',
    bell: '<svg class="ic" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    user: '<svg class="ic" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>',
  };
  const basketCount = () => { const l = SITE.store.sget('sos_basket', []); return Array.isArray(l) ? l.reduce((n, x) => n + (Number(x.qty) || 0), 0) : 0; };
  SITE.refreshBottomBar = () => { const c = document.querySelector('#bottomBar .cnt'); if (!c) return; const n = basketCount(); c.textContent = n; c.hidden = !n; };
  const updWhen = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  // Updates, grouped ONE CARD PER GROUP ORDER (list is newest first): the order's current status on top (newest order-wide update, automatic or hand-written) with its note, then a short line per item the GOM wrote about, then earlier order-wide updates folded away.
  const updPill = (u) => `<span class="pill ${u.status === 'problem' || u.status === 'delayed' ? 'warn' : u.status === 'on_hand' ? 'ok' : ''}">${SITE.esc(u.label)}</span>`;
  const tok = (u) => String(u.orderId || `n${encodeURIComponent(String(u.orderTitle || '').trim().toLowerCase())}`);
  const gkey = (u) => String(u.orderTitle || '').trim().toLowerCase();
  SITE.updateGroups = (list, { titles = true } = {}) => {
    const esc = SITE.esc, groups = new Map();
    for (const u of list) { const k = gkey(u); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(u); }
    return [...groups.values()].map((entries) => {
      const head = entries.find((e) => !e.itemId), rest = entries.filter((e) => e !== head);
      const items = [], seen = new Set(); for (const e of rest) if (e.itemId && !seen.has(e.itemId)) { seen.add(e.itemId); items.push(e); }
      const earlier = rest.filter((e) => !e.itemId);
      const newest = entries[0];
      return `<div class="card" data-uorder="${tok(newest)}" style="margin:10px 0">
        <div class="row" style="align-items:baseline; gap:8px; flex-wrap:wrap">${titles ? `<strong class="grow">${esc(newest.orderTitle)}</strong>` : '<span class="grow"></span>'}<span class="sub">Updated ${updWhen(newest.at)}</span></div>
        ${head ? `<div data-update="${head.id}" style="margin-top:6px">${updPill(head)}${head.note ? `<div style="white-space:pre-wrap; margin-top:6px">${esc(head.note)}</div>` : ''}${head.detail ? `<div class="sub" style="margin-top:4px">${esc(head.detail)}</div>` : ''}</div>` : ''}
        ${items.length ? `<div style="margin-top:8px; padding-top:8px; ${head ? 'border-top:1px solid var(--line)' : ''}">${items.map((e) => `<div data-update="${e.id}" style="margin:4px 0"><strong>${esc(e.itemTitle)}</strong> ${updPill(e)}${e.note ? `<div class="sub" style="white-space:pre-wrap">${esc(e.note)}</div>` : ''}</div>`).join('')}</div>` : ''}
        ${earlier.length ? `<details style="margin-top:8px"><summary class="sub">Earlier updates (${earlier.length})</summary>${earlier.map((e) => `<div data-update="${e.id}" class="sub" style="margin:6px 0">${updWhen(e.at)} — ${esc(e.label)}${e.note ? `: ${esc(e.note)}` : ''}</div>`).join('')}</details>` : ''}</div>`;
    }).join('');
  };
  // THE UPDATES BOARD: a Kanban-style board, a column per stage, one small card per group order (in the column of its newest order-wide update). Click a card for its notes.
  const BOARD = [['waiting_supplier', 'Waiting on the supplier'], ['shipped_supplier', 'Shipped out by the supplier'], ['to_proxy', 'On its way to the proxy/warehouse'], ['at_proxy', 'Arrived at the proxy/warehouse'], ['to_me', 'On its way to me'], ['on_hand', 'On hand — ready to ship', true], ['trouble', 'Delayed / problem', true], ['info', 'Other news', true]];
  const colOf = (st) => (st === 'delayed' || st === 'problem' ? 'trouble' : st);
  SITE.updateBoard = (list) => {
    const esc = SITE.esc, groups = new Map();
    for (const u of list) { const k = gkey(u); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(u); }
    const cols = new Map(BOARD.map(([k]) => [k, []]));
    for (const entries of groups.values()) {
      const head = entries.find((e) => !e.itemId), seen = new Set();
      if (head) cols.get(colOf(head.status))?.push({ open: tok(head), title: head.orderTitle, sub: updWhen(entries[0].at) + (entries.some((e) => e.note || e.detail) ? ' · notes' : ''), at: head.at });
      for (const e of entries) if (e.itemId && !seen.has(e.itemId)) { seen.add(e.itemId); cols.get(colOf(e.status))?.push({ open: tok(e), title: e.itemTitle, sub: `${e.orderTitle} · ${updWhen(e.at)}${e.note ? ' · notes' : ''}`, item: true, at: e.at }); }
    }
    for (const c of cols.values()) c.sort((x, y) => (y.at > x.at ? 1 : y.at < x.at ? -1 : 0));
    return `<div class="uboard" role="list">${BOARD.filter(([k, , optional]) => !optional || cols.get(k).length).map(([k, name]) => `<section class="ucol" data-col="${k}" aria-label="${esc(name)}"><h3>${esc(name)} <span class="sub">${cols.get(k).length}</span></h3>
      ${cols.get(k).map((c) => `<button type="button" class="ucard ${k === 'trouble' ? 'warn' : ''} ${c.item ? 'uitem' : ''}" data-uopen="${c.open}" role="listitem"><strong>${esc(c.title)}</strong><span class="sub">${esc(c.sub)}</span></button>`).join('') || '<div class="sub ucol-empty">Nothing here</div>'}</section>`).join('')}</div>`;
  };
  SITE.bindUpdateBoard = (root, list, before) => {
    root.onclick = (e) => {
      if (before && before(e)) return;
      const b = e.target.closest('[data-uopen]'); if (!b) return;
      const first = list.find((u) => tok(u) === b.dataset.uopen); if (!first) return; const entries = list.filter((u) => gkey(u) === gkey(first));
      const back = document.createElement('div'); back.className = 'ui-backdrop'; back.id = 'updModal';
      back.innerHTML = `<div class="ui-modal" role="dialog" aria-modal="true" aria-label="${SITE.esc(entries[0].orderTitle)}" style="max-width:520px; text-align:left"><h2 style="margin:0 0 6px">${SITE.esc(entries[0].orderTitle)}</h2>${SITE.updateGroups(entries, { titles: false })}<div class="ui-actions"><button type="button" data-close>Close</button></div></div>`;
      const close = () => { back.remove(); document.removeEventListener('keydown', esc2); b.focus(); };
      const esc2 = (ev) => { if (ev.key === 'Escape') close(); };
      back.addEventListener('click', (ev) => { if (ev.target === back || ev.target.closest('[data-close]')) close(); });
      document.addEventListener('keydown', esc2); document.body.appendChild(back); back.querySelector('[data-close]').focus();
    };
  };
  SITE.mountBottomBar = (active) => {
    let bar = document.getElementById('bottomBar');
    if (!bar) { bar = document.createElement('nav'); bar.id = 'bottomBar'; bar.className = 'bottombar'; bar.setAttribute('aria-label', 'Main'); document.body.appendChild(bar); document.body.classList.add('has-bottombar'); }
    bar.innerHTML = `<a href="/#/" data-nav="shop" class="${active === 'shop' ? 'on' : ''}">${ICONS.home}<span>Home</span></a>
      <a href="/#/basket" data-nav="basket">${ICONS.bag}<span>Basket</span><span class="cnt" hidden></span></a>
      <a href="/updates.html" data-nav="updates" class="${active === 'updates' ? 'on' : ''}">${ICONS.bell}<span>Updates</span></a>
      <a href="/my.html" data-nav="my" class="${active === 'my' ? 'on' : ''}">${ICONS.user}<span>My orders</span></a>`;
    SITE.refreshBottomBar();
  };

  SITE.header = (active) => { SITE.mountBottomBar(active); return `<header class="top site-top"><span class="brand">StormOf<span>Shadowss</span></span>
    <nav class="site-nav"><a href="/" class="${active === 'shop' ? 'on' : ''}">Group orders</a><a href="/updates.html" class="${active === 'updates' ? 'on' : ''}">Updates</a><a href="/my.html" class="${active === 'my' ? 'on' : ''}">My orders</a>
    <span id="basketPill"></span></nav></header>`; };
})();
