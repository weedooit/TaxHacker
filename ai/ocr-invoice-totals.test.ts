import assert from "node:assert/strict"
import { test } from "node:test"
import { invoiceTotals, type OcrBlock } from "./ocr-invoice-totals.ts"

const lines = (...texts: string[]) => texts.map(text => ({ text }))
const block = (text: string, x: number, y: number): OcrBlock => ({ text, bbox: [x, y, x + 60, y + 16] })
test("uses coordinates even when OCR order differs or rows are tilted", () => {
  assert.deepEqual(invoiceTotals([[
    block("IVA", 200, 100), block("7.123", 400, 96),
    block("1,000", 400, 130), block("Timbre", 200, 130),
    block("49,670", 400, 157), block("NETAPAYER", 200, 162),
  ]]), { vat: "7.123", total: "49.670" })
})
test("preserves signed decimal strings, thousands and trailing zeroes", () => {
  assert.deepEqual(invoiceTotals([lines("VAT (5.000)", "Invoice total: −1 234,0500 TND")]), { vat: "-5.000", total: "-1234.0500" })
  assert.deepEqual(invoiceTotals([lines("Sales tax: $0.00", "Grand total USD 1,234.56")]), { vat: "0.00", total: "1234.56" })
})
test("recognizes Arabic amounts and vertically aligned table headers", () => {
  assert.deepEqual(invoiceTotals([[block("المجموع", 300, 20), block("إجمالي الضريبة", 100, 20),
    block("٧٫٣٢٠", 100, 42), block("٥٣٫٨٠٠", 300, 42)]]), { vat: "7.320", total: "53.800" })
})
test("uses invoice total and aggregate VAT ahead of line taxes and an outstanding balance", () => {
  assert.deepEqual(invoiceTotals([lines("VAT 10% 20.00", "VAT 5% 2.00", "Total VAT 22.00",
    "Invoice Total 250.00", "Amount Due 50.00")]), { vat: "22.00", total: "250.00" })
})
test("does not fill from rates, IDs, subtotals, unreadable or conflicting amounts", () => {
  assert.deepEqual(invoiceTotals([lines("TVA 19%", "VAT ID: 555555", "Subtotal 8.00", "Total HT 500.00",
    "TVA 4.20", "TVA 3.00", "Total 12.00", "Total 13.00")]), {})
  assert.deepEqual(invoiceTotals([lines("VAT EUR 1,234")]), {})
})
test("does not associate cells across pages or across another label", () => {
  assert.deepEqual(invoiceTotals([[block("TVA", 10, 10), block("Timbre", 110, 10), block("1.000", 210, 10)],
    lines("10.000")]), {})
})
test("reads totals beyond the fourth page and handles explicit zero", () => {
  assert.deepEqual(invoiceTotals([[], [], [], [], lines("T.V.A: 0,000", "Total 12.500 TND")]), { vat: "0.000", total: "12.500" })
})
