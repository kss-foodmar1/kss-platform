// KSS Dashboard 2.0: one small page app. Pages: หน้าแรก, รายงาน, งานค้าง, โชโกะ, ตั้งค่า.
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
  const ago = (ts) => { if (!ts) return ''; const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000); return m < 60 ? `${Math.max(m, 1)} นาทีที่แล้ว` : m < 1440 ? `${Math.round(m / 60)} ชม.ที่แล้ว` : `${Math.round(m / 1440)} วันที่แล้ว`; };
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
    { key: 'bot', label: 'botname', ico: '✦' },
    { key: 'setup', label: 'ตั้งค่า', ico: '⚙', admin: true },
  ];
  const route = () => { const h = (location.hash || '#/').replace(/^#\/?/, ''); const [page, ...rest] = h.split('/'); return { page: page || 'home', rest }; };

  function shell(page) {
    const me = S.me;
    const c = me.company;
    const botName = (c && c.bot_name) || 'โชโกะ';
    const nav = PAGES.filter((p) => !p.admin || me.can_admin).map((p) =>
      `<a href="#/${p.key === 'home' ? '' : p.key}" class="${p.key === page ? 'on' : ''}"><span class="ico">${p.ico}</span>${p.key === 'bot' ? esc(botName) : p.label}${p.key === 'chase' && S.openCount ? `<span class="badge">${S.openCount}</span>` : ''}</a>`).join('');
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
      if (page === 'reports') await pageReports(m, rest);
      else if (page === 'chase') await pageChase(m);
      else if (page === 'bot') await pageBot(m);
      else if (page === 'setup' && S.me.can_admin) await pageSetup(m, rest);
      else await pageHome(m);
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

  // ---------- home ----------
  function tileHtml(t) {
    let val;
    if (t.unit === 'baht') val = `${baht(t.value)}<small>บาท</small>`;
    else if (t.unit === 'pct') val = pct(t.value);
    else val = `${t.value}<small>เรื่อง</small>`;
    let chg = '';
    if (t.change != null) {
      const good = t.lower_is_better ? t.change < 0 : t.change > 0;
      const cls = Math.abs(t.change) < 0.05 ? 'flat' : good ? 'up' : 'down';
      const arrow = t.change > 0 ? '▲' : t.change < 0 ? '▼' : '';
      chg = `<span class="chg ${cls}">${arrow} ${Math.abs(t.change).toFixed(1)}${t.change_unit === 'pts' ? ' จุด' : '%'}</span> <span class="muted">เทียบ 7 วันก่อน</span>`;
    } else if (t.sub) chg = `<span class="muted">${esc(t.sub)}</span>`;
    return `<div class="card tile ${t.key === 'chase' ? 'link' : ''}" ${t.key === 'chase' ? 'onclick="location.hash=\'#/chase\'"' : ''}><div class="lbl">${esc(t.label)}</div><div class="val">${val}</div>${chg}</div>`;
  }
  function outletRows(outlets, median) {
    const max = Math.max(60, ...outlets.map((o) => o.pct || 0)) * 1.05;
    return outlets.map((o) => {
      const flag = o.flag === 'high' ? `<span class="pill bad">▲ สูงกว่ากลาง ${o.vs_median.toFixed(1)} จุด</span>` : o.flag === 'low' ? `<span class="pill warn">▼ ต่ำกว่ากลาง ${Math.abs(o.vs_median).toFixed(1)} จุด</span>` : o.flag === 'no_sales' ? '<span class="pill mute">ไม่มียอดขาย</span>' : '<span class="pill good">ปกติ</span>';
      const bar = o.pct == null ? '' : `<div class="bar-cell"><div class="track"><div class="fill" style="width:${Math.min(100, (o.pct / max) * 100)}%"></div>${median != null ? `<div class="mark" style="left:${(median / max) * 100}%" title="ค่ากลาง ${pct(median)}"></div>` : ''}</div><b>${pct(o.pct)}</b></div>`;
      return `<tr><td>${esc(o.name)}</td><td class="num">${baht(o.sales)}</td><td class="num">${baht(o.purchases)}</td><td>${bar}</td><td>${flag}</td></tr>`;
    }).join('');
  }
  const JOB_ICON = { receiving: '📦', short: '⚖', count: '📋', approval: '✍', price: '💸' };
  const JOB_NAME = { receiving: 'ยังไม่กดรับของ', short: 'รับของไม่ครบ', count: 'ยังไม่ส่งนับสต็อก', approval: 'PO รออนุมัติ', price: 'ราคาขึ้นผิดปกติ' };

  async function pageHome(m) {
    const h = await api('/home');
    S.openCount = (h.tiles.find((t) => t.key === 'chase') || {}).value || 0;
    shell('home');
    m = document.getElementById('main');
    const c = S.me.company;
    const setupBanner = S.me.can_admin && !c.setup_done
      ? `<div class="card row between" style="margin-bottom:16px;border-color:var(--brand)"><div><b>ตั้งค่าอีก 3 ขั้นก็ใช้งานได้เต็มที่</b><div class="note">เชื่อม FMH → เชื่อม POS → เพิ่มบอทเข้ากลุ่ม LINE</div></div><a class="btn primary" href="#/setup">เริ่มตั้งค่า</a></div>` : '';
    const jobs = Object.entries(h.chase_by_job || {});
    m.innerHTML = `${setupBanner}
      <div class="top"><div><h1>ภาพรวม</h1><div class="sub">7 วันล่าสุดถึง ${thDay(h.as_of)}</div></div></div>
      <div class="grid g4">${h.tiles.map(tileHtml).join('')}</div>
      <div class="grid g32" style="margin-top:16px">
        <div class="card"><h2>ยอดขายกับยอดซื้อ รายวัน</h2><p class="hint">30 วันล่าสุด · ซื้อนับวันที่รับของ จึงขึ้นลงตามรอบส่งของ</p>
          <div class="legend"><span><i style="background:var(--s1)"></i>ยอดขาย</span><span><i style="background:var(--s2)"></i>ยอดซื้อ</span></div>
          <div class="chart-box"><canvas id="trend"></canvas></div></div>
        <div class="card"><h2>${esc(c.bot_name || 'โชโกะ')}กำลังตาม</h2><p class="hint">เรื่องที่ยังไม่เสร็จ แยกตามงาน</p>
          ${jobs.length ? `<table class="t">${jobs.map(([k, n]) => `<tr><td>${JOB_ICON[k] || ''} ${JOB_NAME[k] || k}</td><td class="num"><b>${n}</b></td></tr>`).join('')}</table><div style="margin-top:12px"><a class="btn small" href="#/chase">ดูทั้งหมด</a></div>` : '<div class="empty">ไม่มีงานค้าง</div>'}
        </div>
      </div>
      <div class="card" style="margin-top:16px"><div class="row between"><div><h2>ซื้อเทียบขาย แยกสาขา</h2><p class="hint">ยอดซื้อเป็นกี่ % ของยอดขาย 7 วันล่าสุด · ขีดเทาคือค่ากลางของทุกสาขา (${pct(h.median_pct)})</p></div><a class="btn small" href="#/reports/purchases-vs-sales">เปิดรายงาน</a></div>
        ${h.outlets.length ? `<table class="t"><thead><tr><th>สาขา</th><th class="num">ยอดขาย (บาท)</th><th class="num">ยอดซื้อ (บาท)</th><th>ซื้อ ÷ ขาย</th><th></th></tr></thead><tbody>${outletRows(h.outlets, h.median_pct)}</tbody></table>` : '<div class="empty">ยังไม่มีข้อมูลสาขา</div>'}
      </div>`;
    const tr = h.trend || [];
    chart(document.getElementById('trend'), {
      type: 'line',
      data: { labels: tr.map((x) => thDay(x.period)), datasets: [lineDs('ยอดขาย', tr.map((x) => x.sales), css('--s1')), lineDs('ยอดซื้อ', tr.map((x) => x.purchases), css('--s2'))] },
      options: baseOpts({ yFmt: bahtShort, tooltip: { label: (ctx) => ` ${ctx.dataset.label} ${baht(ctx.parsed.y)} บาท`, afterBody: (items) => { const x = tr[items[0].dataIndex]; return x && x.pct != null ? `ซื้อ ÷ ขาย ${pct(x.pct)}` : ''; } } }),
    });
  }

  // ---------- reports ----------
  async function pageReports(m, rest) {
    const key = rest[0];
    if (!key) {
      const { reports } = await api('/reports');
      m.innerHTML = `<div class="top"><div><h1>รายงาน</h1><div class="sub">รายงานที่คิดมาให้แล้ว เปิดดูได้เลย</div></div></div>
        <div class="grid g2">${reports.map((r) => `<a class="card tile link" style="text-decoration:none;color:inherit" href="#/reports/${r.key}"><h2>${esc(r.title)}</h2><p class="hint" style="margin:4px 0 0">${esc(r.about || '')}</p></a>`).join('')}
        <div class="card tile" style="opacity:.7"><h2>ต้นทุนจริงเทียบสูตร</h2><p class="hint" style="margin:4px 0 0">เร็วๆ นี้</p></div></div>`;
      return;
    }
    if (key !== 'purchases-vs-sales') { location.hash = '#/reports'; return; }
    const st = S.pvs || (S.pvs = { grain: 'week', range: 28 });
    const to = new Date(Date.now() - 86400000);
    const from = new Date(to.getTime() - (st.range - 1) * 86400000);
    const iso = (d) => d.toISOString().slice(0, 10);
    const r = await api('/reports/purchases-vs-sales' + qs({ from: iso(from), to: iso(to), grain: st.grain }));
    const seg = (name, opts, cur) => `<div class="seg" data-k="${name}">${opts.map(([v, l]) => `<button data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    m.innerHTML = `<div class="top"><div><a href="#/reports" class="note" style="text-decoration:none">← รายงาน</a><h1>ซื้อเทียบขาย</h1><div class="sub">${thDay(r.from)} – ${thDay(r.to)} · ยอดซื้อ FMH เป็นกี่ % ของยอดขาย POS</div></div>
      <div class="tools">${seg('range', [[7, '7 วัน'], [28, '4 สัปดาห์'], [91, '3 เดือน']], st.range)}${seg('grain', [['day', 'รายวัน'], ['week', 'รายสัปดาห์'], ['month', 'รายเดือน']], st.grain)}</div></div>
      <div class="grid g4">
        <div class="card tile"><div class="lbl">ซื้อ ÷ ขาย ทั้งบริษัท</div><div class="val">${pct(r.total.pct)}</div><span class="muted">ค่ากลางของสาขา ${pct(r.median_pct)}</span></div>
        <div class="card tile"><div class="lbl">ยอดขาย</div><div class="val">${baht(r.total.sales)}<small>บาท</small></div></div>
        <div class="card tile"><div class="lbl">ซื้อจากซัพพลายเออร์</div><div class="val">${baht(r.total.supplier)}<small>บาท</small></div></div>
        <div class="card tile"><div class="lbl">ครัวกลางส่งให้สาขา</div><div class="val">${baht(r.total.ck)}<small>บาท</small></div></div>
      </div>
      <div class="card" style="margin-top:16px"><h2>แนวโน้ม ซื้อ ÷ ขาย</h2><p class="hint">ทั้งบริษัท${r.series.some((x) => x.partial) ? ' · เส้นประคือช่วงที่ยังไม่ครบ' : ''}</p>
        <div class="chart-box"><canvas id="pvs"></canvas></div></div>
      <div class="card" style="margin-top:16px"><h2>แยกสาขา</h2><p class="hint">ขีดเทาคือค่ากลางของทุกสาขา · สูงหรือต่ำกว่าค่ากลางเกิน 5 จุดจะขึ้นสี</p>
        <table class="t"><thead><tr><th>สาขา</th><th class="num">ยอดขาย (บาท)</th><th class="num">ยอดซื้อ (บาท)</th><th>ซื้อ ÷ ขาย</th><th></th></tr></thead><tbody>${outletRows(r.outlets, r.median_pct)}</tbody></table>
        <ul class="notes">${(r.notes || []).map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>`;
    m.querySelectorAll('.seg').forEach((s) => s.querySelectorAll('button').forEach((b) => (b.onclick = () => { st[s.dataset.k] = s.dataset.k === 'range' ? Number(b.dataset.v) : b.dataset.v; render(); })));
    const se = r.series || [];
    const lastFull = se.map((x) => !x.partial).lastIndexOf(true);
    chart(document.getElementById('pvs'), {
      type: 'line',
      data: { labels: se.map((x) => (st.grain === 'month' ? MONTHS[Number(x.period.slice(5, 7)) - 1] : thDay(x.period))), datasets: [lineDs('ซื้อ ÷ ขาย', se.map((x) => x.pct), css('--s1'), {
        pointRadius: 3, segment: { borderDash: (ctx) => (se[ctx.p0DataIndex].partial || se[ctx.p1DataIndex].partial ? [5, 4] : undefined) },
      })] },
      options: baseOpts({ yFmt: (v) => v + '%', tooltip: { label: (ctx) => ` ซื้อ ÷ ขาย ${pct(ctx.parsed.y)}`, afterBody: (items) => { const x = se[items[0].dataIndex]; return x ? [`ขาย ${baht(x.sales)} บาท`, `ซื้อ ${baht(x.purchases)} บาท`, x.partial ? 'ช่วงนี้ยังไม่ครบ' : ''].filter(Boolean) : ''; } } }),
    });
    void lastFull;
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
    const botName = S.me.company.bot_name || 'โชโกะ';
    m.innerHTML = `<div class="top"><div><h1>งานค้าง</h1><div class="sub">เรื่องที่${esc(botName)}กำลังตามในกลุ่ม LINE · ปิดเองเมื่อข้อมูลใน FMH อัปเดต</div></div>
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

  // ---------- bot ----------
  async function pageBot(m) {
    const r = await api('/settings');
    const s = r.settings;
    const botName = s.bot_name || 'โชโกะ';
    const can = S.me.can_admin;
    const u = r.usage;
    const jobs = Object.entries(r.jobs);
    const dis = can ? '' : 'disabled';
    m.innerHTML = `<div class="top"><div><h1>${esc(botName)}</h1><div class="sub">เลขาในกลุ่ม LINE ที่ตามงานและตอบคำถามเรื่องตัวเลขของร้าน ตั้งค่าที่เดียวที่นี่</div></div>
      <div class="tools">${s.enabled ? '<span class="pill good">● ทำงานอยู่</span>' : '<span class="pill mute">ยังไม่เปิด</span>'}</div></div>
      <div class="grid g2">
        <div class="card"><h2>ถาม${esc(botName)}</h2><p class="hint">ถามเหมือนในกลุ่ม LINE ได้เลย ตอบจากข้อมูลของบริษัทนี้เท่านั้น</p>
          ${r.ai_ready ? '' : '<div class="err" style="margin-bottom:10px">ยังตอบคำถามไม่ได้ ทีม KSS ต้องเปิดใช้ AI ก่อน ส่วนการตามงานทำงานได้ปกติ</div>'}
          <form class="ask" id="askf"><input type="text" name="q" placeholder="เช่น สาขาไหนซื้อเกินยอดขายมากที่สุดสัปดาห์นี้" ${r.ai_ready ? '' : 'disabled'}><button class="btn primary" ${r.ai_ready ? '' : 'disabled'}>ถาม</button></form>
          <div id="ans"></div>
          <div class="note" style="margin-top:12px">เดือนนี้ถามไป <b>${u.used}</b> จาก ${u.cap} คำถาม (แพ็กเกจ ${esc(s.package)})</div></div>
        <div class="card"><h2>ให้ตามเรื่องอะไรบ้าง</h2><p class="hint">แท็กคนที่รับผิดชอบในกลุ่ม ถ้าไม่มีใครขยับจะแจ้งหัวหน้า</p>
          <form id="sf" class="stack" style="gap:12px">
            <div class="stack" style="gap:6px">${jobs.map(([k, l]) => `<label class="row" style="gap:8px"><input type="checkbox" name="jobs" value="${k}" ${s.jobs.includes(k) ? 'checked' : ''} ${dis}> ${JOB_ICON[k]} ${esc(l)}</label>`).join('')}</div>
            <div class="grid g2" style="gap:10px">
              <label class="f">ชื่อบอท<input type="text" name="bot_name" value="${esc(s.bot_name)}" maxlength="40" ${dis}></label>
              <label class="f">ตามทุกกี่ชั่วโมง<input type="number" name="chase_every_hours" min="1" max="12" value="${s.chase_every_hours}" ${dis}></label>
              <label class="f">แจ้งหัวหน้าเมื่อค้างเกิน (ชม.)<input type="number" name="escalate_after_hours" min="2" max="168" value="${s.escalate_after_hours}" ${dis}></label>
              <label class="f">ราคาขึ้นเกินกี่ %<input type="number" name="price_jump_pct" min="1" max="100" step="0.5" value="${s.price_jump_pct}" ${dis}></label>
              <label class="f">เริ่มตามกี่โมง<input type="number" name="work_start" min="0" max="23" value="${s.work_start}" ${dis}></label>
              <label class="f">เลิกตามกี่โมง<input type="number" name="work_end" min="1" max="24" value="${s.work_end}" ${dis}></label>
              <label class="f">ต้องนับสต็อกทุกกี่วัน<input type="number" name="count_every_days" min="1" max="31" value="${s.count_every_days}" ${dis}></label>
              ${r.is_kss ? `<label class="f">แพ็กเกจ (KSS)<select name="package">${Object.entries(r.packages).map(([k, p]) => `<option value="${k}" ${k === s.package ? 'selected' : ''}>${k} · ${p.questions} คำถาม/เดือน</option>`).join('')}</select></label>` : ''}
            </div>
            ${can ? '<div class="row"><button class="btn primary">บันทึก</button><button type="button" class="btn" id="chasenow">ส่งรอบตามงานตอนนี้</button></div>' : ''}
          </form></div>
      </div>
      <div class="card" style="margin-top:16px"><h2>คำสั่งในกลุ่ม LINE</h2>
        <table class="t"><tr><td><b>ลงทะเบียน</b></td><td>บอกว่าตัวเองดูแลเรื่องไหน (ผู้จัดการสาขา จัดซื้อ ผู้อนุมัติ PO หัวหน้า)</td></tr>
        <tr><td><b>งานค้าง</b></td><td>ดูเรื่องที่ยังไม่เสร็จของกลุ่มนี้</td></tr>
        <tr><td><b>#เลข ข้อความ</b></td><td>ตอบเรื่องที่ตาม เช่น "#12 เรียบร้อย" หรือ "#12 ซัพแจ้งส่งพรุ่งนี้"</td></tr>
        <tr><td><b>ทีม</b></td><td>ดูว่าใครดูแลอะไร</td></tr>
        <tr><td><b>ตั้งกลุ่ม</b></td><td>บอกว่ากลุ่มนี้รวมทุกสาขา หรือเป็นของสาขาไหน</td></tr>
        <tr><td><b>@${esc(botName)} คำถาม</b></td><td>ถามเรื่องตัวเลข เช่น ยอดซื้อหมูสัปดาห์นี้</td></tr></table></div>`;
    document.getElementById('askf').onsubmit = async (e) => {
      e.preventDefault();
      const q = e.target.q.value.trim(); if (!q) return;
      const box = document.getElementById('ans'); box.innerHTML = `<div class="answer">${esc(botName)}กำลังดูข้อมูล…</div>`;
      try { const a = await api('/ask', { method: 'POST', body: { question: q } }); box.innerHTML = `<div class="answer">${esc(a.answer)}</div>`; } catch (err) { box.innerHTML = `<div class="err" style="margin-top:12px">${esc(err.message)}</div>`; }
    };
    if (!can) return;
    document.getElementById('sf').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target; const body = { jobs: [...f.querySelectorAll('[name=jobs]:checked')].map((x) => x.value), bot_name: f.bot_name.value };
      ['chase_every_hours', 'escalate_after_hours', 'work_start', 'work_end', 'count_every_days'].forEach((k) => (body[k] = Number(f[k].value)));
      body.price_jump_pct = Number(f.price_jump_pct.value);
      if (f.package) body.package = f.package.value;
      try { await api('/settings', { method: 'PUT', body }); S.me.company.bot_name = body.bot_name; toast('บันทึกแล้ว'); render(); } catch (err) { toast(err.message); }
    };
    document.getElementById('chasenow').onclick = async (e) => {
      const b = e.target; b.disabled = true;
      try {
        const r2 = await api('/line/chase-now', { method: 'POST', body: {} });
        const sent = r2.groups.filter((g) => g.sent);
        toast(r2.groups.length ? (sent.length ? `ส่งแล้ว ${sent.length} กลุ่ม` : r2.groups[0].skipped || 'ยังไม่มีเรื่องถึงรอบตาม') : 'ยังไม่มีกลุ่ม LINE');
      } catch (err) { toast(err.message); }
      b.disabled = false;
    };
  }

  // ---------- setup ----------
  async function pageSetup(m, rest) {
    const v = await api('/setup');
    const st = v.steps;
    const cur = Number(rest[0]) || (!st.fmh.done ? 1 : !st.pos.done ? 2 : 3);
    const step = (n, key, t, sub) => `<div class="step ${st[key].done ? 'done' : ''} ${cur === n ? 'on' : ''}" data-step="${n}"><div class="n">${st[key].done ? '✓' : n}</div><div><div class="s1">${t}</div><div class="s2">${sub}</div></div></div>`;
    m.innerHTML = `<div class="top"><div><h1>ตั้งค่า</h1><div class="sub">3 ขั้น แล้วบอทเริ่มตามงานได้เลย</div></div>
      <div class="tools">${v.done ? '<span class="pill good">● ใช้งานอยู่</span>' : ''}</div></div>
      <div class="steps">${step(1, 'fmh', 'เชื่อม FMH', st.fmh.done ? `ข้อมูลซื้อถึง ${thDay(st.fmh.purchases_to)}` : 'ใส่ API key')}${step(2, 'pos', 'เชื่อม POS', st.pos.done ? `ยอดขายถึง ${thDay(st.pos.sales_to)}` : 'อัปโหลดไฟล์ยอดขาย')}${step(3, 'line', 'เพิ่มบอทเข้ากลุ่ม LINE', st.line.done ? `${st.line.groups.length} กลุ่ม` : 'สแกน QR แล้วพิมพ์รหัส')}</div>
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
      <p class="hint">ส่งออกรายงานยอดขายจาก POS เป็นไฟล์ CSV หรือ Excel (รายบิลหรือรายเมนูก็ได้) แล้วเลือกไฟล์ ระบบอ่านในเครื่องคุณก่อน ส่งขึ้นเฉพาะยอดรวมรายวัน ชื่อลูกค้าไม่ถูกส่ง</p>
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

  function stepLine(el, v) {
    const s = v.steps.line;
    const outlets = v.outlets.filter((o) => o.active);
    const qrImg = (url) => { if (!url || !window.qrcode) return ''; const q = qrcode(0, 'M'); q.addData(url); q.make(); return `<div class="qr"><img alt="QR เพิ่มเพื่อนบอท" src="${q.createDataURL(6, 0)}"></div>`; };
    const code = (s.codes || [])[0];
    const groupRows = s.groups.map((g) => {
      const regs = v.members.filter((x) => x.line_group_id === g.id && x.role);
      return `<tr><td><b>${esc(g.label)}</b><div class="note">${regs.length} คนลงทะเบียน${g.members ? ` จาก ${g.members} คน` : ''}</div></td>
        <td><select data-gmode="${g.id}"><option value="all" ${g.mode !== 'outlet' ? 'selected' : ''}>รวมทุกสาขา</option>${outlets.map((o) => `<option value="${o.id}" ${g.mode === 'outlet' && g.outlet_id === o.id ? 'selected' : ''}>เฉพาะ ${esc(o.name)}</option>`).join('')}</select></td>
        <td>${regs.map((x) => `<span class="pill mute" style="margin:2px">${esc(x.display_name || 'ไม่ทราบชื่อ')} · ${ROLE[x.role]}</span>`).join('') || '<span class="note">ยังไม่มีใครลงทะเบียน ให้พิมพ์ "ลงทะเบียน" ในกลุ่ม</span>'}</td></tr>`;
    }).join('');
    el.innerHTML = `<div class="card"><h2>3. เพิ่มบอทเข้ากลุ่ม LINE</h2>
      <div class="grid g32" style="align-items:start">
        <ol class="howto">
          <li>สแกน QR เพื่อเพิ่ม <b>${esc(s.bot ? s.bot.name : 'บอท')}</b> เป็นเพื่อน${s.bot && s.bot.basic_id ? ` (ค้นหา ${esc(s.bot.basic_id)} ก็ได้)` : ''}</li>
          <li>เชิญบอทเข้ากลุ่ม LINE จะเป็นกลุ่มผู้จัดการทุกสาขา หรือกลุ่มของแต่ละสาขาก็ได้</li>
          <li>พิมพ์ในกลุ่ม: <b>ผูก ${code ? esc(code.code) : '&lt;รหัส&gt;'}</b> ${code ? '' : '(กดสร้างรหัสด้านขวา)'}</li>
          <li>ทุกคนในกลุ่มพิมพ์ <b>ลงทะเบียน</b> แล้วแตะเลือกว่าดูแลเรื่องไหน ครั้งเดียวพอ</li>
        </ol>
        <div class="stack" style="align-items:center;gap:10px">${s.bot && s.bot.friend_url ? qrImg(s.bot.friend_url) : '<div class="note">ยังไม่มีลิงก์เพิ่มเพื่อนของบอท ติดต่อทีม KSS</div>'}
          ${code ? `<div class="code">ผูก ${esc(code.code)}</div><div class="note">รหัสใช้ได้ถึง ${thDay(code.expires)}</div>` : '<button class="btn primary" id="mkcode">สร้างรหัสผูกกลุ่ม</button>'}</div>
      </div>
      ${s.groups.length ? `<h2 style="margin-top:18px">กลุ่มที่เชื่อมแล้ว</h2><table class="t"><thead><tr><th>กลุ่ม</th><th>กลุ่มนี้ของ</th><th>คนที่ลงทะเบียน</th></tr></thead><tbody>${groupRows}</tbody></table>` : ''}
      <div class="row" style="margin-top:16px"><a class="btn ghost" href="#/setup/2">← ก่อนหน้า</a>${v.done ? '<span class="pill good">ตั้งค่าเสร็จแล้ว</span>' : `<button class="btn primary" id="finish" ${v.steps.fmh.done ? '' : 'disabled'}>เสร็จแล้ว เริ่มให้บอทตามงาน</button>`}</div></div>`;
    const mk = document.getElementById('mkcode');
    if (mk) mk.onclick = async () => { try { await api('/line/code', { method: 'POST', body: {} }); render(); } catch (e) { toast(e.message); } };
    el.querySelectorAll('[data-gmode]').forEach((sel) => (sel.onchange = async () => {
      const val = sel.value;
      try { await api(`/line/groups/${sel.dataset.gmode}`, { method: 'PUT', body: val === 'all' ? { mode: 'all' } : { mode: 'outlet', outlet_id: Number(val) } }); toast('บันทึกแล้ว'); } catch (e) { toast(e.message); }
    }));
    const fin = document.getElementById('finish');
    if (fin) fin.onclick = async () => { fin.disabled = true; try { await api('/setup/finish', { method: 'POST', body: {} }); S.me.company.setup_done = true; toast('เรียบร้อย บอทเริ่มตามงานแล้ว'); location.hash = '#/'; } catch (e) { toast(e.message); fin.disabled = false; } };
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
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => !localStorage.getItem('kss2-theme') && render());
  boot();
})();
