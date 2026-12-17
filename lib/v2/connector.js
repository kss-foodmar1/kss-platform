// The LINE connector (2.0): a customer connects THEIR OWN LINE Official Account,
// and it becomes their LINE assistant. KSS's own OA (Shoko) is not used for 2.0.
//
// The OA is a line_bots row of kind 'special' owned by the company (keys encrypted
// in lib/lineBots.js, its own webhook address /api/webhooks/line/<key>). This file
// adds the AI it answers with (v2_line_connectors):
//   none       no AI: questions get the default reply, chasing still runs on templates
//   anthropic  Claude, with the customer's own API key
//   gemini     Gemini, with the customer's own API key
// Keys are stored encrypted (lib/crypto.js) and only ever shown masked.
const pool = require('../../db/pool');
const { encrypt, decrypt, mask } = require('../crypto');
const bots = require('../lineBots');
const api = require('../lineApi');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const PROVIDERS = {
  none: { label: 'ไม่ใช้ AI (ตอบด้วยข้อความตั้งต้น)', models: [] },
  anthropic: { label: 'Anthropic (Claude)', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], key_hint: 'sk-ant-…', key_url: 'https://console.anthropic.com/settings/keys',
    model_labels: { 'claude-opus-5-5': 'ฉลาดที่สุด', 'claude-sonnet-5-5': 'สมดุล ราคากลาง', 'claude-haiku-5-5': 'ประหยัดและเร็ว' } },
  gemini: { label: 'Google Gemini', models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'], key_hint: 'AIza…', key_url: 'https://aistudio.google.com/apikey',
    model_labels: { 'gemini-2.5-flash': 'สมดุล ราคากลาง', 'gemini-2.5-pro': 'ฉลาดที่สุด', 'gemini-2.5-flash-lite': 'ประหยัดและเร็ว' } },
  openai: { label: 'OpenAI (GPT)', models: ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-luna'], key_hint: 'sk-…', key_url: 'https://platform.openai.com/api-keys',
    model_labels: { 'gpt-6.1-terra': 'สมดุล ราคากลาง', 'gpt-6.1-sol': 'ฉลาดที่สุด', 'gpt-6-luna': 'ประหยัดและเร็ว' } },
};
const DEFAULT_REPLY = (name) => `สวัสดีค่ะ ตอนนี้ ${require('./thai').spaced(name)}ยังตอบคำถามที่พิมพ์มาไม่ได้ ดูตัวเลขได้ที่ KSS Dashboard หรือพิมพ์ "งานค้าง" เพื่อดูเรื่องที่กำลังตามอยู่ค่ะ`;
const MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,60}$/;
const open = (enc) => { if (!enc) return ''; try { return decrypt(enc); } catch (e) { return ''; } };

// The company's own OA (the newest active special bot), or null.
async function botOf(companyId) {
  const [[b]] = await pool.query(`SELECT * FROM line_bots WHERE kind = 'special' AND company_id = ? ORDER BY active DESC, id DESC LIMIT 1`, [companyId]);
  return b || null;
}
async function rowOf(botId) {
  const [[r]] = await pool.query(`SELECT * FROM v2_line_connectors WHERE bot_id = ?`, [botId]);
  return r || null;
}
async function ensureRow(bot) {
  await pool.query(`INSERT IGNORE INTO v2_line_connectors (bot_id, company_id) VALUES (?, ?)`, [bot.id, bot.company_id]);
  return rowOf(bot.id);
}

// What the agent needs: { provider, key, model, default_reply, bot_name } or null when
// the company has no OA of its own (then the old behaviour holds).
async function aiOf(companyId) {
  const bot = await botOf(companyId);
  if (!bot) return null;
  const r = (await rowOf(bot.id)) || {};
  const provider = PROVIDERS[r.ai_provider] ? r.ai_provider : 'none';
  const key = provider === 'none' ? '' : open(r.ai_key_enc);
  return {
    bot_id: bot.id,
    provider: key ? provider : 'none',
    key,
    model: r.ai_model || (PROVIDERS[provider].models[0] || null),
    default_reply: r.default_reply || '',
    push_opener: r.push_opener || '',
  };
}

// The web view: never a key, only whether one is saved and its masked hint.
async function view(companyId, baseUrl) {
  const bot = await botOf(companyId);
  if (!bot) return { connected: false, providers: PROVIDERS };
  const fresh = await bots.refreshInfo(bot).catch(() => bot);
  const r = (await rowOf(bot.id)) || {};
  const key = open(r.ai_key_enc);
  const [[g]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE bot_id = ?`, [bot.id]);
  const k = bots.keysOf(fresh);
  return {
    connected: true,
    providers: PROVIDERS,
    bot: {
      id: fresh.id, name: fresh.name, display_name: fresh.display_name || '', basic_id: fresh.basic_id || '', active: !!fresh.active,
      friend_url: fresh.add_friend_url || (fresh.basic_id ? `https://line.me/R/ti/p/${encodeURIComponent(fresh.basic_id)}` : ''),
      webhook_url: `${baseUrl}/api/webhooks/line/${fresh.webhook_key}`,
      secret_hint: k.secret ? mask(k.secret) : '', token_hint: k.token ? mask(k.token) : '',
      monthly_quota: bots.limitOf(fresh),
      last_event_at: fresh.last_event_at, last_event_note: fresh.last_event_note || '',
      groups: Number(g.n) || 0,
    },
    ai: {
      provider: PROVIDERS[r.ai_provider] ? r.ai_provider : 'none',
      model: r.ai_model || '',
      has_key: !!key, key_hint: key ? mask(key) : '',
      default_reply: r.default_reply || '', default_reply_placeholder: DEFAULT_REPLY(fresh.display_name || fresh.name || 'ผู้ช่วย'),
      push_opener: r.push_opener || '',
      checked_at: r.ai_checked_at, check_note: r.ai_check_note || '',
    },
  };
}

// Checks the keys with LINE before saving anything, so a typo never becomes a dead bot.
async function connect(companyId, { channel_secret, access_token, name }) {
  const secret = String(channel_secret || '').trim(), token = String(access_token || '').trim();
  if (!secret || !token) throw bad('ใส่ Channel secret และ Channel access token ของ LINE OA');
  if (secret.length > 100 || token.length > 400) throw bad('คีย์ยาวเกินไป ตรวจว่าคัดลอกมาถูกช่อง');
  const info = await api.botInfo(token).catch(() => null);
  if (!info) throw bad('LINE ไม่รับ Channel access token นี้ ตรวจว่าคัดลอกครบ และเป็นแบบ long-lived จาก LINE Developers');
  const q = await api.quota(token).catch(() => null);
  const existing = await botOf(companyId);
  let bot;
  if (existing && (existing.basic_id === info.basicId || !existing.basic_id)) {
    bot = await bots.updateSpecial(companyId, existing.id, { channel_secret: secret, access_token: token, active: true, ...(q && q.limit ? { monthly_quota: q.limit } : {}) });
  } else {
    bot = await bots.addSpecial(companyId, { name: String(name || info.displayName || 'LINE OA').slice(0, 80), channel_secret: secret, access_token: token, monthly_quota: q && q.limit ? q.limit : undefined });
    if (existing) await pool.query(`UPDATE line_bots SET active = 0 WHERE id = ?`, [existing.id]);
  }
  bot = await bots.refreshInfo(await bots.get(bot.id || (await botOf(companyId)).id), { force: true });
  await ensureRow(bot);
  // The assistant takes the OA's own name, unless the company already named it.
  const [[s]] = await pool.query(`SELECT bot_name FROM v2_settings WHERE company_id = ?`, [companyId]);
  if (!s || !s.bot_name || s.bot_name === 'โชโกะ') {
    await pool.query(`INSERT INTO v2_settings (company_id, bot_name) VALUES (?, ?) ON DUPLICATE KEY UPDATE bot_name = VALUES(bot_name)`, [companyId, String(info.displayName || 'ผู้ช่วย').slice(0, 40)]);
  }
  return bot;
}

async function disconnect(companyId) {
  const bot = await botOf(companyId);
  if (!bot) return;
  // The groups go with the OA: the OA itself stays in them on LINE, but stops answering.
  await pool.query(`DELETE FROM line_groups WHERE bot_id = ?`, [bot.id]);
  await bots.removeSpecial(companyId, bot.id);
}

async function setAi(companyId, patch = {}) {
  const bot = await botOf(companyId);
  if (!bot) throw bad('เชื่อม LINE OA ก่อน', 409);
  await ensureRow(bot);
  const sets = [], vals = [];
  if (patch.provider !== undefined) {
    if (!PROVIDERS[patch.provider]) throw bad('เลือกผู้ให้บริการ AI');
    sets.push('ai_provider = ?'); vals.push(patch.provider);
  }
  if (typeof patch.api_key === 'string' && patch.api_key.trim()) {
    const k = patch.api_key.trim();
    if (k.length > 300 || /\s/.test(k)) throw bad('API key ไม่ถูกต้อง ตรวจว่าคัดลอกมาครบและไม่มีช่องว่าง');
    sets.push('ai_key_enc = ?', 'ai_checked_at = NULL', 'ai_check_note = NULL'); vals.push(encrypt(k));
  }
  if (patch.remove_key === true) { sets.push('ai_key_enc = NULL', 'ai_checked_at = NULL', 'ai_check_note = NULL'); }
  if (patch.model !== undefined) {
    const m = String(patch.model || '').trim();
    if (m && !MODEL_RE.test(m)) throw bad('ชื่อรุ่น AI ไม่ถูกต้อง');
    sets.push('ai_model = ?'); vals.push(m || null);
  }
  if (patch.default_reply !== undefined) { sets.push('default_reply = ?'); vals.push(String(patch.default_reply || '').trim().slice(0, 1000) || null); }
  if (patch.push_opener !== undefined) { sets.push('push_opener = ?'); vals.push(String(patch.push_opener || '').trim().slice(0, 300) || null); }
  if (sets.length) await pool.query(`UPDATE v2_line_connectors SET ${sets.join(', ')} WHERE bot_id = ?`, [...vals, bot.id]);
}

// One tiny call to the provider. `draft` = values typed but not saved yet.
async function testAi(companyId, draft = {}) {
  const bot = await botOf(companyId);
  if (!bot) throw bad('เชื่อม LINE OA ก่อน', 409);
  const row = (await ensureRow(bot)) || {};
  const provider = PROVIDERS[draft.provider] ? draft.provider : row.ai_provider || 'none';
  if (provider === 'none') return { ok: true, note: 'ไม่ได้ใช้ AI: คำถามจะได้ข้อความตั้งต้น' };
  const typed = typeof draft.api_key === 'string' ? draft.api_key.trim() : '';
  const key = typed || (row.ai_provider === provider ? open(row.ai_key_enc) : '');
  if (!key) return { ok: false, note: 'ยังไม่มี API key' };
  const model = (draft.model && MODEL_RE.test(draft.model) ? draft.model : null) || (row.ai_provider === provider ? row.ai_model : null) || PROVIDERS[provider].models[0];
  const r = await require('./providers').ping(provider, key, model);
  if (!typed) await pool.query(`UPDATE v2_line_connectors SET ai_checked_at = CURRENT_TIMESTAMP, ai_check_note = ? WHERE bot_id = ?`, [r.ok ? `ใช้ได้ (${model})` : String(r.note).slice(0, 250), bot.id]);
  return { ...r, model };
}

// A group the company's own OA was invited to: tie it straight away, no code to type, but switched
// off until an admin turns it on in the web app, so a group with outsiders sees no numbers.
// Returns the new line_groups row, or null when it cannot (cap reached, not a 2.0 company).
async function autoBind(bot, token, groupId) {
  if (!bot || bot.kind !== 'special' || !bot.company_id) return null;
  const [[s]] = await pool.query(`SELECT enabled FROM v2_settings WHERE company_id = ?`, [bot.company_id]);
  if (!s) return null; // not a 2.0 company: the old "ผูก <รหัส>" flow stays
  const [[n]] = await pool.query(`SELECT COUNT(*) AS n FROM line_groups WHERE company_id = ?`, [bot.company_id]);
  if (n.n >= 20) { await bots.note(bot.id, 'มีกลุ่มครบ 20 กลุ่มแล้ว กลุ่มใหม่ยังไม่ถูกผูก'); return null; }
  const [members, name] = await Promise.all([api.groupMembers(token, groupId).catch(() => null), api.groupName(token, groupId).catch(() => null)]);
  try {
    await pool.query(`INSERT INTO line_groups (company_id, bot_id, group_id, label, members, enabled) VALUES (?, ?, ?, ?, ?, 0)`, [bot.company_id, bot.id, groupId, String(name || `กลุ่ม ${groupId.slice(-4)}`).slice(0, 80), members || null]);
  } catch (e) { if (e.code !== 'ER_DUP_ENTRY') throw e; }
  await bots.note(bot.id, `กลุ่ม "${name || groupId.slice(-4)}" รอเปิดใช้ในหน้าผู้ช่วย LINE`);
  const [[g]] = await pool.query(`SELECT * FROM line_groups WHERE bot_id = ? AND group_id = ?`, [bot.id, groupId]);
  return g || null;
}

module.exports = { PROVIDERS, DEFAULT_REPLY, botOf, aiOf, view, connect, disconnect, setAi, testAi, autoBind };
