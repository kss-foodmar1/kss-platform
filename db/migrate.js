// Brings the database to the current multi-tenant, widget-based shape.
// Safe to re-run on every boot (it is — see the `start` script):
//
//   1. schema.sql — CREATE TABLE IF NOT EXISTS for every table (fresh DBs get
//      the final shape straight away; on existing DBs these are no-ops).
//   2. Upgrade steps for tables that pre-date multi-tenancy. Each step checks
//      information_schema first, so it only does anything the first time.
//      (MySQL 8 has no "ADD COLUMN IF NOT EXISTS", hence the checks.)
//   3. Sync the built-in Widget Catalog.
//   4. One-time legacy conversion: if the database has data from the old
//      single-tenant app, move all of it into a "Company #1" and turn the old
//      four fixed tabs into widget-based dashboards that look the same.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pool = require('./pool');
const { syncCatalog, addTemplatesToDashboard, LEGACY_DASHBOARD_WIDGETS } = require('../lib/widgetCatalog');

const LEGACY_COMPANY_NAME = 'Company #1 (ข้อมูลเดิม)';

async function columnInfo(table, column) {
  const [[row]] = await pool.query(
    `SELECT COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return row || null;
}

async function primaryKeyColumns(table) {
  const [rows] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
     ORDER BY ORDINAL_POSITION`,
    [table]
  );
  return rows.map((r) => r.COLUMN_NAME);
}

async function runSchemaFile() {
  const raw = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  // Strip full-line comments first, so a comment sitting right before a
  // statement doesn't cause the whole statement to be dropped.
  const sql = raw
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const statements = sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length);
  for (const stmt of statements) await pool.query(stmt);
  return statements.length;
}

async function upgradeUsers() {
  if (!(await columnInfo('users', 'language'))) {
    await pool.query(`ALTER TABLE users ADD COLUMN language ENUM('th','en') NOT NULL DEFAULT 'th'`);
    console.log('  users: added language');
  }
  if (!(await columnInfo('users', 'company_id'))) {
    await pool.query(`ALTER TABLE users ADD COLUMN company_id INT NULL, ADD INDEX idx_users_company (company_id)`);
    console.log('  users: added company_id');
  }
  const role = await columnInfo('users', 'role');
  if (role && !role.COLUMN_TYPE.includes('kss_superadmin')) {
    // Widen first so both old and new values are legal, remap, then narrow.
    await pool.query(
      `ALTER TABLE users MODIFY role ENUM('admin','client','kss_superadmin','company_admin') NOT NULL DEFAULT 'client'`
    );
    await pool.query(`UPDATE users SET role = 'kss_superadmin', company_id = NULL WHERE role = 'admin'`);
    await pool.query(
      `ALTER TABLE users MODIFY role ENUM('kss_superadmin','company_admin','client') NOT NULL DEFAULT 'client'`
    );
    console.log('  users: roles upgraded (admin -> kss_superadmin)');
  }
}

async function upgradeCardPayments() {
  // pay_method: 'promptpay' | 'card'; authorize_uri: a card charge waiting for
  // the cardholder's 3-D Secure step.
  if (!(await columnInfo('payments', 'pay_method'))) {
    await pool.query(`ALTER TABLE payments ADD COLUMN pay_method VARCHAR(10) NULL, ADD COLUMN authorize_uri TEXT NULL`);
  }
}

async function upgradeSelfServe() {
  // self_serve: signed up on the website (trial, self-pay, locks at the end).
  // data_purged_at: KSS cleared the data of a self-serve company locked too long.
  if (!(await columnInfo('companies', 'self_serve'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN self_serve BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN data_purged_at TIMESTAMP NULL`);
  }
}

async function upgradeLine() {
  // last_event_*: what the LINE webhook last did, so a silent bot can be diagnosed from Admin.
  if (!(await columnInfo('company_line', 'last_event_at'))) {
    await pool.query(`ALTER TABLE company_line ADD COLUMN last_event_at TIMESTAMP NULL, ADD COLUMN last_event_note VARCHAR(255) NULL`);
  }
  // watch_json: which alert widgets go to LINE, and their thresholds.
  if (!(await columnInfo('company_line', 'watch_json'))) {
    await pool.query(`ALTER TABLE company_line ADD COLUMN watch_json TEXT NULL`);
  }
}

async function upgradeCompanies() {
  if (!(await columnInfo('companies', 'auto_sync_mode'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN auto_sync_mode ENUM('all','light','off') NOT NULL DEFAULT 'all'`);
    console.log('  companies: added auto_sync_mode');
  }
  // Staging briefly had an on/off boolean; fold it into the mode.
  if (await columnInfo('companies', 'auto_sync')) {
    await pool.query(`UPDATE companies SET auto_sync_mode = 'off' WHERE auto_sync = FALSE`);
    await pool.query(`ALTER TABLE companies DROP COLUMN auto_sync`);
    console.log('  companies: auto_sync folded into auto_sync_mode');
  }
  if (!(await columnInfo('companies', 'data_source'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN data_source ENUM('fmh','demo') NOT NULL DEFAULT 'fmh'`);
    // The sales-demo company runs on generated data from now on: no FMH key,
    // no quota, every widget populated.
    const [r] = await pool.query(`UPDATE companies SET data_source = 'demo' WHERE status = 'demo'`);
    // Drop what was pulled from FMH so real and generated rows never mix
    // (incremental sync would otherwise merge new demo days into old FMH data).
    // The tables may not exist yet on a fresh database; schema.sql has run, so they do.
    for (const t of ['fmh_report_cache', 'fmh_cache_saved', 'fmh_sync_errors']) {
      try {
        await pool.query(`DELETE FROM ${t} WHERE company_id IN (SELECT id FROM companies WHERE data_source = 'demo')`);
      } catch (e) {
        /* pre-multi-tenant cache without company_id: nothing company-scoped to clear */
      }
    }
    console.log(`  companies: added data_source (${r.affectedRows} demo company switched to demo data)`);
  }
  if (!(await columnInfo('companies', 'subscription_ends_at'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN subscription_ends_at DATE NULL`);
    console.log('  companies: added subscription_ends_at');
  }
  // A short code that never changes (KSS-0007), so KSS can find a client
  // even after the client renames itself. Backfills any company without one.
  if (!(await columnInfo('companies', 'company_code'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN company_code VARCHAR(16) NULL, ADD UNIQUE KEY uq_company_code (company_code)`);
    console.log('  companies: added company_code');
  }
  await pool.query(`UPDATE companies SET company_code = CONCAT('KSS-', LPAD(id, 4, '0')) WHERE company_code IS NULL`);
  if (!(await columnInfo('companies', 'suspended_reason'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN suspended_reason VARCHAR(20) NULL`);
    console.log('  companies: added suspended_reason');
  }
  // What the first admin told us in the first-run questions (shape of the
  // business, role, interests): picks the starter pack, and tells KSS who the
  // customer is.
  if (!(await columnInfo('companies', 'onboarding_json'))) {
    await pool.query(`ALTER TABLE companies ADD COLUMN onboarding_json TEXT NULL`);
    console.log('  companies: added onboarding_json');
  }
}

// Which POS a file came from, once more than one POS can be uploaded.
async function upgradePos() {
  if (!(await columnInfo('pos_uploads', 'pos_name'))) {
    await pool.query(`ALTER TABLE pos_uploads ADD COLUMN pos_name VARCHAR(100) NOT NULL DEFAULT 'Foodstory'`);
    console.log('  pos_uploads: added pos_name');
  }
  if (!(await columnInfo('pos_sales_daily', 'pos_system'))) {
    await pool.query(`ALTER TABLE pos_sales_daily ADD COLUMN pos_system VARCHAR(100) NOT NULL DEFAULT 'Foodstory'`);
    console.log('  pos_sales_daily: added pos_system');
  }
}

// Read state for the "what's new" bell, and the first posts.
async function upgradeAnnouncements() {
  if (!(await columnInfo('users', 'announcements_seen_at'))) {
    await pool.query(`ALTER TABLE users ADD COLUMN announcements_seen_at DATETIME NULL`);
    console.log('  users: added announcements_seen_at');
  }
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM announcements`);
  if (n) return;
  const posts = [
    {
      at: '2026-10-06 09:00:00', audience: 'all',
      title: 'Widget ใหม่ 9 ตัว: ต้นทุนจากยอดขาย POS',
      body: 'ร้านที่ใช้ Foodstory หรือ POS ที่ไม่มี API ดู COGS และกำไรขั้นต้นรายเมนูได้แล้ว โดยอัปโหลดไฟล์ยอดขายจาก POS ระบบจับคู่ชื่อเมนูกับสูตรใน FMH ให้ Admin ของบริษัทอัปโหลดไฟล์ได้ที่ ✎ จัดการ Dashboard → ยอดขาย POS แล้วเลือก widget หมวด "ต้นทุนจากยอดขาย POS" ใส่ dashboard',
      title_en: '9 new widgets: cost from POS sales',
      body_en: 'Restaurants on Foodstory or any POS without an API can now see COGS and gross margin per menu by uploading the POS sales file; menu names are matched to FMH recipes. Company admins upload under ✎ Manage dashboards → POS sales, then add widgets from the "Cost from POS sales" category.',
      keys: ['pos_cogs_kpi', 'pos_cogs_trend', 'pos_menu_margin', 'pos_low_margin', 'pos_menu_gp', 'pos_branch_cogs', 'pos_category_mix', 'pos_unmatched', 'pos_gm_recipe_vs_purchase'],
    },
    {
      at: null, audience: 'admins',
      title: 'แก้ชื่อบริษัทได้เอง',
      body: 'Admin ของบริษัทแก้ชื่อบริษัทได้ที่ ✎ จัดการ Dashboard → ข้อมูลบริษัท รหัสบริษัท (KSS-…) ไม่เปลี่ยน ใช้อ้างอิงเวลาติดต่อทีม KSS',
      title_en: 'Rename your company yourself',
      body_en: 'Company admins can change the company name under ✎ Manage dashboards → Company details. The company code (KSS-…) stays the same — quote it when you contact KSS.',
      keys: [],
    },
  ];
  for (const p of posts) {
    await pool.query(
      `INSERT INTO announcements (title, body, title_en, body_en, audience, template_keys, published_at) VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, NOW()))`,
      [p.title, p.body, p.title_en, p.body_en, p.audience, JSON.stringify(p.keys), p.at]
    );
  }
  console.log(`  announcements: added ${posts.length} first posts`);
}

async function upgradeDashboards() {
  if (!(await columnInfo('dashboards', 'company_id'))) {
    await pool.query(`ALTER TABLE dashboards ADD COLUMN company_id INT NULL, ADD INDEX idx_dashboards_company (company_id)`);
    console.log('  dashboards: added company_id');
  }
  if (!(await columnInfo('dashboards', 'description'))) {
    await pool.query(`ALTER TABLE dashboards ADD COLUMN description VARCHAR(500) NULL`);
  }
  if (!(await columnInfo('dashboards', 'created_at'))) {
    await pool.query(`ALTER TABLE dashboards ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
  }
  // The old global catalog had dashboard_key UNIQUE NOT NULL. Dashboards are
  // per-company now, so the key is legacy-only: drop its uniqueness and make
  // it optional (kept, not dropped, so the legacy conversion can read it).
  const key = await columnInfo('dashboards', 'dashboard_key');
  if (key) {
    const [idx] = await pool.query(
      `SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dashboards'
         AND COLUMN_NAME = 'dashboard_key' AND NON_UNIQUE = 0`
    );
    for (const { INDEX_NAME } of idx) {
      await pool.query(`ALTER TABLE dashboards DROP INDEX \`${INDEX_NAME}\``);
      console.log(`  dashboards: dropped unique index ${INDEX_NAME}`);
    }
    if (key.IS_NULLABLE === 'NO') {
      await pool.query(`ALTER TABLE dashboards MODIFY dashboard_key VARCHAR(50) NULL`);
    }
  }
}

async function upgradeCache() {
  if (!(await columnInfo('fmh_report_cache', 'company_id'))) {
    // 0 = "belongs to the legacy company", reassigned in convertLegacyData().
    await pool.query(`ALTER TABLE fmh_report_cache ADD COLUMN company_id INT NOT NULL DEFAULT 0 FIRST`);
    console.log('  fmh_report_cache: added company_id');
  }
  const pk = await primaryKeyColumns('fmh_report_cache');
  if (pk.join(',') !== 'company_id,cache_key') {
    await pool.query(`ALTER TABLE fmh_report_cache DROP PRIMARY KEY, ADD PRIMARY KEY (company_id, cache_key)`);
    console.log('  fmh_report_cache: primary key is now (company_id, cache_key)');
  }
}

async function convertLegacyData() {
  const [[{ orphanUsers }]] = await pool.query(
    `SELECT COUNT(*) AS orphanUsers FROM users WHERE role <> 'kss_superadmin' AND company_id IS NULL`
  );
  const [[{ orphanDashboards }]] = await pool.query(
    `SELECT COUNT(*) AS orphanDashboards FROM dashboards WHERE company_id IS NULL`
  );
  const [[{ orphanCache }]] = await pool.query(
    `SELECT COUNT(*) AS orphanCache FROM fmh_report_cache WHERE company_id = 0`
  );
  if (!orphanUsers && !orphanDashboards && !orphanCache) return;

  console.log('  Legacy single-tenant data found — moving it into a Company #1...');
  let [[company]] = await pool.query(`SELECT id FROM companies WHERE name = ?`, [LEGACY_COMPANY_NAME]);
  if (!company) {
    const [res] = await pool.query(`INSERT INTO companies (name, status) VALUES (?, 'active')`, [LEGACY_COMPANY_NAME]);
    company = { id: res.insertId };
  }
  const companyId = company.id;

  // The single platform-wide FMH key becomes Company #1's key.
  const [[setting]] = await pool.query(`SELECT setting_value, updated_at FROM app_settings WHERE setting_key = 'fmh_api_key'`);
  if (setting) {
    await pool.query(
      `UPDATE companies SET fmh_api_key_enc = ?, fmh_key_updated_at = ? WHERE id = ? AND fmh_api_key_enc IS NULL`,
      [setting.setting_value, setting.updated_at, companyId]
    );
    await pool.query(`DELETE FROM app_settings WHERE setting_key = 'fmh_api_key'`);
  }

  await pool.query(
    `UPDATE users SET company_id = ? WHERE role <> 'kss_superadmin' AND company_id IS NULL`,
    [companyId]
  );
  await pool.query(`UPDATE fmh_report_cache SET company_id = ? WHERE company_id = 0`, [companyId]);

  // Old fixed tabs -> this company's dashboards, each rebuilt from catalog
  // widgets that reproduce what the tab used to show. Their ids don't change,
  // so existing per-user tab access keeps working untouched.
  const hasKey = await columnInfo('dashboards', 'dashboard_key');
  const [legacy] = await pool.query(
    `SELECT id${hasKey ? ', dashboard_key' : ''} FROM dashboards WHERE company_id IS NULL`
  );
  for (const d of legacy) {
    await pool.query(`UPDATE dashboards SET company_id = ? WHERE id = ?`, [companyId, d.id]);
    const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM dashboard_widgets WHERE dashboard_id = ?`, [d.id]);
    const templateKeys = LEGACY_DASHBOARD_WIDGETS[d.dashboard_key];
    if (!n && templateKeys) await addTemplatesToDashboard(pool, d.id, templateKeys);
  }
  console.log(
    `  Company #1 (id ${companyId}): ${orphanUsers} users, ${legacy.length} dashboards, ${orphanCache} cached reports moved.`
  );
}

// The old `reports` table was the fixed tab -> report catalog (config only, no
// client data). It's fully replaced by dashboard_widgets, and its foreign key
// into dashboards would block deleting a converted dashboard — so drop it
// once every dashboard belongs to a company.
async function dropLegacyReportsTable() {
  const [[t]] = await pool.query(
    `SELECT 1 AS present FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reports'`
  );
  if (!t) return;
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM dashboards WHERE company_id IS NULL`);
  if (n) return;
  // Renamed, not dropped: keeps the old per-report data recoverable.
  await pool.query(`DROP TABLE IF EXISTS reports_legacy_backup`);
  await pool.query(`RENAME TABLE reports TO reports_legacy_backup`);
  console.log('  renamed legacy reports table -> reports_legacy_backup');
}

async function upgradeAiFeedback() {
  // ai_feedback shipped first without these (a 👎 reason, and a "handled" mark).
  if (!(await columnInfo('ai_feedback', 'reason'))) {
    await pool.query(`ALTER TABLE ai_feedback ADD COLUMN reason VARCHAR(30) NULL, ADD COLUMN status ENUM('open','done') NOT NULL DEFAULT 'open'`);
    console.log('  ai_feedback: added reason, status');
  }
}

async function upgradeSupportKinds() {
  // "อยากเห็นข้อมูลเพิ่ม" (wish) and "ความเห็น" (feedback) joined the support kinds.
  const ci = await columnInfo('support_requests', 'kind');
  if (ci && !/'wish'/.test(ci.COLUMN_TYPE)) {
    await pool.query(`ALTER TABLE support_requests MODIFY kind ENUM('data','connect','howto','billing','other','wish','feedback') NOT NULL DEFAULT 'other'`);
    console.log('  support_requests: added kinds wish, feedback');
  }
  // the bell lights up when KSS answers: a reply the customer has not opened yet
  if (!(await columnInfo('support_requests', 'reply_unseen'))) {
    await pool.query(`ALTER TABLE support_requests ADD COLUMN reply_unseen BOOLEAN NOT NULL DEFAULT FALSE`);
    console.log('  support_requests: added reply_unseen');
  }
}

async function upgradeMarketing() {
  // each upload remembers whether its amounts included VAT (stored ex-VAT: divided by 1.07)
  if (!(await columnInfo('marketing_uploads', 'vat_included'))) {
    await pool.query(`ALTER TABLE marketing_uploads ADD COLUMN vat_included BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN note VARCHAR(255) NOT NULL DEFAULT ''`);
    console.log('  marketing_uploads: added vat_included, note');
  }
}

async function upgradeLineQuota() {
  // LINE counts a group push once per member, against the OA's monthly quota: track what we used.
  if (!(await columnInfo('company_line', 'quota_used'))) {
    await pool.query(`ALTER TABLE company_line ADD COLUMN quota_month CHAR(7) NULL, ADD COLUMN quota_used INT NOT NULL DEFAULT 0, ADD COLUMN monthly_quota INT NOT NULL DEFAULT 300, ADD COLUMN members INT NULL`);
    console.log('  company_line: added quota columns');
  }
}

async function upgradeLineSummary() {
  // Once-a-day numbers: remember the last day they went out.
  if (!(await columnInfo('company_line', 'summary_day'))) {
    await pool.query(`ALTER TABLE company_line ADD COLUMN summary_day CHAR(10) NULL`);
    console.log('  company_line: added summary_day');
  }
  if (!(await columnInfo('company_line', 'mode'))) {
    await pool.query(`ALTER TABLE company_line ADD COLUMN mode VARCHAR(8) NOT NULL DEFAULT 'own', ADD COLUMN bind_code VARCHAR(16) NULL, ADD COLUMN bind_code_expires TIMESTAMP NULL, ADD INDEX idx_company_line_group (group_id), ADD INDEX idx_company_line_code (bind_code)`);
    console.log('  company_line: added shared-OA columns');
  }
}

async function upgradeLineGroups() {
  // LINE moved from "one company = one OA = one group" to a registry of KSS-owned bots and any
  // number of groups per company (lib/lineBots.js, lib/lineGroups.js). Idempotent: the central bot
  // row is created once; each old binding becomes a group row once (the unique key stops repeats).
  const crypto = require('crypto');
  const [qs] = await pool.query(`SHOW COLUMNS FROM line_bots LIKE 'quota_set'`);
  if (!qs.length) { await pool.query(`ALTER TABLE line_bots ADD COLUMN quota_set BOOLEAN NOT NULL DEFAULT FALSE`); console.log('  line_bots: added quota_set'); }
  const [af] = await pool.query(`SHOW COLUMNS FROM line_bots LIKE 'add_friend_url'`);
  if (!af.length) { await pool.query(`ALTER TABLE line_bots ADD COLUMN add_friend_url VARCHAR(255) NULL`); console.log('  line_bots: added add_friend_url'); }
  for (const [col, def] of [['basic_id', 'VARCHAR(40) NULL'], ['display_name', 'VARCHAR(120) NULL'], ['info_at', 'TIMESTAMP NULL']]) {
    const [c] = await pool.query(`SHOW COLUMNS FROM line_bots LIKE ?`, [col]);
    if (!c.length) { await pool.query(`ALTER TABLE line_bots ADD COLUMN ${col} ${def}`); console.log(`  line_bots: added ${col}`); }
  }
  for (const [col, def] of [['used_group_id', 'INT NULL'], ['used_at', 'TIMESTAMP NULL']]) {
    const [c] = await pool.query(`SHOW COLUMNS FROM line_bind_codes LIKE ?`, [col]);
    if (!c.length) { await pool.query(`ALTER TABLE line_bind_codes ADD COLUMN ${col} ${def}`); console.log(`  line_bind_codes: added ${col}`); }
  }
  let [[central]] = await pool.query(`SELECT id FROM line_bots WHERE kind = 'central' LIMIT 1`);
  if (!central) {
    const [r] = await pool.query(`INSERT INTO line_bots (kind, name, webhook_key, monthly_quota) VALUES ('central', 'KSS (OA กลาง)', ?, 300)`, [crypto.randomBytes(18).toString('hex')]);
    central = { id: r.insertId };
    console.log('  line_bots: created the central bot row');
  }
  const month = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
  const [old] = await pool.query(`SELECT * FROM company_line WHERE mode = 'own' AND channel_secret_enc IS NOT NULL AND access_token_enc IS NOT NULL OR group_id IS NOT NULL`);
  let moved = 0;
  for (const r of old) {
    let botId = central.id;
    if (r.mode !== 'shared') {
      // The company's own OA: its keys and its webhook address move to a bot KSS now owns.
      const [[b]] = await pool.query(`SELECT id FROM line_bots WHERE webhook_key = ?`, [r.webhook_key]);
      if (b) botId = b.id;
      else if (r.channel_secret_enc && r.access_token_enc) {
        const [ins] = await pool.query(
          `INSERT INTO line_bots (kind, company_id, name, channel_secret_enc, access_token_enc, webhook_key, monthly_quota) VALUES ('special', ?, 'OA ของบริษัท (ย้ายจากระบบเดิม)', ?, ?, ?, ?)`,
          [r.company_id, r.channel_secret_enc, r.access_token_enc, r.webhook_key, r.monthly_quota || 300]);
        botId = ins.insertId;
      } else continue;
    }
    // The old columns are not read any more; clearing them makes this a one-time move, so a bot or
    // group KSS deleted later is not recreated on the next boot.
    await pool.query(`UPDATE company_line SET group_id = NULL, channel_secret_enc = NULL, access_token_enc = NULL WHERE company_id = ?`, [r.company_id]);
    if (!r.group_id) continue;
    const [g] = await pool.query(
      `INSERT IGNORE INTO line_groups (company_id, bot_id, group_id, label, members, summary_day, last_sent_at) VALUES (?, ?, ?, 'กลุ่มผู้บริหาร', ?, ?, ?)`,
      [r.company_id, botId, r.group_id, r.members || null, r.summary_day || null, r.last_sent_at || null]);
    if (!g.affectedRows) continue;
    moved++;
    // What the old group had already been told, and this month's count, carry over.
    await pool.query(
      `INSERT IGNORE INTO line_group_sent (line_group_id, watcher, finding_key, sig, sent_on)
       SELECT ?, watcher, finding_key, sent_sig, DATE_FORMAT(COALESCE(sent_at, NOW()), '%Y-%m-%d') FROM alert_events WHERE company_id = ? AND sent_sig IS NOT NULL`,
      [g.insertId, r.company_id]);
    let used = 0;
    if (r.mode === 'shared') { const [[u]] = await pool.query(`SELECT messages FROM line_usage WHERE month = ? AND company_id = ?`, [month, r.company_id]); used = u ? u.messages : 0; }
    else if (r.quota_month === month) used = r.quota_used || 0;
    if (used) await pool.query(`INSERT IGNORE INTO line_usage_group (month, line_group_id, bot_id, company_id, messages) VALUES (?, ?, ?, ?, ?)`, [month, g.insertId, botId, r.company_id, used]);
  }
  if (moved) console.log(`  line_groups: moved ${moved} existing group(s) to the new tables`);
}

async function upgradeHomeBranch() {
  // A branch manager's own branch: their dashboards open filtered to it.
  if (!(await columnInfo('users', 'home_branch'))) {
    await pool.query(`ALTER TABLE users ADD COLUMN home_branch VARCHAR(120) NULL`);
    console.log('  users: added home_branch');
  }
  // Several branches per user are stored as a JSON array, so the column must hold more than 120 chars.
  const ci = await columnInfo('users', 'home_branch');
  if (ci && /varchar/i.test(String(ci.DATA_TYPE || ci.Type || ci.COLUMN_TYPE || ''))) {
    await pool.query(`ALTER TABLE users MODIFY COLUMN home_branch TEXT NULL`);
    console.log('  users: home_branch widened to TEXT');
  }
}

async function upgradeAlertAck() {
  // "รับทราบ / มอบหมาย" on an alert: who took it, so it stops looking new every morning.
  if (!(await columnInfo('alert_events', 'ack_status'))) {
    await pool.query(`ALTER TABLE alert_events ADD COLUMN ack_status VARCHAR(12) NULL, ADD COLUMN ack_to VARCHAR(80) NULL, ADD COLUMN ack_name VARCHAR(120) NULL, ADD COLUMN ack_at TIMESTAMP NULL`);
    console.log('  alert_events: added ack columns');
  }
}

async function upgradeCacheGzip() {
  // The report caches held their rows as plain JSON text, twice (live + saved),
  // and filled the small MySQL volume. Move every row into gzip (lib/cacheBlob.js),
  // then rebuild the tables so the freed space goes back to the disk.
  const { pack } = require('../lib/cacheBlob');
  let converted = 0;
  for (const t of ['fmh_report_cache', 'fmh_cache_saved']) {
    if (!(await columnInfo(t, 'data_gz'))) {
      await pool.query(`ALTER TABLE ${t} ADD COLUMN data_gz LONGBLOB NULL AFTER data_json, ADD COLUMN row_count INT NULL AFTER data_gz`);
      console.log(`  ${t}: added data_gz, row_count`);
    }
    // One row at a time: a row can be tens of MB of text.
    const [keys] = await pool.query(`SELECT company_id, cache_key FROM ${t} WHERE data_gz IS NULL`);
    for (const k of keys) {
      const [[row]] = await pool.query(`SELECT data_json FROM ${t} WHERE company_id = ? AND cache_key = ?`, [k.company_id, k.cache_key]);
      let rows = [];
      try { rows = row && row.data_json ? JSON.parse(row.data_json) : []; } catch (e) { rows = []; }
      const { gz, count } = pack(rows);
      await pool.query(`UPDATE ${t} SET data_gz = ?, row_count = ?, data_json = '' WHERE company_id = ? AND cache_key = ?`, [gz, count, k.company_id, k.cache_key]);
      converted++;
    }
  }
  if (converted) {
    for (const t of ['fmh_report_cache', 'fmh_cache_saved']) await pool.query(`OPTIMIZE TABLE ${t}`);
    console.log(`  report caches: gzipped ${converted} row(s) and gave the space back`);
  }
}

async function lineFreshStart() {
  // Dec 2026: Sukit asked to cut every LINE connection and start again (no group
  // was really in use). 2.0 now runs only on each company's own LINE OA. This
  // clears every LINE group binding and every company OA (keys included), on
  // staging only and only once. The KSS central bot row, FMH/POS data and the
  // companies' settings stay. Production is untouched until Sukit says ship.
  const env = String(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || '').toLowerCase();
  const branch = String(process.env.RAILWAY_GIT_BRANCH || '').toLowerCase();
  // LINE_FRESH_START=yes runs it where Railway names no environment; production
  // needs the explicit value 'production', so a stray flag can't wipe it.
  const flag = String(process.env.LINE_FRESH_START || '').toLowerCase();
  const isProd = env === 'production' || branch === 'main';
  if (isProd ? flag !== 'production' : !(env || flag === 'yes')) return;
  const mark = 'line_fresh_start_2026_12';
  const [[done]] = await pool.query(`SELECT setting_key FROM app_settings WHERE setting_key = ?`, [mark]);
  if (done) return;
  const counts = {};
  for (const [label, sql] of [
    ['line_group_sent', `DELETE FROM line_group_sent`],
    ['line_usage_group (this month)', `DELETE FROM line_usage_group WHERE month = '${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7)}'`],
    ['v2_line_members', `DELETE FROM v2_line_members`],
    ['v2_line_groups', `DELETE FROM v2_line_groups`],
    ['line_bind_codes', `DELETE FROM line_bind_codes`],
    ['line_groups', `DELETE FROM line_groups`],
    ['v2_line_connectors', `DELETE FROM v2_line_connectors`],
    ['line_bots (company OA)', `DELETE FROM line_bots WHERE kind <> 'central'`],
    ['company_line', `UPDATE company_line SET channel_secret_enc = NULL, access_token_enc = NULL, group_id = NULL, enabled = 0, bind_code = NULL WHERE channel_secret_enc IS NOT NULL OR access_token_enc IS NOT NULL OR group_id IS NOT NULL OR enabled = 1`],
  ]) {
    const [r] = await pool.query(sql);
    counts[label] = r.affectedRows;
  }
  await pool.query(`INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)`, [mark, JSON.stringify({ at: new Date().toISOString(), env, counts })]);
  console.log('  LINE fresh start (staging): cleared', JSON.stringify(counts));
}

async function main() {
  const n = await runSchemaFile();
  console.log(`Schema: ${n} statement(s) applied.`);
  await upgradeCompanies();
  await upgradeLine();
  await upgradeSelfServe();
  await upgradeCardPayments();
  await upgradeUsers();
  await upgradeDashboards();
  await upgradePos();
  await upgradeAnnouncements();
  await upgradeCache();
  await upgradeCacheGzip();
  await upgradeAiFeedback();
  await upgradeAlertAck();
  await upgradeHomeBranch();
  await upgradeLineQuota();
  await upgradeLineSummary();
  await upgradeLineGroups();
  await lineFreshStart();
  await upgradeSupportKinds();
  await upgradeMarketing();
  // First run with the saved-data fallback: every cache that has rows today
  // becomes the "last good" copy, so the fallback works before the next sync.
  const [bf] = await pool.query(
    `INSERT IGNORE INTO fmh_cache_saved (company_id, cache_key, data_json, data_gz, row_count, quota_json, synced_at)
     SELECT company_id, cache_key, '', data_gz, row_count, quota_json, synced_at FROM fmh_report_cache
     WHERE row_count > 0`
  );
  if (bf.affectedRows) console.log(`  fmh_cache_saved: kept ${bf.affectedRows} existing report(s) as saved data`);
  await syncCatalog();
  await convertLegacyData();
  await require('../lib/companyCode').assignMissingCodes(); // the legacy company, if just created
  await dropLegacyReportsTable();
  console.log('Migration complete.');
  process.exit(0);
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
