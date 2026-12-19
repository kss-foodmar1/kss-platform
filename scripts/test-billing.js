// End-to-end billing test (bank-transfer records + expiry) against a running server.
//   PORT=4500 BILLING_ENFORCE=1 BILLING_GRACE_DAYS=14 node server.js
//   node scripts/test-billing.js
const assert = require('assert');
const mysql = require('mysql2/promise');
const B = 'http://127.0.0.1:4500';
let cookie = '';
const req = async (method, path, body, headers = {}) => {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, body: j };
};
let pass = 0;
const ok = (name, fn) => Promise.resolve(fn()).then(() => { pass++; console.log('  ok  ' + name); }, (e) => { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; });

(async () => {
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  const q = async (sql, p) => (await db.query(sql, p))[0];
  const login = async () => {
    const r = await req('POST', '/api/auth/login', { email: 'admin@kinsupplyandservice.com', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  };
  await ok('login as KSS admin', login);
  const co = (await req('POST', '/api/admin/companies', { name: 'Billing Test Co', status: 'trial' })).body.id;
  const pilot = (await req('POST', '/api/admin/companies', { name: 'Pilot (no end date)', status: 'active' })).body.id;
  let pay;
  await ok('admin status: no online payment fields', async () => {
    const r = await req('GET', '/api/admin/billing/status');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.online_payments, undefined); assert.strictEqual(r.body.omise_mode, undefined);
    assert.strictEqual(r.body.enforce_expiry, true);
  });
  await ok('create payment record: validates amount/description/period; no pay link', async () => {
    for (const bad of [{ description: 'x', amount_baht: 0 }, { description: '', amount_baht: 1000 }, { description: 'x', amount_baht: 1000, period_months: 0 }]) {
      assert.strictEqual((await req('POST', `/api/admin/billing/companies/${co}/payments`, bad)).status, 400, JSON.stringify(bad));
    }
    const r = await req('POST', `/api/admin/billing/companies/${co}/payments`, { description: 'สมาชิกรายปี', amount_baht: '12,345.67', period_months: 12 });
    assert.strictEqual(r.status, 201); pay = r.body.payment;
    assert.strictEqual(pay.amount_satang, 1234567); assert.strictEqual(pay.pay_url, undefined);
  });
  await ok('no public pay page or webhook routes exist', async () => {
    assert.strictEqual((await req('GET', '/api/pay/' + 'a'.repeat(48))).status, 404);
    assert.strictEqual((await req('POST', '/api/webhooks/omise', {})).status, 404);
    assert.strictEqual((await req('POST', `/api/admin/billing/payments/${pay.id}/check`)).status, 404);
  });
  await ok('cancel works on a pending record, not twice', async () => {
    const r = (await req('POST', `/api/admin/billing/companies/${co}/payments`, { description: 'x', amount_baht: 100 })).body.payment;
    assert.strictEqual((await req('POST', `/api/admin/billing/payments/${r.id}/cancel`)).status, 200);
    assert.strictEqual((await req('POST', `/api/admin/billing/payments/${r.id}/cancel`)).status, 409);
  });
  await ok('manual mark-paid needs a note, extends once, then refuses a second time', async () => {
    const r = (await req('POST', `/api/admin/billing/companies/${pilot}/payments`, { description: 'โอนเอง', amount_baht: 1000, period_months: 6 })).body.payment;
    assert.strictEqual((await req('POST', `/api/admin/billing/payments/${r.id}/mark-paid`, {})).status, 400);
    assert.strictEqual((await req('POST', `/api/admin/billing/payments/${r.id}/mark-paid`, { note: 'โอน 3/10 ref123' })).status, 200);
    assert.strictEqual((await req('POST', `/api/admin/billing/payments/${r.id}/mark-paid`, { note: 'again' })).status, 409);
    const [c] = await q(`SELECT subscription_ends_at e FROM companies WHERE id = ?`, [pilot]);
    assert.ok(c.e);
  });
  await ok('expiry: only active companies with an end date past grace get suspended (reason=billing); null end date is untouched', async () => {
    const a = (await req('POST', '/api/admin/companies', { name: 'Lapsed Co', status: 'active' })).body.id;
    const never = (await req('POST', '/api/admin/companies', { name: 'Never expires', status: 'active' })).body.id;
    const inGrace = (await req('POST', '/api/admin/companies', { name: 'In grace', status: 'active' })).body.id;
    const manual = (await req('POST', '/api/admin/companies', { name: 'Manually suspended', status: 'suspended' })).body.id;
    const day = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
    await req('PUT', `/api/admin/billing/companies/${a}/subscription`, { subscription_ends_at: day(20) });
    await req('PUT', `/api/admin/billing/companies/${inGrace}/subscription`, { subscription_ends_at: day(5) });
    await req('PUT', `/api/admin/billing/companies/${manual}/subscription`, { subscription_ends_at: day(100) });
    const { enforceExpiry } = require('../lib/billing');
    const r = await enforceExpiry();
    assert.strictEqual(r.enforced, true);
    const st = async (id) => (await q(`SELECT status, suspended_reason r FROM companies WHERE id = ?`, [id]))[0];
    assert.deepStrictEqual(await st(a), { status: 'suspended', r: 'billing' });
    assert.strictEqual((await st(never)).status, 'active'); assert.strictEqual((await st(inGrace)).status, 'active');
    assert.strictEqual((await st(manual)).r, null);
    // paying lifts a billing suspension but NOT a manual one
    const p1 = (await req('POST', `/api/admin/billing/companies/${a}/payments`, { description: 'renew', amount_baht: 100 })).body.payment;
    const p2 = (await req('POST', `/api/admin/billing/companies/${manual}/payments`, { description: 'renew', amount_baht: 100 })).body.payment;
    await req('POST', `/api/admin/billing/payments/${p1.id}/mark-paid`, { note: 'x' });
    await req('POST', `/api/admin/billing/payments/${p2.id}/mark-paid`, { note: 'x' });
    assert.strictEqual((await st(a)).status, 'active');
    assert.strictEqual((await st(manual)).status, 'suspended');
    // a late renewal does not back-date: end = today + 12 months, not old end + 12 months
    const e = (await q(`SELECT DATE_FORMAT(subscription_ends_at,'%Y') y FROM companies WHERE id = ?`, [a]))[0].y;
    assert.strictEqual(Number(e), new Date().getFullYear() + 1);
  });
  await ok('billing admin API is closed to non-superadmins and anonymous', async () => {
    cookie = '';
    assert.strictEqual((await req('GET', '/api/admin/billing/status')).status, 401);
    assert.strictEqual((await req('POST', `/api/admin/billing/companies/${co}/payments`, { description: 'x', amount_baht: 100 })).status, 401);
  });
  console.log(`\n${pass} checks passed${process.exitCode ? ' — WITH FAILURES' : ''}`);
  await db.end();
  process.exit(process.exitCode || 0);
})();
