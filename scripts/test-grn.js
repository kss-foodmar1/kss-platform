// "สาขายังไม่กดรับของ" (lib/alerts.js grn / late): which POs count against a branch, on what
// evidence, and how the executives' LINE card ranks branches. No DB needed for the rule checks;
// the settings check needs the DB in the env (DB_HOST …).
//   node scripts/test-grn.js
const alerts = require('../lib/alerts');
const line = require('../lib/line');

let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };

const today = '2026-11-30';
const po = (no, o) => ({ po_number: no, order_status: 'APPROVED', supplier: 'ผักสด จำกัด', branch: 'สาขา สยาม', requested_delivery_date: '2026-11-28', order_date: '2026-11-25', po_total: 1000, ...o });
const rows = [
  // 1) a DO from the CK yesterday, not received → counts from the DO date
  po('PO-1', { supplier: 'ครัวกลาง', do_date: '2026-11-29', do_number: 'DO-1', requested_delivery_date: '2026-11-30' }),
  // DO today → not yet (the branch still has today)
  po('PO-2', { supplier: 'ครัวกลาง', do_date: '2026-11-30', do_number: 'DO-2' }),
  // 2) same supplier + same delivery date: บางนา received, สยาม did not
  po('PO-3', { supplier: 'หมูดี', requested_delivery_date: '2026-11-29', branch: 'สาขา บางนา', grn_date: '2026-11-29', grn_number: 'GRN-3', order_status: 'RECEIVED' }),
  po('PO-4', { supplier: 'หมูดี', requested_delivery_date: '2026-11-29', branch: 'สาขา สยาม' }),
  // 3) only one branch ordered, no DO: due date + 1 grace day
  po('PO-5', { supplier: 'น้ำแข็ง', requested_delivery_date: '2026-11-28', branch: 'สาขา อโศก', po_total: 12000 }),
  po('PO-6', { supplier: 'น้ำแข็ง2', requested_delivery_date: '2026-11-29', branch: 'สาขา อโศก' }), // within grace
  // 4) every branch on the route waiting → supplier late, not the branches
  po('PO-7', { supplier: 'ไข่ไก่', requested_delivery_date: '2026-11-27', branch: 'สาขา สยาม' }),
  po('PO-8', { supplier: 'ไข่ไก่', requested_delivery_date: '2026-11-27', branch: 'สาขา บางนา' }),
  // never counted
  po('PO-9', { order_status: 'CANCELLED' }),
  po('PO-10', { order_status: 'PENDING' }),
  po('PO-11', { grn_number: 'GRN-11', grn_date: '2026-11-28', order_status: 'RECEIVED' }),
  // two lines, one received: the PO is received
  po('PO-12', { supplier: 'แป้ง', requested_delivery_date: '2026-11-20' }), po('PO-12', { supplier: 'แป้ง', requested_delivery_date: '2026-11-20', grn_date: '2026-11-20' }),
];
const { branch, supplier } = alerts.notReceived(rows, { today, grace: 1 });
const by = Object.fromEntries(branch.map((f) => [f.key, f]));

check('DO from the CK: counts from the DO date, labelled ครัวกลาง', by['PO-1'] && by['PO-1'].basis === 'do' && by['PO-1'].age_days === 1 && /ครัวกลางส่งแล้ว/.test(by['PO-1'].detail), JSON.stringify(by['PO-1']));
check('DO today: not yet late', !by['PO-2']);
check('another branch received the same delivery: counts, at least สูง', by['PO-4'] && by['PO-4'].basis === 'peer' && by['PO-4'].severity === 'สูง' && /สาขาอื่นรับ/.test(by['PO-4'].detail), JSON.stringify(by['PO-4']));
check('no evidence: due date + grace day, says it is based on the due date', by['PO-5'] && by['PO-5'].basis === 'due' && /อิงวันนัดส่ง/.test(by['PO-5'].detail), JSON.stringify(by['PO-5']));
check('≥ ฿10,000 is วิกฤต', by['PO-5'] && by['PO-5'].severity === 'วิกฤต');
check('inside the grace day: not yet', !by['PO-6']);
check('a whole route waiting goes to the supplier list, not the branches', !by['PO-7'] && !by['PO-8'] && supplier.length === 1 && supplier[0].branch === '' && /2 สาขา/.test(supplier[0].detail), JSON.stringify(supplier));
check('cancelled, pending and received POs never count', !by['PO-9'] && !by['PO-10'] && !by['PO-11']);
check('a PO with any received line is received', !by['PO-12']);
check('a new day still not received changes sig (sent again each morning)',
  alerts.notReceived(rows, { today: '2026-12-01', grace: 1 }).branch.find((f) => f.key === 'PO-1').sig !== by['PO-1'].sig);
check('4+ days is วิกฤต', alerts.notReceived(rows, { today: '2026-12-03', grace: 1 }).branch.find((f) => f.key === 'PO-1').severity === 'วิกฤต');
check('grace 0: due date passed yesterday counts today', !!alerts.notReceived(rows, { today, grace: 0 }).branch.find((f) => f.key === 'PO-6'));

// ranking: worst branch first
const rk = alerts.branchRanking(branch);
check('ranking: one row per branch with count, oldest, value', rk.length === 2 && rk.every((x) => x.count >= 1 && x.oldest >= 1), JSON.stringify(rk));
check('ranking: the branch with a วิกฤต PO comes first', rk[0].branch === 'สาขา อโศก' && rk[0].worst === 'วิกฤต', JSON.stringify(rk[0]));

// LINE card: executives (several branches) get the ranking; a branch group gets its POs
const items = branch.map((f) => ({ ...f, watcher: 'grn', rank: f.impact, is_active: 1 }));
const exec = line.digestMessages(items, { today, open: items, company: 'ร้านเดโม' });
const execText = JSON.stringify(exec);
check('executives card ranks branches', /1\. สาขา อโศก/.test(execText) && /ค้างนานสุด/.test(execText), execText.slice(0, 300));
const mine = items.filter((r) => r.branch === 'สาขา สยาม');
const br = JSON.stringify(line.digestMessages(mine, { today, open: mine, company: 'ร้านเดโม' }));
check('branch group card lists its own POs', /PO-1/.test(br) && /PO-4/.test(br) && !/1\. สาขา/.test(br), br.slice(0, 300));

// PO watcher keeps only "received, not closed"
const poFind = require('../lib/alerts').WATCHERS.po;
check('PO watcher name is about closing, not receiving', /ยังไม่ปิด/.test(poFind.name) && /รับของแล้ว/.test(poFind.name));

check('every LINE topic says what it shows, who it is for, and has a sample', alerts.ORDER.every((k) => alerts.ABOUT[k] && alerts.ABOUT[k].sees && alerts.ABOUT[k].who && (alerts.ABOUT[k].sample || []).length));

(async () => {
  if (process.env.DB_HOST) {
    const pool = require('../db/pool');
    const [[c]] = await pool.query(`SELECT id FROM companies ORDER BY id LIMIT 1`);
    if (c) {
      const s = await alerts.settings(c.id);
      check('new watchers start switched off for LINE (no surprise pushes)', s.grn.line === false && s.late.line === false && s.grn.grace_days === 1);
    }
    await pool.end();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
