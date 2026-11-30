import type { LLMConfig } from "@/ai/providers/llmProvider"
import { isCustomProvider, providerMeta, PROVIDERS } from "./llm-providers"

export type AnalysisModelOption = { id: string; name: string; model: string }
export type ProviderDraft = { model: string; baseUrl: string; format: string; apiKey: string; maxOutputTokens?: string }

export function parseOutputTokenLimit(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) return undefined
  const tokens = Number(value)
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined
}

export function providerConfig(settings: Record<string, string>, id: string): LLMConfig | undefined {
  const meta = providerMeta(id)
  if (!meta) return
  const custom = isCustomProvider(id)
  const format = settings[id + "_format"]
  if (custom && format !== "chat" && format !== "ocr" && format !== "vision_json") return
  return {
    id,
    provider: custom ? (format === "ocr" ? "multipart_ocr" : "openai_compatible") : id as LLMConfig["provider"],
    model: settings[meta.modelName] || meta.defaultModelName,
    apiKey: settings[meta.apiKeyName] || "",
    baseUrl: meta.baseUrlName ? settings[meta.baseUrlName] || meta.defaultBaseUrl : undefined,
    custom,
    imageFields: custom && format === "vision_json",
    maxOutputTokens: custom && format === "ocr" ? undefined : parseOutputTokenLimit(settings[id + "_max_output_tokens"]),
  }
}

export function isConfigured(config: LLMConfig) {
  return Boolean(config.model && (config.provider === "openai_compatible" || config.provider === "multipart_ocr" ? config.baseUrl : config.apiKey))
}

export function activeAnalysisModels(settings: Record<string, string>) {
  const order = settings.llm_providers ?? PROVIDERS.map(meta => meta.key).join(",")
  return [...new Set(order.split(",").map(id => id.trim()))].flatMap(id => {
    if (settings[id + "_enabled"] === "false") return []
    const config = providerConfig(settings, id)
    if (!config || !isConfigured(config)) return []
    return [{ id, name: settings[id + "_label"] || providerMeta(id)!.label, config }]
  })
}

export function selectAnalysisProviders(settings: Record<string, string>, selectedId?: string) {
  const active = activeAnalysisModels(settings)
  if (selectedId === undefined) return active.map(entry => entry.config)
  const selected = active.find(entry => entry.id === selectedId)
  if (!selected) throw new Error("This model is no longer active or configured. Refresh the model list.")
  return [selected.config]
}

export function modelForSavedReading(settings: Record<string, string>, reading: { model: string; providerId?: string }) {
  const matches = activeAnalysisModels(settings).filter(({ id, config }) =>
    config.provider === "openai_compatible" && config.model === reading.model && (!reading.providerId || id === reading.providerId)
  )
  return matches.length === 1 ? matches[0].config : undefined
}
