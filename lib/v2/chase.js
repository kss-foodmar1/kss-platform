// What the 2.0 LINE agent chases, worked out from the central store.
//
//   receiving  a PO past its delivery date that nobody has received in the system
//   short      goods received short of what was ordered (last 7 days)
//   count      an outlet whose last stock count is older than the company's rhythm
//   approval   a PO still waiting for someone to approve it
//   price      an item that just got noticeably dearer than its recent price
//
// Each issue is one row in v2_chase_items. Issues the data can see being
// fixed (received, counted, approved) close by themselves; a short delivery or
// a price jump closes when someone in LINE says it's handled or explains it,
// or after a week.
const pool = require('../../db/pool');
const store = require('./store');

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (n) => Math.round(n * 100) / 100;
const bkkToday = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : d ? String(d).slice(0, 10) : null);
const baht = (n) => `${Math.round(num(n)).toLocaleString('en-US')} บาท`;
const thDate = (d) => { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return `${dd} ${['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'][m - 1]}`; };

const JOB_LABEL = { receiving: 'ยังไม่กดรับของ', short: 'รับของไม่ครบ', count: 'ยังไม่ส่งนับสต็อก', approval: 'PO รออนุมัติ', price: 'ราคาขึ้นผิดปกติ' };
const JOB_ROLE = { receiving: 'manager', short: 'manager', count: 'manager', approval: 'approver', price: 'purchasing' };
const SELF_CLOSING = ['receiving', 'count', 'approval'];
// Short deliveries and price jumps wait for a person; with no answer the chase round
// takes them to the boss (escalate_after_hours). They close only when someone answers,
// or after 30 days as stale, never silently after a week.
const OPEN_DAYS_MANUAL = 30;

// ---------- detection (pure, testable) ----------
function detectReceiving(lines, today) {
  const late = new Map();
  lines.forEach((l) => {
    if (l.channel !== 'supplier' || l.received_date) return;
    if (!['APPROVED', 'IN_PROCESS', 'DISPATCHED'].includes(l.status)) return;
    const due = iso(l.due_date) || (iso(l.order_date) ? addDays(iso(l.order_date), 1) : null);
    if (!due || due >= today) return;
    const k = l.doc_no;
    const cur = late.get(k) || { outlet_id: l.outlet_id, outlet_raw: l.outlet_raw, supplier: l.supplier, due, amount: 0, lines: 0 };
    cur.amount += num(l.amount);
    cur.lines += 1;
    late.set(k, cur);
  });
  return [...late.entries()].map(([doc, x]) => {
    const days = Math.round((Date.parse(today) - Date.parse(x.due)) / 86400000);
    return {
      job: 'receiving', item_key: `po:${doc}`, outlet_id: x.outlet_id, amount: r2(x.amount),
      title: `PO ${doc} จาก ${x.supplier}`,
      detail: `นัดส่ง ${thDate(x.due)} (เลยมา ${days} วัน) · ${x.lines} รายการ · ${baht(x.amount)}`,
    };
  });
}

function detectShort(lines, today) {
  const since = addDays(today, -7);
  const byDoc = new Map();
  lines.forEach((l) => {
    if (l.channel !== 'supplier' || !l.received_date || l.qty_received == null) return;
    const r = iso(l.received_date);
    if (r < since) return;
    const ordered = num(l.qty_ordered);
    const got = num(l.qty_received);
    if (!(ordered > 0) || got >= ordered * 0.98 || (ordered - got) * num(l.unit_price) < 100) return;
    const cur = byDoc.get(l.doc_no) || { outlet_id: l.outlet_id, supplier: l.supplier, received: r, missing: 0, items: [] };
    cur.missing += (ordered - got) * num(l.unit_price);
    cur.items.push(`${l.item_name} ${r2(got)}/${r2(ordered)} ${l.uom || ''}`.trim());
    byDoc.set(l.doc_no, cur);
  });
  return [...byDoc.entries()].map(([doc, x]) => ({
    job: 'short', item_key: `short:${doc}`, outlet_id: x.outlet_id, amount: r2(x.missing),
    title: `PO ${doc} จาก ${x.supplier} รับไม่ครบ`,
    detail: `รับ ${thDate(x.received)} · ${x.items.slice(0, 3).join(', ')}${x.items.length > 3 ? ` และอีก ${x.items.length - 3}` : ''} · ขาดไปราว ${baht(x.missing)}`,
  }));
}

function detectCount(outlets, counts, today, everyDays) {
  if (!counts.length) return []; // the company doesn't count stock in a connected system
  const last = new Map();
  counts.forEach((c) => { const d = iso(c.count_date); if (!last.has(c.outlet_id) || last.get(c.outlet_id) < d) last.set(c.outlet_id, d); });
  return outlets
    .filter((o) => o.active)
    .map((o) => ({ o, d: last.get(o.id) || null }))
    .filter(({ d }) => !d || Math.round((Date.parse(today) - Date.parse(d)) / 86400000) > everyDays)
    .map(({ o, d }) => ({
      job: 'count', item_key: `count:${o.id}`, outlet_id: o.id, amount: null,
      title: `${o.name} ยังไม่ส่งผลนับสต็อก`,
      detail: d ? `นับล่าสุด ${thDate(d)} (รอบละ ${everyDays} วัน)` : 'ยังไม่เคยส่งผลนับในระบบ',
    }));
}

function detectApproval(lines) {
  const docs = new Map();
  lines.forEach((l) => {
    if (l.status !== 'PENDING') return;
    const cur = docs.get(l.doc_no) || { outlet_id: l.outlet_id, supplier: l.supplier, ordered: iso(l.order_date), due: iso(l.due_date), amount: 0 };
    cur.amount += num(l.amount);
    docs.set(l.doc_no, cur);
  });
  return [...docs.entries()].map(([doc, x]) => ({
    job: 'approval', item_key: `approve:${doc}`, outlet_id: x.outlet_id, amount: r2(x.amount),
    title: `PO ${doc} ถึง ${x.supplier} รออนุมัติ`,
    detail: `สั่ง ${thDate(x.ordered)}${x.due ? ` · ต้องได้ของ ${thDate(x.due)}` : ''} · ${baht(x.amount)}`,
  }));
}

// A price is "jumped" against the median of the same item from the same
// supplier over the 60 days before the last 3.
function detectPrice(lines, today, jumpPct) {
  const recentFrom = addDays(today, -3);
  const histFrom = addDays(today, -63);
  const hist = new Map();
  const recent = [];
  lines.forEach((l) => {
    if (l.channel !== 'supplier' || !(num(l.unit_price) > 0) || l.status === 'PENDING') return;
    const d = iso(l.order_date);
    if (!d || d < histFrom) return;
    const k = `${l.item_code || l.item_name}|${l.supplier}|${l.uom}`;
    if (d >= recentFrom) recent.push({ ...l, k, d });
    else { if (!hist.has(k)) hist.set(k, []); hist.get(k).push(num(l.unit_price)); }
  });
  const med = (xs) => { const a = [...xs].sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  const out = new Map();
  recent.forEach((l) => {
    const h = hist.get(l.k);
    if (!h || h.length < 3) return;
    const base = med(h);
    const up = ((num(l.unit_price) - base) / base) * 100;
    if (up < jumpPct) return;
    const key = `price:${l.item_code || l.item_name}:${l.supplier}:${l.doc_no}`.slice(0, 190);
    if (out.has(key)) return;
    out.set(key, {
      job: 'price', item_key: key, outlet_id: l.outlet_id, amount: r2((num(l.unit_price) - base) * num(l.qty_ordered)),
      title: `${l.item_name} จาก ${l.supplier} แพงขึ้น ${Math.round(up)}%`,
      detail: `${r2(num(l.unit_price))} บาท/${l.uom || 'หน่วย'} (ปกติราว ${r2(base)}) · PO ${l.doc_no} ${thDate(l.d)} · จ่ายเพิ่มราว ${baht((num(l.unit_price) - base) * num(l.qty_ordered))}`,
    });
  });
  return [...out.values()];
}

// ---------- reconcile with what is already being chased ----------
async function refresh(companyId) {
  const s = await store.settings(companyId);
  const today = bkkToday();
  const [lines] = await pool.query(
    `SELECT channel, outlet_id, outlet_raw, supplier, item_code, item_name, uom, doc_no, status, order_date, due_date, received_date, qty_ordered, qty_received, unit_price, amount
     FROM v2_purchase_lines WHERE company_id = ? AND channel = 'supplier' AND COALESCE(order_date, due_date) >= ?`, [companyId, addDays(today, -70)]);
  const outlets = await store.outletsOf(companyId);
  const [counts] = await pool.query(`SELECT outlet_id, count_date FROM v2_stock_counts WHERE company_id = ? AND outlet_id IS NOT NULL`, [companyId]);
  const found = [];
  if (s.jobs.includes('receiving')) found.push(...detectReceiving(lines, today));
  if (s.jobs.includes('short')) found.push(...detectShort(lines, today));
  if (s.jobs.includes('count')) found.push(...detectCount(outlets, counts, today, s.count_every_days));
  if (s.jobs.includes('approval')) found.push(...detectApproval(lines));
  if (s.jobs.includes('price')) found.push(...detectPrice(lines, today, s.price_jump_pct));

  for (const f of found) {
    await pool.query(
      `INSERT INTO v2_chase_items (company_id, job, item_key, outlet_id, title, detail, amount) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE outlet_id = VALUES(outlet_id), title = VALUES(title), detail = VALUES(detail), amount = VALUES(amount)`,
      [companyId, f.job, f.item_key, f.outlet_id, f.title.slice(0, 255), f.detail.slice(0, 500), f.amount]
    );
  }
  // Fixed in the data → closed. Only for jobs whose fix the data can show.
  const seen = new Set(found.map((f) => `${f.job}|${f.item_key}`));
  const [open] = await pool.query(`SELECT id, job, item_key, first_seen_at FROM v2_chase_items WHERE company_id = ? AND status = 'open'`, [companyId]);
  let closed = 0;
  for (const o of open) {
    const inData = seen.has(`${o.job}|${o.item_key}`);
    if (SELF_CLOSING.includes(o.job) && (!inData || !s.jobs.includes(o.job))) {
      await pool.query(`UPDATE v2_chase_items SET status = 'done', closed_at = CURRENT_TIMESTAMP, closed_note = 'ข้อมูลในระบบแสดงว่าเรียบร้อยแล้ว' WHERE id = ?`, [o.id]);
      closed += 1;
    } else if (!SELF_CLOSING.includes(o.job) && Date.now() - new Date(o.first_seen_at).getTime() > OPEN_DAYS_MANUAL * 86400000) {
      await pool.query(`UPDATE v2_chase_items SET status = 'expired', closed_at = CURRENT_TIMESTAMP, closed_note = 'ค้างเกิน 30 วันโดยไม่มีใครตอบ ปิดเป็นเรื่องเก่า' WHERE id = ?`, [o.id]);
      closed += 1;
    }
  }
  return { found: found.length, closed };
}

async function openItems(companyId, { outletId = null, job = null, limit = 200 } = {}) {
  const where = [`c.company_id = ?`, `c.status = 'open'`];
  const vals = [companyId];
  if (outletId) { where.push('c.outlet_id = ?'); vals.push(outletId); }
  if (job) { where.push('c.job = ?'); vals.push(job); }
  const [rows] = await pool.query(
    `SELECT c.*, o.name AS outlet_name FROM v2_chase_items c LEFT JOIN v2_outlets o ON o.id = c.outlet_id
     WHERE ${where.join(' AND ')} ORDER BY c.escalated_at IS NULL, c.first_seen_at LIMIT ?`, [...vals, limit]);
  return rows.map((r) => ({ ...r, job_label: JOB_LABEL[r.job] }));
}

async function recentClosed(companyId, limit = 20) {
  const [rows] = await pool.query(
    `SELECT c.*, o.name AS outlet_name FROM v2_chase_items c LEFT JOIN v2_outlets o ON o.id = c.outlet_id
     WHERE c.company_id = ? AND c.status <> 'open' ORDER BY c.closed_at DESC LIMIT ?`, [companyId, limit]);
  return rows.map((r) => ({ ...r, job_label: JOB_LABEL[r.job] }));
}

// Someone in LINE (or on the web) says something about an item. "done" closes
// a short delivery or a price jump; for the rest it is a note, and the bot
// leaves the item alone until tomorrow (the data will close it once it's fixed).
async function noteOn(companyId, itemId, { note = '', done = false, by = '' } = {}) {
  const [[it]] = await pool.query(`SELECT id, job, status, title FROM v2_chase_items WHERE id = ? AND company_id = ?`, [itemId, companyId]);
  if (!it) return { ok: false, error: 'ไม่พบเรื่องนี้' };
  if (it.status !== 'open') return { ok: false, error: 'เรื่องนี้ปิดไปแล้ว' };
  const text = String(note || '').trim().slice(0, 500);
  if (done && !SELF_CLOSING.includes(it.job)) {
    await pool.query(`UPDATE v2_chase_items SET status = 'done', closed_at = CURRENT_TIMESTAMP, closed_note = ?, last_note = ?, last_note_by = ? WHERE id = ?`, [text || 'แจ้งว่าจัดการแล้ว', text || null, String(by).slice(0, 120) || null, it.id]);
    return { ok: true, closed: true, title: it.title };
  }
  await pool.query(
    `UPDATE v2_chase_items SET last_note = ?, last_note_by = ?, snooze_until = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 20 HOUR) WHERE id = ?`,
    [text || (done ? 'แจ้งว่าจัดการแล้ว รอระบบอัปเดต' : null), String(by).slice(0, 120) || null, it.id]);
  return { ok: true, closed: false, snoozed: true, self_closing: SELF_CLOSING.includes(it.job), title: it.title };
}

module.exports = {
  JOB_LABEL, JOB_ROLE, SELF_CLOSING, refresh, openItems, recentClosed, noteOn,
  _internals: { detectReceiving, detectShort, detectCount, detectApproval, detectPrice, thDate, baht },
};
