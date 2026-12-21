// LINE bot for executive groups. Every bot is the company's own LINE OA, connected by KSS
// (lib/lineBots.js); there is no shared KSS OA (Sukit 2026-12-20).
// A company ties any number of LINE groups to a bot by typing the code ("ผูก <รหัส>" still works) in the group (the code
// comes from its Admin page, lib/lineGroups.js). Each group receives what it is set to receive:
// which watchers, which branches, the lowest severity, and whether the company-wide daily numbers.
//
// Reply messages (answering "สถานะ") are free on LINE; push messages count toward the bot's monthly
// quota once per group member, so a finding goes to a group only when it is new or worse for THAT
// group (lib/lineGroups.js keeps what each was told). At the quota ceiling nothing is sent.
const pool = require('../db/pool');
const api = require('./lineApi');
const GrnBoard = require('./lineGrnBoard');
const { bad, verifySignature, groupMembers, groupName, reply } = api;
// Every push goes through here: LINE's 429 "monthly limit" means the OA's plan is used up (counting
// sends from anywhere, not only this Dashboard), so the bot is marked full and the message says so.
async function guarded(bot, fn) {
  try { return await fn(); } catch (err) {
    if (api.isQuotaFull(err)) {
      bots.lineFull(bot.id);
      await bots.note(bot.id, 'LINE แจ้งว่าโควตาข้อความเดือนนี้ของ OA นี้เต็มแล้ว (429)');
      throw bad(`LINE แจ้งว่าโควตาข้อความเดือนนี้ของ OA "${bot.name}" เต็มแล้ว — นับรวมข้อความที่ OA นี้ส่งจากที่อื่นด้วย ต้องอัปเกรดแพ็กเกจหรือรอต้นเดือน`, 409);
    }
    throw err;
  }
}
const push = (bot, token, to, messages) => guarded(bot, () => api.push(token, to, messages));
const pushFlexOrText = (bot, token, to, messages, text) => guarded(bot, () => api.pushFlexOrText(token, to, messages, text));
const bots = require('./lineBots');
const groups = require('./lineGroups');

async function get(companyId) {
  const [[r]] = await pool.query(`SELECT * FROM company_line WHERE company_id = ?`, [companyId]);
  return r || null;
}
async function ensure(companyId) {
  let r = await get(companyId);
  if (!r) {
    await pool.query(`INSERT INTO company_line (company_id, webhook_key) VALUES (?, ?)`, [companyId, require('crypto').randomBytes(18).toString('hex')]);
    r = await get(companyId);
  }
  return r;
}

// A company still exploring on sample data (KSS's own demo companies excepted):
// nothing goes to its LINE groups until it is on real data.
async function onSampleData(companyId) {
  const [[c]] = await pool.query(`SELECT data_source, status FROM companies WHERE id = ?`, [companyId]);
  return !!c && c.data_source === 'demo' && c.status !== 'demo';
}

// What the Admin screen sees. Secrets never leave: a bot shows only whether its keys are set, and
// only KSS sees how a bot is wired.
async function publicView(companyId, baseUrl, { kss = false } = {}) {
  const r = await ensure(companyId);
  const alerts = require('./alerts');
  const [gs, botList, codes, quota] = await Promise.all([groups.groupsOf(companyId), bots.botsFor(companyId), groups.codesOf(companyId), bots.quotaOf(companyId)]);
  const [use] = await pool.query(`SELECT line_group_id, messages FROM line_usage_group WHERE month = ? AND company_id = ?`, [bots.monthOf(), companyId]);
  const usedBy = new Map(use.map((u) => [u.line_group_id, Number(u.messages)]));
  let branchOptions = [];
  try { branchOptions = await alerts.branchesOf(companyId); } catch (e) { branchOptions = []; }
  const lastSent = gs.map((g) => g.last_sent_at).filter(Boolean).sort().pop() || null;
  return {
    enabled: !!r.enabled,
    bots: botList.map((b) => bots.publicBot(b, baseUrl, { kss })),
    groups: gs.map((g) => ({
      id: g.id, label: g.label, bot_id: g.bot_id, bot_name: g.bot_name, bot_kind: g.bot_kind, bot_active: !!g.bot_active,
      enabled: g.enabled, watchers: g.watchers, branches: g.branches, min_severity: g.min_severity, numbers: g.numbers,
      members: g.members || null, used: usedBy.get(g.id) || 0, last_sent_at: g.last_sent_at, last_event_at: g.last_event_at, last_event_note: g.last_event_note || '',
    })),
    codes, max_groups: groups.MAX_GROUPS, code_days: groups.BIND_TTL_DAYS,
    branch_options: branchOptions,
    ready: gs.length > 0 && botList.some((b) => bots.usable(b)),
    last_sent_at: lastSent,
    watchers: await watcherView(companyId),
    summaries: await require('./lineSummary').view(companyId),
    quota,
    sample: await onSampleData(companyId),
  };
}

async function watcherView(companyId) {
  const alerts = require('./alerts');
  const set = await alerts.settings(companyId);
  return alerts.ORDER.map((k) => ({ key: k, name: alerts.WATCHERS[k].name, cadence: alerts.WATCHERS[k].cadence, defaults: alerts.WATCHERS[k].defaults, about: alerts.ABOUT[k] || null, ...set[k] }));
}

// The company-wide switch for the 08:30 automatic send.
async function save(companyId, { enabled }) {
  await ensure(companyId);
  if (typeof enabled === 'boolean') await pool.query(`UPDATE company_line SET enabled = ? WHERE company_id = ?`, [enabled ? 1 : 0, companyId]);
}

// ---------- the daily digest (all alert widgets) ----------
const THAI_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const dateLabel = (iso) => {
  const [y, m, d] = String(iso).split('-');
  if (!m) return iso;
  return d ? `${Number(d)} ${THAI_MONTH[Number(m) - 1]} ${Number(y) + 543}` : `${THAI_MONTH[Number(m) - 1]} ${Number(y) + 543}`;
};
const baht = (n) => '฿' + Math.round(Number(n) || 0).toLocaleString('en-US');

// Runs the watchers and returns what is open today. lineOnly: only the ones
// switched on for LINE in Admin.
async function current(companyId, { lineOnly = false } = {}) {
  const alerts = require('./alerts');
  const set = await alerts.settings(companyId);
  const items = [], notes = [], checked = [], paused = [];
  for (const key of alerts.ORDER) {
    if (lineOnly && !set[key].line) continue;
    const w = alerts.WATCHERS[key];
    checked.push(w.name);
    let note = '', stale = false, asOf = '';
    try { ({ note, stale, as_of: asOf } = await alerts.evaluate(companyId, key)); } catch (err) { console.error(`watcher ${key} failed (company ${companyId}):`, err.message); note = 'ตรวจไม่สำเร็จ'; }
    if (note) notes.push(`${w.name}: ${note}`);
    // Rows that did not refresh last night: do not chase anyone on them (the widget still shows them),
    // but say so, so a quiet card is never read as "everyone received".
    if (stale) { paused.push({ key, name: w.name, as_of: asOf || '', branchless: key === 'late' }); continue; }
    (await alerts.history(companyId, key)).filter((r) => r.is_active).forEach((r) => items.push({ ...r, watcher_name: w.name }));
  }
  items.sort((x, y) => y.rank - x.rank);
  return { items, notes, checked, paused, today: alerts.bkkToday() };
}

const PER_WATCHER = 3;
// The topics a group would get that are held back today, and the line that says so.
const pausedFor = (g, paused) => (paused || []).filter((p) => (!g || !g.watchers || g.watchers.includes(p.key)) && !(g && g.branches && p.branchless));
const pausedText = (p) => `${p.name}: งดวันนี้ ข้อมูล FMH ${p.as_of ? `ล่าสุด ${p.as_of}` : 'ยังไม่อัปเดต'} (ยังไม่รู้ว่าสาขาไหนกดรับแล้ว)`;
function tailOf(r) {
  if (r.watcher === 'price') return `สูงกว่าปกติ ${r.change_pct}% · จ่ายเกิน ${baht(r.impact)}`;
  if (r.age_days !== null && r.age_days !== undefined) return `ค้าง ${r.age_days} วัน · มูลค่า ${baht(r.impact)}`;
  return `ผลกระทบโดยประมาณ ${baht(r.impact)}`;
}
// ---------- card design ----------
// A carousel: the first card is the morning at a glance (severity tiles, yesterday's numbers, what
// each next card holds); then one card per watcher, its items as rows with a severity bar. Each
// card is short enough to read without scrolling, and swiping moves topic to topic.
const C = {
  brand: '#1D4ED8', ink: '#101828', sub: '#475467', muted: '#98A2B3', line: '#EAECF0', tile: '#F2F4F7',
  sev: { 'วิกฤต': ['#B42318', '#FEE4E2'], 'สูง': ['#C4320A', '#FFEAD5'], 'กลาง': ['#B54708', '#FEF0C7'], 'ต่ำ': ['#475467', '#F2F4F7'] },
};
const sevOf = (r) => C.sev[r.severity] || C.sev['ต่ำ'];
const clip = (t, n) => { const x = String(t || ''); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
// "SO-30092026-3979 · ร้านเดโม สาขา สยาม - สาขา สยาม" → document number on one line, who on the next.
function splitSubject(r) {
  const s = String(r.subject || r.branch || '-');
  const k = s.indexOf(' · ');
  if (k < 0) return [s, ''];
  let who = s.slice(k + 3);
  const parts = who.split(' - ');
  if (parts.length === 2 && parts[0].includes(parts[1].replace(/^สาขา\s*/, ''))) who = parts[1]; // "ร้านเดโม สาขา สยาม - สาขา สยาม"
  return [s.slice(0, k), who];
}
// "2026-11-24" → "24 พ.ย." inside a card line.
const shortDates = (t) => String(t || '').replace(/\b20\d\d-(\d\d)-(\d\d)\b/g, (m, mo, d) => `${Number(d)} ${THAI_MONTH[Number(mo) - 1]}`);
function itemRow(r, first) {
  const [color] = sevOf(r);
  const evidence = r.watcher === 'grn' || r.watcher === 'late';
  const [head, who] = evidence ? [r.subject || r.branch || '-', ''] : splitSubject(r);
  const aged = r.age_days !== null && r.age_days !== undefined;
  const meta = evidence ? [shortDates(r.detail), r.severity].filter(Boolean).join(' · ')
    : aged
    ? [who, `ค้าง ${r.age_days} วัน`].filter(Boolean).join(' · ')
    : r.watcher === 'price' ? [who, `แพงขึ้น ${r.change_pct}%`, clip(r.detail, 60)].filter(Boolean).join(' · ') : clip(r.detail, 90);
  return {
    type: 'box', layout: 'horizontal', spacing: 'md', margin: first ? 'none' : 'lg', contents: [
      { type: 'box', layout: 'vertical', width: '4px', backgroundColor: color, cornerRadius: '2px', contents: [{ type: 'filler' }] },
      { type: 'box', layout: 'vertical', flex: 1, spacing: 'xs', contents: [
        { type: 'box', layout: 'horizontal', contents: [
          { type: 'text', text: clip(head, 40), size: 'sm', weight: 'bold', color: C.ink, flex: 1, wrap: true, maxLines: 2 },
          { type: 'text', text: baht(r.impact), size: 'sm', weight: 'bold', color, align: 'end', flex: 0 },
        ] },
        { type: 'text', text: meta || ' ', size: 'xs', color: C.sub, wrap: true, maxLines: 2 },
      ] },
    ],
  };
}
// One branch in the executives' ranking: name, how many POs and the oldest, value; colour = its worst PO.
function rankRow(x, k) {
  const [color] = x.strong === false ? C.sev['ต่ำ'] : C.sev[x.worst] || C.sev['ต่ำ'];
  return {
    type: 'box', layout: 'horizontal', spacing: 'md', margin: k ? 'lg' : 'none', contents: [
      { type: 'box', layout: 'vertical', width: '4px', backgroundColor: color, cornerRadius: '2px', contents: [{ type: 'filler' }] },
      { type: 'box', layout: 'vertical', flex: 1, spacing: 'xs', contents: [
        { type: 'box', layout: 'horizontal', contents: [
          { type: 'text', text: `${k + 1}. ${clip(x.branch, 34)}`, size: 'sm', weight: 'bold', color: C.ink, flex: 1, wrap: true, maxLines: 2 },
          { type: 'text', text: x.count ? `${x.count} ใบ` : `(${x.weak} ใบ)`, size: 'sm', weight: 'bold', color: x.count ? color : C.sub, align: 'end', flex: 0 },
        ] },
        { type: 'text', text: [x.count ? `ค้างนานสุด ${x.oldest} วัน` : 'ไม่มีใบที่มีหลักฐานชัด', x.weak ? `อิงวันนัดส่งอีก ${x.weak} ใบ` : '', baht(x.value), x.count && x.worst ? x.worst : ''].filter(Boolean).join(' · '), size: 'xs', color: C.sub, wrap: true },
      ] },
    ],
  };
}
function chip(text, color, bg) {
  return { type: 'box', layout: 'vertical', backgroundColor: bg, cornerRadius: '12px', paddingStart: '8px', paddingEnd: '8px', paddingTop: '2px', paddingBottom: '2px', flex: 0, contents: [{ type: 'text', text, size: 'xxs', color, weight: 'bold' }] };
}
// Dashboard 2.0 (Notion item 29): no link buttons on cards; they opened the dashboard's home page,
// not the report behind the card. Cards say where to look instead.
const button = () => undefined;
const linkFor = (dashUrl, key) => (dashUrl ? `${dashUrl}${dashUrl.includes('?') ? '&' : '?'}w=${key}` : '');

// What each watcher card holds; the summary card lists the same rows as its table of contents.
function sectionData(send, open, byBranch) {
  const alerts = require('./alerts');
  return alerts.ORDER.map((key) => {
    const w = alerts.WATCHERS[key];
    const changed = send.filter((r) => r.watcher === key);
    if (!changed.length) return null;
    const all = open.filter((r) => r.watcher === key);
    const whole = w.digest === 'summary' || w.digest === 'branch';
    const list = whole ? all : changed;
    const value = list.reduce((t, r) => t + (Number(r.impact) || 0), 0);
    const unit = whole ? 'ใบ' : 'เรื่อง';
    // Several branches in one group (the executives): one row per branch, worst first. One branch: its POs.
    const several = byBranch === undefined ? new Set(all.map((r) => r.branch || '-')).size > 1 : byBranch;
    const ranking = w.digest === 'branch' && several ? alerts.branchRanking(all) : null;
    const line = ranking
      ? `${w.name}: ${ranking.length} สาขา ${all.length} ใบ · ${ranking.slice(0, 3).map((x) => `${x.branch} ${x.count} ใบ`).join(', ')}`
      : whole ? `${w.name}: ${all.length} ใบ · ${baht(value)} · เก่าสุด ${Math.max(...all.map((r) => r.age_days || 0))} วัน`
        : `${w.name} (${changed.length})`;
    const oldest = whole ? Math.max(...all.map((r) => r.age_days || 0)) : 0;
    const asOf = (all.find((r) => r.as_of) || {}).as_of || '';
    return { key, name: w.name, list, value, unit, line, oldest, ranking, asOf, worst: list.reduce((m, r) => (['วิกฤต', 'สูง', 'กลาง'].indexOf(r.severity) >= 0 && (m === null || ['วิกฤต', 'สูง', 'กลาง'].indexOf(r.severity) < ['วิกฤต', 'สูง', 'กลาง'].indexOf(m)) ? r.severity : m), null) };
  }).filter(Boolean);
}
// Kept for the old single-card shape (statusFor and tests read the section line text).
function sectionsFor(send, open) {
  return sectionData(send, open).map((d) => ({ type: 'text', text: d.line }));
}

// "เมื่อวาน" in numbers: the families the company ticked in Admin (lib/lineSummary.js).
const dailyNumbers = (companyId, today) => require('./lineSummary').numbers(companyId, today);
function numberTiles(nums) {
  if (!nums || !nums.length) return [];
  const tile = (n) => ({ type: 'box', layout: 'vertical', flex: 1, backgroundColor: C.tile, cornerRadius: '10px', paddingAll: '10px', spacing: 'xs', contents: [
    { type: 'text', text: n.label.replace(/เมื่อวาน$/, ''), size: 'xxs', color: C.sub, wrap: true, maxLines: 2 },
    { type: 'text', text: n.value, size: 'lg', weight: 'bold', color: C.ink },
    ...(n.sub ? [{ type: 'text', text: n.sub, size: 'xxs', color: n.tone === 'good' ? '#067647' : n.tone === 'bad' ? '#B42318' : C.sub, weight: n.tone ? 'bold' : 'regular', wrap: true, maxLines: 2 }] : []),
    ...(n.note ? [{ type: 'text', text: n.note, size: 'xxs', color: C.sub, wrap: true, maxLines: 2 }] : []),
  ] });
  const rows = [];
  for (let k = 0; k < nums.length; k += 2) {
    const pair = nums.slice(k, k + 2).map(tile);
    if (pair.length === 1) pair.push({ type: 'filler' });
    rows.push({ type: 'box', layout: 'horizontal', spacing: 'sm', margin: k ? 'sm' : 'none', contents: pair });
  }
  return [{ type: 'text', text: 'เมื่อวาน', size: 'xs', weight: 'bold', color: C.sub, margin: 'xl' }, { type: 'box', layout: 'vertical', margin: 'sm', contents: rows }];
}
function severityTiles(list) {
  const t = ['วิกฤต', 'สูง', 'กลาง'].map((k) => [k, list.filter((r) => r.severity === k).length]);
  if (!t.some(([, n]) => n)) return [];
  return [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: t.map(([k, n]) => ({
    type: 'box', layout: 'vertical', flex: 1, cornerRadius: '10px', paddingAll: '8px', backgroundColor: n ? C.sev[k][1] : C.tile, contents: [
      { type: 'text', text: String(n), size: 'xl', weight: 'bold', align: 'center', color: n ? C.sev[k][0] : C.muted },
      { type: 'text', text: k, size: 'xxs', align: 'center', color: n ? C.sev[k][0] : C.muted },
    ] })) }];
}
function digestMessages(send, { today, open = send, dashUrl, company, numbers, paused = [], title = '', byBranch }) {
  const sections = sectionData(send, open, byBranch);
  const impactTotal = open.reduce((t, r) => t + (Number(r.impact) || 0), 0);
  const toc = sections.map((d, k) => ({ type: 'box', layout: 'horizontal', margin: k ? 'md' : 'none', spacing: 'sm', contents: [
    { type: 'box', layout: 'vertical', width: '8px', height: '8px', cornerRadius: '4px', offsetTop: '5px', backgroundColor: d.worst ? C.sev[d.worst][0] : C.muted, contents: [{ type: 'filler' }] },
    { type: 'text', text: d.name, size: 'sm', color: C.ink, flex: 1, wrap: true },
    { type: 'text', text: `${d.list.length} ${d.unit}`, size: 'sm', color: C.sub, flex: 0 },
  ] }));
  const notes = [send.length && open.length > send.length ? `ยังเปิดอยู่อีก ${open.length - send.length} เรื่องที่แจ้งไปแล้ว` : '', 'เป็นสัญญาณให้ตรวจสอบ ไม่ใช่ข้อสรุป'].filter(Boolean).join(' · ');
  const cover = {
    type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', paddingAll: '16px', paddingBottom: '12px', spacing: 'xs', contents: [
      { type: 'text', text: title || (send.length ? 'สิ่งที่ควรดูวันนี้' : 'สรุปเมื่อวาน'), weight: 'bold', size: 'xl', color: C.ink },
      { type: 'text', text: [company, dateLabel(today)].filter(Boolean).join(' · '), size: 'xs', color: C.sub, wrap: true },
    ] },
    body: { type: 'box', layout: 'vertical', paddingAll: '16px', contents: [
      { type: 'separator', color: C.line, margin: 'none' }, { type: 'box', layout: 'vertical', height: '12px', contents: [{ type: 'filler' }] },
      ...severityTiles(open),
      ...(send.length ? [{ type: 'text', text: `${send.length} ${title ? 'เรื่องที่ยังเปิดอยู่' : 'เรื่องใหม่หรือแย่ลง'}${impactTotal > 0 ? ` · มูลค่าที่เกี่ยวข้อง ${baht(impactTotal)}` : ''}`, size: 'xs', color: C.sub, margin: 'md', wrap: true }]
        : [{ type: 'text', text: open.length ? `ไม่มีเรื่องใหม่ · ยังเปิดอยู่ ${open.length} เรื่องที่แจ้งไปแล้ว` : (paused.length ? 'ไม่มีเรื่องผิดปกติในหัวข้อที่ตรวจได้' : 'ไม่มีเรื่องผิดปกติ'), size: 'xs', color: C.sub, wrap: true, margin: 'md' }]),
      ...(sections.length ? [] : numberTiles(numbers)),
      ...(toc.length ? [{ type: 'separator', margin: 'xl', color: C.line }, { type: 'text', text: 'ปัดดูทีละหัวข้อ →', size: 'xs', weight: 'bold', color: C.sub, margin: 'lg' }, { type: 'box', layout: 'vertical', margin: 'md', contents: toc }] : []),
      ...paused.map((p, k) => ({ type: 'text', text: pausedText(p), size: 'xs', color: '#B54708', weight: 'bold', wrap: true, margin: k ? 'sm' : 'xl' })),
      { type: 'text', text: notes, size: 'xxs', color: C.muted, wrap: true, margin: 'xl' },
    ] },
  };
  const fb = button('เปิด Dashboard', dashUrl);
  if (fb) cover.footer = fb;
  const cards = sections.map((d) => {
    const shown = d.ranking ? d.ranking.slice(0, 6) : d.list.slice(0, 4);
    const total = d.ranking ? d.ranking.length : d.list.length;
    const card = {
      type: 'bubble', size: 'mega',
      header: { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', paddingAll: '14px', paddingBottom: '10px', spacing: 'xs', contents: [
        { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
          { type: 'text', text: d.name, weight: 'bold', size: 'md', color: C.ink, wrap: true, flex: 1, gravity: 'center' },
          chip(`${d.list.length} ${d.unit}`, C.sub, C.tile),
        ] },
        { type: 'text', text: [baht(d.value), d.oldest ? `เก่าสุด ${d.oldest} วัน` : '', d.asOf ? `ข้อมูล FMH ณ ${d.asOf}` : ''].filter(Boolean).join(' · '), size: 'xs', color: C.sub, wrap: true },
      ] },
      body: { type: 'box', layout: 'vertical', paddingAll: '14px', contents: [
        { type: 'separator', color: C.line, margin: 'none' }, { type: 'box', layout: 'vertical', height: '12px', contents: [{ type: 'filler' }] },
        ...shown.flatMap((r, k) => [...(k ? [{ type: 'separator', margin: 'lg', color: C.line }] : []), d.ranking ? rankRow(r, k) : itemRow(r, !k)]),
        ...(total > shown.length ? [{ type: 'text', text: `และอีก ${total - shown.length} ${d.ranking ? 'สาขา' : d.unit}ใน Dashboard`, size: 'xs', color: C.sub, margin: 'xl', align: 'center' }] : []),
      ] },
    };
    const b = button('ดูทั้งหมด', linkFor(dashUrl, d.key));
    if (b) card.footer = b;
    return card;
  });
  // Yesterday's numbers get their own card next to the cover, so the cover stays as short as the
  // topic cards (a carousel stretches every card to the tallest one).
  if (sections.length && numbers && numbers.length) {
    const tiles = numberTiles(numbers).slice(1); // drop the "เมื่อวาน" caption; the header says it
    cards.unshift({ type: 'bubble', size: 'mega',
      header: { type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', paddingAll: '14px', paddingBottom: '10px', spacing: 'xs', contents: [
        { type: 'text', text: 'ตัวเลขเมื่อวาน', weight: 'bold', size: 'md', color: C.ink },
        { type: 'text', text: 'เทียบเฉลี่ย 7 วันก่อนหน้า', size: 'xxs', color: C.sub },
      ] },
      body: { type: 'box', layout: 'vertical', paddingAll: '14px', contents: [{ type: 'separator', color: C.line, margin: 'none' }, { type: 'box', layout: 'vertical', height: '12px', contents: [{ type: 'filler' }] }, ...tiles] } });
  }
  const contents = cards.length ? { type: 'carousel', contents: [cover, ...cards].slice(0, 12) } : cover;
  // The notification preview shows altText: say what each card holds.
  const altLines = sections.map((d) => d.line).join(' | ');
  const alt = !send.length ? `สรุปเมื่อวาน ${(numbers || []).map((n) => `${n.label} ${n.value}`).join(' · ')}` : `${title || 'สิ่งที่ควรดูวันนี้'} ${send.length} เรื่อง — ${altLines}`;
  return [{ type: 'flex', altText: alt.slice(0, 400), contents }];
}

// Text answer to "สถานะ" in a group: every watcher, a count and the top few. A group set to some
// branches or watchers is told only about those, never the whole company.
async function statusFor(companyId, group = null, cur = null) {
  const alerts = require('./alerts');
  // A group with no card chosen is checked for nothing: saying "nothing unusual" would mislead.
  if (group && Array.isArray(group.watchers) && !group.watchers.length) {
    return group.numbers
      ? 'กลุ่มนี้รับเฉพาะ "ตัวเลขเมื่อวาน" ทุกเช้า ไม่ได้รับการ์ดเตือน จึงไม่มีเรื่องให้ตรวจ ถ้าต้องการการ์ดเตือน ให้ผู้ดูแลเลือกในแดชบอร์ด: ตั้งค่า › LINE'
      : 'กลุ่มนี้ยังไม่ได้เลือกการ์ด ระบบจึงยังไม่ได้ตรวจเรื่องใดให้กลุ่มนี้ ให้ผู้ดูแลเลือกการ์ดในแดชบอร์ด: ตั้งค่า › LINE';
  }
  // In a group: only the topics switched on for LINE ("ตั้งค่าทั้งบริษัท") and that this group receives.
  cur = cur || await current(companyId, { lineOnly: !!group });
  const items = group ? groups.visible(group, cur.items) : cur.items;
  const { notes, checked, today } = cur;
  const held = pausedFor(group, cur.paused).map(pausedText);
  if (!items.length) {
    return [`${dateLabel(today)}: ${held.length ? 'ไม่มีเรื่องผิดปกติในหัวข้อที่ตรวจได้' : 'ไม่มีเรื่องผิดปกติ'}`, ...held, `ตรวจแล้ว: ${checked.join(', ')}`, ...(group ? [] : notes)].join('\n');
  }
  const lines = [`${dateLabel(today)}: มี ${items.length} เรื่องที่ควรดู`];
  alerts.ORDER.forEach((key) => {
    const mine = items.filter((r) => r.watcher === key);
    if (!mine.length) return;
    lines.push('', `${alerts.WATCHERS[key].name} (${mine.length})`);
    if (alerts.WATCHERS[key].digest === 'branch' && new Set(mine.map((r) => r.branch || '-')).size > 1) {
      const rk = alerts.branchRanking(mine);
      rk.slice(0, 5).forEach((x, k) => lines.push(`${k + 1}. ${x.branch} — ${x.count ? `${x.count} ใบ · นานสุด ${x.oldest} วัน` : 'ไม่มีใบที่มีหลักฐานชัด'}${x.weak ? ` · อิงวันนัดส่งอีก ${x.weak} ใบ` : ''} · ${baht(x.value)}`));
      if (rk.length > 5) lines.push(`และอีก ${rk.length - 5} สาขาใน Dashboard`);
      return;
    }
    // Most urgent first, so the few lines that fit are the ones to act on.
    [...mine].sort((a, b) => b.rank - a.rank).slice(0, PER_WATCHER).forEach((r) => lines.push(`• ${r.subject || r.branch} — ${r.detail}`));
    if (mine.length > PER_WATCHER) lines.push(`และอีก ${mine.length - PER_WATCHER} ใน Dashboard`);
  });
  return [...lines, ...(held.length ? ['', ...held] : []), ...(!group && notes.length ? ['', ...notes] : [])].join('\n');
}

// "สถานะ" in a group: everything open that the group receives, as the same card as the morning
// summary (a reply, so it costs no quota). Falls back to the plain text when there is nothing to show.
async function statusMessages(companyId, group) {
  const cur = await current(companyId, { lineOnly: true });
  const items = groups.visible(group, cur.items);
  const text = await statusFor(companyId, group, cur);
  if (!items.length) return { messages: [{ type: 'text', text }], text };
  const [[co]] = await pool.query(`SELECT name FROM companies WHERE id = ?`, [companyId]);
  const base = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  const messages = digestMessages(items, { today: cur.today, open: items, dashUrl: base ? `${base}/?alerts=1` : '', company: co && co.name, paused: pausedFor(group, cur.paused), title: 'สถานะตอนนี้', byBranch: !(group.branches && group.branches.length) });
  return { messages, text };
}

// ---------- sending ----------
// What one group is sent: only what is new or worse for it (force: everything open that it receives).
async function sendToGroup(g, ctx) {
  const { companyId, items, today, force, base, company, numbers } = ctx;
  const held = pausedFor(g, ctx.paused);
  const bot = await bots.get(g.bot_id);
  if (!bot || !bots.usable(bot)) return { sent: false, reason: !bot || !bot.active ? `บอท "${g.bot_name}" ถูกปิดอยู่` : `บอท "${g.bot_name}" ยังไม่ได้ตั้งค่า (KSS ต้องใส่ LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN)` };
  const { token } = bots.keysOf(bot);
  // Dashboard 2.0: "สาขายังไม่กดรับของ" goes out as one long card of every branch (lib/lineGrnBoard.js),
  // once a day while any PO waits, instead of rows in the carousel.
  const wantsGrn = !g.watchers || g.watchers.includes('grn');
  const mine = groups.visible(g, items).filter((i) => !(wantsGrn && i.watcher === 'grn'));
  const map = await groups.sentMap(g.id);
  const send = force ? mine : mine.filter((i) => groups.isNewFor(map, i));
  const grnBoard = wantsGrn ? await GrnBoard.board(companyId, g).catch((err) => { console.error('GRN board failed:', err.message); return null; }) : null;
  const boardMark = { watcher: 'grnboard', finding_key: 'board', sig: today, first_seen: today };
  const boardDue = !!(grnBoard && grnBoard.open.length && (force || groups.isNewFor(map, boardMark)));
  // A held-back topic is said once a day even when nothing else is new (a daily topic gone quiet is the risk).
  const heldMark = held.map((p) => ({ watcher: p.key, finding_key: '__paused__', sig: today, first_seen: today }));
  const heldDue = heldMark.some((h) => groups.isNewFor(map, h));
  // The daily numbers are company-wide: never to a group limited to some branches. Once a day unless Admin asks now.
  const nums = g.numbers && !g.branches ? numbers : [];
  const numbersDue = nums.length > 0 && g.summary_day !== today;
  const numsOut = numbersDue || force ? nums : [];
  if (boardDue && !send.length && !numbersDue) {
    const seenB = await groupMembers(token, g.group_id);
    const membersB = seenB || g.members || bots.DEFAULT_MEMBERS();
    const roomB = await bots.room(bot, companyId, membersB);
    if (!roomB.ok) return { sent: false, reason: roomB.reason, blocked: true };
    await pushFlexOrText(bot, token, g.group_id, [GrnBoard.cardOf(grnBoard, company)], GrnBoard.plainOf(grnBoard));
    await groups.markSent(g.id, [boardMark], today);
    await pool.query(`UPDATE line_groups SET last_sent_at = NOW(), members = ? WHERE id = ?`, [seenB || g.members || null, g.id]);
    await bots.charge({ groupRowId: g.id, botId: bot.id, companyId, cost: membersB });
    return { sent: true, count: grnBoard.total, members: membersB, estimated: !seenB && !g.members };
  }
  if (!send.length && !force && !numbersDue && !heldDue) return { sent: false, reason: mine.length ? 'ไม่มีเรื่องใหม่ (เรื่องที่เปิดอยู่แจ้งไปแล้ว)' : 'ไม่มีเรื่องผิดปกติ' };
  // One push costs the group's size. LINE not saying falls back to the last size seen, then to a middling guess.
  const seen = await groupMembers(token, g.group_id);
  const members = seen || g.members || bots.DEFAULT_MEMBERS();
  const room = await bots.room(bot, companyId, members);
  if (!room.ok) return { sent: false, reason: room.reason, blocked: true };
  const dashUrl = base ? `${base}/?alerts=1` : '';
  if (send.length) {
    const plain = [`สิ่งที่ควรดูวันนี้ (${dateLabel(today)}) · ${send.length} เรื่อง`, ...send.slice(0, 12).map((r) => `• ${r.subject || r.branch} — ${tailOf(r)}`), send.length > 12 ? `และอีก ${send.length - 12} เรื่องใน Dashboard` : '', ...numsOut.map((n) => `${n.label}: ${n.value}${[n.sub, n.note].filter(Boolean).length ? ' (' + [n.sub, n.note].filter(Boolean).join(' · ') + ')' : ''}`), base ? `${base}/` : ''].filter(Boolean).join('\n');
    await pushFlexOrText(bot, token, g.group_id, [...digestMessages(send, { today, open: mine, dashUrl, company, numbers: numsOut, paused: held, byBranch: !(g.branches && g.branches.length) }), ...(boardDue ? [GrnBoard.cardOf(grnBoard, company)] : [])], [plain, ...(boardDue ? [GrnBoard.plainOf(grnBoard)] : []), ...held.map(pausedText)].join('\n'));
    if (boardDue) await groups.markSent(g.id, [boardMark], today);
    await groups.markSent(g.id, send, today);
    await require('./alerts').markSent(companyId, send); // the alert widget's "sent to LINE" tag
  } else if (nums.length) {
    const plain = [`สรุปเมื่อวาน (${dateLabel(today)})`, ...nums.map((n) => `${n.label}: ${n.value}${[n.sub, n.note].filter(Boolean).length ? ' (' + [n.sub, n.note].filter(Boolean).join(' · ') + ')' : ''}`)].join('\n');
    await pushFlexOrText(bot, token, g.group_id, digestMessages([], { today, open: mine, dashUrl, company, numbers: nums, paused: held, byBranch: !(g.branches && g.branches.length) }), [plain, ...held.map(pausedText)].join('\n'));
  } else {
    await push(bot, token, g.group_id, [{ type: 'text', text: [`${dateLabel(today)}: ${held.length ? 'ไม่มีเรื่องผิดปกติในหัวข้อที่ตรวจได้' : 'ไม่มีเรื่องผิดปกติจากตัวเตือนที่เปิดไว้'}`, ...held.map(pausedText)].join('\n') }]);
  }
  if (heldMark.length) await groups.markSent(g.id, heldMark, today);
  await pool.query(`UPDATE line_groups SET last_sent_at = NOW(), members = ?${numsOut.length || (!send.length && nums.length) ? ', summary_day = ?' : ''} WHERE id = ?`,
    numsOut.length || (!send.length && nums.length) ? [seen || g.members || null, today, g.id] : [seen || g.members || null, g.id]);
  await bots.charge({ groupRowId: g.id, botId: bot.id, companyId, cost: members });
  return { sent: true, count: send.length, members, estimated: !seen && !g.members };
}

// Sends the company's groups what is new for each. force: everything open that the group receives (Admin button).
async function sendAlert(companyId, { force = false, base = '', groupId = null } = {}) {
  // One group asked for by name (Admin's "send this group's summary now") is sent even if its
  // daily alerts are switched off: the person pressing the button chose it.
  const all = await groups.groupsOf(companyId);
  const gs = groupId ? all.filter((g) => g.id === Number(groupId)) : all.filter((g) => g.enabled);
  if (groupId && !gs.length) throw bad('ไม่พบกลุ่มนี้');
  if (!gs.length) throw bad('ยังไม่ได้ผูกกลุ่ม LINE — กด "เพิ่มกลุ่ม" ใน Admin → LINE แล้วพิมพ์รหัสที่ได้ในกลุ่มที่เชิญบอทเข้าไว้');
  if (await onSampleData(companyId)) throw bad('บริษัทนี้ยังใช้ข้อมูลตัวอย่าง จึงยังไม่ส่งสรุปเข้ากลุ่ม LINE — จะส่งได้เมื่อสลับเป็นข้อมูลจริง');
  const { items, today, paused } = await current(companyId, { lineOnly: true });
  const [[co]] = await pool.query(`SELECT name FROM companies WHERE id = ?`, [companyId]);
  const numbers = gs.some((g) => g.numbers && !g.branches) ? await dailyNumbers(companyId, today) : [];
  const results = [];
  for (const g of gs) {
    try { results.push({ group_id: g.id, label: g.label, ...(await sendToGroup(g, { companyId, items, today, force, base, company: co && co.name, numbers, paused })) }); }
    catch (err) {
      if (gs.length === 1) throw err;
      console.error(`LINE send failed (company ${companyId}, group ${g.id}):`, err.message);
      results.push({ group_id: g.id, label: g.label, sent: false, error: true, reason: err.message });
    }
  }
  const sentAny = results.some((x) => x.sent);
  const first = results.find((x) => !x.sent);
  return {
    sent: sentAny, count: results.reduce((t, x) => t + (x.count || 0), 0), flagged: results.reduce((t, x) => t + (x.count || 0), 0),
    reason: sentAny ? undefined : first && first.reason, groups: results, quota: await bots.quotaOf(companyId),
  };
}

// A plain test message to one group, or to every group of the company. Counted like any push.
async function sendTest(companyId, groupId = null) {
  let gs = (await groups.groupsOf(companyId));
  if (groupId) gs = gs.filter((g) => g.id === Number(groupId));
  if (!gs.length) throw bad('ยังไม่ได้ผูกกลุ่ม LINE — กด "เพิ่มกลุ่ม" ใน Admin → LINE แล้วพิมพ์รหัสที่ได้ในกลุ่ม');
  for (const g of gs) {
    const bot = await bots.get(g.bot_id);
    if (!bots.usable(bot)) throw bad(`บอท "${g.bot_name}" ยังไม่พร้อมส่ง (ยังไม่ได้ตั้งค่าหรือถูกปิด)`);
    const { token } = bots.keysOf(bot);
    const seen = await groupMembers(token, g.group_id);
    const members = seen || g.members || bots.DEFAULT_MEMBERS();
    const room = await bots.room(bot, companyId, members);
    if (!room.ok) throw bad(room.reason, 409);
    await push(bot, token, g.group_id, [{ type: 'text', text: `ทดสอบจาก KSS Dashboard: บอทเชื่อมกับกลุ่มนี้แล้ว${g.label ? ` (${g.label})` : ''}` }]);
    await bots.charge({ groupRowId: g.id, botId: bot.id, companyId, cost: members });
    if (seen) await pool.query(`UPDATE line_groups SET members = ? WHERE id = ?`, [seen, g.id]);
  }
}

// Sample cards: what the chosen cards look like in LINE, built only from made-up rows (never the company's
// data), and marked as a sample in the card itself. Sent when an admin presses "ส่งตัวอย่างเข้ากลุ่ม".
const PREVIEW_KEY_NUMBERS = '__numbers';
const previewLast = new Map(); // group row id -> last time, a pressed-twice guard
function sampleRowsOf(key) {
  const alerts = require('./alerts');
  const about = alerts.ABOUT[key];
  return ((about && about.sample) || []).map((x, n) => {
    const pct = String(x.meta || '').match(/(\d+)\s*%/);
    return { watcher: key, finding_key: `sample-${key}-${n}`, severity: x.severity, subject: x.head, branch: '', detail: key === 'price' ? String(x.meta || '').split(' · ')[0] : x.meta, impact: x.baht, age_days: null, change_pct: pct ? pct[1] : null };
  });
}
function sampleBoard(today) {
  const pos = (n) => Array.from({ length: n }, (_, i) => `PO-SAMPLE-${i + 1}`);
  return { open: [{ branch: 'สาขา อโศก', pos: pos(4) }, { branch: 'สาขา บางนา', pos: pos(2) }, { branch: 'สาขา ทองหล่อ', pos: pos(1) }], done: ['สาขา สยาม', 'สาขา รังสิต'], branches: 5, total: 7, through: today };
}
const SAMPLE_NUMBERS = [
  { label: 'ยอดซื้อเมื่อวาน', value: '฿48,200', sub: '+6% จากเฉลี่ย 7 วัน', tone: 'good' },
  { label: 'ยอดขายเมื่อวาน', value: '฿132,500', sub: '−3% จากเฉลี่ย 7 วัน', tone: 'bad' },
  { label: 'ใบสั่งซื้อเมื่อวาน', value: '21 ใบ', sub: 'เท่าเฉลี่ย 7 วัน' },
  { label: 'ต้นทุนวัตถุดิบ', value: '36.4%', sub: 'ของยอดขาย' },
];
async function sendPreview(companyId, groupId, keys) {
  const alerts = require('./alerts');
  const want = [...new Set(Array.isArray(keys) ? keys.map(String) : [])];
  if (!want.length) throw bad('เลือกการ์ดอย่างน้อยหนึ่งใบก่อนส่งตัวอย่าง');
  if (want.some((k) => k !== PREVIEW_KEY_NUMBERS && !alerts.ORDER.includes(k))) throw bad('มีการ์ดที่ไม่รู้จัก');
  const g = (await groups.groupsOf(companyId)).find((x) => x.id === Number(groupId));
  if (!g) throw bad('ไม่พบกลุ่มนี้');
  if (Date.now() - (previewLast.get(g.id) || 0) < 20000) throw bad('เพิ่งส่งตัวอย่างไป รอสักครู่แล้วลองใหม่', 429);
  const bot = await bots.get(g.bot_id);
  if (!bots.usable(bot)) throw bad(`บอท "${g.bot_name}" ยังไม่พร้อมส่ง (ยังไม่ได้ตั้งค่าหรือถูกปิด)`);
  const { token } = bots.keysOf(bot);
  const today = alerts.bkkToday();
  const MARK = 'ตัวอย่าง · ข้อมูลสมมติ ไม่ใช่ข้อมูลจริง';
  const messages = [];
  const rows = alerts.ORDER.filter((k) => want.includes(k) && k !== 'grn').flatMap(sampleRowsOf);
  const numbers = want.includes(PREVIEW_KEY_NUMBERS) ? SAMPLE_NUMBERS : [];
  if (rows.length || numbers.length) messages.push(...digestMessages(rows, { today, open: rows, company: MARK, numbers, title: 'ตัวอย่างการ์ด', byBranch: false }));
  if (want.includes('grn')) {
    const card = GrnBoard.cardOf(sampleBoard(today), MARK);
    const bubble = card.contents; // a sample answers no "ดูรายละเอียด" tap: the real reply would show real POs
    if (bubble) delete bubble.footer;
    messages.push(card);
  }
  const seen = await groupMembers(token, g.group_id);
  const members = seen || g.members || bots.DEFAULT_MEMBERS();
  const room = await bots.room(bot, companyId, members);
  if (!room.ok) throw bad(room.reason, 409);
  previewLast.set(g.id, Date.now());
  try { await pushFlexOrText(bot, token, g.group_id, messages, `${MARK}: ${want.length} การ์ด`); }
  catch (err) { previewLast.delete(g.id); throw err; }
  await bots.charge({ groupRowId: g.id, botId: bot.id, companyId, cost: members });
  if (seen) await pool.query(`UPDATE line_groups SET members = ? WHERE id = ?`, [seen, g.id]);
  return { ok: true, cards: want.length };
}

// ---------- incoming webhook ----------
// A group ties itself to a company by typing the code alone (or "ผูก <รหัส>"); one that has not gets no data and no chatter.
const BIND_RE = /^(?:ผูก|bind)\s+([A-Za-z0-9]{6,12})$/i;
// The code alone also works (no "ผูก"): exactly the 8 characters a code is made of. Only acted on when an open
// code of this bot matches, so a normal chat word is ignored without a reply or a wrong-guess count.
const BARE_CODE_RE = /^([A-HJ-NP-Za-hj-np-z2-9]{8})$/;
const STATUS_RE = /^(สถานะ|ตรวจสาขา|status)$/i;
const textOf = (ev) => (ev.type === 'message' && ev.message && ev.message.type === 'text' ? String(ev.message.text || '').trim() : '');

async function bindGroup(bot, token, ev, groupId, code) {
  const res = await groups.tryBind(bot, groupId, code);
  if (res.status === 'locked') {
    await bots.note(bot.id, 'กลุ่มหนึ่งลองรหัสผิดหลายครั้ง — เมินชั่วคราว');
    // Said once, so the group knows the bot is not broken; after that it stays quiet until the hour is up.
    if (res.first) {
      const t = res.until ? new Date(res.until.getTime() + 7 * 3600000).toISOString().slice(11, 16) : '';
      await reply(token, ev.replyToken, [{ type: 'text', text: `พิมพ์รหัสผิดหลายครั้ง ลองใหม่ได้${t ? `หลัง ${t} น.` : 'ในอีก 1 ชั่วโมง'} — ขอรหัสใหม่ได้ในหน้า Admin → LINE แล้วคัดลอกไปวางจะไม่ผิด` }]);
    }
    return;
  }
  if (res.status !== 'bound') {
    await reply(token, ev.replyToken, [{ type: 'text', text: res.status === 'taken' ? 'กลุ่มนี้ผูกกับบริษัทแล้ว' : 'รหัสไม่ถูกต้องหรือหมดอายุแล้ว ขอรหัสใหม่ได้ในหน้า Admin → LINE' }]);
    return;
  }
  const [[co]] = await pool.query(`SELECT name FROM companies WHERE id = ?`, [res.company_id]);
  const [n, name] = await Promise.all([groupMembers(token, groupId), groupName(token, groupId)]);
  const label = res.label || name || `กลุ่ม ${groupId.slice(-4)}`;
  await pool.query(`UPDATE line_groups SET label = ?, members = ? WHERE id = ?`, [label, n || null, res.group_row_id]);
  await reply(token, ev.replyToken, [{ type: 'text', text: `เชื่อมกลุ่มนี้กับ ${co ? co.name : 'บริษัท'} แล้ว จากนี้จะแจ้งเรื่องที่ควรตรวจสอบที่นี่ พิมพ์ "สถานะ" เพื่อดูสรุปได้ทุกเมื่อ` }]);
  await groups.setGroupNote(res.group_row_id, 'ผูกกลุ่มสำเร็จด้วยรหัส');
  await bots.note(bot.id, `ผูกกลุ่ม "${label}" กับ ${co ? co.name : 'บริษัท'} สำเร็จ`);
}

async function handleEvent(bot, token, ev) {
  const src = ev.source || {};
  if (src.type !== 'group' || !src.groupId) {
    // The bot only works in groups. Someone typing the code in a 1:1 chat or a multi-person chat
    // (not a group) is told where to type it, once per message (a reply costs nothing).
    if (BIND_RE.test(textOf(ev)) && ev.replyToken) await reply(token, ev.replyToken, [{ type: 'text', text: 'รหัสนี้ต้องพิมพ์ในกลุ่ม LINE ที่จะรับแจ้งเตือน (กลุ่มปกติ ไม่ใช่แชทส่วนตัว หรือ OpenChat) — เชิญบอทเข้ากลุ่มก่อน แล้วพิมพ์รหัสในกลุ่มนั้น' }]);
    return;
  }
  const g = await groups.findBound(bot.id, src.groupId);
  if (ev.type === 'leave') {
    if (g) { await groups.removeGroup(g.company_id, g.id); await bots.note(bot.id, `บอทถูกเอาออกจากกลุ่ม "${g.label}" — ยกเลิกการผูกแล้ว`); }
    return;
  }
  if (!g) {
    if (ev.type === 'join' && ev.replyToken) {
      await reply(token, ev.replyToken, [{ type: 'text', text: 'สวัสดีครับ นี่คือบอท KSS Dashboard พิมพ์รหัสเพิ่มกลุ่ม (รหัสอยู่ในหน้า Admin → LINE → เพิ่มกลุ่ม) เพื่อเชื่อมกลุ่มนี้กับบริษัทของคุณ' }]);
      return;
    }
    const m = BIND_RE.exec(textOf(ev));
    if (m && ev.replyToken) { await bindGroup(bot, token, ev, src.groupId, m[1]); return; }
    const bare = BARE_CODE_RE.exec(textOf(ev));
    if (bare && ev.replyToken && (await groups.codeIsOpen(bot, bare[1]))) await bindGroup(bot, token, ev, src.groupId, bare[1]);
    return;
  }
  if (ev.type === 'postback' && ev.postback && ev.postback.data === GrnBoard.POSTBACK && ev.replyToken && g.enabled) {
    let text;
    try { text = GrnBoard.detailText(await GrnBoard.board(g.company_id, g)); } catch (err) { console.error('GRN detail failed:', err.message); text = 'ดึงรายละเอียดไม่สำเร็จ ลองใหม่อีกครั้งภายหลัง'; }
    await reply(token, ev.replyToken, [{ type: 'text', text }]);
    await groups.setGroupNote(g.id, 'ตอบ "ดูรายละเอียด" ของการ์ด PO ค้างรับแล้ว');
    return;
  }
  if (!g.enabled || !textOf(ev) || !STATUS_RE.test(textOf(ev)) || !ev.replyToken) return;
  let out;
  try { out = await statusMessages(g.company_id, g); } catch (err) { console.error('LINE status failed:', err.message); out = { messages: null, text: 'ดึงข้อมูลไม่สำเร็จ ลองใหม่อีกครั้งภายหลัง' }; }
  if (out.messages) {
    // A refused card (400) leaves the reply token unused, so the plain text can still go out.
    try { await reply(token, ev.replyToken, out.messages); } catch (err) {
      if (!/ 400/.test(err.message)) throw err;
      console.error('LINE status card refused, replying with text:', err.message);
      await reply(token, ev.replyToken, [{ type: 'text', text: out.text.slice(0, 4900) }]);
    }
  } else await reply(token, ev.replyToken, [{ type: 'text', text: out.text }]);
  await groups.setGroupNote(g.id, 'ตอบ "สถานะ" ในกลุ่มแล้ว');
}

async function processEvents(bot, body) {
  const { token } = bots.keysOf(bot);
  const events = (body && body.events) || [];
  if (!events.length) { await bots.note(bot.id, 'Verify ผ่าน (LINE เรียก webhook ได้และลายเซ็นถูกต้อง)'); return; }
  for (const ev of events) {
    try { await handleEvent(bot, token, ev); } catch (err) {
      console.error(`LINE webhook event failed (bot ${bot.id}):`, err.message);
      await bots.note(bot.id, `ตอบ LINE ไม่สำเร็จ: ${err.message}`);
    }
  }
}

// A special bot: its own webhook address (the key in the URL), signed with its own secret.
async function handleWebhook(webhookKey, rawBody, signature, body) {
  const bot = await bots.bySpecialKey(webhookKey);
  if (!bot) { console.warn('LINE webhook: unknown key'); return 404; }
  const { secret } = bots.keysOf(bot);
  if (!secret) { await bots.note(bot.id, 'LINE เรียกมาแล้ว แต่ยังไม่ได้บันทึก Channel secret'); return 404; }
  if (!verifySignature(rawBody, signature, secret)) { await bots.note(bot.id, rawBody ? 'ลายเซ็นไม่ตรง — Channel secret ที่บันทึกไม่ตรงกับของ LINE channel นี้' : 'ไม่ได้รับ body ของคำขอ'); return 401; }
  if (!bot.active) return 200; // switched off: heard, not acted on
  await processEvents(bot, body);
  return 200;
}

// Daily: every enabled company with at least one group gets what is new for each group.
async function runDaily(base = '') {
  // A company still exploring on sample data gets no routine digest: sample numbers in a real LINE
  // group read as real. KSS's own demo companies (status 'demo') keep theirs.
  const [rows] = await pool.query(
    `SELECT l.company_id FROM company_line l JOIN companies c ON c.id = l.company_id
     WHERE l.enabled = 1 AND EXISTS (SELECT 1 FROM line_groups g WHERE g.company_id = l.company_id AND g.enabled = 1)
       AND (c.data_source <> 'demo' OR c.status = 'demo')`
  );
  for (const { company_id } of rows) {
    try { await sendAlert(company_id, { base }); } catch (err) { console.error(`LINE alert failed (company ${company_id}):`, err.message); }
  }
  bots.overview().catch((e) => console.error('LINE quota overview failed:', e.message)); // logs bots and companies near their ceiling
}

module.exports = {
  bots, groups, ensure, get, publicView, save, verifySignature, statusFor, current, digestMessages, dailyNumbers,
  sendAlert, sendTest, sendPreview, handleWebhook, runDaily,
};
