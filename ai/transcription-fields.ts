import { classifyInvoiceAmount, decimal } from "./ocr-invoice-totals"

const months = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre",
]
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
const unique = (values: string[]) => (new Set(values).size === 1 ? values[0] : undefined)
const units = /\b(?:TND|DT|EUR|USD|GBP|CAD|AUD|CHF|MAD|DZD|AED|SAR|JPY|KWD|BHD)\b/g
const normalizeUnit = (unit: string) => (unit === "DT" ? "TND" : unit)
const threePlaces = ["TND", "KWD", "BHD"]

// GLM can wrap the same printed labels in quotes, Markdown tables or a broken JSON object.
// Read only complete scalar pairs on one line. Never repair or rewrite the saved response.
function labelLine(line: string) {
  const pair = line.match(/"([^"\\]+)"\s*:\s*"([^"\\]+)"\s*,?\s*$/)
  if (pair && fieldCodes.stamp.includes(pair[1])) return ""
  if (pair) return pair[1].replace(/_/g, " ") + " " + pair[2]
  return line
    .trim()
    .replace(/^\|\s*|\s*\|$/g, "")
    .replace(/\s*\|\s*/g, " ")
    .replace(/\*\*/g, "")
}

function invoiceHeader(line: string) {
  // Require a digit in the first token after the document label. Never scan forward to a transport or customer reference.
  const m = line.match(
    /^(?:(?:facture(?:\s*\/\s*B\.?\s*L\.?)?|invoice|avoir)\b\s*(?:(?:n[°º]|no\.?|num[ée]ro|number|#)\s*)?|(?:n[°º]|num[ée]ro)\s*(?:de\s+)?facture\b\s*)[:#]?\s*([\p{L}\d][\p{L}\d./_-]*)(?=\s|$)(.*)$/iu
  )
  if (m && /\d/.test(m[1]) && !/^\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(m[1])) return { id: m[1], tail: m[2].trim() }
}

function issueDate(value: string) {
  const m = fold(value).match(
    /^(?:du|date de (?:la )?facture|date (?:de )?creation (?:de (?:la )?)?facture|invoice date|date)\s*:?\s*(\d{1,2})(?:\s+([a-z]+)\s+|\/(\d{1,2})\/)(\d{4})\b/
  )
  if (!m) return
  const month = m[2] ? months.indexOf(m[2]) + 1 : Number(m[3])
  const day = Number(m[1])
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(Number(m[4]), month, 0)).getUTCDate()) return
  return [m[4], String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-")
}

type AmountKind = "net" | "vat" | "stamp" | "gross" | "fodec"
type Amount = { kind: AmountKind; printed: string; unit?: string; rank: number; rate?: string; payable?: boolean; genericTax?: boolean }

// A VAT row may print its taxable base and percentage inside the label.
// Only the separate amount following the complete label is a VAT charge.
function vatBasisLabel(label: string) {
  const parts = label.match(/^(.+?)\s*\((.+?)\s+(?:at|à|@|×|x)\s*(\d+(?:[.,]\d+)?\s*%)\s*\)$/iu)
  if (!parts || !/(?:^|\s)(?:vat|tva|gst|iva)(?:\s+rate)?$/i.test(parts[1]) || decimal(parts[2]) === undefined) return
  return `VAT ${parts[3]}`
}

function amountLine(line: string): Amount | undefined {
  const m = line.match(
    /^(.+?)[\s:=]+([+-]?(?:\d{1,3}(?:[ '\u00a0\u202f’]\d{3})+|\d+)(?:[.,]\d+)*)(?:\s+([A-Z]{2,3}))?$/
  )
  if (!m || (m[3] && m[3].match(units)?.[0] !== m[3])) return
  const lastWord = m[1].split(/\s+/).at(-1)!
  const prefixUnit = lastWord.match(units)?.[0] === lastWord ? normalizeUnit(lastWord) : undefined
  const suffixUnit = m[3] && normalizeUnit(m[3])
  if (prefixUnit && suffixUnit && prefixUnit !== suffixUnit) return
  const labelText = prefixUnit ? m[1].slice(0, -lastWord.length).trimEnd() : m[1]
  const key = fold(labelText).replace(/[\s.:_-]/g, "")
  const value = { printed: m[2], unit: suffixUnit || prefixUnit, rank: 1 }
  if (/^(?:totalht(?:axe)?|totalhorstaxes?|montantht|totalexcl(?:uding)?tax|subtotal)$/.test(key))
    return { ...value, kind: "net" }
  if (/^(?:(?:droits?de)?timbre(?:fiscal)?|fiscaltimbre|stampduty|fiscalstamp)$/.test(key))
    return { ...value, kind: "stamp" }
  if (/^(?:total|montant)?fodec$/.test(key)) return { ...value, kind: "fodec" }
  if (/^(?:montant)?netttc$/.test(key)) return { ...value, kind: "gross", rank: 1 }
  const label = classifyInvoiceAmount(vatBasisLabel(labelText) ?? labelText)
  if (label?.field === "vat") {
    const rate = labelText.match(/\d+(?:[.,]\d+)?\s*%/)?.[0]
    // A bare VAT label followed by a long digit string in the letterhead can be a registration number.
    if (label.priority === 1 && !rate && !value.unit && /^\d{7,}$/.test(value.printed)) return
    return { ...value, kind: "vat", rank: label.priority, rate, genericTax: /^(?:tax|totaltax|taxamount)$/.test(key) }
  }
  if (label?.field === "total") {
    // A standalone final Total after the tax summary includes fees added after a net TTC.
    const payable = label.priority === 3 || /^(?:amountdue|totaldue)$/.test(key)
    const rank = key === "total" ? 2 : label.priority >= 3 ? label.priority : 1
    return { ...value, kind: "gross", rank, payable }
  }
}

const scalarLine = /^(?:[A-Z]{2,3}\s+)?[+-]?\d[\d., '’\u00a0\u202f]*(?:\s+[A-Z]{2,3})?$/

function transcribedAmounts(lines: string[]) {
  // A run of amounts under one heading is a table column, not a single labelled amount.
  return lines.map((line, i) => {
    const inline = amountLine(line)
    if (inline || !line || !scalarLine.test(lines[i + 1] ?? "") || scalarLine.test(lines[i + 2] ?? "")) return inline
    return amountLine(line + " " + lines[i + 1])
  }).filter((a) => a !== undefined)
}

function invoiceCurrency(text: string, amounts: Amount[]) {
  // Settlement accounts in the footer may use other currencies. Prefer the units printed beside the actual totals.
  const billed = amounts.flatMap((a) => (a.unit ? [a.unit] : []))
  if (billed.length) return unique(billed)
  const explicit = Array.from(text.matchAll(units), (m) => normalizeUnit(m[0]))
  if (explicit.length) return unique(explicit)
  const words = fold(text)
  if (
    /\bdinars? tunisiens?\b/.test(words) ||
    (/\bdinars?\b/.test(words) && /\bmillimes?\b/.test(words) && /\btunisi(?:e|a)\b/.test(words))
  )
    return "TND"
}

function freightRows(lines: string[]) {
  const rows = []
  for (const [i, line] of lines.entries()) {
    if (!/^(?:LTA|AWB)\b.*\b(?:Poids|Weight)\b.*\bDate\b/i.test(line)) continue
    for (let j = i + 1; j < lines.length; j++) {
      const m = lines[j].match(/^(\d[\d-]*)\s+.+?\s+\d{1,2}\/\d{1,2}\/\d{4}\s+([-+\d.,\s]+)$/)
      if (!m) break
      rows.push({
        reference: m[1],
        designation: null,
        quantite: null,
        prix_unitaire_imprime: null,
        montant_imprime: null,
        prix_unitaire_ht: null,
        montant_ht: null,
        montants_imprimes: m[2].trim().split(/\s+/),
        ligne_imprimee: lines[j],
      })
    }
  }
  return rows
}

const fieldCodes: Record<AmountKind, [string, string?]> = {
  net: ["ht_imprime", "untaxed_amount"],
  vat: ["tva_imprimee", "vat"],
  gross: ["ttc_imprime", "total"],
  stamp: ["timbre_imprime", "fiscal_timbre"],
  fodec: ["fodec_imprime"],
}

export const [printedStampCode] = fieldCodes.stamp

function printedLabelText(record: Record<string, unknown>) {
  // Schema keys are predictions. Only independent printed labels can attest to the stamp.
  return Object.entries(record).flatMap(([key, value]) =>
    !fieldCodes.stamp.includes(key) && typeof value === "string" ? [key + " " + value] : []
  ).join("\n")
}

export function printedStampInReading(raw: string, structured?: Record<string, unknown>) {
  const source = !structured ? raw : typeof structured.text === "string" && structured.text.trim()
    ? structured.text : printedLabelText(structured)
  const stamps = transcribedAmounts(source.split(/\r?\n/).map(labelLine)).filter((amount) => amount.kind === "stamp")
  if (new Set(stamps.flatMap(({ unit }) => unit ? [unit] : [])).size > 1) return
  return unique(stamps.map(({ printed }) => printed))
}

export function invoiceMerchant(lines: string[]) {
  const suppliers = lines.flatMap(
    (s) => s.match(/^(?:fournisseur|[ée]metteur|supplier|seller)\s*:\s*(.+)$/i)?.slice(1) ?? []
  )
  const signatures = lines.flatMap((s) => s.match(/^(.{2,80}?)\s+vous\s+remercie\b/i)?.slice(1) ?? [])
  if (suppliers.length || signatures.length) return unique(suppliers.length ? suppliers : signatures)

  // An unlabelled company name needs independent evidence in its own letterhead
  // and a matching signature after the invoice title. A buyer block alone is insufficient.
  const first = lines.findIndex(Boolean)
  const name = lines[first]
  if (!name || !/^[\p{L}][\p{L}\p{N} .&'’()-]{2,79}$/u.test(name)) return
  const title = lines.findIndex((line) => invoiceHeader(line))
  if (title <= first || !lines.slice(title + 1).includes(name)) return
  const header = lines.slice(first + 1, title)
  const nextBlock = header.findIndex((line) => !line || /^(?:client|customer|bill to|ship to|acheteur|destinataire)\b/i.test(line))
  const contacts = header.slice(0, nextBlock === -1 ? header.length : nextBlock).join(" ")
  const key = (s: string) => fold(s).replace(/[^a-z0-9]/g, "")
  const company = key(name)
  if (company.length < 3) return
  for (const [, host] of contacts.matchAll(/(?:@|https?:\/\/|\bwww\.)([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
    const labels = host.toLowerCase().replace(/^www\./, "").split(".")
    // Match the registered organization, including domains such as example.com.tn.
    const suffixSize = labels.length >= 3 && /^(co|com|net|org)$/.test(labels.at(-2)!) && labels.at(-1)!.length === 2 ? 2 : 1
    if (key(labels[labels.length - suffixSize - 1]) === company) return name
  }
}

function assignMonetaryFields(lines: string[], allAmounts: Amount[], set: (key: string, value: string | undefined) => void) {
  const summaryStart = allAmounts.findIndex((a) => a.kind !== "gross")
  const hasPayment = lines.some((line, i) =>
    /^(?:acompte|avance payée|montant (?:déjà )?payé|deposit|amount paid|payment received)\s*[:=]?\s*[+-]?\d/i.test(
      scalarLine.test(lines[i + 1] ?? "") ? line + " " + lines[i + 1] : line
    )
  )
  const stampIndex = allAmounts.findIndex((a) => a.kind === "stamp" && /[1-9]/.test(a.printed))
  const hasSpecificTax = allAmounts.some(a =>
    (a.kind === "vat" && !a.genericTax) || ((a.kind === "stamp" || a.kind === "fodec") && /[1-9]/.test(a.printed))
  )
  const amounts = allAmounts.filter((a, i) => {
    if (a.genericTax && hasSpecificTax) return false
    if (a.kind !== "gross") return true
    if (a.payable && hasPayment) return false
    if (a.rank <= 2 && i < stampIndex) return false
    return a.rank !== 2 || i > summaryStart
  })
  const currency = invoiceCurrency(lines.join("\n"), amounts)
  set("currencyCode", currency)
  // A pair of monetary columns such as "12,000 0,125" establishes the decimal comma even
  // when OCR omits the amount in words. A standalone number, date or reference cannot establish it.
  const separators = lines.flatMap((line) => {
    const pair = line.match(/(?:^|\s)[+-]?\d+([.,])\d{3}\s+[+-]?0\1(\d{3})(?:\s+[A-Z]{2,3})?$/)
    return pair && /[1-9]/.test(pair[2]) ? [pair[1]] : []
  })
  const decimalSeparator = unique(separators)
  const rates = [...new Set(amounts.flatMap((a) => (a.kind === "vat" && a.rate ? [a.rate] : [])))]
  if (rates.length) {
    set("taux_tva_imprime", rates.join(" | "))
    if (rates.length === 1) set("vat_rate", rates[0].replace(/\s*%$/, "").replace(",", "."))
  }

  for (const kind of Object.keys(fieldCodes) as AmountKind[]) {
    const matches = amounts.filter((a) => a.kind === kind)
    const bestRank = Math.max(...matches.map((a) => a.rank))
    const best = matches.filter((a) => a.rank === bestRank)
    if (kind === "vat" && bestRank === 1 && rates.length > 1) continue
    if (new Set(best.flatMap((a) => (a.unit ? [a.unit] : []))).size > 1) continue
    const printed = unique(best.map((a) => a.printed))
    if (printed === undefined) continue
    const [printedCode, numericCode] = fieldCodes[kind]
    set(printedCode, printed)
    if (!numericCode) continue
    const unit = best.find((a) => a.unit)?.unit ?? currency
    const ambiguous = printed.match(/^[+-]?\d{1,3}([.,])\d{3}$/)
    if (ambiguous && !threePlaces.includes(unit ?? "") && (unit || ambiguous[1] !== decimalSeparator)) continue
    if (/^[+-]?\d{1,3}[ '\u00a0\u202f’]\d{3}$/.test(printed) && threePlaces.includes(unit ?? "")) continue
    set(numericCode, decimal(printed, unit))
  }
}

// OCR tables preserve label/value rows even when the invoice heading was misread.
export function fieldsFromTotalsTables(tables: string[][], schema?: Record<string, unknown>) {
  const properties = schema?.properties
  const fields: Record<string, string> = {}
  if (!properties || typeof properties !== "object") return fields
  const summaries = tables.map(lines => ({ lines, amounts: lines.map(amountLine).filter(a => a !== undefined) }))
    .filter(({ amounts }) => amounts.some(a => a.kind === "gross") && amounts.some(a => a.kind === "vat" || a.kind === "net"))
  if (summaries.length !== 1) return fields
  const { lines, amounts } = summaries[0]
  const unitsOnAmounts = new Set(amounts.flatMap(a => a.unit ? [a.unit] : []))
  if (unitsOnAmounts.size > 1) return fields
  assignMonetaryFields(lines, amounts, (code, value) => {
    if (code === "currencyCode" && !unitsOnAmounts.size) return
    if (value !== undefined && Object.hasOwn(properties, code)) fields[code] = value
  })
  return fields
}

export function fieldsFromTranscription(text: string, schema?: Record<string, unknown>) {
  const fields: Record<string, string> = {}
  const allowed = schema?.properties
  if (!allowed || typeof allowed !== "object") return fields
  const set = (key: string, value: string | undefined) => {
    if (value !== undefined && Object.hasOwn(allowed, key)) fields[key] = value
  }
  const lines = text.split(/\r?\n/).map(labelLine)
  const headers = lines.map(invoiceHeader).filter((h) => h !== undefined)
  const id = unique(headers.map((h) => h.id))
  if (!headers.length && !lines.some((s) => /^(?:facture|invoice|avoir)\b/i.test(s))) return fields
  if (headers.length && !id) return fields

  set("text", text)
  set("numero_de_factur", id)
  const dates = [
    ...headers.map((h) => h.tail),
    ...lines.filter(s => /^date|^invoice date/i.test(s)),
  ]
    .map(issueDate)
    .filter((d) => d !== undefined)
  set("issuedAt", unique(dates))
  set("merchant", invoiceMerchant(lines))

  assignMonetaryFields(lines, transcribedAmounts(lines), set)
  const rows = freightRows(lines)
  if (rows.length) set("lignes_de_factur", JSON.stringify(rows))
  return fields
}

export function invoiceFieldsFromModelText(text: string, schema?: Record<string, unknown>) {
  let parsed
  try {
    parsed = JSON.parse(text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi, ""))
  } catch {
    return fieldsFromTranscription(text, schema)
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  const allowed = schema?.properties
  if (!allowed || typeof allowed !== "object") return parsed
  const structured = Object.fromEntries(Object.entries(parsed).filter(([key]) => Object.hasOwn(allowed, key)))
  if (Object.hasOwn(structured, printedStampCode)) {
    const stamp = printedStampInReading(text, parsed)
    if (stamp === undefined) delete structured[printedStampCode]
    else structured[printedStampCode] = stamp
  }
  if (typeof structured.text === "string" && structured.text.trim()) {
    const extracted = fieldsFromTranscription(structured.text, schema)
    if (typeof structured.merchant === "string" && structured.merchant.trim()) delete extracted.merchant
    return { ...structured, ...extracted }
  }
  if (Object.keys(structured).length) return structured
  // Some vision models return a dictionary of printed labels instead of the requested field codes.
  const fields = fieldsFromTranscription(printedLabelText(parsed), schema)
  if (Object.hasOwn(fields, "text")) fields.text = text
  return fields
}
