// Big date-ranged FMH pulls are split into date pieces under the 10,000-row cap
// (lib/fmhCache.js fetchRanged). No DB or network: a fake FMH answers by date.
//   node scripts/test-fmh-chunks.js
const fc = require('../lib/fmhCache');

let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };

const day = (i) => new Date(Date.UTC(2026, 8, 20) + i * 86400000).toISOString().slice(0, 10);
const START = day(0), END = day(79);
// 80 days; `perDay(i)` PO lines on day i
function fakeFmh(perDay) {
  const all = [];
  for (let i = 0; i < 80; i++) for (let k = 0; k < perDay(i); k++) all.push({ order_date: day(i), po_number: `PO-${i}-${Math.floor(k / 3)}`, line: k });
  const calls = [];
  const call = async (cid, rk, ck, body) => {
    calls.push(body);
    const r = body.filters.date_range;
    const inRange = all.filter((x) => x.order_date >= r.start && x.order_date <= r.end);
    return { data: inRange.slice(body.offset, body.offset + body.limit), quota: { remaining: 1 } };
  };
  return { all, calls, call };
}
const cfg = fc.FMH_REPORTS['purchase-analysis'];
const extra = { limit: fc.PAGE_SIZE, offset: 0, filters: { date_range: { start: START, end: END, field: 'order_date' } } };

(async () => {
  // split pieces never overlap and cover every day
  const p = fc.splitRange(START, END, 3);
  check('pieces cover the window with no shared day', p[0].start === START && p[2].end === END && p[1].start > p[0].end && p[2].start > p[1].end, JSON.stringify(p));

  // small report: one request, as before
  let f = fakeFmh(() => 10);
  let r = await fc.fetchRanged(1, cfg, extra, { call: f.call });
  check('small report: one call, every row', f.calls.length === 1 && r.rows.length === 800 && !r.truncated, `${f.calls.length} calls, ${r.rows.length}`);

  // 24,000 rows and no hint (first ever pull): capped try, then halves until each fits — every row arrives
  f = fakeFmh(() => 300);
  r = await fc.fetchRanged(1, cfg, extra, { call: f.call });
  check('24,000 rows, first pull: every row, not capped', r.rows.length === 24000 && !r.truncated, `${r.rows.length} truncated=${r.truncated}`);
  const firstCalls = f.calls.length;

  // with the hint from the last pull: no wasted capped try
  f = fakeFmh(() => 300);
  r = await fc.fetchRanged(1, cfg, extra, { call: f.call, hint: 24000 });
  check('with last pull\'s size: pieces planned up front, every row, ~1 call per 1,000 rows', r.rows.length === 24000 && !r.truncated && f.calls.length <= 30 && f.calls.length < firstCalls, `${f.calls.length} calls (first pull ${firstCalls})`);
  check('no piece ever hits the 10-page cap when planned', f.calls.every((b) => b.offset < (fc.MAX_PAGES - 1) * fc.PAGE_SIZE));

  // a busy day: rows on that day still all come back
  f = fakeFmh((i) => (i === 40 ? 3000 : 100));
  r = await fc.fetchRanged(1, cfg, extra, { call: f.call, hint: 20000 });
  check('uneven days: every row', r.rows.length === 79 * 100 + 3000 && !r.truncated, `${r.rows.length}`);

  // one single day over the cap: kept capped and says so
  f = fakeFmh((i) => (i === 5 ? 12000 : 0));
  r = await fc.fetchRanged(1, cfg, extra, { call: f.call });
  check('a single day over 10,000 rows stays capped and flagged', r.truncated === true && r.rows.length === 10000, `${r.rows.length} ${r.truncated}`);

  // identical lines are real and kept
  f = fakeFmh(() => 0); f.all.push({ order_date: day(3), po_number: 'X', line: 1 }, { order_date: day(3), po_number: 'X', line: 1 });
  r = await fc.fetchRanged(1, cfg, extra, { call: f.call, hint: 20000 });
  check('two identical PO lines both kept', r.rows.length === 2);

  // grouped pulls are never split (totals per branch would repeat per piece)
  f = fakeFmh(() => 300);
  r = await fc.fetchRanged(1, cfg, { ...extra, group_by: 'branch' }, { call: f.call, hint: 24000 });
  check('grouped pull: not split', f.calls.every((b) => b.filters.date_range.start === START && b.filters.date_range.end === END));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
