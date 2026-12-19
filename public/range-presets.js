// Ready-made date ranges for the dashboard's range picker (a dropdown).
// Weeks run Monday to Sunday. `today` is a local YYYY-MM-DD string.
// Ready-made ranges end YESTERDAY: the data syncs overnight and holds complete days only, so
// "7 days" is seven full days (yesterday back), never a half-empty today. On the first day of a
// week / month / year there is no complete day yet: the range is that one (empty) day.
// Shared by the browser (window.RangePresets) and Node tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RangePresets = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const PRESETS = [
    { key: 'd7', th: '7 วันก่อน', en: 'Last 7 days' },
    { key: 'd30', th: '30 วัน', en: 'Last 30 days' },
    { key: 'this_week', th: 'สัปดาห์นี้ (ถึงเมื่อวาน)', en: 'This week (to yesterday)' },
    { key: 'last_week', th: 'สัปดาห์ที่แล้ว', en: 'Last week' },
    { key: 'this_month', th: 'เดือนนี้ (ถึงเมื่อวาน)', en: 'This month (to yesterday)' },
    { key: 'last_month', th: 'เดือนที่แล้ว', en: 'Last month' },
    { key: 'this_year', th: 'ปีนี้ (ถึงเมื่อวาน)', en: 'This year (to yesterday)', needsHistory: true },
    { key: 'd365', th: '1 ปี', en: 'Last 12 months', needsHistory: true },
  ];
  // Marketing plans ahead: a month, a quarter or the budget year, whole (not "up to today"),
  // and the months still to come. Offered only on a page of marketing widgets.
  const PLAN = [
    { key: 'plan_this_month', th: 'เดือนนี้ (ทั้งเดือน)', en: 'This month (whole)' },
    { key: 'plan_next_month', th: 'เดือนหน้า', en: 'Next month' },
    { key: 'plan_this_quarter', th: 'ไตรมาสนี้', en: 'This quarter' },
    { key: 'plan_next_quarter', th: 'ไตรมาสหน้า', en: 'Next quarter' },
    // these two start on the 1st of THIS month, so the name says so
    { key: 'plan_6m', th: '6 เดือน (นับจากเดือนนี้)', en: '6 months from this month' },
    { key: 'plan_12m', th: '12 เดือน (นับจากเดือนนี้)', en: '12 months from this month' },
    { key: 'plan_this_year', th: 'ปีนี้ (ทั้งปี)', en: 'This year (whole)' },
    // looking back, to review how a finished period went
    { key: 'last_month', th: 'เดือนที่แล้ว', en: 'Last month' },
    { key: 'plan_last_quarter', th: 'ไตรมาสที่แล้ว', en: 'Last quarter' },
    { key: 'plan_last_year', th: 'ปีที่แล้ว', en: 'Last year' },
  ];
  const PLAN_DEFAULT = 'plan_this_month';
  const DEFAULT = 'd30';
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  // { start, end } for a preset, or null for an unknown key.
  function compute(key, today) {
    const t = parse(today);
    const monday = addDays(t, -((t.getDay() + 6) % 7));
    const yest = iso(addDays(t, -1));
    // up to yesterday, but never before the start (first day of the period)
    const toYest = (start) => ({ start, end: yest < start ? start : yest });
    switch (key) {
      case 'd7': return { start: iso(addDays(t, -7)), end: yest };
      case 'd30': return { start: iso(addDays(t, -30)), end: yest };
      case 'd365': return { start: iso(addDays(t, -365)), end: yest };
      case 'this_week': return toYest(iso(monday));
      case 'last_week': return { start: iso(addDays(monday, -7)), end: iso(addDays(monday, -1)) };
      case 'this_month': return toYest(iso(new Date(t.getFullYear(), t.getMonth(), 1)));
      case 'last_month': return { start: iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), end: iso(new Date(t.getFullYear(), t.getMonth(), 0)) };
      case 'this_year': return toYest(`${t.getFullYear()}-01-01`);
      case 'plan_this_month': return { start: iso(new Date(t.getFullYear(), t.getMonth(), 1)), end: iso(new Date(t.getFullYear(), t.getMonth() + 1, 0)) };
      case 'plan_next_month': return { start: iso(new Date(t.getFullYear(), t.getMonth() + 1, 1)), end: iso(new Date(t.getFullYear(), t.getMonth() + 2, 0)) };
      case 'plan_this_quarter': { const q = Math.floor(t.getMonth() / 3) * 3; return { start: iso(new Date(t.getFullYear(), q, 1)), end: iso(new Date(t.getFullYear(), q + 3, 0)) }; }
      case 'plan_next_quarter': { const q = Math.floor(t.getMonth() / 3) * 3 + 3; return { start: iso(new Date(t.getFullYear(), q, 1)), end: iso(new Date(t.getFullYear(), q + 3, 0)) }; }
      case 'plan_last_quarter': { const q = Math.floor(t.getMonth() / 3) * 3 - 3; return { start: iso(new Date(t.getFullYear(), q, 1)), end: iso(new Date(t.getFullYear(), q + 3, 0)) }; }
      case 'plan_last_year': return { start: `${t.getFullYear() - 1}-01-01`, end: `${t.getFullYear() - 1}-12-31` };
      case 'plan_6m': return { start: iso(new Date(t.getFullYear(), t.getMonth(), 1)), end: iso(new Date(t.getFullYear(), t.getMonth() + 6, 0)) };
      case 'plan_12m': return { start: iso(new Date(t.getFullYear(), t.getMonth(), 1)), end: iso(new Date(t.getFullYear(), t.getMonth() + 12, 0)) };
      case 'plan_this_year': return { start: `${t.getFullYear()}-01-01`, end: `${t.getFullYear()}-12-31` };
      default: return null;
    }
  }

  // Which presets to offer: the year-long ones only where uploaded files can reach back that far.
  const available = (hasHistory, plan) => (plan ? PLAN : PRESETS.filter((p) => hasHistory || !p.needsHistory));
  const label = (key, lang) => {
    const p = PRESETS.concat(PLAN).find((x) => x.key === key);
    return p ? (lang === 'en' ? p.en : p.th) : '';
  };
  // The preset whose range is exactly [start, end], for showing a custom pick as custom.
  const match = (start, end, today) => (PRESETS.concat(PLAN).find((p) => { const r = compute(p.key, today); return r && r.start === start && r.end === end; }) || {}).key || null;

  return { PRESETS, PLAN, DEFAULT, PLAN_DEFAULT, compute, available, label, match };
});
