// Billing routes.
//   adminRouter    /api/admin/billing   KSS staff: record a payment request, cancel it, mark it paid (bank transfer)
const express = require('express');
const pool = require('../db/pool');
const { requireAuth, requireSuperadmin } = require('../middleware/auth');
const { wrap } = require('../lib/access');
const billing = require('../lib/billing');

const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const adminRow = (p) => ({
  id: p.id, description: p.description, amount_satang: p.amount_satang, period_months: p.period_months,
  status: p.status, paid_at: p.paid_at, paid_via: p.paid_via, manual_note: p.manual_note,
  extended_from: billing.dateStr(p.extended_from), extended_to: billing.dateStr(p.extended_to),
  created_at: p.created_at,
});

// ---------- admin ----------
const adminRouter = express.Router();
adminRouter.use(requireAuth, requireSuperadmin);

adminRouter.get('/status', (req, res) => {
  res.json({
    enforce_expiry: billing.enforcing(),
    grace_days: billing.GRACE_DAYS(),
  });
});

adminRouter.get('/companies/:id', wrap(async (req, res) => {
  const [[c]] = await pool.query(`SELECT id, name, status, suspended_reason, subscription_ends_at FROM companies WHERE id = ?`, [req.params.id]);
  if (!c) return bad(res, 'Company not found', 404);
  const [rows] = await pool.query(`SELECT * FROM payments WHERE company_id = ? ORDER BY id DESC`, [c.id]);
  res.json({
    subscription_ends_at: billing.dateStr(c.subscription_ends_at),
    status: c.status, suspended_reason: c.suspended_reason,
    payments: rows.map((p) => adminRow(p)),
  });
}));

adminRouter.post('/companies/:id/payments', wrap(async (req, res) => {
  const { description, amount_baht, period_months } = req.body || {};
  try {
    const { id } = await billing.createPayment({
      companyId: Number(req.params.id), description, amountBaht: amount_baht,
      periodMonths: period_months === undefined || period_months === '' ? 12 : Number(period_months),
      createdBy: req.user.id,
    });
    const [[p]] = await pool.query(`SELECT * FROM payments WHERE id = ?`, [id]);
    res.status(201).json({ payment: adminRow(p) });
  } catch (err) {
    bad(res, err.message);
  }
}));

adminRouter.post('/payments/:id/cancel', wrap(async (req, res) => {
  const [r] = await pool.query(`UPDATE payments SET status = 'cancelled' WHERE id = ? AND status = 'pending'`, [req.params.id]);
  if (!r.affectedRows) return bad(res, 'ยกเลิกได้เฉพาะรายการที่ยังรอชำระ', 409);
  res.json({ ok: true });
}));

adminRouter.post('/payments/:id/mark-paid', wrap(async (req, res) => {
  const note = String((req.body || {}).note || '').trim().slice(0, 255);
  if (!note) return bad(res, 'ระบุหมายเหตุ เช่น โอนเข้าบัญชีวันที่/เลขอ้างอิง');
  const done = await billing.settle(Number(req.params.id), { via: 'manual', note });
  if (!done) return bad(res, 'รายการนี้ไม่ได้อยู่ในสถานะรอชำระ', 409);
  res.json({ ok: true });
}));

adminRouter.put('/companies/:id/subscription', wrap(async (req, res) => {
  const v = (req.body || {}).subscription_ends_at;
  try {
    await billing.setSubscriptionEnd(Number(req.params.id), v ? String(v) : null);
    res.json({ ok: true });
  } catch (err) {
    bad(res, err.message);
  }
}));

module.exports = { adminRouter };
