// KSS Internal Admin Console (kss_superadmin only), plus two components that
// are shared with a client's own company_admin:
//   renderFmhKeyPanel  — enter/remove a company's FMH API key
//   renderUserManager  — users, roles, passwords, per-user dashboard access
// Relies on helpers from app.js (el, api, esc, state, isSuper, ...).

// ---------- shared: automatic FMH fetch mode ----------
const AUTO_SYNC_SAVED = { all: 'ตั้งเป็นดึงทุกรายงานทุกคืนแล้ว', light: 'ตั้งเป็นดึงเฉพาะรายงานเล็กทุกคืนแล้ว', off: 'ปิดการดึงข้อมูลอัตโนมัติแล้ว' };
const nf = (n) => Number(n || 0).toLocaleString('th-TH');
function autoSyncRows(mode, plan) {
  const perMonth = plan ? plan.per_month : null;
  const heavy = plan ? plan.heavy : [];
  const cost = (n) => (perMonth && !plan.unknown ? ` · ประมาณ ${nf(n)} แถวต่อเดือน` : '');
  const opts = [
    ['all', 'ทุกรายงาน ทุกคืนตี 1', `ข้อมูลสดที่สุด${cost(perMonth && perMonth.all)}`],
    ['light', 'เฉพาะรายงานเล็กทุกคืน (แนะนำเมื่อโควตาไม่พอ)',
      heavy.length
        ? `รายงานที่มีหลายพันแถว (${heavy.map((h) => h.label).join(', ')}) ดึงสัปดาห์ละครั้ง ที่เหลืออัปเดตทุกคืน${cost(perMonth && perMonth.light)}`
        : 'ตอนนี้ยังไม่มีรายงานใหญ่ ผลเท่ากับดึงทุกรายงานทุกคืน (ถ้ามีรายงานใหญ่เพิ่ม ระบบจะดึงสัปดาห์ละครั้งให้เอง)'],
    ['off', 'ปิด ดึงเมื่อกดปุ่มเท่านั้น', 'ข้อมูลจะเก่าลงเรื่อยๆ จนกว่าจะกด “ดึงข้อมูลใหม่” ในหน้า dashboard ตัวเตือนและ LINE จะใช้ข้อมูลที่ดึงไว้ล่าสุด'],
  ];
  const q = plan && plan.quota ? `โควตาของ FMH เดือนนี้ ${nf(plan.quota.limit)} แถว (ใช้ไป ${nf(plan.quota.used)})` : '';
  return `<fieldset class="auto-sync-row">
    <legend>ดึงข้อมูลจาก FMH อัตโนมัติ</legend>
    ${q ? `<p class="helper-text auto-sync-quota">${esc(q)}${plan.unknown ? ` · มี ${plan.unknown} รายงานที่ยังไม่เคยดึง จึงยังประเมินแถวไม่ได้` : ''}</p>` : ''}
    ${opts.map(([v, label, help]) => `<label class="auto-sync-opt"><input type="radio" name="auto-sync-mode" class="auto-sync-radio" value="${v}"${mode === v ? ' checked' : ''} aria-describedby="as-help-${v}"><span class="auto-sync-text"><b>${esc(label)}</b><span class="helper-text" id="as-help-${v}">${esc(help)}</span></span></label>`).join('')}
  </fieldset>`;
}

// ---------- shared: FMH key panel ----------
async function renderFmhKeyPanel(container, companyId, onSaved) {
  const qs = isSuper() ? `?company_id=${companyId}` : '';
  container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  const { configured, updated_at, auto_sync_mode, auto_sync_plan } = await api(`/api/settings/fmh-key${qs}`);
  container.innerHTML = `
    <p class="status-line">${
      configured
        ? `<span class="dot dot-good" aria-hidden="true"></span> เชื่อมต่อแล้ว · อัปเดตล่าสุด ${esc(fmtDateTime(updated_at))}`
        : '<span class="dot dot-off" aria-hidden="true"></span> ยังไม่ได้ตั้งค่า FMH API Key'
    }</p>
    <div class="form-msg"></div>
    <form class="inline-form">
      <input type="password" class="fmh-key-input" placeholder="${configured ? 'ใส่ Key ใหม่เพื่อเปลี่ยน' : 'fmh_rpt_...'}" autocomplete="off" aria-label="FMH API Key">
      <button type="submit" class="btn small primary">บันทึก Key</button>
      ${configured ? '<button type="button" class="btn small danger fmh-remove">ลบ Key</button>' : ''}
    </form>
    ${configured ? autoSyncRows(auto_sync_mode, auto_sync_plan) : ''}`;
  const msg = container.querySelector('.form-msg');
  container.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { message } = await api(`/api/settings/fmh-key${qs}`, {
        method: 'POST',
        body: JSON.stringify({ api_key: container.querySelector('.fmh-key-input').value.trim() }),
      });
      await renderFmhKeyPanel(container, companyId, onSaved);
      container.querySelector('.form-msg').innerHTML = `<div class="ok-msg">${esc(message)}</div>`;
      if (onSaved) onSaved();
    } catch (err) {
      msg.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    }
  });
  container.querySelectorAll('.auto-sync-radio').forEach((radio) => {
    radio.addEventListener('change', async () => {
      const mode = radio.value;
      if (mode === 'off' && !confirm('ปิดการดึงข้อมูลอัตโนมัติ? ข้อมูลจะเก่าลงเรื่อยๆ จนกว่าจะกด “ดึงข้อมูลใหม่” และตัวเตือน/LINE จะใช้ข้อมูลที่ดึงไว้ล่าสุด')) {
        await renderFmhKeyPanel(container, companyId, onSaved);
        return;
      }
      container.querySelectorAll('.auto-sync-radio').forEach((r) => (r.disabled = true));
      try {
        await api(`/api/settings/auto-sync${qs}`, { method: 'PUT', body: JSON.stringify({ mode }) });
        await renderFmhKeyPanel(container, companyId, onSaved);
        const m = container.querySelector('.form-msg');
        m.setAttribute('aria-live', 'polite');
        m.innerHTML = `<div class="ok-msg">${esc(AUTO_SYNC_SAVED[mode])}</div>`;
        if (onSaved) onSaved();
      } catch (err) {
        await renderFmhKeyPanel(container, companyId, onSaved);
        container.querySelector('.form-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    });
  });
  const remove = container.querySelector('.fmh-remove');
  if (remove) {
    remove.addEventListener('click', async () => {
      if (!confirm('ลบ FMH API Key ของบริษัทนี้? ข้อมูลที่ sync ไว้แล้วยังอยู่ แต่จะไม่อัปเดตอีก')) return;
      await api(`/api/settings/fmh-key${qs}`, { method: 'DELETE' });
      await renderFmhKeyPanel(container, companyId, onSaved);
      if (onSaved) onSaved();
    });
  }
}

// ---------- shared: user manager ----------
// scope: { companyId } for a company's users, or { kss: true } for KSS staff.
async function renderUserManager(container, scope) {
  const qs = scope.kss ? '?company_id=kss' : isSuper() ? `?company_id=${scope.companyId}` : '';
  container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  const [{ users }, dashboards] = await Promise.all([
    api(`/api/users${qs}`),
    scope.kss
      ? Promise.resolve([])
      : isSuper()
        ? api(`/api/admin/companies/${scope.companyId}/dashboards`).then((r) => r.dashboards)
        : api('/api/dashboards').then((r) => r.dashboards),
  ]);
  let branches = [];
  if (!scope.kss) {
    try { branches = (await api(`/api/users/branches${qs}`)).branches || []; } catch (_) {}
  }
  const homeList = (raw) => {
    if (!raw) return [];
    const t = String(raw).trim();
    if (t.startsWith('[')) { try { return JSON.parse(t).map(String).filter(Boolean); } catch (e) { return []; } }
    return t ? [t] : [];
  };
  const branchSummary = (cur) => (cur.length ? (cur.length > 1 ? `${cur.length} สาขา` : cur.join(', ')) : 'ทุกสาขา');
  const branchChecks = (cur) => {
    const list = [...cur.filter((c) => !branches.includes(c)), ...branches];
    return list.map((b) => `<label class="hb-opt"><input type="checkbox" value="${esc(b)}" ${cur.includes(b) ? 'checked' : ''}><span>${esc(b)}${branches.includes(b) ? '' : ' (ไม่พบในข้อมูลล่าสุด)'}</span></label>`).join('');
  };
  const roleLabel = { kss_superadmin: 'KSS', company_admin: 'Admin บริษัท', client: 'ผู้ใช้งาน' };

  container.innerHTML = `
    <div class="user-list"></div>
    <details class="add-user">
      <summary class="btn small ghost">+ เพิ่มผู้ใช้งาน</summary>
      <form class="add-user-form">
        <div class="form-msg"></div>
        <div class="grid-2">
          <div class="field"><label>ชื่อที่แสดง</label><input name="display_name" required></div>
          <div class="field"><label>อีเมล</label><input name="email" type="email" required></div>
          <div class="field"><label>รหัสผ่านชั่วคราว (≥ 8 ตัว)</label><input name="temp_password" type="text" required minlength="8"></div>
          ${
            scope.kss
              ? ''
              : `<div class="field"><label>สิทธิ์</label><select name="role"><option value="client">ผู้ใช้งาน (ดูอย่างเดียว)</option><option value="company_admin">Admin บริษัท</option></select></div>`
          }
        </div>
        <button type="submit" class="btn small primary">เพิ่มผู้ใช้งาน</button>
        <p class="helper-text" style="margin:8px 0 0;">ผู้ใช้ใหม่ต้องเปลี่ยนรหัสผ่านตอนเข้าระบบครั้งแรก</p>
      </form>
    </details>`;

  const list = container.querySelector('.user-list');
  if (!users.length) list.innerHTML = '<p class="muted">ยังไม่มีผู้ใช้งาน</p>';
  users.forEach((u) => {
    const self = state.user && u.id === state.user.id;
    const wrap = document.createElement('div');
    wrap.className = 'user-row-wrap';
    wrap.innerHTML = `
      <div class="user-row">
        <div>
          <div><strong>${esc(u.display_name)}</strong> <span class="pill">${esc(roleLabel[u.role] || u.role)}</span></div>
          <div class="meta">${esc(u.email)}${u.must_change_password ? ' · รอเปลี่ยนรหัสผ่านครั้งแรก' : ''}</div>
        </div>
        <div class="user-actions">
          ${
            scope.kss
              ? ''
              : `<select class="user-role-select" aria-label="สิทธิ์ของ ${esc(u.display_name)}" ${self ? 'disabled' : ''}>
                   <option value="client" ${u.role === 'client' ? 'selected' : ''}>ผู้ใช้งาน</option>
                   <option value="company_admin" ${u.role === 'company_admin' ? 'selected' : ''}>Admin บริษัท</option>
                 </select>
                 <button type="button" class="btn small ghost toggle-access">Dashboard ▾</button>
                 <details class="home-branch" ${branches.length || u.home_branch ? '' : 'data-empty'}>
                   <summary title="${esc(homeList(u.home_branch).join(', ') || 'ทุกสาขา')}" aria-label="สาขาประจำของ ${esc(u.display_name)}"><span class="hb-label">สาขาประจำ</span> <b class="hb-val">${esc(branchSummary(homeList(u.home_branch)))}</b></summary>
                   <div class="hb-menu">${branches.length || u.home_branch ? `<p class="hb-hint">เลือกได้หลายสาขา · ไม่เลือก = ทุกสาขา</p>${branchChecks(homeList(u.home_branch))}` : '<p class="hb-hint">ยังไม่มีข้อมูลสาขา — ซิงก์ FMH ก่อน</p>'}</div>
                 </details>`
          }
          <button type="button" class="btn small ghost toggle-reset">รีเซ็ตรหัส</button>
          <button type="button" class="btn small danger delete-user" ${self ? 'disabled' : ''}>ลบ</button>
        </div>
      </div>
      <form class="user-subpanel reset-panel hidden">
        <input type="text" minlength="8" required placeholder="รหัสผ่านชั่วคราวใหม่ (≥ 8 ตัว)" aria-label="รหัสผ่านชั่วคราวใหม่">
        <button type="submit" class="btn small primary">ตั้งรหัสใหม่</button>
        <span class="inline-note"></span>
      </form>
      <div class="user-subpanel access-panel hidden"></div>`;
    list.appendChild(wrap);

    const hb = wrap.querySelector('.home-branch');
    if (hb) {
      hb.addEventListener('change', async (ev) => {
        if (!ev.target.matches('input[type=checkbox]')) return;
        const boxes = [...hb.querySelectorAll('input[type=checkbox]')];
        boxes.forEach((x) => (x.disabled = true));
        const val = hb.querySelector('.hb-val');
        try {
          const chosen = boxes.filter((x) => x.checked).map((x) => x.value);
          const r = await api(`/api/users/${u.id}/home-branch${qs}`, { method: 'PATCH', body: JSON.stringify({ home_branches: chosen }) });
          u.home_branch = r.home_branch;
          val.textContent = branchSummary(chosen);
          hb.querySelector('summary').title = chosen.join(', ') || 'ทุกสาขา';
          hb.classList.add('saved');
          setTimeout(() => hb.classList.remove('saved'), 1200);
        } catch (err) {
          const cur = homeList(u.home_branch);
          boxes.forEach((x) => (x.checked = cur.includes(x.value)));
          hb.classList.add('err'); setTimeout(() => hb.classList.remove('err'), 3000);
          alert(`บันทึกสาขาไม่สำเร็จ: ${err.message} — ลองรีเฟรชหน้าหรือซิงก์ข้อมูลก่อน`);
        } finally { boxes.forEach((x) => (x.disabled = false)); }
      });
    }

    const roleSelect = wrap.querySelector('.user-role-select');
    if (roleSelect) {
      roleSelect.addEventListener('change', async () => {
        try {
          await api(`/api/users/${u.id}/role${qs}`, { method: 'PATCH', body: JSON.stringify({ role: roleSelect.value }) });
          renderUserManager(container, scope);
        } catch (err) {
          alert(`เปลี่ยนสิทธิ์ไม่สำเร็จ: ${err.message}`);
          roleSelect.value = u.role;
        }
      });
    }

    const resetPanel = wrap.querySelector('.reset-panel');
    wrap.querySelector('.toggle-reset').addEventListener('click', () => resetPanel.classList.toggle('hidden'));
    resetPanel.addEventListener('submit', async (e) => {
      e.preventDefault();
      const note = resetPanel.querySelector('.inline-note');
      try {
        await api(`/api/users/${u.id}/reset-password${qs}`, {
          method: 'POST',
          body: JSON.stringify({ temp_password: resetPanel.querySelector('input').value }),
        });
        note.textContent = 'ตั้งรหัสใหม่แล้ว — ผู้ใช้ต้องเปลี่ยนตอนเข้าระบบ';
        resetPanel.querySelector('input').value = '';
      } catch (err) {
        note.textContent = err.message;
      }
    });

    wrap.querySelector('.delete-user').addEventListener('click', async () => {
      if (!confirm(`ลบผู้ใช้งาน ${u.email}?`)) return;
      try {
        await api(`/api/users/${u.id}${qs}`, { method: 'DELETE' });
        renderUserManager(container, scope);
      } catch (err) {
        alert(err.message);
      }
    });

    // Per-user dashboard access — changes apply only on an explicit Save.
    const accessToggle = wrap.querySelector('.toggle-access');
    if (accessToggle) {
      const panel = wrap.querySelector('.access-panel');
      let loaded = false;
      accessToggle.addEventListener('click', async () => {
        panel.classList.toggle('hidden');
        if (loaded || panel.classList.contains('hidden')) return;
        loaded = true;
        if (u.role === 'company_admin') {
          panel.innerHTML = '<p class="helper-text" style="margin:0;">Admin บริษัทเห็นทุก dashboard ของบริษัทเสมอ</p>';
          return;
        }
        if (!dashboards.length) {
          panel.innerHTML = '<p class="helper-text" style="margin:0;">บริษัทนี้ยังไม่มี dashboard</p>';
          return;
        }
        const { dashboard_ids } = await api(`/api/users/${u.id}/dashboard-access${qs}`);
        panel.innerHTML = `
          <div class="user-tabs-checklist">${dashboards
            .map(
              (d) =>
                `<label class="user-tab-checkbox"><input type="checkbox" value="${d.id}" ${dashboard_ids.includes(d.id) ? 'checked' : ''}> ${esc(d.display_name)}</label>`
            )
            .join('')}</div>
          <div class="user-tabs-save-row">
            <span class="user-tabs-dirty-note hidden">มีการเปลี่ยนแปลงที่ยังไม่บันทึก</span>
            <button type="button" class="btn small primary user-tabs-save" disabled>บันทึก</button>
          </div>`;
        const save = panel.querySelector('.user-tabs-save');
        const dirty = panel.querySelector('.user-tabs-dirty-note');
        panel.querySelectorAll('input[type="checkbox"]').forEach((cb) =>
          cb.addEventListener('change', () => {
            dirty.classList.remove('hidden');
            save.disabled = false;
          })
        );
        save.addEventListener('click', async () => {
          const ids = [...panel.querySelectorAll('input:checked')].map((c) => Number(c.value));
          save.disabled = true;
          save.textContent = 'กำลังบันทึก...';
          try {
            await api(`/api/users/${u.id}/dashboard-access${qs}`, { method: 'PUT', body: JSON.stringify({ dashboard_ids: ids }) });
            dirty.classList.add('hidden');
            save.textContent = 'บันทึกแล้ว ✓';
            setTimeout(() => (save.textContent = 'บันทึก'), 1500);
          } catch (err) {
            alert(`บันทึกไม่สำเร็จ: ${err.message}`);
            save.disabled = false;
            save.textContent = 'บันทึก';
          }
        });
      });
    }
  });

  const form = container.querySelector('.add-user-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      await api(`/api/users${qs}`, { method: 'POST', body: JSON.stringify(body) });
      await renderUserManager(container, scope);
    } catch (err) {
      form.querySelector('.form-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    }
  });
}

// ---------- company_admin modals ----------
el('open-settings-btn').addEventListener('click', () => {
  el('settings-modal').classList.remove('hidden');
  renderFmhKeyPanel(el('fmh-key-panel'), state.user.company_id);
});
el('close-settings-btn').addEventListener('click', () => {
  el('settings-modal').classList.add('hidden');
  loadDashboards(state.activeDashboardId);
});
el('open-manage-users-btn').addEventListener('click', () => {
  el('manage-users-modal').classList.remove('hidden');
  renderUserManager(el('user-manager'), { companyId: state.user.company_id });
});
el('close-manage-users-btn').addEventListener('click', () => el('manage-users-modal').classList.add('hidden'));

// ================= KSS Internal Admin Console =================
const adminState = { meta: null, templates: [], selected: null };
const STATUS_LABEL = { active: 'ใช้งาน', trial: 'ทดลองใช้', suspended: 'ระงับ', demo: 'Demo' };
const TIER_LABEL = { starter: 'Starter', growth: 'Growth', enterprise: 'Enterprise' };
const CHART_LABEL = {
  kpi: 'KPI cards',
  bar: 'Bar ranking',
  line: 'Line (ตามเวลา)',
  table: 'Table',
  sensitivity: 'Price sensitivity',
  menu_breakdown: 'Menu breakdown',
  donut: 'Donut',
  pareto: 'Pareto',
  scatter: 'Scatter',
  treemap: 'Treemap',
  range: 'Range (ต่ำสุด–สูงสุด)',
  stack: 'Stacked bar',
  panels: 'หลายกราฟในใบเดียว',
  tabs_bar: 'Bar แยกแท็บ',
};
const sourceLabel = (s) => (adminState.meta && adminState.meta.report_sources[s] ? adminState.meta.report_sources[s].label : s);

el('open-admin-btn').addEventListener('click', () => {
  // In the library a company admin is inside settings: the button goes back.
  if (!isSuper() && !el('library-view').classList.contains('hidden')) return goDashboard(lib.target || state.activeDashboardId || (state.dashboards[0] || {}).id);
  if (el('admin-view').classList.contains('hidden')) openAdminConsole();
  else {
    if (!leavePicker()) return;
    pickerDirty = false;
    showDashboardView();
    (isSuper() ? loadCompanyPicker(state.viewCompanyId) : Promise.resolve()).then(() => loadDashboards(state.activeDashboardId));
  }
});

async function openAdminConsole() {
  destroyCharts();
  closeSideNav();
  el('dashboard-view').classList.add('hidden');
  el('library-view').classList.add('hidden');
  el('admin-view').classList.remove('hidden');
  el('open-admin-btn').textContent = '← กลับไปดู Dashboard';
  el('admin-view').classList.toggle('company-mode', !isSuper());
  // KSS staff get the Console's own sidebar; a company admin's settings get
  // the left menu (dashboards themselves stay full width).
  el('app-shell').classList.toggle('admin-mode', isSuper());
  el('app-shell').classList.toggle('with-side', !isSuper());
  if (!adminState.meta) adminState.meta = await api('/api/admin/meta');
  await loadTemplates();
  if (!isSuper()) {
    if (!adminState.selected || !['my-dashboards', 'picker'].includes(adminState.selected.type)) {
      adminState.selected = { type: 'my-dashboards', id: state.user.company_id };
    }
    if (adminState.selected.type === 'my-dashboards') {
      const tab = adminState.selected.tab || settingsTabFor(adminState.focus) || 'dashboards';
      adminState.selected.tab = tab;
      state.navCurrent = { kind: 'settings', tab };
    }
    renderSideNav();
    return renderAdminMain();
  }
  await renderAdminCompanyList();
  if (typeof refreshSignupBadge === 'function') refreshSignupBadge();
  if (typeof refreshOpsBadges === 'function') refreshOpsBadges();
  if (!adminState.selected) adminState.selected = { type: 'home' };
  renderAdminMain();
}

// A company admin's settings, one page per tab (left menu → ตั้งค่า).
// Old deep links (focus 'pos' / 'fmh-files' / 'plan') land on their tab.
const SETTINGS_TABS = [
  ['status', 'สถานะระบบ'],
  ['dashboards', 'จัดการ Dashboard'],
  ['data', 'การเชื่อมข้อมูล'],
  ['alerts', 'ตัวเตือน & LINE'],
  ['users', 'ผู้ใช้'],
  ['plan', 'แพ็กเกจและการชำระเงิน'],
];
function settingsTabFor(focus) {
  return { pos: 'data', 'fmh-files': 'data', plan: 'plan' }[focus] || null;
}
function openCompanySettings(tab) {
  if (!el('admin-view').classList.contains('hidden')) {
    if (!leavePicker()) return;
    pickerDirty = false;
  }
  adminState.selected = { type: 'my-dashboards', id: state.user.company_id, tab };
  openAdminConsole();
}

async function loadTemplates() {
  adminState.templates = (await api('/api/admin/widget-templates')).templates;
}

async function renderAdminCompanyList() {
  if (!isSuper()) return; // company admins have no company list
  const { companies } = await api('/api/admin/companies');
  state.companies = companies;
  const list = el('admin-company-list');
  // Search by name, code (KSS-0007) or any name the company had before.
  let search = el('admin-company-search');
  if (!search) {
    search = document.createElement('input');
    search.id = 'admin-company-search';
    search.type = 'search';
    search.className = 'admin-company-search';
    search.placeholder = 'ค้นหาชื่อ / รหัส KSS-…';
    search.setAttribute('aria-label', 'ค้นหาบริษัท');
    list.parentNode.insertBefore(search, list);
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      list.querySelectorAll('.company-item').forEach((b) => (b.hidden = !!q && !b.dataset.search.includes(q)));
    });
  }
  list.innerHTML = companies
    .map(
      (c) => `<button type="button" class="admin-nav-item company-item" data-id="${c.id}" data-search="${esc([c.name, c.company_code, c.former_names, c.id].join(' ').toLowerCase())}">
        <span class="company-item-name">${esc(c.name)}</span>
        ${c.former_names ? `<span class="company-item-meta">ชื่อเดิม: ${esc(c.former_names)}</span>` : ''}
        <span class="company-item-meta">
          <span class="dot ${c.fmh_configured ? 'dot-good' : 'dot-off'}" title="${c.fmh_configured ? 'เชื่อม FMH แล้ว' : 'ยังไม่ได้ใส่ FMH key'}"></span>
          <span class="company-code">${esc(c.company_code || '')}</span> ${esc(STATUS_LABEL[c.status] || c.status)} · ${c.dashboard_count} dashboards
        </span>
      </button>`
    )
    .join('');
  if (search.value) search.dispatchEvent(new Event('input'));
  list.querySelectorAll('.company-item').forEach((b) =>
    b.addEventListener('click', () => {
      if (!leavePicker()) return;
      pickerDirty = false;
      adminState.selected = { type: 'company', id: Number(b.dataset.id) };
      renderAdminMain();
    })
  );
  markActiveNav();
}

function markActiveNav() {
  const sel = adminState.selected || {};
  document.querySelectorAll('#admin-view .admin-nav-item').forEach((b) => {
    const active = b.dataset.id ? (sel.type === 'company' || sel.type === 'picker') && Number(b.dataset.id) === sel.id : b.dataset.view === sel.type;
    b.classList.toggle('active', !!active);
  });
}

document.querySelectorAll('#admin-view .admin-nav-item[data-view]').forEach((b) =>
  b.addEventListener('click', () => {
    if (!leavePicker()) return;
    pickerDirty = false;
    adminState.selected = { type: b.dataset.view };
    renderAdminMain();
  })
);

el('admin-add-company-btn').addEventListener('click', () => {
  if (!leavePicker()) return;
  pickerDirty = false;
  adminState.selected = { type: 'new-company' };
  renderAdminMain();
});

function renderAdminMain() {
  markActiveNav();
  const sel = adminState.selected || {};
  const main = el('admin-main');
  main.scrollTop = 0;
  if (sel.type === 'home') return renderAdminHome(main);
  if (sel.type === 'support') return renderSupportInbox(main);
  if (sel.type === 'company') return renderCompanyDetail(main, sel.id, sel.tab);
  if (sel.type === 'picker') return renderWidgetPicker(main, sel.id, sel.dashboardId);
  if (sel.type === 'my-dashboards') return renderMyDashboards(main, sel.id);
  if (sel.type === 'new-company') return renderNewCompany(main);
  if (sel.type === 'catalog') return renderCatalog(main);
  if (sel.type === 'fmh') return renderFmhDiagnostics(main);
  if (sel.type === 'line') return renderLineOverview(main);
  if (sel.type === 'news') return renderNews(main);
  if (sel.type === 'ai-questions') return renderAiQuestions(main);
  if (sel.type === 'self-serve') return renderSelfServeAdmin(main);
  if (sel.type === 'staff') {
    main.innerHTML = `<h1 class="admin-h1">ทีม KSS</h1>
      <p class="muted">บัญชีทีม KSS เห็นทุกบริษัทและใช้ Admin Console ได้</p>
      <section class="admin-card"><div class="staff-users"></div></section>`;
    return renderUserManager(main.querySelector('.staff-users'), { kss: true });
  }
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

function renderNewCompany(main) {
  main.innerHTML = `
    <h1 class="admin-h1">เพิ่มบริษัทใหม่</h1>
    <section class="admin-card">
      <form class="new-company-form">
        <div class="form-msg"></div>
        <div class="grid-3">
          <div class="field"><label>ชื่อบริษัท</label><input name="name" required></div>
          ${tierStatusSelects({ status: 'trial', plan_tier: 'starter' })}
        </div>
        <button type="submit" class="btn primary">สร้างบริษัท</button>
      </form>
      <p class="helper-text" style="margin:12px 0 0;">ขั้นต่อไป: สร้าง dashboard + วาง widget, เพิ่ม Admin บริษัทคนแรก แล้วให้ลูกค้าใส่ FMH API Key เอง (หรือใส่ให้ที่นี่)</p>
    </section>`;
  const form = main.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('/api/admin/companies', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
      adminState.selected = { type: 'company', id };
      await renderAdminCompanyList();
      renderAdminMain();
    } catch (err) {
      form.querySelector('.form-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    }
  });
}

// One company, one concern per tab. Each tab loads only when opened, so
// opening a company no longer fires every panel's requests at once.
const CO_TABS = [
  ['overview', 'ภาพรวม'],
  ['dashboards', 'Dashboards'],
  ['users', 'ผู้ใช้'],
  ['billing', 'ชำระเงิน'],
  ['data', 'ข้อมูล POS / ไฟล์'],
  ['line', 'LINE'],
  ['support', 'เรื่องที่แจ้ง'],
];
async function renderCompanyDetail(main, companyId, tab) {
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let data, health;
  try {
    [data, health] = await Promise.all([api(`/api/admin/companies/${companyId}`), api(`/api/health?company_id=${companyId}`)]);
  } catch (err) {
    main.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  // Old deep links from the customer side land on the right tab.
  const focus = adminState.focus;
  adminState.focus = null;
  if (!tab && (focus === 'fmh-files' || focus === 'pos')) tab = 'data';
  if (!tab && focus === 'plan') tab = 'billing';
  if (!CO_TABS.some(([k]) => k === tab)) tab = 'overview';
  adminState.selected = { type: 'company', id: companyId, tab };
  const c = data.company;
  const sync_status = data.sync_status;
  const problems = health.checks.filter((k) => k.state === 'bad' || k.state === 'warn');
  main.innerHTML = `
    <div class="admin-head">
      <div>
        <h1 class="admin-h1">${esc(c.name)} <span class="company-code big">${esc(c.company_code || '')}</span></h1>
        ${
          c.name_history && c.name_history.length
            ? `<p class="muted">ชื่อเดิม: ${c.name_history
                .map((h) => `${esc(h.old_name)} <span class="nowrap">(เปลี่ยนเป็น "${esc(h.new_name)}" ${esc(fmtDateTime(h.changed_at))}${h.changed_by_email ? ` โดย ${esc(h.changed_by_email)}${h.changed_by_role === 'company_admin' ? ' — ลูกค้า' : ''}` : ''})</span>`)
                .join(' · ')}</p>`
            : ''
        }
        <p class="muted">${esc(STATUS_LABEL[c.status] || c.status)} · ${esc(TIER_LABEL[c.plan_tier] || c.plan_tier)} · สร้างเมื่อ ${esc(fmtDateTime(c.created_at))}</p>
        ${problems.length ? `<p class="ops-head-issues">${problems.map((k) => `${opsChip(k.state)} ${esc(k.label)}`).join(' ')}</p>` : ''}
      </div>
      <button type="button" class="btn small view-dashboards">ดู dashboard ของบริษัทนี้ →</button>
    </div>
    <div class="settings-tabs" role="tablist" aria-label="หัวข้อของบริษัท">
      ${CO_TABS.map(([k, l]) => `<button type="button" role="tab" class="settings-tab${k === tab ? ' on' : ''}" data-tab="${k}" aria-selected="${k === tab}">${esc(l)}${k === 'support' && health.open_support ? ` <span class="nav-badge">${health.open_support}</span>` : ''}</button>`).join('')}
    </div>
    <div class="co-body"></div>`;

  main.querySelector('.view-dashboards').addEventListener('click', () => viewCompanyDashboards(companyId));
  main.querySelectorAll('.settings-tab').forEach((b) => b.addEventListener('click', () => {
    if (!leavePicker()) return;
    pickerDirty = false;
    renderCompanyDetail(main, companyId, b.dataset.tab);
  }));
  const body = main.querySelector('.co-body');

  if (tab === 'overview') {
    body.innerHTML = `
      <section class="admin-card" id="co-health"><h2>สถานะระบบของบริษัทนี้</h2><div class="health-list"></div></section>
      <section class="admin-card" id="co-info">
        <h2>ข้อมูลบริษัท</h2>
        <form class="company-form">
          <div class="form-msg"></div>
          <div class="grid-3">
            <div class="field"><label>ชื่อบริษัท</label><input name="name" value="${esc(c.name)}" required></div>
            ${tierStatusSelects(c)}
          </div>
          <button type="submit" class="btn small primary">บันทึก</button>
        </form>
      </section>
      <section class="admin-card" id="co-fmh">
        <h2>FMH API Key</h2>
        <p class="helper-text" style="margin-top:0;">ปกติให้ Admin บริษัทของลูกค้าใส่ Key เองที่ ตั้งค่า › การเชื่อมข้อมูล — ใส่แทนได้ที่นี่ในกรณีจำเป็น (เช่น Demo Co)</p>
        <div class="fmh-panel"></div>
        <div class="sync-block"></div>
      </section>`;
    renderHealthChecks(body.querySelector('.health-list'), health.checks, {
      showRaw: true,
      fixLabel: 'เปิดดู',
      onGo: (k) => renderCompanyDetail(main, companyId, OPS_TAB_KSS[k.go] || 'overview'),
    });
    const form = body.querySelector('.company-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/admin/companies/${companyId}`, { method: 'PATCH', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
        await renderAdminCompanyList();
        renderCompanyDetail(main, companyId, 'overview');
      } catch (err) {
        form.querySelector('.form-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    });
    const refreshSyncBlock = async () => {
      const block = body.querySelector('.sync-block');
      if (!block) return;
      const { company, sync_status } = await api(`/api/admin/companies/${companyId}`);
      block.innerHTML = `
        <div class="sync-head">
          <strong>ข้อมูลที่ sync ไว้</strong>
          ${company.fmh_configured ? '<button type="button" class="btn small ghost sync-now">Sync ตอนนี้</button>' : ''}
        </div>
        ${
          sync_status.length
            ? `<table class="mini-table"><thead><tr><th>Report source</th><th class="num">แถว</th><th>Sync ล่าสุด</th></tr></thead><tbody>${sync_status
                .map((s) => `<tr><td>${esc(sourceLabel(s.cache_key))}</td><td class="num">${Number(s.rows_cached).toLocaleString('th-TH')}</td><td>${esc(fmtDateTime(s.synced_at))}</td></tr>`)
                .join('')}</tbody></table>`
            : '<p class="muted">ยังไม่มีข้อมูล — จะ sync เฉพาะ report source ที่มี widget ใช้งาน</p>'
        }
        <div class="sync-result"></div>
        <div class="usage-block"></div>`;
      renderUsage(block.querySelector('.usage-block'), companyId);
      const btn = block.querySelector('.sync-now');
      if (btn) {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          btn.textContent = 'กำลัง sync...';
          try {
            const { results } = await api(`/api/admin/companies/${companyId}/sync`, { method: 'POST' });
            const failed = Object.entries(results).filter(([, r]) => !r.ok);
            await refreshSyncBlock();
            block.querySelector('.sync-result').innerHTML = failed.length
              ? `<div class="error-msg">${failed.map(([s, r]) => `${esc(sourceLabel(s))}: ${esc(r.error)}`).join('<br>')}</div>`
              : Object.keys(results).length
                ? '<div class="ok-msg">Sync สำเร็จ</div>'
                : '<p class="muted">ยังไม่มี widget ที่ต้องใช้ข้อมูล</p>';
          } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Sync ตอนนี้';
            block.querySelector('.sync-result').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
          }
        });
      }
    };
    renderFmhKeyPanel(body.querySelector('.fmh-panel'), companyId, async () => {
      await renderAdminCompanyList();
      setTimeout(refreshSyncBlock, 1500); // first sync runs in the background
    });
    refreshSyncBlock();
  } else if (tab === 'dashboards') {
    body.innerHTML = '<section class="admin-card" id="co-dash"><h2>Dashboards &amp; Widgets</h2><div class="composer"></div></section>';
    renderComposer(body.querySelector('.composer'), companyId);
  } else if (tab === 'users') {
    body.innerHTML = '<section class="admin-card" id="co-users"><h2>ผู้ใช้งาน</h2><div class="company-users"></div></section>';
    renderUserManager(body.querySelector('.company-users'), { companyId });
  } else if (tab === 'billing') {
    body.innerHTML = '<section class="admin-card" id="co-billing"><h2>การชำระเงินและอายุการใช้งาน</h2><div class="billing"></div></section>';
    renderBillingPanel(body.querySelector('.billing'), companyId);
  } else if (tab === 'data') {
    body.innerHTML = `
      <section class="admin-card" id="co-pos"><h2>ยอดขาย POS (Foodstory และ POS ที่ไม่มี API)</h2><div class="pos-panel"></div><div class="ck-branch-panel"></div></section>
      <section class="admin-card" id="co-marketing"><h2>งบการตลาด เทียบยอดใช้จริง</h2><div class="marketing-panel"></div></section>
      <section class="admin-card" id="fmh-files"><h2>ข้อมูลย้อนหลังจากไฟล์ FMH (เกิน 90 วัน)</h2><div class="fmh-files-panel"></div></section>`;
    renderPosPanel(body.querySelector('.pos-panel'), companyId);
    renderCkBranchPanel(body.querySelector('.ck-branch-panel'), companyId);
    renderFmhFilesPanel(body.querySelector('.fmh-files-panel'), companyId);
    renderMarketingPanel(body.querySelector('.marketing-panel'), companyId);
    if (focus === 'fmh-files') body.querySelector('#fmh-files').scrollIntoView({ block: 'start' });
  } else if (tab === 'line') {
    body.innerHTML = '<section class="admin-card" id="line-bot"><h2>LINE แจ้งเตือนผู้บริหาร</h2><div class="line-panel"></div></section>';
    renderLinePanel(body.querySelector('.line-panel'), companyId);
  } else if (tab === 'support') {
    renderCompanySupport(body, companyId);
  }
}

// ---------- FMH quota: where the rows went ----------
const TRIGGER_LABEL = {
  cron: 'Sync อัตโนมัติตี 1', boot: 'ตอน deploy', refresh: 'ปุ่ม Refresh ของผู้ใช้', admin: 'Sync จาก Admin',
  warm: 'เพิ่ม widget ใหม่', key_saved: 'ตอนใส่ API key', probe: 'Diagnostics', other: 'อื่น ๆ',
};
async function renderUsage(container, companyId) {
  let u;
  try {
    u = await api(`/api/admin/companies/${companyId}/fmh-usage`);
  } catch (err) {
    container.innerHTML = '';
    return;
  }
  if (!u.by_pull.length) {
    container.innerHTML = '<p class="muted" style="margin-top:12px">ยังไม่มีบันทึกการใช้โควตา FMH (เริ่มบันทึกหลัง deploy นี้)</p>';
    return;
  }
  const total = u.by_pull.reduce((a, r) => a + r.rows_fetched, 0);
  const fmt = (n) => Number(n).toLocaleString('th-TH');
  container.innerHTML = `
    <h3 style="margin:16px 0 6px;font-size:15px;">โควตา FMH ที่ใช้ไป ${u.days} วันล่าสุด: ${fmt(total)} แถว</h3>
    <div class="grid-2" style="gap:16px;align-items:start">
      <table class="mini-table"><thead><tr><th>ใช้ไปกับ</th><th class="num">แถว</th><th class="num">ครั้ง</th></tr></thead><tbody>${u.by_trigger
        .map((r) => `<tr><td>${esc(TRIGGER_LABEL[r.trig] || r.trig)}</td><td class="num">${fmt(r.rows_fetched)}</td><td class="num">${fmt(r.calls)}</td></tr>`)
        .join('')}</tbody></table>
      <table class="mini-table"><thead><tr><th>รายงาน</th><th class="num">แถว</th><th class="num">ครั้ง</th></tr></thead><tbody>${u.by_pull
        .slice(0, 12)
        .map((r) => `<tr><td>${esc(r.pull_key)}</td><td class="num">${fmt(r.rows_fetched)}</td><td class="num">${fmt(r.calls)}</td></tr>`)
        .join('')}</tbody></table>
    </div>`;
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
  const modeLine = !cfg.online_payments
    ? 'Omise: <strong>ปิดอยู่</strong>'
    : cfg.omise_mode
    ? `Omise: โหมด <strong>${cfg.omise_mode === 'test' ? 'ทดสอบ' : 'ใช้งานจริง'}</strong>`
    : '<span class="error-msg" style="display:inline-block">ยังไม่ได้ตั้งค่า OMISE_SECRET_KEY — สร้าง QR ไม่ได้ (ยังบันทึกโอนเงินเองได้)</span>';
  container.innerHTML = `
    <p class="helper-text" style="margin-top:0;">${modeLine} · Webhook ${cfg.webhook_secret_set ? 'ตั้งค่าแล้ว' : 'ยังไม่ได้ตั้งค่า (ระบบยังตรวจสถานะเองทุก 10 นาที)'} · ระงับอัตโนมัติเมื่อหมดอายุ: ${cfg.enforce_expiry ? `เปิด (ผ่อนผัน ${cfg.grace_days} วัน)` : 'ปิดอยู่'}</p>
    <form class="inline-form sub-form">
      <label>ใช้งานได้ถึง <input type="date" name="subscription_ends_at" value="${esc(info.subscription_ends_at || '')}"></label>
      <button type="submit" class="btn small">บันทึกวันหมดอายุ</button>
      <span class="muted">${info.subscription_ends_at ? '' : 'ว่าง = ไม่มีวันหมดอายุ (ลูกค้านำร่อง)'}</span>
    </form>
    <div class="sub-msg"></div>
    ${cfg.online_payments ? '' : '<p class="muted" style="margin-top:16px">การชำระเงินออนไลน์ผ่าน Omise ยังไม่เปิดใช้ในระบบนี้ — กำหนดวันหมดอายุด้านบนได้ตามปกติ</p>'}
    <div class="online-pay"${cfg.online_payments ? '' : ' hidden'}>
    <h3 style="margin:20px 0 8px;font-size:15px;">ออกรายการชำระเงินใหม่</h3>
    <form class="inline-form pay-form">
      <input name="description" placeholder="รายละเอียด เช่น KSS Dashboard สมาชิกรายปี" required style="flex:2;min-width:220px">
      <input name="amount_baht" type="number" step="0.01" min="20" placeholder="จำนวนเงิน (บาท)" required>
      <input name="period_months" type="number" min="1" max="60" value="12" title="ต่ออายุกี่เดือน" style="width:90px">
      <button type="submit" class="btn small primary">สร้างลิงก์ชำระเงิน</button>
    </form>
    <div class="pay-msg"></div>
    ${
      info.payments.length
        ? `<table class="mini-table" style="margin-top:12px"><thead><tr><th>รายการ</th><th class="num">บาท</th><th>สถานะ</th><th>ต่ออายุถึง</th><th></th></tr></thead><tbody>${info.payments
            .map(
              (p) => `<tr data-id="${p.id}">
                <td>${esc(p.description)}<br><span class="muted">${esc(fmtDateTime(p.created_at))}${p.paid_via ? ` · ${p.paid_via === 'omise' ? 'PromptPay' : 'โอนเอง: ' + esc(p.manual_note || '')}` : ''}</span></td>
                <td class="num">${bahtFmt(p.amount_satang)}</td>
                <td>${esc(PAY_STATUS[p.status])}</td>
                <td>${esc(p.extended_to || '–')}</td>
                <td>${
                  p.status === 'pending'
                    ? `<button type="button" class="btn small ghost copy-link" data-url="${esc(p.pay_url)}">คัดลอกลิงก์</button>
                       ${p.has_charge ? '<button type="button" class="btn small ghost check">ตรวจสถานะ</button>' : ''}
                       <button type="button" class="btn small ghost mark-paid">โอนแล้ว</button>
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
      const { payment } = await api(`/api/admin/billing/companies/${companyId}/payments`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      await renderBillingPanel(container, companyId);
      msg('.pay-msg', `<div class="ok-msg">สร้างแล้ว — ส่งลิงก์นี้ให้ลูกค้า: <code>${esc(payment.pay_url)}</code></div>`);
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
  act('.copy-link', async (b) => {
    try { await navigator.clipboard.writeText(b.dataset.url); b.textContent = 'คัดลอกแล้ว'; } catch (e) { msg('.pay-msg', `<code>${esc(b.dataset.url)}</code>`); }
  });
  act('.check', async (b, id) => { await api(`/api/admin/billing/payments/${id}/check`, { method: 'POST' }); renderBillingPanel(container, companyId); });
  act('.cancel', async (b, id) => {
    if (!confirm('ยกเลิกรายการนี้? ลิงก์ที่ส่งให้ลูกค้าจะใช้ไม่ได้อีก')) return;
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

// ---------- dashboard composer ----------
async function renderComposer(container, companyId) {
  const { dashboards } = await api(`/api/admin/companies/${companyId}/dashboards`);
  container.innerHTML = `
    <div class="composer-list"></div>
    <form class="inline-form new-dash-form">
      <input name="display_name" required placeholder="ชื่อ dashboard ใหม่ เช่น ภาพรวมผู้บริหาร" aria-label="ชื่อ dashboard ใหม่">
      <input name="description" placeholder="คำอธิบาย (ไม่บังคับ)" aria-label="คำอธิบาย dashboard">
      <button type="submit" class="btn small primary">+ สร้าง dashboard</button>
    </form>`;
  const list = container.querySelector('.composer-list');
  if (!dashboards.length) list.innerHTML = '<p class="muted">ยังไม่มี dashboard</p>';

  dashboards.forEach((d, idx) => {
    const block = document.createElement('div');
    block.className = 'composer-dash';
    block.innerHTML = `
      <div class="composer-dash-head">
        <div class="order-btns">
          <button type="button" class="icon-mini move-dash" data-dir="-1" ${idx === 0 ? 'disabled' : ''} aria-label="เลื่อนขึ้น">▲</button>
          <button type="button" class="icon-mini move-dash" data-dir="1" ${idx === dashboards.length - 1 ? 'disabled' : ''} aria-label="เลื่อนลง">▼</button>
        </div>
        <form class="dash-meta-form">
          <input name="display_name" value="${esc(d.display_name)}" required aria-label="ชื่อ dashboard">
          <input name="description" value="${esc(d.description || '')}" placeholder="คำอธิบาย" aria-label="คำอธิบาย">
          <button type="submit" class="btn small ghost">บันทึกชื่อ</button>
        </form>
        <div class="composer-dash-actions">
          <span class="muted nowrap">${Number(d.widget_count) || 0} widget</span>
          <button type="button" class="btn small primary pick-widgets">เลือก Widget →</button>
          <button type="button" class="btn small ghost preview-dash">ดูตัวอย่าง</button>
          <button type="button" class="btn small danger delete-dash">ลบ</button>
        </div>
      </div>`;
    list.appendChild(block);

    block.querySelector('.dash-meta-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api(`/api/admin/dashboards/${d.id}`, { method: 'PATCH', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      renderComposer(container, companyId);
    });
    block.querySelectorAll('.move-dash').forEach((b) =>
      b.addEventListener('click', async () => {
        const ids = dashboards.map((x) => x.id);
        const j = idx + Number(b.dataset.dir);
        [ids[idx], ids[j]] = [ids[j], ids[idx]];
        await api(`/api/admin/companies/${companyId}/dashboard-order`, { method: 'PUT', body: JSON.stringify({ dashboard_ids: ids }) });
        renderComposer(container, companyId);
      })
    );
    block.querySelector('.preview-dash').addEventListener('click', () => viewCompanyDashboards(companyId, d.id));
    block.querySelector('.delete-dash').addEventListener('click', async () => {
      if (!confirm(`ลบ dashboard "${d.display_name}" และ widget ทั้งหมดในนั้น?`)) return;
      await api(`/api/admin/dashboards/${d.id}`, { method: 'DELETE' });
      await renderAdminCompanyList();
      renderComposer(container, companyId);
    });
    block.querySelector('.pick-widgets').addEventListener('click', () => {
      adminState.selected = { type: 'picker', id: companyId, dashboardId: d.id };
      renderAdminMain();
    });
  });

  container.querySelector('.new-dash-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api(`/api/admin/companies/${companyId}/dashboards`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
    await renderAdminCompanyList();
    renderComposer(container, companyId);
  });
}

// ---------- company admin: manage their own dashboards ----------
async function renderMyDashboards(main, companyId) {
  const sub = state.user.subscription;
  const tabs = SETTINGS_TABS.filter(([k]) => k !== 'plan' || (sub && sub.self_serve));
  let tab = adminState.selected.tab || settingsTabFor(adminState.focus) || 'dashboards';
  if (!tabs.some(([k]) => k === tab)) tab = 'dashboards';
  adminState.selected.tab = tab;
  state.navCurrent = { kind: 'settings', tab };
  renderSideNav();
  const focus = adminState.focus;
  adminState.focus = null;
  main.innerHTML = `
    <div class="admin-head"><div><h1 class="admin-h1">ตั้งค่า</h1></div></div>
    <div class="settings-tabs" role="tablist" aria-label="หมวดตั้งค่า">
      ${tabs.map(([k, label]) => `<button type="button" role="tab" class="settings-tab${k === tab ? ' on' : ''}" data-tab="${k}" aria-selected="${k === tab}">${esc(label)}</button>`).join('')}
    </div>
    <div class="settings-body"></div>`;
  main.querySelectorAll('.settings-tab').forEach((b) => b.addEventListener('click', () => openCompanySettings(b.dataset.tab)));
  const body = main.querySelector('.settings-body');

  if (tab === 'status') {
    renderStatusTab(body, companyId);
  } else if (tab === 'dashboards') {
    body.innerHTML = `
      <p class="muted settings-lead">สร้าง dashboard จัดลำดับ และเลือก widget ของแต่ละอัน ผู้ใช้ที่ดูอย่างเดียวเห็นเฉพาะ dashboard ที่คุณให้สิทธิ์ในแท็บ ผู้ใช้ · หา widget ใหม่ได้ที่ <button type="button" class="link-btn open-lib">คลัง Widget</button></p>
      <section class="admin-card"><div class="composer"></div></section>
      <section class="admin-card">
        <h2>ข้อมูลบริษัท</h2>
        <form class="inline-form company-name-form">
          <label class="field" style="flex:2;min-width:220px;margin:0"><span>ชื่อบริษัท</span><input name="name" required minlength="2" maxlength="120" value="${esc(state.user.company_name || '')}"></label>
          <button type="submit" class="btn small primary">บันทึกชื่อ</button>
        </form>
        <p class="helper-text">รหัสบริษัท <strong class="company-code big">${esc(state.user.company_code || '')}</strong> — รหัสนี้ไม่เปลี่ยนแม้เปลี่ยนชื่อบริษัท ใช้อ้างอิงเมื่อติดต่อทีม KSS</p>
        <div class="name-msg"></div>
      </section>`;
    body.querySelector('.open-lib').addEventListener('click', () => openLibrary());
    renderComposer(body.querySelector('.composer'), companyId);
    const nameForm = body.querySelector('.company-name-form');
    nameForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = body.querySelector('.name-msg');
      try {
        const { company } = await api(`/api/admin/companies/${companyId}/name`, { method: 'PATCH', body: JSON.stringify({ name: nameForm.name.value }) });
        state.user.company_name = company.name;
        renderSideNav();
        out.innerHTML = '<div class="ok-msg">บันทึกชื่อบริษัทแล้ว</div>';
      } catch (err) {
        out.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    });
  } else if (tab === 'data') {
    body.innerHTML = `
      <p class="muted settings-lead">ทุกแหล่งข้อมูลที่ Dashboard ใช้ อยู่ในหน้านี้</p>
      <section class="admin-card" id="fmh-key"><h2>FMH API</h2><p class="helper-text" style="margin-top:0">API Key จะถูกเข้ารหัสก่อนเก็บ และไม่แสดงค่าจริงอีกหลังบันทึก</p><div class="fmh-key-slot"></div></section>
      <section class="admin-card" id="pos-sales"><h2>ยอดขาย POS (Foodstory และ POS ที่ไม่มี API)</h2><div class="pos-panel"></div><div class="ck-branch-panel"></div></section>
      <section class="admin-card" id="marketing"><h2>งบการตลาด เทียบยอดใช้จริง</h2><div class="marketing-panel"></div></section>
      <section class="admin-card" id="fmh-files"><h2>ข้อมูลย้อนหลังจากไฟล์ FMH (เกิน 90 วัน)</h2><div class="fmh-files-panel"></div></section>`;
    renderFmhKeyPanel(body.querySelector('.fmh-key-slot'), companyId, () => {});
    renderPosPanel(body.querySelector('.pos-panel'), companyId);
    renderCkBranchPanel(body.querySelector('.ck-branch-panel'), companyId);
    renderFmhFilesPanel(body.querySelector('.fmh-files-panel'), companyId);
    renderMarketingPanel(body.querySelector('.marketing-panel'), companyId);
    const target = focus && body.querySelector({ pos: '#pos-sales', marketing: '#marketing', 'fmh-files': '#fmh-files' }[focus]);
    if (target) target.scrollIntoView({ block: 'start' });
  } else if (tab === 'alerts') {
    body.innerHTML = `
      <p class="muted settings-lead">ตัวเตือนตรวจข้อมูลทุกเช้า และส่งสรุปเข้ากลุ่ม LINE ผู้บริหาร · เพิ่ม widget ตัวเตือนได้จาก <button type="button" class="link-btn open-lib">คลัง Widget</button></p>
      <section class="admin-card" id="line-bot"><h2>LINE แจ้งเตือนผู้บริหาร</h2><div class="line-panel"></div></section>`;
    body.querySelector('.open-lib').addEventListener('click', () => { lib.role = 'all'; lib.cat = 'Alerts'; openLibrary(); });
    renderLinePanel(body.querySelector('.line-panel'), companyId);
  } else if (tab === 'users') {
    body.innerHTML = `<section class="admin-card"><div class="user-manager-slot"></div></section>`;
    renderUserManager(body.querySelector('.user-manager-slot'), { companyId });
  } else if (tab === 'plan') {
    body.innerHTML = '<section class="admin-card" id="plan"><div class="plan-panel"></div></section>';
    renderPlanPanel(body.querySelector('.plan-panel'), adminState.planFlash || '');
    adminState.planFlash = '';
  }
}

// ---------- History older than the API window, from FMH export files ----------
// FMH's API serves ~90 days. For six months or a year the customer exports the
// older months from FMH's report screen (one month per file is fine) and
// uploads them here. The browser reads the file (fmh-file.js) into rows shaped
// like the API's and sends them in chunks; the server merges them into the
// report before the API window. A document uploaded again replaces itself.
const FMH_FILE_CHUNK = 2000;
async function renderFmhFilesPanel(container, companyId, flash = '') {
  if (!container.innerHTML) container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let o;
  try {
    o = await api(`/api/fmh-files/companies/${companyId}`);
  } catch (err) {
    container.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  const months = Math.round(o.history_days / 30.4);
  const nameOf = (src) => (o.sources.find((x) => x.source === src) || {}).name || src;
  container.innerHTML = `
    <p class="helper-text" style="margin-top:0;">FMH API ดึงข้อมูลย้อนหลังได้ราว 90 วัน ถ้าต้องการดู 6 เดือนหรือทั้งปี ให้เปิดรายงานใน FMH เลือกช่วงวันที่ (ทีละเดือนก็ได้) กด Export แล้วอัปโหลดไฟล์ที่นี่ ไฟล์ถูกอ่านในเครื่องของคุณก่อนส่ง เก็บย้อนหลังได้ไม่เกิน ${months} เดือน และไม่ใช้โควตา FMH</p>
    <ul class="helper-text fmh-file-rules">
      <li>อัปโหลดเดือนเดิมซ้ำได้ — เอกสารเลขเดิม (SO / PO) จะแทนที่ของเดิม ไม่นับซ้ำ</li>
      <li>ช่วงที่ API มีข้อมูลอยู่แล้ว ระบบใช้ข้อมูลจาก API เสมอ ไฟล์ใช้เติมเฉพาะช่วงก่อนหน้า</li>
      <li>ตอน Export ให้เลือกเฉพาะออเดอร์ที่อนุมัติแล้ว (ไม่เอาที่ยกเลิก ถูกปฏิเสธ หรือรออนุมัติ) เพื่อให้ตัวเลขตรงกับข้อมูลจาก API</li>
    </ul>
    <table class="mini-table fmh-cover"><thead><tr><th>รายงาน</th><th>จาก API</th><th>จากไฟล์</th><th>ดาวน์โหลดจาก FMH ที่</th></tr></thead><tbody>${o.sources
      .map(
        (x) => `<tr><td>${esc(x.name)}</td>
          <td>${x.has_api && x.api_from ? `ตั้งแต่ ${esc(thDate(x.api_from))}` : '<span class="muted">–</span>'}</td>
          <td>${x.file_from ? `${esc(thDate(x.file_from))} – ${esc(thDate(x.file_to))}` : '<span class="muted">ยังไม่มี</span>'}</td>
          <td class="muted">${esc(x.fmh_menu)}</td></tr>`
      )
      .join('')}</tbody></table>
    ${o.archive && o.archive.length ? `
    <h3 class="sub-h">ประวัติที่ระบบเก็บไว้ให้อัตโนมัติ</h3>
    <p class="helper-text">ทุกครั้งที่ดึงข้อมูลจาก FMH ระบบเก็บข้อมูลแต่ละวันไว้ในคลังของบริษัทนี้ เมื่อวันไหนเลยช่วง 90 วันที่ FMH ส่งให้ได้ ข้อมูลของวันนั้นยังอยู่ (เก็บ 2 ปี) จึงดูย้อนหลังได้ยาวขึ้นเรื่อย ๆ โดยไม่ต้องอัปโหลดไฟล์ และไม่ใช้โควตา FMH เพิ่ม · รายงานที่เป็นยอดรวมทั้งช่วง (เช่น COGS ตามเมนู, สต็อกคงเหลือ) เก็บแบบนี้ไม่ได้</p>
    <table class="mini-table fmh-archive"><thead><tr><th>รายงาน</th><th>มีข้อมูลตั้งแต่</th><th>จำนวนวัน</th><th>ขนาด</th></tr></thead><tbody>
      ${o.archive.map((a) => `<tr><td>${esc(a.name)}</td><td>${esc(thDate(a.first_day))}</td><td>${a.days.toLocaleString('th-TH')}</td><td class="muted">${a.bytes > 1048576 ? (a.bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(a.bytes / 1024)) + ' KB'}</td></tr>`).join('')}
    </tbody></table>` : ''}
    <form class="inline-form fmh-file-form">
      <label class="pos-source">รายงาน
        <select name="source" aria-label="รายงาน">
          <option value="">ตรวจจากไฟล์อัตโนมัติ</option>
          ${o.sources.map((x) => `<option value="${esc(x.source)}">${esc(x.name)}</option>`).join('')}
        </select>
      </label>
      <input type="file" name="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" required aria-label="ไฟล์รายงานจาก FMH">
      <button type="submit" class="btn small primary">อ่านไฟล์</button>
    </form>
    <div class="fmh-file-msg">${flash}</div>
    <div class="fmh-file-step"></div>
    ${
      o.uploads.length
        ? `<h3 class="pos-h3">ไฟล์ที่อัปโหลด</h3>
           <div class="table-scroll"><table class="mini-table"><thead><tr><th>ไฟล์</th><th>รายงาน</th><th>ช่วงวันที่</th><th class="num">รายการ</th><th class="num">ยอดรวม</th><th>อัปโหลดเมื่อ</th><th></th></tr></thead><tbody>${o.uploads
             .map(
               (u) => `<tr data-id="${u.id}"><td>${esc(u.filename)}</td><td>${esc(nameOf(u.source))}</td>
                 <td>${esc(thDate(u.date_from))} – ${esc(thDate(u.date_to))}</td>
                 <td class="num">${Number(u.row_count).toLocaleString('th-TH')}<br><span class="muted">${Number(u.doc_count).toLocaleString('th-TH')} เอกสาร</span></td>
                 <td class="num">${baht(u.total)}</td>
                 <td>${esc(fmtDateTime(u.created_at))}${u.uploaded_by_email ? `<br><span class="muted">${esc(u.uploaded_by_email)}</span>` : ''}</td>
                 <td><button type="button" class="btn small danger fmh-file-del">ลบ</button></td></tr>`
             )
             .join('')}</tbody></table></div>`
        : '<p class="muted">ยังไม่มีไฟล์ย้อนหลัง</p>'
    }`;

  const msg = (html) => (container.querySelector('.fmh-file-msg').innerHTML = html);
  const step = container.querySelector('.fmh-file-step');
  const form = container.querySelector('.fmh-file-form');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = form.file.files[0];
    if (!file) return;
    msg('<p class="muted">กำลังอ่านไฟล์...</p>');
    step.innerHTML = '';
    let r;
    try {
      r = await FmhFile.read(await file.arrayBuffer(), file.name, { source: form.source.value || null });
    } catch (err) {
      msg(`<div class="error-msg">${esc(err.message)}</div>`);
      return;
    }
    if (r.error) {
      msg(`<div class="error-msg">${esc(r.error)}</div>`);
      return;
    }
    msg('');
    const info = o.sources.find((x) => x.source === r.profile) || {};
    const st = r.stats;
    const overlap = info.has_api && info.api_from && st.to >= info.api_from;
    const tooOld = st.from < isoDaysAgo(o.history_days);
    step.innerHTML = `
      <div class="pos-confirm">
        <h3 class="pos-h3">${esc(r.name)} · ${esc(file.name)}</h3>
        <div class="pos-summary">
          <div><span class="muted">ช่วงวันที่สั่ง</span><strong>${esc(thDate(st.from))} – ${esc(thDate(st.to))}</strong></div>
          <div><span class="muted">รายการ</span><strong>${st.rows.toLocaleString('th-TH')}</strong><span class="muted">${st.docs.toLocaleString('th-TH')} เอกสาร</span></div>
          <div><span class="muted">ยอดรวม</span><strong>${baht(st.total)}</strong></div>
        </div>
        ${overlap ? `<div class="warn-msg">ตั้งแต่ ${esc(thDate(info.api_from))} มีข้อมูลจาก API อยู่แล้ว — ช่วงนั้นระบบใช้ข้อมูลจาก API ส่วนไฟล์ใช้เติมช่วงก่อนหน้า</div>` : ''}
        ${tooOld ? `<div class="warn-msg">รายการที่เก่ากว่า ${esc(thDate(isoDaysAgo(o.history_days)))} จะไม่ถูกเก็บ</div>` : ''}
        ${!st.has_status ? '<p class="helper-text">ไฟล์นี้ไม่มีคอลัมน์สถานะ ระบบจึงนับทุกรายการในไฟล์ — ถ้า export รวมออเดอร์ที่ยกเลิกมาด้วย ให้ export ใหม่โดยกรองเฉพาะที่อนุมัติแล้ว</p>' : ''}
        ${st.skipped ? `<p class="helper-text">ข้าม ${st.skipped} บรรทัดที่ไม่มีเลขเอกสารหรือวันที่ (เช่น บรรทัดรวมท้ายไฟล์)</p>` : ''}
        <div class="inline-form"><button type="button" class="btn small primary fmh-file-save">บันทึกไฟล์นี้</button><button type="button" class="btn small ghost fmh-file-cancel">ยกเลิก</button><span class="fmh-file-progress muted"></span></div>
      </div>`;
    step.querySelector('.fmh-file-cancel').addEventListener('click', () => { step.innerHTML = ''; form.reset(); });
    step.querySelector('.fmh-file-save').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      const prog = step.querySelector('.fmh-file-progress');
      try {
        const { upload_id } = await api(`/api/fmh-files/companies/${companyId}/uploads`, { method: 'POST', body: JSON.stringify({ source: r.profile, filename: file.name }) });
        for (let i = 0; i < r.rows.length; i += FMH_FILE_CHUNK) {
          prog.textContent = `กำลังส่ง ${Math.min(i + FMH_FILE_CHUNK, r.rows.length).toLocaleString('th-TH')} / ${r.rows.length.toLocaleString('th-TH')} รายการ`;
          await api(`/api/fmh-files/companies/${companyId}/uploads/${upload_id}/rows`, { method: 'POST', body: JSON.stringify({ rows: r.rows.slice(i, i + FMH_FILE_CHUNK) }) });
        }
        prog.textContent = 'กำลังรวมเข้ากับข้อมูลเดิม...';
        const res = await api(`/api/fmh-files/companies/${companyId}/uploads/${upload_id}/commit`, { method: 'POST' });
        const replaced = res.replaced_lines ? ` · แทนที่ ${res.replaced_lines.toLocaleString('th-TH')} รายการของเอกสารเดิม` : '';
        container.innerHTML = '';
        renderFmhFilesPanel(container, companyId, `<div class="ok-msg">บันทึกแล้ว ${res.rows.toLocaleString('th-TH')} รายการ (${esc(thDate(res.date_from))} – ${esc(thDate(res.date_to))})${replaced} — เปิด dashboard แล้วเลือกช่วง 6 เดือนหรือ 1 ปีได้เลย</div>`);
      } catch (err) {
        btn.disabled = false;
        prog.textContent = '';
        msg(`<div class="error-msg">${esc(err.message)}</div>`);
      }
    });
  });

  container.querySelectorAll('.fmh-file-del').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('ลบไฟล์นี้? ข้อมูลย้อนหลังของช่วงในไฟล์นี้จะหายจาก dashboard (ข้อมูลจาก API ไม่หาย)')) return;
      try {
        await api(`/api/fmh-files/companies/${companyId}/uploads/${b.closest('tr').dataset.id}`, { method: 'DELETE' });
        renderFmhFilesPanel(container, companyId);
      } catch (err) {
        msg(`<div class="error-msg">${esc(err.message)}</div>`);
      }
    })
  );
}
// ---------- LINE bot: alerts to the executive groups ----------
// KSS owns every bot. A company ties as many LINE groups as it wants to a bot (one-use code typed in
// the group) and sets what each group receives. KSS alone wires bots and sees how they are set up.
// Secrets are write-only: once saved only "ends in ...." comes back.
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
function lineQuotaHtml(v) {
  const rows = (v.quota && v.quota.bots) || [];
  const worst = rows.filter((b) => b.level !== 'ok');
  const banners = worst.map((b) => {
    const who = b.kind === 'central' ? 'โควตาข้อความ LINE ของบริษัทนี้' : `โควตาของบอท "${b.bot_name}"`;
    if (b.level === 'full') return `<div class="error-msg" role="alert"><b>${esc(who)}เดือนนี้เต็มแล้ว</b> (${nTh(b.used)} / ${nTh(b.limit)}) ระบบหยุดส่งทุกอย่างจนถึงต้นเดือนหน้า รวมถึงเรื่องวิกฤต ${v.is_kss ? 'เพิ่มโควตาของบริษัทหรืออัปเกรดแพ็กเกจ LINE OA เพื่อส่งต่อได้ทันที' : 'ติดต่อทีม KSS เพื่อเพิ่มโควตา'}</div>`;
    return `<div class="warn-msg" role="status"><b>${esc(who)}${LINE_LEVEL_TEXT[b.level]}</b> (${nTh(b.used)} / ${nTh(b.limit)} · ${b.pct}%) ${v.is_kss ? 'เพิ่มโควตาก่อนเต็ม' : 'ติดต่อทีม KSS เพื่อเพิ่มโควตาก่อนที่การแจ้งเตือนจะหยุดส่ง'}</div>`;
  }).join('');
  const bars = rows.map((b) => {
    const label = b.kind === 'central'
      ? `${v.is_kss ? 'OA กลางของ KSS · โควตาบริษัทนี้' : 'โควตาข้อความเดือนนี้'}`
      : `บอท "${b.bot_name}"`;
    return `<div class="line-bar-row">
      <div class="line-bar-text">${esc(label)}: ใช้ ${nTh(b.used)} / ${nTh(b.limit)} (${b.pct}%)${b.kind === 'central' && v.is_kss ? ` · ทั้ง OA ${nTh(b.pool_used)} / ${nTh(b.pool_limit)}` : ''}${lineSourceNote(b)}</div>
      <div class="line-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, b.pct)}" aria-label="${esc(label)}"><span class="line-bar-fill lvl-${esc(b.level)}" style="width:${Math.min(100, b.pct)}%"></span></div>
    </div>`;
  }).join('');
  return `${banners}<div class="line-quota">${bars}<p class="helper-text">ส่งเข้ากลุ่ม 1 ครั้ง นับเท่าจำนวนคนในกลุ่ม (กลุ่ม 10 คน = 10 ข้อความ) · ข้อความที่ตอบเมื่อมีคนพิมพ์ "สถานะ" ไม่นับโควตา</p></div>`;
}

// The name people see in the LINE app (LINE's display name), and where to find the bot without a link.
const lineBotName = (b) => (b && (b.display_name || b.name)) || 'บอท';
const lineBotFind = (b) => (b && b.basic_id ? ` หรือค้นหา <b>${esc(b.basic_id)}</b> ในแอป LINE (เพิ่มเพื่อน → ค้นหา → ID)` : '');

// What ticking a LINE topic puts in a group: one line on what it shows, who it is for, and a
// "ดูตัวอย่าง" that draws a made-up card the way LINE shows it.
const LINE_SEV_COLOR = { วิกฤต: 'crit', สูง: 'high', กลาง: 'mid' };
function linePreviewRows(rows, rank) {
  // A branch with only due-date POs is grey and has no severity, as on the real card.
  return rows.map((r, k) => `<div class="lp-row"><span class="lp-bar sev-${rank && !r.count ? 'none' : LINE_SEV_COLOR[r.severity] || 'mid'}" aria-hidden="true"></span>
    <div class="lp-main"><div class="lp-top"><b>${rank ? `${k + 1}. ${esc(r.branch)}` : esc(r.head)}</b><b class="lp-amt sev-t-${rank && !r.count ? 'none' : LINE_SEV_COLOR[r.severity] || 'mid'}">${rank ? (r.count ? `${r.count} ใบ` : `(${r.weak} ใบ)`) : '฿' + nTh(r.baht)}</b></div>
    <div class="lp-meta">${rank ? [r.count ? `ค้างนานสุด ${r.oldest} วัน` : 'ไม่มีใบที่มีหลักฐานชัด', r.weak ? `อิงวันนัดส่งอีก ${r.weak} ใบ` : '', `฿${nTh(r.baht)}`].filter(Boolean).join(' · ') : esc(r.meta)}${rank && !r.count ? '' : ` <span class="lp-sev">· ${esc(r.severity)}</span>`}</div></div></div>`).join('');
}
function linePreviewCard(name, rows, rank, caption, unit = 'เรื่อง') {
  const total = rank ? rows.reduce((t, r) => t + r.count + (r.weak || 0), 0) : rows.length;
  // Same header as the real card: count, value, and the oldest when it counts days.
  const value = rows.reduce((t, r) => t + (Number(r.baht) || 0), 0);
  const oldest = rank ? Math.max(0, ...rows.map((r) => r.oldest || 0)) : Math.max(0, ...rows.map((r) => Number((String(r.meta || '').match(/ค้าง (\d+) วัน/) || [])[1]) || 0));
  // The card is the LINE message itself, which goes out in Thai: never half-translated (data-no-i18n).
  return `<figure class="lp-card"><figcaption class="lp-cap">${esc(caption)}</figcaption>
    <div class="lp-head" data-no-i18n lang="th"><b>${esc(name)}</b><span class="lp-chip">${total} ${rank ? 'ใบ' : unit}</span>${value || oldest ? `<span class="lp-old">${[value ? `฿${nTh(value)}` : '', oldest ? `เก่าสุด ${oldest} วัน` : ''].filter(Boolean).join(' · ')}</span>` : ''}</div>
    <div class="lp-body" data-no-i18n lang="th">${linePreviewRows(rows, rank)}</div></figure>`;
}
// compact: inside a group only the preview (what it shows is explained once, in the company settings).
function lineTopicAbout(w, idSuffix, { compact = false } = {}) {
  const a = w.about;
  if (!a) return '';
  const id = `lp-${w.key}-${idSuffix}`;
  const unit = ['grn', 'late', 'po', 'so'].includes(w.key) ? 'ใบ' : 'เรื่อง';
  const cards = a.sample_rank
    ? linePreviewCard(w.name, a.sample_rank, true, 'กลุ่มที่มีหลายสาขา (เช่น ผู้บริหาร) เห็นแบบนี้') + linePreviewCard(w.name, a.sample, false, 'กลุ่มที่จำกัดสาขาเห็นเฉพาะใบของสาขาตัวเอง', unit)
    : linePreviewCard(w.name, a.sample, false, 'ตัวอย่างการ์ดในกลุ่ม LINE', unit);
  return `<div class="lt-about${compact ? ' compact' : ''}">${compact ? '' : `<p class="lt-sees">${esc(a.sees)}</p><p class="lt-who">เหมาะกับ: ${esc(a.who)}</p>`}
    <button type="button" class="lt-preview-btn" aria-expanded="false" aria-controls="${id}" aria-label="ดูตัวอย่าง: ${esc(w.name)}" data-name="${esc(w.name)}">ดูตัวอย่าง</button>
    <div class="lt-preview" id="${id}" hidden>${cards}<p class="helper-text">ข้อมูลในตัวอย่างเป็นข้อมูลสมมติ ตัวเลขจริงมาจากข้อมูล FMH ของบริษัทนี้</p></div></div>`;
}
function wirePreviews(root) {
  root.querySelectorAll('.lt-preview-btn').forEach((b) => b.addEventListener('click', () => {
    const box = root.querySelector(`#${b.getAttribute('aria-controls')}`);
    box.hidden = !box.hidden;
    b.setAttribute('aria-expanded', String(!box.hidden));
    b.textContent = box.hidden ? 'ดูตัวอย่าง' : 'ซ่อนตัวอย่าง';
    b.setAttribute('aria-label', `${b.textContent}: ${b.dataset.name}`);
  }));
}

function lineGroupHtml(g, v) {
  const opts = [...new Set([...(v.branch_options || []), ...(g.branches || [])])];
  const scopeSome = !!(g.branches && g.branches.length);
  const watchAll = !g.watchers;
  const ready = g.bot_active;
  const members = g.members ? `${g.members} คน` : 'ยังไม่ทราบจำนวนคน (คิดโควตาโดยประมาณ)';
  return `<section class="line-group" data-gid="${g.id}">
    <div class="line-group-head">
      <input type="text" class="lg-label" maxlength="80" value="${esc(g.label)}" aria-label="ชื่อกลุ่ม" placeholder="ชื่อกลุ่ม">
      <span class="dot ${g.enabled && ready ? 'dot-good' : 'dot-off'}" aria-hidden="true"></span>
    </div>
    <p class="helper-text">บอท ${esc(g.bot_name)}${ready ? '' : ' (ถูกปิดอยู่)'} · ${esc(members)} · ใช้เดือนนี้ ${nTh(g.used)} ข้อความ${g.last_sent_at ? ` · ส่งล่าสุด ${esc(fmtDateTime(g.last_sent_at))}` : ' · ยังไม่เคยส่ง'}${g.last_event_note ? `<br>ล่าสุด: ${esc(g.last_event_note)}` : ''}</p>
    <label class="check-row"><input type="checkbox" class="lg-enabled" ${g.enabled ? 'checked' : ''}> ส่งแจ้งเตือนเข้ากลุ่มนี้</label>
    <fieldset class="line-watchers">
      <legend>กลุ่มนี้รับเรื่อง</legend>
      <div class="lg-watchers">${(v.watchers || []).map((w) => `<div class="lt-item"><label class="check-row"><input type="checkbox" class="lg-w" value="${esc(w.key)}" ${watchAll || g.watchers.includes(w.key) ? 'checked' : ''}> <span>${esc(w.name)}${w.line ? '' : ' <span class="muted">(ปิดทั้งบริษัทอยู่ — เปิดได้ที่ "ตั้งค่าทั้งบริษัท")</span>'}</span></label>${lineTopicAbout(w, 'g' + g.id, { compact: true })}</div>`).join('')}</div>
      <label class="w-num">รับตั้งแต่ระดับ
        <select class="lg-sev" aria-label="ระดับความรุนแรงขั้นต่ำ">${LINE_SEVS.map((s) => `<option value="${s}"${g.min_severity === s ? ' selected' : ''}>${s === 'กลาง' ? 'ทุกระดับ (กลางขึ้นไป)' : s === 'สูง' ? 'สูงขึ้นไป' : 'วิกฤตเท่านั้น'}</option>`).join('')}</select>
      </label>
      <div class="lg-scope">
        <label class="check-row"><input type="radio" class="lg-scope-r" name="scope-${g.id}" value="all" ${scopeSome ? '' : 'checked'}> ทุกสาขา (รวมเรื่องที่ไม่ระบุสาขา เช่น ใบสั่งขายครัวกลาง)</label>
        <label class="check-row"><input type="radio" class="lg-scope-r" name="scope-${g.id}" value="some" ${scopeSome ? 'checked' : ''}> เฉพาะสาขาที่เลือก</label>
        <div class="lg-branches" ${scopeSome ? '' : 'hidden'}>
          ${opts.length ? opts.map((b) => `<label class="check-row"><input type="checkbox" class="lg-b" value="${esc(b)}" ${g.branches && g.branches.includes(b) ? 'checked' : ''}> ${esc(b)}</label>`).join('') : '<p class="helper-text">ยังไม่พบรายชื่อสาขาจากข้อมูล — ตรวจว่าเชื่อมข้อมูล FMH แล้ว</p>'}
        </div>
      </div>
    </fieldset>
    <label class="check-row lg-numbers-row"><input type="checkbox" class="lg-numbers" ${g.numbers ? 'checked' : ''} ${scopeSome ? 'disabled' : ''}> ส่งตัวเลขรายวัน (เมื่อวาน) <span class="muted">— เป็นตัวเลขรวมทุกสาขา จึงไม่ส่งให้กลุ่มที่จำกัดสาขา</span></label>
    <div class="btn-row">
      <button type="button" class="btn small primary lg-save">บันทึกกลุ่มนี้</button>
      <button type="button" class="btn small ghost lg-send" ${ready ? '' : 'disabled'} title="บันทึกที่เลือกไว้ แล้วส่งสรุปเข้ากลุ่มนี้ทันที (นับโควตาตามจำนวนคนในกลุ่ม)">บันทึกแล้วส่งสรุปตอนนี้</button>
      <button type="button" class="btn small ghost lg-test" ${ready ? '' : 'disabled'}>ส่งข้อความทดสอบ</button>
      <button type="button" class="btn small danger lg-remove">ลบกลุ่มนี้</button>
    </div>
  </section>`;
}

function lineBotAdminHtml(v) {
  const rows = v.bots.map((b) => `<tr data-bid="${b.id}">
      <td>${esc(b.name)}<br><span class="muted">${b.kind === 'central' ? 'OA กลาง (ใช้ร่วมทุกบริษัท)' : 'บอทพิเศษของบริษัทนี้'}</span></td>
      <td>${b.ready ? '<span class="dot dot-good" aria-hidden="true"></span> พร้อมส่ง' : `<span class="dot dot-off" aria-hidden="true"></span> ${b.active ? 'ยังไม่ได้ตั้งค่า' : 'ปิดอยู่'}`}</td>
      <td class="num">${nTh(b.monthly_quota)}</td>
      <td><input type="text" readonly class="line-webhook" value="${esc(b.webhook_url)}" aria-label="Webhook URL ของ ${esc(b.name)}"></td>
      <td>${b.kind === 'special' ? `<button type="button" class="btn small ghost bot-edit">แก้ไข</button>` : ''}</td>
    </tr>
    ${b.kind === 'central' ? `<tr><td colspan="5" class="muted">${b.has_secret && b.has_token ? `ตั้งค่าแล้ว${b.key_source === 'env' ? ' (จาก Railway Variables)' : ''}` : '<b>ยังไม่ได้ตั้งค่า</b>'} · ใส่หรือเปลี่ยนคีย์ของ OA กลางได้ที่เมนู "LINE บอทและโควตา"${b.last_event_at ? ` · Webhook ล่าสุด ${esc(fmtDateTime(b.last_event_at))}: ${esc(b.last_event_note)}` : ''}</td></tr>` : `<tr class="bot-edit-row" hidden><td colspan="5">
      <div class="bot-edit-form" data-bid="${b.id}">
        <label class="field-label">ชื่อบอท</label><input type="text" class="be-name" value="${esc(b.name)}" maxlength="80">
        <label class="field-label">โควตาข้อความต่อเดือน (ตามแพ็กเกจ LINE OA ของบอทนี้)</label><input type="number" min="1" class="be-quota" value="${esc(b.monthly_quota)}">
        <label class="field-label">Channel secret ${b.has_secret ? `<span class="muted">(บันทึกแล้ว ${esc(b.secret_hint)})</span>` : ''}</label><input type="password" class="be-secret" autocomplete="off" placeholder="ใส่ใหม่เพื่อเปลี่ยน">
        <label class="field-label">Channel access token ${b.has_token ? `<span class="muted">(บันทึกแล้ว ${esc(b.token_hint)})</span>` : ''}</label><input type="password" class="be-token" autocomplete="off" placeholder="ใส่ใหม่เพื่อเปลี่ยน">
        <label class="field-label">ลิงก์เพิ่มเพื่อน</label><input type="url" class="be-friend" maxlength="255" value="${esc(b.add_friend_url || '')}" placeholder="https://line.me/R/ti/p/@xxxx">
        <label class="check-row"><input type="checkbox" class="be-active" ${b.active ? 'checked' : ''}> เปิดใช้บอทนี้</label>
        <div class="btn-row"><button type="button" class="btn small primary be-save">บันทึกบอท</button><button type="button" class="btn small danger be-remove">ลบบอท</button></div>
        ${b.last_event_at ? `<p class="helper-text">Webhook ล่าสุด ${esc(fmtDateTime(b.last_event_at))}: ${esc(b.last_event_note)}</p>` : ''}
      </div></td></tr>`}`).join('');
  return `<fieldset class="line-watchers line-bots">
    <legend>บอทของ KSS (เห็นเฉพาะทีม KSS)</legend>
    <div class="table-scroll"><table class="mini-table"><thead><tr><th>บอท</th><th>สถานะ</th><th class="num">โควตา/เดือน</th><th>Webhook URL (ใส่ใน LINE Developers)</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <details class="bot-add"><summary>+ เปิดบอทพิเศษให้บริษัทนี้ (ต้องการชื่อ/รูปบอทของตัวเอง)</summary>
      <p class="helper-text">KSS สร้าง OA และช่อง Messaging API ใน Provider ของ KSS แล้วนำ Channel secret / access token มาใส่ที่นี่ ต้นทุนแพ็กเกจ OA เป็นของ KSS จึงควรคิดค่าบริการรายเดือนขั้นต่ำกับบริษัท</p>
      <div class="bot-add-form">
        <label class="field-label">ชื่อบอท</label><input type="text" class="ba-name" maxlength="80" placeholder="เช่น บอทแจ้งเตือน ร้านเดโม">
        <label class="field-label">โควตาข้อความต่อเดือน (ตามแพ็กเกจ OA)</label><input type="number" min="1" class="ba-quota" value="300">
        <label class="field-label">Channel secret</label><input type="password" class="ba-secret" autocomplete="off">
        <label class="field-label">Channel access token (long-lived)</label><input type="password" class="ba-token" autocomplete="off">
        <label class="field-label">ลิงก์เพิ่มเพื่อน (ไม่บังคับ)</label><input type="url" class="ba-friend" maxlength="255" placeholder="https://line.me/R/ti/p/@xxxx">
        <div class="btn-row"><button type="button" class="btn small primary ba-save">เพิ่มบอท</button></div>
      </div>
    </details>
  </fieldset>`;
}

async function renderLinePanel(container, companyId, flash = '') {
  if (!container) return;
  let v;
  try {
    v = await api(`/api/line/companies/${companyId}`);
  } catch (err) {
    container.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  const isKss = !!v.is_kss;
  const usable = (v.bots || []).filter((b) => b.ready && b.active);
  const activeGroups = (v.groups || []).filter((g) => g.enabled).length;
  const state = !v.groups.length ? 'ยังไม่ได้ผูกกลุ่ม — กด "เพิ่มกลุ่ม" ด้านล่างแล้วพิมพ์รหัสในกลุ่ม LINE' : v.enabled ? `เปิดใช้งาน · ${activeGroups} กลุ่ม · ส่งสรุปทุกวัน 08:30 เมื่อมีเรื่องใหม่หรือแย่ลง` : `ผูกแล้ว ${v.groups.length} กลุ่ม · ปิดการส่งอัตโนมัติอยู่`;
  const addDisabledWhy = !usable.length ? (isKss ? 'ยังไม่มีบอทที่พร้อมใช้ — ตั้งค่า OA กลางใน Railway หรือเพิ่มบอทพิเศษด้านล่าง' : 'ยังไม่พร้อมผูกกลุ่ม — ติดต่อทีม KSS เพื่อเปิดใช้บอท') : v.groups.length + v.codes.length >= v.max_groups ? `บริษัทหนึ่งผูกได้ไม่เกิน ${v.max_groups} กลุ่ม` : '';
  container.innerHTML = `
    <p class="helper-text" style="margin-top:0;">ส่งสรุป "สิ่งที่ควรดูวันนี้" จาก widget ตัวเตือนเข้ากลุ่ม LINE ของทีมคุณ ผ่านบอทของ KSS ผูกได้หลายกลุ่ม และกำหนดได้ว่าแต่ละกลุ่มรับเรื่องอะไร เช่น กลุ่มผู้บริหารรับทุกอย่าง กลุ่มสาขารับเฉพาะสาขาตัวเอง</p>
    ${v.sample ? '<div class="warn-msg" role="status">บริษัทนี้ยังใช้ข้อมูลตัวอย่าง จึงยังไม่ส่งสรุปเข้ากลุ่ม LINE (ไม่ให้ตัวเลขตัวอย่างหลุดเข้ากลุ่มจริง) จะเริ่มส่งเมื่อสลับเป็นข้อมูลจริง</div>' : ''}
    <p class="status-line"><span class="dot ${v.ready && activeGroups && v.enabled ? 'dot-good' : 'dot-off'}" aria-hidden="true"></span> ${esc(state)}${v.last_sent_at ? ` · ส่งล่าสุด ${esc(fmtDateTime(v.last_sent_at))}` : ''}</p>
    ${lineQuotaHtml(v)}
    <div class="line-msg" role="status">${flash}</div>

    <h3 class="pos-h3">กลุ่ม LINE ที่ผูกไว้ (${v.groups.length})</h3>
    ${v.groups.length ? v.groups.map((g) => lineGroupHtml(g, v)).join('') : '<p class="helper-text">ยังไม่มีกลุ่ม</p>'}

    <section class="line-add">
      <h3 class="pos-h3">เพิ่มกลุ่ม</h3>
      <div class="line-add-row">
        ${usable.length > 1 ? `<select class="line-add-bot" aria-label="เลือกบอท">${usable.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>` : ''}
        <input type="text" class="line-add-label" maxlength="80" placeholder="ชื่อกลุ่ม เช่น สาขาบางนา (ไม่บังคับ)" aria-label="ชื่อกลุ่มที่จะเพิ่ม">
        <button type="button" class="btn small primary line-add-btn" ${addDisabledWhy ? 'disabled' : ''}>+ เพิ่มกลุ่ม (ขอรหัส)</button>
      </div>
      ${addDisabledWhy ? `<p class="helper-text">${esc(addDisabledWhy)}</p>` : ''}
      ${v.codes.length ? '' : usable.map((b) => `<div class="line-friend">${b.add_friend_url
        ? `<span>ขั้นแรก: เพิ่มบอท <b>${esc(lineBotName(b))}</b> เป็นเพื่อนใน LINE ก่อน จึงจะเชิญเข้ากลุ่มได้${b.basic_id ? ` <span class="muted">(ID ${esc(b.basic_id)})</span>` : ''}</span><a class="btn small line-friend-btn" href="${esc(b.add_friend_url)}" target="_blank" rel="noopener noreferrer" aria-label="เพิ่มเพื่อนบอท ${esc(lineBotName(b))} ใน LINE (เปิดหน้าใหม่)">เพิ่มเพื่อนใน LINE ↗</a>`
        : `<span>ขั้นแรก: เพิ่มบอท <b>${esc(lineBotName(b))}</b> เป็นเพื่อนใน LINE${b.basic_id ? `: ค้นหา <b>${esc(b.basic_id)}</b> ในแอป LINE (เพิ่มเพื่อน → ค้นหา → ID)` : ' <span class="muted">(ยังไม่มีลิงก์เพิ่มเพื่อน — ขอลิงก์จากทีม KSS)</span>'}</span>`}</div>`).join('')}
      ${v.codes.length ? `<div class="line-codes">${v.codes.map((c) => `<div class="line-code" data-code="${esc(c.code)}">
        <div><b class="line-code-text">ผูก ${esc(c.code)}</b> <span class="muted">${c.label ? `สำหรับ "${esc(c.label)}" · ` : ''}ใช้ได้ครั้งเดียว · หมดอายุ <span class="nowrap">${esc(fmtDateTime(c.expires))}</span></span></div>
        <ol class="helper-text">
          ${(() => { const cb = usable.find((b) => b.id === c.bot_id) || {}; return `<li>เพิ่มบอท <b>${esc(lineBotName(cb))}</b> เป็นเพื่อน${cb.add_friend_url ? ` <a class="btn small line-friend-btn" href="${esc(cb.add_friend_url)}" target="_blank" rel="noopener noreferrer" aria-label="เพิ่มเพื่อนบอท ${esc(lineBotName(cb))} ใน LINE (เปิดหน้าใหม่)">เพิ่มเพื่อนใน LINE ↗</a>${cb.basic_id ? `<br><span class="muted">บนคอมจะขึ้น QR ให้สแกนด้วยมือถือ · หรือค้นหา ID <b>${esc(cb.basic_id)}</b></span>` : '<br><span class="muted">บนคอมจะขึ้น QR ให้สแกนด้วยมือถือ</span>'}` : lineBotFind(cb)}</li>`; })()}
          <li>เชิญบอทเข้ากลุ่ม LINE ที่ต้องการ <span class="muted">— ต้องเป็นกลุ่ม LINE ปกติ ไม่ใช่ OpenChat หรือแชทส่วนตัว · ถ้าเชิญไม่ได้ ให้คนสร้างกลุ่มเป็นคนเชิญ</span></li>
          <li>พิมพ์ในกลุ่ม: <b>ผูก ${esc(c.code)}</b> (บอทจะตอบว่าเชื่อมแล้ว)</li>
          <li>กด "เช็กว่าผูกแล้วหรือยัง"</li>
        </ol>
        <div class="btn-row"><button type="button" class="btn small ghost code-copy">คัดลอกข้อความ</button><button type="button" class="btn small primary code-check">เช็กว่าผูกแล้วหรือยัง</button><button type="button" class="btn small ghost code-revoke">ยกเลิกรหัส</button></div>
      </div>`).join('')}</div>` : ''}
    </section>

    <form class="line-form line-company-form">
      <h3 class="pos-h3">ตั้งค่าทั้งบริษัท</h3>
      ${isKss ? `<label class="line-cap">เพดานข้อความต่อเดือนบน OA กลาง <input type="number" min="1" class="line-cap-input" value="${esc(((v.quota.bots.find((b) => b.kind === 'central') || {}).limit) || '')}"> ข้อความ <span class="muted">(เฉพาะ KSS ปรับได้ — ถึงเพดานแล้วหยุดส่งทั้งหมด)</span></label>` : ''}
      <label class="check-row"><input type="checkbox" class="line-enabled" ${v.enabled ? 'checked' : ''}> ส่งสรุปอัตโนมัติทุกวัน 08:30 ไปทุกกลุ่มที่เปิดไว้ (เรื่องใหม่หรือแย่ลง + ตัวเลขรายวันที่เลือกด้านล่าง)</label>
      <fieldset class="line-watchers">
        <legend>ตัวเตือนที่ส่งเข้า LINE</legend>
        ${(v.watchers || []).map((w) => `
          <div class="watcher-row" data-k="${esc(w.key)}">
            <label class="check-row"><input type="checkbox" class="w-line" ${w.line ? 'checked' : ''}> ${esc(w.name)} <span class="muted">(${esc(w.cadence)})</span></label>
            ${'threshold' in w.defaults ? `<label class="w-num">แพงขึ้นเกิน <input type="number" min="0" step="1" class="w-threshold" value="${esc(w.threshold)}"> %</label>` : ''}
            ${'min_impact' in w.defaults ? `<label class="w-num">และจ่ายเกินอย่างน้อย ฿<input type="number" min="0" step="50" class="w-min" value="${esc(w.min_impact)}"></label>` : ''}
            ${'days' in w.defaults ? `<label class="w-num">ค้างเกิน <input type="number" min="1" step="1" class="w-days" value="${esc(w.days)}"> วัน</label>` : ''}
            ${'grace_days' in w.defaults ? `<label class="w-num">ถ้าไม่มีใบส่งของ (DO) ให้เผื่อหลังวันนัดส่ง <input type="number" min="0" max="7" step="1" class="w-grace" value="${esc(w.grace_days)}"> วัน <span class="muted">(ใช้กับ "ซัพพลายเออร์อาจยังไม่ส่งของ" ด้วย)</span></label>` : ''}
            ${lineTopicAbout(w, 'c')}
          </div>`).join('')}
        <p class="helper-text">เกณฑ์ชุดเดียวกันใช้กับ widget ตัวเตือนบน Dashboard ตัวเลขในการ์ด LINE จึงตรงกับหน้าจอ ตัวเตือนที่ปิดตรงนี้จะไม่ส่งเข้ากลุ่มไหนเลย</p>
      </fieldset>
      <fieldset class="line-watchers line-summaries">
        <legend>สรุปตัวเลขรายวัน (ส่งพร้อมสรุปตอน 08:30)</legend>
        ${(v.summaries || []).map((s) => `
          <label class="check-row sum-row${s.available ? '' : ' is-off'}" ${s.available ? '' : 'title="ยังไม่มี widget ในแดชบอร์ดไหนใช้ข้อมูลนี้ — เพิ่ม widget ที่เกี่ยวข้องก่อนจึงจะเลือกได้"'}>
            <input type="checkbox" class="s-pick" value="${esc(s.key)}" ${s.selected ? 'checked' : ''} ${s.available ? '' : 'disabled'}>
            <span>${esc(s.name)} <span class="muted">· ${esc(s.desc)}</span>${s.available ? '' : ' <br><span class="sum-off-note">ยังไม่มี widget นี้ในแดชบอร์ด — เพิ่ม widget ก่อนจึงจะเลือกได้</span>'}</span>
          </label>`).join('')}
        <p class="helper-text">ตัวเลขคำนวณจากข้อมูลเดียวกับ widget บนแดชบอร์ด ส่งวันละครั้ง · <b>ทุกคนในกลุ่มที่รับตัวเลขรายวันเห็นตัวเลขรวมทุกสาขา</b> กลุ่มที่จำกัดสาขาจะไม่ได้รับส่วนนี้</p>
      </fieldset>
      <div class="btn-row">
        <button type="submit" class="btn small primary">บันทึกการตั้งค่าบริษัท</button>
        <button type="button" class="btn small ghost line-send" ${v.ready ? '' : 'disabled'} title="${v.ready ? '' : 'ต้องผูกกลุ่มและมีบอทที่พร้อมส่งก่อน'}">ส่งสรุปตอนนี้ (ทุกกลุ่ม)</button>
        <button type="button" class="btn small ghost line-test-all" ${v.ready ? '' : 'disabled'}>ส่งข้อความทดสอบ (ทุกกลุ่ม)</button>
      </div>
    </form>
    ${isKss ? lineBotAdminHtml(v) : ''}`;

  const show = (html) => { container.querySelector('.line-msg').innerHTML = html; container.querySelector('.line-msg').scrollIntoView({ block: 'nearest' }); };
  const again = (ok) => renderLinePanel(container, companyId, `<div class="ok-msg">${ok}</div>`);
  const fail = (err) => show(`<div class="error-msg">${esc(err.message)}</div>`);
  const json = (method, path, body) => api(`/api/line/companies/${companyId}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  // A button that does something it cannot take back asks twice.
  const sure = (btn, label, fn) => {
    if (!btn) return;
    const orig = btn.textContent;
    let armed = null;
    btn.addEventListener('click', async () => {
      if (!armed) { btn.textContent = label; armed = setTimeout(() => { armed = null; btn.textContent = orig; }, 5000); return; }
      clearTimeout(armed); armed = null; btn.disabled = true;
      try { await fn(); } catch (err) { btn.disabled = false; btn.textContent = orig; fail(err); }
    });
  };
  const act = (btn, fn) => { if (btn) btn.addEventListener('click', async () => { btn.disabled = true; try { await fn(); } catch (err) { fail(err); } btn.disabled = false; }); };

  wirePreviews(container);
  // Company-wide settings.
  container.querySelector('.line-company-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await json('PUT', '', {
        enabled: container.querySelector('.line-enabled').checked,
        ...(container.querySelector('.line-cap-input') && container.querySelector('.line-cap-input').value ? { monthly_quota: Number(container.querySelector('.line-cap-input').value) } : {}),
        summary: [...container.querySelectorAll('.s-pick:checked')].map((x) => x.value),
        watch: Object.fromEntries([...container.querySelectorAll('.watcher-row')].map((row) => {
          const o = { line: row.querySelector('.w-line').checked };
          const t = row.querySelector('.w-threshold'), m = row.querySelector('.w-min'), d = row.querySelector('.w-days');
          if (t) o.threshold = Number(t.value);
          if (m) o.min_impact = Number(m.value);
          if (d) o.days = Number(d.value);
          const gr = row.querySelector('.w-grace');
          if (gr) o.grace_days = Number(gr.value);
          return [row.dataset.k, o];
        })),
      });
      again('บันทึกการตั้งค่าบริษัทแล้ว');
    } catch (err) { fail(err); }
  });
  act(container.querySelector('.line-send'), async () => {
    const r = await json('POST', '/send', { force: true });
    const per = (r.groups || []).map((x) => `${esc(x.label || 'กลุ่ม')}: ${x.sent ? (x.count ? `ส่ง ${x.count} เรื่อง` : 'ส่งแล้ว (ไม่มีเรื่องผิดปกติ)') : esc(x.reason || 'ไม่ได้ส่ง')}`);
    show(`<div class="${r.sent ? 'ok-msg' : 'warn-msg'}">${per.length ? per.join('<br>') : esc(r.reason || 'ไม่ได้ส่ง')}</div>`);
  });
  act(container.querySelector('.line-test-all'), async () => { await json('POST', '/test', {}); again('ส่งข้อความทดสอบแล้ว — ดูในกลุ่ม LINE'); });

  // Adding a group: ask for a code, then the code is shown with the two steps.
  act(container.querySelector('.line-add-btn'), async () => {
    const bot = container.querySelector('.line-add-bot');
    await json('POST', '/codes', { bot_id: bot ? Number(bot.value) : undefined, label: container.querySelector('.line-add-label').value });
    renderLinePanel(container, companyId, '<div class="ok-msg">ได้รหัสแล้ว — เชิญบอทเข้ากลุ่มแล้วพิมพ์รหัสในกลุ่มตามขั้นตอนด้านล่าง กลุ่มจะโผล่ในรายการนี้เมื่อผูกสำเร็จ (รีเฟรชหน้านี้ได้)</div>');
  });
  container.querySelectorAll('.line-code').forEach((box) => {
    const code = box.dataset.code;
    act(box.querySelector('.code-copy'), async () => {
      const t = `ผูก ${code}`;
      try { await navigator.clipboard.writeText(t); show('<div class="ok-msg">คัดลอกแล้ว วางในกลุ่ม LINE ได้เลย</div>'); }
      catch (e) { const r = document.createRange(); r.selectNodeContents(box.querySelector('.line-code-text')); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); show('<div class="warn-msg">คัดลอกอัตโนมัติไม่ได้ — เลือกข้อความให้แล้ว กด Ctrl+C / คัดลอกได้เลย</div>'); }
    });
    // Asks what became of this code: bound (to which group), still open, expired or cancelled.
    act(box.querySelector('.code-check'), async () => {
      const st = await api(`/api/line/companies/${companyId}/codes/${encodeURIComponent(code)}`);
      if (st.status === 'bound') return renderLinePanel(container, companyId, `<div class="ok-msg">ผูกกลุ่ม "${esc(st.group.label || 'ใหม่')}" สำเร็จแล้ว — ตั้งค่าว่ากลุ่มนี้รับเรื่องอะไรได้ในรายการกลุ่มด้านบน</div>`);
      if (st.status === 'expired') return renderLinePanel(container, companyId, '<div class="warn-msg">รหัสนี้หมดอายุแล้ว — กด "+ เพิ่มกลุ่ม (ขอรหัส)" เพื่อขอรหัสใหม่</div>');
      if (st.status === 'gone') return renderLinePanel(container, companyId, '<div class="warn-msg">รหัสนี้ใช้ไม่ได้แล้ว (ถูกยกเลิก หรือกลุ่มที่ผูกไว้ถูกลบไปแล้ว) — ขอรหัสใหม่ได้ที่ "+ เพิ่มกลุ่ม (ขอรหัส)"</div>');
      show('<div class="warn-msg">ยังไม่ได้ผูก — ตรวจว่าเชิญบอทเข้ากลุ่ม LINE ปกติแล้ว และพิมพ์รหัสในกลุ่มตรงทุกตัวอักษร (คัดลอกไปวางจะไม่ผิด) บอทจะตอบในกลุ่มเมื่อผูกสำเร็จ</div>');
    });
    act(box.querySelector('.code-revoke'), async () => { await json('DELETE', `/codes/${encodeURIComponent(code)}`); again('ยกเลิกรหัสแล้ว'); });
  });

  // One group's settings.
  container.querySelectorAll('.line-group').forEach((box) => {
    const gid = box.dataset.gid;
    const scopeSome = () => box.querySelector('.lg-scope-r[value="some"]').checked;
    const syncScope = () => {
      box.querySelector('.lg-branches').hidden = !scopeSome();
      const n = box.querySelector('.lg-numbers');
      n.disabled = scopeSome();
      if (scopeSome()) n.checked = false;
    };
    box.querySelectorAll('.lg-scope-r').forEach((r) => r.addEventListener('change', syncScope));
    const saveGroup = async () => {
      const w = [...box.querySelectorAll('.lg-w:checked')].map((x) => x.value);
      if (!w.length) throw new Error('เลือกตัวเตือนที่กลุ่มนี้รับอย่างน้อย 1 อย่าง (หรือปิด "ส่งแจ้งเตือนเข้ากลุ่มนี้")');
      const b = scopeSome() ? [...box.querySelectorAll('.lg-b:checked')].map((x) => x.value) : [];
      if (scopeSome() && !b.length) throw new Error('เลือกสาขาอย่างน้อย 1 สาขา หรือเลือก "ทุกสาขา"');
      await json('PUT', `/groups/${gid}`, {
        label: box.querySelector('.lg-label').value, enabled: box.querySelector('.lg-enabled').checked,
        watchers: w.length === (v.watchers || []).length ? null : w, branches: scopeSome() ? b : null,
        min_severity: box.querySelector('.lg-sev').value, numbers: box.querySelector('.lg-numbers').checked,
      });
    };
    const name = () => esc(box.querySelector('.lg-label').value || 'กลุ่ม');
    act(box.querySelector('.lg-save'), async () => { await saveGroup(); again(`บันทึกกลุ่ม "${name()}" แล้ว`); });
    // What the group would get in the morning, now: every open topic it receives (not only new ones).
    act(box.querySelector('.lg-send'), async () => {
      await saveGroup();
      const r = await json('POST', `/groups/${gid}/send`, {});
      const x = (r.groups || [])[0] || r;
      const msg = x.sent ? `บันทึกแล้ว และส่งสรุปเข้ากลุ่ม "${name()}" แล้ว${x.count ? ` (${x.count} เรื่อง)` : ' (ไม่มีเรื่องผิดปกติในหัวข้อที่เลือก)'} — นับโควตา ${nTh(x.members || 0)} ข้อความ` : `บันทึกแล้ว แต่ยังไม่ได้ส่ง: ${esc(x.reason || 'ไม่ทราบสาเหตุ')}`;
      renderLinePanel(container, companyId, `<div class="${x.sent ? 'ok-msg' : 'warn-msg'}">${msg}</div>`);
    });
    act(box.querySelector('.lg-test'), async () => { await json('POST', `/groups/${gid}/test`, {}); show('<div class="ok-msg">ส่งข้อความทดสอบแล้ว — ดูในกลุ่ม LINE (นับเป็นข้อความตามจำนวนคนในกลุ่ม)</div>'); });
    sure(box.querySelector('.lg-remove'), 'กดอีกครั้งเพื่อลบ (ต้องผูกใหม่ด้วยรหัสถ้าจะกลับมา)', async () => { await json('DELETE', `/groups/${gid}`); again('ลบกลุ่มแล้ว — บอทยังอยู่ในกลุ่ม LINE ให้เอาบอทออกเองถ้าไม่ต้องการ'); });
  });

  // KSS only: the bots.
  container.querySelectorAll('.bot-edit').forEach((b) => b.addEventListener('click', () => { const row = b.closest('tr').nextElementSibling; row.hidden = !row.hidden; }));
  container.querySelectorAll('.bot-edit-form').forEach((f) => {
    const bid = f.dataset.bid;
    act(f.querySelector('.be-save'), async () => {
      await json('PUT', `/bots/${bid}`, { name: f.querySelector('.be-name').value, monthly_quota: Number(f.querySelector('.be-quota').value), active: f.querySelector('.be-active').checked, channel_secret: f.querySelector('.be-secret').value, access_token: f.querySelector('.be-token').value, add_friend_url: f.querySelector('.be-friend').value });
      again('บันทึกบอทแล้ว');
    });
    sure(f.querySelector('.be-remove'), 'กดอีกครั้งเพื่อลบบอท', async () => { await json('DELETE', `/bots/${bid}`); again('ลบบอทแล้ว'); });
  });
  act(container.querySelector('.ba-save'), async () => {
    await json('POST', '/bots', { name: container.querySelector('.ba-name').value, monthly_quota: Number(container.querySelector('.ba-quota').value), channel_secret: container.querySelector('.ba-secret').value, access_token: container.querySelector('.ba-token').value, add_friend_url: container.querySelector('.ba-friend').value });
    again('เพิ่มบอทแล้ว — นำ Webhook URL ในตารางไปใส่ใน LINE Developers แล้วกด Verify จากนั้นขอรหัสผูกกลุ่มได้เลย');
  });
}

// The central OA's settings: keys write-only (only "ends in ...." comes back), plan quota, webhook to give LINE.
function centralFormHtml(c) {
  if (!c) return '';
  const src = (s) => (s === 'env' ? ' <span class="muted">(ตอนนี้ใช้ค่าจาก Railway Variables — ใส่ที่นี่แล้วจะใช้ค่านี้แทน)</span>' : '');
  return `<section class="admin-card"><h2>ตั้งค่า OA กลางของ KSS</h2>
    <p class="helper-text">OA เดียวที่ทุกบริษัทใช้ร่วมกัน สร้างใน LINE Developers (Provider ของ KSS → Messaging API) แล้วนำคีย์มาใส่ที่นี่ คีย์ถูกเข้ารหัสเก็บไว้และแสดงกลับเฉพาะ 4 ตัวท้าย</p>
    <form class="bot-edit-form central-form">
      <label class="field-label" for="cf-name">ชื่อที่แสดงใน Admin</label><input id="cf-name" type="text" class="cf-name" maxlength="80" value="${esc(c.name)}">
      <label class="field-label" for="cf-quota">โควตาข้อความต่อเดือนของแพ็กเกจ OA${src(c.quota_source)}</label><input id="cf-quota" type="number" min="1" class="cf-quota" value="${esc(c.monthly_quota)}">
      <span class="helper-text">ดูได้ใน LINE Official Account Manager → แพ็กเกจ ระบบหยุดส่งทุกอย่างเมื่อถึงตัวเลขนี้ และเตือนที่ 80% / 95%</span>
      <label class="field-label" for="cf-secret">Channel secret ${c.has_secret ? `<span class="muted">(บันทึกแล้ว ${esc(c.secret_hint)})</span>` : ''}${src(c.key_source)}</label><input id="cf-secret" type="password" class="cf-secret" autocomplete="off" placeholder="${c.has_secret ? 'ใส่ใหม่เพื่อเปลี่ยน' : 'จาก LINE Developers → Basic settings'}">
      <label class="field-label" for="cf-token">Channel access token (long-lived) ${c.has_token ? `<span class="muted">(บันทึกแล้ว ${esc(c.token_hint)})</span>` : ''}</label><input id="cf-token" type="password" class="cf-token" autocomplete="off" placeholder="${c.has_token ? 'ใส่ใหม่เพื่อเปลี่ยน' : 'จาก LINE Developers → Messaging API'}">
      <label class="field-label" for="cf-friend">ลิงก์เพิ่มเพื่อน (แสดงเป็นปุ่มในหน้า LINE ของทุกบริษัท)</label><input id="cf-friend" type="url" class="cf-friend" maxlength="255" value="${esc(c.add_friend_url || '')}" placeholder="https://line.me/R/ti/p/@xxxx หรือ https://lin.ee/xxxx">
      <span class="helper-text">ดูได้ใน LINE Official Account Manager → เพิ่มเพื่อน (Gain friends) → URL · เว้นว่างเพื่อเอาปุ่มออก</span>
      <label class="field-label" for="cf-webhook">Webhook URL (ใส่ใน LINE Developers → Messaging API → Webhook แล้วเปิด Use webhook)</label>
      <div class="line-add-row"><input id="cf-webhook" type="text" readonly class="cf-webhook" value="${esc(c.webhook_url)}"><button type="button" class="btn small ghost cf-copy">คัดลอก</button></div>
      ${c.last_event_at ? `<p class="helper-text">Webhook ล่าสุด ${esc(fmtDateTime(c.last_event_at))}: ${esc(c.last_event_note)}</p>` : '<p class="helper-text">ยังไม่เคยได้รับ Webhook จาก LINE</p>'}
      <div class="btn-row"><button type="submit" class="btn small primary">บันทึก OA กลาง</button></div>
    </form></section>`;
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
    ${o.central_configured ? '' : '<div class="warn-msg" role="status"><b>OA กลางยังไม่ได้ตั้งค่า</b> — ใส่ Channel secret และ Channel access token ในฟอร์มด้านล่าง แล้วนำ Webhook URL ไปใส่ใน LINE Developers</div>'}
    ${centralFormHtml(o.central)}
    <section class="admin-card line-reset">
      <h2>ล้างข้อมูล LINE ทั้งหมด</h2>
      <p class="helper-text">ใช้ตอนเปลี่ยนไปใช้ OA ใหม่และอยากเริ่มใหม่หมด: ลบกลุ่มที่ผูกไว้ทุกบริษัท รหัสที่ยังไม่ใช้ บอทพิเศษทุกตัว คีย์และโควตาของ OA กลาง และตัวนับข้อความเดือนนี้ · การตั้งค่าของแต่ละบริษัท (เปิดส่ง เกณฑ์ตัวเตือน ตัวเลขรายวัน เพดาน) และตัวนับเดือนก่อน ๆ ยังอยู่ · ย้อนกลับไม่ได้ และบอทยังอยู่ในกลุ่ม LINE ต้องเชิญออกเอง</p>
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
        <td>${esc(b.name)}</td><td>${b.kind === 'central' ? 'ทุกบริษัท' : esc(b.company_name)}</td><td>${b.ready ? 'พร้อมส่ง' : b.active ? 'ยังไม่ได้ตั้งค่า' : 'ปิดอยู่'}</td>
        <td class="num">${b.groups}</td><td class="num">${nTh(b.used)} (${b.pct}%)</td><td class="num">${nTh(b.limit)}</td><td>${b.source === 'line' ? `LINE นับจริง · Dashboard ส่ง ${nTh(b.dashboard_used)}` : (b.ready ? 'Dashboard นับเอง (LINE ไม่ตอบ)' : '-')}</td><td>${chip(b.level)}</td></tr>`).join('')}</tbody></table></div>
    </section>
    <section class="admin-card"><h2>บริษัท (ข้อความ LINE เดือนนี้ — เพดานต่อบริษัทใช้กับ OA กลาง)</h2>
      ${o.companies.length ? `<div class="table-scroll"><table class="mini-table"><thead><tr><th>บริษัท</th><th class="num">กลุ่ม</th><th class="num">ข้อความทั้งหมด</th><th class="num">บน OA กลาง</th><th class="num">เพดานบริษัท</th><th></th><th></th></tr></thead><tbody>${o.companies.map((c) => `<tr data-id="${c.id}">
        <td>${esc(c.name)}</td><td class="num">${c.groups}</td><td class="num">${nTh(c.messages)}</td><td class="num">${nTh(c.central_used)} (${c.pct}%)</td><td class="num">${nTh(c.cap)}</td><td>${chip(c.level)}</td>
        <td><button type="button" class="btn small ghost lo-open">เปิด</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="helper-text">ยังไม่มีบริษัทที่ผูกกลุ่ม LINE</p>'}
      <p class="helper-text">เปิดบริษัทเพื่อปรับเพดานข้อความของบริษัทนั้น (แท็บ LINE) · ตัวเลขนี้ใช้ออกใบแจ้งหนี้ค่าข้อความได้</p>
    </section>`;
  const msg = (html) => { box.querySelector('.line-msg').innerHTML = html; };
  const f = box.querySelector('.central-form');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button[type="submit"]'); btn.disabled = true;
    try {
      await api('/api/line/central', { method: 'PUT', body: JSON.stringify({ name: f.querySelector('.cf-name').value, monthly_quota: f.querySelector('.cf-quota').value, channel_secret: f.querySelector('.cf-secret').value, access_token: f.querySelector('.cf-token').value, add_friend_url: f.querySelector('.cf-friend').value }) });
      await renderLineOverview(main);
      main.querySelector('.line-msg').innerHTML = '<div class="ok-msg">บันทึก OA กลางแล้ว — ถ้าเพิ่งใส่คีย์ ให้กด Verify ที่ Webhook ใน LINE Developers</div>';
    } catch (err) { btn.disabled = false; msg(`<div class="error-msg">${esc(err.message)}</div>`); }
  });
  const lr = box.querySelector('.lr-confirm'), lrGo = box.querySelector('.lr-go');
  lr.addEventListener('input', () => { lrGo.disabled = lr.value.trim() !== 'ล้างข้อมูล LINE'; });
  lrGo.addEventListener('click', async () => {
    lrGo.disabled = true;
    try {
      const r = await api('/api/line/reset', { method: 'POST', body: JSON.stringify({ confirm: lr.value.trim() }) });
      await renderLineOverview(main);
      main.querySelector('.line-msg').innerHTML = `<div class="ok-msg">ล้างข้อมูล LINE แล้ว: ลบ ${r.groups} กลุ่ม และบอทพิเศษ ${r.bots} ตัว — ใส่คีย์ OA ใหม่ในฟอร์มด้านบนได้เลย</div>`;
    } catch (err) { lrGo.disabled = false; msg(`<div class="error-msg">${esc(err.message)}</div>`); }
  });
  const copy = f.querySelector('.cf-copy');
  copy.addEventListener('click', async () => {
    const inp = f.querySelector('.cf-webhook');
    try { await navigator.clipboard.writeText(inp.value); copy.textContent = 'คัดลอกแล้ว'; } catch (e) { inp.select(); copy.textContent = 'กด Ctrl+C เพื่อคัดลอก'; }
    setTimeout(() => { copy.textContent = 'คัดลอก'; }, 2500);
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
  box.querySelectorAll('.lo-open').forEach((b) => b.addEventListener('click', () => { adminState.selected = { type: 'company', id: Number(b.closest('tr').dataset.id), tab: 'line' }; renderAdminMain(); }));
}

// ---------- Branch purchase audit: FMH customer ↔ POS branch ----------
// The audit compares what each POS branch sells with what the CK sold to the
// matching FMH Sales Analysis customer. Names are matched by the word after
// "สาขา"; anything else is set here once (or marked "not a branch").
async function renderCkBranchPanel(container, companyId) {
  if (!container) return;
  let o;
  try {
    o = await api(`/api/pos/companies/${companyId}/ck-branches`);
  } catch (err) {
    container.innerHTML = '';
    return;
  }
  if (!o.has_pos || !o.has_ck) {
    container.innerHTML = '';
    return;
  }
  const opts = (sel) => `<option value="">— ไม่ได้จับคู่ —</option>${o.pos_branches.map((b) => `<option value="${esc(b)}"${b === sel ? ' selected' : ''}>${esc(b)}</option>`).join('')}<option value="__ignore"${sel === '__ignore' ? ' selected' : ''}>ไม่ใช่สาขา (ลูกค้าภายนอก)</option>`;
  const mapped = o.customers.filter((c) => c.branch).length;
  container.innerHTML = `
    <h3 class="pos-h3">ตรวจสาขา: ลูกค้าใน FMH Sales คือสาขาไหนใน POS</h3>
    <p class="helper-text" style="margin-top:0;">ใช้กับ widget กลุ่ม "ตรวจสาขา" — เทียบยอดที่ครัวกลางขายให้แต่ละสาขากับยอดขายหน้าร้านของสาขานั้น ระบบจับคู่จากชื่อหลังคำว่า "สาขา" ให้ก่อน (จับคู่แล้ว ${mapped} จาก ${o.customers.length})</p>
    <div class="table-scroll"><table class="mini-table"><thead><tr><th>ลูกค้าใน FMH Sales Analysis</th><th class="num">ยอดซื้อจากครัวกลาง</th><th>สาขาใน POS</th><th></th></tr></thead><tbody>${o.customers
      .map((c) => `<tr data-c="${esc(c.customer)}"><td>${esc(c.customer)}</td><td class="num">${baht(c.ck_value)}</td>
        <td><select class="ckb-pick" aria-label="สาขาใน POS">${opts(c.ignored ? '__ignore' : c.branch || '')}</select></td>
        <td class="muted">${c.via === 'name' ? 'ชื่อตรงกัน' : c.via === 'manual' ? 'ตั้งเอง' : ''}</td></tr>`)
      .join('')}</tbody></table></div>
    <div class="ckb-msg"></div>`;
  container.querySelectorAll('.ckb-pick').forEach((sel) =>
    sel.addEventListener('change', async () => {
      const v = sel.value;
      try {
        await api(`/api/pos/companies/${companyId}/ck-branches`, {
          method: 'PUT',
          body: JSON.stringify({ fmh_customer: sel.closest('tr').dataset.c, pos_branch: v && v !== '__ignore' ? v : null, ignore: v === '__ignore' }),
        });
        renderCkBranchPanel(container, companyId);
      } catch (err) {
        container.querySelector('.ckb-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    })
  );
}
const isoDaysAgo = (n) => {
  const d = new Date(Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ---------- POS sales file: upload + match menus to FMH recipes ----------
// The file is read and totalled in the browser (pos-parse.js): only daily
// totals per branch + menu are sent, never bill numbers, customer names or
// phone numbers. Matching is by menu name; what doesn't match is fixed here
// once and remembered.
const POS_STATUS = { matched: 'จับคู่แล้ว', unmatched: 'ยังไม่จับคู่', ignored: 'ไม่คิดต้นทุน' };
const baht = (n) => '฿' + Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 0 });
const thDate = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString(I18N.locale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '–');

async function renderPosPanel(container, companyId, view = { filter: 'unmatched' }, flash = '') {
  if (!container.innerHTML) container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let o;
  try {
    o = await api(`/api/pos/companies/${companyId}`);
  } catch (err) {
    container.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  const s = o.summary;
  const counts = { all: o.menus.length };
  o.menus.forEach((m) => (counts[m.status] = (counts[m.status] || 0) + 1));
  if (view.filter === 'unmatched' && !counts.unmatched) view.filter = 'all';
  const shown = o.menus.filter((m) => view.filter === 'all' || m.status === view.filter);
  const recipeOptions = o.fmh_menus.map((m) => `<option value="${esc(m.name)}">${esc(m.name)} (฿${Number(m.cost).toLocaleString('th-TH', { maximumFractionDigits: 2 })})</option>`).join('');

  container.innerHTML = `
    <p class="helper-text" style="margin-top:0;">สำหรับร้านที่ POS ไม่มี API (เช่น Foodstory): export ไฟล์ยอดขายรายบิลแบบละเอียดเป็น CSV แล้วอัปโหลดที่นี่ ระบบจับคู่ชื่อเมนูกับสูตรใน FMH เพื่อคิดต้นทุนและกำไรขั้นต้น ไฟล์ถูกอ่านในเครื่องของคุณ ส่งขึ้นระบบเฉพาะยอดรวมรายวันต่อเมนู — ชื่อลูกค้าและเบอร์โทรไม่ถูกส่ง · ถ้าจะใช้ widget "ค่าการตลาด % ของยอดขาย" ให้ export ยอดขายก่อน VAT และก่อน service charge และอัปโหลดให้ครบทุกสาขา</p>
    <form class="inline-form pos-upload-form">
      <label class="pos-source">ไฟล์มาจาก POS
        <select name="source" aria-label="ไฟล์มาจาก POS">
          <option value="auto">ตรวจจากไฟล์อัตโนมัติ</option>
          ${o.builtin_profiles.map((b) => `<option value="b:${esc(b.id)}">${esc(b.name)}</option>`).join('')}
          ${o.profiles.map((p) => `<option value="p:${p.id}">${esc(p.name)} (รูปแบบที่บันทึกไว้)</option>`).join('')}
          <option value="custom">POS อื่น — จับคู่คอลัมน์เอง</option>
        </select>
      </label>
      <input type="file" name="file" accept=".csv,.txt,text/csv" required aria-label="ไฟล์ยอดขาย CSV">
      <button type="submit" class="btn small primary">อ่านไฟล์</button>
    </form>
    <div class="pos-msg">${flash}</div>
    <div class="pos-step"></div>
    ${
      o.profiles.length
        ? `<details class="pos-profiles"><summary>รูปแบบไฟล์ POS ที่บันทึกไว้ (${o.profiles.length})</summary>
             <table class="mini-table"><tbody>${o.profiles
               .map((p) => `<tr data-pid="${p.id}"><td>${esc(p.name)}</td><td class="muted">${esc(PosParse.ROLES.filter((r) => p.columns[r.key]).map((r) => `${r.label} = ${p.columns[r.key]}`).join(' · '))}</td><td><button type="button" class="btn small danger pos-del-profile">ลบ</button></td></tr>`)
               .join('')}</tbody></table></details>`
        : ''
    }
    ${
      o.demo_data
        ? '<p class="muted"><span class="demo-pill">ข้อมูลตัวอย่าง</span> ยังไม่มีไฟล์จริง — ใช้ไฟล์ POS ตัวอย่างของร้านเดโม อัปโหลดไฟล์จริงเมื่อไรจะใช้ไฟล์นั้นแทน</p>'
        : ''
    }
    ${
      !o.fmh_menus.length
        ? '<div class="warn-msg">ยังไม่มีสูตรเมนูจาก FMH ในระบบ — ต้องเชื่อม FMH API Key ก่อน ระบบจะดึงสูตรให้เองเมื่อมีการอัปโหลดหรือ sync</div>'
        : ''
    }
    ${
      s.date_from
        ? `<div class="pos-summary">
             <div><span class="muted">ช่วงข้อมูล</span><strong>${esc(thDate(s.date_from))} – ${esc(thDate(s.date_to))}</strong></div>
             <div><span class="muted">ยอดขายสุทธิ</span><strong>${baht(s.net_sales)}</strong></div>
             <div><span class="muted">จับคู่สูตรได้</span><strong>${s.coverage_pct == null ? '–' : s.coverage_pct + '%'}</strong><span class="muted">ของยอดขายอาหาร</span></div>
             <div><span class="muted">เมนูที่ยังไม่จับคู่</span><strong>${s.unmatched_menus}</strong></div>
           </div>`
        : '<p class="muted">ยังไม่มีไฟล์ยอดขาย</p>'
    }
    ${
      o.uploads.length
        ? `<h3 class="pos-h3">ไฟล์ที่อัปโหลด</h3>
           <table class="mini-table"><thead><tr><th>ไฟล์</th><th>POS</th><th>ช่วงวันที่</th><th class="num">ยอดสุทธิ</th><th>อัปโหลดเมื่อ</th><th></th></tr></thead><tbody>${o.uploads
             .map(
               (u) => `<tr data-id="${u.id}"><td>${esc(u.filename)}</td><td>${esc(u.pos_name || '')}</td>
                 <td>${esc(thDate(u.date_from))} – ${esc(thDate(u.date_to))}</td>
                 <td class="num">${baht(u.net_sales)}</td>
                 <td>${esc(fmtDateTime(u.created_at))}${u.uploaded_by_email ? `<br><span class="muted">${esc(u.uploaded_by_email)}</span>` : ''}</td>
                 <td><button type="button" class="btn small danger pos-del">ลบ</button></td></tr>`
             )
             .join('')}</tbody></table>`
        : ''
    }
    ${
      o.menus.length
        ? `<h3 class="pos-h3">จับคู่เมนู POS กับสูตร FMH</h3>
           <p class="helper-text" style="margin-top:0;">ชื่อที่ตรงกัน (ไม่สนช่องว่าง ตัวพิมพ์ และวงเล็บ) จับคู่ให้อัตโนมัติ ที่เหลือเลือกสูตรครั้งเดียว ระบบจำไว้ใช้กับไฟล์ต่อไป รายการที่ไม่ใช่อาหาร เช่น ค่าส่ง ค่าบริการ ให้กด "ไม่ใช่อาหาร" เพื่อไม่นับใน COGS %</p>
           <div class="pos-filter" role="group" aria-label="แสดง">
             ${['unmatched', 'matched', 'ignored', 'all']
               .map((f) => `<button type="button" class="range-chip${view.filter === f ? ' active' : ''}" data-f="${f}">${f === 'all' ? 'ทั้งหมด' : POS_STATUS[f]} (${counts[f] || 0})</button>`)
               .join('')}
           </div>
           <div class="table-scroll"><table class="mini-table pos-map-table"><thead><tr><th>เมนูใน POS</th><th class="num">ยอดขาย</th><th>สูตรใน FMH</th><th class="num">ต้นทุน/จาน</th><th></th></tr></thead><tbody>${shown
             .map(
               (m) => `<tr data-name="${esc(m.pos_menu_name)}" class="pos-${m.status}">
                 <td>${esc(m.pos_menu_name)}${m.pos_category ? `<br><span class="muted">${esc(m.pos_category)}</span>` : ''}</td>
                 <td class="num">${baht(m.net_sales)}<br><span class="muted">${Number(m.qty).toLocaleString('th-TH')} จาน</span></td>
                 <td>${
                   m.status === 'ignored'
                     ? '<span class="muted">ไม่ใช่อาหาร — ไม่คิดต้นทุน</span>'
                     : `<select class="pos-pick" aria-label="สูตรใน FMH"><option value="">— ${m.status === 'matched' ? 'เลิกจับคู่' : 'เลือกสูตร'} —</option>${recipeOptions}</select>
                        ${m.status === 'matched' && m.via === 'name' ? '<span class="muted pos-via">ชื่อตรงกัน</span>' : ''}
                        ${m.status === 'unmatched' && m.suggestion ? `<button type="button" class="btn small ghost pos-suggest" data-s="${esc(m.suggestion)}">ใช้ "${esc(m.suggestion)}"?</button>` : ''}`
                 }</td>
                 <td class="num">${m.unit_cost == null ? '–' : '฿' + Number(m.unit_cost).toLocaleString('th-TH', { maximumFractionDigits: 2 })}</td>
                 <td>${
                   m.status === 'ignored' || (m.via === 'manual' && m.status !== 'unmatched')
                     ? '<button type="button" class="btn small ghost pos-reset">ยกเลิก</button>'
                     : '<button type="button" class="btn small ghost pos-ignore">ไม่ใช่อาหาร</button>'
                 }</td></tr>`
             )
             .join('')}</tbody></table></div>`
        : ''
    }`;

  // Selected recipe per row (set after render so the option text stays plain).
  container.querySelectorAll('tr[data-name]').forEach((tr) => {
    const m = o.menus.find((x) => x.pos_menu_name === tr.dataset.name);
    const sel = tr.querySelector('.pos-pick');
    if (sel && m && m.status === 'matched') sel.value = m.fmh_menu_name;
  });

  const msg = (html) => (container.querySelector('.pos-msg').innerHTML = html);
  const save = async (body) => {
    try {
      await api(`/api/pos/companies/${companyId}/map`, { method: 'PUT', body: JSON.stringify(body) });
      renderPosPanel(container, companyId, view);
    } catch (err) {
      msg(`<div class="error-msg">${esc(err.message)}</div>`);
    }
  };
  container.querySelectorAll('.pos-filter .range-chip').forEach((b) =>
    b.addEventListener('click', () => renderPosPanel(container, companyId, { filter: b.dataset.f }))
  );
  container.querySelectorAll('.pos-pick').forEach((sel) =>
    sel.addEventListener('change', () => save({ pos_menu_name: sel.closest('tr').dataset.name, fmh_menu_name: sel.value || null }))
  );
  container.querySelectorAll('.pos-suggest').forEach((b) =>
    b.addEventListener('click', () => save({ pos_menu_name: b.closest('tr').dataset.name, fmh_menu_name: b.dataset.s }))
  );
  container.querySelectorAll('.pos-ignore').forEach((b) =>
    b.addEventListener('click', () => save({ pos_menu_name: b.closest('tr').dataset.name, ignore: true }))
  );
  container.querySelectorAll('.pos-reset').forEach((b) =>
    b.addEventListener('click', () => save({ pos_menu_name: b.closest('tr').dataset.name, fmh_menu_name: null, ignore: false }))
  );
  container.querySelectorAll('.pos-del').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('ลบไฟล์นี้? ยอดขายของวันที่อยู่ในไฟล์นี้จะหายจาก dashboard')) return;
      try {
        await api(`/api/pos/companies/${companyId}/uploads/${b.closest('tr').dataset.id}`, { method: 'DELETE' });
        renderPosPanel(container, companyId, view);
      } catch (err) {
        msg(`<div class="error-msg">${esc(err.message)}</div>`);
      }
    })
  );

  container.querySelectorAll('.pos-del-profile').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('ลบรูปแบบไฟล์นี้? ไฟล์ที่อัปโหลดไปแล้วไม่หาย แต่ครั้งหน้าต้องจับคู่คอลัมน์ใหม่')) return;
      try {
        await api(`/api/pos/companies/${companyId}/profiles/${b.closest('tr').dataset.pid}`, { method: 'DELETE' });
        renderPosPanel(container, companyId, view);
      } catch (err) {
        msg(`<div class="error-msg">${esc(err.message)}</div>`);
      }
    })
  );

  // ---- upload: read the file, settle which POS layout it is, preview, send ----
  const step = container.querySelector('.pos-step');
  const saved = o.profiles.map((p) => ({ id: `p:${p.id}`, name: p.name, columns: p.columns, date_order: p.date_order }));
  const builtins = PosParse.BUILTIN.map((b) => ({ ...b, id: `b:${b.id}` }));
  let file = null;
  let text = '';
  let info = null;

  const upload = async (profile, parsed, saveAs) => {
    step.innerHTML = '<p class="muted">กำลังอัปโหลด...</p>';
    try {
      const r = await api(`/api/pos/companies/${companyId}/uploads`, {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          format: profile.id === 'b:foodstory' ? 'foodstory' : 'custom',
          pos_name: saveAs ? saveAs.name : profile.name,
          profile: saveAs || undefined,
          rows: parsed.rows,
        }),
      });
      const st = parsed.stats;
      renderPosPanel(
        container,
        companyId,
        { filter: 'unmatched' },
        `<div class="ok-msg">อัปโหลดแล้ว: ${esc(r.pos_name)} · ${esc(thDate(r.date_from))} – ${esc(thDate(r.date_to))} · ${st.lines.toLocaleString('th-TH')} รายการ · ${st.branches.map(esc).join(', ')} · ยอดสุทธิ ${baht(r.net_sales)}${r.replaced ? ' · แทนที่ข้อมูลเดิมของวันเดียวกันแล้ว' : ''}${st.skipped ? ` · ข้าม ${st.skipped} แถวที่ไม่ใช่รายการขาย` : ''}${saveAs ? ' · บันทึกรูปแบบไฟล์แล้ว ครั้งหน้าไม่ต้องจับคู่คอลัมน์อีก' : ''}</div>`
      );
    } catch (err) {
      step.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    }
  };

  const previewTable = (parsed) => `
    <div class="table-scroll"><table class="mini-table"><thead><tr><th>วันที่</th><th>สาขา</th><th>เมนู</th><th class="num">จำนวน</th><th class="num">ยอดสุทธิ</th></tr></thead><tbody>${parsed.rows
      .slice(0, 5)
      .map((r) => `<tr><td>${esc(thDate(r.sale_date))}</td><td>${esc(r.branch)}</td><td>${esc(r.menu_name)}</td><td class="num">${Number(r.qty).toLocaleString('th-TH')}</td><td class="num">${baht(r.net_sales)}</td></tr>`)
      .join('')}</tbody></table></div>`;
  const statsLine = (st) =>
    `${st.lines.toLocaleString('th-TH')} รายการ · ${st.menus} เมนู · ${st.branches.length} สาขา · ${esc(thDate(st.date_from))} – ${esc(thDate(st.date_to))} · ยอดสุทธิ ${baht(st.net_sales)}`;

  // A layout the file matches: show what was read and confirm.
  function showConfirm(profile) {
    let parsed;
    try {
      parsed = PosParse.aggregate(text, { columns: profile.columns, dateOrder: profile.date_order });
    } catch (err) {
      return showMapping(profile, err.message);
    }
    step.innerHTML = `
      <div class="pos-card">
        <p><strong>ไฟล์จาก ${esc(profile.name)}</strong> · ${statsLine(parsed.stats)}</p>
        ${previewTable(parsed)}
        <p class="helper-text">ตัวอย่าง 5 แถวแรกหลังรวมยอดรายวันต่อเมนู ถ้าวันที่หรือยอดไม่ถูก ให้จับคู่คอลัมน์ใหม่</p>
        <div class="inline-form">
          <button type="button" class="btn small primary pos-go">ยืนยันอัปโหลด</button>
          <button type="button" class="btn small ghost pos-remap">จับคู่คอลัมน์เอง</button>
          <button type="button" class="btn small ghost pos-cancel">ยกเลิก</button>
        </div>
      </div>`;
    step.querySelector('.pos-go').addEventListener('click', () => upload(profile, parsed, null));
    step.querySelector('.pos-remap').addEventListener('click', () => showMapping(profile));
    step.querySelector('.pos-cancel').addEventListener('click', () => (step.innerHTML = ''));
  }

  // A file no layout fits (or the user wants to fix one): map the columns.
  function showMapping(start, problem) {
    const header = info.header;
    const sampleOf = (name) => {
      const i = header.indexOf(name);
      const vals = i < 0 ? [] : info.sample.map((r) => String(r[i] ?? '').trim()).filter(Boolean).slice(0, 2);
      return vals.join(' · ');
    };
    const pre = { ...info.guess, ...((start && start.columns) || {}) };
    const isSaved = start && String(start.id).startsWith('p:');
    step.innerHTML = `
      <div class="pos-card">
        ${problem ? `<div class="warn-msg">${esc(problem)}</div>` : ''}
        <p><strong>จับคู่คอลัมน์ของไฟล์</strong> · ${info.row_count.toLocaleString('th-TH')} แถว · ${header.length} คอลัมน์</p>
        <p class="helper-text" style="margin-top:0;">บอกระบบว่าคอลัมน์ไหนในไฟล์คือข้อมูลอะไร ช่องที่มี * ต้องเลือก ระบบจะจำรูปแบบนี้ไว้ ไฟล์ต่อไปจาก POS เดียวกันอัปโหลดได้ทันที</p>
        <div class="grid-2 pos-map-form">
          <div class="field"><label>ชื่อ POS *</label><input name="pos_name" maxlength="100" placeholder="เช่น Ocha, Loyverse, Wongnai POS" value="${esc(isSaved ? start.name : '')}"></div>
          <div class="field"><label>รูปแบบวันที่ในไฟล์</label>
            <select name="date_order">
              <option value="dmy">วัน/เดือน/ปี (31/12/2025)</option>
              <option value="mdy">เดือน/วัน/ปี (12/31/2025)</option>
              <option value="ymd">ปี-เดือน-วัน (2025-12-31)</option>
            </select></div>
          ${PosParse.ROLES.map(
            (r) => `<div class="field"><label>${esc(r.label)}${r.required ? ' *' : ''}</label>
              <select name="col_${r.key}" data-role="${r.key}"><option value="">— ${r.required ? 'เลือกคอลัมน์' : 'ไม่มีในไฟล์'} —</option>${header
                .map((h) => `<option value="${esc(h)}">${esc(h)}</option>`)
                .join('')}</select>
              <span class="muted pos-sample" data-role="${r.key}"></span></div>`
          ).join('')}
        </div>
        <div class="pos-live"></div>
        <div class="inline-form">
          <button type="button" class="btn small primary pos-go" disabled>บันทึกรูปแบบและอัปโหลด</button>
          <button type="button" class="btn small ghost pos-cancel">ยกเลิก</button>
        </div>
      </div>`;
    const form = step.querySelector('.pos-map-form');
    form.querySelector('[name=date_order]').value = (start && start.date_order) || info.date_order || 'dmy';
    PosParse.ROLES.forEach((r) => {
      const sel = form.querySelector(`[name=col_${r.key}]`);
      if (pre[r.key] && header.includes(pre[r.key])) sel.value = pre[r.key];
    });
    let current = null;
    const refresh = () => {
      const columns = {};
      PosParse.ROLES.forEach((r) => {
        const v = form.querySelector(`[name=col_${r.key}]`).value;
        if (v) columns[r.key] = v;
        form.querySelector(`.pos-sample[data-role=${r.key}]`).textContent = v ? `ตัวอย่าง: ${sampleOf(v) || '(ว่าง)'}` : '';
      });
      const live = step.querySelector('.pos-live');
      const go = step.querySelector('.pos-go');
      current = null;
      try {
        const parsed = PosParse.aggregate(text, { columns, dateOrder: form.querySelector('[name=date_order]').value });
        current = { columns, parsed };
        live.innerHTML = `<p class="muted">${statsLine(parsed.stats)}</p>${previewTable(parsed)}`;
      } catch (err) {
        live.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
      }
      go.disabled = !current || !form.querySelector('[name=pos_name]').value.trim();
    };
    form.addEventListener('change', refresh);
    form.querySelector('[name=pos_name]').addEventListener('input', refresh);
    refresh();
    step.querySelector('.pos-cancel').addEventListener('click', () => (step.innerHTML = ''));
    step.querySelector('.pos-go').addEventListener('click', () => {
      if (!current) return;
      const name = form.querySelector('[name=pos_name]').value.trim();
      const saveAs = { name, columns: current.columns, date_order: form.querySelector('[name=date_order]').value, signature: info.signature };
      upload({ id: 'custom', name }, current.parsed, saveAs);
    });
  }

  container.querySelector('.pos-upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    file = e.target.file.files[0];
    if (!file) return;
    msg('');
    step.innerHTML = '<p class="muted">กำลังอ่านไฟล์...</p>';
    try {
      if (!window.PosParse) throw new Error('ตัวอ่านไฟล์ยังโหลดไม่เสร็จ ลองใหม่อีกครั้ง');
      text = PosParse.decode(await file.arrayBuffer());
      info = PosParse.inspect(text, saved);
    } catch (err) {
      step.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      return;
    }
    const choice = e.target.source.value;
    if (choice === 'custom') return showMapping(null);
    if (choice === 'auto') {
      const found = [...saved, ...builtins].find((p) => PosParse.profileFits(p, info.header));
      return found ? showConfirm(found) : showMapping(null, 'ไม่รู้จักรูปแบบไฟล์นี้ — จับคู่คอลัมน์ครั้งเดียว แล้วระบบจะจำไว้');
    }
    const picked = [...saved, ...builtins].find((p) => p.id === choice);
    if (picked && PosParse.profileFits(picked, info.header)) return showConfirm(picked);
    showMapping(picked, `ไฟล์นี้ไม่ตรงกับรูปแบบของ ${picked ? picked.name : 'POS ที่เลือก'} — ตรวจการจับคู่คอลัมน์ด้านล่าง`);
  });
}

// ---------- step 2: pick widgets for one dashboard from the catalog ----------
// Catalog groups in the order a client usually thinks about them, with Thai names.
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
// Everything is staged in the browser and saved in one request, so a half-built
// dashboard never reaches the client. Selected widgets carry a yellow check and
// can be reordered; the rest of the catalog sits below with a + to add.
let pickerDirty = false;
window.addEventListener('beforeunload', (e) => {
  if (pickerDirty) { e.preventDefault(); e.returnValue = ''; }
});
const leavePicker = () => !pickerDirty || confirm('มีการเปลี่ยนแปลงที่ยังไม่ได้บันทึก ออกจากหน้านี้เลยไหม?');

async function renderWidgetPicker(main, companyId, dashboardId) {
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let company, dashboards, widgets;
  try {
    await loadTemplates();
    [{ company }, { dashboards }, { widgets }] = await Promise.all([
      api(`/api/admin/companies/${companyId}`),
      api(`/api/admin/companies/${companyId}/dashboards`),
      api(`/api/admin/dashboards/${dashboardId}/widgets`),
    ]);
  } catch (err) {
    main.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  const dash = dashboards.find((d) => d.id === dashboardId);
  if (!dash) {
    adminState.selected = isSuper() ? { type: 'company', id: companyId } : { type: 'my-dashboards', id: companyId };
    return renderAdminMain();
  }
  const templates = adminState.templates.filter((t) => t.active);
  const tplById = new Map(adminState.templates.map((t) => [t.id, t]));
  const fromServer = (list) =>
    list.map((w) => ({ id: w.id, template_id: w.template_id, title: w.custom_title || '', overrides: { ...w.config_overrides } }));
  let picked = fromServer(widgets);
  let saved = JSON.stringify(picked);
  const filter = { q: '', cat: '', only: false };
  const open = new Set(); // rows with settings expanded
  pickerDirty = false;

  const cats = [...new Set(templates.map((t) => t.category))].sort((a, b) => catRank(a) - catRank(b) || a.localeCompare(b));
  const openCats = new Set(); // catalog groups the user expanded
  main.innerHTML = `
    <div class="picker-top">
      <button type="button" class="link-btn back-company">← ${esc(company.name)} · Dashboards</button>
      <div class="admin-head">
        <div>
          <h1 class="admin-h1">เลือก Widget: ${esc(dash.display_name)}</h1>
          <p class="muted">ติ๊กเพื่อเพิ่ม เรียงลำดับด้วย ▲▼ แล้วกดบันทึกครั้งเดียว</p>
        </div>
        <span class="picked-chip"><span class="ycheck sm" aria-hidden="true">✓</span> <span class="picked-count"></span></span>
      </div>
      <div class="picker-toolbar">
        <input type="search" class="picker-q" placeholder="ค้นหา widget..." aria-label="ค้นหา widget">
        <select class="picker-cat" aria-label="หมวด"><option value="">ทุกหมวด</option>${cats.map((c) => `<option value="${esc(c)}">${esc(catLabel(c))}</option>`).join('')}</select>
        <label class="nowrap"><input type="checkbox" class="picker-only"> เฉพาะที่เลือก</label>
      </div>
      <div class="picker-countline">
        <span class="muted picker-summary"></span>
        <span class="nowrap">
          <button type="button" class="btn small ghost pick-all">เลือกทั้งหมดที่แสดง</button>
          <button type="button" class="btn small ghost pick-none">ล้างที่เลือก</button>
        </span>
      </div>
    </div>
    <div class="picker-lists"></div>
    <div class="picker-bar">
      <button type="button" class="btn small ghost picker-discard">ยกเลิกการเปลี่ยนแปลง</button>
      <span class="picker-msg"></span>
      <button type="button" class="btn small ghost picker-preview">ดูตัวอย่าง</button>
      <button type="button" class="btn small primary picker-save">บันทึก</button>
    </div>`;

  const lists = main.querySelector('.picker-lists');
  const matches = (t) => {
    if (!t) return false;
    if (filter.cat && t.category !== filter.cat) return false;
    if (!filter.q) return true;
    const hay = `${t.name} ${t.description || ''} ${t.category} ${sourceLabel(t.report_source)}`.toLowerCase();
    return hay.includes(filter.q);
  };
  const filtering = () => !!(filter.q || filter.cat);
  const metaLine = (t) => `${esc(CHART_LABEL[t.chart_type] || t.chart_type)} · ${esc(sourceLabel(t.report_source))} · ${esc(catLabel(t.category))}`;
  const setDirty = () => {
    pickerDirty = JSON.stringify(picked) !== saved;
    const save = main.querySelector('.picker-save');
    save.disabled = !pickerDirty;
    main.querySelector('.picker-discard').disabled = !pickerDirty;
    main.querySelector('.picker-msg').textContent = pickerDirty ? 'มีการเปลี่ยนแปลงที่ยังไม่บันทึก' : '';
  };

  const draw = () => {
    const usedTpl = new Set(picked.map((p) => p.template_id));
    main.querySelector('.picked-count').textContent = `เลือกแล้ว ${picked.length} widget`;
    main.querySelector('.picker-summary').textContent = `เลือกแล้ว ${picked.length} จาก ${templates.length} widget ใน catalog`;

    const sel = picked.map((p, i) => ({ p, i, t: tplById.get(p.template_id) })).filter(({ t }) => !filtering() || matches(t));
    const rest = filter.only ? [] : templates.filter((t) => !usedTpl.has(t.id) && matches(t));
    const canMove = !filtering();

    lists.innerHTML = `
      <h3 class="picker-h">บน dashboard นี้ <span class="muted">(เรียงตามที่แสดงจริง)</span></h3>
      ${!filtering() ? '' : '<p class="muted small">ล้างคำค้นและหมวดก่อน ถึงจะเลื่อนลำดับได้</p>'}
      <div class="picker-rows">${
        sel.length
          ? sel
              .map(({ p, i, t }) => {
                const size = p.overrides.size || (t && JSON.parse(t.default_config_json || '{}').size) || 'half';
                return `<div class="picker-row is-picked" data-i="${i}">
                  <div class="picker-row-main">
                    <div class="order-btns">
                      <button type="button" class="icon-mini mv" data-dir="-1" ${!canMove || i === 0 ? 'disabled' : ''} aria-label="เลื่อนขึ้น">▲</button>
                      <button type="button" class="icon-mini mv" data-dir="1" ${!canMove || i === picked.length - 1 ? 'disabled' : ''} aria-label="เลื่อนลง">▼</button>
                    </div>
                    <span class="pos">${i + 1}</span>
                    <div class="widget-row-text">
                      <strong>${esc(p.title || (t ? t.name : 'template ที่ถูกลบ'))}</strong>
                      <span class="meta">${p.title && t ? `${esc(t.name)} · ` : ''}${t ? metaLine(t) : ''}</span>
                    </div>
                    <button type="button" class="ycheck unpick" title="เอาออก" aria-label="เอาออกจาก dashboard">✓</button>
                    <select class="size-select" aria-label="ความกว้าง">
                      <option value="full" ${size === 'full' ? 'selected' : ''}>เต็มแถว</option>
                      <option value="half" ${size === 'half' ? 'selected' : ''}>ครึ่งแถว</option>
                      <option value="third" ${size === 'third' ? 'selected' : ''}>1/3 แถว</option>
                    </select>
                    <button type="button" class="btn small ghost cfg">ตั้งค่า</button>
                    <button type="button" class="icon-mini danger-mini unpick" aria-label="เอาออก">✕</button>
                  </div>
                  ${
                    open.has(i)
                      ? `<div class="widget-edit">
                          <div class="field"><label>ชื่อที่แสดง (เว้นว่าง = ใช้ชื่อจาก catalog)</label><input class="cfg-title" value="${esc(p.title)}" placeholder="${esc(t ? t.name : '')}"></div>
                          ${
                            isSuper()
                              ? `<div class="field"><label>Config override (JSON เช่น {"top_n": 5})</label>
                            <textarea class="cfg-json" rows="4" spellcheck="false">${esc(Object.keys(p.overrides).length ? JSON.stringify(p.overrides, null, 2) : '')}</textarea></div>`
                              : ''
                          }
                          <div class="form-msg"></div>
                          <button type="button" class="btn small primary cfg-apply">ใช้ค่านี้</button>
                        </div>`
                      : ''
                  }
                </div>`;
              })
              .join('')
          : `<p class="muted">${filtering() ? 'ไม่มี widget ที่เลือกไว้ตรงกับตัวกรอง' : 'ยังไม่ได้เลือก widget — ติ๊กจากรายการด้านล่าง'}</p>`
      }</div>
      ${
        filter.only
          ? ''
          : `<h3 class="picker-h">เพิ่มจาก Catalog <span class="muted">(${rest.length})</span></h3>
             ${
               rest.length
                 ? cats
                     .map((c) => {
                       const items = rest.filter((t) => t.category === c);
                       if (!items.length) return '';
                       // Expanded when searching/filtering, otherwise only the groups the user opened.
                       const isOpen = filtering() || openCats.has(c);
                       return `<details class="cat-group" data-cat="${esc(c)}" ${isOpen ? 'open' : ''}>
                         <summary><span class="cat-name">${esc(catLabel(c))}</span> <span class="muted">${items.length}</span>
                           <button type="button" class="btn small ghost add-cat" data-cat="${esc(c)}">+ ทั้งหมวด</button></summary>
                         <div class="picker-rows">${items
                           .map(
                             (t) => `<button type="button" class="picker-row add-row" data-t="${t.id}">
                               <span class="addcheck" aria-hidden="true">+</span>
                               <span class="widget-row-text"><strong>${esc(t.name)}</strong><span class="meta">${esc(CHART_LABEL[t.chart_type] || t.chart_type)} · ${esc(sourceLabel(t.report_source))}</span>${t.description ? `<span class="desc">${esc(t.description)}</span>` : ''}</span>
                             </button>`
                           )
                           .join('')}</div>
                       </details>`;
                     })
                     .join('')
                 : '<p class="muted">ไม่มี widget ที่ตรงกับตัวกรอง</p>'
             }`
      }`;

    lists.querySelectorAll('.is-picked').forEach((row) => {
      const i = Number(row.dataset.i);
      row.querySelectorAll('.mv').forEach((b) =>
        b.addEventListener('click', () => {
          const j = i + Number(b.dataset.dir);
          [picked[i], picked[j]] = [picked[j], picked[i]];
          const oi = open.has(i), oj = open.has(j);
          open.delete(i); open.delete(j);
          if (oi) open.add(j);
          if (oj) open.add(i);
          draw(); setDirty();
        })
      );
      row.querySelectorAll('.unpick').forEach((b) =>
        b.addEventListener('click', () => {
          picked.splice(i, 1);
          open.clear();
          draw(); setDirty();
        })
      );
      row.querySelector('.size-select').addEventListener('change', (e) => {
        picked[i].overrides = { ...picked[i].overrides, size: e.target.value };
        draw(); setDirty();
      });
      row.querySelector('.cfg').addEventListener('click', () => {
        open.has(i) ? open.delete(i) : open.add(i);
        draw();
      });
      const apply = row.querySelector('.cfg-apply');
      if (apply)
        apply.addEventListener('click', () => {
          const box = row.querySelector('.cfg-json');
          // Company admins only rename; their size choice etc. is kept as is.
          const raw = box ? box.value.trim() : JSON.stringify(picked[i].overrides);
          let obj = {};
          try {
            obj = raw ? JSON.parse(raw) : {};
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error();
          } catch {
            row.querySelector('.form-msg').innerHTML = '<div class="error-msg">Config ต้องเป็น JSON object</div>';
            return;
          }
          picked[i] = { ...picked[i], title: row.querySelector('.cfg-title').value.trim(), overrides: obj };
          open.delete(i);
          draw(); setDirty();
        });
    });
    lists.querySelectorAll('.cat-group').forEach((d) =>
      d.addEventListener('toggle', () => {
        if (filtering()) return;
        d.open ? openCats.add(d.dataset.cat) : openCats.delete(d.dataset.cat);
      })
    );
    lists.querySelectorAll('.add-cat').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault(); // don't toggle the group
        const used = new Set(picked.map((p) => p.template_id));
        templates
          .filter((t) => t.category === b.dataset.cat && !used.has(t.id) && matches(t))
          .forEach((t) => picked.push({ id: null, template_id: t.id, title: '', overrides: {} }));
        draw(); setDirty();
      })
    );
    lists.querySelectorAll('.add-row').forEach((b) =>
      b.addEventListener('click', () => {
        picked.push({ id: null, template_id: Number(b.dataset.t), title: '', overrides: {} });
        draw(); setDirty();
      })
    );
  };

  const q = main.querySelector('.picker-q');
  q.addEventListener('input', () => { filter.q = q.value.trim().toLowerCase(); draw(); });
  main.querySelector('.picker-cat').addEventListener('change', (e) => { filter.cat = e.target.value; draw(); });
  main.querySelector('.picker-only').addEventListener('change', (e) => { filter.only = e.target.checked; draw(); });
  main.querySelector('.pick-all').addEventListener('click', () => {
    const used = new Set(picked.map((p) => p.template_id));
    templates.filter((t) => !used.has(t.id) && matches(t)).forEach((t) => picked.push({ id: null, template_id: t.id, title: '', overrides: {} }));
    draw(); setDirty();
  });
  main.querySelector('.pick-none').addEventListener('click', () => {
    if (!picked.length) return;
    if (!confirm('เอา widget ทั้งหมดออกจาก dashboard นี้? (ยังไม่มีผลจนกว่าจะกดบันทึก)')) return;
    picked = [];
    open.clear();
    draw(); setDirty();
  });
  main.querySelector('.back-company').addEventListener('click', () => {
    if (!leavePicker()) return;
    pickerDirty = false;
    adminState.selected = isSuper() ? { type: 'company', id: companyId } : { type: 'my-dashboards', id: companyId };
    renderAdminMain();
  });
  main.querySelector('.picker-discard').addEventListener('click', () => {
    picked = JSON.parse(saved);
    open.clear();
    draw(); setDirty();
  });
  main.querySelector('.picker-preview').addEventListener('click', () => {
    if (!leavePicker()) return;
    pickerDirty = false;
    viewCompanyDashboards(companyId, dashboardId);
  });
  main.querySelector('.picker-save').addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';
    try {
      const items = picked.map((p) => ({ ...(p.id ? { id: p.id } : { template_id: p.template_id }), title: p.title, config_overrides: p.overrides }));
      const r = await api(`/api/admin/dashboards/${dashboardId}/layout`, { method: 'PUT', body: JSON.stringify({ items }) });
      picked = fromServer(r.widgets);
      saved = JSON.stringify(picked);
      open.clear();
      draw(); setDirty();
      main.querySelector('.picker-msg').textContent = 'บันทึกแล้ว';
      renderAdminCompanyList();
    } catch (err) {
      main.querySelector('.picker-msg').textContent = err.message;
    } finally {
      btn.textContent = 'บันทึก';
    }
  });

  draw();
  setDirty();
}

// ---------- widget catalog ----------
async function renderCatalog(main) {
  await loadTemplates();
  const meta = adminState.meta;
  main.innerHTML = `
    <div class="admin-head">
      <div>
        <h1 class="admin-h1">Widget Catalog</h1>
        <p class="muted">คลัง widget กลางที่ใช้ซ้ำได้ทุกบริษัท — แก้ template ที่นี่ มีผลกับทุก dashboard ที่ใช้ template นั้น</p>
      </div>
      <button type="button" class="btn small primary new-template">+ สร้าง template ใหม่</button>
    </div>
    <div class="template-editor"></div>
    <section class="admin-card">
      <div class="table-scroll">
        <table class="report-table catalog-table">
          <thead><tr><th>Template</th><th>หมวด</th><th>Report source</th><th>ประเภท</th><th class="num">ใช้อยู่</th><th></th></tr></thead>
          <tbody>${adminState.templates
            .map(
              (t) => `<tr class="${t.active ? '' : 'inactive-row'}">
                <td><strong>${esc(t.name)}</strong>${t.customized ? ' <span class="pill">แก้ไขแล้ว</span>' : ''}${t.active ? '' : ' <span class="pill">ปิดใช้งาน</span>'}<div class="meta">${esc(t.description || '')}</div></td>
                <td>${esc(t.category)}</td>
                <td>${esc(sourceLabel(t.report_source))}</td>
                <td>${esc(CHART_LABEL[t.chart_type] || t.chart_type)}</td>
                <td class="num">${t.usage_count}</td>
                <td class="nowrap">
                  <button type="button" class="btn small ghost edit-t" data-id="${t.id}">แก้ไข</button>
                  <button type="button" class="btn small ghost copy-t" data-id="${t.id}">ทำสำเนา</button>
                  <button type="button" class="btn small ghost toggle-t" data-id="${t.id}">${t.active ? 'ปิด' : 'เปิด'}</button>
                </td></tr>`
            )
            .join('')}</tbody>
        </table>
      </div>
    </section>`;

  const editor = main.querySelector('.template-editor');
  const openEditor = (tpl, mode) => {
    const cfg = tpl ? JSON.stringify(JSON.parse(tpl.default_config_json || '{}'), null, 2) : '{\n  "size": "half"\n}';
    editor.innerHTML = `
      <section class="admin-card editor-card">
        <h2>${mode === 'edit' ? `แก้ไข: ${esc(tpl.name)}` : 'Template ใหม่'}</h2>
        <form class="template-form">
          <div class="grid-3">
            <div class="field"><label>ชื่อ</label><input name="name" required value="${esc(tpl ? (mode === 'copy' ? `${tpl.name} (สำเนา)` : tpl.name) : '')}"></div>
            <div class="field"><label>หมวด</label><input name="category" value="${esc(tpl ? tpl.category : 'General')}"></div>
            <div class="field"><label>Report source</label><select name="report_source">${Object.entries(meta.report_sources)
              .map(([k, v]) => `<option value="${k}" ${tpl && tpl.report_source === k ? 'selected' : ''}>${esc(v.label)}</option>`)
              .join('')}</select></div>
            <div class="field"><label>ประเภท (renderer)</label><select name="chart_type">${meta.chart_types
              .map((c) => `<option value="${c}" ${tpl && tpl.chart_type === c ? 'selected' : ''}>${esc(CHART_LABEL[c] || c)}</option>`)
              .join('')}</select></div>
            <div class="field span-2"><label>คำอธิบาย</label><input name="description" value="${esc(tpl ? tpl.description || '' : '')}"></div>
          </div>
          <div class="field"><label>Default config (JSON)</label><textarea name="default_config" rows="12" spellcheck="false">${esc(cfg)}</textarea></div>
          <div class="form-msg"></div>
          <div class="inline-form">
            <button type="submit" class="btn small primary">บันทึก template</button>
            <button type="button" class="btn small ghost cancel-edit">ยกเลิก</button>
          </div>
        </form>
      </section>`;
    editor.querySelector('.cancel-edit').addEventListener('click', () => (editor.innerHTML = ''));
    editor.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = Object.fromEntries(new FormData(f).entries());
      try {
        JSON.parse(body.default_config);
      } catch {
        f.querySelector('.form-msg').innerHTML = '<div class="error-msg">Default config ไม่ใช่ JSON ที่ถูกต้อง</div>';
        return;
      }
      try {
        if (mode === 'edit') await api(`/api/admin/widget-templates/${tpl.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        else await api('/api/admin/widget-templates', { method: 'POST', body: JSON.stringify(body) });
        renderCatalog(main);
      } catch (err) {
        f.querySelector('.form-msg').innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    });
    editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const byId = (id) => adminState.templates.find((t) => t.id === Number(id));
  main.querySelector('.new-template').addEventListener('click', () => openEditor(null, 'new'));
  main.querySelectorAll('.edit-t').forEach((b) => b.addEventListener('click', () => openEditor(byId(b.dataset.id), 'edit')));
  main.querySelectorAll('.copy-t').forEach((b) => b.addEventListener('click', () => openEditor(byId(b.dataset.id), 'copy')));
  main.querySelectorAll('.toggle-t').forEach((b) =>
    b.addEventListener('click', async () => {
      const t = byId(b.dataset.id);
      await api(`/api/admin/widget-templates/${t.id}`, { method: 'PATCH', body: JSON.stringify({ active: !t.active }) });
      renderCatalog(main);
    })
  );
}


// Open the Admin Console straight on one of its pages (from the chat).
async function openAdminView(type) {
  await openAdminConsole();
  adminState.selected = { type };
  renderAdminMain();
}

// "คำถามจากแชท": what the "ถาม AI" chat could not answer or got a 👎 on, and
// the answers KSS teaches it. A taught answer is matched like the built-in FAQ.
async function renderAiQuestions(main, view = {}) {
  const status = view.status || 'open';
  main.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let m, taught;
  try {
    [m, taught] = await Promise.all([api(`/api/ai/misses?days=30&status=${status}`), api('/api/ai/taught')]);
  } catch (err) {
    main.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
    return;
  }
  const t = m.totals;
  const editing = taught.list.find((x) => x.id === view.editId) || null;
  const seed = view.seed || '';
  main.innerHTML = `
    <h1 class="admin-h1">คำถามจากแชท</h1>
    ${view.flash ? `<div class="ok-msg" role="status">${esc(view.flash)}</div>` : ''}
    <p class="muted">30 วันที่ผ่านมา: 👍 ${t.up} · 👎 ${t.down} · ตอบไม่ได้ ${t.miss} — เก็บเฉพาะข้อความคำถามที่ตัดอีเมลและเลขยาวออกแล้ว ไม่เก็บคำตอบที่มีตัวเลขของลูกค้า</p>
    <section class="admin-card gemini-card">
      <h2>การเชื่อมต่อ Gemini</h2>
      <p class="muted">แชทตอบจากคู่มือและตัวเลขบนหน้าก่อน ใช้ Gemini เฉพาะเรื่องที่สองอย่างนั้นตอบไม่ได้ คีย์เก็บใน Variables ของ Railway (GEMINI_API_KEY) ไม่แสดงที่นี่</p>
      <div class="row-actions"><button class="btn small primary" type="button" id="gem-test">ทดสอบการเชื่อมต่อ</button><span class="muted" id="gem-out" role="status"></span></div>
    </section>
    <section class="admin-card">
      <h2>${editing ? 'แก้คำตอบที่สอน' : 'สอนคำตอบใหม่'}</h2>
      <form class="taught-form">
        <div class="field"><label for="tf-q">คำถามที่ผู้ใช้อาจถาม (บรรทัดละ 1 แบบ ใส่หลายแบบได้)</label>
          <textarea id="tf-q" name="phrases" rows="3" maxlength="1000" required>${esc(editing ? editing.phrases.join('\n') : seed)}</textarea></div>
        <div class="field"><label for="tf-a">คำตอบ (ใช้ **ตัวหนา** และขึ้นบรรทัดใหม่ด้วย - ได้)</label>
          <textarea id="tf-a" name="answer" rows="5" maxlength="1500" required>${esc(editing ? editing.answer : '')}</textarea></div>
        <div class="row-actions">
          <button class="btn primary" type="submit">${editing ? 'บันทึกการแก้ไข' : 'สอนคำตอบนี้'}</button>
          ${editing ? '<button class="btn small ghost" type="button" data-act="cancel-edit">ยกเลิก</button>' : ''}
          <span class="muted taught-msg" role="status"></span>
        </div>
      </form>
    </section>
    <section class="admin-card">
      <h2>คำถามที่ต้องดู</h2>
      <div class="settings-tabs" role="tablist">
        <button type="button" class="settings-tab${status === 'open' ? ' on' : ''}" data-st="open">ยังไม่จัดการ</button>
        <button type="button" class="settings-tab${status === 'done' ? ' on' : ''}" data-st="done">จัดการแล้ว</button>
      </div>
      ${m.list.length ? `<table class="admin-table"><thead><tr><th>คำถาม</th><th>ประเภท</th><th>ครั้ง</th><th>บริษัท</th><th></th></tr></thead><tbody>
        ${m.list.map((x, i) => `<tr>
          <td>${esc(x.question)}${x.reasons ? `<div class="muted">เหตุผล: ${esc(x.reasons)}</div>` : ''}</td>
          <td>${x.kind === 'miss' ? 'ตอบไม่ได้' : '👎'}${{ data: ' <span class="muted">(จากตัวเลขหน้า)</span>', faq: ' <span class="muted">(คู่มือ)</span>', ai: ' <span class="muted">(AI)</span>' }[x.source] || ''}</td>
          <td>${x.n}</td><td class="muted">${esc(x.companies || '')}</td>
          <td class="row-actions">
            ${status === 'open' ? `<button class="btn small ghost" type="button" data-teach="${i}">สอนคำตอบ</button><button class="btn small ghost" type="button" data-done="${i}">เสร็จแล้ว</button>` : `<button class="btn small ghost" type="button" data-reopen="${i}">เปิดใหม่</button>`}
          </td></tr>`).join('')}
      </tbody></table>` : `<p class="muted">${status === 'open' ? 'ไม่มีคำถามค้าง' : 'ยังไม่มีรายการที่จัดการแล้ว'}</p>`}
    </section>
    <section class="admin-card">
      <h2>คำตอบที่สอนไว้ (${taught.list.length})</h2>
      ${taught.list.length ? `<table class="admin-table"><thead><tr><th>คำถาม</th><th>คำตอบ</th><th></th></tr></thead><tbody>
        ${taught.list.map((x) => `<tr${x.active ? '' : ' class="muted"'}><td>${x.phrases.map(esc).join('<br>')}</td><td>${esc(x.answer.replace(/\*\*/g, '').slice(0, 140))}${x.answer.length > 140 ? '…' : ''}</td>
          <td class="row-actions"><button class="btn small ghost" type="button" data-edit="${x.id}">แก้</button><button class="btn small ghost" type="button" data-toggle="${x.id}">${x.active ? 'ปิด' : 'เปิด'}</button><button class="btn small ghost" type="button" data-del="${x.id}">ลบ</button></td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">ยังไม่ได้สอนคำตอบ</p>'}
    </section>`;
  const reload = (v = {}) => renderAiQuestions(main, { status, ...v });
  if (view.seed || view.editId) {
    const f = main.querySelector('.taught-form');
    f.scrollIntoView({ block: 'start' });
    f.answer.focus();
  }
  main.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => renderAiQuestions(main, { status: b.dataset.st })));
  main.querySelectorAll('[data-teach]').forEach((b) => b.addEventListener('click', () => reload({ seed: m.list[b.dataset.teach].question, from: m.list[b.dataset.teach].question })));
  const mark = (i, st) => async () => { await api('/api/ai/misses/status', { method: 'POST', body: JSON.stringify({ question: m.list[i].question, status: st }) }); reload(); };
  main.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', mark(b.dataset.done, 'done')));
  main.querySelectorAll('[data-reopen]').forEach((b) => b.addEventListener('click', mark(b.dataset.reopen, 'open')));
  main.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => reload({ editId: Number(b.dataset.edit) })));
  main.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
    const x = taught.list.find((r) => r.id === Number(b.dataset.toggle));
    await api('/api/ai/taught', { method: 'POST', body: JSON.stringify({ id: x.id, phrases: x.phrases, answer: x.answer, active: !x.active }) });
    reload();
  }));
  main.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'กดอีกครั้งเพื่อลบ'; return; }
    await api(`/api/ai/taught/${b.dataset.del}`, { method: 'DELETE' });
    reload();
  }));
  main.querySelector('#gem-test').addEventListener('click', async (e) => {
    const out = main.querySelector('#gem-out');
    e.target.disabled = true;
    out.textContent = 'กำลังทดสอบ...';
    try {
      const r = await api('/api/ai/selftest', { method: 'POST' });
      const base = `รุ่น ${r.model} · ระดับ ${r.tier === 'paid' ? 'เสียเงิน (ใช้กับลูกค้าจริงได้)' : (r.free_real ? 'ฟรี (เปิดให้ลูกค้าจริงใช้ด้วย — Google อาจนำข้อมูลไปปรับปรุงผลิตภัณฑ์)' : 'ฟรี (ใช้ได้เฉพาะบริษัทเดโม)')} · จำกัด ${r.daily_limit} คำถาม/บริษัท/วัน`;
      out.textContent = r.ok ? `✅ เชื่อมต่อสำเร็จ (${r.ms} ms) · ${base}` : `❌ ${r.message} · ${base}`;
    } catch (err) {
      out.textContent = '❌ ' + err.message;
    }
    e.target.disabled = false;
  });
  const cancel = main.querySelector('[data-act="cancel-edit"]');
  if (cancel) cancel.addEventListener('click', () => reload());
  main.querySelector('.taught-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, msg = f.querySelector('.taught-msg');
    try {
      await api('/api/ai/taught', { method: 'POST', body: JSON.stringify({ id: editing ? editing.id : undefined, phrases: f.phrases.value, answer: f.answer.value }) });
      if (view.from) await api('/api/ai/misses/status', { method: 'POST', body: JSON.stringify({ question: view.from, status: 'done' }) });
      aiChat.taught = null;
      reload({ flash: editing ? 'บันทึกการแก้ไขแล้ว' : 'สอนคำตอบแล้ว' });
    } catch (err) {
      msg.textContent = err.message;
    }
  });
}

// ---------- marketing budget vs actual (lib/marketing.js) ----------
// Two standard files: monthly budget per channel, spend per channel (by day or by month).
// The file is read in this browser; only its table goes to the server, which checks the
// whole file first (preview), and saves nothing if one cell is bad.
const MARKETING_KINDS = {
  budget: { title: 'งบรายเดือน', cols: 'แถว = ช่องทาง · คอลัมน์ = เดือน (12 เดือน) · ช่องว่างหรือ "-" = ยังไม่กรอก', range: (o) => (o.budget.month_from ? `${o.budget.month_from.slice(0, 7)} – ${o.budget.month_to.slice(0, 7)}` : '–'), total: (o) => o.budget.total, rows: (o) => o.budget.rows },
  actual: { title: 'ยอดใช้จริง', cols: 'แถว = ช่องทาง · คอลัมน์ = วันที่ของเดือนที่เลือก (หรือเดือน ถ้าเลือกแบบรายเดือน) · ช่องว่างหรือ "-" = ยังไม่กรอก', range: (o) => (o.actual.date_from ? `${thDate(o.actual.date_from)} – ${thDate(o.actual.date_to)}` : '–'), total: (o) => o.actual.total, rows: (o) => o.actual.rows },
};
const mktMonthNow = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);

async function renderMarketingPanel(container, companyId, flash = '') {
  if (!container.innerHTML) container.innerHTML = '<p class="muted">กำลังโหลด...</p>';
  let o;
  try {
    o = await api(`/api/marketing/companies/${companyId}`);
  } catch (err) {
    container.innerHTML = `<div class="error-msg" role="alert">${esc(err.message)}</div>`;
    return;
  }
  const kindCard = (k) => {
    const d = MARKETING_KINDS[k];
    const isBudget = k === 'budget';
    return `<div class="marketing-kind" data-kind="${k}">
      <h3 class="pos-h3">${d.title}</h3>
      <p class="helper-text" style="margin-top:0;">${esc(d.cols)}</p>
      <div class="mkt-step"><span class="mkt-n">1</span><div>
        <div class="mkt-row">
          <label>${isBudget ? 'เดือนแรกของแม่แบบ' : 'เดือนของแม่แบบ'} <input type="month" class="tpl-month" value="${mktMonthNow()}" placeholder="${mktMonthNow()}" aria-label="${isBudget ? 'เดือนแรกของแม่แบบงบ' : 'เดือนของแม่แบบยอดใช้จริง'}"></label>
          ${isBudget ? '' : `<label>ยอดที่มี <select class="tpl-gran" aria-label="ความละเอียดของยอดใช้จริง"><option value="day">รายวัน (ทีละวัน)</option><option value="month">รายเดือน (ยอดรวมต่อเดือน กระจายเท่ากันทุกวัน)</option></select></label>`}
          <a class="btn small primary tpl-link" data-k="${k}" href="/api/marketing/template/${k}" download><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/></svg> ดาวน์โหลดแม่แบบ</a>
        </div>
        <p class="muted tpl-note" style="margin:6px 0 0;"></p>
        <p class="muted" style="margin:4px 0 0;"><a class="tpl-list" data-k="${k}" href="/api/marketing/template/${k}?layout=list" download>ดาวน์โหลดแบบรายการ (1 แถวต่อ 1 รายการ) แทน</a></p>
      </div></div>
      <div class="mkt-step"><span class="mkt-n">2</span><div>กรอกตัวเลขเป็นบาทใต้เดือน/วันที่ ปล่อยว่างถ้ายังไม่มี (ไม่ต้องใส่ 0) · แถวหรือคอลัมน์ "รวม" ใส่ไว้ได้ ระบบไม่อ่านเป็นข้อมูล</div></div>
      <div class="mkt-step"><span class="mkt-n">3</span><div>
        <form class="inline-form marketing-form">
          <input type="file" name="file" accept=".xlsx,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required aria-label="ไฟล์${esc(d.title)}">
          <button type="submit" class="btn small">ตรวจไฟล์ก่อนบันทึก</button>
        </form>
        <div class="mkt-opts">
          <label class="mkt-check"><input type="checkbox" name="vat"> ตัวเลขในไฟล์นี้รวม VAT แล้ว (ระบบหาร 1.07 เก็บเป็นยอดก่อน VAT)</label>
          <label class="mkt-year">ปีของหัวคอลัมน์ (กรอกเฉพาะเมื่อหัวคอลัมน์เป็น "ม.ค." "ก.พ." ที่ไม่มีปี) <input type="number" name="year" min="2000" max="2700" placeholder="เช่น 2026 หรือ 2569"></label>
        </div>
      </div></div>
      <div class="mkt-preview"></div>
      <p class="muted marketing-state">${d.rows(o) ? `ในระบบ: ${d.rows(o).toLocaleString('th-TH')} แถว · ${esc(d.range(o))} · รวม ${baht(d.total(o))} (ก่อน VAT)` : 'ยังไม่มีข้อมูล'}</p>
    </div>`;
  };
  const chOpts = o.channels.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  const bMonths = o.budget.months || [];
  const kindName = (u) => (u.kind === 'budget' ? 'งบรายเดือน' : u.note === 'รายเดือน' ? 'ยอดใช้จริงรายเดือน' : 'ยอดใช้จริงรายวัน');
  container.innerHTML = `
    <p class="helper-text" style="margin-top:0;">ข้อมูลการตลาดมี 2 ไฟล์: งบรายเดือน และยอดใช้จริง ทั้งคู่เป็นตารางแนวนอน (แถวละช่องทาง) เปิดแก้ใน Excel ได้ · ไฟล์ถูกอ่านในเครื่องของคุณ ระบบตรวจทั้งไฟล์และแสดงตัวอย่างก่อนบันทึก ถ้ามีช่องที่อ่านไม่ได้จะบอกว่าแถวและคอลัมน์ไหน และไม่บันทึกอะไรเลย · อัปโหลดซ้ำได้ ไม่นับซ้ำ: ข้อมูลเดือน/วันและช่องทางเดิมจะถูกแทนที่ · ช่องทางที่เขียนต่างกัน เช่น facebook และ Meta ระบบรวมให้เป็นช่องทางเดียว</p>
    <div class="marketing-msg" role="status">${flash}</div>
    <div class="marketing-kinds">${kindCard('budget')}${kindCard('actual')}</div>
    <h3 class="pos-h3">จัดการข้อมูลรายเดือน</h3>
    <div class="marketing-kinds">
      <div class="marketing-kind mkt-manage" data-act="copy">
        <h4 class="mkt-h4">คัดลอกงบจากเดือนก่อน</h4>
        <p class="helper-text" style="margin-top:0;">เติมงบเดือนใหม่จากเดือนที่มีอยู่ เฉพาะช่องทางที่เดือนนั้นยังไม่มีงบ แก้ตัวเลขทีหลังได้โดยอัปโหลดทับ</p>
        <div class="mkt-row">
          <label>จากเดือน <select name="from" ${bMonths.length ? '' : 'disabled'}>${bMonths.map((m) => `<option>${m}</option>`).join('') || '<option>ยังไม่มีงบ</option>'}</select></label>
          <label>ไปเดือน <input type="month" name="to" value="${mktMonthNow()}"></label>
          <button type="button" class="btn small mkt-copy-check" ${bMonths.length ? '' : 'disabled'}>ดูก่อนคัดลอก</button>
        </div>
        <div class="mkt-manage-out"></div>
      </div>
      <div class="marketing-kind mkt-manage" data-act="clear">
        <h4 class="mkt-h4">ล้างข้อมูลของเดือนหนึ่ง</h4>
        <p class="helper-text" style="margin-top:0;">ใช้เมื่ออัปโหลดผิดเดือนหรือช่องทาง ลบได้ทั้งเดือนหรือเฉพาะช่องทางเดียว</p>
        <div class="mkt-row">
          <label>ชนิด <select name="kind"><option value="budget">งบรายเดือน</option><option value="actual">ยอดใช้จริง</option></select></label>
          <label>เดือน <input type="month" name="month" value="${mktMonthNow()}"></label>
          <label>ช่องทาง <select name="channel"><option value="">ทุกช่องทาง</option>${chOpts}</select></label>
          <button type="button" class="btn small mkt-clear-check">ดูก่อนลบ</button>
        </div>
        <div class="mkt-manage-out"></div>
      </div>
    </div>
    ${
      o.uploads.length
        ? `<h3 class="pos-h3">ไฟล์ที่อัปโหลด</h3>
           <div class="table-scroll"><table class="mini-table mkt-uploads"><thead><tr><th>ชนิด</th><th>ไฟล์</th><th>ช่วง</th><th class="num">แถว</th><th class="num">รวม</th><th>อัปโหลดเมื่อ</th><th></th></tr></thead><tbody>${o.uploads
             .map(
               (u) => `<tr data-id="${u.id}"><td data-label="ชนิด">${esc(kindName(u))}</td><td data-label="ไฟล์">${esc(u.filename)}${u.vat_included ? ' <span class="muted">(ตัดVAT 7% แล้ว)</span>' : ''}</td>
                 <td data-label="ช่วง">${esc(u.kind === 'budget' || u.note === 'รายเดือน' ? `${(u.date_from || '').slice(0, 7)} – ${(u.date_to || '').slice(0, 7)}` : `${thDate(u.date_from)} – ${thDate(u.date_to)}`)}</td>
                 <td class="num" data-label="แถว">${Number(u.row_count).toLocaleString('th-TH')}</td><td class="num" data-label="รวม">${baht(u.total_amount)}</td>
                 <td data-label="อัปโหลดเมื่อ">${esc(fmtDateTime(u.created_at))}${u.uploaded_by_email ? `<br><span class="muted">${esc(u.uploaded_by_email)}</span>` : ''}</td>
                 <td><button type="button" class="btn small danger marketing-del" aria-label="ลบไฟล์ ${esc(u.filename)}">ลบ</button></td></tr>`
             )
             .join('')}</tbody></table></div>
           <p class="muted">ลบไฟล์ = ลบแถวที่ไฟล์นั้นเป็นคนบันทึกล่าสุดเท่านั้น</p>`
        : ''
    }`;
  const msg = (html) => {
    const el = container.querySelector('.marketing-msg');
    el.innerHTML = html;
    if (html && !/กำลังอ่านไฟล์/.test(html)) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  if (flash) container.querySelector('.marketing-msg').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const errBox = (err) => {
    const all = (err.data && err.data.details) || [];
    const det = all.slice(0, 20).map((d) => `<li>${d.row ? `แถว ${d.row}: ` : ''}${esc(d.message)}</li>`).join('');
    const more = all.length - 20 + ((err.data && err.data.overflow) || 0);
    return `<div class="error-msg" role="alert">${esc(err.message)}${det ? `<ul class="marketing-errors">${det}${more > 0 ? `<li>และอีก ${more} รายการ</li>` : ''}</ul>` : ''}</div>`;
  };

  // template download: month + (for actual) day/month spend
  container.querySelectorAll('.marketing-kind[data-kind]').forEach((box) => {
    const k = box.dataset.kind;
    const link = box.querySelector('.tpl-link');
    const input = box.querySelector('.tpl-month');
    const gran = box.querySelector('.tpl-gran');
    const note = box.querySelector('.tpl-note');
    const sync = () => {
      const v = input.value || '';
      const monthly = gran && gran.value === 'month';
      const q = k === 'budget' || monthly ? `from=${encodeURIComponent(v)}` : `month=${encodeURIComponent(v)}`;
      link.href = `/api/marketing/template/${k}?${q}${monthly ? '&granularity=month' : ''}`;
      note.textContent = !v ? 'เลือกเดือนก่อน' : k === 'budget' || monthly ? `ได้ไฟล์ที่มี 12 คอลัมน์ ตั้งแต่ ${v} ไปอีก 11 เดือน` : `ได้ไฟล์ที่มีทุกวันของเดือน ${v} (วันที่ 1 ถึงวันสุดท้ายของเดือน)`;
    };
    input.addEventListener('change', sync);
    if (gran) gran.addEventListener('change', sync);
    sync();
  });

  // check (dry run) -> preview -> save
  const previewHtml = (p) => {
    const unit = p.kind === 'budget' || p.monthly ? 'เดือน' : 'วัน';
    const chans = p.channels.map((c) => `<li>${c.renamed ? `${esc(c.raw.join(', '))} → <b>${esc(c.channel)}</b>` : `<b>${esc(c.channel)}</b>`}${c.is_new ? ' <span class="mkt-tag">ช่องทางใหม่</span>' : ''}</li>`).join('');
    const months = p.months.slice(0, 36).map((m) => `<tr><td>${esc(m.month)}</td><td class="num">${m.rows}</td><td class="num">${baht(m.total)}</td></tr>`).join('');
    return `<div class="mkt-pv"><p><b>ตรวจแล้ว ยังไม่ได้บันทึก</b> — อ่านได้ ${p.months.length} เดือน · ${p.channels.length} ช่องทาง · ${p.rows.toLocaleString('th-TH')} รายการ · รวม ${baht(p.total)}${p.vat_included ? ' (หลังตัด VAT 7%)' : ' (ถือเป็นยอดก่อน VAT)'}</p>
      ${p.warnings.length ? `<div class="warn-msg" role="status"><ul class="marketing-errors">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      <div class="mkt-pv-grid">
        <div><div class="muted">ช่องทางที่อ่านได้ (ชื่อในไฟล์ → ชื่อในระบบ)</div><ul class="mkt-list">${chans}</ul></div>
        <div class="table-scroll"><table class="mini-table"><thead><tr><th>${unit === 'เดือน' ? 'เดือน' : 'เดือน (ยอดรายวัน)'}</th><th class="num">รายการ</th><th class="num">รวม</th></tr></thead><tbody>${months}</tbody></table></div>
      </div>
      ${p.skipped.length ? `<p class="muted">คอลัมน์ที่ข้าม (ไม่มีตัวเลข): ${p.skipped.map(esc).join(', ')}</p>` : ''}
      <div class="mkt-row"><button type="button" class="btn small primary mkt-save">บันทึก</button><button type="button" class="btn small mkt-cancel">ยกเลิก</button></div></div>`;
  };
  container.querySelectorAll('.marketing-form').forEach((form) => {
    const box = form.closest('.marketing-kind');
    const kind = box.dataset.kind;
    const pv = box.querySelector('.mkt-preview');
    const clearPv = () => { pv.innerHTML = ''; };
    box.querySelectorAll('.mkt-opts input').forEach((i) => i.addEventListener('change', clearPv));
    form.file.addEventListener('change', clearPv);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = form.file.files[0];
      if (!file) return;
      pv.innerHTML = '';
      msg('<p class="muted">กำลังอ่านไฟล์...</p>');
      let table;
      try {
        const buf = await file.arrayBuffer();
        const isZip = new Uint8Array(buf)[0] === 0x50 && new Uint8Array(buf)[1] === 0x4b;
        if (!isZip && /\.xls$/i.test(file.name)) throw new Error('ไฟล์ .xls รุ่นเก่ายังไม่รองรับ — เปิดใน Excel แล้ว Save As เป็น .xlsx หรือ CSV');
        if (isZip) table = await FmhFile.readXlsx(buf);
        else {
          const text = PosParse.decode(buf);
          table = PosParse.parseCsv(text, PosParse.detectDelimiter(text));
        }
      } catch (err) {
        msg(`<div class="error-msg" role="alert">${esc(err.message)}</div>`);
        return;
      }
      const opts = box.querySelector('.mkt-opts');
      const body = { kind, filename: file.name, table, vat_included: opts.querySelector('[name=vat]').checked, year: Number(opts.querySelector('[name=year]').value) || undefined };
      const btn = form.querySelector('button');
      btn.disabled = true;
      const btnText = btn.textContent;
      btn.textContent = 'กำลังตรวจ...';
      try {
        const p = await api(`/api/marketing/companies/${companyId}/uploads`, { method: 'POST', body: JSON.stringify({ ...body, dry_run: true }) });
        msg('');
        pv.innerHTML = previewHtml(p);
        pv.querySelector('.mkt-cancel').addEventListener('click', () => { pv.innerHTML = ''; btn.disabled = false; });
        const save = pv.querySelector('.mkt-save');
        save.addEventListener('click', async () => {
          save.disabled = true;
          try {
            const r = await api(`/api/marketing/companies/${companyId}/uploads`, { method: 'POST', body: JSON.stringify(body) });
            renderMarketingPanel(container, companyId, `<div class="ok-msg">บันทึกแล้ว — อ่านได้ ${r.month_count} เดือน · ${r.channel_count} ช่องทาง · ${r.rows.toLocaleString('th-TH')} รายการ · รวม ${baht(r.total)}${r.replaced ? ` · แทนที่ข้อมูลเดิม ${r.replaced} รายการ` : ''} — Widget "การตลาด" ในคลัง Widget ใช้ข้อมูลนี้</div>`);
          } catch (err) {
            msg(errBox(err));
            save.disabled = false;
          }
        });
      } catch (err) {
        msg(errBox(err));
      }
      btn.disabled = false;
      btn.textContent = btnText;
    });
  });

  // copy budget / clear month: look first, then confirm
  const man = (act) => container.querySelector(`.mkt-manage[data-act="${act}"]`);
  const confirmBox = (out, text, label, run) => {
    out.innerHTML = `<div class="warn-msg" role="status">${text}</div><div class="mkt-row"><button type="button" class="btn small ${label.danger ? 'danger' : 'primary'} mkt-go">${label.go}</button><button type="button" class="btn small mkt-no">ยกเลิก</button></div>`;
    out.querySelector('.mkt-no').addEventListener('click', () => { out.innerHTML = ''; });
    out.querySelector('.mkt-go').addEventListener('click', async (e) => { e.target.disabled = true; await run(); });
  };
  const copyBox = man('copy');
  copyBox.querySelector('.mkt-copy-check').addEventListener('click', async () => {
    const out = copyBox.querySelector('.mkt-manage-out');
    const body = { from: copyBox.querySelector('[name=from]').value, to: copyBox.querySelector('[name=to]').value };
    try {
      const p = await api(`/api/marketing/companies/${companyId}/copy-budget`, { method: 'POST', body: JSON.stringify({ ...body, dry_run: true }) });
      if (!p.copied) { out.innerHTML = `<div class="warn-msg" role="status">เดือน ${esc(p.to)} มีงบครบทุกช่องทางของเดือน ${esc(p.from)} แล้ว ไม่มีอะไรให้คัดลอก</div>`; return; }
      confirmBox(out, `จะคัดลอกงบ ${p.copied} ช่องทาง (${p.channels.map(esc).join(', ')}) รวม ${baht(p.total)} จาก ${esc(p.from)} ไป ${esc(p.to)}${p.skipped ? ` · ข้าม ${p.skipped} ช่องทางที่เดือนนั้นมีงบอยู่แล้ว` : ''}`, { go: 'ยืนยันคัดลอก' }, async () => {
        try {
          await api(`/api/marketing/companies/${companyId}/copy-budget`, { method: 'POST', body: JSON.stringify(body) });
          renderMarketingPanel(container, companyId, `<div class="ok-msg">คัดลอกงบ ${p.copied} ช่องทางไปเดือน ${esc(p.to)} แล้ว</div>`);
        } catch (err) { msg(errBox(err)); }
      });
    } catch (err) { out.innerHTML = errBox(err); }
  });
  const clearBox = man('clear');
  clearBox.querySelector('.mkt-clear-check').addEventListener('click', async () => {
    const out = clearBox.querySelector('.mkt-manage-out');
    const body = { kind: clearBox.querySelector('[name=kind]').value, month: clearBox.querySelector('[name=month]').value, channel: clearBox.querySelector('[name=channel]').value || undefined };
    try {
      const p = await api(`/api/marketing/companies/${companyId}/clear`, { method: 'POST', body: JSON.stringify({ ...body, dry_run: true }) });
      if (!p.count) { out.innerHTML = `<div class="warn-msg" role="status">ไม่พบข้อมูล${body.kind === 'budget' ? 'งบ' : 'ยอดใช้จริง'}ของเดือน ${esc(p.month)}${p.channel ? ` ช่องทาง ${esc(p.channel)}` : ''}</div>`; return; }
      confirmBox(out, `จะลบ${body.kind === 'budget' ? 'งบ' : 'ยอดใช้จริง'} ${p.count} รายการ ของเดือน ${esc(p.month)}${p.channel ? ` ช่องทาง ${esc(p.channel)}` : ' ทุกช่องทาง'} — ลบแล้วกู้คืนไม่ได้ (ต้องอัปโหลดไฟล์ใหม่)`, { go: 'ยืนยันลบ', danger: true }, async () => {
        try {
          await api(`/api/marketing/companies/${companyId}/clear`, { method: 'POST', body: JSON.stringify(body) });
          renderMarketingPanel(container, companyId, `<div class="ok-msg">ลบข้อมูลเดือน ${esc(p.month)} แล้ว ${p.count} รายการ</div>`);
        } catch (err) { msg(errBox(err)); }
      });
    } catch (err) { out.innerHTML = errBox(err); }
  });

  container.querySelectorAll('.marketing-del').forEach((b) =>
    b.addEventListener('click', () => {
      const tr = b.closest('tr');
      const id = tr.dataset.id;
      const name = tr.querySelector('[data-label="ไฟล์"]').textContent.trim();
      const rowsN = tr.querySelector('[data-label="แถว"]').textContent.trim();
      msg('<div class="mkt-del-out"></div>');
      confirmBox(container.querySelector('.mkt-del-out'), `จะลบไฟล์ "${esc(name)}" (${esc(rowsN)} รายการ) — ลบเฉพาะข้อมูลที่ไฟล์นี้เป็นคนบันทึกล่าสุด ข้อมูลที่ไฟล์อื่นทับไปแล้วจะไม่หาย และกู้คืนไม่ได้`, { go: 'ยืนยันลบไฟล์', danger: true }, async () => {
        try {
          await api(`/api/marketing/companies/${companyId}/uploads/${id}`, { method: 'DELETE' });
          renderMarketingPanel(container, companyId, '<div class="ok-msg">ลบไฟล์แล้ว</div>');
        } catch (err) {
          msg(errBox(err));
        }
      });
      container.querySelector('.marketing-msg').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    })
  );
}
