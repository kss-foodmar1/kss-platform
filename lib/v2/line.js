// The 2.0 LINE agent in a group: who is who, what the group covers, chasing,
// and questions (lib/v2/agent.js). Nothing here is tied to reports.
//
// A group is one of two kinds, set once in the group or on the web:
//   all    one group for every outlet; each manager picks the outlet(s) they look after
//   outlet one group per outlet; everyone in it is that outlet's team
// People pick their role once ("ลงทะเบียน"): manager, purchasing, approver, boss.
// The chase round tags the right people for each open issue, and the boss after
// escalate_after_hours. Replies are free on LINE; a chase round is a push, billed
// once per member, so it goes through the same quota as the old digest.
const pool = require('../../db/pool');
const api = require('../lineApi');
const bots = require('../lineBots');
const store = require('./store');
const chase = require('./chase');

const ROLE_LABEL = { manager: 'ผู้จัดการสาขา', purchasing: 'จัดซื้อ', approver: 'ผู้อนุมัติ PO', boss: 'หัวหน้า' };
const ROLE_NOTE = { manager: 'ตามเรื่องรับของ นับสต็อก ของสาขา', purchasing: 'ตามเรื่องราคาขึ้น', approver: 'ตามเรื่อง PO รออนุมัติ', boss: 'ได้รับเรื่องที่ค้างนาน' };
const MAX_ITEMS_PER_ROUND = 10;
const bkkNow = () => new Date(Date.now() + 7 * 3600000);
const bkkHour = () => bkkNow().getUTCHours();
const textOf = (ev) => (ev.type === 'message' && ev.message && ev.message.type === 'text' ? String(ev.message.text || '').trim() : '');
const pick = (arr, seed) => arr[Math.abs(Number(seed) || 0) % arr.length];

async function isV2(companyId) {
  const [[r]] = await pool.query(`SELECT enabled FROM v2_settings WHERE company_id = ?`, [companyId]);
  return !!(r && r.enabled);
}

// ---------- group and members ----------
async function groupOf(g) {
  await pool.query(`INSERT IGNORE INTO v2_line_groups (line_group_id, company_id) VALUES (?, ?)`, [g.id, g.company_id]);
  const [[r]] = await pool.query(`SELECT * FROM v2_line_groups WHERE line_group_id = ?`, [g.id]);
  return r;
}
// A group on the company's own OA, or null.
async function ownGroup(companyId, lineGroupId) {
  const own = await require('./connector').botOf(companyId);
  if (!own) return null;
  const [[g]] = await pool.query(`SELECT * FROM line_groups WHERE id = ? AND company_id = ? AND bot_id = ?`, [lineGroupId, companyId, own.id]);
  return g || null;
}
async function setGroup(companyId, lineGroupId, { mode, outlet_id, enabled }) {
  if (!(await ownGroup(companyId, lineGroupId))) throw Object.assign(new Error('ไม่พบกลุ่มนี้'), { status: 404 });
  if (typeof enabled === 'boolean') {
    const [r] = await pool.query(`UPDATE line_groups SET enabled = ? WHERE id = ? AND company_id = ?`, [enabled ? 1 : 0, lineGroupId, companyId]);
    if (!r.affectedRows) throw Object.assign(new Error('ไม่พบกลุ่มนี้'), { status: 404 });
    if (mode === undefined) return;
  }
  const m = mode === 'outlet' ? 'outlet' : 'all';
  let oid = null;
  if (m === 'outlet') {
    const [[o]] = await pool.query(`SELECT id FROM v2_outlets WHERE id = ? AND company_id = ?`, [Number(outlet_id), companyId]);
    if (!o) throw Object.assign(new Error('เลือกสาขาของกลุ่มนี้ก่อน'), { status: 400 });
    oid = o.id;
  }
  const [[g]] = await pool.query(`SELECT id FROM line_groups WHERE id = ? AND company_id = ?`, [lineGroupId, companyId]);
  if (!g) throw Object.assign(new Error('ไม่พบกลุ่มนี้'), { status: 404 });
  await pool.query(
    `INSERT INTO v2_line_groups (line_group_id, company_id, mode, outlet_id) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE mode = VALUES(mode), outlet_id = VALUES(outlet_id)`, [lineGroupId, companyId, m, oid]);
}
const parseOutlets = (s) => { try { const j = JSON.parse(s || '[]'); return Array.isArray(j) ? j.map(Number).filter(Boolean) : []; } catch (e) { return []; } };
async function memberOf(g, token, userId) {
  if (!userId) return null;
  await pool.query(`INSERT IGNORE INTO v2_line_members (company_id, line_group_id, line_user_id) VALUES (?, ?, ?)`, [g.company_id, g.id, userId]);
  const [[m]] = await pool.query(`SELECT * FROM v2_line_members WHERE line_group_id = ? AND line_user_id = ?`, [g.id, userId]);
  if (!m.display_name) {
    const name = await api.memberName(token, g.group_id, userId);
    if (name) { m.display_name = name; await pool.query(`UPDATE v2_line_members SET display_name = ? WHERE id = ?`, [name, m.id]); }
  }
  await pool.query(`UPDATE v2_line_members SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?`, [m.id]);
  return { ...m, outlets: parseOutlets(m.outlets) };
}
async function membersOf(lineGroupId) {
  const [rows] = await pool.query(`SELECT * FROM v2_line_members WHERE line_group_id = ? ORDER BY id`, [lineGroupId]);
  return rows.map((m) => ({ ...m, outlets: parseOutlets(m.outlets) }));
}
async function updateMember(companyId, memberId, { role, outlets }) {
  const sets = [], vals = [];
  if (role !== undefined) { sets.push('role = ?'); vals.push(ROLE_LABEL[role] ? role : null); }
  if (outlets !== undefined) {
    const ids = (Array.isArray(outlets) ? outlets : []).map(Number).filter(Boolean);
    const [own] = ids.length ? await pool.query(`SELECT id FROM v2_outlets WHERE company_id = ? AND id IN (?)`, [companyId, ids]) : [[]];
    sets.push('outlets = ?'); vals.push(JSON.stringify(own.map((o) => o.id)));
  }
  if (!sets.length) return;
  const [r] = await pool.query(`UPDATE v2_line_members SET ${sets.join(', ')} WHERE id = ? AND company_id = ?`, [...vals, memberId, companyId]);
  if (!r.affectedRows) throw Object.assign(new Error('ไม่พบคนนี้'), { status: 404 });
}
async function removeMember(companyId, memberId) {
  await pool.query(`DELETE FROM v2_line_members WHERE id = ? AND company_id = ?`, [memberId, companyId]);
}

// ---------- LINE message helpers ----------
const qr = (items) => ({ items: items.slice(0, 13).map(([label, data, displayText]) => ({ type: 'action', action: { type: 'postback', label: label.slice(0, 20), data, displayText: (displayText || label).slice(0, 300) } })) });
const text = (t, quickReply) => ({ type: 'text', text: String(t).slice(0, 4900), ...(quickReply ? { quickReply } : {}) });
async function say(token, replyToken, messages) {
  if (!replyToken) return;
  await api.reply(token, replyToken, Array.isArray(messages) ? messages : [messages]);
}
// textV2 with {key} placeholders for mentions. people: [{ key, userId }]
function mentionMessage(body, people) {
  const substitution = {};
  for (const p of people) substitution[p.key] = { type: 'mention', mentionee: { type: 'user', userId: p.userId } };
  return { type: 'textV2', text: body.slice(0, 4900), ...(people.length ? { substitution } : {}) };
}

function rolePicker(botName) {
  return text(`${botName}ขอรู้จักหน่อยค่ะ คุณดูแลเรื่องไหนในร้าน เลือกครั้งเดียวพอนะคะ`, qr([
    ...Object.keys(ROLE_LABEL).map((k) => [ROLE_LABEL[k], `v2:role:${k}`, `ฉันเป็น${ROLE_LABEL[k]}`]),
  ]));
}
async function outletPicker(companyId, member, botName) {
  const outlets = (await store.outletsOf(companyId)).filter((o) => o.active);
  const chosen = new Set(member.outlets);
  const left = outlets.filter((o) => !chosen.has(o.id));
  const have = outlets.filter((o) => chosen.has(o.id)).map((o) => o.name);
  const head = have.length ? `ตอนนี้ดูแล ${have.join(', ')} ค่ะ มีสาขาอื่นอีกไหมคะ` : `${botName}ขอรู้ว่าคุณดูแลสาขาไหนบ้างคะ แตะทีละสาขาได้เลย`;
  const items = left.slice(0, 11).map((o) => [o.name, `v2:outlet:${o.id}`, o.name]);
  if (have.length) items.push(['ครบแล้ว', 'v2:outlet:done', 'ครบแล้ว']);
  items.push(['ทุกสาขา', 'v2:outlet:all', 'ดูแลทุกสาขา']);
  return text(head, qr(items));
}

// ---------- what the group can see ----------
const scopeOf = (vg) => (vg && vg.mode === 'outlet' && vg.outlet_id ? { outletId: vg.outlet_id } : {});

async function backlogText(companyId, vg, botName) {
  const items = await chase.openItems(companyId, { outletId: scopeOf(vg).outletId || null, limit: 40 });
  if (!items.length) return `ตอนนี้ไม่มีงานค้างค่ะ เก่งมาก ${botName}ขอให้รักษามาตรฐานนี้ไว้นะคะ`;
  const lines = items.slice(0, 15).map((i) => `#${i.id} ${i.job_label}${i.outlet_name && !scopeOf(vg).outletId ? ` · ${i.outlet_name}` : ''}\n${i.title}${i.escalated_at ? ' (แจ้งหัวหน้าแล้ว)' : ''}`);
  const more = items.length > 15 ? `\n…และอีก ${items.length - 15} เรื่อง` : '';
  return `งานค้าง ${items.length} เรื่องค่ะ\n\n${lines.join('\n\n')}${more}\n\nตอบเรื่องไหนพิมพ์ #เลข ตามด้วยข้อความ เช่น "#${items[0].id} เรียบร้อย"`;
}
async function teamText(companyId, g, vg) {
  const outlets = await store.outletsOf(companyId);
  const name = (id) => (outlets.find((o) => o.id === id) || {}).name || '';
  const mem = await membersOf(g.id);
  const reg = mem.filter((m) => m.role);
  const head = vg.mode === 'outlet' ? `กลุ่มนี้เป็นกลุ่มของ ${name(vg.outlet_id)} ค่ะ` : 'กลุ่มนี้ดูแลทุกสาขาค่ะ';
  if (!reg.length) return `${head}\nยังไม่มีใครลงทะเบียนเลย พิมพ์ "ลงทะเบียน" ได้เลยค่ะ`;
  const lines = reg.map((m) => `• ${m.display_name || 'ไม่ทราบชื่อ'}: ${ROLE_LABEL[m.role]}${m.role === 'manager' && vg.mode !== 'outlet' ? ` (${m.outlets.length ? m.outlets.map(name).filter(Boolean).join(', ') : 'ยังไม่เลือกสาขา'})` : ''}`);
  const missing = ['manager', 'approver', 'boss'].filter((r) => !reg.some((m) => m.role === r)).map((r) => ROLE_LABEL[r]);
  return `${head}\n${lines.join('\n')}${missing.length ? `\n\nยังขาด: ${missing.join(', ')} ค่ะ` : ''}`;
}
async function modePicker(companyId) {
  const outlets = (await store.outletsOf(companyId)).filter((o) => o.active);
  return text('กลุ่มนี้เป็นกลุ่มแบบไหนคะ', qr([
    ['รวมทุกสาขา', 'v2:mode:all', 'กลุ่มนี้รวมทุกสาขา'],
    ...outlets.slice(0, 12).map((o) => [o.name, `v2:mode:outlet:${o.id}`, `กลุ่มนี้ของ ${o.name}`]),
  ]));
}

// ---------- incoming ----------
const REGISTER_RE = /^(ลงทะเบียน|register)$/i;
const BACKLOG_RE = /^(งานค้าง|สถานะ|status)$/i;
const TEAM_RE = /^(ทีม|team)$/i;
const MODE_RE = /^(ตั้งกลุ่ม|ตั้งค่ากลุ่ม)$/i;
const HELP_RE = /^(ช่วยด้วย|help|วิธีใช้)$/i;
const NOTE_RE = /^#(\d{1,12})\s+([\s\S]{1,500})$/;
const DONE_RE = /^(เรียบร้อย|เสร็จแล้ว|ปิดได้|ปิดเลย|ปิด|จัดการแล้ว|ครบแล้ว|done|ok)(?=\s|$)/i;

function helpText(botName) {
  return [
    `${botName}ช่วยตามงานในร้านค่ะ`,
    '• "ลงทะเบียน" บอกว่าคุณดูแลเรื่องไหน',
    '• "งานค้าง" ดูเรื่องที่ยังไม่เสร็จ',
    '• "#เลข ข้อความ" ตอบเรื่องที่ตาม เช่น #12 เรียบร้อย',
    '• "ทีม" ดูว่าใครดูแลอะไร',
    '• "ตั้งกลุ่ม" บอกว่ากลุ่มนี้ของสาขาไหน',
    `• แท็ก @${botName} แล้วถามเรื่องตัวเลขได้เลย เช่น ยอดซื้อเทียบยอดขายสัปดาห์นี้`,
  ].join('\n');
}

function questionFrom(ev, botName) {
  const m = ev.message || {};
  const raw = String(m.text || '');
  const mentions = (m.mention && m.mention.mentionees) || [];
  const self = mentions.find((x) => x.isSelf);
  if (self) {
    const q = (raw.slice(0, self.index) + raw.slice(self.index + self.length)).trim();
    return q || null;
  }
  const t = raw.trim();
  if (botName && t.startsWith(botName.trim())) return t.slice(botName.trim().length).replace(/^[\s,:]+/, '').trim() || null;
  return null;
}

// Called by lib/line.js for a bound group of a 2.0 company. Returns true when handled.
async function handle(bot, token, ev, g) {
  const s = await store.settings(g.company_id);
  const botName = require('./thai').spaced(s.bot_name || 'โชโกะ');
  const vg = await groupOf(g);
  const userId = ev.source && ev.source.userId;

  if (ev.type === 'join') { await say(token, ev.replyToken, text(helpText(botName))); return true; }
  if (ev.type === 'memberJoined') { await say(token, ev.replyToken, rolePicker(botName)); return true; }

  if (ev.type === 'postback') {
    const data = String((ev.postback && ev.postback.data) || '');
    if (!data.startsWith('v2:')) return true;
    const member = await memberOf(g, token, userId);
    if (!member) return true;
    let mm = /^v2:role:(\w+)$/.exec(data);
    if (mm && ROLE_LABEL[mm[1]]) {
      await updateMember(g.company_id, member.id, { role: mm[1] });
      if (mm[1] === 'manager' && vg.mode !== 'outlet') { await say(token, ev.replyToken, await outletPicker(g.company_id, member, botName)); return true; }
      await say(token, ev.replyToken, text(`รับทราบค่ะ ${member.display_name ? (member.display_name.startsWith('คุณ') ? member.display_name : 'คุณ' + member.display_name) + ' ' : ''}เป็น${ROLE_LABEL[mm[1]]} ${botName}จะ${ROLE_NOTE[mm[1]]}กับคุณนะคะ`));
      return true;
    }
    mm = /^v2:outlet:(\d+|done|all)$/.exec(data);
    if (mm) {
      if (mm[1] === 'done') { await say(token, ev.replyToken, text(`รับทราบค่ะ ${botName}จำไว้แล้ว`)); return true; }
      let ids;
      if (mm[1] === 'all') ids = (await store.outletsOf(g.company_id)).filter((o) => o.active).map((o) => o.id);
      else ids = [...new Set([...member.outlets, Number(mm[1])])];
      await updateMember(g.company_id, member.id, { outlets: ids });
      if (mm[1] === 'all') { await say(token, ev.replyToken, text(`รับทราบค่ะ ดูแลทุกสาขา ${botName}จะตามทุกสาขากับคุณนะคะ`)); return true; }
      const [[fresh]] = await pool.query(`SELECT outlets FROM v2_line_members WHERE id = ?`, [member.id]);
      await say(token, ev.replyToken, await outletPicker(g.company_id, { ...member, outlets: parseOutlets(fresh.outlets) }, botName));
      return true;
    }
    mm = /^v2:mode:(all|outlet:(\d+))$/.exec(data);
    if (mm) {
      await setGroup(g.company_id, g.id, { mode: mm[2] ? 'outlet' : 'all', outlet_id: mm[2] });
      const name = mm[2] ? ((await store.outletsOf(g.company_id)).find((o) => o.id === Number(mm[2])) || {}).name : null;
      await say(token, ev.replyToken, text(name ? `ตั้งแล้วค่ะ กลุ่มนี้ของ ${name} ${botName}จะตามเฉพาะเรื่องของสาขานี้ที่นี่` : `ตั้งแล้วค่ะ กลุ่มนี้รวมทุกสาขา ผู้จัดการแต่ละคนเลือกสาขาตัวเองตอนลงทะเบียนนะคะ`));
      return true;
    }
    return true;
  }

  const t = textOf(ev);
  if (!t) return true;
  const member = await memberOf(g, token, userId);

  if (REGISTER_RE.test(t)) { await say(token, ev.replyToken, rolePicker(botName)); return true; }
  if (HELP_RE.test(t)) { await say(token, ev.replyToken, text(helpText(botName))); return true; }
  if (BACKLOG_RE.test(t)) { await say(token, ev.replyToken, text(await backlogText(g.company_id, vg, botName))); return true; }
  if (TEAM_RE.test(t)) { await say(token, ev.replyToken, text(await teamText(g.company_id, g, vg))); return true; }
  if (MODE_RE.test(t)) { await say(token, ev.replyToken, await modePicker(g.company_id)); return true; }
  const nm = NOTE_RE.exec(t);
  if (nm) {
    const id = Number(nm[1]);
    if (vg.mode === 'outlet') {
      const [[it]] = await pool.query(`SELECT outlet_id FROM v2_chase_items WHERE id = ? AND company_id = ?`, [id, g.company_id]);
      if (!it || it.outlet_id !== vg.outlet_id) { await say(token, ev.replyToken, text(`ไม่พบเรื่อง #${id} ของสาขานี้ค่ะ`)); return true; }
    }
    const body = nm[2].trim();
    const r = await chase.noteOn(g.company_id, id, { note: body, done: DONE_RE.test(body), by: member ? member.display_name : '' });
    let out;
    if (!r.ok) out = `${r.error} (#${id}) ค่ะ`;
    else if (r.closed) out = `ปิดเรื่อง #${id} แล้วค่ะ ขอบคุณนะคะ`;
    else out = DONE_RE.test(body)
      ? `รับทราบค่ะ เรื่อง #${id} จะปิดเองเมื่อข้อมูลใน FMH อัปเดต ${botName}จะเช็กอีกรอบพรุ่งนี้นะคะ`
      : `จดไว้แล้วค่ะ เรื่อง #${id} ${botName}จะไม่ตามจนถึงพรุ่งนี้`;
    await say(token, ev.replyToken, text(out));
    return true;
  }

  const q = questionFrom(ev, botName);
  if (q) {
    // The model can take a while: answer after the webhook has returned (a reply
    // token lasts about a minute; past that, a push).
    const replyToken = ev.replyToken;
    setImmediate(async () => {
      try {
        const agent = require('./agent');
        const out = await agent.answer(g.company_id, { question: q, scope: scopeOf(vg), askerName: member ? member.display_name : '', askerRole: member && member.role ? ROLE_LABEL[member.role] : null });
        const msg = [text(out.text)];
        try { await api.reply(token, replyToken, msg); } catch (e) {
          const cost = Math.max(1, Number(g.members) || 1);
          if ((await bots.room(bot, g.company_id, cost)).ok) { await api.push(token, g.group_id, msg); await bots.charge({ groupRowId: g.id, botId: bot.id, companyId: g.company_id, cost }); }
        }
      } catch (e) { console.error('v2 LINE answer failed:', e.message); }
    });
    return true;
  }

  // Someone not registered yet: ask once (a reply is free).
  if (member && !member.role && member.step !== 'nudged') {
    await pool.query(`UPDATE v2_line_members SET step = 'nudged' WHERE id = ?`, [member.id]);
    await say(token, ev.replyToken, rolePicker(botName));
  }
  return true;
}

// ---------- the chase round ----------
const OPENERS = [
  (n) => `${n}มาตามงานค่ะ ใครเกี่ยวข้องช่วยดูหน่อยนะคะ`,
  (n) => `รอบตามงานของ${n}ค่ะ อย่าให้ต้องตามซ้ำนะคะ`,
  (n) => `${n}เองค่ะ ยังมีเรื่องค้างอยู่ จัดการให้หน่อยนะคะ`,
];
const ESCALATE_LINE = 'เรื่องนี้ค้างนานแล้ว ขอแจ้งหัวหน้าด้วยนะคะ';

// Who gets tagged for an item in this group.
function responsible(item, members, vg) {
  const role = chase.JOB_ROLE[item.job];
  return members.filter((m) => m.role === role && (role !== 'manager' || vg.mode === 'outlet' || !item.outlet_id || m.outlets.includes(item.outlet_id)));
}

// Build one group's message. Pure: easy to test. now = Date (UTC ms).
function composeRound({ items, members, vg, settings, now = Date.now(), seed = 0 }) {
  const botName = settings.bot_name || 'โชโกะ';
  const people = [];
  const keyFor = new Map();
  const tag = (m) => {
    if (!keyFor.has(m.line_user_id)) { const key = `u${keyFor.size + 1}`; keyFor.set(m.line_user_id, key); people.push({ key, userId: m.line_user_id }); }
    return `{${keyFor.get(m.line_user_id)}}`;
  };
  const bosses = members.filter((m) => m.role === 'boss');
  const escalateMs = Number(settings.escalate_after_hours || 24) * 3600000;
  const blocks = [];
  const escalated = [];
  for (const it of items.slice(0, MAX_ITEMS_PER_ROUND)) {
    const who = responsible(it, members, vg);
    const age = now - new Date(it.first_seen_at).getTime();
    const esc = age >= escalateMs && bosses.length > 0;
    if (esc && !it.escalated_at) escalated.push(it.id);
    const whoText = who.length ? who.map(tag).join(' ') : `(ยังไม่มี${require('./thai').spaced(ROLE_LABEL[chase.JOB_ROLE[it.job]])}ลงทะเบียน)`;
    const where = it.outlet_name && vg.mode !== 'outlet' ? ` · ${it.outlet_name}` : '';
    const lines = [`#${it.id} ${it.job_label}${where}`, it.title];
    if (it.detail) lines.push(it.detail);
    lines.push(`${whoText}${it.chase_count > 0 ? ` ตามครั้งที่ ${it.chase_count + 1} แล้วนะคะ` : ''}`);
    if (esc) lines.push(`${ESCALATE_LINE} ${bosses.map(tag).join(' ')}`);
    blocks.push(lines.join('\n'));
  }
  const more = items.length > MAX_ITEMS_PER_ROUND ? `\n\nยังมีอีก ${items.length - MAX_ITEMS_PER_ROUND} เรื่อง พิมพ์ "งานค้าง" ดูทั้งหมดได้ค่ะ` : '';
  const opener = settings.push_opener ? String(settings.push_opener) : pick(OPENERS, seed)(botName);
  const body = `${opener}\n\n${blocks.join('\n\n')}${more}\n\nเสร็จแล้วพิมพ์ "#เลข เรียบร้อย" หรือบอกเหตุผล เช่น "#${items[0].id} ซัพแจ้งส่งพรุ่งนี้"`;
  return { message: mentionMessage(body, people), shown: Math.min(items.length, MAX_ITEMS_PER_ROUND), sentIds: items.slice(0, MAX_ITEMS_PER_ROUND).map((i) => i.id), escalated };
}

function inHours(s, hour = bkkHour()) {
  const a = Number(s.work_start), b = Number(s.work_end);
  return a <= b ? hour >= a && hour < b : hour >= a || hour < b;
}

// Items due for a chase in this group.
async function dueItems(companyId, vg, s) {
  const everyH = Math.max(1, Number(s.chase_every_hours) || 6);
  const jobs = new Set(s.jobs || []);
  const items = await chase.openItems(companyId, { outletId: scopeOf(vg).outletId || null, limit: 200 });
  const now = Date.now();
  return items.filter((i) => jobs.has(i.job)
    && (!i.snooze_until || new Date(i.snooze_until).getTime() <= now)
    && (!i.last_chased_at || now - new Date(i.last_chased_at).getTime() >= (everyH - 0.5) * 3600000));
}

// One round for one company: every enabled group gets what is due for it.
// Returns [{ group, sent, items, skipped }].
async function chaseRound(companyId, { force = false } = {}) {
  const s = await store.settings(companyId);
  if (!s.enabled) return [];
  if (!force && !inHours(s)) return [];
  // Only groups on the company's own OA (2.0 does not use KSS's shared OA).
  const own = await require('./connector').botOf(companyId);
  if (!own || !own.active) return [];
  const [gs] = await pool.query(`SELECT * FROM line_groups WHERE company_id = ? AND enabled = 1 AND bot_id = ?`, [companyId, own.id]);
  const out = [];
  const chased = new Set();
  for (const g of gs) {
    const vg = await groupOf(g);
    const items = await dueItems(companyId, vg, s);
    if (!items.length) { out.push({ group: g.label, sent: false, items: 0, skipped: 'ไม่มีเรื่องถึงรอบตาม' }); continue; }
    const bot = await bots.get(g.bot_id);
    if (!bot) { out.push({ group: g.label, sent: false, items: items.length, skipped: 'ไม่พบบอท' }); continue; }
    const { token } = bots.keysOf(bot);
    if (!token || bot.kind !== 'special' || !bot.active || bot.company_id !== companyId) { out.push({ group: g.label, sent: false, items: items.length, skipped: 'บอทยังไม่พร้อม' }); continue; }
    const cost = Math.max(1, Number(g.members) || (await api.groupMembers(token, g.group_id)) || 1);
    const room = await bots.room(bot, companyId, cost);
    if (!room.ok) { out.push({ group: g.label, sent: false, items: items.length, skipped: room.reason }); continue; }
    const members = await membersOf(g.id);
    const conn = await require('./connector').aiOf(companyId);
    const r = composeRound({ items, members, vg, settings: { ...s, push_opener: conn ? conn.push_opener : '' }, seed: Math.floor(Date.now() / 3600000) });
    try {
      await api.push(token, g.group_id, [r.message]);
    } catch (e) {
      if (api.isQuotaFull(e)) bots.lineFull(bot.id);
      out.push({ group: g.label, sent: false, items: items.length, skipped: e.message });
      continue;
    }
    await bots.charge({ groupRowId: g.id, botId: bot.id, companyId, cost });
    await pool.query(`UPDATE line_groups SET last_sent_at = CURRENT_TIMESTAMP, last_event_note = ? WHERE id = ?`, [`2.0 ตามงาน ${r.sentIds.length} เรื่อง`, g.id]);
    for (const id of r.sentIds) chased.add(id);
    if (r.escalated.length) await pool.query(`UPDATE v2_chase_items SET escalated_at = CURRENT_TIMESTAMP WHERE id IN (?) AND escalated_at IS NULL`, [r.escalated]);
    out.push({ group: g.label, sent: true, items: r.sentIds.length, shown: r.shown });
  }
  if (chased.size) await pool.query(`UPDATE v2_chase_items SET last_chased_at = CURRENT_TIMESTAMP, chase_count = chase_count + 1 WHERE id IN (?)`, [[...chased]]);
  return out;
}

// Hourly from server.js: in work hours, every chase_every_hours, read the data
// again, find what is open and chase it.
async function runHourly() {
  for (const companyId of await store.enabledCompanies()) {
    try {
      const s = await store.settings(companyId);
      if (!inHours(s)) continue;
      const everyH = Math.max(1, Number(s.chase_every_hours) || 6);
      const last = s.last_sync_at ? new Date(s.last_sync_at).getTime() : 0;
      if (Date.now() - last < (everyH - 0.25) * 3600000) continue;
      await store.sync(companyId);
      await chase.refresh(companyId);
      await chaseRound(companyId);
    } catch (e) { console.error(`v2 hourly failed (company ${companyId}):`, e.message); }
  }
}

module.exports = {
  ROLE_LABEL, isV2, handle, chaseRound, runHourly, setGroup, ownGroup, membersOf, updateMember, removeMember,
  _internals: { composeRound, responsible, questionFrom, inHours, mentionMessage, backlogText, teamText },
};
