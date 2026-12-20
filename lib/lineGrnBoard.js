// Dashboard 2.0 LINE card "ยังไม่กดรับของ (Awaiting GRN)" (Notion items 29-34).
//
// One long card for a group of branch managers: every branch with POs that
// have a delivery note (DO) but no goods-received note (GRN), most first, and
// the branches that have received everything, so each branch sees where it
// stands. No link buttons (links went to the wrong page); the card says where
// to look in FMH, and "ดูรายละเอียด" makes the bot reply with the PO numbers
// per branch (a reply costs no LINE quota). Counts every open PO in the data,
// not just new ones; the old backlog is cleared in FMH at onboarding.
const { getCached } = require('./fmhCache');
const { stageOf } = require('./v2Reports');

const POSTBACK = 'kss:grn_detail';
const THAI_MONTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const dLabel = (d) => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? `${Number(d.slice(8, 10))} ${THAI_MONTH[Number(d.slice(5, 7)) - 1]}` : '');
const txt = (v) => String(v == null ? '' : v).trim();
const C = { ink: '#101828', sub: '#475467', muted: '#98A2B3', line: '#EAECF0', bad: '#B42318', okInk: '#067647', okBg: '#ECFDF3', brand: '#1D4ED8' };
const KITCHEN = /ครัวกลาง|คลังสินค้า|central\s*kitchen|commissary|warehouse/i;

// The open POs per branch. A group set to some branches sees only those.
async function board(companyId, group = null) {
  const c = await getCached(companyId, 'po-history', null);
  const rows = (c && c.data) || [];
  const only = group && group.branches && group.branches.length ? new Set(group.branches.map(txt)) : null;
  const dates = rows.map((r) => txt(r.order_date).slice(0, 10)).filter(Boolean).sort();
  const through = dates[dates.length - 1] || '';
  const byBranch = new Map();
  rows.forEach((r) => {
    const b = txt(r.branch);
    if (!b || (only && !only.has(b))) return;
    if (!byBranch.has(b)) byBranch.set(b, []);
    if (stageOf(r, through).startsWith('รอสาขากดรับ')) byBranch.get(b).push(txt(r.order_number));
  });
  const open = [...byBranch.entries()].filter(([, l]) => l.length).map(([branch, pos]) => ({ branch, pos: [...new Set(pos)].sort() })).sort((a, b) => b.pos.length - a.pos.length || a.branch.localeCompare(b.branch, 'th'));
  // Branches that ordered in the window and have nothing waiting; a kitchen or warehouse is not a "branch done".
  const done = [...byBranch.entries()].filter(([b, l]) => !l.length && !KITCHEN.test(b)).map(([b]) => b).sort((a, b) => a.localeCompare(b, 'th'));
  return { open, done, total: open.reduce((n, x) => n + x.pos.length, 0), branches: open.length + done.length, through, synced_at: c ? c.syncedAt : null };
}

function cardOf(b, company) {
  const row = (x, k) => ({ type: 'box', layout: 'horizontal', margin: k ? 'md' : 'none', contents: [
    { type: 'text', text: x.branch, size: 'sm', color: C.ink, flex: 1, wrap: true },
    { type: 'text', text: `${x.pos.length} ใบ`, size: 'sm', weight: 'bold', color: k < 3 ? C.bad : C.ink, align: 'end', flex: 0 },
  ] });
  const bubble = {
    type: 'bubble', size: 'giga',
    header: { type: 'box', layout: 'vertical', paddingAll: '16px', paddingBottom: '10px', spacing: 'xs', contents: [
      { type: 'text', text: 'ยังไม่กดรับของ (Awaiting GRN)', weight: 'bold', size: 'lg', color: C.ink, wrap: true },
      { type: 'text', text: `${b.open.length} จาก ${b.branches} สาขา · รวม ${b.total} ใบ`, size: 'sm', color: C.sub, wrap: true },
      { type: 'text', text: [company, b.through ? `ข้อมูลถึง ${dLabel(b.through)}` : ''].filter(Boolean).join(' · '), size: 'xs', color: C.muted, wrap: true },
    ] },
    body: { type: 'box', layout: 'vertical', paddingAll: '16px', paddingTop: '4px', contents: [
      { type: 'separator', color: C.line },
      { type: 'box', layout: 'vertical', margin: 'md', contents: b.open.slice(0, 60).map(row) },
      ...(b.open.length > 60 ? [{ type: 'text', text: `และอีก ${b.open.length - 60} สาขา`, size: 'xs', color: C.sub, margin: 'md' }] : []),
      ...(b.done.length ? [{ type: 'box', layout: 'vertical', margin: 'lg', paddingAll: '10px', cornerRadius: '8px', backgroundColor: C.okBg, contents: [
        { type: 'text', text: `กดรับครบแล้ว ${b.done.length} สาขา: ${b.done.join(' · ')}`.slice(0, 1800), size: 'xs', color: C.okInk, wrap: true },
      ] }] : []),
      { type: 'text', text: 'ดูใน FMH: Orders › Awaiting Delivery แล้วกรองสาขาของคุณ', size: 'xs', color: C.sub, wrap: true, margin: 'lg' },
    ] },
    footer: { type: 'box', layout: 'vertical', paddingAll: '12px', paddingTop: '0px', contents: [
      { type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: 'ดูรายละเอียด', data: POSTBACK, displayText: 'ดูรายละเอียด' } },
    ] },
  };
  return { type: 'flex', altText: `ยังไม่กดรับของ ${b.open.length} สาขา รวม ${b.total} ใบ: ${b.open.slice(0, 5).map((x) => `${x.branch} ${x.pos.length}`).join(', ')}`.slice(0, 400), contents: bubble };
}

// The same, as plain text: when LINE refuses the card, and inside the test suite.
function plainOf(b) {
  return [`ยังไม่กดรับของ (Awaiting GRN) · ${b.open.length} จาก ${b.branches} สาขา · รวม ${b.total} ใบ${b.through ? ` · ข้อมูลถึง ${dLabel(b.through)}` : ''}`,
    ...b.open.map((x) => `${x.branch}: ${x.pos.length} ใบ`),
    b.done.length ? `กดรับครบแล้ว: ${b.done.join(', ')}` : '',
    'ดูใน FMH: Orders › Awaiting Delivery'].filter(Boolean).join('\n');
}

// The bot's answer to "ดูรายละเอียด": PO numbers per branch, cut to fit one LINE text (5,000 characters).
function detailText(b) {
  if (!b.open.length) return 'ตอนนี้ไม่มี PO ที่รอสาขากดรับ';
  const out = [`PO ที่ยังไม่กดรับ${b.through ? ` (ข้อมูลถึง ${dLabel(b.through)})` : ''}`];
  let len = out[0].length;
  for (let i = 0; i < b.open.length; i++) {
    const x = b.open[i];
    const block = `\n${x.branch} (${x.pos.length} ใบ)\n${x.pos.join('\n')}`;
    if (len + block.length > 4700) { out.push(`\n…และอีก ${b.open.length - i} สาขา ดูต่อใน FMH: Orders › Awaiting Delivery`); break; }
    out.push(block); len += block.length;
  }
  return out.join('\n');
}

module.exports = { POSTBACK, board, cardOf, plainOf, detailText };
