import "server-only"

import { ActionState } from "@/lib/actions"
import { updateFile } from "@/models/files"
import { getLLMSettings, getSettings } from "@/models/settings"
import { prisma } from "@/lib/db"
import type { ModelReading } from "@/lib/model-reading"
import type { InvoicePage } from "./attachments"
import { requestLLM } from "./providers/llmProvider"

export type AnalysisResult = {
  output: Record<string, string>
  tokensUsed: number
  reading?: ModelReading
}

export async function analyzeTransaction(
  prompt: string,
  schema: Record<string, unknown>,
  invoicePages: InvoicePage[],
  fileId: string,
  userId: string
): Promise<ActionState<AnalysisResult>> {
  const settings = await getSettings(userId, true)
  const llmSettings = getLLMSettings(settings)

  try {
    const response = await requestLLM(llmSettings, {
      prompt,
      schema,
      invoicePages,
      keepModelText: true,
    })

    if (response.error) {
      throw new Error(response.error)
    }

    const result = response.output
    const tokensUsed = response.tokensUsed || 0

    const reading = typeof response.modelText === "string" && response.modelId
      ? { model: response.modelId, text: response.modelText, pages: response.pages }
      : undefined
    if (reading) {
      await saveModelReading(fileId, userId, reading, Object.keys(result).length ? result : undefined)
    } else {
      await updateFile(fileId, userId, { cachedParseResult: result })
    }

    return {
      success: true,
      data: {
        output: result,
        tokensUsed: tokensUsed,
        reading,
      },
    }
  } catch (error) {
    console.error("AI Analysis error:", error)
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to analyze invoice",
    }
  }
}

async function saveModelReading(id: string, userId: string, reading: ModelReading, fields?: Record<string, string>) {
  // Update the transcription and any extracted fields together, preserving unrelated upload metadata.
  await prisma.$executeRaw`
    UPDATE "files" SET metadata = CASE
      WHEN metadata IS NULL OR jsonb_typeof(metadata) IN ('null', 'object')
      THEN jsonb_set(COALESCE(NULLIF(metadata, 'null'::jsonb), '{}'::jsonb), '{modelReading}', ${JSON.stringify(reading)}::jsonb)
      ELSE jsonb_build_object('originalMetadata', metadata, 'modelReading', ${JSON.stringify(reading)}::jsonb) END,
      cached_parse_result = CASE WHEN ${Boolean(reading.pages)} THEN
        (CASE WHEN jsonb_typeof(cached_parse_result) = 'object' THEN cached_parse_result ELSE '{}'::jsonb END)
        || ${JSON.stringify(fields ?? {})}::jsonb
      ELSE COALESCE(${fields ? JSON.stringify(fields) : null}::jsonb, cached_parse_result) END
    WHERE id = ${id}::uuid AND user_id = ${userId}::uuid
  `
}
