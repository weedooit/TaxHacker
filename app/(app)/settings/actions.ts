"use server"

import {
  categoryFormSchema,
  currencyFormSchema,
  fieldFormSchema,
  projectFormSchema,
  settingsFormSchema,
} from "@/forms/settings"
import { userFormSchema } from "@/forms/users"
import { ActionState } from "@/lib/actions"
import { getCurrentUser } from "@/lib/auth"
import { uploadStaticImage } from "@/lib/uploads"
import { codeFromName, randomHexColor } from "@/lib/utils"
import { createCategory, deleteCategory, updateCategory } from "@/models/categories"
import { createCurrency, deleteCurrency, updateCurrency } from "@/models/currencies"
import { createField, deleteField, updateField } from "@/models/fields"
import { createProject, deleteProject, updateProject } from "@/models/projects"
import { getSettings, SettingsMap, updateSettings } from "@/models/settings"
import { prisma } from "@/lib/db"
import { probeConnection } from "@/ai/providers/llmProvider"
import { providerConfig, isConfigured, parseOutputTokenLimit, type ProviderDraft } from "@/lib/analysis-models"
import { isCustomProvider, providerMeta } from "@/lib/llm-providers"
import config from "@/lib/config"
import { updateUser } from "@/models/users"
import { Prisma, User } from "@/prisma/client"
import { revalidatePath } from "next/cache"
import path from "path"

export async function saveSettingsAction(
  _prevState: ActionState<SettingsMap> | null,
  formData: FormData
): Promise<ActionState<SettingsMap>> {
  const user = await getCurrentUser()
  const validatedForm = settingsFormSchema.safeParse(Object.fromEntries(formData))

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const changes = new Map<string, string>()
  for (const [key, value] of Object.entries(validatedForm.data)) {
    if (formData.has(key) && typeof value === "string") changes.set(key, value)
  }

  if (changes.has("llm_providers")) {
    const order = changes.get("llm_providers")!.split(",").filter(Boolean)
    if (!config.selfHosted.isEnabled || order.some((id) => !providerMeta(id)) || new Set(order).size !== order.length) {
      return { success: false, error: "Invalid provider order" }
    }
    const existing = await getSettings(user.id, true)
    for (const id of order) {
      const limitKey = id + "_max_output_tokens"
      const input = formData.get(limitKey)
      if (input !== null) {
        if (typeof input !== "string" || (input.trim() && !parseOutputTokenLimit(input.trim()))) {
          return { success: false, error: "Max output tokens must be a positive whole number." }
        }
        if (input.trim() !== (existing[limitKey] || "")) changes.set(limitKey, input.trim())
      }
      const enabled = formData.get(id + "_enabled")
      if (enabled === "true" || enabled === "false") changes.set(id + "_enabled", enabled)
    }
    for (const id of order.filter(isCustomProvider)) {
      const field = (suffix: string) => String(formData.get(id + suffix) || "").trim()
      const label = field("_label"), model = field("_model"), baseUrl = field("_base_url")
      const format = field("_format"), key = field("_api_key")
      let url: URL
      try { url = new URL(baseUrl) } catch { return { success: false, error: "Enter a valid provider base URL" } }
      if (!label || label.length > 80 || !model || model.length > 200 || !["ocr", "chat", "vision_json"].includes(format) ||
          !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        return { success: false, error: "Check the custom provider name, model, API format and base URL" }
      }
      if (!key && existing[id + "_api_key"] && existing[id + "_base_url"] !== baseUrl) {
        return { success: false, error: "Re-enter the API key for the changed base URL" }
      }
      changes.set(id + "_label", label)
      changes.set(id + "_format", format)
      changes.set(id + "_model", model)
      changes.set(id + "_base_url", baseUrl)
      if (key) changes.set(id + "_api_key", key)
    }
    const removed = (existing.llm_providers || "").split(",").filter((id) => isCustomProvider(id) && !order.includes(id))
    const obsolete = removed.flatMap((id) => ["_label", "_format", "_model", "_base_url", "_api_key", "_enabled", "_max_output_tokens"].map((suffix) => id + suffix))
    await prisma.$transaction([
      prisma.setting.deleteMany({ where: { userId: user.id, code: { in: obsolete } } }),
      ...Array.from(changes, ([code, value]) => prisma.setting.upsert({
        where: { userId_code: { code, userId: user.id } }, update: { value }, create: { userId: user.id, code, name: code, value },
      })),
    ])
  } else {
    for (const [key, value] of changes) await updateSettings(user.id, key, value)
  }
  if (changes.has("llm_providers")) revalidatePath("/unsorted")
  revalidatePath("/settings")
  return { success: true }
}

export async function testModelConnection(id: string, draft: ProviderDraft) {
  const user = await getCurrentUser()
  const meta = providerMeta(id)
  if (!config.selfHosted.isEnabled || !meta) return { success: false, message: "Unknown provider." }
  if (!draft || ![draft.model, draft.baseUrl, draft.format, draft.apiKey].every(v => typeof v === "string") ||
      !draft.model.trim() || draft.model.length > 200 || !["ocr", "chat", "vision_json"].includes(draft.format)) {
    return { success: false, message: "Enter a model and a valid API format." }
  }
  const saved = await getSettings(user.id, true)
  const settings = { ...saved, [meta.modelName]: draft.model.trim(), [id + "_format"]: draft.format }
  if (draft.maxOutputTokens !== undefined) {
    if (typeof draft.maxOutputTokens !== "string" || (draft.maxOutputTokens.trim() && !parseOutputTokenLimit(draft.maxOutputTokens.trim()))) {
      return { success: false, message: "Max output tokens must be a positive whole number." }
    }
    settings[id + "_max_output_tokens"] = draft.maxOutputTokens.trim()
  }
  if (meta.baseUrlName) {
    const baseUrl = draft.baseUrl.trim()
    let url: URL
    try { url = new URL(baseUrl) } catch { return { success: false, message: "Enter a valid base URL." } }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return { success: false, message: "Enter a valid HTTP or HTTPS base URL." }
    }
    if (saved[meta.apiKeyName] && (!draft.apiKey || draft.apiKey === saved[meta.apiKeyName]) && baseUrl !== (saved[meta.baseUrlName] || meta.defaultBaseUrl)) {
      return { success: false, message: "Enter the API key for the new base URL." }
    }
    settings[meta.baseUrlName] = baseUrl
  }
  settings[meta.apiKeyName] = draft.apiKey || (isCustomProvider(id) ? saved[meta.apiKeyName] || "" : "")
  const model = providerConfig(settings, id)
  if (!model || !isConfigured(model)) return { success: false, message: "Check the model, API key and endpoint." }
  try {
    await probeConnection(model)
    return { success: true, message: "Connected" }
  } catch (error) {
    const status = typeof error === "object" && error && "status" in error ? Number(error.status) : NaN
    const detail = error instanceof Error ? error.message : ""
    const code = Number.isInteger(status) && status >= 400 && status < 600 ? status : detail.match(/HTTP (\d{3})/)?.[1]
    if (code) return { success: false, message: `Connection failed (HTTP ${code}). Check the key and model access.` }
    if (/timeout|timed out|abort/i.test(detail)) return { success: false, message: "Connection test timed out." }
    return { success: false, message: "No valid response. Check the model, API format and endpoint." }
  }
}

export async function saveProfileAction(
  _prevState: ActionState<User> | null,
  formData: FormData
): Promise<ActionState<User>> {
  const user = await getCurrentUser()
  const validatedForm = userFormSchema.safeParse(Object.fromEntries(formData))

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  // Upload avatar
  let avatarUrl = user.avatar
  const avatarFile = formData.get("avatar") as File | null
  if (avatarFile instanceof File && avatarFile.size > 0) {
    try {
      const uploadedAvatarPath = await uploadStaticImage(user, avatarFile, "avatar.webp", 500, 500)
      avatarUrl = `/files/static/${path.basename(uploadedAvatarPath)}`
    } catch (error) {
      return { success: false, error: "Failed to upload avatar: " + error }
    }
  }

  // Upload business logo
  let businessLogoUrl = user.businessLogo
  const businessLogoFile = formData.get("businessLogo") as File | null
  if (businessLogoFile instanceof File && businessLogoFile.size > 0) {
    try {
      const uploadedBusinessLogoPath = await uploadStaticImage(user, businessLogoFile, "businessLogo.png", 500, 500)
      businessLogoUrl = `/files/static/${path.basename(uploadedBusinessLogoPath)}`
    } catch (error) {
      return { success: false, error: "Failed to upload business logo: " + error }
    }
  }

  // Update user
  await updateUser(user.id, {
    name: validatedForm.data.name !== undefined ? validatedForm.data.name : user.name,
    avatar: avatarUrl,
    businessName: validatedForm.data.businessName !== undefined ? validatedForm.data.businessName : user.businessName,
    businessAddress:
      validatedForm.data.businessAddress !== undefined ? validatedForm.data.businessAddress : user.businessAddress,
    businessBankDetails:
      validatedForm.data.businessBankDetails !== undefined
        ? validatedForm.data.businessBankDetails
        : user.businessBankDetails,
    businessLogo: businessLogoUrl,
  })

  revalidatePath("/settings/profile")
  revalidatePath("/settings/business")
  return { success: true }
}

export async function addProjectAction(userId: string, data: Prisma.ProjectCreateInput) {
  const validatedForm = projectFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const project = await createProject(userId, {
    code: codeFromName(validatedForm.data.name),
    name: validatedForm.data.name,
    llm_prompt: validatedForm.data.llm_prompt || null,
    color: validatedForm.data.color || randomHexColor(),
  })
  revalidatePath("/settings/projects")

  return { success: true, project }
}

export async function editProjectAction(userId: string, code: string, data: Prisma.ProjectUpdateInput) {
  const validatedForm = projectFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const project = await updateProject(userId, code, {
    name: validatedForm.data.name,
    llm_prompt: validatedForm.data.llm_prompt,
    color: validatedForm.data.color || "",
  })
  revalidatePath("/settings/projects")

  return { success: true, project }
}

export async function deleteProjectAction(userId: string, code: string) {
  try {
    await deleteProject(userId, code)
  } catch (error) {
    return { success: false, error: "Failed to delete project" + error }
  }
  revalidatePath("/settings/projects")
  return { success: true }
}

export async function addCurrencyAction(userId: string, data: Prisma.CurrencyCreateInput) {
  const validatedForm = currencyFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const currency = await createCurrency(userId, {
    code: validatedForm.data.code,
    name: validatedForm.data.name,
  })
  revalidatePath("/settings/currencies")

  return { success: true, currency }
}

export async function editCurrencyAction(userId: string, code: string, data: Prisma.CurrencyUpdateInput) {
  const validatedForm = currencyFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const currency = await updateCurrency(userId, code, { name: validatedForm.data.name })
  revalidatePath("/settings/currencies")
  return { success: true, currency }
}

export async function deleteCurrencyAction(userId: string, code: string) {
  try {
    await deleteCurrency(userId, code)
  } catch (error) {
    return { success: false, error: "Failed to delete currency" + error }
  }
  revalidatePath("/settings/currencies")
  return { success: true }
}

export async function addCategoryAction(userId: string, data: Prisma.CategoryCreateInput) {
  const validatedForm = categoryFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const code = codeFromName(validatedForm.data.name)
  try {
    const category = await createCategory(userId, {
      code,
      name: validatedForm.data.name,
      llm_prompt: validatedForm.data.llm_prompt,
      color: validatedForm.data.color || "",
    })
    revalidatePath("/settings/categories")

    return { success: true, category }
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return {
        success: false,
        error: `Category with the code "${code}" already exists. Try a different name.`,
      }
    }
    return { success: false, error: "Failed to create category" }
  }
}

export async function editCategoryAction(userId: string, code: string, data: Prisma.CategoryUpdateInput) {
  const validatedForm = categoryFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const category = await updateCategory(userId, code, {
    name: validatedForm.data.name,
    llm_prompt: validatedForm.data.llm_prompt,
    color: validatedForm.data.color || "",
  })
  revalidatePath("/settings/categories")

  return { success: true, category }
}

export async function deleteCategoryAction(userId: string, code: string) {
  try {
    await deleteCategory(userId, code)
  } catch (error) {
    return { success: false, error: "Failed to delete category" + error }
  }
  revalidatePath("/settings/categories")
  return { success: true }
}

function refreshFieldForms() {
  revalidatePath("/settings/fields")
  revalidatePath("/unsorted")
  revalidatePath("/transactions/[transactionId]", "page")
}

export async function addFieldAction(userId: string, data: Prisma.FieldCreateInput) {
  const validatedForm = fieldFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const field = await createField(userId, {
    code: codeFromName(validatedForm.data.name),
    name: validatedForm.data.name,
    type: validatedForm.data.type,
    llm_prompt: validatedForm.data.llm_prompt,
    isVisibleInList: validatedForm.data.isVisibleInList,
    isVisibleInAnalysis: validatedForm.data.isVisibleInAnalysis,
    isRequired: validatedForm.data.isRequired,
    isExtra: true,
  })
  refreshFieldForms()

  return { success: true, field }
}

export async function editFieldAction(userId: string, code: string, data: Prisma.FieldUpdateInput) {
  const validatedForm = fieldFormSchema.safeParse(data)

  if (!validatedForm.success) {
    return { success: false, error: validatedForm.error.message }
  }

  const field = await updateField(userId, code, {
    name: validatedForm.data.name,
    type: validatedForm.data.type,
    llm_prompt: validatedForm.data.llm_prompt,
    isVisibleInList: validatedForm.data.isVisibleInList,
    isVisibleInAnalysis: validatedForm.data.isVisibleInAnalysis,
    isRequired: validatedForm.data.isRequired,
  })
  refreshFieldForms()

  return { success: true, field }
}

export async function deleteFieldAction(userId: string, code: string) {
  try {
    await deleteField(userId, code)
  } catch (error) {
    return { success: false, error: "Failed to delete field" + error }
  }
  refreshFieldForms()
  return { success: true }
}
