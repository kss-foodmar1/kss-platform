// The LINE Messaging API calls, nothing else: signature check, push / reply, a group's size and name.
// Every bot (the central one and the special ones, lib/lineBots.js) goes through here.
const crypto = require('crypto');

const API = () => (process.env.LINE_API_BASE || 'https://api.line.me').replace(/\/$/, '');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

function verifySignature(rawBody, signature, secret) {
  if (!rawBody || !signature || !secret) return false;
  const want = crypto.createHmac('sha256', secret).update(rawBody).digest();
  let got;
  try { got = Buffer.from(String(signature), 'base64'); } catch (e) { return false; }
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

async function call(token, path, body) {
  const res = await fetch(`${API()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).message || ''; } catch (e) { /* no body */ }
    throw bad(`LINE ตอบกลับ ${res.status}${detail ? ': ' + detail : ''}`, 502);
  }
}
async function getJson(token, path) {
  try {
    // A read (group size, bot info, quota) never holds a page or a send up: 5 s, then "unknown".
    const res = await fetch(`${API()}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; }
}

// How many people are in the group (a push to it is billed once per member). null = LINE would not say.
async function groupMembers(token, groupId) {
  const j = await getJson(token, `/v2/bot/group/${encodeURIComponent(groupId)}/members/count`);
  const n = j ? Number(j.count) : 0;
  return n > 0 ? n : null;
}
async function groupName(token, groupId) {
  const j = await getJson(token, `/v2/bot/group/${encodeURIComponent(groupId)}/summary`);
  return j && typeof j.groupName === 'string' ? j.groupName.trim().slice(0, 80) : '';
}

// What LINE itself counts for this OA this month: the plan ceiling ({ type: 'limited', value } or
// 'none' for no ceiling) and the messages used so far, every sender of the OA included.
// null when LINE would not answer.
// The OA's own LINE ID (@xxxx) and display name, so people can find it in the LINE app.
async function botInfo(token) {
  const j = await getJson(token, '/v2/bot/info');
  return j && typeof j.basicId === 'string' ? { basicId: j.basicId.slice(0, 40), displayName: String(j.displayName || '').slice(0, 120) } : null;
}
async function quota(token) {
  const [q, c] = await Promise.all([getJson(token, '/v2/bot/message/quota'), getJson(token, '/v2/bot/message/quota/consumption')]);
  if (!q || !c || !Number.isFinite(Number(c.totalUsage))) return null;
  return { limit: q.type === 'limited' && Number(q.value) > 0 ? Number(q.value) : null, used: Number(c.totalUsage) };
}
const isQuotaFull = (err) => err && / 429/.test(err.message || '') && /monthly limit/i.test(err.message || '');

const push = (token, to, messages) => call(token, '/v2/bot/message/push', { to, messages });
const reply = (token, replyToken, messages) => call(token, '/v2/bot/message/reply', { replyToken, messages });
// A Flex message can be refused (size, a bad field). The digest must still arrive: fall back to plain text.
async function pushFlexOrText(token, to, messages, textFallback) {
  try { await push(token, to, messages); } catch (err) {
    if (!/ 400/.test(err.message)) throw err;
    console.error('LINE flex refused, sending plain text:', err.message);
    await push(token, to, [{ type: 'text', text: textFallback.slice(0, 4900) }]);
  }
}

// Point the OA's webhook at us, switch it on, and ask LINE to try it once.
// Returns { set, tested, detail } and never throws: KSS can still paste it by hand.
async function setWebhook(token, endpoint) {
  const out = { set: false, tested: false, detail: '' };
  const req = async (method, path, body) => {
    const r = await fetch(`${API()}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    let j = null; try { j = await r.json(); } catch (e) { /* empty */ }
    return { ok: r.ok, status: r.status, j };
  };
  try {
    const a = await req('PUT', '/v2/bot/channel/webhook/endpoint', { endpoint });
    if (!a.ok) { out.detail = `ตั้ง webhook ไม่สำเร็จ (LINE ${a.status}${a.j && a.j.message ? ': ' + a.j.message : ''})`; return out; }
    out.set = true;
    const t = await req('POST', '/v2/bot/channel/webhook/test', { endpoint });
    out.tested = !!(t.ok && t.j && t.j.success);
    out.status = t.j && t.j.statusCode ? Number(t.j.statusCode) : null; // what our endpoint answered LINE
    if (out.status === 401) out.detail = 'Channel secret ไม่ตรงกับ OA นี้';
    else if (!out.tested) out.detail = 'ตั้ง webhook แล้ว แต่ LINE ทดสอบเรียกไม่ผ่าน' + (t.j && t.j.reason ? ` (${t.j.reason})` : '');
  } catch (e) { out.detail = 'ติดต่อ LINE ไม่ได้'; }
  return out;
}
// Does LINE accept this token, and for which OA? { ok, info } | { ok: false, unreachable } so a
// network problem is not reported as a wrong token.
async function checkToken(token) {
  try {
    const r = await fetch(`${API()}/v2/bot/info`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    if (r.ok) return { ok: true, info: await r.json() };
    if (r.status >= 500 || r.status === 429) return { ok: false, unreachable: true };
    return { ok: false };
  } catch (e) { return { ok: false, unreachable: true }; }
}
module.exports = { setWebhook, checkToken, API, bad, verifySignature, call, groupMembers, groupName, botInfo, quota, isQuotaFull, push, reply, pushFlexOrText };
