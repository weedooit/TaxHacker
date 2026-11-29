import { afterEach, expect, it, vi } from "vitest"
import { requestLLM, type LLMConfig } from "../ai/providers/llmProvider"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@langchain/openai", () => ({ ChatOpenAI: class { invoke = invoke } }))
afterEach(() => vi.resetAllMocks())

const provider: LLMConfig = { id: "local", model: "reader", provider: "openai_compatible", baseUrl: "http://example.invalid/v1", apiKey: "" }
const content = "Invoice N°\nVAT 2.500 TND\nFiscal stamp 1.000 TND\nTotal 15.500 TND"
const raw = JSON.stringify({
  text: content, pages: [{ ocr: { blocks: [
    { label: "text", content, status: "ok" }, { label: "table", content: "Booking R-42", status: "ok" },
  ] } }],
})
const schema = { properties: {
  total: { type: "number", description: "Read the payable amount." },
  vat: { type: "number", description: "Read VAT." },
  timbre_imprime: { type: "string", description: "Copy the printed stamp." },
  booking: { type: "string", description: "Copy the booking code." },
  numero_de_factur: { type: "string", description: "Read the issuer invoice ID." },
} }

it("reuses only the selected reader's blocks and groups the current missing fields in one text call", async () => {
  const loadPages = vi.fn()
  const promptForFields = vi.fn(() => "Copy the booking code from the current Settings prompt.")
  invoke.mockResolvedValueOnce({ content: JSON.stringify({
    booking: { value: "R-42", block: 1, quote: "Booking R-42" },
    numero_de_factur: { value: "R-42", block: 1, quote: "Booking R-42" },
    total: { value: "1.000", block: 0, quote: "Fiscal stamp 1.000 TND" },
  }) })
  const r = await requestLLM({ providers: [provider] }, {
    prompt: "Invoice fields", schema, keepModelText: true, loadPages, promptForFields,
    savedReading: { model: "reader", providerId: "local", text: raw },
  }, true)
  expect(loadPages).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(promptForFields).toHaveBeenCalledWith(["booking", "numero_de_factur"])
  expect(invoke.mock.calls[0][0][0].content).toContain("current Settings prompt")
  expect(r.output).toEqual({ total: "15.500", vat: "2.500", timbre_imprime: "1.000", booking: "R-42" })
  expect(r.modelText).toBe(raw)
})

it("reads the document when the selected provider changes and uses the new blocks", async () => {
  const loadPages = vi.fn(async () => [async () => ({ filename: "page.png", base64: "AA==", contentType: "image/png" })])
  invoke.mockResolvedValueOnce({ content: raw }).mockResolvedValueOnce({ content: '{"booking":null,"numero_de_factur":null}' })
  const r = await requestLLM({ providers: [provider] }, {
    prompt: "Invoice fields", schema, keepModelText: true, loadPages,
    savedReading: { model: "reader", providerId: "other", text: raw },
  }, true)
  expect(loadPages).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(r.output.total).toBe("15.500")
})

it("does not call a model when the blocks already contain every requested field", async () => {
  const r = await requestLLM({ providers: [provider] }, {
    prompt: "", schema: { properties: { total: schema.properties.total } }, keepModelText: true,
    savedReading: { model: "reader", providerId: "local", text: raw },
  }, true)
  expect(invoke).not.toHaveBeenCalled()
  expect(r.output.total).toBe("15.500")
})

it("keeps only the requested identifier column when a reader returns a whole table row", async () => {
  const saved = JSON.parse(raw)
  saved.pages[0].ocr.blocks[1].content = "<table><tr><th>LOT</th><th>Manifest</th></tr><tr><td>007-84</td><td>215</td></tr></table>"
  invoke.mockResolvedValueOnce({ content: '{"custom_booking":"007-84 215"}' })
  const r = await requestLLM({ providers: [provider] }, {
    prompt: "", keepModelText: true, savedReading: { model: "reader", providerId: "local", text: JSON.stringify(saved) },
    schema: { properties: { custom_booking: { type: "string", description: "Copy the LOT identifier from the table." } } },
  }, true)
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(r.output).toEqual({ custom_booking: "007-84" })
})
