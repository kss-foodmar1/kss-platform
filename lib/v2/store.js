// KSS Dashboard 2.0: the central data store and the connectors that fill it.
//
//   connectors (FMH cache, POS uploads, later SUU API)
//        ↓  each writes rows tagged with its source
//   v2_purchase_lines · v2_sales_daily · v2_stock_counts · v2_outlets
//        ↓
//   reports (lib/v2/reports.js) and the LINE agent (lib/v2/agent.js, lib/v2/chase.js)
//
// Nothing downstream reads FMH directly, so a new source system is one more
// connector here and nothing else changes.
const pool = require('../../db/pool');
const { branchPart } = require('../ckAudit');

const PACKAGES = {
  starter: { label: 'Starter', questions: 100 },
  pro: { label: 'Pro', questions: 500 },
  business: { label: 'Business', questions: 2000 },
};
const JOBS = ['receiving', 'short', 'count', 'approval', 'price'];
const ROLES = ['manager', 'purchasing', 'approver', 'boss'];

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const day = (v) => {
  if (!v) return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !s.startsWith('1970') ? s : null;
};
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

// ---------- settings ----------
async function settings(companyId) {
  await pool.query(`INSERT IGNORE INTO v2_settings (company_id) VALUES (?)`, [companyId]);
  const [[r]] = await pool.query(`SELECT * FROM v2_settings WHERE company_id = ?`, [companyId]);
  let setup = {};
  try { setup = r.setup_json ? JSON.parse(r.setup_json) : {}; } catch (e) { setup = {}; }
  return {
    ...r,
    enabled: !!r.enabled,
    jobs: String(r.jobs || '').split(',').filter((j) => JOBS.includes(j)),
    price_jump_pct: num(r.price_jump_pct),
    setup,
    cap: (PACKAGES[r.package] || PACKAGES.starter).questions,
  };
}

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

async function saveSettings(companyId, input, { kss = false } = {}) {
  await settings(companyId);
  const out = {};
  const intIn = (k, lo, hi) => {
    if (input[k] === undefined) return;
    const n = Number(input[k]);
    if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`ค่า ${k} ต้องอยู่ระหว่าง ${lo}–${hi}`);
    out[k] = n;
  };
  if (input.enabled !== undefined) out.enabled = input.enabled ? 1 : 0;
  if (input.bot_name !== undefined) {
    const n = String(input.bot_name).trim();
    if (!n || n.length > 40) throw bad('ชื่อบอทต้องมี 1–40 ตัวอักษร');
    out.bot_name = n;
  }
  if (input.jobs !== undefined) {
    if (!Array.isArray(input.jobs) || input.jobs.some((j) => !JOBS.includes(j))) throw bad('รายการงานที่ให้ตามไม่ถูกต้อง');
    out.jobs = JOBS.filter((j) => input.jobs.includes(j)).join(',');
  }
  intIn('chase_every_hours', 1, 12);
  intIn('escalate_after_hours', 2, 168);
  intIn('work_start', 0, 23);
  intIn('work_end', 1, 24);
  intIn('count_every_days', 1, 31);
  if (input.price_jump_pct !== undefined) {
    const n = Number(input.price_jump_pct);
    if (!(n >= 1 && n <= 100)) throw bad('เกณฑ์ราคาขึ้นต้องอยู่ระหว่าง 1–100%');
    out.price_jump_pct = n;
  }
  if (input.package !== undefined) {
    if (!kss) throw bad('เปลี่ยนแพ็กเกจได้เฉพาะทีม KSS', 403);
    if (!PACKAGES[input.package]) throw bad('ไม่รู้จักแพ็กเกจนี้');
    out.package = input.package;
  }
  if (input.setup !== undefined) {
    if (typeof input.setup !== 'object' || input.setup === null) throw bad('ข้อมูลการตั้งค่าไม่ถูกต้อง');
    const cur = (await settings(companyId)).setup;
    out.setup_json = JSON.stringify({ ...cur, ...input.setup }).slice(0, 4000);
  }
  const keys = Object.keys(out);
  if (keys.length) await pool.query(`UPDATE v2_settings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE company_id = ?`, [...keys.map((k) => out[k]), companyId]);
  return settings(companyId);
}

// ---------- outlets ----------
// "ร้านเดโม สาขา สยาม - สาขา สยาม", "สาขา สยาม", "Siam" → one key per outlet.
const outletKey = (raw) => String(branchPart(raw) || raw || '').replace(/สาขา/g, '').replace(/[\s\-_.(),/]/g, '').toLowerCase();
const looksLikeCk = (raw) => /ครัวกลาง|central\s*kitchen|\bck\b/i.test(String(raw || ''));
function displayName(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (looksLikeCk(s)) return s.split(' - ')[0].trim();
  const part = branchPart(s);
  return part && part !== s ? `สาขา ${part}` : s;
}

async function outletsOf(companyId) {
  const [rows] = await pool.query(`SELECT id, name, kind, active FROM v2_outlets WHERE company_id = ? ORDER BY kind DESC, name`, [companyId]);
  return rows.map((r) => ({ ...r, active: !!r.active }));
}

// Resolves every raw name a source uses to an outlet id, creating outlets for
// sources that define them (FMH ordering branches, POS branches) and leaving
// the others (CK customers, which can include outside wholesale buyers)
// unmatched until someone maps them on the setup page.
async function resolver(companyId) {
  const [aliases] = await pool.query(`SELECT source, alias, outlet_id, ignored FROM v2_outlet_alias WHERE company_id = ?`, [companyId]);
  const outlets = await outletsOf(companyId);
  const byKey = new Map(outlets.map((o) => [outletKey(o.name), o]));
  const known = new Map(aliases.map((a) => [`${a.source}|${a.alias}`, a]));
  return async function resolve(source, raw, { create = false } = {}) {
    const alias = clip(String(raw || '').trim(), 255);
    if (!alias) return null;
    const k = `${source}|${alias}`;
    const hit = known.get(k);
    if (hit) return hit.ignored ? null : hit.outlet_id;
    let o = byKey.get(outletKey(alias));
    if (!o && create) {
      const name = clip(displayName(alias), 120);
      await pool.query(`INSERT IGNORE INTO v2_outlets (company_id, name, kind) VALUES (?, ?, ?)`, [companyId, name, looksLikeCk(alias) ? 'ck' : 'outlet']);
      const [[row]] = await pool.query(`SELECT id, name, kind, active FROM v2_outlets WHERE company_id = ? AND name = ?`, [companyId, name]);
      o = row;
      byKey.set(outletKey(alias), o);
    }
    const outletId = o ? o.id : null;
    await pool.query(
      `INSERT INTO v2_outlet_alias (company_id, source, alias, outlet_id, how) VALUES (?, ?, ?, ?, 'auto')
       ON DUPLICATE KEY UPDATE outlet_id = IF(how = 'manual', outlet_id, VALUES(outlet_id))`,
      [companyId, source, alias, outletId]
    );
    known.set(k, { source, alias, outlet_id: outletId, ignored: 0 });
    return outletId;
  };
}

async function aliasesOf(companyId) {
  const [rows] = await pool.query(
    `SELECT a.id, a.source, a.alias, a.outlet_id, a.ignored, a.how, o.name AS outlet_name
     FROM v2_outlet_alias a LEFT JOIN v2_outlets o ON o.id = a.outlet_id WHERE a.company_id = ? ORDER BY a.source, a.alias`,
    [companyId]
  );
  return rows.map((r) => ({ ...r, ignored: !!r.ignored }));
}

// A person fixing a match on the setup page. Rows already in the store follow at once.
async function setAlias(companyId, aliasId, { outlet_id = null, ignore = false }) {
  const [[a]] = await pool.query(`SELECT id, source, alias FROM v2_outlet_alias WHERE id = ? AND company_id = ?`, [aliasId, companyId]);
  if (!a) throw bad('ไม่พบชื่อนี้', 404);
  if (outlet_id != null) {
    const [[o]] = await pool.query(`SELECT id FROM v2_outlets WHERE id = ? AND company_id = ?`, [outlet_id, companyId]);
    if (!o) throw bad('ไม่พบสาขานี้', 404);
  }
  const target = ignore ? null : outlet_id;
  await pool.query(`UPDATE v2_outlet_alias SET outlet_id = ?, ignored = ?, how = 'manual' WHERE id = ?`, [target, ignore ? 1 : 0, a.id]);
  const src = a.source === 'fmh_ck' ? 'fmh' : a.source;
  const chan = a.source === 'fmh_ck' ? `AND channel = 'ck'` : a.source === 'fmh' ? `AND channel = 'supplier'` : '';
  if (a.source === 'fmh' || a.source === 'fmh_ck') await pool.query(`UPDATE v2_purchase_lines SET outlet_id = ? WHERE company_id = ? AND source = ? AND outlet_raw = ? ${chan}`, [target, companyId, src, a.alias]);
  if (a.source === 'pos') await pool.query(`UPDATE v2_sales_daily SET outlet_id = ? WHERE company_id = ? AND source = 'pos' AND outlet_raw = ?`, [target, companyId, a.alias]);
  if (a.source === 'fmh') await pool.query(`UPDATE v2_stock_counts SET outlet_id = ? WHERE company_id = ? AND outlet_raw = ?`, [target, companyId, a.alias]);
  return aliasesOf(companyId);
}

async function renameOutlet(companyId, outletId, { name, active }) {
  const sets = [];
  const vals = [];
  if (name !== undefined) {
    const n = String(name).trim();
    if (!n || n.length > 120) throw bad('ชื่อสาขาต้องมี 1–120 ตัวอักษร');
    sets.push('name = ?'); vals.push(n);
  }
  if (active !== undefined) { sets.push('active = ?'); vals.push(active ? 1 : 0); }
  if (!sets.length) return outletsOf(companyId);
  try {
    const [r] = await pool.query(`UPDATE v2_outlets SET ${sets.join(', ')} WHERE id = ? AND company_id = ?`, [...vals, outletId, companyId]);
    if (!r.affectedRows) throw bad('ไม่พบสาขานี้', 404);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw bad('มีสาขาชื่อนี้อยู่แล้ว');
    throw e;
  }
  return outletsOf(companyId);
}

// ---------- writing ----------
async function replaceRows(companyId, table, source, cols, rows, where = '') {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(`DELETE FROM ${table} WHERE company_id = ? AND source = ? ${where}`, [companyId, source]);
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await conn.query(`INSERT INTO ${table} (company_id, source, ${cols.join(', ')}) VALUES ?`, [chunk.map((r) => [companyId, source, ...cols.map((c) => r[c])])]);
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

const PL_COLS = ['channel', 'outlet_id', 'outlet_raw', 'supplier', 'item_code', 'item_name', 'category', 'uom', 'doc_no', 'status', 'order_date', 'due_date', 'received_date', 'receipt_no', 'qty_ordered', 'qty_received', 'unit_price', 'amount', 'line_key'];

// One PO line from an FMH Purchase Analysis row (or the same shape from the PENDING pull).
// Purchases are kept before VAT. FMH's unit price is before VAT, so the line
// value is quantity x price less any discount. Only when a row has no price do
// we fall back to its total, taking the VAT out when the total includes it.
const has = (v) => v != null && v !== '' && Number.isFinite(Number(v));
function netAmount(qty, price, discount, total, tax, rate) {
  if (has(qty) && has(price)) return Math.round((Number(qty) * Number(price) - (has(discount) ? Number(discount) : 0)) * 100) / 100;
  if (!has(total)) return 0;
  const t = Number(total);
  const x = has(tax) ? Number(tax) : 0;
  if (x > 0) {
    const rr = has(rate) && Number(rate) > 0 ? Number(rate) : 7;
    if (Math.abs((t * rr) / (100 + rr) - x) <= Math.max(0.05, x * 0.02)) return Math.round((t - x) * 100) / 100;
  }
  return t;
}
function purchaseLineFromFmh(r) {
  const qtyOrdered = num(r.po_qty != null ? r.po_qty : r.qty);
  const received = day(r.grn_date);
  return {
    channel: 'supplier',
    outlet_raw: clip(r.branch, 255),
    supplier: clip(r.supplier, 255),
    item_code: clip(r.product_code, 80),
    item_name: clip(r.product_name, 255),
    category: clip(r.category_name, 120),
    uom: clip(r.uom, 40),
    doc_no: clip(r.po_number, 80),
    status: clip(r.order_status, 20),
    order_date: day(r.order_date) || day(r.issued_date),
    due_date: day(r.requested_delivery_date),
    received_date: received,
    receipt_no: clip(r.grn_number, 80),
    qty_ordered: qtyOrdered,
    qty_received: received ? num(r.grn_quantity) : null,
    unit_price: num(r.po_price != null ? r.po_price : r.price),
    amount: r.total != null && r.total !== ''
      ? netAmount(r.qty, r.price, r.discount, r.total, r.tax, r.tax_rate)
      : netAmount(r.po_qty, r.po_price, 0, r.po_total, r.po_tax, r.tax_rate),
  };
}
// What the central kitchen sent an outlet (FMH Sales Analysis, CK side).
function ckLineFromFmh(r) {
  return {
    channel: 'ck',
    outlet_raw: clip(r.customer, 255),
    supplier: 'ครัวกลาง',
    item_code: clip(r.product_code, 80),
    item_name: clip(r.product_name, 255),
    category: clip(r.category_name, 120),
    uom: clip(r.uom, 40),
    doc_no: clip(r.so_number, 80),
    status: clip(r.order_status, 20),
    order_date: day(r.order_date) || day(r.issued_date),
    due_date: day(r.requested_delivery_date),
    received_date: day(r.grn_date) || day(r.do_date),
    receipt_no: clip(r.do_number, 80),
    qty_ordered: num(r.so_qty != null ? r.so_qty : r.qty),
    qty_received: null,
    unit_price: num(r.so_price != null ? r.so_price : r.price),
    amount: r.total != null && r.total !== ''
      ? netAmount(r.qty, r.price, r.discount, r.total, r.tax, r.tax_rate)
      : netAmount(r.so_qty, r.so_price, 0, r.so_total, r.so_tax, r.tax_rate),
  };
}
// The same item twice on one document gets its own key.
function keyed(lines) {
  const seen = new Map();
  return lines.map((l) => {
    const base = clip(`${l.doc_no}|${l.item_code || l.item_name}|${l.supplier}`, 180);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return { ...l, line_key: n > 1 ? `${base}#${n}` : base };
  });
}

const fc = () => require('../fmhCache');

async function cachedRows(companyId, source) {
  const c = await fc().getCached(companyId, source);
  return c && Array.isArray(c.data) ? c.data : null;
}

// POs waiting for approval: the dashboard's purchase pull leaves PENDING out
// on purpose (not yet spend), so the agent asks FMH for them separately.
async function pendingPurchaseRows(companyId) {
  const [[co]] = await pool.query(`SELECT data_source, fmh_api_key_enc FROM companies WHERE id = ?`, [companyId]);
  if (!co) return [];
  if (co.data_source === 'demo') return demoPending(await cachedRows(companyId, 'purchase-analysis'));
  if (!co.fmh_api_key_enc) return null;
  if (String(process.env.FMH_AUTO_SYNC || 'on').toLowerCase() === 'off') return null; // staging sharing a key: spend no quota
  const { requestFor } = fc();
  const { cfg, extra } = requestFor('purchase-analysis', null, { windowDays: 21 });
  extra.filters = { ...(extra.filters || {}), statuses: ['PENDING'] };
  const got = await require('../fmh').callReport(companyId, cfg.reportKey, cfg.cardKey, { ...extra, limit: 1000, offset: 0 });
  return (got && got.data) || [];
}
// Demo: the generated business never leaves a PO unapproved, so two of the
// latest outlet orders stand in as waiting, each for its own outlet.
function demoPending(rows) {
  if (!rows) return [];
  const outletRows = rows.filter((r) => !looksLikeCk(r.branch)).sort((a, b) => String(b.order_date).localeCompare(String(a.order_date)));
  const picked = [];
  const outlets = new Set();
  for (const r of outletRows) {
    if (outlets.has(r.branch)) continue;
    outlets.add(r.branch);
    picked.push(r.po_number);
    if (picked.length === 2) break;
  }
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const back = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
  return outletRows
    .filter((r) => picked.includes(r.po_number))
    .map((r, i) => ({ ...r, po_number: `${r.po_number}-P`, order_status: 'PENDING', order_date: back(1 + (picked.indexOf(r.po_number) % 2)), issued_date: back(1), requested_delivery_date: today, grn_date: '', grn_number: '', grn_quantity: null, _i: i }));
}

async function syncFmh(companyId, resolve) {
  const notes = [];
  const pa = await cachedRows(companyId, 'purchase-analysis');
  let pending = null;
  try { pending = await pendingPurchaseRows(companyId); } catch (e) { notes.push(`ดึง PO รออนุมัติไม่สำเร็จ: ${clip(e.message, 80)}`); }
  if (pa) {
    const lines = keyed([...pa, ...(pending || [])].map(purchaseLineFromFmh));
    for (const l of lines) l.outlet_id = await resolve('fmh', l.outlet_raw, { create: true });
    await replaceRows(companyId, 'v2_purchase_lines', 'fmh', PL_COLS, lines, `AND channel = 'supplier'`);
    notes.push(`ซื้อ ${lines.length} บรรทัด`);
  } else notes.push('ยังไม่มีข้อมูลซื้อจาก FMH');
  const sa = await cachedRows(companyId, 'sales-analysis');
  if (sa) {
    const lines = keyed(sa.filter((r) => r.customer).map(ckLineFromFmh));
    for (const l of lines) l.outlet_id = await resolve('fmh_ck', l.outlet_raw);
    await replaceRows(companyId, 'v2_purchase_lines', 'fmh', PL_COLS, lines, `AND channel = 'ck'`);
    notes.push(`ส่งจากครัวกลาง ${lines.length} บรรทัด`);
  }
  const sc = await cachedRows(companyId, 'stock-count');
  if (sc) {
    const docs = new Map();
    sc.forEach((r) => {
      const d = day(r.count_date);
      if (!d || !r.branch) return;
      const doc = String(r.document_number || '').replace(/-\d+$/, '') || d;
      const k = `${r.branch}|${d}|${doc}`;
      const cur = docs.get(k) || { outlet_raw: clip(r.branch, 255), count_date: d, doc_no: clip(doc, 80), counted_by: clip(r.counted_by, 120), line_count: 0, variance_value: 0 };
      cur.line_count += 1;
      cur.variance_value += num(r.variance_value);
      docs.set(k, cur);
    });
    const rows = [...docs.values()];
    for (const r of rows) { r.outlet_id = await resolve('fmh', r.outlet_raw, { create: true }); r.variance_value = Math.round(r.variance_value * 100) / 100; }
    await replaceRows(companyId, 'v2_stock_counts', 'fmh', ['outlet_id', 'outlet_raw', 'count_date', 'doc_no', 'counted_by', 'line_count', 'variance_value'], rows);
    notes.push(`นับสต็อก ${rows.length} ครั้ง`);
  }
  return notes;
}

async function syncPos(companyId, resolve) {
  const pos = require('../posSales');
  let daily;
  if (await pos.hasUploads(companyId)) {
    const [rows] = await pool.query(
      `SELECT branch, sale_date, SUM(net_sales) AS net FROM pos_sales_daily WHERE company_id = ? GROUP BY branch, sale_date`, [companyId]);
    daily = rows.map((r) => ({ outlet_raw: clip(r.branch, 255), sale_date: day(r.sale_date), net_sales: Math.round(num(r.net) * 100) / 100 }));
  } else {
    const got = await pos.salesLines(companyId);
    if (!got.rows.length) return ['ยังไม่มียอดขาย POS'];
    const m = new Map();
    got.rows.forEach((r) => {
      const k = `${r.branch}|${r.sale_date}`;
      m.set(k, (m.get(k) || 0) + num(r.net_sales));
    });
    daily = [...m.entries()].map(([k, v]) => { const [b, d] = k.split('|'); return { outlet_raw: clip(b, 255), sale_date: d, net_sales: Math.round(v * 100) / 100 }; });
  }
  daily = daily.filter((r) => r.sale_date && r.outlet_raw);
  for (const r of daily) { r.outlet_id = await resolve('pos', r.outlet_raw, { create: true }); r.bills = null; }
  await replaceRows(companyId, 'v2_sales_daily', 'pos', ['outlet_id', 'outlet_raw', 'sale_date', 'net_sales', 'bills'], daily);
  return [`ยอดขาย ${daily.length} วัน-สาขา`];
}

// Refresh everything for one company. POS first so outlet names follow the POS
// (what the restaurant calls its branches), then FMH matches onto them.
async function sync(companyId) {
  const resolve = await resolver(companyId);
  const notes = [];
  try { notes.push(...(await syncPos(companyId, resolve))); } catch (e) { notes.push(`POS ไม่สำเร็จ: ${clip(e.message, 80)}`); console.error('v2 POS sync failed', companyId, e); }
  try { notes.push(...(await syncFmh(companyId, resolve))); } catch (e) { notes.push(`FMH ไม่สำเร็จ: ${clip(e.message, 80)}`); console.error('v2 FMH sync failed', companyId, e); }
  const note = clip(notes.join(' · '), 255);
  await settings(companyId);
  await pool.query(`UPDATE v2_settings SET last_sync_at = CURRENT_TIMESTAMP, last_sync_note = ? WHERE company_id = ?`, [note, companyId]);
  return { ok: true, note };
}

async function enabledCompanies() {
  const [rows] = await pool.query(
    `SELECT s.company_id FROM v2_settings s JOIN companies c ON c.id = s.company_id WHERE s.enabled = 1 AND c.status <> 'suspended'`);
  return rows.map((r) => r.company_id);
}

// Where the data stands: last day each source covers, for the home page and setup.
async function freshness(companyId) {
  const [[p]] = await pool.query(`SELECT MAX(order_date) AS last, COUNT(*) AS n FROM v2_purchase_lines WHERE company_id = ? AND channel = 'supplier'`, [companyId]);
  const [[ck]] = await pool.query(`SELECT MAX(order_date) AS last, COUNT(*) AS n FROM v2_purchase_lines WHERE company_id = ? AND channel = 'ck'`, [companyId]);
  const [[s]] = await pool.query(`SELECT MAX(sale_date) AS last, COUNT(*) AS n FROM v2_sales_daily WHERE company_id = ?`, [companyId]);
  const [[c]] = await pool.query(`SELECT MAX(count_date) AS last, COUNT(*) AS n FROM v2_stock_counts WHERE company_id = ?`, [companyId]);
  const [[u]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_outlet_alias WHERE company_id = ? AND outlet_id IS NULL AND ignored = 0`, [companyId]);
  return {
    purchases: { last: day(p.last), rows: p.n },
    ck: { last: day(ck.last), rows: ck.n },
    sales: { last: day(s.last), rows: s.n },
    counts: { last: day(c.last), rows: c.n },
    unmatched: u.n,
  };
}

module.exports = {
  PACKAGES, JOBS, ROLES, settings, saveSettings, outletsOf, aliasesOf, setAlias, renameOutlet, sync, enabledCompanies, freshness,
  _internals: { netAmount, outletKey, displayName, looksLikeCk, purchaseLineFromFmh, ckLineFromFmh, keyed, demoPending, day },
};
