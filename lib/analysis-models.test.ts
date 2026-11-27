import { describe, expect, it } from "vitest"
import { activeAnalysisModels, modelForSavedReading, selectAnalysisProviders } from "./analysis-models"

const chat = "custom_11111111-1111-4111-8111-111111111111"
const ocr = "custom_22222222-2222-4222-8222-222222222222"
const settings = {
  llm_providers: [chat, "openai", ocr].join(","),
  [chat + "_format"]: "chat", [chat + "_model"]: "local/vision", [chat + "_base_url"]: "http://router/v1",
  [ocr + "_format"]: "ocr", [ocr + "_model"]: "custom/nano", [ocr + "_base_url"]: "http://router/v1",
}

describe("invoice model selection", () => {
  it("preserves the priority of configured legacy providers", () => {
    expect(activeAnalysisModels(settings).map(entry => entry.id)).toEqual([chat, ocr])
    expect(selectAnalysisProviders(settings).map(entry => entry.model)).toEqual(["local/vision", "custom/nano"])
  })
  it("selects a single provider by its configuration ID even when model names match", () => {
    const sameName = { ...settings, [ocr + "_model"]: "local/vision" }
    expect(selectAnalysisProviders(sameName, ocr)).toMatchObject([{ provider: "multipart_ocr" }])
  })
  it("rejects stale or disabled choices and excludes them from automatic analysis", () => {
    const disabled = { ...settings, [ocr + "_enabled"]: "false" }
    expect(selectAnalysisProviders(disabled)).toHaveLength(1)
    for (const id of [ocr, "unlisted", "openai", ""]) {
      expect(() => selectAnalysisProviders(disabled, id)).toThrow("no longer active")
    }
  })
})

it("reuses the exact saved connection and declines ambiguous legacy model names", () => {
  const other = { ...settings, [ocr + "_format"]: "chat", [ocr + "_model"]: "local/vision" }
  expect(modelForSavedReading(other, { model: "local/vision" })).toBeUndefined()
  expect(modelForSavedReading(other, { model: "local/vision", providerId: chat })?.id).toBe(chat)
  expect(modelForSavedReading({ ...other, [chat + "_enabled"]: "false" }, { model: "local/vision", providerId: chat })).toBeUndefined()
})
