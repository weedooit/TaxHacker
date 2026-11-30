import { afterEach, expect, it, vi } from "vitest"
import { requestLLM } from "@/ai/providers/llmProvider"

const { invoke, clientOptions } = vi.hoisted(() => ({ invoke: vi.fn(), clientOptions: vi.fn() }))
vi.mock("@langchain/openai", () => ({
  ChatOpenAI: class {
    constructor(options: unknown) { clientOptions(options) }
    invoke = invoke
  },
}))
afterEach(() => vi.resetAllMocks())

it("uses the selected vision model's original text and the current extra-field prompt during normal analysis", async () => {
  const text = "Invoice A-14\nReservation: R-987\nTotal 99.000 TND"
  invoke
    .mockResolvedValueOnce({ content: text })
    .mockResolvedValueOnce({ content: '{"new_setting":"R-987"}' })
    .mockResolvedValueOnce({ content: '{"supported":true}' })
  const response = await requestLLM(
    {
      providers: [
        {
          id: "demo",
          provider: "openai_compatible",
          baseUrl: "http://localhost/v1",
          model: "vision",
          custom: true,
          apiKey: "",
        },
      ],
    },
    {
      keepModelText: true,
      invoicePages: [async () => ({ filename: "example.png", contentType: "image/png", base64: "AA==" })],
      prompt: "User's original instructions",
      schema: { properties: { new_setting: {}, total: {}, text: {} } },
      promptFields: [{ code: "new_setting", type: "string", llm_prompt: "Copy the reservation identifier." }],
    },
    true
  )
  expect(response).toMatchObject({
    output: { new_setting: "R-987", total: "99.000" },
    modelText: text,
    modelId: "vision",
    providerId: "demo",
  })
  expect(invoke.mock.calls[0][0][0].content).toBe("User's original instructions")
  expect(invoke.mock.calls[1][0][1].content).toContain("Copy the reservation identifier.")
  expect(invoke.mock.calls[1][0][1].content).toContain(text)
})

it("sends the configured output token limit on the first invoice reading", async () => {
  invoke.mockResolvedValueOnce({ content: '{"vat":"20.00","total":"120.00"}' })
  const response = await requestLLM({
    providers: [{ provider: "openai_compatible", baseUrl: "http://example.invalid/v1", model: "vision", custom: true, apiKey: "test", maxOutputTokens: 2048 }],
  }, {
    keepModelText: true, prompt: "Read the invoice", schema: { properties: { vat: {}, total: {} } },
    attachments: [{ contentType: "image/png", base64: "AA==" }],
  }, true)
  expect(clientOptions).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 2048 }))
  expect(response.output).toMatchObject({ vat: "20.00", total: "120.00" })
})
