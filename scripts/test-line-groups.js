// KSS's LINE bots and a company's groups (lib/lineBots.js, lib/lineGroups.js, lib/line.js) against a
// local mock of the LINE API. NOTE (2026-12-20): written for the retired KSS central OA; needs a rewrite to use a company OA (it already crashed before).
// expiry, a wrong code, a race, guessing, a code for another bot); several groups per company, each
// receiving only what it is set to (watchers, branches, severity), each remembering what it was told;
// special bots (only their company, only KSS adds them); the hard quota ceiling; leaving a group.
// Needs the DB in the env.
const http = require('http');
const crypto = require('crypto');
const pool = require('../db/pool');
let pass = 0, fail = 0;
const check = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };
const sent = [];
let lineQuota = null; // { value, used } to have the mock answer LINE's quota endpoints
let full429 = false;  // the mock answers pushes with LINE's monthly-limit 429
let refuseFlex = false; // the mock refuses a reply that carries a Flex card (400)
const mock = http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => {
    sent.push({ url: req.url, auth: req.headers.authorization, body: b ? JSON.parse(b) : {} });
    if (req.url === '/v2/bot/info') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"basicId":"@783yafih","displayName":"KSS Insight"}'); }
    if (lineQuota && req.url === '/v2/bot/message/quota') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ type: 'limited', value: lineQuota.value })); }
    if (lineQuota && req.url === '/v2/bot/message/quota/consumption') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ totalUsage: lineQuota.used })); }
    if (refuseFlex && req.url === '/v2/bot/message/reply' && /"flex"/.test(b)) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"message":"A message (messages[0]) in the request body is invalid"}'); }
    if (full429 && req.url === '/v2/bot/message/push') { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end('{"message":"You have reached your monthly limit."}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(req.url.includes('/members/count') ? '{"count":8}' : req.url.includes('/summary') ? '{"groupName":"กลุ่มจากไลน์"}' : '{}');
  });
});
const pushes = (to) => sent.filter((s) => s.url === '/v2/bot/message/push' && (!to || s.body.to === to));
const text = (s) => JSON.stringify(s.body.messages);
(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.LINE_API_BASE = `http://127.0.0.1:${mock.address().port}`;
  const SECRET = 'central-secret-123', TOKEN = 'central-token-456';
  delete process.env.LINE_CHANNEL_SECRET; delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
  process.env.LINE_MONTHLY_QUOTA = '1000';
  const line = require('../lib/line');
  const alerts = require('../lib/alerts');
  const { bots, groups } = line;
  const mk = async (n) => (await pool.query(`INSERT INTO companies (name, status) VALUES (?, 'demo')`, [n]))[0].insertId;
  const [A, B] = [await mk('LINE groups test A'), await mk('LINE groups test B')];
  for (const id of [A, B]) await line.ensure(id);
  const central = await bots.central();
  await pool.query(`DELETE FROM line_usage_group WHERE bot_id = ?`, [central.id]); // a clean month on the shared bot

  // The watchers' findings are fixtures, so what each group receives is exactly known.
  const TODAY = alerts.bkkToday();
  const f = (watcher, key, severity, branch, sig = 's1') => ({ watcher, finding_key: key, severity, impact: 1000, branch, subject: `${key} · ${branch || 'ครัวกลาง'}`, detail: `รายละเอียด ${key}`, sig, first_seen: TODAY, last_seen: TODAY, is_active: 1, rank: 1, change_pct: 12, age_days: 3, status: 'ใหม่' });
  let FIX = [f('price', 'P-BN', 'สูง', 'สาขา บางนา'), f('price', 'P-SY', 'กลาง', 'สาขา สยาม'), f('ck', 'C-BN', 'วิกฤต', 'สาขา บางนา'), f('so', 'S-1', 'สูง', ''), f('po', 'O-SY', 'วิกฤต', 'สาขา สยาม')];
  const realEval = alerts.evaluate, realHist = alerts.history;
  alerts.evaluate = async () => ({ findings: [], note: '' });
  alerts.history = async (c, k) => FIX.filter((x) => x.watcher === k).map((x) => ({ ...x }));
  const post = async (secret, events, k) => {
    const raw = Buffer.from(JSON.stringify({ events }));
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
    return k ? line.handleWebhook(k, raw, sig, JSON.parse(raw.toString())) : line.handleCentralWebhook(raw, sig, JSON.parse(raw.toString()));
  };
  const say = (groupId, t, rt = 'rt') => ({ type: 'message', source: { type: 'group', groupId }, replyToken: rt, message: { type: 'text', text: t } });
  const replies = () => sent.filter((s) => s.url === '/v2/bot/message/reply');
  const lastReply = () => { const r = replies(); return r.length ? text(r[r.length - 1]) : ''; };

  // ---- the central bot ----
  check('central bot starts with no keys', (await bots.central()).channel_secret_enc === null && !(await bots.centralReady()));
  check('central webhook is 404 while its keys are not set', (await post(SECRET, [])) === 404);
  let err = null; try { await groups.createCode(A, central.id); await line.sendAlert(A); } catch (e) { err = e; }
  check('nothing can be sent while the central bot is unconfigured', err && /ผูกกลุ่ม/.test(err.message));
  process.env.LINE_CHANNEL_SECRET = SECRET; process.env.LINE_CHANNEL_ACCESS_TOKEN = TOKEN;
  check('central webhook: wrong signature → 401, right one → 200', (await post('nope', [])) === 401 && (await post(SECRET, [])) === 200);
  await pool.query(`DELETE FROM line_bind_codes WHERE company_id IN (?, ?)`, [A, B]);

  // ---- binding by code ----
  const codeA1 = await groups.createCode(A, central.id, 'ผู้บริหาร'), codeB1 = await groups.createCode(B, central.id, '');
  check('each company gets its own code (8 characters, no look-alikes)', /^[A-HJ-NP-Z2-9]{8}$/.test(codeA1.code) && codeA1.code !== codeB1.code);
  check('an unbound group typing nothing useful gets no reply', (await post(SECRET, [say('G-stranger', 'สวัสดี')])) === 200 && replies().length === 0);
  await post(SECRET, [{ type: 'join', source: { type: 'group', groupId: 'G-stranger' }, replyToken: 'j1' }]);
  check('joining an unbound group: only a how-to-bind greeting', replies().length === 1 && /ผูก/.test(lastReply()) && (await groups.groupsOf(A)).length === 0);
  await post(SECRET, [say('G1', 'ผูก WRONG123')]);
  check('a wrong code is refused and binds nothing', /ไม่ถูกต้อง/.test(lastReply()) && (await groups.groupsOf(A)).length === 0);
  await post(SECRET, [say('G1', `ผูก ${codeA1.code.toLowerCase()}`)]);
  const ga = await groups.groupsOf(A);
  check('the right code binds the group to company A (any letter case), naming the company', ga.length === 1 && ga[0].group_id === 'G1' && ga[0].bot_id === central.id && /LINE groups test A/.test(lastReply()), lastReply());
  check('the group gets its name from LINE and its size', ga[0].label === 'ผู้บริหาร' && ga[0].members === 8);
  await post(SECRET, [say('G2', `ผูก ${codeA1.code}`)]);
  check('the code works once: a second group using it is refused', (await groups.groupsOf(A)).length === 1 && /ไม่ถูกต้อง|หมดอายุ/.test(lastReply()));
  const csA = await groups.codeStatus(A, codeA1.code);
  check('"check connection": a used code says which group it tied', csA.status === "bound" && csA.group.id === ga[0].id && csA.group.label === "ผู้บริหาร", JSON.stringify(csA));
  check('a used code no longer shows as open, nor counts toward the open-code limit', !(await groups.codesOf(A)).some((c) => c.code === codeA1.code));
  check('another company cannot read this code', (await groups.codeStatus(B, codeA1.code)).status === 'gone');
  await post(SECRET, [{ type: 'message', source: { type: 'user', userId: 'U1' }, replyToken: 'rt-dm', message: { type: 'text', text: `ผูก ${codeB1.code}` } }]);
  check('the code typed in a 1:1 chat: told to type it in a regular group, nothing bound', /กลุ่ม LINE/.test(lastReply()) && /OpenChat/.test(lastReply()) && (await groups.groupsOf(B)).length === 0, lastReply());
  await post(SECRET, [say('G1', `ผูก ${codeB1.code}`)]);
  check('a group already bound cannot be re-bound to another company with B\'s code', (await groups.groupsOf(B)).length === 0 && (await groups.groupsOf(A)).length === 1);
  const [codeX, codeY] = [await groups.createCode(A, central.id, 'ครัวกลาง'), await groups.createCode(B, central.id, 'B ผู้บริหาร')];
  const race = await Promise.all([groups.tryBind(central, 'G-race1', codeX.code), groups.tryBind(central, 'G-race2', codeX.code)]);
  check('two groups racing for one code: exactly one wins', race.filter((r) => r.status === 'bound').length === 1 && race.filter((r) => r.status === 'invalid').length === 1, JSON.stringify(race));
  await groups.removeGroup(A, (await groups.groupsOf(A)).find((g) => g.group_id.startsWith('G-race')).id);
  await pool.query(`UPDATE line_bind_codes SET expires = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE code = ?`, [codeY.code]);
  check('an expired code does not bind', (await groups.tryBind(central, 'G-late', codeY.code)).status === 'invalid');
  check('"check connection" on an expired code says expired', (await groups.codeStatus(B, codeY.code)).status === 'expired');
  const codeZ = await groups.createCode(B, central.id);
  check('an open code says open; a cancelled one says gone', (await groups.codeStatus(B, codeZ.code)).status === 'open' && (await groups.revokeCode(B, codeZ.code), (await groups.codeStatus(B, codeZ.code)).status === 'gone'));
  let st = null; for (let k = 0; k < 6; k++) st = await groups.tryBind(central, 'G-guesser', 'AAAA' + k + 'AAA');
  check('a group guessing codes is locked out after 5 misses (even with a right one)', st.status === 'locked' && (await groups.tryBind(central, 'G-guesser', (await groups.createCode(B, central.id)).code)).status === 'locked');
  for (let k = 0; k < 5; k++) await post(SECRET, [say('G-guess2', `ผูก ZZZZ${k}ZZZ`, `rt-g${k}`)]);
  const before = replies().length;
  await post(SECRET, [say('G-guess2', 'ผูก ZZZZ9ZZZ', 'rt-g9')]);
  await post(SECRET, [say('G-guess2', 'ผูก ZZZZ8ZZZ', 'rt-g8')]);
  check('locked out: the group is told once when it can try again, then the bot stays quiet', replies().length === before + 1 && /ลองใหม่ได้หลัง \d\d:\d\d น\./.test(text(replies()[before])), text(replies()[before] || { body: {} }));
  await pool.query(`DELETE FROM line_bind_codes WHERE company_id = ?`, [B]);
  for (let k = 0; k < 5; k++) await groups.createCode(B, central.id);
  err = null; try { await groups.createCode(B, central.id); } catch (e) { err = e; }
  check('at most 5 unused codes per company', err && err.status === 409);
  await pool.query(`DELETE FROM line_bind_codes WHERE company_id = ?`, [B]);

  // ---- three more groups for A, each set to receive something different ----
  const mkGroup = async (company, bot, gid, label) => { const c = await groups.createCode(company, bot.id, label); const r = await groups.tryBind(bot, gid, c.code); return r.group_row_id; };
  const g1 = ga[0].id; // everything
  const g2 = await mkGroup(A, central, 'G-bn', 'สาขาบางนา');
  const g3 = await mkGroup(A, central, 'G-crit', 'เฉพาะวิกฤต');
  const g4 = await mkGroup(A, central, 'G-so', 'ฝ่ายขาย');
  await groups.updateGroup(A, g2, { branches: ['สาขา บางนา'] });
  await groups.updateGroup(A, g3, { min_severity: 'วิกฤต' });
  await groups.updateGroup(A, g4, { watchers: ['so'] });
  err = null; try { await groups.updateGroup(B, g2, { label: 'x' }); } catch (e) { err = e; }
  check('a company cannot change another company\'s group', err && err.status === 404);
  for (const bad of [{ min_severity: 'ร้ายแรง' }, { watchers: ['nope'] }, { branches: 'บางนา' }, { enabled: 'yes' }]) { err = null; try { await groups.updateGroup(A, g2, bad); } catch (e) { err = e; } check(`invalid setting refused: ${JSON.stringify(bad)}`, err && err.status === 400); }
  const gv = await groups.getGroup(g2);
  check('a branch-limited group never gets the company-wide daily numbers', gv.numbers === false && gv.branches.join() === 'สาขา บางนา');
  await groups.updateGroup(A, g2, { numbers: true });
  check('…even when asked to (while a branch filter is set)', (await groups.getGroup(g2)).numbers === false);
  await line.save(A, { enabled: true });

  sent.length = 0;
  const r1 = await line.sendAlert(A, { base: 'https://app.test' });
  const to = (gid) => pushes(gid).map(text).join('');
  check('send: every group of the company is addressed once', r1.sent && pushes().length === 4 && ['G1', 'G-bn', 'G-crit', 'G-so'].every((g) => pushes(g).length === 1), JSON.stringify(r1.groups));
  check('the all-purpose group gets all five findings', ['P-BN', 'P-SY', 'C-BN', 'S-1', 'O-SY'].every((k) => to('G1').includes(k)), to('G1').slice(0, 200));
  check('the branch group gets only its branch (not the branch-less SO, not Siam)', to('G-bn').includes('P-BN') && to('G-bn').includes('C-BN') && !to('G-bn').includes('S-1') && !to('G-bn').includes('P-SY') && !to('G-bn').includes('O-SY'));
  check('the critical-only group gets only the critical ones', to('G-crit').includes('C-BN') && to('G-crit').includes('O-SY') && !to('G-crit').includes('P-BN') && !to('G-crit').includes('S-1'));
  check('the SO-only group gets only SO findings', to('G-so').includes('S-1') && !to('G-so').includes('P-BN') && !to('G-so').includes('C-BN'));
  sent.length = 0;
  const r2 = await line.sendAlert(A, { base: 'https://app.test' });
  check('nothing new → nothing is sent to any group', !r2.sent && pushes().length === 0, JSON.stringify(r2));
  FIX = FIX.map((x) => (x.finding_key === 'P-BN' ? { ...x, sig: 's2' } : x));
  sent.length = 0;
  await line.sendAlert(A, { base: 'https://app.test' });
  check('a finding that got worse goes only to the groups that receive it, alone', pushes().length === 2 && pushes('G1').length === 1 && pushes('G-bn').length === 1 && to('G1').includes('P-BN') && !to('G1').includes('C-BN') && /ยังเปิดอยู่อีก/.test(to('G1')));
  const g5 = await mkGroup(A, central, 'G-new', 'กลุ่มใหม่');
  sent.length = 0;
  await line.sendAlert(A, { base: 'https://app.test' });
  check('a group added later is told everything open, the others nothing', pushes().length === 1 && pushes('G-new').length === 1 && ['P-BN', 'P-SY', 'C-BN', 'S-1', 'O-SY'].every((k) => to('G-new').includes(k)));
  await groups.updateGroup(A, g5, { enabled: false });
  sent.length = 0;
  await line.sendAlert(A, { force: true, base: 'https://app.test' });
  check('force resends what each group receives; a switched-off group is skipped', pushes().length === 4 && pushes('G-new').length === 0);
  sent.length = 0;
  const one = await line.sendAlert(A, { force: true, base: 'https://app.test', groupId: g2 });
  check('"send this group now": only that group, everything open it receives, as the morning card', one.sent && pushes().length === 1 && pushes('G-bn').length === 1 && to('G-bn').includes('P-BN') && to('G-bn').includes('C-BN') && !to('G-bn').includes('S-1') && /"flex"/.test(JSON.stringify(pushes('G-bn')[0].body)), JSON.stringify(one.groups));
  sent.length = 0;
  const off = await line.sendAlert(A, { force: true, base: 'https://app.test', groupId: g5 });
  check('…a group with daily alerts switched off can still be sent to by hand', off.sent && pushes('G-new').length === 1);
  // a finding that disappears and comes back is new again
  await pool.query(`UPDATE line_group_sent SET sent_on = '2020-01-01' WHERE line_group_id = ? AND finding_key = 'S-1'`, [g4]);
  sent.length = 0;
  await line.sendAlert(A, { base: 'https://app.test' });
  check('a finding that came back after this group was last told long ago is sent to that group again, not to the others', pushes().length === 1 && pushes('G-so').length === 1, `${pushes().map((p) => p.body.to)}`);

  // ---- "สถานะ" is limited to what the group receives ----
  sent.length = 0;
  await post(SECRET, [say('G-bn', 'สถานะ', 'st1')]);
  const stBn = lastReply();
  check('"สถานะ" in the branch group lists only its branch', stBn.includes('P-BN') && !stBn.includes('P-SY') && !stBn.includes('S-1'), stBn);
  await post(SECRET, [say('G1', 'สถานะ', 'st2')]);
  check('"สถานะ" in the all-purpose group lists everything', ['P-BN', 'P-SY', 'S-1', 'O-SY'].every((k) => lastReply().includes(k)));
  check('replying to "สถานะ" costs no quota', replies().length === 2 && pushes().length === 0);
  const stMsg = replies()[1].body.messages;
  check('"สถานะ" comes back as the same card as the morning summary', stMsg[0].type === 'flex' && /สถานะตอนนี้/.test(JSON.stringify(stMsg)), JSON.stringify(stMsg).slice(0, 200));
  await alerts.saveSettings(A, { so: { line: false } });
  await post(SECRET, [say('G1', 'สถานะ', 'st3')]);
  check('a topic switched off for LINE (company setting) is left out of "สถานะ"', !lastReply().includes('S-1') && lastReply().includes('P-BN'), lastReply().slice(0, 300));
  await post(SECRET, [say('G-so', 'สถานะ', 'st4')]);
  check('a group whose only topic is switched off gets a plain "nothing" text, not a card', replies()[replies().length - 1].body.messages[0].type === 'text' && !lastReply().includes('S-1'), lastReply());
  await alerts.saveSettings(A, { so: { line: true } });
  refuseFlex = true;
  const nBefore = replies().length;
  await post(SECRET, [say('G1', 'สถานะ', 'st5')]);
  const after = replies().slice(nBefore);
  check('LINE refusing the card: the same reply token carries the plain text instead', after.length === 2 && after[1].body.replyToken === 'st5' && after[1].body.messages[0].type === 'text' && after[1].body.messages[0].text.includes('P-BN'), JSON.stringify(after.map((r) => r.body.messages[0].type)));
  refuseFlex = false;

  // ---- quota: counted per group, charged by members, hard ceiling ----
  const use = async (company, bot) => bots.usedByCompany(company, { botId: bot.id });
  const [[ur]] = await pool.query(`SELECT messages FROM line_usage_group WHERE line_group_id = ? AND month = ?`, [g2, bots.monthOf()]);
  check('each push is charged by group size (8 members from LINE) per group', ur.messages % 8 === 0 && ur.messages >= 8 && (await use(A, central)) > 0, String(ur.messages));
  await pool.query(`UPDATE company_line SET monthly_quota = ? WHERE company_id = ?`, [(await use(A, central)) + 5, A]);
  let q = await bots.quotaOf(A);
  check('the company cap on the central bot shows as nearly full', ['high', 'full'].includes(q.level), JSON.stringify(q.bots[0]));
  sent.length = 0;
  FIX = FIX.map((x) => (x.finding_key === 'C-BN' ? { ...x, sig: 's9' } : x));
  const rq = await line.sendAlert(A, { base: 'https://app.test' });
  check('at the cap NOTHING is sent — a critical finding included', !rq.sent && pushes().length === 0 && /เต็มแล้ว/.test(rq.reason || ''), JSON.stringify(rq));
  check('…and force does not get past it either', !(await line.sendAlert(A, { force: true })).sent && pushes().length === 0);
  err = null; try { await line.sendTest(A, g1); } catch (e) { err = e; }
  check('a test message respects the ceiling too', err && err.status === 409);
  await pool.query(`UPDATE company_line SET monthly_quota = 100000 WHERE company_id = ?`, [A]);
  process.env.LINE_MONTHLY_QUOTA = String((await bots.usedByBot(central.id)) + 3);
  const rp = await line.sendAlert(A, { base: 'https://app.test' });
  check('the whole plan\'s ceiling stops everyone, with its own message', !rp.sent && /OA กลาง/.test(rp.reason || ''), JSON.stringify(rp));
  process.env.LINE_MONTHLY_QUOTA = '1000';
  await pool.query(`UPDATE company_line SET monthly_quota = 100000 WHERE company_id = ?`, [A]);
  const used0 = await use(A, central);
  await line.sendTest(A, g1);
  check('a test message is counted', (await use(A, central)) === used0 + 8 && pushes('G1').length === 1 && /ทดสอบ/.test(to('G1')));
  const ov = await bots.overview();
  check('KSS overview: every bot with its use, every company with its cap and level', ov.bots.some((b) => b.kind === 'central') && ov.companies.find((c) => c.id === A).groups === 5 && Array.isArray(ov.warnings));
  const ovG = ov.groups.filter((g) => g.company_id === A);
  check('KSS overview lists every bound group with company, bot and whether it still sends', ovG.length === 5 && ovG.every((g) => g.company_name && g.bot_name && typeof g.sending === 'boolean' && typeof g.enabled === 'boolean'));
  const lv = bots.levelOf;
  check('levels: ok / warn at 80% / high at 95% / full at the limit', lv(79, 100) === 'ok' && lv(80, 100) === 'warn' && lv(95, 100) === 'high' && lv(100, 100) === 'full');

  // ---- special bots ----
  err = null; try { await bots.addSpecial(A, { name: '', channel_secret: 'a', access_token: 'b' }); } catch (e) { err = e; }
  check('a special bot needs a name and both keys', err && err.status === 400);
  const SP = { secret: 'special-secret-1', token: 'special-token-2' };
  const sb = await bots.addSpecial(A, { name: 'บอทแบรนด์ A', channel_secret: SP.secret, access_token: SP.token, monthly_quota: 30 });
  check('a special bot is listed for its company only', (await bots.botsFor(A)).some((b) => b.id === sb.id) && !(await bots.botsFor(B)).some((b) => b.id === sb.id));
  check('its keys are encrypted at rest', !JSON.stringify((await bots.get(sb.id))).includes(SP.secret) && !JSON.stringify((await bots.get(sb.id))).includes(SP.token));
  const cs = await groups.createCode(A, sb.id, 'แบรนด์');
  check('a code for one bot does not bind under another bot', (await groups.tryBind(central, 'G-wrongbot', cs.code)).status === 'invalid');
  const bound = await post(SP.secret, [say('G-sp', `ผูก ${cs.code}`)], sb.webhook_key);
  const gsp = (await groups.groupsOf(A)).find((g) => g.group_id === 'G-sp');
  check('the special bot binds through its own webhook, replying with its own token', bound === 200 && gsp && gsp.bot_id === sb.id && replies().pop().auth === `Bearer ${SP.token}`);
  check('the special bot\'s webhook refuses the central secret', (await post(SECRET, [], sb.webhook_key)) === 401);
  FIX = FIX.map((x) => ({ ...x, sig: x.sig + 'n' }));
  sent.length = 0;
  await line.sendAlert(A, { base: 'https://app.test' });
  check('a group of the special bot is sent with the special bot\'s token', pushes('G-sp').length === 1 && sent.find((s) => s.body.to === 'G-sp').auth === `Bearer ${SP.token}` && sent.find((s) => s.body.to === 'G1').auth === `Bearer ${TOKEN}`);
  check('its usage counts against its own plan, not the central one', (await bots.usedByBot(sb.id)) === 8 && (await bots.quotaOf(A)).bots.find((b) => b.bot_id === sb.id).limit === 30);
  await bots.updateSpecial(A, sb.id, { active: false });
  FIX = FIX.map((x) => ({ ...x, sig: x.sig + 'm' }));
  sent.length = 0;
  await line.sendAlert(A, { base: 'https://app.test' });
  check('a switched-off bot sends nothing, the other groups still do', pushes('G-sp').length === 0 && pushes('G1').length === 1);
  err = null; try { await bots.removeSpecial(A, sb.id); } catch (e) { err = e; }
  check('a special bot with groups cannot be removed', err && err.status === 409);
  err = null; try { await bots.updateSpecial(B, sb.id, { name: 'x' }); } catch (e) { err = e; }
  check('another company cannot change it', err && err.status === 404);

  // ---- leaving, and one group on one bot only ----
  await post(SECRET, [{ type: 'leave', source: { type: 'group', groupId: 'G-so' } }]);
  check('removing the bot from a group unbinds it', !(await groups.groupsOf(A)).some((g) => g.group_id === 'G-so'));
  const [[hist]] = await pool.query(`SELECT COALESCE(SUM(messages), 0) AS n FROM line_usage_group WHERE line_group_id = ?`, [g4]);
  check('…but what it used stays counted for billing', Number(hist.n) > 0);
  await groups.removeGroup(A, gsp.id);
  await bots.removeSpecial(A, sb.id);
  check('a special bot with no groups can be removed', !(await bots.get(sb.id)));

  // ---- what the Admin screen is given ----
  const v = await line.publicView(A, 'https://x.test', { kss: false });
  check('view: groups with their settings and use, open codes, bots by name, quota per bot', v.groups.length >= 4 && v.groups.find((g) => g.id === g2).branches.join() === 'สาขา บางนา' && v.groups.every((g) => typeof g.used === 'number') && Array.isArray(v.codes) && v.quota.bots.length >= 1 && !JSON.stringify(v).includes(TOKEN));

  // a bot whose keys cannot be decrypted is "not ready", and the pages still load
  await pool.query(`INSERT INTO line_bots (kind, company_id, name, channel_secret_enc, access_token_enc, webhook_key, monthly_quota) VALUES ('special', ?, 'junk-keys', 'x', 'x', 'junkkey-test', 300)`, [A]);
  let junkOk = false, junkReady = true;
  try { const o = await bots.overview(); junkOk = true; junkReady = o.bots.find((b) => b.name === 'junk-keys').ready; await line.publicView(A, 'http://x', { kss: true }); } catch (e) { junkOk = false; }
  check('undecryptable bot keys: pages still load, bot shown as not ready', junkOk && junkReady === false);
  await pool.query(`DELETE FROM line_bots WHERE name = 'junk-keys'`);

  // ---- central OA set up in Admin (keys encrypted in the DB), Railway env only a fallback ----
  {
    const envS = process.env.LINE_CHANNEL_SECRET, envT = process.env.LINE_CHANNEL_ACCESS_TOKEN, envQ = process.env.LINE_MONTHLY_QUOTA;
    process.env.LINE_MONTHLY_QUOTA = '777';
    const c0 = await bots.central();
    check('env keys and quota used while Admin has none', bots.keysOf(c0).secret === envS && bots.limitOf(c0) === 777 && bots.publicBot(c0, 'http://x', { kss: true }).key_source === 'env');
    let e1 = null; try { await bots.updateCentral({ channel_secret: 'admin-secret-1' }); } catch (e) { e1 = e; }
    check('central keys must come as a pair', e1 && /ทั้ง/.test(e1.message) && (await bots.central()).channel_secret_enc === null);
    await bots.updateCentral({ channel_secret: 'admin-secret-1', access_token: 'admin-token-1234', monthly_quota: 5000 });
    const c1 = await bots.central();
    const pub = bots.publicBot(c1, 'http://x', { kss: true });
    check('Admin keys and quota win over Railway env', bots.keysOf(c1).secret === 'admin-secret-1' && bots.limitOf(c1) === 5000 && pub.key_source === 'admin' && pub.quota_source === 'admin');
    check('saved keys never come back, only the last 4', !JSON.stringify(pub).includes('admin-secret-1') && /1234/.test(pub.token_hint) && c1.access_token_enc !== 'admin-token-1234');
    await bots.updateCentral({ channel_secret: '', access_token: '', monthly_quota: '' });
    check('empty fields keep what is saved', bots.keysOf(await bots.central()).token === 'admin-token-1234' && bots.limitOf(await bots.central()) === 5000);
    check('central webhook checks the Admin secret', (await post('admin-secret-1', [])) === 200 && (await post(envS, [])) === 401);
    await pool.query(`UPDATE line_bots SET channel_secret_enc = NULL, access_token_enc = NULL, quota_set = 0, monthly_quota = 300 WHERE kind = 'central'`);
    if (envQ === undefined) delete process.env.LINE_MONTHLY_QUOTA; else process.env.LINE_MONTHLY_QUOTA = envQ;
    check('back to env after the Admin values are cleared', bots.keysOf(await bots.central()).token === envT);
  }

  // ---- LINE's own count wins: the same OA may be used elsewhere ----
  {
    const g1 = (await groups.groupsOf(A)).find((g) => g.bot_id === central.id && g.enabled);
    if (!g1) { check('quota from LINE: a central group to test with', false); } else {
      const c0 = await bots.central();
      lineQuota = { value: 300, used: 296 }; // LINE: 296 of 300 used, most of it not sent by this Dashboard
      await bots.lineUsage(c0, { fresh: true });
      const p = await bots.planOf(c0);
      check('plan uses LINE\'s usage and ceiling when LINE answers', p.source === 'line' && p.used === 296 && p.limit === 300 && p.line_used === 296, JSON.stringify(p));
      let e1 = null; try { await line.sendTest(A, g1.id); } catch (e) { e1 = e; }
      check('no room by LINE\'s count: test refused before pushing, says other senders count', e1 && e1.status === 409 && /ส่งจากที่อื่น|ไม่พอ/.test(e1.message), e1 && e1.message);
      const q = await bots.quotaOf(A);
      const cb = q.bots.find((b) => b.kind === 'central');
      check('company view shows LINE as the source and the Dashboard part', cb.source === 'line' && cb.pool_used === 296 && typeof cb.dashboard_used === 'number', JSON.stringify(cb));
      // LINE says 429 although its count looked fine (another sender used the rest just now)
      lineQuota = { value: 300, used: 10 }; await bots.lineUsage(c0, { fresh: true });
      full429 = true;
      let e2 = null; try { await line.sendTest(A, g1.id); } catch (e) { e2 = e; }
      full429 = false;
      check('LINE 429 "monthly limit": clear message, bot marked full', e2 && e2.status === 409 && /LINE แจ้งว่าโควตา/.test(e2.message) && (await bots.planOf(c0)).used >= 300, e2 && e2.message);
      lineQuota = null; await bots.lineUsage(c0, { fresh: true });
      check('LINE does not answer: back to the Dashboard\'s own count', (await bots.planOf(c0)).source === 'ours');
    }
  }

  // ---- an old single-group binding moves once; a later boot does not bring a deleted bot back ----
  {
    const { execSync } = require('child_process');
    const { encrypt } = require('../lib/crypto');
    await pool.query(`UPDATE company_line SET mode = 'own', channel_secret_enc = ?, access_token_enc = ?, group_id = 'Glegacy-B', webhook_key = 'legacy-wk-b' WHERE company_id = ?`, [encrypt('legacy-secret'), encrypt('legacy-token'), B]);
    execSync('node db/migrate.js', { env: process.env, stdio: 'ignore' });
    const moved = (await groups.groupsOf(B)).find((g) => g.group_id === 'Glegacy-B');
    const [[legacy]] = await pool.query(`SELECT group_id, channel_secret_enc FROM company_line WHERE company_id = ?`, [B]);
    check('old binding moved to a special bot + group, old columns cleared', moved && moved.bot_kind === 'special' && !legacy.group_id && !legacy.channel_secret_enc, JSON.stringify({ moved: !!moved, legacy }));
    await groups.removeGroup(B, moved.id); await bots.removeSpecial(B, moved.bot_id);
    execSync('node db/migrate.js', { env: process.env, stdio: 'ignore' });
    check('a deleted migrated bot is not recreated on the next boot', !(await groups.groupsOf(B)).some((g) => g.group_id === 'Glegacy-B') && (await bots.botsFor(B)).length === 1);
  }

  // ---- the add-friend link KSS sets, shown to companies ----
  {
    const vi = await line.publicView(A, 'http://x', { kss: false });
    const cbv = vi.bots.find((b) => b.kind === 'central');
    check('the bot\'s LINE ID and display name come from LINE, shown to companies', cbv.basic_id === '@783yafih' && cbv.display_name === 'KSS Insight', JSON.stringify(cbv));
    let e = null; try { await bots.updateCentral({ add_friend_url: 'https://evil.example/@x' }); } catch (x) { e = x; }
    check('add-friend link: only LINE addresses accepted', e && /ลิงก์ของ LINE/.test(e.message));
    let e2 = null; try { await bots.updateCentral({ add_friend_url: 'http://line.me/R/ti/p/@abc' }); } catch (x) { e2 = x; }
    check('add-friend link: https only', !!e2);
    await bots.updateCentral({ add_friend_url: 'https://line.me/R/ti/p/@783yafih' });
    const v = await line.publicView(A, 'http://x', { kss: false });
    check('a company admin sees the central bot\'s add-friend link (and no keys)', v.bots.find((b) => b.kind === 'central').add_friend_url === 'https://line.me/R/ti/p/@783yafih' && !JSON.stringify(v.bots).includes('webhook'));
    await bots.updateCentral({ add_friend_url: 'https://lin.ee/AbC123' });
    check('lin.ee short links accepted', (await bots.central()).add_friend_url === 'https://lin.ee/AbC123');
    await bots.updateCentral({ add_friend_url: '' });
    check('an empty field removes the link', !(await bots.central()).add_friend_url);
    await bots.updateCentral({ add_friend_url: 'https://line.me/R/ti/p/@783yafih' });
  }

  // ---- start LINE over (KSS) ----
  {
    await bots.updateCentral({ channel_secret: 'reset-secret', access_token: 'reset-token-9999', monthly_quota: 5000 });
    await bots.addSpecial(A, { name: 'ก่อนล้าง', channel_secret: 's', access_token: 't', monthly_quota: 300 });
    await groups.createCode(A, (await bots.central()).id, 'รหัสค้าง');
    const r = await bots.resetAll();
    const [[n]] = await pool.query(`SELECT (SELECT COUNT(*) FROM line_groups) g, (SELECT COUNT(*) FROM line_bind_codes) c, (SELECT COUNT(*) FROM line_group_sent) s, (SELECT COUNT(*) FROM line_bots WHERE kind = 'special') b, (SELECT COUNT(*) FROM line_usage_group WHERE month = ?) u`, [bots.monthOf()]);
    const c1 = await bots.central();
    check('reset: no groups, codes, delivery memory, special bots or this month\'s count left', r.groups >= 1 && r.bots >= 1 && !n.g && !n.c && !n.s && !n.b && !n.u, JSON.stringify({ r, n }));
    check('reset: central bot kept but its keys, quota and add-friend link cleared', c1 && !c1.channel_secret_enc && !c1.access_token_enc && !c1.quota_set && c1.monthly_quota === 300 && !c1.add_friend_url);
    const [[cl]] = await pool.query(`SELECT enabled, watch_json FROM company_line WHERE company_id = ?`, [A]);
    check('reset: company settings stay', cl && cl.enabled !== undefined);
  }

  // cleanup
  alerts.evaluate = realEval; alerts.history = realHist;
  for (const id of [A, B]) {
    await pool.query(`DELETE FROM line_usage_group WHERE company_id = ?`, [id]);
    await pool.query(`DELETE FROM companies WHERE id = ?`, [id]);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  mock.close();
  await pool.end();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
