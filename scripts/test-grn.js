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
  po('PO-1', { supplier: 'ครัวกลาง', do_date: '2026-11-29', do_number: 'DO-1', requested_delivery_date: '2026-11-29', po_total: 15000 }),
  // DO issued the evening before a delivery due today → not yet (counts from the later date)
  po('PO-1b', { supplier: 'ครัวกลาง', do_date: '2026-11-29', do_number: 'DO-1b', requested_delivery_date: '2026-11-30' }),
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

check('DO from the CK: counts from the DO date, labelled ครัวกลาง', by['PO-1'] && by['PO-1'].basis === 'do' && by['PO-1'].age_days === 1 && /ครัวกลางออกใบส่งของแล้ว/.test(by['PO-1'].detail), JSON.stringify(by['PO-1']));
check('DO today: not yet late', !by['PO-2']);
check('DO issued before the delivery date: counts from the delivery date, not the DO', !by['PO-1b']);
check('another branch received the same delivery: counts, at least สูง', by['PO-4'] && by['PO-4'].basis === 'peer' && by['PO-4'].severity === 'สูง' && /สาขาอื่นรับ/.test(by['PO-4'].detail), JSON.stringify(by['PO-4']));
check('no evidence: due date + grace day, says it is based on the due date', by['PO-5'] && by['PO-5'].basis === 'due' && /อิงวันนัดส่ง/.test(by['PO-5'].detail), JSON.stringify(by['PO-5']));
check('≥ ฿10,000 with a DO is วิกฤต', by['PO-1'] && by['PO-1'].severity === 'วิกฤต');
check('only the due date as evidence: never above กลาง, even at ≥ ฿10,000', by['PO-5'] && by['PO-5'].severity === 'กลาง', JSON.stringify(by['PO-5']));
check('only the due date: stays กลาง however long', alerts.notReceived(rows, { today: '2026-12-10', grace: 1 }).branch.find((f) => f.key === 'PO-5').severity === 'กลาง');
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
check('ranking: one row per branch; due-date POs counted apart', rk.length === 2 && rk.find((x) => x.branch === 'สาขา อโศก').count === 0 && rk.find((x) => x.branch === 'สาขา อโศก').weak === 1, JSON.stringify(rk));
check('ranking: a branch with evidence comes before one with only due-date POs', rk[0].branch === 'สาขา สยาม' && rk[0].worst === 'วิกฤต' && rk[0].count === 2, JSON.stringify(rk[0]));

// LINE card: executives (several branches) get the ranking; a branch group gets its POs
const items = branch.map((f) => ({ ...f, watcher: 'grn', rank: f.impact, is_active: 1 }));
const exec = line.digestMessages(items, { today, open: items, company: 'ร้านเดโม' });
const execText = JSON.stringify(exec);
check('executives card ranks branches, due-date POs shown apart', /1\. สาขา สยาม/.test(execText) && /ค้างนานสุด/.test(execText) && /อิงวันนัดส่งอีก 1 ใบ/.test(execText), execText.slice(0, 300));
const mine = items.filter((r) => r.branch === 'สาขา สยาม');
const br = JSON.stringify(line.digestMessages(mine, { today, open: mine, company: 'ร้านเดโม' }));
const oneBranch = JSON.stringify(line.digestMessages(mine, { today, open: mine, company: 'ร้านเดโม', byBranch: true }));
check('a group not limited to branches gets the ranking even when only one branch is waiting', /1\. สาขา สยาม/.test(oneBranch) && /ค้างนานสุด/.test(oneBranch) && /· วิกฤต/.test(oneBranch), oneBranch.slice(0, 300));
check('a branch group\'s PO row says why it counts (DO, Thai date) and how bad', /ครัวกลางออกใบส่งของแล้ว \(DO-1 29 พ\.ย\.\)/.test(br) && /PO-1 · ครัวกลาง/.test(br) && /ค้าง 1 วัน · วิกฤต/.test(br), br.slice(0, 600));
check('branch group card lists its own POs', /PO-1/.test(br) && /PO-4/.test(br) && !/1\. สาขา/.test(br), br.slice(0, 300));

// FMH's empty dates (1970-01-01) never become a 20,795-day-old document
const fcClean = require('../lib/fmhCache').cleanDates([{ grn_date: '1970-01-01T00:00:00Z', do_date: '0000-00-00', order_date: '2026-11-20', note: '1970-01-01' }])[0];
check('FMH empty dates are blanked when read/written; other fields untouched', fcClean.grn_date === null && fcClean.do_date === null && fcClean.order_date === '2026-11-20' && fcClean.note === '1970-01-01');
const epochRows = [{ po_number: 'PO-E', order_status: 'RECEIVED', grn_number: 'GRN-E', grn_date: '1970-01-01', requested_delivery_date: '2026-11-01', order_date: '2026-10-28', supplier: 'Siam Canadian', branch: 'คลังสินค้า', po_total: 940000 }];
const st = alerts.staleDocs(epochRows, { today, days: 7, doc: 'po_number', done: 'grn', kind: 'PO', afterStepOnly: true });
check('received PO with a 1970 GRN date: aged from the due date and says so', st.length === 1 && st[0].age_days === 29 && /ไม่มีวันที่รับของ อิงวันนัดส่ง/.test(st[0].detail), JSON.stringify(st));
const nr = alerts.notReceived(epochRows, { today, grace: 1 });
check('a 1970 GRN date is not a receipt date (no 20,795-day ages anywhere)', ![...nr.branch, ...nr.supplier].some((f) => f.age_days > 3650), JSON.stringify(nr));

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
      check('new watchers start switched off for LINE (no surprise pushes)', s.grn.line === false && s.grn.grace_days === 1);
    }
    // a real company whose purchase rows did not refresh last night: no chasing on old rows
    const [ins] = await pool.query(`INSERT INTO companies (name, status, plan_tier, data_source) VALUES ('GRNTEST stale', 'active', 'starter', 'fmh')`);
    const cid = ins.insertId;
    try {
      const fc = require('../lib/fmhCache');
      await pool.query(`INSERT INTO fmh_report_cache (company_id, cache_key, data_json, row_count, synced_at) VALUES (?, 'purchase-analysis', ?, ?, NOW() - INTERVAL 3 DAY)`, [cid, JSON.stringify(rows), rows.length]).catch(async () => {
        await fc.saveCache ? fc.saveCache(cid, 'purchase-analysis', null, rows) : null;
      });
      const r = await alerts.evaluate(cid, 'grn', today);
      check('rows older than a day: findings kept for the widget but marked stale, with when', r.stale === true && /ยังไม่อัปเดต/.test(r.note) && r.findings.length > 0 && r.findings[0].as_of, JSON.stringify({ stale: r.stale, note: r.note, n: r.findings.length }));
      await pool.query(`UPDATE fmh_report_cache SET synced_at = NOW() WHERE company_id = ?`, [cid]);
      const r2 = await alerts.evaluate(cid, 'grn', today);
      check('fresh rows: not stale', r2.stale === false && r2.findings.length > 0);
      await alerts.saveSettings(cid, { grn: { line: true } });
      await pool.query(`UPDATE fmh_report_cache SET synced_at = NOW() - INTERVAL 3 DAY WHERE company_id = ?`, [cid]);
      const cur = await line.current(cid, { lineOnly: true });
      check('LINE leaves out a stale topic and says why', !cur.items.some((x) => x.watcher === 'grn') && cur.notes.some((n) => /ยังไม่อัปเดต/.test(n)), JSON.stringify(cur.notes));
      check('the held-back topic is listed with when the data is from', cur.paused.length === 1 && cur.paused[0].key === 'grn' && cur.paused[0].as_of, JSON.stringify(cur.paused));
      const st = await line.statusFor(cid, { watchers: null, branches: null });
      check('"สถานะ" in a group says the topic is paused today, never just "nothing wrong"', /สาขายังไม่กดรับของ: งดวันนี้ ข้อมูล FMH ล่าสุด/.test(st) && !/^[^\n]*: ไม่มีเรื่องผิดปกติ$/m.test(st.split('\n')[0]), st);
      const card = JSON.stringify(line.digestMessages([], { today, open: [], paused: cur.paused }));
      check('the card says it too', /งดวันนี้/.test(card) && /ในหัวข้อที่ตรวจได้/.test(card), card.slice(0, 300));
      const st2 = await line.statusFor(cid, { watchers: ['price'], branches: null });
      check('a group not receiving that topic is not told about it', !/งดวันนี้/.test(st2), st2);
    } finally {
      await pool.query(`DELETE FROM companies WHERE id = ?`, [cid]);
    }
    await pool.end();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
