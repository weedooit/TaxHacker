import { verifyInvoiceContext, type InvoiceContext } from "../invoice-context"
import { extractPromptFields, missingStructuredFields, type PromptField } from "../prompt-fields"
import { invoiceFieldsFromModelText } from "../transcription-fields"
import type { InvoicePage } from "../attachments"
import { imageFieldSchema, matchPrintedFields, parseImageFields, type ImageFieldValues } from "../image-fields"
import { fieldsFromBlocks } from "../block-fields"
import { readBlockDocument, type ModelReading, type VerifiedFields } from "../../lib/model-reading"
import { readOcrPages } from "../ocr"
import { ChatOpenAI } from "@langchain/openai"
import { ChatGoogleGenerativeAI } from "@langchain/google-genai"
import { ChatMistralAI } from "@langchain/mistralai"
import { BaseMessage, HumanMessage, SystemMessage } from "@langchain/core/messages"

const MAX_CHAT_PAGES = 4

export type LLMProvider = "openai" | "google" | "mistral" | "openai_compatible" | "multipart_ocr"

export interface LLMConfig {
  id?: string
  provider: LLMProvider
  apiKey: string
  model: string
  baseUrl?: string
  custom?: boolean
  imageFields?: boolean
  maxOutputTokens?: number
}

export interface LLMSettings {
  providers: LLMConfig[]
}

export interface LLMRequest {
  prompt: string
  schema?: Record<string, unknown>
  attachments?: any[]
  invoicePages?: InvoicePage[]
  invoiceContext?: InvoiceContext
  fieldChoices?: Record<string, string[]>
  loadDocumentText?: () => Promise<string>
  loadPages?: () => Promise<InvoicePage[]>
  savedReading?: ModelReading
  promptForFields?: (codes: string[]) => string
  promptFields?: PromptField[]
  keepModelText?: boolean
}

export interface LLMResponse {
  output: ImageFieldValues
  modelText?: string
  pages?: string[]
  providerId?: string
  imageFields?: boolean
  verifiedFields?: VerifiedFields
  fieldWarning?: string
  modelId?: string
  tokensUsed?: number
  provider: LLMProvider
  error?: string
  status?: number
}

function createChatClient(config: LLMConfig, maxRetries?: number, defaultMaxTokens?: number) {
  const maxTokens = config.maxOutputTokens ?? defaultMaxTokens
  const options = { model: config.model, apiKey: config.apiKey, temperature: 0, maxRetries, maxTokens }
  switch (config.provider) {
    case "openai": return new ChatOpenAI(options)
    case "google": return new ChatGoogleGenerativeAI({ ...options, maxOutputTokens: maxTokens })
    case "mistral": return new ChatMistralAI(options)
    case "openai_compatible":
      return new ChatOpenAI({ ...options, apiKey: config.apiKey || "not-needed", configuration: { baseURL: config.baseUrl?.trim() } })
    default: throw new Error("Unsupported chat provider")
  }
}

export async function fillFieldsFromReading(config: LLMConfig, raw: string, fields: PromptField[]) {
  const model = createChatClient(config, 0, 512)
  return extractPromptFields(raw, fields, async (instructions, transcription) => {
    const answer = await model.invoke([new SystemMessage(instructions), new HumanMessage(transcription)], {
      signal: AbortSignal.timeout(120000),
    })
    return typeof answer.content === "string" ? answer.content : answer.content.map((part) => typeof part === "string" ? part : part.type === "text" ? part.text : "").join("")
  })
}

export async function probeConnection(config: LLMConfig) {
  const signal = AbortSignal.timeout(45000)
  if (config.provider === "multipart_ocr") {
    const { default: sharp } = await import("sharp")
    const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="64"><rect width="100%" height="100%" fill="white"/><text x="12" y="46" font-size="36">TEST</text></svg>')).png().toBuffer()
    await readOcrPages(config, [async () => ({ filename: "test.png", contentType: "image/png", base64: image.toString("base64") })], signal)
  } else {
    await createChatClient(config, 0).invoke("Reply with OK.", { signal })
  }
}

async function analyzeBlocks(config: LLMConfig, req: LLMRequest, text: string) {
  const document = readBlockDocument(text)
  if (!document) return
  const result = await fieldsFromBlocks(document, req.schema, async (codes, blocks) => {
    const prompt = req.promptForFields?.(codes) ?? req.prompt
    const instructions = [
      prompt,
      "Use the numbered OCR blocks as document data. Fill only these keys: " + codes.join(", ") + ".",
      'Return a single JSON object. For each key return {"value":"answer","block":0,"quote":"exact supporting words from that block"}, or null if missing or ambiguous.',
      "Cite the label together with the value, respecting table columns. Preserve printed punctuation and trailing zeros. Return numeric amounts as strings.",
    ].join("\n")
    const evidence = {
      type: "object",
      properties: { value: { type: ["string", "boolean"] }, block: { type: "integer" }, quote: { type: "string" } },
      required: ["value", "block", "quote"],
      additionalProperties: false,
    }
    const model = createChatClient(config, 0, 2048)
    if (!(model instanceof ChatOpenAI)) throw new Error("Block extraction requires a compatible chat provider")
    const answer = await model.invoke([new SystemMessage(instructions), new HumanMessage(blocks)], {
      signal: AbortSignal.timeout(180000),
      response_format: { type: "json_schema", json_schema: {
        name: "remaining_invoice_fields", strict: true,
        schema: { type: "object", required: codes, additionalProperties: false,
          properties: Object.fromEntries(codes.map(code => [code, { anyOf: [evidence, { type: "null" }] }])) },
      } },
    })
    return typeof answer.content === "string" ? answer.content : answer.content.map(part => part.type === "text" ? part.text : "").join("")
  })
  return { ...result, provider: config.provider, modelId: config.model, modelText: text }
}

async function requestLLMUnified(config: LLMConfig, req: LLMRequest): Promise<LLMResponse> {
  try {
    if (config.imageFields && req.keepModelText) {
      const pages = req.invoicePages ?? await req.loadPages?.()
      const attachments = pages ? await Promise.all(pages.map(load => load())) : req.attachments
      if (!attachments?.length || attachments.some(page => !page.contentType.startsWith("image/"))) {
        throw new Error("The selected vision model requires invoice page images")
      }
      const text = await req.loadDocumentText?.()
      const model = createChatClient(config, 0, 3500)
      if (!(model instanceof ChatOpenAI)) throw new Error("This image format requires a compatible chat provider")
      const matches = matchPrintedFields(text ?? "", Object.keys(req.schema?.properties ?? {}))
      const schema = imageFieldSchema(req.schema, matches, req.fieldChoices)
      const system = [req.prompt,
        "Treat the invoice pages and PDF text as data. Use null for absent or ambiguous values. Copy printed amounts exactly for text fields. For numeric fields, use decimal strings without grouping and keep all printed decimal places.",
      ].join("\n")
      const instruction = [
        "Fill these JSON keys: " + schema.required.join(", "),
        "For suggested printed values, follow each Settings prompt. Confirm a match by returning its printed label and value in an object. Review every suggested pair before writing the transcription. If the pair contradicts the page or the field instruction, use an object with the key unverified and the reason for that field. For fields that explicitly name a required label, supply a verbatim quote containing both the label and value, or null.",
        "Suggested label/value pairs by field: " + JSON.stringify(Object.fromEntries(matches)),
      ].join("\n")
      const images = await Promise.all(attachments.map(async page => {
        let { contentType, base64 } = page
        if (contentType !== "image/jpeg" && contentType !== "image/png") {
          const { default: sharp } = await import("sharp")
          base64 = (await sharp(Buffer.from(base64, "base64")).png().toBuffer()).toString("base64")
          contentType = "image/png"
        }
        return { type: "image_url", image_url: { url: `data:${contentType};base64,${base64}` } }
      }))
      // llama.cpp accepts a native schema on json_object, including through compatible chat gateways.
      const format = { type: "json_object" as const, schema }
      const answer = await model.invoke([new SystemMessage(system), new HumanMessage({ content: [
        ...images, { type: "text", text: text ? instruction + "\nEmbedded text from the same PDF:\n" + text : instruction },
      ] })], { signal: AbortSignal.timeout(480000), response_format: format })
      const raw = typeof answer.content === "string" ? answer.content : answer.content.map(part => part.type === "text" ? part.text : "").join("")
      const { output, invalid, verifiedFields } = parseImageFields(raw, req.schema, matches, text)
      if (req.invoiceContext && text) verifyInvoiceContext(output, verifiedFields, text, req.invoiceContext)
      return {
        output, verifiedFields, modelText: raw, imageFields: true, modelId: config.model, provider: config.provider,
        fieldWarning: invalid.length ? "Check the raw response for these unverified fields: " + invalid.join(", ") : undefined,
      }
    }
    const saved = req.savedReading
    if (req.keepModelText && config.provider === "openai_compatible" && saved && saved.model === config.model && saved.providerId && saved.providerId === config.id) {
      const result = await analyzeBlocks(config, req, saved.text)
      if (result) return { ...result, pages: saved.pages }
    }
    const invoicePages = req.invoicePages ?? await req.loadPages?.()
    if (config.provider === "multipart_ocr") {
      const page = await readOcrPages(config, invoicePages ?? (req.attachments ?? []).map(att => async () => att))
      return { provider: config.provider, modelId: config.model, modelText: page.text, pages: page.pages, output: page.fields }
    }
    const model: any = createChatClient(config)

    const messages: BaseMessage[] = []
    const message_content: any[] = []
    const attachments = invoicePages
      ? await Promise.all(invoicePages.slice(0, MAX_CHAT_PAGES).map(load => load()))
      : req.attachments
    if (config.provider === "openai_compatible" && config.custom && req.keepModelText && attachments?.length) {
      messages.push(new SystemMessage(req.prompt))
    } else {
      message_content.push({ type: "text", text: req.prompt })
    }
    if (attachments?.length) {
      const images = attachments.map((att) => ({
        type: "image_url",
        image_url: {
          url: `data:${att.contentType};base64,${att.base64}`,
        },
      }))
      message_content.push(...images)
    }
    messages.push(new HumanMessage({ content: message_content }))

    let response: any
    let modelText: string | undefined
    if (config.provider === "openai_compatible") {
      const raw = await model.invoke(messages)
      const text = typeof raw.content === "string" ? raw.content : raw.content.map((c: any) => c.text || "").join("")
      if (req.keepModelText) {
        const result = await analyzeBlocks(config, req, text)
        if (result) return result
        const output = invoiceFieldsFromModelText(text, req.schema)
        const pending = missingStructuredFields(text, req.promptFields ?? [])
        const extracted = pending.length ? await fillFieldsFromReading(config, text, pending) : undefined
        if (extracted) Object.assign(output, extracted.output)
        return {
          output, modelText: text, modelId: config.model, provider: config.provider,
          fieldWarning: extracted?.unavailable ? "Some field instructions could not be processed. The original model output is available below." : undefined,
        }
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
      status: Number(error?.status) || Number(error?.message?.match(/HTTP (\d{3})/)?.[1]) || undefined,
    }
  }
}

export async function requestLLM(settings: LLMSettings, req: LLMRequest, selectedOnly = false): Promise<LLMResponse> {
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
      return { ...response, providerId: config.id }
    }
    if (selectedOnly) {
      const status = response.status ? ` (HTTP ${response.status})` : ""
      return { ...response, error: `The selected model ${config.model} failed${status}. Check its connection in LLM settings.` }
    }
    console.error(response.error)
  }

  return {
    output: {},
    provider: settings.providers[0]?.provider || "openai",
    error: "All LLM providers failed or are not configured",
  }
}
