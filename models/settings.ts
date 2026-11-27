import { prisma } from "@/lib/db"
import { cache } from "react"

export type SettingsMap = Record<string, string>

export const getSettings = cache(async (userId: string, includeCustomKeys = false): Promise<SettingsMap> => {
  const settings = await prisma.setting.findMany({
    where: {
      userId,
      NOT: [
        { code: { startsWith: "invoice_model_" } },
        ...(includeCustomKeys ? [] : [{ code: { startsWith: "custom_", endsWith: "_api_key" } }]),
      ],
    },
  })

  return settings.reduce((acc, setting) => {
    acc[setting.code] = setting.value || ""
    return acc
  }, {} as SettingsMap)
})

export const updateSettings = cache(async (userId: string, code: string, value: string | undefined) => {
  return await prisma.setting.upsert({
    where: { userId_code: { code, userId } },
    update: { value },
    create: {
      code,
      value,
      name: code,
      userId,
    },
  })
})
