"use client"

import { currencyDigits, currencyStep } from "@/lib/money"

import { previewMissingFields } from "@/app/(app)/transactions/fill-fields"
import { deleteTransactionAction, saveTransactionAction } from "@/app/(app)/transactions/actions"
import { ItemsDetectTool } from "@/components/agents/items-detect"
import ToolWindow from "@/components/agents/tool-window"
import { FormError } from "@/components/forms/error"
import { FormSelectCategory } from "@/components/forms/select-category"
import { FormSelectCurrency } from "@/components/forms/select-currency"
import { FormSelectProject } from "@/components/forms/select-project"
import { FormSelectType } from "@/components/forms/select-type"
import { FormInput, FormTextarea } from "@/components/forms/simple"
import { Button } from "@/components/ui/button"
import { TransactionData } from "@/models/transactions"
import { Category, Currency, Field, Project } from "@/prisma/client"
import type { Transaction } from "@/types/transaction"
import { format } from "date-fns"
import { Loader2, Save, Trash2 } from "lucide-react"
import { useRouter } from "next/navigation"
import { startTransition, useActionState, useEffect, useMemo, useState } from "react"

export default function TransactionEditForm({
  transaction,
  readings,
  categories,
  projects,
  currencies,
  fields,
  settings,
}: {
  transaction: Transaction
  readings: { fileId: string; filename: string; model: string }[]
  categories: Category[]
  projects: Project[]
  currencies: Currency[]
  fields: Field[]
  settings: Record<string, string>
}) {
  const router = useRouter()
  const [deleteState, deleteAction, isDeleting] = useActionState(deleteTransactionAction, null)
  const [saveState, saveAction, isSaving] = useActionState(saveTransactionAction, null)

  const [filling, setFilling] = useState(false)
  const [targetField, setTargetField] = useState("")
  const [fieldMessage, setFieldMessage] = useState("")
  const extraFields = fields.filter((field) => field.isExtra)
  const [formData, setFormData] = useState({
    name: transaction.name || "",
    merchant: transaction.merchant || "",
    description: transaction.description || "",
    total: transaction.total ? transaction.total / 100 : 0.0,
    currencyCode: transaction.currencyCode || settings.default_currency,
    convertedTotal: transaction.convertedTotal ? transaction.convertedTotal / 100 : 0.0,
    convertedCurrencyCode: transaction.convertedCurrencyCode,
    type: transaction.type || "expense",
    categoryCode: transaction.categoryCode || settings.default_category,
    projectCode: transaction.projectCode || settings.default_project,
    issuedAt: transaction.issuedAt ? format(transaction.issuedAt, "yyyy-MM-dd") : "",
    note: transaction.note || "",
    items: transaction.items || [],
    ...extraFields.reduce(
      (acc, field) => {
        acc[field.code] = transaction.extra?.[field.code as keyof typeof transaction.extra] ?? ""
        return acc
      },
      {} as Record<string, any>
    ),
  })

  const blankCodes = extraFields.filter((f) => f.llm_prompt?.trim() && String(Reflect.get(formData, f.code) ?? "").trim() === "").map((f) => f.code)
  async function fillMissing(fileId: string) {
    if (filling || !blankCodes.length) return
    setFilling(true)
    setFieldMessage("")
    try {
      const { output, unavailable } = await previewMissingFields(transaction.id, fileId, targetField && blankCodes.includes(targetField) ? [targetField] : blankCodes)
      setFormData((current) => ({
        ...current,
        ...Object.fromEntries(Object.entries(output).filter(([code]) => String(Reflect.get(current, code) ?? "").trim() === "")),
      }))
      const count = Object.keys(output).length
      const summary = count ? `${count} ${count === 1 ? "field" : "fields"} filled. Review and save the transaction.` : "No supported value found."
      setFieldMessage(unavailable ? summary + " Some field instructions could not be processed." : summary)
    } catch (error) {
      setFieldMessage(error instanceof Error ? error.message : "Could not fill the fields.")
    } finally {
      setFilling(false)
    }
  }

  const fieldMap = useMemo(() => {
    return fields.reduce(
      (acc, field) => {
        acc[field.code] = field
        return acc
      },
      {} as Record<string, Field>
    )
  }, [fields])

  const handleDelete = async () => {
    if (confirm("Are you sure? This will delete the transaction with all the files permanently")) {
      startTransition(async () => {
        await deleteAction(transaction.id)
        router.back()
      })
    }
  }

  useEffect(() => {
    if (saveState?.success) {
      router.back()
    }
  }, [saveState, router])

  return (
    <form action={saveAction} className="space-y-4">
      <input type="hidden" name="transactionId" value={transaction.id} />

      <FormInput
        title={fieldMap.name.name}
        name="name"
        defaultValue={formData.name}
        isRequired={fieldMap.name.isRequired}
      />

      <FormInput
        title={fieldMap.merchant.name}
        name="merchant"
        defaultValue={formData.merchant}
        isRequired={fieldMap.merchant.isRequired}
      />

      <FormInput
        title={fieldMap.description.name}
        name="description"
        defaultValue={formData.description}
        isRequired={fieldMap.description.isRequired}
      />

      <div className="flex flex-row gap-4">
        <FormInput
          title={fieldMap.total.name}
          type="number"
          step={currencyStep(formData.currencyCode)}
          name="total"
          defaultValue={formData.total.toFixed(currencyDigits(formData.currencyCode))}
          className="w-32"
          isRequired={fieldMap.total.isRequired}
        />

        <FormSelectCurrency
          title={fieldMap.currencyCode.name}
          name="currencyCode"
          value={formData.currencyCode}
          onValueChange={(value) => {
            setFormData({ ...formData, currencyCode: value })
          }}
          currencies={currencies}
          isRequired={fieldMap.currencyCode.isRequired}
        />

        <FormSelectType
          title={fieldMap.type.name}
          name="type"
          defaultValue={formData.type}
          isRequired={fieldMap.type.isRequired}
        />
      </div>

      <div className="flex flex-row flex-grow gap-4">
        <FormInput
          title={fieldMap.issuedAt.name}
          type="date"
          name="issuedAt"
          defaultValue={formData.issuedAt}
          isRequired={fieldMap.issuedAt.isRequired}
        />
        {formData.currencyCode !== settings.default_currency || formData.convertedTotal !== 0 ? (
          <>
            {formData.convertedTotal !== null && (
              <FormInput
                title={`Total converted to ${formData.convertedCurrencyCode || "UNKNOWN CURRENCY"}`}
                type="number"
                step={currencyStep(formData.convertedCurrencyCode || settings.default_currency)}
                name="convertedTotal"
                defaultValue={formData.convertedTotal.toFixed(currencyDigits(formData.convertedCurrencyCode || settings.default_currency))}
                isRequired={fieldMap.convertedTotal.isRequired}
                className="max-w-36"
              />
            )}
            {formData.convertedCurrencyCode === settings.default_currency && (
              <input type="hidden" name="convertedCurrencyCode" value={formData.convertedCurrencyCode} />
            )}
            {(!formData.convertedCurrencyCode || formData.convertedCurrencyCode !== settings.default_currency) && (
              <FormSelectCurrency
                title="Convert to"
                name="convertedCurrencyCode"
                value={formData.convertedCurrencyCode || settings.default_currency}
                onValueChange={(value) => setFormData({ ...formData, convertedCurrencyCode: value })}
                currencies={currencies}
                isRequired={fieldMap.convertedCurrencyCode.isRequired}
              />
            )}
          </>
        ) : (
          <></>
        )}
      </div>

      <div className="flex flex-row gap-4">
        <FormSelectCategory
          title={fieldMap.categoryCode.name}
          categories={categories}
          name="categoryCode"
          defaultValue={formData.categoryCode}
          isRequired={fieldMap.categoryCode.isRequired}
        />

        <FormSelectProject
          title={fieldMap.projectCode.name}
          projects={projects}
          name="projectCode"
          defaultValue={formData.projectCode}
          isRequired={fieldMap.projectCode.isRequired}
        />
      </div>

      <FormTextarea
        title={fieldMap.note.name}
        name="note"
        defaultValue={formData.note}
        className="h-24"
        isRequired={fieldMap.note.isRequired}
      />

      {readings.length > 0 && blankCodes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Field to fill from saved text" className="rounded-md border bg-background px-2 py-1.5 text-sm"
            disabled={filling} value={blankCodes.includes(targetField) ? targetField : ""} onChange={(e) => setTargetField(e.target.value)}>
            <option value="">All empty fields</option>
            {extraFields.filter((field) => blankCodes.includes(field.code)).map((field) => (
              <option key={field.code} value={field.code}>{field.name}</option>
            ))}
          </select>
          {readings.map((reading) => (
            <Button key={reading.fileId} type="button" variant="outline" disabled={filling || isSaving}
              title={reading.model} onClick={() => fillMissing(reading.fileId)}>
              {filling ? "Filling fields…" : "Fill empty fields from saved text"}{readings.length > 1 ? " · " + reading.filename : ""}
            </Button>
          ))}
        </div>
      )}
      {fieldMessage && <p role="status" className="text-sm">{fieldMessage}</p>}

      <div className="flex flex-wrap gap-4">
        {extraFields.map((field) => (
          <FormInput
            key={field.code}
            type="text"
            title={field.name}
            name={field.code}
            value={String(Reflect.get(formData, field.code) ?? "")}
            onChange={(e) => setFormData((current) => ({ ...current, [field.code]: e.target.value }))}
            isRequired={field.isRequired}
            className={field.type === "number" ? "max-w-36" : "max-w-full"}
          />
        ))}
      </div>

      {formData.items && Array.isArray(formData.items) && formData.items.length > 0 && (
        <ToolWindow title="Detected items">
          <ItemsDetectTool data={formData as TransactionData} />
        </ToolWindow>
      )}

      <div className="flex justify-between space-x-4 pt-6">
        <Button type="button" onClick={handleDelete} variant="destructive" disabled={isDeleting}>
          <>
            <Trash2 className="h-4 w-4" />
            {isDeleting ? "⏳ Deleting..." : "Delete "}
          </>
        </Button>

        <Button type="submit" disabled={isSaving || filling}>
          {isSaving ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Saving...
            </>
          ) : (
            <>
              <Save className="h-4 w-4" />
              Save Transaction
            </>
          )}
        </Button>
      </div>

      <div>
        {deleteState?.error && <FormError>{deleteState.error}</FormError>}
        {saveState?.error && <FormError>{saveState.error}</FormError>}
      </div>
    </form>
  )
}
