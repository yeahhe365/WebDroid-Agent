export type TaskTemplate = {
  id: string
  name: string
  prompt: string
  createdAt: number
}

export const TASK_TEMPLATES_KEY = 'webdroid.taskTemplates.v1'

// The picker can display recoverable records. A mutation must read the
// entire library successfully before replacing the stored value.
export function loadTaskTemplates() {
  try {
    const raw = globalThis.localStorage.getItem(TASK_TEMPLATES_KEY)
    const parsed: unknown = raw === null ? [] : JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const templates = parsed.filter(isTaskTemplate)
      return { templates, readFailed: templates.length !== parsed.length }
    }
  } catch {
    // Keep unreadable data intact, including after a transient storage failure.
  }
  return { templates: [] as TaskTemplate[], readFailed: true }
}

export function readTaskTemplates(): TaskTemplate[] {
  return loadTaskTemplates().templates
}

export function saveTaskTemplate(
  name: string,
  prompt: string,
  options: { id?: string; now?: number } = {},
): TaskTemplate | null {
  const cleanName = name.trim()
  const cleanPrompt = prompt.trim()
  if (!cleanName || !cleanPrompt) return null
  const template: TaskTemplate = {
    id: options.id ?? createTemplateId(),
    name: cleanName,
    prompt: cleanPrompt,
    createdAt: options.now ?? Date.now(),
  }
  try {
    const { templates, readFailed } = loadTaskTemplates()
    if (readFailed) return null
    const kept = templates.filter((item) => item.id !== template.id)
    globalThis.localStorage.setItem(TASK_TEMPLATES_KEY, JSON.stringify([template, ...kept]))
    return template
  } catch {
    return null
  }
}

export function deleteTaskTemplate(id: string): boolean {
  try {
    const { templates, readFailed } = loadTaskTemplates()
    if (readFailed) return false
    const kept = templates.filter((item) => item.id !== id)
    if (kept.length !== templates.length) {
      globalThis.localStorage.setItem(TASK_TEMPLATES_KEY, JSON.stringify(kept))
    }
    return true
  } catch {
    return false
  }
}

/** Returns unique field names in first-appearance order. Repeated fields are filled together. */
export function taskTemplateFields(prompt: string): string[] {
  const fields = new Set<string>()
  for (const match of prompt.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    const field = match[1]?.trim()
    if (field) fields.add(field)
  }
  return [...fields]
}

export function fillTaskTemplate(prompt: string, values: Readonly<Record<string, string>>): string {
  return prompt.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (placeholder, rawField: string) => {
    const field = rawField.trim()
    return Object.prototype.hasOwnProperty.call(values, field) ? values[field] : placeholder
  })
}

function isTaskTemplate(value: unknown): value is TaskTemplate {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<TaskTemplate>
  return typeof candidate.id === 'string' && typeof candidate.name === 'string' &&
    typeof candidate.prompt === 'string' && typeof candidate.createdAt === 'number'
}

function createTemplateId() {
  return globalThis.crypto?.randomUUID?.() ?? `template-${Date.now()}-${Math.random().toString(36).slice(2)}`
}
