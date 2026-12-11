// Pure-function tests for KSS Dashboard 2.0 (no database needed). Run: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const chase = require('../lib/v2/chase')._internals;
const line = require('../lib/v2/line')._internals;
const store = require('../lib/v2/store')._internals;

const today = '2026-12-11';
const po = (o) => ({ channel: 'supplier', doc_no: 'PO1', outlet_id: 1, supplier: 'หมูดี', status: 'APPROVED', order_date: '2026-12-05', due_date: '2026-12-08', amount: 1000, unit_price: 50, qty_ordered: 20, uom: 'kg', item_name: 'หมู', ...o });

test('receiving: late approved PO with no receipt is chased, one item per PO', () => {
  const out = chase.detectReceiving([po({}), po({ amount: 500 }), po({ doc_no: 'PO2', due_date: '2026-12-12' }), po({ doc_no: 'PO3', received_date: '2026-12-08' })], today);
  assert.equal(out.length, 1);
  assert.equal(out[0].item_key, 'po:PO1');
  assert.equal(out[0].amount, 1500);
  assert.match(out[0].detail, /เลยมา 3 วัน/);
});

test('short: received less than ordered worth 100 baht or more', () => {
  const lines = [po({ received_date: '2026-12-10', qty_received: 15 }), po({ doc_no: 'PO2', received_date: '2026-12-10', qty_received: 19.9 }), po({ doc_no: 'PO3', received_date: '2026-12-10', qty_received: 19, unit_price: 50 })];
  const out = chase.detectShort(lines, today);
  assert.deepEqual(out.map((x) => x.item_key), ['short:PO1']);
  assert.equal(out[0].amount, 250);
});

test('count: outlets past the cycle are chased, nothing when the company never counts', () => {
  const outlets = [{ id: 1, name: 'สยาม', active: true }, { id: 2, name: 'อโศก', active: true }, { id: 3, name: 'ปิดแล้ว', active: false }];
  assert.deepEqual(chase.detectCount(outlets, [], today, 7), []);
  const out = chase.detectCount(outlets, [{ outlet_id: 1, count_date: '2026-12-09' }, { outlet_id: 2, count_date: '2026-11-20' }], today, 7);
  assert.deepEqual(out.map((x) => x.outlet_id), [2]);
});

test('approval: pending POs grouped per document', () => {
  const out = chase.detectApproval([po({ status: 'PENDING' }), po({ status: 'PENDING', amount: 200 }), po({ doc_no: 'PO9' })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].amount, 1200);
});

test('price: jump over the median of the last 60 days', () => {
  const hist = ['2026-11-01', '2026-11-10', '2026-11-20'].map((d, i) => po({ doc_no: 'H' + i, order_date: d, unit_price: 100 }));
  const out = chase.detectPrice([...hist, po({ doc_no: 'NEW', order_date: '2026-12-10', unit_price: 115 }), po({ doc_no: 'OK', order_date: '2026-12-10', unit_price: 105 })], today, 10);
  assert.equal(out.length, 1);
  assert.match(out[0].item_key, /NEW/);
});

test('questionFrom: mention of the bot or its name starts a question', () => {
  const ev = { message: { text: '@โชโกะ ยอดซื้อหมูเท่าไร', mention: { mentionees: [{ isSelf: true, index: 0, length: 6 }] } } };
  assert.equal(line.questionFrom(ev, 'โชโกะ'), 'ยอดซื้อหมูเท่าไร');
  assert.equal(line.questionFrom({ message: { text: 'โชโกะ, สาขาไหนซื้อเยอะสุด' } }, 'โชโกะ'), 'สาขาไหนซื้อเยอะสุด');
  assert.equal(line.questionFrom({ message: { text: 'กินข้าวยัง' } }, 'โชโกะ'), null);
});

test('inHours: normal and overnight windows', () => {
  assert.equal(line.inHours({ work_start: 9, work_end: 20 }, 9), true);
  assert.equal(line.inHours({ work_start: 9, work_end: 20 }, 20), false);
  assert.equal(line.inHours({ work_start: 22, work_end: 4 }, 1), true);
  assert.equal(line.inHours({ work_start: 22, work_end: 4 }, 12), false);
});

test('composeRound: tags the right people and the boss after the escalation time', () => {
  const now = Date.parse('2026-12-11T05:00:00Z');
  const items = [
    { id: 1, job: 'approval', job_label: 'PO รออนุมัติ', outlet_id: 2, outlet_name: 'อโศก', title: 'PO A', first_seen_at: '2026-12-09T00:00:00Z', chase_count: 2 },
    { id: 2, job: 'receiving', job_label: 'ยังไม่กดรับของ', outlet_id: 3, outlet_name: 'บางนา', title: 'PO B', first_seen_at: '2026-12-11T04:00:00Z', chase_count: 0 },
  ];
  const members = [
    { line_user_id: 'Uapp', role: 'approver', outlets: [] },
    { line_user_id: 'Uboss', role: 'boss', outlets: [] },
    { line_user_id: 'Umgr', role: 'manager', outlets: [2] },
  ];
  const r = line.composeRound({ items, members, vg: { mode: 'all' }, settings: { bot_name: 'โชโกะ', escalate_after_hours: 24 }, now });
  assert.deepEqual(r.escalated, [1]);
  assert.deepEqual(r.sentIds, [1, 2]);
  const subs = Object.values(r.message.substitution).map((s) => s.mentionee.userId);
  assert.deepEqual(subs.sort(), ['Uapp', 'Uboss']);
  assert.match(r.message.text, /ยังไม่มีผู้จัดการสาขาลงทะเบียน/);
});

test('composeRound: outlet-mode group tags its manager without an outlet match', () => {
  const items = [{ id: 5, job: 'short', job_label: 'รับของไม่ครบ', outlet_id: 9, outlet_name: 'X', title: 'PO C', first_seen_at: new Date().toISOString(), chase_count: 0 }];
  const r = line.composeRound({ items, members: [{ line_user_id: 'Um', role: 'manager', outlets: [] }], vg: { mode: 'outlet', outlet_id: 9 }, settings: {} });
  assert.equal(Object.keys(r.message.substitution).length, 1);
  assert.doesNotMatch(r.message.text, / · X/);
});

test('outlet names from FMH and POS meet on one key', () => {
  assert.equal(store.outletKey('สาขา สยาม'), store.outletKey('สยาม'));
  assert.equal(store.looksLikeCk('ครัวกลาง บางนา'), true);
  assert.equal(store.looksLikeCk('สาขา บางนา'), false);
});
