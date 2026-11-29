import { z } from "zod"

const verifiedFieldSchema = z.record(z.object({ label: z.string(), value: z.string() }))
export type VerifiedFields = z.infer<typeof verifiedFieldSchema>

export type ModelReading = { model: string; providerId?: string; text: string; pages?: string[]; imageFields?: boolean; verifiedFields?: VerifiedFields }

export function savedModelReading(metadata: unknown): ModelReading | null {
  if (!metadata || typeof metadata !== "object" || !("modelReading" in metadata)) return null
  const reading = metadata.modelReading
  if (!reading || typeof reading !== "object" || !("model" in reading) || !("text" in reading)) return null
  if (typeof reading.model !== "string" || typeof reading.text !== "string") return null
  const pages = "pages" in reading && Array.isArray(reading.pages) && reading.pages.every((p) => typeof p === "string")
    ? reading.pages as string[] : undefined
  const providerId = "providerId" in reading && typeof reading.providerId === "string" ? reading.providerId : undefined
  const verified = verifiedFieldSchema.safeParse("verifiedFields" in reading ? reading.verifiedFields : undefined)
  return { verifiedFields: verified.success ? verified.data : undefined, model: reading.model, providerId, text: reading.text, pages, imageFields: "imageFields" in reading && reading.imageFields === true }
}

const documentSchema = z.object({
  text: z.string().min(1),
  pages: z.array(z.object({
    ocr: z.object({ blocks: z.array(z.object({
      label: z.string(), content: z.string(), status: z.enum(["ok", "skipped_no_vlm", "skipped_seal"]),
    })).min(1) }),
  })).min(1),
})

export function readBlockDocument(raw: string) {
  try {
    const doc = documentSchema.parse(JSON.parse(raw))
    const blocks = doc.pages.flatMap(page => page.ocr.blocks.filter(b => b.status === "ok" && b.content.trim())
      .map(({ label, content }) => ({ label, content })))
    if (blocks.length && doc.text.trim()) return { text: doc.text, blocks }
  } catch {
    // Plain readings and incomplete SDK responses cannot be reused as block documents.
  }
}
