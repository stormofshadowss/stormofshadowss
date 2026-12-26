import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { withTx } from '../db.js';
import { bad, notFound } from '../errors.js';
import { markupSettings } from '../lib/markup.js';
import { normalizeHandle } from '../lib/handles.js';

// MARKUP settings (off by default): the switch and percentage, people who never pay it, and a group order's own setting. A claim remembers the percentage it was charged at, so none of this changes existing claims.
export function markupRoutes(app, { pool }) {
  const admin = [requireAdmin];
  const pctSchema = z.number().min(0.01, 'Enter a percentage above 0.').max(50, 'That looks too high — the most you can enter is 50%.').refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');

  app.get('/api/admin/markup', admin, wrap(async (req, res) => {
    const st = await markupSettings(pool);
    const [exempt] = await pool.query('SELECT instagram_handle AS handle FROM joiners WHERE markup_exempt = 1 ORDER BY instagram_handle');
    const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM claim_costs WHERE category = ? AND markup_pct IS NOT NULL', ['initials']);
    res.json({ enabled: st.enabled, pct: st.pct || null, noticeOn: st.noticeOn, noticeText: st.noticeText, fees: st.feesToo, exempt: exempt.map((e) => e.handle), claimsWithMarkup: Number(n.n) });
  }));

  app.put('/api/admin/markup', admin, wrap(async (req, res) => {
    const b = z.object({ enabled: z.boolean().optional(), pct: pctSchema.optional(), fees: z.boolean().optional(), noticeOn: z.boolean().optional(), noticeText: z.string().trim().min(1, 'Write the notice, or leave it switched off.').max(400).optional() }).parse(req.body);
    await withTx(pool, async (conn) => {
      const cur = await markupSettings(conn);
      const next = { enabled: b.enabled ?? cur.enabled, pct: b.pct ?? cur.pct };
      if (next.enabled && !(next.pct > 0)) throw bad('Enter the percentage first, then switch markup on.', 'no_pct');
      await conn.query("INSERT INTO gom_settings (k, v) VALUES ('markup_enabled', ?), ('markup_pct', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [next.enabled ? '1' : '0', next.pct ? String(next.pct) : '']);
      if (b.fees !== undefined) await conn.query("INSERT INTO gom_settings (k, v) VALUES ('markup_fees', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [b.fees ? '1' : '0']);
      if (b.noticeOn !== undefined) await conn.query("INSERT INTO gom_settings (k, v) VALUES ('markup_notice_on', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [b.noticeOn ? '1' : '0']);
      if (b.noticeText !== undefined) await conn.query("INSERT INTO gom_settings (k, v) VALUES ('markup_notice_text', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [b.noticeText]);
      await audit(conn, req.account.id, 'markup.settings', 'settings', 0, { enabled: next.enabled, pct: next.pct, noticeOn: b.noticeOn });
    });
    res.json({ ok: true });
  }));

  // people who never pay the markup (you, friends): by Instagram handle
  app.put('/api/admin/markup/exempt', admin, wrap(async (req, res) => {
    const b = z.object({ handle: z.string().trim().min(1).max(40), exempt: z.boolean() }).parse(req.body);
    const handle = normalizeHandle(b.handle);
    const [r] = await pool.query('UPDATE joiners SET markup_exempt = ? WHERE instagram_handle = ?', [b.exempt ? 1 : 0, handle]);
    if (!r.affectedRows) throw notFound(`There's no @${handle} on the site yet — they need to have claimed something or been added first.`);
    await audit(pool, req.account.id, 'markup.exempt', 'joiner', 0, { handle, exempt: b.exempt });
    res.json({ ok: true });
  }));

  // one group order: follow the default, switch it off, or use a percentage of its own
  app.put('/api/admin/orders/:id/markup', admin, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = z.object({ mode: z.enum(['default', 'off', 'custom']), pct: pctSchema.optional() }).parse(req.body);
    if (b.mode === 'custom' && b.pct === undefined) throw bad('Enter the percentage for this order.');
    const [r] = await pool.query('UPDATE group_orders SET markup_mode = ?, markup_pct = ? WHERE id = ?', [b.mode, b.mode === 'custom' ? b.pct : null, id]);
    if (!r.affectedRows) throw notFound('No such order');
    await audit(pool, req.account.id, 'markup.order', 'order', id, b);
    res.json({ ok: true });
  }));
}
