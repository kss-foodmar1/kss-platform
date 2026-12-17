// One definition of "what we bought", shared by the home page, the reports and
// the report builder, so the same week shows the same number everywhere.
//
// A purchase counts only once the goods arrived, on the day they arrived:
//   supplier lines  quantity received x unit price (the ordered total only when
//                   FMH has no received quantity for a received line)
//   central kitchen what the kitchen sent, on the day it was delivered
// All purchase values are before VAT.
// Orders not received yet are not spend, even past their due date (they show up
// as a "receiving" chase item instead). Cancelled or unapproved orders never count.
const SPEND_DATE = 'received_date';
const SPEND_VALUE = `(CASE WHEN channel = 'supplier' AND qty_received IS NOT NULL AND unit_price IS NOT NULL
  THEN qty_received * unit_price ELSE amount END)`;
const SPEND_WHERE = `received_date IS NOT NULL AND status NOT IN ('PENDING','CANCELLED','REJECTED','NOT_APPROVED')`;

const NOTES = [
  'ซื้อ = ของจากซัพพลายเออร์ที่รับแล้ว (จำนวนที่รับจริง × ราคา) + ของที่ครัวกลางส่งให้สาขา นับตามวันที่รับของ ไม่รวม VAT',
  'PO ที่ยังไม่รับของ ยังไม่นับเป็นยอดซื้อ (ไปอยู่ในงานค้างเรื่องรับของแทน)',
  'ซื้อ ÷ ขาย ไม่ใช่ food cost จริง เพราะยังไม่หักสต็อกต้นงวดและปลายงวด',
];

module.exports = { SPEND_DATE, SPEND_VALUE, SPEND_WHERE, NOTES };
