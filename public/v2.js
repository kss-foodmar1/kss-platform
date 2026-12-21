/* KSS Dashboard 2.0 front end (Notion "KSS Dashboard 2.0").
   Pages: /v2/dashboards[/:id]  /v2/reports  /v2/reports/:id[?tab=table]
   Data: /api/v2/* (routes/v2.js). Charts: Chart.js (loaded deferred). */
(function () {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NF0 = new Intl.NumberFormat((window.I18N ? I18N.locale() : 'th-TH'), { maximumFractionDigits: 0 });
  const NF2 = new Intl.NumberFormat((window.I18N ? I18N.locale() : 'th-TH'), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt = (v, unit) => {
    const n = Number(v) || 0;
    if (unit === 'pct') return NF2.format(n) + '%';
    if (unit === 'docs') return NF0.format(n) + ' ใบ';
    if (unit === 'index') return NF2.format(n);
    return '฿' + (Math.abs(n) >= 1000 ? NF0.format(n) : NF2.format(n));
  };
  const short = (v, unit) => {
    const n = Number(v) || 0;
    if (unit === 'pct') return Math.round(n) + '%';
    if (unit === 'docs' || unit === 'index') return NF0.format(n);
    const a = Math.abs(n);
    return a >= 1e6 ? (n / 1e6).toFixed(1) + ' ล.' : a >= 1e3 ? (n / 1e3).toFixed(0) + 'K' : NF0.format(n);
  };
  const TH_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const dayLabel = (d) => {
    if (/^\d{4}-\d{2}$/.test(d)) return TH_MONTH[+d.slice(5) - 1] + ' ' + String(+d.slice(0, 4) + 543).slice(2);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return +d.slice(8) + ' ' + TH_MONTH[+d.slice(5, 7) - 1];
    return d;
  };
  const bkk = (offsetDays) => {
    const t = new Date(Date.now() + 7 * 3600000 - offsetDays * 86400000);
    return t.toISOString().slice(0, 10);
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('kss2_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('kss2_' + k, JSON.stringify(v)); } catch { /* storage off */ } },
  };

  const state = { user: null, companyId: null, catalog: [], filters: store.get('filters', { range: '30' }), dashboards: [], canEdit: false, charts: [] };

  async function api(path, opts = {}) {
    const url = new URL(path, location.origin);
    if (state.companyId && state.user && state.user.role === 'kss_superadmin') url.searchParams.set('company_id', state.companyId);
    const res = await fetch(url, { credentials: 'same-origin', headers: opts.body ? { 'Content-Type': 'application/json' } : {}, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { showLogin(); throw new Error('ต้องเข้าสู่ระบบ'); }
    if (!res.ok) {
      const e = new Error(data.error || (res.status >= 500 ? 'ระบบขัดข้องชั่วคราว' : 'ทำรายการไม่สำเร็จ'));
      e.status = res.status;
      throw e;
    }
    return data;
  }

  // ---------- filters (quick filter: shared by every chart on the page) ----------
  function rangeOf(f) {
    const y = bkk(1);
    if (f.range === 'custom' && f.start && f.end) return { start: f.start, end: f.end };
    if (f.range === 'this-month') return { start: bkk(0).slice(0, 8) + '01', end: y < bkk(0).slice(0, 8) + '01' ? bkk(0).slice(0, 8) + '01' : y };
    if (f.range === 'last-month') {
      const first = new Date(bkk(0).slice(0, 8) + '01T00:00:00Z');
      const end = new Date(first - 86400000).toISOString().slice(0, 10);
      return { start: end.slice(0, 8) + '01', end };
    }
    const n = Number(f.range) || 30;
    return { start: bkk(n), end: y };
  }
  function query(extra = {}) {
    const r = rangeOf(state.filters);
    const p = new URLSearchParams({ start: r.start, end: r.end, ...extra });
    if (state.filters.branch) p.set('branch', state.filters.branch);
    if (state.filters.supplier) p.set('supplier', state.filters.supplier);
    return p.toString();
  }
  function syncFilterUi() {
    const f = state.filters;
    $('#f-range').value = f.range || '30';
    $('#f-custom').hidden = f.range !== 'custom';
    if (f.start) $('#f-start').value = f.start;
    if (f.end) $('#f-end').value = f.end;
    $('#f-end').max = bkk(1); $('#f-start').max = bkk(1);
    const r = rangeOf(f);
    $('#f-note').textContent = `${dayLabel(r.start)} – ${dayLabel(r.end)} (ข้อมูลถึงเมื่อวาน)`;
  }
  function setFilter(patch) {
    Object.assign(state.filters, patch);
    store.set('filters', state.filters);
    syncFilterUi();
    route();
  }
  async function loadFilterLists() {
    try {
      const f = await api('/api/v2/filters');
      const fill = (sel, list, all) => {
        sel.innerHTML = `<option value="">${all}</option>` + list.map((x) => `<option>${esc(x)}</option>`).join('');
      };
      fill($('#f-branch'), f.branches, 'ทุกสาขา');
      fill($('#f-supplier'), f.suppliers, 'ทุกซัพพลายเออร์');
      $('#f-branch').value = f.branches.includes(state.filters.branch) ? state.filters.branch : '';
      $('#f-supplier').value = f.suppliers.includes(state.filters.supplier) ? state.filters.supplier : '';
    } catch { /* lists stay at "all" */ }
  }

  // An error box with what to do next and a retry button (review: no raw system messages).
  function errorBox(el, err, retry) {
    const offline = !navigator.onLine;
    const msg = offline ? 'ไม่มีอินเทอร์เน็ต ตรวจสอบการเชื่อมต่อแล้วลองใหม่' : err && err.status === 403 ? 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้' : `โหลดข้อมูลไม่สำเร็จ (${(err && err.message) || 'ไม่ทราบสาเหตุ'}) ลองใหม่ ถ้ายังไม่ได้ แจ้งทีม KSS`;
    el.innerHTML = `<div class="errbox" role="alert"><p>${esc(msg)}</p>${retry ? '<button type="button" class="btn small">ลองใหม่</button>' : ''}</div>`;
    if (retry) el.querySelector('button').addEventListener('click', retry);
  }

  // ---------- charts ----------
  const PALETTE = () => {
    const cs = getComputedStyle(document.documentElement);
    return ['--c1', '--c2', '--c3', '--c4'].map((v) => cs.getPropertyValue(v).trim());
  };
  const ink = () => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim();
  function destroyCharts() { state.charts.forEach((c) => c.destroy()); state.charts = []; }

  function chartCard(reportId, ch, opts = {}) {
    const card = document.createElement('article');
    card.className = 'card' + (ch.type === 'kpi' || ch.type === 'groupbar' || opts.wide ? ' wide' : '');
    const unitLabel = ch.unit === 'docs' ? 'จำนวนใบ' : ch.unit === 'pct' ? 'เปอร์เซ็นต์' : ch.unit === 'index' ? 'ดัชนี' : (ch.vat || opts.vat || 'ก่อน VAT');
    card.innerHTML = `
      <div class="card-head">
        <div><h3>${esc(ch.title)}</h3><div class="card-sub">${esc(opts.reportTitle ? opts.reportTitle + ' · ' : '')}${esc(unitLabel)}</div></div>
        <div class="card-tools"></div>
      </div>
      <div class="chart-body"></div>
      ${ch.note ? `<p class="card-note">${esc(ch.note)}</p>` : ''}
      <div class="card-foot"></div>`;
    const tools = $('.card-tools', card);
    if (ch.time) {
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', 'แบ่งตาม');
      sel.innerHTML = '<option value="day">รายวัน</option><option value="week">รายสัปดาห์</option><option value="month">รายเดือน</option>';
      sel.value = store.get(`grain_${reportId}_${ch.id}`, 'day');
      sel.addEventListener('change', () => { store.set(`grain_${reportId}_${ch.id}`, sel.value); opts.reload && opts.reload(); });
      tools.appendChild(sel);
    }
    (opts.tools || []).forEach((t) => tools.appendChild(t));
    drawChart($('.chart-body', card), reportId, ch);
    const foot = $('.card-foot', card);
    if (ch.more) foot.insertAdjacentHTML('beforeend', `<span>และอีก ${NF0.format(ch.more.count)} รายการ${ch.more.value ? ' รวม ' + fmt(ch.more.value, ch.unit) : ''}</span>`);
    if (ch.drill && hasData(ch)) foot.insertAdjacentHTML('beforeend', '<span>แตะหรือคลิกที่กราฟเพื่อดูรายการ</span>');
    // The same drill-through without a mouse: one button per bar / slice / point.
    if (ch.drill && hasData(ch) && ch.labels && ch.labels.length) {
      const det = document.createElement('details');
      det.className = 'drill-list';
      det.innerHTML = `<summary>ดูเป็นรายการ</summary><ul>${ch.labels.map((l, i) => `<li><button type="button" class="linkbtn" data-i="${i}">${esc(ch.time ? dayLabel(l) : l)}</button> <span class="muted">${esc(fmt(ch.values[i], ch.unit))}</span></li>`).join('')}</ul>`;
      det.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b) return; const i = Number(b.dataset.i); openDrill(reportId, ch, ch.keys ? ch.keys[i] : ch.labels[i], ch.time ? dayLabel(ch.labels[i]) : ch.labels[i]); });
      card.insertBefore(det, foot);
    }
    if (opts.link) foot.insertAdjacentHTML('beforeend', `<a href="/v2/reports/${esc(reportId)}" data-link>เปิดรายงาน</a>`);
    return card;
  }
  const hasData = (ch) => (ch.type === 'kpi' ? ch.count > 0 : ch.type === 'groupbar' ? (ch.labels || []).length > 0 : (ch.values || []).some((v) => v));

  function drawChart(box, reportId, ch) {
    if (ch.error) { box.innerHTML = '<p class="empty">กราฟนี้คำนวณไม่สำเร็จ ลองเปลี่ยนช่วงเวลา หรือแจ้งทีม KSS</p>'; return; }
    if (!hasData(ch)) { box.innerHTML = '<p class="empty">ไม่มีข้อมูลในช่วงนี้</p>'; return; }
    if (ch.type === 'kpi') {
      const chg = ch.change_pct != null ? `<span class="chg ${ch.change_pct >= 0 ? 'up' : 'down'}">${ch.change_pct >= 0 ? '▲' : '▼'} ${NF2.format(Math.abs(ch.change_pct))}% เทียบช่วงก่อนหน้า</span>` : '';
      box.innerHTML = `<div class="kpi-row"><span class="kpi-value">${esc(fmt(ch.value, 'baht'))}</span><span class="muted">จาก ${NF0.format(ch.count)} ${esc(ch.noun || 'รายการ')}</span>${chg}</div><div class="chart-box" style="min-height:60px"><canvas class="spark" aria-hidden="true"></canvas></div>`;
      if (window.Chart && ch.spark && ch.spark.length > 1) {
        const [c1] = PALETTE();
        state.charts.push(new Chart($('canvas', box), { type: 'line', data: { labels: ch.spark.map((_, i) => i), datasets: [{ data: ch.spark, borderColor: c1, backgroundColor: c1 + '22', fill: true, pointRadius: 0, tension: 0.35, borderWidth: 2 }] },
          options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: { x: { display: false }, y: { display: false } } } }));
      }
      return;
    }
    if (!window.Chart) { box.innerHTML = '<p class="empty">โหลดไลบรารีกราฟไม่สำเร็จ ลองรีเฟรชหน้า</p>'; return; }
    const tall = ch.type === 'hbar' && (ch.labels || []).length > 10;
    const top3 = (ch.labels || []).slice(0, 3).map((l, i) => `${ch.time ? dayLabel(l) : l} ${fmt(ch.values ? ch.values[i] : 0, ch.unit)}`).join(', ');
    box.innerHTML = `<div class="chart-box${tall ? ' tall' : ''}"><canvas role="img" aria-label="${esc(ch.title)}: ${esc(top3)}${(ch.labels || []).length > 3 ? ' และอื่นๆ' : ''}"></canvas></div>`;
    if (tall) $('.chart-box', box).style.minHeight = Math.max(360, ch.labels.length * 26) + 'px';
    const pal = PALETTE();
    const grid = { color: getComputedStyle(document.documentElement).getPropertyValue('--line').trim() };
    const tick = { color: ink(), font: { family: 'IBM Plex Sans Thai' } };
    const tip = (ctx) => {
      const v = ctx.parsed.x !== undefined && ch.type === 'hbar' ? ctx.parsed.x : ctx.parsed.y !== undefined ? ctx.parsed.y : ctx.parsed;
      const extra = ch.detail && ch.detail[ctx.dataIndex] ? ' · ' + ch.detail[ctx.dataIndex] : '';
      return (ctx.dataset.label ? ctx.dataset.label + ': ' : '') + fmt(v, ch.unit) + extra;
    };
    let cfg;
    if (ch.type === 'doughnut') {
      const many = ['#f5a623', '#4f86cc', '#3fb8af', '#8b6fc9', '#e0607e', '#7a8b99', '#b5a23c'];
      cfg = { type: 'doughnut', data: { labels: ch.labels, datasets: [{ data: ch.values, backgroundColor: many, borderWidth: 0 }] },
        options: { plugins: { legend: { position: box.clientWidth < 520 ? 'bottom' : 'right', labels: { color: ink(), font: { family: 'IBM Plex Sans Thai' } } }, tooltip: { callbacks: { label: tip } } }, cutout: '58%' } };
    } else if (ch.type === 'line') {
      cfg = { type: 'line', data: { labels: ch.labels.map(dayLabel), datasets: [{ data: ch.values, borderColor: pal[0], backgroundColor: pal[0] + '22', fill: true, tension: 0.3, pointRadius: ch.labels.length > 45 ? 0 : 3, borderWidth: 2 }] },
        options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: tip } } }, scales: { x: { grid: { display: false }, ticks: { ...tick, maxTicksLimit: 10 } }, y: { grid, ticks: { ...tick, callback: (v) => short(v, ch.unit) }, beginAtZero: ch.unit !== 'index' } } } };
    } else if (ch.type === 'groupbar') {
      cfg = { type: 'bar', data: { labels: ch.labels.map((l, i) => dayLabel(l) + (ch.partial && ch.partial[i] ? ' *' : '')), datasets: ch.datasets.map((d, i) => ({ label: d.label, data: d.values, backgroundColor: pal[i % 4], borderRadius: 3, categoryPercentage: 0.8, barPercentage: 0.95 })) },
        options: { plugins: { legend: { position: 'bottom', labels: { color: ink(), font: { family: 'IBM Plex Sans Thai' } } }, tooltip: { callbacks: { label: tip } } }, scales: { x: { grid: { display: false }, ticks: tick }, y: { grid, ticks: { ...tick, callback: (v) => short(v, ch.unit) } } } } };
    } else {
      cfg = { type: 'bar', data: { labels: ch.labels, datasets: [{ data: ch.values, backgroundColor: ch.values.map((v, i) => (v < 0 || (ch.marks && ch.marks[i]) ? pal[1] : pal[0])), borderRadius: 3, maxBarThickness: 28 }] },
        options: { indexAxis: 'y', plugins: { legend: { display: false }, tooltip: { callbacks: { label: tip } } },
          scales: { x: { grid, beginAtZero: true, ticks: { ...tick, precision: ch.unit === 'docs' ? 0 : undefined, callback: (v) => short(v, ch.unit) } }, y: { grid: { display: false }, ticks: { ...tick, autoSkip: false, callback(v) { const l = this.getLabelForValue(v); return l.length > 28 ? l.slice(0, 27) + '…' : l; } } } } } };
    }
    if (ch.type !== 'doughnut') cfg.options.interaction = { mode: 'nearest', intersect: false, axis: ch.type === 'hbar' ? 'y' : 'x' };
    cfg.options.responsive = true;
    cfg.options.maintainAspectRatio = false;
    if (ch.drill) {
      cfg.options.onClick = (evt, els) => {
        if (!els.length) return;
        const i = els[0].index;
        const label = ch.keys ? ch.keys[i] : ch.labels[i];
        openDrill(reportId, ch, label, ch.labels[i]);
      };
      cfg.options.onHover = (evt, els) => { evt.native.target.style.cursor = els.length ? 'pointer' : 'default'; };
    }
    state.charts.push(new Chart($('canvas', box), cfg));
  }

  // ---------- drill-through popup ----------
  async function openDrill(reportId, ch, label, shown) {
    const st = { page: 1, sort: '', dir: 'desc' };
    openModal(`${ch.title} · ${shown}`, '<p class="muted">กำลังโหลด…</p>');
    const load = async () => {
      const g = store.get(`grain_${reportId}_${ch.id}`, 'day');
      const d = await api(`/api/v2/reports/${reportId}/drill/${ch.id}?${query({ label, page: st.page, sort: st.sort, dir: st.dir, grain: g, size: 50 })}`);
      $('#modal-body').innerHTML = '';
      $('#modal-body').appendChild(tableView(d, (patch) => { Object.assign(st, patch); load(); }));
    };
    load().catch((e) => errorBox($('#modal-body'), e, () => openDrill(reportId, ch, label, shown)));
  }
  let lastFocus = null;
  // ---------- browser Back (Sukit 2026-12-20) ----------
  // Every page change is its own history entry, and so is an open popup or the
  // chart drawer: Back closes the popup first, then goes to the previous page.
  const overlays = [];
  let backResolve = null;
  let backDone = Promise.resolve();
  let guard = null; // returns true when the page has unsaved changes
  let lastUrl = location.pathname + location.search;
  function pushOverlay(kind) {
    if (overlays[overlays.length - 1] === kind) return;
    overlays.push(kind);
    history.pushState({ overlay: kind }, '');
  }
  function popOverlay(kind) {
    const i = overlays.lastIndexOf(kind);
    if (i < 0) return;
    if (i === overlays.length - 1) {
      overlays.pop();
      backDone = new Promise((r) => { backResolve = r; });
      history.back();
    } else overlays.splice(i, 1);
  }
  const dropOverlay = (kind) => { const i = overlays.lastIndexOf(kind); if (i >= 0) overlays.splice(i, 1); };
  const UNSAVED = 'ยังไม่ได้บันทึกการเปลี่ยนแปลง ออกจากหน้านี้เลยไหม';
  async function go(url) {
    await backDone;
    if (guard && guard()) return confirmBox(UNSAVED, () => { guard = null; return go(url); });
    if (url !== location.pathname + location.search) history.pushState(null, '', url);
    await route();
  }
  function onPop() {
    if (backResolve) { const r = backResolve; backResolve = null; r(); return; }
    if (overlays.length) {
      const k = overlays.pop();
      if (k === 'modal') hideModal(); else hideDrawer();
      return;
    }
    if (guard && guard()) {
      const here = lastUrl;
      history.pushState(null, '', here);
      confirmBox(UNSAVED, async () => { guard = null; await backDone; history.back(); });
      return;
    }
    route().then(() => { const m = main(); if (m) m.focus({ preventScroll: true }); });
  }
  function openModal(title, html) {
    if ($('#modal').hidden) lastFocus = document.activeElement;
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = html;
    $('#modal').hidden = false;
    $('#app').inert = true;
    $('#modal-close').focus();
    pushOverlay('modal');
  }
  function closeModal() { hideModal(); popOverlay('modal'); }
  function hideModal() { $('#modal').hidden = true; $('#app').inert = false; if (lastFocus && document.contains(lastFocus)) lastFocus.focus(); }
  // Tab stays inside the popup while it is open.
  $('#modal').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [...$('#modal').querySelectorAll('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // ---------- table ----------
  function cell(v, kind) {
    if (kind === 'baht') return v === '' || v == null ? '' : NF2.format(Number(v) || 0);
    if (kind === 'num') return v === '' || v == null ? '' : NF2.format(Number(v) || 0).replace(/\.00$/, '');
    if (kind === 'pct') return v === '' || v == null ? '' : NF2.format(Number(v) || 0) + '%';
    if (kind === 'date') return String(v || '').slice(0, 10).split('-').reverse().join('/');
    return v;
  }
  function tableView(d, onChange) {
    const wrap = document.createElement('div');
    const pages = Math.max(1, Math.ceil(d.total / d.size));
    wrap.innerHTML = `
      <div class="tbar"><span class="muted">${NF0.format(d.total)} แถว</span>
        <span class="pager"><button class="btn small" data-p="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>ก่อนหน้า</button>
        หน้า ${d.page} / ${pages}
        <button class="btn small" data-p="${d.page + 1}" ${d.page >= pages ? 'disabled' : ''}>ถัดไป</button></span></div>
      <div class="tablewrap"><table><thead><tr>${d.columns.map((c) => `<th class="${c.kind === 'baht' || c.kind === 'num' || c.kind === 'pct' ? 'num' : ''}" aria-sort="${d.sort === c.key ? (d.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button data-s="${esc(c.key)}">${esc(c.label)}${d.sort === c.key ? (d.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button></th>`).join('')}</tr></thead>
      <tbody>${d.rows.map((r) => `<tr>${d.columns.map((c) => `<td class="${c.kind === 'baht' || c.kind === 'num' || c.kind === 'pct' ? 'num' : ''}">${esc(cell(r[c.key], c.kind))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${d.columns.length}" class="empty">ไม่มีรายการ</td></tr>`}</tbody></table></div>`;
    wrap.addEventListener('click', (e) => {
      const p = e.target.closest('[data-p]');
      if (p && !p.disabled) onChange({ page: Number(p.dataset.p) });
      const s = e.target.closest('[data-s]');
      if (s) onChange({ sort: s.dataset.s, dir: d.sort === s.dataset.s && d.dir === 'desc' ? 'asc' : 'desc', page: 1 });
    });
    return wrap;
  }

  // ---------- pages ----------
  function setNav(which) { document.querySelectorAll('[data-nav]').forEach((a) => { if (a.dataset.nav === which) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }); }
  const main = () => $('#main');
  function freshness(rep) {
    if (!rep.synced_at && !(rep.data && rep.data.to)) return '';
    const s = rep.synced_at ? new Date(rep.synced_at) : null;
    const when = s ? s.toLocaleString((window.I18N ? I18N.locale() : 'th-TH'), { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `ข้อมูลถึง ${rep.data && rep.data.to ? dayLabel(rep.data.to) : '-'}${when ? ' · ดึงจาก FMH ล่าสุด ' + when : ''}`;
  }

  async function pageReports() {
    setNav('reports');
    main().innerHTML = `<div class="pagehead"><div><h1>รายงาน</h1><p class="muted">รายงานสำเร็จรูปจาก Food Market Hub เลือกรายงานเพื่อดูกราฟสรุปและตาราง</p></div></div><div class="lib"></div>`;
    $('.lib').innerHTML = state.catalog.map((cat) => `
      <section class="lib-cat"><h2>${esc(cat.label)} · ${esc(cat.th)}</h2>
        <div class="lib-list">${cat.reports.map((r) => `<a class="lib-item" href="/v2/reports/${esc(r.id)}" data-link><strong>${esc(r.title)}</strong><span>${esc(r.desc)}</span><span>${r.charts.length} กราฟ</span></a>`).join('')}</div>
      </section>`).join('');
  }

  async function pageReport(id) {
    setNav('reports');
    const tab = new URLSearchParams(location.search).get('tab') === 'table' ? 'table' : 'insights';
    const meta = state.catalog.flatMap((c) => c.reports).find((r) => r.id === id);
    if (!meta) { main().innerHTML = '<p class="err">ไม่พบรายงานนี้</p>'; return; }
    main().innerHTML = `
      <div class="pagehead"><div><a href="/v2/reports" data-link>← รายงานทั้งหมด</a><h1>${esc(meta.title)}</h1><p class="muted">${esc(meta.desc)}</p></div><p class="muted" id="fresh"></p></div>
      ${id === 'value-flow' ? '' : `<div class="tabs" role="tablist"><button role="tab" aria-selected="${tab === 'insights'}" data-tab="insights">ข้อมูลเชิงลึก</button><button role="tab" aria-selected="${tab === 'table'}" data-tab="table">ตาราง</button></div>`}
      <div id="rbody"><p class="muted">กำลังโหลด…</p></div>`;
    main().querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => go(`/v2/reports/${id}${b.dataset.tab === 'table' ? '?tab=table' : ''}`)));
    if (tab === 'table' && id !== 'value-flow') return reportTable(id);
    const load = async () => {
      destroyCharts();
      const grains = {};
      meta.charts.forEach((c) => { grains[c.id] = store.get(`grain_${id}_${c.id}`, 'day'); });
      // One request per grain in use, so each time chart keeps its own day/week/month.
      const used = [...new Set(Object.values(grains))];
      const results = {};
      for (const g of used) results[g] = await api(`/api/v2/reports/${id}?${query({ grain: g })}`);
      const rep = results[used[0]];
      $('#fresh').textContent = freshness(rep);
      const body = $('#rbody');
      body.innerHTML = '';
      if (rep.collecting) body.insertAdjacentHTML('beforeend', `<p class="banner">กำลังสะสมข้อมูล · มีข้อมูล ${rep.collecting.have} จาก ${rep.collecting.need} วัน กราฟที่เทียบช่วงเวลาอาจยังไม่สะท้อนภาพจริง</p>`);
      else if (rep.data && rep.data.from && rep.range && rep.range.start < rep.data.from) body.insertAdjacentHTML('beforeend', `<p class="banner">ข้อมูลเริ่มที่ ${dayLabel(rep.data.from)} ช่วงที่เลือกเริ่ม ${dayLabel(rep.range.start)} ตัวเลขก่อนหน้านั้นจึงยังไม่มี</p>`);
      if (id === 'value-flow') return valueFlowView(body, rep);
      const grid = document.createElement('div');
      grid.className = 'grid';
      meta.charts.forEach((c) => {
        const ch = results[grains[c.id]].charts.find((x) => x.id === c.id);
        if (ch) grid.appendChild(chartCard(id, ch, { vat: rep.vat, reload: load }));
      });
      body.appendChild(grid);
    };
    load().catch((e) => errorBox($('#rbody'), e, () => pageReport(id)));
  }

  function valueFlowView(body, rep) {
    const ch = rep.charts[0];
    if (!rep.has_pos) body.insertAdjacentHTML('beforeend', '<p class="banner info">ยังไม่มียอดขายหน้าร้านจาก POS แท่งแรกและเปอร์เซ็นต์จะว่าง อัปโหลดไฟล์ POS ได้ที่เมนู ยอดขาย POS</p>');
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.appendChild(chartCard('value-flow', ch, { vat: 'ก่อน VAT' }));
    body.appendChild(grid);
    const rows = ch.table || [];
    if (!rows.length) return;
    const line = (label, fn) => `<tr><th scope="row">${esc(label)}</th>${rows.map((r) => `<td class="num">${esc(fn(r))}</td>`).join('')}</tr>`;
    if (rows.some((r) => r.partial)) body.insertAdjacentHTML('beforeend', `<p class="card-note">* ${esc(rows.filter((r) => r.partial).map((r) => `${dayLabel(r.month)}: ${r.partial}`).join(' · '))}</p>`);
    body.insertAdjacentHTML('beforeend', `<div class="tablewrap" style="margin-top:16px"><table class="flowtable"><thead><tr><th></th>${rows.map((r) => `<th class="num">${esc(dayLabel(r.month))}${r.partial ? ' *' : ''}</th>`).join('')}</tr></thead><tbody>
      ${line('สาขาซื้อของ % ของยอดขาย', (r) => (r.buy_pct == null ? '–' : NF2.format(r.buy_pct) + '%'))}
      ${line('ซื้อตรงจากซัพพลายเออร์', (r) => fmt(r.direct, 'baht'))}
      ${line('ส่วนต่างครัวกลาง', (r) => fmt(r.ck_margin, 'baht'))}
    </tbody></table></div><p class="card-note" style="margin-top:8px">ส่วนต่างครัวกลาง = สาขาซื้อจากครัวกลาง − ครัวกลางซื้อเข้า ในเดือนเดียวกัน (ไม่คิดสต็อกยกมา)</p>`);
    kitchenSettings(body, rep);
  }

  // Which outlets are the kitchen / warehouse and which suppliers are the company itself.
  // Everyone sees the lists in use; KSS staff can correct them.
  async function kitchenSettings(body, rep) {
    const box = document.createElement('section');
    box.className = 'card';
    box.style.marginTop = '16px';
    body.appendChild(box);
    let st;
    try { st = await api('/api/v2/settings'); } catch (e) { errorBox(box, e, () => { box.remove(); kitchenSettings(body, rep); }); return; }
    const list = (items, sel, name) => items.map((x) => `<label class="chk"><input type="checkbox" name="${name}" value="${esc(x)}" ${sel.includes(x) ? 'checked' : ''} ${st.can_edit ? '' : 'disabled'}> ${esc(x)}</label>`).join('');
    box.innerHTML = `<div class="card-head"><div><h3>ระบบแยกครัวกลางกับสาขาอย่างไร</h3><div class="card-sub">${st.guessed.kitchen || st.guessed.internal ? 'ระบบเดาจากข้อมูล FMH' : 'ทีม KSS ตั้งค่าไว้แล้ว'}${st.can_edit ? ' · ทีม KSS แก้ได้' : ''}</div></div></div>
      <form id="ks-form"><fieldset><legend>Outlet ที่เป็นครัวกลาง / คลัง</legend><div class="chks">${list(st.outlets, st.kitchen, 'k')}</div></fieldset>
      <fieldset><legend>ซัพพลายเออร์ที่เป็นบริษัทเอง (สาขาซื้อจากครัวกลาง)</legend><div class="chks">${list(st.suppliers, st.internal, 'i')}</div></fieldset>
      ${st.can_edit ? '<div class="edit-bar"><button class="btn primary small" type="submit">บันทึก</button><span id="ks-msg" class="muted" role="status"></span></div>' : ''}</form>`;
    if (!st.can_edit) return;
    $('#ks-form', box).addEventListener('submit', async (e) => {
      e.preventDefault();
      const pick = (n) => [...box.querySelectorAll(`input[name="${n}"]:checked`)].map((x) => x.value);
      try { await api('/api/v2/settings', { method: 'PUT', body: { kitchen: pick('k'), internal: pick('i') } }); $('#ks-msg', box).textContent = 'บันทึกแล้ว กำลังคำนวณใหม่…'; setTimeout(() => pageReport('value-flow'), 600); }
      catch (err) { $('#ks-msg', box).textContent = 'บันทึกไม่สำเร็จ ลองใหม่'; }
    });
  }

  async function reportTable(id) {
    const st = { page: 1, sort: '', dir: 'desc', q: '' };
    const body = $('#rbody');
    body.innerHTML = `<div class="tbar"><input id="tq" type="search" placeholder="ค้นหาในตาราง" aria-label="ค้นหาในตาราง"><button id="csv" class="btn small" type="button">ส่งออก CSV</button></div><div id="tview"><p class="muted">กำลังโหลด…</p></div>`;
    const load = async () => {
      const d = await api(`/api/v2/reports/${id}/table?${query({ page: st.page, sort: st.sort, dir: st.dir, q: st.q, size: 50 })}`);
      $('#tview').innerHTML = '';
      $('#tview').appendChild(tableView(d, (p) => { Object.assign(st, p); load(); }));
    };
    let t;
    $('#tq').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value; st.page = 1; load(); }, 300); });
    $('#csv').addEventListener('click', async () => {
      const btn = $('#csv'); btn.disabled = true; btn.textContent = 'กำลังเตรียมไฟล์…';
      try {
        let page = 1, all = [], cols = [];
        for (;;) {
          const d = await api(`/api/v2/reports/${id}/table?${query({ page, size: 500, sort: st.sort, dir: st.dir, q: st.q })}`);
          cols = d.columns; all = all.concat(d.rows);
          if (all.length >= d.total || !d.rows.length || page >= 200) break;
          page++;
        }
        const safe = (v) => { let s = String(v == null ? '' : v); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
        const csv = '\ufeff' + [cols.map((c) => safe(c.label)).join(','), ...all.map((r) => cols.map((c) => safe(r[c.key])).join(','))].join('\r\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = `${id}-${rangeOf(state.filters).start}_${rangeOf(state.filters).end}.csv`;
        a.click();
      } catch (e) { alertMsg(e.message); }
      btn.disabled = false; btn.textContent = 'ส่งออก CSV';
    });
    load().catch((e) => errorBox($('#tview'), e, () => reportTable(id)));
  }
  function alertMsg(m) { openModal('แจ้งเตือน', `<p>${esc(m)}</p>`); }

  // ---------- dashboards ----------
  let editing = false;
  async function pageDashboards(did) {
    setNav('dashboards');
    destroyCharts();
    const d = await api('/api/v2/dashboards');
    state.dashboards = d.dashboards; state.canEdit = d.can_edit;
    const cur = state.dashboards.find((x) => String(x.id) === String(did)) || state.dashboards[0];
    main().innerHTML = `
      <div class="pagehead">
        <div class="dtabs" role="group" aria-label="แดชบอร์ด">${state.dashboards.map((x) => `<button aria-pressed="${x.id === cur.id}" data-d="${x.id}">${esc(x.name)}</button>`).join('')}${state.canEdit ? '<button id="d-new" aria-label="สร้างแดชบอร์ดใหม่">+ แดชบอร์ดใหม่</button>' : ''}</div>
        ${state.canEdit ? `<div class="edit-bar">${editing ? '<button id="d-add" class="btn primary small">+ เพิ่มรายงาน</button><button id="d-rename" class="btn small">เปลี่ยนชื่อ</button><button id="d-del" class="btn small danger">ลบแดชบอร์ด</button><button id="d-done" class="btn small">เสร็จ</button>' : '<button id="d-edit" class="btn small">จัดการแดชบอร์ด</button>'}</div>` : ''}
      </div>
      <div id="dgrid" class="grid"></div>`;
    main().querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => go('/v2/dashboards/' + b.dataset.d)));
    const on = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
    on('#d-edit', () => { editing = true; pageDashboards(cur.id); });
    on('#d-done', async () => { editing = false; if (drawerOpen()) { closeDrawer(); await backDone; } pageDashboards(cur.id); });
    on('#d-new', async () => { const n = await api('/api/v2/dashboards', { method: 'POST', body: { name: 'แดชบอร์ดใหม่', items: [] } }); editing = true; go('/v2/dashboards/' + n.id); });
    on('#d-rename', () => renameDash(cur));
    on('#d-del', () => confirmBox(`ลบแดชบอร์ด "${cur.name}"? รายงานไม่ถูกลบ`, async () => { await api('/api/v2/dashboards/' + cur.id, { method: 'DELETE' }); editing = false; go('/v2/dashboards'); }));
    state.curDash = cur;
    on('#d-add', () => (drawerOpen() ? closeDrawer() : openDrawer(cur)));
    if (!editing && drawerOpen()) hideDrawer();
    await renderDashGrid(cur);
    if (editing && !cur.items.length && !drawerOpen()) openDrawer(cur);
  }

  async function renderDashGrid(cur) {
    const grid = $('#dgrid');
    if (!cur.items.length) {
      grid.innerHTML = `<p class="empty" style="grid-column:1/-1">แดชบอร์ดนี้ยังไม่มีรายงาน${state.canEdit ? (editing ? ' เลือกจากแผงด้านขวา กด + หรือลากมาวางที่นี่' : ' กด "จัดการแดชบอร์ด" แล้ว "+ เพิ่มรายงาน"') : ''}</p>`;
      if (editing) dragGrid(cur, grid);
      if (drawerOpen()) refreshDrawer(cur);
      return;
    }
    grid.innerHTML = '<p class="muted" style="grid-column:1/-1">กำลังโหลด…</p>';
    // One request per (report, grain) pair the dashboard uses.
    const need = new Map();
    cur.items.forEach((it) => { const g = store.get(`grain_${it.report}_${it.chart}`, 'day'); need.set(`${it.report}|${g}`, { report: it.report, g }); });
    const data = {};
    await Promise.all([...need.values()].map(async ({ report, g }) => {
      try { data[`${report}|${g}`] = await api(`/api/v2/reports/${report}?${query({ grain: g })}`); } catch (e) { data[`${report}|${g}`] = { error: e.message }; }
    }));
    destroyCharts();
    grid.innerHTML = '';
    const oldNote = $('#d-partial'); if (oldNote) oldNote.remove();
    const anyRep = Object.values(data).find((x) => x && x.data);
    if (anyRep) $('#f-note').textContent = `${$('#f-note').textContent.split(' · ')[0]} · ${freshness(anyRep)}`;
    // The range reaches back before the data starts (e.g. "เดือนก่อน" for a company connected this month): say so.
    const from = Object.values(data).map((x) => x && x.data && x.data.from).filter(Boolean).sort()[0];
    const r = rangeOf(state.filters);
    if (from && r.start < from) grid.insertAdjacentHTML('beforebegin', `<p class="banner" id="d-partial">ข้อมูลเริ่มที่ ${dayLabel(from)} ช่วงที่เลือกเริ่ม ${dayLabel(r.start)} ตัวเลขก่อนหน้านั้นจึงยังไม่มี</p>`);
    cur.items.forEach((it, idx) => {
      const rep = data[`${it.report}|${store.get(`grain_${it.report}_${it.chart}`, 'day')}`];
      const meta = state.catalog.flatMap((c) => c.reports).find((r) => r.id === it.report);
      const ch = rep && rep.charts && rep.charts.find((x) => x.id === it.chart);
      if (!ch) { grid.insertAdjacentHTML('beforeend', `<article class="card"><p class="err">${esc((rep && rep.error) || 'ไม่พบกราฟนี้')}</p></article>`); return; }
      const tools = [];
      if (editing) {
        const mk = (label, aria, fn) => { const b = document.createElement('button'); b.className = 'btn ghost small'; b.textContent = label; b.setAttribute('aria-label', aria); b.addEventListener('click', fn); return b; };
        if (idx > 0) tools.push(mk('↑', 'เลื่อนขึ้น', () => move(cur, idx, -1)));
        if (idx < cur.items.length - 1) tools.push(mk('↓', 'เลื่อนลง', () => move(cur, idx, 1)));
        if (ch.type !== 'kpi' && ch.type !== 'groupbar') tools.push(mk(it.wide ? 'แคบ' : 'กว้าง', it.wide ? 'ทำให้กราฟแคบลง' : 'ทำให้กราฟเต็มแถว', () => saveItems(cur, cur.items.map((x, i) => (i === idx ? { ...x, wide: !x.wide } : x)))));
        tools.push(mk('ลบ', 'เอาออกจากแดชบอร์ด', () => saveItems(cur, cur.items.filter((_, i) => i !== idx))));
      }
      const card = chartCard(it.report, ch, { vat: rep.vat, reportTitle: meta ? meta.title : '', link: true, tools, wide: it.wide, reload: () => renderDashGrid(cur) });
      card.dataset.idx = idx;
      if (editing) { card.draggable = true; card.classList.add('editing'); card.setAttribute('aria-roledescription', 'กราฟที่ลากจัดลำดับได้'); }
      if (state.flash === `${it.report}|${it.chart}`) { card.classList.add('flash'); setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }
      grid.appendChild(card);
    });
    state.flash = null;
    if (editing) dragGrid(cur, grid);
    if (drawerOpen()) refreshDrawer(cur);
  }

  // ---------- drag: reorder cards, or drop a chart from the panel at a spot ----------
  function dragGrid(cur, grid) {
    // Listeners once per grid element (renderDashGrid runs again after every change); they read the current dashboard.
    grid.dragCur = cur;
    if (grid.dragWired) return;
    grid.dragWired = true;
    cur = new Proxy({}, { get: (_, k) => grid.dragCur[k], set: (_, k, v) => { grid.dragCur[k] = v; return true; } });
    let from = null;
    grid.addEventListener('dragstart', (e) => {
      const c = e.target.closest('.card[data-idx]');
      if (!c) return;
      from = Number(c.dataset.idx);
      e.dataTransfer.setData('text/plain', 'move:' + from);
      e.dataTransfer.effectAllowed = 'move';
      c.classList.add('dragging');
    });
    grid.addEventListener('dragend', (e) => { const c = e.target.closest('.card'); if (c) c.classList.remove('dragging'); from = null; });
    grid.addEventListener('dragover', (e) => {
      e.preventDefault();
      grid.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before'));
      const t = e.target.closest('.card[data-idx]');
      if (t) t.classList.add('drop-before');
      grid.classList.toggle('drop-end', !t);
    });
    grid.addEventListener('dragleave', (e) => { if (!grid.contains(e.relatedTarget)) { grid.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before')); grid.classList.remove('drop-end'); } });
    grid.addEventListener('drop', (e) => {
      e.preventDefault();
      const t = e.target.closest('.card[data-idx]');
      const at = t ? Number(t.dataset.idx) : cur.items.length;
      grid.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before'));
      grid.classList.remove('drop-end');
      const data = e.dataTransfer.getData('text/plain');
      if (data.startsWith('move:')) {
        const i = Number(data.slice(5));
        if (i === at || i + 1 === at) return;
        const a = [...cur.items];
        const [x] = a.splice(i, 1);
        a.splice(at > i ? at - 1 : at, 0, x);
        saveItems(cur, a);
      } else if (data.startsWith('add:')) {
        const [report, chart] = data.slice(4).split('|');
        addChart(cur, report, chart, at);
      }
    });
  }
  async function addChart(cur, report, chart, at = cur.items.length) {
    if (cur.items.some((i) => i.report === report && i.chart === chart)) return;
    const a = [...cur.items];
    a.splice(at, 0, { report, chart });
    state.flash = `${report}|${chart}`;
    try { await saveItems(cur, a); }
    catch (e) { state.flash = null; announce('เพิ่มกราฟไม่สำเร็จ ลองใหม่'); return; }
    announce('เพิ่มกราฟแล้ว');
  }
  function announce(t) { const el = $('#live'); if (el) { el.textContent = ''; setTimeout(() => { el.textContent = t; }, 30); } }

  // ---------- "เพิ่มรายงาน" panel (HubSpot-style): stays beside the dashboard ----------
  const drawerOpen = () => !$('#drawer').hidden;
  const previewCache = new Map();
  let drawerState = { q: '', cat: 'all', view: store.get('drawer_view', 'list') };
  function openDrawer(cur) {
    if ($('#drawer').hidden) pushOverlay('drawer');
    $('#drawer').hidden = false;
    document.body.classList.add('with-drawer');
    refreshDrawer(cur);
    $('#dr-q').focus();
  }
  function closeDrawer() { hideDrawer(); popOverlay('drawer'); }
  // Page code that leaves the drawer behind (not the person) only hides it.
  function hideDrawer() {
    dropOverlay('drawer');
    $('#drawer').hidden = true;
    document.body.classList.remove('with-drawer');
    const b = $('#d-add'); if (b) b.focus();
  }
  function refreshDrawer(cur) {
    const d = $('#drawer');
    const has = (r, c) => cur.items.some((i) => i.report === r && i.chart === c);
    const q = drawerState.q.trim().toLowerCase();
    const cats = state.catalog.filter((c) => drawerState.cat === 'all' || c.id === drawerState.cat);
    const items = cats.flatMap((cat) => cat.reports.flatMap((r) => r.charts.map((c) => ({ cat, r, c })))).filter(({ r, c }) => !q || (c.title + ' ' + r.title + ' ' + r.th).toLowerCase().includes(q));
    $('#dr-list', d).className = 'dr-list ' + drawerState.view;
    $('#dr-count', d).textContent = `${items.length} กราฟ`;
    d.querySelectorAll('[data-cat]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cat === drawerState.cat)));
    d.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === drawerState.view)));
    $('#dr-list', d).innerHTML = items.map(({ r, c }) => `
      <li class="dr-item" draggable="${!has(r.id, c.id)}" data-key="${esc(r.id)}|${esc(c.id)}">
        ${drawerState.view === 'grid' ? `<div class="dr-prev" data-prev="${esc(r.id)}|${esc(c.id)}"><span class="muted">กำลังโหลดภาพตัวอย่าง…</span></div>` : `<span class="dr-icon" aria-hidden="true">${TYPE_ICON[c.type] || '▦'}</span>`}
        <div class="dr-text"><strong>${esc(c.title)}</strong><span>${esc(r.title)}</span></div>
        ${has(r.id, c.id) ? '<span class="added">เพิ่มแล้ว</span>' : `<button type="button" class="btn small dr-add" data-add="${esc(r.id)}|${esc(c.id)}" aria-label="เพิ่ม ${esc(c.title)}">+</button>`}
      </li>`).join('') || '<li class="empty">ไม่พบกราฟที่ตรงกับคำค้น</li>';
    if (drawerState.view === 'grid') drawPreviews(d);
  }
  const TYPE_ICON = { hbar: '▤', line: '⌇', doughnut: '◔', kpi: '#', groupbar: '▥' };
  async function drawPreviews(d) {
    for (const el of d.querySelectorAll('[data-prev]')) {
      const [report, chart] = el.dataset.prev.split('|');
      const key = report + '|' + query();
      try {
        if (!previewCache.has(key)) previewCache.set(key, api(`/api/v2/reports/${report}?${query()}`));
        const rep = await previewCache.get(key);
        const ch = rep.charts.find((x) => x.id === chart);
        if (!ch || !hasData(ch)) { el.innerHTML = '<span class="muted">ไม่มีข้อมูลในช่วงนี้</span>'; continue; }
        el.innerHTML = '';
        drawPreview(el, ch);
      } catch { el.innerHTML = '<span class="muted">ดูตัวอย่างไม่ได้</span>'; }
    }
  }
  function drawPreview(el, ch) {
    if (ch.type === 'kpi') { el.innerHTML = `<span class="kpi-mini">${esc(fmt(ch.value, 'baht'))}</span>`; return; }
    if (!window.Chart) return;
    const c = document.createElement('canvas');
    c.setAttribute('aria-hidden', 'true');
    el.appendChild(c);
    const pal = PALETTE();
    const n = Math.min(6, (ch.labels || []).length);
    const type = ch.type === 'hbar' || ch.type === 'groupbar' ? 'bar' : ch.type;
    const data = ch.type === 'groupbar' ? { labels: ch.labels, datasets: ch.datasets.map((x, i) => ({ data: x.values, backgroundColor: pal[i % 4] })) }
      : { labels: ch.labels.slice(0, ch.type === 'line' ? undefined : n), datasets: [{ data: ch.values.slice(0, ch.type === 'line' ? undefined : n), backgroundColor: ch.type === 'doughnut' ? ['#2f6fb0', '#d9822b', '#3a9a6b', '#8a5cc2', '#c2415b', '#7a8b99'] : pal[0], borderColor: pal[0], pointRadius: 0, fill: ch.type === 'line', borderWidth: 2 }] };
    state.charts.push(new Chart(c, { type, data, options: { indexAxis: ch.type === 'hbar' ? 'y' : 'x', animation: false, responsive: true, maintainAspectRatio: false, events: [], plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: type === 'doughnut' ? {} : { x: { display: false }, y: { display: false } } } }));
  }
  function wireDrawer() {
    const d = $('#drawer');
    $('#dr-close', d).addEventListener('click', closeDrawer);
    $('#dr-q', d).addEventListener('input', (e) => { drawerState.q = e.target.value; refreshDrawer(state.curDash); });
    d.addEventListener('click', (e) => {
      const cat = e.target.closest('[data-cat]'); if (cat) { drawerState.cat = cat.dataset.cat; refreshDrawer(state.curDash); return; }
      const v = e.target.closest('[data-view]'); if (v) { drawerState.view = v.dataset.view; store.set('drawer_view', v.dataset.view); refreshDrawer(state.curDash); return; }
      const add = e.target.closest('[data-add]'); if (add) { add.disabled = true; const [report, chart] = add.dataset.add.split('|'); addChart(state.curDash, report, chart); }
    });
    d.addEventListener('dragstart', (e) => { const it = e.target.closest('.dr-item[data-key]'); if (!it) return; e.dataTransfer.setData('text/plain', 'add:' + it.dataset.key); e.dataTransfer.effectAllowed = 'copy'; });
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  }
  async function saveItems(cur, items) {
    const out = await api('/api/v2/dashboards/' + cur.id, { method: 'PUT', body: { items } });
    cur.items = out.items;
    await renderDashGrid(cur);
  }
  function move(cur, i, d) { const a = [...cur.items]; [a[i], a[i + d]] = [a[i + d], a[i]]; saveItems(cur, a); }
  function renameDash(cur) {
    openModal('เปลี่ยนชื่อแดชบอร์ด', `<form id="rn" class="picker"><label for="rn-in">ชื่อ</label><input id="rn-in" maxlength="120" value="${esc(cur.name)}" required><p class="err" id="rn-err"></p><div class="edit-bar"><button class="btn primary" type="submit">บันทึก</button></div></form>`);
    $('#rn').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = $('#rn-in').value.trim();
      if (!v) { $('#rn-err').textContent = 'ใส่ชื่อก่อน'; return; }
      await api('/api/v2/dashboards/' + cur.id, { method: 'PUT', body: { name: v } });
      closeModal(); pageDashboards(cur.id);
    });
  }
  function confirmBox(msg, fn, onNo) {
    openModal('ยืนยัน', `<p>${esc(msg)}</p><div class="edit-bar"><button id="cf-yes" class="btn danger">ยืนยัน</button><button id="cf-no" class="btn">ยกเลิก</button></div>`);
    $('#cf-no').addEventListener('click', () => { closeModal(); if (onNo) onNo(); });
    $('#cf-yes').addEventListener('click', async () => { closeModal(); await fn(); });
  }
  // ---------- แจ้งทีมงาน: Bug / Request from customers (Sukit 2026-12-20) ----------
  // Goes to the KSS inbox (ผู้ดูแล KSS › เรื่องที่ลูกค้าแจ้ง): bugs with the problems, requests with the ideas.
  const SUP_TYPE = [
    ['bug', 'แจ้งปัญหา', 'ตัวเลขไม่ตรง หน้าจอผิดพลาด หรือใช้งานไม่ได้'],
    ['request', 'ขอเพิ่มความสามารถ', 'รายงาน กราฟ หรือการทำงานที่อยากให้มี'],
    ['howto', 'ถามวิธีใช้', 'ไม่แน่ใจว่าต้องทำอย่างไร'],
  ];
  const SUP_KIND = { bug: 'แจ้งปัญหา', request: 'ขอเพิ่มความสามารถ', howto: 'ถามวิธีใช้', data: 'ตัวเลข/ข้อมูลไม่ตรง', connect: 'เชื่อมต่อข้อมูล', billing: 'แพ็กเกจ/ชำระเงิน', wish: 'อยากเห็นข้อมูลเพิ่ม', feedback: 'ความเห็น', other: 'เรื่องอื่น' };
  const SUP_STATUS = { open: 'รอทีมงาน', doing: 'กำลังดูแล', done: 'เรียบร้อย' };
  // Page paths shown to customers by name, not by URL.
  const pageName = (p) => {
    if (!p) return '';
    const m = [[/^\/v2\/reports\/?$/, 'หน้ารายงาน'], [/^\/v2\/reports\//, 'รายงาน'], [/^\/v2\/dashboards/, 'แดชบอร์ด'], [/^\/v2\/settings/, 'ตั้งค่า'], [/^\/v2\/pos/, 'ยอดขาย POS']].find(([re]) => re.test(p));
    if (!m) return p;
    const id = p.replace(/^\/v2\/reports\/?/, '');
    return m[1] === 'รายงาน' && id ? `รายงาน ${decodeURIComponent(id)}` : m[1];
  };
  let lastPage = '';
  const fmtTime = (v) => { if (!v) return ''; const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z'); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(window.I18N ? I18N.locale() : 'th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  async function refreshSupBadge() {
    try { const d = await api('/api/support/mine'); const b = $('#sup-badge'); if (b) { b.textContent = d.unseen || ''; b.hidden = !d.unseen; } } catch { /* quiet */ }
  }
  // Shrink a screenshot in the browser so it fits the 1.5 MB limit (JPEG, longest side 1600px).
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error('แนบได้เฉพาะรูป JPG, PNG หรือ WebP'));
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        const out = c.toDataURL('image/jpeg', 0.85);
        if (out.length * 0.75 > 1.5 * 1024 * 1024) reject(new Error('รูปใหญ่เกิน 1.5 MB')); else resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('เปิดรูปนี้ไม่ได้')); };
      img.src = url;
    });
  }
  async function pageSupport() {
    setNav('support');
    destroyCharts();
    if (drawerOpen()) hideDrawer();
    $('.filters').hidden = true;
    const from = lastPage && !lastPage.startsWith('/v2/support') ? lastPage : '';
    const r0 = rangeOf(state.filters);
    let branches = [];
    try { branches = (await api('/api/v2/filters')).branches || []; } catch { /* list stays empty */ }
    const opt = (v) => `<option value="${esc(v)}"${v === state.filters.branch ? ' selected' : ''}>${esc(v)}</option>`;
    main().innerHTML = `
      <div class="pagehead"><div><h1>แจ้งทีมงาน</h1><p class="muted">แจ้งปัญหา ขอเพิ่มความสามารถ หรือถามวิธีใช้ ทีม KSS เห็นทุกเรื่องและตอบกลับที่หน้านี้</p></div></div>
      <div class="sup-page">
        <form id="sup-form" class="card sup-form" novalidate>
          <fieldset class="sup-types"><legend>เรื่องอะไร</legend>${SUP_TYPE.map(([k, l, h], i) => `<label class="radio"><input type="radio" name="kind" value="${k}" ${i === 0 ? 'checked' : ''}><span><strong>${esc(l)}</strong><span class="muted small">${esc(h)}</span></span></label>`).join('')}</fieldset>
          <label for="sup-title">หัวข้อ</label><input id="sup-title" maxlength="100" required placeholder="เช่น ยอดซื้อสาขาสยามไม่ตรงกับ FMH">
          <label for="sup-msg">รายละเอียด</label><textarea id="sup-msg" rows="5" maxlength="850" required placeholder="เห็นอะไร และควรเป็นอะไร"></textarea>
          <div class="sup-bug">
            <div class="sup-2">
              <div><label for="sup-branch">สาขา <span class="muted small">(ถ้ามี)</span></label>
                <select id="sup-branch"><option value="">ไม่ระบุ / ทุกสาขา</option>${branches.map(opt).join('')}</select></div>
              <div><label for="sup-doc">เลขที่ PO / GRN / ใบแจ้งหนี้ <span class="muted small">(ถ้ามี)</span></label><input id="sup-doc" maxlength="80" placeholder="เช่น PO2026-0142"></div>
            </div>
            <div class="sup-2">
              <div><label for="sup-start">ช่วงวันที่ที่เจอปัญหา ตั้งแต่</label><input id="sup-start" type="date" value="${esc(r0.start)}"></div>
              <div><label for="sup-end">ถึง</label><input id="sup-end" type="date" value="${esc(r0.end)}"></div>
            </div>
          </div>
          <label class="check"><input type="checkbox" id="sup-urgent"> <span>กระทบงานวันนี้ <span class="muted small">(เช่น สั่งของหรือปิดรอบบัญชีไม่ได้)</span></span></label>
          <label for="sup-img">แนบรูปหน้าจอ <span class="muted small">(ถ้ามี, 1 รูป)</span></label>
          <input id="sup-img" type="file" accept="image/png,image/jpeg,image/webp">
          ${from ? `<p class="muted small">แนบหน้าที่เปิดอยู่ก่อนหน้านี้ไปด้วย: ${esc(pageName(from))}</p>` : ''}
          <p class="err" id="sup-err" role="alert"></p><p class="ok" id="sup-ok" role="status"></p>
          <div class="edit-bar"><button class="btn primary" type="submit" id="sup-go">ส่งเรื่อง</button></div>
        </form>
        <section class="sup-side"><h2>เรื่องที่แจ้งไว้</h2><div id="sup-list"><p class="muted">กำลังโหลด…</p></div></section>
      </div>`;
    const form = $('#sup-form');
    const syncKind = () => { $('.sup-bug').hidden = form.kind.value !== 'bug'; };
    form.querySelectorAll('input[name=kind]').forEach((r) => r.addEventListener('change', syncKind));
    const list = async () => {
      const d = await api('/api/support/mine');
      $('#sup-list').innerHTML = d.list.length ? `<ul class="sup-mine">${d.list.map((r) => `<li class="ln-row${r.reply_unseen ? ' unseen' : ''}" data-id="${r.id}"><div class="ln-main">
        <strong>${r.urgent ? '<span class="tag warn">กระทบงานวันนี้</span> ' : ''}${esc(r.message.split('\n')[0].replace(/^หัวข้อ: /, ''))}</strong>
        <span class="muted small">${esc(SUP_KIND[r.kind] || r.kind)} · ${esc(SUP_STATUS[r.status] || r.status)}${r.reopened ? ` · เปิดใหม่ ${r.reopened} ครั้ง` : ''} · ${esc(fmtTime(r.created_at))}${r.who ? ' · ' + esc(r.who) : ''}</span>
        ${r.has_image ? `<a class="small" href="/api/support/${r.id}/image" target="_blank" rel="noopener">ดูรูปที่แนบ</a>` : ''}
        ${r.followup ? `<p class="small"><strong>แจ้งเพิ่ม:</strong> ${esc(r.followup)}</p>` : ''}
        ${r.note ? `<p class="sup-reply"><strong>ทีม KSS:</strong> ${esc(r.note)}</p>` : ''}
        ${r.status === 'done' ? (r.confirmed_at ? '<p class="muted small">ยืนยันแล้วว่าใช้ได้</p>'
          : `<div class="sup-act"><button class="btn small" type="button" data-confirm>แก้แล้ว ใช้ได้</button><button class="btn small ghost" type="button" data-reopen>ยังไม่หาย</button></div>`) : ''}
      </div></li>`).join('')}</ul>` : '<p class="muted">ยังไม่มีเรื่องที่แจ้ง</p>';
      $('#sup-list').querySelectorAll('[data-confirm]').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try { await api(`/api/support/${b.closest('li').dataset.id}/confirm`, { method: 'POST', body: {} }); await list(); } catch (err) { b.disabled = false; b.insertAdjacentHTML('afterend', `<span class="err" role="alert"> ${esc(err.message)}</span>`); }
      }));
      $('#sup-list').querySelectorAll('[data-reopen]').forEach((b) => b.addEventListener('click', () => {
        const id = b.closest('li').dataset.id;
        openModal('ยังไม่หาย', `<form id="ro-form" novalidate><label for="ro-msg">ตอนนี้ยังเห็นอะไรอยู่</label><textarea id="ro-msg" rows="4" maxlength="900" required></textarea>
          <p class="err" id="ro-err" role="alert"></p><div class="edit-bar"><button class="btn primary" type="submit">เปิดเรื่องอีกครั้ง</button></div></form>`);
        $('#ro-msg').focus();
        $('#ro-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const m = $('#ro-msg').value.trim();
          if (m.length < 5) { $('#ro-err').textContent = 'เล่าอีกนิดว่ายังเห็นอะไรอยู่'; return; }
          try { await api(`/api/support/${id}/reopen`, { method: 'POST', body: { message: m } }); closeModal(); await list(); } catch (err) { $('#ro-err').textContent = err.message; }
        });
      }));
      if (d.unseen) { await api('/api/support/seen', { method: 'POST', body: {} }).catch(() => {}); refreshSupBadge(); }
    };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#sup-err').textContent = ''; $('#sup-ok').textContent = '';
      const title = $('#sup-title').value.trim(), msg = $('#sup-msg').value.trim(), kind = form.kind.value;
      if (title.length < 3) { $('#sup-err').textContent = 'ใส่หัวข้อสั้นๆ'; $('#sup-title').focus(); return; }
      if (msg.length < 5) { $('#sup-err').textContent = 'เล่ารายละเอียดอีกนิด'; $('#sup-msg').focus(); return; }
      const st = $('#sup-start').value, en = $('#sup-end').value;
      if (kind === 'bug' && st && en && st > en) { $('#sup-err').textContent = 'วันเริ่มต้องไม่หลังวันสุดท้าย'; $('#sup-start').focus(); return; }
      const go = $('#sup-go'); go.disabled = true;
      try {
        const f = $('#sup-img').files[0];
        const image = f ? await shrinkImage(f) : undefined;
        const context = { page: pageName(from || location.pathname) };
        if (kind === 'bug') {
          if (st || en) context.date_range = `${st || '?'} ถึง ${en || '?'}`;
          if ($('#sup-branch').value) context.branch = $('#sup-branch').value;
          if ($('#sup-doc').value.trim()) context.doc_ref = $('#sup-doc').value.trim();
          if (state.filters.supplier) context.supplier = state.filters.supplier;
        }
        await api('/api/support', { method: 'POST', body: { kind, message: `หัวข้อ: ${title}\n${msg}`, urgent: $('#sup-urgent').checked, image, context } });
        form.reset(); $('#sup-start').value = r0.start; $('#sup-end').value = r0.end; syncKind();
        $('#sup-ok').textContent = 'ส่งเรื่องแล้ว ทีม KSS จะตอบกลับที่หน้านี้';
        await list();
      } catch (err) { $('#sup-err').textContent = err.message; }
      go.disabled = false;
    });
    await list();
  }
  // ---------- KSS admin (public/v2-admin.js) ----------
  async function pageAdmin(path) {
    setNav('admin');
    destroyCharts();
    if (drawerOpen()) hideDrawer();
    $('.filters').hidden = true;
    if (state.user.role !== 'kss_superadmin') { main().innerHTML = '<div class="empty"><p>หน้านี้สำหรับทีม KSS เท่านั้น</p></div>'; return; }
    await window.V2Admin.render(main(), {
      userId: state.user.id, isKss: true, isAdmin: true,
      openModal, closeModal, errorBox, confirmBox, go, setGuard: (fn) => { guard = fn; }, refresh: () => pageAdmin(path),
      // Open one company's dashboards from its admin page.
      viewCompany: (id, name, to = '/v2/dashboards') => {
        const sel = $('#company-pick');
        if (sel && [...sel.options].every((o) => o.value !== String(id))) sel.insertAdjacentHTML('beforeend', `<option value="${id}">${esc(name)}</option>`);
        // Switch company without the picker's own reload, then go straight to the page asked for.
        state.companyId = String(id); state.companyName = name; store.set('company', String(id));
        if (sel) sel.value = String(id);
        state.filters.branch = ''; state.filters.supplier = ''; loadFilterLists();
        if (/[?&]edit=1/.test(to)) editing = true;
        go(to.replace(/\?edit=1$/, ''));
      },
    }, path);
  }
  // ---------- POS sales (own page; code lives in public/v2-settings.js) ----------
  async function pagePos() {
    setNav('pos');
    destroyCharts();
    if (drawerOpen()) hideDrawer();
    $('.filters').hidden = true;
    await window.V2Settings.renderPosPage(main(), {
      companyId: state.companyId, companyName: state.companyName || state.user.company_name, userId: state.user.id,
      isKss: state.user.role === 'kss_superadmin', isAdmin: state.user.role === 'kss_superadmin' || state.user.role === 'company_admin',
      openModal, closeModal, errorBox, confirmBox, go, setGuard: (fn) => { guard = fn; },
    });
  }
  // ---------- settings (public/v2-settings.js) ----------
  async function pageSettings(section, sub) {
    setNav('settings');
    destroyCharts();
    if (drawerOpen()) hideDrawer();
    $('.filters').hidden = true;
    await window.V2Settings.render(main(), {
      companyId: state.companyId, companyName: state.companyName || state.user.company_name, userId: state.user.id,
      isKss: state.user.role === 'kss_superadmin', isAdmin: state.user.role === 'kss_superadmin' || state.user.role === 'company_admin',
      openModal, closeModal, errorBox, confirmBox, go, setGuard: (fn) => { guard = fn; },
    }, section, sub);
  }

  // ---------- router ----------
  async function route() {
    const p = location.pathname.replace(/\/+$/, '');
    if (!location.pathname.startsWith('/v2/support')) lastPage = location.pathname;
    lastUrl = location.pathname + location.search;
    guard = null;
    if (!$('#modal').hidden) { dropOverlay('modal'); hideModal(); }
    $('.filters').hidden = false;
    try {
      let m;
      if ((m = p.match(/^\/v2\/reports\/([\w-]+)$/))) await pageReport(m[1]);
      else if (p === '/v2/reports') await pageReports();
      else if ((m = p.match(/^\/v2\/dashboards\/(\d+)$/))) await pageDashboards(m[1]);
      else if (p === '/v2/pos') await pagePos();
      else if ((m = p.match(/^\/v2\/settings(?:\/([\w-]+))?(?:\/(\d+))?$/))) await pageSettings(m[1], m[2]);
      else if ((m = p.match(/^\/v2\/admin(?:\/(.*))?$/))) await pageAdmin((m[1] || '').split('/').filter(Boolean));
      else if (p === '/v2/support') await pageSupport();
      else await pageDashboards(null);
    } catch (e) {
      errorBox(main(), e, route);
    }
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link], a[data-nav], a.rail-logo');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    go(a.getAttribute('href')).then(() => main().focus({ preventScroll: true }));
  });
  window.addEventListener('popstate', onPop);
  window.addEventListener('beforeunload', (e) => { if (guard && guard()) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- boot ----------
  function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#login-email').focus(); }
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    const email = $('#login-email').value.trim();
    const password = $('#login-pass').value;
    if (!email || !password) { $('#login-err').textContent = 'กรอกอีเมลและรหัสผ่าน'; return; }
    const res = await fetch('/api/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { $('#login-err').textContent = d.error === 'Invalid email or password' ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' : d.error || 'เข้าสู่ระบบไม่สำเร็จ'; return; }
    boot();
  });
  $('#logout').addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); location.href = '/v2'; });
  $('#modal-close').addEventListener('click', closeModal);
  // Account menu (top right): change password, sign out.
  (function acctMenu() {
    const b = $('#acct-btn'), m = $('#acct-menu');
    const set = (open) => { m.hidden = !open; b.setAttribute('aria-expanded', String(open)); if (open) m.querySelector('button').focus(); };
    b.addEventListener('click', (e) => { e.stopPropagation(); set(m.hidden); });
    document.addEventListener('click', (e) => { if (!e.target.closest('.acct')) set(false); });
    m.addEventListener('keydown', (e) => {
      const items = [...m.querySelectorAll('button')], i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { set(false); b.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1].focus(); }
    });
    b.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); set(true); } });
    m.addEventListener('click', () => set(false));
  })();
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const a1 = $('#pw-new').value, a2 = $('#pw-new2').value;
    if (a1.length < 8) { $('#pw-err').textContent = 'รหัสผ่านต้องมีอย่างน้อย 8 ตัว'; return; }
    if (a1 !== a2) { $('#pw-err').textContent = 'รหัสผ่านสองช่องไม่ตรงกัน'; return; }
    const r = await fetch('/api/auth/change-password', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ new_password: a1 }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('#pw-err').textContent = d.error || 'บันทึกไม่สำเร็จ'; return; }
    $('#pwchange').hidden = true; boot();
  });
  // Change one's own password (current password required).
  $('#pw-btn').addEventListener('click', () => {
    openModal('เปลี่ยนรหัสผ่าน', `<form id="pc" class="picker" novalidate>
      <label for="pc-cur">รหัสผ่านปัจจุบัน</label><input id="pc-cur" type="password" autocomplete="current-password" required>
      <label for="pc-new">รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)</label><input id="pc-new" type="password" autocomplete="new-password" minlength="8" required>
      <p class="err" id="pc-err" role="alert"></p><p class="ok" id="pc-ok" role="status"></p>
      <div class="edit-bar"><button class="btn primary" type="submit">บันทึก</button></div></form>`);
    $('#pc').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#pc-err').textContent = '';
      if ($('#pc-new').value.length < 8) { $('#pc-err').textContent = 'รหัสผ่านต้องมีอย่างน้อย 8 ตัว'; return; }
      const r = await fetch('/api/auth/change-password', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current_password: $('#pc-cur').value, new_password: $('#pc-new').value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { $('#pc-err').textContent = d.error === 'Current password is incorrect' ? 'รหัสผ่านปัจจุบันไม่ถูกต้อง' : d.error || 'บันทึกไม่สำเร็จ'; return; }
      $('#pc-ok').textContent = 'เปลี่ยนรหัสผ่านแล้ว';
      setTimeout(closeModal, 1200);
    });
  });
  (function langButton() {
    const b = $('#lang-btn'); if (!b || !window.I18N) return;
    b.textContent = I18N.lang === 'en' ? 'ไทย' : 'EN';
    b.title = I18N.lang === 'en' ? 'เปลี่ยนเป็นภาษาไทย' : 'Switch to English';
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', async () => {
      if (guard && guard()) return confirmBox(UNSAVED, () => { guard = null; b.click(); });
      const next = I18N.lang === 'en' ? 'th' : 'en';
      try { await fetch('/api/auth/language', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: next }) }); } catch { /* still switch here */ }
      I18N.adopt(next);
    });
  })();
  wireDrawer();
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });
  $('#f-range').addEventListener('change', (e) => { if (e.target.value === 'custom') { state.filters.range = 'custom'; syncFilterUi(); $('#f-start').focus(); return; } setFilter({ range: e.target.value }); });
  $('#f-apply').addEventListener('click', () => {
    const s = $('#f-start').value; const en = $('#f-end').value;
    if (!s || !en) return;
    setFilter({ range: 'custom', start: s <= en ? s : en, end: s <= en ? en : s });
  });
  $('#f-branch').addEventListener('change', (e) => setFilter({ branch: e.target.value }));
  $('#f-supplier').addEventListener('change', (e) => setFilter({ supplier: e.target.value }));

  async function boot() {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) return showLogin();
    state.user = (await res.json()).user;
    // Interface language is per user, the same setting as the old dashboard.
    if (window.I18N && (state.user.language || 'th') !== I18N.lang) return I18N.adopt(state.user.language);
    // A temporary password from KSS or a company admin must be replaced before anything else.
    if (state.user.must_change_password) { $('#login').hidden = true; $('#app').hidden = true; $('#pwchange').hidden = false; $('#pw-new').focus(); return; }
    $('#login').hidden = true; $('#app').hidden = false;
    const whoFull = `${state.user.display_name || state.user.email}${state.user.company_name ? ' · ' + state.user.company_name : ''}`;
    $('#who-name').textContent = whoFull;
    $('#acct-full').textContent = whoFull;
    $('#acct-initial').textContent = (state.user.display_name || state.user.email || '?').trim().charAt(0).toUpperCase();
    $('#acct-btn').setAttribute('aria-label', `บัญชี: ${whoFull}`);
    $('#nav-pos').hidden = !(state.user.role === 'kss_superadmin' || state.user.role === 'company_admin');
    if (state.user.role === 'kss_superadmin') {
      $('#nav-admin').hidden = false;
      const sel = $('#company-pick');
      try {
        const r = await fetch('/api/admin/companies', { credentials: 'same-origin' });
        const d = await r.json();
        const list = (d.companies || d || []).filter((c) => c && c.id);
        sel.innerHTML = list.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
        state.companyId = store.get('company', null) && list.some((c) => String(c.id) === String(store.get('company'))) ? store.get('company') : list[0] && list[0].id;
        sel.value = state.companyId;
        state.companyName = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : '';
        sel.hidden = false;
        sel.addEventListener('change', () => { state.companyId = sel.value; state.companyName = sel.options[sel.selectedIndex].text; store.set('company', sel.value); state.filters.branch = ''; state.filters.supplier = ''; loadFilterLists(); route(); });
      } catch { /* no picker */ }
    } else {
      state.companyId = state.user.company_id;
      $('#nav-support').hidden = false;
      refreshSupBadge();
    }
    state.catalog = (await api('/api/v2/catalog')).categories;
    syncFilterUi();
    await loadFilterLists();
    route();
  }
  boot();
})();
