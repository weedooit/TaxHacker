"use client"

import { fieldsToJsonSchema } from "@/ai/schema"
import { saveSettingsAction, testModelConnection } from "@/app/(app)/settings/actions"
import { FormError } from "@/components/forms/error"
import { FormTextarea } from "@/components/forms/simple"
import { Button } from "@/components/ui/button"
import { Card, CardTitle } from "@/components/ui/card"
import { isCustomProvider, providerMeta, PROVIDERS } from "@/lib/llm-providers"
import { Field } from "@/prisma/client"
import type { DragEndEvent } from "@dnd-kit/core"
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core"
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { CircleCheckBig, Edit, GripVertical } from "lucide-react"
import Link from "next/link"
import { type FormEvent, useRef, useState } from "react"

const EMPTY_PROVIDER_VALUES = { apiKey: "", model: "", baseUrl: "" }

function getInitialProviderOrder(settings: Record<string, string>) {
  let order: string[] = []
  if (settings.llm_providers === undefined) {
    order = ["openai", "google", "mistral", "openai_compatible"]
  } else {
    order = settings.llm_providers.split(",").map((p) => p.trim())
  }
  // Remove duplicates and keep only valid providers
  return order.filter((key, idx) => Boolean(providerMeta(key)) && order.indexOf(key) === idx)
}

export default function LLMSettingsForm({
  settings,
  fields,
  isSelfHosted,
}: {
  settings: Record<string, string>
  fields: Field[]
  isSelfHosted: boolean
}) {
  const [saveState, setSaveState] = useState<Awaited<ReturnType<typeof saveSettingsAction>> | null>(null)
  const [pending, setPending] = useState(false)
  async function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const data = new FormData(event.currentTarget)
    setPending(true)
    setSaveState(null)
    try {
      setSaveState(await saveSettingsAction(null, data))
    } catch {
      setSaveState({ success: false, error: "Could not save settings." })
    } finally {
      setPending(false)
    }
  }
  const [providerOrder, setProviderOrder] = useState<string[]>(getInitialProviderOrder(settings))

  // Controlled values for each provider
  const [providerValues, setProviderValues] = useState(() => {
    const values: Record<string, { apiKey: string; model: string; baseUrl: string }> = {}
    for (const id of [...new Set([...PROVIDERS.map((p) => p.key), ...getInitialProviderOrder(settings)])]) {
      const provider = providerMeta(id)!
      values[provider.key] = {
        apiKey: settings[provider.apiKeyName] || "",
        model: settings[provider.modelName] || provider.defaultModelName,
        baseUrl: provider.baseUrlName ? settings[provider.baseUrlName] || provider.defaultBaseUrl || "" : "",
      }
    }
    return values
  })

  function handleProviderValueChange(providerKey: string, field: "apiKey" | "model" | "baseUrl", value: string) {
    setProviderValues((prev) => ({
      ...prev,
      [providerKey]: {
        ...(prev[providerKey] ?? EMPTY_PROVIDER_VALUES),
        [field]: value,
      },
    }))
  }

  return (
    <>
      <form onSubmit={saveForm} className="space-y-4">
        {isSelfHosted && (
          <div className="space-y-2">
            <label className="text-sm font-medium">LLM providers</label>
            <DndProviderBlocks
              settings={settings}
              providerOrder={providerOrder}
              setProviderOrder={setProviderOrder}
              providerValues={providerValues}
              handleProviderValueChange={handleProviderValueChange}
            />
            <label className="block text-sm">Add a provider
              <select className="ml-2 rounded border px-2 py-1" value="" onChange={(event) => {
                if (!event.target.value) return
                const id = event.target.value === "custom" ? "custom_" + crypto.randomUUID() : event.target.value
                setProviderOrder((order) => [...order, id])
              }}>
                <option value="">Choose a provider</option>
                {PROVIDERS.filter((p) => !providerOrder.includes(p.key)).map((p) =>
                  <option key={p.key} value={p.key}>{p.label}</option>)}
                <option value="custom">Custom provider</option>
              </select>
            </label>
            <small className="text-muted-foreground">Drag provider blocks to reorder. First is highest priority.</small>
          </div>
        )}

        {isSelfHosted && <input type="hidden" name="llm_providers" value={providerOrder.join(",")} />}

        <FormTextarea
          title="Prompt for File Analysis Form"
          name="prompt_analyse_new_file"
          defaultValue={settings.prompt_analyse_new_file}
          className="h-96"
        />

        <div className="flex flex-row items-center gap-4">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving..." : "Save Settings"}
          </Button>
          {saveState?.success && (
            <p className="text-green-500 flex flex-row items-center gap-2">
              <CircleCheckBig />
              Saved!
            </p>
          )}
        </div>

        {saveState?.error && <FormError>{saveState.error}</FormError>}
      </form>

      <Card className="flex flex-col gap-4 p-4 bg-accent mt-20">
        <CardTitle className="flex flex-row justify-between items-center gap-2">
          <span className="text-md font-medium">
            Current JSON Schema for{" "}
            <a
              href="https://platform.openai.com/docs/guides/structured-outputs?api-mode=responses&lang=javascript"
              target="_blank"
              className="underline"
            >
              structured output
            </a>
          </span>
          <Link
            href="/settings/fields"
            className="text-xs underline inline-flex flex-row items-center gap-1 text-muted-foreground"
          >
            <Edit className="w-4 h-4" /> Edit Fields
          </Link>
        </CardTitle>
        <pre className="text-xs overflow-hidden text-ellipsis">
          {JSON.stringify(fieldsToJsonSchema(fields), null, 2)}
        </pre>
      </Card>
    </>
  )
}

type DndProviderBlocksProps = {
  settings: Record<string, string>
  providerOrder: string[]
  setProviderOrder: React.Dispatch<React.SetStateAction<string[]>>
  providerValues: Record<string, { apiKey: string; model: string; baseUrl: string }>
  handleProviderValueChange: (providerKey: string, field: "apiKey" | "model" | "baseUrl", value: string) => void
}

function DndProviderBlocks({
  settings,
  providerOrder,
  setProviderOrder,
  providerValues,
  handleProviderValueChange,
}: DndProviderBlocksProps) {
  const sensors = useSensors(useSensor(PointerSensor))
  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = providerOrder.indexOf(active.id as string)
    const newIndex = providerOrder.indexOf(over.id as string)
    setProviderOrder(arrayMove(providerOrder, oldIndex, newIndex))
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={providerOrder} strategy={verticalListSortingStrategy}>
        {providerOrder.map((providerKey) => (
          <SortableProviderBlock
            key={providerKey}
            id={providerKey}
            settings={settings}
            onRemove={() => setProviderOrder((order) => order.filter((key) => key !== providerKey))}
            providerKey={providerKey}
            value={providerValues[providerKey] ?? EMPTY_PROVIDER_VALUES}
            handleValueChange={handleProviderValueChange}
          />
        ))}
      </SortableContext>
    </DndContext>
  )
}

type SortableProviderBlockProps = {
  id: string
  settings: Record<string, string>
  onRemove: () => void
  providerKey: string
  value: { apiKey: string; model: string; baseUrl: string }
  handleValueChange: (providerKey: string, field: "apiKey" | "model" | "baseUrl", value: string) => void
}

function SortableProviderBlock({ id, settings, onRemove, providerKey, value, handleValueChange }: SortableProviderBlockProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })

  const provider = providerMeta(providerKey)
  const custom = isCustomProvider(providerKey)
  const [enabled, setEnabled] = useState(settings[id + "_enabled"] !== "false")
  const [format, setFormat] = useState(settings[id + "_format"] || "chat")
  const [maxOutputTokens, setMaxOutputTokens] = useState(settings[id + "_max_output_tokens"] || "")
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null)
  const revision = useRef(0)
  function resetTest() {
    revision.current++
    setResult(null)
  }
  async function test() {
    const version = revision.current
    setChecking(true)
    setResult(null)
    try {
      const response = await testModelConnection(id, { ...value, format, maxOutputTokens: format === "ocr" ? undefined : maxOutputTokens })
      if (revision.current === version) setResult(response)
    } catch {
      if (revision.current === version) setResult({ success: false, message: "Could not complete the connection test." })
    } finally {
      setChecking(false)
    }
  }
  if (!provider) return null
  return (
    <div
      ref={setNodeRef}
      onChange={resetTest}
      style={{
        transform: transform ? `translateY(${transform.y}px)` : undefined,
        transition,
        opacity: isDragging ? 0.6 : 1,
      }}
      className={`bg-muted rounded-lg p-4 shadow flex flex-col gap-2 mb-2`}
    >
      <div className="flex flex-row items-center gap-2 mb-2">
        {/* Drag handle */}
        <span
          {...attributes}
          {...listeners}
          className="cursor-grab p-1 rounded hover:bg-accent transition inline-flex items-center"
          aria-label="Drag to reorder"
        >
          <GripVertical className="w-5 h-5 text-muted-foreground" />
        </span>
        {custom ? (
          <>
            <input aria-label="Provider name" name={id + "_label"} defaultValue={settings[id + "_label"] || ""}
              placeholder="Provider name" required maxLength={80} className="min-w-0 flex-1 rounded border px-2 py-1" />
            <Button type="button" variant="ghost" size="sm" onClick={onRemove}>Remove</Button>
          </>
        ) : <span className="font-semibold">{provider.label}</span>}
      </div>
      {custom && (
        <label className="text-sm">API format
          <select name={id + "_format"} value={format} onChange={event => setFormat(event.target.value)}
            className="ml-2 rounded border px-2 py-1">
            <option value="chat">OpenAI-compatible chat</option>
            <option value="vision_json">Image + Settings fields (llama.cpp JSON)</option>
            <option value="ocr">OCR (multipart /ocr)</option>
          </select>
        </label>
      )}
      <div className="flex flex-row gap-4 items-center">
        <input
          type="password"
          autoComplete={custom ? "new-password" : "off"}
          aria-label="API key"
          name={provider.apiKeyName}
          value={value.apiKey || ""}
          onChange={(e) => handleValueChange(provider.key, "apiKey", e.target.value)}
          className="flex-1 border rounded px-2 py-1"
          placeholder={custom ? "API key (blank keeps the saved key)" : provider.baseUrlName ? "API key (optional)" : "API key"}
        />
        <input
          type="text"
          name={provider.modelName}
          required={custom}
          aria-label="Model name"
          value={value.model || ""}
          onChange={(e) => handleValueChange(provider.key, "model", e.target.value)}
          className="flex-1 border rounded px-2 py-1"
          placeholder="Model name"
        />
      </div>
      {provider.baseUrlName && (
        <input
          type="text"
          name={provider.baseUrlName}
          required={custom}
          aria-label="Base URL"
          value={value.baseUrl || ""}
          onChange={(e) => handleValueChange(provider.key, "baseUrl", e.target.value)}
          className="w-full border rounded px-2 py-1"
          placeholder="Base URL (e.g. http://localhost:11434/v1)"
        />
      )}
      {format !== "ocr" && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Max output tokens
          <input type="number" min="1" step="1" name={id + "_max_output_tokens"} value={maxOutputTokens}
            onChange={event => setMaxOutputTokens(event.target.value)} placeholder="Default"
            className="w-28 rounded border px-2 py-1" />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-sm">
          <input type="checkbox" role="switch" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
          Active
        </label>
        <input type="hidden" name={id + "_enabled"} value={String(enabled)} />
        <Button type="button" size="sm" variant="outline" onClick={test} disabled={checking || !value.model.trim()}>
          {checking ? "Testing…" : "Test connection"}
        </Button>
        <span role="status" className={result?.success ? "text-sm text-green-700 dark:text-green-400" : "text-sm text-muted-foreground"}>
          {result?.message}
        </span>
      </div>
      {provider.apiDoc && (
        <small className="text-muted-foreground">
          Get your API key from{" "}
          <a href={provider.apiDoc} target="_blank" className="underline">
            {provider.apiDocLabel}
          </a>
        </small>
      )}
    </div>
  )
}
