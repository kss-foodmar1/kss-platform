// LINE digest and bot behaviour (lib/line.js) against a local mock of the LINE API, through ONE
// special bot and ONE group: signature check, binding by code, ignoring other groups, the "สถานะ"
// reply, the digest and its de-duplication, quota counting, the daily-number picks, and secrets
// never leaving the server in clear text. Several groups / the central bot: test-line-groups.js.
// Needs the DB in the env.
const http = require('http');
const crypto = require('crypto');
const pool = require('../db/pool');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };
const sent = [];
const mock = http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => { sent.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
});
(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.LINE_API_BASE = `http://127.0.0.1:${mock.address().port}`;
  const line = require('../lib/line');
  const [[demo]] = await pool.query(`SELECT id FROM companies WHERE data_source = 'demo' ORDER BY id LIMIT 1`);
  if (!demo) { console.log('no demo company — skipped'); process.exit(0); }
  const id = demo.id;
  await pool.query(`DELETE FROM company_line WHERE company_id = ?`, [id]);
  await pool.query(`DELETE FROM line_bots WHERE company_id = ?`, [id]); // its groups, codes and sent-tracking go with them
  await pool.query(`DELETE FROM line_usage_group WHERE company_id = ?`, [id]);
  await pool.query(`DELETE FROM alert_events WHERE company_id = ?`, [id]);
  const SECRET = 'test-secret-abc123', TOKEN = 'test-token-xyz789';
  const bots = line.bots, groups = line.groups;
  const v0 = await line.publicView(id, 'https://x.test', { kss: true });
  check('no special bot yet: only the central bot is listed', v0.bots.length === 1 && v0.bots[0].kind === 'central' && v0.groups.length === 0 && v0.ready === false);
  const bot = await bots.addSpecial(id, { name: 'บอทเทส', channel_secret: SECRET, access_token: TOKEN, monthly_quota: 300 });
  await line.save(id, { enabled: true });
  const [[row]] = await pool.query(`SELECT * FROM line_bots WHERE id = ?`, [bot.id]);
  check('keys stored encrypted', !JSON.stringify(row).includes(SECRET) && !JSON.stringify(row).includes(TOKEN));
  const v1 = await line.publicView(id, 'https://x.test', { kss: true });
  const vb1 = v1.bots.find((x) => x.id === bot.id);
  check('KSS view never returns the keys, shows the webhook', !JSON.stringify(v1).includes(SECRET) && !JSON.stringify(v1).includes(TOKEN) && /\/api\/webhooks\/line\/[0-9a-f]{36}$/.test(vb1.webhook_url) && vb1.has_secret && vb1.has_token, JSON.stringify(vb1));
  const vc = await line.publicView(id, 'https://x.test', { kss: false });
  check('a company admin sees the bot by name only (no webhook, no hints)', !JSON.stringify(vc).includes('webhook_url') && !JSON.stringify(vc).includes('secret_hint'));
  const key = bot.webhook_key;
  const post = async (events, secret = SECRET, k = key) => {
    const raw = Buffer.from(JSON.stringify({ events }));
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
    return line.handleWebhook(k, raw, sig, JSON.parse(raw.toString()));
  };
  check('wrong signature → 401', (await post([], 'nope')) === 401);
  let ev = (await bots.get(bot.id)).last_event_note;
  check('wrong signature is explained for KSS', /ลายเซ็นไม่ตรง/.test(ev), ev);
  check('Verify (no events) → 200 and noted', (await post([])) === 200 && /Verify ผ่าน/.test((await bots.get(bot.id)).last_event_note));
  check('unknown key → 404', (await post([], SECRET, 'zzz')) === 404);
  const G1 = { type: 'group', groupId: 'Gexec1' }, G2 = { type: 'group', groupId: 'Gother' };
  check('join accepted', (await post([{ type: 'join', source: G1, replyToken: 'r1' }])) === 200);
  check('an unbound group is greeted with how to bind, and nothing is bound', sent.filter((x) => x.url === '/v2/bot/message/reply').length === 1 && /ผูก/.test(sent.find((x) => x.url === '/v2/bot/message/reply').body.messages[0].text) && (await groups.groupsOf(id)).length === 0);
  const code = await groups.createCode(id, bot.id, 'ผู้บริหาร');
  await post([{ type: 'message', source: G1, replyToken: 'rb', message: { type: 'text', text: `ผูก ${code.code}` } }]);
  const gs1 = await groups.groupsOf(id);
  check('the code ties the group to the company and names it in the reply', gs1.length === 1 && gs1[0].group_id === 'Gexec1' && gs1[0].label === 'ผู้บริหาร' && sent[sent.length - 1].url === '/v2/bot/message/reply' && sent[sent.length - 1].auth === `Bearer ${TOKEN}` && /เชื่อมกลุ่มนี้กับ/.test(sent[sent.length - 1].body.messages[0].text));
  check('the code is single-use', (await groups.codesOf(id)).length === 0);
  check('a new group starts with no cards chosen', Array.isArray(gs1[0].watchers) && gs1[0].watchers.length === 0);
  // The rest of this test is about a group that gets every card.
  await groups.updateGroup(id, gs1[0].id, { watchers: null, numbers: true });
  check('watchers null = every card', (await groups.groupsOf(id))[0].watchers === null);
  const nb = sent.length;
  await post([{ type: 'message', source: G1, replyToken: 'rx', message: { type: 'text', text: 'hello' } }]);
  check('ordinary chat in the group is not answered', sent.length === nb);
  await post([{ type: 'message', source: G2, replyToken: 'r2', message: { type: 'text', text: 'สถานะ' } }]);
  check('other group ignored (no reply, no binding)', sent.length === nb && (await groups.groupsOf(id)).length === 1);
  await post([{ type: 'message', source: { type: 'user', userId: 'U1' }, replyToken: 'r3', message: { type: 'text', text: 'สถานะ' } }]);
  check('1:1 chat ignored', sent.length === nb);
  await post([{ type: 'message', source: G1, replyToken: 'r4', message: { type: 'text', text: 'สถานะ' } }]);
  const st = sent[sent.length - 1];
  const stTxt = JSON.stringify(st.body.messages);
  check('"สถานะ" replies with the summary card listing every open topic (branch audit + price)', sent.length === nb + 1 && st.body.messages[0].type === 'flex' && /สถานะตอนนี้/.test(stTxt) && /บางนา/.test(stTxt) && /กุ้งขาว/.test(stTxt) && /ยังเปิดอยู่/.test(stTxt), stTxt.slice(0, 300));
  const a1 = await line.sendAlert(id, { base: 'https://app.test' });
  const p = sent.filter((x) => x.url === "/v2/bot/message/push").pop();
  const flexStr = JSON.stringify(p.body.messages[0]);
  const q1 = await line.publicView(id, 'https://x.test');
  const qb = q1.quota.bots.find((x) => x.bot_id === bot.id);
  check('quota counts the push, charging a middling size when LINE will not say how big the group is', qb.used >= 1 && qb.used === bots.DEFAULT_MEMBERS() && qb.limit === 300 && q1.groups[0].used === qb.used, JSON.stringify(qb));
  check('digest pushed to the group as one flex message', a1.sent && a1.count >= 7 && p.url === '/v2/bot/message/push' && p.body.to === 'Gexec1' && p.body.messages.length <= 2 && p.body.messages.every((m) => m.type === 'flex'), JSON.stringify(a1)); // 2.0: the Awaiting GRN board rides in the same push
  check('digest carries all three findings and no link button (Dashboard 2.0)', /สิ่งที่ควรดูวันนี้/.test(flexStr) && flexStr.includes('สาขา บางนา') && flexStr.includes('กุ้งขาว') && !flexStr.includes('"type":"uri"'));
  check('digest leaves out what is normal or below the baht floor', !flexStr.includes('สาขา สยาม:') && !flexStr.includes('มะนาว'));
  check('stale PO / SO are summarised (count, value, oldest) with the oldest few', /PO รับของแล้ว ยังไม่ปิด: \d+ ใบ · ฿[\d,]+ · เก่าสุด \d+ วัน/.test(flexStr) && /SO ครัวกลางค้างไม่ปิด: 3 ใบ/.test(flexStr) && /และอีก \d+ ใบใน Dashboard/.test(flexStr));
  const n = sent.filter((x) => x.url === '/v2/bot/message/push').length;
  const a2 = await line.sendAlert(id, { base: 'https://app.test' });
  await bots.updateSpecial(id, bot.id, { monthly_quota: 10 });
  const g0 = (await groups.groupsOf(id))[0];
  await pool.query(`UPDATE line_usage_group SET messages = 9 WHERE line_group_id = ? AND month = ?`, [g0.id, bots.monthOf()]);
  const qw = (await line.publicView(id, 'https://x.test')).quota.bots.find((x) => x.bot_id === bot.id);
  check('quota warns at 80% and shows 90%', qw.level === 'warn' && qw.pct === 90, JSON.stringify(qw));
  await pool.query(`UPDATE line_usage_group SET month = '2020-01' WHERE line_group_id = ?`, [g0.id]);
  await bots.updateSpecial(id, bot.id, { monthly_quota: 300 });
  check('quota resets when the month changes', (await line.publicView(id, 'https://x.test')).quota.bots.find((x) => x.bot_id === bot.id).used === 0);
  check('nothing new → nothing sent', a2.sent === false && sent.filter((x) => x.url === '/v2/bot/message/push').length === n, JSON.stringify(a2));
  await pool.query(`UPDATE alert_events SET sig = 'worse' WHERE company_id = ? AND watcher = 'price' AND finding_key LIKE 'SEA-001%'`, [id]);
  const alerts = require('../lib/alerts');
  const realEval = alerts.evaluate;
  alerts.evaluate = async (c, k) => ({ findings: [], note: '' }); // keep the hand-made "worse" sig for this send
  const a3 = await line.sendAlert(id, { base: 'https://app.test' });
  alerts.evaluate = realEval;
  const lastPush = () => sent.filter((x) => x.url === '/v2/bot/message/push').pop();
  const p3 = JSON.stringify(lastPush().body.messages[0]);
  check('a finding that got worse is sent again, alone', a3.sent && a3.count === 1 && p3.includes('กุ้งขาว') && !p3.includes('หมูสามชั้น') && !p3.includes('PO ค้าง') && /ยังเปิดอยู่อีก \d+ เรื่องที่แจ้งไปแล้ว/.test(p3), p3.slice(0, 400));
  await alerts.saveSettings(id, { price: { line: false } });
  const a4 = await line.sendAlert(id, { force: true, base: 'https://app.test' });
  const p4 = JSON.stringify(lastPush().body.messages[0]);
  check('a watcher switched off for LINE is left out', a4.sent && p4.includes('บางนา') && !p4.includes('กุ้งขาว'), p4.slice(0, 300));
  const v2 = await line.publicView(id, 'https://x.test');
  check('Admin view lists watchers with their LINE switch', v2.watchers.length === 6 && v2.watchers.every((w) => w.about && w.about.sees) && v2.watchers.find((w) => w.key === 'price').line === false && v2.watchers.find((w) => w.key === 'ck').line === true);
  await alerts.saveSettings(id, { price: { line: true } });
  // ---- daily summary picks ----
  const sm = require('../lib/lineSummary');
  const sv = await sm.view(id);
  check('summary list: every family present, defaults ticked', sv.length === 7 && sv.find((x) => x.key === 'cks_sales').selected === true && sv.find((x) => x.key === 'wastage').selected === false);
  await sm.save(id, ['pos_sales', 'nope']);
  const sv2 = await sm.view(id);
  check('summary picks saved, unknown keys dropped', sv2.filter((x) => x.selected).map((x) => x.key).join() === 'pos_sales');
  await require('../lib/alerts').saveSettings(id, { po: { line: true } });
  check('saving alert settings keeps the summary picks', (await sm.view(id)).find((x) => x.key === 'pos_sales').selected === true);
  const nums = await sm.numbers(id, require('../lib/alerts').bkkToday());
  check('numbers only for ticked families', nums.length <= 1 && nums.every((n) => /ขายหน้าร้าน/.test(n.label)), JSON.stringify(nums));
  const [[bare]] = await pool.query(`SELECT c.id FROM companies c WHERE NOT EXISTS (SELECT 1 FROM dashboards d WHERE d.company_id = c.id) ORDER BY c.id LIMIT 1`);
  if (bare) {
    await line.ensure(bare.id);
    const vb = await sm.view(bare.id);
    check('a family no dashboard uses is unavailable and never selected', vb.every((x) => !x.available && !x.selected), JSON.stringify(vb));
    await pool.query(`DELETE FROM company_line WHERE company_id = ?`, [bare.id]);
  }
  await sm.save(id, ['cks_sales', 'purchases']);
  const [[sd]] = await pool.query(`SELECT summary_day FROM line_groups WHERE company_id = ?`, [id]);
  check('first digest of the day marks the numbers as sent', sd.summary_day === require('../lib/alerts').bkkToday(), String(sd.summary_day));
  await sm.save(bare ? bare.id : id, ['wastage']);
  if (bare) check('API cannot save a family no dashboard uses', (await sm.view(bare.id)).every((x) => !x.selected));
  const [[had]] = await pool.query(`SELECT COUNT(*) n FROM line_group_sent WHERE line_group_id = ?`, [g0.id]);
  await groups.removeGroup(id, g0.id);
  let err = null; try { await line.sendAlert(id); } catch (e) { err = e; }
  check('no group → clear error', err && /ผูกกลุ่ม/.test(err.message));
  const [[left]] = await pool.query(`SELECT COUNT(*) n FROM line_group_sent WHERE line_group_id = ?`, [g0.id]);
  check('removing a group forgets what it was sent', had.n > 0 && left.n === 0, `${had.n} -> ${left.n}`);
  await pool.query(`DELETE FROM line_bots WHERE company_id = ?`, [id]);
  await pool.query(`DELETE FROM line_usage_group WHERE company_id = ?`, [id]);
  await pool.query(`DELETE FROM company_line WHERE company_id = ?`, [id]);
  await pool.query(`DELETE FROM alert_events WHERE company_id = ?`, [id]);
  console.log(`\n${pass} passed, ${fail} failed`);
  mock.close();
  await pool.end();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
