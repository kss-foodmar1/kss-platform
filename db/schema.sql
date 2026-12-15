-- KSS Platform schema — multi-tenant, widget-based.
--
-- Hierarchy:  Company -> Dashboards -> Widgets (instances of Widget Templates)
--             Company -> Users -> (per-user access to that company's dashboards)
--
-- This file is the shape of a FRESH database. It's run on every boot by
-- db/migrate.js, and every statement is CREATE TABLE IF NOT EXISTS — so on an
-- existing (pre-multi-tenant) database these are no-ops for tables that
-- already exist, and db/migrate.js then upgrades those tables in place.

-- One client (tenant). status 'demo' = the sales demo company (not billed).
CREATE TABLE IF NOT EXISTS companies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  status ENUM('active','trial','suspended','demo') NOT NULL DEFAULT 'active',
  plan_tier ENUM('starter','growth','enterprise') NOT NULL DEFAULT 'starter',
  fmh_api_key_enc TEXT NULL,
  fmh_key_updated_at TIMESTAMP NULL,
  subscription_ends_at DATE NULL,
  data_source ENUM('fmh','demo') NOT NULL DEFAULT 'fmh',
  suspended_reason VARCHAR(20) NULL,
  onboarding_json TEXT NULL,
  self_serve BOOLEAN NOT NULL DEFAULT FALSE,
  data_purged_at TIMESTAMP NULL,
  -- The automatic (1am + boot) FMH pull for this company. all = every report every
  -- night; light = big full-table reports (stock balance) only weekly; off = only when
  -- someone presses 'ดึงข้อมูลใหม่'. The monthly row quota is what this protects.
  auto_sync_mode ENUM('all','light','off') NOT NULL DEFAULT 'all',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4;

-- Payment requests KSS issues to a company (annual subscription / renewal).
-- The amount is typed by KSS staff per request — no price is built into code.
-- A request is paid by PromptPay QR through Omise (charge_id) or marked paid
-- by hand (bank transfer). Paying extends companies.subscription_ends_at.
CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  token VARCHAR(64) NOT NULL UNIQUE,
  description VARCHAR(255) NOT NULL,
  amount_satang INT NOT NULL,
  period_months INT NOT NULL DEFAULT 12,
  status ENUM('pending','paid','cancelled') NOT NULL DEFAULT 'pending',
  charge_id VARCHAR(64) NULL,
  charge_expires_at DATETIME NULL,
  qr_url TEXT NULL,
  paid_at DATETIME NULL,
  paid_via ENUM('omise','manual') NULL,
  manual_note VARCHAR(255) NULL,
  extended_from DATE NULL,
  extended_to DATE NULL,
  created_by INT NULL,
  pay_method VARCHAR(10) NULL,
  authorize_uri TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_payments_company (company_id),
  INDEX idx_payments_charge (charge_id)
) DEFAULT CHARSET=utf8mb4;

-- kss_superadmin = KSS staff (company_id NULL, sees every company + Admin Console)
-- company_admin  = client's own admin (manages their company's users + FMH key)
-- client         = viewer, sees only dashboards granted in user_dashboard_access
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(255) NOT NULL,
  home_branch TEXT NULL,
  role ENUM('kss_superadmin','company_admin','client') NOT NULL DEFAULT 'client',
  company_id INT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  language ENUM('th','en') NOT NULL DEFAULT 'th',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_users_company (company_id)
) DEFAULT CHARSET=utf8mb4;

-- The Widget Catalog: company-agnostic templates, built once, reused by every
-- company. Built-ins are synced from lib/widgetCatalog.js on boot unless the
-- team edited them in the Admin Console (customized = TRUE).
CREATE TABLE IF NOT EXISTS widget_templates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  template_key VARCHAR(80) UNIQUE NOT NULL,
  name VARCHAR(255) NOT NULL,
  description VARCHAR(500) NULL,
  category VARCHAR(100) NOT NULL DEFAULT 'General',
  report_source VARCHAR(50) NOT NULL,
  chart_type VARCHAR(30) NOT NULL,
  default_config_json TEXT NOT NULL,
  tier_requirement ENUM('starter','growth','enterprise') NOT NULL DEFAULT 'starter',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  customized BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4;

-- A dashboard = one page (tab) belonging to one company, made of widgets.
CREATE TABLE IF NOT EXISTS dashboards (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  display_name VARCHAR(255) NOT NULL,
  description VARCHAR(500) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dashboards_company (company_id)
) DEFAULT CHARSET=utf8mb4;

-- A widget instance: one catalog template placed on one dashboard, with
-- optional per-instance overrides (title, config merged over the default).
CREATE TABLE IF NOT EXISTS dashboard_widgets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  dashboard_id INT NOT NULL,
  widget_template_id INT NOT NULL,
  title VARCHAR(255) NULL,
  position INT NOT NULL DEFAULT 0,
  config_json TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (dashboard_id) REFERENCES dashboards(id) ON DELETE CASCADE,
  FOREIGN KEY (widget_template_id) REFERENCES widget_templates(id)
) DEFAULT CHARSET=utf8mb4;

-- Which of their company's dashboards a client user may see. company_admins
-- see all of their company's dashboards regardless; superadmins see all.
CREATE TABLE IF NOT EXISTS user_dashboard_access (
  user_id INT NOT NULL,
  dashboard_id INT NOT NULL,
  PRIMARY KEY (user_id, dashboard_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (dashboard_id) REFERENCES dashboards(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Platform-wide key/value settings (the FMH key used to live here before it
-- moved onto companies.fmh_api_key_enc).
CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(100) PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4;

-- Cached FMH report data per company — filled by the daily 1am sync plus
-- on-demand refreshes, so dashboard page views never spend FMH quota. Cached
-- Rows live gzipped in data_gz (lib/cacheBlob.js); data_json is the pre-gzip
-- column, '' on every row written since.
-- per company (not per dashboard): every widget of a company that uses the
-- same report source shares one cached copy.
CREATE TABLE IF NOT EXISTS fmh_report_cache (
  company_id INT NOT NULL,
  cache_key VARCHAR(50) NOT NULL,
  data_json LONGTEXT NOT NULL,
  data_gz LONGBLOB NULL,
  row_count INT NULL,
  quota_json TEXT,
  synced_at TIMESTAMP NOT NULL,
  PRIMARY KEY (company_id, cache_key)
) DEFAULT CHARSET=utf8mb4;

-- Every FMH report call and the rows it returned, so the monthly row quota can
-- be traced to what spent it (trig: cron / boot / refresh / admin / warm / key_saved / probe).
CREATE TABLE IF NOT EXISTS fmh_usage_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  pull_key VARCHAR(128) NOT NULL,
  rows_fetched INT NOT NULL,
  trig VARCHAR(20) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_usage_company_time (company_id, created_at)
) DEFAULT CHARSET=utf8mb4;

-- The last pull of each report that actually returned rows. A later pull that
-- fails or comes back empty never touches it, so a demo (or a client) can
-- always fall back to "the last data we had" with one button.
CREATE TABLE IF NOT EXISTS fmh_cache_saved (
  company_id INT NOT NULL,
  cache_key VARCHAR(128) NOT NULL,
  data_json LONGTEXT NOT NULL,
  data_gz LONGBLOB NULL,
  row_count INT NULL,
  quota_json TEXT NULL,
  synced_at TIMESTAMP NOT NULL,
  PRIMARY KEY (company_id, cache_key)
) DEFAULT CHARSET=utf8mb4;

-- The latest failed pull per report (cleared on the next success), so the
-- dashboard can say "the last update failed" instead of failing silently.
CREATE TABLE IF NOT EXISTS fmh_sync_errors (
  company_id INT NOT NULL,
  cache_key VARCHAR(128) NOT NULL,
  error_text VARCHAR(500) NOT NULL,
  failed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, cache_key)
) DEFAULT CHARSET=utf8mb4;

-- POS sales uploaded from a file (Foodstory and other POS with no API).
-- Stored as daily totals per branch + menu — the browser aggregates the export
-- before upload, so bill numbers, customer names and phone numbers never reach
-- the server. A new upload replaces the days (per branch) it covers.
CREATE TABLE IF NOT EXISTS pos_uploads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  filename VARCHAR(255) NOT NULL,
  pos_format VARCHAR(32) NOT NULL DEFAULT 'generic',
  pos_name VARCHAR(100) NOT NULL DEFAULT 'Foodstory',
  date_from DATE NULL,
  date_to DATE NULL,
  line_count INT NOT NULL DEFAULT 0,
  net_sales DECIMAL(14,2) NOT NULL DEFAULT 0,
  uploaded_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pos_sales_daily (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  upload_id INT NOT NULL,
  sale_date DATE NOT NULL,
  branch VARCHAR(255) NOT NULL,
  menu_name VARCHAR(255) NOT NULL,
  pos_code VARCHAR(64) NOT NULL DEFAULT '',
  pos_group VARCHAR(255) NOT NULL DEFAULT '',
  pos_category VARCHAR(255) NOT NULL DEFAULT '',
  pos_system VARCHAR(100) NOT NULL DEFAULT 'Foodstory',
  qty DECIMAL(14,3) NOT NULL DEFAULT 0,
  net_sales DECIMAL(14,2) NOT NULL DEFAULT 0,
  gross_sales DECIMAL(14,2) NOT NULL DEFAULT 0,
  discount DECIMAL(14,2) NOT NULL DEFAULT 0,
  line_count INT NOT NULL DEFAULT 0,
  INDEX (company_id, sale_date),
  INDEX (upload_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (upload_id) REFERENCES pos_uploads(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- How a POS menu name maps onto an FMH recipe, when the names differ.
-- fmh_menu_name NULL + ignore = TRUE: not a dish (bag fee, service charge).
CREATE TABLE IF NOT EXISTS pos_menu_map (
  company_id INT NOT NULL,
  pos_key VARCHAR(255) NOT NULL,
  pos_menu_name VARCHAR(255) NOT NULL,
  fmh_menu_name VARCHAR(255) NULL,
  ignore_menu BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, pos_key),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- A company's own POS file layout, saved the first time it maps the columns
-- by hand, so the next file from that POS uploads without asking again.
-- columns_json: { role: header name } for date, menu, qty, net, branch, ...
CREATE TABLE IF NOT EXISTS pos_profiles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  columns_json TEXT NOT NULL,
  date_order VARCHAR(3) NOT NULL DEFAULT 'dmy',
  header_signature TEXT NULL,
  created_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pos_profile_name (company_id, name),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Every rename of a company, so KSS can still find a client that renamed
-- itself (company admins can edit their own company name).
CREATE TABLE IF NOT EXISTS company_name_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  old_name VARCHAR(255) NOT NULL,
  new_name VARCHAR(255) NOT NULL,
  changed_by INT NULL,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- "What's new" posts behind the bell in the header: new widgets, new
-- features. Written by KSS in the Admin Console. audience: all users, or only
-- admins (company admins + KSS). template_keys: widgets the post introduces.
CREATE TABLE IF NOT EXISTS announcements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  title_en VARCHAR(200) NULL,
  body_en TEXT NULL,
  audience ENUM('all','admins') NOT NULL DEFAULT 'all',
  template_keys TEXT NULL,
  published_at DATETIME NOT NULL,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (published_at)
) DEFAULT CHARSET=utf8mb4;

-- Reports exported from FMH and uploaded by the customer, for history older
-- than the API serves (~90 days). One upload per file; rows are stored shaped
-- like the API's rows and merged into the report cache before the API window
-- (lib/fmhFiles.js). A newer upload of the same document (SO/PO number)
-- replaces the older one's lines.
CREATE TABLE IF NOT EXISTS fmh_file_uploads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  source VARCHAR(40) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  date_from DATE NULL,
  date_to DATE NULL,
  row_count INT NOT NULL DEFAULT 0,
  doc_count INT NOT NULL DEFAULT 0,
  total DECIMAL(16,2) NOT NULL DEFAULT 0,
  uploaded_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (company_id, source),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fmh_file_rows (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  upload_id INT NOT NULL,
  company_id INT NOT NULL,
  source VARCHAR(40) NOT NULL,
  doc_no VARCHAR(80) NOT NULL,
  row_date DATE NOT NULL,
  data_json TEXT NOT NULL,
  INDEX (company_id, source, row_date),
  INDEX (company_id, source, doc_no),
  INDEX (upload_id),
  FOREIGN KEY (upload_id) REFERENCES fmh_file_uploads(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Branch purchase audit (lib/ckAudit.js): which FMH Sales Analysis customer
-- is which POS branch. Guessed from the names; a row here is a person's
-- choice (a branch, or "not a branch" for an outside buyer).
CREATE TABLE IF NOT EXISTS ck_branch_map (
  company_id INT NOT NULL,
  fmh_customer VARCHAR(255) NOT NULL,
  pos_branch VARCHAR(255) NULL,
  ignore_customer BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, fmh_customer),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Auto PAR Level (lib/parLevel.js): per ingredient category, the three numbers
-- that turn average daily usage into a Min / Max PAR. category '' is the
-- company-wide default; a row here is a person's choice.
CREATE TABLE IF NOT EXISTS par_settings (
  company_id INT NOT NULL,
  category VARCHAR(190) NOT NULL,
  lead_days DECIMAL(6,2) NOT NULL,
  safety_days DECIMAL(6,2) NOT NULL,
  order_days DECIMAL(6,2) NOT NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, category),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Auto PAR Level: how many base units (g / ml / pieces, the unit recipes are
-- written in) one ORDER unit holds, set by a person when the purchase data
-- does not say. PAR is meaningful in the order unit only.
CREATE TABLE IF NOT EXISTS par_uom (
  company_id INT NOT NULL,
  ingredient_code VARCHAR(190) NOT NULL,
  order_uom VARCHAR(60) NOT NULL,
  ratio DECIMAL(16,4) NOT NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, ingredient_code),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- LINE bot (lib/line.js): one LINE Official Account per company. The channel
-- secret and access token are the company's own, encrypted at rest. The bot
-- binds to the first group that talks to it (group_id); last_alert_key is the
-- fingerprint of the last alert sent, so an unchanged list is not sent again.
CREATE TABLE IF NOT EXISTS company_line (
  company_id INT NOT NULL PRIMARY KEY,
  webhook_key VARCHAR(40) NOT NULL UNIQUE,
  channel_secret_enc TEXT NULL,
  access_token_enc TEXT NULL,
  group_id VARCHAR(64) NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_alert_key VARCHAR(64) NULL,
  last_sent_at TIMESTAMP NULL,
  last_event_at TIMESTAMP NULL,
  last_event_note VARCHAR(255) NULL,
  watch_json TEXT NULL,
  quota_month CHAR(7) NULL,
  quota_used INT NOT NULL DEFAULT 0,
  monthly_quota INT NOT NULL DEFAULT 300,
  members INT NULL,
  summary_day CHAR(10) NULL,
  -- mode 'own': the company's own OA (keys above). mode 'shared': KSS's one OA (keys in env
  -- LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN); the group is bound by typing bind_code.
  mode VARCHAR(8) NOT NULL DEFAULT 'own',
  bind_code VARCHAR(16) NULL,
  bind_code_expires TIMESTAMP NULL,
  INDEX idx_company_line_group (group_id),
  INDEX idx_company_line_code (bind_code),
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Messages sent through KSS's shared OA, per company and month (a push to a group counts once per
-- member). Basis for the OA-wide quota check and for charging each company.
CREATE TABLE IF NOT EXISTS line_usage (
  month CHAR(7) NOT NULL,
  company_id INT NOT NULL,
  messages INT NOT NULL DEFAULT 0,
  PRIMARY KEY (month, company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- LINE bots (lib/lineBots.js). KSS owns every bot. 'central' = the one shared Official Account
-- (keys in env LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN, never here; its plan quota is env
-- LINE_MONTHLY_QUOTA). 'special' = an extra OA KSS opened for one company that wants its own name or
-- picture (keys encrypted here, quota = that OA's plan, company_id = the company it serves).
CREATE TABLE IF NOT EXISTS line_bots (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(8) NOT NULL DEFAULT 'special',
  company_id INT NULL,
  name VARCHAR(80) NOT NULL,
  channel_secret_enc TEXT NULL,
  access_token_enc TEXT NULL,
  webhook_key VARCHAR(40) NOT NULL UNIQUE,
  monthly_quota INT NOT NULL DEFAULT 300,
  quota_set BOOLEAN NOT NULL DEFAULT FALSE,
  add_friend_url VARCHAR(255) NULL,
  basic_id VARCHAR(40) NULL,
  display_name VARCHAR(120) NULL,
  info_at TIMESTAMP NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_event_at TIMESTAMP NULL,
  last_event_note VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_line_bots_company (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- One row per LINE group a company has tied to a bot. What each group receives is its own:
-- watchers (comma list, NULL = all), branches (JSON list, NULL = all), the lowest severity, and
-- whether the company-wide daily numbers go there (never with a branch filter).
CREATE TABLE IF NOT EXISTS line_groups (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  bot_id INT NOT NULL,
  group_id VARCHAR(64) NOT NULL,
  label VARCHAR(80) NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  watchers VARCHAR(80) NULL,
  branches TEXT NULL,
  min_severity VARCHAR(8) NOT NULL DEFAULT 'กลาง',
  numbers BOOLEAN NOT NULL DEFAULT TRUE,
  members INT NULL,
  summary_day CHAR(10) NULL,
  last_sent_at TIMESTAMP NULL,
  last_event_at TIMESTAMP NULL,
  last_event_note VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_line_group (bot_id, group_id),
  INDEX idx_line_groups_company (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (bot_id) REFERENCES line_bots(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- A code a company's admin asks for to add one more group: typed in the group as "ผูก <รหัส>",
-- one use, a few days. The code is the primary key, so two companies can never hold the same one.
CREATE TABLE IF NOT EXISTS line_bind_codes (
  code VARCHAR(16) NOT NULL PRIMARY KEY,
  company_id INT NOT NULL,
  bot_id INT NOT NULL,
  label VARCHAR(80) NOT NULL DEFAULT '',
  used_group_id INT NULL,
  used_at TIMESTAMP NULL,
  expires TIMESTAMP NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_line_codes_company (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (bot_id) REFERENCES line_bots(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- What each group has already been told: a finding goes to a group again only when it is new or
-- worse for THAT group (sent_on = Bangkok date it went out, to tell a finding that came back).
CREATE TABLE IF NOT EXISTS line_group_sent (
  line_group_id INT NOT NULL,
  watcher VARCHAR(20) NOT NULL,
  finding_key VARCHAR(191) NOT NULL,
  sig VARCHAR(64) NOT NULL,
  sent_on CHAR(10) NOT NULL,
  PRIMARY KEY (line_group_id, watcher, finding_key),
  FOREIGN KEY (line_group_id) REFERENCES line_groups(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Messages sent, per month and group (a push to a group counts once per member). The base of the
-- per-bot quota, each company's cap on the central bot, and what KSS bills. No foreign key to the
-- group: the count stays after a group is removed.
CREATE TABLE IF NOT EXISTS line_usage_group (
  month CHAR(7) NOT NULL,
  line_group_id INT NOT NULL,
  bot_id INT NOT NULL,
  company_id INT NOT NULL,
  messages INT NOT NULL DEFAULT 0,
  PRIMARY KEY (month, line_group_id),
  INDEX idx_usage_bot (month, bot_id),
  INDEX idx_usage_company (month, company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Alert widgets (lib/alerts.js): one row per thing a watcher found, kept while
-- it lasts and 14 days after. sig = how bad it is now; sent_sig = how bad it
-- was when last sent to LINE, so only new or worse findings are sent again.
CREATE TABLE IF NOT EXISTS alert_events (
  company_id INT NOT NULL,
  watcher VARCHAR(20) NOT NULL,
  finding_key VARCHAR(191) NOT NULL,
  first_seen DATE NOT NULL,
  last_seen DATE NOT NULL,
  severity VARCHAR(10) NOT NULL DEFAULT 'กลาง',
  impact DECIMAL(14,2) NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  sig VARCHAR(64) NOT NULL DEFAULT '',
  sent_sig VARCHAR(64) NULL,
  sent_at TIMESTAMP NULL,
  ack_status VARCHAR(12) NULL,
  ack_to VARCHAR(80) NULL,
  ack_name VARCHAR(120) NULL,
  ack_at TIMESTAMP NULL,
  PRIMARY KEY (company_id, watcher, finding_key),
  INDEX (company_id, last_seen),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Self-serve signup (lib/selfServe.js). A request waits for KSS approval;
-- approving creates a trial company (demo data) and its company_admin with
-- the password chosen at signup. Rejected/approved rows are kept as a record.
CREATE TABLE IF NOT EXISTS signup_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_name VARCHAR(120) NOT NULL,
  contact_name VARCHAR(120) NOT NULL,
  email VARCHAR(255) NOT NULL,
  phone VARCHAR(40) NOT NULL,
  branches VARCHAR(40) NULL,
  uses_fmh ENUM('yes','no','unsure') NOT NULL DEFAULT 'unsure',
  note VARCHAR(500) NULL,
  password_hash VARCHAR(255) NOT NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  company_id INT NULL,
  decided_by INT NULL,
  decided_at TIMESTAMP NULL,
  decision_note VARCHAR(255) NULL,
  ip VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (status, created_at),
  INDEX (email)
) DEFAULT CHARSET=utf8mb4;

-- Self-serve plan prices, set by KSS in Admin Console (never in code).
-- period_months 1 = monthly, 12 = yearly.
CREATE TABLE IF NOT EXISTS billing_prices (
  period_months INT NOT NULL PRIMARY KEY,
  amount_satang INT NOT NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4;

-- Card auto-renew for self-serve companies (lib/cardRenew.js). The card itself
-- lives at Omise (customer + card); only its brand / last 4 / expiry are kept
-- here for display. active = 1 once a first charge succeeded.
CREATE TABLE IF NOT EXISTS card_subscriptions (
  company_id INT NOT NULL PRIMARY KEY,
  omise_customer_id VARCHAR(64) NOT NULL,
  card_brand VARCHAR(30) NULL,
  card_last4 VARCHAR(4) NULL,
  card_expiry VARCHAR(7) NULL,
  period_months INT NOT NULL DEFAULT 1,
  discount_pct DECIMAL(5,2) NOT NULL DEFAULT 5,
  active BOOLEAN NOT NULL DEFAULT FALSE,
  failures INT NOT NULL DEFAULT 0,
  last_error VARCHAR(255) NULL,
  last_attempt_on DATE NULL,
  created_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Questions asked of the dashboard AI chat (lib/aiChat.js), per company per
-- day, for the daily limit. Only the count is kept, never the question.
CREATE TABLE IF NOT EXISTS ai_usage (
  company_id INT NOT NULL,
  day DATE NOT NULL,
  questions INT NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, day),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- "ถาม AI": 👍/👎 on an answer, and questions the chat could not answer
-- (kind = miss). KSS staff read these to decide what to teach it next.
CREATE TABLE IF NOT EXISTS ai_feedback (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  user_id INT NULL,
  dashboard_id INT NULL,
  kind ENUM('up','down','miss') NOT NULL,
  source VARCHAR(10) NOT NULL DEFAULT '',
  question VARCHAR(500) NOT NULL,
  answer VARCHAR(600) NOT NULL DEFAULT '',
  reason VARCHAR(30) NULL,
  status ENUM('open','done') NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_feedback_kind (kind, created_at),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Answers KSS staff teach the chat from the Admin Console (no code change):
-- phrases = one question phrasing per line, answer = plain text with **bold**.
CREATE TABLE IF NOT EXISTS ai_taught (
  id INT AUTO_INCREMENT PRIMARY KEY,
  phrases VARCHAR(1000) NOT NULL,
  answer TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4;

-- Rolling history beyond FMH's ~90-day API window (lib/fmhArchive.js): the API
-- rows of each report, filed one calendar day at a time, kept two years.
CREATE TABLE IF NOT EXISTS fmh_archive (
  company_id INT NOT NULL,
  source VARCHAR(50) NOT NULL,
  day DATE NOT NULL,
  data_gz MEDIUMBLOB NOT NULL,
  row_count INT NOT NULL DEFAULT 0,
  row_hash CHAR(40) NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, source, day),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- "แจ้งทีมงาน": a customer reports a problem from the page where it happens.
-- context_json is whitelisted server-side (page, dashboard, widget, filters,
-- the error text the page showed) so the team starts with the full picture.
CREATE TABLE IF NOT EXISTS support_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  user_id INT NULL,
  kind ENUM('data','connect','howto','billing','other','wish','feedback') NOT NULL DEFAULT 'other',
  message VARCHAR(1000) NOT NULL,
  context_json TEXT NULL,
  status ENUM('open','doing','done') NOT NULL DEFAULT 'open',
  note VARCHAR(500) NULL,
  handled_by INT NULL,
  handled_at TIMESTAMP NULL,
  reply_unseen BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_support_status (status, created_at),
  KEY idx_support_company (company_id, created_at),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- How one user has arranged one table widget: which columns show and in what order,
-- and which products / categories they pinned to the top. Personal: other viewers of
-- the same dashboard keep their own.
CREATE TABLE IF NOT EXISTS widget_user_prefs (
  user_id INT NOT NULL,
  widget_id INT NOT NULL,
  prefs_json TEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, widget_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (widget_id) REFERENCES dashboard_widgets(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- One user's own settings that follow them across dashboards (not tied to a widget).
-- pref_key 'date_basis': which date column the page's date range counts by
-- (public/date-basis.js); absent = Order Date, the same as FMH.
CREATE TABLE IF NOT EXISTS user_prefs (
  user_id INT NOT NULL,
  pref_key VARCHAR(40) NOT NULL,
  pref_value VARCHAR(200) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, pref_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Marketing budget vs actual (lib/marketing.js). Two standard files: a monthly
-- budget per channel and the daily spend per channel. A later file replaces the
-- same month x channel (budget) or day x channel (actual); each row remembers
-- the upload that last wrote it, so deleting an upload removes exactly those.
CREATE TABLE IF NOT EXISTS marketing_uploads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  kind VARCHAR(10) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  row_count INT NOT NULL DEFAULT 0,
  date_from DATE NULL,
  date_to DATE NULL,
  total_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  uploaded_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS marketing_budget (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  upload_id INT NOT NULL,
  budget_month DATE NOT NULL,
  channel VARCHAR(100) NOT NULL,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_marketing_budget (company_id, budget_month, channel),
  INDEX (upload_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (upload_id) REFERENCES marketing_uploads(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS marketing_actual (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  upload_id INT NOT NULL,
  spend_date DATE NOT NULL,
  channel VARCHAR(100) NOT NULL,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  note VARCHAR(500) NOT NULL DEFAULT '',
  UNIQUE KEY uq_marketing_actual (company_id, spend_date, channel),
  INDEX (upload_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (upload_id) REFERENCES marketing_uploads(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Monthly actual spend (a file with month columns instead of days). Counts only for a
-- month x channel that has no daily rows; the report spreads it evenly over the days of the month.
CREATE TABLE IF NOT EXISTS marketing_actual_month (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  upload_id INT NOT NULL,
  spend_month DATE NOT NULL,
  channel VARCHAR(100) NOT NULL,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_marketing_actual_month (company_id, spend_month, channel),
  INDEX (upload_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (upload_id) REFERENCES marketing_uploads(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- ===================== KSS Dashboard 2.0 =====================
-- One data store that does not depend on FMH: connectors (FMH, POS files, later SUU API)
-- write into these tables, and the 2.0 reports and the LINE agent read only from them.

-- Settings per company: on/off, the bot's package (monthly question cap), chase rules.
CREATE TABLE IF NOT EXISTS v2_settings (
  company_id INT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  package VARCHAR(20) NOT NULL DEFAULT 'starter',
  bot_name VARCHAR(40) NOT NULL DEFAULT 'โชโกะ',
  jobs VARCHAR(120) NOT NULL DEFAULT 'receiving,short,count,approval,price',
  chase_every_hours INT NOT NULL DEFAULT 6,
  escalate_after_hours INT NOT NULL DEFAULT 24,
  work_start TINYINT NOT NULL DEFAULT 9,
  work_end TINYINT NOT NULL DEFAULT 20,
  count_every_days INT NOT NULL DEFAULT 7,
  price_jump_pct DECIMAL(5,1) NOT NULL DEFAULT 10.0,
  setup_json TEXT NULL,
  last_sync_at TIMESTAMP NULL,
  last_sync_note VARCHAR(255) NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Outlets (branches and central kitchens). Each source's own name for an outlet is an alias.
CREATE TABLE IF NOT EXISTS v2_outlets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'outlet',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE KEY uq_v2_outlet (company_id, name),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS v2_outlet_alias (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  source VARCHAR(20) NOT NULL,
  alias VARCHAR(255) NOT NULL,
  outlet_id INT NULL,
  ignored BOOLEAN NOT NULL DEFAULT FALSE,
  how VARCHAR(10) NOT NULL DEFAULT 'auto',
  UNIQUE KEY uq_v2_alias (company_id, source, alias),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Purchase lines: one row per PO line, whatever system it came from.
-- channel: supplier = bought from an outside supplier, ck = sent by the company's own central kitchen.
CREATE TABLE IF NOT EXISTS v2_purchase_lines (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  source VARCHAR(20) NOT NULL,
  channel VARCHAR(10) NOT NULL DEFAULT 'supplier',
  outlet_id INT NULL,
  outlet_raw VARCHAR(255) NOT NULL DEFAULT '',
  supplier VARCHAR(255) NOT NULL DEFAULT '',
  item_code VARCHAR(80) NOT NULL DEFAULT '',
  item_name VARCHAR(255) NOT NULL DEFAULT '',
  category VARCHAR(120) NOT NULL DEFAULT '',
  uom VARCHAR(40) NOT NULL DEFAULT '',
  doc_no VARCHAR(80) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT '',
  order_date DATE NULL,
  due_date DATE NULL,
  received_date DATE NULL,
  receipt_no VARCHAR(80) NOT NULL DEFAULT '',
  qty_ordered DECIMAL(14,3) NOT NULL DEFAULT 0,
  qty_received DECIMAL(14,3) NULL,
  unit_price DECIMAL(14,4) NOT NULL DEFAULT 0,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  line_key VARCHAR(190) NOT NULL,
  synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_v2_pl (company_id, source, line_key),
  INDEX idx_v2_pl_date (company_id, order_date),
  INDEX idx_v2_pl_outlet (company_id, outlet_id, order_date),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Sales per outlet per day, from any POS.
CREATE TABLE IF NOT EXISTS v2_sales_daily (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  source VARCHAR(20) NOT NULL,
  outlet_id INT NULL,
  outlet_raw VARCHAR(255) NOT NULL DEFAULT '',
  sale_date DATE NOT NULL,
  net_sales DECIMAL(14,2) NOT NULL DEFAULT 0,
  bills INT NULL,
  UNIQUE KEY uq_v2_sales (company_id, source, outlet_raw, sale_date),
  INDEX idx_v2_sales_outlet (company_id, outlet_id, sale_date),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Stock counts: one row per count document per outlet (the detail stays in the source).
CREATE TABLE IF NOT EXISTS v2_stock_counts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  source VARCHAR(20) NOT NULL,
  outlet_id INT NULL,
  outlet_raw VARCHAR(255) NOT NULL DEFAULT '',
  count_date DATE NOT NULL,
  doc_no VARCHAR(80) NOT NULL DEFAULT '',
  counted_by VARCHAR(120) NOT NULL DEFAULT '',
  line_count INT NOT NULL DEFAULT 0,
  variance_value DECIMAL(14,2) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_v2_count (company_id, source, outlet_raw, count_date, doc_no),
  INDEX idx_v2_count_outlet (company_id, outlet_id, count_date),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- LINE groups as the 2.0 agent sees them: one group for all outlets, or one group per outlet.
CREATE TABLE IF NOT EXISTS v2_line_groups (
  line_group_id INT PRIMARY KEY,
  company_id INT NOT NULL,
  mode VARCHAR(10) NOT NULL DEFAULT 'all',
  outlet_id INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (line_group_id) REFERENCES line_groups(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- People in a group: what they do and which outlets they look after (they pick it once, in LINE).
-- role: manager (outlet manager), purchasing, approver, boss (gets escalations)
CREATE TABLE IF NOT EXISTS v2_line_members (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  line_group_id INT NOT NULL,
  line_user_id VARCHAR(64) NOT NULL,
  display_name VARCHAR(120) NOT NULL DEFAULT '',
  role VARCHAR(20) NULL,
  outlets TEXT NULL,
  step VARCHAR(20) NULL,
  step_ref VARCHAR(40) NULL,
  last_seen_at TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_v2_member (line_group_id, line_user_id),
  INDEX idx_v2_member_company (company_id),
  FOREIGN KEY (line_group_id) REFERENCES line_groups(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Things the agent is chasing. One row per open issue, kept until the data shows it done.
CREATE TABLE IF NOT EXISTS v2_chase_items (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  job VARCHAR(12) NOT NULL,
  item_key VARCHAR(190) NOT NULL,
  outlet_id INT NULL,
  title VARCHAR(255) NOT NULL,
  detail VARCHAR(500) NOT NULL DEFAULT '',
  amount DECIMAL(14,2) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'open',
  first_seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  last_chased_at TIMESTAMP NULL,
  chase_count INT NOT NULL DEFAULT 0,
  escalated_at TIMESTAMP NULL,
  snooze_until TIMESTAMP NULL,
  last_note VARCHAR(500) NULL,
  last_note_by VARCHAR(120) NULL,
  closed_at TIMESTAMP NULL,
  closed_note VARCHAR(500) NULL,
  UNIQUE KEY uq_v2_chase (company_id, job, item_key),
  INDEX idx_v2_chase_open (company_id, status),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Questions asked to the agent, counted per month against the package.
CREATE TABLE IF NOT EXISTS v2_ai_usage (
  company_id INT NOT NULL,
  month CHAR(7) NOT NULL,
  questions INT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, month),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- The customer's own LINE OA as their assistant (2.0). The OA itself is a line_bots row of
-- kind 'special' owned by the company. This adds the AI it answers with: none (default
-- messages only), anthropic or gemini, with the customer's own key (encrypted, never sent back).
CREATE TABLE IF NOT EXISTS v2_line_connectors (
  bot_id INT PRIMARY KEY,
  company_id INT NOT NULL,
  ai_provider VARCHAR(20) NOT NULL DEFAULT 'none',
  ai_key_enc TEXT NULL,
  ai_model VARCHAR(80) NULL,
  default_reply VARCHAR(1000) NULL,
  push_opener VARCHAR(300) NULL,
  ai_checked_at TIMESTAMP NULL,
  ai_check_note VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX (company_id),
  FOREIGN KEY (bot_id) REFERENCES line_bots(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Saved reports (2.0 report builder): a whitelisted spec, never SQL.
CREATE TABLE IF NOT EXISTS v2_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  spec_json TEXT NOT NULL,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;

-- Dashboards: an ordered list of saved reports with a size each.
CREATE TABLE IF NOT EXISTS v2_dashboards (
  id INT AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  layout_json TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX (company_id),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4;
