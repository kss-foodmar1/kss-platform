// DB times ("2026-12-19 17:15:00", MySQL NOW() on a UTC server) must show as Bangkok time (00:15 on the 20th), whatever zone the browser is in.
const fs=require('fs');
const src=fs.readFileSync('public/app.js','utf8');
const a=src.indexOf('// Times from the database'); const b=src.indexOf('\n}\n', src.indexOf('function fmtDateTime'))+3;
global.I18N={locale:()=> 'th-TH'};
eval(src.slice(a,b)+';global.fmtDateTime=fmtDateTime;global.dbTime=dbTime;');
let bad=0; const eq=(n,x,y)=>{ if(x!==y){bad++;console.log('FAIL',n,x,'!=',y);} else console.log('PASS',n); };
const f=(s)=>fmtDateTime(s).replace(/\s+/g,' ');
console.log(f('2026-12-19 17:15:00'), '|', f('2026-12-19T17:15:00Z'), '|', f('2026-12-20T00:15:00+07:00'), '|', f('2026-12-19 17:15:00.000'));
eq('db string -> Bangkok 00:15 on 20th', /20/.test(f('2026-12-19 17:15:00')) && /00:15/.test(f('2026-12-19 17:15:00')), true);
eq('Z ISO same instant same text', f('2026-12-19T17:15:00Z'), f('2026-12-19 17:15:00'));
eq('offset ISO same instant', f('2026-12-20T00:15:00+07:00'), f('2026-12-19 17:15:00'));
eq('fraction ok', f('2026-12-19 17:15:00.000'), f('2026-12-19 17:15:00'));
eq('null', fmtDateTime(null), null);
eq('ago: db string = now-5min', Math.round((Date.now()-dbTime(new Date(Date.now()-5*60000).toISOString().slice(0,19).replace('T',' ')).getTime())/60000), 5);


// ---- dbTime accepts Date / number ----
{
  eq('dbTime(number) is that instant', dbTime(1766200000000).getTime(), 1766200000000);
  eq('dbTime(Date) is that instant', dbTime(new Date(1766200000000)).getTime(), 1766200000000);
}
// ---- empty / junk values never produce Invalid Date ----
{
  for (const v of [null, undefined, '', 'junk', '0000-00-00 00:00:00', NaN]) eq('dbTime(' + String(v) + ') is null', dbTime(v), null);
  eq('fmtDateTime(junk) is null', fmtDateTime('junk'), null);
}
// ---- Bangkok day helpers: 00:30 Bangkok on 20 Dec = 17:30 UTC on the 19th ----
{
  const { bkkToday, bkkDaysAgo, bkkMonth } = require('../lib/bkkDate');
  const t = Date.parse('2026-12-19T17:30:00Z');
  eq('bkkToday at 00:30 Bangkok', bkkToday(t), '2026-12-20');
  eq('bkkDaysAgo(14)', bkkDaysAgo(14, t), '2026-12-06');
  eq('bkkMonth across month end', bkkMonth(Date.parse('2026-11-30T18:00:00Z')), '2026-12');
  const realNow = Date.now; Date.now = () => t;
  try {
    const { _syncWindow } = require('../lib/fmhCache');
    if (_syncWindow) { const w = _syncWindow(30); eq('syncWindow end is Bangkok yesterday (complete days only)', w.end, '2026-12-19'); eq('syncWindow start', w.start, '2026-11-19'); }
  } finally { Date.now = realNow; }
}
// ---- daysUntil counts Bangkok days, at 00:30 Bangkok too (= 17:30 UTC the day before) ----
{
  const { daysUntil } = require('../lib/health');
  const at0030 = Date.parse('2026-12-19T17:30:00Z'); // 20 Dec 00:30 Bangkok
  eq('ends today (plain date) at 00:30 Bangkok = 0 days', daysUntil('2026-12-20', at0030), 0);
  eq('ends tomorrow at 00:30 Bangkok = 1 day', daysUntil('2026-12-21', at0030), 1);
  eq('ends yesterday = -1', daysUntil('2026-12-19', at0030), -1);
  eq('DB datetime in UTC is moved to Bangkok day', daysUntil('2026-12-19 17:15:00', at0030), 0);
  eq('late evening Bangkok same day', daysUntil('2026-12-20', Date.parse('2026-12-20T16:30:00Z')), 0);
  eq('null / junk', [daysUntil(null, at0030), daysUntil('junk', at0030)].join(), ',');
}
// ---- API timestamps with a zone become Bangkok wall time (FMH order_date edge) ----
{
  const assert2 = require('assert');
  const { toBkkWall, bkkRowDates } = require('../lib/bkkDate');
  assert2.strictEqual(toBkkWall('2026-12-19T17:30:00Z'), '2026-12-20 00:30:00');
  assert2.strictEqual(toBkkWall('2026-12-19T17:30:00.000+00:00'), '2026-12-20 00:30:00');
  assert2.strictEqual(toBkkWall('2026-12-20T00:30:00+07:00'), '2026-12-20 00:30:00');
  assert2.strictEqual(toBkkWall('2026-12-19'), '2026-12-19');
  assert2.strictEqual(toBkkWall('2026-12-19 10:00:00'), '2026-12-19 10:00:00');
  assert2.strictEqual(toBkkWall(null), null);
  const r = bkkRowDates({ order_date: '2026-12-19T20:00:00Z', po_number: '2026-12-19T20:00:00Z', qty: 3 });
  assert2.deepStrictEqual(r, { order_date: '2026-12-20 03:00:00', po_number: '2026-12-19T20:00:00Z', qty: 3 });
  console.log('PASS zoned API timestamps -> Bangkok day');
}

process.exit(bad ? 1 : 0);
