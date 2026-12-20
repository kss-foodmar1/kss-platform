// Day-to-day support loop between customers and KSS staff.
//
//   customer  POST /api/support            { kind, message, context }   report a problem from the page
//             GET  /api/support/mine       own company's requests and where each stands
//             GET  /api/support/widgets    widget names, for "already exists?" before a data wish
//             GET  /api/health             Settings › สถานะระบบ (company admin)
//   KSS       GET  /api/admin/ops/attention   companies that need looking after, worst first
//             GET  /api/admin/ops/support      ?status=open|doing|done&company_id=
//             PATCH /api/admin/ops/support/:id { status, note }
const express = require('express');
const pool = require('../db/pool');
const { requireAuth, requireSuperadmin, requireCompanyAdmin } = require('../middleware/auth');
const { wrap, resolveCompanyId } = require('../lib/access');
const { healthFor, issueScore, RANK } = require('../lib/health');

// wish: data the customer wants to see that no widget shows yet. feedback: anything else they think.
const KINDS = ['data', 'connect', 'howto', 'billing', 'other', 'wish', 'feedback', 'bug', 'request'];
const STATUSES = ['open', 'doing', 'done'];
const DAILY_LIMIT = 8; // per user, so one stuck screen cannot flood the queue

const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);

// Customers sometimes paste a key or a card number into a free-text box. Anything
// that looks like a secret is replaced before it is stored.
function maskSecrets(text) {
  return String(text)
    .replace(/\b(?:\d[ -]?){13,19}\b/g, '[ซ่อน]')
    .replace(/[A-Za-z0-9_\-+\/=]{24,}/g, '[ซ่อน]');
}
const clean = (v, n) => maskSecrets(clip(v, n));

// One screenshot per request, sent as a data URL. The type is read from the bytes, not the label.
const MAX_IMAGE = 1.5 * 1024 * 1024;
function readImage(dataUrl) {
  if (!dataUrl) return null;
  const m = /^data:image\/[a-z+]+;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) throw Object.assign(new Error('แนบได้เฉพาะรูป JPG, PNG หรือ WebP'), { status: 400 });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > MAX_IMAGE) throw Object.assign(new Error('รูปใหญ่เกิน 1.5 MB'), { status: 400 });
  const type = buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg'
    : buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
    : buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
  if (!type) throw Object.assign(new Error('แนบได้เฉพาะรูป JPG, PNG หรือ WebP'), { status: 400 });
  return { buf, type };
}
const sendImage = (res, row) => {
  if (!row || !row.image_data) return res.status(404).json({ error: 'ไม่มีรูป' });
  res.set({ 'Content-Type': row.image_type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
  res.send(row.image_data);
};
const RETENTION_MONTHS = 12;
async function purgeOld() {
  const [r] = await pool.query(`DELETE FROM support_requests WHERE status = 'done' AND COALESCE(handled_at, created_at) < (NOW() - INTERVAL ? MONTH)`, [RETENTION_MONTHS]);
  return r.affectedRows;
}

// Only these keys are kept, each clipped; nothing else the browser sends is stored.
function cleanContext(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, n] of [['page', 80], ['dashboard_name', 120], ['widget_title', 120], ['filters', 300], ['error', 300], ['date_range', 60], ['asked_ai', 300], ['suggested', 300], ['branch', 120], ['supplier', 120], ['doc_ref', 80]]) {
    if (c[k]) out[k] = clean(c[k], n);
  }
  if (Number.isInteger(Number(c.dashboard_id)) && Number(c.dashboard_id) > 0) out.dashboard_id = Number(c.dashboard_id);
  return out;
}

// ----- customer side -----
const customerRouter = express.Router();
customerRouter.use(requireAuth);

customerRouter.post(
  '/',
  wrap(async (req, res) => {
    if (!req.user.company_id) return res.status(400).json({ error: 'บัญชีทีม KSS แจ้งปัญหาผ่านช่องนี้ไม่ได้' });
    const b = req.body || {};
    const message = clean(b.message, 1000).trim();
    if (message.length < 5) return res.status(400).json({ error: 'บอกหน่อยว่าเกิดอะไรขึ้น (อย่างน้อย 5 ตัวอักษร)' });
    const kind = KINDS.includes(b.kind) ? b.kind : 'other';
    const [[today]] = await pool.query(
      `SELECT COUNT(*) AS n FROM support_requests WHERE user_id = ? AND created_at >= (NOW() - INTERVAL 1 DAY)`, [req.user.id]);
    if (today.n >= DAILY_LIMIT) return res.status(429).json({ error: 'วันนี้แจ้งครบจำนวนที่กำหนดแล้ว รอทีมงานตอบกลับก่อนนะ' });
    let img;
    try { img = readImage(b.image); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
    const [r] = await pool.query(
      `INSERT INTO support_requests (company_id, user_id, kind, message, context_json, urgent, image_data, image_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.user.company_id, req.user.id, kind, message, JSON.stringify(cleanContext(b.context)), !!b.urgent, img ? img.buf : null, img ? img.type : null]
    );
    res.status(201).json({ ok: true, id: r.insertId });
  })
);

customerRouter.get(
  '/mine',
  wrap(async (req, res) => {
    if (!req.user.company_id) return res.json({ list: [] });
    // A company admin sees the whole company's requests; a viewer sees their own.
    const own = req.user.role === 'company_admin';
    const [rows] = await pool.query(
      `SELECT r.id, r.kind, r.message, r.status, r.note, r.created_at, r.handled_at, r.reply_unseen, r.urgent, r.followup, r.reopened, r.confirmed_at,
              (r.image_data IS NOT NULL) AS has_image, u.display_name AS who
         FROM support_requests r LEFT JOIN users u ON u.id = r.user_id
        WHERE r.company_id = ? ${own ? '' : 'AND r.user_id = ?'} ORDER BY r.reply_unseen DESC, r.created_at DESC LIMIT 20`,
      own ? [req.user.company_id] : [req.user.company_id, req.user.id]
    );
    rows.forEach((r) => { r.reply_unseen = !!r.reply_unseen; r.urgent = !!r.urgent; r.has_image = !!r.has_image; });
    res.json({ list: rows, unseen: rows.filter((r) => r.reply_unseen).length });
  })
);

// Requests this person may see: the whole company for its admin, own ones otherwise.
async function ownRequest(req, id) {
  const own = req.user.role === 'company_admin';
  const [[row]] = await pool.query(
    `SELECT * FROM support_requests WHERE id = ? AND company_id = ? ${own ? '' : 'AND user_id = ?'}`,
    own ? [id, req.user.company_id] : [id, req.user.company_id, req.user.id]);
  return row || null;
}
customerRouter.get('/:id(\\d+)/image', wrap(async (req, res) => sendImage(res, req.user.company_id ? await ownRequest(req, req.params.id) : null)));

// "ยังไม่หาย": the customer opens a finished request again, with what they still see.
customerRouter.post(
  '/:id(\\d+)/reopen',
  wrap(async (req, res) => {
    const row = req.user.company_id ? await ownRequest(req, req.params.id) : null;
    if (!row) return res.status(404).json({ error: 'ไม่พบเรื่องนี้' });
    if (row.status !== 'done') return res.status(409).json({ error: 'เรื่องนี้ยังเปิดอยู่' });
    const msg = clean((req.body || {}).message, 1000).trim();
    if (msg.length < 5) return res.status(400).json({ error: 'บอกหน่อยว่ายังเห็นอะไรอยู่ (อย่างน้อย 5 ตัวอักษร)' });
    await pool.query(`UPDATE support_requests SET status = 'open', followup = ?, reopened = reopened + 1, confirmed_at = NULL, reply_unseen = FALSE WHERE id = ?`, [msg, row.id]);
    res.json({ ok: true });
  })
);
// "แก้แล้ว ใช้ได้": the customer confirms a finished request.
customerRouter.post(
  '/:id(\\d+)/confirm',
  wrap(async (req, res) => {
    const row = req.user.company_id ? await ownRequest(req, req.params.id) : null;
    if (!row) return res.status(404).json({ error: 'ไม่พบเรื่องนี้' });
    if (row.status !== 'done') return res.status(409).json({ error: 'เรื่องนี้ยังไม่เสร็จ' });
    await pool.query(`UPDATE support_requests SET confirmed_at = NOW() WHERE id = ?`, [row.id]);
    res.json({ ok: true });
  })
);

// The customer opened their requests: replies are read.
customerRouter.post(
  '/seen',
  wrap(async (req, res) => {
    if (!req.user.company_id) return res.json({ ok: true });
    const own = req.user.role === 'company_admin';
    await pool.query(
      `UPDATE support_requests SET reply_unseen = FALSE WHERE company_id = ? ${own ? '' : 'AND user_id = ?'} AND reply_unseen = TRUE`,
      own ? [req.user.company_id] : [req.user.company_id, req.user.id]
    );
    res.json({ ok: true });
  })
);

// The widget catalogue in brief, for "is there already a widget for this?" before a
// data wish becomes a ticket (public/feedback.js scores it in the browser). Names and
// descriptions only; anyone signed in may read it.
customerRouter.get(
  '/widgets',
  wrap(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT id, template_key, name, description, category, report_source, default_config_json FROM widget_templates WHERE active = TRUE ORDER BY sort_order, id`
    );
    // Would it show numbers for this company? A widget that needs a POS file the
    // shop has not uploaded is still listed, with why, so nobody adds an empty one.
    const starter = require('../lib/starter');
    const cid = req.user.company_id;
    const facts = cid ? await starter.companyFacts(cid) : null;
    // Which of this person's dashboards already show each widget: "it's already here, go to it"
    // beats "add it". A company admin sees every dashboard of the company; anyone else the ones shared with them.
    const on = new Map();
    if (cid) {
      const own = req.user.role === 'company_admin';
      const [use] = await pool.query(
        `SELECT w.id AS wid, w.widget_template_id AS tid, d.id AS did, w.title FROM dashboard_widgets w JOIN dashboards d ON d.id = w.dashboard_id
          ${own ? '' : 'JOIN user_dashboard_access a ON a.dashboard_id = d.id AND a.user_id = ?'}
          WHERE d.company_id = ? AND d.active = TRUE`,
        own ? [cid] : [req.user.id, cid]
      );
      // every copy: the same widget can sit on two dashboards, or twice with different scopes
      use.forEach((u) => { if (!on.has(u.tid)) on.set(u.tid, []); on.get(u.tid).push({ wid: u.wid, did: u.did, title: u.title || null }); });
    }
    res.json({
      list: rows.map(({ default_config_json, report_source, ...t }) => {
        const why = facts ? starter.whyNotReady({ report_source, default_config_json }, facts) : null;
        return { ...t, on: on.get(t.id) || [], needs: why && why !== 'FMH ยังไม่มีข้อมูลรายงานนี้' ? why : null, empty: why === 'FMH ยังไม่มีข้อมูลรายงานนี้' };
      }),
    });
  })
);

const healthRouter = express.Router();
healthRouter.get(
  '/',
  requireAuth,
  requireCompanyAdmin,
  wrap(async (req, res) => {
    const id = resolveCompanyId(req);
    if (!id) return res.status(400).json({ error: 'company_id required' });
    const h = (await healthFor([id])).get(id);
    if (!h) return res.status(404).json({ error: 'ไม่พบบริษัทนี้' });
    // The raw FMH error text is for KSS staff; the customer gets the plain-language fix.
    const checks = req.user.role === 'kss_superadmin' ? h.checks : h.checks.map(({ raw, ...rest }) => rest);
    res.json({ level: h.level, checks, open_support: h.open_support });
  })
);

// ----- KSS side -----
const adminRouter = express.Router();
adminRouter.use(requireAuth, requireSuperadmin);

adminRouter.get(
  '/attention',
  wrap(async (req, res) => {
    const all = await healthFor();
    const queue = [];
    const totals = { bad: 0, warn: 0, ok: 0 };
    for (const h of all.values()) {
      if (h.company.status === 'demo') continue;
      totals[h.level === 'off' ? 'ok' : h.level]++;
      const issues = h.checks.filter((c) => c.state === 'bad' || c.state === 'warn');
      if (!issues.length && !h.open_support) continue;
      queue.push({
        company_id: h.company.id, name: h.company.name, code: h.company.company_code, status: h.company.status,
        level: h.level, issues: issues.sort((a, b) => issueScore(b) - issueScore(a)), open_support: h.open_support,
        score: Math.max(0, ...issues.map(issueScore)) + h.open_support * 5,
      });
    }
    queue.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'th'));
    const [[sg]] = await pool.query(`SELECT COUNT(*) AS n FROM signup_requests WHERE status = 'pending'`);
    const [[ms]] = await pool.query(`SELECT COUNT(DISTINCT question) AS n FROM ai_feedback WHERE kind IN ('miss','down') AND status = 'open' AND created_at >= (NOW() - INTERVAL 30 DAY)`);
    const [[sp]] = await pool.query(`SELECT COUNT(*) AS n, SUM(status = 'open') AS fresh FROM support_requests WHERE status <> 'done'`);
    res.json({
      totals, queue,
      inbox: { signups: sg.n, chat_misses: ms.n, support: sp.n || 0, support_new: Number(sp.fresh) || 0 },
    });
  })
);

adminRouter.get(
  '/support',
  wrap(async (req, res) => {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const cid = Number(req.query.company_id) || null;
    const where = [], args = [];
    if (status) { where.push('r.status = ?'); args.push(status); } else { where.push(`r.status <> 'done'`); }
    if (cid) { where.push('r.company_id = ?'); args.push(cid); }
    // ?kind=ideas: data wishes and feedback only (what customers want next), apart from problems
    if (req.query.kind === 'ideas') where.push(`r.kind IN ('wish','feedback','request')`);
    else if (req.query.kind === 'questions') where.push(`r.kind = 'howto'`);
    else if (req.query.kind === 'problems') where.push(`r.kind NOT IN ('wish','feedback','request','howto')`);
    const [rows] = await pool.query(
      `SELECT r.id, r.company_id, c.name AS company, r.kind, r.message, r.context_json, r.status, r.note, r.created_at, r.handled_at,
              r.urgent, r.followup, r.reopened, r.confirmed_at, (r.image_data IS NOT NULL) AS has_image,
              u.display_name AS who, u.email AS who_email, h.display_name AS handler
         FROM support_requests r JOIN companies c ON c.id = r.company_id
         LEFT JOIN users u ON u.id = r.user_id LEFT JOIN users h ON h.id = r.handled_by
        WHERE ${where.join(' AND ')} ORDER BY (r.status <> 'done' AND r.urgent) DESC, (r.status = 'open') DESC, r.created_at DESC LIMIT 100`,
      args
    );
    rows.forEach((r) => { try { r.context = JSON.parse(r.context_json || '{}'); } catch (e) { r.context = {}; } delete r.context_json; r.urgent = !!r.urgent; r.has_image = !!r.has_image; });
    res.json({ list: rows });
  })
);

adminRouter.get('/support/:id(\\d+)/image', wrap(async (req, res) => {
  const [[row]] = await pool.query(`SELECT image_data, image_type FROM support_requests WHERE id = ?`, [req.params.id]);
  sendImage(res, row);
}));

adminRouter.patch(
  '/support/:id',
  wrap(async (req, res) => {
    const b = req.body || {};
    const status = STATUSES.includes(b.status) ? b.status : null;
    if (!status) return res.status(400).json({ error: 'status ไม่ถูกต้อง' });
    const note = b.note == null ? null : clean(b.note, 500);
    // the customer's bell lights up when there is something new for them to read
    const [[before]] = await pool.query(`SELECT status, note FROM support_requests WHERE id = ?`, [req.params.id]);
    const news = !!before && ((note || '') !== (before.note || '') || status !== before.status) && (!!note || status === 'done');
    // KSS may file a request under another kind while sorting it (e.g. a bug that is really a data question).
    const kind = KINDS.includes(b.kind) ? b.kind : null;
    const [r] = await pool.query(
      `UPDATE support_requests SET status = ?, note = ?, handled_by = ?, handled_at = NOW()${kind ? ', kind = ?' : ''}${news ? ', reply_unseen = TRUE' : ''} WHERE id = ?`,
      kind ? [status, note, req.user.id, kind, req.params.id] : [status, note, req.user.id, req.params.id]
    );
    if (!r.affectedRows) return res.status(404).json({ error: 'ไม่พบรายการ' });
    res.json({ ok: true });
  })
);

module.exports = { customerRouter, healthRouter, adminRouter, purgeOld };
