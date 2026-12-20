/* Dashboard 2.0 KSS admin, round 2 (Sukit 2026-12-20: 2.0 replaces the current app).
   The current Admin Console's pages, carried over as they are, with small shims for the
   helpers they used from app.js / admin.js / ops.js / selfserve.js:
   งานวันนี้ (ops home), เรื่องที่ลูกค้าแจ้ง, ลูกค้าสมัครเอง, ข่าวสาร, ตรวจ FMH, LINE ทุกบริษัท,
   and a company's ชำระเงิน / เรื่องที่แจ้ง tabs. GENERATED from those files: change there first
   only while the old app still runs. public/v2-admin.js calls window.V2Legacy. */
(function () {
  'use strict';
  let go = (u) => { location.href = u; };
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The old api(): body is already a JSON string; errors carry the server's message.
  async function api(url, opts = {}) {
    const res = await fetch(url, { credentials: 'same-origin', ...opts, headers: { ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `ทำรายการไม่สำเร็จ (${res.status})`);
    return data;
  }
  const adminState = { meta: null, templates: [], selected: null, companies: null, focus: null };
  // Old in-console navigation, now addresses in /v2/admin.
  const TAB = { overview: 'overview', data: 'pos', line: 'line', billing: 'billing', support: 'support', users: 'users', dashboards: 'dashboards', files: 'files', fmh: 'files' };
  const VIEW = { home: '', support: 'support', 'self-serve': 'self-serve', news: 'news', fmh: 'fmh', line: 'line', staff: 'staff' };
  function openCompanyTab(id, tab) { go(`/v2/admin/companies/${id}/${TAB[tab] || 'overview'}`); }
  function renderAdminMain() {
    const s = adminState.selected || {};
    if (s.type === 'company') return openCompanyTab(s.id, s.tab);
    go(`/v2/admin/${VIEW[s.type] != null ? VIEW[s.type] : ''}`.replace(/\/$/, ''));
  }
  const renderAdminCompanyList = async () => {};
  const refreshOpsBadges = async () => { try { return await api('/api/admin/ops/attention'); } catch (e) { return null; } };
  const refreshSignupBadge = async () => {};
  const loadNotifications = () => {};
const DB_TIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;
// Returns a valid Date, or null for empty/unreadable values — callers must check.
function dbTime(v) {
  if (v === null || v === undefined || v === '') return null;
  let d;
  if (v instanceof Date || typeof v === 'number') d = new Date(v);
  else {
    const s = String(v).trim();
    const m = DB_TIME_RE.exec(s);
    d = new Date(m ? `${m[1]}T${m[2]}Z` : s.replace(' ', 'T'));
  }
  return Number.isNaN(d.getTime()) ? null : d;
}
function fmtDateTime(iso) {
  const d = dbTime(iso);
  if (!d) return null;
  return d.toLocaleString(I18N.locale(), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Bangkok',
  });
}


const OPS_KIND = {
  bug: 'แจ้งปัญหา',
  request: 'ขอเพิ่มความสามารถ',
  data: 'ตัวเลข/ข้อมูลไม่ตรง',
  connect: 'เชื่อมต่อข้อมูล',
  howto: 'ถามวิธีใช้',
  billing: 'แพ็กเกจ/ชำระเงิน',
  wish: 'อยากเห็นข้อมูลเพิ่ม',
  feedback: 'ความเห็น/ข้อเสนอแนะ',
  other: 'เรื่องอื่น',
};
// The form lists what people want first, problems after.
const OPS_KIND_ORDER = ['wish', 'data', 'connect', 'howto', 'billing', 'feedback', 'other'];
const OPS_KIND_HINT = {
  wish: ['อยากเห็นข้อมูลอะไร', 'เช่น อยากเห็นยอดขายแยกตามชั่วโมง หรือต้นทุนต่อจานของแต่ละสาขา'],
  feedback: ['อยากบอกอะไรเรา', 'เช่น ตรงไหนใช้ยาก ตรงไหนชอบ หรืออยากให้ทำอะไรเพิ่ม'],
};
const OPS_STATUS = { open: 'รอทีมงาน', doing: 'กำลังดูแล', done: 'เรียบร้อย' };
const OPS_STATE = { bad: 'ต้องแก้', warn: 'ควรดู', ok: 'ปกติ', off: 'ยังไม่ได้ตั้ง' };
// What a check's "go" means to each audience.
const OPS_TAB_KSS = { data: 'data', alerts: 'line', plan: 'billing', support: 'overview' };

const opsChip = (state) => `<span class="ops-chip ops-${state}">${esc(OPS_STATE[state] || state)}</span>`;
const opsAgo = (iso) => {
  if (!iso) return '';
  const t = dbTime(iso);
  if (!t) return '';
  const m = Math.round((Date.now() - t.getTime()) / 60000);
  if (m < 1) return 'เมื่อสักครู่';
  if (m < 60) return `${m} นาทีที่แล้ว`;
  if (m < 1440) return `${Math.round(m / 60)} ชั่วโมงที่แล้ว`;
  return `${Math.round(m / 1440)} วันที่แล้ว`;
};


const SS_PLAN_LABEL = { 1: 'รายเดือน', 12: 'รายปี' };
const ssBaht = (n) => '฿' + Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const ssDay = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString(I18N.locale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '–');


const CAT_ORDER = [
  ['Alerts', 'ตัวเตือน: สิ่งที่ต้องดูวันนี้ (ส่งเข้า LINE ได้)'],
  ['Cost Control', 'ต้นทุนและกำไรขั้นต้น'],
  ['POS COGS', 'ต้นทุนจากยอดขาย POS (อัปโหลดไฟล์ เช่น Foodstory)'],
  ['Branch Audit', 'ตรวจสาขา: ซื้อจากครัวกลางสมส่วนกับยอดขายไหม'],
  ['Cross-report', 'เทียบข้ามรายงาน (ซื้อ × ขาย × สูตร)'],
  ['Menu Costing', 'เมนูและสูตรอาหาร'],
  ['Actual vs Theoretical', 'ใช้จริงเทียบตามสูตร'],
  ['Purchasing', 'จัดซื้อ'],
  ['Price Change', 'ราคาที่ขยับ'],
  ['Supplier Quality', 'คุณภาพซัพพลายเออร์'],
  ['Line Checks', 'ตรวจเอกสารรายบรรทัด (PO / GRN / Invoice)'],
  ['Stock', 'สต็อกและของเสีย'],
  ['Branch', 'สาขาและครัวกลาง'],
  ['Sales', 'ยอดขายครัวกลาง'],
];
const catLabel = (c) => (CAT_ORDER.find(([k]) => k === c) || [c, c])[1];
const catRank = (c) => {
  const i = CAT_ORDER.findIndex(([k]) => k === c);
  return i < 0 ? 99 : i;
};

const LINE_LEVEL_TEXT = { warn: 'ใกล้เต็ม', high: 'ใกล้เต็มมาก', full: 'เต็มแล้ว' };
const LINE_SEVS = ['วิกฤต', 'สูง', 'กลาง'];
const nTh = (n) => Number(n || 0).toLocaleString('th-TH');

// Where the OA's numbers come from: LINE's own count (every sender of the OA) or, if LINE would not say, ours.
function lineSourceNote(b) {
  if (b.source === 'line') {
    const other = Math.max(0, Number(b.line_used) - Number(b.dashboard_used));
    return ` <span class="muted">· ตัวเลขจาก LINE${other ? ` (ส่งจากที่อื่นนอก Dashboard ${nTh(other)})` : ''}</span>`;
  }
  return ' <span class="muted">· ยังถาม LINE ไม่ได้ ใช้ตัวเลขที่ Dashboard นับเอง</span>';
}

const STATUS_LABEL = { active: 'ใช้งาน', trial: 'ทดลองใช้', suspended: 'ระงับ', demo: 'Demo' };
const TIER_LABEL = { starter: 'Starter', growth: 'Growth', enterprise: 'Enterprise' };
function renderHealthChecks(container, checks, opts = {}) {
  container.innerHTML = `<ul class="ops-checks">${checks
    .map((c, i) => `<li class="ops-check ops-${c.state}">
      <span class="ops-dot" aria-hidden="true"></span>
      <div class="ops-check-body">
        <div class="ops-check-head"><b>${esc(c.label)}</b>${opsChip(c.state)}</div>
        <p class="ops-detail">${esc(c.detail)}${c.since ? ` <span class="muted">· ${esc(opsAgo(c.since))}</span>` : ''}</p>
        ${c.fix && c.state !== 'ok' ? `<p class="ops-fix">${esc(c.fix)}</p>` : ''}
        ${opts.showRaw && c.raw ? `<p class="ops-raw"><code>${esc(c.raw)}</code></p>` : ''}
      </div>
      ${c.go && c.state !== 'ok' && opts.onGo ? `<button type="button" class="btn small ghost" data-i="${i}">${esc(c.go === 'support' && opts.supportLabel ? opts.supportLabel : opts.fixLabel || 'ไปแก้')}</button>` : ''}
    </li>`)
    .join('')}</ul>`;
  container.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => opts.onGo(checks[Number(b.dataset.i)])));
}

// ---------- KSS: badges in the sidebar ----------

async function renderAdminHome(main, shown = 25, filter = null) {
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  const d = await refreshOpsBadges();
  if (!d) {
    main.innerHTML = '<div class="error-msg">โหลดไม่สำเร็จ ลองรีเฟรชหน้านี้</div>';
    return;
  }
  const t = d.totals;
  if (!filter) filter = d.queue.some((q) => q.level === 'bad') ? 'bad' : 'all';
  const full = d.queue;
  d.queue = filter === 'all' ? full : full.filter((q) => q.level === filter);
  const nBad = full.filter((q) => q.level === 'bad').length, nWarn = full.filter((q) => q.level === 'warn').length;
  const today = new Date().toLocaleDateString(I18N.locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  const inbox = [
    ['self-serve', 'คำขอสมัครที่รออนุมัติ', d.inbox.signups, ''],
    ['support', 'เรื่องที่ลูกค้าแจ้ง', d.inbox.support, d.inbox.support_new ? `ใหม่ ${d.inbox.support_new}` : ''],
  ];
  main.innerHTML = `
    <div class="admin-head"><div><h1 class="admin-h1">งานวันนี้</h1><p class="muted">${esc(today)}</p></div></div>
    <section class="ops-inbox" aria-label="กล่องงาน">
      ${inbox.map(([v, label, n, extra]) => `<button type="button" class="ops-inbox-item${n ? ' has' : ''}" data-view="${v}"><span class="ops-inbox-n">${n}</span><span>${esc(label)}${extra ? ` <b class="ops-new">${esc(extra)}</b>` : ''}</span></button>`).join('')}
    </section>
    <section class="admin-card">
      <h2>บริษัทที่ต้องดูแล</h2>
      <div class="settings-tabs" role="group" aria-label="กรองตามความเร่งด่วน">
        ${[['bad', `ต้องแก้ (${nBad})`], ['warn', `ควรดู (${nWarn})`], ['all', `ทั้งหมด (${full.length})`]].map(([k, l]) => `<button type="button" class="settings-tab${filter === k ? ' on' : ''}" data-f="${k}" aria-pressed="${filter === k}">${l}</button>`).join('')}
      </div>
      <p class="ops-sum muted">บริษัทปกติ ${t.ok} · เรียงตามความเร่งด่วน: เชื่อมข้อมูลไม่ได้ ก่อนหมดอายุ ก่อน LINE ก่อน POS</p>
      ${d.queue.length
        ? `<ul class="ops-queue">${d.queue.slice(0, shown).map((q, i) => `<li class="ops-q ops-${q.level}">
            <div class="ops-q-head">
              <button type="button" class="ops-q-name" data-i="${i}">${esc(q.name)}</button>
              <span class="company-code">${esc(q.code || '')}</span>
              ${q.open_support ? `<button type="button" class="ops-q-sup" data-sup="${q.company_id}">แจ้งไว้ ${q.open_support} เรื่อง</button>` : ''}
            </div>
            <ul class="ops-q-issues">${q.issues.map((c) => `<li>${opsChip(c.state)} <b>${esc(c.label)}</b> — ${esc(c.detail)}<button type="button" class="link-btn ops-q-go" data-i="${i}" data-k="${esc(c.key)}">เปิดดู</button></li>`).join('')}</ul>
          </li>`).join('')}</ul>${d.queue.length > shown ? `<button type="button" class="btn small ghost ops-more">แสดงเพิ่ม (เหลือ ${d.queue.length - shown} บริษัท)</button>` : ''}`
        : '<p class="ops-empty">ไม่มีบริษัทที่ต้องดูแลตอนนี้ ทุกบริษัทเชื่อมข้อมูลปกติ และไม่มีเรื่องค้าง</p>'}
    </section>`;
  main.querySelectorAll('.ops-inbox-item').forEach((b) => b.addEventListener('click', () => { adminState.selected = { type: b.dataset.view }; renderAdminMain(); }));
  const open = (i, key) => openCompanyTab(d.queue[i].company_id, key ? ({ fmh: 'files', pos: 'data', line: 'line', plan: 'billing' }[key] || 'overview') : 'overview');
  main.querySelectorAll('.ops-q-name').forEach((b) => b.addEventListener('click', () => open(Number(b.dataset.i))));
  main.querySelectorAll('.ops-q-go').forEach((b) => b.addEventListener('click', () => open(Number(b.dataset.i), b.dataset.k)));
  main.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => renderAdminHome(main, 25, b.dataset.f)));
  const more = main.querySelector('.ops-more');
  if (more) more.addEventListener('click', () => renderAdminHome(main, shown + 25, filter));
  main.querySelectorAll('.ops-q-sup').forEach((b) => b.addEventListener('click', () => openCompanyTab(Number(b.dataset.sup), 'support')));
}


function opsContextChips(ctx) {
  const labels = { page: 'หน้า', branch: 'สาขา', doc_ref: 'เลขเอกสาร', supplier: 'ซัพพลายเออร์', dashboard_name: 'Dashboard', widget_title: 'Widget', date_range: 'ช่วงวันที่', filters: 'ตัวกรอง', error: 'ข้อความที่เห็น', asked_ai: 'ถามแชทว่า', suggested: 'ระบบเสนอ widget' };
  return Object.keys(labels).filter((k) => ctx && ctx[k]).map((k) => `<span class="ops-ctx"><i>${labels[k]}</i> ${esc(ctx[k])}</span>`).join('');
}

function renderSupportList(container, list, { withCompany, onChange }) {
  if (!list.length) {
    container.innerHTML = '<p class="ops-empty">ไม่มีเรื่องค้าง</p>';
    return;
  }
  container.innerHTML = `<ul class="ops-sup">${list.map((r) => `<li class="ops-sup-item ops-s-${r.status}" data-id="${r.id}">
    <div class="ops-sup-head">
      ${r.urgent && r.status !== 'done' ? '<span class="ops-status ops-st-open">กระทบงานวันนี้</span>' : ''}
      <label class="sr-only" for="sk-${r.id}">ประเภทเรื่อง</label>
      <select id="sk-${r.id}" class="ops-kind-sel">${Object.entries(OPS_KIND).map(([k, l]) => `<option value="${k}"${k === r.kind ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
      ${withCompany ? `<button type="button" class="ops-q-name" data-co="${r.company_id}">${esc(r.company)}</button>` : ''}
      <span class="muted">${esc(r.who || r.who_email || '')} · ${esc(opsAgo(r.created_at))}</span>
      <span class="ops-status ops-st-${r.status}">${esc(OPS_STATUS[r.status])}</span>
    </div>
    <p class="ops-msg">${esc(r.message)}</p>
    ${r.followup ? `<p class="ops-msg"><strong>ลูกค้าแจ้งว่ายังไม่หาย${r.reopened > 1 ? ` (ครั้งที่ ${r.reopened})` : ''}:</strong> ${esc(r.followup)}</p>` : ''}
    ${r.has_image ? `<p><a href="/api/admin/ops/support/${r.id}/image" target="_blank" rel="noopener">ดูรูปหน้าจอที่แนบ</a></p>` : ''}
    ${r.status === 'done' && r.confirmed_at ? '<p class="muted">ลูกค้ายืนยันแล้วว่าใช้ได้</p>' : ''}
    ${opsContextChips(r.context) ? `<div class="ops-ctxs">${opsContextChips(r.context)}</div>` : ''}
    <div class="ops-sup-act">
      <label class="sr-only" for="sn-${r.id}">บันทึกถึงลูกค้า</label>
      <input id="sn-${r.id}" class="ops-note" maxlength="500" placeholder="ข้อความถึงลูกค้า (ลูกค้าเห็นในหน้าสถานะระบบ)" value="${esc(r.note || '')}">
      ${r.status === 'open' ? '<button type="button" class="btn small" data-st="doing">รับเรื่อง</button>' : ''}
      ${r.status !== 'done' ? '<button type="button" class="btn small primary" data-st="done">เสร็จแล้ว</button>' : '<button type="button" class="btn small ghost" data-st="open">เปิดใหม่</button>'}
    </div>
  </li>`).join('')}</ul>`;
  container.querySelectorAll('[data-co]').forEach((b) => b.addEventListener('click', () => openCompanyTab(Number(b.dataset.co), 'support')));
  container.querySelectorAll('[data-st]').forEach((b) =>
    b.addEventListener('click', async () => {
      const item = b.closest('.ops-sup-item');
      b.disabled = true;
      try {
        await api(`/api/admin/ops/support/${item.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ status: b.dataset.st, note: item.querySelector('.ops-note').value, kind: item.querySelector('.ops-kind-sel').value }) });
        refreshOpsBadges();
        onChange();
      } catch (err) {
        b.disabled = false;
        item.insertAdjacentHTML('beforeend', `<div class="error-msg" role="alert">${esc(err.message)}</div>`);
      }
    })
  );
}

async function renderSupportInbox(main, view = {}) {
  const status = view.status || '';
  const kind = view.kind || '';
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let r;
  try {
    const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(kind ? { kind } : {}) }).toString();
    r = await api(`/api/admin/ops/support${qs ? `?${qs}` : ''}`);
  } catch (err) {
    main.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  main.innerHTML = `
    <h1 class="admin-h1">เรื่องที่ลูกค้าแจ้ง</h1>
    <p class="muted">ลูกค้ากด แจ้งทีมงาน จากหน้าที่เจอปัญหา ระบบแนบหน้า Dashboard และ widget มาให้ ข้อความที่คุณพิมพ์ในช่องบันทึกลูกค้าจะเห็นเอง</p>
    <div class="settings-tabs" role="tablist">
      ${[['', 'ที่ยังไม่เสร็จ'], ['done', 'เสร็จแล้ว']].map(([k, l]) => `<button type="button" role="tab" class="settings-tab${status === k ? ' on' : ''}" data-st="${k}" aria-selected="${status === k}">${l}</button>`).join('')}
    </div>
    <div class="range-control sup-kinds" role="group" aria-label="ประเภทเรื่อง">
      ${[['', 'ทุกเรื่อง'], ['problems', 'ปัญหา'], ['questions', 'ถามวิธีใช้'], ['ideas', 'ขอเพิ่มความสามารถและความเห็น']].map(([k, l]) => `<button type="button" class="range-chip${kind === k ? ' active' : ''}" data-kind="${k}" aria-pressed="${kind === k}">${l}</button>`).join('')}
    </div>
    ${kind === 'ideas' ? '<p class="muted">สิ่งที่ลูกค้าอยากเห็น ระบบแนบคำถามที่ถามแชทและ widget ที่ระบบเสนอไว้ให้ ถ้าเสนอแล้วลูกค้ายังส่งมา แปลว่า widget ที่มีอยู่ยังไม่ตอบโจทย์ ตอบในช่องข้อความถึงลูกค้าว่าทำได้ไหมและเมื่อไหร่</p>' : ''}
    <div class="sup-list"></div>`;
  main.querySelectorAll('.settings-tab').forEach((b) => b.addEventListener('click', () => renderSupportInbox(main, { status: b.dataset.st, kind })));
  main.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => renderSupportInbox(main, { status, kind: b.dataset.kind })));
  renderSupportList(main.querySelector('.sup-list'), r.list, { withCompany: true, onChange: () => renderSupportInbox(main, { status, kind }) });
}

async function renderCompanySupport(container, companyId) {
  container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  const open = await api(`/api/admin/ops/support?company_id=${companyId}`);
  const done = await api(`/api/admin/ops/support?company_id=${companyId}&status=done`);
  container.innerHTML = `
    <section class="admin-card"><h2>ที่ยังไม่เสร็จ</h2><div class="sup-open"></div></section>
    <section class="admin-card"><h2>เสร็จแล้ว</h2><div class="sup-done"></div></section>`;
  const again = () => renderCompanySupport(container, companyId);
  renderSupportList(container.querySelector('.sup-open'), open.list, { withCompany: false, onChange: again });
  renderSupportList(container.querySelector('.sup-done'), done.list, { withCompany: false, onChange: again });
}

// ---------- Customer: สถานะระบบ ----------

async function renderSelfServeAdmin(main, view = { status: 'pending' }, flash = '') {
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let d;
  try { d = await api(`/api/admin/self-serve?status=${encodeURIComponent(view.status)}`); } catch (err) { main.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`; return; }
  const price = (m) => { const p = d.prices.find((x) => x.period_months === m); return p && p.amount_baht ? p.amount_baht : ''; };
  const tabs = [['pending', `รออนุมัติ (${d.pending_count})`], ['approved', 'อนุมัติแล้ว'], ['rejected', 'ไม่อนุมัติ'], ['all', 'ทั้งหมด']];
  const FMH = { yes: 'ใช้ FMH อยู่', no: 'ยังไม่ใช้ FMH', unsure: 'ไม่แน่ใจเรื่อง FMH' };
  main.innerHTML = `
    <h1 class="admin-h1">สมัครเอง / ทดลองใช้</h1>
    <p class="muted">ลูกค้าสมัครจากหน้าเข้าสู่ระบบ → ทีม KSS อนุมัติ → บริษัททดลองใช้ ${d.trial_days} วันบนข้อมูลตัวอย่าง (ใส่ FMH key เองได้) → ชำระรายเดือน/รายปีในแอป → ถ้าไม่ชำระ ล็อกเหลือหน้าชำระเงิน เก็บข้อมูล ${d.retention_days} วัน</p>
    <p class="status-line"><span class="dot ${d.enabled ? 'dot-good' : 'dot-off'}" aria-hidden="true"></span> ${d.enabled ? 'เปิดรับสมัครอยู่' : 'ปิดรับสมัคร (ตั้ง SELF_SIGNUP=on ใน Railway เพื่อเปิด)'} </p>
    <div class="ss-flash">${flash}</div>
    <section class="admin-card">
      <h2>ราคาแพ็กเกจ (ลูกค้าที่สมัครเอง)</h2>
      <form class="inline-form ss-prices">
        <label class="field" style="margin:0"><span>รายเดือน (บาท)</span><input name="monthly" type="number" min="20" step="1" value="${esc(price(1))}" placeholder="ไม่เปิดขาย"></label>
        <label class="field" style="margin:0"><span>รายปี (บาท)</span><input name="yearly" type="number" min="20" step="1" value="${esc(price(12))}" placeholder="ไม่เปิดขาย"></label>
        <button type="submit" class="btn small primary">บันทึกราคา</button>
      </form>
      <p class="helper-text">เว้นว่าง = ไม่เปิดขายแพ็กเกจนั้น · ราคาใช้กับลิงก์ชำระใหม่เท่านั้น · ลูกค้าที่ KSS ดูแลเอง ยังออกลิงก์ชำระที่หน้าบริษัทตามเดิม</p>
    </section>
    <section class="admin-card">
      <h2>คำขอสมัคร</h2>
      <div class="ss-tabs">${tabs.map(([k, l]) => `<button type="button" class="btn small ${k === view.status ? 'primary' : 'ghost'}" data-s="${k}">${esc(l)}</button>`).join('')}</div>
      ${d.signups.length ? d.signups.map((s) => `
        <div class="ss-row" data-id="${s.id}">
          <div class="ss-main">
            <strong>${esc(s.company_name)}</strong> <span class="muted">· ${esc(fmtDateTime(s.created_at))}</span><br>
            ${esc(s.contact_name)} · ${esc(s.email)} · ${esc(s.phone)}<br>
            <span class="muted">${esc(s.branches ? `${s.branches} สาขา` : '')} · ${esc(FMH[s.uses_fmh] || '')}</span>
            ${s.note ? `<p class="ss-note">“${esc(s.note)}”</p>` : ''}
            ${s.status !== 'pending' ? `<p class="muted">${s.status === 'approved' ? 'อนุมัติแล้ว' : 'ไม่อนุมัติ'} โดย ${esc(s.decided_by_email || '-')} เมื่อ ${esc(fmtDateTime(s.decided_at))}${s.decision_note ? ` · ${esc(s.decision_note)}` : ''}</p>` : ''}
          </div>
          ${s.status === 'pending' ? `<div class="ss-actions">
            <input class="ss-note-input" placeholder="หมายเหตุ (ไม่บังคับ)" maxlength="255">
            <button type="button" class="btn small primary ss-approve">อนุมัติ เริ่มทดลอง ${d.trial_days} วัน</button>
            <button type="button" class="btn small ghost ss-reject">ไม่อนุมัติ</button>
          </div>` : ''}
        </div>`).join('') : '<p class="muted">ไม่มีรายการ</p>'}
    </section>
    <section class="admin-card">
      <h2>บริษัทที่ล็อกอยู่ (หมดทดลอง/หมดอายุ ไม่ได้ชำระ)</h2>
      ${d.locked.length ? `<div class="table-scroll"><table class="mini-table"><thead><tr><th>บริษัท</th><th>หมดอายุ</th><th class="num">ล็อกมาแล้ว (วัน)</th><th></th></tr></thead><tbody>${d.locked
        .map((c) => `<tr data-id="${c.id}"><td>${esc(c.name)} <span class="muted">${esc(c.company_code || '')}</span></td><td>${esc(ssDay(c.ends_at))}</td><td class="num">${c.locked_days}</td>
          <td>${c.data_purged_at ? 'ลบข้อมูลแล้ว' : c.purgeable ? '<button type="button" class="btn small danger ss-purge">ลบข้อมูล</button>' : `<span class="muted">ลบได้เมื่อครบ ${d.retention_days} วัน</span>`}</td></tr>`)
        .join('')}</tbody></table></div>` : '<p class="muted">ไม่มี</p>'}
      <p class="helper-text">ลบข้อมูล = ลบข้อมูลที่ดึงจาก FMH ไฟล์ที่อัปโหลด และการตั้งค่า LINE ของบริษัทนั้น (บัญชีผู้ใช้และ Dashboard ยังอยู่) ระบบไม่ลบเอง ต้องกดที่นี่เท่านั้น</p>
    </section>`;
  const flashMsg = (html) => { main.querySelector('.ss-flash').innerHTML = html; main.scrollTop = 0; };
  main.querySelectorAll('.ss-tabs button').forEach((b) => b.addEventListener('click', () => renderSelfServeAdmin(main, { status: b.dataset.s })));
  main.querySelector('.ss-prices').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/api/admin/self-serve/prices', { method: 'PUT', body: JSON.stringify({ monthly: f.monthly.value, yearly: f.yearly.value }) });
      renderSelfServeAdmin(main, view, '<div class="ok-msg">บันทึกราคาแล้ว</div>');
    } catch (err) { flashMsg(`<div class="error-msg">${esc(err.message)}</div>`); }
  });
  // Two clicks instead of a confirm() dialog (the viewer may block dialogs).
  const twoStep = (btn, label, run) => btn.addEventListener('click', async () => {
    if (!btn.dataset.armed) { btn.dataset.armed = '1'; btn.dataset.orig = btn.textContent; btn.textContent = label; setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = btn.dataset.orig; } }, 4000); return; }
    btn.disabled = true;
    try { await run(); } catch (err) { flashMsg(`<div class="error-msg">${esc(err.message)}</div>`); btn.disabled = false; }
  });
  main.querySelectorAll('.ss-row').forEach((row) => {
    const id = row.dataset.id;
    const note = () => (row.querySelector('.ss-note-input') || {}).value || '';
    const a = row.querySelector('.ss-approve'), r = row.querySelector('.ss-reject');
    if (a) twoStep(a, 'กดอีกครั้งเพื่อยืนยันการอนุมัติ', async () => {
      const out = await api(`/api/admin/self-serve/signups/${id}/approve`, { method: 'POST', body: JSON.stringify({ note: note() }) });
      await renderAdminCompanyList();
      refreshSignupBadge();
      renderSelfServeAdmin(main, view, `<div class="ok-msg">อนุมัติแล้ว — สร้างบริษัทพร้อม Dashboard เริ่มต้น ทดลองใช้ถึง ${esc(ssDay(out.trial_ends_at))} แจ้งลูกค้าให้เข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่ตั้งไว้</div>`);
    });
    if (r) twoStep(r, 'กดอีกครั้งเพื่อยืนยัน', async () => {
      await api(`/api/admin/self-serve/signups/${id}/reject`, { method: 'POST', body: JSON.stringify({ note: note() }) });
      refreshSignupBadge();
      renderSelfServeAdmin(main, view, '<div class="ok-msg">บันทึกว่าไม่อนุมัติแล้ว</div>');
    });
  });
  main.querySelectorAll('.ss-purge').forEach((btn) => twoStep(btn, 'ลบถาวร — กดอีกครั้งเพื่อยืนยัน', async () => {
    await api(`/api/admin/self-serve/companies/${btn.closest('tr').dataset.id}/purge`, { method: 'POST', body: '{}' });
    renderSelfServeAdmin(main, view, '<div class="ok-msg">ลบข้อมูลแล้ว</div>');
  }));
}

// ---------- What's new: posts behind the bell in the header ----------
const toLocalInput = (d) => {
  const t = dbTime(d) || new Date(); // the DB time is UTC; the input shows (and saves) the browser's own clock
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}`;
};

async function renderNews(main, editId = null, flash = '') {
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let items;
  try {
    ({ items } = await api('/api/announcements/admin'));
  } catch (err) {
    main.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  const editing = items.find((n) => n.id === editId) || null;
  const picked = new Set(editing ? editing.template_keys : []);
  const byCat = new Map();
  adminState.templates.filter((t) => t.active).forEach((t) => {
    if (!byCat.has(t.category)) byCat.set(t.category, []);
    byCat.get(t.category).push(t);
  });
  const now = Date.now();
  main.innerHTML = `
    <h1 class="admin-h1">ประกาศ (มีอะไรใหม่)</h1>
    <p class="muted">ข้อความที่ผู้ใช้เห็นเมื่อกดกระดิ่ง 🔔 มุมขวาบน จุดแดงขึ้นจนกว่าผู้ใช้จะเปิดอ่าน ใช้แจ้ง widget ใหม่หรือฟีเจอร์ใหม่</p>
    ${flash}
    <section class="admin-card">
      <h2>${editing ? 'แก้ไขประกาศ' : 'เขียนประกาศใหม่'}</h2>
      <form class="news-form">
        <div class="grid-2">
          <div class="field"><label>หัวข้อ (ไทย) *</label><input name="title" maxlength="200" required value="${esc(editing ? editing.title : '')}"></div>
          <div class="field"><label>หัวข้อ (อังกฤษ)</label><input name="title_en" maxlength="200" value="${esc(editing ? editing.title_en || '' : '')}"></div>
          <div class="field"><label>รายละเอียด (ไทย) *</label><textarea name="body" rows="4" required>${esc(editing ? editing.body : '')}</textarea></div>
          <div class="field"><label>รายละเอียด (อังกฤษ)</label><textarea name="body_en" rows="4">${esc(editing ? editing.body_en || '' : '')}</textarea></div>
          <div class="field"><label>ผู้ที่เห็น</label>
            <select name="audience">
              <option value="all">ผู้ใช้ทุกคน</option>
              <option value="admins"${editing && editing.audience === 'admins' ? ' selected' : ''}>เฉพาะ Admin ของบริษัท</option>
            </select></div>
          <div class="field"><label>เผยแพร่เมื่อ</label><input type="datetime-local" name="published_at" value="${toLocalInput(editing ? editing.published_at : new Date())}"></div>
        </div>
        <details class="news-widgets"${picked.size ? ' open' : ''}><summary>Widget ที่ประกาศนี้แนะนำ (${picked.size})</summary>
          ${[...byCat.entries()]
            .sort((a, b) => catRank(a[0]) - catRank(b[0]))
            .map(
              ([cat, list]) => `<fieldset><legend>${esc(catLabel(cat))}</legend>${list
                .map((t) => `<label class="news-check"><input type="checkbox" name="tk" value="${esc(t.template_key)}"${picked.has(t.template_key) ? ' checked' : ''}> ${esc(t.name)}</label>`)
                .join('')}</fieldset>`
            )
            .join('')}
        </details>
        <p class="helper-text">ไม่ใส่ภาษาอังกฤษ ผู้ใช้ที่ตั้งภาษาอังกฤษจะเห็นข้อความภาษาไทย · ตั้งเวลาในอนาคตได้ ประกาศจะขึ้นเมื่อถึงเวลา</p>
        <div class="inline-form">
          <button type="submit" class="btn small primary">${editing ? 'บันทึกการแก้ไข' : 'เผยแพร่'}</button>
          ${editing ? '<button type="button" class="btn small ghost news-cancel">ยกเลิก</button>' : ''}
        </div>
        <div class="news-msg"></div>
      </form>
    </section>
    <section class="admin-card">
      <h2>ประกาศทั้งหมด (${items.length})</h2>
      ${
        items.length
          ? items
              .map((n) => {
                const future = (dbTime(n.published_at) || 0) > now;
                return `<article class="news-row" data-id="${n.id}">
                  <div><strong>${esc(n.title)}</strong> <span class="muted">· ${esc(fmtDateTime(n.published_at))}${future ? ' · ตั้งเวลาไว้' : ''} · ${n.audience === 'admins' ? 'เฉพาะ Admin' : 'ทุกคน'}${n.widgets.length ? ` · ${n.widgets.length} widget` : ''}</span></div>
                  <p class="muted">${esc(n.body)}</p>
                  <div class="inline-form"><button type="button" class="btn small ghost news-edit">แก้ไข</button><button type="button" class="btn small danger news-del">ลบ</button></div>
                </article>`;
              })
              .join('')
          : '<p class="muted">ยังไม่มีประกาศ</p>'
      }
    </section>`;

  const form = main.querySelector('.news-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = {
      title: fd.get('title'), body: fd.get('body'), title_en: fd.get('title_en'), body_en: fd.get('body_en'),
      audience: fd.get('audience'), template_keys: fd.getAll('tk'),
      published_at: fd.get('published_at') ? new Date(fd.get('published_at')).toISOString() : null,
    };
    try {
      await api(editing ? `/api/announcements/admin/${editing.id}` : '/api/announcements/admin', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) });
      await renderNews(main, null, `<div class="ok-msg">${editing ? 'บันทึกแล้ว' : 'เผยแพร่แล้ว — ผู้ใช้จะเห็นจุดแดงที่กระดิ่ง'}</div>`);
      loadNotifications();
    } catch (err) {
      form.querySelector('.news-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    }
  });
  form.querySelectorAll('[name=tk]').forEach((c) =>
    c.addEventListener('change', () => {
      form.querySelector('.news-widgets summary').textContent = `Widget ที่ประกาศนี้แนะนำ (${form.querySelectorAll('[name=tk]:checked').length})`;
    })
  );
  const cancel = form.querySelector('.news-cancel');
  if (cancel) cancel.addEventListener('click', () => renderNews(main));
  main.querySelectorAll('.news-edit').forEach((b) => b.addEventListener('click', () => renderNews(main, Number(b.closest('.news-row').dataset.id))));
  main.querySelectorAll('.news-del').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('ลบประกาศนี้? ผู้ใช้จะไม่เห็นอีก')) return;
      await api(`/api/announcements/admin/${b.closest('.news-row').dataset.id}`, { method: 'DELETE' });
      renderNews(main);
      loadNotifications();
    })
  );
}


// ---------- FMH Diagnostics ----------
// Settles questions about what the FMH API actually does, using a client's own
// key. Each probe is read-only but spends a little of their monthly row quota,
// so nothing runs until the button is pressed.
const PROBE_LIST = [
  { k: 'widget_fields', n: 'widget ทุกตัวใช้ฟิลด์ที่ FMH ส่งมาจริงไหม',
    d: 'ดึง 1 แถวจากทุก pull แล้วเทียบกับฟิลด์ที่ widget แต่ละตัวอ่าน ชี้ widget ที่จะว่างหรือเป็น 0 เพราะชื่อฟิลด์ไม่ตรงกับที่ FMH ส่งมา สำคัญที่สุดกับ widget แบบจัดกลุ่มฝั่ง server ซึ่ง catalog ของ FMH ไม่ได้บอกชื่อฟิลด์ไว้' },
  { k: 'sources', n: 'ชุดข้อมูลไหนมีจริง ชุดไหนว่าง',
    d: 'ไล่ทุก (source, grouping) ที่แอปใช้ โดยส่ง request ชุดเดียวกับที่ sync ส่งจริง ขอแค่แถวเดียวต่อ pull — ใช้ตอบว่า widget ที่ขึ้นว่าไม่พบข้อมูล เป็นเพราะบัญชีนี้ไม่มีข้อมูล หรือแอปเรียกผิด' },
  { k: 'catalog', n: 'รายงานทั้งหมดที่บัญชีนี้เรียกได้',
    d: 'ดึง catalog มาดูว่ามีกี่รายงาน รายงานไหนจัดกลุ่มฝั่ง server ได้ และตัวไหนมีตัวกรองสถานะ ไม่กินโควตาแถว' },
  { k: 'statuses_purchase', n: 'ยอดสั่งซื้อรวมใบที่ยกเลิกอยู่หรือไม่',
    d: 'เทียบยอดเมื่อไม่ส่งตัวกรองสถานะ กับเมื่อนับเฉพาะใบที่ยืนยันแล้ว ถ้าต่างกันแปลว่าตัวเลขที่ลูกค้าเห็นสูงเกินจริง' },
  { k: 'statuses_orders', n: 'คำสั่งซื้อรายสาขารวมใบที่ยกเลิกหรือไม่',
    d: 'ทดสอบเดียวกันกับรายงาน order_items_by_branch' },
  { k: 'join_keys', n: 'รหัสสินค้าสองฝั่งตรงกันจริงไหม',
    d: 'เทียบ product_code ระหว่างฝั่งซื้อ ฝั่งขาย สาขาเบิก และสูตร ชื่อฟิลด์ตรงกันไม่ได้แปลว่าค่าตรงกัน ถ้ารหัสคนละชุด widget ที่ต่อหลายรายงานจะได้ข้อมูลไม่ครบโดยไม่มีใครรู้' },
  { k: 'date_filter', n: 'ตัวกรองวันที่รับรูปแบบไหนบ้าง',
    d: 'ลองส่ง date_range สี่แบบ เพื่อดูว่าแบบที่แอปใช้อยู่ถูกต้องไหม และเลือกฟิลด์วันที่ฝั่ง server ได้หรือเปล่า' },
  { k: 'ck_sales', n: 'ยอดขาย CK ที่ FMH ส่งมา เทียบกับที่ Dashboard เก็บไว้',
    d: 'ดึงยอดขายครัวกลางตามช่วงเวลาจาก FMH ตรง ๆ แล้ววางข้างข้อมูลที่ sync ไว้ ใช้ตอบว่ายอดขายหายเพราะ FMH, เพราะ sync ไม่สำเร็จ หรือเพราะวิธีรวมเป็นช่วง กินโควตาไม่กี่แถว' },
  { k: 'stock_balance', n: 'ยอดคงเหลือรายสินค้า: snapshot หรือขึ้นกับวันที่ และหน่วยอื่น / par อยู่ฟิลด์ไหน',
    d: 'ใช้ตัดสินใจ widget "ยอดคงเหลือรายสินค้า": ถามยอด 5 แถวเดียวกันแบบไม่ส่งช่วงวัน ส่ง 14 วันล่าสุด และส่งช่วงเมื่อ 45 วันก่อน ถ้าเหมือนกันแปลว่าเป็นยอด ณ ตอนนี้ แล้วแสดงฟิลด์และตัวอย่าง 3 แถวของรายงาน stock_balance เพื่อหาหน่วยอื่น (เช่นลัง) และ par level กินโควตาราว 20 แถว' },
  { k: 'group_by', n: 'จัดกลุ่มฝั่ง server ประหยัดโควตาได้แค่ไหน',
    d: 'เทียบจำนวนแถวระหว่างดึงแบบรายการกับจัดกลุ่มตามสาขา ซัพพลายเออร์ หมวด และสินค้า' },
];

function fmhProbeView(r, key) {
  if (r.error) return `<p class="probe-bad">${esc(r.error)}</p>${r.detail ? `<pre>${esc(r.detail)}</pre>` : ''}`;
  if (key === 'catalog') {
    const g = r.reports.filter((x) => x.groupBy.length > 1).length;
    const st = r.reports.filter((x) => x.hasStatuses).length;
    return `<p><b>${r.count} รายงาน</b> · จัดกลุ่มฝั่ง server ได้ ${g} รายงาน · มีตัวกรองสถานะ ${st} รายงาน
        ${r.apiVersion ? ` · API version ${esc(r.apiVersion)}` : ''}</p>
      ${r.deprecation ? `<p class="probe-bad">FMH ส่ง deprecation header มาแล้ว: ${esc(r.deprecation)}${r.sunset ? ` · ปิดใช้ ${esc(r.sunset)}` : ''}</p>` : ''}
      <table class="probe-table"><thead><tr><th>report</th><th>scope</th><th>cards</th><th>group_by</th><th>statuses</th></tr></thead><tbody>
      ${r.reports.map((x) => `<tr><td><code>${esc(x.key)}</code><br><span class="muted">${esc(x.name)}</span></td>
        <td>${esc(x.scope || '')}</td><td>${x.cards}</td>
        <td>${x.groupBy.length ? x.groupBy.map((v) => `<code>${esc(v)}</code>`).join(' ') : '—'}</td>
        <td>${x.hasStatuses ? 'มี' : '—'}</td></tr>`).join('')}
      </tbody></table>`;
  }
  if (key === 'widget_fields') {
    const c = r.counts || {};
    const miss = (m) => m.map((x) => `<code>${esc(x.alts.join(' / '))}</code> <span class="muted">ใน ${esc(x.pull)}</span>`).join('<br>');
    return `<p class="${c.bad ? 'probe-bad' : 'probe-good'}">${esc(r.verdict || '')}</p>
      <p>${c.total} widget · ใช้ได้ ${c.ok} · ฟิลด์ไม่ตรง ${c.bad} · ตรวจไม่ได้ ${c.unchecked}</p>
      ${r.bad.length ? `<table class="probe-table"><thead><tr><th>widget</th><th>ฟิลด์ที่ไม่มีใน FMH</th></tr></thead><tbody>${r.bad.map((x) => `<tr><td><code>${esc(x.key)}</code><br><span class="muted">${esc(x.name)}</span></td><td>${miss(x.missing)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${r.unchecked.length ? `<details><summary>ตรวจไม่ได้ (${r.unchecked.length}) เพราะ pull ว่าง</summary><table class="probe-table"><tbody>${r.unchecked.map((x) => `<tr><td><code>${esc(x.key)}</code> ${esc(x.name)}</td><td class="muted">${x.unknown.map(esc).join(', ')}</td></tr>`).join('')}</tbody></table></details>` : ''}`;
  }
  if (key === 'sources') {
    const c = r.counts || {};
    const cls = c.failed ? 'probe-bad' : c.empty ? '' : 'probe-good';
    const row = (x) => `<tr><td><code>${esc(x.key)}</code><br><span class="muted">${esc(x.label || '')}</span></td>
        <td class="muted"><code>${esc(x.reportKey)}</code> / <code>${esc(x.cardKey)}</code></td>
        <td class="${x.ok ? (x.hasRows ? 'probe-good' : 'probe-bad') : 'probe-bad'}">${x.ok ? (x.hasRows ? 'มีข้อมูล' : 'ว่าง') : 'HTTP ' + x.status}</td>
        <td class="muted">${x.sentDateRange ? 'ช่วงวัน' : '—'}${x.sentStatuses ? ' · สถานะ' : ''}</td>
        <td class="muted">${x.message ? esc(x.message) : x.fields.length ? x.fields.slice(0, 6).map((f) => `<code>${esc(f)}</code>`).join(' ') : '—'}</td></tr>`;
    const problems = r.results.filter((x) => !x.ok || x.hasRows === false);
    const fine = r.results.filter((x) => x.ok && x.hasRows === true);
    return `<p class="${cls}">${esc(r.verdict || '')}</p>
      <p>${c.total} pull · มีข้อมูล ${c.live} · ว่าง ${c.empty} · เรียกไม่สำเร็จ ${c.failed}</p>
      ${problems.length ? `<p><b>ที่ต้องดู</b></p><table class="probe-table"><thead><tr><th>pull</th><th>report / card</th><th>ผล</th><th>filter ที่ส่ง</th><th>ฟิลด์ / ข้อความ</th></tr></thead><tbody>${problems.map(row).join('')}</tbody></table>` : ''}
      ${fine.length ? `<details><summary>pull ที่ปกติ (${fine.length})</summary><table class="probe-table"><tbody>${fine.map(row).join('')}</tbody></table></details>` : ''}
      <p class="muted">ช่วงที่ทดสอบ ${esc(r.window.start)} ถึง ${esc(r.window.end)} · ขอแค่ 1 แถวต่อ pull</p>`;
  }
  if (key === 'statuses_purchase' || key === 'statuses_orders') {
    const fmt = (m) => (m ? `${m.total.toLocaleString('th-TH', { maximumFractionDigits: 0 })} <span class="muted">(${esc(m.field)})</span>` : '—');
    const bad = r.overstatedPct && Math.abs(r.overstatedPct) >= 0.1;
    return `<p class="${bad ? 'probe-bad' : 'probe-good'}">${esc(r.verdict || '')}</p>
      <table class="probe-table"><thead><tr><th></th><th>แถว</th><th>มูลค่ารวม</th><th>จำนวนรวม</th></tr></thead><tbody>
        <tr><td>ไม่ส่งตัวกรองสถานะ (แบบที่แอปทำอยู่)</td><td>${r.noFilter.rows}</td><td>${fmt(r.noFilter.money)}</td><td>${fmt(r.noFilter.qty)}</td></tr>
        <tr><td>นับเฉพาะใบที่ยืนยันแล้ว</td><td>${r.committed.rows}</td><td>${fmt(r.committed.money)}</td><td>${fmt(r.committed.qty)}</td></tr>
      </tbody></table>
      <p class="muted">ช่วงที่ทดสอบ ${esc(r.window.start)} ถึง ${esc(r.window.end)} · จัดกลุ่มตาม ${esc(r.groupBy || 'รายการ')}
      ${r.quota ? ` · โควตาเหลือ ${Number(r.quota.rows_remaining || 0).toLocaleString('th-TH')} แถว` : ''}</p>
      ${r.sampleRow ? `<pre>${esc(JSON.stringify(r.sampleRow, null, 1))}</pre>` : ''}`;
  }
  if (key === 'join_keys') {
    return `${r.pairs.map((p) => {
      if (p.error) return `<div class="probe-pair"><b>${esc(p.name)}</b><p class="probe-bad">${esc(p.error)}</p></div>`;
      const cls = p.sharesNamespace === false ? 'probe-bad' : p.pct >= 95 ? 'probe-good' : '';
      return `<div class="probe-pair">
        <b>${esc(p.name)}</b>
        <p class="${cls}">${p.pct != null ? `ตรงกัน ${p.pct}%` : ''} — ${esc(p.verdict || '')}</p>
        <table class="probe-table"><tbody>
          <tr><td>${esc(p.a)}</td><td><code>${esc(p.field)}</code></td><td>${p.aRows ?? '—'} แถว</td><td>${p.aCodes ?? '—'} รหัสไม่ซ้ำ</td><td>${p.aHasField === false ? '<span class="probe-bad">ไม่มีฟิลด์นี้</span>' : ''}</td></tr>
          <tr><td>${esc(p.b)}</td><td><code>${esc(p.bField)}</code></td><td>${p.bRows ?? '—'} แถว</td><td>${p.bCodes ?? '—'} รหัสไม่ซ้ำ</td><td>${p.bHasField === false ? '<span class="probe-bad">ไม่มีฟิลด์นี้</span>' : ''}</td></tr>
        </tbody></table>
        ${p.missed && p.missed.length ? `<p class="muted">อยู่เฉพาะใน <code>${esc(p.smallSide || '')}</code>: ${p.missed.map((m) => `<code>${esc(m.code)}</code>${m.name ? ` ${esc(m.name)}` : ''}`).join(' · ')}</p>` : ''}
      </div>`;
    }).join('')}
    <p class="muted">ช่วงที่ทดสอบ ${esc(r.window.start)} ถึง ${esc(r.window.end)} · อ่านแบบจัดกลุ่มตามสินค้า จึงกินโควตาหลักสิบแถว</p>`;
  }
  if (key === 'stock_balance') {
    const part = (name, x) => `<p><b>${esc(name)}</b> ${x.ok ? `<span class="probe-good">ผ่าน</span> · ${x.rows.length} แถว` : `<span class="probe-bad">HTTP ${x.status} ${esc(x.message)}</span>`}</p>
      ${x.fields.length ? `<p class="muted">ฟิลด์: ${x.fields.map((f) => `<code>${esc(f)}</code>`).join(' ')}</p><pre>${esc(JSON.stringify(x.rows.slice(0, 3), null, 1))}</pre>` : ''}`;
    return `<p class="${r.snapshot === null ? 'probe-bad' : 'probe-good'}">${esc(r.verdict)}</p>
      ${part('stock_balance_product · ไม่ส่งช่วงวัน', r.product.none)}
      ${part('stock_balance_product · 14 วันล่าสุด', r.product.recent)}
      ${part('stock_balance_product · ช่วงเมื่อ 45–59 วันก่อน', r.product.old)}
      ${part('stock_balance (มีหน่วย / par level?)', r.balance)}`;
  }
  if (key === 'date_filter') {
    return `<table class="probe-table"><thead><tr><th>รูปแบบที่ส่ง</th><th>ผล</th><th>แถว</th><th>ข้อความจาก FMH</th></tr></thead><tbody>
      ${r.results.map((x) => `<tr><td>${esc(x.name)}</td>
        <td class="${x.ok ? 'probe-good' : 'probe-bad'}">${x.ok ? 'ผ่าน' : 'HTTP ' + x.status}</td>
        <td>${x.rows ?? '—'}</td><td class="muted">${esc(x.message)}</td></tr>`).join('')}
    </tbody></table>`;
  }
  if (key === 'ck_sales') {
    const baht = (v) => Number(v || 0).toLocaleString('th-TH', { maximumFractionDigits: 0 });
    const cached = new Map(((r.cache && r.cache.rows) || []).map((x) => [x.period, x.sales]));
    const allPeriods = [...new Set([...r.periods.map((p) => p.period), ...cached.keys()])].sort();
    const live = new Map(r.periods.map((p) => [p.period, p.sales]));
    return `<p class="${/ตรงกัน/.test(r.verdict) ? 'probe-good' : 'probe-bad'}">${esc(r.verdict)}</p>
      ${r.message ? `<p class="probe-bad">${esc(r.message)}</p>` : ''}
      <p>FMH รวมยอดเป็นช่วง: <b>${esc(r.bucket)}</b> · ข้อมูลที่เก็บไว้ sync ล่าสุด ${esc(r.cache ? fmtDateTime(r.cache.synced_at) : '—')}
      ${r.last_error ? ` · <span class="probe-bad">sync ล่าสุดล้มเหลว ${esc(fmtDateTime(r.last_error.failed_at))}: ${esc(r.last_error.error_text)}</span>` : ''}</p>
      <table class="probe-table"><thead><tr><th>period (วันเริ่มช่วง)</th><th class="num">FMH ตอนนี้</th><th class="num">ที่ Dashboard เก็บไว้</th></tr></thead><tbody>
      ${allPeriods.map((p) => `<tr><td>${esc(p)}</td><td class="num">${live.has(p) ? baht(live.get(p)) : '—'}</td>
        <td class="num ${live.get(p) !== cached.get(p) ? 'probe-bad' : ''}">${cached.has(p) ? baht(cached.get(p)) : '—'}</td></tr>`).join('') || '<tr><td colspan="3">ไม่มีแถว</td></tr>'}
      </tbody></table>
      <p><b>ยอดขายรวมจากการ์ดสรุปของ FMH</b></p>
      <table class="probe-table"><tbody>${r.stats.map((s) => `<tr><td>${esc(s.start)} ถึง ${esc(s.end)}</td>
        <td class="num">${s.ok ? baht(s.total_sales) : 'HTTP ' + s.status}</td><td class="muted">${esc(s.message)}</td></tr>`).join('')}</tbody></table>
      <p class="muted">ช่วงที่ทดสอบ ${esc(r.window.start)} ถึง ${esc(r.window.end)}</p>`;
  }
  if (key === 'group_by') {
    return `${r.saving ? `<p class="probe-good">${esc(r.saving)}</p>` : ''}
      <table class="probe-table"><thead><tr><th>group_by</th><th>ผล</th><th>แถวที่ได้</th><th>ฟิลด์ที่คืนมา</th></tr></thead><tbody>
      ${r.results.map((x) => `<tr><td><code>${esc(x.group)}</code></td>
        <td class="${x.ok ? 'probe-good' : 'probe-bad'}">${x.ok ? 'ผ่าน' : 'HTTP ' + x.status}</td>
        <td>${x.rows ?? '—'}</td>
        <td class="muted">${x.fields.length ? x.fields.map((f) => `<code>${esc(f)}</code>`).join(' ') : esc(x.message)}</td></tr>`).join('')}
    </tbody></table>
      <p class="muted">ช่วงที่ทดสอบ ${esc(r.window.start)} ถึง ${esc(r.window.end)} · นับเฉพาะใบที่ยืนยันแล้ว</p>`;
  }
  return `<pre>${esc(JSON.stringify(r, null, 1))}</pre>`;
}

async function renderFmhDiagnostics(main) {
  if (!adminState.companies) {
    main.innerHTML = '<h1 class="admin-h1">FMH Diagnostics</h1><p class="muted">กำลังโหลดรายชื่อบริษัท…</p>';
    try {
      const { companies } = await api('/api/admin/companies');
      adminState.companies = companies;
    } catch {
      adminState.companies = [];
    }
  }
  const companies = (adminState.companies || []).filter((c) => c.fmh_configured);
  main.innerHTML = `<h1 class="admin-h1">FMH Diagnostics</h1>
    <p class="muted">ถาม FMH ตรง ๆ ว่า API ทำอะไรได้บ้าง โดยใช้ key ของลูกค้ารายที่เลือก ทุกการทดสอบเป็นการอ่านอย่างเดียว
      ไม่แก้ข้อมูลใด ๆ แต่ใช้โควตาแถวรายเดือนของลูกค้าเล็กน้อย จึงต้องกดเองทีละรายการ</p>
    ${companies.length
      ? `<section class="admin-card">
          <div class="field"><label>บริษัทที่จะใช้ทดสอบ</label>
            <select id="probe-company">${companies.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
          </div>
        </section>
        <div class="probe-list">${PROBE_LIST.map((p) => `<section class="admin-card probe" data-probe="${p.k}">
            <div class="probe-head">
              <div><h3>${esc(p.n)}</h3><p class="muted">${esc(p.d)}</p></div>
              <button type="button" class="btn small probe-run">รันทดสอบ</button>
            </div>
            <div class="probe-out"></div>
          </section>`).join('')}</div>`
      : `<section class="admin-card"><p class="muted">ยังไม่มีบริษัทที่ตั้งค่า FMH API key ไว้ ตั้งค่าก่อนจึงจะทดสอบได้</p></section>`}`;

  main.querySelectorAll('.probe-run').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const card = btn.closest('.probe');
      const key = card.dataset.probe;
      const out = card.querySelector('.probe-out');
      const companyId = Number(el('probe-company').value);
      btn.disabled = true;
      btn.textContent = 'กำลังถาม FMH…';
      out.innerHTML = '';
      try {
        const { result } = await api('/api/admin/fmh-probe', { method: 'POST', body: JSON.stringify({ company_id: companyId, probe: key }) });
        out.innerHTML = fmhProbeView(result, key);
      } catch (e) {
        out.innerHTML = `<p class="probe-bad">${esc(e.message || 'เรียกไม่สำเร็จ')}</p>`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'รันอีกครั้ง';
      }
    })
  );
}

function tierStatusSelects(company = {}) {
  const meta = adminState.meta;
  return `
    <div class="field"><label>สถานะ</label><select name="status">${meta.statuses
      .map((s) => `<option value="${s}" ${company.status === s ? 'selected' : ''}>${esc(STATUS_LABEL[s] || s)}</option>`)
      .join('')}</select></div>
    <div class="field"><label>Plan tier</label><select name="plan_tier">${meta.tiers
      .map((t) => `<option value="${t}" ${company.plan_tier === t ? 'selected' : ''}>${esc(TIER_LABEL[t] || t)}</option>`)
      .join('')}</select></div>
    ${
      company.id
        ? `<div class="field"><label>แหล่งข้อมูล</label><select name="data_source">
            <option value="fmh" ${company.data_source !== 'demo' ? 'selected' : ''}>FMH จริง (ใช้ API key และโควตา)</option>
            <option value="demo" ${company.data_source === 'demo' ? 'selected' : ''}>ข้อมูลตัวอย่าง (ไม่เรียก FMH)</option>
          </select></div>
          <div class="field"><label>การชำระเงิน</label><select name="self_serve" title="ชำระเองในแอป: ผู้ดูแลของบริษัทเห็นหน้าแพ็กเกจ ชำระ/ผูกบัตรเอง และบริษัทจะถูกล็อกเมื่อหมดอายุ">
            <option value="0" ${company.self_serve ? '' : 'selected'}>KSS ออกลิงก์ชำระให้</option>
            <option value="1" ${company.self_serve ? 'selected' : ''}>ลูกค้าชำระเองในแอป (ทดลองใช้/แพ็กเกจ)</option>
          </select></div>`
        : ''
    }`;
}


// ---------- billing (stage 1): payment requests + subscription end date ----------
const PAY_STATUS = { pending: 'รอชำระ', paid: 'ชำระแล้ว', cancelled: 'ยกเลิก' };
const bahtFmt = (satang) => (satang / 100).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function renderBillingPanel(container, companyId) {
  container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let info, cfg;
  try {
    [info, cfg] = await Promise.all([api(`/api/admin/billing/companies/${companyId}`), api('/api/admin/billing/status')]);
  } catch (err) {
    container.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  container.innerHTML = `
    <p class="helper-text" style="margin-top:0;">ระงับอัตโนมัติเมื่อหมดอายุ: ${cfg.enforce_expiry ? `เปิด (ผ่อนผัน ${cfg.grace_days} วัน)` : 'ปิดอยู่'}</p>
    <form class="inline-form sub-form">
      <label>ใช้งานได้ถึง <input type="date" name="subscription_ends_at" value="${esc(info.subscription_ends_at || '')}"></label>
      <button type="submit" class="btn small">บันทึกวันหมดอายุ</button>
      <span class="muted">${info.subscription_ends_at ? '' : 'ว่าง = ไม่มีวันหมดอายุ (ลูกค้านำร่อง)'}</span>
    </form>
    <div class="sub-msg"></div>
    <div class="online-pay">
    <h3 style="margin:20px 0 8px;font-size:15px;">บันทึกรายการชำระเงิน (โอนเงิน)</h3>
    <form class="inline-form pay-form">
      <input name="description" placeholder="รายละเอียด เช่น KSS Dashboard สมาชิกรายปี" required style="flex:2;min-width:220px">
      <input name="amount_baht" type="number" step="0.01" min="1" placeholder="จำนวนเงิน (บาท)" required>
      <input name="period_months" type="number" min="1" max="60" value="12" title="ต่ออายุกี่เดือน" style="width:90px">
      <button type="submit" class="btn small primary">สร้างรายการ</button>
    </form>
    <div class="pay-msg"></div>
    ${
      info.payments.length
        ? `<table class="mini-table" style="margin-top:12px"><thead><tr><th>รายการ</th><th class="num">บาท</th><th>สถานะ</th><th>ต่ออายุถึง</th><th></th></tr></thead><tbody>${info.payments
            .map(
              (p) => `<tr data-id="${p.id}">
                <td>${esc(p.description)}<br><span class="muted">${esc(fmtDateTime(p.created_at))}${p.paid_via ? ` · ${p.paid_via === 'omise' ? 'ออนไลน์ (เดิม)' : 'โอนเอง: ' + esc(p.manual_note || '')}` : ''}</span></td>
                <td class="num">${bahtFmt(p.amount_satang)}</td>
                <td>${esc(PAY_STATUS[p.status])}</td>
                <td>${esc(p.extended_to || '–')}</td>
                <td>${
                  p.status === 'pending'
                    ? `<button type="button" class="btn small ghost mark-paid">โอนแล้ว</button>
                       <button type="button" class="btn small danger cancel">ยกเลิก</button>`
                    : ''
                }</td></tr>`
            )
            .join('')}</tbody></table>`
        : '<p class="muted" style="margin-top:12px">ยังไม่มีรายการชำระเงิน</p>'
    }
    </div>`;

  const msg = (sel, html) => (container.querySelector(sel).innerHTML = html);
  container.querySelector('.sub-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/admin/billing/companies/${companyId}/subscription`, { method: 'PUT', body: JSON.stringify({ subscription_ends_at: e.target.subscription_ends_at.value || null }) });
      renderBillingPanel(container, companyId);
    } catch (err) {
      msg('.sub-msg', `<div class="error-msg">${esc(err.message)}</div>`);
    }
  });
  container.querySelector('.pay-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/admin/billing/companies/${companyId}/payments`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      await renderBillingPanel(container, companyId);
      msg('.pay-msg', `<div class="ok-msg">สร้างรายการแล้ว — เมื่อลูกค้าโอน กด "โอนแล้ว" เพื่อต่ออายุ</div>`);
    } catch (err) {
      msg('.pay-msg', `<div class="error-msg">${esc(err.message)}</div>`);
    }
  });
  const act = (sel, fn) =>
    container.querySelectorAll(sel).forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await fn(b, b.closest('tr').dataset.id);
        } catch (err) {
          msg('.pay-msg', `<div class="error-msg">${esc(err.message)}</div>`);
        }
      })
    );
  act('.cancel', async (b, id) => {
    if (!confirm('ยกเลิกรายการนี้?')) return;
    await api(`/api/admin/billing/payments/${id}/cancel`, { method: 'POST' });
    renderBillingPanel(container, companyId);
  });
  act('.mark-paid', async (b, id) => {
    const note = prompt('บันทึกว่าลูกค้าโอนเงินแล้ว — ใส่หมายเหตุ (วันที่โอน/เลขอ้างอิง) การกดนี้จะต่ออายุบริษัททันที');
    if (!note) return;
    await api(`/api/admin/billing/payments/${id}/mark-paid`, { method: 'POST', body: JSON.stringify({ note }) });
    renderBillingPanel(container, companyId);
  });
}


// KSS-wide: every bot and every company against its quota, what to raise before it bites.
async function renderLineOverview(main) {
  main.innerHTML = '<h1 class="admin-h1">LINE บอทและโควตา</h1><div class="line-overview"><p class="muted">กำลังโหลด…</p></div>';
  const box = main.querySelector('.line-overview');
  let o;
  try { o = await api('/api/line/shared'); } catch (err) { box.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`; return; }
  const chip = (lvl) => (lvl === 'ok' ? '' : `<span class="line-chip lvl-${esc(lvl)}">${LINE_LEVEL_TEXT[lvl]}</span>`);
  box.innerHTML = `
    <div class="line-msg" role="status" aria-live="polite"></div>
    <section class="admin-card line-reset">
      <h2>ล้างข้อมูล LINE ทั้งหมด</h2>
      <p class="helper-text">ใช้ตอนเปลี่ยนไปใช้ OA ใหม่และอยากเริ่มใหม่หมด: ลบกลุ่มที่ผูกไว้ทุกบริษัท รหัสที่ยังไม่ใช้ LINE OA ทุกตัวพร้อมคีย์ และตัวนับข้อความเดือนนี้ · การตั้งค่าของแต่ละบริษัท (เปิดส่ง เกณฑ์ตัวเตือน ตัวเลขรายวัน เพดาน) และตัวนับเดือนก่อน ๆ ยังอยู่ · ย้อนกลับไม่ได้ และบอทยังอยู่ในกลุ่ม LINE ต้องเชิญออกเอง</p>
      <label class="field-label" for="lr-confirm">พิมพ์ <b>ล้างข้อมูล LINE</b> เพื่อยืนยัน</label>
      <div class="line-add-row"><input id="lr-confirm" type="text" class="lr-confirm" autocomplete="off"><button type="button" class="btn small danger lr-go" disabled>ล้างข้อมูล LINE ทั้งหมด</button></div>
    </section>
    ${o.warnings.length ? `<div class="${o.warnings.some((w) => w.level === 'full') ? 'error-msg' : 'warn-msg'}" role="alert"><b>ต้องดูแล ${o.warnings.length} รายการ</b><ul>${o.warnings.map((w) => `<li>${w.type === 'bot' ? 'บอท' : 'บริษัท'} ${esc(w.name)} — ${LINE_LEVEL_TEXT[w.level]} (${nTh(w.used)} / ${nTh(w.limit)})</li>`).join('')}</ul></div>` : '<p class="helper-text">เดือน ' + esc(o.month) + ': ไม่มีบอทหรือบริษัทไหนใกล้เพดานโควตา</p>'}
    <section class="admin-card line-groups-all"><h2>กลุ่ม LINE ที่ผูกอยู่ทุกบริษัท</h2>
      ${o.groups.length ? `<div class="table-scroll"><table class="mini-table"><thead><tr><th>บริษัท</th><th>กลุ่ม</th><th>บอท</th><th>สถานะ</th><th>ส่งล่าสุด</th><th class="num">ใช้เดือนนี้</th><th></th></tr></thead><tbody>${o.groups.map((g) => `<tr data-cid="${g.company_id}" data-gid="${g.id}" data-on="${g.enabled ? 1 : 0}">
        <td>${esc(g.company_name)}${g.company_status === 'demo' ? ' <span class="muted">(เดโม)</span>' : ''}</td><td>${esc(g.label || '(ไม่มีชื่อ)')}</td><td>${esc(g.bot_name)}</td>
        <td>${g.sending ? '<span class="dot dot-good" aria-hidden="true"></span> ส่งอยู่ทุกวัน' : g.enabled ? '<span class="dot dot-off" aria-hidden="true"></span> กลุ่มเปิด แต่ปิดส่งอัตโนมัติทั้งบริษัท' : '<span class="dot dot-off" aria-hidden="true"></span> หยุดส่งแล้ว'}</td>
        <td>${g.last_sent_at ? esc(fmtDateTime(g.last_sent_at)) : 'ยังไม่เคยส่ง'}</td><td class="num">${nTh(g.used)}</td>
        <td><div class="btn-row"><button type="button" class="btn small ghost lga-toggle">${g.enabled ? 'หยุดส่ง' : 'เปิดส่ง'}</button> <button type="button" class="btn small danger lga-unbind">ยกเลิกการผูก</button></div></td></tr>`).join('')}</tbody></table></div>
      <p class="helper-text">หยุดส่ง = ปิดการส่งเข้ากลุ่มนั้น (เปิดกลับได้) · ยกเลิกการผูก = ลบกลุ่มออกจากระบบ ต้องผูกใหม่ด้วยรหัส และบอทยังอยู่ในกลุ่ม LINE ต้องเชิญออกเอง</p>` : '<p class="helper-text">ไม่มีกลุ่มที่ผูกอยู่ — ไม่มีอะไรส่งอยู่</p>'}
    </section>
    <section class="admin-card"><h2>บอท (โควตาตามแพ็กเกจ LINE OA ของแต่ละบอท)</h2>
      <div class="table-scroll"><table class="mini-table"><thead><tr><th>บอท</th><th>บริษัท</th><th>สถานะ</th><th class="num">กลุ่ม</th><th class="num">ใช้เดือนนี้</th><th class="num">โควตา</th><th>ที่มาของตัวเลข</th><th></th></tr></thead><tbody>${o.bots.map((b) => `<tr>
        <td>${esc(b.name)}</td><td>${esc(b.company_name)}</td><td>${b.ready ? 'พร้อมส่ง' : b.active ? 'ยังไม่ได้ตั้งค่า' : 'ปิดอยู่'}</td>
        <td class="num">${b.groups}</td><td class="num">${nTh(b.used)} (${b.pct}%)</td><td class="num">${nTh(b.limit)}</td><td>${b.source === 'line' ? `LINE นับจริง · Dashboard ส่ง ${nTh(b.dashboard_used)}` : (b.ready ? 'Dashboard นับเอง (LINE ไม่ตอบ)' : '-')}</td><td>${chip(b.level)}</td></tr>`).join('')}</tbody></table></div>
    </section>
    `;
  const msg = (html) => { box.querySelector('.line-msg').innerHTML = html; };
  const lr = box.querySelector('.lr-confirm'), lrGo = box.querySelector('.lr-go');
  lr.addEventListener('input', () => { lrGo.disabled = lr.value.trim() !== 'ล้างข้อมูล LINE'; });
  lrGo.addEventListener('click', async () => {
    lrGo.disabled = true;
    try {
      const r = await api('/api/line/reset', { method: 'POST', body: JSON.stringify({ confirm: lr.value.trim() }) });
      await renderLineOverview(main);
      main.querySelector('.line-msg').innerHTML = `<div class="ok-msg">ล้างข้อมูล LINE แล้ว: ลบ ${r.groups} กลุ่ม และบอทพิเศษ ${r.bots} ตัว — เชื่อม LINE OA ของแต่ละบริษัทได้ที่ Dashboard 2.0</div>`;
    } catch (err) { lrGo.disabled = false; msg(`<div class="error-msg">${esc(err.message)}</div>`); }
  });
  box.querySelectorAll('.line-groups-all tbody tr').forEach((tr) => {
    const cid = tr.dataset.cid, gid = tr.dataset.gid;
    const tg = tr.querySelector('.lga-toggle'), ub = tr.querySelector('.lga-unbind');
    tg.addEventListener('click', async () => {
      tg.disabled = true;
      try { await api(`/api/line/companies/${cid}/groups/${gid}`, { method: 'PUT', body: JSON.stringify({ enabled: tr.dataset.on !== '1' }) }); await renderLineOverview(main); }
      catch (err) { tg.disabled = false; msg(`<div class="error-msg">${esc(err.message)}</div>`); }
    });
    ub.addEventListener('click', async () => {
      if (ub.dataset.sure !== '1') { ub.dataset.sure = '1'; ub.textContent = 'กดอีกครั้งเพื่อยกเลิกการผูก'; setTimeout(() => { ub.dataset.sure = ''; ub.textContent = 'ยกเลิกการผูก'; }, 5000); return; }
      ub.disabled = true;
      try { await api(`/api/line/companies/${cid}/groups/${gid}`, { method: 'DELETE' }); await renderLineOverview(main); main.querySelector('.line-msg').innerHTML = '<div class="ok-msg">ยกเลิกการผูกแล้ว — ระบบจะไม่ส่งเข้ากลุ่มนั้นอีก (บอทยังอยู่ในกลุ่ม LINE ให้เชิญออกเอง)</div>'; }
      catch (err) { ub.disabled = false; msg(`<div class="error-msg">${esc(err.message)}</div>`); }
    });
  });
}


  async function prep(c) {
    go = c.go;
    if (!adminState.meta) adminState.meta = await api('/api/admin/meta');
    if (!adminState.templates.length) { try { adminState.templates = (await api('/api/admin/widget-templates')).templates || []; } catch (e) { adminState.templates = []; } }
  }
  const wrap = (fn) => async (container, c, ...a) => { await prep(c); container.classList.add('legacy'); return fn(container, ...a); };
  window.V2Legacy = {
    home: wrap((m) => renderAdminHome(m)),
    inbox: wrap((m) => renderSupportInbox(m)),
    selfServe: wrap((m) => renderSelfServeAdmin(m)),
    news: wrap((m) => renderNews(m)),
    fmh: wrap((m) => renderFmhDiagnostics(m)),
    line: wrap((m) => renderLineOverview(m)),
    billing: wrap((m, id) => renderBillingPanel(m, id)),
    support: wrap((m, id) => renderCompanySupport(m, id)),
  };
})();
