import { invoiceMerchant } from "./transcription-fields"
import type { ImageFieldValues } from "./image-fields"
import type { VerifiedFields } from "../lib/model-reading"

export type ExpenseCategory = { code: string; name: string; llm_prompt: string | null }
export type InvoiceContext = { verifyMerchant: boolean; categories: ExpenseCategory[] }

function normalized(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

function issuerName(lines: string[], proposed: unknown) {
  const labeled = invoiceMerchant(lines.map(line => line.trim()))
  if (labeled) return { label: "Issuer identified in the document", value: labeled }
  if (typeof proposed !== "string" || !proposed.trim()) return
  const candidates = new Set<string>()
  for (const [index, line] of lines.entries()) {
    // A registered name preceding a capital or registration disclosure, corroborated
    // by its adjacent contact domain, can disambiguate a building named after the issuer.
    const legal = line.trim().match(/^([\p{L}\p{N}][\p{L}\p{M}\p{N} &'’.-]{0,78}?)\s+(S\.?A\.?R\.?L|S\.?A\.?S|S\.?A|Ltd|Limited|Inc|LLC|GmbH|PLC)\.?[ ,;–-]+(?:au\s+capital|capital|registered\s+(?:capital|number)|company\s+(?:number|no\.?)|immatricul[ée])\b/iu)
    if (!legal) continue
    const brand = normalized(legal[1])
    if (brand.length < 3 || !(" " + normalized(proposed) + " ").includes(" " + brand + " ")) continue
    const contacts = lines.slice(Math.max(0, index - 2), index + 2).join("\n")
    if (/(?:^|\n)\s*(?:client|customer|bill(?:ed)? to|acheteur|destinataire)\b/i.test(contacts)) continue
    const domains = contacts.matchAll(/(?:@|\bwww\.)([a-z\d-]+(?:\.[a-z\d-]+)+)/gi)
    if ([...domains].some(([, host]) => {
      const labels = host.toLowerCase().split(".")
      const suffix = labels.length >= 3 && /^(com|co|org|net)$/.test(labels.at(-2)!) && labels.at(-1)!.length === 2 ? 2 : 1
      return labels.at(-1 - suffix)?.replaceAll("-", "") === brand.replaceAll(" ", "")
    })) candidates.add(legal[1] + " " + legal[2])
  }
  if (candidates.size === 1) return { label: "Registered issuer and contact domain", value: [...candidates][0] }
}

function matchesPurchase(description: string, categories: ExpenseCategory[]) {
  let terms = " " + normalized(description) + " "
  // Broadband access technologies describe Internet service when sold as a plan or speed tier.
  if (/\b(?:adsl|vdsl|gpon|ftth|fttp|dsl)\b/.test(terms) &&
      /\b(?:pack|forfait|abonnement|subscription|plan|\d+\s*(?:m|mbps|gbps))\b/.test(terms) &&
      !/\b(?:modem|router|routeur|adapter|adaptateur|terminal|module|cable)\b/.test(terms)) {
    terms += "internet "
  }
  const matches = categories.filter(category => {
    const prompt = category.llm_prompt?.trim()
    if (!prompt || /\b(?:not|except|exclude|excluding|unless|only if|never|sauf|exclure|uniquement si)\b/i.test(prompt)) return false
    return [category.name, ...prompt.split(/[,;]/)].some(phrase => {
      const key = normalized(phrase)
      return key.length >= 3 && key !== "etc" && terms.includes(" " + key + " ")
    })
  })
  if (matches.length === 1) return matches[0]
}

export function verifyInvoiceContext(output: ImageFieldValues, evidence: VerifiedFields, document: string, context: InvoiceContext) {
  if (!document.trim()) return
  const lines = document.split(/\r?\n/)
  const items = Array.isArray(output.items) ? output.items : []
  if (context.verifyMerchant && Object.hasOwn(output, "merchant")) {
    const original = output.merchant
    const issuer = issuerName(lines, original)
    if (issuer) {
      output.merchant = issuer.value
      evidence.merchant = issuer
      for (const item of items) if (Object.hasOwn(item, "merchant") && item.merchant === original) item.merchant = issuer.value
    }
  }
  if (!context.categories.length || !Object.hasOwn(output, "categoryCode")) return
  const printed = lines.map(line => " " + normalized(line) + " ")
  const purchases = items.length ? items : [output]
  const classified = purchases.map(item => {
    for (const value of [item.description, item.name]) {
      if (typeof value !== "string") continue
      const quote = value.trim().replace(/\s*\([\d\s-]+\)$/, "").trim()
      const key = normalized(quote)
      if (key.length < 3 || !printed.some(line => line.includes(" " + key + " "))) continue
      const category = matchesPurchase(quote, context.categories)
      if (category) {
        if (Object.hasOwn(item, "categoryCode")) item.categoryCode = category.code
        return { category, quote }
      }
      return
    }
  })
  const first = classified[0]
  if (first && classified.every(row => row?.category.code === first.category.code)) {
    output.categoryCode = first.category.code
    evidence.categoryCode = { label: "Category inferred from " + first.quote, value: first.category.name }
  }
}
