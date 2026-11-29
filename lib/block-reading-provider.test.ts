import { afterEach, expect, it, vi } from "vitest"
import { fieldsFromBlocks } from "../ai/block-fields"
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

const totalsSchema = { properties: {
  vat: schema.properties.vat, total: schema.properties.total,
  tva_imprimee: { type: "string", description: "Printed tax." },
  currencyCode: { type: "string", description: "Billing currency." },
  booking: schema.properties.booking,
} }

it("reads tax and billing currency from a totals table even without a recognizable invoice title", async () => {
  const blocks = [
    { label: "text", content: "USD account and EUR account. Booking R-42" },
    { label: "table", content: "<table><tr><td rowspan='3'>Payment terms</td><td>Subtotal</td><td>81.20</td></tr><tr><td>GST</td><td>0.00</td></tr><tr><td>Grand Total USD</td><td>81.20</td></tr></table>" },
  ]
  const call = vi.fn(async () => '{"vat":"99.11","currencyCode":"EUR","booking":"R-42"}')
  const result = await fieldsFromBlocks({ text: "Supplier statement", blocks }, totalsSchema, call)
  expect(call).toHaveBeenCalledTimes(1)
  expect(call.mock.calls[0]).toEqual([["booking"], expect.any(String)])
  expect(result.output).toEqual({ vat: "0.00", tva_imprimee: "0.00", currencyCode: "USD", total: "81.20", booking: "R-42" })
})

it("keeps the printed comma and scale for a nonzero tax and a currency after the amount", async () => {
  const blocks = [{ label: "table", content: "<table><tr><td>TVA</td><td>17,045</td></tr><tr><td>Total</td><td>240,250 DT</td></tr></table>" }]
  const result = await fieldsFromBlocks({ text: "Relevé", blocks }, totalsSchema, async () => "{}")
  expect(result.output).toEqual({ vat: "17.045", tva_imprimee: "17,045", total: "240.250", currencyCode: "TND" })
})

it("leaves ambiguous tax columns, unrelated currencies and conflicting summaries unresolved", async () => {
  const table = (rows: string[][]) => ({ label: "table", content: "<table>" + rows.map(row =>
    "<tr>" + row.map(cell => "<td>" + cell + "</td>").join("") + "</tr>"
  ).join("") + "</table>" })
  const a = table([["Subtotal", "40.00"], ["VAT", "1", "000"], ["Bank", "USD"], ["Total", "40.00"]])
  const b = table([["VAT", "8.00"], ["Total", "48.00 EUR"]])
  const read = (blocks: typeof a[]) => fieldsFromBlocks({ text: "Statement", blocks }, totalsSchema, async () => "{}")
  expect((await read([a])).output).toEqual({ total: "40.00" })
  expect((await read([a, b])).output).toEqual({})
})

it("reads the VAT charge beside its base and rate, even when the reader proposes combined taxes", async () => {
  const blocks = [{ label: "table", content: `<table>
    <tr><td>Stamp duty</td><td>2,000 DT</td></tr>
    <tr><td>Reduced VAT Rate (80,000 DT at 5,5 %)</td><td>4,400 DT</td></tr>
    <tr><td>Total tax</td><td>6,400 DT</td></tr>
    <tr><td>Total de la facture TTC</td><td>86,400 DT</td></tr>
  </table>` }]
  const read = vi.fn(async () => '{"vat":"6,400","tva_imprimee":"6,400","booking":null}')
  const result = await fieldsFromBlocks({ text: "Receipt", blocks }, totalsSchema, read)
  expect(read.mock.calls[0]).toEqual([["booking"], expect.any(String)])
  expect(result.output).toEqual({ vat: "4.400", tva_imprimee: "4,400", total: "86.400", currencyCode: "TND" })
})

it("does not take VAT from a taxable base, a rate alone or combined taxes including a stamp", async () => {
  const blocks = [{ label: "table", content: `<table>
    <tr><td>Subtotal</td><td>80.00</td></tr>
    <tr><td>Reduced VAT Rate (80.00 EUR at 5 %)</td><td></td></tr>
    <tr><td>Stamp duty</td><td>2.00</td></tr>
    <tr><td>Total tax</td><td>6.00</td></tr>
    <tr><td>Grand total</td><td>86.00 EUR</td></tr>
  </table>` }]
  const result = await fieldsFromBlocks({ text: "Receipt", blocks }, totalsSchema, async () =>
    '{"vat":"6.00","tva_imprimee":{"value":"6.00","block":0,"quote":"Total tax 6.00"}}'
  )
  expect(result.output).toEqual({ total: "86.00", currencyCode: "EUR" })
})

it("leaves distinct rate charges unresolved when there is no printed VAT total", async () => {
  const blocks = [{ label: "table", content: `<table>
    <tr><td>VAT (20.00 EUR at 5 %)</td><td>1.00 EUR</td></tr>
    <tr><td>VAT (5.00 EUR at 20 %)</td><td>1.00 EUR</td></tr>
    <tr><td>Total taxes</td><td>2.00 EUR</td></tr>
    <tr><td>Invoice Total</td><td>27.00 EUR</td></tr>
  </table>` }]
  const result = await fieldsFromBlocks({ text: "Receipt", blocks }, totalsSchema, async () => '{"vat":"2.00"}')
  expect(result.output.vat).toBeUndefined()
  expect(result.output.tva_imprimee).toBeUndefined()
})

it("uses Settings fields and page images together even when the same model already produced blocks", async () => {
  const response = '{"booking":"D-82","vat":"0.000","total":"1 012,050","stamp":null}'
  invoke.mockResolvedValueOnce({ content: response })
  const load = async () => ({ filename: "page.png", contentType: "image/png", base64: "AA==" })
  const result = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Apply my field instructions", schema: { properties: {
      booking: { type: "string", description: "Read the reference beside Booking" },
      vat: { type: "number" }, total: { type: "number" }, stamp: { type: "string" },
    } },
    keepModelText: true, loadPages: async () => [load, load], loadDocumentText: async () => "Booking D-82",
    savedReading: { model: "reader", providerId: "local", text: raw },
  }, true)
  expect(invoke).toHaveBeenCalledTimes(1)
  const [messages, options] = invoke.mock.calls[0]
  expect(messages[0].content).toContain("Apply my field instructions")
  expect(messages[1].content.map((part: { type: string }) => part.type)).toEqual(["image_url", "image_url", "text"])
  expect(messages[1].content[2].text).toContain("Booking D-82")
  expect(options.response_format.schema.properties.booking.description).toBe("Read the reference beside Booking")
  expect(result.output).toEqual({ booking: "D-82", vat: "0.000", total: "1012.050", stamp: null })
  expect(result.modelText).toBe(response)
})

it("rejects incomplete image JSON without persisting a partial or reused reading", async () => {
  invoke.mockResolvedValueOnce({ content: '{"total":"1.00"}' })
  const r = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Invoice fields", schema, keepModelText: true,
    attachments: [{ contentType: "image/png", base64: "AA==" }],
  }, true)
  expect(r.error).toBeTruthy()
  expect(r.modelText).toBeUndefined()
})

it("lets the model confirm or decline printed pairs for new fields using the Settings key", async () => {
  const answer = '{"rebate_printed":{"Rebate":"7,050"},"total":{"other":"290.520"},"deposit_printed":null,"levy":null}'
  invoke.mockResolvedValueOnce({ content: answer })
  const r = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Use the full gross amount. Deposits may be absent.", keepModelText: true,
    schema: { properties: { rebate_printed: { type: "string" }, total: { type: "number" }, deposit_printed: { type: "string" }, levy: { type: "number" } } },
    attachments: [{ contentType: "image/png", base64: "AA==" }],
    loadDocumentText: async () => "Other table  Rebate.......... 7,050\nGross total: 289.520\nDeposit: 0.000\nLevy: 1.00\nLevy: 5.00",
  }, true)
  const props = invoke.mock.calls[0][1].response_format.schema.properties
  expect(props.rebate_printed.anyOf[0].properties.Rebate.enum).toEqual(["7,050"])
  expect(props.levy.anyOf).toBeUndefined()
  expect(props.rebate_printed.anyOf[1].required).toEqual(["unverified"])
  expect(r.output).toEqual({ rebate_printed: "7,050", total: null, deposit_printed: null, levy: null })
  expect(r.fieldWarning).toContain("total")
  expect(r.modelText).toBe(answer)
})

it("discards an unsupported explicitly named charge and constrains Settings choices", async () => {
  const value = '{"levy":{"quote":"Sales tax 10.00","value":"10.00"},"bucket":"transport"}'
  invoke.mockResolvedValueOnce({ content: value })
  const r = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Return the fields", keepModelText: true, attachments: [{ contentType: "image/png", base64: "AA==" }],
    schema: { properties: { levy: { type: "string", description: "Find the charge explicitly labelled ABC." }, bucket: { type: "string" } } },
    fieldChoices: { bucket: ["personal", "transport"] }, loadDocumentText: async () => "Sales tax 10.00",
  }, true)
  expect(invoke.mock.calls[0][1].response_format.schema.properties.bucket.enum).toEqual(["personal", "transport", null])
  expect(r.output).toEqual({ levy: null, bucket: "transport" })
  expect(r.modelText).toBe(value)
})

it("checks real calendar dates and keeps the raw invalid answer for inspection", async () => {
  const raw = '{"issuedAt":"2026-02-31"}'
  invoke.mockResolvedValueOnce({ content: raw })
  const r = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Read the issue date", keepModelText: true, attachments: [{ contentType: "image/png", base64: "AA==" }],
    schema: { properties: { issuedAt: { type: "string" } } },
  }, true)
  expect(r.output.issuedAt).toBeNull()
  expect(r.modelText).toBe(raw)
  expect(r.fieldWarning).toContain("issuedAt")
})

it("matches printed table fields by column and keeps the invoice issue date separate from its due date", async () => {
  const raw = '{"issuedAt":{"Issue date":"2024-02-29"},"rebate_printed":{"REBATE":"0,000"}}'
  invoke.mockResolvedValueOnce({ content: raw })
  const r = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Copy the printed rebate and issue date", keepModelText: true, attachments: [{ contentType: "image/png", base64: "AA==" }],
    loadDocumentText: async () => "Invoice # Z-42\nInvoice date: 29/02/2024\nDue date: 15/03/2024\nFEE  REBATE\n9,050  0,000",
    schema: { properties: { issuedAt: { type: "string" }, rebate_printed: { type: "string" } } },
  }, true)
  expect(r.output).toEqual({ issuedAt: "2024-02-29", rebate_printed: "0,000" })
})

it("reconciles two representations of a corroborated printed row and preserves a genuine objection", async () => {
  const raw = '{"total":{"unverified":"72.15"},"ttc_printed":{"unverified":"85,010"},"fee":{"unverified":"The fee was waived"},"fee_printed":{"FEE":"2,000"}}'
  invoke.mockResolvedValueOnce({ content: raw })
  const r = await requestLLM({ providers: [{ ...provider, imageFields: true }] }, {
    prompt: "Read the total and printed charges", keepModelText: true, attachments: [{ contentType: "image/png", base64: "AA==" }],
    schema: { properties: { total: { type: "number" }, ttc_printed: { type: "string" }, fee: { type: "number" }, fee_printed: { type: "string" } } },
    loadDocumentText: async () => "TTC: 85,010\nFEE: 2,000",
  }, true)
  expect(r.output).toEqual({ total: "85.010", ttc_printed: "85,010", fee: null, fee_printed: "2,000" })
  expect(r.verifiedFields?.total).toEqual({ label: "TTC", value: "85,010" })
  expect(r.modelText).toBe(raw)
})
