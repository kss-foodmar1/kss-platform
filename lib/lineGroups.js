// A company's LINE groups: tying a group to the company by a one-use code, what each group
// receives (watchers, branches, lowest severity, daily numbers) and what each has already been told.
const crypto = require('crypto');
const pool = require('../db/pool');
const { bad } = require('./lineApi');

const SEVS = ['วิกฤต', 'สูง', 'กลาง'];
const SEV_RANK = { วิกฤต: 0, สูง: 1, กลาง: 2 };
const BIND_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const BIND_TTL_DAYS = 3;
const MAX_OPEN_CODES = 5;
const MAX_GROUPS = 20;
const MAX_BRANCHES = 60;

const alertsMod = () => require('./alerts');

function parse(r) {
  if (!r) return null;
  let branches = null;
  try { const j = r.branches ? JSON.parse(r.branches) : null; branches = Array.isArray(j) && j.length ? j : null; } catch (e) { branches = null; }
  // watchers: NULL = every card (groups set up before 2.0); '' = none chosen yet.
  return { ...r, enabled: !!r.enabled, numbers: !!r.numbers, watchers: r.watchers == null ? null : String(r.watchers).split(',').filter(Boolean), branches };
}
async function groupsOf(companyId) {
  const [rows] = await pool.query(
    `SELECT g.*, b.name AS bot_name, b.kind AS bot_kind, b.active AS bot_active FROM line_groups g JOIN line_bots b ON b.id = g.bot_id WHERE g.company_id = ? ORDER BY g.id`, [companyId]);
  return rows.map(parse);
}
async function getGroup(id) {
  const [[r]] = await pool.query(`SELECT g.*, b.name AS bot_name, b.kind AS bot_kind, b.active AS bot_active FROM line_groups g JOIN line_bots b ON b.id = g.bot_id WHERE g.id = ?`, [id]);
  return parse(r);
}
async function findBound(botId, groupId) {
  const [[r]] = await pool.query(`SELECT * FROM line_groups WHERE bot_id = ? AND group_id = ?`, [botId, groupId]);
  return parse(r);
}

// ---------- what a group receives ----------
const cleanLabel = (l) => String(l == null ? '' : l).trim().slice(0, 80);
function filtersFrom(input) {
  const out = {};
  const alerts = alertsMod();
  if (input.label !== undefined) out.label = cleanLabel(input.label);
  if (input.enabled !== undefined) { if (typeof input.enabled !== 'boolean') throw bad('ค่าเปิด/ปิดกลุ่มไม่ถูกต้อง'); out.enabled = input.enabled ? 1 : 0; }
  if (input.watchers !== undefined) {
    if (input.watchers !== null && !Array.isArray(input.watchers)) throw bad('รายการตัวเตือนไม่ถูกต้อง');
    const w = input.watchers === null ? [] : [...new Set(input.watchers.map(String))];
    if (w.some((k) => !alerts.ORDER.includes(k))) throw bad('มีตัวเตือนที่ไม่รู้จัก');
    // null = every card; [] = no card (new groups start here: Sukit 2026-12-20).
    out.watchers = input.watchers === null || w.length === alerts.ORDER.length ? null : alerts.ORDER.filter((k) => w.includes(k)).join(',');
  }
  if (input.branches !== undefined) {
    if (input.branches !== null && !Array.isArray(input.branches)) throw bad('รายการสาขาไม่ถูกต้อง');
    const b = [...new Set((input.branches || []).map((x) => String(x).trim()).filter(Boolean))];
    if (b.length > MAX_BRANCHES || b.some((x) => x.length > 120)) throw bad('เลือกสาขาได้ไม่เกิน 60 สาขา');
    out.branches = b.length ? JSON.stringify(b) : null;
  }
  if (input.min_severity !== undefined) { if (!SEVS.includes(input.min_severity)) throw bad('ระดับความรุนแรงไม่ถูกต้อง'); out.min_severity = input.min_severity; }
  if (input.numbers !== undefined) { if (typeof input.numbers !== 'boolean') throw bad('ค่าตัวเลขรายวันไม่ถูกต้อง'); out.numbers = input.numbers ? 1 : 0; }
  return out;
}
async function updateGroup(companyId, id, input) {
  const g = await getGroup(id);
  if (!g || g.company_id !== companyId) throw bad('ไม่พบกลุ่มนี้ในบริษัทนี้', 404);
  const f = filtersFrom(input || {});
  // The daily numbers are company-wide, so a group limited to some branches never gets them.
  const branchesAfter = 'branches' in f ? f.branches : g.branches && JSON.stringify(g.branches);
  if (branchesAfter) f.numbers = 0;
  const keys = Object.keys(f);
  if (keys.length) await pool.query(`UPDATE line_groups SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => f[k]), id]);
  return getGroup(id);
}
async function removeGroup(companyId, id) {
  const g = await getGroup(id);
  if (!g || g.company_id !== companyId) throw bad('ไม่พบกลุ่มนี้ในบริษัทนี้', 404);
  await pool.query(`DELETE FROM line_groups WHERE id = ?`, [id]); // what it was told goes with it; the usage count stays
}
async function setGroupNote(id, text) {
  try { await pool.query(`UPDATE line_groups SET last_event_at = NOW(), last_event_note = ? WHERE id = ?`, [String(text).slice(0, 250), id]); } catch (e) { /* diagnostics only */ }
}

// Does this finding belong in this group? Branch-less findings (a CK sales order, say) go only to groups with no branch filter.
function matches(g, item) {
  if (g.watchers && !g.watchers.includes(item.watcher)) return false;
  if ((SEV_RANK[item.severity] ?? 3) > (SEV_RANK[g.min_severity] ?? 2)) return false;
  if (g.branches) {
    const b = String(item.branch || '').trim().toLowerCase();
    if (!b || !g.branches.some((x) => String(x).trim().toLowerCase() === b)) return false;
  }
  return true;
}
const visible = (g, items) => items.filter((i) => matches(g, i));

// ---------- what a group has been told ----------
async function sentMap(groupRowId) {
  const [rows] = await pool.query(`SELECT watcher, finding_key, sig, sent_on FROM line_group_sent WHERE line_group_id = ?`, [groupRowId]);
  return new Map(rows.map((r) => [`${r.watcher}|${r.finding_key}`, r]));
}
// New to this group: never sent, worse (or otherwise different) since, or back after it was gone.
const isNewFor = (map, item) => {
  const s = map.get(`${item.watcher}|${item.finding_key}`);
  return !s || s.sig !== item.sig || String(s.sent_on) < String(item.first_seen);
};
async function markSent(groupRowId, items, today) {
  for (const r of items) {
    await pool.query(
      `INSERT INTO line_group_sent (line_group_id, watcher, finding_key, sig, sent_on) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE sig = VALUES(sig), sent_on = VALUES(sent_on)`, [groupRowId, r.watcher, r.finding_key, String(r.sig).slice(0, 64), today]);
  }
}

// ---------- binding a group by code ----------
const newCode = () => { let c = ''; for (let k = 0; k < 8; k++) c += BIND_ALPHABET[crypto.randomInt(BIND_ALPHABET.length)]; return c; };
async function createCode(companyId, botId, label = '') {
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM line_bind_codes WHERE company_id = ? AND expires > NOW() AND used_group_id IS NULL`, [companyId]);
  if (n.n >= MAX_OPEN_CODES) throw bad(`มีรหัสที่ยังไม่ใช้อยู่ ${n.n} รหัสแล้ว — ใช้หรือยกเลิกรหัสเดิมก่อน`, 409);
  const [[g]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE company_id = ?`, [companyId]);
  if (g.n + n.n >= MAX_GROUPS) throw bad(`บริษัทหนึ่งผูกได้ไม่เกิน ${MAX_GROUPS} กลุ่ม`, 409);
  await pool.query(`DELETE FROM line_bind_codes WHERE expires <= NOW() - INTERVAL 7 DAY`); // kept a week so the page can still say "หมดอายุ"/"ผูกแล้ว"
  for (let tries = 0; tries < 5; tries++) {
    const code = newCode();
    try {
      await pool.query(`INSERT INTO line_bind_codes (code, company_id, bot_id, label, expires) VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ${BIND_TTL_DAYS} DAY))`, [code, companyId, botId, cleanLabel(label)]);
      const [[c]] = await pool.query(`SELECT code, expires FROM line_bind_codes WHERE code = ?`, [code]);
      return c;
    } catch (e) { if (e.code !== 'ER_DUP_ENTRY') throw e; }
  }
  throw bad('สร้างรหัสไม่สำเร็จ ลองอีกครั้ง', 500);
}
async function codesOf(companyId) {
  const [rows] = await pool.query(
    `SELECT c.code, c.bot_id, b.name AS bot_name, c.label, c.expires FROM line_bind_codes c JOIN line_bots b ON b.id = c.bot_id WHERE c.company_id = ? AND c.expires > NOW() AND c.used_group_id IS NULL ORDER BY c.created_at`, [companyId]);
  return rows;
}
async function revokeCode(companyId, code) {
  await pool.query(`DELETE FROM line_bind_codes WHERE company_id = ? AND code = ? AND used_group_id IS NULL`, [companyId, String(code).slice(0, 16)]);
}
// What became of one code, for the "เช็กว่าผูกแล้วหรือยัง" button: open, bound (to which group),
// expired, or gone (cancelled, or that group was removed since).
async function codeStatus(companyId, code) {
  const [[c]] = await pool.query(`SELECT code, used_group_id, expires, expires <= NOW() AS past FROM line_bind_codes WHERE company_id = ? AND code = ?`, [companyId, String(code).slice(0, 16).toUpperCase()]);
  if (!c) return { status: 'gone' };
  if (c.used_group_id) {
    const gr = await getGroup(c.used_group_id);
    return gr && gr.company_id === companyId ? { status: 'bound', group: { id: gr.id, label: gr.label } } : { status: 'gone' };
  }
  return { status: c.past ? 'expired' : 'open', expires: c.expires };
}

// A group that keeps typing wrong codes is guessing: after 5 misses in an hour it is ignored until the hour is up.
const misses = new Map(); // `${botId}|${groupId}` -> { n, since }
const WINDOW_MS = 3600000, MAX_MISSES = 5;
function locked(key) { const m = misses.get(key); if (!m) return false; if (Date.now() - m.since > WINDOW_MS) { misses.delete(key); return false; } return m.n >= MAX_MISSES; }
const lockedUntil = (key) => { const m = misses.get(key); return m ? new Date(m.since + WINDOW_MS) : null; };
function miss(key) { const m = misses.get(key); if (!m || Date.now() - m.since > WINDOW_MS) misses.set(key, { n: 1, since: Date.now() }); else m.n++; }

// Ties `groupId` (under `bot`) to the company that issued `code`. One use; the group row and the
// code's deletion happen together, so a failed insert leaves the code usable.
// Is this an open code for this bot? Used for the bare-code form (no "ผูก"): ordinary chat words must never
// count as wrong guesses or get a reply, so the caller stays silent unless the code really exists.
async function codeIsOpen(bot, code) {
  const [[c]] = await pool.query(`SELECT 1 AS ok FROM line_bind_codes WHERE code = ? AND bot_id = ? AND expires > NOW() AND used_group_id IS NULL`, [String(code).toUpperCase(), bot.id]);
  return !!c;
}
async function tryBind(bot, groupId, code) {
  const key = `${bot.id}|${groupId}`;
  if (locked(key)) { const m = misses.get(key); const first = !m.told; m.told = true; return { status: 'locked', until: lockedUntil(key), first }; }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[c]] = await conn.query(`SELECT * FROM line_bind_codes WHERE code = ? AND bot_id = ? AND expires > NOW() AND used_group_id IS NULL FOR UPDATE`, [String(code).toUpperCase(), bot.id]);
    if (!c) { await conn.rollback(); miss(key); return { status: 'invalid' }; }
    let ins;
    try { [ins] = await conn.query(`INSERT INTO line_groups (company_id, bot_id, group_id, label, watchers, numbers) VALUES (?, ?, ?, ?, '', 0)`, [c.company_id, bot.id, groupId, c.label || '']); }
    catch (e) { await conn.rollback(); if (e.code === 'ER_DUP_ENTRY') return { status: 'taken' }; throw e; }
    // Used once: the code stays (not reusable) and remembers which group it tied.
    await conn.query(`UPDATE line_bind_codes SET used_group_id = ?, used_at = NOW() WHERE code = ?`, [ins.insertId, c.code]);
    await conn.commit();
    misses.delete(key);
    return { status: 'bound', company_id: c.company_id, group_row_id: ins.insertId, label: c.label || '' };
  } catch (e) { try { await conn.rollback(); } catch (_) { /* already over */ } throw e; }
  finally { conn.release(); }
}

module.exports = { SEVS, SEV_RANK, BIND_TTL_DAYS, MAX_GROUPS, groupsOf, getGroup, findBound, updateGroup, removeGroup, setGroupNote, matches, visible, sentMap, isNewFor, markSent, createCode, codesOf, revokeCode, tryBind, codeIsOpen, codeStatus };
