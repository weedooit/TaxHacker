import { describe, expect, it } from "vitest"
import { extractPromptFields as extract, missingStructuredFields, promptedCustomFields } from "../ai/prompt-fields"

const extractPromptFields: typeof extract = (raw, fields, call) =>
  extract(raw, fields, (system, user) =>
    system.startsWith("Check whether") ? Promise.resolve('{"supported":true}') : call(system, user)
  )

describe("custom fields from a saved transcription", () => {
  const field = { code: "my_custom_value", type: "string", llm_prompt: "Copy the booking identifier." }
  const raw = "Booking: 00-A7\nPartner: North Wind\nVAT: 4,360"
  it("passes the current Settings prompt and accepts an unfamiliar field without a mapping", async () => {
    const result = await extractPromptFields(raw, [field], async (_system, message) => {
      expect(message).toContain(raw)
      expect(message).toContain(field.llm_prompt)
      return '```json\n{my_custom_value: "00-A7"}\n```'
    })
    expect(result.output).toEqual({ my_custom_value: "00-A7" })
    const changed = { ...field, llm_prompt: "Copy the partner name." }
    const again = await extractPromptFields(raw, [changed], async (_system, message) => {
      expect(message).toContain(changed.llm_prompt)
      expect(message).not.toContain(field.llm_prompt)
      return '{"my_custom_value":"North Wind","other":"invented"}'
    })
    expect(again.output).toEqual({ my_custom_value: "North Wind" })
  })
  it("requires evidence and keeps numeric precision including trailing zeros", async () => {
    const numeric = { ...field, type: "number" }
    const read = (reply: string) => extractPromptFields(raw, [numeric], async () => reply)
    expect((await read('{"my_custom_value":"4,360"}')).output).toEqual({ my_custom_value: "4.360" })
    expect((await read('{"my_custom_value":4.36,"evidence":"VAT: 4,360"}')).output).toEqual({})
    expect((await read('{"my_custom_value":"99","evidence":"VAT: 99"}')).output).toEqual({})
    expect(
      (await extractPromptFields(raw, [field], async () => '{"my_custom_value":"Missing Company"}')).output
    ).toEqual({})
  })
  it("recognizes grouping while preserving the currency precision in a numeric field", async () => {
    const result = await extractPromptFields(
      "Montant: 1.234,500",
      [{ ...field, type: "number" }],
      async () => '{"my_custom_value":"1.234,500"}'
    )
    expect(result.output.my_custom_value).toBe("1234.500")
  })
  it("accepts supported derived values and preserves false as an explicit value", async () => {
    const result = await extractPromptFields(
      raw,
      [{ ...field, type: "boolean" }],
      async () => '{"my_custom_value":false,"evidence":"Partner: North Wind"}'
    )
    expect(result.output).toEqual({ my_custom_value: "false" })
    expect((await extractPromptFields(raw, [field], async () => '{"my_custom_value":null}')).output).toEqual({})
  })
  it("rejects a literal copied from the wrong invoice field", async () => {
    const result = await extract(raw, [field], async (system) =>
      system.startsWith("Check whether") ? '{"supported":false}' : '{"my_custom_value":"4,360"}'
    )
    expect(result.output).toEqual({})
  })
  it("checks the entire text if the highest scoring passage is inconclusive", async () => {
    const doc = [
      "BOOKING",
      "see footnote",
      "",
      ...Array(20).fill("A separate long line of invoice details"),
      "00-A7",
    ].join("\n")
    let count = 0
    const result = await extractPromptFields(doc, [{ ...field, llm_prompt: "Read BOOKING." }], async (_, message) => {
      count++
      return message.includes("00-A7") ? '{"my_custom_value":"00-A7"}' : '{"my_custom_value":null}'
    })
    expect(count).toBe(2)
    expect(result.output.my_custom_value).toBe("00-A7")
  })
  it("filters blank prompts and retains native structured answers including zero and false", async () => {
    expect(
      promptedCustomFields([
        { ...field, isExtra: false },
        { ...field, isExtra: true, llm_prompt: " " },
      ])
    ).toEqual([])
    expect(missingStructuredFields('{"my_custom_value":0}', [field])).toEqual([])
    expect(missingStructuredFields('{"my_custom_value":false}', [field])).toEqual([])
    expect(missingStructuredFields('{"my_custom_value":null}', [field])).toEqual([field])
    const result = await extractPromptFields(raw, [field], async () => {
      throw Error("not available")
    })
    expect(result).toEqual({ output: {}, unavailable: true })
  })
})
