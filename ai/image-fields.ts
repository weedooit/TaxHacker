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
  return matches
}

function choice(property: string, schema: Record<string, unknown>) {
  return { type: "object", properties: { [property]: schema }, required: [property], additionalProperties: false }
}

export function imageFieldSchema(schema: unknown, matches: FieldMatches) {
  const { properties } = definition.parse(schema)
  const scalar = Object.fromEntries(Object.entries(properties).filter(([, f]) => f.type !== "array").map(
    ([code, field]) => [code, { type: [field.type === "boolean" ? "boolean" : "string", "null"], description: field.description }]
  ))
  const fields: Record<string, unknown> = { ...scalar }
  for (const [code, { label, value }] of matches) {
    if (!Object.hasOwn(scalar, code) || properties[code].type === "boolean" || label === "other") continue
    fields[code] = { description: properties[code].description, anyOf: [
      choice(label, { type: "string", enum: [value] }), choice("other", { type: "string" }), { type: "null" },
    ] }
  }
  if (properties.items?.type === "array") {
    fields.items = {
      type: "array", description: properties.items.description,
      items: { type: "object", properties: scalar, additionalProperties: false },
    }
  }
  return { type: "object" as const, properties: fields, required: Object.keys(fields), additionalProperties: false }
}

export function parseImageFields(text: string, schema: unknown, matches: FieldMatches) {
  const { properties } = definition.parse(schema)
  const values = z.record(z.unknown()).parse(JSON.parse(text))
  const invalid = new Set<string>()
  function scalar(code: string, value: unknown): Scalar {
    if (value === null || value === "") return null
    if (properties[code].type === "boolean") return z.boolean().parse(value)
    const printed = z.string().parse(value)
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
    if (pair && value !== null && typeof value === "object") {
      const record = z.record(z.string()).parse(value)
      const keys = Object.keys(record)
      if (keys.length !== 1 || !(keys[0] === "other" || (keys[0] === pair.label && record[keys[0]] === pair.value))) {
        throw new Error("Invalid printed source returned for " + code)
      }
      value = record[keys[0]]
    }
    entries.push([code, scalar(code, value)])
  }
  return { output: Object.fromEntries(entries), invalid: [...invalid] }
}
