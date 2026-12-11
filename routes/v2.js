// KSS Dashboard 2.0 API. Everything reads the central store (lib/v2/store.js),
// never the old widgets. A client sees reports and what the bot is chasing; a
// company admin also sets up the company; KSS staff pick a company with
// ?company_id= (lib/access.js decides which company a request acts on).
//
//   GET  /api/v2/me                       who, which company, setup state, companies (KSS)
//   GET  /api/v2/home                     the ready-made home page
//   GET  /api/v2/reports                  the report list
//   GET  /api/v2/reports/purchases-vs-sales?from&to&grain
//   GET  /api/v2/chase?status=open|closed open (or recently closed) issues the bot chases
//   POST /api/v2/chase/:id/note           { note, done }
//   POST /api/v2/ask                      { question } the same AI as in LINE, from the web
//   POST /api/v2/sync                     read the data again now and refresh the chase list
//   GET  /api/v2/setup                    the 3 setup steps: FMH, POS, LINE
//   GET  /api/v2/settings  PUT            the bot's settings (one place)
//   GET  /api/v2/outlets                  outlets and the raw names matched to them
//   PUT  /api/v2/outlets/:id              { name }
//   PUT  /api/v2/aliases/:id              { outlet_id, ignore }
//   POST /api/v2/line/code                a code to tie one more LINE group
//   PUT  /api/v2/line/groups/:gid         { mode, outlet_id }
//   PUT  /api/v2/line/members/:mid        { role, outlets }
//   DELETE /api/v2/line/members/:mid
//   POST /api/v2/line/chase-now           send a chase round now (in or out of work hours)
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { wrap, resolveCompanyId, isSuperadmin } = require('../lib/access');
const pool = require('../db/pool');
const store = require('../lib/v2/store');
const reports = require('../lib/v2/reports');
const chase = require('../lib/v2/chase');
const v2line = require('../lib/v2/line');

const router = express.Router();
router.use(requireAuth);

const send = (fn) => wrap(async (req, res) => {
  try { await fn(req, res); } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});
const company = wrap(async (req, res, next) => {
  const id = resolveCompanyId(req);
  if (!id) return res.status(400).json({ error: isSuperadmin(req.user) ? 'เลือกบริษัทก่อน' : 'บัญชีนี้ยังไม่ผูกกับบริษัท' });
  const [[c]] = await pool.query(`SELECT id, name, data_source, fmh_api_key_enc IS NOT NULL AS has_key FROM companies WHERE id = ?`, [id]);
  if (!c) return res.status(404).json({ error: 'ไม่พบบริษัทนี้' });
  req.companyId = id;
  req.company = c;
  next();
});
const admin = (req, res, next) => (isSuperadmin(req.user) || req.user.role === 'company_admin' ? next() : res.status(403).json({ error: 'เฉพาะผู้ดูแลของบริษัท' }));
const intParam = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };
const isoOr = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : undefined);

router.get('/me', send(async (req, res) => {
  const u = req.user;
  const out = { user: { id: u.id, name: u.name || u.email, email: u.email, role: u.role }, is_kss: isSuperadmin(u), can_admin: isSuperadmin(u) || u.role === 'company_admin' };
  if (out.is_kss) {
    const [cs] = await pool.query(`SELECT c.id, c.name, COALESCE(s.enabled, 0) AS v2 FROM companies c LEFT JOIN v2_settings s ON s.company_id = c.id WHERE c.status <> 'suspended' ORDER BY v2 DESC, c.name`);
    out.companies = cs.map((c) => ({ id: c.id, name: c.name, v2: !!c.v2 }));
  }
  const id = resolveCompanyId(req);
  if (id) {
    const [[c]] = await pool.query(`SELECT id, name, data_source FROM companies WHERE id = ?`, [id]);
    if (c) {
      const s = await store.settings(id);
      out.company = { id: c.id, name: c.name, demo: c.data_source === 'demo', v2_enabled: !!s.enabled, bot_name: s.bot_name, setup_done: !!(s.setup && s.setup.done) };
    }
  }
  res.json(out);
}));

router.get('/home', company, send(async (req, res) => res.json(await reports.home(req.companyId))));
router.get('/reports', company, send(async (req, res) => res.json({ reports: reports.REPORTS })));
router.get('/reports/purchases-vs-sales', company, send(async (req, res) => {
  res.json(await reports.purchasesVsSales(req.companyId, { from: isoOr(req.query.from), to: isoOr(req.query.to), grain: req.query.grain }));
}));

router.get('/chase', company, send(async (req, res) => {
  if (req.query.status === 'closed') return res.json({ items: await chase.recentClosed(req.companyId, 30) });
  res.json({ items: await chase.openItems(req.companyId, { limit: 200 }) });
}));
router.post('/chase/:id/note', company, send(async (req, res) => {
  const { note, done } = req.body || {};
  const r = await chase.noteOn(req.companyId, intParam(req.params.id), { note, done: !!done, by: req.user.name || req.user.email });
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json(r);
}));

router.post('/ask', company, send(async (req, res) => {
  const q = String((req.body && req.body.question) || '').trim();
  if (!q) return res.status(400).json({ error: 'พิมพ์คำถามก่อน' });
  const r = await require('../lib/v2/agent').answer(req.companyId, { question: q.slice(0, 1500), askerName: req.user.name || '' });
  res.json({ answer: r.text, usage: await require('../lib/v2/agent').usage(req.companyId) });
}));

router.post('/sync', company, admin, send(async (req, res) => {
  const r = await store.sync(req.companyId);
  const c = await chase.refresh(req.companyId);
  res.json({ ok: true, sync: r, chase: c, freshness: await store.freshness(req.companyId) });
}));

// ---------- setup ----------
async function setupView(req) {
  const id = req.companyId;
  const s = await store.settings(id);
  const pos = require('../lib/posSales');
  const [fresh, ov, bots, codes, groups] = await Promise.all([
    store.freshness(id),
    pos.overview(id).catch(() => null),
    require('../lib/lineBots').botsFor(id),
    require('../lib/lineGroups').codesOf(id).catch(() => []),
    pool.query(
      `SELECT g.id, g.label, g.enabled, g.members, g.bot_id, v.mode, v.outlet_id,
              (SELECT COUNT(*) FROM v2_line_members m WHERE m.line_group_id = g.id AND m.role IS NOT NULL) AS registered
       FROM line_groups g LEFT JOIN v2_line_groups v ON v.line_group_id = g.id WHERE g.company_id = ? ORDER BY g.id`, [id]).then((r) => r[0]),
  ]);
  const [members] = await pool.query(`SELECT id, line_group_id, display_name, role, outlets, last_seen_at FROM v2_line_members WHERE company_id = ? ORDER BY id`, [id]);
  const usable = bots.filter((b) => b && (b.kind === 'central' || b.active));
  const bot = usable.find((b) => b.kind === 'special') || usable[0] || null;
  const friendUrl = bot ? (bot.add_friend_url || (bot.basic_id ? `https://line.me/R/ti/p/${encodeURIComponent(bot.basic_id)}` : '')) : '';
  const posUploads = ov && Array.isArray(ov.uploads) ? ov.uploads.length : 0;
  const steps = {
    fmh: { done: !!req.company.has_key || req.company.data_source === 'demo', demo: req.company.data_source === 'demo', purchases_to: fresh.purchases.last, rows: fresh.purchases.rows },
    pos: { done: fresh.sales.rows > 0, uploads: posUploads, sales_to: fresh.sales.last, profiles: ov && ov.profiles ? ov.profiles : [] },
    line: { done: groups.length > 0, groups: groups.map((g) => ({ ...g, enabled: !!g.enabled, mode: g.mode || 'all' })), codes: codes.filter((c) => !c.used_group_id && new Date(c.expires) > new Date()), bot: bot ? { id: bot.id, name: bot.display_name || bot.name, basic_id: bot.basic_id || '', friend_url: friendUrl } : null },
  };
  return {
    steps,
    enabled: !!s.enabled,
    done: !!(s.setup && s.setup.done),
    outlets: await store.outletsOf(id),
    unmatched: (await store.aliasesOf(id)).filter((a) => !a.outlet_id && !a.ignored),
    members: members.map((m) => ({ ...m, outlets: (() => { try { return JSON.parse(m.outlets || '[]'); } catch (e) { return []; } })() })),
    last_sync_at: s.last_sync_at, last_sync_note: s.last_sync_note,
    ai_ready: require('../lib/v2/agent').ready(),
  };
}
router.get('/setup', company, admin, send(async (req, res) => res.json(await setupView(req))));
router.post('/setup/finish', company, admin, send(async (req, res) => {
  const s = await store.settings(req.companyId);
  await store.saveSettings(req.companyId, { enabled: true, setup: { ...(s.setup || {}), done: true, done_at: new Date().toISOString() } }, { kss: isSuperadmin(req.user) });
  await store.sync(req.companyId);
  await chase.refresh(req.companyId);
  res.json(await setupView(req));
}));

router.get('/settings', company, send(async (req, res) => {
  const s = await store.settings(req.companyId);
  res.json({ settings: s, packages: store.PACKAGES, jobs: chase.JOB_LABEL, usage: await require('../lib/v2/agent').usage(req.companyId), ai_ready: require('../lib/v2/agent').ready(), is_kss: isSuperadmin(req.user) });
}));
router.put('/settings', company, admin, send(async (req, res) => {
  await store.saveSettings(req.companyId, req.body || {}, { kss: isSuperadmin(req.user) });
  res.json({ settings: await store.settings(req.companyId) });
}));

router.get('/outlets', company, send(async (req, res) => res.json({ outlets: await store.outletsOf(req.companyId), aliases: await store.aliasesOf(req.companyId) })));
router.put('/outlets/:id', company, admin, send(async (req, res) => {
  await store.renameOutlet(req.companyId, intParam(req.params.id), { name: (req.body || {}).name, active: (req.body || {}).active });
  res.json({ outlets: await store.outletsOf(req.companyId) });
}));
router.put('/aliases/:id', company, admin, send(async (req, res) => {
  const { outlet_id, ignore } = req.body || {};
  await store.setAlias(req.companyId, intParam(req.params.id), { outlet_id: outlet_id ? intParam(outlet_id) : null, ignore: !!ignore });
  res.json({ outlets: await store.outletsOf(req.companyId), aliases: await store.aliasesOf(req.companyId) });
}));

// ---------- LINE ----------
router.post('/line/code', company, admin, send(async (req, res) => {
  const lb = require('../lib/lineBots');
  const bots = (await lb.botsFor(req.companyId)).filter((b) => b && (b.kind === 'central' || b.active));
  const bot = bots.find((b) => b.id === intParam((req.body || {}).bot_id)) || bots.find((b) => b.kind === 'special') || bots[0];
  if (!bot) return res.status(409).json({ error: 'ยังไม่มีบอท LINE ที่พร้อมใช้ ติดต่อทีม KSS' });
  const c = await require('../lib/lineGroups').createCode(req.companyId, bot.id, String((req.body || {}).label || '').slice(0, 80));
  res.json({ code: c.code, expires: c.expires });
}));
router.put('/line/groups/:gid', company, admin, send(async (req, res) => {
  const { mode, outlet_id } = req.body || {};
  await v2line.setGroup(req.companyId, intParam(req.params.gid), { mode, outlet_id });
  res.json({ ok: true });
}));
router.put('/line/members/:mid', company, admin, send(async (req, res) => {
  const { role, outlets } = req.body || {};
  await v2line.updateMember(req.companyId, intParam(req.params.mid), { role, outlets });
  res.json({ ok: true });
}));
router.delete('/line/members/:mid', company, admin, send(async (req, res) => {
  await v2line.removeMember(req.companyId, intParam(req.params.mid));
  res.json({ ok: true });
}));
router.post('/line/chase-now', company, admin, send(async (req, res) => {
  await chase.refresh(req.companyId);
  res.json({ groups: await v2line.chaseRound(req.companyId, { force: true }) });
}));

module.exports = router;
