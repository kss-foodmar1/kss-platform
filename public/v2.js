/* KSS Dashboard 2.0 front end (Notion "KSS Dashboard 2.0").
   Pages: /v2/dashboards[/:id]  /v2/reports  /v2/reports/:id[?tab=table]
   Data: /api/v2/* (routes/v2.js). Charts: Chart.js (loaded deferred). */
(function () {
  'use strict';

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NF0 = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 0 });
  const NF2 = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
    if (!res.ok) throw new Error(data.error || 'เกิดข้อผิดพลาด ' + res.status);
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
    const unitLabel = ch.unit === 'docs' ? 'จำนวนใบ' : ch.unit === 'pct' ? 'เปอร์เซ็นต์' : ch.unit === 'index' ? 'ดัชนี' : (opts.vat || 'ก่อน VAT');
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
    if (ch.drill && hasData(ch)) foot.insertAdjacentHTML('beforeend', '<span>คลิกที่กราฟเพื่อดูรายการ</span>');
    if (opts.link) foot.insertAdjacentHTML('beforeend', `<a href="/v2/reports/${esc(reportId)}" data-link>เปิดรายงาน</a>`);
    return card;
  }
  const hasData = (ch) => (ch.type === 'kpi' ? ch.count > 0 : ch.type === 'groupbar' ? (ch.labels || []).length > 0 : (ch.values || []).some((v) => v));

  function drawChart(box, reportId, ch) {
    if (ch.error) { box.innerHTML = `<p class="empty">คำนวณกราฟนี้ไม่ได้: ${esc(ch.error)}</p>`; return; }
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
    box.innerHTML = `<div class="chart-box${tall ? ' tall' : ''}"><canvas role="img" aria-label="${esc(ch.title)}"></canvas></div>`;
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
      const many = ['#2f6fb0', '#d9822b', '#3a9a6b', '#8a5cc2', '#c2415b', '#7a8b99', '#b5a23c'];
      cfg = { type: 'doughnut', data: { labels: ch.labels, datasets: [{ data: ch.values, backgroundColor: many, borderWidth: 0 }] },
        options: { plugins: { legend: { position: 'right', labels: { color: ink(), font: { family: 'IBM Plex Sans Thai' } } }, tooltip: { callbacks: { label: tip } } }, cutout: '58%' } };
    } else if (ch.type === 'line') {
      cfg = { type: 'line', data: { labels: ch.labels.map(dayLabel), datasets: [{ data: ch.values, borderColor: pal[0], backgroundColor: pal[0] + '22', fill: true, tension: 0.3, pointRadius: ch.labels.length > 45 ? 0 : 3, borderWidth: 2 }] },
        options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: tip } } }, scales: { x: { grid: { display: false }, ticks: { ...tick, maxTicksLimit: 10 } }, y: { grid, ticks: { ...tick, callback: (v) => short(v, ch.unit) }, beginAtZero: ch.unit !== 'index' } } } };
    } else if (ch.type === 'groupbar') {
      cfg = { type: 'bar', data: { labels: ch.labels.map(dayLabel), datasets: ch.datasets.map((d, i) => ({ label: d.label, data: d.values, backgroundColor: pal[i % 4], borderRadius: 3, categoryPercentage: 0.8, barPercentage: 0.95 })) },
        options: { plugins: { legend: { position: 'bottom', labels: { color: ink(), font: { family: 'IBM Plex Sans Thai' } } }, tooltip: { callbacks: { label: tip } } }, scales: { x: { grid: { display: false }, ticks: tick }, y: { grid, ticks: { ...tick, callback: (v) => short(v, ch.unit) } } } } };
    } else {
      cfg = { type: 'bar', data: { labels: ch.labels, datasets: [{ data: ch.values, backgroundColor: ch.values.map((v) => (v < 0 ? pal[1] : pal[0])), borderRadius: 3, maxBarThickness: 28 }] },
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
    load().catch((e) => { $('#modal-body').innerHTML = `<p class="err">${esc(e.message)}</p>`; });
  }
  let lastFocus = null;
  function openModal(title, html) {
    lastFocus = document.activeElement;
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = html;
    $('#modal').hidden = false;
    $('#modal-close').focus();
  }
  function closeModal() { $('#modal').hidden = true; if (lastFocus) lastFocus.focus(); }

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
    const when = s ? s.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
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
    main().querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { history.pushState(null, '', `/v2/reports/${id}${b.dataset.tab === 'table' ? '?tab=table' : ''}`); route(); }));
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
    load().catch((e) => { $('#rbody').innerHTML = `<p class="err">${esc(e.message)}</p>`; });
  }

  function valueFlowView(body, rep) {
    const ch = rep.charts[0];
    if (!rep.has_pos) body.insertAdjacentHTML('beforeend', '<p class="banner info">ยังไม่มียอดขายหน้าร้านจาก POS แท่งแรกและเปอร์เซ็นต์จะว่าง อัปโหลดไฟล์ POS ได้ที่หน้าเดิม</p>');
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.appendChild(chartCard('value-flow', ch, { vat: 'ก่อน VAT' }));
    body.appendChild(grid);
    const rows = ch.table || [];
    if (!rows.length) return;
    const line = (label, fn) => `<tr><th scope="row">${esc(label)}</th>${rows.map((r) => `<td class="num">${esc(fn(r))}</td>`).join('')}</tr>`;
    body.insertAdjacentHTML('beforeend', `<div class="tablewrap" style="margin-top:16px"><table class="flowtable"><thead><tr><th></th>${rows.map((r) => `<th class="num">${esc(dayLabel(r.month))}</th>`).join('')}</tr></thead><tbody>
      ${line('สาขาซื้อของ % ของยอดขาย', (r) => (r.buy_pct == null ? '–' : NF2.format(r.buy_pct) + '%'))}
      ${line('ซื้อตรงจากซัพพลายเออร์', (r) => fmt(r.direct, 'baht'))}
      ${line('ส่วนต่างครัวกลาง', (r) => fmt(r.ck_margin, 'baht'))}
    </tbody></table></div><p class="card-note" style="margin-top:8px">ส่วนต่างครัวกลาง = สาขาซื้อจากครัวกลาง − ครัวกลางซื้อเข้า ในเดือนเดียวกัน (ไม่คิดสต็อกยกมา)</p>`);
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
    load().catch((e) => { $('#tview').innerHTML = `<p class="err">${esc(e.message)}</p>`; });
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
    main().querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => { history.pushState(null, '', '/v2/dashboards/' + b.dataset.d); route(); }));
    const on = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
    on('#d-edit', () => { editing = true; pageDashboards(cur.id); });
    on('#d-done', () => { editing = false; pageDashboards(cur.id); });
    on('#d-new', async () => { const n = await api('/api/v2/dashboards', { method: 'POST', body: { name: 'แดชบอร์ดใหม่', items: [] } }); editing = true; history.pushState(null, '', '/v2/dashboards/' + n.id); route(); });
    on('#d-rename', () => renameDash(cur));
    on('#d-del', () => confirmBox(`ลบแดชบอร์ด "${cur.name}"? รายงานไม่ถูกลบ`, async () => { await api('/api/v2/dashboards/' + cur.id, { method: 'DELETE' }); editing = false; history.pushState(null, '', '/v2/dashboards'); route(); }));
    on('#d-add', () => pickReports(cur));
    await renderDashGrid(cur);
  }

  async function renderDashGrid(cur) {
    const grid = $('#dgrid');
    if (!cur.items.length) { grid.innerHTML = `<p class="empty" style="grid-column:1/-1">แดชบอร์ดนี้ยังไม่มีรายงาน${state.canEdit ? ' กด "จัดการแดชบอร์ด" แล้ว "+ เพิ่มรายงาน"' : ''}</p>`; return; }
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
        tools.push(mk('ลบ', 'เอาออกจากแดชบอร์ด', () => saveItems(cur, cur.items.filter((_, i) => i !== idx))));
      }
      grid.appendChild(chartCard(it.report, ch, { vat: rep.vat, reportTitle: meta ? meta.title : '', link: true, tools, reload: () => renderDashGrid(cur) }));
    });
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
  function confirmBox(msg, fn) {
    openModal('ยืนยัน', `<p>${esc(msg)}</p><div class="edit-bar"><button id="cf-yes" class="btn danger">ยืนยัน</button><button id="cf-no" class="btn">ยกเลิก</button></div>`);
    $('#cf-no').addEventListener('click', closeModal);
    $('#cf-yes').addEventListener('click', async () => { closeModal(); await fn(); });
  }
  function pickReports(cur) {
    const has = (r, c) => cur.items.some((i) => i.report === r && i.chart === c);
    const render = () => state.catalog.map((cat) => `<section><h3>${esc(cat.label)} · ${esc(cat.th)}</h3>${cat.reports.map((r) => r.charts.map((c) => `
      <div class="pick-row"><span>${esc(c.title)}<br><span class="muted" style="font-size:12px">${esc(r.title)}</span></span>
      ${has(r.id, c.id) ? '<span class="added">เพิ่มแล้ว</span>' : `<button class="btn small" data-add="${esc(r.id)}|${esc(c.id)}">เพิ่ม</button>`}</div>`).join('')).join('')}</section>`).join('');
    openModal('เพิ่มรายงานเข้าแดชบอร์ด', `<div class="picker">${render()}</div>`);
    $('#modal-body').addEventListener('click', async function onAdd(e) {
      const b = e.target.closest('[data-add]');
      if (!b) return;
      const [report, chart] = b.dataset.add.split('|');
      b.disabled = true;
      const out = await api('/api/v2/dashboards/' + cur.id, { method: 'PUT', body: { items: cur.items.concat([{ report, chart }]) } });
      cur.items = out.items;
      b.outerHTML = '<span class="added">เพิ่มแล้ว</span>';
      renderDashGrid(cur);
    });
  }

  // ---------- router ----------
  async function route() {
    const p = location.pathname.replace(/\/+$/, '');
    try {
      let m;
      if ((m = p.match(/^\/v2\/reports\/([\w-]+)$/))) await pageReport(m[1]);
      else if (p === '/v2/reports') await pageReports();
      else if ((m = p.match(/^\/v2\/dashboards\/(\d+)$/))) await pageDashboards(m[1]);
      else await pageDashboards(null);
    } catch (e) {
      main().innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link], .nav a[data-nav="dashboards"], .nav a[data-nav="reports"]');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    history.pushState(null, '', a.getAttribute('href'));
    route();
    main().focus();
  });
  window.addEventListener('popstate', route);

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
    $('#login').hidden = true; $('#app').hidden = false;
    $('#who-name').textContent = `${state.user.display_name || state.user.email}${state.user.company_name ? ' · ' + state.user.company_name : ''}`;
    if (state.user.role === 'kss_superadmin') {
      const sel = $('#company-pick');
      try {
        const r = await fetch('/api/admin/companies', { credentials: 'same-origin' });
        const d = await r.json();
        const list = (d.companies || d || []).filter((c) => c && c.id);
        sel.innerHTML = list.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
        state.companyId = store.get('company', null) && list.some((c) => String(c.id) === String(store.get('company'))) ? store.get('company') : list[0] && list[0].id;
        sel.value = state.companyId;
        sel.hidden = false;
        sel.addEventListener('change', () => { state.companyId = sel.value; store.set('company', sel.value); state.filters.branch = ''; state.filters.supplier = ''; loadFilterLists(); route(); });
      } catch { /* no picker */ }
    } else {
      state.companyId = state.user.company_id;
    }
    state.catalog = (await api('/api/v2/catalog')).categories;
    syncFilterUi();
    await loadFilterLists();
    route();
  }
  boot();
})();
