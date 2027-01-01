import { z } from 'zod';
import { wrap } from '../lib/http.js';
import { requireAdmin, audit } from '../auth.js';
import { bad, notFound } from '../errors.js';
import { financeSummary, moneyBetween } from '../lib/finance.js';
import { round2 } from '../lib/money.js';
import { withTx } from '../db.js';
import { lockJoiner, creditBalance, addLedger } from '../lib/ledger.js';
import { normalizeHandle } from '../lib/handles.js';
import { conflict } from '../errors.js';

const money = z.number().min(0).max(1_000_000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimal places');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-03-01');
const dateOrNull = date.nullable();
const KEYS = ['bank_opening', 'bank_opening_date', 'bank_actual', 'bank_actual_date'];

// FINANCE: the dashboard numbers, the bank check, expenses, and the figures that only you know (what a payment cost you in fees, what a parcel cost to post).
export function financeRoutes(app, { pool }) {
  const admin = [requireAdmin];

  const bankSettings = async () => {
    const [rows] = await pool.query('SELECT k, v FROM gom_settings WHERE k IN (?)', [KEYS]); const m = Object.fromEntries(rows.map((r) => [r.k, r.v]));
    const num = (x) => (x === undefined || x === null || x === '' ? null : Number(x));
    return { opening: num(m.bank_opening), openingDate: m.bank_opening_date || null, actual: num(m.bank_actual), actualDate: m.bank_actual_date || null };
  };

  app.get('/api/admin/finance/summary', admin, wrap(async (req, res) => {
    const summary = await financeSummary(pool), bank = await bankSettings();
    let check = null;
    if (bank.opening !== null && bank.openingDate) {
      const m = await moneyBetween(pool, bank.openingDate, null);
      const expected = round2(bank.opening + m.net);
      check = { since: bank.openingDate, ...m, expected, difference: bank.actual === null ? null : round2(bank.actual - expected) };
    }
    res.json({ summary, bank, check });
  }));

  app.put('/api/admin/finance/bank', admin, wrap(async (req, res) => {
    const b = z.object({ opening: money.nullable().optional(), openingDate: dateOrNull.optional(), actual: money.nullable().optional(), actualDate: dateOrNull.optional() }).parse(req.body);
    const pairs = [['bank_opening', b.opening], ['bank_opening_date', b.openingDate], ['bank_actual', b.actual], ['bank_actual_date', b.actualDate]].filter(([, v]) => v !== undefined);
    for (const [k, v] of pairs) await pool.query('INSERT INTO gom_settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [k, v === null ? '' : String(v)]);
    await audit(pool, req.account.id, 'finance.bank', 'settings', 0, b);
    res.json({ ok: true });
  }));

  // fees a payment service took off a payment you received
  app.get('/api/admin/finance/payments', admin, wrap(async (req, res) => {
    const [rows] = await pool.query("SELECT p.id, p.amount, p.fee, p.method, p.reference, p.verified_at AS confirmedAt, j.instagram_handle AS handle FROM payments p JOIN joiners j ON j.id = p.joiner_id WHERE p.status = 'confirmed' ORDER BY p.id DESC LIMIT 60");
    res.json({ payments: rows.map((r) => ({ ...r, amount: Number(r.amount), fee: Number(r.fee) })) });
  }));
  app.put('/api/admin/finance/payments/:id/fee', admin, wrap(async (req, res) => {
    const b = z.object({ fee: money }).parse(req.body);
    const [[p]] = await pool.query('SELECT amount FROM payments WHERE id = ?', [Number(req.params.id)]); if (!p) throw notFound('No such payment');
    if (b.fee > Number(p.amount)) throw bad('The fee can\'t be more than the payment itself.');
    await pool.query('UPDATE payments SET fee = ? WHERE id = ?', [b.fee, Number(req.params.id)]);
    res.json({ ok: true });
  }));

  // fees you were charged when paying a proxy (counted once the payment is marked paid)
  app.get('/api/admin/finance/proxy-payments', admin, wrap(async (req, res) => {
    const [rows] = await pool.query('SELECT pp.id, pp.summary, pp.amount, pp.fee, pp.is_paid AS paid, pp.paid_at AS paidAt, pp.created_at AS logged, p.name AS proxy FROM proxy_payments pp JOIN proxies p ON p.id = pp.proxy_id ORDER BY pp.id DESC LIMIT 60');
    res.json({ payments: rows.map((r) => ({ ...r, paid: !!r.paid, amount: r.amount === null ? null : Number(r.amount), fee: Number(r.fee) })) });
  }));
  app.put('/api/admin/finance/proxy-payments/:id/fee', admin, wrap(async (req, res) => {
    const b = z.object({ fee: money }).parse(req.body);
    const [[p]] = await pool.query('SELECT amount FROM proxy_payments WHERE id = ?', [Number(req.params.id)]); if (!p) throw notFound('No such proxy payment');
    await pool.query('UPDATE proxy_payments SET fee = ? WHERE id = ?', [b.fee, Number(req.params.id)]);
    res.json({ ok: true });
  }));

  // what a parcel cost to post, against what the joiner was charged for postage
  app.get('/api/admin/finance/parcels', admin, wrap(async (req, res) => {
    const [rows] = await pool.query("SELECT p.id, p.method, p.status, p.shipped_date AS shippedDate, p.doms_total AS charged, p.postage_cost AS cost, p.package_weight_g AS weightG, j.instagram_handle AS handle FROM parcels p JOIN joiners j ON j.id = p.joiner_id WHERE p.status IN ('shipped','received') ORDER BY p.id DESC LIMIT 60");
    res.json({ parcels: rows.map((r) => ({ ...r, charged: r.charged === null ? null : Number(r.charged), cost: r.cost === null ? null : Number(r.cost) })) });
  }));
  app.put('/api/admin/finance/parcels/:id/postage', admin, wrap(async (req, res) => {
    const b = z.object({ cost: money.nullable() }).parse(req.body);
    const [r] = await pool.query("UPDATE parcels SET postage_cost = ? WHERE id = ? AND status IN ('shipped','received')", [b.cost, Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such shipped parcel');
    res.json({ ok: true });
  }));

  // REFUNDS: credit you paid back to someone. Recording it takes the credit off their balance and counts as money out.
  app.get('/api/admin/finance/refunds', admin, wrap(async (req, res) => {
    const [rows] = await pool.query('SELECT r.id, r.amount, r.refunded_on AS refundedOn, r.method, r.note, j.instagram_handle AS handle FROM refunds r JOIN joiners j ON j.id = r.joiner_id ORDER BY r.refunded_on DESC, r.id DESC LIMIT 200');
    res.json({ refunds: rows.map((r) => ({ ...r, amount: Number(r.amount), refundedOn: typeof r.refundedOn === 'string' ? r.refundedOn : r.refundedOn.toISOString().slice(0, 10) })) });
  }));
  app.post('/api/admin/finance/refunds', admin, wrap(async (req, res) => {
    const b = z.object({ handle: z.string().trim().min(1, 'Whose credit did you pay back?').max(40), amount: money.refine((v) => v > 0, 'Enter the amount.'), refundedOn: date, method: z.string().trim().max(40).optional(), note: z.string().trim().max(255).optional() }).parse(req.body);
    const id = await withTx(pool, async (conn) => {
      const [[j]] = await conn.query('SELECT id FROM joiners WHERE instagram_handle = ?', [normalizeHandle(b.handle)]); if (!j) throw notFound('No such handle');
      await lockJoiner(conn, j.id);
      const balance = await creditBalance(conn, j.id);
      if (b.amount > balance + 0.004) throw conflict(`They only have £${balance.toFixed(2)} of unspent credit — credit already used on their orders can't be paid back.`, 'credit_already_spent');
      const [r] = await conn.query('INSERT INTO refunds (joiner_id, amount, refunded_on, method, note) VALUES (?,?,?,?,?)', [j.id, b.amount, b.refundedOn, b.method || null, b.note || null]);
      await addLedger(conn, { joinerId: j.id, kind: 'removed', amount: b.amount, effect: -b.amount, reason: `Paid back to you${b.method ? ` by ${b.method}` : ''}${b.note ? ` — ${b.note}` : ''}`, source: 'Refund paid back' });
      await audit(conn, req.account.id, 'refund.add', 'joiner', j.id, { amount: b.amount });
      return r.insertId;
    });
    res.status(201).json({ id });
  }));
  // recorded by mistake: put the credit back on their balance
  app.delete('/api/admin/finance/refunds/:id', admin, wrap(async (req, res) => {
    await withTx(pool, async (conn) => {
      const [[r]] = await conn.query('SELECT id, joiner_id, amount FROM refunds WHERE id = ? FOR UPDATE', [Number(req.params.id)]); if (!r) throw notFound('No such refund');
      await lockJoiner(conn, r.joiner_id);
      await addLedger(conn, { joinerId: r.joiner_id, kind: 'credit', amount: Number(r.amount), effect: Number(r.amount), reason: 'A refund was recorded by mistake and has been undone', source: 'Refund undone' });
      await conn.query('DELETE FROM refunds WHERE id = ?', [r.id]);
      await audit(conn, req.account.id, 'refund.undo', 'joiner', r.joiner_id, { amount: Number(r.amount) });
    });
    res.json({ ok: true });
  }));

  // expenses
  const expense = z.object({ spentOn: date, category: z.enum(['packaging', 'postage', 'supplies', 'fees', 'other']), description: z.string().trim().min(1, 'Say what it was for.').max(160), amount: money.refine((v) => v > 0, 'Enter the amount.'), reference: z.string().trim().max(160).optional() });
  app.get('/api/admin/finance/expenses', admin, wrap(async (req, res) => {
    const [rows] = await pool.query('SELECT id, spent_on AS spentOn, category, description, amount, reference FROM expenses ORDER BY spent_on DESC, id DESC LIMIT 200');
    res.json({ expenses: rows.map((r) => ({ ...r, amount: Number(r.amount), spentOn: typeof r.spentOn === 'string' ? r.spentOn : r.spentOn.toISOString().slice(0, 10) })) });
  }));
  app.post('/api/admin/finance/expenses', admin, wrap(async (req, res) => {
    const b = expense.parse(req.body);
    const [r] = await pool.query('INSERT INTO expenses (spent_on, category, description, amount, reference) VALUES (?,?,?,?,?)', [b.spentOn, b.category, b.description, b.amount, b.reference || null]);
    await audit(pool, req.account.id, 'expense.add', 'expense', r.insertId, { amount: b.amount });
    res.status(201).json({ id: r.insertId });
  }));
  app.put('/api/admin/finance/expenses/:id', admin, wrap(async (req, res) => {
    const b = expense.parse(req.body);
    const [r] = await pool.query('UPDATE expenses SET spent_on = ?, category = ?, description = ?, amount = ?, reference = ? WHERE id = ?', [b.spentOn, b.category, b.description, b.amount, b.reference || null, Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such expense');
    res.json({ ok: true });
  }));
  app.delete('/api/admin/finance/expenses/:id', admin, wrap(async (req, res) => {
    const [r] = await pool.query('DELETE FROM expenses WHERE id = ?', [Number(req.params.id)]);
    if (!r.affectedRows) throw notFound('No such expense');
    await audit(pool, req.account.id, 'expense.delete', 'expense', Number(req.params.id));
    res.json({ ok: true });
  }));

  // ── DOWNLOADS (CSV, opens in Excel / Sheets): payments received, paid to proxies, claims with markup, credit and tips, expenses, parcel postage, and a one-page summary — between two dates (e.g. a tax year, 6 April to 5 April)
  const csvCell = (v) => {
    if (v === null || v === undefined) return '';
    let x = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`;                                           // a cell that starts like a formula is kept as text
    return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
  };
  const toCsv = (head, rows) => `\uFEFF${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const day = (d) => (d ? (typeof d === 'string' ? d.slice(0, 10) : new Date(d).toISOString().slice(0, 10)) : '');
  const range = z.object({ from: date.optional(), to: date.optional() });
  const EXPORTS = {
    'payments-received': async (f, t) => {
      const [r] = await pool.query(`SELECT p.id, p.verified_at AS at, j.instagram_handle AS handle, p.method, p.reference, p.amount, p.fee, p.overpay_amount AS overpay, p.overpay_choice AS choice, go.title AS orderTitle
          FROM payments p JOIN joiners j ON j.id = p.joiner_id LEFT JOIN group_orders go ON go.id = p.order_id WHERE p.status = 'confirmed' AND DATE(p.verified_at) BETWEEN ? AND ? ORDER BY p.verified_at, p.id`, [f, t]);
      return toCsv(['Payment ID', 'Date confirmed', 'Handle', 'Method', 'Reference', 'Amount (GBP)', 'Fee taken (GBP)', 'Net received (GBP)', 'Order', 'Said extra (GBP)', 'Extra treated as'], r.map((x) => [x.id, day(x.at), x.handle, x.method, x.reference, Number(x.amount).toFixed(2), Number(x.fee).toFixed(2), (Number(x.amount) - Number(x.fee)).toFixed(2), x.orderTitle || 'all outstanding', x.overpay === null ? '' : Number(x.overpay).toFixed(2), x.choice || '']));
    },
    'proxy-payments': async (f, t) => {
      const [r] = await pool.query(`SELECT pp.id, pp.created_at AS logged, pp.paid_at AS paidAt, pp.is_paid AS paid, p.name AS proxy, pp.summary, pp.amount, pp.fee FROM proxy_payments pp JOIN proxies p ON p.id = pp.proxy_id WHERE DATE(COALESCE(pp.paid_at, pp.created_at)) BETWEEN ? AND ? ORDER BY COALESCE(pp.paid_at, pp.created_at), pp.id`, [f, t]);
      return toCsv(['Payment ID', 'Date logged', 'Date paid', 'Paid?', 'Proxy', 'Summary', 'Amount (GBP)', 'Fee (GBP)'], r.map((x) => [x.id, day(x.logged), day(x.paidAt), x.paid ? 'yes' : 'no', x.proxy, x.summary, x.amount === null ? '' : Number(x.amount).toFixed(2), Number(x.fee).toFixed(2)]));
    },
    'sales-and-markup': async (f, t) => {
      const [r] = await pool.query(`SELECT c.id, c.created_at AS at, j.instagram_handle AS handle, go.title AS orderTitle, c.label, c.status, cc.cost, cc.paid, cc.markup_pct AS pct
          FROM claims c JOIN claim_costs cc ON cc.claim_id = c.id AND cc.category = 'initials' JOIN joiners j ON j.id = c.joiner_id LEFT JOIN group_orders go ON go.id = c.order_id
         WHERE c.status <> 'cancelled' AND DATE(c.created_at) BETWEEN ? AND ? ORDER BY c.created_at, c.id`, [f, t]);
      return toCsv(['Claim ID', 'Date claimed', 'Handle', 'Order', 'Item', 'Status', 'Charged for the item (GBP)', 'Cost price (GBP)', 'Markup (GBP)', 'Markup %', 'Paid so far (GBP)'], r.map((x) => {
        const charged = Number(x.cost), pct = x.pct === null ? 0 : Number(x.pct), basis = pct ? Math.round(Math.round(charged * 100) * 100 / (100 + pct)) / 100 : charged;
        return [x.id, day(x.at), x.handle, x.orderTitle || 'Shop', x.label, x.status, charged.toFixed(2), basis.toFixed(2), (charged - basis).toFixed(2), pct || '', Number(x.paid).toFixed(2)];
      }));
    },
    'credit-and-tips': async (f, t) => {
      const [r] = await pool.query(`SELECT l.id, l.created_at AS at, j.instagram_handle AS handle, l.kind, l.amount, l.balance_effect AS effect, l.reason, l.source FROM credit_ledger l JOIN joiners j ON j.id = l.joiner_id WHERE DATE(l.created_at) BETWEEN ? AND ? ORDER BY l.created_at, l.id`, [f, t]);
      return toCsv(['Entry ID', 'Date', 'Handle', 'Kind', 'Amount (GBP)', 'Change to their credit (GBP)', 'Reason', 'Source'], r.map((x) => [x.id, day(x.at), x.handle, x.kind, Number(x.amount).toFixed(2), Number(x.effect).toFixed(2), x.reason, x.source]));
    },
    refunds: async (f, t) => {
      const [r] = await pool.query('SELECT r.id, r.refunded_on AS at, j.instagram_handle AS handle, r.amount, r.method, r.note FROM refunds r JOIN joiners j ON j.id = r.joiner_id WHERE r.refunded_on BETWEEN ? AND ? ORDER BY r.refunded_on, r.id', [f, t]);
      return toCsv(['ID', 'Date', 'Handle', 'Amount paid back (GBP)', 'Method', 'Note'], r.map((x) => [x.id, day(x.at), x.handle, Number(x.amount).toFixed(2), x.method, x.note]));
    },
    expenses: async (f, t) => {
      const [r] = await pool.query('SELECT id, spent_on AS at, category, description, amount, reference FROM expenses WHERE spent_on BETWEEN ? AND ? ORDER BY spent_on, id', [f, t]);
      return toCsv(['ID', 'Date', 'Type', 'What for', 'Amount (GBP)', 'Receipt / reference'], r.map((x) => [x.id, day(x.at), x.category, x.description, Number(x.amount).toFixed(2), x.reference]));
    },
    postage: async (f, t) => {
      const [r] = await pool.query("SELECT p.id, p.shipped_date AS at, p.method, p.doms_total AS charged, p.postage_cost AS cost, j.instagram_handle AS handle FROM parcels p JOIN joiners j ON j.id = p.joiner_id WHERE p.status IN ('shipped','received') AND p.shipped_date BETWEEN ? AND ? ORDER BY p.shipped_date, p.id", [f, t]);
      return toCsv(['Parcel', 'Date shipped', 'Handle', 'Method', 'Postage charged (GBP)', 'Postage cost to you (GBP)', 'Difference (GBP)'], r.map((x) => [x.id, day(x.at), x.handle, x.method, x.charged === null ? '' : Number(x.charged).toFixed(2), x.cost === null ? '' : Number(x.cost).toFixed(2), x.charged !== null && x.cost !== null ? (Number(x.charged) - Number(x.cost)).toFixed(2) : '']));
    },
    summary: async (f, t) => {
      const m = await moneyBetween(pool, f, t);
      const [[tips]] = await pool.query("SELECT COALESCE(SUM(amount), 0) AS n FROM credit_ledger WHERE kind = 'tip' AND DATE(created_at) BETWEEN ? AND ?", [f, t]);
      const [[mk]] = await pool.query(`SELECT COALESCE(SUM(cc.cost - ROUND(cc.cost / (1 + cc.markup_pct / 100), 2)), 0) AS n FROM claim_costs cc JOIN claims c ON c.id = cc.claim_id WHERE cc.category = 'initials' AND cc.markup_pct IS NOT NULL AND c.status <> 'cancelled' AND DATE(c.created_at) BETWEEN ? AND ?`, [f, t]);
      const [[pg]] = await pool.query("SELECT COALESCE(SUM(doms_total), 0) AS n FROM parcels WHERE status IN ('shipped','received') AND shipped_date BETWEEN ? AND ?", [f, t]);
      const rows = [['Period', `${f} to ${t}`], ['Payments received', m.received], ['Fees taken by payment services', m.paymentFees], ['Paid to proxies (paid payments with an amount)', m.proxyPaid], ['Fees charged on paying proxies', m.proxyFees], ['Proxy payments marked paid with no amount', m.proxyPaidMissingAmount], ['Expenses', m.expenses], ['Parcel postage costs', m.postage], ['Credit paid back to joiners (refunds)', m.refunds],
        ['Postage charged to joiners (shipped parcels)', Number(pg.n)], ['Extras treated as tips', Number(tips.n)], ['Markup added to claims made in the period', Number(mk.n)], ['Cash in minus cash out', m.net]];
      return toCsv(['Item', 'Value (GBP unless a count)'], rows.map(([k, v]) => [k, typeof v === 'number' ? v.toFixed(2) : v]));
    },
  };
  app.get('/api/admin/finance/export/:kind', admin, wrap(async (req, res) => {
    const make = EXPORTS[String(req.params.kind).replace(/\.csv$/, '')]; if (!make) throw notFound('No such download');
    const q = range.parse(req.query); const f = q.from || '1970-01-01', t = q.to || '2999-12-31';
    if (f > t) throw bad('The "from" date is after the "to" date.');
    const body = await make(f, t);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${String(req.params.kind).replace(/\.csv$/, '')}-${q.from || 'start'}-to-${q.to || 'now'}.csv"`, 'Cache-Control': 'no-store' }).send(body);
  }));

  // a reminder to check your balance: due once you've set up the bank check and haven't checked for a month
  app.get('/api/admin/finance/count', admin, wrap(async (req, res) => {
    const b = await bankSettings(); if (b.opening === null || !b.openingDate) return res.json({ due: 0 });
    const last = b.actualDate || b.openingDate, days = Math.floor((Date.now() - new Date(last).getTime()) / 86_400_000);
    res.json({ due: days > 31 ? 1 : 0, days });
  }));
}
