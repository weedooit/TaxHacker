// Transaction amounts use cents. One Tunisian millime is exactly one tenth of a cent.
const maxStoredMillimes = 999_999_999_999 // DECIMAL(12,1) cents

export const currencyDigits = (currency?: string | null) => (currency?.toUpperCase() === "TND" ? 3 : 2)
export const currencyStep = (currency?: string | null) => (currencyDigits(currency) === 3 ? "0.001" : "0.01")

export function ledgerCents(input: string | undefined, currency?: string | null): number | null | undefined {
  const value = input?.trim()
  if (!value) return null
  if (currencyDigits(currency) === 3) {
    const parts = /^([+-]?)(\d*)(?:[.,](\d+))?$/.exec(value)
    if (!parts || (!parts[2] && !parts[3])) return undefined
    const fraction = (parts[3] || "").replace(/0+$/, "")
    if (fraction.length > 3) return undefined
    const millimes = Number(parts[1] + parts[2] + fraction.padEnd(3, "0"))
    return Number.isSafeInteger(millimes) && Math.abs(millimes) <= maxStoredMillimes ? millimes / 10 : undefined
  }
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) && Math.abs(cents) * 10 <= maxStoredMillimes ? cents : undefined
}

export function displayLedgerAmount(cents: number, currency?: string | null) {
  return (cents / 100).toFixed(currencyDigits(currency))
}
