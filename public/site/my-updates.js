// "Updates" in My orders: what the GOM has posted about the group orders / items you have a claim on.
(function () {
  const { esc, api } = SITE;
  SITE.views.updates = async (view) => {
    const S = SITE.my;
    view.innerHTML = `${S.crumb}<h1 style="margin:4px 0 6px">Updates</h1><p class="muted" style="margin-top:0">News on the orders you've claimed in.</p><div id="myUpdates"><p class="muted">Loading…</p></div>`;
    const r = await api('GET', '/api/my/updates'), list = r.json?.updates || [];
    view.querySelector('#myUpdates').innerHTML = list.length ? SITE.updateBoard(list) : '<div class="card"><p class="muted" style="margin:0">Nothing new on your orders yet. <a href="/updates.html">See all updates</a></p></div>';
    SITE.bindUpdateBoard(view.querySelector('#myUpdates'), list);
  };
})();
