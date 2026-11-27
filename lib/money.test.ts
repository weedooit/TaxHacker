import { describe, expect, it } from "vitest"
import { transactionFormSchema } from "@/forms/transactions"
import { currencyStep, displayLedgerAmount, ledgerCents } from "./money"

describe("transaction currency precision", () => {
  it("round-trips Tunisian millimes, including terminal zeroes, credits and decimal commas", () => {
    for (const value of ["18.567", "2200.750", "-0.001", "0.000", "0.010", "12345678.901"]) {
      const cents = ledgerCents(value.replace(".", ","), "TND")
      expect(displayLedgerAmount(cents!, "TND")).toBe(value)
    }
    expect(ledgerCents("18.567", "TND")).toBe(1856.7)
    expect(displayLedgerAmount(1857, "TND")).toBe("18.570")
    expect(currencyStep("TND")).toBe("0.001")
  })
  it("validates each amount in its own currency and preserves separately stored VAT", () => {
    const row = transactionFormSchema.parse({
      currencyCode: "EUR",
      total: "18.567",
      convertedTotal: "18.567",
      convertedCurrencyCode: "TND",
      vat: "3.189",
    })
    expect(row).toMatchObject({ total: 1857, convertedTotal: 1856.7, vat: "3.189" })
    expect(transactionFormSchema.safeParse({ currencyCode: "TND", total: "18.5671" }).success).toBe(false)
    expect(ledgerCents("18.5670", "TND")).toBe(1856.7)
    expect(ledgerCents("1000000000.000", "TND")).toBeUndefined()
    expect(ledgerCents("", "TND")).toBe(null)
  })
})
