// Alert widgets ("ตัวเตือน"). An analysis widget answers "what happened and
// why" over any range the user picks; an alert widget answers "what needs
// attention today" over a fixed window that suits the signal (yesterday vs the
// usual, or the last complete month for signals that only exist monthly).
//
// Each watcher reads report rows the app already caches and returns findings.
// Findings are kept in alert_events, so the same rows feed the dashboard
// widget (report source "watch-*") and the LINE digest (lib/line.js): the
// number in the LINE card is the number on the screen.
//
// A finding lasts while the watcher keeps finding it. sig is how bad it is
// now; LINE re-sends a finding only when sig changes (new, or worse).
const pool = require('../db/pool');

const DAY = 86400000;
// Asia/Bangkok calendar day, whatever the server's timezone.
const { bkkToday } = require('./bkkDate');
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;
const HISTORY_DAYS = 14;
const TH_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const monthTh = (iso) => { const [y, m] = String(iso || '').split('-'); return m ? `${TH_MONTH[Number(m) - 1]} ${Number(y) + 543}` : String(iso || ''); };

// A cache built on an earlier Bangkok day.
const staleDay = (c) => !c.syncedAt || new Date(new Date(c.syncedAt).getTime() + 7 * 3600000).toISOString().slice(0, 10) < bkkToday();

async function companyInfo(companyId) {
  const [[c]] = await pool.query(`SELECT data_source FROM companies WHERE id = ?`, [companyId]);
  return c || {};
}
// Cached rows only. A demo company builds on demand; a real one never pulls
// from FMH here (quota) — the nightly sync fills the cache for alert widgets
// through the watcher source's `inputs`.
async function rowsOf(companyId, source) {
  const fc = require('./fmhCache');
  const c0 = await fc.getCached(companyId, source, null);
  // Archived history (lib/fmhArchive.js) keeps the last status a document had while in the API window;
  // a watcher is about now, so it reads the API rows only — an old archived "received, not closed" PO
  // must not alert forever.
  const c = c0 && { ...c0, data: (c0.data || []).filter((r) => !r._arch) };
  const demo = (await companyInfo(companyId)).data_source === 'demo';
  // Generated demo data moves with the calendar: yesterday's cache has no "yesterday".
  if (c && c.data && c.data.length && !(demo && staleDay(c))) return c.data;
  if (demo) {
    try { return (await fc.syncOne(companyId, source, null)).data || []; } catch (err) { console.error(`alerts: ${source} build failed:`, err.message); }
  }
  return c ? c.data || [] : [];
}

// The same PO list the Dashboard's "Awaiting GRN" report reads (one row per PO, current DO/GRN dates),
// reshaped for notReceived(). Real companies only, and only when it has rows: otherwise the callers
// fall back to purchase-analysis. This keeps LINE and the Dashboard on one set of numbers.
async function poHistoryRows(companyId) {
  if ((await companyInfo(companyId)).data_source === 'demo') return [];
  const c = await require('./fmhCache').getCached(companyId, 'po-history', null);
  return ((c && c.data) || []).filter((r) => !r._arch && r.order_number).map((r) => ({ ...r, po_number: r.order_number, po_total: r.po_total || r.grand_total || r.subtotal || r.total }));
}

// How fresh the purchase rows are. A real company's rows come from the 01:00 sync; if that failed,
// chasing branches on yesterday's rows would blame ones that have since received. Demo data rebuilds.
const STALE_HOURS = 26;
async function purchaseFreshness(companyId, source = 'purchase-analysis') {
  if ((await companyInfo(companyId)).data_source === 'demo') return { stale: false, as_of: '' };
  const c = await require('./fmhCache').getCached(companyId, source, null);
  const at = c && c.syncedAt ? new Date(c.syncedAt).getTime() : 0;
  if (!at) return { stale: true, as_of: '' };
  const b = new Date(at + 7 * 3600000).toISOString();
  const as_of = `${Number(b.slice(8, 10))} ${TH_MONTH[Number(b.slice(5, 7)) - 1]} ${b.slice(11, 16)}`;
  return { stale: Date.now() - at > STALE_HOURS * 3600000, as_of };
}

// ---------- watchers ----------
// detect(companyId, settings, today) → { findings: [...], note }
// A finding: { key, sig, severity, impact, period, branch, subject, detail, change_pct }
const SKIP_STATUS = /CANCEL|REJECT|DRAFT|VOID/i;

const WATCHERS = {
  // Daily. Unit price on the latest order day vs the same product + supplier +
  // unit over the 90 days before. Different units are never compared.
  price: {
    key: 'price',
    source: 'watch-price',
    name: 'ราคาซื้อวัตถุดิบขึ้นผิดปกติ',
    cadence: 'รายวัน',
    defaults: { threshold: 10, min_impact: 300 },
    async detect(companyId, s, today) {
      const rows = (await rowsOf(companyId, 'purchase-analysis')).filter(
        (r) => r.order_date && num(r.qty) > 0 && num(r.price) > 0 && !SKIP_STATUS.test(r.order_status || '')
      );
      if (!rows.length) return { findings: [], note: 'ยังไม่มีข้อมูลใบสั่งซื้อ (FMH Purchase Analysis)' };
      // Each product's latest order day in the last 3 days (a supplier that
      // delivers every other day is still caught), against its own 90 days before.
      const yesterday = addDays(today, -1);
      const recentFrom = addDays(yesterday, -2);
      const lines = new Map();
      rows.forEach((r) => {
        const d = String(r.order_date).slice(0, 10);
        if (d > yesterday || d < addDays(recentFrom, -90)) return;
        const k = `${r.product_code || r.product_name}|${r.uom || ''}|${r.supplier || ''}`;
        if (!lines.has(k)) lines.set(k, []);
        lines.get(k).push({ r, d });
      });
      const groups = new Map();
      lines.forEach((ls, k) => {
        const day = ls.map((x) => x.d).filter((d) => d >= recentFrom).sort().pop();
        if (!day) return;
        const g = { r: null, day, cur: { q: 0, v: 0, branches: new Set() }, base: { q: 0, v: 0, n: 0 } };
        ls.forEach(({ r, d }) => {
          const q = num(r.qty), v = q * num(r.price);
          if (d === day) { g.cur.q += q; g.cur.v += v; g.cur.branches.add(r.branch || ''); g.r = r; }
          else if (d < day && d >= addDays(day, -90)) { g.base.q += q; g.base.v += v; g.base.n++; }
        });
        groups.set(k, g);
      });
      if (!groups.size) return { findings: [], note: 'ไม่มีใบสั่งซื้อในช่วง 3 วันล่าสุด' };
      const t = num(s.threshold) / 100, minImpact = num(s.min_impact);
      const findings = [];
      groups.forEach((g, k) => {
        if (!g.cur.q || g.base.n < 3 || !g.base.q) return;
        const cur = g.cur.v / g.cur.q, base = g.base.v / g.base.q;
        const change = cur / base - 1;
        const impact = (cur - base) * g.cur.q;
        if (change < t || impact < minImpact) return;
        const r = g.r;
        findings.push({
          key: k,
          sig: String(Math.floor((change * 100) / 5)), // re-send when it climbs another 5 points
          severity: change >= 0.25 || impact >= 5000 ? 'สูง' : 'กลาง',
          impact: round(impact),
          period: g.day,
          branch: [...g.cur.branches].filter(Boolean).join(', '),
          subject: `${r.product_name || r.product_code} · ${r.supplier || '-'}`,
          detail: `${round(cur, 2)} บาท/${r.uom || 'หน่วย'} (ปกติ ${round(base, 2)}) ซื้อ ${round(g.cur.q, 2)} ${r.uom || ''}`.trim(),
          change_pct: round(change * 100, 1),
        });
      });
      return { findings, note: '' };
    },
  },

  // Daily. A received PO should be closed (invoice → COMPLETED) soon after the GRN. Not yet
  // received is the branch's job and has its own watcher (grn), so each list has one owner.
  po: {
    key: 'po',
    source: 'watch-po',
    name: 'PO รับของแล้ว ยังไม่ปิด',
    cadence: 'รายวัน',
    digest: 'summary',
    defaults: { days: 7 },
    async detect(companyId, s, today) {
      const rows = await rowsOf(companyId, 'purchase-analysis');
      if (!rows.length) return { findings: [], note: 'ยังไม่มีข้อมูลใบสั่งซื้อ (FMH Purchase Analysis)' };
      return { findings: staleDocs(rows, { today, days: num(s.days) || 7, doc: 'po_number', done: 'grn', kind: 'PO', afterStepOnly: true }), note: '' };
    },
  },

  // Daily. The CK's sales orders: a DO soon after the delivery date, then closed.
  so: {
    key: 'so',
    source: 'watch-so',
    name: 'SO ครัวกลางค้างไม่ปิด',
    cadence: 'รายวัน',
    digest: 'summary',
    defaults: { days: 7 },
    async detect(companyId, s, today) {
      const rows = await rowsOf(companyId, 'sales-analysis');
      if (!rows.length) return { findings: [], note: 'ยังไม่มีข้อมูลใบขายของครัวกลาง (FMH Sales Analysis)' };
      return { findings: staleDocs(rows, { today, days: num(s.days) || 7, doc: 'so_number', done: 'do', kind: 'SO' }), note: '' };
    },
  },

  // Monthly by nature: the branch purchase audit only means something over a
  // whole month. Same rule as the audit widgets ("ควรตรวจ").
  ck: {
    key: 'ck',
    source: 'watch-ck',
    name: 'สาขาซื้อจากครัวกลางน้อยผิดปกติ',
    cadence: 'รายเดือน',
    defaults: {},
    async detect(companyId) {
      const fc = require('./fmhCache');
      const ck = require('./ckAudit');
      let rows = null;
      const cached = await fc.getCached(companyId, 'ck-audit', null);
      const demo = (await companyInfo(companyId)).data_source === 'demo';
      if (cached && cached.data && cached.data.length && !(demo && staleDay(cached))) rows = cached.data;
      else { const b = await ck.buildFor(companyId, 'ck-audit'); rows = (b && b.rows) || []; }
      const latest = rows.filter((r) => r.is_latest);
      if (!latest.length) {
        let note = 'ต้องมียอดขาย POS และยอดขายจากครัวกลางใน FMH';
        try {
          const o = await ck.overview(companyId);
          note = !o.has_pos && !o.has_ck ? 'ยังไม่มีทั้งยอดขาย POS และยอดขายจากครัวกลาง'
            : !o.has_pos ? 'ยังไม่มียอดขาย POS (อัปโหลดไฟล์ POS ในหน้า Admin)'
            : !o.has_ck ? 'ยังไม่มียอดขายจากครัวกลาง (FMH Sales Analysis)'
            : 'ช่วงเวลาที่ POS กับครัวกลางทับกันยังไม่พอจะเทียบ';
        } catch (e) { /* keep the generic note */ }
        return { findings: [], note: `ยังไม่มีข้อมูลตรวจสาขา: ${note}` };
      }
      const findings = latest.filter((r) => r.status === 'ควรตรวจ').map((r) => ({
        key: r.branch,
        sig: `${r.month}|${r.low_streak}`,
        severity: r.low_streak >= 4 || (r.vs_median !== null && r.vs_median < 70) ? 'สูง' : 'กลาง',
        // What the branch would have bought from the CK at the median share.
        impact: round(Math.max(0, ((num(r.median_pct) - num(r.ck_pct)) / 100) * num(r.pos_sales))),
        period: monthTh(r.month),
        branch: r.branch,
        subject: r.branch,
        detail: `ซื้อจากครัวกลาง ${round(num(r.ck_pct), 1)}% ของยอดขาย (ค่ากลางสาขาอื่น ${round(num(r.median_pct), 1)}%) · ต่ำกว่าเกณฑ์ ${r.low_streak} เดือนติดต่อกัน`,
        change_pct: r.vs_median === null ? null : round(num(r.vs_median) - 100, 1),
      }));
      return { findings, note: '' };
    },
  },

  // Daily. A branch should record the GRN on the day the goods arrive. FMH does not know the
  // arrival day, so the evidence is ranked: a DO (the CK's, or a supplier's in FMH) → another
  // branch received the same supplier's delivery on the same delivery date → the requested
  // delivery date plus a grace day. Where no branch at all has received a supplier's delivery,
  // the supplier is probably late: that goes to the `late` watcher, not against the branch.
  grn: {
    key: 'grn',
    source: 'watch-grn',
    name: 'สาขายังไม่กดรับของ',
    cadence: 'รายวัน',
    digest: 'branch',
    lineDefault: false,
    defaults: { grace_days: 1 },
    async detect(companyId, s, today) {
      const po = await poHistoryRows(companyId);
      const rows = po.length ? po : await rowsOf(companyId, 'purchase-analysis');
      if (!rows.length) return { findings: [], note: 'ยังไม่มีข้อมูลใบสั่งซื้อ (FMH Purchase Analysis)' };
      const f = await purchaseFreshness(companyId, po.length ? 'po-history' : 'purchase-analysis');
      const findings = notReceived(rows, { today, grace: Number.isFinite(Number(s.grace_days)) ? num(s.grace_days) : 1 }).branch.map((x) => ({ ...x, as_of: f.as_of }));
      return { findings, stale: f.stale, as_of: f.as_of, note: f.stale ? `ข้อมูลรับของยังไม่อัปเดต${f.as_of ? ` (ล่าสุด ${f.as_of})` : ''} — งดส่งหัวข้อนี้เข้า LINE จนกว่า sync FMH จะสำเร็จ` : '' };
    },
  },
  late: {
    key: 'late',
    source: 'watch-late',
    name: 'ซัพพลายเออร์อาจยังไม่ส่งของ',
    cadence: 'รายวัน',
    digest: 'summary',
    lineDefault: false,
    defaults: {}, // uses the grace day set on grn
    async detect(companyId, s, today) {
      const po = await poHistoryRows(companyId);
      const rows = po.length ? po : await rowsOf(companyId, 'purchase-analysis');
      if (!rows.length) return { findings: [], note: 'ยังไม่มีข้อมูลใบสั่งซื้อ (FMH Purchase Analysis)' };
      const g = (await settings(companyId)).grn;
      const f = await purchaseFreshness(companyId, po.length ? 'po-history' : 'purchase-analysis');
      const findings = notReceived(rows, { today, grace: Number.isFinite(Number(g.grace_days)) ? num(g.grace_days) : 1 }).supplier.map((x) => ({ ...x, as_of: f.as_of }));
      return { findings, stale: f.stale, as_of: f.as_of, note: f.stale ? `ข้อมูลรับของยังไม่อัปเดต${f.as_of ? ` (ล่าสุด ${f.as_of})` : ''} — งดส่งหัวข้อนี้เข้า LINE จนกว่า sync FMH จะสำเร็จ` : '' };
    },
  },
};

// ---------- not received yet (grn / late) ----------
const CK_RE = /ครัวกลาง|central\s*kitchen|commissary|\bck\b/i;
const RECEIVED_STATUS = /RECEIVED|INVOICED|COMPLETED/i;
// A real calendar day, or '' (FMH's empty dates come as 1970-01-01 / 0000-00-00).
const d10 = (v) => { const d = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= '2000-01-01' ? d : ''; };
function notReceived(rows, { today, grace = 1 }) {
  const pos = new Map();
  rows.forEach((r) => {
    if (!r.po_number || SKIP_STATUS.test(r.order_status || '') || /PENDING/i.test(r.order_status || '')) return;
    if (!pos.has(r.po_number)) pos.set(r.po_number, []);
    pos.get(r.po_number).push(r);
  });
  const docs = [...pos.entries()].map(([no, ls]) => {
    const r = ls[0];
    const grn = ls.map((x) => d10(x.grn_date)).filter(Boolean).sort()[0] || (ls.some((x) => x.grn_number) ? 'yes' : '');
    return {
      no, r, ls, received: !!grn || ls.every((x) => RECEIVED_STATUS.test(x.order_status || '')), grnDate: grn === 'yes' ? '' : grn,
      supplier: String(r.supplier || '').trim(), branch: String(r.branch || '').trim(), due: d10(r.requested_delivery_date || r.order_date),
      doDate: ls.map((x) => d10(x.do_date)).filter(Boolean).sort()[0] || '', doNo: (ls.find((x) => x.do_number) || {}).do_number || '',
      value: ls.reduce((t, x) => t + num(x.po_total || x.total), 0),
    };
  });
  // Who ordered from each supplier for each delivery date, and who has received it.
  const slot = new Map();
  docs.forEach((d) => {
    const k = `${d.supplier}|${d.due}`;
    if (!slot.has(k)) slot.set(k, []);
    slot.get(k).push(d);
  });
  const branch = [], supplier = [];
  docs.forEach((d) => {
    if (d.received || !d.due) return;
    const peers = slot.get(`${d.supplier}|${d.due}`).filter((x) => x !== d && x.branch !== d.branch);
    const peerGot = peers.filter((x) => x.received).map((x) => x.grnDate).filter(Boolean).sort();
    const ck = CK_RE.test(d.supplier);
    let basis, since, reason;
    // A DO is often issued the evening before (or when the order is taken): count from the later of
    // the DO date and the delivery date, so a branch is never chased before the truck can have come.
    if (d.doDate) { basis = 'do'; since = d.doDate > d.due ? d.doDate : d.due; reason = `${ck ? 'ครัวกลาง' : 'ซัพพลายเออร์'}ออกใบส่งของแล้ว (${d.doNo || 'DO'} ${d.doDate}${since !== d.doDate ? ` · นัดส่ง ${d.due}` : ''}) แต่ยังไม่กดรับ`; }
    else if (peers.some((x) => x.received)) { basis = 'peer'; since = peerGot[0] || d.due; reason = `สาขาอื่นรับของเจ้านี้แล้ว (วันที่ ${since}) แต่สาขานี้ยังไม่กดรับ`; }
    else if (peers.length && peers.every((x) => !x.received)) {
      // Every branch that ordered this delivery is waiting: the supplier has probably not come.
      const age = daysBetween(d.due, today);
      if (age < 1 + grace) return;
      supplier.push({ d, age });
      return;
    } else { basis = 'due'; since = d.due; reason = `เลยวันนัดส่ง (${d.due}) แล้วยังไม่กดรับ · อิงวันนัดส่ง ถ้าของยังไม่มาให้แจ้งจัดซื้อ`; }
    const age = daysBetween(since, today);
    if (age < (basis === 'due' ? 1 + grace : 1)) return;
    branch.push({
      key: d.no,
      sig: `${basis}|${age}`, // a new day still not received is sent again: the point is daily pressure
      // Only the due date as evidence: never above กลาง (the goods may simply not have come).
      severity: basis === 'due' ? 'กลาง' : age >= 4 || d.value >= 10000 ? 'วิกฤต' : age >= 2 || basis === 'peer' ? 'สูง' : 'กลาง',
      impact: round(d.value), age_days: age, period: since, branch: d.branch,
      subject: `${d.no} · ${d.supplier || '-'}`, detail: `${reason} · ค้าง ${age} วัน`, change_pct: null,
      basis, basis_label: basis === 'do' ? 'มีใบส่งของ (DO)' : basis === 'peer' ? 'สาขาอื่นรับแล้ว' : 'อิงวันนัดส่ง', supplier: d.supplier,
    });
  });
  // One finding per supplier delivery, listing the branches still waiting (no branch: it is not theirs).
  const bySlot = new Map();
  supplier.forEach(({ d, age }) => {
    const k = `${d.supplier}|${d.due}`;
    if (!bySlot.has(k)) bySlot.set(k, { d, age, branches: [], value: 0, pos: [] });
    const s = bySlot.get(k); s.branches.push(d.branch); s.value += d.value; s.pos.push(d.no);
  });
  const late = [...bySlot.entries()].map(([k, s]) => ({
    key: k, sig: `late|${s.age}`, severity: s.age >= 3 ? 'สูง' : 'กลาง', impact: round(s.value), age_days: s.age, period: s.d.due, branch: '',
    subject: `${s.d.supplier || '-'} · นัดส่ง ${s.d.due}`,
    detail: `ยังไม่มีสาขาไหนกดรับ (${s.branches.length} สาขา: ${s.branches.join(', ')}) · อาจยังไม่ได้ส่ง ให้จัดซื้อตามซัพพลายเออร์`,
    change_pct: null, pos: s.pos,
  }));
  return { branch, supplier: late };
}

// One row per branch from the open grn findings: what the executive group and the ranking widget show.
// Ranked on the POs with real evidence (a DO, or another branch received it); the ones known only
// from the due date are counted beside them (weak), so one doubtful PO cannot top the table.
const weakOf = (r) => r.basis === 'due' || /อิงวันนัดส่ง/.test(r.detail || '');
function branchRanking(items) {
  const by = new Map();
  items.forEach((r) => {
    const b = r.branch || '-';
    if (!by.has(b)) by.set(b, { branch: b, count: 0, weak: 0, value: 0, oldest: 0, worst: null });
    const x = by.get(b);
    x.value += Number(r.impact) || 0;
    if (weakOf(r)) { x.weak++; return; }
    x.count++; x.oldest = Math.max(x.oldest, Number(r.age_days) || 0);
    if (!x.worst || SEV_RANK[r.severity] < SEV_RANK[x.worst]) x.worst = r.severity;
  });
  const rank = (x) => (x.worst ? SEV_RANK[x.worst] : 9);
  return [...by.values()].map((x) => ({ ...x, worst: x.worst || 'กลาง', strong: !!x.worst }))
    .sort((a, b) => b.strong - a.strong || rank(a) - rank(b) || b.count - a.count || b.oldest - a.oldest || b.weak - a.weak);
}

// Documents (PO or SO) still not COMPLETED `days` after they should have
// moved: no GRN/DO `days` after the requested delivery date, or GRN/DO
// recorded `days` ago and still open. One finding per document.
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
function staleDocs(rows, { today, days, doc, done, kind, afterStepOnly = false }) {
  const docs = new Map();
  rows.forEach((r) => {
    const no = r[doc];
    if (!no || SKIP_STATUS.test(r.order_status || '')) return;
    if (!docs.has(no)) docs.set(no, []);
    docs.get(no).push(r);
  });
  const out = [];
  docs.forEach((ls, no) => {
    if (ls.every((r) => /COMPLETED/i.test(r.order_status || ''))) return;
    const r = ls[0];
    const step = done === 'grn' ? { num: 'grn_number', date: 'grn_date', label: 'GRN', verb: 'รับของ' } : { num: 'do_number', date: 'do_date', label: 'DO', verb: 'ส่งของ' };
    const stepDates = ls.map((x) => d10(x[step.date])).filter(Boolean).sort();
    const due = d10(r.requested_delivery_date) || d10(r.order_date);
    const stepNo = ls.some((x) => x[step.num]);
    let reason, since;
    if (!stepDates.length && stepNo) {
      // A GRN/DO number with no usable date: count from the due date and say so.
      reason = kind === 'PO' ? `${step.verb}แล้ว (ไม่มีวันที่${step.verb} อิงวันนัดส่ง) ยังไม่ปิด PO` : `${step.verb}แล้ว (ไม่มีวันที่ อิงวันนัดส่ง) ยังไม่ปิด ${kind}`; since = due;
    } else if (!stepDates.length) { if (afterStepOnly) return; reason = `ยังไม่บันทึก${step.verb} (${step.label})`; since = due; }
    else { reason = kind === 'PO' ? `${step.verb}แล้ว ยังไม่ปิด PO (บัญชี/เจ้าหนี้ตรวจปิด)` : `${step.verb}แล้ว ยังไม่ปิด ${kind}`; since = stepDates[stepDates.length - 1]; }
    if (!since) return;
    const age = daysBetween(since, today);
    if (age < days) return;
    const value = ls.reduce((t, x) => t + num(x.total || x.po_total || x.so_total), 0);
    out.push({
      key: no,
      sig: `${reason.slice(0, 20)}|${Math.floor(age / 7)}`, // reminded again each week it stays open
      // วิกฤต: open two months, or a month and ≥ ฿10k. สูง: past twice the threshold or ≥ ฿10k.
      severity: age >= 60 || (age >= Math.max(30, days * 4) && value >= 10000) ? 'วิกฤต' : age >= days * 2 || value >= 10000 ? 'สูง' : 'กลาง',
      impact: round(value),
      age_days: age,
      period: since,
      branch: kind === 'PO' ? r.branch || '' : '',
      subject: kind === 'PO' ? `${no} · ${r.supplier || '-'}` : `${no} · ${r.customer || '-'}`,
      detail: `${reason} มา ${age} วัน`,
      change_pct: null,
    });
  });
  return out;
}
const ORDER = ['price', 'grn', 'late', 'po', 'so', 'ck'];

// What each LINE topic shows, who it is for, and a made-up sample of its card, so an admin knows
// what ticking it will put in a group before ticking it. Every watcher must have one (test-grn checks).
const ABOUT = {
  price: {
    sees: 'วัตถุดิบที่ใบสั่งซื้อล่าสุดแพงกว่าราคาปกติ 90 วันของซัพพลายเออร์เดิม เกินเกณฑ์ที่ตั้งไว้ พร้อมเงินที่จ่ายเกิน',
    who: 'ผู้บริหารและจัดซื้อ',
    sample: [{ severity: 'สูง', head: 'อกไก่ · ไก่สด จำกัด', meta: 'สาขา สยาม · แพงขึ้น 18%', baht: 2450 }, { severity: 'กลาง', head: 'มะนาว · ผักสด จำกัด', meta: 'สาขา บางนา · แพงขึ้น 12%', baht: 380 }],
  },
  grn: {
    sees: 'PO ที่ของน่าจะมาถึงแล้วแต่สาขายังไม่กดรับ (ยังไม่มี GRN) ส่งซ้ำทุกเช้าจนกว่าจะกดรับ จัดอันดับสาขาจากใบที่มีหลักฐานชัด (มีใบส่งของ หรือสาขาอื่นรับแล้ว) ใบที่อิงแค่วันนัดส่งนับแยก',
    who: 'ผู้บริหาร (อันดับสาขา) และกลุ่มสาขา (เฉพาะใบของสาขาตัวเอง)',
    sample_rank: [{ severity: 'วิกฤต', branch: 'สาขา อโศก', count: 3, weak: 1, oldest: 4, baht: 18400 }, { severity: 'สูง', branch: 'สาขา สยาม', count: 2, weak: 0, oldest: 2, baht: 5200 }, { severity: '-', branch: 'สาขา บางนา', count: 0, weak: 1, oldest: 0, baht: 900 }],
    sample: [{ severity: 'สูง', head: 'PO-2911-0042 · ครัวกลาง', meta: 'ครัวกลางออกใบส่งของแล้ว (DO 29 พ.ย.) ยังไม่กดรับ · ค้าง 2 วัน', baht: 3200 }, { severity: 'สูง', head: 'PO-2911-0047 · หมูดี', meta: 'สาขาอื่นรับของเจ้านี้แล้ว · ค้าง 1 วัน', baht: 2000 }, { severity: 'กลาง', head: 'PO-2911-0051 · น้ำแข็งดี', meta: 'เลยวันนัดส่ง ยังไม่กดรับ · อิงวันนัดส่ง · ค้าง 2 วัน', baht: 450 }],
  },
  late: {
    sees: 'การส่งของที่ทุกสาขาที่สั่งยังไม่มีใครกดรับเลยหลังวันนัดส่ง น่าจะเป็นซัพพลายเออร์ยังไม่ส่ง ไม่นับเป็นความผิดของสาขา ไม่ส่งให้กลุ่มที่จำกัดสาขา',
    who: 'ผู้บริหารและจัดซื้อ',
    sample: [{ severity: 'สูง', head: 'ไข่ไก่ฟาร์ม · นัดส่ง 27 พ.ย.', meta: 'ยังไม่มีสาขาไหนกดรับ (3 สาขา) · เลยนัด 3 วัน', baht: 7600 }],
  },
  po: {
    sees: 'PO ที่รับของ (GRN) แล้วเกินจำนวนวันที่ตั้งไว้ แต่ยังไม่ปิดเป็น COMPLETED เป็นงานตรวจปิดของบัญชี/เจ้าหนี้',
    who: 'ผู้บริหารและบัญชี/เจ้าหนี้',
    sample: [{ severity: 'กลาง', head: 'PO-1411-0012 · ผักสด จำกัด', meta: 'สาขา สยาม · ค้าง 9 วัน', baht: 4100 }],
  },
  so: {
    sees: 'ใบขายของครัวกลางที่เลยวันส่งแล้วยังไม่ออกใบส่งของ (DO) หรือส่งแล้วแต่ยังไม่ปิด เรื่องนี้ไม่ระบุสาขา จึงไม่ส่งให้กลุ่มที่จำกัดสาขา',
    who: 'ผู้บริหารและครัวกลาง',
    sample: [{ severity: 'สูง', head: 'SO-2011-3979 · สาขา สยาม', meta: 'ยังไม่บันทึกส่งของ (DO) · ค้าง 8 วัน', baht: 12800 }],
  },
  ck: {
    sees: 'สาขาที่ซื้อจากครัวกลางน้อยผิดปกติเมื่อเทียบกับยอดขาย ต่ำกว่าสาขาอื่นติดต่อกันหลายเดือน พร้อมมูลค่าที่ควรซื้อจากครัวกลาง ส่งเดือนละครั้ง',
    who: 'ผู้บริหาร',
    sample: [{ severity: 'สูง', head: 'สาขา อโศก', meta: 'ซื้อจากครัวกลาง 18% ของยอดขาย (สาขาอื่น 31%) · 3 เดือนติด', baht: 26500 }],
  },
};
const bySource = (source) => ORDER.map((k) => WATCHERS[k]).find((w) => w.source === source);

// ---------- settings (stored with the company's LINE settings) ----------
async function settings(companyId) {
  let saved = {};
  try {
    const [[r]] = await pool.query(`SELECT watch_json FROM company_line WHERE company_id = ?`, [companyId]);
    saved = r && r.watch_json ? JSON.parse(r.watch_json) : {};
  } catch (e) { saved = {}; }
  const out = {};
  ORDER.forEach((k) => {
    const w = WATCHERS[k];
    const s = saved[k] || {};
    // A watcher added later starts off for LINE (lineDefault false) so no company starts getting new pushes unasked.
    out[k] = { line: s.line === undefined ? w.lineDefault !== false : s.line !== false, ...w.defaults };
    Object.keys(w.defaults).forEach((f) => { if (Number.isFinite(Number(s[f])) && Number(s[f]) >= 0) out[k][f] = Number(s[f]); });
  });
  return out;
}
async function saveSettings(companyId, patch) {
  await require('./line').ensure(companyId);
  const cur = await settings(companyId);
  ORDER.forEach((k) => {
    const p = (patch || {})[k];
    if (!p) return;
    if (typeof p.line === 'boolean') cur[k].line = p.line;
    Object.keys(WATCHERS[k].defaults).forEach((f) => { if (p[f] !== undefined && Number.isFinite(Number(p[f])) && Number(p[f]) >= 0) cur[k][f] = Number(p[f]); });
  });
  // Keep what else lives in watch_json (the daily-summary picks, lib/lineSummary.js).
  let rest = {};
  try { const [[r]] = await pool.query(`SELECT watch_json FROM company_line WHERE company_id = ?`, [companyId]); rest = r && r.watch_json ? JSON.parse(r.watch_json) : {}; } catch (e) { rest = {}; }
  await pool.query(`UPDATE company_line SET watch_json = ? WHERE company_id = ?`, [JSON.stringify({ ...rest, ...cur }), companyId]);
  return cur;
}

// ---------- evaluate + history ----------
// Runs one watcher and records what it found. Returns { findings, note }.
async function evaluate(companyId, key, today = bkkToday()) {
  const w = WATCHERS[key];
  const s = (await settings(companyId))[key];
  const { findings, note, stale = false, as_of = '' } = await w.detect(companyId, s, today);
  for (const f of findings) {
    await pool.query(
      `INSERT INTO alert_events (company_id, watcher, finding_key, first_seen, last_seen, severity, impact, payload_json, sig)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         sent_sig = IF(last_seen < DATE_SUB(VALUES(last_seen), INTERVAL 3 DAY), NULL, sent_sig),
         ack_status = IF(last_seen < DATE_SUB(VALUES(last_seen), INTERVAL 3 DAY), NULL, ack_status),
         first_seen = IF(last_seen < DATE_SUB(VALUES(last_seen), INTERVAL 3 DAY), VALUES(first_seen), first_seen),
         last_seen = VALUES(last_seen), severity = VALUES(severity), impact = VALUES(impact),
         payload_json = VALUES(payload_json), sig = VALUES(sig)`,
      [companyId, key, String(f.key).slice(0, 191), today, today, f.severity, f.impact || 0, JSON.stringify(f), String(f.sig).slice(0, 64)]
    );
  }
  await pool.query(`DELETE FROM alert_events WHERE company_id = ? AND watcher = ? AND last_seen < ?`, [companyId, key, addDays(today, -60)]);
  return { findings, note, stale, as_of };
}

const SEV_RANK = { วิกฤต: 0, สูง: 1, กลาง: 2 };
function toRow(e, today) {
  const p = JSON.parse(e.payload_json || '{}');
  const last = typeof e.last_seen === 'string' ? e.last_seen.slice(0, 10) : isoOf(e.last_seen);
  const first = typeof e.first_seen === 'string' ? e.first_seen.slice(0, 10) : isoOf(e.first_seen);
  const active = last === today;
  return {
    watcher: e.watcher, finding_key: e.finding_key,
    status: !active ? 'จบแล้ว' : first === today ? 'ใหม่' : 'ต่อเนื่อง',
    is_active: active ? 1 : 0,
    severity: e.severity, impact: Number(e.impact) || 0,
    period: p.period || '', branch: p.branch || '', subject: p.subject || '', detail: p.detail || '',
    change_pct: p.change_pct === undefined ? null : p.change_pct,
    age_days: p.age_days === undefined ? null : p.age_days,
    basis: p.basis || null, basis_label: p.basis_label || '', as_of: p.as_of || '',
    first_seen: first, last_seen: last,
    line_sent: e.sent_sig && e.sent_sig === e.sig ? 'ส่งแล้ว' : '',
    handled: e.ack_status === 'assigned' ? `มอบหมาย: ${e.ack_to || '-'}` : e.ack_status === 'ack' ? `รับทราบ · ${e.ack_name || ''}`.trim() : '',
    // One sort key for the table: open first, then severity, then baht.
    rank: (active ? 4e12 : 0) + (e.severity === 'วิกฤต' ? 2e12 : e.severity === 'สูง' ? 1e12 : 0) + Math.min((Number(e.impact) || 0) * Math.max(1, Math.sqrt(p.age_days || 1)), 9e11),
    sig: e.sig, sent_sig: e.sent_sig,
  };
}
function isoOf(d) {
  if (!(d instanceof Date)) return String(d || '').slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
async function history(companyId, key, today = bkkToday()) {
  const [rows] = await pool.query(
    `SELECT * FROM alert_events WHERE company_id = ? AND watcher = ? AND last_seen >= ? ORDER BY last_seen DESC, impact DESC`,
    [companyId, key, addDays(today, -HISTORY_DAYS)]
  );
  return rows.map((e) => toRow(e, today)).sort((a, b) => b.is_active - a.is_active || (SEV_RANK[a.severity] - SEV_RANK[b.severity]) || b.impact - a.impact);
}

// The widget source: evaluate, then show what is open now and the last 14 days.
async function buildFor(companyId, source) {
  if (source === 'watch-grn-rank') {
    const today = bkkToday();
    const { note } = await evaluate(companyId, 'grn', today);
    const rows = branchRanking((await history(companyId, 'grn', today)).filter((r) => r.is_active)).map((x, k) => ({ ...x, rank_no: k + 1, severity: x.strong ? x.worst : '-' }));
    return { rows, meta: { watch: { watcher: 'grn', evaluated_on: today, note } } };
  }
  const w = bySource(source);
  if (!w) return null;
  const today = bkkToday();
  const { note } = await evaluate(companyId, w.key, today);
  return { rows: await history(companyId, w.key, today), meta: { watch: { watcher: w.key, evaluated_on: today, note } } };
}

// Marks findings as sent with the sig they had.
async function markSent(companyId, rows) {
  for (const r of rows) {
    await pool.query(`UPDATE alert_events SET sent_sig = sig, sent_at = NOW() WHERE company_id = ? AND watcher = ? AND finding_key = ?`, [companyId, r.watcher, r.finding_key]);
  }
}

// "เช้านี้ต้องทำ": the open findings across every watcher, most urgent first.
const OWNER = { po: 'บัญชี/เจ้าหนี้', so: 'ครัวกลาง', price: 'จัดซื้อ', ck: 'ผู้จัดการสาขา', grn: 'ผู้จัดการสาขา', late: 'จัดซื้อ' };
async function today(companyId, branch) {
  const homeList = require('./homeBranch').parse(branch);
  const day = bkkToday();
  const [rows] = await pool.query(`SELECT * FROM alert_events WHERE company_id = ? AND last_seen = ?`, [companyId, day]);
  const items = rows.map((e) => ({ ...toRow(e, day), ack_status: e.ack_status || null, owner: OWNER[e.watcher] || '', source: (WATCHERS[e.watcher] || {}).source || null }))
    .filter((r) => !homeList.length || homeList.includes(r.branch))
    .sort((a, b) => b.rank - a.rank);
  return { day, items };
}
async function ack(companyId, watcher, findingKey, action, to, user) {
  const homeList = require('./homeBranch').parse(user.home_branch);
  if (homeList.length) {
    const [[e]] = await pool.query(`SELECT payload_json FROM alert_events WHERE company_id = ? AND watcher = ? AND finding_key = ?`, [companyId, watcher, findingKey]);
    const b = e ? (JSON.parse(e.payload_json || '{}').branch || '') : '';
    if (!homeList.includes(b)) throw Object.assign(new Error('รายการนี้ไม่ใช่ของสาขาคุณ'), { status: 403 });
  }
  if (action === 'clear') {
    await pool.query(`UPDATE alert_events SET ack_status = NULL, ack_to = NULL, ack_name = NULL, ack_at = NULL WHERE company_id = ? AND watcher = ? AND finding_key = ?`, [companyId, watcher, findingKey]);
  } else {
    await pool.query(
      `UPDATE alert_events SET ack_status = ?, ack_to = ?, ack_name = ?, ack_at = NOW() WHERE company_id = ? AND watcher = ? AND finding_key = ?`,
      [action === 'assign' ? 'assigned' : 'ack', action === 'assign' ? String(to || '').slice(0, 80) : null, String(user.display_name || user.email || '').slice(0, 120), companyId, watcher, findingKey]
    );
  }
}

// Real branch names of a company, from the cached purchase/sales rows (never pulls from FMH).
async function branchesOf(companyId) {
  const set = new Set();
  for (const src of ['purchase-analysis', 'sales-analysis']) {
    try { (await rowsOf(companyId, src)).forEach((r) => { const b = String((r && r.branch) || '').trim(); if (b) set.add(b); }); } catch (_) {}
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'th'));
}

module.exports = { ABOUT, notReceived, staleDocs, branchRanking, rowsOf, branchesOf, today, ack, WATCHERS, ORDER, bySource, settings, saveSettings, evaluate, history, buildFor, markSent, bkkToday, addDays };
