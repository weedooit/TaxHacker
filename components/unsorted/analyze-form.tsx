"use client"

import { useNotification } from "@/app/(app)/context"
import { analyzeFileAction, deleteUnsortedFileAction, saveFileAsTransactionAction } from "@/app/(app)/unsorted/actions"
import { CurrencyConverterTool } from "@/components/agents/currency-converter"
import { ItemsDetectTool } from "@/components/agents/items-detect"
import ToolWindow from "@/components/agents/tool-window"
import { FormError } from "@/components/forms/error"
import { FormSelectCategory } from "@/components/forms/select-category"
import { FormSelectCurrency } from "@/components/forms/select-currency"
import { FormSelectProject } from "@/components/forms/select-project"
import { FormSelectType } from "@/components/forms/select-type"
import { FormInput, FormTextarea } from "@/components/forms/simple"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Category, Currency, Field, File, Project } from "@/prisma/client"
import { format, isValid } from "date-fns"
import { ArrowDownToLine, Brain, Loader2, Trash2 } from "lucide-react"
import { startTransition, useActionState, useMemo, useState } from "react"
import { DuplicateModal } from "../transactions/duplicate-modal"
import { ActionState } from "@/lib/actions"
import type { Transaction } from "@/types/transaction"
import { deleteTransactionAction } from "@/app/(app)/transactions/actions"
import type { AnalysisModelOption } from "@/lib/analysis-models"
import { fieldsFromTranscription } from "@/ai/transcription-fields"
import { readBlockDocument, savedModelReading } from "@/lib/model-reading"

export default function AnalyzeForm({
  file,
  categories,
  projects,
  currencies,
  fields,
  settings,
  models,
}: {
  file: File
  categories: Category[]
  projects: Project[]
  currencies: Currency[]
  fields: Field[]
  settings: Record<string, string>
  models?: AnalysisModelOption[]
}) {
  const { showNotification } = useNotification()
  const [reading, setReading] = useState(() => savedModelReading(file.metadata))
  const [selectedId, setSelectedId] = useState(() => {
    const previous = models?.find(model => model.id === reading?.providerId && model.model === reading?.model)
    return previous && reading && (reading.imageFields || readBlockDocument(reading.text)) ? previous.id : ""
  })
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analyzeStep, setAnalyzeStep] = useState<string>("")
  const [analyzeError, setAnalyzeError] = useState<string>("")
  const [deleteState, deleteAction, isDeleting] = useActionState(deleteUnsortedFileAction, null)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [isDuplicateModalOpen, setIsDuplicateModalOpen] = useState(false)
  const [duplicateData, setDuplicateData] = useState<ActionState<Transaction>["duplicateData"] | null>(null)
  const [pendingFormData, setPendingFormData] = useState<FormData | null>(null)

  const fieldMap = useMemo(() => {
    return fields.reduce(
      (acc, field) => {
        acc[field.code] = field
        return acc
      },
      {} as Record<string, Field>
    )
  }, [fields])

  const extraFields = useMemo(() => fields.filter((field) => field.isExtra), [fields])
  const defaultFormState = useMemo(() => {
    const baseState = {
      name: file.filename,
      merchant: "",
      description: "",
      type: settings.default_type,
      total: "" as string | number,
      currencyCode: settings.default_currency,
      convertedTotal: 0.0,
      convertedCurrencyCode: settings.default_currency,
      categoryCode: settings.default_category,
      projectCode: settings.default_project,
      issuedAt: "",
      note: "",
      text: "",
      items: [],
    }

    // Add extra fields
    const extraFieldsState = extraFields.reduce(
      (acc, field) => {
        acc[field.code] = ""
        return acc
      },
      {} as Record<string, string>
    )

    return { ...baseState, ...extraFieldsState }
  }, [file.filename, settings, extraFields])
  const [previousOutput, setPreviousOutput] = useState(() =>
    (file.cachedParseResult ?? {}) as Record<string, unknown>
  )
  const [formData, setFormData] = useState(() => ({
    ...defaultFormState,
    ...(fieldMap.merchant?.llm_prompt && !previousOutput.merchant && reading?.text && !reading.imageFields
      ? fieldsFromTranscription(reading.text, { properties: { merchant: {} } })
      : {}),
    ...Object.fromEntries(Object.entries(previousOutput).filter(([, v]) => v !== null && v !== undefined && v !== "")),
  }))

  const exchangeDate = new Date(formData.issuedAt || Date.now())

  async function saveAsTransaction(formData: FormData) {
    setSaveError("")
    setIsSaving(true)
    startTransition(async () => {
      const result = await saveFileAsTransactionAction(null, formData)
      setIsSaving(false)

      if (result.success) {
        showNotification({ code: "global.banner", message: "Saved!", type: "success" })
        showNotification({ code: "sidebar.transactions", message: "new" })
        setTimeout(() => showNotification({ code: "sidebar.transactions", message: "" }), 3000)
      } else if (result.error === "DUPLICATE_FOUND" && result.duplicateData) {
        setDuplicateData(result.duplicateData)
        setPendingFormData(formData) // Save the form data so we can retry later
        setIsDuplicateModalOpen(true)
      } else {
        setSaveError(result.error ? result.error : "Something went wrong...")
        showNotification({ code: "global.banner", message: "Failed to save", type: "failed" })
      }
    })
  }

  const handleForceSave = () => {
    if (!pendingFormData) return

    setIsDuplicateModalOpen(false)

    const newFormData = new FormData()
    for (const [key, value] of pendingFormData.entries()) {
      newFormData.append(key, value)
    }
    newFormData.append("forceSave", "true")

    saveAsTransaction(newFormData)
  }

  const handleCancelDuplicate = () => {
    setIsDuplicateModalOpen(false)
    setPendingFormData(null)
    setDuplicateData(null)
  }
  const handleReplaceOld = async () => {
    if (!duplicateData || !pendingFormData) return

    setIsDuplicateModalOpen(false)
    setIsSaving(true)

    try {
      await deleteTransactionAction(null, duplicateData.existingTransaction.id)

      await saveAsTransaction(pendingFormData)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Failed to replace transaction")
    } finally {
      setIsSaving(false)
    }
  }

  const startAnalyze = async () => {
    setIsAnalyzing(true)
    setAnalyzeError("")
    try {
      setAnalyzeStep("Analyzing...")
      const results = await analyzeFileAction(file.id, selectedId || undefined)

      if (!results.success) {
        setAnalyzeError(results.error ? results.error : "Something went wrong...")
      } else {
        setAnalyzeError(results.data?.fieldWarning || "")
        setReading(results.data?.reading || null)
        const nonEmptyFields = Object.fromEntries(
          Object.entries(results.data?.output || {}).filter(
            ([_, value]) => value !== null && value !== undefined && value !== ""
          )
        )
        setFormData((current) => {
          if (!selectedId) return { ...current, ...nonEmptyFields }
          const next: Record<string, unknown> = { ...current }
          for (const [key, value] of Object.entries(previousOutput)) {
            if (next[key] === value) next[key] = Reflect.get(defaultFormState, key) ?? ""
          }
          return { ...current, ...next, ...nonEmptyFields }
        })
        setPreviousOutput(selectedId ? nonEmptyFields : { ...previousOutput, ...nonEmptyFields })
      }
    } catch (error) {
      console.error("Analysis failed:", error)
      setAnalyzeError(error instanceof Error ? error.message : "Analysis failed")
    } finally {
      setIsAnalyzing(false)
      setAnalyzeStep("")
    }
  }

  return (
    <>
      {file.isSplitted ? (
        <div className="flex justify-end">
          <Badge variant="outline">This file has been split up</Badge>
        </div>
      ) : (
        <div className="mb-4 flex flex-wrap items-end gap-2">
          {models && models.length > 0 && (
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
              Analysis model
              <select className="h-11 w-full rounded-md border bg-background px-2" value={selectedId}
                onChange={event => setSelectedId(event.target.value)} disabled={isAnalyzing}>
                <option value="">Automatic (priority order)</option>
                {models.map(({ id, name, model }) => <option key={id} value={id}>{name} · {model}</option>)}
              </select>
            </label>
          )}
          <Button className="min-h-11 flex-1 text-base" onClick={startAnalyze} disabled={isAnalyzing || models?.length === 0} data-analyze-button>
            {isAnalyzing ? (
              <>
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                <span>{analyzeStep}</span>
              </>
            ) : (
              <>
                <Brain className="mr-1 h-4 w-4" />
                <span>Analyze with AI</span>
              </>
            )}
          </Button>
        </div>
      )}

      <div>{analyzeError && <FormError>{analyzeError}</FormError>}</div>
      {reading && (
        <section aria-label="Raw model output" className="mb-5 min-w-0 space-y-2">
          <h3 className="text-sm font-semibold">Raw model output · {reading.model}</h3>
          {reading.text ? (
            <pre tabIndex={0} dir="auto" className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-3 text-sm">{reading.text}</pre>
          ) : <p className="text-sm text-muted-foreground">The model returned no text.</p>}
          {reading.verifiedFields && Object.keys(reading.verifiedFields).length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Values verified against the PDF</summary>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
                {Object.entries(reading.verifiedFields).map(([code, row]) => (
                  <div key={code}><dt className="text-muted-foreground">{fieldMap[code]?.name || code}</dt><dd>{row.label} · {row.value}</dd></div>
                ))}
              </dl>
            </details>
          )}
          {reading.pages && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Raw OCR response (JSON)</summary>
              {reading.pages.map((page, index) => (
                <pre key={index} tabIndex={0} aria-label={`Page ${index + 1}`} className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border p-3 text-xs">{page}</pre>
              ))}
            </details>
          )}
        </section>
      )}

      <form className="space-y-4" action={saveAsTransaction}>
        <input type="hidden" name="fileId" value={file.id} />
        <FormInput
          title={fieldMap.name.name}
          name="name"
          value={formData.name}
          onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
          required={fieldMap.name.isRequired}
        />

        <FormInput
          title={fieldMap.merchant.name}
          name="merchant"
          value={formData.merchant}
          onChange={(e) => setFormData((prev) => ({ ...prev, merchant: e.target.value }))}
          hideIfEmpty={!fieldMap.merchant.isVisibleInAnalysis}
          required={fieldMap.merchant.isRequired}
        />

        <FormInput
          title={fieldMap.description.name}
          name="description"
          value={formData.description}
          onChange={(e) => setFormData((prev) => ({ ...prev, description: e.target.value }))}
          hideIfEmpty={!fieldMap.description.isVisibleInAnalysis}
          required={fieldMap.description.isRequired}
        />

        <div className="flex flex-wrap gap-4">
          <FormInput
            title={fieldMap.total.name}
            name="total"
            type="number"
            step="any"
            value={formData.total}
            onChange={(e) => {
              const value = e.target.value
              setFormData((prev) => ({ ...prev, total: value }))
            }}
            className="w-32"
            required={fieldMap.total.isRequired}
          />

          <FormSelectCurrency
            title={fieldMap.currencyCode.name}
            currencies={currencies}
            name="currencyCode"
            value={formData.currencyCode}
            onValueChange={(value) => setFormData((prev) => ({ ...prev, currencyCode: value }))}
            hideIfEmpty={!fieldMap.currencyCode.isVisibleInAnalysis}
            required={fieldMap.currencyCode.isRequired}
          />

          <FormSelectType
            title={fieldMap.type.name}
            name="type"
            value={formData.type}
            onValueChange={(value) => setFormData((prev) => ({ ...prev, type: value }))}
            hideIfEmpty={!fieldMap.type.isVisibleInAnalysis}
            required={fieldMap.type.isRequired}
          />
        </div>

        {Number(formData.total) !== 0 && formData.currencyCode && formData.currencyCode !== settings.default_currency && isValid(exchangeDate) && (
          <ToolWindow title={`Exchange rate on ${format(exchangeDate, "LLLL dd, yyyy")}`}>
            <CurrencyConverterTool
              originalTotal={Number(formData.total)}
              originalCurrencyCode={formData.currencyCode}
              targetCurrencyCode={settings.default_currency}
              date={exchangeDate}
              onChange={(value) => setFormData((prev) => ({ ...prev, convertedTotal: value }))}
            />
            <input type="hidden" name="convertedCurrencyCode" value={settings.default_currency} />
          </ToolWindow>
        )}

        <div className="flex flex-row gap-4">
          <FormInput
            title={fieldMap.issuedAt.name}
            type="date"
            name="issuedAt"
            value={formData.issuedAt}
            onChange={(e) => setFormData((prev) => ({ ...prev, issuedAt: e.target.value }))}
            hideIfEmpty={!fieldMap.issuedAt.isVisibleInAnalysis}
            required={fieldMap.issuedAt.isRequired}
          />
        </div>

        <div className="flex flex-row gap-4">
          <FormSelectCategory
            title={fieldMap.categoryCode.name}
            categories={categories}
            name="categoryCode"
            value={formData.categoryCode}
            onValueChange={(value) => setFormData((prev) => ({ ...prev, categoryCode: value }))}
            placeholder="Select Category"
            hideIfEmpty={!fieldMap.categoryCode.isVisibleInAnalysis}
            required={fieldMap.categoryCode.isRequired}
          />

          {projects.length > 0 && (
            <FormSelectProject
              title={fieldMap.projectCode.name}
              projects={projects}
              name="projectCode"
              value={formData.projectCode}
              onValueChange={(value) => setFormData((prev) => ({ ...prev, projectCode: value }))}
              placeholder="Select Project"
              hideIfEmpty={!fieldMap.projectCode.isVisibleInAnalysis}
              required={fieldMap.projectCode.isRequired}
            />
          )}
        </div>

        <FormInput
          title={fieldMap.note.name}
          name="note"
          value={formData.note}
          onChange={(e) => setFormData((prev) => ({ ...prev, note: e.target.value }))}
          hideIfEmpty={!fieldMap.note.isVisibleInAnalysis}
          required={fieldMap.note.isRequired}
        />

        {reading?.pages && !fieldMap.vat && (
          <FormInput title="VAT amount" name="vat" value={String(formData["vat" as keyof typeof formData] ?? "")}
            onChange={(e) => setFormData(prev => ({ ...prev, vat: e.target.value }))} />
        )}
        {extraFields.map((field) => (
          <FormInput
            key={field.code}
            type="text"
            title={field.name}
            name={field.code}
            value={formData[field.code as keyof typeof formData]}
            onChange={(e) => setFormData((prev) => ({ ...prev, [field.code]: e.target.value }))}
            hideIfEmpty={!field.isVisibleInAnalysis}
            required={field.isRequired}
          />
        ))}

        {formData.items && formData.items.length > 0 && (
          <ToolWindow title="Detected items">
            <ItemsDetectTool file={file} data={{ ...formData, total: Number(formData.total) }} />
          </ToolWindow>
        )}

        <div className="hidden">
          <input type="text" name="items" value={JSON.stringify(formData.items)} readOnly />
          <FormTextarea
            title={fieldMap.text.name}
            name="text"
            value={formData.text}
            onChange={(e) => setFormData((prev) => ({ ...prev, text: e.target.value }))}
            hideIfEmpty={!fieldMap.text.isVisibleInAnalysis}
          />
        </div>

        <div className="flex justify-between gap-4 pt-6">
          <Button
            type="button"
            onClick={() => startTransition(() => deleteAction(file.id))}
            variant="destructive"
            disabled={isDeleting}
          >
            <Trash2 className="h-4 w-4" />
            {isDeleting ? "⏳ Deleting..." : "Delete"}
          </Button>

          <Button type="submit" disabled={isSaving} data-save-button>
            {isSaving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <ArrowDownToLine className="h-4 w-4" />
                Save as Transaction
              </>
            )}
          </Button>
        </div>

        <div>
          {deleteState?.error && <FormError>{deleteState.error}</FormError>}
          {saveError && <FormError>{saveError}</FormError>}
        </div>
      </form>
      <DuplicateModal
        isOpen={isDuplicateModalOpen}
        onOpenChange={setIsDuplicateModalOpen}
        duplicateData={duplicateData}
        onKeepBoth={handleForceSave} // This should trigger the action again with forceSave: true
        onReplaceOld={handleReplaceOld}
        onCancel={handleCancelDuplicate} // This should just close the modal
      />
    </>
  )
}
