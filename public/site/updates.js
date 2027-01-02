// The Updates page: how each group order is getting on, newest first (group orders anyone can see). Filter by group order.
(function () {
  const { esc, api } = SITE;
  document.getElementById('hdr').innerHTML = SITE.header('updates');
  const view = document.getElementById('view');
  (async () => {
    const r = await api('GET', '/api/updates'); const list = r.json?.updates || []; let only = '';
    const draw = () => {
      const orders = [...new Map(list.map((u) => [u.orderId, u.orderTitle])).entries()], shown = only ? list.filter((u) => String(u.orderId) === only) : list;
      view.innerHTML = `<h1 style="margin:18px 0 4px">Updates</h1><p class="muted" style="margin-top:0">How the group orders are getting on.</p>
        ${orders.length > 1 ? `<div class="chips" id="updFilter" style="margin:8px 0"><button type="button" class="chip ${only ? '' : 'on'}" data-o="">All</button>${orders.map(([id, t]) => `<button type="button" class="chip ${only === String(id) ? 'on' : ''}" data-o="${id}">${esc(t)}</button>`).join('')}</div>` : ''}
        ${shown.length ? shown.map(SITE.updateCard).join('') : '<div class="card"><p class="muted" style="margin:0">No updates yet.</p></div>'}`;
    };
    view.onclick = (e) => { const b = e.target.closest('#updFilter [data-o]'); if (b) { only = b.dataset.o; draw(); } };
    draw();
  })();
})();
