import { fileExists, fullPathForFile } from "@/lib/files"
import { generateFilePreviews } from "@/lib/previews/generate"
import { File, User } from "@/prisma/client"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import fs from "fs/promises"

export type InvoicePage = () => Promise<AnalyzeAttachment>

export type AnalyzeAttachment = {
  filename: string
  contentType: string
  base64: string
}

export const loadAttachmentsForAI = async (user: User, file: File): Promise<InvoicePage[]> => {
  const fullFilePath = fullPathForFile(user, file)
  const isFileExists = await fileExists(fullFilePath)
  if (!isFileExists) {
    throw new Error("File not found on disk")
  }

  const { contentType, previews } = await generateFilePreviews(user, fullFilePath, file.mimetype)

  return previews.map((preview) => async () => ({
    filename: file.filename,
    contentType,
    base64: await loadFileAsBase64(preview),
  }))
}

export async function embeddedInvoiceText(user: User, file: File) {
  if (file.mimetype !== "application/pdf") return ""
  try {
    const { stdout } = await promisify(execFile)("gs", [
      "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-sDEVICE=txtwrite", "-dTextFormat=3", "-o", "-", "-f", fullPathForFile(user, file),
    ], { timeout: 15000, maxBuffer: 512 * 1024, encoding: "utf8" })
    // Keep row boundaries and limit auxiliary context for local vision models.
    return stdout.replace(/[ \t]{2,}/g, "  ").trim().slice(0, 12000)
  } catch {
    return ""
  }
}

export const loadFileAsBase64 = async (filePath: string): Promise<string> => {
  const buffer = await fs.readFile(filePath)
  return Buffer.from(buffer).toString("base64")
}
