// Saved reports and dashboards (2.0). A dashboard is an ordered list of saved
// reports, each with a size; a company's first visit gets "ภาพรวม" built from
// the ready-made reports in lib/v2/query.js.
const pool = require('../../db/pool');
const query = require('./query');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const SIZES = ['s', 'm', 'l'];
const cleanName = (n, fallback) => String(n || '').trim().slice(0, 120) || fallback;
const parse = (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } };

function cleanLayout(layout, ownIds) {
  const seen = new Set();
  return (Array.isArray(layout) ? layout : [])
    .map((x) => ({ report_id: Number(x && x.report_id), size: SIZES.includes(x && x.size) ? x.size : 'm' }))
    .filter((x) => ownIds.has(x.report_id) && !seen.has(x.report_id) && seen.add(x.report_id))
    .slice(0, 30);
}

async function reportsOf(companyId) {
  const [rows] = await pool.query(`SELECT id, name, spec_json, updated_at FROM v2_reports WHERE company_id = ? ORDER BY id`, [companyId]);
  return rows.map((r) => ({ id: r.id, name: r.name, spec: query.normalize(parse(r.spec_json, {})), updated_at: r.updated_at }));
}
async function report(companyId, id) {
  const [[r]] = await pool.query(`SELECT id, name, spec_json FROM v2_reports WHERE id = ? AND company_id = ?`, [id, companyId]);
  if (!r) throw bad('ไม่พบรายงานนี้', 404);
  return { id: r.id, name: r.name, spec: query.normalize(parse(r.spec_json, {})) };
}
async function saveReport(companyId, { id, name, spec }, userId) {
  const clean = query.normalize(spec || {});
  const nm = cleanName(name, 'รายงานใหม่');
  if (id) {
    const [r] = await pool.query(`UPDATE v2_reports SET name = ?, spec_json = ? WHERE id = ? AND company_id = ?`, [nm, JSON.stringify(clean), id, companyId]);
    if (!r.affectedRows) throw bad('ไม่พบรายงานนี้', 404);
    return report(companyId, id);
  }
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_reports WHERE company_id = ?`, [companyId]);
  if (n.n >= 200) throw bad('บริษัทนี้มีรายงานครบ 200 แล้ว ลบรายงานที่ไม่ใช้ก่อน');
  const [r] = await pool.query(`INSERT INTO v2_reports (company_id, name, spec_json, created_by) VALUES (?, ?, ?, ?)`, [companyId, nm, JSON.stringify(clean), userId || null]);
  return report(companyId, r.insertId);
}
async function removeReport(companyId, id) {
  await pool.query(`DELETE FROM v2_reports WHERE id = ? AND company_id = ?`, [id, companyId]);
  const [ds] = await pool.query(`SELECT id, layout_json FROM v2_dashboards WHERE company_id = ?`, [companyId]);
  for (const d of ds) {
    const l = parse(d.layout_json, []).filter((x) => Number(x.report_id) !== id);
    await pool.query(`UPDATE v2_dashboards SET layout_json = ? WHERE id = ?`, [JSON.stringify(l), d.id]);
  }
}

// The first visit: "ภาพรวม" from the ready-made reports.
async function seed(companyId) {
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_dashboards WHERE company_id = ?`, [companyId]);
  if (n.n) return;
  const layout = [];
  for (const key of query.DEFAULT_DASHBOARD) {
    const t = query.TEMPLATES.find((x) => x.key === key);
    const r = await saveReport(companyId, { name: t.name, spec: t.spec });
    layout.push({ report_id: r.id, size: t.size });
  }
  await pool.query(`INSERT INTO v2_dashboards (company_id, name, layout_json, is_default) VALUES (?, 'ภาพรวม', ?, 1)`, [companyId, JSON.stringify(layout)]);
}

async function list(companyId) {
  await seed(companyId);
  const [rows] = await pool.query(`SELECT id, name, is_default, layout_json FROM v2_dashboards WHERE company_id = ? ORDER BY is_default DESC, id`, [companyId]);
  return rows.map((d) => ({ id: d.id, name: d.name, is_default: !!d.is_default, reports: parse(d.layout_json, []).length }));
}
async function get(companyId, id) {
  await seed(companyId);
  const [[d]] = id
    ? await pool.query(`SELECT * FROM v2_dashboards WHERE id = ? AND company_id = ?`, [id, companyId])
    : await pool.query(`SELECT * FROM v2_dashboards WHERE company_id = ? ORDER BY is_default DESC, id LIMIT 1`, [companyId]);
  if (!d) throw bad('ไม่พบแดชบอร์ดนี้', 404);
  return { id: d.id, name: d.name, is_default: !!d.is_default, layout: parse(d.layout_json, []) };
}
async function create(companyId, { name, copy_of }) {
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_dashboards WHERE company_id = ?`, [companyId]);
  if (n.n >= 30) throw bad('มีแดชบอร์ดครบ 30 แล้ว');
  let layout = [];
  if (copy_of) layout = (await get(companyId, Number(copy_of))).layout;
  const [r] = await pool.query(`INSERT INTO v2_dashboards (company_id, name, layout_json) VALUES (?, ?, ?)`, [companyId, cleanName(name, 'แดชบอร์ดใหม่'), JSON.stringify(layout)]);
  return get(companyId, r.insertId);
}
async function update(companyId, id, { name, layout, is_default }) {
  const d = await get(companyId, id);
  const sets = [], vals = [];
  if (name !== undefined) { sets.push('name = ?'); vals.push(cleanName(name, d.name)); }
  if (layout !== undefined) {
    const [own] = await pool.query(`SELECT id FROM v2_reports WHERE company_id = ?`, [companyId]);
    sets.push('layout_json = ?'); vals.push(JSON.stringify(cleanLayout(layout, new Set(own.map((r) => r.id)))));
  }
  if (is_default === true) {
    await pool.query(`UPDATE v2_dashboards SET is_default = 0 WHERE company_id = ?`, [companyId]);
    sets.push('is_default = 1');
  }
  if (sets.length) await pool.query(`UPDATE v2_dashboards SET ${sets.join(', ')} WHERE id = ? AND company_id = ?`, [...vals, id, companyId]);
  return get(companyId, id);
}
async function remove(companyId, id) {
  const d = await get(companyId, id);
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM v2_dashboards WHERE company_id = ?`, [companyId]);
  if (n.n <= 1) throw bad('ต้องมีแดชบอร์ดอย่างน้อย 1 อัน');
  await pool.query(`DELETE FROM v2_dashboards WHERE id = ? AND company_id = ?`, [id, companyId]);
  if (d.is_default) await pool.query(`UPDATE v2_dashboards SET is_default = 1 WHERE company_id = ? ORDER BY id LIMIT 1`, [companyId]);
}
async function addReport(companyId, dashboardId, reportId, size = 'm') {
  const d = await get(companyId, dashboardId);
  return update(companyId, dashboardId, { layout: [...d.layout.filter((x) => x.report_id !== reportId), { report_id: reportId, size }] });
}

// A dashboard with every report's data. `override` = { range, outlets } from the
// dashboard's own filter bar; it applies to every report that has dates.
async function render(companyId, id, override = {}) {
  const d = await get(companyId, id);
  const all = new Map((await reportsOf(companyId)).map((r) => [r.id, r]));
  const items = await Promise.all(d.layout.filter((x) => all.has(x.report_id)).map(async (x) => {
    const r = all.get(x.report_id);
    const spec = { ...r.spec };
    if (override.range && query.SOURCES[spec.source] && !query.SOURCES[spec.source].now) { spec.range = override.range; if (override.range === 'custom') { spec.from = override.from; spec.to = override.to; } }
    if (Array.isArray(override.outlets) && override.outlets.length) spec.outlets = override.outlets;
    try { return { report_id: r.id, name: r.name, size: x.size, data: await query.run(companyId, spec) }; }
    catch (e) { console.error('v2 report failed', r.id, e.message); return { report_id: r.id, name: r.name, size: x.size, error: 'ดึงข้อมูลรายงานนี้ไม่สำเร็จ' }; }
  }));
  return { dashboard: d, items };
}

module.exports = { reportsOf, report, saveReport, removeReport, list, get, create, update, remove, addReport, render, seed };
