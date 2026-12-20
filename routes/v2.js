// Dashboard 2.0 API (lib/v2Reports.js). Company-scoped: a client is pinned to
// their own company, KSS staff pass ?company_id= (lib/access.js).
//
//   GET    /api/v2/catalog                      categories -> reports -> charts
//   GET    /api/v2/filters                      outlets and suppliers for the filter chips
//   GET    /api/v2/reports/:id                  charts of one report (?start&end&grain&branch&supplier)
//   GET    /api/v2/reports/:id/table            its table, paged (?page&size&sort&dir&q)
//   GET    /api/v2/reports/:id/drill/:chart     rows behind one bar / slice (?label=)
//   GET    /api/v2/dashboards                   this company's dashboards (a starter one is made on first visit)
//   POST   /api/v2/dashboards                   new dashboard            (company admin / KSS)
//   PUT    /api/v2/dashboards/:did              rename / set its charts  (company admin / KSS)
//   DELETE /api/v2/dashboards/:did                                      (company admin / KSS)
const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { wrap, isSuperadmin, resolveCompanyId } = require('../lib/access');
const V2 = require('../lib/v2Reports');

const router = express.Router();
router.use(requireAuth);

function companyOf(req, res) {
  const id = resolveCompanyId(req);
  if (!id) { res.status(400).json({ error: isSuperadmin(req.user) ? 'เลือกบริษัทก่อน (company_id)' : 'บัญชีนี้ไม่ได้ผูกกับบริษัท' }); return null; }
  return id;
}
const canEdit = (user) => isSuperadmin(user) || user.role === 'company_admin';

router.get('/catalog', wrap(async (req, res) => res.json({ categories: V2.catalog() })));

router.get('/filters', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  res.json(await V2.filters(cid));
}));

router.get('/reports/:id', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  const out = await V2.report(cid, req.params.id, req.query);
  if (!out) return res.status(404).json({ error: 'ไม่พบรายงานนี้' });
  res.json(out);
}));

router.get('/reports/:id/table', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  const out = await V2.table(cid, req.params.id, req.query);
  if (!out) return res.status(404).json({ error: 'รายงานนี้ไม่มีตาราง' });
  res.json(out);
}));

router.get('/reports/:id/drill/:chart', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  const out = await V2.drill(cid, req.params.id, req.params.chart, String(req.query.label || ''), req.query);
  if (!out) return res.status(404).json({ error: 'กราฟนี้ดูรายละเอียดไม่ได้' });
  res.json(out);
}));

// ---------- company facts for the settings page (read only) ----------
router.get('/company', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  const [[c]] = await pool.query(`SELECT name, company_code, data_source, auto_sync_mode, fmh_api_key_enc IS NOT NULL AS fmh FROM companies WHERE id = ?`, [cid]);
  if (!c) return res.status(404).json({ error: 'ไม่พบบริษัทนี้' });
  const [[s]] = await pool.query(`SELECT MAX(synced_at) AS last FROM fmh_report_cache WHERE company_id = ?`, [cid]);
  const { quota } = await require('../lib/fmhCache').estimatePulls(cid, []).catch(() => ({ quota: null }));
  // Last day POS sales cover, so people know how far cost-vs-sales figures go.
  const [[pos]] = await pool.query(`SELECT MAX(sale_date) AS through, COUNT(DISTINCT upload_id) AS files FROM pos_sales_daily WHERE company_id = ?`, [cid]).catch(() => [[{}]]);
  let lineReady = false;
  try { const bots = await require('../lib/line').bots.botsFor(cid); lineReady = bots.some((b) => require('../lib/line').bots.usable(b)); } catch { /* unknown */ }
  res.json({ name: c.name, code: c.company_code, data_source: c.data_source, auto_sync_mode: c.auto_sync_mode, fmh_connected: !!c.fmh, last_sync: s && s.last, quota, line_ready: lineReady, pos_through: (pos && pos.through) || null, pos_files: (pos && pos.files) || 0 });
}));

// ---------- kitchen / internal lists (value flow, kitchen bars) ----------
router.get('/settings', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  res.json({ ...(await V2.classification(cid)), can_edit: isSuperadmin(req.user) });
}));
router.put('/settings', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!isSuperadmin(req.user)) return res.status(403).json({ error: 'เฉพาะทีม KSS ที่ตั้งค่านี้ได้' });
  const b = req.body || {};
  res.json(await V2.saveClassification(cid, { kitchen: b.kitchen === undefined ? null : b.kitchen, internal: b.internal === undefined ? null : b.internal }));
}));

// ---------- dashboards ----------
// The starter dashboard a company gets on its first visit (Notion item 41.8:
// Claude decides): the purchasing and branch-receiving charts people use daily.
const STARTER = [
  { report: 'po-summary', chart: 'total' },
  { report: 'po-history', chart: 'awaiting-grn' },
  { report: 'purchase-analysis', chart: 'by-branch' },
  { report: 'purchase-analysis', chart: 'by-supplier' },
  { report: 'po-summary', chart: 'over-time' },
  { report: 'price-history', chart: 'rose-most' },
];
const validItems = (items) => (Array.isArray(items) ? items : [])
  .filter((i) => i && V2.REPORTS[i.report] && V2.catalog().some((c) => c.reports.some((r) => r.id === i.report && r.charts.some((ch) => ch.id === i.chart))))
  .slice(0, 40)
  .map((i) => ({ report: i.report, chart: i.chart, ...(i.wide ? { wide: true } : {}) }));
const shape = (d) => ({ id: d.id, name: d.name, items: JSON.parse(d.items_json || '[]'), sort_order: d.sort_order, updated_at: d.updated_at });

// The table is made by schema.sql on boot; made here too if that step was skipped.
let tableChecked = false;
async function ensureTable() {
  if (tableChecked) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS v2_boards (
    id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, name VARCHAR(120) NOT NULL, items_json TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0, created_by INT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX (company_id)
  ) DEFAULT CHARSET=utf8mb4`);
  tableChecked = true;
}
router.use('/dashboards', (req, res, next) => ensureTable().then(() => next(), next));

router.get('/dashboards', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  const [[co]] = await pool.query(`SELECT id FROM companies WHERE id = ?`, [cid]);
  if (!co) return res.status(404).json({ error: 'ไม่พบบริษัทนี้ เลือกบริษัทใหม่จากรายการมุมขวาบน' });
  let [rows] = await pool.query(`SELECT * FROM v2_boards WHERE company_id = ? ORDER BY sort_order, id`, [cid]);
  if (!rows.length) {
    await pool.query(`INSERT INTO v2_boards (company_id, name, items_json, created_by) VALUES (?, ?, ?, NULL)`, [cid, 'ภาพรวมการซื้อ', JSON.stringify(STARTER)]);
    [rows] = await pool.query(`SELECT * FROM v2_boards WHERE company_id = ? ORDER BY sort_order, id`, [cid]);
  }
  res.json({ dashboards: rows.map(shape), can_edit: canEdit(req.user) });
}));

router.post('/dashboards', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!canEdit(req.user)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัทที่สร้างแดชบอร์ดได้' });
  const name = String((req.body && req.body.name) || '').trim().slice(0, 120) || 'แดชบอร์ดใหม่';
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_boards WHERE company_id = ?`, [cid]);
  if (n >= 20) return res.status(409).json({ error: 'มีแดชบอร์ดครบ 20 หน้าแล้ว' });
  const [r] = await pool.query(`INSERT INTO v2_boards (company_id, name, items_json, sort_order, created_by) VALUES (?, ?, ?, ?, ?)`,
    [cid, name, JSON.stringify(validItems(req.body && req.body.items)), n, req.user.id]);
  const [[d]] = await pool.query(`SELECT * FROM v2_boards WHERE id = ?`, [r.insertId]);
  res.status(201).json(shape(d));
}));

router.put('/dashboards/:did', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!canEdit(req.user)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัทที่แก้แดชบอร์ดได้' });
  const [[d]] = await pool.query(`SELECT * FROM v2_boards WHERE id = ? AND company_id = ?`, [req.params.did, cid]);
  if (!d) return res.status(404).json({ error: 'ไม่พบแดชบอร์ดนี้' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) || d.name : d.name;
  const items = b.items !== undefined ? JSON.stringify(validItems(b.items)) : d.items_json;
  await pool.query(`UPDATE v2_boards SET name = ?, items_json = ? WHERE id = ?`, [name, items, d.id]);
  const [[out]] = await pool.query(`SELECT * FROM v2_boards WHERE id = ?`, [d.id]);
  res.json(shape(out));
}));

router.delete('/dashboards/:did', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!canEdit(req.user)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัทที่ลบแดชบอร์ดได้' });
  const [r] = await pool.query(`DELETE FROM v2_boards WHERE id = ? AND company_id = ?`, [req.params.did, cid]);
  if (!r.affectedRows) return res.status(404).json({ error: 'ไม่พบแดชบอร์ดนี้' });
  res.json({ ok: true });
}));

// Errors: logged in full; KSS staff also see the reason on screen, so a
// problem on staging can be read without opening the server logs.
router.use((err, req, res, next) => {
  console.error('v2 API error', req.method, req.originalUrl, err);
  if (res.headersSent) return next(err);
  const staff = req.user && isSuperadmin(req.user);
  res.status(500).json({ error: staff ? `ระบบขัดข้อง: ${err.code || ''} ${err.message}`.trim() : 'ระบบขัดข้อง ลองโหลดหน้าใหม่อีกครั้ง ถ้ายังไม่ได้แจ้งทีม KSS' });
});

module.exports = router;
