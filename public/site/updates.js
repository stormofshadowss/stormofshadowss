// The Updates page: how each group order is getting on, newest first (group orders anyone can see). Filter by group order.
(function () {
  const { esc, api } = SITE;
  document.getElementById('hdr').innerHTML = SITE.header('updates');
  const view = document.getElementById('view');
  (async () => {
    const r = await api('GET', '/api/updates'); const list = r.json?.updates || []; 
    const draw = () => {
      const shown = list;
      view.innerHTML = `<h1 style="margin:18px 0 4px">Updates</h1><p class="muted" style="margin-top:0">How the group orders are getting on — tap one for its notes.</p>
        ${shown.length ? SITE.updateBoard(shown) : '<div class="card"><p class="muted" style="margin:0">No updates yet.</p></div>'}`;
    };
    SITE.bindUpdateBoard(view, list);
    draw();
  })();
})();
