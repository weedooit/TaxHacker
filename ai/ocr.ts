import { invoiceTotals, type OcrBlock } from "./ocr-invoice-totals"
import type { InvoicePage } from "./attachments"
import type { LLMConfig } from "./providers/llmProvider"

export async function readOcrPages(config: LLMConfig, attachments: InvoicePage[], signal?: AbortSignal) {
  if (!attachments.length) throw new Error("No page image is available for OCR")
  const texts: string[] = []
  const pages: string[] = []
  const blocks: OcrBlock[][] = []
  for (const load of attachments) {
    const attachment = await load()
    const form = new FormData()
    const bytes = Uint8Array.from(Buffer.from(attachment.base64, "base64"))
    form.append("model", config.model)
    form.append("file", new Blob([bytes], { type: attachment.contentType }), "page")
    const response = await fetch(config.baseUrl!.replace(/\/$/, "") + "/ocr", {
      method: "POST",
      headers: { "X-OCR-Model": config.model, ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) },
      body: form,
      redirect: "error",
      signal: signal ?? AbortSignal.timeout(120000),
      cache: "no-store",
    })
    if (!response.ok) throw new Error(`OCR request failed (HTTP ${response.status}, page ${texts.length + 1})`)
    const raw = await response.text()
    const page = JSON.parse(raw)
    if (!Array.isArray(page.results) || !page.results.every((r: { text?: unknown }) => typeof r?.text === "string")) {
      throw new Error("OCR endpoint returned an unexpected page format")
    }
    blocks.push(page.results)
    pages.push(raw)
    texts.push(page.results.map((r: { text: string }) => r.text).join("\n"))
  }
  return { text: texts.join("\n\n"), pages, fields: invoiceTotals(blocks) }
}
