/* Dashboard 2.0 settings (Notion "KSS Dashboard 2.0" items 24-27, 37):
   LINE groups and LINE cards, POS sales files with branch and menu matching,
   users, and company information. The POS panels are the current app's
   (public/admin.js), carried over as they are: users praised the matching.
   Loaded by public/v2.html; public/v2.js calls V2Settings.render(). */
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const baht = (n) => '฿' + Number(n || 0).toLocaleString((window.I18N ? I18N.locale() : 'th-TH'), { maximumFractionDigits: 0 });
  const thDate = (iso) => (iso ? new Date(String(iso).slice(0, 10) + 'T00:00:00').toLocaleDateString((window.I18N ? I18N.locale() : 'th-TH'), { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString((window.I18N ? I18N.locale() : 'th-TH'), { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');
  const POS_STATUS = { matched: 'จับคู่แล้ว', unmatched: 'ยังไม่จับคู่', ignored: 'ไม่คิดต้นทุน' };
  let ctx = null;
  let flashNext = '';      // message to show after navigating back to a list
  let menuDocWired = false; // the page-wide click that closes ⋯ menus is added once
  let closeMenusNow = null;
  // The current app's api(): body is already a JSON string.
  async function api(url, opts = {}) {
    const u = new URL(url, location.origin);
    if (ctx.isKss && ctx.companyId && !/\/companies\/\d+/.test(u.pathname)) u.searchParams.set('company_id', ctx.companyId);
    const res = await fetch(u, { credentials: 'same-origin', ...opts, headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'ทำรายการไม่สำเร็จ'); e.status = res.status; throw e; }
    return data;
  }
  const J = (o) => JSON.stringify(o);

  // ---------- carried over from public/admin.js ----------
  // FMH export files (history older than the API window) and FMH quota use, for the KSS admin pages.
const isoDaysAgo = (n) => {
  const d = new Date(Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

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
      ctx.confirmBox('ลบไฟล์นี้? ข้อมูลย้อนหลังของช่วงในไฟล์นี้จะหายจากแดชบอร์ด (ข้อมูลจาก API ไม่หาย)', async () => {
        try {
          await api(`/api/fmh-files/companies/${companyId}/uploads/${b.closest('tr').dataset.id}`, { method: 'DELETE' });
          renderFmhFilesPanel(container, companyId);
        } catch (err) {
          msg(`<div class="error-msg">${esc(err.message)}</div>`);
        }
      });
    })
  );
}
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
      <p class="helper-text" style="margin-top:0;">ใช้เทียบยอดที่ครัวกลางขายให้แต่ละสาขากับยอดขายหน้าร้านของสาขานั้น ระบบจับคู่จากชื่อหลังคำว่า "สาขา" ให้ก่อน (จับคู่แล้ว ${mapped} จาก ${o.customers.length})</p>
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
    const recipeOptions = o.fmh_menus.map((m) => `<option value="${esc(m.name)}">${esc(m.name)} (฿${Number(m.cost).toLocaleString((window.I18N ? I18N.locale() : 'th-TH'), { maximumFractionDigits: 2 })})</option>`).join('');
  
    container.innerHTML = `
      <p class="helper-text" style="margin-top:0;">สำหรับร้านที่ POS ไม่มี API (เช่น Foodstory): export ไฟล์ยอดขายรายบิลแบบละเอียดเป็น CSV แล้วอัปโหลดที่นี่ ระบบจับคู่ชื่อเมนูกับสูตรใน FMH เพื่อคิดต้นทุนและกำไรขั้นต้น ไฟล์ถูกอ่านในเครื่องของคุณ ส่งขึ้นระบบเฉพาะยอดรวมรายวันต่อเมนู — ชื่อลูกค้าและเบอร์โทรไม่ถูกส่ง</p>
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
                   <td class="num">${baht(m.net_sales)}<br><span class="muted">${Number(m.qty).toLocaleString((window.I18N ? I18N.locale() : 'th-TH'))} จาน</span></td>
                   <td>${
                     m.status === 'ignored'
                       ? '<span class="muted">ไม่ใช่อาหาร — ไม่คิดต้นทุน</span>'
                       : `<select class="pos-pick" aria-label="สูตรใน FMH"><option value="">— ${m.status === 'matched' ? 'เลิกจับคู่' : 'เลือกสูตร'} —</option>${recipeOptions}</select>
                          ${m.status === 'matched' && m.via === 'name' ? '<span class="muted pos-via">ชื่อตรงกัน</span>' : ''}
                          ${m.status === 'unmatched' && m.suggestion ? `<button type="button" class="btn small ghost pos-suggest" data-s="${esc(m.suggestion)}">ใช้ "${esc(m.suggestion)}"?</button>` : ''}`
                   }</td>
                   <td class="num">${m.unit_cost == null ? '–' : '฿' + Number(m.unit_cost).toLocaleString((window.I18N ? I18N.locale() : 'th-TH'), { maximumFractionDigits: 2 })}</td>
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
        const u = o.uploads.find((x) => String(x.id) === b.closest('tr').dataset.id) || {};
        // Say exactly what disappears: dates, branches and money (reviewer, Sukit 2026-12-20).
        ctx.confirmBox(`ลบไฟล์ "${u.filename || ''}"? ยอดขาย ${thDate(u.date_from)} – ${thDate(u.date_to)} ยอดสุทธิ ${baht(u.net_sales)}${u.branches ? ` ของสาขา ${u.branches}` : ''} จะหายจากแดชบอร์ด ถ้าต้องใช้อีกต้องอัปโหลดใหม่`, async () => {
          try {
            await api(`/api/pos/companies/${companyId}/uploads/${u.id}`, { method: 'DELETE' });
            renderPosPanel(container, companyId, view);
          } catch (err) {
            msg(`<div class="error-msg">${esc(err.message)}</div>`);
          }
        });
      })
    );
  
    container.querySelectorAll('.pos-del-profile').forEach((b) =>
      b.addEventListener('click', async () => {
        ctx.confirmBox('ลบรูปแบบไฟล์นี้? ไฟล์ที่อัปโหลดไปแล้วไม่หาย แต่ครั้งหน้าต้องจับคู่คอลัมน์ใหม่', async () => {
          try {
            await api(`/api/pos/companies/${companyId}/profiles/${b.closest('tr').dataset.pid}`, { method: 'DELETE' });
            renderPosPanel(container, companyId, view);
          } catch (err) {
            msg(`<div class="error-msg">${esc(err.message)}</div>`);
          }
        });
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
          `<div class="ok-msg">อัปโหลดแล้ว: ${esc(r.pos_name)} · ${esc(thDate(r.date_from))} – ${esc(thDate(r.date_to))} · ${st.lines.toLocaleString((window.I18N ? I18N.locale() : 'th-TH'))} รายการ · ${st.branches.map(esc).join(', ')} · ยอดสุทธิ ${baht(r.net_sales)}${r.replaced ? ' · แทนที่ข้อมูลเดิมของวันเดียวกันแล้ว' : ''}${st.skipped ? ` · ข้าม ${st.skipped} แถวที่ไม่ใช่รายการขาย` : ''}${saveAs ? ' · บันทึกรูปแบบไฟล์แล้ว ครั้งหน้าไม่ต้องจับคู่คอลัมน์อีก' : ''}</div>`
        );
      } catch (err) {
        step.innerHTML = `<div class="error-msg">${esc(err.message)}</div>`;
      }
    };
  
    const previewTable = (parsed) => `
      <div class="table-scroll"><table class="mini-table"><thead><tr><th>วันที่</th><th>สาขา</th><th>เมนู</th><th class="num">จำนวน</th><th class="num">ยอดสุทธิ</th></tr></thead><tbody>${parsed.rows
        .slice(0, 5)
        .map((r) => `<tr><td>${esc(thDate(r.sale_date))}</td><td>${esc(r.branch)}</td><td>${esc(r.menu_name)}</td><td class="num">${Number(r.qty).toLocaleString((window.I18N ? I18N.locale() : 'th-TH'))}</td><td class="num">${baht(r.net_sales)}</td></tr>`)
        .join('')}</tbody></table></div>`;
    const statsLine = (st) =>
      `${st.lines.toLocaleString((window.I18N ? I18N.locale() : 'th-TH'))} รายการ · ${st.menus} เมนู · ${st.branches.length} สาขา · ${esc(thDate(st.date_from))} – ${esc(thDate(st.date_to))} · ยอดสุทธิ ${baht(st.net_sales)}`;
  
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
          <p><strong>จับคู่คอลัมน์ของไฟล์</strong> · ${info.row_count.toLocaleString((window.I18N ? I18N.locale() : 'th-TH'))} แถว · ${header.length} คอลัมน์</p>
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
  

  // ---------- page ----------
  const SECTIONS = [
    { id: 'line', label: 'LINE', admin: true },
    { id: 'users', label: 'ผู้ใช้', admin: true },
    { id: 'company', label: 'ข้อมูลบริษัท', admin: false },
  ];
  async function render(main, c, section, sub) {
    ctx = c;
    ctx.setGuard(null);
    if (section === 'pos') return c.go('/v2/pos'); // POS has its own page now (Sukit 2026-12-21)
    const allowed = SECTIONS.filter((s) => !s.admin || c.isAdmin);
    const cur = allowed.find((s) => s.id === section) || allowed[0];
    main.innerHTML = `
      <div class="pagehead"><div><h1>ตั้งค่า</h1><p class="muted">${esc(c.companyName || '')}</p></div></div>
      <div class="settings">
        <nav class="snav" aria-label="หมวดตั้งค่า">${allowed.map((s) => `<a href="/v2/settings/${s.id}" data-link ${s.id === cur.id ? 'aria-current="page"' : ''}>${esc(s.label)}</a>`).join('')}</nav>
        <section class="sbody" id="sbody"><p class="muted">กำลังโหลด…</p></section>
      </div>`;
    const body = $('#sbody', main);
    body.onclick = null;
    try {
      if (cur.id === 'line') await renderLine(body, '', cur.id === section ? sub : null);
      else if (cur.id === 'pos') await renderPos(body);
      else if (cur.id === 'users') await renderUsers(body);
      else await renderCompany(body);
    } catch (e) { c.errorBox(body, e, () => render(main, c, cur.id)); }
  }

  // ---------- LINE: layer 1 = groups, layer 2 = which cards a group gets ----------
  async function renderLine(body, flash = '', groupId = null) {
    if (!flash && flashNext) { flash = flashNext; flashNext = ''; }
    const v = await api(`/api/line/companies/${ctx.companyId}`);
    if (groupId) {
      const g = (v.groups || []).find((x) => String(x.id) === String(groupId));
      if (g) return cardsPage(body, v, g);
      flash = 'ไม่พบกลุ่มนี้แล้ว';
    }
    // Each company uses its own OA only (Sukit 2026-12-20: there is no KSS central OA).
    const bot = (v.bots || []).find((b) => b.ready) || (v.bots || [])[0] || null;
    const ready = !!(bot && bot.ready);
    body.innerHTML = `
      <div class="sec-head"><div><h2>กลุ่ม LINE</h2><p class="muted">ข้อความจากแดชบอร์ดส่งเข้ากลุ่มเหล่านี้ทุกเช้า ผ่าน LINE OA ของบริษัท${bot && bot.display_name ? ` (${esc(bot.display_name)})` : ''}</p></div>
        <button type="button" class="btn primary" id="ln-add" ${ready ? '' : 'disabled'}>+ เพิ่มกลุ่ม</button></div>
      <div class="oa-box">${bot
        ? `<div><strong>LINE OA ของบริษัท</strong><p class="muted">${esc(bot.display_name || bot.name)}${bot.basic_id ? ` · ${esc(bot.basic_id)}` : ''} · ${ready ? 'เชื่อมแล้ว' : 'ปิดอยู่'}${bot.last_event_at ? ' · LINE ติดต่อเข้ามาล่าสุด ' + esc(fmtDateTime(bot.last_event_at)) : ' · LINE ยังไม่เคยติดต่อเข้ามา'}</p>${ctx.isKss && bot.webhook_url ? `<div class="hook"><label for="oa-hook">Webhook URL (วางใน LINE Developers › Messaging API › Webhook settings แล้วเปิด Use webhook)</label><div class="hook-row"><input id="oa-hook" readonly value="${esc(bot.webhook_url)}"><button type="button" class="btn small" id="oa-copy">คัดลอก</button></div></div>` : ''}</div>${ctx.isKss ? '<div class="oa-acts"><button type="button" class="btn small" id="oa-keys">เปลี่ยนคีย์</button><button type="button" class="btn danger small" id="oa-off">ถอน LINE</button></div>' : ''}`
        : `<div><strong>LINE OA ของบริษัท</strong><p class="muted">ยังไม่ได้เชื่อม ${ctx.isKss ? 'ใส่คีย์จาก LINE Developers เพื่อเชื่อม' : 'ทีม KSS จะเชื่อมให้ก่อนเริ่มใช้ ระหว่างนี้ระบบจะไม่ส่งข้อความใดๆ'}</p></div>${ctx.isKss ? '<button type="button" class="btn primary small" id="oa-on">เชื่อม LINE OA</button>' : ''}`}</div>
      ${flash ? `<p class="banner info" role="status">${esc(flash)}</p>` : ''}
      <ul class="ln-list">${(v.groups || []).map((g) => `
        <li class="ln-row" data-g="${g.id}">
          <span class="ln-icon" aria-hidden="true">LINE</span>
          <div class="ln-main"><strong>${esc(g.label || 'กลุ่ม')}</strong>
            <span class="muted">${g.members ? `${g.members} คน · ` : ''}${g.enabled ? 'ส่งอยู่' : 'หยุดส่งชั่วคราว'}${!g.watchers ? ` · ทุกการ์ด${g.numbers ? ' + ตัวเลขเมื่อวาน' : ''}` : g.watchers.length + (g.numbers ? 1 : 0) ? ` · การ์ด ${g.watchers.length + (g.numbers ? 1 : 0)} ใบ` : ''}${g.last_sent_at ? ' · ส่งล่าสุด ' + esc(fmtDateTime(g.last_sent_at)) : ''}</span></div>
          ${Array.isArray(g.watchers) && !g.watchers.length && !g.numbers ? `<a class="btn small warn-btn" href="/v2/settings/line/${g.id}" data-pick="${g.id}">ยังไม่ส่งอะไร · เลือกการ์ด</a>` : ''}
          <div class="menu-wrap"><button type="button" class="btn ghost small ln-more" aria-haspopup="menu" aria-expanded="false" aria-label="ตัวเลือกของกลุ่ม ${esc(g.label || '')}">⋯</button>
            <div class="menu" role="menu" hidden>
              <button role="menuitem" data-act="cards">ตั้งค่าการ์ดที่ส่ง</button>
              <button role="menuitem" data-act="test">ส่งข้อความทดสอบ</button>
              <button role="menuitem" data-act="pause">${g.enabled ? 'หยุดส่งชั่วคราว' : 'เปิดส่งอีกครั้ง'}</button>
              <button role="menuitem" data-act="remove" class="danger">เอากลุ่มออก</button>
            </div></div>
        </li>`).join('') || '<li class="empty">ยังไม่มีกลุ่ม กด "+ เพิ่มกลุ่ม" เพื่อเริ่ม</li>'}</ul>`;
    $('#ln-add', body).addEventListener('click', () => addGroup(body, v, bot));
    const on = $('#oa-on', body); if (on) on.addEventListener('click', () => connectOa(body));
    body.querySelectorAll('[data-pick]').forEach((x) => x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); ctx.go(`/v2/settings/line/${x.dataset.pick}`); }));
    const rk = $('#oa-keys', body); if (rk) rk.addEventListener('click', () => connectOa(body, true));
    const off = $('#oa-off', body); if (off) off.addEventListener('click', () => disconnectOa(body, v));
    const cp = $('#oa-copy', body);
    if (cp) cp.addEventListener('click', async () => {
      const inp = $('#oa-hook', body);
      try { await navigator.clipboard.writeText(inp.value); cp.textContent = 'คัดลอกแล้ว'; } catch (e) { inp.select(); cp.textContent = 'กด Ctrl/Cmd+C'; }
      setTimeout(() => { cp.textContent = 'คัดลอก'; }, 2000);
    });
    body.querySelectorAll('.ln-more').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = b.nextElementSibling; const open = m.hidden;
      body.querySelectorAll('.menu').forEach((x) => { x.hidden = true; x.previousElementSibling.setAttribute('aria-expanded', 'false'); });
      m.hidden = !open; b.setAttribute('aria-expanded', String(open));
      if (open) m.querySelector('button').focus();
    }));
    const closeMenus = () => body.querySelectorAll('.menu').forEach((x) => { x.hidden = true; x.previousElementSibling.setAttribute('aria-expanded', 'false'); });
    closeMenusNow = closeMenus;
    if (!menuDocWired) { menuDocWired = true; document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap') && closeMenusNow) closeMenusNow(); }); }
    body.querySelectorAll('.menu').forEach((m) => {
      const items = () => [...m.querySelectorAll('[role="menuitem"]')];
      m.addEventListener('keydown', (e) => {
        const list = items(); const i = list.indexOf(document.activeElement);
        if (e.key === 'Escape') { closeMenus(); m.previousElementSibling.focus(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
        else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
        else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
      });
      // Tab out of the menu closes it.
      m.closest('.menu-wrap').addEventListener('focusout', (e) => { if (!m.closest('.menu-wrap').contains(e.relatedTarget)) closeMenus(); });
    });
    // One handler per render (onclick replaces the last one), so menu actions keep working after other clicks.
    body.onclick = async (e) => {
      const a = e.target.closest('[data-act]'); if (!a) return;
      const g = (v.groups || []).find((x) => String(x.id) === a.closest('[data-g]').dataset.g);
      const base = `/api/line/companies/${ctx.companyId}/groups/${g.id}`;
      try {
        if (a.dataset.act === 'cards') return ctx.go(`/v2/settings/line/${g.id}`);
        if (a.dataset.act === 'test') {
          a.disabled = true; a.textContent = 'กำลังส่ง…';
          try { await api(base + '/test', { method: 'POST' }); } catch (err) { a.disabled = false; a.textContent = 'ส่งข้อความทดสอบ'; throw err; }
          await renderLine(body, `ส่งข้อความทดสอบเข้า "${g.label}" แล้ว`);
          const bn = body.querySelector('.banner.info'); if (bn) { bn.tabIndex = -1; bn.scrollIntoView({ block: 'center' }); bn.focus({ preventScroll: true }); }
          return;
        }
        if (a.dataset.act === 'pause') { await api(base, { method: 'PUT', body: J({ enabled: !g.enabled }) }); return renderLine(body, g.enabled ? `หยุดส่งเข้า "${g.label}" ชั่วคราวแล้ว` : `เปิดส่งเข้า "${g.label}" แล้ว`); }
        if (a.dataset.act === 'remove') {
          ctx.confirmBox(`เอากลุ่ม "${g.label}" ออก? ระบบจะหยุดส่งทันที ถ้าจะใช้อีกต้องเพิ่มกลุ่มใหม่`, async () => { await api(base, { method: 'DELETE' }); renderLine(body, `เอากลุ่ม "${g.label}" ออกแล้ว`); });
        }
      } catch (err) { ctx.errorBox(body, err, () => renderLine(body)); }
    };
  }

  // + เพิ่มกลุ่ม: add the OA to the group, type the code there, check.
  async function addGroup(body, v, bot) {
    let out;
    try { out = await api(`/api/line/companies/${ctx.companyId}/codes`, { method: 'POST', body: J({ bot_id: bot && bot.id }) }); } catch (e) { ctx.errorBox(body, e, () => renderLine(body)); return; }
    const code = (out.codes || []).slice(-1)[0] || {};
    const text = code.code || '';
    ctx.openModal('เพิ่มกลุ่ม LINE', `
      <ol class="steps">
        <li><strong>เพิ่ม LINE OA ของบริษัทเข้ากลุ่ม</strong><p class="muted">กลุ่มปกติ ไม่ใช่ OpenChat หรือแชทส่วนตัว${bot && bot.basic_id ? ` · ค้นหา ${esc(bot.basic_id)}` : ''}</p>${bot && bot.add_friend_url ? `<p><a href="${esc(bot.add_friend_url)}" target="_blank" rel="noopener">เพิ่มเพื่อน LINE OA</a></p>` : ''}</li>
        <li><strong>พิมพ์รหัสนี้ส่งในกลุ่ม</strong>
          <div class="codebox"><code id="ac-code">${esc(text)}</code><button type="button" class="btn small" id="ac-copy">คัดลอก</button></div>
          <p class="muted">รหัสใช้ได้ ${v.code_days || 3} วัน${code.expires ? ` (ถึง ${esc(fmtDateTime(code.expires))})` : ''}</p></li>
        <li><strong>เช็กการเชื่อมต่อ</strong><p><button type="button" class="btn primary" id="ac-check">เช็กเลย</button> <span id="ac-msg" role="status"></span></p></li>
      </ol>`);
    $('#ac-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(text); $('#ac-copy').textContent = 'คัดลอกแล้ว'; }
      catch { const r = document.createRange(); r.selectNodeContents($('#ac-code')); getSelection().removeAllRanges(); getSelection().addRange(r); }
    });
    // Check by itself every 4 s while the window is open, and at once when the person comes back from LINE.
    let done = false;
    const myMsg = $('#ac-msg'); // this window's own status line: a later window gets a new one
    const check = async (quiet) => {
      const msg = myMsg;
      if (!document.contains(msg) || done) return;
      try {
        const st = await api(`/api/line/companies/${ctx.companyId}/codes/${encodeURIComponent(code.code)}`);
        if (st.status === 'bound') { msg.textContent = `เชื่อมแล้ว${st.group && st.group.label ? `: ${st.group.label}` : ''}`; setTimeout(() => { ctx.closeModal(); if (st.group && st.group.id) ctx.go(`/v2/settings/line/${st.group.id}`); else renderLine(body, 'เพิ่มกลุ่มแล้ว เลือกการ์ดที่จะส่งได้ที่ปุ่ม ⋯ (ยังไม่ส่งการ์ดใดจนกว่าจะเลือก)'); }, 900); }
        else if (st.status === 'expired' || st.status === 'gone') msg.textContent = 'รหัสหมดอายุ ปิดหน้าต่างแล้วกด + เพิ่มกลุ่ม อีกครั้ง';
        else if (!quiet) msg.textContent = 'ยังไม่เชื่อม ตรวจว่าบอทอยู่ในกลุ่ม และพิมพ์ข้อความตรงทุกตัว แล้วกดเช็กอีกครั้ง';
        else msg.textContent = 'กำลังรอข้อความจากกลุ่ม…';
        if (st.status === 'bound' || st.status === 'expired' || st.status === 'gone') done = true;
      } catch (e) { if (!quiet) msg.textContent = 'เช็กไม่สำเร็จ ลองใหม่'; }
    };
    $('#ac-check').addEventListener('click', () => check(false));
    const timer = setInterval(() => { if (!document.contains(myMsg) || done) { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); return; } check(true); }, 4000);
    const onVis = () => { if (document.visibilityState === 'visible') check(true); };
    document.addEventListener('visibilitychange', onVis);
  }

  // KSS connects / disconnects the company's own OA (Notion 24). Keys go to the server once and are never shown again.
  function connectOa(body, change = false) {
    ctx.openModal(change ? 'เปลี่ยนคีย์ LINE OA' : 'เชื่อม LINE OA ของบริษัท', `
      <form id="oa-form" class="picker" novalidate>
        ${change ? '<p>ใช้เมื่อออก Channel access token ใหม่หรือคีย์เดิมหลุด ต้องเป็น OA เดิม กลุ่มที่ผูกไว้ใช้ต่อได้ ไม่ต้องผูกใหม่</p>' : ''}<ol class="steps">${change ? '' : '<li>ใน LINE Official Account Manager ของ OA ลูกค้า (manager.line.biz): ตั้งค่า › บัญชี เปิด "อนุญาตให้บัญชีเข้าร่วมแชทกลุ่ม" และ ตั้งค่า › การตอบกลับ ปิด "ข้อความตอบกลับอัตโนมัติ" และเปิด Webhook</li><li>ใน LINE Developers (developers.line.biz) ของ OA เดียวกัน: เปิดใช้ Messaging API แล้ว</li>'}<li>คัดลอก Channel secret (แท็บ Basic settings) และ Channel access token แบบ long-lived (แท็บ Messaging API กด Issue) มาวางด้านล่าง</li><li>กดเชื่อม ระบบตรวจคีย์และตั้ง webhook ให้เอง ถ้าตั้งไม่ผ่าน จะมี Webhook URL ให้คัดลอกไปวางเองในกล่อง LINE OA ของบริษัท</li></ol>
        <label for="oa-secret">Channel secret</label><input id="oa-secret" type="password" autocomplete="off" spellcheck="false" required>
        <label for="oa-token">Channel access token (long-lived)</label><input id="oa-token" type="password" autocomplete="off" spellcheck="false" required>
        <label class="check"><input type="checkbox" id="oa-show"> แสดงคีย์</label>
        ${change ? '' : '<label for="oa-friend">ลิงก์เพิ่มเพื่อน (ไม่บังคับ)</label><input id="oa-friend" placeholder="https://lin.ee/..." autocomplete="off">'}
        <p class="err" id="oa-err" role="alert"></p>
        <div class="edit-bar"><button class="btn primary" type="submit" id="oa-go">${change ? 'บันทึกคีย์ใหม่' : 'เชื่อม'}</button></div>
      </form>`);
    $('#oa-show').addEventListener('change', (e) => { ['#oa-secret', '#oa-token'].forEach((q) => { $(q).type = e.target.checked ? 'text' : 'password'; }); });
    $('#oa-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const secret = $('#oa-secret').value.trim(); const token = $('#oa-token').value.trim();
      if (!secret || !token) { $('#oa-err').textContent = 'ใส่ทั้ง Channel secret และ Channel access token'; return; }
      const go = $('#oa-go'); go.disabled = true; go.textContent = 'กำลังตรวจกับ LINE…';
      try {
        const fr = $('#oa-friend');
        const r = await api(`/api/line/companies/${ctx.companyId}/oa`, { method: change ? 'PUT' : 'POST', body: J({ channel_secret: secret, access_token: token, add_friend_url: (fr && fr.value.trim()) || undefined }) });
        ctx.closeModal();
        const w = r.webhook || {};
        const done = change ? 'บันทึกคีย์ใหม่แล้ว' : 'เชื่อม LINE OA แล้ว';
        renderLine(body, w.set && w.tested ? `${done} และ LINE เรียก webhook ได้${change ? '' : ' เพิ่มกลุ่มได้เลย'}` : `${done} แต่ ${w.detail || 'ตั้ง webhook ไม่สำเร็จ'} คัดลอก Webhook URL ด้านล่างไปวางใน LINE Developers แล้วเปิด Use webhook`);
      } catch (err) { $('#oa-err').textContent = err.message; go.disabled = false; go.textContent = change ? 'บันทึกคีย์ใหม่' : 'เชื่อม'; }
    });
  }
  function disconnectOa(body, v) {
    const n = (v.groups || []).length;
    ctx.openModal('ถอน LINE OA', `
      <form id="off-form" class="picker" novalidate>
        <p>ถอนแล้วระบบหยุดส่งทันที ลบคีย์ของ OA ที่เก็บไว้ เอากลุ่มที่ผูกออก${n ? ` (${n} กลุ่ม)` : ''} และยกเลิกรหัสที่ยังไม่ใช้ ถ้าจะใช้อีกต้องเชื่อมและเพิ่มกลุ่มใหม่ทั้งหมด</p>
        <p>LINE ไม่มีคำสั่งให้ปิด webhook จากภายนอก หลังถอนระบบจะไม่รับข้อความจาก OA นี้แล้ว ถ้าลูกค้าเลิกใช้ OA นี้กับแดชบอร์ด ให้ปิด Use webhook ใน LINE Developers ด้วย</p>
        <label for="off-type">พิมพ์ <strong>ถอน LINE</strong> เพื่อยืนยัน</label><input id="off-type" autocomplete="off">
        <p class="err" id="off-err" role="alert"></p>
        <div class="edit-bar"><button class="btn danger" type="submit">ถอน LINE</button></div>
      </form>`);
    $('#off-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if ($('#off-type').value.trim() !== 'ถอน LINE') { $('#off-err').textContent = 'พิมพ์ ถอน LINE ให้ตรง'; return; }
      try {
        await api(`/api/line/companies/${ctx.companyId}/oa`, { method: 'DELETE', body: J({ confirm: 'ถอน LINE' }) });
        ctx.closeModal();
        renderLine(body, 'ถอน LINE OA แล้ว ระบบหยุดส่งทุกอย่าง');
      } catch (err) { $('#off-err').textContent = err.message; }
    });
  }

  // Layer 2: one switch per LINE card for this group.
  function cardsPage(body, v, g) {
    // "ตัวเลขเมื่อวาน" is the group's daily numbers switch, shown as one more card.
    const NUM = { key: '__numbers', name: 'ตัวเลขเมื่อวาน (ยอดทั้งบริษัท)', about: { sees: 'ยอดซื้อ ยอดขาย และตัวเลขหลักของเมื่อวานทั้งบริษัท เทียบเฉลี่ย 7 วัน ส่งทุกเช้า', who: 'ผู้บริหาร (ไม่เหมาะกับกลุ่มสาขา เพราะเห็นยอดทุกสาขา)' } };
    const all = [...(v.watchers || []), NUM];
    const on = new Set(g.watchers || (v.watchers || []).map((w) => w.key));
    if (g.numbers) on.add(NUM.key);
    const start = new Set(on);
    const fresh = Array.isArray(g.watchers) && !g.watchers.length && !g.numbers;
    ctx.setGuard(() => all.some((w) => on.has(w.key) !== start.has(w.key)));
    let note = '';
    const draw = () => {
      const changed = all.filter((w) => on.has(w.key) !== start.has(w.key)).length;
      body.innerHTML = `
        <p><button type="button" class="linkbtn" id="cd-back">← กลุ่ม LINE</button></p>
        <div class="sec-head"><div><h2>การ์ดที่ส่งเข้า "${esc(g.label || 'กลุ่ม')}"</h2><p class="muted">เปิดเฉพาะการ์ดที่คนในกลุ่มนี้ต้องลงมือทำ</p>${fresh ? '<p class="banner info">กลุ่มนี้ยังไม่ได้เลือกการ์ด ระบบจะยังไม่ส่งการ์ดใดเข้ากลุ่มจนกว่าจะเปิดอย่างน้อยหนึ่งใบแล้วกดบันทึก</p>' : ''}</div>
          <div class="cd-acts"><button type="button" class="btn" id="cd-preview" ${on.size ? '' : 'disabled'} title="${on.size ? 'ส่งการ์ดตัวอย่างที่เลือกอยู่เข้ากลุ่มนี้ เพื่อดูหน้าตาจริงใน LINE' : 'เปิดอย่างน้อยหนึ่งการ์ดก่อน'}">ส่งตัวอย่างเข้ากลุ่ม</button>
          <button type="button" class="btn primary" id="cd-save" ${changed ? '' : 'disabled'}>บันทึก${changed ? ` (${changed})` : ''}</button></div></div>
        ${note ? `<p class="banner info" role="status" id="cd-note">${esc(note)}</p>` : ''}
        <ul class="cards-list">${all.map((w) => `
          <li class="cd-row"><div><strong>${esc(w.name)}</strong><p class="muted">${esc((w.about && w.about.sees) || '')}</p>${w.about && w.about.who ? `<p class="muted">เหมาะกับ: ${esc(w.about.who)}</p>` : ''}</div>
            <label class="switch"><input type="checkbox" role="switch" data-k="${esc(w.key)}" ${on.has(w.key) ? 'checked' : ''} aria-label="ส่ง ${esc(w.name)}"><span>${on.has(w.key) ? 'ส่ง' : 'ไม่ส่ง'}</span></label></li>`).join('')}</ul>`;
      $('#cd-back', body).addEventListener('click', () => ctx.go('/v2/settings/line'));
      body.querySelectorAll('[data-k]').forEach((x) => x.addEventListener('change', () => { if (x.checked) on.add(x.dataset.k); else on.delete(x.dataset.k); draw(); body.querySelector(`[data-k="${CSS.escape(x.dataset.k)}"]`).focus(); }));
      $('#cd-preview', body).addEventListener('click', () => {
        const keys = all.map((w) => w.key).filter((k) => on.has(k));
        if (!keys.length) return;
        ctx.confirmBox(`ส่งตัวอย่าง ${keys.length} การ์ดที่เลือกอยู่เข้ากลุ่ม "${g.label || 'กลุ่ม'}" ตอนนี้? การ์ดจะระบุว่าเป็นข้อมูลสมมติ และนับเป็นข้อความ LINE 1 ครั้งต่อสมาชิกในกลุ่ม`, async () => {
          const b = $('#cd-preview', body); if (b) { b.disabled = true; b.textContent = 'กำลังส่ง…'; }
          try {
            await api(`/api/line/companies/${ctx.companyId}/groups/${g.id}/preview`, { method: 'POST', body: J({ keys }) });
            note = `ส่งตัวอย่าง ${keys.length} การ์ดเข้า "${g.label || 'กลุ่ม'}" แล้ว เปิดดูใน LINE ได้เลย`;
          } catch (e) { note = `ส่งตัวอย่างไม่สำเร็จ: ${e.message}`; }
          draw();
          const n = body.querySelector('#cd-note'); if (n) { n.tabIndex = -1; n.focus({ preventScroll: false }); }
        });
      });
      $('#cd-save', body).addEventListener('click', async () => {
        try {
          let keys = all.map((w) => w.key).filter((k) => on.has(k));
          const numbers = keys.includes(NUM.key);
          keys = keys.filter((k) => k !== NUM.key);
          await api(`/api/line/companies/${ctx.companyId}/groups/${g.id}`, { method: 'PUT', body: J({ watchers: keys, numbers }) });
          // A card a group wants must be on for LINE company-wide, or it never goes out.
          const watch = {}; keys.forEach((k) => { watch[k] = { line: true }; });
          if (keys.length) await api(`/api/line/companies/${ctx.companyId}`, { method: 'PUT', body: J({ watch }) });
          ctx.setGuard(null);
          flashNext = keys.length || numbers ? `บันทึกการ์ดของ "${g.label}" แล้ว` : `บันทึกแล้ว "${g.label}" จะไม่ได้รับการ์ดใด`;
          ctx.go('/v2/settings/line');
        } catch (e) { ctx.errorBox(body, e, draw); }
      });
    };
    draw();
  }

  // ---------- POS ----------
  async function renderPos(body, ownPage = false) {
    body.innerHTML = `${ownPage ? '' : '<div class="sec-head"><div><h2>ยอดขายหน้าร้าน (POS)</h2><p class="muted">อัปโหลดไฟล์ยอดขาย แล้วจับคู่สาขาและเมนูกับ FMH ครั้งเดียว ระบบจำไว้ใช้กับไฟล์ต่อไป</p></div></div>'}
      <div id="pos-panel"></div><div id="ckb-panel" style="margin-top:24px"></div>`;
    await renderPosPanel($('#pos-panel', body), ctx.companyId);
    await renderCkBranchPanel($('#ckb-panel', body), ctx.companyId);
  }

  // Own page in the left rail (public/v2.js pagePos): room to grow the POS data tools later.
  async function renderPosPage(main, c) {
    ctx = c;
    ctx.setGuard(null);
    main.innerHTML = `
      <div class="pagehead"><div><h1>ยอดขายหน้าร้าน (POS)</h1><p class="muted">${esc(c.companyName || '')} · อัปโหลดไฟล์ยอดขาย แล้วจับคู่สาขาและเมนูกับ FMH ครั้งเดียว ระบบจำไว้ใช้กับไฟล์ต่อไป</p></div></div>
      <section class="sbody pos-page" id="sbody"><p class="muted">กำลังโหลด…</p></section>`;
    const body = $('#sbody', main);
    try {
      if (!c.isAdmin) { body.innerHTML = '<div class="empty"><p>หน้านี้สำหรับผู้ดูแลบริษัท</p></div>'; return; }
      await renderPos(body, true);
    } catch (e) { c.errorBox(body, e, () => renderPosPage(main, c)); }
  }

  // ---------- users ----------
  const ROLE = { company_admin: 'ผู้ดูแล', client: 'ผู้ดู' };
  async function renderUsers(body, flash = '') {
    const kssStaff = ctx.companyId === 'kss';
    const [u, br] = await Promise.all([api('/api/users'), api('/api/users/branches').catch(() => ({ branches: [] }))]);
    body.innerHTML = `
      <div class="sec-head"><div>${kssStaff ? '<h2>บัญชีทีม KSS</h2><p class="muted">ทีม KSS เห็นทุกบริษัทและเข้าเมนูผู้ดูแล KSS ได้</p>' : '<h2>ผู้ใช้</h2><p class="muted">ผู้ดูแลจัดการแดชบอร์ดและตั้งค่าได้ ผู้ดูเห็นแดชบอร์ดอย่างเดียว ถ้ากำหนดสาขา คนนั้นจะเห็นเฉพาะงานของสาขานั้น</p>'}</div>
        <button type="button" class="btn primary" id="us-add">+ เพิ่มผู้ใช้</button></div>
      ${flash ? `<p class="banner info" role="status">${esc(flash)}</p>` : ''}
      <div class="tablewrap"><table><thead><tr><th>ชื่อ</th><th>อีเมล</th><th>สิทธิ์</th><th>สาขา</th><th></th></tr></thead><tbody>${u.users.map((x) => `
        <tr data-u="${x.id}"><td>${esc(x.display_name)}</td><td>${esc(x.email)}</td>
        <td>${kssStaff ? 'ทีม KSS' : `<select data-role aria-label="สิทธิ์ของ ${esc(x.display_name)}" ${x.id === ctx.userId ? 'disabled' : ''}>${Object.entries(ROLE).map(([k, l]) => `<option value="${k}" ${x.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`}</td>
        <td>${kssStaff ? 'ทุกบริษัท' : `<button type="button" class="linkbtn" data-branch>${esc(branchText(x.home_branch))}</button>`}</td>
        <td class="row-acts"><button type="button" class="btn ghost small" data-reset>ตั้งรหัสผ่านใหม่</button>${x.id === ctx.userId ? '' : '<button type="button" class="btn ghost small danger" data-del>ลบ</button>'}</td></tr>`).join('')}</tbody></table></div>`;
    $('#us-add', body).addEventListener('click', () => userForm(body));
    body.querySelectorAll('[data-role]').forEach((s) => s.addEventListener('change', async () => {
      try { await api(`/api/users/${s.closest('tr').dataset.u}/role`, { method: 'PUT', body: J({ role: s.value }) }); renderUsers(body, 'เปลี่ยนสิทธิ์แล้ว'); } catch (e) { ctx.errorBox(body, e, () => renderUsers(body)); }
    }));
    body.querySelectorAll('[data-branch]').forEach((b) => b.addEventListener('click', () => {
      const x = u.users.find((y) => String(y.id) === b.closest('tr').dataset.u);
      const mine = parseBranches(x.home_branch);
      ctx.openModal(`สาขาของ ${x.display_name}`, `<form id="hb" class="picker"><p class="muted">ไม่เลือก = เห็นทุกสาขา</p><div class="chks">${br.branches.map((n) => `<label class="chk"><input type="checkbox" value="${esc(n)}" ${mine.includes(n) ? 'checked' : ''}> ${esc(n)}</label>`).join('') || '<span class="muted">ยังไม่มีรายชื่อสาขาจาก FMH</span>'}</div><p class="err" id="hb-err"></p><div class="edit-bar"><button class="btn primary" type="submit">บันทึก</button></div></form>`);
      $('#hb').addEventListener('submit', async (e) => {
        e.preventDefault();
        const list = [...document.querySelectorAll('#hb input:checked')].map((i) => i.value);
        try { await api(`/api/users/${x.id}/home-branch`, { method: 'PUT', body: J({ home_branches: list }) }); ctx.closeModal(); renderUsers(body, 'บันทึกสาขาแล้ว'); } catch (err) { $('#hb-err').textContent = err.message; }
      });
    }));
    body.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', () => {
      const id = b.closest('tr').dataset.u;
      ctx.openModal('ตั้งรหัสผ่านชั่วคราวใหม่', `<form id="rp" class="picker"><label for="rp-in">รหัสผ่านชั่วคราว (อย่างน้อย 8 ตัว)</label><input id="rp-in" type="text" minlength="8" autocomplete="new-password" required><p class="muted">ผู้ใช้ต้องเปลี่ยนรหัสผ่านเองเมื่อเข้าสู่ระบบครั้งถัดไป ส่งรหัสนี้ให้เขาทางช่องทางที่ปลอดภัย</p><p class="err" id="rp-err"></p><div class="edit-bar"><button class="btn primary" type="submit">บันทึก</button></div></form>`);
      $('#rp').addEventListener('submit', async (e) => {
        e.preventDefault();
        const p = $('#rp-in').value;
        if (p.length < 8) { $('#rp-err').textContent = 'รหัสผ่านต้องมีอย่างน้อย 8 ตัว'; return; }
        try { await api(`/api/users/${id}/reset-password`, { method: 'POST', body: J({ temp_password: p }) }); ctx.closeModal(); renderUsers(body, 'ตั้งรหัสผ่านชั่วคราวแล้ว'); } catch (err) { $('#rp-err').textContent = err.message; }
      });
    }));
    body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
      const x = u.users.find((y) => String(y.id) === b.closest('tr').dataset.u);
      ctx.confirmBox(`ลบผู้ใช้ ${x.display_name} (${x.email})? เขาจะเข้าสู่ระบบไม่ได้อีก`, async () => { await api(`/api/users/${x.id}`, { method: 'DELETE' }); renderUsers(body, 'ลบผู้ใช้แล้ว'); });
    }));
  }
  const parseBranches = (v) => { if (!v) return []; try { const a = JSON.parse(v); return Array.isArray(a) ? a : [String(v)]; } catch { return [String(v)]; } };
  const branchText = (v) => { const a = parseBranches(v); return a.length ? a.join(', ') : 'ทุกสาขา'; };
  function userForm(body) {
    ctx.openModal('เพิ่มผู้ใช้', `<form id="nu" class="picker" novalidate>
      <label for="nu-name">ชื่อ</label><input id="nu-name" required maxlength="100">
      <label for="nu-email">อีเมล</label><input id="nu-email" type="email" required>
      <label for="nu-role">สิทธิ์</label><select id="nu-role"><option value="client">ผู้ดู</option><option value="company_admin">ผู้ดูแล</option></select>
      <label for="nu-pass">รหัสผ่านชั่วคราว (อย่างน้อย 8 ตัว)</label><input id="nu-pass" type="text" minlength="8" autocomplete="new-password" required>
      <p class="muted">ส่งรหัสนี้ให้ผู้ใช้ทางช่องทางที่ปลอดภัย เขาต้องเปลี่ยนรหัสเองเมื่อเข้าสู่ระบบครั้งแรก</p>
      <p class="err" id="nu-err" role="alert"></p><div class="edit-bar"><button class="btn primary" type="submit">เพิ่มผู้ใช้</button></div></form>`);
    $('#nu').addEventListener('submit', async (e) => {
      e.preventDefault();
      const b = { display_name: $('#nu-name').value.trim(), email: $('#nu-email').value.trim(), role: $('#nu-role').value, temp_password: $('#nu-pass').value };
      if (!b.display_name || !/^\S+@\S+\.\S+$/.test(b.email)) { $('#nu-err').textContent = 'กรอกชื่อและอีเมลให้ถูกต้อง'; return; }
      if (b.temp_password.length < 8) { $('#nu-err').textContent = 'รหัสผ่านต้องมีอย่างน้อย 8 ตัว'; return; }
      try { await api('/api/users', { method: 'POST', body: J(b) }); ctx.closeModal(); renderUsers(body, `เพิ่ม ${b.display_name} แล้ว`); }
      catch (err) { $('#nu-err').textContent = err.status === 409 ? 'มีผู้ใช้อีเมลนี้อยู่แล้ว' : err.message; }
    });
  }

  // ---------- company (read only) ----------
  async function renderCompany(body) {
    const c = await api('/api/v2/company');
    const q = c.quota;
    body.innerHTML = `<div class="sec-head"><div><h2>ข้อมูลบริษัท</h2><p class="muted">ข้อมูลส่วนนี้ทีม KSS เป็นผู้ตั้งค่า ถ้าต้องการเปลี่ยน ติดต่อทีม KSS</p></div></div>
      <dl class="facts">
        <div><dt>ชื่อบริษัท</dt><dd>${esc(c.name)}</dd></div>
        <div><dt>รหัสบริษัท</dt><dd>${esc(c.code || '–')}</dd></div>
        <div><dt>การเชื่อม Food Market Hub</dt><dd>${c.data_source === 'demo' ? 'ใช้ข้อมูลตัวอย่าง' : c.fmh_connected ? 'เชื่อมแล้ว' : 'ยังไม่เชื่อม'}</dd></div>
        <div><dt>ดึงข้อมูลจาก FMH ล่าสุด</dt><dd>${esc(fmtDateTime(c.last_sync))}</dd></div>
        <div><dt>ยอดขาย POS มีถึงวันที่</dt><dd>${c.pos_through ? esc(thDate(c.pos_through)) + ` <span class="muted">(${c.pos_files} ไฟล์)</span>` : 'ยังไม่มีไฟล์ยอดขาย'}</dd></div>
        <div><dt>ดึงข้อมูลอัตโนมัติ</dt><dd>${esc({ all: 'ทุกคืน ตี 1', light: 'ทุกคืน (รายงานใหญ่สัปดาห์ละครั้ง)', off: 'ปิดอยู่' }[c.auto_sync_mode] || '–')}</dd></div>
        
        <div><dt>LINE OA</dt><dd>${c.line_ready ? 'เชื่อมแล้ว' : 'ยังไม่เชื่อม'}</dd></div>
      </dl>
      <div class="card qcard">${quotaBar(q)}</div>`;
  }

  // Render one settings section into a container (the KSS admin pages use these for any company).
  async function renderSection(body, c, id, sub) {
    ctx = c; ctx.setGuard && ctx.setGuard(null); body.onclick = null;
    try {
      if (id === 'line') await renderLine(body, '', sub || null);
      else if (id === 'pos') await renderPos(body);
      else if (id === 'users') await renderUsers(body);
      else if (id === 'files') {
        body.innerHTML = '<div id="ff-panel"></div><div id="usage-panel"></div>';
        await renderFmhFilesPanel($('#ff-panel', body), ctx.companyId);
        await renderUsage($('#usage-panel', body), ctx.companyId);
      } else await renderCompany(body);
    } catch (e) { c.errorBox(body, e, () => renderSection(body, c, id, sub)); }
  }
  // FMH monthly row quota as a usage bar (like Claude's usage limits): fills as rows are used,
  // amber from 70%, red from 90%. Also read by the KSS admin page.
  function quotaBar(q) {
    if (!q || !Number(q.limit)) return '<p class="muted">ยังไม่มีข้อมูลโควตา</p>';
    const L = (window.I18N ? I18N.locale() : 'th-TH'), n = (v) => Number(v).toLocaleString(L);
    const used = Math.max(0, Number(q.used) || 0), limit = Number(q.limit);
    const pct = Math.min(100, (used / limit) * 100), shown = used > 0 && pct < 1 ? '<1' : String(Math.round(pct));
    const lvl = pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : 'ok';
    const left = Math.max(0, limit - used);
    return `<div class="qbar ${lvl}"><div class="qbar-top"><strong>โควตา FMH เดือนนี้</strong><span>ใช้ไป ${shown}%</span></div>
      <div class="qbar-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}" aria-label="โควตา FMH เดือนนี้ ใช้ไป ${shown}%"><div class="qbar-fill" style="width:${pct}%"></div></div>
      <div class="qbar-sub muted small"><span>ใช้ ${n(used)} แถว</span><span>เหลือ ${n(left)} จาก ${n(limit)} แถว</span></div>
      ${lvl !== 'ok' ? `<p class="qbar-note small">${lvl === 'bad' ? 'โควตาใกล้หมด ติดต่อทีม KSS ก่อนดึงรายงานเพิ่ม' : 'ใช้ไปเกิน 70% แล้ว ควรเลี่ยงการดึงรายงานใหญ่ซ้ำ'}</p>` : ''}</div>`;
  }
  window.V2Settings = { render, renderSection, renderPosPage, quotaBar };
})();
