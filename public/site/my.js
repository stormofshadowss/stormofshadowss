// My orders: the shell. Sign-in, handle linking, the landing page, the ongoing/completed lists, account deletion.
// Sub-pages (pay, address, ship) live in my-pay.js and my-ship.js and register themselves in SITE.views.
(function () {
  const { esc, money, fmtDate, $, $$, api, errText, normalizeHandle } = SITE;
  const view = $('#view');
  $('#hdr').innerHTML = SITE.header('my');
  const READY = 'ready to pack / on hand';
  const CATS = [['initials', 'Initials'], ['ems', 'EMS'], ['customs', 'Customs'], ['doms', 'Doms'], ['packaging', 'Packaging']];

  const S = (SITE.my = { me: null, handle: null, handles: [], primary: null, summary: null, address: null, parcels: [], invites: [], fixed: { fixed: [], requests: [] }, notify: { enabled: false, email: '' } });
  S.say = (el, text, ok) => { if (!el) return; el.textContent = text; el.className = 'msg' + (ok ? ' ok' : ''); el.hidden = !text; };
  // A person with several handles sees them ALL together by default (S.handle === 'all'). The read-only lists and the combined payment can answer for all of them; anything else belongs to
  // ONE handle — the one it is about (pass it), or the first one for things that are per-person anyway (email choices, shipping defaults).
  const ASKS_ALL = (method, path) => (method === 'GET' && ['/api/my/summary', '/api/my/parcels', '/api/my/payments', '/api/my/in-transit', '/api/my/cancelled'].includes(path.split('?')[0])) || (method === 'POST' && ['/api/my/payments', '/api/my/cancelled/dismiss'].includes(path.split('?')[0]));
  S.multi = () => S.handle === 'all' && S.handles.length > 1;
  S.handleFor = (method, path, explicit) => explicit || (S.handle === 'all' ? (ASKS_ALL(method, path) ? 'all' : S.primary) : S.handle);
  S.q = (path, handle) => `${path}${path.includes('?') ? '&' : '?'}handle=${encodeURIComponent(handle)}`;
  S.api = (method, path, body, handle) => api(method, S.q(path, S.handleFor(method, path, handle)), body);
  S.one = () => (S.handle === 'all' ? S.primary : S.handle);                                  // the single handle for per-handle settings
  S.tag = (h) => (S.multi() && h ? ` <span class="pill dim" data-handle-tag>@${esc(h)}</span>` : '');
  S.claimHandle = (claimId) => S.allClaims().find((c) => c.id === Number(claimId))?.handle;
  S.crumb = '<div class="crumb"><a href="#/">← My orders</a></div>';
  S.activeParcelClaimIds = () => new Set(S.parcels.filter((p) => ['requested', 'packed', 'shipped'].includes(p.status)).flatMap((p) => p.items.map((i) => i.claimId)));
  S.allClaims = () => (S.summary ? S.summary.orders.flatMap((o) => o.claims.map((c) => ({ ...c, orderTitle: o.title }))) : []);
  // the STORAGE DEADLINE of an item that is ready to pack: the GOM keeps it on hand until then. Amber when it is within a week, red once it has passed.
  S.storageHtml = (c) => (c.storageDeadline ? `<span data-storage="${esc(c.storageStatus)}" class="${c.storageStatus === 'late' ? 'late-text' : c.storageStatus === 'soon' ? 'soon-text' : ''}" title="The GOM keeps items on hand until this date — please request shipping before then.">${c.storageStatus === 'late' ? 'storage deadline passed' : 'storage deadline'} ${fmtDate(c.storageDeadline)}</span>` : '');
  S.readyItems = () => { const busy = S.activeParcelClaimIds(); return S.allClaims().filter((c) => c.status === 'confirmed' && c.pipeline === READY && !busy.has(c.id)); };
  S.owedFor = (orderId) => (orderId ? (S.summary.orders.find((o) => o.id === orderId)?.owed || 0) : S.summary.owed.total);

  S.reload = async () => {
    const m = await api('GET', '/api/me');
    if (!m.ok) { S.me = null; return false; }
    S.me = m.json;
    const handles = S.me.handles.map((h) => h.handle); S.handles = handles; S.primary = handles[0] || null;
    if (SITE.viewAs) { const b = $('.viewas-banner'); if (b) b.textContent = `Read-only view of ${S.me.account.email}${handles.length ? ` (${handles.map((h) => `@${h}`).join(', ')})` : ''} — exactly what they see. Nothing here can be changed.`; }
    if (handles.length > 1) { if (!S.handle || (S.handle !== 'all' && !handles.includes(S.handle))) S.handle = 'all'; }      // several handles: all together, until they choose one
    else S.handle = handles[0] || null;
    S.summary = S.address = null; S.parcels = []; S.invites = []; S.fixed = { fixed: [], requests: [] }; S.cancelled = []; S.cancelledDays = 30; S.inTransit = []; S.boxed = [];
    { const nr = await S.api('GET', '/api/my/notifications'); if (nr.ok) S.notify = nr.json; }
    if (S.handle) {
      const [s, a, p, f, cn, tr] = await Promise.all([S.api('GET', '/api/my/summary'), S.api('GET', '/api/my/address'), S.api('GET', '/api/my/parcels'), S.api('GET', '/api/my/fixed'), S.api('GET', '/api/my/cancelled'), S.api('GET', '/api/my/in-transit')]);
      S.summary = s.ok ? s.json : null; S.address = a.json?.address || null; S.parcels = p.json?.parcels || []; S.invites = p.json?.invites || [];
      if (f.ok) S.fixed = f.json;
      if (cn.ok) { S.cancelled = cn.json.notices; S.cancelledDays = cn.json.days; }
      if (tr.ok) { S.inTransit = tr.json.toGom; S.boxed = tr.json.boxed || []; }
      if (S.handle === 'all') {                                                                  // fixed claims belong to a handle: gather them from every handle, each tagged
        const fs = await Promise.all(handles.map((h) => api('GET', `/api/my/fixed?handle=${encodeURIComponent(h)}`)));
        S.fixed = { fixed: fs.flatMap((r, i) => (r.json?.fixed || []).map((x) => ({ ...x, handle: handles[i] }))), requests: fs.flatMap((r, i) => (r.json?.requests || []).map((x) => ({ ...x, handle: handles[i] }))) };
      } else { S.fixed.fixed = (S.fixed.fixed || []).map((x) => ({ ...x, handle: S.handle })); S.fixed.requests = (S.fixed.requests || []).map((x) => ({ ...x, handle: S.handle })); }
    }
    return true;
  };

  // ── signed out ──
  function signedOut() {
    view.innerHTML = `<h1 style="margin:18px 0 6px">My orders</h1>
      <section class="card"><h2>Sign in</h2><p>Enter your email and we'll send you a one-time link — no password needed. (You can choose to set a password later, in Settings.)</p>
        <form data-form="signin"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required placeholder="you@example.com">
        <p class="msg" data-msg hidden></p><button type="submit">Email me a sign-in link</button></form>
        <p class="sub" style="margin:10px 0 0"><a href="#" data-act="show-password-login">Sign in with a password instead</a></p>
        <form data-form="pwlogin" hidden style="margin-top:8px"><label for="pwEmail">Email</label><input id="pwEmail" name="email" type="email" autocomplete="username" required placeholder="you@example.com">
          <label for="pwPass">Password</label><input id="pwPass" name="password" type="password" autocomplete="current-password" required maxlength="200">
          <p class="msg" data-msg hidden></p><button type="submit">Sign in</button>
          <p class="sub">Forgotten it? Use the email link above — once you're in you can set a new password in Settings.</p></form>
        <p class="sub">Just claimed something? You'll have been offered to add your email right then — that's the quickest way to link your handle.</p></section>`;
  }

  // ── landing ──
  function costChips(c) {
    if (c.priceTbc) return '<span class="pill">Price TBC — nothing to pay yet</span>';          // never shown as £0.00
    return CATS.filter(([k]) => c.costs[k] && (c.costs[k].cost || c.costs[k].paid)).map(([k, name]) => {
      const x = c.costs[k], owed = Math.max(0, x.cost - x.paid);
      return `<span class="pill ${owed > 0 && c.status === 'confirmed' ? (x.overdue ? 'err' : 'warn') : 'ok'}">${name} ${money(x.cost)}${k === 'initials' && c.splitShare > 0 ? ` (includes ${money(c.splitShare)} for an unclaimed part)` : ''}${c.status !== 'confirmed' ? '' : owed > 0 ? ` · ${money(owed)} to pay${k !== 'initials' && x.due ? ` by ${fmtDate(x.due)}` : ''}` : x.paidDate ? ` · paid ${fmtDate(x.paidDate)}` : ' · paid'}</span>`;
    }).join(' ');
  }

  async function home() {
    const m = S.me, handles = m.handles.map((h) => h.handle);
    const sum = S.summary, o = sum?.owed;
    const claims = S.allClaims();
    const ongoing = claims.filter((c) => c.pipeline !== 'completed'), completed = claims.filter((c) => c.pipeline === 'completed');
    const ready = S.readyItems().length;
    const late = claims.filter((c) => c.overdue && c.owed > 0), lateTotal = late.reduce((n, c) => n + c.overdueOwed, 0), lateGos = [...new Set(late.map((c) => c.orderTitle))];
    const tile = (label, n, cls = '') => `<div class="tile ${cls}"><div class="sub" style="color:inherit">${label}</div><div class="n">${money(n)}</div></div>`;
    const card = (href, title, hint) => `<a class="gocard" href="${href}"><strong>${title}</strong><span class="sub">${hint}</span></a>`;
    const settingsCard = card('#/settings', 'My settings', m.pending.length ? `${m.pending.length} handle${m.pending.length === 1 ? '' : 's'} waiting for the GOM` : 'handles, email & preferences');
    view.innerHTML = `<div class="row" style="margin:18px 0 8px"><h1 style="margin:0">My orders</h1><span class="muted">${handles.length === 1 ? `<strong>@${esc(handles[0])}</strong> · ` : ''}${esc(m.account.email)}${SITE.viewAs ? '' : ' · <a href="#" data-act="logout">Sign out</a>'}</span></div>
      ${handles.length > 1 ? `<div class="card"><label for="sw">Viewing</label><select id="sw" data-act="switch"><option value="all" ${S.handle === 'all' ? 'selected' : ''}>All my handles</option>${handles.map((h) => `<option value="${esc(h)}" ${h === S.handle ? 'selected' : ''}>@${esc(h)}</option>`).join('')}</select></div>` : ''}
      ${late.length ? `<div class="card overdue-notice" data-overdue-notice role="alert"><strong>You have overdue payments</strong><div>${money(lateTotal)} is overdue across ${late.length} item${late.length === 1 ? '' : 's'} (${lateGos.slice(0, 3).map(esc).join(', ')}${lateGos.length > 3 ? ` and ${lateGos.length - 3} more` : ''}).</div><div class="btn-row" style="margin-top:10px"><a class="pillbtn" href="#/pay">Pay now</a><a class="pillbtn alt" href="#/ongoing">See which items</a></div></div>` : ''}
      ${S.invites.length ? `<div class="card" data-invite-notice style="background:var(--paper)"><strong>${S.invites.length === 1 ? `@${esc(S.invites[0].fromHandle)} has asked` : `${S.invites.length} people have asked`} to ship a parcel together with yours</strong><div class="sub">One parcel, one address — you choose which of your items go in. Nothing happens unless you say yes.</div><a class="pillbtn" href="#/ship" style="margin-top:8px">Have a look</a></div>` : ''}
      ${cancelledHtml()}${inTransitHtml()}${nudgeHtml()}
      ${sum ? `<div class="card"><h2>What you owe</h2><div class="tiles">${CATS.map(([k, n]) => tile(n, o[k])).join('')}${tile('Total to pay', o.total, 'total')}</div>
        ${S.multi() && sum.handles ? `<table class="grid" data-by-handle style="margin-top:10px"><thead><tr><th>Handle</th><th>Owes</th><th>Credit</th></tr></thead><tbody>${sum.handles.map((h) => `<tr><td>@${esc(h.handle)}</td><td>${money(h.owed)}</td><td>${money(h.credit)}</td></tr>`).join('')}</tbody></table>` : ''}
        ${sum.credit > 0 ? `<p class="sub">${S.multi() ? `You have ${money(sum.credit)} credit across your handles — it's shared: it's used automatically against what you owe, on any of them.` : `You have ${money(sum.credit)} credit on your account — it's used automatically against what you owe.`}</p>` : ''}</div>
      <div class="cards">${card('#/pay', 'Make a payment', o.total > 0 ? `${money(o.total)} owed${S.multi() ? ` across ${S.handles.length} handles — one payment` : ''}` : 'nothing owing')}
        ${card('#/ship', 'Request shipping', `${ready ? `${ready} item${ready === 1 ? '' : 's'} ready` : 'nothing ready yet'}${S.invites.length ? ` · ${S.invites.length} invitation${S.invites.length === 1 ? '' : 's'}` : ''}`)}
        ${card('#/ongoing', 'Ongoing orders', `${ongoing.length} item${ongoing.length === 1 ? '' : 's'}${S.parcels.some((p) => p.status === 'shipped') ? ' · a parcel is on its way' : ''}`)}
        ${card('#/completed', 'Completed orders', `${completed.length} received`)}
        ${S.fixed.fixed.length || S.fixed.requests.length ? card('#/fixed', 'Fixed claims', `${S.fixed.fixed.length} standing claim${S.fixed.fixed.length === 1 ? '' : 's'}${S.fixed.fixed.some((x) => x.pending) ? ' · a request is waiting' : ''}`) : ''}
        ${card('#/updates', 'Updates', 'news on the orders you\'ve claimed in')}
        ${card('#/sourcing', 'Sourcing requests', 'ask the GOM to find something for you')}
        ${card('#/notifications', 'Email notifications', S.notify.enabled ? 'on' : 'off')}
        ${card('#/address', 'Delivery details', S.address ? `${esc(S.address.fullName)}${S.handles.length > 1 ? ' · one address for all your handles' : ''}` : 'not added yet')}
        ${settingsCard}</div>` : `<div class="cards">${settingsCard}</div>`}
      ${!handles.length ? `<div class="card" id="handleCard"><h2>Link your Instagram handle</h2>
        <p class="sub">Your orders are tied to your Instagram handle, so link it to see them here.</p>
        ${m.pending.length ? `<div>${m.pending.map((p) => `<span class="pill warn">@${esc(p.handle)} — waiting for the GOM to confirm it's you</span>`).join('')}</div>` : ''}
        <form data-form="handle"><label for="handle">Which Instagram handle is yours?</label><input id="handle" name="handle" placeholder="@yourhandle" autocomplete="off" autocapitalize="none" required>
        <p class="msg" data-msg hidden></p><button type="submit">This is mine</button></form></div>` : ''}
      ${sum && !sum.orders.length ? '<div class="card"><p class="muted">No claims yet — <a href="/">browse group orders</a>.</p></div>' : ''}`;
  }

  // ── ongoing / completed ──
  // THE PASSWORD NUDGE on the dashboard, until they set a password or say no thanks (the email link always works either way).
  const nudgeHtml = () => (S.me.account.passwordNudge ? `<div class="card" data-password-nudge><strong>Want to skip the email next time?</strong> Set a password and you can sign in with just your email and password. The email link will always still work.
    <div class="btn-row" style="margin-top:8px"><a class="btn" href="#/settings" data-nudge-set>Set a password</a> <button type="button" class="sm secondary" data-act="nudge-off">No thanks</button></div></div>` : '');
  // GROUP ORDERS AND ITEMS THE GOM HAD TO CANCEL — on the dashboard for a month (or until "Got it"), so people know to buy those things somewhere else, and what happened to their money.
  const moneyNote = (c) => (c.refunded === null ? " — if you'd paid anything for it, it was credited to your account" : c.refunded > 0 ? ` — ${money(c.refunded)} credited to your account` : c.forfeited > 0 ? ` — ${money(c.forfeited)} paid, not credited` : " — you hadn't paid anything for it");
  const cancelledHtml = () => (!S.cancelled?.length ? '' : `<div class="card" data-cancelled-notices style="border:2px solid var(--accent)"><h2 style="margin:0 0 4px">Cancelled — you may want to buy these elsewhere</h2>
    <p class="sub" style="margin:0 0 8px">The GOM had to cancel these, so they won't be coming. This stays here for ${S.cancelledDays} days, or until you press “Got it”.</p>
    ${S.cancelled.map((g) => `<div class="itemrow" data-cancelled="${esc(g.key)}"><div class="grow"><strong>${g.kind === 'order' ? 'Group order' : 'Item'}: ${esc(g.title)}</strong>${g.kind === 'item' ? ` <span class="sub">in ${esc(g.orderTitle)}</span>` : ''} <span class="sub">· cancelled ${g.daysAgo === 0 ? 'today' : `${g.daysAgo} day${g.daysAgo === 1 ? '' : 's'} ago`}</span>
      ${g.claims.map((c) => `<div class="sub" data-cancelled-claim>${S.handle === 'all' && c.handle ? `@${esc(c.handle)} · ` : ''}${esc(c.label)}${moneyNote(c)}</div>`).join('')}</div><button type="button" class="sm secondary" data-act="cancel-notice-ok" data-ids="${g.ids.join(',')}">Got it</button></div>`).join('')}</div>`);
  function ordersList(kind) {
    const done = kind === 'completed';
    const claims = S.allClaims().filter((c) => (c.pipeline === 'completed') === done);
    const inParcel = new Map();
    S.parcels.filter((p) => ['requested', 'packed', 'shipped'].includes(p.status)).forEach((p) => p.items.forEach((i) => inParcel.set(i.claimId, p)));
    const byGo = new Map();
    claims.forEach((c) => { if (!byGo.has(c.orderTitle)) byGo.set(c.orderTitle, []); byGo.get(c.orderTitle).push(c); });
    const stage = (c) => {
      const p = inParcel.get(c.id);
      if (done) return `Received ${fmtDate(c.receivedDate)}`;
      if (c.status === 'requested') return 'waiting for the GOM to confirm';
      if (p) return p.status === 'shipped' ? `On its way (parcel #${p.id})` : p.status === 'packed' ? `Packed (parcel #${p.id})` : `Shipping requested (parcel #${p.id})`;
      return c.pipeline;
    };
    const storageNote = (c) => (!done && c.status === 'confirmed' && c.pipeline === READY && c.storageDeadline && !inParcel.has(c.id) ? ` · ${S.storageHtml(c)}` : '');          // not once the item is in a parcel: the deadline no longer matters
    // "Ask to cancel": the GOM has to approve it. The state of a request is shown under the item; the form opens in place.
    const paidOn = (c) => CATS.reduce((s, [k]) => s + (c.costs[k]?.paid || 0), 0);
    const cancelUi = (c) => {
      if (done) return '';
      const cr = c.cancelRequest;
      if (cr?.status === 'pending') return `<div class="sub" data-cancel-state="pending">⏳ You've asked to cancel this — waiting for the GOM to answer. <button class="sm secondary" data-act="cancel-withdraw" data-req="${cr.id}">Withdraw request</button></div>`;
      if (!['confirmed', 'requested'].includes(c.status) || c.isFixed || inParcel.has(c.id)) return '';
      if (S.cancelOpen === c.id) return `<form data-form="cancel" data-id="${c.id}" class="card" style="background:var(--paper); margin-top:8px"><strong>Ask to cancel “${esc(c.label)}”</strong>
        <p class="sub">${c.status === 'requested' ? "This hasn't been confirmed yet, but any cancellation still has to be approved by the GOM (it keeps sets tidy) — nothing changes until they answer." : `The GOM has to approve this — nothing changes until they answer. If they do, ${paidOn(c) > 0 ? `the ${money(paidOn(c))} you've paid towards it` : 'anything you pay towards it'} comes back to your account as credit, but they may keep a cancellation fee, especially if it has already been ordered.`}</p>
        <label>Why? (optional)</label><textarea name="reason" rows="2" maxlength="500" style="width:100%; padding:10px 12px; border:1.5px solid var(--line); border-radius:8px; font:inherit"></textarea>
        <p class="msg" data-msg hidden></p><div class="btn-row"><button type="submit">Send request</button><button type="button" class="secondary" data-act="cancel-close">Never mind</button></div></form>`;
      return `${cr?.status === 'declined' ? `<div class="sub" data-cancel-state="declined">Your request to cancel this was declined${cr.note ? `: “${esc(cr.note)}”` : ''}.</div>` : ''}<button class="sm secondary" data-act="cancel-ask" data-id="${c.id}" style="margin-top:4px">${cr?.status === 'declined' ? 'Ask again' : 'Ask to cancel'}</button>`;
    };
    // one card per group order, which you can fold away; the ones with something overdue stay open, and a short list opens by itself
    S.listKind = kind; S.goChosen ||= new Map();
    const goOpen = (title, cs) => { const k = `${kind}:${title}`; return S.goChosen.has(k) ? S.goChosen.get(k) : (cs.some((c) => c.overdue && c.owed > 0) || byGo.size <= 3); };
    const goCard = (title, cs) => {
      const open = goOpen(title, cs), late = cs.filter((c) => c.overdue && c.owed > 0), lateTotal = late.reduce((n, c) => n + c.overdueOwed, 0), toPay = cs.reduce((n, c) => n + (c.owed > 0 ? c.owed : 0), 0);
      return `<div class="card gosec ${late.length ? 'has-overdue' : ''}" data-go="${esc(title)}"><div class="row"><h2 style="margin:0"><button class="ghost gohead" data-act="toggle-go" data-go="${esc(title)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the items in ${esc(title)}"><span aria-hidden="true">${open ? '▾' : '▸'}</span> ${esc(title)}</button></h2>
        <div class="gobadges">${late.length ? `<span class="pill err" data-go-overdue>${late.length} overdue · ${money(lateTotal)}</span>` : toPay > 0 && !done ? `<span class="pill warn">${money(toPay)} to pay</span>` : ''}<span class="sub">${cs.length} item${cs.length === 1 ? '' : 's'}</span></div></div>
        ${open ? cs.map((c) => `<div class="itemrow ${c.overdue && c.owed > 0 ? 'overdue' : ''}"><div class="grow">${esc(c.label)}${S.tag(c.handle)} ${c.isFixed ? '<span class="pill">fixed</span>' : ''}
        <div class="sub">${esc(stage(c))}${storageNote(c)}${c.payBy && c.owed > 0 ? ` · <span class="${c.overdue ? 'late-text' : ''}">${c.overdue ? 'was due' : 'pay by'} ${fmtDate(c.payBy)}</span>` : ''}</div><div style="margin-top:4px">${costChips(c)}</div>${cancelUi(c)}</div>
        <div>${c.overdue ? '<span class="pill err">overdue</span>' : ''}</div></div>`).join('') : ''}</div>`;
    };
    view.innerHTML = `${S.crumb}<h1 style="margin:4px 0 10px">${done ? 'Completed orders' : 'Ongoing orders'}</h1>
      ${!done ? shippedBanner() : ''}
      ${byGo.size > 1 ? `<div class="btn-row" style="margin:0 0 8px"><button class="sm secondary" data-act="open-all-go">Open all</button><button class="sm secondary" data-act="close-all-go">Close all</button></div>` : ''}
      ${byGo.size ? [...byGo.entries()].map(([title, cs]) => goCard(title, cs)).join('')
      : `<div class="card"><p class="muted">${done ? 'Nothing has been received yet.' : 'No ongoing orders. <a href="#/completed">See completed orders</a>'}</p></div>`}`;
  }
  // The parcels the GOM has shipped TO the person: one row each, with the "It's arrived" button for whoever it is posted to.
  const parcelRows = (on) => on.map((p) => `<div class="itemrow"><div class="grow">Parcel #${p.id} <span class="sub">${p.items.map((i) => esc(i.label)).join(', ')}</span>${p.shared?.active ? `<div class="sub" data-shared-note>${p.canConfirm ? `Shared with ${p.shared.people.filter((x) => x.status === 'accepted').map((x) => `@${esc(x.handle)}`).join(', ')} — pressing the button confirms it for everyone.` : `Posted to @${esc(p.shared.people[0].handle)}'s address together with theirs. @${esc(p.shared.people[0].handle)} will confirm when it arrives.`}</div>` : ''}</div>${p.canConfirm ? `<button data-act="received" data-id="${p.id}">It's arrived — mark as received</button>` : ''}</div>`).join('');
  function shippedBanner() {                                                                       // the Ongoing orders page keeps this card
    const on = S.parcels.filter((p) => p.status === 'shipped');
    return on.length ? `<div class="card" data-parcels-card style="border:2px solid var(--accent)"><h2>Parcels on their way</h2>${parcelRows(on)}</div>` : '';
  }
  // IN TRANSIT, on the dashboard: parcels shipped to them, and their items on the way to the GOM (names only, grouped by group order). Nothing is shown when nothing is travelling.
  const groupRows = (groups, attr) => groups.map((g) => `<div class="itemrow" ${attr}="${g.orderId}"><div class="grow"><strong>${esc(g.orderTitle)}</strong> <span class="sub">${g.items.map((i) => `${S.handle === 'all' ? `@${esc(i.handle)} · ` : ''}${esc(i.label)}${i.count > 1 ? ` (×${i.count})` : ''}`).join(', ')}</span></div></div>`).join('');
  const inTransitHtml = () => {
    const on = S.parcels.filter((p) => p.status === 'shipped'), toGom = S.inTransit || [], boxed = S.boxed || [];
    if (!on.length && !toGom.length && !boxed.length) return '';
    return `<div class="card" data-in-transit style="border:2px solid var(--accent)"><h2>In transit</h2>
      ${on.length ? `<h3 data-to-you style="margin:12px 0 2px">Parcels on their way to you</h3>${parcelRows(on)}` : ''}
      ${toGom.length ? `<h3 data-to-gom style="margin:12px 0 2px">Your items on their way to the GOM</h3>${groupRows(toGom, 'data-transit-group')}` : ''}
      ${boxed.length ? `<h3 data-boxed style="margin:12px 0 2px">Boxed up — waiting for the EMS quote</h3><p class="sub" data-boxed-note style="margin:0 0 4px">These are packed in a box. They'll be on their way once the shipping cost is in.</p>${groupRows(boxed, 'data-boxed-group')}` : ''}</div>`;
  };
  SITE.views.ongoing = async () => ordersList('ongoing');
  SITE.views.completed = async () => ordersList('completed');

  // ── account ──
  // ── events ──
  view.addEventListener('submit', async (e) => {                                  // sending a request to cancel
    const form = e.target; if (form.dataset?.form !== 'cancel') return;
    e.preventDefault();
    const r = await S.api('POST', `/api/my/claims/${form.dataset.id}/cancel-request`, { reason: form.elements.reason.value.trim() || undefined }, S.claimHandle(form.dataset.id));
    if (!r.ok) return S.say($('[data-msg]', form), errText(r));
    S.cancelOpen = null; await S.reload(); SITE.toast('Request sent — the GOM will let you know.'); route();
  });
  view.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'show-password-login') {                                  // "Sign in with a password instead"
      e.preventDefault(); const f = $('[data-form="pwlogin"]', view), typed = $('[data-form="signin"]', view)?.elements.email.value; f.hidden = !f.hidden;
      if (!f.hidden) { if (typed && !f.elements.email.value) f.elements.email.value = typed; (f.elements.email.value ? f.elements.password : f.elements.email).focus(); } return;
    }
    if (b.dataset.act === 'nudge-off') {                                                       // "No thanks": the password card isn't shown again
      const r = await S.api('POST', '/api/my/password/nudge-off', {}); if (!r.ok) return SITE.toast(errText(r), true);
      S.me.account.passwordNudge = false; return route();
    }
    if (b.dataset.act === 'logout') { e.preventDefault(); await api('POST', '/api/auth/logout', {}); S.me = null; location.hash = '#/'; return signedOut(); }
    if (b.dataset.act === 'toggle-go') { const k = `${S.listKind}:${b.dataset.go}`, was = b.getAttribute('aria-expanded') === 'true'; S.goChosen.set(k, !was); return ordersList(S.listKind); }
    if (b.dataset.act === 'open-all-go' || b.dataset.act === 'close-all-go') { for (const c of view.querySelectorAll('[data-act="toggle-go"]')) S.goChosen.set(`${S.listKind}:${c.dataset.go}`, b.dataset.act === 'open-all-go'); return ordersList(S.listKind); }
    if (b.dataset.act === 'cancel-ask') { S.cancelOpen = Number(b.dataset.id); return route(); }
    if (b.dataset.act === 'cancel-close') { S.cancelOpen = null; return route(); }
    if (b.dataset.act === 'cancel-notice-ok') {                                    // "Got it": the notice for this cancellation goes away
      const ids = b.dataset.ids.split(',').map(Number), r = await S.api('POST', '/api/my/cancelled/dismiss', { ids });
      if (!r.ok) return SITE.toast(errText(r), true);
      S.cancelled = S.cancelled.filter((g) => !g.ids.some((i) => ids.includes(i))); return route();
    }
    if (b.dataset.act === 'cancel-withdraw') {
      if (!(await SITE.confirm('Take back your request to cancel this?\n\nThe item stays in your order as it was.', { ok: 'Yes, take it back', cancel: 'Not yet' }))) return;
      const r = await S.api('DELETE', `/api/my/cancel-requests/${b.dataset.req}`, undefined, S.allClaims().find((c) => c.cancelRequest?.id === Number(b.dataset.req))?.handle);
      if (!r.ok) return SITE.toast(errText(r), true);
      await S.reload(); SITE.toast('Request withdrawn.'); return route();
    }
    if (b.dataset.act === 'received') {
      const r = await S.api('POST', `/api/my/parcels/${b.dataset.id}/received`, {}, S.parcels.find((p) => p.id === Number(b.dataset.id))?.recipient);
      if (!r.ok) return SITE.toast(errText(r), true);
      await S.reload(); SITE.toast('Marked as received — enjoy!'); return route();
    }

  });
  view.addEventListener('change', async (e) => {
    if (e.target.dataset.act === 'switch') { S.handle = e.target.value; await S.reload(); route(); }
  });
  view.addEventListener('submit', async (e) => {
    const form = e.target;
    if (!['signin', 'pwlogin', 'handle'].includes(form.dataset.form)) return;
    e.preventDefault();
    const msg = $('[data-msg]', form);
    if (form.dataset.form === 'pwlogin') {                                                     // sign in with email + password (the emailed link is the way back in if they forget it)
      const r = await api('POST', '/api/auth/password-login', { email: form.elements.email.value, password: form.elements.password.value });
      if (!r.ok) return S.say(msg, errText(r));
      form.elements.password.value = ''; return route();
    }
    if (form.dataset.form === 'signin') {
      const r = await api('POST', '/api/auth/request-link', { email: form.elements.email.value });
      return S.say(msg, r.ok ? r.json.message : errText(r), r.ok);
    }
    const r = await api('POST', '/api/me/handles', { handle: normalizeHandle(form.elements.handle.value) });
    if (!r.ok) return S.say(msg, errText(r));
    if (r.json.status !== 'pending_approval') S.handle = r.json.handle;
    await S.reload(); await home();
    if (r.json.status === 'pending_approval') S.say($('#handleCard [data-msg]'), "That handle already has orders, so the GOM needs to confirm it's you. You'll see everything here once they have — nothing else is held up.", true);
  });

  async function route() {
    view.onsubmit = view.oninput = view.onchange = view.onclick = null;   // a sub-page's handlers must not outlive it
    if (!(await S.reload())) return signedOut();            // always load fresh figures, e.g. after the GOM verified a payment
    if (S.me.account.isAdmin) {
      view.innerHTML = '<div class="card"><h1>You\'re signed in as the GOM</h1><p>This page is for joiners. Your tools are at <a href="/admin.html">/admin.html</a>.</p><button data-act="logout" class="secondary">Sign out</button></div>';
      return;
    }
    const name = (location.hash || '#/').replace(/^#\/?/, '') || 'home';
    if (name === 'account') { location.replace('#/settings'); return; }                // the old "Your account" page now lives in Settings
    if (!['home', 'settings'].includes(name) && !S.handle) { location.hash = '#/'; return; }
    const fn = SITE.views[name];
    if (!fn || name === 'home') return home();
    view.innerHTML = '<p class="muted">Loading…</p>';
    await fn(view);
  }
  S.route = route;
  window.addEventListener('hashchange', route);

  route();
})();
