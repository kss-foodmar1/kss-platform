// Dashboard 2.0 report library (Notion "KSS Dashboard 2.0", items 40-45).
//
// Six FMH reports, each with a table (like FMH's own page) and summary charts
// chosen by Sukit, plus the company-wide value-flow chart (POS sales -> branch
// purchases -> from the central kitchen -> what the kitchen buys in).
//
// Everything is computed here from the per-company cache (lib/fmhCache.js),
// so the browser only gets chart-sized results, and drill-through rows on
// request. Money is shown before VAT wherever the report lets us take the tax
// off, and every chart says which it is.
const pool = require('../db/pool');
const { getCached } = require('./fmhCache');
const { bkkDaysAgo } = require('./bkkDate');

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = (n) => Math.round(n * 100) / 100;
const day = (v) => { const d = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= '2000-01-01' ? d : ''; };
const txt = (v) => String(v == null ? '' : v).trim();
const CANCELLED = /CANCEL|REJECT|VOID|DRAFT|NOT_APPROVED/i;

// ---------- the reports ----------
// cat: FMH's report category. src: cache source. date: the row date the range filters on.
// party: supplier (purchases) or customer outlet (sales). net(): value before VAT.
const REPORTS = {
  'purchase-analysis': {
    cat: 'purchase', title: 'Purchase Analysis', th: 'วิเคราะห์การซื้อ', desc: 'ยอดซื้อรายบรรทัด แยกตามสาขา ซัพพลายเออร์ หมวด และสินค้า',
    src: 'purchase-analysis', date: 'order_date', branch: (r) => txt(r.branch), party: (r) => txt(r.supplier),
    net: (r) => num(r.total) - num(r.tax), vat: 'ก่อน VAT',
    columns: [['product_name', 'สินค้า'], ['product_code', 'รหัส'], ['category_name', 'หมวด'], ['supplier', 'ซัพพลายเออร์'], ['branch', 'Outlet'], ['po_number', 'เลข PO'],
      ['order_date', 'วันที่สั่ง', 'date'], ['requested_delivery_date', 'วันที่ขอส่ง', 'date'], ['order_status', 'สถานะ'], ['uom', 'หน่วย'], ['qty', 'จำนวน', 'num'],
      ['price', 'ราคาต่อหน่วย', 'baht'], ['tax', 'VAT', 'baht'], ['total', 'รวม (รวม VAT)', 'baht']],
  },
  'po-summary': {
    cat: 'order', title: 'Purchase Order Summary', th: 'สรุปใบสั่งซื้อ', desc: 'หนึ่งแถวต่อ PO เทียบยอดที่สั่งกับยอดที่ออก Invoice',
    src: 'po-summary', date: 'order_date', branch: (r) => txt(r.branch), party: (r) => txt(r.supplier),
    net: (r) => num(r.total_price) - num(r.total_tax), vat: 'ก่อน VAT',
    columns: [['document_number', 'เลข PO'], ['branch', 'Outlet'], ['supplier', 'ซัพพลายเออร์'], ['order_status', 'สถานะ'], ['order_date', 'วันที่สั่ง', 'date'],
      ['total_products', 'จำนวนรายการ', 'num'], ['total_quantity', 'จำนวนรวม', 'num'], ['total_price', 'ยอด PO (รวม VAT)', 'baht'], ['invoice_total_price', 'ยอด Invoice (รวม VAT)', 'baht']],
  },
  'po-history': {
    cat: 'order', title: 'Purchase Order History', th: 'ประวัติใบสั่งซื้อ', desc: 'หนึ่งแถวต่อ PO พร้อมใบส่งของ (DO) ใบรับของ (GRN) และ Invoice',
    src: 'po-history', date: 'order_date', keepCancelled: true, branch: (r) => txt(r.branch), party: (r) => txt(r.supplier),
    net: (r) => num(r.subtotal) - num(r.total_discount), vat: 'ก่อน VAT',
    columns: [['order_number', 'เลข PO'], ['order_date', 'วันที่สั่ง', 'date'], ['branch', 'Outlet'], ['supplier', 'ซัพพลายเออร์'], ['order_status', 'สถานะ'],
      ['requested_delivery_date', 'วันที่ขอส่ง', 'date'], ['do_number', 'เลข DO'], ['do_date', 'วันที่ DO', 'date'], ['grn_number', 'เลข GRN'], ['grn_date', 'วันที่รับของ', 'date'],
      ['invoice_number', 'เลข Invoice'], ['line_count', 'รายการ', 'num'], ['subtotal', 'Subtotal', 'baht'], ['total_charges', 'Charges', 'baht'], ['grand_total', 'Total', 'baht']],
  },
  'price-history': {
    cat: 'purchase', title: 'Purchase Price History', th: 'ประวัติราคาซื้อ', desc: 'ราคาซื้อแต่ละครั้งเทียบครั้งก่อน',
    src: 'price-history', date: 'order_date', branch: (r) => txt(r.branch), party: (r) => txt(r.supplier),
    net: (r) => num(r.unit_price), vat: 'ราคาต่อหน่วยตาม FMH',
    columns: [['product', 'สินค้า'], ['product_code', 'รหัส'], ['uom', 'หน่วย'], ['product_category', 'หมวด'], ['supplier', 'ซัพพลายเออร์'], ['branch', 'Outlet'],
      ['order_date', 'วันที่สั่ง', 'date'], ['unit_price', 'ราคาต่อหน่วย', 'baht'], ['previous_unit_price', 'ราคาครั้งก่อน (FMH)', 'baht'], ['variance_amount', 'ส่วนต่าง', 'baht'], ['variance', '%', 'pct']],
  },
  'sales-analysis': {
    cat: 'sales', title: 'Sales Analysis', th: 'วิเคราะห์ยอดขายครัวกลาง', desc: 'ครัวกลางขายให้สาขา รายบรรทัด (Sales ใน FMH คือยอดขายของครัวกลาง)',
    src: 'sales-analysis', date: 'order_date', branch: (r) => buyerOf(r), party: (r) => buyerOf(r),
    net: (r) => num(r.total) - num(r.tax), vat: 'ก่อน VAT',
    columns: [['product_name', 'สินค้า'], ['product_code', 'รหัส'], ['category_name', 'หมวด'], ['customer', 'ลูกค้า'], ['customer_outlet', 'สาขาที่สั่ง'], ['branch', 'Outlet ที่ขาย'],
      ['so_number', 'เลข SO'], ['order_date', 'วันที่สั่ง', 'date'], ['order_status', 'สถานะ'], ['uom', 'หน่วย'], ['qty', 'จำนวน', 'num'], ['price', 'ราคาต่อหน่วย', 'baht'], ['total', 'รวม (รวม VAT)', 'baht']],
  },
  'sales-history': {
    cat: 'order', title: 'Sales Order History', th: 'ประวัติใบสั่งขาย (SO)', desc: 'หนึ่งแถวต่อ SO ของครัวกลาง พร้อม DO / GRN / Invoice',
    src: 'sales-history', date: 'order_date', keepCancelled: true, branch: (r) => buyerOf(r), party: (r) => buyerOf(r),
    net: (r) => num(r.subtotal) - num(r.total_discount), vat: 'ก่อน VAT',
    columns: [['order_number', 'เลข SO'], ['order_date', 'วันที่สั่ง', 'date'], ['branch', 'Outlet ที่ขาย'], ['customer', 'ลูกค้า'], ['customer_outlet', 'สาขาที่สั่ง'], ['order_status', 'สถานะ'],
      ['requested_delivery_date', 'วันที่ขอส่ง', 'date'], ['do_number', 'เลข DO'], ['grn_number', 'เลข GRN'], ['line_count', 'รายการ', 'num'], ['subtotal', 'Subtotal', 'baht'], ['grand_total', 'Total', 'baht']],
  },
  'value-flow': {
    cat: 'sales', title: 'มูลค่าไหลทั้งบริษัท', th: 'มูลค่าไหลทั้งบริษัท', desc: 'ยอดขายหน้าร้าน → สาขาซื้อของ → ซื้อจากครัวกลาง → ครัวกลางซื้อเข้า รายเดือน',
    src: null, date: 'order_date', vat: 'ก่อน VAT', columns: [],
  },
};

// The outlet that ordered from the kitchen. FMH's page has a "Customer outlet"
// column; the API docs list only customer/branch, so the first name present wins.
function buyerOf(r) {
  return txt(r.customer_outlet || r.customer_branch || r.customer_outlet_name || r.customer);
}

const CATEGORIES = [
  { id: 'purchase', label: 'Purchase', th: 'การซื้อ' },
  { id: 'sales', label: 'Sales', th: 'การขาย' },
  { id: 'order', label: 'Order', th: 'ใบสั่ง' },
];

// ---------- grouping helpers ----------
function bucketOf(d, grain) {
  if (grain === 'month') return d.slice(0, 7);
  if (grain === 'week') {
    const t = Date.parse(d + 'T00:00:00Z');
    const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday
    return new Date(t - dow * 86400000).toISOString().slice(0, 10);
  }
  return d;
}
function sumBy(rows, keyFn, valFn) {
  const m = new Map();
  rows.forEach((r) => { const k = keyFn(r) || 'ไม่ระบุ'; m.set(k, (m.get(k) || 0) + valFn(r)); });
  return m;
}
const countBy = (rows, keyFn) => sumBy(rows, keyFn, () => 1);
function topBars(map, n = 10, unit = 'baht') {
  const all = [...map.entries()].sort((a, b) => b[1] - a[1]);
  const top = all.slice(0, n);
  const rest = all.slice(n);
  return {
    labels: top.map((x) => x[0]), values: top.map((x) => r2(x[1])), unit,
    more: rest.length ? { count: rest.length, value: r2(rest.reduce((s, x) => s + x[1], 0)) } : null,
  };
}
function series(rows, dateField, grain, valFn) {
  const m = sumBy(rows.filter((r) => day(r[dateField])), (r) => bucketOf(day(r[dateField]), grain), valFn);
  const keys = [...m.keys()].sort();
  return { labels: keys, values: keys.map((k) => r2(m.get(k))) };
}

// A PO / SO document's stage, from its own DO / GRN / invoice numbers first
// and FMH's status word second (FMH has no "Awaiting GRN" status: it shows DISPATCHED).
function stageOf(r) {
  const s = txt(r.order_status).toUpperCase();
  if (CANCELLED.test(s)) return 'ยกเลิก';
  if (/COMPLETED/.test(s)) return 'ปิดแล้ว';
  if (txt(r.invoice_number) || /INVOICED/.test(s)) return 'ออก Invoice แล้ว';
  if (txt(r.grn_number) || day(r.grn_date) || /RECEIVED/.test(s)) return 'รับของแล้ว ยังไม่มี Invoice';
  if (txt(r.do_number) || day(r.do_date) || /DISPATCHED/.test(s)) return 'รอสาขากดรับ (Awaiting GRN)';
  if (/PENDING/.test(s)) return 'รออนุมัติ';
  return 'รอส่งของ (Awaiting DO)';
}
const STAGE_ORDER = ['รออนุมัติ', 'รอส่งของ (Awaiting DO)', 'รอสาขากดรับ (Awaiting GRN)', 'รับของแล้ว ยังไม่มี Invoice', 'ออก Invoice แล้ว', 'ปิดแล้ว', 'ยกเลิก'];

// ---------- charts per report ----------
// Each chart: build(rows, ctx) -> { type, labels, values | datasets, unit, note } and
// key(row) -> the label a row belongs to, used by drill-through. Charts with
// no key cannot be drilled (time series drill on their bucket instead).
const CHARTS = {
  'purchase-analysis': [
    { id: 'by-branch', title: 'ยอดซื้อตามสาขา (Outlet)', type: 'hbar', key: (r) => txt(r.branch), build: (rows, c) => topBars(sumBy(rows, (r) => txt(r.branch), c.net), 15) },
    { id: 'by-category', title: 'ยอดซื้อตามหมวดสินค้า', type: 'hbar', key: (r) => txt(r.category_name), build: (rows, c) => topBars(sumBy(rows, (r) => txt(r.category_name), c.net), 10) },
    { id: 'by-supplier', title: 'ยอดซื้อตามซัพพลายเออร์ (10 อันดับ)', type: 'hbar', key: (r) => txt(r.supplier), build: (rows, c) => topBars(sumBy(rows, (r) => txt(r.supplier), c.net), 10) },
    { id: 'top-products', title: 'สินค้าที่ซื้อมูลค่าสูงสุด (10 อันดับ)', type: 'hbar', key: (r) => txt(r.product_name), build: (rows, c) => topBars(sumBy(rows, (r) => txt(r.product_name), c.net), 10) },
  ],
  'po-summary': [
    { id: 'total', title: 'มูลค่า PO รวม', type: 'kpi', build: (rows, c) => kpi(rows, c, 'ใบ') },
    { id: 'over-time', title: 'มูลค่า PO ตามเวลา', type: 'line', time: true, key: (r, c) => bucketOf(day(r.order_date), c.grain), build: (rows, c) => series(rows, 'order_date', c.grain, c.net) },
    {
      id: 'invoice-gap', title: 'ใบที่ยอด Invoice ไม่เท่ายอด PO (หักค่า Charges แล้ว)', type: 'hbar', unit: 'baht',
      note: 'ส่วนต่าง = ยอด Invoice − ยอด PO − Charges ของใบนั้น (จาก Purchase Order History) แสดงเฉพาะใบที่ต่างเกิน 1 บาท',
      key: (r) => txt(r.document_number || r.order_number),
      filter: (r, c) => Math.abs(invoiceGap(r, c)) > 1,
      build: (rows, c) => {
        const gaps = rows.filter((r) => num(r.invoice_total_price) > 0).map((r) => [txt(r.document_number || r.order_number), invoiceGap(r, c)]).filter((x) => Math.abs(x[1]) > 1);
        gaps.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
        return { labels: gaps.slice(0, 10).map((x) => x[0]), values: gaps.slice(0, 10).map((x) => r2(x[1])), unit: 'baht', more: gaps.length > 10 ? { count: gaps.length - 10 } : null, total: gaps.length };
      },
    },
  ],
  'po-history': [
    { id: 'by-stage', title: 'ใบสั่งซื้อตามสถานะ', type: 'doughnut', unit: 'docs', key: stageOf, build: (rows) => ordered(countBy(rows, stageOf), STAGE_ORDER) },
    {
      id: 'awaiting-grn', title: 'PO ค้างรับต่อสาขา (Awaiting GRN)', type: 'hbar', unit: 'docs', key: (r) => txt(r.branch), filter: (r) => stageOf(r).startsWith('รอสาขากดรับ'),
      build: (rows) => topBars(countBy(rows.filter((r) => stageOf(r).startsWith('รอสาขากดรับ')), (r) => txt(r.branch)), 30, 'docs'),
    },
    {
      id: 'no-invoice', title: 'รับของแล้วยังไม่มี Invoice (ตามซัพพลายเออร์)', type: 'hbar', key: (r) => txt(r.supplier), filter: (r) => stageOf(r).startsWith('รับของแล้ว'),
      build: (rows, c) => topBars(sumBy(rows.filter((r) => stageOf(r).startsWith('รับของแล้ว')), (r) => txt(r.supplier), c.net), 10),
    },
    {
      id: 'late-suppliers', title: 'ซัพพลายเออร์ส่งของช้า (% ใบที่รับของหลังวันที่ขอส่ง)', type: 'hbar', unit: 'pct',
      note: 'นับเฉพาะใบที่รับของแล้ว และมีวันที่ขอส่ง ซัพพลายเออร์ที่ส่งน้อยกว่า 3 ใบไม่นับ', key: (r) => txt(r.supplier), filter: (r) => lateDays(r) > 0,
      build: (rows) => {
        const m = new Map();
        rows.forEach((r) => { const l = lateDays(r); if (l === null) return; const k = txt(r.supplier) || 'ไม่ระบุ'; const e = m.get(k) || { n: 0, late: 0 }; e.n++; if (l > 0) e.late++; m.set(k, e); });
        const list = [...m.entries()].filter(([, e]) => e.n >= 3 && e.late > 0).map(([k, e]) => [k, (e.late / e.n) * 100, e]).sort((a, b) => b[1] - a[1]).slice(0, 10);
        return { labels: list.map((x) => x[0]), values: list.map((x) => r2(x[1])), unit: 'pct', detail: list.map((x) => `${x[2].late} จาก ${x[2].n} ใบ`) };
      },
    },
  ],
  'price-history': [
    {
      id: 'rose-most', title: 'สินค้าที่ราคาขึ้นมากที่สุด (เทียบซัพพลายเออร์เดียวกัน)', type: 'hbar', unit: 'pct',
      note: 'เทียบราคาล่าสุดกับครั้งแรกในช่วงที่เลือก ของสินค้า + ซัพพลายเออร์ + หน่วยเดียวกัน ไม่ใช้คอลัมน์ % ของ FMH เพราะ FMH เทียบข้ามซัพพลายเออร์',
      key: (r) => priceKey(r),
      build: (rows) => {
        const list = priceMoves(rows).filter((x) => x.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 10);
        return { labels: list.map((x) => x.label), values: list.map((x) => r2(x.pct)), unit: 'pct', keys: list.map((x) => x.key), detail: list.map((x) => `${x.first} → ${x.last} บาท/${x.uom}`) };
      },
    },
    {
      id: 'index', title: 'ดัชนีราคาซื้อเฉลี่ยตามเวลา (ครั้งแรกในช่วง = 100)', type: 'line', time: true, unit: 'index',
      note: 'เฉลี่ยราคาของทุกสินค้า+ซัพพลายเออร์ เทียบกับราคาครั้งแรกในช่วงที่เลือก',
      key: (r, c) => bucketOf(day(r.order_date), c.grain),
      build: (rows, c) => {
        const base = new Map();
        const sorted = [...rows].filter((r) => day(r.order_date) && num(r.unit_price) > 0).sort((a, b) => (day(a.order_date) < day(b.order_date) ? -1 : 1));
        const acc = new Map();
        sorted.forEach((r) => {
          const k = priceKey(r);
          if (!base.has(k)) base.set(k, num(r.unit_price));
          const b = bucketOf(day(r.order_date), c.grain);
          const e = acc.get(b) || { s: 0, n: 0 };
          e.s += (num(r.unit_price) / base.get(k)) * 100; e.n++; acc.set(b, e);
        });
        const keys = [...acc.keys()].sort();
        return { labels: keys, values: keys.map((k) => r2(acc.get(k).s / acc.get(k).n)), unit: 'index' };
      },
    },
  ],
  'sales-analysis': [
    { id: 'by-branch', title: 'ยอดขายครัวกลางต่อสาขา', type: 'hbar', key: buyerOf, build: (rows, c) => topBars(sumBy(rows, buyerOf, c.net), 30) },
    { id: 'top-products', title: 'สินค้าครัวกลางขายดี (10 อันดับ)', type: 'hbar', key: (r) => txt(r.product_name), build: (rows, c) => topBars(sumBy(rows, (r) => txt(r.product_name), c.net), 10) },
    { id: 'over-time', title: 'แนวโน้มยอดขายครัวกลาง', type: 'line', time: true, key: (r, c) => bucketOf(day(r.order_date), c.grain), build: (rows, c) => series(rows, 'order_date', c.grain, c.net) },
    { id: 'by-category', title: 'ยอดขายครัวกลางตามหมวดสินค้า', type: 'hbar', key: (r) => txt(r.category_name), build: (rows, c) => topBars(sumBy(rows, (r) => txt(r.category_name), c.net), 10) },
  ],
  'sales-history': [
    { id: 'by-stage', title: 'SO ตามสถานะ', type: 'doughnut', unit: 'docs', key: stageOf, build: (rows) => ordered(countBy(rows, stageOf), STAGE_ORDER) },
    {
      id: 'awaiting-do', title: 'SO ค้างส่งต่อสาขา (Awaiting DO)', type: 'hbar', unit: 'docs', key: buyerOf, filter: (r) => stageOf(r).startsWith('รอส่งของ'),
      build: (rows) => topBars(countBy(rows.filter((r) => stageOf(r).startsWith('รอส่งของ')), buyerOf), 30, 'docs'),
    },
    { id: 'over-time', title: 'มูลค่า SO ตามเวลา (ไม่รวมใบที่ยกเลิก)', type: 'line', time: true, key: (r, c) => bucketOf(day(r.order_date), c.grain), filter: (r) => !CANCELLED.test(txt(r.order_status)), build: (rows, c) => series(rows.filter((r) => !CANCELLED.test(txt(r.order_status))), 'order_date', c.grain, c.net) },
  ],
  'value-flow': [
    { id: 'flow', title: 'มูลค่าไหลทั้งบริษัท รายเดือน', type: 'groupbar', build: () => null },
  ],
};

function ordered(map, order) {
  const labels = order.filter((k) => map.has(k)).concat([...map.keys()].filter((k) => !order.includes(k)));
  return { labels, values: labels.map((k) => map.get(k)), unit: 'docs' };
}
function kpi(rows, c, noun) {
  const total = rows.reduce((s, r) => s + c.net(r), 0);
  const out = { value: r2(total), count: rows.length, noun, unit: 'baht' };
  if (c.prevRows) {
    const prev = c.prevRows.reduce((s, r) => s + c.net(r), 0);
    if (prev > 0) out.change_pct = r2(((total - prev) / prev) * 100);
  }
  out.spark = series(rows, 'order_date', 'day', c.net).values;
  return out;
}
function lateDays(r) {
  const req = day(r.requested_delivery_date);
  const got = day(r.grn_date);
  if (!req || !got) return null;
  return Math.round((Date.parse(got) - Date.parse(req)) / 86400000);
}
function invoiceGap(r, c) {
  const charges = (c.chargesByPo && c.chargesByPo.get(txt(r.order_number || r.document_number))) || 0;
  return num(r.invoice_total_price) - num(r.total_price) - charges;
}
const priceKey = (r) => [txt(r.product || r.product_name), txt(r.supplier), txt(r.uom)].join(' · ');
function priceMoves(rows) {
  const m = new Map();
  [...rows].filter((r) => day(r.order_date) && num(r.unit_price) > 0).sort((a, b) => (day(a.order_date) < day(b.order_date) ? -1 : 1)).forEach((r) => {
    const k = priceKey(r);
    const e = m.get(k) || { key: k, label: `${txt(r.product)} · ${txt(r.supplier)}`, uom: txt(r.uom), first: num(r.unit_price), last: 0, n: 0 };
    e.last = num(r.unit_price); e.n++; m.set(k, e);
  });
  return [...m.values()].filter((e) => e.n >= 2).map((e) => ({ ...e, pct: ((e.last - e.first) / e.first) * 100 }));
}

// ---------- data access ----------
function defaultRange() { return { start: bkkDaysAgo(30), end: bkkDaysAgo(1) }; }
function parseRange(q) {
  const d = defaultRange();
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const start = ok(q.start) ? q.start : d.start;
  const end = ok(q.end) ? q.end : d.end;
  return start <= end ? { start, end } : { start: end, end: start };
}
function prevRange({ start, end }) {
  const len = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  const pEnd = new Date(Date.parse(start) - 86400000).toISOString().slice(0, 10);
  const pStart = new Date(Date.parse(pEnd) - (len - 1) * 86400000).toISOString().slice(0, 10);
  return { start: pStart, end: pEnd };
}

async function loadRows(companyId, src) {
  const c = await getCached(companyId, src, null);
  return { rows: (c && c.data) || [], syncedAt: c ? c.syncedAt : null };
}

// Rows of one report inside the range and filters. Branch and supplier filters
// match the report's own outlet / party columns.
function filterRows(rows, rep, range, q) {
  const branches = listParam(q.branch);
  const parties = listParam(q.supplier);
  const search = txt(q.q).toLowerCase();
  return rows.filter((r) => {
    const d = day(r[rep.date]);
    if (!d || d < range.start || d > range.end) return false;
    if (!rep.keepCancelled && CANCELLED.test(txt(r.order_status))) return false;
    if (branches.length && !branches.includes(rep.branch(r))) return false;
    if (parties.length && !parties.includes(rep.party(r))) return false;
    if (search && !Object.values(r).some((v) => String(v == null ? '' : v).toLowerCase().includes(search))) return false;
    return true;
  });
}
const listParam = (v) => (Array.isArray(v) ? v : String(v || '').split('|')).map(txt).filter(Boolean);

function dataSpan(rows, field) {
  let a = '';
  let b = '';
  rows.forEach((r) => { const d = day(r[field]); if (!d) return; if (!a || d < a) a = d; if (!b || d > b) b = d; });
  return { from: a || null, to: b || null, days: a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1 : 0 };
}

// ---------- public API ----------
function catalog() {
  return CATEGORIES.map((cat) => ({
    ...cat,
    reports: Object.entries(REPORTS).filter(([, r]) => r.cat === cat.id).map(([id, r]) => ({
      id, title: r.title, th: r.th, desc: r.desc, vat: r.vat,
      charts: (CHARTS[id] || []).map((c) => ({ id: c.id, title: c.title, type: c.type })),
    })),
  }));
}

async function context(companyId, id, q) {
  const rep = REPORTS[id];
  if (!rep) return null;
  const range = parseRange(q);
  const grain = ['day', 'week', 'month'].includes(q.grain) ? q.grain : 'day';
  const { rows: all, syncedAt } = await loadRows(companyId, rep.src);
  const rows = filterRows(all, rep, range, q);
  const c = { net: rep.net, grain, range };
  if (id === 'po-summary') {
    const p = await loadRows(companyId, 'po-history');
    c.chargesByPo = new Map(p.rows.map((r) => [txt(r.order_number), num(r.total_charges)]));
    // Compare with the period before only when the data covers all of it:
    // a company connected 30 days ago has no "previous 30 days" to compare.
    const pr = prevRange(range);
    const span = dataSpan(all, rep.date);
    if (span.from && span.from <= pr.start) c.prevRows = filterRows(all, rep, pr, q);
  }
  return { rep, range, grain, all, rows, syncedAt, c };
}

async function report(companyId, id, q = {}) {
  if (id === 'value-flow') return valueFlow(companyId, q);
  const ctx = await context(companyId, id, q);
  if (!ctx) return null;
  const { rep, rows, all, c } = ctx;
  const span = dataSpan(all, rep.date);
  const charts = (CHARTS[id] || []).map((ch) => {
    let out = null;
    try { out = ch.build(rows, c); } catch (err) { out = { error: err.message }; }
    return { id: ch.id, title: ch.title, type: ch.type, note: ch.note || null, drill: !!ch.key, time: !!ch.time, unit: (out && out.unit) || ch.unit || 'baht', ...out };
  });
  return {
    id, title: rep.title, th: rep.th, desc: rep.desc, vat: rep.vat, range: ctx.range, grain: ctx.grain,
    rows_in_range: rows.length, synced_at: ctx.syncedAt, data: span, charts,
    collecting: span.days > 0 && span.days < 30 ? { have: span.days, need: 30 } : null,
  };
}

// Table rows: paged, sorted, only the report's columns.
async function table(companyId, id, q = {}) {
  const ctx = await context(companyId, id, q);
  if (!ctx || !ctx.rep.columns.length) return null;
  return pageOf(ctx.rows, ctx.rep, q);
}

function pageOf(rows, rep, q) {
  const cols = rep.columns.map(([key, label, kind]) => ({ key, label, kind: kind || 'text' }));
  const sortKey = cols.some((c) => c.key === q.sort) ? q.sort : rep.date;
  const dir = q.dir === 'asc' ? 1 : -1;
  const kind = (cols.find((c) => c.key === sortKey) || {}).kind;
  const sorted = [...rows].sort((a, b) => {
    const x = a[sortKey];
    const y = b[sortKey];
    const cmp = kind === 'num' || kind === 'baht' || kind === 'pct' ? num(x) - num(y) : String(x == null ? '' : x).localeCompare(String(y == null ? '' : y), 'th');
    return cmp * dir;
  });
  const size = Math.min(500, Math.max(10, Number(q.size) || 50));
  const page = Math.max(1, Number(q.page) || 1);
  const slice = sorted.slice((page - 1) * size, page * size).map((r) => Object.fromEntries(cols.map((c) => [c.key, c.key === 'customer_outlet' ? buyerOf(r) : r[c.key] ?? ''])));
  return { columns: cols, rows: slice, total: rows.length, page, size, sort: sortKey, dir: dir === 1 ? 'asc' : 'desc' };
}

// The rows behind one bar / slice / point of a chart.
async function drill(companyId, id, chartId, label, q = {}) {
  const ctx = await context(companyId, id, q);
  if (!ctx) return null;
  const ch = (CHARTS[id] || []).find((x) => x.id === chartId);
  if (!ch || !ch.key) return null;
  let rows = ctx.rows.filter((r) => (ch.key(r, ctx.c) || 'ไม่ระบุ') === label);
  if (ch.filter) rows = rows.filter((r) => ch.filter(r, ctx.c));
  return { title: `${ch.title} · ${label}`, ...pageOf(rows, ctx.rep, q) };
}

// Filter lists: every outlet and supplier / buyer the company's reports know.
async function filters(companyId) {
  const branches = new Set();
  const suppliers = new Set();
  // Outlets as the PO reports name them. Sales buyers are left out: FMH can name the same
  // branch differently there, and the list would show it twice.
  for (const src of ['purchase-analysis', 'po-history']) {
    const { rows } = await loadRows(companyId, src);
    rows.forEach((r) => {
      if (txt(r.branch)) branches.add(txt(r.branch));
      if (txt(r.supplier)) suppliers.add(txt(r.supplier));
    });
  }
  const sort = (s) => [...s].sort((a, b) => a.localeCompare(b, 'th'));
  return { branches: sort(branches), suppliers: sort(suppliers) };
}

// ---------- value flow (Notion item 40) ----------
// Bar 1: POS sales of all branches. Bar 2: what the branches bought (from the
// kitchen and from suppliers). Bar 3: the part bought from the kitchen.
// Bar 4: what the kitchen / warehouse bought in from outside suppliers.
// "Kitchen" outlets are the ones that sell in Sales Analysis (and anything
// named like a central kitchen); internal sellers are the company names that
// appear as the buyer in Sales Analysis, which is how FMH shows a branch PO to
// its own kitchen (supplier = the company itself).
const CK_RE = /ครัวกลาง|คลังสินค้า|central\s*kitchen|commissary|warehouse|\bck\b/i;
async function valueFlow(companyId, q = {}) {
  const range = parseRange({ start: q.start || bkkDaysAgo(180), end: q.end });
  const [pa, sa] = await Promise.all([loadRows(companyId, 'purchase-analysis'), loadRows(companyId, 'sales-analysis')]);
  const sellerOutlets = new Set(sa.rows.map((r) => txt(r.branch)).filter(Boolean));
  const internal = new Set(sa.rows.map((r) => txt(r.customer)).filter(Boolean));
  const [[co]] = await pool.query(`SELECT name FROM companies WHERE id = ?`, [companyId]);
  if (co && co.name) internal.add(txt(co.name));
  const isKitchen = (o) => sellerOutlets.has(o) || CK_RE.test(o);
  const isInternal = (s) => internal.has(s);
  const inR = (d) => d && d >= range.start && d <= range.end;
  const month = (d) => d.slice(0, 7);
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);

  const pos = new Map();
  const [posRows] = await pool.query(
    `SELECT DATE_FORMAT(sale_date, '%Y-%m') AS m, SUM(net_sales) AS v FROM pos_sales_daily WHERE company_id = ? AND sale_date BETWEEN ? AND ? GROUP BY m`,
    [companyId, range.start, range.end]
  ).catch(() => [[]]);
  posRows.forEach((r) => pos.set(r.m, num(r.v)));

  const branchBuy = new Map();
  const fromCk = new Map();
  const ckBuy = new Map();
  pa.rows.forEach((r) => {
    const d = day(r.order_date);
    if (!inR(d) || CANCELLED.test(txt(r.order_status))) return;
    const v = num(r.total) - num(r.tax);
    const outlet = txt(r.branch);
    const supplier = txt(r.supplier);
    if (isKitchen(outlet)) { if (!isInternal(supplier)) add(ckBuy, month(d), v); return; }
    add(branchBuy, month(d), v);
    if (isInternal(supplier)) add(fromCk, month(d), v);
  });

  const months = [...new Set([...pos.keys(), ...branchBuy.keys(), ...fromCk.keys(), ...ckBuy.keys()])].sort();
  const val = (m, k) => r2(m.get(k) || 0);
  const rows = months.map((k) => {
    const sales = val(pos, k);
    const buy = val(branchBuy, k);
    const ck = val(fromCk, k);
    const ckIn = val(ckBuy, k);
    return { month: k, pos: sales, branch_buy: buy, from_ck: ck, ck_buy: ckIn, buy_pct: sales ? r2((buy / sales) * 100) : null, direct: r2(buy - ck), ck_margin: r2(ck - ckIn) };
  });
  return {
    id: 'value-flow', title: REPORTS['value-flow'].title, th: REPORTS['value-flow'].th, desc: REPORTS['value-flow'].desc, vat: 'ก่อน VAT', range,
    has_pos: pos.size > 0,
    charts: [{
      id: 'flow', title: 'มูลค่าไหลทั้งบริษัท รายเดือน', type: 'groupbar', unit: 'baht', drill: false,
      labels: months,
      datasets: [
        { label: 'ยอดขายหน้าร้าน (POS)', values: rows.map((x) => x.pos) },
        { label: 'สาขาซื้อของรวม', values: rows.map((x) => x.branch_buy) },
        { label: 'สาขาซื้อจากครัวกลาง', values: rows.map((x) => x.from_ck) },
        { label: 'ครัวกลางซื้อเข้า', values: rows.map((x) => x.ck_buy) },
      ],
      table: rows,
      note: pos.size ? null : 'ยังไม่มียอดขายหน้าร้าน: อัปโหลดไฟล์ POS เพื่อให้แท่งแรกและ % มีค่า',
    }],
  };
}

module.exports = { REPORTS, CATEGORIES, catalog, report, table, drill, filters, valueFlow, stageOf, buyerOf, priceMoves, _parseRange: parseRange };
