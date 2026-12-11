// KSS Dashboard 2.0 reports. Every report reads only the central store
// (lib/v2/store.js), never a source system.
const pool = require('../../db/pool');

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (n) => Math.round(n * 100) / 100;
const pct = (a, b) => (b > 0 ? r2((a / b) * 100) : null);
const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
// Monday of the week, ISO.
function weekOf(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  const back = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -back);
}
const periodOf = (iso, grain) => (grain === 'week' ? weekOf(iso) : grain === 'month' ? iso.slice(0, 7) + '-01' : iso);

// The date a purchase counts on: when the goods arrived, else when they were
// due, else when ordered. Orders not yet approved, or cancelled, are not spend.
const SPEND_DATE = `COALESCE(received_date, due_date, order_date)`;
const SPEND_WHERE = `status NOT IN ('PENDING','CANCELLED','REJECTED','NOT_APPROVED')`;

function range(q = {}) {
  const today = bkkToday();
  let to = isIso(q.to) ? q.to : addDays(today, -1);
  let from = isIso(q.from) ? q.from : addDays(to, -27);
  if (from > to) [from, to] = [to, from];
  if (Date.parse(to) - Date.parse(from) > 400 * 86400000) from = addDays(to, -400);
  const grain = ['day', 'week', 'month'].includes(q.grain) ? q.grain : 'day';
  return { from, to, grain };
}

function median(xs) {
  const a = xs.filter((x) => x != null).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Purchases vs sales: each outlet's purchases (outside suppliers + what the
// central kitchen sent it) as a % of its POS sales, per day or week.
async function purchasesVsSales(companyId, q = {}) {
  const { from, to, grain } = range(q);
  const [outlets] = await pool.query(`SELECT id, name, kind FROM v2_outlets WHERE company_id = ? AND active = 1`, [companyId]);
  const [sales] = await pool.query(
    `SELECT outlet_id, sale_date AS d, SUM(net_sales) AS v FROM v2_sales_daily
     WHERE company_id = ? AND outlet_id IS NOT NULL AND sale_date BETWEEN ? AND ? GROUP BY outlet_id, sale_date`, [companyId, from, to]);
  const [buys] = await pool.query(
    `SELECT outlet_id, channel, ${SPEND_DATE} AS d, SUM(amount) AS v FROM v2_purchase_lines
     WHERE company_id = ? AND outlet_id IS NOT NULL AND ${SPEND_WHERE} AND ${SPEND_DATE} BETWEEN ? AND ?
     GROUP BY outlet_id, channel, d`, [companyId, from, to]);
  const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));

  const byOutlet = new Map();
  const get = (id) => {
    if (!byOutlet.has(id)) byOutlet.set(id, { sales: 0, supplier: 0, ck: 0, periods: new Map() });
    return byOutlet.get(id);
  };
  const per = (o, p) => {
    if (!o.periods.has(p)) o.periods.set(p, { sales: 0, supplier: 0, ck: 0 });
    return o.periods.get(p);
  };
  sales.forEach((r) => { const o = get(r.outlet_id); const v = num(r.v); o.sales += v; per(o, periodOf(iso(r.d), grain)).sales += v; });
  buys.forEach((r) => {
    const o = get(r.outlet_id);
    const v = num(r.v);
    const k = r.channel === 'ck' ? 'ck' : 'supplier';
    o[k] += v;
    per(o, periodOf(iso(r.d), grain))[k] += v;
  });

  const periods = [];
  const daysIn = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const p = periodOf(d, grain);
    if (periods[periods.length - 1] !== p) periods.push(p);
    daysIn.set(p, (daysIn.get(p) || 0) + 1);
  }
  const fullDays = (p) => (grain === 'week' ? 7 : grain === 'month' ? new Date(Date.UTC(+p.slice(0, 4), +p.slice(5, 7), 0)).getUTCDate() : 1);
  const partial = (p) => daysIn.get(p) < fullDays(p);

  const rows = outlets
    .filter((o) => o.kind !== 'ck')
    .map((o) => {
      const x = byOutlet.get(o.id) || { sales: 0, supplier: 0, ck: 0, periods: new Map() };
      const purchases = x.supplier + x.ck;
      return {
        id: o.id, name: o.name,
        sales: r2(x.sales), supplier: r2(x.supplier), ck: r2(x.ck), purchases: r2(purchases), pct: pct(purchases, x.sales),
        series: periods.map((p) => { const y = x.periods.get(p) || { sales: 0, supplier: 0, ck: 0 }; const b = y.supplier + y.ck; return { period: p, sales: r2(y.sales), purchases: r2(b), pct: pct(b, y.sales) }; }),
      };
    })
    .filter((r) => r.sales > 0 || r.purchases > 0);

  const mid = median(rows.filter((r) => r.sales > 0).map((r) => r.pct));
  rows.forEach((r) => {
    r.vs_median = r.pct != null && mid != null ? r2(r.pct - mid) : null;
    r.flag = r.sales <= 0 ? 'no_sales' : r.vs_median != null && r.vs_median >= 5 ? 'high' : r.vs_median != null && r.vs_median <= -5 ? 'low' : 'ok';
  });
  rows.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));

  const tot = rows.reduce((t, r) => ({ sales: t.sales + r.sales, supplier: t.supplier + r.supplier, ck: t.ck + r.ck }), { sales: 0, supplier: 0, ck: 0 });
  const series = periods.map((p, i) => {
    const s = rows.reduce((t, r) => t + r.series[i].sales, 0);
    const b = rows.reduce((t, r) => t + r.series[i].purchases, 0);
    return { period: p, sales: r2(s), purchases: r2(b), pct: pct(b, s), partial: partial(p) };
  });
  return {
    from, to, grain,
    total: { sales: r2(tot.sales), supplier: r2(tot.supplier), ck: r2(tot.ck), purchases: r2(tot.supplier + tot.ck), pct: pct(tot.supplier + tot.ck, tot.sales) },
    median_pct: mid != null ? r2(mid) : null,
    outlets: rows,
    series,
    notes: [
      'ซื้อ = ซื้อจากซัพพลายเออร์ + ของที่ครัวกลางส่งให้สาขา นับตามวันที่รับของ (ถ้ายังไม่รับ ใช้วันนัดส่ง)',
      'ไม่นับ PO ที่ยังไม่อนุมัติหรือถูกยกเลิก',
    ],
  };
}

// The ready-made home page: a few numbers that matter, the trend, who is off.
async function home(companyId) {
  const today = bkkToday();
  const to = addDays(today, -1);
  const cur = await purchasesVsSales(companyId, { from: addDays(to, -6), to, grain: 'day' });
  const prev = await purchasesVsSales(companyId, { from: addDays(to, -13), to: addDays(to, -7), grain: 'day' });
  const trend = await purchasesVsSales(companyId, { from: addDays(to, -29), to, grain: 'day' });
  const [[open]] = await pool.query(`SELECT COUNT(*) AS n, SUM(escalated_at IS NOT NULL) AS esc FROM v2_chase_items WHERE company_id = ? AND status = 'open'`, [companyId]);
  const [byJob] = await pool.query(`SELECT job, COUNT(*) AS n FROM v2_chase_items WHERE company_id = ? AND status = 'open' GROUP BY job`, [companyId]);
  const change = (a, b) => (a != null && b != null && b !== 0 ? r2(((a - b) / Math.abs(b)) * 100) : null);
  return {
    as_of: to,
    tiles: [
      { key: 'sales', label: 'ยอดขาย 7 วัน', value: cur.total.sales, unit: 'baht', change: change(cur.total.sales, prev.total.sales) },
      { key: 'purchases', label: 'ซื้อของ 7 วัน', value: cur.total.purchases, unit: 'baht', change: change(cur.total.purchases, prev.total.purchases) },
      { key: 'pct', label: 'ซื้อ ÷ ขาย', value: cur.total.pct, unit: 'pct', change: cur.total.pct != null && prev.total.pct != null ? r2(cur.total.pct - prev.total.pct) : null, change_unit: 'pts', lower_is_better: true },
      { key: 'chase', label: 'เรื่องที่บอทกำลังตาม', value: num(open.n), unit: 'count', sub: num(open.esc) ? `ส่งถึงหัวหน้าแล้ว ${num(open.esc)} เรื่อง` : '' },
    ],
    trend: trend.series,
    outlets: cur.outlets.map(({ series, ...o }) => o),
    median_pct: cur.median_pct,
    chase_by_job: Object.fromEntries(byJob.map((r) => [r.job, num(r.n)])),
  };
}

// The report list: phase 1 has one cross report, more get added here.
const REPORTS = [
  { key: 'purchases-vs-sales', title: 'ซื้อเทียบขาย', about: 'แต่ละสาขาซื้อของไปกี่ % ของยอดขาย POS รายวันหรือรายสัปดาห์ เทียบกับค่ากลางของทุกสาขา', needs: ['FMH', 'POS'] },
];

module.exports = { REPORTS, purchasesVsSales, home, _internals: { range, weekOf, periodOf, median } };
