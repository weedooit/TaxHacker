// The OCR response is kept separately. Only use complete labels and amounts from
// the same page. Never turn a tax rate or a tax identifier into a VAT amount.
type Field = "vat" | "total"
type Label = { field: Field; priority: number }
type Box = [number, number, number, number]
export type OcrBlock = { text: string; bbox?: number[] }
type Candidate = Label & { amount: string }

const labels: [RegExp, Field, number][] = [
  [/^(?:totaltva|montant(?:dela)?tva|totalvat|vattotal|vatamount|totaliva|importeiva|totaltax|taxamount|gsttotal|totalgst|اجماليالضريبة|مبلغالضريبة)$/, "vat", 2],
  [/^(?:tva|iva|vat|gst|mwst|salestax|tax|الضريبةعلىالقيمةالمضافة|الاداءعلىالقيمةالمضافة)$/, "vat", 1],
  [/^(?:grandtotal|invoicetotal|totalfacture|total(?:dela)?facturettc|totalgeneral|montanttotal|المجموعالعام|اجماليالفاتورة)$/, "total", 4],
  [/^(?:netapayer|montantapayer|totalapayer|totalpayable|netpayable|صافيللدفع|الصافيللدفع)$/, "total", 3],
  [/^(?:totalttc|netttc|ttc|totalincl(?:uding)?(?:vat|tax)|gross(?:total|amount)|totalconiva|المجموعباحتسابالاداء)$/, "total", 2],
  [/^(?:total|amountdue|totaldue|المجموع|الاجمالي)$/, "total", 1],
]

export function classifyInvoiceAmount(value: string): Label | undefined {
  const key = value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f\u064b-\u065f]/g, "")
    .replace(/\d+(?:[.,]\d+)?\s*%/g, "").replace(/[\s.:()_–-]/g, "")
  for (const [pattern, field, priority] of labels) {
    if (pattern.test(key)) return { field, priority }
  }
}

const currency = /(?:\b(?:TND|DT|EUR|USD|GBP|CAD|AUD|CHF|MAD|DZD|AED|SAR|JPY|KWD|BHD)\b|[€$£¥])/gi

function digits(text: string) {
  return text.replace(/[٠-٩]/g, char => String(char.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, char => String(char.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, ".").replace(/٬/g, "'").replace(/٪/g, "%").replace(/−/g, "-")
}

// Build a decimal string without using floating point or changing its scale.
export function decimal(text: string, documentCurrency?: string): string | undefined {
  const unit = text.match(currency)?.[0].toUpperCase() ?? documentCurrency
  let value = text.replace(currency, "").trim()
  if (/^\(.+\)$/.test(value)) value = "-" + value.slice(1, -1).trim()
  if (!/^[+-]?(?:\d+|\d{1,3}(?:[ '’\u00a0\u202f]\d{3})+)(?:[.,]\d+)*$/.test(value)) return
  value = value.replace(/[ '’\u00a0\u202f]/g, "")
  const parts = value.split(/[.,]/)
  if (parts.length === 1) return value
  const last = parts[parts.length - 1], separator = value[value.length - last.length - 1]
  if (parts.length > 2) {
    const grouping = value.replace(/^[+-]/, "").charAt(parts[0].replace(/^[+-]/, "").length)
    if (parts[0].replace(/^[+-]/, "").length > 3 || parts.slice(1, -1).some(group => group.length !== 3)) return
    if (grouping === separator) return parts.slice(1).every(group => group.length === 3) ? parts.join("") : undefined
    if (value.split(separator).length !== 2) return
  } else if (last.length === 3 && /^(?:USD|EUR|GBP|CAD|AUD|CHF|JPY|[$€£¥])$/.test(unit ?? "") && parts[0].replace(/^[+-]/, "").length <= 3 && !/^[-+]?0$/.test(parts[0])) {
    // A lone separator is ambiguous even for EUR/USD invoices (unit prices and exact totals).
    return
  }
  return parts.slice(0, -1).join("") + "." + last
}

type Cell = { text: string; box?: Box; amount?: string; label?: Label }
function cell(block: OcrBlock, unit?: string): Cell {
  const text = digits(block.text).trim()
  const b = block.bbox
  const box = b?.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1] ? b as Box : undefined
  return { text, box, label: classifyInvoiceAmount(text), amount: decimal(text, unit) }
}

function inline(text: string, unit?: string): Candidate | undefined {
  // Splitting at every digit would misread "VAT 19%" as an amount.
  const split = text.match(/^(.+?[\p{L}%):])\s*[:=|]?\s*((?:(?:TND|DT|EUR|USD|GBP|CAD|AUD|CHF|MAD|DZD|AED|SAR|JPY|KWD|BHD|[€$£¥])\s*)?[-+(]?\d[\d .,'’\u00a0\u202f]*(?:\s*(?:TND|DT|EUR|USD|GBP|CAD|AUD|CHF|MAD|DZD|AED|SAR|JPY|KWD|BHD|[€$£¥]))?\)?)$/iu)
  if (!split) return
  const label = classifyInvoiceAmount(split[1]), amount = decimal(split[2], unit)
  if (label && amount !== undefined) return { ...label, amount }
}

function overlap(a: number, b: number, c: number, d: number) {
  return Math.max(0, Math.min(b, d) - Math.max(a, c)) / Math.min(b - a, d - c)
}

function nearby(label: Cell, cells: Cell[]): string | undefined {
  const [x, y, right, bottom] = label.box!
  const sameRow = cells.filter(c => c !== label && c.box && overlap(y, bottom, c.box[1], c.box[3]) >= 0.55)
  // Stop at another label or text column, so a missing amount cannot borrow its neighbour's.
  const adjacent = sameRow.filter(c => c.box![0] >= right - 2).sort((a, b) => a.box![0] - b.box![0])
  const next = adjacent[0]
  if (next?.amount !== undefined) {
    // A row with several amounts needs a column header to identify the VAT amount.
    if (adjacent[1]?.amount !== undefined) return
    return next.amount
  }
  const below = cells.filter(c => c !== label && c.box && c.box[1] >= bottom - 1 &&
    c.box[1] - bottom <= 2 * (bottom - y) && overlap(x, right, c.box[0], c.box[2]) >= 0.5)
    .sort((a, b) => a.box![1] - b.box![1])
  if (below[0]?.amount !== undefined) return below[0].amount
  const left = sameRow.filter(c => c.box![2] <= x + 2).sort((a, b) => b.box![2] - a.box![2])
  if (!next && left[0]?.amount !== undefined && left[1]?.amount === undefined) return left[0].amount
}

export function invoiceTotals(pages: OcrBlock[][]): Record<string, string> {
  const found: Candidate[] = []
  for (const page of pages) {
    const units = new Set(page.flatMap(block => (block.text.match(currency) ?? []).map(s => s.toUpperCase())))
    const unit = units.size === 1 ? [...units][0] : undefined
    const cells = page.map(block => cell(block, unit))
    for (const [index, c] of cells.entries()) {
      const pair = inline(c.text, unit)
      if (pair) found.push(pair)
      if (!c.label) continue
      const amount = c.box ? nearby(c, cells) : cells[index + 1]?.amount
      if (amount !== undefined) found.push({ ...c.label, amount })
    }
  }
  const fields: Record<string, string> = {}
  for (const field of ["vat", "total"] as const) {
    const matches = found.filter(c => c.field === field)
    const priority = Math.max(...matches.map(c => c.priority))
    const values = new Set(matches.filter(c => c.priority === priority).map(c => c.amount))
    if (values.size === 1) fields[field] = [...values][0]
  }
  return fields
}
