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

const monthOf = () => require('./bkkDate').bkkMonth();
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
// Sukit 2026-12-20: the KSS central OA is retired; every company sends through its own OA only.
const usable = (b) => !!b && !isCentral(b) && !!b.active && hasKeys(b);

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
// ---------- what LINE itself says ----------
// Our own count only sees what this Dashboard sent. The same OA may also be used elsewhere (another
// app, LINE OA Manager broadcasts), so before deciding there is room we ask LINE: its usage and plan
// win when they are tighter. Cached a couple of minutes per bot; a send adds to the cached usage.
const LINE_TTL_MS = 120000;
const lineCache = new Map(); // botId -> { at, limit, used, error }
async function lineUsage(bot, { fresh = false } = {}) {
  const hit = lineCache.get(bot.id);
  if (!fresh && hit && Date.now() - hit.at < LINE_TTL_MS) return hit;
  const { token } = keysOf(bot);
  if (!token) return null;
  let q = null;
  try { q = await require('./lineApi').quota(token); } catch (e) { q = null; }
  const v = q ? { at: Date.now(), limit: q.limit, used: q.used, error: '' } : { at: Date.now(), limit: null, used: null, error: 'LINE ไม่ตอบยอดโควตา' };
  lineCache.set(bot.id, v);
  return v;
}
function lineAdd(botId, cost) { const h = lineCache.get(botId); if (h && h.used !== null) h.used += cost; }
// LINE said 429 "monthly limit": the plan is full whatever our numbers say.
function lineFull(botId) { const h = lineCache.get(botId) || { at: Date.now(), limit: null, used: null, error: '' }; h.full = true; h.at = Date.now(); lineCache.set(botId, h); }
// The bot's month: the tighter of LINE's figures and ours.
async function planOf(bot, month = monthOf()) {
  const ours = await usedByBot(bot.id, month), ourLimit = limitOf(bot);
  const ln = month === monthOf() ? await lineUsage(bot) : null;
  const limit = ln && ln.limit ? ln.limit : ourLimit;
  let used = Math.max(ours, ln && ln.used !== null ? ln.used : 0);
  if (ln && ln.full) used = Math.max(used, limit);
  return {
    used, limit, ours, our_limit: ourLimit,
    line_used: ln ? ln.used : null, line_limit: ln ? ln.limit : null, line_checked_at: ln ? new Date(ln.at).toISOString() : null,
    source: ln && ln.used !== null ? 'line' : 'ours', line_error: ln ? ln.error : '',
  };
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
  lineAdd(botId, cost);
}
// Is there room to send `cost` messages? The bot's own plan always counts; on the central bot the
// company's cap counts as well.
async function room(bot, companyId, cost) {
  const p = await planOf(bot);
  const { used, limit } = p;
  if (used + cost > limit) {
    const why = p.source === 'line' && p.line_used > p.ours ? ` · LINE นับรวมข้อความที่ OA นี้ส่งจากที่อื่นด้วย (Dashboard ส่งไป ${p.ours})` : '';
    return { ok: false, scope: 'bot', used, limit, reason: isCentral(bot)
      ? `โควตา OA กลางของ KSS เดือนนี้ไม่พอ (ใช้ ${used}/${limit} ครั้งนี้ต้องใช้ ${cost})${why} — ต้องอัปเกรดแพ็กเกจ LINE OA หรือรอต้นเดือน`
      : `โควตาของบอท "${bot.name}" เดือนนี้ไม่พอ (ใช้ ${used}/${limit} ครั้งนี้ต้องใช้ ${cost})${why} — ต้องอัปเกรดแพ็กเกจ LINE OA ของบอทนี้หรือรอต้นเดือน` };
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
    const p = await planOf(b);
    const mine = await usedByCompany(companyId, { botId: b.id });
    const base = isCentral(b) ? { ...view(mine, await companyCap(companyId)), pool_used: p.used, pool_limit: p.limit } : view(p.used, p.limit);
    // The central bot is full for this company when either the company's cap or the whole plan is.
    const level = isCentral(b) && LEVEL_RANK[levelOf(p.used, p.limit)] > LEVEL_RANK[base.level] ? levelOf(p.used, p.limit) : base.level;
    out.push({ bot_id: b.id, bot_name: b.name, kind: b.kind, month: monthOf(), ...base, level, source: p.source, line_used: p.line_used, line_limit: p.line_limit, dashboard_used: p.ours, line_checked_at: p.line_checked_at });
  }
  const worst = out.reduce((m, x) => (LEVEL_RANK[x.level] > LEVEL_RANK[m] ? x.level : m), 'ok');
  return { month: monthOf(), bots: out, level: worst, full: worst === 'full' };
}

// LINE's ID and display name for a bot: asked when its keys are saved, and again at most hourly
// while unknown. Not secret: shown to companies so they can search the bot in the LINE app.
async function refreshInfo(bot, { force = false } = {}) {
  if (!bot || !hasKeys(bot)) return bot;
  if (!force && bot.basic_id) return bot;
  if (!force && bot.info_at && Date.now() - new Date(bot.info_at).getTime() < 3600000) return bot;
  const info = await require('./lineApi').botInfo(keysOf(bot).token).catch(() => null);
  await pool.query(`UPDATE line_bots SET basic_id = ?, display_name = ?, info_at = NOW() WHERE id = ?`, [info ? info.basicId : bot.basic_id || null, info ? info.displayName : bot.display_name || null, bot.id]);
  return get(bot.id);
}

// ---------- registry ----------
// The bots a company may tie groups to: the central one and its own special ones.
async function botsFor(companyId) {
  const [sp] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'special' AND company_id = ? ORDER BY id`, [companyId]);
  const all = sp; // the central OA is retired (Sukit 2026-12-20)
  return Promise.all(all.map((b) => refreshInfo(b))); // learns a missing LINE ID (hourly at most)
}
function publicBot(b, baseUrl, { kss = false } = {}) {
  const k = keysOf(b);
  return {
    id: b.id, kind: b.kind, name: b.name, active: !!b.active, ready: usable(b),
    limit: limitOf(b), last_event_at: b.last_event_at, last_event_note: b.last_event_note || '',
    add_friend_url: b.add_friend_url || '', basic_id: b.basic_id || '', display_name: b.display_name || '',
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
// The bot's "add friend" link from LINE OA Manager (line.me/R/ti/p/@…, lin.ee/…, page.line.me/…).
// '' clears it; anything else is refused, so a company admin is never sent to another site.
function cleanFriendUrl(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch (e) { u = null; }
  if (!u || u.protocol !== 'https:' || !/^(line\.me|lin\.ee|page\.line\.me)$/i.test(u.hostname) || s.length > 255) throw bad('ลิงก์เพิ่มเพื่อนต้องเป็นลิงก์ของ LINE เช่น https://line.me/R/ti/p/@xxxx หรือ https://lin.ee/xxxx');
  return u.toString();
}
const cleanQuota = (q) => { const n = Math.floor(Number(q)); return Number.isFinite(n) && n >= 1 && n <= 10000000 ? n : null; };

async function addSpecial(companyId, { name, channel_secret, access_token, monthly_quota, add_friend_url }) {
  const friend = cleanFriendUrl(add_friend_url);
  const nm = cleanName(name);
  if (!nm) throw bad('ใส่ชื่อบอท');
  if (!String(channel_secret || '').trim() || !String(access_token || '').trim()) throw bad('ใส่ Channel secret และ Channel access token ของ OA นี้');
  const q = cleanQuota(monthly_quota);
  if (monthly_quota !== undefined && monthly_quota !== '' && q === null) throw bad('โควตาต่อเดือนต้องเป็นจำนวนเต็มบวก');
  const [r] = await pool.query(
    `INSERT INTO line_bots (kind, company_id, name, channel_secret_enc, access_token_enc, webhook_key, monthly_quota, add_friend_url) VALUES ('special', ?, ?, ?, ?, ?, ?, ?)`,
    [companyId, nm, encrypt(String(channel_secret).trim()), encrypt(String(access_token).trim()), newKey(), q || 300, friend || null]);
  return refreshInfo(await get(r.insertId), { force: true });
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
  if (patch.add_friend_url !== undefined) { const f = cleanFriendUrl(patch.add_friend_url); sets.push('add_friend_url = ?'); vals.push(f || null); }
  if (typeof patch.channel_secret === 'string' && patch.channel_secret.trim()) { sets.push('channel_secret_enc = ?'); vals.push(encrypt(patch.channel_secret.trim())); }
  if (typeof patch.access_token === 'string' && patch.access_token.trim()) { sets.push('access_token_enc = ?'); vals.push(encrypt(patch.access_token.trim())); }
  if (sets.length) await pool.query(`UPDATE line_bots SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
  const keysChanged = (typeof patch.access_token === 'string' && patch.access_token.trim()) || (typeof patch.channel_secret === 'string' && patch.channel_secret.trim());
  return keysChanged ? refreshInfo(await get(id), { force: true }) : get(id);
}
async function removeSpecial(companyId, id) {
  const b = await get(id);
  if (!b || b.kind !== 'special' || b.company_id !== companyId) throw bad('ไม่พบบอทนี้ในบริษัทนี้', 404);
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE bot_id = ?`, [id]);
  if (n.n) throw bad(`ยังมี ${n.n} กลุ่มใช้บอทนี้อยู่ — ลบกลุ่มก่อน หรือปิดบอทแทน`, 409);
  await pool.query(`DELETE FROM line_bots WHERE id = ?`, [id]);
}
// KSS only: start LINE over. Removes every group, open code, delivery memory and special bot, clears
// the central OA's keys and quota and this month's message count (an old OA's count must not land on
// a new one). Companies' own settings (on/off, thresholds, daily numbers, caps) and past months stay.
async function resetAll() {
  const conn = await pool.getConnection();
  const month = monthOf();
  try {
    await conn.beginTransaction();
    const [[n]] = await conn.query(`SELECT (SELECT COUNT(*) FROM line_groups) AS groups_n, (SELECT COUNT(*) FROM line_bots WHERE kind = 'special') AS bots_n`);
    await conn.query(`DELETE FROM line_group_sent`);
    await conn.query(`DELETE FROM line_bind_codes`);
    await conn.query(`DELETE FROM line_groups`);
    await conn.query(`DELETE FROM line_usage_group WHERE month = ?`, [month]);
    await conn.query(`DELETE FROM line_bots WHERE kind = 'special'`);
    await conn.query(`UPDATE line_bots SET name = 'KSS (OA กลาง)', channel_secret_enc = NULL, access_token_enc = NULL, quota_set = 0, monthly_quota = 300, add_friend_url = NULL, basic_id = NULL, display_name = NULL, info_at = NULL, last_event_at = NULL, last_event_note = NULL WHERE kind = 'central'`);
    // Old single-group columns, so the boot-time move cannot bring anything back.
    await conn.query(`UPDATE company_line SET group_id = NULL, channel_secret_enc = NULL, access_token_enc = NULL`);
    await conn.commit();
    lineCache.clear();
    return { groups: Number(n.groups_n), bots: Number(n.bots_n), month };
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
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
    const p = await planOf(b, month);
    const [[g]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE bot_id = ?`, [b.id]);
    botRows.push({ id: b.id, kind: b.kind, name: b.name, company_id: b.company_id, company_name: b.company_name || '', active: !!b.active, ready: usable(b), groups: g.n, ...view(p.used, p.limit),
      source: p.source, line_used: p.line_used, line_limit: p.line_limit, dashboard_used: p.ours, line_checked_at: p.line_checked_at, line_error: p.line_error });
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
  // Every bound group of every company in one list, so KSS can find (and stop) whatever is still sending.
  const [grs] = await pool.query(
    `SELECT g.id, g.company_id, g.label, g.enabled, g.last_sent_at, g.bot_id, c.name AS company_name, c.status AS company_status,
            COALESCE(l.enabled, 0) AS company_daily, b.name AS bot_name,
            COALESCE((SELECT SUM(u.messages) FROM line_usage_group u WHERE u.month = ? AND u.line_group_id = g.id), 0) AS used
       FROM line_groups g JOIN companies c ON c.id = g.company_id JOIN line_bots b ON b.id = g.bot_id LEFT JOIN company_line l ON l.company_id = g.company_id
      ORDER BY c.name, g.id`, [month]);
  const groupRows = grs.map((g) => ({
    id: g.id, company_id: g.company_id, company_name: g.company_name, company_status: g.company_status, label: g.label || '', bot_id: g.bot_id, bot_name: g.bot_name,
    enabled: !!g.enabled, company_daily: !!g.company_daily, sending: !!g.enabled && !!g.company_daily, last_sent_at: g.last_sent_at, used: Number(g.used) || 0,
  }));
  const warnings = [
    ...botRows.filter((b) => b.level !== 'ok').map((b) => ({ type: 'bot', id: b.id, name: b.name, level: b.level, used: b.used, limit: b.limit })),
    ...companies.filter((c) => c.level !== 'ok').map((c) => ({ type: 'company', id: c.id, name: c.name, level: c.level, used: c.central_used, limit: c.cap })),
  ].sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]);
  for (const w of warnings) {
    const key = `${month}|${w.type}|${w.id}|${w.level}`;
    if (!warned.has(key)) { warned.add(key); console.warn(`LINE quota ${w.level}: ${w.type} "${w.name}" ${w.used}/${w.limit}`); }
  }
  return { month, central_configured: !!ctr && hasKeys(ctr), bots: botRows, companies, groups: groupRows, warnings };
}

module.exports = {
  monthOf, centralReady, updateCentral, resetAll, refreshInfo, planOf, lineUsage, lineFull, DEFAULT_MEMBERS, central, get, bySpecialKey, isCentral, keysOf, hasKeys, limitOf, usable,
  levelOf, LEVEL_RANK, usedByBot, usedByCompany, companyCap, charge, room, quotaOf, botsFor, publicBot,
  addSpecial, updateSpecial, removeSpecial, note, overview,
};
