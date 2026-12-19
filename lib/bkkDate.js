// Bangkok calendar days as YYYY-MM-DD. The server runs in UTC, so
// new Date().toISOString().slice(0,10) is "yesterday" from 00:00 to 07:00 Bangkok time.
const BKK_MS = 7 * 3600 * 1000;
const bkkDayOf = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);
const bkkToday = (now = Date.now()) => bkkDayOf(now);
const bkkDaysAgo = (n, now = Date.now()) => bkkDayOf(now - n * 86400000);
const bkkMonth = (now = Date.now()) => bkkDayOf(now).slice(0, 7);

// An API timestamp that carries a zone ("2026-12-19T17:30:00Z", "...+00:00") is moved to
// Bangkok wall time "YYYY-MM-DD HH:MM:SS", so every later slice(0,10) is the Bangkok day.
// Plain dates, zone-less datetimes and non-dates come back unchanged.
const ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const toBkkWall = (v) => {
  if (typeof v !== 'string' || !ZONED.test(v)) return v;
  const ms = Date.parse(v.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(ms) ? new Date(ms + BKK_MS).toISOString().slice(0, 19).replace('T', ' ') : v;
};
const bkkRowDates = (row) => {
  if (!row || typeof row !== 'object') return row;
  let out = row;
  for (const k of Object.keys(row)) {
    if (!/(_date|_at)$/.test(k)) continue;
    const v = toBkkWall(row[k]);
    if (v !== row[k]) { if (out === row) out = { ...row }; out[k] = v; }
  }
  return out;
};
module.exports = { bkkDayOf, bkkToday, bkkDaysAgo, bkkMonth, toBkkWall, bkkRowDates };
