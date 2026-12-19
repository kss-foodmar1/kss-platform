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
process.exit(bad?1:0);
