import { PrismaClient } from "@/prisma/client"

// The database keeps exact decimal cents. The fixed column width ensures that every
// permitted tenth of a cent round-trips through the numeric API used by the UI.
function createClient() {
  return new PrismaClient({ log: ["query", "info", "warn", "error"] }).$extends({
    result: {
      transaction: {
        total: { needs: { total: true }, compute: (row) => row.total?.toNumber() ?? null },
        convertedTotal: { needs: { convertedTotal: true }, compute: (row) => row.convertedTotal?.toNumber() ?? null },
      },
    },
  })
}

const globalForPrisma = globalThis as unknown as { prisma: ReturnType<typeof createClient> | undefined }
export const prisma = globalForPrisma.prisma ?? createClient()
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma
