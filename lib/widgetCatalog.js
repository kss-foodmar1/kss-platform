// The built-in Widget Catalog.
//
// A widget template = one report source + a chart_type (which generic renderer
// draws it) + a default config. Templates are company-agnostic: the KSS team
// builds them once here, then places instances of them onto any company's
// dashboards from the Admin Console (with per-instance config overrides).
//
// syncCatalog() upserts these into widget_templates on every boot, keyed by
// template_key — except templates the team has edited in the Admin Console
// (customized = TRUE), which are left alone so their edits aren't overwritten.
//
// Config mini-language (evaluated in public/app.js):
//   metric: { op: 'sum', field }          field may be an array = fallback list
//           { op: 'count' }
//           { op: 'count_distinct', field }
//           { op: 'div', a, b }            a / b
//           { op: 'ratio_pct', a, b }      a / b * 100
//           { op: 'pct_change', from, to } (to - from) / from * 100
//           { op: 'diff', a, b }           a - b
//           { op: 'min'|'max'|'avg', field }  across the rows in the group,
//                                          skipping rows where it is missing
//
//   The row layer runs BEFORE any of the above, per row rather than across
//   rows, and is what the Line Checks widgets are built on:
//     derived:     [{ field, expr }]       adds a column to each row
//     row_filter:  a predicate              keeps only the rows it selects
//     empty_message:                        what to say when the filter keeps
//                                           nothing — for an exception list
//                                           that is good news, not an error
//   expr:   number | 'field_name' | { field } | { const }
//           { op: 'add'|'sub'|'mul'|'div'|'pct_of'|'abs', a, b }
//           { op: 'if0', gate, text, a }   text when `gate` is 0, else a ("not recorded", not 0%)
//           { op: 'days', from, to }       whole days between two date fields,
//                                          null when either end is missing
//   predicate: { op: 'and'|'or', rules } | { op: 'not', rule }
//           { op: 'blank'|'present', field }
//           { op: 'gt'|'gte'|'lt'|'lte', a, b }
//           { op: 'differs', a, b, tolerance }   |a-b| > tolerance
//           { op: 'matches', field, pattern }
//
//   The pivot runs BEFORE the row layer and is what makes a widget read two
//   reports at once — the dashboard joining them itself, the way someone would
//   in a spreadsheet, because FMH has no report that spans both:
//     sources: [{ as, source, group_by }]   the pulls this widget needs
//     pivot: { key_field, key: { <alias>: <field|{field,bucket}> }, columns }
//     columns: [{ field, from: <alias>, metric }]  aggregate that side, or
//              [{ field, from, first: <field> }]   carry a label across
//   Every bucket also gets <alias>_rows, so a month built from two lines of
//   data is visible rather than passing as a real number. The join is an outer
//   join: a key present on one side only still produces a row, which is how
//   "bought but in no recipe" works at all.
//
//   scripts/test-row-layer.js checks all of this against hand-worked answers.
//
//   format: 'currency' | 'number' | 'decimal1' | 'pct' | 'pct_signed'
//   size:   'full' | 'half' | 'third'     width on the dashboard grid
//   color_mode (bar): 'signed' = diverging blue (+) / chili (-);
//                     'margin' = status red (<0) / amber (<20%) / green
// Series colors are validated for color-blind separation (dataviz validator,
// light + dark): PO gold #A9812F -> GRN blue #2F6FB0 -> Invoice chili #BE4229.
// Green is reserved for "good" status, so it's never used as a series color.
const pool = require('../db/pool');

const sum = (field) => ({ op: 'sum', field });
// Marketing: the part of the plan that has already run (budget_to_date on days up to today)
// "So far" for a marketing plan = days up to today, and no later than the last day any spend was uploaded
// (data_through), so a file that stops on the 10th is judged against the plan to the 10th, not to today.
const MK_CUT = { op: 'and', rules: [{ op: 'upto_today', field: 'spend_date' }, { op: 'date_lte_field', field: 'spend_date', other: 'data_through' }] };
const PLAN_TO_DATE = { op: 'sum_where', field: 'budget_to_date', where: MK_CUT };
const MK_ACTUAL = { op: 'sum_where', field: 'actual', where: MK_CUT };
// spend on a channel/month that has a budget; the rest is spend outside any budget
const MK_ACTUAL_BUDGETED = { op: 'sum_where', field: 'actual', where: { op: 'and', rules: [MK_CUT, { op: 'gt', a: { field: 'budget_to_date' }, b: 0 }] } };
const MENU = ['menu_name', 'menu_code'];
const INGREDIENT = ['ingredient_name', 'ingredient_code'];

const CHART_TYPES = ['kpi', 'bar', 'line', 'table', 'sensitivity', 'menu_breakdown', 'donut', 'pareto', 'scatter', 'treemap', 'range', 'stack', 'panels', 'tabs_bar', 'heatmap', 'date_grid', 'par_table'];

// Supplier Quality templates share one definition of "invoiced", "short" and
// "over", so the scorecard, the chart and the line list can never disagree.
function supplierQualityTemplates() {
  const TOL = 0.02; // ±2% before a line counts as different from the PO
  const invoiced = { op: 'present', field: 'invoice_number' };
  const short = { op: 'and', rules: [invoiced, { op: 'lt', a: 'invoice_quantity', b: { op: 'mul', a: 'po_qty', b: 1 - TOL } }] };
  const over = { op: 'and', rules: [invoiced, { op: 'gt', a: 'invoice_quantity', b: { op: 'mul', a: 'po_qty', b: 1 + TOL } }] };
  const shortValue = { op: 'mul', a: { op: 'sub', a: 'po_qty', b: 'invoice_quantity' }, b: 'po_price' };
  const bySupplier = {
    sources: [{ as: 'p', source: 'purchase-analysis' }],
    pivot: {
      key_field: 'supplier',
      key: { p: 'supplier' },
      columns: [
        { field: 'closed_lines', from: 'p', metric: { op: 'count_where', where: invoiced } },
        { field: 'short_lines', from: 'p', metric: { op: 'count_where', where: short } },
        { field: 'over_lines', from: 'p', metric: { op: 'count_where', where: over } },
        { field: 'short_value', from: 'p', metric: { op: 'sum_where', where: short, expr: shortValue } },
        { field: 'po_count', from: 'p', metric: { op: 'count_distinct', field: 'po_number' } },
      ],
    },
    derived: [
      { field: 'short_pct', expr: { op: 'pct_of', a: 'short_lines', b: 'closed_lines' } },
      { field: 'risk', expr: { op: 'wilson_lb', a: 'short_lines', b: 'closed_lines' } },
    ],
    row_filter: { op: 'gt', a: 'closed_lines', b: 0 },
    empty_message: 'ยังไม่มีบรรทัดที่วางบิลแล้วในช่วงนี้',
  };
  return [
    {
      template_key: 'sq_short_week_heatmap',
      name: '% ส่งขาด ซัพพลายเออร์ × สัปดาห์',
      description: 'แต่ละช่องคือสัดส่วนบรรทัดที่ส่งขาดของสัปดาห์นั้น เห็นว่าเจ้าไหนแย่ลงเรื่อย ๆ หรือขาดแค่สัปดาห์เดียว',
      category: 'Supplier Quality',
      report_source: 'purchase-analysis',
      chart_type: 'heatmap',
      config: {
        size: 'full',
        rows: 2,
        // Only lines already invoiced can be judged short; a week with none
        // stays blank rather than reading as 0% short.
        row_filter: invoiced,
        empty_message: 'ยังไม่มีบรรทัดที่วางบิลแล้วในช่วงนี้',
        row_field: 'supplier',
        row_label: 'ซัพพลายเออร์',
        col_date: 'order_date',
        bucket: 'week',
        bucket_toggle: true,
        value: { op: 'ratio_pct', a: { op: 'count_where', where: short }, b: { op: 'count' } },
        row_rank: { op: 'count' },
        palette: 'red',
        format: 'pct',
        top_rows: 25,
        foot: 'ส่งขาด = จำนวนในบิลน้อยกว่าที่สั่งเกิน 2% · ตัวเลขจากบรรทัดไม่กี่บรรทัดแกว่งง่าย ดูคู่กับ Scorecard ซัพพลายเออร์',
      },
    },
    {
      template_key: 'sq_scorecard',
      name: 'Scorecard ซัพพลายเออร์: ใครส่งของไม่ครบเป็นประจำ',
      description: 'ทุกซัพพลายเออร์ในตารางเดียว บรรทัดที่ปิดบิลแล้ว ส่งขาดกี่บรรทัด คิดเป็นกี่ % มูลค่าที่ขาด และคะแนนความเสี่ยงที่ปรับตามจำนวนข้อมูล',
      category: 'Supplier Quality',
      report_source: 'purchase-analysis',
      chart_type: 'table',
      config: {
        size: 'full',
        ...bySupplier,
        sort_by: { field: 'risk', dir: 'desc' },
        columns: [
          { field: 'supplier', label: 'ซัพพลายเออร์' },
          { field: 'closed_lines', label: 'บรรทัดที่ปิดบิล', format: 'number' },
          { field: 'short_lines', label: 'ส่งขาด (บรรทัด)', format: 'number' },
          { field: 'short_pct', label: '% บรรทัดที่ขาด', format: 'pct' },
          { field: 'risk', label: 'คะแนนความเสี่ยง', format: 'pct' },
          { field: 'short_value', label: 'มูลค่าที่ขาด', format: 'currency' },
          { field: 'over_lines', label: 'ส่งเกิน (บรรทัด)', format: 'number' },
          { field: 'po_count', label: 'จำนวน PO', format: 'number' },
        ],
        top_n: 100,
        foot: 'ส่งขาด = บรรทัดที่วางบิลแล้ว แต่จำนวนในบิลน้อยกว่า PO เกิน 2% · คะแนนความเสี่ยง = อัตราขาดขั้นต่ำที่มั่นใจได้ 95% ซัพพลายเออร์ที่มีข้อมูลน้อยจะได้คะแนนต่ำไว้ก่อน',
      },
    },
    {
      template_key: 'sq_short_value',
      name: 'มูลค่าที่ส่งขาด แยกตามซัพพลายเออร์',
      description: 'ของที่สั่งแต่ไม่ได้ คิดเป็นเงินตามราคา PO เจ้าที่อยู่บนสุดคือเจ้าที่ทำให้ครัวต้องหาของแทนหน้างานมากที่สุด',
      category: 'Supplier Quality',
      report_source: 'purchase-analysis',
      chart_type: 'bar',
      config: {
        size: 'half',
        ...bySupplier,
        row_filter: { op: 'gt', a: 'short_value', b: 0 },
        empty_message: 'ไม่มีบรรทัดที่ส่งขาดเกิน 2% ในช่วงนี้',
        group_by_field: ['supplier'],
        value: sum('short_value'),
        label_extra: { value: sum('short_lines'), suffix: ' บรรทัด' },
        top_n: 10,
        format: 'currency',
        color: '#BE4229',
        foot: 'มูลค่า = (จำนวน PO − จำนวนในบิล) × ราคา PO นับเฉพาะบรรทัดที่ปิดบิลแล้ว',
      },
    },
    {
      template_key: 'sq_mismatch_lines',
      name: 'บรรทัดที่จำนวนในบิลไม่ตรงกับ PO',
      description: 'รายการที่ส่งขาดหรือส่งเกินเกิน 2% เรียงจากที่ขาดเป็นเงินมากที่สุด ใช้คุยกับซัพพลายเออร์ได้ทันที',
      category: 'Supplier Quality',
      report_source: 'purchase-analysis',
      chart_type: 'table',
      config: {
        size: 'full',
        row_filter: { op: 'or', rules: [short, over] },
        derived: [
          { field: 'diff_qty', expr: { op: 'sub', a: 'invoice_quantity', b: 'po_qty' } },
          { field: 'diff_pct', expr: { op: 'pct_of', a: { op: 'sub', a: 'invoice_quantity', b: 'po_qty' }, b: 'po_qty' } },
          { field: 'diff_value', expr: { op: 'mul', a: { op: 'sub', a: 'invoice_quantity', b: 'po_qty' }, b: 'po_price' } },
        ],
        empty_message: 'บรรทัดที่ปิดบิลแล้วตรงกับ PO ทั้งหมด',
        sort_by: { field: 'diff_value', dir: 'asc' },
        columns: [
          { field: 'order_date', label: 'วันที่สั่ง' },
          { field: 'po_number', label: 'PO' },
          { field: 'supplier', label: 'ซัพพลายเออร์' },
          { field: 'product_name', label: 'สินค้า' },
          { field: 'uom', label: 'หน่วย' },
          { field: 'po_qty', label: 'สั่ง', format: 'number' },
          { field: 'grn_quantity', label: 'รับจริง', format: 'number' },
          { field: 'invoice_quantity', label: 'ในบิล', format: 'number' },
          { field: 'diff_pct', label: 'ต่างจาก PO', format: 'pct_signed' },
          { field: 'diff_value', label: 'มูลค่าส่วนต่าง', format: 'currency' },
          { field: 'invoice_number', label: 'เลขบิล' },
        ],
        top_n: 200,
      },
    },
    {
      // Cross-report: a line billed above what was received should come back
      // as a credit note. Purchase analysis knows the overbilling, the credit
      // note report knows the credit; they line up on invoice + product.
      template_key: 'sq_overbill_credit',
      name: 'บิลเกินของที่รับ ได้ใบลดหนี้คืนแล้วหรือยัง',
      description: 'บรรทัดที่ถูกเรียกเก็บมากกว่าที่รับจริง เทียบกับใบลดหนี้ของบิลและสินค้าเดียวกัน ยอดคงค้างคือเงินที่ยังไม่ได้คืน',
      category: 'Supplier Quality',
      report_source: 'purchase-analysis',
      chart_type: 'table',
      config: {
        size: 'full',
        sources: [
          { as: 'p', source: 'purchase-analysis' },
          { as: 'cn', source: 'credit-notes' },
        ],
        pivot: {
          key_field: 'line_key',
          key: { p: { fields: ['invoice_number', 'product_code'] }, cn: { fields: ['invoice_number', 'product_code'] } },
          columns: [
            { field: 'invoice_number', from: 'p', first: 'invoice_number' },
            { field: 'supplier', from: 'p', first: 'supplier' },
            { field: 'product_name', from: 'p', first: 'product_name' },
            { field: 'grn_qty', from: 'p', metric: sum('grn_quantity') },
            { field: 'invoice_qty', from: 'p', metric: sum('invoice_quantity') },
            {
              field: 'overbilled',
              from: 'p',
              metric: {
                op: 'sum_where',
                where: { op: 'gt', a: 'invoice_quantity', b: 'grn_quantity' },
                expr: { op: 'mul', a: { op: 'sub', a: 'invoice_quantity', b: 'grn_quantity' }, b: 'invoice_price' },
              },
            },
            { field: 'credited', from: 'cn', metric: sum('total') },
          ],
        },
        derived: [{ field: 'outstanding', expr: { op: 'sub', a: 'overbilled', b: 'credited' } }],
        row_filter: { op: 'gt', a: 'overbilled', b: 0 },
        empty_message: 'ไม่มีบรรทัดที่ถูกเรียกเก็บเกินของที่รับ',
        sort_by: { field: 'outstanding', dir: 'desc' },
        columns: [
          { field: 'invoice_number', label: 'เลขบิล' },
          { field: 'supplier', label: 'ซัพพลายเออร์' },
          { field: 'product_name', label: 'สินค้า' },
          { field: 'grn_qty', label: 'รับจริง', format: 'number' },
          { field: 'invoice_qty', label: 'ในบิล', format: 'number' },
          { field: 'overbilled', label: 'เก็บเกิน', format: 'currency' },
          { field: 'credited', label: 'ใบลดหนี้แล้ว', format: 'currency' },
          { field: 'outstanding', label: 'ยังไม่ได้คืน', format: 'currency' },
        ],
        top_n: 200,
        foot: 'จับคู่ด้วยเลขบิล + รหัสสินค้า ยอดติดลบแปลว่าได้ใบลดหนี้มากกว่าส่วนที่เก็บเกิน (อาจเป็นการลดหนี้เรื่องอื่น)',
      },
    },
  ];
}

function priceChangeTemplates() {
  const MIN_MOVE = 2; // % — smaller moves are rounding, not a price change
  const byProduct = {
    sources: [{ as: 'p', source: 'purchase-analysis' }],
    pivot: {
      key_field: 'product_key',
      key: { p: { fields: ['product_code', 'uom'] } },
      columns: [
        { field: 'product_name', from: 'p', first: 'product_name' },
        { field: 'uom', from: 'p', first: 'uom' },
        { field: 'category_name', from: 'p', first: 'category_name' },
        { field: 'supplier', from: 'p', latest: { value: 'supplier', by: 'order_date' } },
        { field: 'first_price', from: 'p', earliest: { value: 'price', by: 'order_date' } },
        { field: 'last_price', from: 'p', latest: { value: 'price', by: 'order_date' } },
        { field: 'first_date', from: 'p', earliest: { value: 'order_date', by: 'order_date' } },
        { field: 'last_date', from: 'p', latest: { value: 'order_date', by: 'order_date' } },
        { field: 'qty', from: 'p', metric: sum('qty') },
        // Unit price × quantity, not the line total, so tax and discounts do
        // not show up as a price change.
        { field: 'spend_at_price', from: 'p', metric: { op: 'sum_where', where: { op: 'present', field: 'price' }, expr: { op: 'mul', a: 'price', b: 'qty' } } },
        { field: 'buys', from: 'p', metric: { op: 'count' } },
      ],
    },
    derived: [
      { field: 'change_pct', expr: { op: 'pct_of', a: { op: 'sub', a: 'last_price', b: 'first_price' }, b: 'first_price' } },
      // What was actually paid above the window's first price. A rise late in
      // the window costs little yet; it grows with every order after it.
      { field: 'extra_paid', expr: { op: 'sub', a: 'spend_at_price', b: { op: 'mul', a: 'first_price', b: 'qty' } } },
    ],
    row_filter: {
      op: 'and',
      rules: [
        { op: 'gte', a: 'buys', b: 2 },
        { op: 'gte', a: { op: 'abs', a: 'change_pct' }, b: MIN_MOVE },
      ],
    },
    empty_message: 'ไม่มีสินค้าที่ราคาขยับเกิน 2% ในช่วงนี้ (นับเฉพาะสินค้าที่ซื้ออย่างน้อย 2 ครั้ง)',
  };
  return [
    {
      template_key: 'pc_price_week_heatmap',
      name: 'ราคาสินค้า × สัปดาห์',
      description: 'ราคาต่อหน่วยเฉลี่ยที่จ่ายจริงแต่ละสัปดาห์ สีไล่ภายในแถวเดียวกัน เห็นว่าราคาเริ่มขึ้นสัปดาห์ไหน',
      category: 'Price Change',
      report_source: 'purchase-analysis',
      chart_type: 'heatmap',
      config: {
        size: 'full',
        rows: 2,
        derived: [{ field: 'product_uom', expr: { op: 'join', a: 'product_name', b: 'uom' } }],
        row_filter: { op: 'present', field: 'price' },
        row_field: 'product_uom',
        row_label: 'สินค้า (หน่วย)',
        col_date: 'order_date',
        bucket: 'week',
        bucket_toggle: true,
        // Weighted by quantity: one small order at a high price must not
        // outweigh the week's bulk buy.
        value: { op: 'div', a: { op: 'sum_where', where: { op: 'present', field: 'price' }, expr: { op: 'mul', a: 'price', b: 'qty' } }, b: sum('qty') },
        row_rank: sum('total'),
        scale: 'row',
        format: 'currency',
        top_rows: 25,
        col_totals: false,
        foot: 'แถวเรียงตามยอดซื้อ 25 อันดับแรก · สีเข้มคือสัปดาห์ที่จ่ายแพงที่สุดของสินค้านั้น',
      },
    },
    {
      template_key: 'pc_movers',
      name: 'สินค้าที่ราคาขยับ',
      description: 'ราคาครั้งแรกเทียบราคาล่าสุดในช่วงที่เลือก และเงินที่จ่ายเพิ่มจริงจากการขยับนั้น เรียงจากที่กระทบกระเป๋ามากที่สุด',
      category: 'Price Change',
      report_source: 'purchase-analysis',
      chart_type: 'table',
      config: {
        size: 'full',
        ...byProduct,
        sort_by: { field: 'extra_paid', dir: 'desc' },
        columns: [
          { field: 'product_name', label: 'สินค้า' },
          { field: 'uom', label: 'หน่วย' },
          { field: 'supplier', label: 'ซัพพลายเออร์ล่าสุด' },
          { field: 'first_price', label: 'ราคาแรก', format: 'currency' },
          { field: 'last_price', label: 'ราคาล่าสุด', format: 'currency' },
          { field: 'change_pct', label: 'เปลี่ยน', format: 'pct_signed' },
          { field: 'qty', label: 'จำนวนที่ซื้อ', format: 'number' },
          { field: 'extra_paid', label: 'จ่ายเพิ่มจากราคาแรก', format: 'currency' },
          { field: 'last_date', label: 'ซื้อล่าสุด' },
        ],
        top_n: 200,
        foot: 'จ่ายเพิ่ม = (ราคาที่จ่ายจริง − ราคาครั้งแรกในช่วง) × จำนวน ติดลบแปลว่าประหยัดได้ · แยกตามรหัสสินค้า + หน่วย',
      },
    },
    {
      template_key: 'pc_extra_by_product',
      name: 'จ่ายเพิ่มจากราคาที่ขยับ ตามสินค้า',
      description: 'สินค้าที่ราคาขยับแล้วกระทบเงินมากที่สุด ทั้งขึ้นและลง',
      category: 'Price Change',
      report_source: 'purchase-analysis',
      chart_type: 'bar',
      config: {
        size: 'half',
        ...byProduct,
        group_by_field: ['product_name'],
        value: sum('extra_paid'),
        sort: 'abs_desc',
        color_mode: 'signed_cost',
        top_n: 10,
        format: 'currency',
        foot: 'แดง = จ่ายเพิ่ม · น้ำเงิน = ประหยัดได้ เทียบกับราคาครั้งแรกในช่วง',
      },
    },
    {
      template_key: 'pc_extra_by_category',
      name: 'จ่ายเพิ่มจากราคาที่ขยับ ตามหมวด',
      description: 'หมวดไหนกำลังแพงขึ้นในภาพรวม ใช้ตัดสินใจว่าจะเจรจาหรือหาเจ้าใหม่ในหมวดไหนก่อน',
      category: 'Price Change',
      report_source: 'purchase-analysis',
      chart_type: 'bar',
      config: {
        size: 'half',
        ...byProduct,
        group_by_field: ['category_name'],
        value: sum('extra_paid'),
        sort: 'abs_desc',
        color_mode: 'signed_cost',
        top_n: 10,
        format: 'currency',
      },
    },
    {
      // Cross-report: recipes carry an ingredient cost; purchases carry what
      // the kitchen pays now. When the recipe lags the purchase price, every
      // food-cost number built on the recipe reads low.
      template_key: 'pc_stale_recipe_cost',
      name: 'ต้นทุนในสูตรที่ล้าหลังราคาซื้อจริง',
      description: 'ราคาต่อหน่วยที่สูตรอาหารใช้คิดต้นทุน เทียบกับราคาที่ซื้อล่าสุด ถ้าสูตรยังใช้ราคาเก่า food cost ที่เห็นจะต่ำกว่าความจริง',
      category: 'Price Change',
      report_source: 'purchase-analysis',
      chart_type: 'table',
      config: {
        size: 'full',
        sources: [
          { as: 'p', source: 'purchase-analysis' },
          { as: 'r', source: 'menu-costing' },
        ],
        pivot: {
          key_field: 'product_code',
          key: { p: 'product_code', r: 'ingredient_code' },
          columns: [
            { field: 'product_name', from: 'p', first: 'product_name' },
            { field: 'buy_uom', from: 'p', latest: { value: 'uom', by: 'order_date' } },
            { field: 'last_price', from: 'p', latest: { value: 'price', by: 'order_date' } },
            { field: 'recipe_uom', from: 'r', first: 'ingredient_uom' },
            { field: 'recipe_qty', from: 'r', metric: sum('ingredient_qty') },
            { field: 'recipe_cost', from: 'r', metric: sum('cost') },
            { field: 'menus', from: 'r', metric: { op: 'count_distinct', field: 'menu_name' } },
          ],
        },
        derived: [
          { field: 'recipe_unit_cost', expr: { op: 'div', a: 'recipe_cost', b: 'recipe_qty' } },
          {
            field: 'gap_pct',
            expr: { op: 'pct_of', a: { op: 'sub', a: 'last_price', b: { op: 'div', a: 'recipe_cost', b: 'recipe_qty' } }, b: { op: 'div', a: 'recipe_cost', b: 'recipe_qty' } },
          },
        ],
        row_filter: {
          op: 'and',
          rules: [
            { op: 'gt', a: 'p_rows', b: 0 },
            { op: 'gt', a: 'r_rows', b: 0 },
            { op: 'gt', a: 'recipe_qty', b: 0 },
            { op: 'gte', a: { op: 'abs', a: 'gap_pct' }, b: 5 },
          ],
        },
        empty_message: 'ต้นทุนในสูตรใกล้เคียงราคาซื้อล่าสุดทุกตัว (ต่างไม่เกิน 5%)',
        sort_by: { field: 'gap_pct', dir: 'desc' },
        columns: [
          { field: 'product_code', label: 'รหัส' },
          { field: 'product_name', label: 'วัตถุดิบ' },
          { field: 'recipe_unit_cost', label: 'ราคาในสูตร / หน่วย', format: 'currency' },
          { field: 'recipe_uom', label: 'หน่วยในสูตร' },
          { field: 'last_price', label: 'ซื้อล่าสุด / หน่วย', format: 'currency' },
          { field: 'buy_uom', label: 'หน่วยซื้อ' },
          { field: 'gap_pct', label: 'สูตรต่ำกว่าจริง', format: 'pct_signed' },
          { field: 'menus', label: 'เมนูที่ใช้', format: 'number' },
        ],
        top_n: 200,
        foot: 'ถ้าหน่วยในสูตรกับหน่วยซื้อไม่เหมือนกัน (เช่น กรัม กับ กิโลกรัม) ส่วนต่างจะผิดเป็นหลักพันเท่า ให้ดูสองคอลัมน์หน่วยก่อนอ่านตัวเลข',
      },
    },
  ];
}

function avtTemplates() {
  // Used more than the recipes say, valued. FMH's own sign convention for
  // variance is not documented, so the direction comes from the quantities
  // and only the unit value comes from variance_value / variance_qty.
  const overuseValue = {
    op: 'sum_where',
    where: { op: 'differs', a: 'variance_qty', b: 0 },
    expr: {
      op: 'mul',
      a: { op: 'sub', a: 'actual_usage', b: 'theoretical_usage' },
      b: { op: 'div', a: { op: 'abs', a: 'variance_value' }, b: { op: 'abs', a: 'variance_qty' } },
    },
  };
  const byProduct = {
    sources: [
      { as: 'v', source: 'product-variance' },
      { as: 'w', source: 'wastage-lines' },
    ],
    pivot: {
      key_field: 'line_key',
      key: { v: { fields: ['sku', 'branch'] }, w: { fields: ['product_code', 'branch'] } },
      columns: [
        { field: 'product', from: 'v', first: 'product' },
        { field: 'category', from: 'v', first: 'category' },
        { field: 'branch', from: 'v', first: 'branch' },
        { field: 'uom', from: 'v', first: 'uom' },
        { field: 'theoretical', from: 'v', metric: sum('theoretical_usage') },
        { field: 'actual', from: 'v', metric: sum('actual_usage') },
        { field: 'overuse_value', from: 'v', metric: overuseValue },
        { field: 'waste_value', from: 'w', metric: sum('wastage_value') },
      ],
    },
    derived: [
      { field: 'variance_pct', expr: { op: 'pct_of', a: { op: 'sub', a: 'actual', b: 'theoretical' }, b: 'theoretical' } },
      { field: 'unexplained', expr: { op: 'sub', a: 'overuse_value', b: 'waste_value' } },
      // For the stack: of the overuse, how much the recorded waste covers.
      { field: 'unexplained_pos', expr: { op: 'max0', a: { op: 'sub', a: 'overuse_value', b: 'waste_value' } } },
      { field: 'explained_pos', expr: { op: 'sub', a: { op: 'max0', a: 'overuse_value' }, b: { op: 'max0', a: { op: 'sub', a: 'overuse_value', b: 'waste_value' } } } },
    ],
  };
  return [
    {
      template_key: 'avt_branch_heatmap',
      name: 'ใช้เกินสูตร วัตถุดิบ × สาขา',
      description: 'มูลค่าที่ใช้เกินสูตรของแต่ละวัตถุดิบในแต่ละสาขา ช่องสีเข้มคือครัวที่ควรเข้าไปดูก่อน',
      category: 'Actual vs Theoretical',
      report_source: 'product-variance',
      chart_type: 'heatmap',
      config: {
        size: 'full',
        rows: 2,
        ...byProduct,
        row_filter: { op: 'gt', a: 'overuse_value', b: 0 },
        empty_message: 'ไม่มีวัตถุดิบที่ใช้เกินสูตร',
        row_field: 'product',
        row_label: 'วัตถุดิบ',
        col_field: 'branch',
        value: sum('overuse_value'),
        palette: 'red',
        format: 'currency',
        top_rows: 20,
        foot: 'ทั้งช่วงที่ซิงก์ล่าสุด (80 วัน) · ใช้จริงต้องมีการนับสต็อกใน FMH',
      },
    },
    {
      template_key: 'avt_summary',
      name: 'ต้นทุนวัตถุดิบ: ตามสูตร เทียบ ใช้จริง',
      description: 'มูลค่าที่ควรใช้ตามยอดขายและสูตร เทียบกับที่ใช้ไปจริง ส่วนต่างหักของเสียที่บันทึกแล้ว เหลือคือส่วนที่ยังหาสาเหตุไม่ได้',
      category: 'Actual vs Theoretical',
      report_source: 'product-variance',
      chart_type: 'kpi',
      config: {
        size: 'full',
        sources: [
          { as: 'th', source: 'avt-theoretical-stat' },
          { as: 'ac', source: 'avt-actual-stat' },
          { as: 'w', source: 'wastage-lines' },
        ],
        pivot: {
          key_field: 'period',
          key: { th: { const: 'all' }, ac: { const: 'all' }, w: { const: 'all' } },
          columns: [
            { field: 'theoretical', from: 'th', metric: sum('theoretical_usage_value') },
            { field: 'actual', from: 'ac', metric: sum('actual_usage_value') },
            { field: 'waste', from: 'w', metric: sum('wastage_value') },
          ],
        },
        metrics: [
          { label: 'ตามสูตร (ควรใช้)', format: 'currency', value: sum('theoretical') },
          { label: 'ใช้จริง', format: 'currency', value: sum('actual') },
          { label: 'ส่วนต่าง', format: 'currency', value: { op: 'diff', a: sum('actual'), b: sum('theoretical') } },
          { label: 'ส่วนต่าง % ของตามสูตร', format: 'pct', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('actual'), b: sum('theoretical') }, b: sum('theoretical') } },
          { label: 'ของเสียที่บันทึก', format: 'currency', value: sum('waste') },
          { label: 'อธิบายไม่ได้', format: 'currency', value: { op: 'diff', a: { op: 'diff', a: sum('actual'), b: sum('theoretical') }, b: sum('waste') } },
        ],
        foot: 'ทั้งช่วงที่ซิงก์ล่าสุด (80 วัน) · ใช้จริงต้องมีการนับสต็อกใน FMH ถ้าไม่ได้นับ ตัวเลขใช้จริงจะไม่สะท้อนความจริง',
      },
    },
    {
      template_key: 'avt_explained_by_category',
      name: 'ส่วนที่ใช้เกินสูตร: อธิบายได้ด้วยของเสีย หรืออธิบายไม่ได้',
      description: 'แต่ละหมวด แท่งคือมูลค่าที่ใช้เกินสูตร ส่วนสีทองคือของเสียที่มีคนบันทึกไว้ ส่วนสีแดงคือส่วนที่ยังไม่มีใครอธิบาย',
      category: 'Actual vs Theoretical',
      report_source: 'product-variance',
      chart_type: 'stack',
      config: {
        size: 'full',
        ...byProduct,
        group_by_field: ['category'],
        segments: [
          { label: 'ของเสียที่บันทึก', color: '#A9812F', value: sum('explained_pos') },
          { label: 'อธิบายไม่ได้', color: '#BE4229', value: sum('unexplained_pos') },
        ],
        format: 'currency',
        top_n: 10,
        empty_message: 'ไม่มีหมวดที่ใช้เกินสูตร',
        foot: 'นับเฉพาะสินค้าที่ใช้จริงมากกว่าสูตร · ทั้งช่วงที่ซิงก์ล่าสุด (80 วัน)',
      },
    },
    {
      template_key: 'avt_items',
      name: 'วัตถุดิบที่ใช้เกินสูตร รายสาขา',
      description: 'รายการที่ใช้จริงต่างจากสูตรมากที่สุด พร้อมของเสียที่บันทึกไว้ เรียงตามส่วนที่อธิบายไม่ได้ ใช้ตามหาว่าครัวไหน ตักเกินหรือของหายตรงไหน',
      category: 'Actual vs Theoretical',
      report_source: 'product-variance',
      chart_type: 'table',
      config: {
        size: 'full',
        ...byProduct,
        row_filter: {
          op: 'and',
          rules: [
            { op: 'gt', a: 'v_rows', b: 0 },
            { op: 'differs', a: 'overuse_value', b: 0, tolerance: 1 },
          ],
        },
        empty_message: 'การใช้จริงตรงกับสูตรทุกรายการ',
        sort_by: { field: 'unexplained', dir: 'desc' },
        columns: [
          { field: 'product', label: 'วัตถุดิบ' },
          { field: 'category', label: 'หมวด' },
          { field: 'branch', label: 'สาขา' },
          { field: 'uom', label: 'หน่วย' },
          { field: 'theoretical', label: 'ตามสูตร', format: 'number' },
          { field: 'actual', label: 'ใช้จริง', format: 'number' },
          { field: 'variance_pct', label: 'ต่าง', format: 'pct_signed' },
          { field: 'overuse_value', label: 'ใช้เกิน (฿)', format: 'currency' },
          { field: 'waste_value', label: 'ของเสียที่บันทึก', format: 'currency' },
          { field: 'unexplained', label: 'อธิบายไม่ได้', format: 'currency' },
        ],
        top_n: 200,
        foot: 'ติดลบ = ใช้น้อยกว่าสูตร มักแปลว่าสูตรตั้งปริมาณไว้มากเกินจริง หรือนับสต็อกเกิน · จับคู่ของเสียด้วยรหัสสินค้า + สาขา',
      },
    },
  ];
}

const BUILTIN_TEMPLATES = [
  // ---------- Purchasing (FMH purchase_analysis) ----------
  {
    template_key: 'pa_kpis',
    name: 'สรุปยอดสั่งซื้อ รับของ และวางบิล',
    description: 'ยอดสั่งซื้อ รับของ และใบแจ้งหนี้ พร้อมเงินที่ยังรอบิลและที่ถูกวางบิลเกิน เป็นบาท',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'kpi',
    config: {
      size: 'full',
      // Baht, not % gaps: "-24.6%" read as a loss when it meant goods still waiting for a bill.
      metrics: [
        { label: 'มูลค่าสั่งซื้อ (PO)', format: 'currency', value: sum('po_total') },
        { label: 'มูลค่ารับของ', format: 'currency', value: sum('grn_total') },
        { label: 'มูลค่าใบแจ้งหนี้', format: 'currency', value: sum('invoice_total') },
        { label: 'รับของแล้ว รอใบแจ้งหนี้', format: 'currency', value: { op: 'sum_where', field: 'grn_total', where: { op: 'and', rules: [{ op: 'present', field: 'grn_number' }, { op: 'blank', field: 'invoice_number' }] } } },
        { label: 'วางบิลเกินของที่รับ', format: 'currency', value: { op: 'sum_where', where: { op: 'gt', a: { field: 'invoice_total' }, b: { field: 'grn_total' } }, expr: { op: 'sub', a: { field: 'invoice_total' }, b: { field: 'grn_total' } } } },
    ],
    },
  },
  {
    template_key: 'pa_trend',
    name: 'PO vs GRN vs Invoice ตามเวลา',
    description: 'กราฟเส้นรายสัปดาห์ เทียบมูลค่า PO, GRN และ Invoice',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'line',
    config: {
      size: 'full',
      date_fields: ['order_date', 'issued_date', 'grn_date', 'invoice_date'],
      bucket: 'week',
      format: 'currency',
      series: [
        { label: 'PO', value: sum('po_total'), color: '#A9812F' },
        { label: 'GRN', value: sum('grn_total'), color: '#2F6FB0' },
        { label: 'Invoice', value: sum('invoice_total'), color: '#BE4229' },
      ],
    },
  },
  {
    template_key: 'pa_attention_products',
    name: 'สินค้าที่ต้องจับตา (GRN ต่างจาก PO)',
    description: 'สินค้าที่มูลค่า GRN ต่างจาก PO มากที่สุด',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'third',
      group_by: ['product_name', 'product_code'],
      value: { op: 'pct_change', from: sum('po_total'), to: sum('grn_total') },
      rank_by: { op: 'diff', a: sum('grn_total'), b: sum('po_total') },
      sort: 'abs_desc',
      top_n: 10,
      format: 'pct_signed',
      color_mode: 'signed',
    },
  },
  {
    template_key: 'pa_top_suppliers',
    name: 'Top supplier ตามยอด PO',
    description: 'ซัพพลายเออร์ที่มียอดสั่งซื้อสูงสุด',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'third',
      group_by: ['supplier'],
      value: sum('po_total'),
      sort: 'desc',
      top_n: 10,
      format: 'currency',
      color: '#2F6FB0',
    },
  },
  {
    template_key: 'pa_category_variance',
    name: 'ส่วนต่าง GRN vs PO ตามหมวดหมู่',
    description: 'หมวดหมู่ที่ใช้จ่ายมากที่สุด พร้อม % ส่วนต่าง GRN เทียบ PO',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'third',
      group_by: ['category_name'],
      value: { op: 'pct_change', from: sum('po_total'), to: sum('grn_total') },
      rank_by: sum('po_total'),
      sort: 'desc',
      top_n: 10,
      format: 'pct_signed',
      color_mode: 'signed',
    },
  },
  {
    template_key: 'pa_table',
    name: 'ตารางข้อมูลจัดซื้อ (ละเอียด)',
    description: 'ข้อมูลดิบจาก purchase analysis พร้อม export',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: { size: 'full', top_n: 200 },
  },

  // ---------- Menu costing (FMH menu_and_ingredients) ----------
  {
    template_key: 'mc_kpis',
    name: 'สรุปต้นทุนสูตรอาหาร',
    description: 'ต้นทุนสูตรรวม จำนวนเมนู วัตถุดิบ และค่าเฉลี่ยวัตถุดิบต่อเมนู',
    category: 'Menu Costing',
    report_source: 'menu-costing',
    chart_type: 'kpi',
    config: {
      size: 'full',
      metrics: [
        { label: 'ต้นทุนสูตรรวม', format: 'currency', value: sum('total_cost') },
        { label: 'จำนวนเมนู', format: 'number', value: { op: 'count_distinct', field: MENU } },
        { label: 'วัตถุดิบที่ใช้ (รายการ)', format: 'number', value: { op: 'count_distinct', field: INGREDIENT } },
        {
          label: 'วัตถุดิบเฉลี่ยต่อเมนู',
          format: 'decimal1',
          value: { op: 'div', a: { op: 'count' }, b: { op: 'count_distinct', field: MENU } },
        },
      ],
    },
  },
  {
    template_key: 'mc_top_ingredients',
    name: 'วัตถุดิบที่กระทบต้นทุนมากที่สุด',
    description: 'วัตถุดิบเรียงตามต้นทุนรวมทุกเมนู พร้อมจำนวนเมนูที่ใช้',
    category: 'Menu Costing',
    report_source: 'menu-costing',
    chart_type: 'bar',
    config: {
      size: 'full',
      group_by: INGREDIENT,
      value: sum('total_cost'),
      sort: 'desc',
      top_n: 12,
      format: 'currency',
      color: '#BE4229',
      label_extra: { value: { op: 'count_distinct', field: MENU }, suffix: ' เมนู' },
    },
  },
  {
    template_key: 'mc_top_menus',
    name: 'เมนูต้นทุนสูงสุด',
    description: 'เมนูเรียงตามต้นทุนสูตรรวม',
    category: 'Menu Costing',
    report_source: 'menu-costing',
    chart_type: 'bar',
    config: { size: 'half', group_by: MENU, value: sum('total_cost'), sort: 'desc', top_n: 10, format: 'currency', color: '#A9812F' },
  },
  {
    template_key: 'mc_sensitivity',
    name: 'Ingredient price sensitivity',
    description: 'ถ้าราคาวัตถุดิบขยับ X% ต้นทุนเมนูที่ใช้วัตถุดิบนั้นขยับกี่ %',
    category: 'Menu Costing',
    report_source: 'menu-costing',
    chart_type: 'sensitivity',
    config: { size: 'half', top_n: 10, default_pct: 10 },
  },
  {
    template_key: 'mc_menu_breakdown',
    name: 'มุมมองรายเมนู — วัตถุดิบไหนคุมต้นทุน',
    description: 'เลือกเมนู ดูสัดส่วนต้นทุนวัตถุดิบ และผลกระทบถ้าราคาวัตถุดิบขยับ',
    category: 'Menu Costing',
    report_source: 'menu-costing',
    chart_type: 'menu_breakdown',
    config: { size: 'full', top_n: 10, default_pct: 10 },
  },

  // ---------- COGS (FMH cogs) ----------
  {
    template_key: 'cogs_kpis',
    name: 'สรุปยอดขาย / COGS / กำไรขั้นต้น',
    description: 'ยอดขาย ต้นทุน กำไรขั้นต้น และ gross margin',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'kpi',
    config: {
      size: 'full',
      metrics: [
        { label: 'ยอดขายรวม', format: 'currency', value: sum('total_sales') },
        { label: 'ต้นทุนขาย (COGS) รวม', format: 'currency', value: sum('total_cost') },
        { label: 'กำไรขั้นต้น', format: 'currency', value: sum('gross_profit') },
        { label: 'อัตรากำไรขั้นต้น', format: 'pct', value: { op: 'ratio_pct', a: sum('gross_profit'), b: sum('total_sales') } },
      ],
    },
  },
  {
    template_key: 'cogs_lowest_margin',
    name: 'เมนูมาร์จิ้นต่ำสุด',
    description: 'เมนูที่ gross margin ต่ำที่สุด',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: ['menu_name', 'sku'],
      value: { op: 'ratio_pct', a: sum('gross_profit'), b: sum('total_sales') },
      sort: 'asc',
      top_n: 10,
      format: 'pct',
      color_mode: 'margin',
    },
  },
  {
    template_key: 'cogs_margin_by_branch',
    name: 'Gross margin ตามสาขา',
    description: 'เปรียบเทียบ gross margin ของแต่ละสาขา',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: ['branch_name'],
      value: { op: 'ratio_pct', a: sum('gross_profit'), b: sum('total_sales') },
      sort: 'desc',
      top_n: 20,
      format: 'pct',
      color_mode: 'margin',
    },
  },
  {
    template_key: 'cogs_table',
    name: 'ตาราง COGS (ละเอียด)',
    description: 'ข้อมูลดิบจากรายงาน COGS พร้อม export',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'table',
    config: { size: 'full', top_n: 200 },
  },

  // ---------- Stock: Auto PAR Level ----------
  // Min / Max PAR per ingredient × branch from POS sales × FMH recipes. The usage
  // is computed on the server (lib/parLevel.js, 'par-usage', no FMH quota beyond
  // the recipe pull); the PAR is worked out in the widget from the per-category
  // lead time, safety days and order frequency a company admin sets.
  {
    template_key: 'par_auto_level',
    name: 'Auto PAR Level (Min / Max PAR จากยอดขาย)',
    description: 'คำนวณ Min PAR (จุดสั่งซ้ำ) และ Max PAR ของวัตถุดิบแต่ละสาขา จากยอดขาย POS × สูตร ตั้ง Lead time วันสำรอง และรอบสั่งตามหมวด แสดงในหน่วยสั่งซื้อ ใช้บนมือถือไม่ได้',
    category: 'Stock',
    report_source: 'par-usage',
    chart_type: 'par_table',
    config: {
      size: 'full',
      rows: 3,
      top_n: 500,
      desktop_only: true, // wide, number-heavy table: on a phone it says so instead
      empty_message: 'ยังคำนวณ PAR ไม่ได้ ต้องมียอดขาย POS ที่จับคู่กับสูตรใน FMH ได้อย่างน้อยหนึ่งเมนู',
    },
  },
  // ---------- Sales (FMH order_items_by_branch) ----------
  {
    template_key: 'sb_table',
    name: 'ตาราง Order Items by Branch',
    description: 'รายการสั่งของแต่ละสาขาแยกตามวันส่ง จัดหน้าเหมือนใน FMH (สินค้า × สาขา × วันที่) ล็อกขนาดเต็มจอ สูง 3 แถว',
    category: 'Sales',
    report_source: 'sales-by-branch',
    chart_type: 'date_grid',
    config: {
      size: 'full',
      rows: 3,
      lock_layout: true,
      row_fields: [
        { field: 'product', label: 'สินค้า' },
        { field: 'product_code', label: 'รหัสสินค้า' },
        { field: 'uom', label: 'หน่วย' },
        { field: 'tags', label: 'แท็ก' },
        { field: 'category', label: 'หมวดหมู่' },
      ],
      key_fields: ['product_code', 'uom', 'product'],
      group_field: 'branch',
      date_field: 'requested_delivery_date',
      foot: 'รายงานนี้นับตามวันที่ลูกค้าขอรับของ เหมือนหน้า Order Items by Branch ใน FMH ไม่ตามตัวเลือก "นับยอดตามวันที่"',
      value_field: 'quantity',
      page_size: 12,
      max_days: 14,
      // Pick-list zones in walking-route order, e.g. [{ name: 'ชั้นของแห้ง 1', match: ['แห้ง', 'เครื่องปรุง'] }, { name: 'ตู้เย็น/แช่แข็ง', match: ['แช่'] }].
      // A word matches the product's category or tags; empty = list by category.
      zones: [],
      // Branch (customer) order on the trolley, first basket first, e.g. ['สาขา สยาม', 'สาขา อโศก']. Others follow by name.
      branch_order: [],
      foot: 'ตารางนี้นับเฉพาะออเดอร์ที่อนุมัติแล้วจนถึงรับของ/เสร็จสิ้น ไม่รวมออเดอร์ที่รออนุมัติ ยกเลิก หรือถูกปฏิเสธ ยอดของสินค้า สาขา และวันเดียวกันถูกรวมกัน และ "-" คือไม่มีการสั่ง',
      // In FMH this report's "branch" is the outlet that ordered (the kitchen's customer) and "ck_branch" is the
      // supplying kitchen branch, so the picker labelled ลูกค้า reads `branch` and สาขา reads `ck_branch`.
      // Date range and (server-side) order statuses are the page's own controls.
      filters: [
        { key: 'customer', label: 'ลูกค้า', field: 'branch', unit: 'ราย', all: 'ทุกราย' },
        { key: 'product', label: 'สินค้า', field: 'product', unit: 'รายการ' },
        { key: 'ck_branch', label: 'สาขา', field: 'ck_branch', unit: 'สาขา', all: 'ทุกสาขา' },
        { key: 'tag', label: 'แท็ก', field: 'tags', split: ',', unit: 'แท็ก' },
        { key: 'status', label: 'สถานะ', field: 'order_status', unit: 'สถานะ' },
      ],
    },
  },
// ---------- Batch 1: FMH cards and server-side groupings ----------
  //
  // These read either a card FMH has already aggregated, or a card with
  // group_by so FMH does the grouping. Both cost a handful of rows against the
  // monthly quota instead of the thousands an itemized pull costs, which is the
  // constraint that actually limits how many widgets a client can run.
  //
  // Eight of them share one pull (cogs grouped by menu), so a dashboard built
  // from those costs exactly one request no matter how many of them it shows.

  // --- COGS: cards ---
  {
    template_key: 'cogs_overview',
    name: 'สรุป COGS และกำไรขั้นต้น',
    description: 'ยอดขาย ต้นทุนขาย กำไรขั้นต้น และ COGS % ที่ FMH สรุปมาให้แล้ว',
    category: 'Cost Control',
    report_source: 'cogs-stat',
    chart_type: 'kpi',
    config: {
      size: 'full',
      metrics: [
        { label: 'ยอดขาย', format: 'currency', value: sum('total_sales') },
        { label: 'ต้นทุนขาย', format: 'currency', value: sum('total_cogs') },
        { label: 'กำไรขั้นต้น', format: 'currency', value: sum('gross_profit') },
        { label: 'COGS %', format: 'pct', value: sum('cogs_percentage') },
      ],
    },
  },
  {
    template_key: 'cogs_trend',
    name: 'ยอดขาย ต้นทุน กำไร ตามเวลา',
    description: 'สามเส้นตามงวด เห็นว่ากำไรที่หายไปมาจากยอดขายตกหรือต้นทุนขึ้น',
    category: 'Cost Control',
    report_source: 'cogs-trend',
    chart_type: 'line',
    config: {
      size: 'full',
      date_fields: ['period'],
      bucket: 'day', // each row is already one period; don't re-bucket it
      format: 'currency',
      series: [
        { label: 'ยอดขาย', value: sum('sales'), color: '#A9812F' },
        { label: 'ต้นทุนขาย', value: sum('cogs'), color: '#2F6FB0' },
        { label: 'กำไรขั้นต้น', value: sum('gross_profit'), color: '#BE4229' },
      ],
    },
  },
  {
    template_key: 'cogs_low_margin',
    name: 'เมนูมาร์จิ้นต่ำสุด',
    description: 'เมนูที่ gross margin ต่ำที่สุด เทียบเส้นเป้าของร้าน',
    category: 'Cost Control',
    report_source: 'cogs-low-margin',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: ['menu_name'],
      value: sum('gross_margin_percentage'),
      sort: 'asc',
      top_n: 10,
      format: 'pct',
      threshold: 60,
      lower_is_better: false,
    },
  },

  // --- COGS: one grouped pull, eight widgets ---
  {
    template_key: 'cogs_yield_loss',
    name: 'ต้นทุนที่หายไปกับ yield loss',
    description: 'เมนูที่สูญเสียต้นทุนจากการตัดแต่งและของเหลือมากที่สุด เป็นบาท',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'menu',
      group_by_field: ['menu_name'],
      value: sum('total_yield_loss_cost'),
      sort: 'desc',
      top_n: 10,
      format: 'currency',
      color: '#BE4229',
    },
  },
  {
    template_key: 'cogs_menu_gp',
    name: 'กำไรขั้นต้นเป็นบาท เรียงอันดับ',
    description: 'เมนูเรียงตามกำไรเป็นบาท พร้อมเส้นสะสมบอกว่ากี่เมนูแรกสร้างกำไร 80%',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'pareto',
    config: {
      size: 'full',
      group_by: 'menu',
      group_by_field: ['menu_name'],
      value: sum('gross_profit'),
      sort: 'desc',
      top_n: 12,
      format: 'currency',
      bar_label: 'กำไรขั้นต้น',
    },
  },
  {
    template_key: 'cogs_menu_table',
    name: 'เมนูที่ควรปรับราคา',
    description: 'ทุกเมนูพร้อมจำนวนที่ขาย ราคาขายเฉลี่ย ต้นทุนต่อหน่วย และ COGS % — เรียงและ export ได้',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'table',
    config: { size: 'full', group_by: 'menu', top_n: 200 },
  },
  {
    template_key: 'cogs_branch_league',
    name: 'อันดับต้นทุนอาหาร (% ของยอดขาย) ตามสาขา',
    description: 'เมนูชุดเดียวกันแต่ COGS ต่างกัน แปลว่าปัญหาอยู่ที่การคุมของในครัวของสาขานั้น',
    category: 'Branch',
    report_source: 'cogs',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'branch',
      group_by_field: ['branch_name'],
      value: sum('cogs_percentage'),
      sort: 'desc',
      top_n: 20,
      format: 'pct',
      threshold: 34,
      // all outlets within a point of each other: say so instead of letting red bars suggest a problem
      flat_within: 1,
    },
  },

  // --- Purchasing ---
  {
    template_key: 'pa_supplier_spend',
    name: 'ยอดซื้อตามซัพพลายเออร์',
    description: 'FMH รวมยอดต่อซัพพลายเออร์ให้แล้ว คืนมาแถวเดียวต่อเจ้า ไม่ใช่แถวเดียวต่อบรรทัดสั่งซื้อ',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'supplier',
      group_by_field: ['supplier'],
      value: sum('total_spend'),
      sort: 'desc',
      top_n: 12,
      format: 'currency',
      color: '#2F6FB0',
      label_extra: { value: sum('order_count'), suffix: ' ใบ' },
    },
  },
  {
    template_key: 'price_variance_top',
    name: 'สินค้าที่ราคาต่างกันมากที่สุดระหว่างเจ้า',
    description: 'ตัวบนสุดคือจุดที่ประหยัดได้ทันทีโดยแค่ย้ายไปสั่งจากอีกเจ้า',
    category: 'Purchasing',
    report_source: 'price-variance-top',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: ['product'],
      value: sum('variance_pct'),
      sort: 'desc',
      top_n: 10,
      format: 'pct',
      color: '#BE4229',
    },
  },
  {
    template_key: 'price_avg_trend',
    name: 'ราคาเฉลี่ยที่จ่ายจริงตามเวลา',
    description: 'ใช้ตอบว่าต้นทุนขึ้นจริงไหม และอ้างอิงเวลาซัพพลายเออร์บอกว่าของขึ้นทั้งตลาด',
    category: 'Purchasing',
    report_source: 'price-avg-trend',
    chart_type: 'line',
    config: {
      size: 'half',
      date_fields: ['period'],
      bucket: 'day',
      format: 'currency',
      series: [{ label: 'ราคาเฉลี่ย', value: sum('avg_price'), color: '#2F6FB0' }],
    },
  },
  {
    template_key: 'credit_note_by_supplier',
    name: 'ใบลดหนี้ตามซัพพลายเออร์',
    description: 'เจ้าที่ต้องออกใบลดหนี้บ่อยคือเจ้าที่สร้างต้นทุนแฝงให้ทีม แม้ราคาต่อหน่วยจะดูถูก',
    category: 'Purchasing',
    report_source: 'credit-notes',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'supplier',
      group_by_field: ['supplier'],
      value: sum('total_amount'),
      sort: 'desc',
      top_n: 10,
      format: 'currency',
      color: '#BE4229',
      label_extra: { value: sum('credit_note_count'), suffix: ' ใบ' },
    },
  },

  // --- Menu usage ---
  {
    template_key: 'menu_ingredient_usage',
    name: 'วัตถุดิบที่ถูกใช้จริงตามยอดขาย',
    description: 'ถ่วงน้ำหนักด้วยยอดขายจริงแล้ว วัตถุดิบในสูตรแพงที่ไม่มีใครสั่งจะไม่ขึ้นมาหลอก',
    category: 'Menu Costing',
    report_source: 'menu-usage-top',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: ['ingredient'],
      value: sum('total_cost'),
      sort: 'desc',
      top_n: 12,
      format: 'currency',
      color: '#BE4229',
    },
  },

  // --- Stock & wastage ---
  {
    template_key: 'stock_flow',
    name: 'ของเข้าออกตามมูลค่า',
    description: 'ถ้าเส้นเข้าสูงกว่าเส้นออกต่อเนื่อง สต็อกกำลังพอกขึ้น ซึ่งเป็นเงินจมและความเสี่ยงของหมดอายุ',
    category: 'Stock',
    report_source: 'stock-flow',
    chart_type: 'line',
    config: {
      size: 'half',
      date_fields: ['period'],
      bucket: 'day',
      format: 'currency',
      series: [
        { label: 'เข้า', value: sum('value_in'), color: '#2F6FB0' },
        { label: 'ออก', value: sum('value_out'), color: '#A9812F' },
      ],
    },
  },
  {
    template_key: 'wastage_trend',
    name: 'ของเสียตามเวลา',
    description: 'ของเสียคือกำไรที่หายไปตรง ๆ และเป็นตัวเลขที่สื่อสารกับทีมหน้าร้านได้ง่ายที่สุด',
    category: 'Stock',
    report_source: 'wastage-trend',
    chart_type: 'line',
    config: {
      size: 'half',
      date_fields: ['period'],
      bucket: 'week',
      format: 'currency',
      series: [{ label: 'มูลค่าของเสีย', value: sum('total_wastage_value'), color: '#BE4229' }],
    },
  },
  {
    template_key: 'wastage_top_products',
    name: 'ของเสียมากที่สุด รายสินค้า',
    description: 'ชี้จุดที่แก้แล้วเห็นผลทันที',
    category: 'Stock',
    report_source: 'wastage-top-products',
    chart_type: 'bar',
    config: { size: 'third', group_by: ['product'], value: sum('total_wastage_value'), sort: 'desc', top_n: 10, format: 'currency', color: '#BE4229' },
  },
  {
    template_key: 'wastage_by_category',
    name: 'ของเสียตามหมวดสินค้า',
    description: 'ผักผลไม้เสียมากกว่าของแห้งตามธรรมชาติ ดูแยกหมวดจะรู้ว่าหมวดไหนเสียมากเกินปกติ',
    category: 'Stock',
    report_source: 'wastage-lines',
    chart_type: 'bar',
    // row_date_field: the itemized pull is kept whole for the variance widgets; this one follows the range picker
    config: { size: 'third', row_date_field: 'wastage_date', group_by: ['category'], value: sum('wastage_value'), sort: 'desc', top_n: 10, format: 'currency', color: '#BE4229' },
  },
  {
    template_key: 'wastage_top_branches',
    name: 'ของเสียมากที่สุด รายสาขา',
    description: 'ดูคู่กับปริมาณที่สาขารับไป เพราะตัวเลขดิบจะทำให้สาขาใหญ่ดูแย่เสมอ',
    category: 'Branch',
    report_source: 'wastage-top-branches',
    chart_type: 'bar',
    config: { size: 'third', group_by: ['branch'], value: sum('total_wastage_value'), sort: 'desc', top_n: 10, format: 'currency', color: '#BE4229' },
  },
  {
    // Raw waste ranks big outlets first; this is waste against what each outlet bought.
    template_key: 'wastage_pct_by_branch',
    name: 'ของเสียเทียบยอดซื้อ รายสาขา',
    // admin note: reads itemized wastage, so it costs more FMH row quota than the total cards
    description: 'ของเสียเป็น % ของยอดซื้อของสาขานั้น สาขาใหญ่จึงไม่ดูแย่เพียงเพราะซื้อมาก',
    category: 'Branch',
    report_source: 'wastage-lines',
    chart_type: 'table',
    config: {
      size: 'half',
      // Both sides itemized and dated, filtered on the same range here, so a
      // 30-day purchase total is never divided into 80 days of waste. Itemized
      // wastage, not the "top outlets" card, which may stop at the top few and
      // would then call an outlet that did record waste "not recorded".
      sources: [
        { as: 'p', source: 'purchase-analysis' },
        { as: 'w', source: 'wastage-lines', date_field: 'wastage_date' },
      ],
      pivot: {
        key_field: 'branch_key',
        key: { p: { field: 'branch', short: true }, w: { field: 'branch', short: true } },
        columns: [
          { field: 'branch', from_any: ['p', 'w'], first: 'branch' },
          { field: 'purchased', from: 'p', metric: sum('total') },
          { field: 'wasted', from: 'w', metric: sum('wastage_value') },
        ],
      },
      derived: [
        // a central kitchen buys for the whole group: its % says nothing about its own waste
        { field: 'is_ck', expr: { op: 'match', from: 'branch', re: 'ครัวกลาง|central\\s*kitchen|commissary|\\bck\\b' } },
        // a branch with no wastage lines did not record any: say so, not 0%
        { field: 'waste_pct', expr: { op: 'if', gate: 'is_ck', then: { text: 'ไม่เทียบ (ครัวกลางซื้อแทนทั้งเครือ)' }, else: { op: 'if0', gate: 'w_rows', text: 'ไม่ได้บันทึก', a: { op: 'if0', gate: 'purchased', text: 'มีของเสีย ไม่มียอดซื้อ', a: { op: 'pct_of', a: 'wasted', b: 'purchased' } } } } },
        // order: waste of ฿500+ with no purchases (bought outside FMH, or stock from the kitchen),
        // then highest %, then small waste with no purchases, then outlets that recorded nothing,
        // then the central kitchen
        { field: 'waste_sort', expr: { op: 'if', gate: 'is_ck', then: { const: -2 }, else: { op: 'if0', gate: 'w_rows', then: { const: -1 }, a: { op: 'if0', gate: 'purchased', then: { op: 'if', gate: { op: 'gte', a: 'wasted', b: { const: 500 } }, then: { const: 1e9 }, else: { const: 0 } }, a: { op: 'pct_of', a: 'wasted', b: 'purchased' } } } } },
      ],
      empty_message: 'ยังไม่มีข้อมูลของเสียหรือยอดซื้อของสาขา',
      sort_by: { field: 'waste_sort', dir: 'desc' },
      columns: [
        { field: 'branch', label: 'สาขา' },
        { field: 'purchased', label: 'ยอดซื้อ', format: 'currency' },
        { field: 'wasted', label: 'ของเสีย', format: 'currency' },
        { field: 'waste_pct', label: 'ของเสีย % ของยอดซื้อ', format: 'pct' },
      ],
      top_n: 30,
      min_range_days: 28,
      // wastage is only synced 80 days back; purchases can reach further (archive)
      max_range_days: 80,
      foot: 'ใช้เทียบสาขากันเอง: % ของยอดสั่งซื้อ (PO) ไม่ใช่ของที่ใช้จริง ของที่สาขารับจากครัวกลางไม่อยู่ในยอดซื้อนี้ สาขาแบบนั้น % จะสูงเกินจริง\n"มีของเสีย ไม่มียอดซื้อ" = สาขาซื้อนอก FMH หรือรับของจากครัวกลางทั้งหมด · "ไม่ได้บันทึก" = ไม่มีรายการของเสียใน FMH ไม่ได้แปลว่าไม่มีของเสีย',
    },
  },
  {
    template_key: 'stock_count_variance',
    name: 'ผลการนับสต็อก',
    description: 'ส่วนต่างระหว่างยอดในระบบกับยอดที่นับได้จริง ถ้าตัวนี้แดงตลอด ตัวเลขต้นทุนทุกตัวก็ยังเชื่อไม่ได้',
    category: 'Stock',
    report_source: 'stock-count',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'product',
      group_by_field: ['product'],
      value: sum('variance_value'),
      sort: 'abs_desc',
      top_n: 12,
      format: 'currency',
      color_mode: 'signed',
      label_extra: { value: sum('times_counted'), suffix: ' ครั้ง' },
    },
  },
  {
    template_key: 'batch_remaining',
    name: 'ของค้างในล็อต',
    description: 'สัดส่วนที่ยังเหลือเทียบกับที่รับเข้ามา สูงผิดปกติแปลว่าไม่ได้ใช้ของตามลำดับเข้าก่อนออกก่อน',
    category: 'Stock',
    report_source: 'batch',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'product',
      group_by_field: ['product'],
      value: { op: 'ratio_pct', a: sum('total_remaining_qty'), b: sum('total_received_qty') },
      rank_by: sum('total_remaining_qty'),
      sort: 'desc',
      top_n: 10,
      format: 'pct',
      color: '#A9812F',
      label_extra: { value: sum('batch_count'), suffix: ' ล็อต' },
    },
  },

  // --- Central kitchen ---
  {
    template_key: 'avt_variance',
    name: 'ใช้จริงเทียบใช้ตามสูตร',
    description: 'มูลค่าส่วนต่างระหว่างวัตถุดิบที่ควรใช้ตามสูตรกับที่ใช้ไปจริง FMH คำนวณจากสต็อกจริงให้แล้ว',
    category: 'Cost Control',
    report_source: 'avt-stat',
    chart_type: 'kpi',
    config: {
      size: 'third',
      metrics: [{ label: 'ส่วนต่างการใช้วัตถุดิบ', format: 'currency', value: sum('variance_value') }],
    },
  },
  {
    template_key: 'production_yield',
    name: 'yield ของรอบผลิต',
    description: 'ผลผลิตจริงเทียบแผน ตั้งเป้าต่อสินค้า ไม่ใช่เป้าเดียวทั้งครัว',
    category: 'Cost Control',
    report_source: 'production',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'product',
      group_by_field: ['product'],
      value: sum('yield_pct'),
      sort: 'asc',
      top_n: 12,
      format: 'pct',
      threshold: 90,
      lower_is_better: false,
      label_extra: { value: sum('production_count'), suffix: ' รอบ' },
    },
  },
  {
    template_key: 'picking_fill_rate',
    name: 'จัดของได้ครบตามที่สาขาขอ',
    description: 'fill rate ที่สาขารู้สึกจริง วัดผลงานครัวกลางเอง ถ้าต่ำสาขาจะเริ่มสั่งเผื่อ',
    category: 'Branch',
    report_source: 'picking',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: 'branch',
      group_by_field: ['branch'],
      value: sum('picked_pct'),
      sort: 'asc',
      top_n: 20,
      format: 'pct',
      threshold: 95,
      lower_is_better: false,
    },
  },
  {
    template_key: 'picking_trend',
    name: 'งานจัดของตามเวลา',
    description: 'ช่องว่างระหว่างที่สาขาขอกับที่จัดได้คืองานที่ค้าง ซึ่งแปลเป็นของที่สาขาจะไม่ได้ตามกำหนด',
    category: 'Branch',
    report_source: 'picking-trend',
    chart_type: 'line',
    config: {
      size: 'half',
      date_fields: ['period'],
      bucket: 'day',
      format: 'number',
      series: [
        { label: 'สาขาขอ', value: sum('requested_qty'), color: '#A9812F' },
        { label: 'จัดได้', value: sum('picked_qty'), color: '#2F6FB0' },
      ],
    },
  },
  {
    template_key: 'branch_order_volume',
    name: 'ปริมาณที่แต่ละสาขาสั่ง',
    description: 'ครัวกลางใช้วางแผนกำลังผลิตและรอบรถส่ง',
    category: 'Sales',
    report_source: 'branch-order-top',
    chart_type: 'bar',
    config: { size: 'half', group_by: ['branch'], value: sum('total_quantity'), sort: 'desc', top_n: 15, format: 'number', color: '#2F6FB0' },
  },
// --- Needs the chart types added alongside these ---
  {
    template_key: 'menu_matrix',
    name: 'เมทริกซ์ menu engineering',
    description: 'แบ่งเมนูเป็นสี่กลุ่มตามความนิยมและกำไรต่อจาน เส้นตัดคำนวณจากเมนูที่แสดงอยู่จริง',
    category: 'Menu Costing',
    report_source: 'cogs',
    chart_type: 'scatter',
    config: {
      size: 'full',
      group_by: 'menu',
      group_by_field: ['menu_name'],
      x: sum('total_quantity'),
      x_share: true, // ส่วนแบ่งจำนวนจานของเมนูที่แสดงอยู่
      x_label: 'ส่วนแบ่งจำนวนจาน %',
      x_format: 'pct',
      y: { op: 'div', a: sum('gross_profit'), b: sum('total_quantity') },
      y_label: 'กำไรต่อจาน',
      y_format: 'currency',
      // กฎ 70% ของ Kasavana & Smith: (100 ÷ จำนวนเมนู) × 0.70
      qx: { op: 'share_rule', factor: 0.7 },
      qy: { op: 'mean' },
      quadrant_labels: ['ดาวเด่น', 'กำไรดีแต่ขายน้อย', 'ขายดีกำไรบาง', 'ควรทบทวน'],
    },
  },
  {
    template_key: 'menu_mix_qty',
    name: 'สัดส่วนจำนวนจานที่ขาย',
    description: 'พื้นที่กล่องแทนสัดส่วนจำนวนจาน บอกภาระงานครัวจริง ต่างจากสัดส่วนยอดขาย',
    category: 'Menu Costing',
    report_source: 'cogs',
    chart_type: 'treemap',
    config: { size: 'half', group_by: 'menu', group_by_field: ['menu_name'], value: sum('total_quantity'), top_n: 10, format: 'number' },
  },
  {
    template_key: 'menu_price_vs_cost',
    name: 'ราคาขายเทียบต้นทุนต่อหน่วย',
    description: 'ระยะห่างจากเส้นทแยงคือกำไรต่อจาน เมนูที่อยู่ใกล้เส้นคือเมนูที่เกือบไม่เหลืออะไร',
    category: 'Menu Costing',
    report_source: 'cogs',
    chart_type: 'scatter',
    config: {
      size: 'half',
      group_by: 'menu',
      group_by_field: ['menu_name'],
      x: sum('average_unit_cost'),
      x_label: 'ต้นทุนต่อหน่วย',
      x_format: 'currency',
      y: sum('average_selling_price'),
      y_label: 'ราคาขายเฉลี่ย',
      y_format: 'currency',
    },
  },
  {
    template_key: 'price_compare_suppliers',
    name: 'เทียบราคาข้ามซัพพลายเออร์',
    description: 'สินค้าเดียวกันแต่ละเจ้าขายเท่าไร ช่วงที่กว้างคือจุดที่ประหยัดได้มากที่สุด',
    category: 'Purchasing',
    report_source: 'price-comparison',
    chart_type: 'range',
    config: {
      size: 'half',
      group_by: 'product',
      group_by_field: ['product'],
      min: sum('min_price'),
      max: sum('max_price'),
      last: sum('avg_price'),
      top_n: 10,
      format: 'currency',
      marker_label: 'เฉลี่ย',
      foot: 'แถบคือช่วงราคาระหว่างซัพพลายเออร์ของสินค้านั้น จุดเข้มคือราคาเฉลี่ยที่จ่ายจริง',
    },
  },
  {
    template_key: 'po_status_mix',
    name: 'สถานะใบสั่งซื้อ',
    description: 'สัดส่วนใบสั่งซื้อตามสถานะ ถ้ากลุ่มที่ยังไม่ปิดโตขึ้นแปลว่ากระบวนการติดก่อนถึงบัญชี',
    category: 'Purchasing',
    report_source: 'po-status',
    chart_type: 'donut',
    config: { size: 'half', group_by: ['status'], value: sum('order_count'), top_n: 8, format: 'number' },
  },
  {
    template_key: 'stock_value_by_category',
    name: 'มูลค่าสต็อกตามหมวด',
    description: 'เงินที่จมอยู่ในสต็อก หมวดที่กินสัดส่วนใหญ่ผิดปกติมักแปลว่าสั่งเกินหรือของค้าง',
    category: 'Stock',
    report_source: 'stock-by-category',
    chart_type: 'donut',
    config: { size: 'half', group_by: ['category'], value: sum('total_stock_value'), top_n: 8, format: 'currency' },
  },
  {
    // FMH's "รายงานยอดผลิตภัณฑ์คงเหลือ", made easier: each viewer picks and orders the
    // columns they want and pins the products or whole categories they watch to the top.
    template_key: 'stock_balance_product',
    name: 'ยอดคงเหลือรายสินค้า (ปรับคอลัมน์และปักหมุดได้)',
    description: 'สต็อกคงเหลือตอนนี้ต่อสินค้าต่อสาขา เหมือนรายงานยอดผลิตภัณฑ์คงเหลือใน FMH แต่เลือกคอลัมน์ เรียงคอลัมน์ และปักหมุดสินค้าหรือทั้งหมวดที่ต้องติดตามไว้บนสุดได้ ตั้งค่าแยกของแต่ละคน',
    category: 'Stock',
    report_source: 'stock-balance-product',
    chart_type: 'table',
    config: {
      size: 'full',
      rows: 2,
      sort_by: { field: 'stock_value', dir: 'desc' },
      top_n: 1000,
      preview_rows: 12,
      columns: [
        { field: 'sku', label: 'รหัสสินค้า' },
        { field: 'product', label: 'ชื่อสินค้า' },
        { field: 'branch', label: 'สาขา' },
        { field: 'product_tags', label: 'แท็กสินค้า' },
        { field: 'category', label: 'หมวดหมู่' },
        { field: 'department', label: 'แผนก' },
        { field: 'base_uom', label: 'หน่วย' },
        { field: 'quantity_on_hand', label: 'คงเหลือในสต็อก', format: 'qty' },
        { field: 'unit_cost', label: 'ต้นทุนต่อหน่วย', format: 'currency2' },
        { field: 'stock_value', label: 'มูลค่าคงเหลือ', format: 'currency2' },
      ],
      // what the viewer can arrange; settings are per person (widget_user_prefs)
      customize: {
        pin_key: ['sku', 'product'],
        pin_label: 'product',
        qty_field: 'quantity_on_hand',
        branch_field: 'branch',
        category: 'category',
        search: ['product', 'sku'],
        default_hidden: ['product_tags', 'department'],
      },
      foot: 'ยอดคงเหลือ ณ รอบซิงก์ล่าสุดจาก FMH ไม่ขึ้นกับช่วงวันที่ที่เลือก · ปักหมุดและการจัดคอลัมน์เป็นของคุณคนเดียว คนอื่นที่ดูหน้านี้ไม่เห็นการเปลี่ยนแปลง',
    },
  },

  // ---------- Line checks (FMH purchase_analysis, itemized) ----------
  // Every template below reads the plain `purchase-analysis` pull the app has
  // synced since day one, so the whole group adds nothing to a company's
  // monthly row quota. That is deliberate: itemized is the expensive shape, so
  // the sixteen widgets share one pull instead of asking for sixteen.
  //
  // What itemized buys that a grouping cannot: a grouped row has already added
  // PO, GRN and invoice together, so a line where they disagree is invisible.
  // These widgets exist to find the disagreements.
  {
    template_key: 'ita_three_way_match',
    name: 'บรรทัดที่ PO / รับของ / ใบแจ้งหนี้ ไม่ตรงกัน',
    description: 'ตรวจสามทางรายบรรทัด — สั่งเท่าไร รับเท่าไร ถูกวางบิลเท่าไร เผื่อไว้ 1 บาทกันเศษปัดเศษ',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'full',
      derived: [
        { field: 'grn_minus_po', expr: { op: 'sub', a: { field: 'grn_total' }, b: { field: 'po_total' } } },
        { field: 'invoice_minus_grn', expr: { op: 'sub', a: { field: 'invoice_total' }, b: { field: 'grn_total' } } },
      ],
      // Only lines that have been through all three stages. A line still
      // waiting to be received has GRN 0, which "differs" from its PO without
      // anything being wrong — letting those in buries the real mismatches
      // under rows that are merely in progress, and those have their own two
      // widgets already.
      row_filter: {
        op: 'and',
        rules: [
          { op: 'present', field: 'grn_number' },
          { op: 'present', field: 'invoice_number' },
          {
            op: 'or',
            rules: [
              { op: 'differs', a: { field: 'grn_total' }, b: { field: 'po_total' }, tolerance: 1 },
              { op: 'differs', a: { field: 'invoice_total' }, b: { field: 'grn_total' }, tolerance: 1 },
            ],
          },
        ],
      },
      empty_message: 'ทุกบรรทัดที่ครบสามขั้นตอนแล้วตรงกันทั้ง PO รับของ และใบแจ้งหนี้',
      columns: [
        { field: 'po_number', label: 'PO' },
        { field: 'order_date', label: 'วันสั่ง' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'po_total', label: 'PO', format: 'currency' },
        { field: 'grn_total', label: 'รับของ', format: 'currency' },
        { field: 'invoice_total', label: 'ใบแจ้งหนี้', format: 'currency' },
        { field: 'grn_minus_po', label: 'รับ − สั่ง', format: 'currency' },
        { field: 'invoice_minus_grn', label: 'บิล − รับ', format: 'currency' },
      ],
      top_n: 200,
    },
  },
  {
    template_key: 'ita_overbilled',
    name: 'วางบิลเกินของที่รับจริง',
    description: 'รวมส่วนที่ใบแจ้งหนี้สูงกว่ามูลค่าของที่รับ แยกตามซัพพลายเออร์ — เงินที่ควรทวงคืน',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      derived: [{ field: 'overbilled', expr: { op: 'sub', a: { field: 'invoice_total' }, b: { field: 'grn_total' } } }],
      row_filter: { op: 'gt', a: { field: 'invoice_total' }, b: { field: 'grn_total' } },
      empty_message: 'ไม่มีบรรทัดไหนถูกวางบิลเกินของที่รับ',
      group_by_field: ['supplier'],
      value: { op: 'sum', field: 'overbilled' },
      top_n: 10,
      format: 'currency',
      foot: 'นับเฉพาะบรรทัดที่ใบแจ้งหนี้สูงกว่ามูลค่ารับของ',
    },
  },
  {
    template_key: 'ita_short_delivery',
    name: 'ส่งของขาด แยกตามซัพพลายเออร์',
    description: 'รวมจำนวนที่สั่งแล้วได้ไม่ครบ ตัวที่ขาดบ่อยคือตัวที่ทำให้ครัวต้องแก้เมนูหน้างาน',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      derived: [{ field: 'short_qty', expr: { op: 'sub', a: { field: 'po_qty' }, b: { field: 'grn_quantity' } } }],
      row_filter: {
        op: 'and',
        rules: [
          { op: 'present', field: 'grn_number' },
          { op: 'gt', a: { field: 'po_qty' }, b: { field: 'grn_quantity' } },
        ],
      },
      empty_message: 'ไม่มีบรรทัดที่ส่งขาด',
      group_by_field: ['supplier'],
      value: { op: 'sum', field: 'short_qty' },
      top_n: 10,
      format: 'number',
      foot: 'นับเฉพาะบรรทัดที่รับของแล้วและได้น้อยกว่าที่สั่ง',
    },
  },
  {
    template_key: 'ita_not_received',
    name: 'สั่งแล้วยังไม่ได้รับของ',
    description: 'บรรทัดที่มี PO แต่ยังไม่มีใบรับของ เรียงตามวันที่นัดส่ง',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'full',
      row_filter: { op: 'blank', field: 'grn_number' },
      empty_message: 'รับของครบทุกบรรทัดแล้ว',
      columns: [
        { field: 'requested_delivery_date', label: 'นัดส่ง' },
        { field: 'po_number', label: 'PO' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
        { field: 'branch', label: 'สาขา' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'po_qty', label: 'จำนวน', format: 'number' },
        { field: 'po_total', label: 'มูลค่า', format: 'currency' },
        { field: 'order_status', label: 'สถานะ' },
      ],
      top_n: 200,
    },
  },
  {
    template_key: 'ita_grn_not_invoiced',
    name: 'รับของแล้วแต่ยังไม่มีใบแจ้งหนี้',
    description: 'มูลค่าของที่รับเข้ามาแล้วแต่ซัพพลายเออร์ยังไม่วางบิล — ภาระที่ยังไม่เข้าบัญชี',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      row_filter: {
        op: 'and',
        rules: [
          { op: 'present', field: 'grn_number' },
          { op: 'blank', field: 'invoice_number' },
        ],
      },
      empty_message: 'ของที่รับแล้วถูกวางบิลครบทุกบรรทัด',
      group_by_field: ['supplier'],
      value: { op: 'sum', field: 'grn_total' },
      top_n: 10,
      format: 'currency',
      foot: 'ยอดนี้คือค่าใช้จ่ายที่เกิดแล้วแต่ยังไม่มีเอกสารตั้งหนี้',
    },
  },
  {
    template_key: 'ita_lead_time',
    name: 'ระยะเวลาส่งของเฉลี่ย แยกตามซัพพลายเออร์',
    description: 'นับจากวันสั่งถึงวันรับของจริง ใช้ตั้งรอบสั่งซื้อและจุดสั่งซ้ำ',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      derived: [{ field: 'lead_days', expr: { op: 'days', from: 'order_date', to: 'grn_date' } }],
      row_filter: { op: 'present', field: 'lead_days' },
      empty_message: 'ยังไม่มีบรรทัดที่มีทั้งวันสั่งและวันรับของ',
      group_by_field: ['supplier'],
      value: { op: 'avg', field: 'lead_days' },
      sort: 'desc',
      top_n: 10,
      format: 'decimal1',
      foot: 'หน่วยเป็นวัน นับเฉพาะบรรทัดที่รับของแล้ว',
    },
  },
  {
    template_key: 'ita_late_delivery',
    name: 'ส่งช้ากว่าที่นัด แยกตามซัพพลายเออร์',
    description: 'เฉลี่ยจำนวนวันที่รับของช้ากว่าวันนัด ค่าติดลบคือมาก่อนกำหนด',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      derived: [{ field: 'days_late', expr: { op: 'days', from: 'requested_delivery_date', to: 'grn_date' } }],
      row_filter: { op: 'present', field: 'days_late' },
      empty_message: 'ยังไม่มีบรรทัดที่มีทั้งวันนัดส่งและวันรับของ',
      group_by_field: ['supplier'],
      value: { op: 'avg', field: 'days_late' },
      sort: 'desc',
      top_n: 10,
      format: 'decimal1',
      color_mode: 'signed',
      foot: 'บวกคือช้ากว่านัด ลบคือมาก่อนนัด',
    },
  },
  {
    template_key: 'ita_price_dispersion',
    name: 'ราคาต่อหน่วยที่จ่ายจริง กว้างแค่ไหน',
    description: 'สินค้าตัวเดียวกันแต่ละบรรทัดจ่ายไม่เท่ากัน แถบยิ่งกว้างยิ่งควรไปคุยเรื่องราคา',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'range',
    config: {
      size: 'half',
      group_by_field: ['product_name', 'product_code'],
      min: { op: 'min', field: 'price' },
      max: { op: 'max', field: 'price' },
      last: { op: 'avg', field: 'price' },
      top_n: 12,
      format: 'currency',
      marker_label: 'เฉลี่ย',
      foot: 'แถบคือช่วงราคาต่อหน่วยที่เคยจ่ายของสินค้านั้น จุดเข้มคือราคาเฉลี่ย',
    },
  },
  {
    template_key: 'ita_price_gap_saving',
    name: 'ส่วนต่างราคาต่อหน่วย สูงสุด–ต่ำสุด',
    description: 'ถ้าซื้อได้ที่ราคาต่ำสุดทุกครั้ง จะประหยัดต่อหน่วยเท่าไร เรียงจากช่องว่างกว้างที่สุด',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by_field: ['product_name', 'product_code'],
      value: { op: 'diff', a: { op: 'max', field: 'price' }, b: { op: 'min', field: 'price' } },
      top_n: 12,
      format: 'currency',
      foot: 'ช่องว่างต่อหน่วย ไม่ใช่ยอดประหยัดรวม — ต้องคูณจำนวนที่ซื้อเองก่อนเอาไปคุย',
    },
  },
  {
    template_key: 'ita_uom_mix',
    name: 'สินค้าที่หน่วยนับไม่ตรงกัน',
    description: 'สินค้าตัวเดียวแต่ถูกบันทึกหลายหน่วย ทำให้การรวมจำนวนผิดโดยไม่มีใครเห็น',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by_field: ['product_name', 'product_code'],
      value: { op: 'count_distinct', field: 'uom' },
      sort: 'desc',
      top_n: 10,
      format: 'number',
      foot: 'ค่า 1 คือปกติ ตั้งแต่ 2 ขึ้นไปแปลว่าหน่วยนับปนกัน ควรแก้ที่ต้นทาง',
    },
  },
  {
    template_key: 'ita_missing_code',
    name: 'บรรทัดที่ไม่มีรหัสสินค้า',
    description: 'บรรทัดที่ไม่มีรหัส จะเชื่อมกับสูตรและยอดขายไม่ได้ ต้นทุนของมันจึงหายไปจากรายงานอื่น',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'half',
      row_filter: { op: 'blank', field: 'product_code' },
      empty_message: 'ทุกบรรทัดมีรหัสสินค้าครบ',
      columns: [
        { field: 'order_date', label: 'วันสั่ง' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'category_name', label: 'หมวด' },
        { field: 'total', label: 'มูลค่า', format: 'currency' },
      ],
      top_n: 200,
    },
  },
  {
    template_key: 'ita_code_convention',
    name: 'รหัสสินค้าที่ไม่เข้ารูปแบบ',
    description: 'รหัสที่ไม่ใช่รูปแบบ ABC-123 เช่น CH01 หรือ 116 — ตอนนี้ยัง join ได้เพราะมาจากทะเบียนเดียวกัน แต่จะพังเงียบเมื่อมีการคีย์มือหรือ import',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'half',
      row_filter: {
        op: 'and',
        rules: [
          { op: 'present', field: 'product_code' },
          { op: 'not', rule: { op: 'matches', field: 'product_code', pattern: '^[A-Za-z]{2,4}-[0-9]{2,4}$' } },
        ],
      },
      empty_message: 'รหัสสินค้าทุกตัวเข้ารูปแบบเดียวกัน',
      columns: [
        { field: 'product_code', label: 'รหัส' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'category_name', label: 'หมวด' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
      ],
      top_n: 200,
    },
  },
  {
    template_key: 'ita_order_frequency',
    name: 'สินค้าที่สั่งบ่อยที่สุด',
    description: 'นับจำนวนใบสั่งซื้อที่มีสินค้านั้น ของที่สั่งถี่ครั้งละน้อยคือจุดที่รวมรอบสั่งแล้วลดงานเอกสารได้',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by_field: ['product_name', 'product_code'],
      value: { op: 'count_distinct', field: 'po_number' },
      label_extra: { value: { op: 'avg', field: 'total' }, suffix: ' บาท/ครั้ง' },
      top_n: 12,
      format: 'number',
      foot: 'ในวงเล็บคือมูลค่าเฉลี่ยต่อบรรทัด',
    },
  },
  {
    template_key: 'ita_top_lines',
    name: 'บรรทัดที่มูลค่าสูงสุด',
    description: 'รายการซื้อรายบรรทัดเรียงตามมูลค่า ใช้สุ่มตรวจเอกสารจริง',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: [
        { field: 'total', label: 'มูลค่า', format: 'currency' },
        { field: 'order_date', label: 'วันสั่ง' },
        { field: 'po_number', label: 'PO' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
        { field: 'branch', label: 'สาขา' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'qty', label: 'จำนวน', format: 'number' },
        { field: 'uom', label: 'หน่วย' },
        { field: 'price', label: 'ราคา/หน่วย', format: 'currency' },
      ],
      top_n: 50,
    },
  },
  {
    template_key: 'ita_split_orders',
    name: 'ใบสั่งที่ถูกแตกส่ง',
    description: 'บรรทัดที่มีสถานะแตกใบสั่ง ส่งหลายรอบหมายถึงงานรับของและงานเอกสารเพิ่มขึ้นทุกรอบ',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      row_filter: { op: 'present', field: 'split_order_status' },
      empty_message: 'ไม่มีใบสั่งที่ถูกแตกส่ง',
      group_by_field: ['supplier'],
      value: { op: 'count_distinct', field: 'po_number' },
      top_n: 10,
      format: 'number',
      foot: 'นับเป็นจำนวนใบสั่ง ไม่ใช่จำนวนบรรทัด',
    },
  },
  {
    template_key: 'ita_do_vs_grn',
    name: 'ของที่ส่งมากับของที่รับไม่ตรงกัน',
    description: 'เทียบจำนวนบนใบส่งของกับจำนวนที่รับเข้าจริง ส่วนต่างตรงนี้คือของเสียหายระหว่างทางหรือการนับผิดตอนรับ',
    category: 'Line Checks',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'full',
      derived: [{ field: 'qty_gap', expr: { op: 'sub', a: { field: 'grn_quantity' }, b: { field: 'do_quantity' } } }],
      row_filter: {
        op: 'and',
        rules: [
          { op: 'present', field: 'do_number' },
          { op: 'present', field: 'grn_number' },
          { op: 'differs', a: { field: 'grn_quantity' }, b: { field: 'do_quantity' }, tolerance: 0.001 },
        ],
      },
      empty_message: 'จำนวนบนใบส่งของตรงกับที่รับเข้าทุกบรรทัด',
      columns: [
        { field: 'do_date', label: 'วันส่ง' },
        { field: 'do_number', label: 'ใบส่งของ' },
        { field: 'grn_number', label: 'ใบรับของ' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'do_quantity', label: 'ส่งมา', format: 'number' },
        { field: 'grn_quantity', label: 'รับเข้า', format: 'number' },
        { field: 'qty_gap', label: 'ส่วนต่าง', format: 'number' },
      ],
      top_n: 200,
    },
  },

  // ---------- Daily operations (ideas from competitor dashboards) ----------
  {
    // MarketMan's home page answers "what needs me today" across ordering,
    // receiving and accounting in one card. Same questions, from FMH: purchase
    // lines for the order side, the credit-note stat card for open credits.
    template_key: 'ops_snapshot',
    name: 'งานจัดซื้อวันนี้: สั่ง รับ วางบิล',
    description: 'ภาพเดียวของงานที่ค้าง PO ที่ยังไม่รับของ ของที่รับแล้วรอใบแจ้งหนี้ บิลที่ยอดไม่ตรงกับของที่รับ และใบลดหนี้ที่ยังไม่ได้ใช้',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'kpi',
    config: {
      size: 'full',
      sources: [
        { as: 'p', source: 'purchase-analysis' },
        { as: 'c', source: 'credit-unutilized-stat' },
      ],
      pivot: {
        key_field: 'all',
        key: { p: { const: 'all' }, c: { const: 'all' } },
        columns: [
          { field: 'open_value', from: 'p', metric: { op: 'sum_where', field: 'po_total', where: { op: 'blank', field: 'grn_number' } } },
          { field: 'open_po', from: 'p', metric: { op: 'count_distinct_where', field: 'po_number', where: { op: 'blank', field: 'grn_number' } } },
          { field: 'po_today', from: 'p', metric: { op: 'count_distinct_where', field: 'po_number', where: { op: 'within_days', field: 'order_date', days: 1 } } },
          {
            field: 'received_7d',
            from: 'p',
            metric: { op: 'sum_where', field: 'grn_total', where: { op: 'and', rules: [{ op: 'present', field: 'grn_number' }, { op: 'within_days', field: 'grn_date', days: 7 }] } },
          },
          {
            field: 'awaiting_inv',
            from: 'p',
            metric: { op: 'sum_where', field: 'grn_total', where: { op: 'and', rules: [{ op: 'present', field: 'grn_number' }, { op: 'blank', field: 'invoice_number' }] } },
          },
          {
            field: 'unmatched',
            from: 'p',
            metric: {
              op: 'count_where',
              where: { op: 'and', rules: [{ op: 'present', field: 'invoice_number' }, { op: 'differs', a: 'invoice_total', b: 'grn_total', tolerance: 1 }] },
            },
          },
          { field: 'unused_credit', from: 'c', metric: sum('unutilized_amount') },
        ],
      },
      metrics: [
        { label: 'PO ที่ยังไม่รับของ', format: 'currency', value: sum('open_value') },
        { label: 'จำนวน PO ค้างรับ', format: 'number', value: sum('open_po') },
        { label: 'PO ออกวันนี้', format: 'number', value: sum('po_today') },
        { label: 'รับของ 7 วันล่าสุด', format: 'currency', value: sum('received_7d') },
        { label: 'รับแล้ว รอใบแจ้งหนี้', format: 'currency', value: sum('awaiting_inv') },
        { label: 'บิลยอดไม่ตรงของที่รับ (บรรทัด)', format: 'number', value: sum('unmatched') },
        { label: 'ใบลดหนี้ที่ยังไม่ได้ใช้', format: 'currency', value: sum('unused_credit') },
      ],
      foot: 'นับจาก PO ที่สั่งในช่วงวันที่ที่เลือก · ใบลดหนี้คือยอดคงเหลือทั้งช่วงที่ซิงก์',
    },
  },
  {
    // Supy's "Purchases by category trend": a line per category, so a spike
    // in one category shows against the others.
    template_key: 'pa_category_trend',
    name: 'ยอดซื้อแยกหมวด ตามเวลา',
    description: 'เส้นละหนึ่งหมวด รายสัปดาห์ หมวดไหนกระโดดขึ้นผิดปกติจะเห็นทันทีเมื่อเทียบกับหมวดอื่น',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'line',
    config: {
      size: 'full',
      date_fields: ['order_date'],
      bucket: 'week',
      series_by: 'category_name',
      value: sum('total'),
      top_n: 6,
      format: 'currency',
    },
  },
  {
    // "Purchasing per branch" with period tabs and the average per branch.
    template_key: 'branch_purchase_tabs',
    name: 'ยอดซื้อต่อสาขา',
    description: 'ค่าเฉลี่ยต่อสาขาของวันนี้ 7 วัน 30 วัน และทั้งช่วง พร้อมอันดับสาขาที่ซื้อมากที่สุด',
    category: 'Branch',
    report_source: 'purchase-analysis',
    chart_type: 'tabs_bar',
    config: {
      size: 'half',
      date_fields: ['order_date'],
      group_by_field: ['branch'],
      value: sum('total'),
      caption: 'เฉลี่ยต่อสาขา',
      tabs: [
        { label: 'วันนี้', days: 1 },
        { label: '7 วัน', days: 7 },
        { label: '30 วัน', days: 30 },
        { label: 'ทั้งช่วง' },
      ],
      default_tab: 2,
      top_n: 10,
      format: 'currency',
      color: '#2F8F4E',
    },
  },

  // ---------- Supplier Quality ----------
  // "Delivered short" here means a CLOSED line — invoiced — whose invoiced
  // quantity is below the PO by more than the tolerance. An invoiced line is
  // final: what was billed is what the supplier stands behind, so an open line
  // that simply has not arrived yet never counts against anyone.
  //
  // Ranking uses the Wilson lower bound of the short-line rate, not the raw
  // rate, so a supplier with 1 short line out of 2 cannot outrank one with 30
  // out of 200. Quantities are compared within a line, so mixed units (kg on
  // one line, pieces on another) never get added together.
  ...supplierQualityTemplates(),

  // ---------- Price Change ----------
  // Built on the purchase-analysis pull the app already syncs, so none of it
  // costs FMH quota. A product is keyed by code AND unit: the same code bought
  // by the kg and by the case is two prices, never one.
  ...priceChangeTemplates(),

  // ---------- Actual vs Theoretical ----------
  // FMH computes the variance; KSS adds what it is made of. Joining recorded
  // wastage splits the gap into the part someone wrote down and the part
  // nobody can account for — over-portioning, loss, miscounts.
  ...avtTemplates(),

  // ---------- Cross-report (the dashboard does the join itself) ----------
  // FMH has no report that spans procurement and sales, so these compute the
  // answer here: bucket each report by a shared key, total what matters, line
  // the buckets up. KSS is the only party holding both halves.
  //
  // The headline is that there are TWO gross margins and they are not the same
  // number. FMH's COGS report values what was sold at RECIPE cost — what the
  // dishes should have cost. Purchase analysis holds what was actually paid to
  // suppliers. The gap between the two margins is waste, over-buying, stock
  // movement and price drift, and it is invisible inside either report alone.
  {
    template_key: 'ck_margin_kpi',
    name: 'กำไรครัวกลาง: จ่ายจริงเทียบตามสูตร',
    description: 'ยอดขาย CK เทียบยอดซื้อจริง และเทียบต้นทุนตามสูตร ส่วนต่างสองค่านี้คือของที่หายไประหว่างทาง',
    category: 'Cross-report',
    report_source: 'cogs-trend',
    chart_type: 'kpi',
    config: {
      size: 'full',
      sources: [
        { as: 'sales', source: 'cogs-trend' },
        // only the kitchen's own purchases: an outlet buying direct is not kitchen cost
        { as: 'purchase', source: 'purchase-analysis', where: { op: 'matches', field: 'branch', pattern: 'ครัวกลาง|central\\s*kitchen|commissary|\\bck\\b', flags: 'i' }, where_fallback: true },
      ],
      pivot: {
        key_field: 'period',
        key: { sales: { field: 'period', bucket: 'month' }, purchase: { field: 'order_date', bucket: 'month' } },
        columns: [
          { field: 'sales_value', from: 'sales', metric: sum('sales') },
          { field: 'recipe_cost', from: 'sales', metric: sum('cogs') },
          { field: 'purchase_value', from: 'purchase', metric: sum('total') },
        ],
      },
      where_fallback_note: 'ไม่พบสาขาที่ชื่อเป็นครัวกลาง จึงใช้ยอดซื้อทั้งเครือ ซึ่งรวมของที่สาขาซื้อเองด้วย',
      foot: 'ยอดซื้อไม่เท่ากับของที่ใช้ ของที่ซื้อแล้วยังอยู่ในสต็อกก็นับรวม เดือนเดียวจึงแกว่งได้ ดูแนวโน้มหลายเดือนจะชัดกว่า',
      metrics: [
        { label: 'ยอดขายครัวกลาง', format: 'currency', value: sum('sales_value') },
        { label: 'ยอดซื้อของครัวกลาง', format: 'currency', value: sum('purchase_value') },
        { label: 'ต้นทุนตามสูตร', format: 'currency', value: sum('recipe_cost') },
        { label: 'กำไรขั้นต้น (จากที่จ่ายจริง)', format: 'pct', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('sales_value'), b: sum('purchase_value') }, b: sum('sales_value') } },
        { label: 'กำไรขั้นต้น (ตามสูตร)', format: 'pct', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('sales_value'), b: sum('recipe_cost') }, b: sum('sales_value') } },
        // the gap in baht: what the two margins mean for the till
        { label: 'จ่ายซื้อเกินต้นทุนตามสูตร', format: 'currency', value: { op: 'diff', a: sum('purchase_value'), b: sum('recipe_cost') } },
      ],
    },
  },
  {
    template_key: 'ck_margin_table',
    name: 'CK gross margin รายเดือน',
    description: 'แยกรายเดือน ยอดขาย ยอดซื้อ ต้นทุนตามสูตร และช่องว่างระหว่าง GM สองแบบ',
    category: 'Cross-report',
    report_source: 'cogs-trend',
    chart_type: 'table',
    config: {
      size: 'full',
      sources: [
        { as: 'sales', source: 'cogs-trend' },
        { as: 'purchase', source: 'purchase-analysis' },
      ],
      pivot: {
        key_field: 'period',
        key: { sales: { field: 'period', bucket: 'month' }, purchase: { field: 'order_date', bucket: 'month' } },
        columns: [
          { field: 'sales_value', from: 'sales', metric: sum('sales') },
          { field: 'recipe_cost', from: 'sales', metric: sum('cogs') },
          { field: 'purchase_value', from: 'purchase', metric: sum('total') },
        ],
      },
      derived: [
        { field: 'gm_cash', expr: { op: 'sub', a: { field: 'sales_value' }, b: { field: 'purchase_value' } } },
        { field: 'gm_cash_pct', expr: { op: 'pct_of', a: { op: 'sub', a: { field: 'sales_value' }, b: { field: 'purchase_value' } }, b: { field: 'sales_value' } } },
        { field: 'gm_recipe_pct', expr: { op: 'pct_of', a: { op: 'sub', a: { field: 'sales_value' }, b: { field: 'recipe_cost' } }, b: { field: 'sales_value' } } },
        { field: 'gap_pct', expr: { op: 'sub', a: { op: 'pct_of', a: { op: 'sub', a: { field: 'sales_value' }, b: { field: 'recipe_cost' } }, b: { field: 'sales_value' } }, b: { op: 'pct_of', a: { op: 'sub', a: { field: 'sales_value' }, b: { field: 'purchase_value' } }, b: { field: 'sales_value' } } } },
      ],
      columns: [
        { field: 'period', label: 'เดือน' },
        { field: 'sales_value', label: 'ยอดขาย', format: 'currency' },
        { field: 'purchase_value', label: 'ยอดซื้อจริง', format: 'currency' },
        { field: 'recipe_cost', label: 'ต้นทุนตามสูตร', format: 'currency' },
        { field: 'gm_cash', label: 'GM จ่ายจริง', format: 'currency' },
        { field: 'gm_cash_pct', label: 'GM จ่ายจริง %', format: 'pct' },
        { field: 'gm_recipe_pct', label: 'GM ตามสูตร %', format: 'pct' },
        { field: 'gap_pct', label: 'ช่องว่าง', format: 'pct' },
        { field: 'purchase_rows', label: 'บรรทัดซื้อ', format: 'number' },
      ],
      top_n: 24,
      foot: 'เดือนเดียวอ่านแล้วแกว่ง เพราะของที่ซื้อเดือนนี้อาจขายเดือนหน้า ดูแนวโน้มสามเดือนขึ้นไปจะตรงกว่า',
    },
  },
  {
    template_key: 'ck_margin_trend',
    name: 'ช่องว่าง GM จริงกับ GM ตามสูตร',
    description: 'สองเส้นที่ควรวิ่งใกล้กัน ถ้าถ่างออกเรื่อย ๆ แปลว่าของหายระหว่างทางมากขึ้น',
    category: 'Cross-report',
    report_source: 'cogs-trend',
    chart_type: 'line',
    config: {
      size: 'full',
      sources: [
        { as: 'sales', source: 'cogs-trend' },
        { as: 'purchase', source: 'purchase-analysis' },
      ],
      pivot: {
        key_field: 'period',
        key: { sales: { field: 'period', bucket: 'month' }, purchase: { field: 'order_date', bucket: 'month' } },
        columns: [
          { field: 'sales_value', from: 'sales', metric: sum('sales') },
          { field: 'recipe_cost', from: 'sales', metric: sum('cogs') },
          { field: 'purchase_value', from: 'purchase', metric: sum('total') },
        ],
      },
      date_fields: ['period'],
      bucket: 'month',
      series: [
        { label: 'GM ตามสูตร %', color: '#2F6FB0', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('sales_value'), b: sum('recipe_cost') }, b: sum('sales_value') } },
        { label: 'GM จ่ายจริง %', color: '#BE4229', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('sales_value'), b: sum('purchase_value') }, b: sum('sales_value') } },
      ],
      format: 'pct',
      foot: 'เส้นจ่ายจริงจะแกว่งกว่าเสมอ เพราะรอบซื้อกับรอบขายไม่ตรงกัน ดูระยะห่างเฉลี่ย อย่าดูเดือนเดียว',
    },
  },
  {
    template_key: 'ck_sales_vs_purchase',
    name: 'ยอดขาย CK เทียบยอดซื้อ รายเดือน',
    description: 'แท่งคู่ต่อเดือน ยอดขายของครัวกลางวางข้างยอดที่จ่ายซื้อของจริง เห็นทันทีว่าเดือนไหนซื้อเกินสัดส่วนที่ขายได้',
    category: 'Cross-report',
    report_source: 'cogs-trend',
    chart_type: 'line',
    config: {
      size: 'full',
      sources: [
        { as: 'sales', source: 'cogs-trend' },
        { as: 'purchase', source: 'purchase-analysis' },
      ],
      pivot: {
        key_field: 'period',
        key: { sales: { field: 'period', bucket: 'month' }, purchase: { field: 'order_date', bucket: 'month' } },
        columns: [
          { field: 'sales_value', from: 'sales', metric: sum('sales') },
          { field: 'purchase_value', from: 'purchase', metric: sum('total') },
        ],
      },
      date_fields: ['period'],
      bucket: 'month',
      mark: 'bar',
      series: [
        { label: 'ยอดขาย CK', color: '#2F6FB0', value: sum('sales_value') },
        { label: 'ยอดซื้อจริง', color: '#BE4229', value: sum('purchase_value') },
      ],
      format: 'currency',
      foot: 'เดือนที่แท่งซื้อสูงเกือบเท่าแท่งขาย มักเป็นเดือนที่ตุนของ ดูเดือนถัดไปด้วยก่อนสรุปว่าซื้อเกิน',
    },
  },
  {
    template_key: 'ck_category_mix',
    name: 'ภาพรวมขายและซื้อของครัวกลาง',
    description: 'สี่ช่องในหน้าเดียว ยอดขายตามกลุ่มสินค้า ยอดขายรายสัปดาห์ ยอดซื้อตามกลุ่มสินค้า และยอด PO รายสัปดาห์ที่แยกส่วนรับของแล้วแต่ยังไม่มีใบแจ้งหนี้',
    category: 'Cross-report',
    report_source: 'purchase-analysis',
    chart_type: 'panels',
    config: (() => {
      // A line is awaiting invoice once goods are received (GRN) and no
      // invoice has been matched to it yet.
      const awaiting = {
        op: 'sum_where',
        field: 'grn_total',
        where: { op: 'and', rules: [{ op: 'present', field: 'grn_number' }, { op: 'blank', field: 'invoice_number' }] },
      };
      return {
        size: 'full',
        sources: [
          // Server-side grouping: one row per category instead of every menu line.
          { as: 'sales_cat', source: 'cogs', group_by: 'category' },
          { as: 'sales_time', source: 'cogs-trend' },
          { as: 'purchase', source: 'purchase-analysis' },
        ],
        // Read left to right as two rows: sales, then purchases — each a mix
        // and a timeline.
        panels: [
          {
            title: 'ยอดขาย CK ตามกลุ่มสินค้า',
            note: 'ทั้งช่วงที่ซิงก์ล่าสุด (80 วัน) รายงานแยกหมวดนี้ไม่มีวันที่ให้กรอง',
            from: 'sales_cat',
            chart: 'donut',
            group_by_field: ['category_name', 'category', 'name'],
            value: sum('total_sales'),
            format: 'currency',
            top_n: 7,
            headline: [{ label: 'ยอดขาย', value: sum('total_sales'), color: '#2F6FB0' }],
          },
          {
            title: 'ยอดขาย CK รายสัปดาห์',
            from: 'sales_time',
            chart: 'line',
            mark: 'bar',
            date_fields: ['period'],
            bucket: 'wom',
            format: 'currency',
            series: [{ label: 'ยอดขาย', color: '#2F6FB0', value: sum('sales') }],
            legend: false, // one series, already named in the headline
            headline: [
              { label: 'ยอดขาย', value: sum('sales'), color: '#2F6FB0' },
              { label: 'ต้นทุนตามสูตร', value: sum('cogs') },
            ],
          },
          {
            title: 'ยอดซื้อตามกลุ่มสินค้า',
            from: 'purchase',
            chart: 'donut',
            group_by_field: ['category_name'],
            value: sum('total'),
            format: 'currency',
            top_n: 7,
            headline: [{ label: 'ยอดซื้อ', value: sum('total'), color: '#A9812F' }],
          },
          {
            title: 'ยอด PO รายสัปดาห์ และส่วนที่ค้างรอใบแจ้งหนี้',
            note: 'ความสูงแท่ง = ยอด PO · สีแดง = รับของแล้ว (มี GRN) แต่ยังไม่มี INV',
            from: 'purchase',
            chart: 'line',
            mark: 'bar',
            stacked: true,
            date_fields: ['order_date'],
            bucket: 'wom',
            format: 'currency',
            series: [
              { label: 'รับของแล้ว รอ INV', color: '#BE4229', value: awaiting },
              { label: 'ส่วนอื่นของ PO', color: '#D6CFBC', value: { op: 'floor0', a: { op: 'diff', a: sum('po_total'), b: awaiting } } },
            ],
            headline: [
              { label: 'รอ INV', value: awaiting, color: '#BE4229' },
              { label: 'PO รวม', value: sum('po_total') },
            ],
          },
        ],
      };
    })(),
  },
  {
    template_key: 'bought_not_in_recipe',
    name: 'ของที่ซื้อแต่ไม่อยู่ในสูตรไหนเลย',
    description: 'วัตถุดิบที่จ่ายเงินซื้อจริง แต่ไม่ปรากฏในสูตรใด ต้นทุนของมันจึงไม่เคยถูกคิดเข้าเมนู',
    category: 'Cross-report',
    report_source: 'purchase-analysis',
    chart_type: 'table',
    config: {
      size: 'full',
      sources: [
        { as: 'purchase', source: 'purchase-analysis' },
        { as: 'recipe', source: 'menu-costing' },
      ],
      pivot: {
        key_field: 'product_code',
        key: { purchase: 'product_code', recipe: 'ingredient_code' },
        columns: [
          { field: 'product_name', from: 'purchase', first: 'product_name' },
          { field: 'category_name', from: 'purchase', first: 'category_name' },
          { field: 'supplier', from: 'purchase', first: 'supplier' },
          { field: 'spend', from: 'purchase', metric: sum('total') },
        ],
      },
      // Bought at least once, and in no recipe line at all.
      row_filter: {
        op: 'and',
        rules: [
          { op: 'gt', a: { field: 'purchase_rows' }, b: 0 },
          { op: 'lte', a: { field: 'recipe_rows' }, b: 0 },
        ],
      },
      empty_message: 'ของที่ซื้อทุกตัวอยู่ในสูตรแล้ว',
      columns: [
        { field: 'product_code', label: 'รหัส' },
        { field: 'product_name', label: 'สินค้า' },
        { field: 'category_name', label: 'หมวด' },
        { field: 'supplier', label: 'ซัพพลายเออร์' },
        { field: 'spend', label: 'ยอดซื้อ', format: 'currency' },
        { field: 'purchase_rows', label: 'ครั้งที่ซื้อ', format: 'number' },
      ],
      top_n: 200,
      foot: 'ของขายต่อ เช่น น้ำอัดลมกระป๋อง จะโผล่ที่นี่โดยไม่ผิด ที่ต้องดูคือวัตถุดิบจริงที่ตกสำรวจ',
    },
  },
  // ---------- ยอดขายครัวกลาง: FMH sales_analysis ----------
  // For a central kitchen that sells to branches, franchisees and outside
  // buyers: who bought how much on which day, and what sells. Built for the
  // first paying client (2026-10-07), whose question was exactly that, on one
  // screen. All eight read one itemized pull, so a page of them costs one
  // pull's rows. Dates are the delivery date. A page with any of them gets a
  // customer filter that narrows every widget at once (page_filter).
  {
    template_key: 'cks_overview',
    name: 'ภาพรวมยอดขายครัวกลาง',
    description: 'ยอดขาย จำนวนใบสั่ง ยอดเฉลี่ยต่อใบ ยอดเฉลี่ยต่อวัน และจำนวนสินค้าที่ขายได้ในช่วงที่เลือก',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'kpi',
    config: {
      size: 'full',
      page_filter: 'customer',
      metrics: [
        { label: 'ยอดขาย', format: 'currency', value: sum('total') },
        { label: 'ใบสั่งขาย (SO)', format: 'number', value: { op: 'count_distinct', field: 'so_number' } },
        { label: 'เฉลี่ยต่อใบสั่ง', format: 'currency', value: { op: 'div', a: sum('total'), b: { op: 'count_distinct', field: 'so_number' } } },
        { label: 'เฉลี่ยต่อวันที่ส่ง', format: 'currency', value: { op: 'div', a: sum('total'), b: { op: 'count_distinct', field: 'requested_delivery_date' } } },
        { label: 'สินค้าที่ขายได้', format: 'number', value: { op: 'count_distinct', field: 'product_code' } },
      ],
    },
  },
  {
    template_key: 'cks_by_customer_trend',
    name: 'ยอดขายแยกตามลูกค้า ในแต่ละวัน/สัปดาห์/เดือน',
    description: 'แท่งเดียวเห็นทั้งยอดรวมของช่วงและสัดส่วนของแต่ละลูกค้า สลับวัน สัปดาห์ เดือน ได้ที่ตัว widget',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'line',
    config: {
      size: 'full',
      rows: 2,
      page_filter: 'customer',
      derived: [{ field: 'customer_short', expr: { op: 'party_short', from: 'customer' } }],
      date_fields: ['requested_delivery_date'],
      bucket: 'day',
      bucket_toggle: true,
      mark: 'bar',
      stacked: true,
      series_by: 'customer_short',
      value: sum('total'),
      top_n: 7,
      format: 'currency',
    },
  },
  {
    template_key: 'cks_customer_day_heatmap',
    name: 'ใครสั่งวันไหน เท่าไร',
    description: 'ตารางลูกค้า × วัน ตัวเลขจริงทุกช่อง สีเข้มคือยอดสูง ช่อง "–" คือวันที่ไม่ได้สั่ง เห็นทันทีว่าใครเว้นวันหรือสั่งน้อยผิดปกติ',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      rows: 2,
      page_filter: 'customer',
      derived: [{ field: 'customer_short', expr: { op: 'party_short', from: 'customer' } }],
      row_field: 'customer_short',
      row_label: 'ลูกค้า',
      col_date: 'requested_delivery_date',
      bucket: 'day',
      bucket_toggle: true,
      value: sum('total'),
      top_rows: 40,
      format: 'currency',
    },
  },
  {
    template_key: 'cks_customer_ranking',
    name: 'ยอดขายตามลูกค้า',
    description: 'อันดับลูกค้า สัดส่วนของยอดขาย จำนวนใบสั่ง และยอดเฉลี่ยต่อใบ',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'table',
    config: {
      size: 'half',
      rows: 2,
      page_filter: 'customer',
      sources: [{ as: 's', source: 'sales-analysis' }],
      pivot: {
        key_field: 'customer',
        key: { s: 'customer' },
        columns: [
          { field: 'sales', from: 's', metric: sum('total') },
          { field: 'orders', from: 's', metric: { op: 'count_distinct', field: 'so_number' } },
          { field: 'days', from: 's', metric: { op: 'count_distinct', field: 'requested_delivery_date' } },
        ],
      },
      derived: [
        { field: 'customer_short', expr: { op: 'party_short', from: 'customer' } },
        { field: 'per_order', expr: { op: 'div', a: 'sales', b: 'orders' } },
      ],
      columns: [
        { field: 'customer_short', label: 'ลูกค้า' },
        { field: 'sales', label: 'ยอดขาย', format: 'currency' },
        { field: 'share', label: 'สัดส่วน', format: 'pct', share_of: 'sales' },
        { field: 'orders', label: 'ใบสั่ง', format: 'number' },
        { field: 'per_order', label: 'เฉลี่ย/ใบ', format: 'currency' },
        { field: 'days', label: 'วันที่สั่ง', format: 'number' },
      ],
      sort_by: { field: 'sales', dir: 'desc' },
      top_n: 100,
    },
  },
  {
    template_key: 'cks_top_products',
    name: 'สินค้าขายดี',
    description: '15 อันดับสินค้าที่ทำยอดขายสูงสุดในช่วงที่เลือก',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'bar',
    config: {
      size: 'half',
      rows: 2,
      page_filter: 'customer',
      derived: [{ field: 'product_label', expr: { op: 'clean_name', from: 'product_name' } }],
      group_by: ['product_label'],
      value: sum('total'),
      sort: 'desc',
      top_n: 15,
      format: 'currency',
      color: '#A9812F',
    },
  },
  {
    template_key: 'cks_product_customer_matrix',
    name: 'สินค้าขายดี × ลูกค้า',
    description: 'อะไรขายดีที่ลูกค้ารายไหน แต่ละแถวคือสินค้า 20 อันดับแรก สีเข้มคือลูกค้าที่รับสินค้านั้นมากที่สุด เทียบภายในแถวเดียวกัน',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      rows: 3,
      page_filter: 'customer',
      derived: [
        { field: 'customer_short', expr: { op: 'party_short', from: 'customer' } },
        { field: 'product_label', expr: { op: 'clean_name', from: 'product_name' } },
      ],
      row_field: 'product_label',
      row_label: 'สินค้า',
      col_field: 'customer_short',
      value: sum('total'),
      row_norm: true,
      top_rows: 20,
      format: 'currency',
    },
  },
  {
    template_key: 'cks_by_category',
    name: 'ยอดขายครัวกลางตามหมวดสินค้า',
    description: 'หมวดไหนทำยอดขายมากที่สุด',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'bar',
    config: { size: 'third', rows: 2, page_filter: 'customer', group_by: ['category_name'], value: sum('total'), sort: 'desc', top_n: 15, format: 'currency' },
  },
  {
    template_key: 'cks_weekday',
    name: 'ยอดขายเฉลี่ยตามวันในสัปดาห์',
    description: 'ยอดเฉลี่ยต่อวันส่งของ แยกจันทร์ถึงอาทิตย์ ใช้วางแผนผลิตและรถส่งของ',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'bar',
    config: {
      size: 'third',
      rows: 2,
      page_filter: 'customer',
      // A production / delivery plan: always the day the customer wants the goods, whatever the page's date picker says.
      lock_date_field: 'requested_delivery_date',
      foot: 'นับตามวันที่ลูกค้าขอรับของ (ไม่ตามตัวเลือก "นับยอดตามวันที่" ด้านบน) เพราะใช้วางแผนผลิตและรถส่งของ',
      derived: [{ field: 'weekday', expr: { op: 'weekday', from: 'requested_delivery_date' } }],
      group_by: ['weekday'],
      value: { op: 'div', a: sum('total'), b: { op: 'count_distinct', field: 'requested_delivery_date' } },
      sort: 'key',
      top_n: 7,
      format: 'currency',
    },
  },
  {
    template_key: 'cks_fulfilment',
    name: 'ส่งได้ตามที่สั่งไหม',
    description: 'ยอดที่ส่งจริงเทียบยอดสั่ง เฉพาะรายการที่ออกใบส่งของแล้ว ไม่นับค่าขนส่ง',
    category: 'Sales',
    report_source: 'sales-analysis',
    chart_type: 'kpi',
    config: {
      size: 'third',
      page_filter: 'customer',
      row_filter: { op: 'and', rules: [{ op: 'present', field: 'do_date' }, { op: 'not', rule: { op: 'in', field: 'category_name', values: ['ค่าขนส่ง'] } }] },
      empty_message: 'ยังไม่มีรายการที่ออกใบส่งของในช่วงนี้',
      metrics: [
        { label: 'ส่งได้ตามสั่ง', format: 'pct', value: { op: 'ratio_pct', a: sum('do_total'), b: sum('so_total') } },
        { label: 'ส่งจริง', format: 'currency', value: sum('do_total') },
        { label: 'ยอดสั่ง', format: 'currency', value: sum('so_total') },
      ],
    },
  },

  // ---------- POS COGS: uploaded POS sales × FMH recipe cost ----------
  // For restaurants whose POS has no API (Foodstory): the company uploads the
  // POS sales export, lib/posSales.js matches each menu name to an FMH recipe
  // and costs it. One computed source ('pos-sales'), no FMH quota beyond the
  // recipe pull. COGS % and margin are taken over MATCHED sales only, so a menu
  // with no recipe yet doesn't make the margin look better than it is; how much
  // of the sales that covers is its own number on the KPI card.
  {
    template_key: 'pos_cogs_kpi',
    name: 'COGS จากยอดขาย POS',
    description: 'ยอดขายจากไฟล์ POS ต้นทุนตามสูตร FMH กำไรขั้นต้น COGS % และสัดส่วนยอดขายที่จับคู่สูตรได้',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'kpi',
    config: {
      size: 'full',
      metrics: [
        { label: 'ยอดขาย POS', format: 'currency', value: sum('net_sales') },
        { label: 'ต้นทุนตามสูตร', format: 'currency', value: sum('cogs') },
        { label: 'กำไรขั้นต้น', format: 'currency', value: sum('gross_profit') },
        { label: 'COGS %', format: 'pct', value: { op: 'ratio_pct', a: sum('cogs'), b: sum('matched_sales') } },
        { label: 'จับคู่สูตรได้', format: 'pct', value: { op: 'ratio_pct', a: sum('matched_sales'), b: sum('food_sales') } },
      ],
    },
  },
  {
    template_key: 'pos_cogs_trend',
    name: 'ยอดขาย POS ต้นทุน กำไร รายวัน',
    description: 'สามเส้นรายวันจากไฟล์ POS เห็นวันที่ขายดีแต่กำไรไม่ขึ้นตาม',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'line',
    config: {
      size: 'full',
      date_fields: ['sale_date'],
      bucket: 'day',
      format: 'currency',
      series: [
        { label: 'ยอดขาย (จับคู่สูตรแล้ว)', value: sum('matched_sales'), color: '#A9812F' },
        { label: 'ต้นทุนตามสูตร', value: sum('cogs'), color: '#2F6FB0' },
        { label: 'กำไรขั้นต้น', value: sum('gross_profit'), color: '#BE4229' },
      ],
    },
  },
  {
    template_key: 'pos_menu_margin',
    name: 'กำไรรายเมนูจากยอดขาย POS',
    description: 'ทุกเมนูที่ขายใน POS พร้อมจำนวน ยอดขาย ต้นทุนต่อจานตามสูตร และ COGS % — เรียงและ export ได้',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'table',
    config: {
      size: 'full',
      sources: [{ as: 'pos', source: 'pos-sales' }],
      pivot: {
        key_field: 'menu_name',
        key: { pos: 'menu_name' },
        columns: [
          { field: 'fmh_menu_name', from: 'pos', first: 'fmh_menu_name' },
          { field: 'match_status', from: 'pos', first: 'match_status' },
          { field: 'qty', from: 'pos', metric: sum('qty') },
          { field: 'net_sales', from: 'pos', metric: sum('net_sales') },
          { field: 'unit_cost', from: 'pos', metric: { op: 'max', field: 'unit_cost' } },
          { field: 'cogs', from: 'pos', metric: sum('cogs') },
          { field: 'gross_profit', from: 'pos', metric: sum('gross_profit') },
          { field: 'matched_sales', from: 'pos', metric: sum('matched_sales') },
        ],
      },
      derived: [
        { field: 'avg_price', expr: { op: 'div', a: { field: 'net_sales' }, b: { field: 'qty' } } },
        { field: 'cogs_pct', expr: { op: 'pct_of', a: { field: 'cogs' }, b: { field: 'matched_sales' } } },
      ],
      columns: [
        { field: 'menu_name', label: 'เมนูใน POS' },
        { field: 'fmh_menu_name', label: 'สูตรใน FMH' },
        { field: 'qty', label: 'จำนวน', format: 'number' },
        { field: 'net_sales', label: 'ยอดขาย', format: 'currency' },
        { field: 'avg_price', label: 'ราคาเฉลี่ย', format: 'currency' },
        { field: 'unit_cost', label: 'ต้นทุน/จาน', format: 'currency' },
        { field: 'cogs', label: 'ต้นทุนรวม', format: 'currency' },
        { field: 'gross_profit', label: 'กำไรขั้นต้น', format: 'currency' },
        { field: 'cogs_pct', label: 'COGS %', format: 'pct' },
        { field: 'match_status', label: 'สถานะ' },
      ],
      sort_by: { field: 'net_sales', dir: 'desc' },
      top_n: 300,
      foot: 'ต้นทุนต่อจานคือราคาสูตรปัจจุบันใน FMH ใช้กับทุกวันในช่วงที่เลือก เมนูที่ยังไม่จับคู่สูตรมีต้นทุนเป็น 0 — จับคู่ได้ที่ จัดการ Dashboard → ยอดขาย POS',
    },
  },
  {
    template_key: 'pos_low_margin',
    name: 'เมนูมาร์จิ้นต่ำสุด (ยอดขาย POS)',
    description: 'เมนูที่ gross margin ต่ำสุดจากราคาขายจริงใน POS เทียบเส้นเป้า 60%',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'bar',
    config: {
      size: 'half',
      row_filter: { op: 'gt', a: { field: 'matched_sales' }, b: 0 },
      empty_message: 'ยังไม่มีเมนูที่จับคู่สูตรได้ในช่วงนี้',
      group_by: ['menu_name'],
      value: { op: 'ratio_pct', a: sum('gross_profit'), b: sum('matched_sales') },
      sort: 'asc',
      top_n: 10,
      format: 'pct',
      threshold: 60,
      lower_is_better: false,
    },
  },
  {
    template_key: 'pos_menu_gp',
    name: 'เมนูที่สร้างกำไรมากที่สุด (ยอดขาย POS)',
    description: 'กำไรขั้นต้นเป็นบาทต่อเมนู พร้อมเส้นสะสมบอกว่ากี่เมนูแรกสร้างกำไร 80%',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'pareto',
    config: {
      size: 'full',
      group_by: ['menu_name'],
      value: sum('gross_profit'),
      sort: 'desc',
      top_n: 12,
      format: 'currency',
      bar_label: 'กำไรขั้นต้น',
    },
  },
  {
    template_key: 'pos_branch_cogs',
    name: 'COGS % ตามสาขา (ยอดขาย POS)',
    description: 'สาขาที่ COGS % สูงกว่าเพื่อน แม้ใช้สูตรเดียวกัน มักขายเมนูกำไรต่อหรือให้ส่วนลดเยอะ',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'bar',
    config: {
      size: 'half',
      group_by: ['branch'],
      value: { op: 'ratio_pct', a: sum('cogs'), b: sum('matched_sales') },
      sort: 'desc',
      top_n: 20,
      format: 'pct',
      lower_is_better: true,
    },
  },
  {
    template_key: 'pos_category_mix',
    name: 'ยอดขายตามหมวดใน POS',
    description: 'สัดส่วนยอดขายตามหมวดสินค้าที่ตั้งไว้ใน POS',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'donut',
    config: { size: 'half', group_by: ['pos_category'], value: sum('net_sales'), top_n: 8, format: 'currency' },
  },
  {
    template_key: 'pos_unmatched',
    name: 'เมนูใน POS ที่ยังไม่มีสูตร',
    description: 'เมนูที่ขายได้แต่ยังจับคู่สูตรใน FMH ไม่ได้ เรียงตามยอดขาย — ยอดเหล่านี้ยังไม่ถูกคิดต้นทุน',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'bar',
    config: {
      size: 'half',
      row_filter: { op: 'gt', a: { field: 'is_unmatched' }, b: 0 },
      empty_message: 'ทุกเมนูที่ขายจับคู่สูตรได้แล้ว',
      group_by: ['menu_name'],
      value: sum('net_sales'),
      sort: 'desc',
      top_n: 15,
      format: 'currency',
      color: '#A9812F',
    },
  },
  {
    template_key: 'pos_gm_recipe_vs_purchase',
    name: 'GM ตามสูตรเทียบ GM จ่ายจริง (ยอดขาย POS)',
    description: 'ยอดขายจาก POS เทียบต้นทุนตามสูตร และเทียบยอดซื้อจริงใน FMH ช่องว่างคือของที่หายระหว่างทาง',
    category: 'Cross-report',
    report_source: 'pos-sales',
    chart_type: 'kpi',
    config: {
      size: 'full',
      sources: [
        { as: 'pos', source: 'pos-sales' },
        { as: 'purchase', source: 'purchase-analysis' },
      ],
      pivot: {
        key_field: 'period',
        key: { pos: { field: 'sale_date', bucket: 'month' }, purchase: { field: 'order_date', bucket: 'month' } },
        columns: [
          { field: 'sales_value', from: 'pos', metric: sum('net_sales') },
          { field: 'recipe_cost', from: 'pos', metric: sum('cogs') },
          { field: 'matched_sales', from: 'pos', metric: sum('matched_sales') },
          { field: 'purchase_value', from: 'purchase', metric: sum('total') },
        ],
      },
      // Only months that have POS sales: a month of purchases with no sales
      // uploaded would read as a 100% cost month.
      row_filter: { op: 'gt', a: { field: 'pos_rows' }, b: 0 },
      metrics: [
        { label: 'ยอดขาย POS', format: 'currency', value: sum('sales_value') },
        { label: 'ต้นทุนตามสูตร', format: 'currency', value: sum('recipe_cost') },
        { label: 'ยอดซื้อจริง', format: 'currency', value: sum('purchase_value') },
        { label: 'GM ตามสูตร', format: 'pct', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('matched_sales'), b: sum('recipe_cost') }, b: sum('matched_sales') } },
        { label: 'GM จ่ายจริง', format: 'pct', value: { op: 'ratio_pct', a: { op: 'diff', a: sum('sales_value'), b: sum('purchase_value') }, b: sum('sales_value') } },
      ],
      foot: 'ยอดซื้อจริงคือทุกใบสั่งซื้อใน FMH ช่วงเดียวกัน ถ้าไฟล์ POS มีไม่ครบทุกสาขาที่สั่งของ GM จ่ายจริงจะต่ำกว่าความจริง',
    },
  },

  // ---------- Marketing: budget vs actual (lib/marketing.js) ----------
// A marketing page plans ahead, so its range picker offers a month / quarter / year (and the months to come)
// instead of "last 7 days". The plan part that has already run is `budget_to_date` on days up to today.
  // From two standard files (monthly budget per channel, daily spend per
  // channel). 'month_budget' sits on the 1st of each month, so a range that
  // starts on the 1st (this month, last month) shows the whole month's budget;
  // 'budget_to_date' is that budget spread evenly over the days, a fair share for
  // any range. Both say so in the footer — nothing is guessed.
  {
    template_key: 'marketing_budget_kpi',
    name: 'งบการตลาด เทียบยอดใช้จริง',
    description: 'งบรายเดือน ใช้ไปแล้ว คงเหลือ และใช้ไปเร็วกว่าหรือช้ากว่าแผน จากไฟล์งบและยอดใช้จริงที่อัปโหลด',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'kpi',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาด — อัปโหลดไฟล์งบและยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      metrics: [
        // budget_to_date is each month's budget spread over its days, so a whole period (a month, a
        // quarter, the year) adds up to exactly what was budgeted
        { group: 'ทั้งช่วงที่เลือก', label: 'งบทั้งช่วง', format: 'currency', value: sum('budget_to_date') },
        { label: 'ใช้จริงแล้ว', format: 'currency', value: MK_ACTUAL },
        { label: 'คงเหลือ', format: 'currency', value: { op: 'diff', a: sum('budget_to_date'), b: MK_ACTUAL } },
        { label: 'ใช้ไปแล้ว % ของงบทั้งช่วง', format: 'pct', value: { op: 'ratio_pct', a: MK_ACTUAL, b: sum('budget_to_date') } },
        // a warning card: only appears when money went to a channel or month that has no budget
        { label: 'ใช้จ่ายที่ไม่มีงบ', format: 'currency', hide_if_zero: true, value: { op: 'diff', a: MK_ACTUAL, b: MK_ACTUAL_BUDGETED } },
        { group: 'เทียบแผน ณ ข้อมูลล่าสุด', label: 'ข้อมูลใช้จริงล่าสุดถึง', format: 'date', value: { op: 'latest_date', field: 'data_through' } },
        { label: 'งบตามแผนถึงวันนั้น', format: 'currency', value: PLAN_TO_DATE },
        { label: 'ใช้จริง เทียบแผน', format: 'pct', value: { op: 'when', gate: PLAN_TO_DATE, text: '–', a: { op: 'ratio_pct', a: MK_ACTUAL, b: PLAN_TO_DATE } } },
        // a straight-line guess: shown only once at least 15% of the plan has elapsed, and from budgeted channels only
        { label: 'ประมาณการสิ้นช่วง (เส้นตรง)', format: 'currency', value: { op: 'when', gate: { op: 'ratio_pct', a: PLAN_TO_DATE, b: sum('budget_to_date') }, min: 15, text: '–', a: { op: 'div', a: MK_ACTUAL_BUDGETED, b: { op: 'div', a: PLAN_TO_DATE, b: sum('budget_to_date') } } } },
        // what is left to spend each day to land on budget: the number an owner can act on
        { label: 'ใช้ได้ต่อวัน (ที่เหลือ)', format: 'currency', value: { op: 'when', gate: { op: 'count_distinct_where', field: 'spend_date', where: { op: 'not', rule: MK_CUT } }, text: '–', a: { op: 'div', a: { op: 'floor0', a: { op: 'diff', a: sum('budget_to_date'), b: MK_ACTUAL } }, b: { op: 'count_distinct_where', field: 'spend_date', where: { op: 'not', rule: MK_CUT } } } } },
      ],
      foot: 'แผน = แบ่งงบเดือนเท่ากันทุกวัน • ประมาณการ = ใช้จริงถึงตอนนี้ ÷ สัดส่วนแผนที่ผ่านไป (นับเฉพาะช่องที่ตั้งงบ) ค่าใช้จ่ายจริงไม่สม่ำเสมอ เช่น วันเงินเดือนออกหรือโปร 11.11 ใช้เป็นแนวทาง ไม่ใช่ตัวตัดสินหยุดแคมเปญ • "–" = ข้อมูลยังน้อยเกินไป • ยอดใช้จริงเป็นยอดก่อน VAT',
    },
  },
  {
    template_key: 'marketing_by_channel',
    name: 'งบการตลาดแยกช่องทาง',
    description: 'ทุกช่องทาง (Meta, TikTok, Google Ads, Influencer ฯลฯ) พร้อมงบ ใช้จริง คงเหลือ และ % ที่ใช้ไป',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'table',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาด — อัปโหลดไฟล์งบและยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      sources: [{ as: 'mk', source: 'marketing' }],
      pivot: {
        key_field: 'channel',
        key: { mk: 'channel' },
        columns: [
          { field: 'budget', from: 'mk', metric: sum('budget_to_date') },
          { field: 'planned_to_date', from: 'mk', metric: PLAN_TO_DATE },
          { field: 'actual', from: 'mk', metric: MK_ACTUAL },
        ],
      },
      derived: [
        { field: 'remaining', expr: { op: 'sub', a: 'budget', b: 'actual' } },
        { field: 'used_pct', expr: { op: 'pct_of', a: { field: 'actual' }, b: { field: 'budget' } } },
        // "–" while nothing was planned to date (a future period), instead of a misleading 0%
        { field: 'pace_pct', expr: { op: 'if0', gate: { field: 'planned_to_date' }, text: '–', a: { op: 'pct_of', a: { field: 'actual' }, b: { field: 'planned_to_date' } } } },
      ],
      columns: [
        { field: 'channel', label: 'ช่องทาง' },
        { field: 'budget', label: 'งบในช่วง', format: 'currency' },
        { field: 'actual', label: 'ใช้จริง', format: 'currency' },
        { field: 'remaining', label: 'คงเหลือ', format: 'currency' },
        { field: 'used_pct', label: 'ใช้ไป % ของงบ', format: 'pct' },
        { field: 'pace_pct', label: 'เทียบแผน ณ ข้อมูลล่าสุด %', format: 'pct' },
      ],
      sort_by: { field: 'budget', dir: 'desc' },
      top_n: 50,
      foot: 'ช่องทางที่ไม่มีงบแต่มีค่าใช้จ่ายจะขึ้นงบ 0 • คงเหลือติดลบ = เกินงบ • "เทียบแผน" เกิน 100% คือใช้เร็วกว่าแผน ณ วันที่ข้อมูลล่าสุด',
    },
  },
  {
    template_key: 'marketing_trend',
    name: 'ค่าใช้จ่ายการตลาดรายวัน เทียบงบตามสัดส่วน',
    description: 'เส้นยอดใช้จริงรายวัน เทียบงบเดือนที่แบ่งเท่ากันทุกวัน เห็นวันที่ใช้เกินแผน',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'line',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาด — อัปโหลดไฟล์งบและยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      date_fields: ['spend_date'],
      bucket: 'day',
      format: 'currency',
      series: [
        { label: 'ใช้จริง', value: sum('actual'), color: '#BE4229', until_today: true },
        { label: 'งบตามสัดส่วนวัน', value: sum('budget_to_date'), color: '#2F6FB0' },
      ],
    },
  },
  {
    template_key: 'marketing_cumulative',
    name: 'ใช้งบสะสม เทียบแผนทั้งช่วง',
    description: 'เส้นงบสะสมตามแผนทั้งเดือน/ไตรมาส/ปี เทียบเส้นยอดใช้จริงสะสมถึงวันนี้ เห็นทันทีว่าใช้เร็วหรือช้ากว่าแผน',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'line',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาด — อัปโหลดไฟล์งบและยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      date_fields: ['spend_date'],
      bucket: 'day',
      format: 'currency',
      cumulative: true,
      series: [
        { label: 'ใช้จริงสะสม', value: sum('actual'), color: '#BE4229', until_today: true },
        { label: 'งบสะสมตามแผน', value: sum('budget_to_date'), color: '#2F6FB0' },
      ],
    },
  },
  {
    template_key: 'marketing_monthly_bars',
    name: 'งบรวม เทียบยอดใช้จริง รายเดือน',
    description: 'กราฟแท่งต่อเดือน: งบรวมทุกช่องทางข้างยอดใช้จริง เลือกช่วง "ปีนี้ (ทั้งปี)" หรือ 6/12 เดือน เพื่อดูหลายเดือนพร้อมกัน',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'line',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาด — อัปโหลดไฟล์งบและยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      date_fields: ['spend_date'],
      bucket: 'month',
      format: 'currency',
      mark: 'bar',
      series: [
        { label: 'งบรวม', value: sum('budget_to_date'), color: '#2F6FB0' },
        // spend only up to the last day uploaded, so a month still running shows what was spent so far
        { label: 'ใช้จริง', value: MK_ACTUAL, color: '#BE4229' },
      ],
      foot: 'ทุกช่องทางรวมกัน • เดือนที่ยังไม่จบแสดงยอดใช้จริงถึงวันที่ข้อมูลล่าสุด เทียบกับงบทั้งเดือน • ถ้าช่วงที่เลือกตัดกลางเดือน แท่งของเดือนนั้นจะนับเฉพาะวันที่อยู่ในช่วง • ยอดใช้จริงเป็นยอดก่อน VAT',
    },
  },
  // The uploaded files, line by line: what was put in is what is listed, so a number can be checked against the sheet.
  {
    template_key: 'marketing_actual_list',
    name: 'รายการยอดใช้จริงตามไฟล์ที่อัปโหลด',
    description: 'ทุกบรรทัดยอดใช้จริงที่อัปโหลด (วัน ช่องทาง จำนวนเงิน หมายเหตุ) ไว้เทียบกับไฟล์ต้นทาง ค้นหา เรียง และ Export ได้',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'table',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาด — อัปโหลดไฟล์งบและยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      row_filter: { op: 'gt', a: { field: 'file_amount' }, b: 0 },
      columns: [
        { field: 'spend_date', label: 'วันที่' },
        { field: 'channel', label: 'ช่องทาง' },
        { field: 'file_amount', label: 'ยอดใช้จริง (บาท)', format: 'currency2' },
        { field: 'file_period', label: 'ไฟล์ให้มาเป็น' },
        { field: 'note', label: 'หมายเหตุ' },
      ],
      sort_by: { field: 'spend_date', dir: 'desc' },
      top_n: 500,
      preview_rows: 15,
      foot: 'ตามช่วงวันที่ที่เลือก • "เดือน" คือยอดรายเดือนที่ไฟล์ให้มา แสดงที่วันที่ 1 ของเดือน (ในกราฟและตัวเลขอื่นถัวเฉลี่ยตามวัน) • ยอดตามที่กรอกในไฟล์ ถ้าติ๊กรวม VAT ไว้ ยอดที่แสดงคือยอดก่อน VAT',
    },
  },
  {
    template_key: 'marketing_budget_list',
    name: 'รายการงบรายเดือนตามไฟล์ที่อัปโหลด',
    description: 'ตารางเหมือนไฟล์งบที่อัปโหลด: แถวคือช่องทาง คอลัมน์คือเดือน พร้อมยอดรวมต่อช่องทางและต่อเดือน',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      empty_message: 'ไม่มีงบในช่วงที่เลือก — เลือกช่วงที่มีเดือนที่ตั้งงบไว้ หรืออัปโหลดไฟล์งบที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด',
      plain: true,
      row_filter: { op: 'gt', a: { field: 'month_budget_all' }, b: 0 },
      row_field: 'channel',
      row_label: 'ช่องทาง',
      col_date: 'spend_date',
      bucket: 'month',
      // the month's budget is the same on every day of it: take it once per month and channel
      value: { op: 'max', field: 'month_budget_all' },
      format: 'currency',
      top_rows: 30,
      foot: 'งบเป็นบาทต่อเดือน เดือนที่อยู่ในช่วงที่เลือกแสดงงบทั้งเดือน • "–" คือไม่ได้ตั้งงบช่องทางนั้นในเดือนนั้น • ยอดตามไฟล์ (ก่อน VAT ถ้าติ๊กรวม VAT ตอนอัปโหลด)',
    },
  },
  // Marketing spend as a share of POS sales: the executive's first efficiency number.
  // Joined by month across two sources the dashboard already holds ('marketing' and 'pos-sales').
  {
    template_key: 'marketing_pct_sales_kpi',
    name: 'ค่าการตลาด % ของยอดขาย',
    description: 'ยอดใช้จริงด้านการตลาดเทียบยอดขายจาก POS ในช่วงที่เลือก — ตัวเลขแรกที่ผู้บริหารมักถามว่าการตลาดคุ้มไหม',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'kpi',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาดหรือยอดขาย POS — อัปโหลดไฟล์ยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด และไฟล์ยอดขาย POS',
      sources: [
        { as: 'mk', source: 'marketing' },
        { as: 'pos', source: 'pos-sales' },
      ],
      pivot: {
        key_field: 'period',
        key: { mk: { field: 'spend_date', bucket: 'month' }, pos: { field: 'sale_date', bucket: 'month' } },
        columns: [
          { field: 'spend', from: 'mk', metric: sum('actual') },
          { field: 'sales', from: 'pos', metric: sum('net_sales') },
          { field: 'pos_days', from: 'pos', metric: { op: 'count_distinct', field: 'sale_date' } },
          { field: 'pos_branches', from: 'pos', metric: { op: 'count_distinct', field: 'branch' } },
          { field: 'mk_days', from: 'mk', metric: { op: 'count_distinct', field: 'spend_date' } },
        ],
      },
      metrics: [
        { label: 'ค่าการตลาด (ใช้จริง)', format: 'currency', value: sum('spend') },
        { label: 'ยอดขาย POS', format: 'currency', value: sum('sales') },
        { label: 'ค่าการตลาด % ของยอดขาย', format: 'pct', value: { op: 'ratio_pct', a: sum('spend'), b: sum('sales') } },
        { label: 'ยอดขายต่อค่าการตลาด 1 บาท', format: 'number', value: { op: 'div', a: sum('sales'), b: sum('spend') } },
        // coverage: how much POS and marketing data stands behind the percentage
        { label: 'สาขาที่มียอดขาย POS (สูงสุดต่อเดือน)', format: 'number', value: { op: 'max', field: 'pos_branches' } },
        { label: 'วันที่มียอดขาย POS', format: 'number', value: sum('pos_days') },
        { label: 'วันที่มียอดค่าการตลาด', format: 'number', value: sum('mk_days') },
      ],
      foot: 'ค่าการตลาดเก็บเป็นยอดก่อน VAT (ไฟล์ที่ติ๊ก "รวม VAT" ถูกหาร 1.07 ตอนนำเข้า) ยอดขาย POS ต้องเป็นยอดก่อน VAT และก่อน service charge ด้วย ถ้าไฟล์ POS รวม VAT สัดส่วนจะต่ำกว่าจริงราว 7% • นี่คือสัดส่วนรวม ไม่ได้บอกว่ายอดขายมาจากการตลาดช่องทางไหน • เช็กจำนวนสาขาและจำนวนวันด้านบน: ถ้า POS มีไม่ครบทุกสาขาที่ใช้งบการตลาด สัดส่วนจะสูงเกินจริง ถ้าเลือกเดือนที่ยังไม่จบ ให้ดูว่าวันที่มียอดขายกับวันที่มียอดค่าการตลาดเท่ากันไหม',
    },
  },
  {
    template_key: 'marketing_pct_sales_table',
    name: 'ค่าการตลาด % ของยอดขาย รายเดือน',
    description: 'แยกรายเดือน: ค่าการตลาดที่ใช้จริง ยอดขาย POS และสัดส่วน เห็นเดือนที่การตลาดกินสัดส่วนสูงผิดปกติ',
    category: 'การตลาด',
    report_source: 'marketing',
    chart_type: 'table',
    config: {
      size: 'full',
      empty_message: 'ยังไม่มีข้อมูลการตลาดหรือยอดขาย POS — อัปโหลดไฟล์ยอดใช้จริงที่ ตั้งค่า → การเชื่อมข้อมูล → งบการตลาด และไฟล์ยอดขาย POS',
      sources: [
        { as: 'mk', source: 'marketing' },
        { as: 'pos', source: 'pos-sales' },
      ],
      pivot: {
        key_field: 'period',
        key: { mk: { field: 'spend_date', bucket: 'month' }, pos: { field: 'sale_date', bucket: 'month' } },
        columns: [
          { field: 'spend', from: 'mk', metric: sum('actual') },
          { field: 'sales', from: 'pos', metric: sum('net_sales') },
          { field: 'pos_days', from: 'pos', metric: { op: 'count_distinct', field: 'sale_date' } },
          { field: 'pos_branches', from: 'pos', metric: { op: 'count_distinct', field: 'branch' } },
          { field: 'mk_days', from: 'mk', metric: { op: 'count_distinct', field: 'spend_date' } },
        ],
      },
      derived: [
        // a month with only one side shows "–", not 0%
        { field: 'spend_pct', expr: { op: 'if0', gate: { field: 'sales' }, text: '–', a: { op: 'if0', gate: { field: 'spend' }, text: '–', a: { op: 'pct_of', a: { field: 'spend' }, b: { field: 'sales' } } } } },
      ],
      columns: [
        { field: 'period', label: 'เดือน' },
        { field: 'spend', label: 'ค่าการตลาด', format: 'currency' },
        { field: 'sales', label: 'ยอดขาย POS', format: 'currency' },
        { field: 'spend_pct', label: 'ค่าการตลาด %', format: 'pct' },
        { field: 'pos_days', label: 'วันที่มียอดขาย', format: 'number' },
        { field: 'mk_days', label: 'วันที่มียอดการตลาด', format: 'number' },
        { field: 'pos_branches', label: 'สาขา (POS)', format: 'number' },
      ],
      top_n: 24,
      foot: 'เดือนที่มีข้อมูลแค่ฝั่งเดียวขึ้น "–" • ค่าการตลาดเป็นยอดก่อน VAT ยอดขาย POS ต้องก่อน VAT และก่อน service charge เช่นกัน (ถ้ารวม VAT สัดส่วนต่ำกว่าจริงราว 7%) • เดือนที่ยังไม่จบ ดูคอลัมน์ "วันที่มียอดขาย" เทียบ "วันที่มียอดการตลาด" ว่าเท่ากันไหม • สัดส่วนรวมไม่ได้บอกว่ายอดขายมาจากแคมเปญไหน',
    },
  },
];

// ---------- heatmaps over data the app already pulls ----------
// ---------- Branch purchase audit (POS × CK sales × recipes) ----------
// lib/ckAudit.js builds the rows. Read top to bottom: which branch's CK
// purchases fell behind its sales (vs the month's median), then what its
// recipes say it should have ordered, then units per 1,000 items sold for
// key items (toppings, add-ons) where counting by recipe is impractical.
const AUDIT_FOOT = 'ยอดขายจากไฟล์ POS · ยอดซื้อจาก FMH Sales Analysis นับตามวันที่ลูกค้าขอรับของ เพราะเทียบกับวันที่ของเข้าร้าน (ไม่ตามตัวเลือก "นับยอดตามวันที่" และไม่รวมค่าขนส่ง) · "ควรตรวจ" = ต่ำกว่า 85% ของค่ากลางเดือนนั้น 3 เดือนติด — ไม่ได้แปลว่าซื้อของนอกแน่นอน อาจใส่น้อยกว่าสูตรหรือยอด POS ไม่ครบ';
BUILTIN_TEMPLATES.push(
  {
    template_key: 'cka_kpi',
    name: 'ตรวจสาขา: ภาพรวมเดือนล่าสุด',
    description: 'ยอดขายหน้าร้าน ยอดซื้อจากครัวกลาง สัดส่วนค่ากลาง และจำนวนสาขาที่ควรตรวจ ของเดือนล่าสุดที่ข้อมูลครบ',
    category: 'Branch Audit',
    report_source: 'ck-audit',
    chart_type: 'kpi',
    config: {
      size: 'full',
      row_filter: { op: 'gt', a: { field: 'is_latest' }, b: 0 },
      metrics: [
        { label: 'ยอดขายหน้าร้าน (POS)', format: 'currency', value: sum('pos_sales') },
        { label: 'ซื้อจากครัวกลาง', format: 'currency', value: sum('ck_purchase') },
        { label: 'สัดส่วนซื้อ CK ค่ากลาง', format: 'pct', value: { op: 'max', field: 'median_pct' } },
        { label: 'สาขาที่ควรตรวจ', format: 'number', value: sum('is_flagged') },
      ],
      foot: 'เดือนล่าสุดที่มีข้อมูลครบทั้งสองฝั่ง · ยอดซื้อนับตามวันที่ลูกค้าขอรับของ ไม่ตามตัวเลือก "นับยอดตามวันที่"',
    },
  },
  {
    template_key: 'cka_heatmap',
    name: 'ตรวจสาขา: สัดส่วนซื้อจากครัวกลาง สาขา × เดือน',
    description: 'ยอดซื้อจากครัวกลาง ÷ ยอดขาย POS ของแต่ละสาขาแต่ละเดือน ช่องแดงคือต่ำกว่า 85% ของค่ากลางเดือนนั้น',
    category: 'Branch Audit',
    report_source: 'ck-audit',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      row_field: 'branch',
      row_label: 'สาขา',
      col_date: 'month',
      bucket: 'month',
      value: { op: 'ratio_pct', a: sum('ck_purchase'), b: sum('pos_sales') },
      row_rank: sum('pos_sales'),
      scale: 'threshold_col',
      threshold: 0.85,
      format: 'pct',
      foot: AUDIT_FOOT,
    },
  },
  {
    template_key: 'cka_ranking',
    name: 'ตรวจสาขา: สาขาเรียงตามความน่าสงสัย',
    description: 'ทุกสาขาในเดือนล่าสุด ยอดขาย ยอดซื้อจากครัวกลาง สัดส่วน เทียบค่ากลาง และจำนวนเดือนที่ต่ำติดกัน',
    category: 'Branch Audit',
    report_source: 'ck-audit',
    chart_type: 'table',
    config: {
      size: 'full',
      row_filter: { op: 'gt', a: { field: 'is_latest' }, b: 0 },
      columns: [
        { field: 'branch', label: 'สาขา' },
        { field: 'status', label: 'สถานะ' },
        { field: 'pos_sales', label: 'ยอดขาย POS', format: 'currency' },
        { field: 'ck_purchase', label: 'ซื้อจากครัวกลาง', format: 'currency' },
        { field: 'ck_pct', label: 'สัดส่วนซื้อ CK', format: 'pct' },
        { field: 'median_pct', label: 'ค่ากลางทุกสาขา', format: 'pct' },
        { field: 'vs_median', label: 'เทียบค่ากลาง', format: 'pct' },
        { field: 'low_streak', label: 'ต่ำติดกัน (เดือน)', format: 'number' },
      ],
      sort_by: { field: 'vs_median', dir: 'asc' },
      top_n: 100,
      foot: AUDIT_FOOT,
    },
  },
  {
    template_key: 'cka_trend',
    name: 'ตรวจสาขา: สัดส่วนซื้อจากครัวกลางรายเดือน',
    description: 'เส้นต่อสาขา เห็นว่าสาขาไหนเริ่มซื้อจากครัวกลางน้อยลงเดือนไหน',
    category: 'Branch Audit',
    report_source: 'ck-audit',
    chart_type: 'line',
    config: {
      size: 'half',
      date_fields: ['month'],
      bucket: 'month',
      series_by: 'branch',
      value: sum('ck_pct'),
      top_n: 8,
      format: 'pct',
    },
  },
  {
    template_key: 'cka_recipe',
    name: 'ตรวจสาขา: ควรใช้ตามสูตร vs สั่งจากครัวกลาง',
    description: 'ของจากครัวกลางแต่ละตัว: ยอดขายใน POS × สูตร FMH บอกว่าควรใช้กี่หน่วย เทียบกับที่สาขาสั่งจริง เลือกสาขาด้านบนเพื่อเจาะ',
    category: 'Branch Audit',
    report_source: 'ck-audit-recipe',
    chart_type: 'table',
    config: {
      size: 'full',
      rows: 2,
      page_filter: 'branch',
      sources: [{ as: 'r', source: 'ck-audit-recipe' }],
      pivot: {
        key_field: 'key',
        key: { r: { fields: ['branch', 'ingredient_code'] } },
        columns: [
          { field: 'branch', from: 'r', first: 'branch' },
          { field: 'ingredient_name', from: 'r', first: 'ingredient_name' },
          { field: 'ck_uom', from: 'r', first: 'ck_uom' },
          { field: 'menus', from: 'r', first: 'menus' },
          { field: 'need_units', from: 'r', metric: sum('need_units') },
          { field: 'got_units', from: 'r', metric: sum('got_units') },
          { field: 'need_value', from: 'r', metric: sum('need_value') },
          { field: 'got_value', from: 'r', metric: sum('got_value') },
          { field: 'unit_note', from: 'r', first: 'unit_note' },
        ],
      },
      derived: [
        { field: 'coverage', expr: { op: 'pct_of', a: { field: 'got_units' }, b: { field: 'need_units' } } },
        { field: 'gap_value', expr: { op: 'sub', a: { field: 'got_value' }, b: { field: 'need_value' } } },
      ],
      columns: [
        { field: 'branch', label: 'สาขา' },
        { field: 'ingredient_name', label: 'ของจากครัวกลาง' },
        { field: 'ck_uom', label: 'หน่วย' },
        { field: 'need_units', label: 'ควรใช้ตามสูตร', format: 'number' },
        { field: 'got_units', label: 'สั่งจริง', format: 'number' },
        { field: 'coverage', label: 'สั่ง ÷ ควรใช้', format: 'pct' },
        { field: 'gap_value', label: 'ส่วนต่าง (บาท)', format: 'currency' },
        { field: 'menus', label: 'เมนูที่ใช้มากสุด' },
        { field: 'unit_note', label: 'หมายเหตุ' },
      ],
      sort_by: { field: 'gap_value', dir: 'asc' },
      top_n: 300,
      foot: 'รวมตามช่วงวันที่ที่เลือก (ดู 3 เดือนขึ้นไปให้สต็อกค้างเฉลี่ยออก) · ต่ำกว่า ~85% = สาขาใช้ของที่ไม่ได้มาจากครัวกลาง · สูงกว่า ~120% = สั่งเกิน เสียทิ้ง หรือใส่เกินสูตร · ส่วนต่างติดลบ = มูลค่าที่ไม่ได้ซื้อผ่านครัวกลาง',
    },
  },
  {
    template_key: 'cka_upt',
    name: 'ตรวจสาขา: สั่งต่อการขาย 1,000 ชิ้น (ของหลัก)',
    description: 'จำนวนหน่วยที่สาขาสั่งจากครัวกลางต่อการขาย 1,000 ชิ้นใน POS — ไม่ต้องนับ topping ทีละแก้ว สีแดงคือสาขาที่ต่ำกว่าสาขาอื่น',
    category: 'Branch Audit',
    report_source: 'ck-audit-upt',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      row_field: 'product_name',
      row_label: 'ของจากครัวกลาง',
      col_field: 'branch',
      col_sort: 'key',
      value: { op: 'div', a: sum('ordered_units'), b: sum('items_k') },
      row_rank: sum('ordered_value'),
      scale: 'diverging_row',
      diverge_rel: 0.45,
      format: 'number',
      top_rows: 10,
      foot: 'ของหลัก = 10 อันดับแรกตามมูลค่าที่ครัวกลางส่งให้สาขา · ตัวหาร = จำนวนชิ้นที่ขายใน POS ทั้งหมด (ไม่นับรายการที่ไม่ใช่อาหาร) · ช่องท้ายแถวคือค่าเฉลี่ยทุกสาขา',
    },
  }
);

BUILTIN_TEMPLATES.push(
  {
    template_key: 'cogs_margin_menu_branch',
    name: 'มาร์จิ้น เมนู × สาขา',
    description: 'เมนูเดียวกันแต่ละสาขาทำกำไรต่างกันแค่ไหน สีแดงคือต่ำกว่าค่าเฉลี่ยของเมนูนั้น ชี้ว่าปัญหาอยู่ที่ครัวสาขาไหน',
    category: 'Cost Control',
    report_source: 'cogs',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      rows: 2,
      row_field: ['menu_name'],
      row_label: 'เมนู',
      col_field: ['branch_name', 'branch'],
      value: { op: 'ratio_pct', a: { op: 'diff', a: sum('total_sales'), b: sum('total_cost') }, b: sum('total_sales') },
      row_rank: sum('total_sales'),
      scale: 'diverging_row',
      format: 'pct',
      top_rows: 20,
      foot: 'แถวคือ 20 เมนูที่ขายได้มากที่สุด · ช่องท้ายแถวคือมาร์จิ้นเฉลี่ยของเมนูนั้นทุกสาขา',
    },
  },
  {
    template_key: 'pa_category_week_heatmap',
    name: 'ยอดซื้อ หมวด × สัปดาห์',
    description: 'ทุกหมวดในตารางเดียว ไม่ต้องยุบรวมเป็น "อื่น ๆ" เห็นว่าหมวดไหนซื้อมากผิดปกติช่วงไหน',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      rows: 2,
      row_field: 'category_name',
      row_label: 'หมวด',
      col_date: 'order_date',
      bucket: 'week',
      bucket_toggle: true,
      value: sum('total'),
      format: 'currency',
      top_rows: 30,
    },
  },
  {
    template_key: 'pa_order_weekday_heatmap',
    name: 'สั่งอะไร วันไหนในสัปดาห์',
    description: 'จำนวนใบสั่งของแต่ละสินค้าแยกตามวันที่สั่ง ใช้กำหนดรอบสั่งของประจำ และหาสินค้าที่สั่งกระจัดกระจายจนรวมรอบได้',
    category: 'Purchasing',
    report_source: 'purchase-analysis',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      rows: 2,
      derived: [{ field: 'weekday', expr: { op: 'weekday', from: 'order_date' } }],
      row_field: 'product_name',
      row_label: 'สินค้า',
      col_field: 'weekday',
      col_sort: 'key',
      value: { op: 'count_distinct', field: 'po_number' },
      format: 'number',
      top_rows: 20,
      foot: 'แถวคือ 20 สินค้าที่สั่งบ่อยที่สุด · ตัวเลขคือจำนวนใบสั่ง',
    },
  },
  {
    template_key: 'pos_branch_day_heatmap',
    name: 'ยอดขาย POS สาขา × วัน',
    description: 'ยอดขายจากไฟล์ POS ของแต่ละสาขาในแต่ละวัน เห็นวันที่ยอดตกหรือสาขาที่ไม่ได้ส่งไฟล์',
    category: 'POS COGS',
    report_source: 'pos-sales',
    chart_type: 'heatmap',
    config: {
      size: 'full',
      rows: 2,
      row_field: 'branch',
      row_label: 'สาขา',
      col_date: 'sale_date',
      bucket: 'day',
      bucket_toggle: true,
      value: sum('net_sales'),
      format: 'currency',
    },
  }
);

// ---------- layout pass (2026-10-07) ----------
// Long tables scroll inside a 2-row card instead of stretching the page; the
// main trend on each dashboard gets 2 rows so the page has one centre; dense
// charts get the room their labels need. Time charts whose values add up get
// the day / week / month switch (average-price charts do not: averaging
// averages is wrong). Purchase widgets join the page filter (branch, supplier).
const LAYOUT = {
  rows2: ['pa_table', 'cogs_table', 'cogs_menu_table', 'sb_table', 'ita_three_way_match', 'ita_not_received', 'ita_do_vs_grn',
    'ita_top_lines', 'sq_scorecard', 'sq_mismatch_lines', 'sq_overbill_credit', 'pc_movers', 'pc_stale_recipe_cost', 'avt_items',
    'bought_not_in_recipe', 'pos_menu_margin', 'menu_matrix', 'mc_menu_breakdown', 'avt_explained_by_category', 'ck_category_mix',
    'pa_trend', 'cogs_trend', 'pos_cogs_trend'],
  bucketToggle: ['pa_trend', 'pa_category_trend', 'cogs_trend', 'pos_cogs_trend', 'stock_flow', 'wastage_trend', 'picking_trend'],
};
BUILTIN_TEMPLATES.forEach((t) => {
  if (LAYOUT.rows2.includes(t.template_key) && !t.config.rows) t.config.rows = 2;
  if (LAYOUT.bucketToggle.includes(t.template_key)) t.config.bucket_toggle = true;
  const readsPurchases = t.report_source === 'purchase-analysis' || (t.config.sources || []).some((x) => x.source === 'purchase-analysis');
  if (readsPurchases && !t.config.page_filter && !t.config.group_by_server) t.config.page_filter = ['branch', 'supplier'];
  if (t.report_source === 'pos-sales' && !t.config.page_filter) t.config.page_filter = 'branch';
});

// How the four fixed tabs of the old single-tenant app map onto catalog
// templates — used once, by db/migrate.js, to convert the legacy dashboards
// into widget-based dashboards that look like they did before.
const LEGACY_DASHBOARD_WIDGETS = {
  purchase_analysis: ['pa_kpis', 'pa_trend', 'pa_attention_products', 'pa_top_suppliers', 'pa_category_variance'],
  cogs: ['cogs_table'],
  menu_costing: ['mc_kpis', 'mc_top_ingredients', ['mc_sensitivity', { size: 'full' }], 'mc_menu_breakdown'],
  sales_by_branch: ['sb_table'],
};

async function syncCatalog(conn = pool) {
  for (const t of BUILTIN_TEMPLATES) {
    await conn.query(
      `INSERT INTO widget_templates
         (template_key, name, description, category, report_source, chart_type, default_config_json, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = IF(customized, name, VALUES(name)),
         description = IF(customized, description, VALUES(description)),
         category = IF(customized, category, VALUES(category)),
         report_source = IF(customized, report_source, VALUES(report_source)),
         chart_type = IF(customized, chart_type, VALUES(chart_type)),
         default_config_json = IF(customized, default_config_json, VALUES(default_config_json)),
         sort_order = VALUES(sort_order)`,
      [
        t.template_key,
        t.name,
        t.description,
        t.category,
        t.report_source,
        t.chart_type,
        JSON.stringify(t.config),
        BUILTIN_TEMPLATES.indexOf(t) + 1,
      ]
    );
  }
}

// Adds templates, in order, to a dashboard (skips unknown keys). Each entry is
// a template key, or [key, configOverrides] to place it with overrides.
async function addTemplatesToDashboard(conn, dashboardId, entries) {
  for (let i = 0; i < entries.length; i++) {
    const [key, overrides] = Array.isArray(entries[i]) ? entries[i] : [entries[i], null];
    const [[tpl]] = await conn.query(`SELECT id FROM widget_templates WHERE template_key = ?`, [key]);
    if (!tpl) continue;
    await conn.query(
      `INSERT INTO dashboard_widgets (dashboard_id, widget_template_id, position, config_json) VALUES (?, ?, ?, ?)`,
      [dashboardId, tpl.id, i + 1, overrides ? JSON.stringify(overrides) : null]
    );
  }
}

function parseJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

// A dashboard's widgets, each with its template's default config merged
// under the instance's overrides.
async function listWidgets(dashboardId) {
  const [rows] = await pool.query(
    `SELECT w.id, w.title, w.position, w.config_json,
            t.id AS template_id, t.template_key, t.name AS template_name,
            t.report_source, t.chart_type, t.default_config_json, t.category, t.description
     FROM dashboard_widgets w
     JOIN widget_templates t ON t.id = w.widget_template_id
     WHERE w.dashboard_id = ?
     ORDER BY w.position, w.id`,
    [dashboardId]
  );
  return rows.map((r) => {
    const defaults = parseJson(r.default_config_json, {});
    const overrides = parseJson(r.config_json, {});
    return {
      id: r.id,
      title: r.title || r.template_name,
      custom_title: r.title,
      position: r.position,
      template_id: r.template_id,
      template_key: r.template_key,
      template_name: r.template_name,
      report_source: r.report_source,
      chart_type: r.chart_type,
      category: r.category,
      description: r.description,
      // lock_layout: the template fixes width and height, so a saved arrangement can't change them.
      config: defaults.lock_layout ? { ...defaults, ...overrides, size: defaults.size, rows: defaults.rows } : { ...defaults, ...overrides },
      config_overrides: overrides,
    };
  });
}

// ---------- Alert widgets (lib/alerts.js) ----------
// "What needs attention today", not analysis: a fixed window per watcher that
// the page's date range does not move. The same rows go to LINE.
const WATCH_COLUMNS = (extra, impactLabel = 'ผลกระทบ (บาท)') => [
  { field: 'status', label: 'สถานะ' },
  { field: 'severity', label: 'ระดับ' },
  ...extra,
  { field: 'impact', label: impactLabel, format: 'currency' },
  { field: 'handled', label: 'ผู้รับผิดชอบ' },
  { field: 'line_sent', label: 'LINE' },
];
BUILTIN_TEMPLATES.push(
  {
    template_key: 'watch_price',
    name: 'ตัวเตือน: ราคาซื้อวัตถุดิบขึ้นผิดปกติ',
    description: 'ทุกเช้า: วัตถุดิบที่ใบสั่งซื้อล่าสุดแพงกว่าราคาปกติ 90 วันของซัพพลายเออร์เดิม เกินเกณฑ์ที่ตั้งไว้ เรียงตามเงินที่จ่ายเกิน ส่งเข้ากลุ่ม LINE ผู้บริหารได้',
    category: 'Alerts',
    report_source: 'watch-price',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: WATCH_COLUMNS([
        { field: 'period', label: 'วันที่สั่ง' },
        { field: 'subject', label: 'วัตถุดิบ · ซัพพลายเออร์' },
        { field: 'branch', label: 'ผู้สั่ง' },
        { field: 'detail', label: 'ราคา' },
        { field: 'change_pct', label: 'สูงกว่าปกติ', format: 'pct' },
      ]),
      sort_by: { field: 'rank', dir: 'desc' },
      top_n: 50,
      page_filter: 'branch',
      empty_message: 'ไม่มีราคาที่ขึ้นผิดปกติ',
      foot: 'เทียบราคาต่อหน่วยของวันสั่งล่าสุด กับราคาเฉลี่ย 90 วันก่อนหน้า (สินค้า + ซัพพลายเออร์ + หน่วยเดียวกัน ไม่เทียบข้ามหน่วย) · เกณฑ์ตั้งต้น: แพงขึ้น 10% และจ่ายเกิน ฿300 · ไม่เปลี่ยนตามช่วงวันที่ของหน้า · แสดงย้อนหลัง 14 วัน · เปิด/ปิดการส่ง LINE และปรับเกณฑ์ได้ที่ Admin → LINE แจ้งเตือนผู้บริหาร',
    },
  },
  {
    template_key: 'watch_grn_rank',
    name: 'ตัวเตือน: อันดับสาขาที่ยังไม่กดรับของ',
    description: 'ทุกเช้า: สาขาไหนยังไม่กดรับของ (ยังไม่มี GRN) ทั้งที่ของมาถึงแล้ว กี่ใบ มูลค่าเท่าไร ค้างนานสุดกี่วัน เรียงสาขาที่ต้องตามก่อนขึ้นบน ใช้ตามให้ผู้จัดการสาขากดรับของในวันที่ของมาถึง',
    category: 'Alerts',
    report_source: 'watch-grn-rank',
    chart_type: 'table',
    config: {
      size: 'half',
      columns: [
        { field: 'rank_no', label: 'อันดับ', format: 'number' },
        { field: 'branch', label: 'สาขา' },
        { field: 'severity', label: 'ระดับ' },
        { field: 'count', label: 'ค้างรับ มีหลักฐาน (ใบ)', format: 'number' },
        { field: 'oldest', label: 'นานสุด (วัน)', format: 'number' },
        { field: 'weak', label: 'อิงวันนัดส่ง (ใบ)', format: 'number' },
        { field: 'value', label: 'มูลค่ารวม', format: 'currency' },
      ],
      sort_by: { field: 'rank_no', dir: 'asc' },
      top_n: 50,
      page_filter: 'branch',
      empty_message: 'ทุกสาขากดรับของครบแล้ว',
      foot: 'จัดอันดับจากใบที่มีหลักฐานชัด: มีใบส่งของ (DO) แล้ว นับจากวันใน DO หรือวันนัดส่งแล้วแต่วันไหนช้ากว่า · หรือสาขาอื่นรับของเจ้าเดียวกันวันเดียวกันแล้ว · ใบที่อิงแค่วันนัดส่ง (เลยนัด + วันเผื่อ) นับแยกในคอลัมน์ "อิงวันนัดส่ง" และไม่เกินระดับกลาง · ใบที่ทุกสาขายังไม่ได้รับเลยแยกไปที่ "ซัพพลายเออร์อาจยังไม่ส่งของ" · ข้อมูลอัปเดตตามรอบ sync ของ FMH (ตี 1) ถ้า sync ไม่สำเร็จจะงดส่งเข้า LINE',
    },
  },
  {
    template_key: 'watch_grn',
    name: 'ตัวเตือน: สาขายังไม่กดรับของ (รายใบ)',
    description: 'PO ที่ของมาถึงแล้วแต่สาขายังไม่กดรับ (ยังไม่มี GRN) พร้อมเหตุผลว่ารู้ได้อย่างไรว่าของมาแล้ว และค้างมากี่วัน',
    category: 'Alerts',
    report_source: 'watch-grn',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: WATCH_COLUMNS([
        { field: 'branch', label: 'สาขา' },
        { field: 'subject', label: 'PO · ซัพพลายเออร์' },
        { field: 'detail', label: 'รู้ได้อย่างไรว่าของมาแล้ว' },
        { field: 'age_days', label: 'ค้าง (วัน)', format: 'number' },
      ], 'มูลค่า PO'),
      sort_by: { field: 'rank', dir: 'desc' },
      top_n: 200,
      page_filter: 'branch',
      empty_message: 'ไม่มีใบที่ค้างรับของ',
      foot: 'ลำดับหลักฐาน: 1) มีใบส่งของ (DO) ใน FMH นับจากวันใน DO หรือวันนัดส่ง แล้วแต่วันไหนช้ากว่า · 2) สาขาอื่นรับของซัพพลายเออร์เดียวกัน วันนัดส่งเดียวกันแล้ว · 3) ไม่มีหลักฐาน ใช้วันนัดส่ง + วันเผื่อ (ตั้งต้น 1 วัน) · ระดับ (ข้อ 1–2): กลาง = ค้าง 1 วัน · สูง = 2 วันขึ้นไปหรือสาขาอื่นรับแล้ว · วิกฤต = 4 วันขึ้นไปหรือมูลค่า ฿10,000 ขึ้นไป · ข้อ 3 เป็นระดับกลางเสมอ · ไม่ตรวจจำนวนที่รับ',
    },
  },
  {
    template_key: 'watch_late',
    name: 'ตัวเตือน: ซัพพลายเออร์อาจยังไม่ส่งของ',
    description: 'การส่งของที่ทุกสาขาที่สั่งยังไม่มีใครกดรับ เลยวันนัดส่งแล้ว น่าจะเป็นซัพพลายเออร์ยังไม่ส่ง ให้จัดซื้อตาม (ไม่นับเป็นความผิดของสาขา)',
    category: 'Alerts',
    report_source: 'watch-late',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: WATCH_COLUMNS([
        { field: 'subject', label: 'ซัพพลายเออร์ · วันนัดส่ง' },
        { field: 'detail', label: 'สาขาที่รอ' },
        { field: 'age_days', label: 'เลยนัด (วัน)', format: 'number' },
      ], 'มูลค่า PO'),
      sort_by: { field: 'rank', dir: 'desc' },
      top_n: 100,
      empty_message: 'ไม่มีการส่งของที่ค้างทั้งเส้นทาง',
      foot: 'นับเมื่อซัพพลายเออร์เดียวกันมีนัดส่งหลายสาขาในวันเดียวกัน แล้วยังไม่มีสาขาไหนกดรับเลยเกินวันนัดส่ง + วันเผื่อ (ตั้งต้น 1 วัน ใช้ค่าเดียวกับ "สาขายังไม่กดรับของ") และไม่มีใบส่งของ (DO) · ถ้ามีนัดส่งสาขาเดียว จะนับไปที่ "สาขายังไม่กดรับของ" แทน',
    },
  },
  {
    template_key: 'watch_po',
    name: 'ตัวเตือน: PO รับของแล้ว ยังไม่ปิด',
    description: 'ใบสั่งซื้อที่รับของ (GRN) แล้วเกิน 7 วันแต่ยังไม่ปิดเป็น COMPLETED เป็นงานของบัญชี/เจ้าหนี้ ช่วยให้ปิดงานใน FMH สม่ำเสมอ ตัวเลขต้นทุนจึงครบ · ใบที่ยังไม่รับของ ดูที่ "สาขายังไม่กดรับของ"',
    category: 'Alerts',
    report_source: 'watch-po',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: WATCH_COLUMNS([
        { field: 'subject', label: 'PO · ซัพพลายเออร์' },
        { field: 'branch', label: 'ผู้สั่ง' },
        { field: 'detail', label: 'ค้างที่ขั้นไหน' },
        { field: 'age_days', label: 'ค้าง (วัน)', format: 'number' },
      ], 'มูลค่า PO'),
      sort_by: { field: 'rank', dir: 'desc' },
      top_n: 100,
      page_filter: 'branch',
      empty_message: 'ไม่มี PO ที่รับของแล้วค้างปิด',
      foot: 'นับจากวันที่บันทึก GRN (รับแล้วแต่ยังไม่ COMPLETED) · เกณฑ์ตั้งต้น 7 วัน ปรับได้ที่ Admin → LINE แจ้งเตือนผู้บริหาร · เห็นเฉพาะ PO ในช่วงที่ FMH API ให้ (ราว 90 วัน) และไม่รวม PO ที่ยังรออนุมัติ (PENDING) · รายงาน FMH ไม่มีชื่อผู้สร้างเอกสาร จึงระบุได้ถึงสาขาผู้สั่ง',
    },
  },
  {
    template_key: 'watch_so',
    name: 'ตัวเตือน: SO ครัวกลางค้างไม่ปิด',
    description: 'ใบขายของครัวกลางที่เลยวันส่งเกิน 7 วันแต่ยังไม่บันทึกส่งของ (DO) หรือส่งแล้วแต่ยังไม่ปิดเป็น COMPLETED',
    category: 'Alerts',
    report_source: 'watch-so',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: WATCH_COLUMNS([
        { field: 'subject', label: 'SO · ลูกค้า' },
        { field: 'detail', label: 'ค้างที่ขั้นไหน' },
        { field: 'age_days', label: 'ค้าง (วัน)', format: 'number' },
      ], 'มูลค่า SO'),
      sort_by: { field: 'rank', dir: 'desc' },
      top_n: 100,
      empty_message: 'ไม่มี SO ค้าง',
      foot: 'นับจากวันส่ง (ถ้ายังไม่มี DO) หรือจากวันที่บันทึก DO (ถ้าส่งแล้วแต่ยังไม่ COMPLETED) · เกณฑ์ตั้งต้น 7 วัน ปรับได้ที่ Admin → LINE แจ้งเตือนผู้บริหาร · เห็นเฉพาะ SO ในช่วงที่ FMH API ให้ (ราว 90 วัน)',
    },
  },
  {
    template_key: 'watch_ck',
    name: 'ตัวเตือน: สาขาซื้อจากครัวกลางน้อยผิดปกติ',
    description: 'สาขาที่ซื้อจากครัวกลางต่ำกว่าสาขาอื่นเมื่อเทียบกับยอดขาย 3 เดือนติด พร้อมมูลค่าที่ควรซื้อจากครัวกลางแต่ไม่ได้ซื้อ ส่งเข้ากลุ่ม LINE ผู้บริหารได้',
    category: 'Alerts',
    report_source: 'watch-ck',
    chart_type: 'table',
    config: {
      size: 'full',
      columns: WATCH_COLUMNS([
        { field: 'period', label: 'เดือน' },
        { field: 'branch', label: 'สาขา' },
        { field: 'detail', label: 'รายละเอียด' },
        { field: 'change_pct', label: 'เทียบค่ากลาง', format: 'pct' },
      ]),
      sort_by: { field: 'rank', dir: 'desc' },
      top_n: 50,
      page_filter: 'branch',
      empty_message: 'ไม่มีสาขาที่ควรตรวจ',
      foot: 'รายเดือนโดยธรรมชาติ: ใช้เดือนล่าสุดที่ข้อมูลครบ · "ควรตรวจ" = ต่ำกว่า 85% ของค่ากลางเดือนนั้น 3 เดือนติด · ผลกระทบ = ยอดที่ควรซื้อจากครัวกลางถ้าสาขาซื้อในสัดส่วนเท่าค่ากลาง · เป็นสัญญาณให้ตรวจสอบ ไม่ใช่ข้อสรุป',
    },
  }
);

module.exports = {
  BUILTIN_TEMPLATES,
  CHART_TYPES,
  LEGACY_DASHBOARD_WIDGETS,
  syncCatalog,
  addTemplatesToDashboard,
  listWidgets,
};
