import { prisma } from "@/lib/db"
import { isCustomProvider, providerMeta, PROVIDERS } from "@/lib/llm-providers"
import { cache } from "react"
import type { LLMProvider, LLMSettings } from "@/ai/providers/llmProvider"

export type SettingsMap = Record<string, string>

/**
 * Helper to extract LLM provider settings from SettingsMap.
 */
export function getLLMSettings(settings: SettingsMap): LLMSettings {
  const priorities = (settings.llm_providers ?? "openai,google,mistral,openai_compatible").split(",").map(p => p.trim()).filter(Boolean)

  const providers = priorities.map((provider) => {
    if (isCustomProvider(provider)) {
      const meta = providerMeta(provider)!
      const format = settings[provider + "_format"]
      if (format !== "chat" && format !== "ocr") return null
      return {
        provider: (format === "ocr" ? "multipart_ocr" : "openai_compatible") as LLMProvider,
        apiKey: settings[meta.apiKeyName] || "", model: settings[meta.modelName] || "",
        baseUrl: settings[meta.baseUrlName!] || "", custom: true,
      }
    }
    if (provider === "openai") {
      return {
        provider: provider as LLMProvider,
        apiKey: settings.openai_api_key || "",
        model: settings.openai_model_name || PROVIDERS[0]['defaultModelName'],
      }
    }
    if (provider === "google") {
      return {
        provider: provider as LLMProvider,
        apiKey: settings.google_api_key || "",
        model: settings.google_model_name || PROVIDERS[1]['defaultModelName'],
      }
    }
    if (provider === "mistral") {
      return {
        provider: provider as LLMProvider,
        apiKey: settings.mistral_api_key || "",
        model: settings.mistral_model_name || PROVIDERS[2]['defaultModelName'],
      }
    }
    if (provider === "openai_compatible") {
      const providerMeta = PROVIDERS.find(p => p.key === "openai_compatible")
      return {
        provider: provider as LLMProvider,
        apiKey: settings.openai_compatible_api_key || "",
        model: settings.openai_compatible_model_name || "",
        baseUrl: settings.openai_compatible_base_url || providerMeta?.defaultBaseUrl || "",
      }
    }
    return null
  }).filter((provider): provider is NonNullable<typeof provider> => provider !== null)

  return {
    providers,
  }
}

export const getSettings = cache(async (userId: string, includeCustomKeys = false): Promise<SettingsMap> => {
  const settings = await prisma.setting.findMany({
    where: {
      userId,
      NOT: [
        { code: { startsWith: "invoice_model_" } },
        ...(includeCustomKeys ? [] : [{ code: { startsWith: "custom_", endsWith: "_api_key" } }]),
      ],
    },
  })

  return settings.reduce((acc, setting) => {
    acc[setting.code] = setting.value || ""
    return acc
  }, {} as SettingsMap)
})

export const updateSettings = cache(async (userId: string, code: string, value: string | undefined) => {
  return await prisma.setting.upsert({
    where: { userId_code: { code, userId } },
    update: { value },
    create: {
      code,
      value,
      name: code,
      userId,
    },
  })
})
