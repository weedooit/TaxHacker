import { describe, expect, it } from "vitest"
import { verifyInvoiceContext, type ExpenseCategory } from "../ai/invoice-context"
import type { ImageFieldValues } from "../ai/image-fields"
import type { VerifiedFields } from "./model-reading"

const categories = [
  { code: "network_service", name: "Connectivity", llm_prompt: "internet, phone" },
  { code: "supplies", name: "Stationery", llm_prompt: "envelopes, paper" },
]

function read(document: string, result: ImageFieldValues, allowed: ExpenseCategory[] = categories) {
  const verified: VerifiedFields = {}
  verifyInvoiceContext(result, verified, document, { verifyMerchant: true, categories: allowed })
  return { result, verified }
}

describe("document evidence for the issuer and category", () => {
  it("resolves a registered name and an arbitrary configured category from independent sources", () => {
    const doc = "Plan VDSL 40 Mbps\nhelp@northlink.example\nNorthlink Ltd. Registered capital: 40,000"
    const result = { merchant: "Northlink Business Park", categoryCode: "supplies",
      items: [{ description: "Plan VDSL 40 Mbps", categoryCode: "supplies", merchant: "Northlink Business Park" }] }
    const { verified } = read(doc, result)
    expect(result).toMatchObject({ merchant: "Northlink Ltd", categoryCode: "network_service",
      items: [{ merchant: "Northlink Ltd", categoryCode: "network_service" }] })
    expect(verified.categoryCode.label).toContain("Plan VDSL 40 Mbps")
  })

  it("handles a different industry and prioritizes the explicit seller over the billed company", () => {
    const { result } = read("Supplier: Beacon Press\nCustomer: Atelier Silva\nEnvelopes kraft", {
      merchant: "Atelier Silva", categoryCode: "wrong", description: "Envelopes kraft",
    })
    expect(result).toMatchObject({ merchant: "Beacon Press", categoryCode: "supplies" })
  })

  it("does not treat a customer's legal details or an unrelated web domain as issuer evidence", () => {
    for (const header of ["Customer: Northlink\nwww.northlink.example", "www.other.example"]) {
      const r = read(header + "\nNorthlink Ltd. Registered capital: 100", { merchant: "Northlink Building" })
      expect(r.verified.merchant).toBeUndefined()
    }
  })

  it("leaves mixed categories, ambiguous definitions, hardware and unsupported readings to the model", () => {
    const doc = "Plan VDSL 40 Mbps\nPaper\nRouter GPON 400 Mbps"
    const initial = { categoryCode: "review" }
    const mixed = read(doc, { ...initial, items: [{ name: "Plan VDSL 40 Mbps" }, { name: "Paper" }] })
    expect(mixed.result.categoryCode).toBe("review")
    for (const name of ["Router GPON 400 Mbps", "Internet bill not printed"]) {
      expect(read(doc, { ...initial, name }).verified.categoryCode).toBeUndefined()
    }
    const overlap = [...categories, { code: "also_net", name: "Broadband", llm_prompt: "internet" }]
    expect(read(doc, { ...initial, name: "Plan VDSL 40 Mbps" }, overlap).verified.categoryCode).toBeUndefined()
    expect(read(doc, { ...initial, name: "Plan VDSL 40 Mbps" }, []).verified.categoryCode).toBeUndefined()
  })
})
