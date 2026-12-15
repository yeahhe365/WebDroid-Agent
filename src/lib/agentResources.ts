export type AgentResourceStorage = Pick<Storage, 'getItem' | 'setItem'>

export type SecretRecord = {
  id: string
  label: string
  value: string
}

export type SecretDescriptor = Omit<SecretRecord, 'value'>

export type CustomToolDefinition = {
  name: string
  description: string
  result: string
}

export type CustomToolDescriptor = Omit<CustomToolDefinition, 'result'>

const SECRETS_KEY = 'webdroid-agent-secrets'
const CUSTOM_TOOLS_KEY = 'webdroid-agent-custom-tools'

export function loadSecretRecords(storage?: AgentResourceStorage) {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(SECRETS_KEY)
    return raw ? normalizeSecretRecords(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export async function loadSecretRecordsDecrypted(storage?: AgentResourceStorage) {
  const records = loadSecretRecords(storage)
  if (!records.length) return []
  const { decryptSecretValue, isSecretValueEncrypted } = await import('./secretVault')
  const decrypted: SecretRecord[] = []
  for (const record of records) {
    const value = await decryptSecretValue(record.value)
    if (!value || (isSecretValueEncrypted(record.value) && value === record.value)) {
      throw new Error('Cannot decrypt stored records.')
    }
    decrypted.push({ ...record, value })
  }
  return decrypted
}

// Serialize writes per store. Concurrent first writes could each initialize a
// different vault key. Skip superseded snapshots when typing quickly.
const pendingWrites = new WeakMap<AgentResourceStorage, Promise<boolean>>()

export async function saveSecretRecords(
  records: readonly SecretRecord[],
  storage?: AgentResourceStorage,
) {
  try {
    const target = storage ?? globalThis.localStorage
    const cloned = records.map((record) => ({ ...record }))
    const previous = pendingWrites.get(target) ?? Promise.resolve(true)
    const write: Promise<boolean> = previous
      .then(async () => {
        if (pendingWrites.get(target) !== write) return false
        if (cloned.length) {
          const { encryptSecretValues } = await import('./secretVault')
          await encryptSecretValues(cloned)
        }
        if (pendingWrites.get(target) !== write) return false
        target.setItem(SECRETS_KEY, serializeSecretRecords(cloned))
        return true
      })
      .catch(() => false)
    pendingWrites.set(target, write)
    const saved = await write
    if (pendingWrites.get(target) === write) pendingWrites.delete(target)
    return saved
  } catch {
    return false
  }
}

export function serializeSecretRecords(records: readonly SecretRecord[]) {
  return JSON.stringify(normalizeSecretRecords(records), null, 2)
}

export function parseSecretRecordsJson(raw: string) {
  const value: unknown = JSON.parse(raw)
  const records = normalizeSecretRecords(value)
  if (!Array.isArray(value) || records.length !== value.length) {
    throw new TypeError('Expected an array of records with unique IDs and non-empty values.')
  }
  return records
}

export function normalizeSecretRecords(value: unknown): SecretRecord[] {
  if (!Array.isArray(value)) {
    return []
  }

  const records: SecretRecord[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const id = readIdentifier(item.id)
    const label = readText(item.label) || id
    const secretValue = typeof item.value === 'string' ? item.value : ''
    if (!id || seen.has(id) || !secretValue) {
      continue
    }
    seen.add(id)
    records.push({ id, label, value: secretValue })
  }
  return records
}

export function secretDescriptors(records: readonly SecretRecord[]): SecretDescriptor[] {
  return records.map(({ id, label }) => ({ id, label }))
}

export function resolveSecretValue(records: readonly SecretRecord[], secretId: string) {
  return records.find((record) => record.id === secretId)?.value
}

export function loadCustomToolDefinitions(storage?: AgentResourceStorage) {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(CUSTOM_TOOLS_KEY)
    return raw ? normalizeCustomToolDefinitions(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export function saveCustomToolDefinitions(
  definitions: readonly CustomToolDefinition[],
  storage?: AgentResourceStorage,
) {
  try {
    const target = storage ?? globalThis.localStorage
    target.setItem(CUSTOM_TOOLS_KEY, serializeCustomToolDefinitions(definitions))
    return true
  } catch {
    return false
  }
}

export function serializeCustomToolDefinitions(definitions: readonly CustomToolDefinition[]) {
  return JSON.stringify(normalizeCustomToolDefinitions(definitions), null, 2)
}

export function parseCustomToolDefinitionsJson(raw: string) {
  const value: unknown = JSON.parse(raw)
  const tools = normalizeCustomToolDefinitions(value)
  if (!Array.isArray(value) || tools.length !== value.length) {
    throw new TypeError('Expected an array of tools with unique names, descriptions and results.')
  }
  return tools
}

export function normalizeCustomToolDefinitions(value: unknown): CustomToolDefinition[] {
  if (!Array.isArray(value)) {
    return []
  }

  const definitions: CustomToolDefinition[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const name = readIdentifier(item.name)
    const description = readText(item.description)
    const result = readText(item.result)
    if (!name || !description || !result || seen.has(name)) {
      continue
    }
    seen.add(name)
    definitions.push({ name, description, result })
  }
  return definitions
}

export function customToolDescriptors(
  definitions: readonly CustomToolDefinition[],
): CustomToolDescriptor[] {
  return definitions.map(({ name, description }) => ({ name, description }))
}

export function resolveCustomTool(
  definitions: readonly CustomToolDefinition[],
  name: string,
) {
  return definitions.find((definition) => definition.name === name)
}

function readIdentifier(value: unknown) {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(trimmed) ? trimmed : ''
}

function readText(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
