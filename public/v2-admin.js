/* Dashboard 2.0: KSS admin (kss_superadmin only). Sukit 2026-12-20: 2.0 replaces the
   current app, so the KSS Admin Console moves here.
   Round 1: companies (list, search, create), one company's overview (name, status,
   plan, data source, FMH key, automatic pull, pull status + pull now), its users,
   LINE, POS, FMH files and quota use, and the KSS staff accounts.
   Each company section reuses the v2 settings sections (V2Settings.renderSection).
   Loaded by public/v2.html; public/v2.js calls V2Admin.render(). */
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const loc = () => (window.I18N ? I18N.locale() : 'th-TH');
  const fmtDateTime = (iso) => (iso ? new Date(String(iso).includes('T') || String(iso).endsWith('Z') ? iso : String(iso).replace(' ', 'T') + 'Z').toLocaleString(loc(), { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–');
  const NF = (n) => Number(n || 0).toLocaleString(loc());
  const STATUS = { active: 'ใช้งาน', trial: 'ทดลองใช้', suspended: 'ระงับ', demo: 'Demo' };
  const TIER = { starter: 'Starter', growth: 'Growth', enterprise: 'Enterprise' };
  const SYNC_MODE = {
    all: ['ทุกรายงาน ทุกคืนตี 1', 'ข้อมูลสดที่สุด'],
    light: ['เฉพาะรายงานเล็กทุกคืน', 'รายงานที่มีหลายพันแถวดึงสัปดาห์ละครั้ง ใช้เมื่อโควตา FMH ไม่พอ'],
    off: ['ปิด ดึงเมื่อกดปุ่มเท่านั้น', 'ข้อมูลจะเก่าลงเรื่อยๆ จนกว่าจะกดดึง'],
  };
  const TABS = [
    ['overview', 'ภาพรวม'],
    ['dashboards', 'แดชบอร์ด'],
    ['users', 'ผู้ใช้'],
    ['line', 'LINE'],
    ['pos', 'ยอดขาย POS'],
    ['files', 'ไฟล์ FMH และโควตา'],
    ['billing', 'ชำระเงิน'],
    ['support', 'เรื่องที่แจ้ง'],
  ];
  // KSS-wide pages (round 2), carried over from the old Admin Console (public/v2-admin-legacy.js).
  const PAGES = [
    ['', 'งานวันนี้'],
    ['support', 'เรื่องที่ลูกค้าแจ้ง'],
    ['self-serve', 'ลูกค้าสมัครเอง'],
    ['line', 'LINE ทุกบริษัท'],
    ['fmh', 'ตรวจ FMH'],
    ['news', 'ข่าวสาร'],
    ['staff', 'บัญชีทีม KSS'],
  ];
  let ctx = null;
  let meta = null;
  let lastQ = '';
  const sourceName = (k) => (meta && meta.report_sources && meta.report_sources[k] ? meta.report_sources[k].label : k);

  async function api(url, opts = {}) {
    const res = await fetch(url, { credentials: 'same-origin', ...opts, headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'ทำรายการไม่สำเร็จ'); e.status = res.status; throw e; }
    return data;
  }
  const J = (o) => JSON.stringify(o);

  // ---------- page shell: left list of companies + main area ----------
  async function render(main, c, path) {
    ctx = c;
    ctx.setGuard(null);
    if (!meta) meta = await api('/api/admin/meta');
    const { companies } = await api('/api/admin/companies');
    const [kind, id, tab, sub] = path; // ['companies', '12', 'line', '3'] | ['new'] | ['staff'] | []
    main.innerHTML = `
      <div class="pagehead"><div><h1>ผู้ดูแล KSS</h1><p class="muted">เห็นเฉพาะทีม KSS · ${NF(companies.length)} บริษัท</p></div>
        <a class="btn primary" href="/v2/admin/new" data-link>+ สร้างบริษัท</a></div>
      <div class="settings admin">
        <nav class="snav adm-nav" aria-label="บริษัท">
          ${PAGES.map(([k, l]) => `<a href="/v2/admin${k ? '/' + k : ''}" data-link ${(kind || '') === k ? 'aria-current="page"' : ''}>${esc(l)}</a>`).join('')}
          <details class="adm-pick" ${kind ? '' : 'open'}><summary>เลือกบริษัท (${NF(companies.length)})</summary>
          <input type="search" id="adm-q" placeholder="ค้นหาชื่อ / รหัส KSS-…" aria-label="ค้นหาบริษัท" value="${esc(lastQ)}">
          <p class="muted small" id="adm-none" hidden>ไม่พบบริษัทที่ตรงกับคำค้น</p>
          <div id="adm-list">${companies.map((x) => `
            <a href="/v2/admin/companies/${x.id}" data-link class="adm-co" data-s="${esc([x.name, x.company_code, x.former_names].join(' ').toLowerCase())}" ${kind === 'companies' && String(x.id) === id ? 'aria-current="page"' : ''}>
              <span>${esc(x.name)}</span>
              <span class="muted small"><span class="dot ${x.fmh_configured ? 'ok' : 'off'}" aria-hidden="true"></span>${esc(x.company_code || '')} · ${esc(STATUS[x.status] || x.status)}${x.fmh_configured ? '' : ' · ยังไม่มี FMH key'}</span></a>`).join('')}</div></details>
        </nav>
        <section class="sbody" id="adm-body"><p class="muted">กำลังโหลด…</p></section>
      </div>`;
    const q = $('#adm-q', main);
    const filter = () => {
      lastQ = q.value; const t = q.value.trim().toLowerCase(); let n = 0;
      main.querySelectorAll('.adm-co').forEach((a) => { a.hidden = !!t && !a.dataset.s.includes(t); if (!a.hidden) n += 1; });
      $('#adm-none', main).hidden = n > 0;
    };
    q.addEventListener('input', filter);
    if (lastQ) filter();
    // Wide screens: the list is always open (the summary is hidden by CSS).
    if (window.matchMedia('(min-width: 760px)').matches) $('.adm-pick', main).open = true;
    const body = $('#adm-body', main);
    try {
      if (kind === 'new') return newCompany(body);
      if (kind === 'staff') return window.V2Settings.renderSection(body, { ...ctx, companyId: 'kss', isKss: true }, 'users');
      if (kind === 'companies' && id) return company(body, Number(id), tab || 'overview', sub);
      const L = window.V2Legacy;
      if (kind === 'support') return L.inbox(body, ctx);
      if (kind === 'self-serve') return L.selfServe(body, ctx);
      if (kind === 'line') return L.line(body, ctx);
      if (kind === 'fmh') return L.fmh(body, ctx);
      if (kind === 'news') return L.news(body, ctx);
      return L.home(body, ctx);
    } catch (e) { ctx.errorBox(body, e, () => render(main, c, path)); }
  }

  // ---------- create ----------
  function newCompany(body) {
    body.innerHTML = `
      <div class="sec-head"><div><h2>สร้างบริษัทใหม่</h2><p class="muted">ขั้นต่อไปหลังสร้าง: ใส่ FMH key → เพิ่มผู้ดูแลคนแรกของบริษัท → เชื่อม LINE OA → อัปโหลดไฟล์ POS</p></div></div>
      <form id="nc" class="picker form-grid" novalidate>
        <label for="nc-name">ชื่อบริษัท</label><input id="nc-name" name="name" maxlength="120" required>
        <label for="nc-status">สถานะ</label><select id="nc-status" name="status">${meta.statuses.map((s) => `<option value="${s}" ${s === 'trial' ? 'selected' : ''}>${esc(STATUS[s] || s)}</option>`).join('')}</select>
        <label for="nc-tier">แพ็กเกจ</label><select id="nc-tier" name="plan_tier">${meta.tiers.map((t) => `<option value="${t}">${esc(TIER[t] || t)}</option>`).join('')}</select>
        <p class="err" id="nc-err" role="alert"></p>
        <div class="edit-bar"><button class="btn primary" type="submit">สร้างบริษัท</button></div>
      </form>`;
    $('#nc', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (!f.name.value.trim()) { $('#nc-err', body).textContent = 'ใส่ชื่อบริษัท'; f.name.focus(); return; }
      try {
        const r = await api('/api/admin/companies', { method: 'POST', body: J({ name: f.name.value.trim(), status: f.status.value, plan_tier: f.plan_tier.value }) });
        ctx.go(`/v2/admin/companies/${r.id}`);
      } catch (err) { $('#nc-err', body).textContent = err.message; }
    });
  }

  // ---------- one company ----------
  async function company(body, id, tab, sub) {
    const [data, health, facts] = await Promise.all([
      api(`/api/admin/companies/${id}`),
      api(`/api/health?company_id=${id}`).catch(() => ({ checks: [] })),
      api(`/api/v2/company?company_id=${id}`).catch(() => ({})),
    ]);
    const c = data.company;
    const issues = (health.checks || []).filter((k) => k.state === 'bad' || k.state === 'warn');
    if (!TABS.some(([k]) => k === tab)) tab = 'overview';
    body.innerHTML = `
      <div class="sec-head"><div><h2>${esc(c.name)} <span class="muted">${esc(c.company_code || '')}</span></h2>
        <p class="muted">${esc(STATUS[c.status] || c.status)} · ${esc(TIER[c.plan_tier] || c.plan_tier)} · ${c.data_source === 'demo' ? 'ข้อมูลตัวอย่าง' : 'FMH จริง'} · สร้างเมื่อ ${esc(fmtDateTime(c.created_at))}</p>
        <p class="muted small">ยอดขาย POS มีถึง: ${facts.pos_through ? esc(new Date(facts.pos_through + 'T00:00:00').toLocaleDateString(loc(), { day: 'numeric', month: 'short', year: 'numeric' })) : 'ยังไม่มีไฟล์ยอดขาย'} · ดึง FMH ล่าสุด: ${esc(fmtDateTime(facts.last_sync))}</p>
        ${issues.length ? `<ul class="issues">${issues.map((k) => `<li class="${k.state === 'bad' ? 'bad' : 'warn'}"><strong>${k.state === 'bad' ? 'มีปัญหา' : 'ควรดู'}:</strong> ${esc(k.label)}${k.detail ? ` — ${esc(k.detail)}` : ''}</li>`).join('')}</ul>` : ''}</div>
        <button type="button" class="btn small" id="co-view">ดูแดชบอร์ดของบริษัทนี้</button></div>
      <nav class="tabs" aria-label="หัวข้อของบริษัท">${TABS.map(([k, l]) => `<a href="/v2/admin/companies/${id}/${k}" data-link ${k === tab ? 'aria-current="page"' : ''}>${esc(l)}</a>`).join('')}</nav>
      <div id="co-body"></div>`;
    $('#co-view', body).addEventListener('click', () => ctx.viewCompany(id, c.name));
    const inner = $('#co-body', body);
    const sctx = { ...ctx, companyId: id, companyName: c.name, isKss: true, isAdmin: true };
    if (tab === 'overview') return overview(inner, c, data.sync_status || []);
    if (tab === 'dashboards') return boards(inner, id, c.name);
    if (tab === 'billing') return window.V2Legacy.billing(inner, ctx, id);
    if (tab === 'support') return window.V2Legacy.support(inner, ctx, id);
    // LINE cards page of a group keeps the admin address: /v2/admin/companies/<id>/line/<gid>.
    sctx.go = (url) => ctx.go(url.replace(/^\/v2\/settings\/line/, `/v2/admin/companies/${id}/line`));
    return window.V2Settings.renderSection(inner, sctx, tab, sub);
  }

  async function overview(body, c, sync) {
    const key = await api(`/api/settings/fmh-key?company_id=${c.id}`);
    const plan = key.auto_sync_plan || null;
    body.innerHTML = `
      <section class="card adm-card"><h3>ข้อมูลบริษัท</h3>
        <form id="co-info" class="picker form-grid" novalidate>
          <label for="ci-name">ชื่อบริษัท</label><input id="ci-name" name="name" value="${esc(c.name)}" maxlength="120" required>
          <label for="ci-status">สถานะ</label><select id="ci-status" name="status">${meta.statuses.map((s) => `<option value="${s}" ${c.status === s ? 'selected' : ''}>${esc(STATUS[s] || s)}</option>`).join('')}</select>
          <label for="ci-tier">แพ็กเกจ</label><select id="ci-tier" name="plan_tier">${meta.tiers.map((t) => `<option value="${t}" ${c.plan_tier === t ? 'selected' : ''}>${esc(TIER[t] || t)}</option>`).join('')}</select>
          <label for="ci-src">แหล่งข้อมูล</label><select id="ci-src" name="data_source"><option value="fmh" ${c.data_source !== 'demo' ? 'selected' : ''}>FMH จริง (ใช้ API key และโควตา)</option><option value="demo" ${c.data_source === 'demo' ? 'selected' : ''}>ข้อมูลตัวอย่าง</option></select>
          ${c.name_history && c.name_history.length ? `<p class="muted small">ชื่อเดิม: ${c.name_history.map((h) => esc(h.old_name)).join(' · ')}</p>` : ''}
          <p class="err" id="ci-err" role="alert"></p><p class="ok" id="ci-ok" role="status"></p>
          <div class="edit-bar"><button class="btn primary" type="submit">บันทึก</button></div>
        </form></section>
      <section class="card adm-card"><h3>FMH API key</h3>
        <p>${key.configured ? `<span class="dot ok" aria-hidden="true"></span> เชื่อมแล้ว · อัปเดตล่าสุด ${esc(fmtDateTime(key.updated_at))}` : '<span class="dot off" aria-hidden="true"></span> ยังไม่ได้ใส่ FMH key'}</p>
        <form id="co-key" class="inline-form" novalidate>
          <label class="sr" for="ck-in">FMH API key</label><input id="ck-in" type="password" autocomplete="off" spellcheck="false" placeholder="${key.configured ? 'ใส่ key ใหม่เพื่อเปลี่ยน' : 'fmh_rpt_...'}">
          <button class="btn primary small" type="submit">บันทึก key</button>
          ${key.configured ? '<button class="btn small" type="button" id="ck-test">ทดสอบ key</button><button class="btn danger small" type="button" id="ck-del">ลบ key</button>' : ''}
        </form>
        <p class="err" id="ck-err" role="alert"></p><p class="ok" id="ck-ok" role="status"></p>
        ${key.configured ? `<fieldset class="adm-sync"><legend>ดึงข้อมูลจาก FMH อัตโนมัติ</legend>
          ${plan && plan.quota ? (window.V2Settings && V2Settings.quotaBar ? V2Settings.quotaBar(plan.quota) : `<p class="muted small">โควตา FMH เดือนนี้ ${NF(plan.quota.limit)} แถว (ใช้ไป ${NF(plan.quota.used)})</p>`) : ''}
          ${Object.entries(SYNC_MODE).map(([v, [l, h]]) => `<label class="radio"><input type="radio" name="as" value="${v}" ${key.auto_sync_mode === v ? 'checked' : ''}><span><strong>${esc(l)}</strong><span class="muted small">${esc(h)}</span></span></label>`).join('')}
        </fieldset>` : ''}
      </section>
      <section class="card adm-card"><h3>สถานะการดึงข้อมูล</h3>
        ${sync.length ? `<div class="tablewrap"><table><thead><tr><th>รายงาน</th><th class="num">แถว</th><th>ดึงล่าสุด</th></tr></thead><tbody>${sync.map((r) => `<tr><td>${esc(sourceName(r.cache_key))}</td><td class="num">${NF(r.rows_cached)}</td><td>${esc(fmtDateTime(r.synced_at))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">ยังไม่เคยดึงข้อมูล</p>'}
        <div class="edit-bar"><button class="btn small" type="button" id="co-sync">ดึงข้อมูลตอนนี้</button></div>
        <p class="muted small" id="sync-msg" role="status"></p>
      </section>`;
    $('#co-info', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target; $('#ci-err', body).textContent = ''; $('#ci-ok', body).textContent = '';
      const go = async () => {
        try {
          await api(`/api/admin/companies/${c.id}`, { method: 'PATCH', body: J({ name: f.name.value.trim(), status: f.status.value, plan_tier: f.plan_tier.value, data_source: f.data_source.value }) });
          await ctx.refresh();
          const ok = document.getElementById('ci-ok'); if (ok) { ok.textContent = 'บันทึกแล้ว'; ok.tabIndex = -1; ok.focus(); }
        } catch (err) { $('#ci-err', body).textContent = err.message; }
      };
      if (f.data_source.value !== c.data_source) ctx.confirmBox('เปลี่ยนแหล่งข้อมูล? ข้อมูลที่ดึงไว้ของบริษัทนี้จะถูกล้างแล้วดึงใหม่', go);
      else go();
    });
    $('#co-key', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = $('#ck-in', body).value.trim();
      if (!v) { $('#ck-err', body).textContent = 'ใส่ FMH API key'; return; }
      try {
        const r = await api(`/api/settings/fmh-key?company_id=${c.id}`, { method: 'POST', body: J({ api_key: v }) });
        await overview(body, c, sync); $('#ck-ok', body).textContent = r.message || 'บันทึก key แล้ว';
      } catch (err) { $('#ck-err', body).textContent = err.message; }
    });
    const del = $('#ck-del', body);
    if (del) del.addEventListener('click', () => ctx.confirmBox('ลบ FMH API key ของบริษัทนี้? ข้อมูลที่ดึงไว้แล้วยังอยู่ แต่จะไม่อัปเดตอีก', async () => {
      try { await api(`/api/settings/fmh-key?company_id=${c.id}`, { method: 'DELETE' }); await overview(body, c, sync); $('#ck-ok', body).textContent = 'ลบ key แล้ว'; }
      catch (err) { $('#ck-err', body).textContent = err.message; }
    }));
    const tk = $('#ck-test', body);
    if (tk) tk.addEventListener('click', async () => {
      tk.disabled = true; $('#ck-err', body).textContent = ''; $('#ck-ok', body).textContent = 'กำลังทดสอบกับ FMH…';
      try {
        const r = await api('/api/admin/fmh-probe', { method: 'POST', body: J({ company_id: c.id, probe: 'catalog' }) });
        const x = r.result || {};
        if (x.ok) $('#ck-ok', body).textContent = `key ใช้ได้ · FMH ตอบรายการรายงาน ${NF(x.count)} รายการ`;
        else { $('#ck-ok', body).textContent = ''; $('#ck-err', body).textContent = `FMH ไม่รับ key นี้ (HTTP ${x.status || '?'})`; }
      } catch (err) { $('#ck-ok', body).textContent = ''; $('#ck-err', body).textContent = err.message; }
      tk.disabled = false;
    });
    body.querySelectorAll('input[name="as"]').forEach((r) => r.addEventListener('change', () => {
      const save = async () => {
        try { await api(`/api/settings/auto-sync?company_id=${c.id}`, { method: 'PUT', body: J({ mode: r.value }) }); await overview(body, c, sync); $('#ck-ok', body).textContent = 'บันทึกโหมดดึงข้อมูลแล้ว'; }
        catch (err) { await overview(body, c, sync); $('#ck-err', body).textContent = err.message; }
      };
      if (r.value === 'off') ctx.confirmBox('ปิดการดึงข้อมูลอัตโนมัติ? ข้อมูลจะเก่าลงเรื่อยๆ จนกว่าจะกดดึง', save, () => overview(body, c, sync));
      else save();
    }));
    $('#co-sync', body).addEventListener('click', async (e) => {
      const b = e.target; b.disabled = true; b.textContent = 'กำลังดึง…'; $('#sync-msg', body).textContent = 'อาจใช้เวลาหลายนาที ออกจากหน้านี้ได้ การดึงยังทำต่อบนเซิร์ฟเวอร์';
      try {
        const r = await api(`/api/admin/companies/${c.id}/sync`, { method: 'POST' });
        const res = r.results || [];
        const bad = res.filter((x) => x && (x.error || x.ok === false)).length;
        const d = await api(`/api/admin/companies/${c.id}`);
        await overview(body, d.company, d.sync_status || []);
        $('#sync-msg', body).textContent = bad ? `ดึงเสร็จ มี ${bad} รายงานที่ดึงไม่สำเร็จ` : 'ดึงข้อมูลเสร็จแล้ว';
      } catch (err) { b.disabled = false; b.textContent = 'ดึงข้อมูลตอนนี้'; $('#sync-msg', body).textContent = err.message; }
    });
  }

  // A company's 2.0 dashboards: KSS opens one to arrange its charts for the customer, or adds / removes one.
  async function boards(body, id, name) {
    const d = await api(`/api/v2/dashboards?company_id=${id}`);
    const list = d.dashboards || [];
    body.innerHTML = `
      <div class="sec-head"><div><h3>แดชบอร์ดของ ${esc(name)}</h3><p class="muted">กด "เปิดเพื่อจัด" แล้วใช้ "จัดการแดชบอร์ด" เพิ่ม ย้าย หรือเอากราฟออกแทนลูกค้า ทุกคนในบริษัทนั้นเห็นการเปลี่ยนทันที</p></div>
        <button type="button" class="btn primary small" id="b-new">+ แดชบอร์ดใหม่</button></div>
      ${list.length ? `<ul class="ln-list">${list.map((b) => `<li class="ln-row" data-b="${b.id}"><div class="ln-main"><strong>${esc(b.name)}</strong><span class="muted">${(b.items || []).length} กราฟ</span></div>
        <button type="button" class="btn small" data-open>เปิดเพื่อจัด</button><button type="button" class="btn small danger" data-del>ลบ</button></li>`).join('')}</ul>` : '<p class="muted">ยังไม่มีแดชบอร์ด</p>'}
      <p class="err" id="b-err" role="alert"></p>`;
    const open = (bid, edit) => ctx.viewCompany(id, name, `/v2/dashboards/${bid}${edit ? '?edit=1' : ''}`);
    body.querySelectorAll('[data-open]').forEach((x) => x.addEventListener('click', () => open(x.closest('[data-b]').dataset.b, true)));
    body.querySelectorAll('[data-del]').forEach((x) => x.addEventListener('click', () => {
      const b = list.find((y) => String(y.id) === x.closest('[data-b]').dataset.b);
      if (!b) return boards(body, id, name);
      const n = (b.items || []).length;
      ctx.confirmBox(`ลบแดชบอร์ด "${b.name}" ของ ${name}? กราฟ ${n} กราฟที่จัดไว้จะหายทันที ทุกคนในบริษัทนั้นจะไม่เห็นแดชบอร์ดนี้อีก และกู้คืนไม่ได้ (ตัวรายงานไม่ถูกลบ)`, async () => {
        try { await api(`/api/v2/dashboards/${b.id}?company_id=${id}`, { method: 'DELETE' }); await boards(body, id, name); }
        catch (e) { $('#b-err', body).textContent = e.message; }
      });
    }));
    // Ask for the name first: the customer sees the new dashboard as soon as it exists.
    $('#b-new', body).addEventListener('click', () => {
      ctx.openModal('แดชบอร์ดใหม่ของ ' + name, `<form id="bn" class="picker" novalidate><label for="bn-in">ชื่อแดชบอร์ด (ลูกค้าเห็นชื่อนี้)</label><input id="bn-in" maxlength="120" required placeholder="เช่น ภาพรวมครัวกลาง"><p class="err" id="bn-err" role="alert"></p><div class="edit-bar"><button class="btn primary" type="submit" id="bn-go">สร้างแล้วเปิดเพื่อจัด</button></div></form>`);
      $('#bn-in').focus();
      $('#bn').addEventListener('submit', async (e) => {
        e.preventDefault();
        const nm = $('#bn-in').value.trim();
        if (!nm) { $('#bn-err').textContent = 'ใส่ชื่อก่อน'; return; }
        const go = $('#bn-go'); if (go.disabled) return; go.disabled = true; go.textContent = 'กำลังสร้าง…';
        try {
          const n = await api(`/api/v2/dashboards?company_id=${id}`, { method: 'POST', body: J({ name: nm, items: [] }) });
          ctx.closeModal(); open(n.id, true);
        } catch (err) { $('#bn-err').textContent = err.message; go.disabled = false; go.textContent = 'สร้างแล้วเปิดเพื่อจัด'; }
      });
    });
  }
  window.V2Admin = { render };
})();
