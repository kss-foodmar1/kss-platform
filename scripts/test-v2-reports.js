// Dashboard 2.0 report logic (lib/v2Reports.js) without a database.
//   node scripts/test-v2-reports.js
const V2 = require('../lib/v2Reports');
let pass = 0;
let fail = 0;
const check = (name, ok, info) => { if (ok) { pass++; console.log('PASS  ' + name); } else { fail++; console.log('FAIL  ' + name + (info ? '  ' + JSON.stringify(info) : '')); } };

const s = V2.stageOf;
check('DO without GRN is Awaiting GRN', s({ order_status: 'DISPATCHED', do_number: 'DO-1' }).includes('Awaiting GRN'));
check('DISPATCHED alone is Awaiting GRN', s({ order_status: 'DISPATCHED' }).includes('Awaiting GRN'));
check('APPROVED without DO is Awaiting DO', s({ order_status: 'APPROVED' }).includes('Awaiting DO'));
check('GRN without invoice is received, not invoiced', s({ order_status: 'RECEIVED', do_number: 'D', grn_number: 'G' }).startsWith('รับของแล้ว'));
check('a GRN date of 1970 is no GRN', s({ order_status: 'DISPATCHED', do_number: 'D', grn_date: '1970-01-01' }).includes('Awaiting GRN'));
check('cancelled wins', s({ order_status: 'CANCELLED', do_number: 'D' }) === 'ยกเลิก');
check('completed wins over missing GRN', s({ order_status: 'COMPLETED' }) === 'ปิดแล้ว');

check('buyer is the customer outlet when FMH sends one', V2.buyerOf({ customer: 'PASTA AMA', customer_outlet: 'ศาลาแดง' }) === 'ศาลาแดง');
check('buyer with no outlet says so', V2.buyerOf({ customer: 'PASTA AMA' }) === 'PASTA AMA (ไม่ระบุสาขา)');
check('no DO, past the delivery date: waiting for the branch', s({ order_status: 'APPROVED', requested_delivery_date: '2026-12-10' }, '2026-12-19').includes('Awaiting GRN'));
check('no DO, delivery date still ahead: waiting for delivery', s({ order_status: 'APPROVED', requested_delivery_date: '2026-12-25' }, '2026-12-19').includes('Awaiting DO'));

// FMH's previous price crosses suppliers; ours must not.
const rows = [
  { product: 'ถุง 12x18', supplier: 'SCE', uom: 'PACK', order_date: '2026-11-24', unit_price: 44.86 },
  { product: 'ถุง 12x18', supplier: 'PASTA AMA', uom: 'PACK', order_date: '2026-11-27', unit_price: 49 },
  { product: 'ถุง 12x18', supplier: 'SCE', uom: 'PACK', order_date: '2026-12-03', unit_price: 44.86 },
  { product: 'ถุง 12x18', supplier: 'PASTA AMA', uom: 'PACK', order_date: '2026-12-05', unit_price: 49 },
  { product: 'กุ้ง', supplier: 'ทะเลสด', uom: 'kg', order_date: '2026-11-20', unit_price: 300 },
  { product: 'กุ้ง', supplier: 'ทะเลสด', uom: 'kg', order_date: '2026-12-10', unit_price: 345 },
];
const moves = V2.priceMoves(rows);
const bag = moves.filter((m) => m.label.startsWith('ถุง'));
check('switching supplier is not a price rise', bag.every((m) => m.pct === 0), bag);
const shrimp = moves.find((m) => m.label.startsWith('กุ้ง'));
check('same supplier rise is measured (+15%)', shrimp && Math.round(shrimp.pct) === 15, shrimp);

const r = V2._parseRange({ start: '2026-12-10', end: '2026-12-01' });
check('reversed range is put right', r.start === '2026-12-01' && r.end === '2026-12-10');
check('bad dates fall back to the default 30 days', /^\d{4}-\d{2}-\d{2}$/.test(V2._parseRange({ start: 'x' }).start));

const cat = V2.catalog();
check('three categories, seven reports', cat.length === 3 && cat.reduce((n, c) => n + c.reports.length, 0) === 7);
check('every chart Sukit picked is there', ['by-branch', 'by-category', 'by-supplier', 'top-products'].every((id) => cat[0].reports.find((x) => x.id === 'purchase-analysis').charts.some((c) => c.id === id)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
