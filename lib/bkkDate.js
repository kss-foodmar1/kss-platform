// Bangkok calendar days as YYYY-MM-DD. The server runs in UTC, so
// new Date().toISOString().slice(0,10) is "yesterday" from 00:00 to 07:00 Bangkok time.
const BKK_MS = 7 * 3600 * 1000;
const bkkDayOf = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);
const bkkToday = (now = Date.now()) => bkkDayOf(now);
const bkkDaysAgo = (n, now = Date.now()) => bkkDayOf(now - n * 86400000);
const bkkMonth = (now = Date.now()) => bkkDayOf(now).slice(0, 7);
module.exports = { bkkDayOf, bkkToday, bkkDaysAgo, bkkMonth };
