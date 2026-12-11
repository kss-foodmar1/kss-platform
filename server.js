require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const cron = require('node-cron');
const path = require('path');
const fs = require('fs');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const dashboardRoutes = require('./routes/dashboards');
const settingsRoutes = require('./routes/settings');
const adminRoutes = require('./routes/admin');
const billingRoutes = require('./routes/billing');
const billing = require('./lib/billing');
const { withTrigger } = require('./lib/fmhUsage');
// FMH_AUTO_SYNC=off stops the nightly sync and the boot warm-up (e.g. on staging
// when it shares an FMH key with production and would spend the quota twice).
const AUTO_SYNC = String(process.env.FMH_AUTO_SYNC || 'on').toLowerCase() !== 'off';
const { syncAllCompanies, syncCompany, pullsUsedByCompany, cacheKeyFor } = require('./lib/fmhCache');
const pool = require('./db/pool');

const app = express();

// Cache busting for the app shell.
//
// "no-cache, must-revalidate" asks the browser to revalidate, and twice now it
// has served a stale app.js anyway while the new server code was already
// running — which produces the worst kind of bug report, because the symptom
// (a 500, then "[object Object]") points at the new server code rather than at
// a months-old script still in the browser's memory cache.
//
// So the asset URLs change instead of asking nicely: every deploy gets a new
// stamp, index.html is rewritten to reference /app.js?v=<stamp>, and a URL the
// browser has never seen cannot be served from cache. The stamp is the newest
// mtime among the shell files, so it changes exactly when they do and stays
// stable across restarts that changed nothing.
const SHELL_FILES = ['app.js', 'admin.js', 'ops.js', 'selfserve.js', 'style.css', 'index.html', 'i18n.js', 'i18n-en.js', 'pos-parse.js', 'fmh-file.js'];
const ASSET_VERSION = (() => {
  try {
    const newest = SHELL_FILES.reduce((max, f) => {
      const t = fs.statSync(path.join(__dirname, 'public', f)).mtimeMs;
      return t > max ? t : max;
    }, 0);
    return Math.floor(newest).toString(36);
  } catch {
    return Date.now().toString(36); // can't stat: fall back to per-boot
  }
})();

// Sign-in page style: the illustrated split layout on production, the plain
// card elsewhere (staging keeps the old look). LOGIN_STYLE=hero|plain wins.
const LOGIN_HERO = (() => {
  const set = String(process.env.LOGIN_STYLE || '').toLowerCase();
  if (set === 'hero' || set === 'plain') return set === 'hero';
  return String(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || '').toLowerCase() === 'production';
})();

const SHELL_HTML = (() => {
  let raw = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  if (LOGIN_HERO) raw = raw.replace('<html lang="th">', '<html lang="th" class="login-hero-on">');
  // Any Railway environment other than production (staging) says so in the browser tab.
  // TAB_TITLE wins when set.
  const envName = String(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || '').toLowerCase();
  const tab = process.env.TAB_TITLE || (envName && envName !== 'production' ? 'KSS Dashboard (Play)' : '');
  if (tab) raw = raw.replace('<title>KSS Dashboard</title>', `<title>${tab.replace(/[<>&]/g, '')}</title>`);
  return raw.replace(/(src|href)="\/(app\.js|admin\.js|ops\.js|library\.js|explain\.js|aichat\.js|helpfaq\.js|selfserve\.js|style\.css|i18n\.js|i18n-en\.js|pos-parse\.js|fmh-file\.js)"/g, `$1="/$2?v=${ASSET_VERSION}"`);
})();

function sendShell(res) {
  res.set('Cache-Control', 'no-cache, must-revalidate');
  res.type('html').send(SHELL_HTML);
}

// gzip responses: a dashboard with a year of uploaded FMH history sends
// several MB of JSON per report, which compresses about tenfold.
app.use(compression());

// Canonical host: once PUBLIC_BASE_URL is set and CANONICAL_REDIRECT=on, page
// requests on any other host (e.g. the old *.up.railway.app address) are sent
// to the canonical domain. Only GET/HEAD outside /api, so webhooks (LINE,
// Omise) and API clients on the old address keep working.
const CANON = process.env.PUBLIC_BASE_URL && process.env.CANONICAL_REDIRECT === 'on'
  ? (() => { try { return new URL(process.env.PUBLIC_BASE_URL); } catch (e) { return null; } })() : null;
if (CANON) {
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) return next();
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (!host || host === CANON.host.toLowerCase() || /^(localhost|127\.0\.0\.1)(:|$)/.test(host)) return next();
    res.redirect(301, CANON.origin + req.originalUrl);
  });
}

// Keep the raw bytes of webhook bodies: Omise's signature is over them.
// 20mb: a POS upload is daily totals, but a few months of a large chain adds up.
app.use(express.json({ limit: '20mb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/webhooks/') || req.originalUrl.startsWith('/webhook/')) req.rawBody = buf; } }));
app.use(cookieParser());

// The shell is served from memory with versioned asset URLs, so it never comes
// from the static handler.
app.get(['/', '/index.html'], (req, res) => sendShell(res));

app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, filePath) => {
      // A versioned URL can be cached hard; anything else must revalidate.
      const versioned = SHELL_FILES.some((f) => filePath.endsWith(path.sep + f));
      res.setHeader('Cache-Control', versioned ? 'no-cache, must-revalidate' : 'public, max-age=300');
    },
  })
);

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/dashboards', dashboardRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/admin/ops', require('./routes/ops').adminRouter);
app.use('/api/support', require('./routes/ops').customerRouter);
app.use('/api/health', require('./routes/ops').healthRouter);
app.use('/api/admin/self-serve', require('./routes/selfServe').adminRouter);
app.use('/api/admin/billing', billingRoutes.adminRouter);
app.use('/api/admin', adminRoutes);
app.use('/api/pos', require('./routes/pos'));
app.use('/api/marketing', require('./routes/marketing'));
app.use('/api/fmh-files', require('./routes/fmhFiles'));
app.use('/api/announcements', require('./routes/announcements'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/pay', billingRoutes.publicRouter);
app.use('/api/signup', require('./routes/selfServe').publicRouter);
app.use('/api/subscription', require('./routes/selfServe').subscriptionRouter);
app.use('/api/webhooks/line', require('./routes/line').webhookRouter);
app.use('/api/webhooks/eats365', require('./routes/eats365Webhook').router);
app.use('/webhook', require('./routes/eats365Webhook').router); // Eats365 calls <host>/webhook/<event>
app.use('/api/line', require('./routes/line').router);
app.use('/api/v2', require('./routes/v2'));
app.use('/api/webhooks', billingRoutes.webhookRouter);
// Back from the bank's 3-D Secure page after a card charge (lib/cardRenew.js).
app.get('/pay/card-return/:token', async (req, res) => {
  let st = null;
  try { st = await require('./lib/cardRenew').afterReturn(req.params.token); } catch (e) { console.error('Card return failed:', e.message); }
  res.redirect(303, `/?card=${st === 'paid' ? 'paid' : st === 'failed' ? 'failed' : 'pending'}`);
});
app.get('/pay/:token', (req, res, next) => {
  if (!require('./lib/omise').paymentsEnabled()) return next();
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'pay.html'));
});

// KSS Dashboard 2.0: its own page (public/v2), separate from the old app.
app.get(['/v2', '/v2/*'], (req, res, next) => (req.path.match(/\.[a-z0-9]+$/i) ? next() : res.sendFile(path.join(__dirname, 'public', 'v2', 'index.html'))));

app.get('/health', (req, res) => res.json({ ok: true }));

// SPA fallback: any non-API route serves the app shell.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  sendShell(res);
});

app.use((err, req, res, next) => {
  // A body express could not parse is the caller's mistake, not ours. Saying
  // "Server error" for it sends whoever is debugging to the wrong place.
  if (err && err.type === 'entity.parse.failed') {
    console.error('Malformed JSON body on', req.method, req.originalUrl);
    return res.status(400).json({ error: 'ส่งข้อมูลมาในรูปแบบที่อ่านไม่ได้' });
  }
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

function logSync(label, results) {
  Object.entries(results).forEach(([source, r]) => {
    if (r.skipped) return;
    if (r.ok) console.log(`  ${label} "${source}" ok: ${r.rows} rows (${r.mode || 'full'}, fetched ${r.fetched ?? r.rows})`);
    else console.error(`  ${label} "${source}" failed: ${r.error}`);
  });
}

// Daily FMH sync at 1am Asia/Bangkok: every company with an FMH key, only the
// report sources that company's widgets actually use.
cron.schedule(
  '0 1 * * *',
  async () => {
    if (!AUTO_SYNC) return console.log('Daily FMH sync skipped (FMH_AUTO_SYNC=off)');
    console.log('Running daily FMH sync (1am Asia/Bangkok)...');
    try {
      const all = await withTrigger('cron', () => syncAllCompanies());
      Object.entries(all).forEach(([company, results]) => logSync(company, results));
    } catch (err) {
      console.error('Daily FMH sync failed:', err.message);
    }
  },
  { timezone: 'Asia/Bangkok' }
);

// Billing: every 10 minutes settle any QR that was paid but whose webhook never
// arrived (Omise does not guarantee retries); daily 02:00 apply expiry rules.
cron.schedule('*/10 * * * *', () => require('./lib/omise').paymentsEnabled() && billing.reconcilePending().catch((e) => console.error('Reconcile failed:', e.message)), { timezone: 'Asia/Bangkok' });
cron.schedule(
  '0 2 * * *',
  async () => {
    try {
      const r = await billing.enforceExpiry();
      if (r.suspended) console.log(`Billing: suspended ${r.suspended} company(ies) past subscription + grace`);
    } catch (e) {
      console.error('Billing expiry check failed:', e.message);
    }
  },
  { timezone: 'Asia/Bangkok' }
);

// LINE bot: 08:30 every day, send the branch alert to each bound group when
// the flagged list changed (see lib/line.js).
cron.schedule(
  '30 8 * * *',
  () => require('./lib/line').runDaily(process.env.PUBLIC_BASE_URL ? process.env.PUBLIC_BASE_URL.replace(/\/$/, '') : '').catch((e) => console.error('LINE daily failed:', e.message)),
  { timezone: 'Asia/Bangkok' }
);

// KSS Dashboard 2.0: every hour in each company's work hours, read the data again and let
// the LINE agent chase what is open (lib/v2/line.js decides who is due).
cron.schedule('5 * * * *', () => require('./lib/v2/line').runHourly().catch((e) => console.error('v2 hourly failed:', e.message)), { timezone: 'Asia/Bangkok' });

// Support reports: finished ones are deleted after a year (they can hold free text).
cron.schedule('20 3 * * *', () => require('./routes/ops').purgeOld().catch((e) => console.error('Support purge failed:', e.message)), { timezone: 'Asia/Bangkok' });

// Card auto-renew: 06:15 every day, charge plans ending tomorrow (or unpaid since).
cron.schedule(
  '15 6 * * *',
  () => require('./lib/cardRenew').renewDue({ baseUrl: process.env.PUBLIC_BASE_URL ? process.env.PUBLIC_BASE_URL.replace(/\/$/, '') : '' })
    .then((r) => r && (r.charged || r.failed || r.pending) && console.log('Card renew:', JSON.stringify(r)))
    .catch((e) => console.error('Card renew failed:', e.message)),
  { timezone: 'Asia/Bangkok' }
);

// On boot, fill in any company that has a key but is missing cached data for
// a source it uses (fresh deploy, new widget, key just added) instead of
// leaving those widgets empty until 1am.
async function syncMissingOnBoot() {
  if (!AUTO_SYNC) return console.log('Boot FMH sync skipped (FMH_AUTO_SYNC=off)');
  try {
    const [companies] = await pool.query(
      `SELECT id, name FROM companies WHERE (fmh_api_key_enc IS NOT NULL OR data_source = 'demo') AND status <> 'suspended'
         AND (auto_sync_mode <> 'off' OR data_source = 'demo')`
    );
    for (const c of companies) {
      const used = await pullsUsedByCompany(c.id);
      const [cached] = await pool.query(`SELECT cache_key FROM fmh_report_cache WHERE company_id = ?`, [c.id]);
      const have = new Set(cached.map((r) => r.cache_key));
      const missing = used.filter((p) => !have.has(cacheKeyFor(p.source, p.grouping)));
      if (!missing.length) continue;
      console.log(`Boot sync for company ${c.id} (${c.name}): ${missing.map((p) => cacheKeyFor(p.source, p.grouping)).join(', ')}`);
      logSync(`${c.id}:${c.name}`, await withTrigger('boot', () => syncCompany(c.id, missing)));
    }
  } catch (err) {
    console.error('Boot sync failed:', err.message);
  }
}

// Demo companies run on generated data (lib/demoData.js), so a deploy that
// changes the demo business (new recipes, say) must reach their caches now,
// not when the weekly recipe re-pull comes round. Rebuilding costs no quota.
async function rebuildDemoOnBoot() {
  try {
    const [companies] = await pool.query(`SELECT id, name FROM companies WHERE data_source = 'demo' AND status <> 'suspended'`);
    for (const c of companies) {
      const [cached] = await pool.query(`SELECT cache_key FROM fmh_report_cache WHERE company_id = ?`, [c.id]);
      const pulls = cached.map((r) => {
        const [source, grouping] = r.cache_key.split('|');
        return { source, grouping: grouping || null };
      });
      if (!pulls.length) continue;
      const results = await syncCompany(c.id, pulls, { full: true });
      const failed = Object.entries(results).filter(([, r]) => !r.ok);
      console.log(`Demo data rebuilt for company ${c.id} (${c.name}): ${pulls.length} pulls${failed.length ? `, ${failed.length} failed` : ''}`);
    }
  } catch (err) {
    console.error('Demo rebuild failed:', err.message);
  }
}

// Demo companies: rebuild every night (00:15) whatever FMH_AUTO_SYNC says — generated data must
// follow the calendar or the demo looks stale (yesterday's "today", PO ages that stop growing).
cron.schedule('15 0 * * *', () => rebuildDemoOnBoot(), { timezone: 'Asia/Bangkok' });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`KSS Platform listening on port ${PORT}`);
  rebuildDemoOnBoot()
    .then(() => require('./lib/fmhArchive').captureAllCached().then((n) => n && console.log(`History archive: filed ${n} day(s) from existing caches`)).catch((e) => console.error('Archive boot capture failed:', e.message)))
    .then(syncMissingOnBoot);
});
