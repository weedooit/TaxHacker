import { describe, expect, it } from "vitest"
import { fieldsFromTranscription, invoiceFieldsFromModelText } from "../ai/transcription-fields"
const keys = [
  "numero_de_factur",
  "issuedAt",
  "text",
  "merchant",
  "currencyCode",
  "ht_imprime",
  "untaxed_amount",
  "tva_imprimee",
  "vat",
  "ttc_imprime",
  "total",
  "timbre_imprime",
  "fiscal_timbre",
  "taux_tva_imprime",
  "vat_rate",
  "fodec_imprime",
  "lignes_de_factur",
]
const schema = { properties: Object.fromEntries(keys.map((k) => [k, {}])) }
describe("Fields from invoice text", () => {
  it("preserves all decimal places and maps the document header separately from a repeated freight reference", () => {
    const row = "123-45678901 771 1 5 17/06/2025 12,100 0,080"
    const text = [
      "FACTURE / BL N° AB-0025 Du 18 Juin 2025",
      "LTA Manifeste Nb.colis Poids Date d'arrivée Manutention Frais Sûreté",
      row,
      row,
      "Total H.Taxe 24,360",
      "T.V.A 4,628",
      "Timbre 1,000",
      "NET A PAYER 29,988 TND",
      "North Air vous remercie",
    ].join("\n")
    const f = fieldsFromTranscription(text, schema)
    expect(f).toMatchObject({
      numero_de_factur: "AB-0025",
      issuedAt: "2025-06-18",
      text,
      merchant: "North Air",
      currencyCode: "TND",
      ht_imprime: "24,360",
      untaxed_amount: "24.360",
      tva_imprimee: "4,628",
      vat: "4.628",
      timbre_imprime: "1,000",
      fiscal_timbre: "1.000",
      ttc_imprime: "29,988",
      total: "29.988",
    })
    const rows = JSON.parse(f.lignes_de_factur)
    expect(rows.length).toBe(2)
    expect(rows[0]).toEqual(rows[1])
    expect(rows[0].reference).toBe("123-45678901")
    expect(rows[0].montants_imprimes).toEqual(["12,100", "0,080"])
    expect(f.vat_rate).toBeUndefined()
  })
  it("never substitutes an LTA, customer, authorization, delivery date or an amount from another row", () => {
    const f = fieldsFromTranscription(
      "FACTURE N°\nLTA 987654321\nClient : Central Air\nN° Autorisation 9887\nDate Livraison 19 Juin 2025\nT.V.A 19%\nTimbre 0,000 TND\nNET A PAYER 19,875",
      schema
    )
    expect(f).toMatchObject({ total: "19.875", fiscal_timbre: "0.000", timbre_imprime: "0,000" })
    for (const key of ["numero_de_factur", "issuedAt", "vat", "merchant", "vat_rate"]) expect(f[key]).toBeUndefined()
  })
  it("keeps an ambiguous comma in the printed field and abstains on conflicting amounts", () => {
    let f = fieldsFromTranscription("INVOICE #0084\nVAT 1,234 USD\nNet payable 56.10\nNet payable 60.00", schema)
    expect(f.tva_imprimee).toBe("1,234")
    expect(f.vat).toBeUndefined()
    expect(f.total).toBeUndefined()
    expect(f.ttc_imprime).toBeUndefined()
    f = fieldsFromTranscription("FACTURE N° 00014\nTVA 8,000\nTND\nTVA 9,000", schema)
    expect(f.vat).toBeUndefined()
  })
  it("respects the active form fields, handles a credit and does not fill from a prompt echo", () => {
    expect(fieldsFromTranscription("AVOIR N° 0007\nT.V.A -0,140 TND", { properties: { vat: {} } })).toEqual({
      vat: "-0.140",
    })
    expect(fieldsFromTranscription("- total: summarize the total\n- name: merchant name", schema)).toEqual({})
    expect(fieldsFromTranscription("FACTURE N° 22\nFACTURE N° 33\nNET A PAYER 88,000 TND", schema)).toEqual({})
  })
})

describe("Invoice headers and amounts independent of supplier layout", () => {
  it("uses the invoice title and the final stamped total, including all decimal digits", () => {
    const raw = [
      "Facture INV-0042",
      "Date de la facture : 15/08/2025",
      "LTA: 097-00498213",
      "Montant HT 3000,000 DT",
      "TVA 19% 28,500 DT",
      "Montant Net TTC 3028,500 DT",
      "Droit de timbre 1,000 DT",
      "Total 3029,500 DT",
      "Settlement accounts: EUR USD",
    ].join("\n")
    expect(fieldsFromTranscription(raw, schema)).toMatchObject({
      text: raw,
      numero_de_factur: "INV-0042",
      issuedAt: "2025-08-15",
      currencyCode: "TND",
      tva_imprimee: "28,500",
      vat: "28.500",
      taux_tva_imprime: "19%",
      vat_rate: "19",
      timbre_imprime: "1,000",
      total: "3029.500",
      ttc_imprime: "3029,500",
    })
  })
  it("reads printed scalar labels even when a JSON wrapper is malformed", () => {
    const raw = [
      "{",
      '"metadata": "N° de facture": "INV-091",',
      '"TVA": "8,950 DT",',
      '"Total TTC": "1.207,890 DT"',
      "}",
    ].join("\n")
    expect(fieldsFromTranscription(raw, schema)).toMatchObject({
      text: raw,
      numero_de_factur: "INV-091",
      vat: "8.950",
      total: "1207.890",
      ttc_imprime: "1.207,890",
    })
  })
  it("does not pick a single VAT line from multiple rates, or confuse a VAT identifier with an amount", () => {
    const raw = "Invoice #0005\nTVA: 12334AB019\nTVA 7% 3,000 DT\nTVA 19% 3,000 DT\nTotal 99,000 DT"
    expect(fieldsFromTranscription(raw, schema).vat).toBeUndefined()
    expect(fieldsFromTranscription(raw + "\nTotal TVA 6,000 DT", schema).vat).toBe("6.000")
  })
})

describe("Custom chat output", () => {
  it("keeps the structured response of working providers, including their custom fields", () => {
    const raw = JSON.stringify({
      name: "Tax filing",
      total: 12.3,
      user_reference: "X-029",
      items: [{ name: "Filing" }],
    })
    expect(
      invoiceFieldsFromModelText(raw, { properties: { name: {}, total: {}, user_reference: {}, items: {} } })
    ).toEqual(JSON.parse(raw))
  })
  it("handles a dictionary of printed labels and respects the configured fields", () => {
    const raw = JSON.stringify({ "N° de facture": "T-003", "TVA 20%": "2,400 DT", "Total TTC": "14,400 DT" })
    expect(invoiceFieldsFromModelText(raw, schema)).toMatchObject({
      numero_de_factur: "T-003",
      text: raw,
      ttc_imprime: "14,400",
      total: "14.400",
      vat: "2.400",
    })
    expect(invoiceFieldsFromModelText(raw, { properties: { vat: {} } })).toEqual({ vat: "2.400" })
  })
  it("ignores header tax IDs, line totals and due dates", () => {
    const raw =
      "Invoice INV-777\nVAT: 004456789\nTotal 2\nDate d’échéance : 28/01/2025\nMontant HT 10,000 DT\nTVA 19% 1,900 DT\nTotal 11,900 DT"
    const f = invoiceFieldsFromModelText(raw, schema)
    expect(f).toMatchObject({ vat: "1.900", total: "11.900" })
    expect(f.issuedAt).toBeUndefined()
  })
})

it("keeps the full total separate from an outstanding balance or a subtotal before stamp duty", () => {
  const text = "Facture T-021\nTotal HT 200,000 DT\nTotal TTC 238,000 DT\nAcompte 100,000 DT\nNet à payer 138,000 DT"
  expect(fieldsFromTranscription(text, schema).total).toBe("238.000")
  const beforeStamp = "Facture T-059\nMontant net TTC 238,000 DT\nDroit de timbre 1,000 DT"
  expect(fieldsFromTranscription(beforeStamp, schema).total).toBeUndefined()
  expect(fieldsFromTranscription(beforeStamp + "\nTotal 239,000 DT", schema).total).toBe("239.000")
})

it("uses consistent amount columns when the currency wording is missing, without inferring it from an ID", () => {
  const raw = "Facture VL-007\nCode 542389\nService A 12,000 0,125\nTVA 2,280\nTotal 14,280"
  expect(fieldsFromTranscription(raw, schema)).toMatchObject({ vat: "2.280", total: "14.280", ttc_imprime: "14,280" })
  expect(fieldsFromTranscription(raw.replace("12,000 0,125", "0,125"), schema).total).toBeUndefined()
  expect(fieldsFromTranscription(raw + "\nService B 12.000 0.125", schema).total).toBeUndefined()
  expect(fieldsFromTranscription(raw, schema).currencyCode).toBeUndefined()
})

describe("unlabelled issuer letterheads", () => {
  const extract = (text: string) => fieldsFromTranscription(text, schema).merchant
  const invoice = "Invoice 0084\nCustomer: Blue Logistics\nVAT 1.234 TND\nNorth Air"
  it("corroborates the first company using its own contact and a later signature", () => {
    expect(extract("North Air\ninfo@north-air.com.tn\n\n" + invoice)).toBe("North Air")
  })
  it("retains the supplier returned in the configured JSON field", () => {
    const text = "North Air\nhttps://north-air.example\n" + invoice
    const model = JSON.stringify({ merchant: "North Air Services", text })
    expect(invoiceFieldsFromModelText(model, schema).merchant).toBe("North Air Services")
  })
  it("does not promote a customer or an uncorroborated or ambiguous header", () => {
    for (const text of [
      "North Air\ninfo@unrelated.example\n\n" + invoice,
      "North Air\nCustomer: Blue Logistics\ninfo@north-air.example\n" + invoice,
      "North Air\ninfo@north-air.example\nInvoice 0084\nBlue Logistics",
      "Supplier: North Air\nSupplier: Blue Logistics\n" + invoice,
    ]) expect(extract(text)).toBeUndefined()
  })
})

it("reads adjacent summary values with their currency and skips entire columns of charges", () => {
  const raw = "Invoice 0073\nGST\n17.35\n10.90\n\nSUBTOTAL\n28.25\nGST\n0.00\nTOTAL CAD\n28.25\nSettlement USD"
  expect(fieldsFromTranscription(raw, schema)).toMatchObject({
    currencyCode: "CAD", tva_imprimee: "0.00", vat: "0.00", ttc_imprime: "28.25", total: "28.25", text: raw,
  })
  expect(fieldsFromTranscription("Invoice 0073\nGST\n17.35\n10.90", schema).vat).toBeUndefined()
  expect(fieldsFromTranscription("Invoice 0073\nGST\n\n10.90", schema).vat).toBeUndefined()
  expect(fieldsFromTranscription("Invoice 0073\nDeposit\n1.00\nNet payable EUR\n8.99", schema).total).toBeUndefined()
})

it("checks a structured stamp prediction against the printed label independently of the predicted field", () => {
  const parse = (record: Record<string, unknown>) => invoiceFieldsFromModelText(JSON.stringify(record), schema)
  expect(parse({ text: "Invoice 17\nAirport fee 5.00", timbre_imprime: "Airport fee" }).timbre_imprime).toBeUndefined()
  expect(parse({ fiscal_timbre: "5.00", timbre_imprime: "5.00" }).timbre_imprime).toBeUndefined()
  expect(parse({ text: "Invoice 17\nStamp duty 0.000", timbre_imprime: "Airport fee" }).timbre_imprime).toBe("0.000")
  expect(parse({ "Fiscal stamp": "1,250", timbre_imprime: "1.25" }).timbre_imprime).toBe("1,250")
  const stampOnly = { properties: { timbre_imprime: {} } }
  const predictions = { Invoice: "17", timbre_imprime: "7.50", fiscal_timbre: "7.50" }
  expect(invoiceFieldsFromModelText(JSON.stringify(predictions), stampOnly)).toEqual({})
  const broken = 'Invoice 17\n"fiscal_timbre": "7.50",'
  expect(invoiceFieldsFromModelText(broken, stampOnly)).toEqual({})
})
