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

router.get('/dashboards', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  let [rows] = await pool.query(`SELECT * FROM v2_dashboards WHERE company_id = ? ORDER BY sort_order, id`, [cid]);
  if (!rows.length) {
    await pool.query(`INSERT INTO v2_dashboards (company_id, name, items_json, created_by) VALUES (?, ?, ?, NULL)`, [cid, 'ภาพรวมการซื้อ', JSON.stringify(STARTER)]);
    [rows] = await pool.query(`SELECT * FROM v2_dashboards WHERE company_id = ? ORDER BY sort_order, id`, [cid]);
  }
  res.json({ dashboards: rows.map(shape), can_edit: canEdit(req.user) });
}));

router.post('/dashboards', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!canEdit(req.user)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัทที่สร้างแดชบอร์ดได้' });
  const name = String((req.body && req.body.name) || '').trim().slice(0, 120) || 'แดชบอร์ดใหม่';
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_dashboards WHERE company_id = ?`, [cid]);
  if (n >= 20) return res.status(409).json({ error: 'มีแดชบอร์ดครบ 20 หน้าแล้ว' });
  const [r] = await pool.query(`INSERT INTO v2_dashboards (company_id, name, items_json, sort_order, created_by) VALUES (?, ?, ?, ?, ?)`,
    [cid, name, JSON.stringify(validItems(req.body && req.body.items)), n, req.user.id]);
  const [[d]] = await pool.query(`SELECT * FROM v2_dashboards WHERE id = ?`, [r.insertId]);
  res.status(201).json(shape(d));
}));

router.put('/dashboards/:did', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!canEdit(req.user)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัทที่แก้แดชบอร์ดได้' });
  const [[d]] = await pool.query(`SELECT * FROM v2_dashboards WHERE id = ? AND company_id = ?`, [req.params.did, cid]);
  if (!d) return res.status(404).json({ error: 'ไม่พบแดชบอร์ดนี้' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) || d.name : d.name;
  const items = b.items !== undefined ? JSON.stringify(validItems(b.items)) : d.items_json;
  await pool.query(`UPDATE v2_dashboards SET name = ?, items_json = ? WHERE id = ?`, [name, items, d.id]);
  const [[out]] = await pool.query(`SELECT * FROM v2_dashboards WHERE id = ?`, [d.id]);
  res.json(shape(out));
}));

router.delete('/dashboards/:did', wrap(async (req, res) => {
  const cid = companyOf(req, res); if (!cid) return;
  if (!canEdit(req.user)) return res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัทที่ลบแดชบอร์ดได้' });
  const [r] = await pool.query(`DELETE FROM v2_dashboards WHERE id = ? AND company_id = ?`, [req.params.did, cid]);
  if (!r.affectedRows) return res.status(404).json({ error: 'ไม่พบแดชบอร์ดนี้' });
  res.json({ ok: true });
}));

module.exports = router;
