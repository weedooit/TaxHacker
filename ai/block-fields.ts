import type { readBlockDocument } from "../lib/model-reading"
import { DomUtils, parseDocument } from "htmlparser2"
import { z } from "zod"
import { fieldsFromTotalsTables, fieldsFromTranscription, printedStampCode, printedStampInReading } from "./transcription-fields"
import { decimal } from "./ocr-invoice-totals"
import { asksForIdentifier, supportedValue } from "./prompt-fields"

type Document = NonNullable<ReturnType<typeof readBlockDocument>>
const fieldsSchema = z.record(z.object({ type: z.string(), description: z.string().optional() }).passthrough())
const answerSchema = z.object({ value: z.union([z.string(), z.boolean()]), block: z.number().int().nonnegative(), quote: z.string().trim().min(1) })
const normalize = (text: string) => text.replace(/<\/?(?:tr|td|th|table|tbody|thead|br)\b[^>]*>/gi, " ").replace(/\s+/g, " ").trim()

function tableRows(table: string) {
  return DomUtils.findAll(el => el.name === "tr", parseDocument(table).children).map(row =>
    DomUtils.getChildren(row).filter(cell => "name" in cell && (cell.name === "td" || cell.name === "th"))
  )
}

function monetaryRows(table: string) {
  return tableRows(table).map(row => {
    // A note spanning several rows can sit alongside the totals panel.
    const cells = row.filter(cell => !("attribs" in cell) || Number(cell.attribs.rowspan || 1) === 1)
      .map(cell => DomUtils.textContent(cell).replace(/\s+/g, " ").trim()).filter(Boolean)
    if (cells.length > 2 && !(cells.length === 3 && cells.slice(1).some(cell => /^[A-Z]{2,3}$/.test(cell)))) return ""
    return cells.join(" ")
  })
}

// Compare monetary values independently of the number of printed trailing zeroes.
function amountKey(value: string) {
  return decimal(value)?.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")
}

function combinedTaxValues(rows: string[]) {
  const amounts = new Set<string>()
  for (const row of rows) {
    const match = row.trim().match(/^(?:total\s+(?:des\s+)?tax(?:es)?|tax(?:es)?\s+total)\s*[:=]?\s+(.+)$/i)
    const amount = match && amountKey(match[1])
    if (amount) amounts.add(amount)
  }
  return amounts
}

// The SDK represents tables as HTML. Tie an identifier to its actual column,
// even if the reader repeats the entire row as the proposed answer.
function identifierColumn(table: string, instruction: string) {
  const labels = new Set(instruction.match(/\b[A-Z]{2,}\b/g))
  if (!labels.size) return
  const grid = tableRows(table)
  if (!grid.length || grid.some(row => row.length !== grid[0].length || row.some(cell =>
    "attribs" in cell && (Number(cell.attribs.colspan || 1) !== 1 || Number(cell.attribs.rowspan || 1) !== 1)
  ))) return
  const columns = grid[0].map((cell, i) => labels.has(DomUtils.textContent(cell).trim()) ? i : -1).filter(i => i >= 0)
  if (columns.length !== 1) return
  return grid.slice(1).map(row => DomUtils.textContent(row[columns[0]]).trim()).filter(Boolean)
}

export async function fieldsFromBlocks(
  document: Document, schema: Record<string, unknown> | undefined,
  call: (codes: string[], data: string) => Promise<string>
) {
  const output = fieldsFromTranscription(document.text, schema)
  const tables = document.blocks.filter(block => block.label === "table").map(block => monetaryRows(block.content))
  const summary = fieldsFromTotalsTables(tables, schema)
  for (const [key, value] of Object.entries(summary)) {
    if (!(key in output) || key === "vat" || key === "tva_imprimee" || key === "currencyCode") output[key] = value
  }
  const properties = fieldsSchema.parse(schema?.properties ?? {})
  if (properties.text) output.text = document.text
  const remaining = Object.entries(properties).filter(([code, field]) =>
    field.description?.trim() && ["string", "number", "boolean"].includes(field.type) && !Object.hasOwn(output, code)
  )
  if (!remaining.length) return { output }
  const combinedTaxes = combinedTaxValues([...tables.flat(), ...document.text.split(/\r?\n/)])
  const blocks = document.blocks.map((b, block) => ({ block, ...b }))
  const warning = "Some fields could not be verified against the OCR blocks. Review the original model output."
  try {
    const response = await call(remaining.map(([code]) => code), JSON.stringify(blocks))
    const answers = z.record(z.unknown()).parse(JSON.parse(response.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")))
    let incomplete = false
    for (const [code, field] of remaining) {
      const entry = answers[code]
      if (entry === null) continue
      // Compatible endpoints may return a plain value. Accept it only if the
      // original block independently contains it and identifies its context.
      const candidate = answerSchema.safeParse(entry)
      const literal = typeof entry === "string" && entry.trim() ? normalize(entry) : undefined
      const matches = literal ? blocks.filter(b => normalize(b.content).includes(literal)) : []
      const source = candidate.success ? blocks[candidate.data.block] : matches.length === 1 ? matches[0] : undefined
      if (!source) {
        incomplete = true
        continue
      }
      const evidence = candidate.success ? normalize(candidate.data.quote) : normalize(source.content)
      if (!evidence || !normalize(source.content).includes(evidence)) {
        incomplete = true
        continue
      }
      let value = candidate.success ? candidate.data.value : literal
      const promptField = { code, type: field.type, llm_prompt: field.description ?? null }
      if (source.label === "table" && asksForIdentifier(promptField) && typeof value === "string") {
        const column = identifierColumn(source.content, field.description ?? "")
        if (column) {
          const proposed = value
          const hits = [...new Set(column.filter(id => proposed === id || proposed.startsWith(id + " ")))]
          if (hits.length !== 1) continue
          value = hits[0]
        } else if (/\s/.test(value)) continue
      }
      // A freight reference does not identify the invoice, even if both occur on this page.
      if (code === "numero_de_factur" && !/(?:facture|invoice|avoir|credit note|فاتورة)/iu.test(evidence)) continue
      if ((code === printedStampCode || code === "fiscal_timbre") && value !== printedStampInReading(document.text)) continue
      // Without an independently extracted VAT charge, the combined tax total cannot attest to VAT.
      if ((code === "vat" || code === "tva_imprimee") && typeof value === "string" && combinedTaxes.has(amountKey(value) ?? "")) continue
      if (code === "fodec_imprime" && !/\bFODEC\b/i.test(evidence)) continue
      if ((code === "vat_rate" || code === "taux_tva_imprime") && !/[%٪]/u.test(evidence)) continue
      if (code === "issuedAt" && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) continue
      if (typeof value === "string" && /\d/.test(value) && !normalize(value).includes(" ") && !evidence.includes(value) && code !== "issuedAt") continue
      const checked = supportedValue(promptField, value, evidence)
      if (checked !== undefined) output[code] = checked
    }
    return { output, fieldWarning: incomplete ? warning : undefined }
  } catch {
    return { output, fieldWarning: warning }
  }
}
