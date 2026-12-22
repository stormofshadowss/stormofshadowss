import express from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { wrap } from '../lib/http.js';
import { requireLogin, requireAdmin, audit } from '../auth.js';
import { withTx } from '../db.js';
import { bad, conflict, notFound, HttpError } from '../errors.js';
import { processImage, saveFiles, removeFiles, urls, MAX_UPLOAD_BYTES } from '../lib/images.js';

const MAX_OPEN = 20, MAX_PHOTOS = 3;                                                   // waiting requests one person can have; photos on one request
const money = z.number().min(0).max(100000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');
const url = z.string().trim().max(1000).refine((u) => /^https?:\/\/[^\s]+$/i.test(u), 'That doesn\'t look like a web address (it should start with https://).');

// "Sourcing requests": a signed-in joiner asks the GOM to find something — a link, a name and/or up to 3 photos. The GOM marks it found (note, link, price) or can't-source; they're emailed (if they've turned that on) and it shows on their page.
export function sourcingRoutes(app, { pool, cfg }) {
  const limiter = rateLimit({ windowMs: 600_000, limit: Math.max(30, Math.floor((cfg.rateLimits?.claimsPer10MinPerIp || 60) / 2)), standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'You\'re sending these very quickly — please wait a few minutes.' } });
  const rawBody = (req, res, next) => express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES })(req, res, (err) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') return next(new HttpError(413, `That photo is too big — the limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB. Try a smaller copy.`, 'too_big'));
    next(err);
  });

  const SELECT = `r.id, r.name, r.link, r.note, r.status, r.result_note AS resultNote, r.result_url AS resultUrl, r.result_price AS resultPrice, r.requested_at AS requestedAt, r.decided_at AS decidedAt, j.instagram_handle AS handle`;
  async function photosFor(ids) {
    if (!ids.length) return new Map();
    const [rows] = await pool.query('SELECT x.request_id AS rid, i.filename, i.width, i.height FROM sourcing_request_images x JOIN images i ON i.id = x.image_id WHERE x.request_id IN (?) ORDER BY x.request_id, x.sort_order, x.id', [ids]);
    const m = new Map(); for (const r of rows) m.set(r.rid, [...(m.get(r.rid) || []), { ...urls(r.filename), width: r.width, height: r.height }]);
    return m;
  }
  const shape = (rows, photos) => rows.map((r) => ({ ...r, resultPrice: r.resultPrice === null ? null : Number(r.resultPrice), photos: photos.get(r.id) || [] }));
  const mine = async (req, id) => {
    const [[r]] = await pool.query(`SELECT r.id, r.status FROM sourcing_requests r JOIN joiners j ON j.id = r.joiner_id WHERE r.id = ? AND j.account_id = ? AND j.account_deleted_at IS NULL`, [id, req.account.id]);
    return r;
  };

  // ── the joiner ──
  app.post('/api/my/sourcing', requireLogin, limiter, wrap(async (req, res) => {
    const b = z.object({
      handle: z.string().trim().max(40).optional(), name: z.string().trim().max(160).optional(), link: url.optional().or(z.literal('')),
      note: z.string().trim().max(1000).optional(), withPhotos: z.boolean().optional(),
    }).parse(req.body);
    if (!b.name && !b.link && !b.withPhotos) throw bad('Add a link, a name, or a photo of what you\'re after.');
    const id = await withTx(pool, async (conn) => {
      const [js] = await conn.query('SELECT id, instagram_handle AS handle, is_blocked AS blocked FROM joiners WHERE account_id = ? AND account_deleted_at IS NULL ORDER BY id', [req.account.id]);
      const j = (b.handle && js.find((x) => x.handle.toLowerCase() === b.handle.replace(/^@/, '').toLowerCase())) || js[0];
      if (!j) throw bad('Link your Instagram handle first.');
      if (j.blocked) throw new HttpError(403, 'This account can\'t send requests right now.', 'blocked');
      const [[n]] = await conn.query("SELECT COUNT(*) AS n FROM sourcing_requests WHERE joiner_id = ? AND status = 'open'", [j.id]);
      if (n.n >= MAX_OPEN) throw conflict(`You already have ${MAX_OPEN} requests waiting — please wait for some to be answered (or take some back).`, 'too_many');
      const [r] = await conn.query('INSERT INTO sourcing_requests (joiner_id, name, link, note) VALUES (?,?,?,?)', [j.id, b.name || null, b.link || null, b.note || null]);
      return r.insertId;
    });
    res.status(201).json({ ok: true, id });
  }));

  // One photo at a time, as the raw bytes of the file (like every picture upload here). Re-saved as a shrunk WebP, so what's stored is always a real picture with no location data.
  app.put('/api/my/sourcing/:id/photos', requireLogin, limiter, rawBody, wrap(async (req, res) => {
    const id = Number(req.params.id), r = await mine(req, id);
    if (!r) throw notFound('No such request');
    if (r.status !== 'open') throw conflict('That request has already been answered, so photos can\'t be added.', 'bad_state');
    const proc = await processImage(req.body);
    let filename;
    try { filename = await saveFiles(cfg.uploadsDir, proc); } catch { throw new HttpError(500, 'Photos can\'t be saved right now — please tell the GOM.', 'uploads_unwritable'); }
    try {
      await withTx(pool, async (conn) => {
        await conn.query('SELECT id FROM sourcing_requests WHERE id = ? FOR UPDATE', [id]);
        const [[n]] = await conn.query('SELECT COUNT(*) AS n FROM sourcing_request_images WHERE request_id = ?', [id]);
        if (n.n >= MAX_PHOTOS) throw conflict(`Up to ${MAX_PHOTOS} photos on a request.`, 'too_many_photos');
        const [ins] = await conn.query('INSERT INTO images (filename, mime, width, height, bytes) VALUES (?,?,?,?,?)', [filename, 'image/webp', proc.width, proc.height, proc.full.length]);
        await conn.query('INSERT INTO sourcing_request_images (request_id, image_id, sort_order) VALUES (?,?,?)', [id, ins.insertId, n.n]);
      });
    } catch (e) { await removeFiles(cfg.uploadsDir, filename); throw e; }
    res.status(201).json({ ok: true });
  }));

  app.get('/api/my/sourcing', requireLogin, wrap(async (req, res) => {
    const [rows] = await pool.query(`SELECT ${SELECT} FROM sourcing_requests r JOIN joiners j ON j.id = r.joiner_id WHERE j.account_id = ? AND j.account_deleted_at IS NULL AND r.status <> 'withdrawn' ORDER BY r.id DESC LIMIT 200`, [req.account.id]);
    res.json({ requests: shape(rows, await photosFor(rows.map((r) => r.id))).map(({ handle, ...x }) => x) });
  }));

  // take a request back (while it's waiting): its photos are removed too
  app.delete('/api/my/sourcing/:id', requireLogin, wrap(async (req, res) => {
    const id = Number(req.params.id), r = await mine(req, id);
    if (!r || r.status !== 'open') throw notFound('No such waiting request');
    await removeRequest(id, "UPDATE sourcing_requests SET status = 'withdrawn', decided_at = NOW(3) WHERE id = ?");
    res.json({ ok: true });
  }));
  async function removeRequest(id, sql) {
    const files = [];
    await withTx(pool, async (conn) => {
      const [imgs] = await conn.query('SELECT i.id, i.filename FROM sourcing_request_images x JOIN images i ON i.id = x.image_id WHERE x.request_id = ?', [id]);
      await conn.query(sql, [id]);
      if (imgs.length) { await conn.query('DELETE FROM images WHERE id IN (?)', [imgs.map((i) => i.id)]); files.push(...imgs.map((i) => i.filename)); }          // cascades the link rows
    });
    for (const f of files) await removeFiles(cfg.uploadsDir, f);
  }

  // ── the GOM ──
  app.get('/api/admin/sourcing', requireAdmin, wrap(async (req, res) => {
    const decided = req.query.status === 'decided';
    const [rows] = await pool.query(`SELECT ${SELECT}, j.is_blocked AS blocked FROM sourcing_requests r JOIN joiners j ON j.id = r.joiner_id WHERE ${decided ? "r.status IN ('found','cannot')" : "r.status = 'open'"} ORDER BY ${decided ? 'r.decided_at DESC' : 'r.id'}, r.id DESC LIMIT 300`);
    res.json({ requests: shape(rows, await photosFor(rows.map((r) => r.id))).map((r) => ({ ...r, blocked: !!r.blocked })) });
  }));
  app.get('/api/admin/sourcing/count', requireAdmin, wrap(async (req, res) => {
    const [[n]] = await pool.query("SELECT COUNT(*) AS n FROM sourcing_requests WHERE status = 'open'");
    res.json({ open: n.n });
  }));

  const decide = (status) => wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = status === 'found'
      ? z.object({ note: z.string().trim().max(500).optional(), url: url.optional().or(z.literal('')), price: money.nullable().optional() }).parse(req.body || {})
      : z.object({ note: z.string().trim().max(500).optional() }).parse(req.body || {});
    if (status === 'found' && !b.note && !b.url && (b.price === undefined || b.price === null)) throw bad('Add a note, a link or a price so they know what you found.');
    const [r] = await pool.query("UPDATE sourcing_requests SET status = ?, result_note = ?, result_url = ?, result_price = ?, decided_at = NOW(3) WHERE id = ? AND status = 'open'", [status, b.note || null, b.url || null, b.price ?? null, id]);
    if (!r.affectedRows) throw notFound('No such waiting request');
    await audit(pool, req.account.id, `sourcing.${status}`, 'sourcing_request', id);
    app.locals.notifier?.sourcingDecided(id);
    res.json({ ok: true });
  });
  app.post('/api/admin/sourcing/:id/found', requireAdmin, decide('found'));
  app.post('/api/admin/sourcing/:id/cannot', requireAdmin, decide('cannot'));
}
