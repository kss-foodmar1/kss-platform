// The registry of LINE bots, every one owned by KSS, and the message quota around them.
//   central — the one shared Official Account. KSS enters its keys and plan quota in Admin (keys
//             encrypted here, like a special bot's). Railway env LINE_CHANNEL_SECRET /
//             LINE_CHANNEL_ACCESS_TOKEN / LINE_MONTHLY_QUOTA are only a fallback while Admin has none.
//             Every company can tie groups to it.
//   special — an extra OA KSS opened for ONE company that wants its own name or picture. Keys are
//             encrypted here; the quota is that OA's own plan; only that company's groups use it.
// Quota is counted per group and month (a push counts once per member). The ceiling is hard: at the
// limit nothing is sent — no exception for a critical finding (Sukit, 2026-11-30) — so the warnings
// at 80% and 95% are what give KSS and the company time to raise it.
const crypto = require('crypto');
const pool = require('../db/pool');
const { encrypt, decrypt, mask } = require('./crypto');
const { bad } = require('./lineApi');

const monthOf = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
const centralKeys = () => ({ secret: process.env.LINE_CHANNEL_SECRET || '', token: process.env.LINE_CHANNEL_ACCESS_TOKEN || '' });
const envLimit = () => Number(process.env.LINE_MONTHLY_QUOTA) || 0;
// When LINE will not tell how many people are in a group, charge a middling guess rather than 1:
// counting low hides the quota running out.
const DEFAULT_MEMBERS = () => Math.max(1, Number(process.env.LINE_DEFAULT_MEMBERS) || 10);
const newKey = () => crypto.randomBytes(18).toString('hex');

async function central() {
  let [[b]] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'central' ORDER BY id LIMIT 1`);
  if (!b) {
    await pool.query(`INSERT INTO line_bots (kind, name, webhook_key, monthly_quota) VALUES ('central', 'KSS (OA กลาง)', ?, 300)`, [newKey()]);
    [[b]] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'central' ORDER BY id LIMIT 1`);
  }
  return b;
}
async function get(id) { const [[b]] = await pool.query(`SELECT * FROM line_bots WHERE id = ?`, [id]); return b || null; }
async function bySpecialKey(key) { const [[b]] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'special' AND webhook_key = ?`, [String(key).slice(0, 40)]); return b || null; }

const isCentral = (b) => !!b && b.kind === 'central';
// A key that cannot be decrypted (old placeholder, ENCRYPTION_KEY changed) counts as "not set", never as a crash:
// one bad row must not take the whole LINE page down.
const open = (enc) => { if (!enc) return ''; try { return decrypt(enc); } catch (e) { return ''; } };
const dbKeys = (b) => ({ secret: open(b.channel_secret_enc), token: open(b.access_token_enc) });
// The central bot: Admin's keys when both are there, else Railway env.
function keysOf(b) {
  if (!isCentral(b)) return dbKeys(b);
  const d = dbKeys(b);
  return d.secret && d.token ? d : centralKeys();
}
const keySource = (b) => { const d = dbKeys(b); if (d.secret && d.token) return 'admin'; const e = centralKeys(); return isCentral(b) && e.secret && e.token ? 'env' : ''; };
const hasKeys = (b) => { const k = keysOf(b); return !!(k.secret && k.token); };
const limitOf = (b) => Math.max(1, (isCentral(b) && !b.quota_set && envLimit()) || Number(b.monthly_quota) || 300);
const centralReady = async () => hasKeys(await central());
// Usable to send: it has keys and nobody switched it off.
const usable = (b) => !!b && !!b.active && hasKeys(b);

// ---------- quota ----------
function levelOf(used, limit) {
  if (used >= limit) return 'full';
  const f = used / limit;
  return f >= 0.95 ? 'high' : f >= 0.8 ? 'warn' : 'ok';
}
const LEVEL_RANK = { ok: 0, warn: 1, high: 2, full: 3 };
const view = (used, limit) => ({ used, limit, pct: Math.min(999, Math.round((used / limit) * 100)), level: levelOf(used, limit) });

async function usedByBot(botId, month = monthOf()) {
  const [[t]] = await pool.query(`SELECT COALESCE(SUM(messages), 0) AS n FROM line_usage_group WHERE month = ? AND bot_id = ?`, [month, botId]);
  return Number(t.n) || 0;
}
async function usedByCompany(companyId, { botId = null, month = monthOf() } = {}) {
  const [[t]] = await pool.query(`SELECT COALESCE(SUM(messages), 0) AS n FROM line_usage_group WHERE month = ? AND company_id = ?${botId ? ' AND bot_id = ?' : ''}`, botId ? [month, companyId, botId] : [month, companyId]);
  return Number(t.n) || 0;
}
// The cap KSS set for one company on the central bot (so one company cannot eat the whole plan).
async function companyCap(companyId) {
  const [[r]] = await pool.query(`SELECT monthly_quota FROM company_line WHERE company_id = ?`, [companyId]);
  return Math.max(1, Number(r && r.monthly_quota) || 300);
}
async function charge({ groupRowId, botId, companyId, cost }) {
  await pool.query(
    `INSERT INTO line_usage_group (month, line_group_id, bot_id, company_id, messages) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE messages = messages + VALUES(messages)`, [monthOf(), groupRowId, botId, companyId, cost]);
}
// Is there room to send `cost` messages? The bot's own plan always counts; on the central bot the
// company's cap counts as well.
async function room(bot, companyId, cost) {
  const used = await usedByBot(bot.id), limit = limitOf(bot);
  if (used + cost > limit) {
    return { ok: false, scope: 'bot', used, limit, reason: isCentral(bot)
      ? `โควตา OA กลางของ KSS เดือนนี้เต็มแล้ว (${used}/${limit}) — ต้องอัปเกรดแพ็กเกจ LINE OA`
      : `โควตาของบอท "${bot.name}" เดือนนี้เต็มแล้ว (${used}/${limit}) — ต้องอัปเกรดแพ็กเกจ LINE OA ของบอทนี้` };
  }
  if (isCentral(bot)) {
    const cu = await usedByCompany(companyId, { botId: bot.id }), cap = await companyCap(companyId);
    if (cu + cost > cap) return { ok: false, scope: 'company', used: cu, limit: cap, reason: `โควตาข้อความ LINE ของบริษัทนี้เดือนนี้เต็มแล้ว (${cu}/${cap}) — ทีม KSS เพิ่มโควตาให้ได้ที่ Admin` };
  }
  return { ok: true, used, limit };
}

// What one company sees of its quota: per bot, and its own cap on the central bot.
async function quotaOf(companyId) {
  const bots = await botsFor(companyId);
  const out = [];
  for (const b of bots) {
    const used = await usedByBot(b.id);
    const mine = await usedByCompany(companyId, { botId: b.id });
    const base = isCentral(b) ? { ...view(mine, await companyCap(companyId)), pool_used: used, pool_limit: limitOf(b) } : view(used, limitOf(b));
    // The central bot is full for this company when either the company's cap or the whole plan is.
    const level = isCentral(b) && LEVEL_RANK[levelOf(used, limitOf(b))] > LEVEL_RANK[base.level] ? levelOf(used, limitOf(b)) : base.level;
    out.push({ bot_id: b.id, bot_name: b.name, kind: b.kind, month: monthOf(), ...base, level });
  }
  const worst = out.reduce((m, x) => (LEVEL_RANK[x.level] > LEVEL_RANK[m] ? x.level : m), 'ok');
  return { month: monthOf(), bots: out, level: worst, full: worst === 'full' };
}

// ---------- registry ----------
// The bots a company may tie groups to: the central one and its own special ones.
async function botsFor(companyId) {
  const c = await central();
  const [sp] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'special' AND company_id = ? ORDER BY id`, [companyId]);
  return [c, ...sp];
}
function publicBot(b, baseUrl, { kss = false } = {}) {
  const k = keysOf(b);
  return {
    id: b.id, kind: b.kind, name: b.name, active: !!b.active, ready: usable(b),
    limit: limitOf(b), last_event_at: b.last_event_at, last_event_note: b.last_event_note || '',
    // Only KSS sees how a bot is wired; a company just picks one by name.
    ...(kss ? {
      webhook_url: isCentral(b) ? `${baseUrl}/api/webhooks/line` : `${baseUrl}/api/webhooks/line/${b.webhook_key}`,
      has_secret: !!k.secret, secret_hint: k.secret ? mask(k.secret) : '',
      has_token: !!k.token, token_hint: k.token ? mask(k.token) : '',
      monthly_quota: limitOf(b), key_source: keySource(b), quota_source: isCentral(b) && !b.quota_set && envLimit() ? 'env' : 'admin',
    } : {}),
  };
}
const cleanName = (n) => String(n || '').trim().slice(0, 80);
const cleanQuota = (q) => { const n = Math.floor(Number(q)); return Number.isFinite(n) && n >= 1 && n <= 10000000 ? n : null; };

async function addSpecial(companyId, { name, channel_secret, access_token, monthly_quota }) {
  const nm = cleanName(name);
  if (!nm) throw bad('ใส่ชื่อบอท');
  if (!String(channel_secret || '').trim() || !String(access_token || '').trim()) throw bad('ใส่ Channel secret และ Channel access token ของ OA นี้');
  const q = cleanQuota(monthly_quota);
  if (monthly_quota !== undefined && monthly_quota !== '' && q === null) throw bad('โควตาต่อเดือนต้องเป็นจำนวนเต็มบวก');
  const [r] = await pool.query(
    `INSERT INTO line_bots (kind, company_id, name, channel_secret_enc, access_token_enc, webhook_key, monthly_quota) VALUES ('special', ?, ?, ?, ?, ?, ?)`,
    [companyId, nm, encrypt(String(channel_secret).trim()), encrypt(String(access_token).trim()), newKey(), q || 300]);
  return get(r.insertId);
}
async function updateSpecial(companyId, id, patch = {}) {
  const b = await get(id);
  if (!b || b.kind !== 'special' || b.company_id !== companyId) throw bad('ไม่พบบอทนี้ในบริษัทนี้', 404);
  return writeBot(id, patch);
}
// The central OA: KSS enters its keys and plan quota in Admin. Empty key fields keep what is saved.
async function updateCentral(patch = {}) {
  const c = await central();
  const d = dbKeys(c);
  const s = typeof patch.channel_secret === 'string' && patch.channel_secret.trim(), t = typeof patch.access_token === 'string' && patch.access_token.trim();
  // Keys come as a pair: half from Admin and half from Railway would be two different OAs.
  if (!!(s || d.secret) !== !!(t || d.token)) throw bad('ใส่ทั้ง Channel secret และ Channel access token ของ OA กลาง');
  if (patch.monthly_quota !== undefined && patch.monthly_quota !== '') patch = { ...patch, quota_set: true };
  return writeBot(c.id, patch);
}
async function writeBot(id, patch) {
  const sets = [], vals = [];
  if (patch.quota_set) { sets.push('quota_set = 1'); }
  if (patch.name !== undefined) { const n = cleanName(patch.name); if (!n) throw bad('ใส่ชื่อบอท'); sets.push('name = ?'); vals.push(n); }
  if (patch.monthly_quota !== undefined && patch.monthly_quota !== '') { const q = cleanQuota(patch.monthly_quota); if (q === null) throw bad('โควตาต่อเดือนต้องเป็นจำนวนเต็มบวก'); sets.push('monthly_quota = ?'); vals.push(q); }
  if (typeof patch.active === 'boolean') { sets.push('active = ?'); vals.push(patch.active ? 1 : 0); }
  if (typeof patch.channel_secret === 'string' && patch.channel_secret.trim()) { sets.push('channel_secret_enc = ?'); vals.push(encrypt(patch.channel_secret.trim())); }
  if (typeof patch.access_token === 'string' && patch.access_token.trim()) { sets.push('access_token_enc = ?'); vals.push(encrypt(patch.access_token.trim())); }
  if (sets.length) await pool.query(`UPDATE line_bots SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
  return get(id);
}
async function removeSpecial(companyId, id) {
  const b = await get(id);
  if (!b || b.kind !== 'special' || b.company_id !== companyId) throw bad('ไม่พบบอทนี้ในบริษัทนี้', 404);
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE bot_id = ?`, [id]);
  if (n.n) throw bad(`ยังมี ${n.n} กลุ่มใช้บอทนี้อยู่ — ลบกลุ่มก่อน หรือปิดบอทแทน`, 409);
  await pool.query(`DELETE FROM line_bots WHERE id = ?`, [id]);
}
async function note(botId, text) {
  try { await pool.query(`UPDATE line_bots SET last_event_at = NOW(), last_event_note = ? WHERE id = ?`, [String(text).slice(0, 250), botId]); } catch (e) { /* diagnostics only */ }
}

// KSS-wide: every bot against its plan, and every company's cap on the central bot — what to raise before it bites.
const warned = new Set(); // one log line per bot/company/level/month, not one per tick
async function overview() {
  const month = monthOf();
  const [bots] = await pool.query(`SELECT b.*, c.name AS company_name FROM line_bots b LEFT JOIN companies c ON c.id = b.company_id ORDER BY b.kind, b.id`);
  const ctr = bots.find((b) => b.kind === 'central');
  const botRows = [];
  for (const b of bots) {
    const used = await usedByBot(b.id, month), limit = limitOf(b);
    const [[g]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE bot_id = ?`, [b.id]);
    botRows.push({ id: b.id, kind: b.kind, name: b.name, company_id: b.company_id, company_name: b.company_name || '', active: !!b.active, ready: usable(b), groups: g.n, ...view(used, limit) });
  }
  const [cos] = await pool.query(
    `SELECT c.id, c.name, COALESCE(l.monthly_quota, 300) AS cap,
            (SELECT COUNT(*) FROM line_groups g WHERE g.company_id = c.id) AS group_count,
            COALESCE((SELECT SUM(u.messages) FROM line_usage_group u WHERE u.month = ? AND u.company_id = c.id AND u.bot_id = ?), 0) AS central_used,
            COALESCE((SELECT SUM(u.messages) FROM line_usage_group u WHERE u.month = ? AND u.company_id = c.id), 0) AS all_used
       FROM companies c LEFT JOIN company_line l ON l.company_id = c.id
      WHERE EXISTS (SELECT 1 FROM line_groups g WHERE g.company_id = c.id) OR EXISTS (SELECT 1 FROM line_usage_group u WHERE u.month = ? AND u.company_id = c.id)
      ORDER BY central_used DESC, c.name`, [month, ctr ? ctr.id : 0, month, month]);
  const companies = cos.map((x) => ({ id: x.id, name: x.name, groups: Number(x.group_count), messages: Number(x.all_used), central_used: Number(x.central_used), ...(() => { const v = view(Number(x.central_used), Number(x.cap)); return { cap: v.limit, pct: v.pct, level: v.level }; })() }));
  const warnings = [
    ...botRows.filter((b) => b.level !== 'ok').map((b) => ({ type: 'bot', id: b.id, name: b.name, level: b.level, used: b.used, limit: b.limit })),
    ...companies.filter((c) => c.level !== 'ok').map((c) => ({ type: 'company', id: c.id, name: c.name, level: c.level, used: c.central_used, limit: c.cap })),
  ].sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]);
  for (const w of warnings) {
    const key = `${month}|${w.type}|${w.id}|${w.level}`;
    if (!warned.has(key)) { warned.add(key); console.warn(`LINE quota ${w.level}: ${w.type} "${w.name}" ${w.used}/${w.limit}`); }
  }
  return { month, central_configured: !!ctr && hasKeys(ctr), bots: botRows, companies, warnings };
}

module.exports = {
  monthOf, centralReady, updateCentral, DEFAULT_MEMBERS, central, get, bySpecialKey, isCentral, keysOf, hasKeys, limitOf, usable,
  levelOf, LEVEL_RANK, usedByBot, usedByCompany, companyCap, charge, room, quotaOf, botsFor, publicBot,
  addSpecial, updateSpecial, removeSpecial, note, overview,
};
