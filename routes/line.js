// LINE bot settings (KSS staff, or the company's own admin) and the public webhooks LINE calls.
// KSS owns every bot; a company only ties its groups to one and chooses what each group receives.
//
//   GET    /api/line/companies/:id                      settings: groups, open codes, bots, quota (secrets never returned)
//   PUT    /api/line/companies/:id                      { enabled, watch: { price: { line, threshold, min_impact }, … }, summary: [keys] }
//   POST   /api/line/companies/:id/codes                { bot_id?, label? } a one-use code to tie one more group
//   DELETE /api/line/companies/:id/codes/:code          cancel an unused code
//   PUT    /api/line/companies/:id/groups/:gid          { label, enabled, watchers, branches, min_severity, numbers }
//   DELETE /api/line/companies/:id/groups/:gid          unbind the group
//   POST   /api/line/companies/:id/groups/:gid/test     plain test message to one group
//   POST   /api/line/companies/:id/test                 …to every group
//   POST   /api/line/companies/:id/send                 { force } send what is new to every group now
//   POST   /api/line/companies/:id/bots                 KSS only: { name, channel_secret, access_token, monthly_quota } a special bot
//   PUT    /api/line/companies/:id/bots/:bid            KSS only: { name, monthly_quota, active, channel_secret, access_token }
//   DELETE /api/line/companies/:id/bots/:bid            KSS only: remove a special bot that has no groups
//   GET    /api/line/shared                             KSS only: every bot and company against its quota, and who is near the ceiling
//   POST   /api/line/reset                              KSS only: { confirm: 'ล้างข้อมูล LINE' } remove every group, code, special bot, central keys and this month's count
//   PUT    /api/line/central                            KSS only: { name, monthly_quota, channel_secret, access_token } the central OA
//   POST   /api/line/companies/:id/groups/:gid/send     the summary to one group now, as its settings pick
//   POST   /api/webhooks/line                           LINE → us, the central bot (HMAC-signed)
//   POST   /api/webhooks/line/:key                      LINE → us, a special bot (HMAC-signed)
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { wrap } = require('../lib/access');
const pool = require('../db/pool');
const line = require('../lib/line');

const router = express.Router();
function baseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, '');
  const proto = (req.get('x-forwarded-proto') || req.protocol).split(',')[0];
  return `${proto}://${req.get('host')}`;
}
const isKss = (req) => req.user.role === 'kss_superadmin';
async function companyAccess(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'ไม่พบบริษัทนี้' });
  const u = req.user;
  if (!(u.role === 'kss_superadmin' || (u.role === 'company_admin' && u.company_id === id))) return res.status(403).json({ error: 'ไม่มีสิทธิ์ตั้งค่า LINE ของบริษัทนี้' });
  const [[c]] = await pool.query(`SELECT id FROM companies WHERE id = ?`, [id]);
  if (!c) return res.status(404).json({ error: 'ไม่พบบริษัทนี้' });
  req.companyId = id;
  next();
}
const intParam = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };
// company_status: KSS's own demo companies may use the KSS central OA (Notion 24); customers use their own.
const viewOf = async (req) => {
  const [[c]] = await pool.query(`SELECT status FROM companies WHERE id = ?`, [req.companyId]);
  return { ...(await line.publicView(req.companyId, baseUrl(req), { kss: isKss(req) })), is_kss: isKss(req), company_status: c ? c.status : null };
};
const send = (fn) => wrap(async (req, res) => {
  try { await fn(req, res); } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});
const kssOnly = (req, res, next) => (isKss(req) ? next() : res.status(403).json({ error: 'เฉพาะทีม KSS' }));

router.use(requireAuth);
const sharedView = async (req) => ({ ...(await line.bots.overview()), central: line.bots.publicBot(await line.bots.central(), baseUrl(req), { kss: true }) });
router.get('/shared', kssOnly, send(async (req, res) => res.json(await sharedView(req))));
// Start LINE over (KSS only). The caller types the phrase, so a stray click cannot wipe it.
const RESET_PHRASE = 'ล้างข้อมูล LINE';
router.post('/reset', kssOnly, send(async (req, res) => {
  if (!req.body || String(req.body.confirm || '').trim() !== RESET_PHRASE) return res.status(400).json({ error: `พิมพ์ "${RESET_PHRASE}" เพื่อยืนยัน` });
  const r = await line.bots.resetAll();
  console.warn(JSON.stringify({ event: 'line_reset', by: req.user.id, email: req.user.email, groups: r.groups, special_bots: r.bots, month: r.month, at: new Date().toISOString() }));
  res.json({ ok: true, ...r, ...(await sharedView(req)) });
}));
// The central OA's keys and plan quota: KSS enters them here (encrypted), instead of Railway Variables.
router.put('/central', kssOnly, send(async (req, res) => {
  const b = req.body || {};
  await line.bots.updateCentral({ name: b.name, monthly_quota: b.monthly_quota, channel_secret: b.channel_secret, access_token: b.access_token, add_friend_url: b.add_friend_url });
  res.json(await sharedView(req));
}));
router.get('/companies/:id', companyAccess, send(async (req, res) => res.json(await viewOf(req))));
router.put('/companies/:id', companyAccess, send(async (req, res) => {
  const { enabled, watch, summary } = req.body || {};
  await line.save(req.companyId, { enabled: typeof enabled === 'boolean' ? enabled : undefined });
  // How many messages this company may use on the shared OA each month: KSS decides, the company only sees it.
  if (req.body && req.body.monthly_quota !== undefined) {
    if (!isKss(req)) return res.status(403).json({ error: 'เฉพาะทีม KSS ปรับโควตาได้' });
    const q = Number(req.body.monthly_quota);
    if (!Number.isInteger(q) || q < 1 || q > 10000000) return res.status(400).json({ error: 'โควตาต่อเดือนต้องเป็นจำนวนเต็มบวก' });
    await pool.query(`UPDATE company_line SET monthly_quota = ? WHERE company_id = ?`, [q, req.companyId]);
  }
  if (watch && typeof watch === 'object') await require('../lib/alerts').saveSettings(req.companyId, watch);
  if (Array.isArray(summary)) await require('../lib/lineSummary').save(req.companyId, summary);
  res.json(await viewOf(req));
}));

// Groups and the codes that tie them.
router.post('/companies/:id/codes', companyAccess, send(async (req, res) => {
  const b = req.body || {};
  const available = await line.bots.botsFor(req.companyId);
  const bot = b.bot_id ? available.find((x) => x.id === intParam(b.bot_id)) : available[0];
  if (!bot) return res.status(404).json({ error: 'ไม่พบบอทนี้' });
  if (!bot.active) return res.status(409).json({ error: `บอท "${bot.name}" ถูกปิดอยู่` });
  if (!line.bots.usable(bot)) return res.status(409).json({ error: line.bots.isCentral(bot) ? 'OA กลางของ KSS ยังไม่ได้ตั้งค่า — ทีม KSS ใส่คีย์ได้ที่ Admin → LINE บอทและโควตา' : `บอท "${bot.name}" ยังไม่ได้ใส่ Channel secret / Access token` });
  await line.groups.createCode(req.companyId, bot.id, b.label);
  res.json(await viewOf(req));
}));
router.get('/companies/:id/codes/:code', companyAccess, send(async (req, res) => res.json(await line.groups.codeStatus(req.companyId, req.params.code))));
router.delete('/companies/:id/codes/:code', companyAccess, send(async (req, res) => { await line.groups.revokeCode(req.companyId, req.params.code); res.json(await viewOf(req)); }));
router.put('/companies/:id/groups/:gid', companyAccess, send(async (req, res) => { await line.groups.updateGroup(req.companyId, intParam(req.params.gid), req.body || {}); res.json(await viewOf(req)); }));
router.delete('/companies/:id/groups/:gid', companyAccess, send(async (req, res) => { await line.groups.removeGroup(req.companyId, intParam(req.params.gid)); res.json(await viewOf(req)); }));
router.post('/companies/:id/groups/:gid/send', companyAccess, send(async (req, res) => res.json(await line.sendAlert(req.companyId, { force: true, base: baseUrl(req), groupId: intParam(req.params.gid) }))));
router.post('/companies/:id/groups/:gid/test', companyAccess, send(async (req, res) => { await line.sendTest(req.companyId, intParam(req.params.gid)); res.json({ ok: true }); }));
router.post('/companies/:id/test', companyAccess, send(async (req, res) => { await line.sendTest(req.companyId); res.json({ ok: true }); }));
router.post('/companies/:id/send', companyAccess, send(async (req, res) => res.json(await line.sendAlert(req.companyId, { force: !!(req.body && req.body.force), base: baseUrl(req) }))));

// Special bots: KSS opens the OA, so only KSS adds or changes one.
router.post('/companies/:id/bots', companyAccess, kssOnly, send(async (req, res) => { await line.bots.addSpecial(req.companyId, req.body || {}); res.json(await viewOf(req)); }));
router.put('/companies/:id/bots/:bid', companyAccess, kssOnly, send(async (req, res) => { await line.bots.updateSpecial(req.companyId, intParam(req.params.bid), req.body || {}); res.json(await viewOf(req)); }));
router.delete('/companies/:id/bots/:bid', companyAccess, kssOnly, send(async (req, res) => { await line.bots.removeSpecial(req.companyId, intParam(req.params.bid)); res.json(await viewOf(req)); }));

// Notion 24 (Sukit): KSS connects and disconnects each company's own LINE OA from the v2 settings page.
//   POST   /api/line/companies/:id/oa   { channel_secret, access_token, add_friend_url? } connect + set the webhook
//   PUT    /api/line/companies/:id/oa   { channel_secret, access_token } new keys for the same OA; groups stay
//   DELETE /api/line/companies/:id/oa   { confirm: 'ถอน LINE' } stop everything, forget keys, groups and codes
// The webhook address always comes from PUBLIC_BASE_URL, never from the request's Host header.
const hookBase = () => (process.env.PUBLIC_BASE_URL ? (/^https?:\/\//.test(process.env.PUBLIC_BASE_URL) ? process.env.PUBLIC_BASE_URL : `https://${process.env.PUBLIC_BASE_URL}`).replace(/\/$/, '') : null);
async function checkKeys(token, companyId, keepBotId = null) {
  const t = String(token || '').trim();
  if (!t) return { error: 'ใส่ Channel access token', code: 400 };
  const r = await require('../lib/lineApi').checkToken(t);
  if (r.unreachable) return { error: 'ติดต่อ LINE ไม่ได้ตอนนี้ ลองใหม่อีกครั้ง', code: 503 };
  if (!r.ok || !r.info || !r.info.basicId) return { error: 'LINE ไม่รับ Channel access token นี้ ตรวจว่าคัดลอกครบ และเป็นของ OA ที่เปิด Messaging API แล้ว', code: 400 };
  // One OA serves one company only: keys pasted on the wrong company must not send its messages.
  const [other] = await pool.query(`SELECT b.company_id, c.name FROM line_bots b LEFT JOIN companies c ON c.id = b.company_id WHERE b.kind = 'special' AND b.basic_id = ? AND (b.company_id <> ? OR b.id <> COALESCE(?, -1))`, [r.info.basicId, companyId, keepBotId]);
  const clash = other.find((o) => o.company_id !== companyId);
  if (clash) return { error: `OA นี้ (${r.info.basicId}) เชื่อมกับบริษัท ${clash.name || clash.company_id} อยู่แล้ว ตรวจว่าเลือกบริษัทถูก`, code: 409 };
  return { info: r.info };
}
async function ownBot(companyId) {
  const [[b]] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'special' AND company_id = ? ORDER BY id LIMIT 1`, [companyId]);
  return b || null;
}
router.post('/companies/:id/oa', companyAccess, kssOnly, send(async (req, res) => {
  const b = req.body || {};
  const base = hookBase();
  if (!base) return res.status(500).json({ error: 'ยังไม่ได้ตั้ง PUBLIC_BASE_URL บนเซิร์ฟเวอร์ จึงตั้ง webhook ให้ไม่ได้ แจ้งผู้ดูแลระบบ' });
  if (await ownBot(req.companyId)) return res.status(409).json({ error: 'บริษัทนี้เชื่อม LINE OA อยู่แล้ว ใช้ "เปลี่ยนคีย์" หรือถอนก่อนถ้าจะเปลี่ยน OA' });
  if (!String(b.channel_secret || '').trim()) return res.status(400).json({ error: 'ใส่ Channel secret' });
  const chk = await checkKeys(b.access_token, req.companyId);
  if (chk.error) return res.status(chk.code).json({ error: chk.error });
  const bot = await line.bots.addSpecial(req.companyId, { name: chk.info.displayName || 'LINE OA', channel_secret: b.channel_secret, access_token: b.access_token, add_friend_url: b.add_friend_url, monthly_quota: b.monthly_quota });
  const hook = await require('../lib/lineApi').setWebhook(String(b.access_token).trim(), `${base}/api/webhooks/line/${bot.webhook_key}`);
  if (hook.status === 401) { // our endpoint refused LINE's signature: the secret is not this OA's
    await pool.query(`DELETE FROM line_bots WHERE id = ?`, [bot.id]);
    return res.status(400).json({ error: 'Channel secret ไม่ตรงกับ OA นี้ คัดลอกใหม่จาก LINE Developers แท็บ Basic settings' });
  }
  console.log(JSON.stringify({ evt: 'line_oa_connected', company: req.companyId, bot: bot.id, oa: chk.info.basicId, by: req.user.id, webhook: hook.set, tested: hook.tested }));
  res.json({ ...(await viewOf(req)), webhook: hook });
}));
router.put('/companies/:id/oa', companyAccess, kssOnly, send(async (req, res) => {
  const b = req.body || {};
  const base = hookBase();
  if (!base) return res.status(500).json({ error: 'ยังไม่ได้ตั้ง PUBLIC_BASE_URL บนเซิร์ฟเวอร์ แจ้งผู้ดูแลระบบ' });
  const bot = await ownBot(req.companyId);
  if (!bot) return res.status(404).json({ error: 'บริษัทนี้ยังไม่ได้เชื่อม LINE OA' });
  if (!String(b.channel_secret || '').trim()) return res.status(400).json({ error: 'ใส่ Channel secret' });
  const chk = await checkKeys(b.access_token, req.companyId, bot.id);
  if (chk.error) return res.status(chk.code).json({ error: chk.error });
  if (bot.basic_id && chk.info.basicId !== bot.basic_id) return res.status(409).json({ error: `คีย์นี้เป็นของ OA อื่น (${chk.info.basicId}) ไม่ใช่ ${bot.basic_id} ถ้าจะเปลี่ยน OA ให้ถอนแล้วเชื่อมใหม่` });
  const old = { s: bot.channel_secret_enc, t: bot.access_token_enc };
  await line.bots.updateSpecial(req.companyId, bot.id, { channel_secret: b.channel_secret, access_token: b.access_token });
  const hook = await require('../lib/lineApi').setWebhook(String(b.access_token).trim(), `${base}/api/webhooks/line/${bot.webhook_key}`);
  if (hook.status === 401) {
    await pool.query(`UPDATE line_bots SET channel_secret_enc = ?, access_token_enc = ? WHERE id = ?`, [old.s, old.t, bot.id]);
    return res.status(400).json({ error: 'Channel secret ไม่ตรงกับ OA นี้ คีย์เดิมยังใช้อยู่' });
  }
  console.log(JSON.stringify({ evt: 'line_oa_keys_changed', company: req.companyId, bot: bot.id, by: req.user.id, webhook: hook.set, tested: hook.tested }));
  res.json({ ...(await viewOf(req)), webhook: hook });
}));
router.delete('/companies/:id/oa', companyAccess, kssOnly, send(async (req, res) => {
  if ((req.body || {}).confirm !== 'ถอน LINE') return res.status(400).json({ error: 'ยืนยันด้วยคำว่า ถอน LINE' });
  const [own] = await pool.query(`SELECT id FROM line_bots WHERE kind = 'special' AND company_id = ?`, [req.companyId]);
  // One statement: groups, bind codes and delivery memory go with the bot (ON DELETE CASCADE),
  // so a failure leaves everything as it was. LINE has no API to switch "Use webhook" off;
  // after this our endpoint answers 404 to that OA.
  await pool.query(`DELETE FROM line_bots WHERE kind = 'special' AND company_id = ?`, [req.companyId]);
  console.log(JSON.stringify({ evt: 'line_oa_disconnected', company: req.companyId, bots: own.map((o) => o.id), by: req.user.id }));
  res.json(await viewOf(req));
}));

// Mounted without auth: LINE signs the body.
const webhookRouter = express.Router();
webhookRouter.post('/', wrap(async (req, res) => {
  const code = await line.handleCentralWebhook(req.rawBody, req.get('x-line-signature'), req.body);
  res.status(code).json({ ok: code === 200 });
}));
webhookRouter.post('/:key', wrap(async (req, res) => {
  const code = await line.handleWebhook(req.params.key, req.rawBody, req.get('x-line-signature'), req.body);
  res.status(code).json({ ok: code === 200 });
}));

module.exports = { router, webhookRouter };
