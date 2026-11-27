"use server"

import { promptedCustomFields } from "@/ai/prompt-fields"
import { fillFieldsFromReading } from "@/ai/providers/llmProvider"
import { modelForSavedReading } from "@/lib/analysis-models"
import { getCurrentUser } from "@/lib/auth"
import config from "@/lib/config"
import { savedModelReading } from "@/lib/model-reading"
import { getFields } from "@/models/fields"
import { getFilesByTransactionId } from "@/models/files"
import { getSettings } from "@/models/settings"

export async function previewMissingFields(transactionId: string, fileId: string, codes: string[]) {
  const user = await getCurrentUser()
  if (!config.selfHosted.isEnabled || !Array.isArray(codes)) throw new Error("Invalid request")
  const [files, fields, settings] = await Promise.all([
    getFilesByTransactionId(transactionId, user.id),
    getFields(user.id),
    getSettings(user.id, true),
  ])
  const file = files.find((f) => f.id === fileId)
  const reading = savedModelReading(file?.metadata)
  if (!reading?.text) throw new Error("No saved transcription for this attachment.")
  const model = modelForSavedReading(settings, reading)
  if (!model) throw new Error("Enable the original chat model in LLM settings to use its saved transcription.")
  const requested = promptedCustomFields(fields).filter((f) => codes.includes(f.code))
  return fillFieldsFromReading(model, reading.text, requested)
}
