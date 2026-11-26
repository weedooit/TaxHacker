import type { InvoicePage } from "../attachments"
import { readOcrPages } from "../ocr"
import { ChatOpenAI } from "@langchain/openai"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"
import { ChatMistralAI } from "@langchain/mistralai"
import { BaseMessage, HumanMessage } from "@langchain/core/messages"

const MAX_CHAT_PAGES = 4

export type LLMProvider = "openai" | "google" | "mistral" | "openai_compatible" | "multipart_ocr"

export interface LLMConfig {
  provider: LLMProvider
  apiKey: string
  model: string
  baseUrl?: string
  custom?: boolean
}

export interface LLMSettings {
  providers: LLMConfig[]
}

export interface LLMRequest {
  prompt: string
  schema?: Record<string, unknown>
  attachments?: any[]
  invoicePages?: InvoicePage[]
  keepModelText?: boolean
}

export interface LLMResponse {
  output: Record<string, string>
  modelText?: string
  pages?: string[]
  modelId?: string
  tokensUsed?: number
  provider: LLMProvider
  error?: string
}

async function requestLLMUnified(config: LLMConfig, req: LLMRequest): Promise<LLMResponse> {
  try {
    if (config.provider === "multipart_ocr") {
      const page = await readOcrPages(config, req.invoicePages ?? (req.attachments ?? []).map(att => async () => att))
      return { provider: config.provider, modelId: config.model, modelText: page.text, pages: page.pages, output: page.fields }
    }
    const temperature = 0
    let model: any
    if (config.provider === "openai") {
      model = new ChatOpenAI({
        apiKey: config.apiKey,
        model: config.model,
        temperature: temperature,
      })
    } else if (config.provider === "google") {
      model = new ChatGoogleGenerativeAI({
        apiKey: config.apiKey,
        model: config.model,
        temperature: temperature,
      })
    } else if (config.provider === "mistral") {
      model = new ChatMistralAI({
        apiKey: config.apiKey,
        model: config.model,
        temperature: temperature,
      })
    } else if (config.provider === "openai_compatible") {
      model = new ChatOpenAI({
        apiKey: config.apiKey || "not-needed",
        model: config.model,
        temperature: temperature,
        configuration: {
          baseURL: config.baseUrl?.trim(),
        },
      })
    } else {
      return {
        output: {},
        provider: config.provider,
        error: "Unknown provider",
      }
    }

    let message_content: any = [{ type: "text", text: req.prompt }]
    const attachments = req.invoicePages
      ? await Promise.all(req.invoicePages.slice(0, MAX_CHAT_PAGES).map(load => load()))
      : req.attachments
    if (attachments?.length) {
      const images = attachments.map((att) => ({
        type: "image_url",
        image_url: {
          url: `data:${att.contentType};base64,${att.base64}`,
        },
      }))
      message_content.push(...images)
    }
    const messages: BaseMessage[] = [new HumanMessage({ content: message_content })]

    let response: any
    let modelText: string | undefined
    if (config.provider === "openai_compatible") {
      const raw = await model.invoke(messages)
      const text = typeof raw.content === "string" ? raw.content : raw.content.map((c: any) => c.text || "").join("")
      if (config.custom && req.keepModelText) {
        let output = {}
        try {
          const parsed = JSON.parse(text.replace(/```(?:json)?\s*/g, "").trim())
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) output = parsed
        } catch {
          // An OCR-only model can return a complete transcription as plain text.
        }
        return { output, modelText: text, modelId: config.model, provider: config.provider }
      }
      modelText = text
      response = JSON.parse(text.replace(/```(?:json)?\s*/g, "").trim())
    } else {
      const structuredModel = model.withStructuredOutput(req.schema, { name: "transaction", includeRaw: true })
      const { parsed, raw } = await structuredModel.invoke(messages)
      if (!parsed) throw new Error("The model returned invalid structured output")
      response = parsed
      const args = raw?.additional_kwargs?.tool_calls?.[0]?.function?.arguments
      if (typeof args === "string") modelText = args
      else if (typeof raw?.content === "string" && raw.content) modelText = raw.content
      else if (raw?.tool_calls?.[0]?.args) modelText = JSON.stringify(raw.tool_calls[0].args)
      else if (Array.isArray(raw?.content)) modelText = JSON.stringify(raw.content)
    }

    return {
      output: response,
      modelText: req.keepModelText ? modelText : undefined,
      modelId: config.model,
      provider: config.provider,
    }
  } catch (error: any) {
    return {
      output: {},
      provider: config.provider,
      error: error instanceof Error ? error.message : `${config.provider} request failed`,
    }
  }
}

export async function requestLLM(settings: LLMSettings, req: LLMRequest): Promise<LLMResponse> {
  for (const config of settings.providers) {
    if (!config.model) {
      console.info("Skipping provider:", config.provider, "(no model)")
      continue
    }
    if (config.provider === "openai_compatible" || config.provider === "multipart_ocr" ? !config.baseUrl : !config.apiKey) {
      console.info("Skipping provider:", config.provider, "(not configured)")
      continue
    }
    console.info("Use provider:", config.provider)

    const response = await requestLLMUnified(config, req)

    if (!response.error) {
      return response
    } else {
      console.error(response.error)
    }
  }

  return {
    output: {},
    provider: settings.providers[0]?.provider || "openai",
    error: "All LLM providers failed or are not configured",
  }
}
