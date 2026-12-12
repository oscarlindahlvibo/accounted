/**
 * Tiny client for Accounted's MCP endpoint (JSON-RPC over HTTP), using an API key.
 * The endpoint refuses cross-site browser requests, so this runs in the local Node
 * server and never in the page.
 */
export class McpError extends Error {
  constructor(message, details) {
    super(message)
    this.name = 'McpError'
    this.details = details
  }
}

const PATH = '/api/extensions/ext/mcp-server/mcp?tool_namespace=accounted'

/** Parse a JSON body or the first "data:" event of an event stream. */
export function parseRpcBody(text) {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const data = trimmed
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter(Boolean)
  if (data.length === 0) throw new McpError('Empty MCP response')
  return JSON.parse(data[data.length - 1])
}

/** Result of a tools/call as plain data: structuredContent, else the JSON in the first text block. */
export function toolData(result) {
  if (result?.structuredContent) return result.structuredContent
  const text = result?.content?.find((c) => c.type === 'text')?.text
  if (text === undefined) return null
  try {
    return JSON.parse(text)
  } catch {
    return { text }
  }
}

export function createClient({ baseUrl, apiKey, fetchImpl = fetch }) {
  let nextId = 1
  let companyId = null // when set, every call is aimed at this company
  const base = baseUrl.replace(/\/+$/, '')

  async function call(name, args = {}) {
    if (companyId && name !== 'accounted_list_companies' && args.company_id === undefined) args = { ...args, company_id: companyId }
    const res = await fetchImpl(base + PATH, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
    })
    const text = await res.text()
    if (res.status === 401 || res.status === 403) throw new McpError('Accounted refused the API key', { status: res.status })
    if (!res.ok) throw new McpError(`Accounted answered HTTP ${res.status}`, { status: res.status, body: text.slice(0, 300) })
    const rpc = parseRpcBody(text)
    if (rpc.error) throw new McpError(rpc.error.message ?? 'MCP error', rpc.error)
    if (rpc.result?.isError) {
      const data = toolData(rpc.result)
      throw new McpError(data?.error?.message_sv ?? data?.error?.message_en ?? data?.text ?? `${name} failed`, data)
    }
    return toolData(rpc.result)
  }
  return { call, setCompany: (id) => { companyId = id || null } }
}

/** First array found under one of the usual list keys, or the value itself when it is an array. */
export function listOf(data, keys = ['invoices', 'customers', 'companies', 'data', 'items', 'results']) {
  if (Array.isArray(data)) return data
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k]
  return []
}

/** Depth-first search for the first value under `key`; used to read ids out of tool answers. */
export function findKey(data, key) {
  if (data === null || typeof data !== 'object') return undefined
  if (key in data && data[key] != null) return data[key]
  for (const v of Object.values(data)) {
    const found = findKey(v, key)
    if (found !== undefined) return found
  }
  return undefined
}
