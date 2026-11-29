import { fieldsFromTotalsTables, fieldsFromTranscription } from "./transcription-fields"
import { z } from "zod"
import { classifyInvoiceAmount, decimal } from "./ocr-invoice-totals"

const fieldDefinition = z.object({ type: z.string(), description: z.string().optional() })
const definition = z.object({ properties: z.record(fieldDefinition) })
type Scalar = string | boolean | null
export type ImageFieldValues = Record<string, Scalar | Record<string, Scalar>[]>
type PrintedPair = { label: string; value: string }
type FieldMatches = Map<string, PrintedPair>

function words(text: string): string[] {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

export function matchPrintedFields(text: string, codes: string[]): FieldMatches {
  const rows: PrintedPair[] = []
  for (const line of text.split(/\r?\n/)) {
    // Dot leaders and colons connect a label to its value even in a multi-column PDF.
    const pair = line.trim().match(/^(.+?)(?:\.{3,}|:)\s*([-+()\d][\d., '’\u00a0\u202f()-]*)$/u)
    if (!pair || decimal(pair[2].trim()) === undefined) continue
    const label = pair[1].trim().split(/\s{2,}/).at(-1)!.trim()
    if (label.length <= 100 && /\p{L}/u.test(label)) rows.push({ label, value: pair[2].trim() })
  }
  // A header band followed by a numeric band supplies same-column evidence.
  // Only accept equal numbers of headers and values in the contiguous band.
  const bands = text.split(/\r?\n/).map(line => line.trim().split(/\s{2,}/))
  for (let i = 1; i < bands.length; i++) {
    const previous = bands[i - 1], current = bands[i]
    const prefix = previous.findIndex(cell => /[.:\d]/u.test(cell))
    const headers = prefix < 0 ? previous : previous.slice(0, prefix)
    if (headers.length < 2 || headers.some(cell => !/\p{L}/u.test(cell))) continue
    const nextLabel = current.findIndex(cell => decimal(cell.trim()) === undefined)
    const values = nextLabel < 0 ? current : current.slice(0, nextLabel)
    if (values.length === headers.length) headers.forEach((label, j) => rows.push({ label, value: values[j].trim() }))
  }
  const matches: FieldMatches = new Map()
  for (const code of codes) {
    const terms = words(code).filter(word => !["printed", "imprime", "imprimee"].includes(word))
    const ranked = rows.map(row => {
      const native = classifyInvoiceAmount(row.label)
      const tokens = words(row.label)
      const score = native?.field === code ? 10 + native.priority :
        code !== "total" && code !== "vat" && terms.length && terms.every(term => tokens.includes(term)) ? terms.length / tokens.length : 0
      return { row, score }
    }).filter(entry => entry.score > 0)
    const best = Math.max(...ranked.map(entry => entry.score))
    const top = ranked.filter(entry => entry.score === best)
    if (top.length && new Set(top.map(entry => entry.row.value)).size === 1) matches.set(code, top[0].row)
  }
  // Use the same unambiguous document header and currency checks as transcription analysis.
  const cells = text.split(/\r?\n/).flatMap(line => line.trim().split(/ {2,}/)).join("\n")
  const headerFields = { numero_de_factur: "Invoice number", currencyCode: "Document currency", issuedAt: "Issue date", untaxed_amount: "Net amount" }
  const labeled = rows.map(row => row.label + ": " + row.value).join("\n")
  const header = fieldsFromTranscription(cells + "\n" + labeled, { properties: headerFields })
  for (const [code, label] of Object.entries(headerFields)) {
    if (codes.includes(code) && header[code]) matches.set(code, { label, value: header[code] })
  }
  return matches
}

// Some Settings prompts require a particular printed acronym (for example a local tax).
function requiredLabel(prompt: string | undefined) {
  return prompt?.match(/(?:explicitly (?:labelled|labeled|named))\s+["“]?([A-Z][A-Z0-9]{1,})\b/)?.[1]
}

function choice(property: string, schema: Record<string, unknown>) {
  return { type: "object", properties: { [property]: schema }, required: [property], additionalProperties: false }
}

export function imageFieldSchema(schema: unknown, matches: FieldMatches, choices: Record<string, string[]> = {}) {
  const { properties } = definition.parse(schema)
  const scalar = Object.fromEntries(Object.entries(properties).filter(([, f]) => f.type !== "array").map(
    ([code, field]) => [code, { type: [field.type === "boolean" ? "boolean" : "string", "null"], description: field.description }]
  ))
  const fields: Record<string, unknown> = { ...scalar }
  for (const [code, field] of Object.entries(properties)) {
    if (choices[code]?.length) fields[code] = { enum: [...choices[code], null] }
    else if (code === "issuedAt") fields[code] = { anyOf: [{ type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }, { type: "null" }] }
    else if (requiredLabel(field.description)) fields[code] = { anyOf: [
      { type: "object", properties: { quote: { type: "string" }, value: { type: "string" } }, required: ["quote", "value"], additionalProperties: false }, { type: "null" },
    ] }
  }
  for (const [code, { label, value }] of matches) {
    if (!Object.hasOwn(scalar, code) || properties[code].type === "boolean") continue
    fields[code] = { description: properties[code].description, anyOf: [
      choice(label, { type: "string", enum: [value] }), choice("unverified", { type: "string", minLength: 1 }),
    ] }
  }
  if (properties.items?.type === "array") {
    fields.items = {
      type: "array", description: properties.items.description,
      items: { type: "object", properties: scalar, additionalProperties: false },
    }
  }
  // Review grounded values together before long transcriptions and line items.
  const keys = [...Object.keys(fields).filter(code => matches.has(code)),
    ...Object.keys(fields).filter(code => !matches.has(code) && code !== "text" && code !== "items"),
    ...["text", "items"].filter(code => Object.hasOwn(fields, code) && !matches.has(code))]
  const ordered = Object.fromEntries(keys.map(code => [code, fields[code]]))
  return { type: "object" as const, properties: ordered, required: keys, additionalProperties: false }
}

export function parseImageFields(text: string, schema: unknown, matches: FieldMatches, documentText = "") {
  const { properties } = definition.parse(schema)
  const values = z.record(z.unknown()).parse(JSON.parse(text))
  const invalid = new Set<string>()
  const verified = new Map<string, PrintedPair>()
  const confirmedRows = new Map<string, string>()
  const rowKey = (row: PrintedPair) => JSON.stringify([row.label, row.value])
  for (const [code, row] of matches) {
    const record = z.record(z.string()).safeParse(values[code])
    if (!record.success || Object.keys(record.data).length !== 1) continue
    // An OCR model can copy the printed value into the slot intended for an explanation.
    const copy = record.data[row.label] ?? record.data.unverified
    if (copy === row.value || (typeof copy === "string" && decimal(row.value) !== undefined && decimal(copy) === decimal(row.value))) {
      confirmedRows.set(rowKey(row), row.label + ": " + row.value)
    }
  }
  // Reconcile numeric and printed forms only when the document and an independent
  // model field agree on the same row. Preserve an explicit reason for abstaining.
  const corroboratedTotals = fieldsFromTotalsTables([[...confirmedRows.values()]], { properties })
  function scalar(code: string, value: unknown): Scalar {
    if (value === null || value === "") return null
    if (properties[code].type === "boolean") return z.boolean().parse(value)
    const printed = z.string().parse(value)
    if (code === "issuedAt") {
      const date = new Date(printed + "T00:00:00Z")
      if (!/^\d{4}-\d{2}-\d{2}$/.test(printed) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== printed) {
        invalid.add(code)
        return null
      }
    }
    if (properties[code].type !== "number") return printed
    const amount = decimal(printed)
    if (amount === undefined) invalid.add(code)
    return amount ?? null
  }
  const entries: [string, ImageFieldValues[string]][] = []
  for (const [code, field] of Object.entries(properties)) {
    if (!Object.hasOwn(values, code)) throw new Error("Missing field in the model response: " + code)
    let value = values[code]
    if (field.type === "array") {
      const rows = z.array(z.record(z.unknown())).parse(value).map(row => Object.fromEntries(
        Object.entries(row).filter(([key]) => Object.hasOwn(properties, key) && properties[key].type !== "array")
          .map(([key, cell]) => [key, scalar(key, cell)])
      ))
      entries.push([code, rows])
      continue
    }
    const pair = matches.get(code)
    if (pair) {
      const record = z.record(z.string()).safeParse(value)
      const copy = record.success ? record.data.unverified : undefined
      const explicitObjection = copy !== undefined && copy !== pair.value && decimal(copy) === undefined
      if (confirmedRows.has(rowKey(pair)) && !explicitObjection) {
        value = pair.value
        verified.set(code, pair)
      } else if (value !== null) { invalid.add(code); value = null }
    } else if (typeof value === "string" && Object.hasOwn(corroboratedTotals, code) && decimal(value) !== undefined) {
      const source = [...matches.values()].find(row => confirmedRows.has(rowKey(row)) && row.value === corroboratedTotals[code])
      if (source) { value = source.value; verified.set(code, source) }
    } else if (value !== null && requiredLabel(field.description)) {
      const evidence = z.object({ quote: z.string(), value: z.string().min(1) }).safeParse(value)
      const normalize = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase()
      const label = requiredLabel(field.description)!
      if (evidence.success && words(evidence.data.quote).includes(label.toLowerCase()) &&
          normalize(evidence.data.quote).includes(normalize(evidence.data.value)) &&
          (!documentText || normalize(documentText).includes(normalize(evidence.data.quote)))) {
        value = evidence.data.value
      } else { invalid.add(code); value = null }
    }
    entries.push([code, scalar(code, value)])
  }
  return { output: Object.fromEntries(entries), invalid: [...invalid], verifiedFields: Object.fromEntries(verified) }
}
