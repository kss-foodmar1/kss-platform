// FMH report syncing + reading the local cache, per company.
//
// Dashboards never call FMH on a page view — they read fmh_report_cache.
// The cache is filled by the daily 1am sync (server.js) and by on-demand
// refreshes (routes/dashboards.js), and only for the report sources a company
// actually has widgets for, so no FMH quota is spent on reports nobody shows.
//
// Grouping: FMH can aggregate server-side (group_by on the card), returning one
// row per branch / supplier / category / product instead of one row per order
// line. The monthly row quota is the binding constraint on this product — a
// company with a few thousand order lines can burn a month's quota in days of
// itemized syncing — so a widget that only needs totals asks for a grouping and
// costs a handful of rows instead of thousands. Verified against FMH on
// 2026-10-02: every grouping below returned 200 with pre-aggregated fields.
//
// A grouped pull is cached under "<source>|<grouping>"; itemized keeps the bare
// source as its key, so widgets written before grouping existed are untouched.
const { bkkDaysAgo, bkkRowDates } = require('./bkkDate');
const pool = require('../db/pool');
const cacheBlob = require('./cacheBlob');
const { callReport } = require('./fmh');

// FMH requires both ends of a date range to fall inside the last 90 UTC
// calendar dates (stated in the catalog's date_semantics, and enforced: a
// 90-day range was rejected on staging with "Reports can span at most 3 months
// at a time"). Dashboard 2.0 (Sukit, 20 Dec 2026): the first pull and the
// rolling cache cover 30 days; older rows live on in the archive
// (lib/fmhArchive.js), so history still grows day by day after connecting.
const SYNC_WINDOW_DAYS = 30;
// An incremental cache is rebuilt in full this often, so anything that changed
// on an older order (a late invoice, a cancelled line) is picked up in the end.
const FULL_REFRESH_DAYS = 14;
// The nightly sync skips a pull refreshed this recently (boot sync, Refresh
// button, Admin sync) instead of paying for the same rows twice in a day.
const CRON_MIN_AGE_HOURS = 20;
// 'light' auto-fetch: a report that comes back as a whole table of this many rows
// or more (and has no incremental mode) is pulled this often instead of nightly.
// cfg.heavy marks one up front, before any pull has shown its size.
const HEAVY_ROWS = 400;
const HEAVY_EVERY_DAYS = 7;
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

// Order statuses that represent spend the company committed to. PENDING is not
// yet approved; CANCELLED, REJECTED and NOT_APPROVED never became purchases.
// Sending this explicitly makes the numbers deterministic: FMH's default is
// undocumented, and a probe on 2026-10-02 showed it currently matches this set,
// but relying on an unstated default is how totals silently change later.
const COMMITTED_STATUSES = ['APPROVED', 'IN_PROCESS', 'DISPATCHED', 'RECEIVED', 'INVOICED', 'COMPLETED'];

// The FMH reports and cards this app reads, generated from FMH's own catalog
// rather than typed by hand. A "source" is one (report, card) pair, because a
// report's stat cards and chart cards are separate requests — cogs_stat_total
// and cogs_over_time come from the same report but are not the same call.
//
//   cardKey        the exact card to request
//   ui             what FMH intends the card to be drawn as
//   dateField      the column FMH filters the range on, where the report
//                  offers a choice (null = the report has no such choice)
//   orderStatuses  true only where the report's status filter is the
//                  order-status vocabulary. credit_note_summary also has a
//                  "statuses" filter, but its values are UTILIZED/UNUTILIZED —
//                  sending order statuses there would filter on nothing real.
//   rowDateField   the row column the range picker filters on, when it is not
//                  dateField (a report with no request-side date choice)
//   groupings      server-side group_by values, "itemized" omitted since that
//                  is what a request without group_by already returns
const FMH_REPORTS = {
  'purchase-analysis': {
    label: "Purchase Analysis (PO / GRN / Invoice)",
    reportKey: 'purchase_analysis',
    cardKey: 'purchase_analysis_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: 'order_date',
    orderStatuses: true,
    groupings: ['branch', 'supplier', 'category', 'product'],
    // Incremental: re-read only orders placed in the last N days (invoices and
    // GRNs land on recent orders) and replace them PO by PO in the cache.
    incremental: { days: 21, rowKey: 'po_number' },
  },
  'menu-costing': {
    label: "Menu & Ingredients (สูตร / ต้นทุนเมนู)",
    reportKey: 'menu_and_ingredients',
    cardKey: 'recipe_table',
    ui: 'table',
    supportsDateRange: false,
    dateField: null,
    orderStatuses: false,
    groupings: ['by_menu', 'by_ingredient'],
    // Recipes change rarely and have no date range: the nightly sync re-reads
    // them weekly instead of daily (Refresh / Admin sync can still force it).
    cronEveryDays: 7,
  },
  'cogs': {
    label: "COGS (Central Kitchen)",
    reportKey: 'cogs',
    cardKey: 'cogs_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: ['menu', 'branch', 'category', 'period'],
  },
  'sales-by-branch': {
    label: "Order Items by Branch",
    reportKey: 'order_items_by_branch',
    cardKey: 'oibb_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: 'requested_delivery_date',
    orderStatuses: true,
    groupings: ['branch', 'product'],
    incremental: { days: 7 },
  },
  'cogs-stat': {
    label: "COGS — ตัวเลขสรุป",
    reportKey: 'cogs',
    cardKey: 'cogs_stat_total',
    ui: 'stat_card',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  // What a central kitchen (or any seller on FMH) sold, line by line: to which
  // customer, which product, ordered and delivered when. One itemized pull
  // feeds every "ยอดขายครัวกลาง" widget. The range picker filters on the
  // Order Date by default, as FMH does (the user can pick another column,
  // public/date-basis.js); the request keeps FMH's own default date field, so
  // a field name FMH might not accept is never sent.
  'sales-analysis': {
    label: 'Sales Analysis (ยอดขายครัวกลาง)',
    reportKey: 'sales_analysis',
    cardKey: 'sales_analysis_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    rowDateField: 'order_date',
    orderStatuses: true,
    groupings: ['product'],
    // Re-read the last 7 days and replace them SO by SO; full rebuild every 14.
    incremental: { days: 7, rowKey: 'so_number', dateField: 'order_date', slackDays: 3 },
  },
  // Dashboard 2.0 first report set: one row per document (PO or SO), much
  // smaller than the line-level analyses. PO history carries DO/GRN numbers
  // and dates per PO, so the "Awaiting GRN" LINE card reads it, and it is
  // re-read for the whole window every day: a PO ordered weeks ago that a
  // branch received today must leave the card (one row per PO keeps that cheap).
  'po-history': {
    label: 'Purchase Order History',
    reportKey: 'purchase_order_history',
    cardKey: 'po_history_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    rowDateField: 'order_date',
    orderStatuses: true,
    groupings: [],
    incremental: { days: SYNC_WINDOW_DAYS, rowKey: 'order_number', dateField: 'order_date', slackDays: 3 },
  },
  'po-summary': {
    label: 'Purchase Order Summary',
    reportKey: 'purchase_order_summary',
    cardKey: 'po_summary_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    rowDateField: 'order_date',
    orderStatuses: true,
    groupings: [],
    // 30 days: suppliers on 15/30-day credit invoice late, and the invoice must reach the cache.
    incremental: { days: SYNC_WINDOW_DAYS, rowKey: 'order_number', dateField: 'order_date', slackDays: 3 },
  },
  // Every purchase price with the previous one FMH compared it to. FMH's
  // "previous" is the product's last purchase from anyone, anywhere, so the
  // 2.0 "price rose most" chart compares within one supplier itself.
  'price-history': {
    label: 'Purchase Price History',
    reportKey: 'purchase_price_history',
    cardKey: 'price_history_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    rowDateField: 'order_date',
    orderStatuses: true,
    groupings: [],
    incremental: { days: 7, dateField: 'order_date', slackDays: 3 },
  },
  'sales-history': {
    label: 'Sales Order History',
    reportKey: 'sales_order_history',
    cardKey: 'sales_history_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    rowDateField: 'order_date',
    orderStatuses: true,
    groupings: [],
    // 30 days: an SO's DO / GRN / invoice can land weeks after it was ordered.
    incremental: { days: SYNC_WINDOW_DAYS, rowKey: 'order_number', dateField: 'order_date', slackDays: 3 },
  },
  'pos-sales': {
    label: 'ยอดขาย POS (ไฟล์อัปโหลด) × ต้นทุนสูตร FMH',
    // Not an FMH report: computed from uploaded POS files (lib/posSales.js)
    // and FMH recipe costs, then cached like one. Free to rebuild — no quota.
    local: true,
    reportKey: null,
    cardKey: null,
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    rowDateField: 'sale_date',
    orderStatuses: false,
    groupings: [],
  },
  // Marketing budget vs actual (lib/marketing.js): computed from the two
  // standard files a company uploads. Free to rebuild — no FMH quota.
  marketing: {
    label: 'งบการตลาด เทียบยอดใช้จริง (ไฟล์อัปโหลด)',
    local: true, localBuild: 'marketing', reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: true, dateField: null, rowDateField: 'spend_date', orderStatuses: false, groupings: [],
  },
  // Branch purchase audit (lib/ckAudit.js): POS sales × CK sales × recipes,
  // computed here. One build writes all three; no quota beyond the inputs.
  'ck-audit': {
    label: 'ตรวจสาขา: ซื้อจากครัวกลาง ÷ ยอดขาย POS',
    local: true, localBuild: 'ckAudit', reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: true, dateField: null, rowDateField: 'month', rowDateIsBucket: true, orderStatuses: false, groupings: [],
  },
  // Alert widgets (lib/alerts.js): findings, not report rows. No date field on
  // purpose — the window is the watcher's own (yesterday vs the usual, or the
  // last complete month), so the page's date range doesn't move it.
  // inputs: pulled before the watcher is built, so the nightly sync keeps them fresh.
  'watch-price': {
    label: 'ตัวเตือน: ราคาซื้อวัตถุดิบขึ้นผิดปกติ',
    local: true, localBuild: 'alerts', inputs: ['purchase-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'watch-grn': {
    label: 'ตัวเตือน: สาขายังไม่กดรับของ',
    local: true, localBuild: 'alerts', inputs: ['purchase-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'watch-grn-rank': {
    label: 'ตัวเตือน: อันดับสาขาที่ยังไม่กดรับของ',
    local: true, localBuild: 'alerts', inputs: ['purchase-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'watch-late': {
    label: 'ตัวเตือน: ซัพพลายเออร์อาจยังไม่ส่งของ',
    local: true, localBuild: 'alerts', inputs: ['purchase-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'watch-po': {
    label: 'ตัวเตือน: PO รับของแล้ว ยังไม่ปิด',
    local: true, localBuild: 'alerts', inputs: ['purchase-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'watch-so': {
    label: 'ตัวเตือน: SO ครัวกลางค้างไม่ปิด',
    local: true, localBuild: 'alerts', inputs: ['sales-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'watch-ck': {
    label: 'ตัวเตือน: สาขาซื้อจากครัวกลางน้อยผิดปกติ',
    local: true, localBuild: 'alerts', inputs: ['sales-analysis'], reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  // Auto PAR Level (lib/parLevel.js): average daily ingredient usage per branch
  // from POS sales × recipes. Its own 28-day window, so the page's date range
  // doesn't move it; the Min / Max PAR are worked out in the widget.
  'par-usage': {
    label: 'PAR อัตโนมัติ: ยอดใช้วัตถุดิบเฉลี่ยต่อวัน (POS × สูตร)',
    local: true, localBuild: 'parLevel', reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: false, dateField: null, orderStatuses: false, groupings: [],
  },
  'ck-audit-recipe': {
    label: 'ตรวจสาขา: ควรใช้ตามสูตร vs สั่งจากครัวกลาง',
    local: true, localBuild: 'ckAudit', reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: true, dateField: null, rowDateField: 'month', rowDateIsBucket: true, orderStatuses: false, groupings: [],
  },
  'ck-audit-upt': {
    label: 'ตรวจสาขา: สั่งต่อการขาย 1,000 ชิ้น',
    local: true, localBuild: 'ckAudit', reportKey: null, cardKey: null, ui: 'table',
    supportsDateRange: true, dateField: null, rowDateField: 'month', rowDateIsBucket: true, orderStatuses: false, groupings: [],
  },
  'cogs-trend': {
    label: "COGS — ตามเวลา",
    reportKey: 'cogs',
    cardKey: 'cogs_over_time',
    ui: 'line_chart',
    supportsDateRange: true,
    dateField: null,
    // No date column to choose in the REQUEST, but every row carries its
    // period, so the range picker can still filter it. Without this, CK sales
    // covered the whole 80-day sync while CK purchases followed the picker,
    // and the CK margin compared two different windows.
    rowDateField: 'period',
    // 'period' is the START of a bucket FMH chose (day / week / month), not
    // the date of a sale: a range must keep every bucket it overlaps, or the
    // September bucket (period 2026-09-01) vanishes from a 5 Sep–5 Oct range.
    rowDateIsBucket: true,
    orderStatuses: false,
    groupings: [],
  },
  'cogs-low-margin': {
    label: "COGS — เมนูมาร์จิ้นต่ำ",
    reportKey: 'cogs',
    cardKey: 'cogs_low_margin_items',
    ui: 'bar_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'menu-usage-top': {
    label: "วัตถุดิบที่ถูกใช้จริง — อันดับสูงสุด",
    reportKey: 'menu_ingredients',
    cardKey: 'menu_ingredients_top_ingredients',
    ui: 'bar_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'price-variance-top': {
    label: "ส่วนต่างราคาข้ามซัพพลายเออร์ — อันดับสูงสุด",
    reportKey: 'price_comparison',
    cardKey: 'price_variance_top_products',
    ui: 'bar_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: [],
  },
  'price-comparison': {
    label: "เทียบราคาข้ามซัพพลายเออร์",
    reportKey: 'price_comparison',
    cardKey: 'price_comparison_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: ['product_supplier', 'product'],
  },
  'price-avg-trend': {
    label: "ราคาเฉลี่ยตามเวลา",
    reportKey: 'purchase_price_history',
    cardKey: 'price_history_avg_price_over_time',
    ui: 'line_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: [],
  },
  'po-status': {
    label: "สถานะใบสั่งซื้อ",
    reportKey: 'purchase_order_history',
    cardKey: 'po_history_orders_by_status',
    ui: 'doughnut_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: [],
  },
  'stock-by-category': {
    label: "มูลค่าสต็อกตามหมวด",
    reportKey: 'stock_balance',
    cardKey: 'stock_balance_by_category',
    ui: 'pie_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  // One row per product per branch, as FMH's "รายงานยอดผลิตภัณฑ์คงเหลือ" shows it:
  // what is on hand now, at what unit cost. A snapshot, so the range does not filter it.
  'stock-balance-product': {
    label: "ยอดคงเหลือรายสินค้า",
    reportKey: 'stock_balance_product',
    cardKey: 'stock_balance_product_table',
    heavy: true, // product x branch table, a few thousand rows a pull
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'stock-flow': {
    label: "ของเข้าออกตามมูลค่า",
    reportKey: 'stock_card',
    cardKey: 'stock_card_value_over_time',
    ui: 'line_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'wastage-trend': {
    label: "ของเสียตามเวลา",
    reportKey: 'stock_wastage',
    cardKey: 'wastage_over_time',
    ui: 'line_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'wastage-top-products': {
    label: "ของเสียมากสุด รายสินค้า",
    reportKey: 'stock_wastage',
    cardKey: 'wastage_top_products',
    ui: 'bar_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'wastage-top-branches': {
    label: "ของเสียมากสุด รายสาขา",
    reportKey: 'stock_wastage',
    cardKey: 'wastage_top_outlets',
    ui: 'bar_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'branch-order-top': {
    label: "ปริมาณที่สาขาสั่ง",
    reportKey: 'order_items_by_branch',
    cardKey: 'oibb_top_branches',
    ui: 'bar_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: [],
  },
  'picking-trend': {
    label: "งานจัดของตามเวลา",
    reportKey: 'picking',
    cardKey: 'picking_over_time',
    ui: 'line_chart',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: [],
  },
  'picking': {
    label: "งานจัดของ (รายบรรทัด)",
    reportKey: 'picking',
    cardKey: 'picking_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: true,
    groupings: ['picker', 'branch'],
  },
  'avt-stat': {
    label: "ส่วนต่างการใช้วัตถุดิบ",
    reportKey: 'product_variance',
    cardKey: 'variance_stat_variance_value',
    ui: 'stat_card',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  // Actual vs theoretical. The variance table is per product per outlet over
  // the whole request window; the two stat cards give the valued totals that
  // the table only carries as quantities.
  'product-variance': {
    label: "ส่วนต่างการใช้วัตถุดิบ (รายสินค้า)",
    reportKey: 'product_variance',
    cardKey: 'product_variance_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'avt-theoretical-stat': {
    label: "มูลค่าการใช้ตามสูตร",
    reportKey: 'product_variance',
    cardKey: 'variance_stat_theoretical_usage_value',
    ui: 'stat_card',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'avt-actual-stat': {
    label: "มูลค่าการใช้จริง",
    reportKey: 'product_variance',
    cardKey: 'variance_stat_actual_usage_value',
    ui: 'stat_card',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  // Itemized wastage. Deliberately NOT filtered by the range picker: it is
  // joined to product variance, which covers the whole sync window, and the
  // two must cover the same days.
  'wastage-lines': {
    label: "ของเสีย (รายบรรทัด)",
    reportKey: 'stock_wastage',
    cardKey: 'wastage_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'credit-unutilized-stat': {
    label: "ใบลดหนี้ที่ยังไม่ได้ใช้",
    reportKey: 'credit_note_summary',
    cardKey: 'credit_note_stat_unutilized_amount',
    ui: 'stat_card',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: [],
  },
  'credit-notes': {
    label: "ใบลดหนี้",
    reportKey: 'credit_note_summary',
    cardKey: 'credit_note_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: ['supplier'],
  },
  'stock-count': {
    label: "ผลการนับสต็อก",
    reportKey: 'stock_count',
    cardKey: 'stock_count_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: ['branch', 'product'],
  },
  'production': {
    label: "รอบผลิตครัวกลาง",
    reportKey: 'production_history',
    cardKey: 'production_history_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: ['product', 'branch'],
  },
  'batch': {
    label: "ล็อตและอายุของ",
    reportKey: 'batch_tracing',
    cardKey: 'batch_tracing_table',
    ui: 'table',
    supportsDateRange: true,
    dateField: null,
    orderStatuses: false,
    groupings: ['product', 'supplier'],
  },
};

// "<source>" for itemized, "<source>|<grouping>" otherwise.
function cacheKeyFor(source, grouping) {
  return grouping ? `${source}|${grouping}` : source;
}

function syncWindow(days = SYNC_WINDOW_DAYS) {
  // Only complete days: the window ends on yesterday (Bangkok), never today, so a sync at any hour
  // never stores a half day. The server clock is UTC, hence Bangkok-day helpers.
  return { start: bkkDaysAgo(days + 1), end: bkkDaysAgo(1) };
}

// The exact request the sync would send for one pull. Diagnostics call this
// too, so a probe that says "this pull returns no rows" is a statement about
// the real sync and not about a request a probe happened to build its own way.
function requestFor(source, grouping = null, { limit = PAGE_SIZE, offset = 0, windowDays = SYNC_WINDOW_DAYS } = {}) {
  const cfg = FMH_REPORTS[source];
  if (!cfg) throw new Error(`Unknown report source: ${source}`);
  if (grouping && !cfg.groupings.includes(grouping)) {
    throw new Error(`Report source "${source}" does not support grouping "${grouping}"`);
  }

  const filters = {};
  if (cfg.supportsDateRange) {
    filters.date_range = { ...syncWindow(windowDays), ...(cfg.dateField ? { field: cfg.dateField } : {}) };
  }
  if (cfg.orderStatuses) filters.statuses = COMMITTED_STATUSES;

  const extra = { limit, offset, ...(Object.keys(filters).length ? { filters } : {}) };
  if (grouping) extra.group_by = grouping;
  return { cfg, reportKey: cfg.reportKey, cardKey: cfg.cardKey, extra };
}

async function fetchAll(companyId, cfg, extra, call = callReport, maxPages = MAX_PAGES) {
  let rows = [];
  let quota = null;
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const result = await call(companyId, cfg.reportKey, cfg.cardKey, { ...extra, offset: page * PAGE_SIZE });
    const got = (result.data || []).map(bkkRowDates);
    rows = rows.concat(got);
    quota = result.quota || quota;
    if (got.length < PAGE_SIZE) break;
    if (page === maxPages - 1) truncated = true;
  }
  return { rows, quota, truncated };
}

const dayOf = (row, field) => String((row && row[field]) || '').slice(0, 10);

// A date-ranged pull too big for one request (MAX_PAGES × PAGE_SIZE rows) is
// split into shorter date ranges, each under the cap, instead of stopping at
// 10,000 rows: a capped pull leaves the widgets on part of the data, and a
// capped cache can never go incremental, so it paid the full 10 calls again
// on every sync. `hint` (rows the last full pull saw, or the cap) sizes the
// pieces up front so the first try doesn't waste 10 calls; a piece that still
// fills the cap is split in four again (a single day over the cap stays capped).
const CHUNK_TARGET_ROWS = Math.round(MAX_PAGES * PAGE_SIZE * 0.6);
const addDaysIso = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;
function splitRange(start, end, parts) {
  const total = daysBetween(start, end);
  const n = Math.max(1, Math.min(parts, total));
  const out = [];
  let from = start;
  for (let i = 0; i < n; i++) {
    const len = Math.round(total / n * (i + 1)) - Math.round(total / n * i);
    const to = i === n - 1 ? end : addDaysIso(from, len - 1);
    out.push({ start: from, end: to });
    from = addDaysIso(to, 1);
  }
  return out;
}
async function fetchRanged(companyId, cfg, extra, { hint = 0, call = callReport, depth = 0 } = {}) {
  const range = extra.filters && extra.filters.date_range;
  // Only row-level pulls can be stitched from pieces: a grouped or summary pull
  // (totals per branch, a stat card) would come back as one total per piece.
  if (!range || !range.start || !range.end || extra.group_by || !(cfg.dateField || cfg.incremental)) return fetchAll(companyId, cfg, extra, call);
  const withRange = (r) => ({ ...extra, filters: { ...extra.filters, date_range: { ...range, start: r.start, end: r.end } } });
  const days = daysBetween(range.start, range.end);
  const planned = depth === 0 && hint > CHUNK_TARGET_ROWS && days > 1 ? Math.ceil(hint / CHUNK_TARGET_ROWS) : 1;
  const pieces = planned > 1 ? splitRange(range.start, range.end, planned) : [range];
  let rows = [], quota = null, truncated = false;
  for (const piece of pieces) {
    let got = await fetchAll(companyId, cfg, withRange(piece), call);
    if (got.truncated && piece.start < piece.end && depth < 6) {
      // Still too big: those rows are thrown away and the piece is fetched in
      // quarters (halves would often fill the cap again and waste another 10 calls).
      const halves = splitRange(piece.start, piece.end, 4);
      const parts = [];
      for (const h of halves) parts.push(await fetchRanged(companyId, cfg, withRange(h), { call, depth: depth + 1 }));
      got = { rows: parts.flatMap((x) => x.rows), quota: parts.reduce((q, x) => x.quota || q, got.quota), truncated: parts.some((x) => x.truncated) };
    }
    rows = rows.concat(got.rows);
    quota = got.quota || quota;
    truncated = truncated || got.truncated;
  }
  // Pieces never share a day, so no row comes back twice (and two identical PO
  // lines are real, so nothing is de-duplicated here).
  return { rows, quota, truncated };
}

// Old cache + a fresh pull of the last N days -> the new cache.
//  - every old row dated inside the fresh window is dropped (the fresh pull has it)
//  - with a rowKey (po_number), every old row of a document that appears in the
//    fresh pull is dropped too, so a timezone edge can never double a PO
//  - rows older than the full window fall off, exactly as a full pull would
//  - exact duplicates are removed as a last guard
function mergeIncremental(oldRows, freshRows, { dateField, rowKey, freshStart, windowStart }) {
  const freshKeys = rowKey ? new Set(freshRows.map((r) => r[rowKey]).filter((v) => v !== undefined && v !== null && v !== '')) : null;
  const kept = oldRows.filter((r) => {
    const d = dayOf(r, dateField);
    if (d >= freshStart) return false;
    if (d < windowStart) return false;
    if (freshKeys && freshKeys.has(r[rowKey])) return false;
    return true;
  });
  const seen = new Set();
  return kept.concat(freshRows).filter((r) => {
    const k = JSON.stringify(r);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Read-only look at what FMH really returns for a source's date window: ONE page
// (at most 1,000 rows, nothing saved). Tells whether FMH honours the date filter:
// min/max of every date column, rows per day, repeated rows, the request sent.
async function peekReport(companyId, source, days) {
  const { cfg, reportKey, cardKey, extra } = requestFor(source, null, { windowDays: days, limit: PAGE_SIZE, offset: 0 });
  const result = await callReport(companyId, reportKey, cardKey, extra);
  const rows = (result.data || []).map(bkkRowDates);
  const dateCols = rows.length ? Object.keys(rows[0]).filter((k) => /date|_at$|time/i.test(k)) : [];
  const cols = {};
  for (const k of dateCols) {
    const v = rows.map((r) => String(r[k] || '').slice(0, 10)).filter(Boolean).sort();
    cols[k] = v.length ? { min: v[0], max: v[v.length - 1], distinct_days: new Set(v).size } : null;
  }
  const dayCol = cfg.rowDateField || cfg.incremental?.dateField || cfg.dateField || dateCols[0];
  const perDay = {};
  if (dayCol) for (const r of rows) { const d = String(r[dayCol] || '').slice(0, 10); perDay[d] = (perDay[d] || 0) + 1; }
  const seen = new Set(); let repeats = 0;
  for (const r of rows) { const k = JSON.stringify(r); if (seen.has(k)) repeats++; else seen.add(k); }
  const idCol = cfg.incremental?.rowKey;
  const ids = idCol ? rows.map((r) => r[idCol]) : [];
  return {
    request_range: extra.filters && extra.filters.date_range,
    request_statuses: extra.filters && extra.filters.statuses,
    rows: rows.length, date_columns: cols, per_day_by: dayCol, per_day: perDay,
    identical_rows: repeats, key_column: idCol || null, distinct_keys: idCol ? new Set(ids).size : null,
    quota: result.quota || null, columns: rows.length ? Object.keys(rows[0]).slice(0, 60) : [],
  };
}

// Pulls one report source (optionally grouped) for one company and updates
// its cache row. Returns { data, quota, rowsFetched, truncated, mode }.
// opts.full forces a full re-read of an incremental source.
async function syncOne(companyId, source, grouping = null, opts = {}) {
  try {
    return await syncOneInner(companyId, source, grouping, opts);
  } catch (err) {
    await recordSyncError(companyId, cacheKeyFor(source, grouping), err);
    throw err;
  }
}

async function syncOneInner(companyId, source, grouping = null, opts = {}) {
  const cfg = FMH_REPORTS[source];
  if (cfg && cfg.local) return syncLocal(companyId, source);
  const inc = !grouping && cfg && cfg.incremental && (cfg.incremental.dateField || cfg.dateField) ? cfg.incremental : null;
  const incDate = inc ? inc.dateField || cfg.dateField : null;

  // Patch pull (KSS staff, admin "ดึงย้อนหลัง N วัน"): re-read only the last N complete
  // days of one source and merge them into the cache, whatever its state. Unlike the
  // normal incremental pull it also works on a truncated cache, never rebuilds in
  // full, and stops at opts.maxPages pages so it can't spend more quota than allowed.
  // The cache keeps its full_synced_at / truncated flags: it is a patch, not a rebuild.
  if (opts.patchDays && inc && !grouping) {
    const cached = await getCached(companyId, source, grouping);
    // No cache yet: start one from just these days. It is marked truncated (partial), so the
    // dashboard says so and the next normal sync does a full pull instead of trusting it.
    const meta = (cached && cached.quota) || { truncated: true, partial: true };
    const { extra } = requestFor(source, null, { windowDays: opts.patchDays });
    const got = await fetchAll(companyId, cfg, extra, callReport, opts.maxPages || MAX_PAGES);
    if (got.truncated) throw new Error(`Patch stopped at ${opts.maxPages || MAX_PAGES} pages: not saved, the cache is unchanged`);
    const cachedApi = cached ? cached.data.filter((r) => !r._file && !r._arch) : [];
    const merged = mergeIncremental(cachedApi, got.rows, {
      dateField: incDate,
      rowKey: inc.rowKey,
      freshStart: extra.filters.date_range.start,
      windowStart: syncWindow(SYNC_WINDOW_DAYS + (inc.slackDays || 0)).start,
    });
    const { rows: data, history } = await addFileHistory(companyId, source, merged);
    const newMeta = { ...meta, ...(got.quota || {}), last_mode: 'patch', last_fetched: got.rows.length, patch_days: opts.patchDays, patched_at: new Date().toISOString(), history };
    // A patch re-reads a few days only: it must not make the rest of an old cache look fresh,
    // so an existing cache keeps its synced_at (a brand-new one is stamped now).
    await writeCache(companyId, source, grouping, data, newMeta, { keepSyncedAt: !!cached });
    if (source === 'sales-analysis') await require('./ckAudit').rebuildIfShown(companyId);
    return { data, quota: newMeta, rowsFetched: got.rows.length, truncated: !!meta.truncated, mode: 'patch' };
  }

  // Truncation has to be visible. An itemized pull that stops at the page cap
  // still fills the cache, and every widget on it then draws a confident
  // picture of part of the data — so the cache records it and the dashboard says so.
  // Demo data is generated, costs no quota, and is keyed to today's date: an
  // incremental pull would keep weeks-old rows generated under other rules.
  const [[co]] = inc && !opts.full ? await pool.query(`SELECT data_source FROM companies WHERE id = ?`, [companyId]) : [[null]];
  // (opts.demoIncremental: tests that use the demo generator as a stand-in API.)
  if (inc && !opts.full && !(co && co.data_source === 'demo' && !opts.demoIncremental)) {
    const cached = await getCached(companyId, source, grouping);
    const meta = (cached && cached.quota) || {};
    // Caches written before incremental sync existed were always full pulls,
    // so their synced_at is when they were last full — no extra full pull on upgrade.
    const fullAtIso = meta.full_synced_at || (cached && cached.syncedAt && new Date(cached.syncedAt).toISOString());
    const fullAt = fullAtIso ? new Date(fullAtIso).getTime() : 0;
    const fresh = fullAt && Date.now() - fullAt < FULL_REFRESH_DAYS * 86400000;
    // An empty cache can't be extended: it may be empty because the last pull
    // failed silently, so start again from a full pull.
    // Rows from uploaded FMH files are set aside and re-added around the API rows.
    const cachedApi = cached ? cached.data.filter((r) => !r._file && !r._arch) : [];
    const dated = cached && cachedApi.length > 0 && cachedApi.every((r) => dayOf(r, incDate));
    if (cached && fresh && dated && !meta.truncated) {
      const { extra } = requestFor(source, null, { windowDays: inc.days });
      const got = await fetchRanged(companyId, cfg, extra, { hint: Math.round((meta.full_rows || 0) * inc.days / SYNC_WINDOW_DAYS) });
      const merged = mergeIncremental(cachedApi, got.rows, {
        dateField: incDate,
        rowKey: inc.rowKey,
        freshStart: extra.filters.date_range.start,
        // slackDays: when the request's date field and the merge's differ
        // (FMH's default vs order_date), keep a few edge days rather than
        // trimming rows the full pull would still have returned.
        windowStart: syncWindow(SYNC_WINDOW_DAYS + (inc.slackDays || 0)).start,
      });
      const { rows: data, history } = await addFileHistory(companyId, source, merged);
      const newMeta = { ...meta, ...(got.quota || {}), truncated: got.truncated, row_cap: MAX_PAGES * PAGE_SIZE, full_synced_at: fullAtIso, last_mode: 'incremental', last_fetched: got.rows.length, history };
      await writeCache(companyId, source, grouping, data, newMeta);
      if (source === 'sales-analysis') await require('./ckAudit').rebuildIfShown(companyId);
      return { data, quota: newMeta, rowsFetched: got.rows.length, truncated: got.truncated, mode: 'incremental' };
    }
  }

  const { extra } = requestFor(source, grouping);
  const [[last]] = await pool.query(`SELECT quota_json FROM fmh_report_cache WHERE company_id = ? AND cache_key = ?`, [companyId, cacheKeyFor(source, grouping)]);
  const lastMeta = (last && safeJson(last.quota_json)) || {};
  const hint = lastMeta.truncated ? MAX_PAGES * PAGE_SIZE * 2 : lastMeta.full_rows || 0;
  const got = await fetchRanged(companyId, cfg, extra, { hint });
  const { rows: data, history } = grouping ? { rows: got.rows, history: undefined } : await addFileHistory(companyId, source, got.rows);
  const meta = { ...(got.quota || {}), truncated: got.truncated, row_cap: MAX_PAGES * PAGE_SIZE, full_synced_at: new Date().toISOString(), last_mode: 'full', last_fetched: got.rows.length, full_rows: got.rows.length, history };
  await writeCache(companyId, source, grouping, data, meta);
  // New recipe costs re-cost uploaded POS sales.
  if (source === 'menu-costing') await refreshPosAfterRecipes(companyId);
  if (source === 'menu-costing' || source === 'sales-analysis') await require('./ckAudit').rebuildIfShown(companyId);
  if (source === 'menu-costing') await require('./parLevel').rebuildIfShown(companyId);
  return { data, quota: meta, rowsFetched: got.rows.length, truncated: got.truncated, mode: 'full' };
}

// The first day the API window covers; uploaded files fill in before it.
function apiWindowStart() {
  return syncWindow(SYNC_WINDOW_DAYS).start;
}

// API rows + rows from uploaded FMH export files older than the API window
// (lib/fmhFiles.js). Sources with no file support pass straight through.
// Then archived days (lib/fmhArchive.js) before the API's first day, then uploaded files before those.
async function addFileHistory(companyId, source, apiRows) {
  const a = await require('./fmhArchive').withArchive(companyId, source, apiRows, apiWindowStart());
  const files = require('./fmhFiles');
  if (!files.SOURCES.includes(source)) return { rows: a.rows, history: a.archive ? { api_from: apiWindowStart(), ...a.archive } : undefined };
  const from = a.archive ? a.archive.archive_from : apiRows.length ? apiWindowStart() : null;
  const f = await files.withFileHistory(companyId, source, a.rows, from);
  return { rows: f.rows, history: f.history || a.archive ? { ...(f.history || {}), ...(a.archive || {}) } : f.history };
}

// A report computed here rather than pulled from FMH. With nothing to compute
// (no POS file uploaded), the cache is left alone and the dashboard says so.
async function syncLocal(companyId, source) {
  if ((FMH_REPORTS[source] || {}).localBuild === 'alerts') {
    const b = await require('./alerts').buildFor(companyId, source);
    const meta = { ...(b ? b.meta : {}), local: true, last_mode: 'local' };
    const rows = b ? b.rows : [];
    await writeCache(companyId, source, null, rows, meta);
    return { data: rows, quota: meta, rowsFetched: 0, truncated: false, mode: 'local' };
  }
  if ((FMH_REPORTS[source] || {}).localBuild === 'marketing') {
    // Nothing uploaded yet still writes an empty report, so the widget says "no data" instead of waiting.
    const b = await require('./marketing').buildFor(companyId);
    const meta = { ...b.meta, local: true, last_mode: 'local' };
    await writeCache(companyId, source, null, b.rows, meta);
    return { data: b.rows, quota: meta, rowsFetched: 0, truncated: false, mode: 'local' };
  }
  if ((FMH_REPORTS[source] || {}).localBuild === 'parLevel') {
    const b = await require('./parLevel').buildFor(companyId);
    if (!b) return { data: [], quota: null, rowsFetched: 0, truncated: false, mode: 'local' };
    return { data: b.rows, quota: { ...b.meta, local: true }, rowsFetched: 0, truncated: false, mode: 'local' };
  }
  if ((FMH_REPORTS[source] || {}).localBuild === 'ckAudit') {
    const b = await require('./ckAudit').buildFor(companyId, source);
    if (!b) return { data: [], quota: null, rowsFetched: 0, truncated: false, mode: 'local' };
    return { data: b.rows, quota: { ...b.meta, local: true }, rowsFetched: 0, truncated: false, mode: 'local' };
  }
  const built = await require('./posSales').buildRows(companyId);
  if (!built) return { data: [], quota: null, rowsFetched: 0, truncated: false, mode: 'local' };
  const meta = { ...built.meta, local: true, last_mode: 'local' };
  await writeCache(companyId, source, null, built.rows, meta);
  return { data: built.rows, quota: meta, rowsFetched: 0, truncated: false, mode: 'local' };
}

async function refreshPosAfterRecipes(companyId) {
  try {
    const [[has]] = await pool.query(`SELECT 1 AS ok FROM fmh_report_cache WHERE company_id = ? AND cache_key = 'pos-sales'`, [companyId]);
    if (has) await syncLocal(companyId, 'pos-sales');
  } catch (err) {
    console.error(`POS re-cost after recipe sync failed (company ${companyId}):`, err.message);
  }
}

// opts.keepSyncedAt: a rebuild that read nothing from FMH (file upload) keeps
// the time FMH was last read.
// FMH sends an empty date as the start of Unix time ("1970-01-01…") or a zero
// date on some rows (seen on a GRN date: a PO "received 20,795 days ago").
// Those are no date at all: blank them, so no widget or alert counts days from 1970.
const NO_DATE_RE = /^(1970-01-01|0000-00-00|0001-01-01)/;
const DATE_KEY_RE = /(_date|_at)$/;
function cleanDates(rows) {
  if (!Array.isArray(rows)) return rows;
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    for (const k in r) if (DATE_KEY_RE.test(k) && typeof r[k] === 'string' && NO_DATE_RE.test(r[k])) r[k] = null;
  }
  return rows;
}

async function writeCache(companyId, source, grouping, rows, meta, opts = {}) {
  cleanDates(rows);
  const key = cacheKeyFor(source, grouping);
  const { gz, count } = cacheBlob.pack(rows);
  const metaJson = JSON.stringify(meta);
  await pool.query(
    `INSERT INTO fmh_report_cache (company_id, cache_key, data_json, data_gz, row_count, quota_json, synced_at)
     VALUES (?, ?, '', ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE data_json = '', data_gz = VALUES(data_gz), row_count = VALUES(row_count), quota_json = VALUES(quota_json), synced_at = ${opts.keepSyncedAt ? 'synced_at' : 'NOW()'}`,
    [companyId, key, gz, count, metaJson]
  );
  // File today's API rows into the rolling history (only reports with a row date; unchanged days skipped).
  if (!grouping && rows.length) {
    await require('./fmhArchive').capture(companyId, source, rows, null, { truncated: meta && meta.truncated }).catch((err) => console.error(`archive capture failed (${companyId}/${source}):`, err.message));
  }
  // Keep the last pull that had rows. An empty pull (a key with no access, a
  // quota that ran dry mid-month, a wrong window) must not erase it.
  if (rows.length) {
    await pool.query(
      `INSERT INTO fmh_cache_saved (company_id, cache_key, data_json, data_gz, row_count, quota_json, synced_at)
       VALUES (?, ?, '', ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE data_json = '', data_gz = VALUES(data_gz), row_count = VALUES(row_count), quota_json = VALUES(quota_json), synced_at = ${opts.keepSyncedAt ? 'synced_at' : 'NOW()'}`,
      [companyId, key, gz, count, metaJson]
    );
  }
  await pool.query(`DELETE FROM fmh_sync_errors WHERE company_id = ? AND cache_key = ?`, [companyId, key]);
}

async function recordSyncError(companyId, key, err) {
  try {
    await pool.query(
      `INSERT INTO fmh_sync_errors (company_id, cache_key, error_text, failed_at) VALUES (?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE error_text = VALUES(error_text), failed_at = NOW()`,
      [companyId, key, String((err && err.message) || err).slice(0, 500)]
    );
  } catch (e) {
    console.error('Could not record sync error:', e.message);
  }
}

async function getSaved(companyId, source, grouping = null) {
  const [[row]] = await pool.query(
    `SELECT data_json, data_gz, quota_json, synced_at FROM fmh_cache_saved WHERE company_id = ? AND cache_key = ?`,
    [companyId, cacheKeyFor(source, grouping)]
  );
  if (!row) return null;
  return { data: await shapedData(companyId, grouping, cleanDates(cacheBlob.unpack(row))), quota: row.quota_json ? JSON.parse(row.quota_json) : null, syncedAt: row.synced_at };
}

async function getSyncHealth(companyId, source, grouping = null) {
  const key = cacheKeyFor(source, grouping);
  const [[saved]] = await pool.query(`SELECT synced_at FROM fmh_cache_saved WHERE company_id = ? AND cache_key = ?`, [companyId, key]);
  const [[err]] = await pool.query(`SELECT error_text, failed_at FROM fmh_sync_errors WHERE company_id = ? AND cache_key = ?`, [companyId, key]);
  return {
    saved_synced_at: saved ? saved.synced_at : null,
    last_error: err ? err.error_text : null,
    last_error_at: err ? err.failed_at : null,
  };
}

// Every (source, grouping) pair a company actually shows somewhere. A widget
// opts into a grouping with "group_by" in its config; without one it reads the
// itemized pull, as every widget did before grouping existed.
// Every pull one widget needs.
//
// Most widgets need one. A pivot widget declares config.sources and needs
// several, because its whole job is to put two reports side by side — CK sales
// against CK purchases, say. Sync, the boot warm-up, the dashboard payload and
// the per-source access check all have to agree on that list, so they all call
// this rather than each deciding for itself.
function pullsForWidget(reportSource, config = {}) {
  const out = [];
  const seen = new Set();
  const add = (source, groupBy) => {
    const cfg = FMH_REPORTS[source];
    if (!cfg) return;
    const grouping = groupBy && cfg.groupings.includes(groupBy) ? groupBy : null;
    const key = cacheKeyFor(source, grouping);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ source, grouping });
  };
  // A computed source names the reports it is built from; they sync first.
  const withInputs = (source, groupBy) => {
    ((FMH_REPORTS[source] || {}).inputs || []).forEach((i) => add(i, null));
    add(source, groupBy);
  };
  if (Array.isArray(config.sources) && config.sources.length) {
    config.sources.forEach((s) => s && withInputs(s.source, s.group_by));
  } else {
    withInputs(reportSource, typeof config.group_by === 'string' ? config.group_by : null);
  }
  return out;
}

async function pullsUsedByCompany(companyId) {
  const [rows] = await pool.query(
    `SELECT t.report_source, t.default_config_json, w.config_json
     FROM dashboard_widgets w
     JOIN dashboards d ON d.id = w.dashboard_id
     JOIN widget_templates t ON t.id = w.widget_template_id
     WHERE d.company_id = ? AND d.active = TRUE`,
    [companyId]
  );
  const seen = new Map();
  rows.forEach((r) => {
    let merged = {};
    try {
      merged = { ...JSON.parse(r.default_config_json || '{}'), ...JSON.parse(r.config_json || '{}') };
    } catch {
      /* a malformed config falls back to itemized rather than dropping the widget */
    }
    pullsForWidget(r.report_source, merged).forEach((p) => seen.set(cacheKeyFor(p.source, p.grouping), p));
  });
  // Dashboard 2.0 reads the same six reports for every company, whatever
  // widgets the old dashboards hold.
  V2_SOURCES.forEach((source) => seen.set(cacheKeyFor(source, null), { source, grouping: null }));
  return [...seen.values()];
}

// The reports behind Dashboard 2.0 (lib/v2Reports.js), pulled every night.
const V2_SOURCES = ['purchase-analysis', 'po-summary', 'po-history', 'price-history', 'sales-analysis', 'sales-history'];

// Kept for callers that only care which reports a company uses.
async function sourcesUsedByCompany(companyId) {
  const pulls = await pullsUsedByCompany(companyId);
  return [...new Set(pulls.map((p) => p.source))];
}

// Syncs every pull a company needs. Per-pull failures are isolated and
// returned rather than thrown, so one bad report can't stop the rest.
function safeJson(text) {
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

// Rows a full pull of this report returned last time (falls back to what is cached).
function fullRowsOf(known) {
  return Number(known && known.meta && known.meta.full_rows) || Number(known && known.row_count) || 0;
}

// A big whole-table report: one flagged in FMH_REPORTS, or any full-table pull that
// last came back with HEAVY_ROWS or more. Incremental reports are cheap after the first pull.
function isHeavy(source, grouping, known) {
  const cfg = FMH_REPORTS[source] || {};
  if (cfg.local) return false;
  if (cfg.heavy && !grouping) return true;
  if (cfg.incremental && !grouping) return false;
  return fullRowsOf(known) >= HEAVY_ROWS;
}

// What one pull of each report would cost in FMH rows, from what the last pull returned.
// An incremental report re-reads only its recent days once its full pull is fresh.
// Estimates, not promises: a report never pulled has est_rows null.
async function estimatePulls(companyId, pulls) {
  const [rows] = await pool.query(`SELECT cache_key, row_count, quota_json, synced_at FROM fmh_report_cache WHERE company_id = ?`, [companyId]);
  const byKey = new Map(rows.map((r) => [r.cache_key, { row_count: r.row_count, meta: safeJson(r.quota_json), synced_at: r.synced_at }]));
  const items = pulls.map(({ source, grouping }) => {
    const cfg = FMH_REPORTS[source] || {};
    const key = cacheKeyFor(source, grouping);
    const known = byKey.get(key);
    const item = { key, source, grouping: grouping || null, label: cfg.label || source, est_rows: null, heavy: false, free: !!cfg.local };
    if (cfg.local) return { ...item, est_rows: 0 };
    item.heavy = isHeavy(source, grouping, known);
    const full = fullRowsOf(known);
    if (!known || !full) return item;
    const fullAt = known.meta.full_synced_at ? Date.parse(known.meta.full_synced_at) : 0;
    const inc = !grouping && cfg.incremental && fullAt && Date.now() - fullAt < FULL_REFRESH_DAYS * 86400000;
    item.est_rows = inc ? Math.max(1, Math.ceil((full * cfg.incremental.days) / SYNC_WINDOW_DAYS)) : full;
    item.incremental = !!inc;
    return item;
  });
  // The freshest quota line any of this company's pulls carries.
  let quota = null;
  let at = 0;
  for (const known of byKey.values()) {
    const q = known.meta;
    const t = new Date(known.synced_at).getTime();
    if (q && q.monthly_row_limit !== undefined && t >= at) { quota = q; at = t; }
  }
  const quotaOut = quota ? (() => {
    const limit = Number(quota.monthly_row_limit) || 0;
    const used = Number(quota.rows_used) || 0;
    return { limit, used, remaining: quota.rows_remaining ?? Math.max(0, limit - used), resets_at: quota.resets_at || null };
  })() : null;
  return { items, quota: quotaOut };
}

// `pulls` accepts {source, grouping} entries, or plain source strings.
// opts.cron: skip pulls refreshed in the last CRON_MIN_AGE_HOURS, and sources
// with cronEveryDays that are not due yet. opts.full: no incremental shortcut.
async function syncCompany(companyId, pulls = null, opts = {}) {
  const isLocal = (e) => !!(FMH_REPORTS[typeof e === 'string' ? e : e.source] || {}).local;
  // Computed reports go last, so they read the recipes this run just pulled.
  const list = [...(pulls || (await pullsUsedByCompany(companyId)))].sort((a, b) => isLocal(a) - isLocal(b));
  const results = {};
  const [ages] = opts.cron
    ? await pool.query(`SELECT cache_key, synced_at, row_count, quota_json FROM fmh_report_cache WHERE company_id = ?`, [companyId])
    : [[]];
  const syncedAt = new Map(ages.map((r) => [r.cache_key, new Date(r.synced_at).getTime()]));
  const metaOf = new Map(ages.map((r) => [r.cache_key, { row_count: r.row_count, meta: safeJson(r.quota_json) }]));
  for (const entry of list) {
    const { source, grouping } = typeof entry === 'string' ? { source: entry, grouping: null } : entry;
    const key = cacheKeyFor(source, grouping);
    if (opts.cron && syncedAt.has(key) && !isLocal(source)) {
      const ageH = (Date.now() - syncedAt.get(key)) / 3600000;
      const every = (FMH_REPORTS[source] && FMH_REPORTS[source].cronEveryDays) || 0;
      if (ageH < CRON_MIN_AGE_HOURS || (every && ageH < every * 24 - 4)) {
        results[key] = { ok: true, skipped: true };
        continue;
      }
      // Light mode: a big whole-table report waits for its weekly turn.
      const known = metaOf.get(key);
      if (opts.light && known && isHeavy(source, grouping, known) && ageH < HEAVY_EVERY_DAYS * 24 - 4) {
        results[key] = { ok: true, skipped: true, weekly: true };
        continue;
      }
    }
    try {
      const r = await syncOne(companyId, source, grouping, { full: !!opts.full });
      results[key] = { ok: true, rows: r.data.length, fetched: r.rowsFetched, mode: r.mode };
    } catch (err) {
      console.error(`FMH sync failed for company ${companyId} / "${key}":`, err.message);
      results[key] = { ok: false, error: err.message, code: err.code };
    }
  }
  return results;
}

// Every company that has an FMH key and isn't suspended. Used by the 1am cron.
async function syncAllCompanies() {
  const [companies] = await pool.query(
    `SELECT id, name, data_source, auto_sync_mode FROM companies WHERE (fmh_api_key_enc IS NOT NULL OR data_source = 'demo') AND status <> 'suspended'`
  );
  const out = {};
  const off = [];
  for (const c of companies) {
    const mode = c.data_source === 'demo' ? 'all' : c.auto_sync_mode; // demo data costs no quota
    // Off: pulled only by hand. Light: big whole-table reports wait for their weekly turn.
    if (mode === 'off') { off.push(`${c.id}:${c.name}`); continue; }
    out[`${c.id}:${c.name}`] = await syncCompany(c.id, null, { cron: true, light: mode === 'light' });
  }
  if (off.length) console.log(`Daily FMH sync: ${off.length} company(ies) have auto-fetch off: ${off.join(', ')}`);
  return out;
}

// A demo company's sample takes the shape of the business it described (one
// shop, no kitchen: lib/demoData.js shapeRows). Rows are shaped when generated;
// shaping again on read is a no-op for them and also covers a pull written by
// a sync that started before the answers were saved. Real companies: untouched.
const shapeMemo = new Map(); // companyId -> { at, shape }
async function demoShape(companyId) {
  const m = shapeMemo.get(Number(companyId));
  if (m && Date.now() - m.at < 5000) return m.shape;
  const [[c]] = await pool.query(`SELECT data_source, onboarding_json FROM companies WHERE id = ?`, [companyId]);
  let shape = null;
  if (c && c.data_source === 'demo' && c.onboarding_json) {
    try { shape = require('./demoData').shapeFor(JSON.parse(c.onboarding_json)); } catch (e) { /* none */ }
  }
  shapeMemo.set(Number(companyId), { at: Date.now(), shape });
  return shape;
}
// The first-run answers just changed the shape: read it fresh next time.
const forgetShape = (companyId) => shapeMemo.delete(Number(companyId));
async function shapedData(companyId, grouping, data) {
  const shape = await demoShape(companyId);
  return shape ? require('./demoData').shapeRows(data, shape, grouping) : data;
}

async function getCached(companyId, source, grouping = null) {
  const [[row]] = await pool.query(
    `SELECT data_json, data_gz, quota_json, synced_at FROM fmh_report_cache WHERE company_id = ? AND cache_key = ?`,
    [companyId, cacheKeyFor(source, grouping)]
  );
  if (!row) return null;
  return {
    data: await shapedData(companyId, grouping, cleanDates(cacheBlob.unpack(row))),
    quota: row.quota_json ? JSON.parse(row.quota_json) : null,
    syncedAt: row.synced_at,
  };
}

async function getSyncStatus(companyId) {
  const [rows] = await pool.query(
    `SELECT cache_key, synced_at, row_count AS rows_cached
     FROM fmh_report_cache WHERE company_id = ?`,
    [companyId]
  );
  return rows;
}

module.exports = {
  _syncWindow: syncWindow,
  forgetShape,
  FMH_REPORTS,
  SYNC_WINDOW_DAYS,
  V2_SOURCES,
  FULL_REFRESH_DAYS,
  mergeIncremental,
  COMMITTED_STATUSES,
  cacheKeyFor,
  requestFor,
  peekReport,
  pullsForWidget,
  syncOne,
  syncCompany,
  estimatePulls,
  isHeavy,
  HEAVY_ROWS,
  HEAVY_EVERY_DAYS,
  syncAllCompanies,
  pullsUsedByCompany,
  sourcesUsedByCompany,
  getCached,
  getSaved,
  getSyncHealth,
  getSyncStatus,
  writeCache,
  apiWindowStart,
  fetchRanged,
  cleanDates,
  splitRange,
  PAGE_SIZE,
  MAX_PAGES,
};
