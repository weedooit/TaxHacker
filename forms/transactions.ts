import { ledgerCents } from "@/lib/money"
import { z } from "zod"

export const transactionFormSchema = z
  .object({
    name: z.string().max(128).optional(),
    merchant: z.string().max(128).optional(),
    description: z.string().max(256).optional(),
    type: z.string().optional(),
    total: z.string().optional(),
    currencyCode: z.string().max(5).optional(),
    convertedTotal: z.string().optional(),
    convertedCurrencyCode: z.string().max(5).optional(),
    categoryCode: z.string().optional(),
    projectCode: z.string().optional(),
    issuedAt: z
      .union([
        z.date(),
        z
          .string()
          .refine((val) => !isNaN(Date.parse(val)), {
            message: "Invalid date format",
          })
          .transform((val) => new Date(val)),
      ])
      .optional(),
    text: z.string().optional(),
    note: z.string().optional(),
    items: z
      .string()
      .optional()
      .transform((val) => {
        if (!val || val.trim() === '') return []
        try {
          return JSON.parse(val)
        } catch (e) {
          throw new z.ZodError([{ message: "Invalid items JSON", path: ["items"], code: z.ZodIssueCode.custom }])
        }
      }),
  })
  .catchall(z.string())
  .transform((row, ctx) => {
    const total = ledgerCents(row.total, row.currencyCode)
    const convertedTotal = ledgerCents(row.convertedTotal, row.convertedCurrencyCode)
    for (const [field, value] of Object.entries({ total, convertedTotal })) {
      if (value === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: "Invalid amount or precision" })
      }
    }
    return { ...row, total, convertedTotal }
  })
