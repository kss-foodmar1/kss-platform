// KSS Dashboard 2.0: one small page app. Pages: หน้าแรก (dashboards), รายงาน (report builder), งานค้าง, ผู้ช่วย LINE, ตั้งค่า.
// Everything comes from /api/v2 (the central store); nothing here knows about the old widgets.
(function () {
  'use strict';
  const $app = document.getElementById('app');
  const S = { me: null, companyId: Number(localStorage.getItem('kss2-company')) || null, charts: [] };

  // ---------- helpers ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const baht = (n) => (n == null ? '–' : Math.round(Number(n)).toLocaleString('th-TH'));
  const bahtShort = (n) => { const v = Number(n) || 0; return Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e4 ? Math.round(v / 1e3) + 'K' : baht(v); };
  const pct = (n, dp = 1) => (n == null ? '–' : Number(n).toFixed(dp) + '%');
  const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const thDay = (iso) => { if (!iso) return '–'; const d = new Date(String(iso).slice(0, 10) + 'T00:00:00'); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
  // DB times ("2026-12-19 17:15:00") are UTC with no zone marked; ISO strings with Z carry their own.
  const dbTime = (v) => { if (v === null || v === undefined || v === '') return null; let d; if (v instanceof Date || typeof v === 'number') d = new Date(v); else { const s = String(v).trim(); const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(s); d = new Date(m ? `${m[1]}T${m[2]}Z` : s.replace(' ', 'T')); } return Number.isNaN(d.getTime()) ? null : d; };
  const ago = (ts) => { const t = dbTime(ts); if (!t) return ''; const m = Math.round((Date.now() - t.getTime()) / 60000); return m < 1 ? 'เมื่อสักครู่' : m < 60 ? `${Math.max(m, 1)} นาทีที่แล้ว` : m < 1440 ? `${Math.round(m / 60)} ชม.ที่แล้ว` : `${Math.round(m / 1440)} วันที่แล้ว`; };
  const qs = (o) => { const p = new URLSearchParams(); Object.entries(o).forEach(([k, v]) => v != null && v !== '' && p.set(k, v)); const s = p.toString(); return s ? '?' + s : ''; };
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  async function api(path, { method = 'GET', body } = {}) {
    const sep = path.includes('?') ? '&' : '?';
    const url = '/api/v2' + path + (S.me && S.me.is_kss && S.companyId ? `${sep}company_id=${S.companyId}` : '');
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(S.me && S.me.is_kss ? { ...body, company_id: S.companyId } : body) : undefined, credentials: 'same-origin' });
    if (res.status === 401) { S.me = null; renderLogin(); throw new Error('กรุณาเข้าสู่ระบบ'); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `เกิดข้อผิดพลาด (${res.status})`);
    return j;
  }
  function toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }
  function killCharts() { S.charts.forEach((c) => c.destroy()); S.charts = []; }

  // ---------- login ----------
  function renderLogin(msg) {
    $app.className = '';
    $app.innerHTML = `<div class="login"><div class="card">
      <div class="logo" style="padding:0"><b>K</b><span>KSS Dashboard <small>2.0</small></span></div>
      <h1>เข้าสู่ระบบ</h1><div class="note">ใช้อีเมลและรหัสผ่านเดียวกับ KSS Dashboard</div>
      ${msg ? `<div class="err" style="margin-top:12px">${esc(msg)}</div>` : ''}
      <form id="lf"><label class="f">อีเมล<input type="email" name="email" required autocomplete="username"></label>
      <label class="f">รหัสผ่าน<input type="password" name="password" required autocomplete="current-password"></label>
      <button class="btn primary" type="submit">เข้าสู่ระบบ</button></form></div></div>`;
    document.getElementById('lf').onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: f.get('email'), password: f.get('password') }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return renderLogin(j.error === 'Invalid email or password' ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' : j.error || 'เข้าสู่ระบบไม่สำเร็จ');
      boot();
    };
  }

  // ---------- shell ----------
  const PAGES = [
    { key: 'home', label: 'หน้าแรก', ico: '◎' },
    { key: 'reports', label: 'รายงาน', ico: '▤' },
    { key: 'chase', label: 'งานค้าง', ico: '✓' },
    { key: 'line', label: 'ผู้ช่วย LINE', ico: '✦' },
    { key: 'setup', label: 'ตั้งค่า', ico: '⚙', admin: true },
  ];
  const route = () => { const h = (location.hash || '#/').replace(/^#\/?/, ''); const [page, ...rest] = h.split('/'); return { page: page || 'home', rest }; };

  function shell(page) {
    const me = S.me;
    const c = me.company;
    const nav = PAGES.filter((p) => !p.admin || me.can_admin).map((p) =>
      `<a href="#/${p.key === 'home' ? '' : p.key}" class="${p.key === page ? 'on' : ''}"><span class="ico">${p.ico}</span>${p.label}${p.key === 'chase' && S.openCount ? `<span class="badge">${S.openCount}</span>` : ''}</a>`).join('');
    const picker = me.is_kss ? `<select id="cpick" title="บริษัท">${(me.companies || []).map((x) => `<option value="${x.id}" ${x.id === S.companyId ? 'selected' : ''}>${esc(x.name)}${x.v2 ? ' · 2.0' : ''}</option>`).join('')}</select>` : '';
    $app.className = '';
    $app.innerHTML = `<div class="shell"><aside class="side">
      <div class="logo"><b>K</b><span>KSS Dashboard <small>2.0</small></span></div>
      <nav class="nav">${nav}</nav>
      <div class="side-foot">${picker}<div>${esc(c ? c.name : '')}${c && c.demo ? ' <span class="pill mute">ข้อมูลตัวอย่าง</span>' : ''}</div>
        <button id="theme">${document.documentElement.getAttribute('data-theme') === 'dark' ? '☀ โหมดสว่าง' : '☾ โหมดมืด'}</button>
        <button id="logout">ออกจากระบบ</button></div>
      </aside><main class="main" id="main"></main></div>`;
    const cp = document.getElementById('cpick');
    if (cp) cp.onchange = () => { S.companyId = Number(cp.value); localStorage.setItem('kss2-company', S.companyId); boot(); };
    document.getElementById('theme').onclick = () => {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (!document.documentElement.getAttribute('data-theme') && matchMedia('(prefers-color-scheme: dark)').matches);
      const next = dark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next); localStorage.setItem('kss2-theme', next); render();
    };
    document.getElementById('logout').onclick = async () => { await fetch('/api/auth/logout', { method: 'POST' }); renderLogin(); };
    return document.getElementById('main');
  }

  async function render() {
    if (!S.me) return;
    killCharts();
    const { page, rest } = route();
    if (!S.me.company) {
      const m = shell(page);
      m.innerHTML = `<div class="card empty">${S.me.is_kss ? 'เลือกบริษัทจากรายการด้านซ้ายก่อน' : 'บัญชีนี้ยังไม่ผูกกับบริษัท ติดต่อทีม KSS'}</div>`;
      return;
    }
    const m = shell(page);
    m.innerHTML = '<div class="note">กำลังโหลด…</div>';
    try {
      if (page === 'reports' && rest[0] === 'new' && S.me.can_admin) await pageAddReport(m, Number(rest[1]) || 0);
      else if (page === 'reports' && rest[1] === 'edit' && !S.me.can_admin) await pageBuilder(m, rest);
      else if (page === 'reports' && (rest[0] === 'build' || rest[1] === 'edit') && S.me.can_admin) await pageBuilder(m, rest);
      else if (page === 'reports') await pageReportList(m);
      else if (page === 'chase') await pageChase(m);
      else if (page === 'line' || page === 'bot') await pageLine(m);
      else if (page === 'setup' && S.me.can_admin) await pageSetup(m, rest);
      else await pageDash(m, page === 'd' ? rest : []);
    } catch (e) { m.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }

  // ---------- charts ----------
  function baseOpts({ yFmt = (v) => v, tooltip } = {}) {
    const grid = css('--grid'), t3 = css('--text-3'), t1 = css('--text');
    return {
      responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { backgroundColor: css('--surface'), titleColor: t1, bodyColor: t1, borderColor: css('--border'), borderWidth: 1, padding: 10, boxPadding: 4, usePointStyle: true, callbacks: tooltip || {} },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: t3, maxRotation: 0, autoSkipPadding: 14 }, border: { color: grid } },
        y: { grid: { color: grid }, border: { display: false }, ticks: { color: t3, callback: yFmt, maxTicksLimit: 5 }, beginAtZero: true },
      },
    };
  }
  function lineDs(label, data, color, extra = {}) {
    return { label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHoverBorderWidth: 2, pointHoverBorderColor: css('--surface'), tension: 0.25, ...extra };
  }
  function chart(canvas, cfg) { if (!window.Chart) return null; const c = new Chart(canvas, cfg); S.charts.push(c); return c; }

  const JOB_ICON = { receiving: '📦', short: '⚖', count: '📋', approval: '✍', price: '💸' };
  const JOB_NAME = { receiving: 'ยังไม่กดรับของ', short: 'รับของไม่ครบ', count: 'ยังไม่ส่งนับสต็อก', approval: 'PO รออนุมัติ', price: 'ราคาขึ้นผิดปกติ' };

  // ---------- report rendering (shared by dashboards and the builder) ----------
  const PAL = ['--s1', '--s2', '--s3', '--s4'];
  const seriesColor = (s, i) => (s.other ? css('--other') : css(PAL[i % PAL.length]));
  function fmtVal(v, unit, short) {
    if (v == null) return '–';
    if (unit === 'pct') return pct(v);
    if (unit === 'baht') return short ? bahtShort(v) : baht(v);
    return Math.round(Number(v)).toLocaleString('th-TH');
  }
  const unitWord = (unit) => (unit === 'baht' ? 'บาท' : unit === 'pct' ? '' : '');
  function timeLabel(iso, group) {
    if (group === 'month') { const d = String(iso); return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${String(Number(d.slice(0, 4)) + 543).slice(2)}`; }
    return group === 'week' ? `สัปดาห์ ${thDay(iso)}` : thDay(iso);
  }
  const TIME_GROUPS = ['day', 'week', 'month'];
  function rangeText(d) {
    if (d.now) return 'ตอนนี้';
    if (!d.from) return '';
    return d.from === d.to ? thDay(d.from) : `${thDay(d.from)} – ${thDay(d.to)}`;
  }
  // Which way is good: ยอดขายขึ้น ดี, ซื้อ÷ขาย / งานค้าง / ส่วนต่างนับสต็อก ลง ดี, ยอดซื้อไม่ตัดสิน
  function goodWay(spec) {
    if (spec.source === 'sales') return 1;
    if (spec.source === 'pvs' || spec.source === 'chase') return -1;
    return 0;
  }
  function legendHtml(series) {
    if (series.length < 2) return '';
    return `<div class="legend">${series.map((s, i) => `<span><i style="background:${seriesColor(s, i)}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  }
  function isEmpty(d) {
    if (d.spec.group === 'none') return d.total == null;
    return !d.series.length || d.series.every((s) => s.values.every((v) => v == null));
  }

  // Draws one report into el. Returns nothing; charts are tracked in S.charts.
  function drawReport(el, d) {
    const spec = d.spec, unit = d.measure.unit;
    const notes = (d.notes || []).length ? `<details class="rnotes"><summary>ตัวเลขนี้นับอย่างไร</summary><ul>${d.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : '';
    if (isEmpty(d)) {
      el.innerHTML = `<div class="empty">${spec.measure === 'avg_bill' || spec.measure === 'bills' ? 'ไฟล์ POS ยังไม่มีจำนวนบิล จึงคำนวณตัวนี้ไม่ได้' : 'ยังไม่มีข้อมูลในช่วงนี้'}</div>${notes}`;
      return;
    }
    if (spec.chart === 'kpi' || spec.group === 'none') {
      let chg = '';
      if (d.change != null) {
        const way = goodWay(spec);
        const flat = Math.abs(d.change) < 0.05;
        const cls = flat || !way ? 'flat' : (d.change > 0) === (way > 0) ? 'up' : 'down';
        chg = `<span class="chg ${cls}">${d.change > 0 ? '▲' : d.change < 0 ? '▼' : ''} ${Math.abs(d.change).toFixed(1)}${d.change_unit === 'pts' ? ' จุด' : '%'}</span> <span class="muted">เทียบ ${esc(rangeText(d.previous))}</span>`;
      } else if (d.previous && d.previous.partial) chg = '<span class="muted">ข้อมูลช่วงก่อนหน้ายังไม่ครบ จึงยังไม่เทียบ</span>';
      el.innerHTML = `<div class="kpi"><div class="val">${fmtVal(d.total, unit)}${unitWord(unit) ? `<small>${unitWord(unit)}</small>` : spec.source === 'chase' ? '<small>เรื่อง</small>' : ''}</div><div>${chg}</div></div>${notes}`;
      return;
    }
    const time = TIME_GROUPS.includes(spec.group);
    const labels = time ? d.labels.map((x) => timeLabel(x, spec.group)) : d.labels;
    const more = d.more ? `<div class="note" style="margin-top:6px">และอีก ${d.more} รายการ (ตั้งจำนวนที่แสดงได้ในรายงาน)</div>` : '';

    if (spec.chart === 'table') {
      const extra = d.extra ? ['ยอดซื้อ (บาท)', 'ยอดขาย (บาท)'] : [];
      const head = `<tr><th>${esc(d.group_label)}</th>${d.series.map((s) => `<th class="num">${esc(s.name)}${unit === 'baht' ? ' (บาท)' : ''}</th>`).join('')}${extra.map((h) => `<th class="num">${h}</th>`).join('')}</tr>`;
      const rows = labels.map((l, i) => `<tr><td>${esc(l)}${time && d.partial && d.partial[i] ? ' <span class="pill mute">ยังไม่ครบ</span>' : ''}</td>${d.series.map((s) => `<td class="num">${fmtVal(s.values[i], unit)}</td>`).join('')}${d.extra ? `<td class="num">${baht(d.extra[i].purchases)}</td><td class="num">${baht(d.extra[i].sales)}</td>` : ''}</tr>`).join('');
      el.innerHTML = `<div class="tw"><table class="t"><thead>${head}</thead><tbody>${rows}</tbody></table></div>${more}${notes}`;
      return;
    }
    if (spec.chart === 'hbar' && d.series.length === 1) {
      const vals = d.series[0].values;
      const max = Math.max(...vals.map((v) => Math.abs(v || 0))) || 1;
      const med = d.median;
      const rows = labels.map((l, i) => {
        const v = vals[i];
        const w = v == null ? 0 : Math.max(1, (Math.abs(v) / max) * 100);
        const tip = d.extra ? `ซื้อ ${baht(d.extra[i].purchases)} บาท · ขาย ${baht(d.extra[i].sales)} บาท` : `${l}: ${fmtVal(v, unit)}${unitWord(unit) ? ' ' + unitWord(unit) : ''}`;
        return `<div class="hrow" title="${esc(tip)}"><div class="hl">${esc(l)}</div><div class="track"><div class="fill${v < 0 ? ' neg' : ''}" style="width:${w}%"></div>${med != null ? `<div class="mark" style="left:${(med / max) * 100}%"></div>` : ''}</div><div class="hv">${fmtVal(v, unit)}</div></div>`;
      }).join('');
      el.innerHTML = `${med != null ? `<div class="note" style="margin-bottom:8px">ขีดเทาคือค่ากลางของทุกสาขา (${fmtVal(med, unit)})</div>` : ''}<div class="hbars">${rows}</div>${more}${notes}`;
      return;
    }
    // line / bar (and hbar with several series)
    const horizontal = spec.chart === 'hbar';
    const stack = spec.chart !== 'line' && d.series.length > 1 && unit !== 'pct' && spec.measure !== 'avg_bill';
    const partial = d.partial || [];
    el.innerHTML = `${legendHtml(d.series)}<div class="chart-box"><canvas></canvas></div>${partial.some(Boolean) ? '<div class="note">ช่วงสุดท้ายยังไม่ครบ จึงแสดงเป็นเส้นประหรือสีอ่อน</div>' : ''}${d.hidden_series ? `<div class="note">แสดง 4 อันดับแรก อีก ${d.hidden_series} รายการดูได้ในตาราง</div>` : ''}${more}${notes}`;
    const datasets = d.series.map((s, i) => {
      const c = seriesColor(s, i);
      if (spec.chart === 'line') {
        return lineDs(s.name, s.values, c, { pointRadius: labels.length <= 12 ? 3 : 0, spanGaps: false, segment: { borderDash: (ctx) => (partial[ctx.p1DataIndex] ? [5, 4] : undefined) } });
      }
      return { label: s.name, data: s.values, backgroundColor: s.values.map((_, j) => (partial[j] ? c + '66' : c)), borderColor: css('--surface'), borderWidth: stack ? { top: 2 } : 0, borderRadius: 4, borderSkipped: false, maxBarThickness: 36 };
    });
    const opts = baseOpts({
      yFmt: (v) => fmtVal(v, unit, true),
      tooltip: { label: (ctx) => ` ${ctx.dataset.label} ${fmtVal(horizontal ? ctx.parsed.x : ctx.parsed.y, unit)}${unitWord(unit) ? ' ' + unitWord(unit) : ''}` },
    });
    opts.plugins.legend.display = false;
    if (stack) { opts.scales.x.stacked = true; opts.scales.y.stacked = true; }
    if (horizontal) {
      opts.indexAxis = 'y';
      const x = opts.scales.x, y = opts.scales.y;
      opts.scales = { x: { ...y, ticks: { ...y.ticks, callback: (v) => fmtVal(v, unit, true) } }, y: { ...x, ticks: { ...x.ticks, callback: undefined } } };
      if (stack) { opts.scales.x.stacked = true; opts.scales.y.stacked = true; }
    }
    if (unit === 'pct' || spec.source === 'counts') opts.scales[horizontal ? 'x' : 'y'].beginAtZero = spec.source !== 'counts';
    chart(el.querySelector('canvas'), { type: spec.chart === 'line' ? 'line' : 'bar', data: { labels, datasets }, options: opts });
  }

  // ---------- dashboards (หน้าแรก) ----------
  async function setupLeft() {
    if (!S.me.can_admin || S.me.company.setup_done) return null;
    try {
      const v = await api('/setup');
      const st = v.steps;
      const left = [!st.fmh.done && 'เชื่อม FMH', !st.pos.done && 'เชื่อม POS', !st.line.done && 'เชื่อม LINE OA ของร้าน'].filter(Boolean);
      return left;
    } catch (e) { return null; }
  }
  async function pageDash(m, rest) {
    const id = Number(rest[0]) || 0;
    const f = S.dashFilter || (S.dashFilter = { range: '', from: '', to: '', outlets: [] });
    const [r, meta, left] = await Promise.all([
      api(`/dashboards/${id}` + qs({ range: f.range, from: f.range === 'custom' ? f.from : '', to: f.range === 'custom' ? f.to : '', outlets: f.outlets.join(',') })),
      S.meta ? Promise.resolve(S.meta) : api('/reports/meta').then((x) => (S.meta = x)),
      setupLeft(),
    ]);
    const d = r.dashboard;
    S.lastDash = d.id;
    const chaseItem = r.items.find((it) => it.data && it.data.spec.source === 'chase' && it.data.spec.measure === 'open' && it.data.spec.group === 'none');
    if (chaseItem) S.openCount = chaseItem.data.total;
    m = shell('home');
    const banner = left && left.length ? `<div class="card row between banner"><div><b>เหลืออีก ${left.length} ขั้นก็ใช้งานได้เต็มที่</b><div class="note">${left.join(' → ')}</div></div><a class="btn primary" href="#/setup">ตั้งค่าต่อ</a></div>` : '';
    const ranges = Object.entries(meta.ranges);
    const outletName = (oid) => (meta.outlets.find((o) => o.id === oid) || {}).name || '';
    m.innerHTML = `${banner}
      <div class="top"><div class="dtitle"><select id="dpick" aria-label="เลือกแดชบอร์ด">${r.dashboards.map((x) => `<option value="${x.id}" ${x.id === d.id ? 'selected' : ''}>${esc(x.name)}${x.is_default ? ' ★' : ''}</option>`).join('')}</select>
        ${S.me.can_admin ? `<details class="menu"><summary class="btn small ghost" aria-label="จัดการแดชบอร์ด">จัดการ ▾</summary><div class="menu-list">
          <button data-dact="new">สร้างแดชบอร์ดใหม่</button><button data-dact="copy">ทำสำเนาแดชบอร์ดนี้</button><button data-dact="rename">เปลี่ยนชื่อ</button>
          ${d.is_default ? '' : '<button data-dact="default">ตั้งเป็นหน้าแรก</button>'}${r.dashboards.length > 1 ? '<button data-dact="delete" class="danger">ลบแดชบอร์ดนี้</button>' : ''}</div></details>` : ''}</div>
        <div class="tools">${S.me.can_admin ? `<a class="btn primary" href="#/reports/new/${d.id}">+ เพิ่มรายงาน</a>` : ''}</div></div>
      <div class="filters">
        <label>ช่วงเวลา <select id="frange"><option value="">ตามที่ตั้งในแต่ละรายงาน</option>${ranges.map(([k, l]) => `<option value="${k}" ${f.range === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        ${f.range === 'custom' ? `<label>จาก <input type="date" id="ffrom" value="${esc(f.from)}"></label><label>ถึง <input type="date" id="fto" value="${esc(f.to)}"></label>` : ''}
        <details class="menu"><summary class="btn small">${f.outlets.length ? `สาขา: ${esc(f.outlets.map(outletName).join(', '))}` : 'ทุกสาขา'} ▾</summary><div class="menu-list">${meta.outlets.filter((o) => o.active !== false).map((o) => `<label class="row" style="gap:8px"><input type="checkbox" data-fout="${o.id}" ${f.outlets.includes(o.id) ? 'checked' : ''}> ${esc(o.name)}</label>`).join('')}<div class="row" style="gap:6px;margin-top:6px"><button id="fall">ทุกสาขา</button><button id="fapply" class="btn small primary">ใช้ตัวกรอง</button></div></div></details>
        ${f.range || f.outlets.length ? '<button class="btn small ghost" id="freset">ล้างตัวกรอง</button>' : ''}
      </div>
      ${r.items.length ? `<div class="dgrid">${r.items.map((it, i) => `<div class="card rcard size-${it.size}" data-i="${i}">
          <div class="rhead"><div><h2>${esc(it.name)}</h2><div class="hint">${it.data ? esc(rangeText(it.data)) : ''}</div></div>
          ${S.me.can_admin ? `<details class="menu"><summary class="btn small ghost" aria-label="ตัวเลือกรายงาน">⋯</summary><div class="menu-list right">
            <a href="#/reports/${it.report_id}/edit">แก้ไขรายงาน</a>
            <div class="menu-sizes">ขนาด ${['s', 'm', 'l'].map((z) => `<button data-size="${z}" class="${it.size === z ? 'on' : ''}">${{ s: 'เล็ก', m: 'กลาง', l: 'ใหญ่' }[z]}</button>`).join('')}</div>
            ${i > 0 ? '<button data-move="-1">เลื่อนไปก่อนหน้า</button>' : ''}${i < r.items.length - 1 ? '<button data-move="1">เลื่อนไปถัดไป</button>' : ''}
            <button data-remove class="danger">เอาออกจากแดชบอร์ดนี้</button></div></details>` : ''}</div>
          <div class="rbody"></div></div>`).join('')}</div>`
        : `<div class="card empty">แดชบอร์ดนี้ยังว่าง ${S.me.can_admin ? `<a href="#/reports/new/${d.id}">เพิ่มรายงานแรก</a>` : 'ผู้ดูแลของร้านเพิ่มรายงานได้'}</div>`}`;
    r.items.forEach((it, i) => {
      const body = m.querySelector(`[data-i="${i}"] .rbody`);
      if (it.error) body.innerHTML = `<div class="err">${esc(it.error)}</div>`;
      else drawReport(body, it.data);
    });
    // dashboard switch + manage
    m.querySelector('#dpick').onchange = (e) => { location.hash = `#/d/${e.target.value}`; };
    m.querySelectorAll('[data-dact]').forEach((b) => (b.onclick = async () => {
      const act = b.dataset.dact;
      try {
        if (act === 'new') { const n = prompt('ชื่อแดชบอร์ดใหม่', 'แดชบอร์ดใหม่'); if (!n) return; const x = await api('/dashboards', { method: 'POST', body: { name: n } }); location.hash = `#/d/${x.dashboard.id}`; }
        if (act === 'copy') { const x = await api('/dashboards', { method: 'POST', body: { name: `${d.name} (สำเนา)`, copy_of: d.id } }); toast('ทำสำเนาแล้ว'); location.hash = `#/d/${x.dashboard.id}`; }
        if (act === 'rename') { const n = prompt('ชื่อแดชบอร์ด', d.name); if (!n) return; await api(`/dashboards/${d.id}`, { method: 'PUT', body: { name: n } }); render(); }
        if (act === 'default') { await api(`/dashboards/${d.id}`, { method: 'PUT', body: { is_default: true } }); toast('ตั้งเป็นหน้าแรกแล้ว'); render(); }
        if (act === 'delete') { if (!confirm(`ลบแดชบอร์ด "${d.name}"? รายงานในนั้นยังอยู่ในหน้ารายงาน`)) return; await api(`/dashboards/${d.id}`, { method: 'DELETE' }); location.hash = '#/'; }
      } catch (e) { toast(e.message); }
    }));
    // filters
    const fr = m.querySelector('#frange');
    fr.onchange = () => { f.range = fr.value; if (f.range === 'custom' && !f.from) { const t = new Date(Date.now() - 86400000); f.to = t.toISOString().slice(0, 10); f.from = new Date(t.getTime() - 27 * 86400000).toISOString().slice(0, 10); } render(); };
    ['ffrom', 'fto'].forEach((k) => { const el = m.querySelector('#' + k); if (el) el.onchange = () => { f[k === 'ffrom' ? 'from' : 'to'] = el.value; render(); }; });
    const pick = () => [...m.querySelectorAll('[data-fout]')].filter((c) => c.checked).map((c) => Number(c.dataset.fout));
    const fap = m.querySelector('#fapply'); if (fap) fap.onclick = () => { f.outlets = pick(); render(); };
    const fa = m.querySelector('#fall'); if (fa) fa.onclick = () => { f.outlets = []; render(); };
    const rs = m.querySelector('#freset'); if (rs) rs.onclick = () => { S.dashFilter = null; render(); };
    // per-card actions
    const saveLayout = async (layout) => { try { await api(`/dashboards/${d.id}`, { method: 'PUT', body: { layout } }); render(); } catch (e) { toast(e.message); } };
    const layout = r.items.map((it) => ({ report_id: it.report_id, size: it.size }));
    m.querySelectorAll('.rcard').forEach((card) => {
      const i = Number(card.dataset.i);
      card.querySelectorAll('[data-size]').forEach((b) => (b.onclick = () => saveLayout(layout.map((x, j) => (j === i ? { ...x, size: b.dataset.size } : x)))));
      card.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => { const l = layout.slice(); const j = i + Number(b.dataset.move); [l[i], l[j]] = [l[j], l[i]]; saveLayout(l); }));
      const rm = card.querySelector('[data-remove]');
      if (rm) rm.onclick = () => saveLayout(layout.filter((_, j) => j !== i));
    });
  }

  // ---------- reports list ----------
  async function pageReportList(m) {
    const [{ reports }, meta, { dashboards }] = await Promise.all([api('/reports/saved'), S.meta ? Promise.resolve(S.meta) : api('/reports/meta').then((x) => (S.meta = x)), api('/dashboards')]);
    const q = (S.rq || '').toLowerCase();
    const shown = reports.filter((r) => !q || r.name.toLowerCase().includes(q));
    const dashOpts = dashboards.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    m.innerHTML = `<div class="top"><div><h1>รายงาน</h1><div class="sub">รายงานทั้งหมดของบริษัท รายงานหนึ่งวางได้หลายแดชบอร์ด${S.me.can_admin ? '' : ' ผู้ดูแลของร้านเป็นคนสร้างและแก้ไข'}</div></div>
      <div class="tools">${S.me.can_admin ? `<a class="btn primary" href="#/reports/new/${S.lastDash || ''}">+ สร้างรายงาน</a>` : ''}</div></div>
      <div class="card"><input type="search" id="rq" placeholder="ค้นหาชื่อรายงาน" value="${esc(S.rq || '')}" style="width:100%;max-width:320px;margin-bottom:10px">
      ${shown.length ? `<div class="tw"><table class="t"><thead><tr><th>ชื่อรายงาน</th><th>ข้อมูล</th><th>แสดงเป็น</th><th></th></tr></thead><tbody>${shown.map((r) => `<tr>
        <td><a href="#/reports/${r.id}/edit"><b>${esc(r.name)}</b></a></td>
        <td>${esc((meta.sources[r.spec.source] || {}).label || r.spec.source)}</td><td>${esc(meta.charts[r.spec.chart] || r.spec.chart)}</td>
        <td class="nowrap">${S.me.can_admin ? `<select data-add="${r.id}" aria-label="เพิ่มเข้าแดชบอร์ด"><option value="">เพิ่มเข้าแดชบอร์ด…</option>${dashOpts}</select>
          <button class="btn small ghost" data-del="${r.id}" data-name="${esc(r.name)}">ลบ</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty">ยังไม่มีรายงาน</div>'}</div>`;
    const rq = m.querySelector('#rq');
    rq.oninput = () => { S.rq = rq.value; clearTimeout(S.rqT); S.rqT = setTimeout(() => { render().then(() => { const x = document.getElementById('rq'); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }); }, 250); };
    m.querySelectorAll('[data-add]').forEach((s) => (s.onchange = async () => {
      if (!s.value) return;
      try { await api(`/dashboards/${s.value}/reports`, { method: 'POST', body: { report_id: Number(s.dataset.add) } }); toast('เพิ่มเข้าแดชบอร์ดแล้ว'); s.value = ''; } catch (e) { toast(e.message); }
    }));
    m.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      if (!confirm(`ลบรายงาน "${b.dataset.name}"? จะหายจากทุกแดชบอร์ดด้วย`)) return;
      try { await api(`/reports/saved/${b.dataset.del}`, { method: 'DELETE' }); toast('ลบแล้ว'); render(); } catch (e) { toast(e.message); }
    }));
  }

  // ---------- add report: library + builder ----------
  async function pageAddReport(m, dashId) {
    const meta = S.meta || (S.meta = await api('/reports/meta'));
    const { dashboards } = await api('/dashboards');
    const target = dashboards.find((x) => x.id === dashId) || dashboards.find((x) => x.is_default) || dashboards[0];
    m.innerHTML = `<div class="top"><div><a href="#/d/${target ? target.id : ''}" class="note back">← ${esc(target ? target.name : 'แดชบอร์ด')}</a><h1>เพิ่มรายงาน</h1><div class="sub">เลือกรายงานสำเร็จรูป หรือสร้างเองใน 3 ขั้น</div></div></div>
      <div class="lib">
        <a class="card lib-item custom" href="#/reports/build/${target ? target.id : ''}"><div class="ico">＋</div><h2>สร้างเอง</h2><p class="hint">เลือกข้อมูล วัดอะไร แบ่งตามอะไร แล้วดูตัวอย่างทันที</p></a>
        ${meta.templates.map((t, i) => `<div class="card lib-item"><div class="pill mute">${esc((meta.sources[t.spec.source] || {}).label || '')} · ${esc(meta.charts[t.spec.chart || (t.spec.group === 'none' ? 'kpi' : 'line')] || '')}</div><h2>${esc(t.name)}</h2>
          <div class="row" style="gap:6px;margin-top:auto"><button class="btn small primary" data-tpl="${i}">เพิ่ม</button><a class="btn small ghost" href="#/reports/build/${target ? target.id : ''}/${t.key}">ปรับก่อนเพิ่ม</a></div></div>`).join('')}
      </div>`;
    m.querySelectorAll('[data-tpl]').forEach((b) => (b.onclick = async () => {
      const t = meta.templates[Number(b.dataset.tpl)];
      b.disabled = true;
      try { await api('/reports/saved', { method: 'POST', body: { name: t.name, spec: t.spec, dashboard_id: target ? target.id : 0, size: t.size } }); toast(`เพิ่ม "${t.name}" แล้ว`); location.hash = `#/d/${target ? target.id : ''}`; } catch (e) { toast(e.message); b.disabled = false; }
    }));
  }

  function autoName(spec, meta) {
    const src = meta.sources[spec.source]; if (!src) return 'รายงานใหม่';
    const ms = src.measures[spec.measure] ? src.measures[spec.measure].label : '';
    const g = (src.groups.find((x) => x.key === spec.group) || {}).label || '';
    const b = spec.breakdown ? ` แยก${(src.breakdowns.find((x) => x.key === spec.breakdown) || {}).label || ''}` : '';
    const rg = !src.now && spec.range && spec.range !== 'custom' ? ` (${meta.ranges[spec.range]})` : '';
    return `${ms}${spec.group === 'none' ? '' : ' ' + (TIME_GROUPS.includes(spec.group) ? g : 'ตาม' + g)}${b}${rg}`.trim();
  }
  function chartsFor(group) { return group === 'none' ? ['kpi'] : TIME_GROUPS.includes(group) ? ['line', 'bar', 'table'] : ['hbar', 'bar', 'table']; }

  // rest: ['build', dashId?, templateKey?] or [reportId, 'edit']
  async function pageBuilder(m, rest) {
    const meta = S.meta || (S.meta = await api('/reports/meta'));
    const editing = rest[1] === 'edit' ? Number(rest[0]) : 0;
    let name = '', named = false, dashId = 0, spec;
    if (editing) {
      const { reports } = await api('/reports/saved');
      const r = reports.find((x) => x.id === editing);
      if (!r) { location.hash = '#/reports'; return; }
      spec = { ...r.spec }; name = r.name; named = true;
    } else {
      dashId = Number(rest[1]) || 0;
      const t = meta.templates.find((x) => x.key === rest[2]);
      spec = t ? { ...t.spec } : { source: 'purchases', measure: 'spend', group: 'week', chart: 'bar', range: 'last8w' };
      if (t) { name = t.name; named = true; }
    }
    spec.outlets = spec.outlets || [];
    const { dashboards } = await api('/dashboards');
    m.innerHTML = `<div class="top"><div><a href="${editing ? '#/reports' : `#/reports/new/${dashId}`}" class="note back">← กลับ</a><h1>${!S.me.can_admin ? 'ดูรายงาน' : editing ? 'แก้ไขรายงาน' : 'สร้างรายงาน'}</h1></div></div>
      <div class="builder"><form class="card bform" id="bf" autocomplete="off"></form>
        <div class="card bprev"><input type="text" id="bname" class="bname" maxlength="80" aria-label="ชื่อรายงาน"><div class="hint" id="brange"></div><div id="bout" class="rbody"></div></div></div>`;
    const form = m.querySelector('#bf'), out = m.querySelector('#bout'), nameEl = m.querySelector('#bname');
    nameEl.oninput = () => { named = true; name = nameEl.value; };
    let seq = 0;
    const preview = async () => {
      const my = ++seq;
      out.innerHTML = '<div class="note">กำลังคำนวณ…</div>';
      try {
        const d = await api('/reports/run', { method: 'POST', body: { spec } });
        if (my !== seq) return;
        killCharts(); drawReport(out, d);
        m.querySelector('#brange').textContent = rangeText(d);
      } catch (e) { if (my === seq) out.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    };
    const draw = () => {
      const src = meta.sources[spec.source];
      if (!src.measures[spec.measure]) spec.measure = Object.keys(src.measures)[0];
      if (!src.groups.some((g) => g.key === spec.group)) spec.group = src.groups[0].key;
      const brOk = TIME_GROUPS.includes(spec.group) && (src.breakdowns || []).length;
      if (!brOk || !src.breakdowns.some((b) => b.key === spec.breakdown)) spec.breakdown = null;
      const charts = chartsFor(spec.group);
      if (!charts.includes(spec.chart)) spec.chart = charts[0];
      if (!named) { name = autoName(spec, meta); }
      nameEl.value = name;
      const chip = (k, v, l, cur) => `<button type="button" class="chip ${String(cur) === String(v) ? 'on' : ''}" data-k="${k}" data-v="${esc(v)}">${esc(l)}</button>`;
      form.innerHTML = `
        <div class="bstep"><div class="bn">1</div><div><div class="bl">ข้อมูล</div><div class="chips">${Object.entries(meta.sources).map(([k, s]) => chip('source', k, s.label, spec.source)).join('')}</div><div class="note">${esc(src.about || '')}</div></div></div>
        <div class="bstep"><div class="bn">2</div><div><div class="bl">วัดอะไร</div><div class="chips">${Object.entries(src.measures).map(([k, x]) => chip('measure', k, x.label, spec.measure)).join('')}</div></div></div>
        <div class="bstep"><div class="bn">3</div><div><div class="bl">แบ่งตาม</div><div class="chips">${src.groups.map((g) => chip('group', g.key, g.key === 'none' ? 'ตัวเลขเดียว' : g.label, spec.group)).join('')}</div>
          ${brOk ? `<label class="f">แยกสีตาม (ไม่บังคับ)<select data-sel="breakdown"><option value="">ไม่แยก</option>${src.breakdowns.map((b) => `<option value="${b.key}" ${spec.breakdown === b.key ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select></label>` : ''}
          ${!TIME_GROUPS.includes(spec.group) && spec.group !== 'none' ? `<label class="f">แสดงกี่อันดับ<select data-sel="limit">${[5, 10, 15, 20, 50].map((n) => `<option value="${n}" ${Number(spec.limit || 10) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}</div></div>
        <details class="bmore" ${spec.chart !== charts[0] || spec.outlets.length || spec.channel || spec.range === 'custom' ? 'open' : ''}><summary>ปรับเพิ่ม: รูปแบบ ช่วงเวลา สาขา</summary>
          ${charts.length > 1 ? `<div class="bl">แสดงเป็น</div><div class="chips">${charts.map((c) => chip('chart', c, meta.charts[c], spec.chart)).join('')}</div>` : ''}
          ${src.now ? '<div class="note">ข้อมูลนี้เป็นสถานะตอนนี้ ไม่มีช่วงเวลา</div>' : `<label class="f">ช่วงเวลา<select data-sel="range">${Object.entries(meta.ranges).map(([k, l]) => `<option value="${k}" ${spec.range === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
          ${spec.range === 'custom' ? `<div class="row"><label class="f">จาก<input type="date" data-sel="from" value="${esc(spec.from || '')}"></label><label class="f">ถึง<input type="date" data-sel="to" value="${esc(spec.to || '')}"></label></div>` : ''}`}
          ${spec.source === 'purchases' ? `<label class="f">ซื้อจาก<select data-sel="channel"><option value="">ทั้งหมด</option><option value="supplier" ${spec.channel === 'supplier' ? 'selected' : ''}>ซัพพลายเออร์</option><option value="ck" ${spec.channel === 'ck' ? 'selected' : ''}>ครัวกลาง</option></select></label>` : ''}
          <div class="bl">สาขา</div><div class="chips">${chip('outlets', '', 'ทุกสาขา', spec.outlets.length ? 'x' : '')}${meta.outlets.filter((o) => o.active !== false).map((o) => `<button type="button" class="chip ${spec.outlets.includes(o.id) ? 'on' : ''}" data-out="${o.id}">${esc(o.name)}</button>`).join('')}</div>
        </details>
        <div class="bsave">${editing ? '' : `<label class="f">วางในแดชบอร์ด<select id="bdash">${dashboards.map((x) => `<option value="${x.id}" ${x.id === dashId || (!dashId && x.is_default) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}<option value="-1">ไม่วาง (เก็บไว้ในหน้ารายงาน)</option></select></label>`}
          ${S.me.can_admin ? `<div class="row"><button class="btn primary" type="submit">${editing ? 'บันทึก' : 'บันทึกรายงาน'}</button>${editing ? '<button type="button" class="btn ghost" id="bcopy">บันทึกเป็นรายงานใหม่</button>' : ''}</div>` : '<div class="note">ดูและลองปรับตัวอย่างได้ ผู้ดูแลของร้านเท่านั้นที่บันทึกการแก้ไขได้</div>'}</div>`;
      form.querySelectorAll('[data-k]').forEach((b) => (b.onclick = () => {
        const k = b.dataset.k, v = b.dataset.v;
        if (k === 'outlets') spec.outlets = [];
        else spec[k] = v;
        if (k === 'source') { spec.measure = ''; spec.breakdown = null; spec.channel = null; }
        draw(); preview();
      }));
      form.querySelectorAll('[data-out]').forEach((b) => (b.onclick = () => { const id = Number(b.dataset.out); spec.outlets = spec.outlets.includes(id) ? spec.outlets.filter((x) => x !== id) : [...spec.outlets, id]; draw(); preview(); }));
      form.querySelectorAll('[data-sel]').forEach((s) => (s.onchange = () => {
        const k = s.dataset.sel;
        spec[k] = k === 'limit' ? Number(s.value) : s.value || null;
        if (k === 'range' && s.value === 'custom' && !spec.from) { const t = new Date(Date.now() - 86400000); spec.to = t.toISOString().slice(0, 10); spec.from = new Date(t.getTime() - 27 * 86400000).toISOString().slice(0, 10); }
        draw(); preview();
      }));
      const save = async (asNew) => {
        const body = { name: nameEl.value.trim() || autoName(spec, meta), spec };
        try {
          if (editing && !asNew) { await api(`/reports/saved/${editing}`, { method: 'PUT', body }); toast('บันทึกแล้ว'); history.back(); return; }
          const bd = document.getElementById('bdash');
          const target = bd ? Number(bd.value) : -1;
          if (target > 0) body.dashboard_id = target;
          await api('/reports/saved', { method: 'POST', body: { ...body, size: spec.group === 'none' ? 's' : TIME_GROUPS.includes(spec.group) ? 'l' : 'm' } });
          toast('บันทึกแล้ว');
          location.hash = target > 0 ? `#/d/${target}` : '#/reports';
        } catch (e) { toast(e.message); }
      };
      form.onsubmit = (e) => { e.preventDefault(); if (S.me.can_admin) save(false); };
      const cp = form.querySelector('#bcopy'); if (cp) cp.onclick = () => save(true);
    };
    draw(); preview();
  }

  // ---------- chase ----------
  async function pageChase(m) {
    const st = S.chase || (S.chase = { tab: 'open', job: '' });
    const { items } = await api('/chase' + qs({ status: st.tab === 'closed' ? 'closed' : '' }));
    if (st.tab === 'open') S.openCount = items.length;
    shell('chase'); m = document.getElementById('main');
    const counts = {};
    items.forEach((i) => (counts[i.job] = (counts[i.job] || 0) + 1));
    const shown = st.job ? items.filter((i) => i.job === st.job) : items;
    m.innerHTML = `<div class="top"><div><h1>งานค้าง</h1><div class="sub">เรื่องที่ผู้ช่วยกำลังตามในกลุ่ม LINE · ปิดเองเมื่อข้อมูลใน FMH อัปเดต</div></div>
      <div class="tools"><div class="seg" id="tab"><button data-v="open" class="${st.tab === 'open' ? 'on' : ''}">ยังไม่เสร็จ</button><button data-v="closed" class="${st.tab === 'closed' ? 'on' : ''}">ปิดแล้ว</button></div>
      ${S.me.can_admin ? '<button class="btn" id="resync">อ่านข้อมูลใหม่</button>' : ''}</div></div>
      ${st.tab === 'open' ? `<div class="jobchips"><button class="btn small ${!st.job ? 'primary' : ''}" data-job="">ทั้งหมด ${items.length}</button>${Object.keys(JOB_NAME).filter((k) => counts[k]).map((k) => `<button class="btn small ${st.job === k ? 'primary' : ''}" data-job="${k}">${JOB_ICON[k]} ${JOB_NAME[k]} ${counts[k]}</button>`).join('')}</div>` : ''}
      <div class="card">${shown.length ? shown.map((i) => issueHtml(i, st.tab)).join('') : `<div class="empty">${st.tab === 'open' ? 'ไม่มีงานค้าง' : 'ยังไม่มีเรื่องที่ปิด'}</div>`}</div>`;
    m.querySelectorAll('#tab button').forEach((b) => (b.onclick = () => { st.tab = b.dataset.v; st.job = ''; render(); }));
    m.querySelectorAll('[data-job]').forEach((b) => (b.onclick = () => { st.job = b.dataset.job; render(); }));
    const rs = document.getElementById('resync');
    if (rs) rs.onclick = async () => { rs.disabled = true; rs.textContent = 'กำลังอ่าน…'; try { await api('/sync', { method: 'POST' }); toast('อ่านข้อมูลใหม่แล้ว'); render(); } catch (e) { toast(e.message); rs.disabled = false; } };
    m.querySelectorAll('[data-note]').forEach((b) => (b.onclick = async () => {
      const id = b.dataset.note, done = b.dataset.done === '1';
      const note = done ? (prompt('ปิดเรื่องนี้ ใส่หมายเหตุ (ไม่ใส่ก็ได้)') ?? null) : prompt('จดอะไรไว้ (บอทจะไม่ตามเรื่องนี้จนถึงพรุ่งนี้)');
      if (note === null || (!done && !note.trim())) return;
      try { await api(`/chase/${id}/note`, { method: 'POST', body: { note, done } }); toast(done ? 'ปิดเรื่องแล้ว' : 'จดไว้แล้ว'); render(); } catch (e) { toast(e.message); }
    }));
  }
  function issueHtml(i, tab) {
    const manual = i.job === 'short' || i.job === 'price';
    const meta = [
      `<span class="pill mute">${JOB_ICON[i.job] || ''} ${esc(i.job_label)}</span>`,
      i.outlet_name ? `<span class="pill mute">${esc(i.outlet_name)}</span>` : '',
      tab === 'open' && i.escalated_at ? '<span class="pill bad">แจ้งหัวหน้าแล้ว</span>' : '',
      tab === 'open' && i.chase_count ? `<span class="pill warn">ตามแล้ว ${i.chase_count} ครั้ง</span>` : '',
      tab === 'open' ? `<span class="pill mute">เจอ ${ago(i.first_seen_at)}</span>` : `<span class="pill good">ปิด ${ago(i.closed_at)}</span>`,
    ].join('');
    const note = i.last_note ? `<div class="t2">💬 ${esc(i.last_note_by || '')}: ${esc(i.last_note)}</div>` : tab !== 'open' && i.closed_note ? `<div class="t2">${esc(i.closed_note)}</div>` : '';
    const acts = tab === 'open' ? `<div class="row" style="gap:6px">${manual ? `<button class="btn small" data-note="${i.id}" data-done="1">ปิดเรื่อง</button>` : ''}<button class="btn small ghost" data-note="${i.id}" data-done="0">จดเหตุผล</button></div>` : '';
    return `<div class="issue"><div class="no">#${i.id}</div><div><div class="t1">${esc(i.title)}</div>${i.detail ? `<div class="t2">${esc(i.detail)}</div>` : ''}${note}<div class="meta">${meta}</div></div>${acts}</div>`;
  }


  // ---------- ผู้ช่วย LINE (the customer's own LINE OA) ----------
  const qrImg = (url) => { if (!url || !window.qrcode) return ''; const q = qrcode(0, 'M'); q.addData(url); q.make(); return `<div class="qr"><img alt="QR เพิ่มเพื่อน LINE OA" src="${q.createDataURL(5, 0)}"></div>`; };
  async function copyText(t) { try { await navigator.clipboard.writeText(t); toast('คัดลอกแล้ว'); } catch (e) { prompt('คัดลอกข้อความนี้', t); } }

  async function pageLine(m) {
    const can = S.me.can_admin;
    const [r, conn, setup] = await Promise.all([api('/settings'), can ? api('/line/connector') : Promise.resolve(null), can ? api('/setup') : Promise.resolve(null)]);
    const s = r.settings;
    const name = (conn && conn.connected && (conn.bot.display_name || conn.bot.name)) || s.bot_name || 'ผู้ช่วย';
    const ai = conn && conn.connected ? conn.ai : null;
    const st = S.lineUi || (S.lineUi = {});
    m.innerHTML = `<div class="top"><div><h1>ผู้ช่วย LINE</h1><div class="sub">ใช้ LINE OA ของร้านคุณเองเป็นผู้ช่วย ส่งข้อความตามงานในกลุ่ม และตอบคำถามเรื่องตัวเลข</div></div>
      <div class="tools">${conn && conn.connected ? `<span class="pill good">● เชื่อม ${esc(name)} แล้ว</span>` : can ? '<span class="pill warn">ยังไม่ได้เชื่อม LINE OA</span>' : ''}</div></div>
      ${can ? `<div class="card" id="cConn"></div><div class="card" id="cGroups"></div><div class="card" id="cAi"></div>` : ''}
      <div class="grid g2">
        <div class="card"><h2>ลองถาม${esc(name)}</h2><p class="hint">ถามแบบเดียวกับในกลุ่ม LINE ตอบจากข้อมูลของบริษัทนี้เท่านั้น</p>
          <form class="ask" id="askf"><input type="text" name="q" placeholder="เช่น สาขาไหนซื้อเกินยอดขายมากที่สุดสัปดาห์นี้"><button class="btn primary">ถาม</button></form>
          <div id="ans"></div>
          ${!can ? (r.ai_ready ? '' : '<div class="note" style="margin-top:12px">ร้านยังไม่ได้ตั้ง AI จึงยังตอบคำถามเรื่องตัวเลขไม่ได้ ผู้ดูแลของร้านตั้งได้ที่หน้านี้</div>') : ai && ai.provider !== 'none' ? '<div class="note" style="margin-top:12px">ใช้ AI key ของบริษัทเอง ค่าใช้จ่าย AI เรียกเก็บจากผู้ให้บริการ AI โดยตรง</div>' : ai ? '<div class="note" style="margin-top:12px">ยังไม่ได้ใส่ AI จึงตอบด้วยข้อความตั้งต้น</div>' : '<div class="note" style="margin-top:12px">ยังไม่ได้เชื่อม LINE OA และ AI ของร้าน จึงยังตอบคำถามไม่ได้</div>'}</div>
        <div class="card" id="cJobs"></div></div>
      <div class="card" style="margin-top:16px"><h2>คำสั่งในกลุ่ม LINE</h2><div class="tw">
        <table class="t"><tr><td><b>ลงทะเบียน</b></td><td>บอกว่าตัวเองดูแลเรื่องไหน (ผู้จัดการสาขา จัดซื้อ ผู้อนุมัติ PO หัวหน้า)</td></tr>
        <tr><td><b>งานค้าง</b></td><td>ดูเรื่องที่ยังไม่เสร็จของกลุ่มนี้</td></tr>
        <tr><td><b>#เลข ข้อความ</b></td><td>ตอบเรื่องที่ตาม เช่น "#12 เรียบร้อย" หรือ "#12 ซัพแจ้งส่งพรุ่งนี้"</td></tr>
        <tr><td><b>ทีม</b></td><td>ดูว่าใครดูแลอะไร</td></tr>
        <tr><td><b>ตั้งกลุ่ม</b></td><td>บอกว่ากลุ่มนี้รวมทุกสาขา หรือเป็นของสาขาไหน</td></tr>
        <tr><td><b>@${esc(name)} คำถาม</b></td><td>ถามเรื่องตัวเลข เช่น ยอดซื้อหมูสัปดาห์นี้</td></tr></table></div></div>`;

    document.getElementById('askf').onsubmit = async (e) => {
      e.preventDefault();
      const q = e.target.q.value.trim(); if (!q) return;
      const box = document.getElementById('ans'); box.innerHTML = `<div class="answer">${esc(name)}กำลังดูข้อมูล…</div>`;
      try { const a = await api('/ask', { method: 'POST', body: { question: q } }); box.innerHTML = `<div class="answer">${esc(a.answer)}</div>`; } catch (err) { box.innerHTML = `<div class="err" style="margin-top:12px">${esc(err.message)}</div>`; }
    };
    jobsCard(document.getElementById('cJobs'), r, can);
    if (!can) return;

    // 1. connect the OA
    const cc = document.getElementById('cConn');
    const b = conn.connected ? conn.bot : null;
    const connForm = `<form id="connf" class="stack" style="gap:10px;max-width:520px">
        <label class="f">Channel secret<input type="password" name="channel_secret" autocomplete="off" required placeholder="${b ? `บันทึกไว้แล้ว ${esc(b.secret_hint)}` : 'อยู่ในแท็บ Basic settings'}"></label>
        <label class="f">Channel access token (long-lived)<input type="password" name="access_token" autocomplete="off" required placeholder="${b ? `บันทึกไว้แล้ว ${esc(b.token_hint)}` : 'อยู่ในแท็บ Messaging API กด Issue'}"></label>
        <div class="row"><button class="btn primary">${b ? 'บันทึกคีย์ใหม่' : 'เชื่อม LINE OA'}</button>${b ? '<button type="button" class="btn ghost" id="connCancel">ยกเลิก</button>' : ''}</div>
        <div class="note">คีย์ถูกเก็บแบบเข้ารหัส หลังบันทึกจะเห็นแค่ตัวท้ายไม่กี่ตัว</div></form>`;
    if (!b) {
      cc.innerHTML = `<h2>1. เชื่อม LINE OA ของร้าน</h2>
        <div class="grid g2" style="align-items:start"><ol class="howto">
          <li>เปิด <b>LINE Developers Console</b> แล้วเข้าสู่ระบบด้วยบัญชีที่ดูแล LINE OA ของร้าน</li>
          <li>เลือก Provider แล้วเลือก channel แบบ <b>Messaging API</b> ของ OA นี้ (ถ้ายังไม่มี ให้เปิดใช้ Messaging API ใน LINE Official Account Manager ก่อน)</li>
          <li>แท็บ <b>Basic settings</b>: คัดลอก <b>Channel secret</b></li>
          <li>แท็บ <b>Messaging API</b>: กด Issue ที่ <b>Channel access token</b> แล้วคัดลอก</li>
          <li>วาง Channel secret และ Channel access token ในสองช่องนี้ แล้วกดเชื่อม</li></ol>${connForm}</div>`;
    } else {
      const lastOk = !!b.last_event_at;
      cc.innerHTML = `<div class="row between"><h2>1. LINE OA ของร้าน</h2>${lastOk ? `<span class="pill good">LINE ส่งข้อมูลมาล่าสุด ${ago(b.last_event_at)}</span>` : '<span class="pill warn">ยังไม่มีข้อมูลจาก LINE ทำขั้น webhook ด้านล่าง</span>'}</div>
        <div class="fields"><div><div class="lbl">ชื่อ OA</div><b>${esc(b.display_name || b.name)}</b>${b.basic_id ? ` <span class="note">${esc(b.basic_id)}</span>` : ''}</div>
          <div><div class="lbl">ข้อความฟรีต่อเดือน</div><b>${b.monthly_quota ? baht(b.monthly_quota) : 'ไม่จำกัด'}</b></div>
          <div><div class="lbl">กลุ่มที่อยู่</div><b>${b.groups}</b></div></div>
        ${b.last_event_note ? `<div class="note" style="margin-top:6px">${esc(b.last_event_note)}</div>` : ''}
        <h2 style="margin-top:16px">ตั้งค่า webhook (ทำครั้งเดียว)</h2>
        <ol class="howto"><li>คัดลอก Webhook URL นี้ <div class="copyrow"><code id="wh">${esc(b.webhook_url)}</code><button class="btn small" id="whcopy">คัดลอก</button></div></li>
          <li>LINE Developers Console แท็บ <b>Messaging API</b>: วางที่ <b>Webhook URL</b> กด Verify แล้วเปิด <b>Use webhook</b></li>
          <li>เปิด <b>Allow bot to join group chats</b></li>
          <li>ใน LINE Official Account Manager ปิด <b>Auto-reply messages</b> และ <b>Greeting messages</b> ไม่ให้ OA ตอบซ้อน</li></ol>
        <div class="row" style="margin-top:12px"><button class="btn" id="connEdit">เปลี่ยนคีย์</button><button class="btn ghost danger" id="connDel">ยกเลิกการเชื่อม</button></div>
        <div id="connEditBox" style="margin-top:12px"></div>`;
      document.getElementById('whcopy').onclick = () => copyText(b.webhook_url);
      document.getElementById('connEdit').onclick = () => { document.getElementById('connEditBox').innerHTML = connForm; wireConn(); document.getElementById('connCancel').onclick = () => { document.getElementById('connEditBox').innerHTML = ''; }; };
      document.getElementById('connDel').onclick = async () => {
        if (!confirm(`ยกเลิกการเชื่อม ${b.display_name || b.name}? ผู้ช่วยจะหยุดส่งข้อความในทุกกลุ่ม (ไม่ได้ลบ OA ของร้าน)`)) return;
        try { await api('/line/connector', { method: 'DELETE' }); toast('ยกเลิกการเชื่อมแล้ว'); render(); } catch (e) { toast(e.message); }
      };
    }
    function wireConn() {
      const f = document.getElementById('connf'); if (!f) return;
      f.onsubmit = async (e) => {
        e.preventDefault();
        const btn = f.querySelector('button.primary'); btn.disabled = true; btn.textContent = 'กำลังตรวจกับ LINE…';
        try { await api('/line/connector', { method: 'POST', body: { channel_secret: f.channel_secret.value.trim(), access_token: f.access_token.value.trim() } }); toast('เชื่อม LINE OA แล้ว'); render(); } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = 'ลองอีกครั้ง'; }
      };
    }
    wireConn();

    // 2. groups
    const cg = document.getElementById('cGroups');
    const groups = setup.steps.line.groups;
    const outlets = setup.outlets.filter((o) => o.active);
    if (!b) cg.innerHTML = '<h2>2. เชิญ OA เข้ากลุ่ม LINE</h2><div class="note">ทำได้หลังเชื่อม LINE OA</div>';
    else {
      const rows = groups.map((g) => {
        const own = g.bot_id === b.id;
        const regs = setup.members.filter((x) => x.line_group_id === g.id && x.role);
        return `<tr><td><b>${esc(g.label)}</b><div class="note">${regs.length} คนลงทะเบียน${g.members ? ` จาก ${g.members} คน` : ''}${g.enabled ? '' : ' · <b>รอเปิดใช้</b>'}</div></td>
          <td><select data-gmode="${g.id}" aria-label="กลุ่มนี้ของ"><option value="all" ${g.mode !== 'outlet' ? 'selected' : ''}>รวมทุกสาขา</option>${outlets.map((o) => `<option value="${o.id}" ${g.mode === 'outlet' && g.outlet_id === o.id ? 'selected' : ''}>เฉพาะ ${esc(o.name)}</option>`).join('')}</select></td>
          <td>${regs.map((x) => `<span class="pill mute" style="margin:2px">${esc(x.display_name || 'ไม่ทราบชื่อ')} · ${ROLE[x.role]}</span>`).join('') || '<span class="note">ให้ทุกคนพิมพ์ "ลงทะเบียน" ในกลุ่ม</span>'}</td>
          <td>${own ? (g.enabled ? `<div class="row" style="gap:6px"><button class="btn small" data-gtest="${g.id}">ส่งข้อความทดสอบ</button><button class="btn small ghost" data-gon="${g.id}" data-v="0">ปิดใช้</button></div>` : `<button class="btn small primary" data-gon="${g.id}" data-v="1">เปิดใช้กลุ่มนี้</button>`) : ''}</td></tr>`;
      }).join('');
      cg.innerHTML = `<h2>2. เชิญ OA เข้ากลุ่ม LINE</h2>
        <div class="grid g32" style="align-items:start"><ol class="howto">
          <li>เพิ่ม <b>${esc(b.display_name || b.name)}</b> เป็นเพื่อน (สแกน QR${b.basic_id ? ` หรือค้นหา ${esc(b.basic_id)}` : ''})</li>
          <li>เชิญ OA เข้ากลุ่ม LINE จะเป็นกลุ่มผู้จัดการทุกสาขา หรือกลุ่มของแต่ละสาขาก็ได้ ระบบผูกกลุ่มให้เอง ไม่ต้องพิมพ์รหัส</li>
          <li>กลุ่มใหม่จะขึ้นด้านล่างแบบ <b>รอเปิดใช้</b> เลือกว่ากลุ่มนี้รวมทุกสาขาหรือเป็นของสาขาไหน แล้วกด <b>เปิดใช้กลุ่มนี้</b> (กลุ่มที่ยังไม่เปิดจะไม่เห็นตัวเลขและไม่ถูกตามงาน)</li>
          <li>ทุกคนในกลุ่มพิมพ์ <b>ลงทะเบียน</b> แล้วแตะเลือกว่าดูแลเรื่องไหน ครั้งเดียวพอ</li></ol>
          <div class="stack" style="align-items:center;gap:8px">${b.friend_url ? `${qrImg(b.friend_url)}<a class="btn small" href="${esc(b.friend_url)}" target="_blank" rel="noopener">เปิดลิงก์เพิ่มเพื่อน</a>` : '<div class="note">LINE ยังไม่ส่ง Basic ID ของ OA มา ค้นหาชื่อ OA ในแอป LINE แทนได้</div>'}</div></div>
        ${groups.length ? `<div class="tw" style="margin-top:12px"><table class="t"><thead><tr><th>กลุ่ม</th><th>กลุ่มนี้ของ</th><th>คนที่ลงทะเบียน</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">ยังไม่มีกลุ่ม พอเชิญ OA เข้ากลุ่มแล้ว กลุ่มจะขึ้นที่นี่</div>'}
        <div class="row" style="margin-top:10px"><button class="btn small ghost" id="greload">โหลดรายชื่อกลุ่มใหม่</button></div>`;
      cg.querySelectorAll('[data-gmode]').forEach((sel) => (sel.onchange = async () => {
        const val = sel.value;
        try { await api(`/line/groups/${sel.dataset.gmode}`, { method: 'PUT', body: val === 'all' ? { mode: 'all' } : { mode: 'outlet', outlet_id: Number(val) } }); toast('บันทึกแล้ว'); } catch (e) { toast(e.message); }
      }));
      cg.querySelectorAll('[data-gon]').forEach((bt) => (bt.onclick = async () => { bt.disabled = true; try { await api(`/line/groups/${bt.dataset.gon}`, { method: 'PUT', body: { enabled: bt.dataset.v === '1' } }); toast(bt.dataset.v === '1' ? 'เปิดใช้กลุ่มแล้ว' : 'ปิดใช้กลุ่มแล้ว'); render(); } catch (e) { toast(e.message); bt.disabled = false; } }));
      cg.querySelectorAll('[data-gtest]').forEach((bt) => (bt.onclick = async () => { bt.disabled = true; try { await api(`/line/groups/${bt.dataset.gtest}/test`, { method: 'POST', body: {} }); toast('ส่งข้อความทดสอบแล้ว ดูในกลุ่ม LINE'); } catch (e) { toast(e.message); } bt.disabled = false; }));
      document.getElementById('greload').onclick = () => render();
    }

    // 3. AI brain
    const ca = document.getElementById('cAi');
    if (!b) { ca.innerHTML = '<h2>3. AI ที่ใช้ตอบคำถาม</h2><div class="note">ทำได้หลังเชื่อม LINE OA</div>'; return; }
    const prov = st.provider || ai.provider;
    const P = conn.providers[prov];
    const sameProv = prov === ai.provider;
    const models = P.models || [];
    const curModel = sameProv && ai.model ? ai.model : models[0] || '';
    ca.innerHTML = `<div class="row between"><h2>3. AI ที่ใช้ตอบคำถาม</h2>${ai.provider === 'none' ? '<span class="pill mute">ไม่ใช้ AI</span>' : `<span class="pill good">${esc(conn.providers[ai.provider].label)}</span>`}</div>
      <p class="hint">เลือก AI ที่บริษัทใช้อยู่แล้วและใส่ API key ของบริษัทเอง ถ้าไม่ใส่ ผู้ช่วยยังตามงานได้ปกติ และตอบคำถามด้วยข้อความตั้งต้นด้านล่าง</p>
      <p class="hint">AI ตอบจากข้อมูลใน KSS Dashboard ของบริษัทนี้เท่านั้น และเปิดรายงานที่ทีมบันทึกไว้ได้ กลุ่ม LINE ที่ผูกกับสาขาเดียวจะเห็นเฉพาะตัวเลขของสาขานั้น ตัวเลขที่ใช้ตอบจะส่งไปให้ผู้ให้บริการ AI ที่เลือกไว้ประมวลผล</p>
      <form id="aif" class="stack" style="gap:12px;max-width:620px" autocomplete="off">
        <div class="seg" id="aiprov">${Object.entries(conn.providers).map(([k, p]) => `<button type="button" data-v="${k}" class="${k === prov ? 'on' : ''}">${esc(k === 'none' ? 'ไม่ใช้ AI' : p.label)}</button>`).join('')}</div>
        ${prov !== 'none' ? `
          <label class="f">API key<input type="password" name="api_key" autocomplete="off" placeholder="${sameProv && ai.has_key ? `บันทึกไว้แล้ว ${esc(ai.key_hint)} ใส่ใหม่เพื่อเปลี่ยน` : esc(P.key_hint || '')}"></label>
          <div class="note">ขอ key ได้ที่ <a href="${esc(P.key_url)}" target="_blank" rel="noopener">${esc(P.key_url.replace(/^https:\/\//, ''))}</a> · เก็บแบบเข้ารหัส ไม่แสดงเต็มอีก</div>
          <label class="f">รุ่น<select name="model">${models.map((x) => `<option value="${esc(x)}" ${x === curModel ? 'selected' : ''}>${esc((P.model_labels || {})[x] ? `${P.model_labels[x]} (${x})` : x)}</option>`).join('')}</select></label>
          <div class="note">ร้านจ่ายค่า AI เองตามการใช้งาน รุ่นที่ฉลาดกว่าคิดเงินต่อคำถามแพงกว่า</div>
          ${sameProv && ai.check_note ? `<div class="note">ทดสอบล่าสุด: ${esc(ai.check_note)}${ai.checked_at ? ` (${ago(ai.checked_at)})` : ''}</div>` : ''}
          <div id="aitest"></div>` : ''}
        <label class="f">ข้อความตั้งต้น เมื่อไม่ได้ใช้ AI หรือ AI ตอบไม่ได้<textarea name="default_reply" rows="3" maxlength="1000" placeholder="${esc(ai.default_reply_placeholder)}">${esc(st.draftReply ?? ai.default_reply)}</textarea></label>
        <label class="f">ประโยคเปิดรอบตามงาน (ไม่ใส่ = ใช้ประโยคมาตรฐาน)<input type="text" name="push_opener" maxlength="300" value="${esc(st.draftOpener ?? ai.push_opener)}" placeholder="เช่น สวัสดีค่ะทุกคน รอบนี้มีเรื่องค้างตามนี้นะคะ"></label>
        <div class="row"><button class="btn primary">บันทึก</button>${prov !== 'none' ? '<button type="button" class="btn" id="aitestb">ทดสอบ key</button>' : ''}${sameProv && ai.has_key ? '<button type="button" class="btn ghost danger" id="airm">ลบ key</button>' : ''}</div>
      </form>`;
    ca.querySelectorAll('#aiprov button').forEach((x) => (x.onclick = () => { const fm = document.getElementById('aif'); st.draftReply = fm.default_reply.value; st.draftOpener = fm.push_opener.value; st.provider = x.dataset.v; render(); }));
    const f = document.getElementById('aif');
    const body = () => ({ provider: prov, api_key: f.api_key ? f.api_key.value.trim() : '', model: f.model ? f.model.value : '', default_reply: f.default_reply.value, push_opener: f.push_opener.value });
    f.onsubmit = async (e) => {
      e.preventDefault();
      const x = body();
      if (prov !== 'none' && !x.api_key && !(sameProv && ai.has_key)) return toast('ใส่ API key ก่อน หรือเลือก "ไม่ใช้ AI"');
      try { await api('/line/ai', { method: 'PUT', body: x }); st.provider = null; st.draftReply = null; st.draftOpener = null; toast('บันทึกแล้ว'); render(); } catch (err) { toast(err.message); }
    };
    const tb = document.getElementById('aitestb');
    if (tb) tb.onclick = async () => {
      const box = document.getElementById('aitest'); tb.disabled = true; box.innerHTML = '<div class="note">กำลังทดสอบ…</div>';
      try { const t = await api('/line/ai/test', { method: 'POST', body: body() }); box.innerHTML = `<div class="${t.ok ? 'ok' : 'err'}">${esc(t.note || (t.ok ? 'ใช้ได้' : 'ใช้ไม่ได้'))}</div>`; } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      tb.disabled = false;
    };
    const rm = document.getElementById('airm');
    if (rm) rm.onclick = async () => { if (!confirm('ลบ API key? ผู้ช่วยจะกลับไปตอบด้วยข้อความตั้งต้น')) return; try { await api('/line/ai', { method: 'PUT', body: { provider: 'none', remove_key: true } }); st.provider = null; toast('ลบ key แล้ว'); render(); } catch (err) { toast(err.message); } };
  }

  function jobsCard(el, r, can) {
    const s = r.settings;
    const dis = can ? '' : 'disabled';
    el.innerHTML = `<h2>ให้ตามเรื่องอะไรบ้าง</h2><p class="hint">แท็กคนที่รับผิดชอบในกลุ่ม ถ้าไม่มีใครขยับจะแจ้งหัวหน้า</p>
      <form id="sf" class="stack" style="gap:12px">
        <div class="stack" style="gap:6px">${Object.entries(r.jobs).map(([k, l]) => `<label class="row" style="gap:8px"><input type="checkbox" name="jobs" value="${k}" ${s.jobs.includes(k) ? 'checked' : ''} ${dis}> ${JOB_ICON[k]} ${esc(l)}</label>`).join('')}</div>
        <div class="grid g2" style="gap:10px">
          <label class="f">ชื่อที่ผู้ช่วยใช้เรียกตัวเอง<input type="text" name="bot_name" value="${esc(s.bot_name)}" maxlength="40" ${dis}></label>
          <label class="f">ตามทุกกี่ชั่วโมง<input type="number" name="chase_every_hours" min="1" max="12" value="${s.chase_every_hours}" ${dis}><span class="note">LINE นับข้อความตามจำนวนคนในกลุ่ม เช่น กลุ่ม 10 คน ตามวันละ 2 รอบ ใช้ราว 600 ข้อความต่อเดือน</span></label>
          <label class="f">แจ้งหัวหน้าเมื่อค้างเกิน (ชม.)<input type="number" name="escalate_after_hours" min="2" max="168" value="${s.escalate_after_hours}" ${dis}></label>
          <label class="f">ราคาขึ้นเกินกี่ %<input type="number" name="price_jump_pct" min="1" max="100" step="0.5" value="${s.price_jump_pct}" ${dis}></label>
          <label class="f">เริ่มตามกี่โมง<input type="number" name="work_start" min="0" max="23" value="${s.work_start}" ${dis}></label>
          <label class="f">เลิกตามกี่โมง<input type="number" name="work_end" min="1" max="24" value="${s.work_end}" ${dis}></label>
          <label class="f">ต้องนับสต็อกทุกกี่วัน<input type="number" name="count_every_days" min="1" max="31" value="${s.count_every_days}" ${dis}></label>
          ${r.is_kss ? `<label class="f">แพ็กเกจ (KSS)<select name="package">${Object.entries(r.packages).map(([k, p]) => `<option value="${k}" ${k === s.package ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>` : ''}
        </div>
        ${can ? '<div class="row"><button class="btn primary">บันทึก</button><button type="button" class="btn" id="chasenow">ส่งรอบตามงานตอนนี้</button></div>' : ''}
      </form>`;
    if (!can) return;
    el.querySelector('#sf').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target; const body = { jobs: [...f.querySelectorAll('[name=jobs]:checked')].map((x) => x.value), bot_name: f.bot_name.value };
      ['chase_every_hours', 'escalate_after_hours', 'work_start', 'work_end', 'count_every_days'].forEach((k) => (body[k] = Number(f[k].value)));
      body.price_jump_pct = Number(f.price_jump_pct.value);
      if (f.package) body.package = f.package.value;
      try { await api('/settings', { method: 'PUT', body }); S.me.company.bot_name = body.bot_name; toast('บันทึกแล้ว'); render(); } catch (err) { toast(err.message); }
    };
    el.querySelector('#chasenow').onclick = async (e) => {
      const b = e.target; b.disabled = true;
      try {
        const r2 = await api('/line/chase-now', { method: 'POST', body: {} });
        const sent = r2.groups.filter((g) => g.sent);
        toast(r2.groups.length ? (sent.length ? `ส่งแล้ว ${sent.length} กลุ่ม` : r2.groups[0].skipped || 'ยังไม่มีเรื่องถึงรอบตาม') : 'ยังไม่มีกลุ่ม LINE');
      } catch (err) { toast(err.message); }
      b.disabled = false;
    };
  }

  function stepLine(el, v) {
    const s = v.steps.line;
    const c = s.connector;
    const ownGroups = c.connected ? s.groups.filter((g) => g.bot_id === c.bot.id) : [];
    el.innerHTML = `<div class="card"><h2>3. เชื่อม LINE OA ของร้าน</h2>
      ${c.connected ? `<div class="ok" style="margin-bottom:12px">เชื่อม ${esc(c.bot.display_name || c.bot.name)} แล้ว · อยู่ใน ${ownGroups.length} กลุ่ม${c.ai.provider === 'none' ? ' · ยังไม่ได้ใส่ AI' : ` · AI: ${esc(c.providers[c.ai.provider].label)}`}</div>` : ''}
      <p class="hint">ผู้ช่วยใช้ LINE OA ของร้านคุณเอง ใส่คีย์จาก LINE Developers แล้วเชิญ OA เข้ากลุ่ม ระบบผูกกลุ่มให้เอง ตั้งค่าทั้งหมดอยู่ที่หน้า ผู้ช่วย LINE</p>
      <div class="row"><a class="btn ${c.connected && ownGroups.length ? '' : 'primary'}" href="#/line">${c.connected ? 'เปิดหน้า ผู้ช่วย LINE' : 'เชื่อม LINE OA'}</a></div>
      <div class="row" style="margin-top:16px"><a class="btn ghost" href="#/setup/2">← ก่อนหน้า</a>${v.done ? '<span class="pill good">ตั้งค่าเสร็จแล้ว</span>' : `<button class="btn primary" id="finish" ${v.steps.fmh.done ? '' : 'disabled'}>เสร็จแล้ว เริ่มให้ผู้ช่วยตามงาน</button>`}</div></div>`;
    const fin = document.getElementById('finish');
    if (fin) fin.onclick = async () => { fin.disabled = true; try { await api('/setup/finish', { method: 'POST', body: {} }); S.me.company.setup_done = true; toast('เรียบร้อย ผู้ช่วยเริ่มตามงานแล้ว'); location.hash = '#/'; } catch (e) { toast(e.message); fin.disabled = false; } };
  }

  // ---------- setup ----------
  async function pageSetup(m, rest) {
    const v = await api('/setup');
    const st = v.steps;
    const cur = Number(rest[0]) || (!st.fmh.done ? 1 : !st.pos.done ? 2 : 3);
    const step = (n, key, t, sub) => `<div class="step ${st[key].done ? 'done' : ''} ${cur === n ? 'on' : ''}" data-step="${n}"><div class="n">${st[key].done ? '✓' : n}</div><div><div class="s1">${t}</div><div class="s2">${sub}</div></div></div>`;
    m.innerHTML = `<div class="top"><div><h1>ตั้งค่า</h1><div class="sub">3 ขั้น แล้วผู้ช่วยเริ่มตามงานได้เลย</div></div>
      <div class="tools">${v.done ? '<span class="pill good">● ใช้งานอยู่</span>' : ''}</div></div>
      <div class="steps">${step(1, 'fmh', 'เชื่อม FMH', st.fmh.done ? `ข้อมูลซื้อถึง ${thDay(st.fmh.purchases_to)}` : 'ใส่ API key')}${step(2, 'pos', 'เชื่อม POS', st.pos.done ? `ยอดขายถึง ${thDay(st.pos.sales_to)}` : 'อัปโหลดไฟล์ยอดขาย')}${step(3, 'line', 'เชื่อม LINE OA ของร้าน', st.line.done ? `${st.line.connector.bot.groups} กลุ่ม` : st.line.connector.connected ? 'เชิญ OA เข้ากลุ่ม' : 'ใส่คีย์จาก LINE Developers')}</div>
      <div id="stepbody"></div>
      <div class="card" style="margin-top:16px" id="outletsCard"></div>`;
    m.querySelectorAll('[data-step]').forEach((s) => (s.onclick = () => { location.hash = '#/setup/' + s.dataset.step; }));
    const body = document.getElementById('stepbody');
    if (cur === 1) stepFmh(body, v); else if (cur === 2) stepPos(body, v); else stepLine(body, v);
    outletsCard(document.getElementById('outletsCard'), v);
  }

  function stepFmh(el, v) {
    const s = v.steps.fmh;
    el.innerHTML = `<div class="card"><h2>1. เชื่อม FMH</h2>
      ${s.demo ? '<div class="ok" style="margin-bottom:12px">บริษัทนี้ใช้ข้อมูลตัวอย่างอยู่ ใส่ API key ของ FMH เมื่อพร้อมใช้ข้อมูลจริง</div>' : s.done ? `<div class="ok" style="margin-bottom:12px">เชื่อมแล้ว · ข้อมูลซื้อ ${baht(s.rows)} บรรทัด ถึง ${thDay(s.purchases_to)}</div>` : ''}
      <p class="hint">วาง FMH API key ของบริษัทที่นี่ (ขอได้จากทีม FMH หรือทีม KSS) ระบบจะดึงข้อมูลซื้อ ครัวกลาง และนับสต็อกให้ทุกคืน</p>
      <form id="kf" class="row"><input type="password" name="k" placeholder="FMH API key" style="flex:1;min-width:240px" autocomplete="off"><button class="btn primary">บันทึก</button></form>
      <div class="row" style="margin-top:14px"><a class="btn" href="#/setup/2">ถัดไป →</a></div></div>`;
    document.getElementById('kf').onsubmit = async (e) => {
      e.preventDefault();
      const k = e.target.k.value.trim(); if (!k) return;
      const res = await fetch('/api/settings/fmh-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ api_key: k, company_id: S.me.is_kss ? S.companyId : undefined }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast(j.error || 'บันทึกไม่สำเร็จ');
      toast('บันทึกแล้ว กำลังดึงข้อมูลครั้งแรก'); location.hash = '#/setup/2';
    };
  }

  function stepPos(el, v) {
    const s = v.steps.pos;
    el.innerHTML = `<div class="card"><h2>2. เชื่อม POS</h2>
      ${s.done ? `<div class="ok" style="margin-bottom:12px">มียอดขายถึง ${thDay(s.sales_to)}${s.uploads ? ` · อัปโหลดแล้ว ${s.uploads} ไฟล์` : ''}</div>` : ''}
      <p class="hint">ส่งออกรายงานยอดขายจาก POS เป็นไฟล์ CSV (รายบิลหรือรายเมนูก็ได้ ถ้าเป็น Excel ให้กด Save As เป็น CSV ก่อน) แล้วเลือกไฟล์ ระบบอ่านในเครื่องคุณก่อน ส่งขึ้นเฉพาะยอดรวมรายวัน ชื่อลูกค้าไม่ถูกส่ง</p>
      <div class="row"><input type="file" id="posfile" accept=".csv,.txt,.tsv"><span class="note" id="posmsg"></span></div>
      <div id="posmap"></div>
      <div class="row" style="margin-top:14px"><a class="btn ghost" href="#/setup/1">← ก่อนหน้า</a><a class="btn" href="#/setup/3">ถัดไป →</a></div></div>`;
    document.getElementById('posfile').onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      const msg = document.getElementById('posmsg'), map = document.getElementById('posmap');
      try {
        if (!window.PosParse) throw new Error('ตัวอ่านไฟล์ยังโหลดไม่เสร็จ ลองใหม่อีกครั้ง');
        const text = PosParse.decode(await file.arrayBuffer());
        const info = PosParse.inspect(text, s.profiles || []);
        const ready = PosParse.REQUIRED.every((r) => info.guess[r]);
        const upload = async (columns, dateOrder, profileName) => {
          const parsed = PosParse.aggregate(text, { columns, dateOrder });
          msg.textContent = `อ่านได้ ${parsed.stats.lines.toLocaleString()} รายการ ${thDay(parsed.stats.date_from)}–${thDay(parsed.stats.date_to)} กำลังส่ง…`;
          const sig = info.signature;
          const payload = { filename: file.name, format: parsed.format, rows: parsed.rows, pos_name: profileName || null, profile: info.profile ? null : profileName ? { name: profileName, columns, date_order: dateOrder, signature: sig } : null };
          const res = await fetch(`/api/pos/companies/${S.me.company.id}/uploads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || 'ส่งไฟล์ไม่สำเร็จ');
          await api('/sync', { method: 'POST' });
          toast('รับไฟล์แล้ว'); location.hash = '#/setup/3';
        };
        if (ready) { await upload(info.guess, info.date_order, info.profile ? info.profile.name : ''); return; }
        msg.textContent = 'ระบบหาคอลัมน์ไม่ครบ ช่วยบอกหน่อยว่าคอลัมน์ไหนคืออะไร (ทำครั้งเดียว ครั้งหน้าจำได้)';
        const opt = (sel) => `<option value="">— ไม่มี —</option>${info.header.map((h) => `<option ${h === sel ? 'selected' : ''}>${esc(h)}</option>`).join('')}`;
        map.innerHTML = `<form id="pm" class="grid g2" style="margin-top:12px;gap:10px">${PosParse.ROLES.map((r) => `<label class="f">${esc(r.label)}${PosParse.REQUIRED.includes(r.key) ? ' *' : ''}<select name="${r.key}">${opt(info.guess[r.key])}</select></label>`).join('')}
          <label class="f">ลำดับวันที่<select name="date_order"><option value="dmy" ${info.date_order === 'dmy' ? 'selected' : ''}>วัน/เดือน/ปี</option><option value="mdy" ${info.date_order === 'mdy' ? 'selected' : ''}>เดือน/วัน/ปี</option><option value="ymd" ${info.date_order === 'ymd' ? 'selected' : ''}>ปี-เดือน-วัน</option></select></label>
          <label class="f">ชื่อ POS นี้<input type="text" name="pos_name" placeholder="เช่น Foodstory" required></label>
          <div><button class="btn primary">อ่านไฟล์ด้วยคอลัมน์นี้</button></div></form>`;
        document.getElementById('pm').onsubmit = async (ev) => {
          ev.preventDefault();
          const f = ev.target; const cols = {};
          PosParse.ROLES.forEach((r) => { if (f[r.key].value) cols[r.key] = f[r.key].value; });
          try { await upload(cols, f.date_order.value, f.pos_name.value.trim()); } catch (err) { toast(err.message); }
        };
      } catch (err) { msg.textContent = err.message; }
    };
  }


  const ROLE = { manager: 'ผู้จัดการสาขา', purchasing: 'จัดซื้อ', approver: 'ผู้อนุมัติ PO', boss: 'หัวหน้า' };

  function outletsCard(el, v) {
    const outlets = v.outlets;
    el.innerHTML = `<h2>สาขา</h2><p class="hint">ระบบจับคู่ชื่อสาขาจาก FMH และ POS ให้เอง ถ้ามีชื่อที่ยังจับคู่ไม่ได้จะขึ้นที่นี่${v.last_sync_at ? ` · อ่านข้อมูลล่าสุด ${ago(v.last_sync_at)}` : ''}</p>
      <table class="t"><tbody>${outlets.map((o) => `<tr><td><input type="text" value="${esc(o.name)}" data-rename="${o.id}" style="width:100%"></td><td>${o.kind === 'ck' ? '<span class="pill mute">ครัวกลาง</span>' : '<span class="pill mute">สาขา</span>'}</td></tr>`).join('') || '<tr><td class="empty">ยังไม่มีสาขา จะขึ้นหลังเชื่อม FMH หรือ POS</td></tr>'}</tbody></table>
      ${v.unmatched.length ? `<h2 style="margin-top:16px">ชื่อที่ยังจับคู่ไม่ได้ (${v.unmatched.length})</h2><table class="t"><tbody>${v.unmatched.map((a) => `<tr><td>${esc(a.alias)}<div class="note">${a.source === 'pos' ? 'จาก POS' : a.source === 'fmh_ck' ? 'ลูกค้าครัวกลางใน FMH' : 'จาก FMH'}</div></td>
        <td><select data-alias="${a.id}"><option value="">เลือกสาขา…</option>${outlets.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}<option value="ignore">ไม่ใช่สาขาของเรา (ข้าม)</option></select></td></tr>`).join('')}</tbody></table>` : ''}`;
    el.querySelectorAll('[data-rename]').forEach((i) => (i.onchange = async () => { try { await api(`/outlets/${i.dataset.rename}`, { method: 'PUT', body: { name: i.value } }); toast('เปลี่ยนชื่อแล้ว'); } catch (e) { toast(e.message); } }));
    el.querySelectorAll('[data-alias]').forEach((s) => (s.onchange = async () => {
      if (!s.value) return;
      try { await api(`/aliases/${s.dataset.alias}`, { method: 'PUT', body: s.value === 'ignore' ? { ignore: true } : { outlet_id: Number(s.value) } }); toast('บันทึกแล้ว'); render(); } catch (e) { toast(e.message); }
    }));
  }

  // ---------- boot ----------
  async function boot() {
    try {
      const res = await fetch('/api/v2/me' + (S.companyId ? `?company_id=${S.companyId}` : ''), { credentials: 'same-origin' });
      if (res.status === 401) return renderLogin();
      S.me = await res.json();
      if (S.me.is_kss && !S.companyId && S.me.companies && S.me.companies.length) {
        S.companyId = S.me.companies[0].id; localStorage.setItem('kss2-company', S.companyId);
        return boot();
      }
      render();
    } catch (e) { $app.textContent = 'โหลดไม่สำเร็จ: ' + e.message; }
  }
  window.addEventListener('hashchange', render);
  document.addEventListener('click', (e) => document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.removeAttribute('open'); }));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => !localStorage.getItem('kss2-theme') && render());
  boot();
})();
