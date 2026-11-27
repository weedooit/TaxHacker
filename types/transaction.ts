import type { Prisma } from "@/prisma/client"
import type { prisma } from "@/lib/db"

export type Transaction = Prisma.Result<typeof prisma.transaction, {}, "findUniqueOrThrow">
