export type ModelReading = { model: string; providerId?: string; text: string; pages?: string[] }

export function savedModelReading(metadata: unknown): ModelReading | null {
  if (!metadata || typeof metadata !== "object" || !("modelReading" in metadata)) return null
  const reading = metadata.modelReading
  if (!reading || typeof reading !== "object" || !("model" in reading) || !("text" in reading)) return null
  if (typeof reading.model !== "string" || typeof reading.text !== "string") return null
  const pages = "pages" in reading && Array.isArray(reading.pages) && reading.pages.every((p) => typeof p === "string")
    ? reading.pages as string[] : undefined
  const providerId = "providerId" in reading && typeof reading.providerId === "string" ? reading.providerId : undefined
  return { model: reading.model, providerId, text: reading.text, pages }
}
