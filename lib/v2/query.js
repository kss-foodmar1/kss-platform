// The 2.0 report builder's engine. A report is a small spec, never SQL:
//   { source, measure, group, breakdown, chart, range, from, to, outlets, limit, compare }
// Every field is checked against the lists below, so a saved report can only ask
// for what the store already exposes. Purchases use the same definition as the
// rest of 2.0 (lib/v2/metrics.js).
const pool = require('../../db/pool');
const { SPEND_DATE, SPEND_VALUE, SPEND_WHERE, NOTES } = require('./metrics');
const { JOB_LABEL } = require('./chase');

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (n) => Math.round(n * 100) / 100;
const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));
function weekOf(d) { const back = (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7; return addDays(d, -back); }
const monthStart = (d) => d.slice(0, 7) + '-01';
const monthEnd = (d) => { const y = +d.slice(0, 4), m = +d.slice(5, 7); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const periodOf = (d, g) => (g === 'week' ? weekOf(d) : g === 'month' ? monthStart(d) : d);

// ---------- what can be asked ----------
const TIME = ['day', 'week', 'month'];
const SOURCES = {
  purchases: {
    label: 'ยอดซื้อ', about: 'ของที่รับเข้าแล้ว จากซัพพลายเออร์และครัวกลาง',
    measures: { spend: { label: 'มูลค่าซื้อ', unit: 'baht' }, docs: { label: 'จำนวนใบสั่งซื้อ', unit: 'count' }, lines: { label: 'จำนวนรายการ', unit: 'count' } },
    groups: ['none', ...TIME, 'outlet', 'supplier', 'category', 'item', 'channel'],
    breakdowns: ['outlet', 'supplier', 'channel', 'category'],
  },
  sales: {
    label: 'ยอดขาย', about: 'ยอดขายสุทธิจาก POS',
    measures: { net_sales: { label: 'ยอดขายสุทธิ', unit: 'baht' }, bills: { label: 'จำนวนบิล', unit: 'count' }, avg_bill: { label: 'เฉลี่ยต่อบิล', unit: 'baht' } },
    groups: ['none', ...TIME, 'outlet'],
    breakdowns: ['outlet'],
  },
  pvs: {
    label: 'ซื้อเทียบขาย', about: 'ยอดซื้อเป็น % ของยอดขาย (ไม่ใช่ food cost)',
    measures: { pct: { label: 'ซื้อ ÷ ขาย', unit: 'pct' } },
    groups: ['none', ...TIME, 'outlet'],
    breakdowns: ['outlet'],
  },
  chase: {
    label: 'งานค้าง', about: 'เรื่องที่ผู้ช่วย LINE กำลังตามอยู่ตอนนี้ (ไม่ขึ้นกับช่วงวันที่)', now: true,
    measures: { open: { label: 'จำนวนเรื่อง', unit: 'count' }, amount: { label: 'มูลค่าที่เกี่ยวข้อง', unit: 'baht' } },
    groups: ['none', 'job', 'outlet'],
    breakdowns: [],
  },
  counts: {
    label: 'นับสต็อก', about: 'การนับสต็อกที่ส่งเข้าระบบ',
    measures: { counts: { label: 'จำนวนครั้งที่นับ', unit: 'count' }, variance: { label: 'มูลค่าผลต่าง', unit: 'baht' } },
    groups: ['none', ...TIME, 'outlet'],
    breakdowns: ['outlet'],
  },
};
const GROUP_LABEL = { none: 'ไม่แบ่ง (ตัวเลขเดียว)', day: 'รายวัน', week: 'รายสัปดาห์', month: 'รายเดือน', outlet: 'สาขา', supplier: 'ซัพพลายเออร์', category: 'หมวดสินค้า', item: 'สินค้า', channel: 'ซื้อจาก (ซัพพลายเออร์ / ครัวกลาง)', job: 'ประเภทงาน' };
const CHARTS = { kpi: 'ตัวเลข', line: 'เส้น', bar: 'แท่ง', hbar: 'แท่งแนวนอน', table: 'ตาราง' };
const RANGES = {
  last7: 'ล่าสุด 7 วัน', last28: 'ล่าสุด 28 วัน', last90: 'ล่าสุด 90 วัน',
  last_week: 'สัปดาห์ที่แล้ว (จ.–อา.)', last8w: '8 สัปดาห์เต็มล่าสุด',
  this_month: 'เดือนนี้', last_month: 'เดือนที่แล้ว', last6m: '6 เดือนล่าสุด', custom: 'เลือกวันเอง',
};
const CHANNEL_LABEL = { supplier: 'ซัพพลายเออร์', ck: 'ครัวกลาง' };
const MAX_SERIES = 4; // top 4 + "อื่นๆ" (categorical slots 1-4 pass adjacent-pair checks)

// Up to yesterday: today's numbers are never complete.
function rangeOf(spec) {
  const today = bkkToday();
  const y = addDays(today, -1);
  const lastSun = addDays(weekOf(today), -1);
  switch (spec.range) {
    case 'last7': return { from: addDays(y, -6), to: y };
    case 'last90': return { from: addDays(y, -89), to: y };
    case 'last_week': return { from: weekOf(lastSun), to: lastSun };
    case 'last8w': return { from: addDays(weekOf(lastSun), -49), to: lastSun };
    case 'this_month': return { from: monthStart(y), to: y };
    case 'last_month': { const e = addDays(monthStart(today), -1); return { from: monthStart(e), to: e }; }
    case 'last6m': return { from: monthStart(addDays(monthStart(y), -150)), to: y };
    case 'custom': {
      let from = isIso(spec.from) ? spec.from : addDays(y, -27), to = isIso(spec.to) ? spec.to : y;
      if (from > to) [from, to] = [to, from];
      if (Date.parse(to) - Date.parse(from) > 400 * 86400000) from = addDays(to, -400);
      return { from, to };
    }
    default: return { from: addDays(y, -27), to: y };
  }
}

// Returns a clean spec (unknown values fall back to defaults) or throws on a bad source.
function normalize(raw = {}) {
  const source = SOURCES[raw.source] ? raw.source : 'sales';
  const S = SOURCES[source];
  const measure = S.measures[raw.measure] ? raw.measure : Object.keys(S.measures)[0];
  const group = S.groups.includes(raw.group) ? raw.group : (S.now ? 'none' : 'day');
  const breakdown = TIME.includes(group) && S.breakdowns.includes(raw.breakdown) ? raw.breakdown : null;
  let chart = CHARTS[raw.chart] ? raw.chart : group === 'none' ? 'kpi' : TIME.includes(group) ? 'line' : 'hbar';
  if (group === 'none') chart = chart === 'table' ? 'table' : 'kpi';
  else if (chart === 'kpi') chart = TIME.includes(group) ? 'line' : 'hbar';
  const range = RANGES[raw.range] ? raw.range : group === 'week' ? 'last8w' : group === 'month' ? 'last6m' : 'last28';
  const outlets = (Array.isArray(raw.outlets) ? raw.outlets : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 50);
  const limit = Math.min(50, Math.max(3, Number(raw.limit) || 10));
  const channel = ['supplier', 'ck'].includes(raw.channel) ? raw.channel : null;
  const out = { source, measure, group, breakdown, chart, range, outlets, limit, compare: raw.compare !== false && group === 'none' && !S.now, channel: source === 'purchases' ? channel : null };
  if (range === 'custom') { const r = rangeOf({ range, from: raw.from, to: raw.to }); out.from = r.from; out.to = r.to; }
  return out;
}

// ---------- SQL per source ----------
// Each returns rows of { k, b, n, d } for the given dimension(s): k = group key,
// b = breakdown key, n = numerator, d = denominator (ratio measures only).
// Dimension expressions are fixed strings chosen here, never user text.
const DIM = {
  purchases: { day: SPEND_DATE, outlet: 'outlet_id', supplier: 'supplier', category: "COALESCE(NULLIF(category,''),'ไม่ระบุหมวด')", item: "CONCAT(item_name, ' (', COALESCE(uom,''), ')')", channel: 'channel' },
  sales: { day: 'sale_date', outlet: 'outlet_id' },
  counts: { day: 'count_date', outlet: 'outlet_id' },
  chase: { job: 'job', outlet: 'outlet_id' },
};
const dimOf = (source, g) => DIM[source][TIME.includes(g) ? 'day' : g];

// Company-wide purchase totals count only what was bought from suppliers. Otherwise goods the
// central kitchen bought and then sent on to the outlets are counted twice. Per outlet, or split
// by channel, both kinds are shown as they are.
const supplierOnly = (spec) => spec.source === 'purchases' && !spec.channel && !spec.salesOutletsOnly
  && !(spec.outlets || []).length && ![spec.group, spec.breakdown].some((x) => x === 'outlet' || x === 'channel');
const SUPPLIER_ONLY_NOTE = 'ยอดรวมทุกสาขานับเฉพาะของที่ซื้อจากซัพพลายเออร์ ของที่ครัวกลางส่งต่อให้สาขาไม่นับซ้ำ ถ้าดูแยกสาขาหรือแยกช่องทางจะเห็นทั้งสองแบบ';

async function fetchRows(companyId, spec, { from, to }, src = spec.source) {
  const g = spec.group === 'none' ? null : spec.group;
  const kExpr = g ? dimOf(src, g) : "'all'";
  const bExpr = spec.breakdown ? dimOf(src, spec.breakdown) : "''";
  const where = ['company_id = ?'];
  const vals = [companyId];
  let table, n, d = 'NULL';
  if (src === 'purchases') {
    table = 'v2_purchase_lines';
    where.push(SPEND_WHERE, `${SPEND_DATE} BETWEEN ? AND ?`); vals.push(from, to);
    if (spec.channel) { where.push('channel = ?'); vals.push(spec.channel); } else if (supplierOnly({ ...spec, source: src })) where.push("channel = 'supplier'");
    // In a ratio against sales, only what reached a selling outlet counts: the central
    // kitchen's own buying is already inside what it sends the outlets.
    if (spec.salesOutletsOnly) { where.push("outlet_id IN (SELECT id FROM v2_outlets WHERE company_id = ? AND kind <> 'ck')"); vals.push(companyId); }
    n = spec.measure === 'docs' ? 'COUNT(DISTINCT doc_no)' : spec.measure === 'lines' ? 'COUNT(*)' : `SUM(${SPEND_VALUE})`;
  } else if (src === 'sales') {
    table = 'v2_sales_daily';
    where.push('outlet_id IS NOT NULL', 'sale_date BETWEEN ? AND ?'); vals.push(from, to);
    if (spec.measure === 'bills') n = 'SUM(bills)';
    else if (spec.measure === 'avg_bill') { n = 'SUM(net_sales)'; d = 'SUM(bills)'; } else n = 'SUM(net_sales)';
  } else if (src === 'counts') {
    table = 'v2_stock_counts';
    where.push('count_date BETWEEN ? AND ?'); vals.push(from, to);
    n = spec.measure === 'variance' ? 'SUM(variance_value)' : 'COUNT(*)';
  } else {
    table = 'v2_chase_items';
    where.push("status = 'open'");
    n = spec.measure === 'amount' ? 'SUM(COALESCE(amount,0))' : 'COUNT(*)';
  }
  if (spec.outlets.length) { where.push('outlet_id IN (?)'); vals.push(spec.outlets); }
  const [rows] = await pool.query(`SELECT ${kExpr} AS k, ${bExpr} AS b, ${n} AS n, ${d} AS d FROM ${table} WHERE ${where.join(' AND ')} GROUP BY k, b`, vals);
  return rows.map((r) => ({ k: r.k instanceof Date ? iso(r.k) : r.k == null ? null : String(r.k), b: r.b == null ? '' : String(r.b), n: num(r.n), d: r.d == null ? null : num(r.d) }));
}

// Purchases vs sales: two fetches joined on the same keys, value = purchases / sales * 100.
async function fetchPvs(companyId, spec, rng) {
  const p = await fetchRows(companyId, { ...spec, measure: 'spend', channel: null, salesOutletsOnly: true }, rng, 'purchases');
  const s = await fetchRows(companyId, { ...spec, measure: 'net_sales' }, rng, 'sales');
  const key = (r) => `${r.k}|${r.b}`;
  const m = new Map();
  s.forEach((r) => m.set(key(r), { k: r.k, b: r.b, n: 0, d: r.n }));
  p.forEach((r) => { const x = m.get(key(r)) || { k: r.k, b: r.b, n: 0, d: 0 }; x.n += r.n; m.set(key(r), x); });
  return [...m.values()];
}

// ---------- labels ----------
async function labeler(companyId, spec) {
  const [outs] = await pool.query(`SELECT id, name, kind FROM v2_outlets WHERE company_id = ?`, [companyId]);
  const byId = new Map(outs.map((o) => [String(o.id), o]));
  return (dim, k) => {
    if (k == null || k === '') return dim === 'outlet' ? 'ไม่ระบุสาขา' : 'ไม่ระบุ';
    if (dim === 'outlet') return (byId.get(k) || {}).name || `สาขา #${k}`;
    if (dim === 'channel') return CHANNEL_LABEL[k] || k;
    if (dim === 'job') return JOB_LABEL[k] || k;
    return k;
  };
}
const ratio = (spec) => spec.source === 'pvs' || spec.measure === 'avg_bill';
const valueOf = (spec, n, d) => (spec.source === 'pvs' ? (d > 0 ? r2((n / d) * 100) : null) : spec.measure === 'avg_bill' ? (d > 0 ? r2(n / d) : null) : r2(n));

// ---------- run ----------
async function firstDate(companyId, source) {
  const q = {
    purchases: `SELECT MIN(${SPEND_DATE}) AS d FROM v2_purchase_lines WHERE company_id = ?`,
    sales: `SELECT MIN(sale_date) AS d FROM v2_sales_daily WHERE company_id = ?`,
    counts: `SELECT MIN(count_date) AS d FROM v2_stock_counts WHERE company_id = ?`,
  };
  const one = async (src) => { if (!q[src]) return null; const [[r]] = await pool.query(q[src], [companyId]); return r && r.d ? iso(r.d) : null; };
  if (source === 'pvs') { const [a, b] = await Promise.all([one('purchases'), one('sales')]); return a && b ? (a > b ? a : b) : a || b; }
  return one(source);
}
async function run(companyId, rawSpec) {
  const spec = normalize(rawSpec);
  const S = SOURCES[spec.source];
  const rng = S.now ? { from: null, to: bkkToday() } : spec.range === 'custom' ? { from: spec.from, to: spec.to } : rangeOf(spec);
  const get = (r) => (spec.source === 'pvs' ? fetchPvs(companyId, spec, r) : fetchRows(companyId, spec, r));
  const rows = await get(rng);
  const label = await labeler(companyId, spec);
  const meta = { ...S.measures[spec.measure], key: spec.measure };
  const out = { spec, from: rng.from, to: rng.to, source_label: S.label, measure: meta, group_label: GROUP_LABEL[spec.group], now: !!S.now, notes: spec.source === 'purchases' || spec.source === 'pvs' ? (supplierOnly(spec) ? [SUPPLIER_ONLY_NOTE, ...NOTES] : NOTES) : [] };

  // Sales outlets only: a central kitchen has no sales, so it never sits in a ratio.
  let rowsUse = rows;
  if (spec.source === 'pvs' && (spec.group === 'outlet' || spec.breakdown === 'outlet')) {
    const [ck] = await pool.query(`SELECT id FROM v2_outlets WHERE company_id = ? AND kind = 'ck'`, [companyId]);
    const ckIds = new Set(ck.map((o) => String(o.id)));
    rowsUse = rows.filter((r) => !ckIds.has(spec.group === 'outlet' ? r.k : r.b));
  }
  const sum = (rs) => rs.reduce((t, r) => ({ n: t.n + r.n, d: t.d + (r.d || 0) }), { n: 0, d: 0 });
  const tot = sum(rowsUse);
  out.total = valueOf(spec, tot.n, tot.d);

  if (spec.group === 'none') {
    if (spec.compare && rng.from) {
      const len = Math.round((Date.parse(rng.to) - Date.parse(rng.from)) / 86400000) + 1;
      const prevR = { from: addDays(rng.from, -len), to: addDays(rng.from, -1) };
      const pt = sum(await get(prevR));
      const prev = valueOf(spec, pt.n, pt.d);
      out.previous = { from: prevR.from, to: prevR.to, value: prev };
      // Data that starts inside the previous period makes the % change meaningless: say nothing rather than mislead.
      const first = await firstDate(companyId, spec.source);
      if (first && first > prevR.from) { out.previous.partial = true; out.change = null; out.change_unit = meta.unit === 'pct' ? 'pts' : 'pct'; out.labels = []; out.series = []; return out; }
      out.change = prev == null || out.total == null ? null : meta.unit === 'pct' ? r2(out.total - prev) : prev !== 0 ? r2(((out.total - prev) / Math.abs(prev)) * 100) : null;
      out.change_unit = meta.unit === 'pct' ? 'pts' : 'pct';
    }
    out.labels = []; out.series = [];
    return out;
  }

  if (TIME.includes(spec.group)) {
    // Every period in the range, empty ones as 0 (or no value for a ratio).
    const periods = [], daysIn = new Map();
    for (let d = rng.from; d <= rng.to; d = addDays(d, 1)) {
      const p = periodOf(d, spec.group);
      if (periods[periods.length - 1] !== p) periods.push(p);
      daysIn.set(p, (daysIn.get(p) || 0) + 1);
    }
    const full = (p) => (spec.group === 'week' ? 7 : spec.group === 'month' ? +monthEnd(p).slice(8) : 1);
    const idx = new Map(periods.map((p, i) => [p, i]));
    // Breakdown: top MAX_SERIES by total, the rest as "อื่นๆ".
    let keys = [''];
    let other = false;
    if (spec.breakdown) {
      const byB = new Map();
      rowsUse.forEach((r) => byB.set(r.b, (byB.get(r.b) || 0) + (ratio(spec) ? (r.d || 0) : r.n)));
      const ranked = [...byB.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
      keys = ranked.slice(0, MAX_SERIES);
      other = ranked.length > MAX_SERIES && !ratio(spec);
      if (ranked.length > MAX_SERIES && !other) out.hidden_series = ranked.length - MAX_SERIES;
    }
    const acc = new Map();
    const slot = (b) => { if (!acc.has(b)) acc.set(b, periods.map(() => ({ n: 0, d: 0 }))); return acc.get(b); };
    rowsUse.forEach((r) => {
      if (!r.k) return;
      const i = idx.get(periodOf(r.k, spec.group));
      if (i == null) return;
      const b = !spec.breakdown ? '' : keys.includes(r.b) ? r.b : other ? '__other' : null;
      if (b == null) return;
      const c = slot(b)[i]; c.n += r.n; c.d += r.d || 0;
    });
    const names = [...keys, ...(other ? ['__other'] : [])];
    out.labels = periods;
    out.partial = periods.map((p) => daysIn.get(p) < full(p));
    out.series = names.map((b) => ({
      key: b, name: !spec.breakdown ? meta.label : b === '__other' ? 'อื่นๆ' : label(spec.breakdown, b), other: b === '__other',
      values: slot(b).map((c) => (ratio(spec) && !c.d ? null : valueOf(spec, c.n, c.d))),
    }));
    return out;
  }

  // A category group: one value per key, biggest first, top `limit`.
  const items = rowsUse.map((r) => ({ key: r.k, label: label(spec.group, r.k), value: valueOf(spec, r.n, r.d), n: r.n, d: r.d }))
    .filter((r) => r.value != null)
    .sort((a, b) => (spec.measure === 'variance' ? Math.abs(b.value) - Math.abs(a.value) : b.value - a.value));
  const shown = items.slice(0, spec.limit);
  out.labels = shown.map((r) => r.label);
  out.series = [{ key: '', name: meta.label, values: shown.map((r) => r.value) }];
  out.more = Math.max(0, items.length - shown.length);
  if (spec.source === 'pvs') {
    const vals = items.map((r) => r.value).sort((a, b) => a - b);
    const m = Math.floor(vals.length / 2);
    out.median = vals.length ? (vals.length % 2 ? vals[m] : r2((vals[m - 1] + vals[m]) / 2)) : null;
    out.extra = shown.map((r) => ({ purchases: r2(r.n), sales: r2(r.d || 0) }));
  }
  return out;
}

// ---------- ready-made reports (the "add report" gallery) ----------
const TEMPLATES = [
  { key: 'sales_kpi', name: 'ยอดขาย 7 วัน', spec: { source: 'sales', measure: 'net_sales', group: 'none', range: 'last7' }, size: 's' },
  { key: 'buys_kpi', name: 'ซื้อจากซัพพลายเออร์ 7 วัน', spec: { source: 'purchases', measure: 'spend', group: 'none', range: 'last7', channel: 'supplier' }, size: 's' },
  { key: 'pvs_kpi', name: 'ซื้อ ÷ ขาย 7 วัน', spec: { source: 'pvs', measure: 'pct', group: 'none', range: 'last7' }, size: 's' },
  { key: 'chase_kpi', name: 'เรื่องที่กำลังตาม', spec: { source: 'chase', measure: 'open', group: 'none' }, size: 's' },
  { key: 'pvs_trend', name: 'ซื้อเทียบขาย รายสัปดาห์', spec: { source: 'pvs', measure: 'pct', group: 'week', chart: 'line', range: 'last8w' }, size: 'l' },
  { key: 'pvs_outlet', name: 'ซื้อเทียบขาย ตามสาขา (7 วัน)', spec: { source: 'pvs', measure: 'pct', group: 'outlet', chart: 'hbar', range: 'last7' }, size: 'm' },
  { key: 'top_suppliers', name: 'ซัพพลายเออร์ที่ซื้อมากที่สุด', spec: { source: 'purchases', measure: 'spend', group: 'supplier', chart: 'hbar', range: 'last28', limit: 10 }, size: 'm' },
  { key: 'sales_daily', name: 'ยอดขายรายวัน', spec: { source: 'sales', measure: 'net_sales', group: 'day', chart: 'bar', range: 'last28' }, size: 'l' },
  { key: 'sales_outlet', name: 'ยอดขายตามสาขา', spec: { source: 'sales', measure: 'net_sales', group: 'outlet', chart: 'hbar', range: 'last28' }, size: 'm' },
  { key: 'pvs_weekly_outlet', name: 'ซื้อเทียบขาย รายสัปดาห์ แยกสาขา', spec: { source: 'pvs', measure: 'pct', group: 'week', breakdown: 'outlet', chart: 'line', range: 'last8w' }, size: 'l' },
  { key: 'buys_channel', name: 'ซื้อจากซัพพลายเออร์ vs ครัวกลาง', spec: { source: 'purchases', measure: 'spend', group: 'week', breakdown: 'channel', chart: 'bar', range: 'last8w' }, size: 'm' },
  { key: 'top_items', name: 'สินค้าที่ซื้อมากที่สุด', spec: { source: 'purchases', measure: 'spend', group: 'item', chart: 'table', range: 'last28', limit: 15 }, size: 'm' },
  { key: 'category', name: 'ซื้อตามหมวดสินค้า', spec: { source: 'purchases', measure: 'spend', group: 'category', chart: 'hbar', range: 'last28' }, size: 'm' },
  { key: 'chase_jobs', name: 'งานค้างตามประเภท', spec: { source: 'chase', measure: 'open', group: 'job', chart: 'bar' }, size: 'm' },
  { key: 'count_variance', name: 'ผลต่างนับสต็อกตามสาขา', spec: { source: 'counts', measure: 'variance', group: 'outlet', chart: 'table', range: 'last28' }, size: 'm' },
];
const DEFAULT_DASHBOARD = ['sales_kpi', 'buys_kpi', 'pvs_kpi', 'chase_kpi', 'pvs_trend', 'pvs_outlet', 'top_suppliers'];

function meta() {
  return {
    sources: Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, { label: s.label, about: s.about, now: !!s.now, measures: s.measures, groups: s.groups.map((g) => ({ key: g, label: GROUP_LABEL[g] })), breakdowns: s.breakdowns.map((g) => ({ key: g, label: GROUP_LABEL[g] })) }])),
    charts: CHARTS, ranges: RANGES, templates: TEMPLATES, time_groups: TIME,
  };
}

module.exports = { run, normalize, meta, TEMPLATES, DEFAULT_DASHBOARD, SOURCES, _internals: { rangeOf, weekOf, periodOf } };
