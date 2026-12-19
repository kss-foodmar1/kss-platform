// Subscription billing, stage 1: KSS issues a payment request for a company,
// and KSS marks a bank transfer paid; paying extends companies.subscription_ends_at.
//
// Safety rules baked in:
//  - no price lives in code; the amount is typed per request
//  - a company with subscription_ends_at = NULL never expires (pilot clients)
//  - settling is idempotent (two clicks can race safely)
const crypto = require('crypto');
const pool = require('../db/pool');

const GRACE_DAYS = () => Number(process.env.BILLING_GRACE_DAYS ?? 14);
const enforcing = () => process.env.BILLING_ENFORCE === '1';

// ---------- dates (all Asia/Bangkok calendar days, as YYYY-MM-DD strings) ----------
function todayBangkok(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok' }).format(now);
}

function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const total = m - 1 + months;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
}

// New end date = max(today, current end) + period. Renewing early never loses
// the days already paid for; renewing late does not back-date.
function nextEnd(currentEnd, periodMonths, today = todayBangkok()) {
  const base = currentEnd && currentEnd > today ? currentEnd : today;
  return addMonths(base, periodMonths);
}

const dateStr = (v) => (v instanceof Date ? todayBangkok(v) : v ? String(v).slice(0, 10) : null);

// ---------- amounts ----------
function bahtToSatang(value) {
  const n = Number(String(value).replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) throw new Error('จำนวนเงินต้องมากกว่า 0');
  const satang = Math.round(n * 100);
  if (satang > 1000000000) throw new Error('จำนวนเงินสูงผิดปกติ');
  return satang;
}

// ---------- payment requests ----------
async function createPayment({ companyId, description, amountBaht, periodMonths = 12, createdBy = null }) {
  const desc = String(description || '').trim();
  if (!desc) throw new Error('ต้องระบุรายละเอียดรายการ');
  const months = Number(periodMonths);
  if (!Number.isInteger(months) || months < 1 || months > 60) throw new Error('ระยะเวลาต้องเป็นจำนวนเดือน 1–60');
  const satang = bahtToSatang(amountBaht);
  const [[c]] = await pool.query(`SELECT id FROM companies WHERE id = ?`, [companyId]);
  if (!c) throw new Error('ไม่พบบริษัท');
  const token = crypto.randomBytes(24).toString('hex');
  const [r] = await pool.query(
    `INSERT INTO payments (company_id, token, description, amount_satang, period_months, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
    [companyId, token, desc.slice(0, 255), satang, months, createdBy]
  );
  return { id: r.insertId, token };
}

// Mark paid + extend the company, once. Returns true only for the call that
// actually flipped pending -> paid.
async function settle(paymentId, { via, note = null }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[p]] = await conn.query(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
    if (!p || p.status !== 'pending') {
      await conn.rollback();
      return false;
    }
    const [[c]] = await conn.query(`SELECT status, suspended_reason, subscription_ends_at FROM companies WHERE id = ? FOR UPDATE`, [p.company_id]);
    const from = dateStr(c.subscription_ends_at);
    const to = nextEnd(from, p.period_months);
    await conn.query(
      `UPDATE payments SET status = 'paid', paid_at = NOW(), paid_via = ?, manual_note = ?, extended_from = ?, extended_to = ? WHERE id = ?`,
      [via, note, from, to, paymentId]
    );
    // Paying turns a trial into a live account and lifts a *billing* suspension.
    // A suspension KSS applied by hand (suspended_reason NULL) is left alone.
    const reactivate = c.status === 'trial' || (c.status === 'suspended' && c.suspended_reason === 'billing');
    await conn.query(
      `UPDATE companies SET subscription_ends_at = ?${reactivate ? `, status = 'active', suspended_reason = NULL` : ''} WHERE id = ?`,
      [to, p.company_id]
    );
    await conn.commit();
    return true;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// Suspend companies whose paid period (plus grace) has ended. Only when
// BILLING_ENFORCE=1, and never a company with no end date, a demo or a trial.
async function enforceExpiry() {
  if (!enforcing()) return { enforced: false, suspended: 0 };
  const [r] = await pool.query(
    `UPDATE companies SET status = 'suspended', suspended_reason = 'billing'
     WHERE status = 'active' AND self_serve = FALSE AND subscription_ends_at IS NOT NULL
       AND DATE_ADD(subscription_ends_at, INTERVAL ? DAY) < ?`,
    [GRACE_DAYS(), todayBangkok()]
  );
  return { enforced: true, suspended: r.affectedRows };
}

async function setSubscriptionEnd(companyId, isoDateOrNull) {
  if (isoDateOrNull !== null && !/^\d{4}-\d{2}-\d{2}$/.test(isoDateOrNull)) throw new Error('วันที่ต้องอยู่ในรูปแบบ YYYY-MM-DD');
  const [r] = await pool.query(`UPDATE companies SET subscription_ends_at = ? WHERE id = ?`, [isoDateOrNull, companyId]);
  if (!r.affectedRows) throw new Error('ไม่พบบริษัท');
}

module.exports = {
  todayBangkok, addMonths, nextEnd, bahtToSatang, dateStr,
  createPayment, settle,
  enforceExpiry, setSubscriptionEnd, GRACE_DAYS, enforcing,
};
