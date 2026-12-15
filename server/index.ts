import type { IncomingMessage, ServerResponse, Server, OutgoingHttpHeaders } from 'node:http'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  OPENAI_PROXY_TOKEN_PATH,
  createOpenAiProxyHandler,
  isOpenAiProxyRequest,
  isSameOriginRequest,
} from './openAiProxy.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const defaultDistDir = path.resolve(__dirname, '../dist')
const port = Number(process.env.PORT || 8080)
// Default to loopback so the proxy is not exposed to the LAN by accident;
// set HOST=0.0.0.0 explicitly (e.g. Docker) to listen on all interfaces.
const host = process.env.HOST || '127.0.0.1'

export interface WebDroidServerOptions {
  distDir?: string
  openAiProxyHandler?: (request: IncomingMessage, response: ServerResponse) => Promise<void>
  /**
   * Extra origins appended to the CSP `connect-src` directive, e.g. custom
   * OpenAI-compatible provider endpoints. Space-separated origins from the
   * CSP_CONNECT_SRC environment variable are used by default.
   */
  extraConnectOrigins?: string[]
  /** Shared secret required by the proxy. Defaults to the PROXY_TOKEN env var. */
  proxyToken?: string
}

const DEFAULT_EXTRA_CONNECT_ORIGINS = parseConnectOrigins(process.env.CSP_CONNECT_SRC)
const DEFAULT_PROXY_TOKEN = process.env.PROXY_TOKEN ?? ''

export function createWebDroidServer({
  distDir = defaultDistDir,
  openAiProxyHandler,
  extraConnectOrigins = DEFAULT_EXTRA_CONNECT_ORIGINS,
  proxyToken = DEFAULT_PROXY_TOKEN,
}: WebDroidServerOptions = {}): Server {
  const proxyHandler = openAiProxyHandler ?? createOpenAiProxyHandler(fetch, { proxyToken })

  return createServer((request, response) => {
    const handler = async () => {
      if (isOpenAiProxyRequest(request.url)) {
        await proxyHandler(request, response)
        return
      }

      if (requestPathname(request.url) === OPENAI_PROXY_TOKEN_PATH) {
        handleProxyTokenRequest(request, response, proxyToken)
        return
      }

      if (requestPathname(request.url) === '/healthz') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ ok: true }))
        return
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' })
        response.end()
        return
      }

      await serveStatic(request, response, distDir, extraConnectOrigins)
    }

    handler().catch((error) => {
      if (!response.headersSent) {
        response.writeHead(500)
      }
      response.end()
      console.error('Unhandled server error:', error)
    })
  })
}

/**
 * The browser cannot see the server's PROXY_TOKEN. Serving it from this
 * same-origin, no-store endpoint lets the UI send the required header without
 * baking the token into the public bundle. Cross-site requests are rejected;
 * a local process could spoof Origin, but it can already read the environment.
 */
function handleProxyTokenRequest(
  request: IncomingMessage,
  response: ServerResponse,
  proxyToken: string,
) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' })
    response.end()
    return
  }

  if (!proxyToken) {
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Proxy token is not configured.' } }))
    return
  }

  if (!isSameOriginRequest(request)) {
    response.writeHead(403, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Cross-origin requests are not allowed.' } }))
    return
  }

  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify({ token: proxyToken }))
}

if (isMainModule()) {
  const server = createWebDroidServer()
  server.listen(port, host, () => {
    console.log(`WebDroid Agent listening on http://${host}:${port}`)
  })
}

async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  distDir: string,
  extraConnectOrigins: readonly string[],
): Promise<void> {
  const requestPath = safeRequestPath(request.url)
  if (!requestPath) {
    response.writeHead(400)
    response.end()
    return
  }

  const filePath = path.join(distDir, requestPath)
  const resolvedPath = path.resolve(filePath)
  const indexPath = path.join(distDir, 'index.html')

  if (!isPathInside(resolvedPath, distDir)) {
    response.writeHead(403)
    response.end()
    return
  }

  const original = await readableFile(resolvedPath, indexPath)
  if (!original) {
    response.writeHead(404)
    response.end()
    return
  }

  const headers = responseHeaders(original.file, distDir, extraConnectOrigins)
  const immutable = headers['Cache-Control'].includes('immutable')
  const compressible = immutable && /\.(?:js|css|svg)$/.test(original.file)
  if (compressible) headers.Vary = 'Accept-Encoding'
  const selected = await selectRepresentation(original, compressible, request.headers['accept-encoding'])
  if (!selected) {
    response.writeHead(406, { Vary: 'Accept-Encoding', 'Cache-Control': 'no-store' })
    response.end()
    return
  }

  const { file, size, mtimeMs, encoding } = selected
  // A deployment can preserve mtimes and file sizes. Hash the small, mutable
  // shell and icons so a new index always invalidates the cached version.
  const body = !immutable && size <= 64 * 1024 ? await readFile(file) : undefined
  const tag = body
    ? '"' + createHash('sha256').update(body).digest('base64url') + '"'
    : 'W/"' + [size, mtimeMs, encoding].join('-') + '"'
  headers.ETag = tag
  if (encoding !== 'identity') headers['Content-Encoding'] = encoding
  if (request.headers['if-none-match']?.split(',').some(value =>
    value.trim() === '*' || value.trim().replace(/^W\//, '') === tag.replace(/^W\//, ''))) {
    response.writeHead(304, headers)
    response.end()
    return
  }

  headers['Content-Length'] = body?.length ?? size
  response.writeHead(200, headers)
  if (request.method === 'HEAD') {
    response.end()
  } else if (body) {
    response.end(body)
  } else {
    // A cancelled download must close its file descriptor as well.
    try {
      await pipeline(createReadStream(file), response)
    } catch (error) {
      if (!response.destroyed) throw error
    }
  }
}

function safeRequestPath(requestUrl: string | undefined): string | null {
  try {
    const url = new URL(requestUrl ?? '/', 'http://localhost')
    const pathname = decodeURIComponent(url.pathname)
    if (pathname === '/') {
      return 'index.html'
    }
    return pathname.replace(/^\/+/, '')
  } catch {
    return null
  }
}

function isPathInside(candidatePath: string, rootPath: string): boolean {
  const relativePath = path.relative(rootPath, candidatePath)
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath))
}

type StaticFile = { file: string; size: number; mtimeMs: number }

async function readableFile(candidate: string, index: string) {
  // Compression sidecars are representations, never independent resources.
  if (/\.(?:br|gz)$/i.test(candidate)) return null
  return await fileInfo(candidate) ?? (path.extname(candidate) ? null : fileInfo(index))
}

async function fileInfo(file: string): Promise<StaticFile | null> {
  try {
    const info = await stat(file)
    return info.isFile() ? { file, size: info.size, mtimeMs: info.mtimeMs } : null
  } catch {
    return null
  }
}

async function selectRepresentation(original: StaticFile, compressible: boolean, accept = '') {
  const weights = new Map<string, number>()
  for (const token of accept.toLowerCase().split(',')) {
    const match = /^(br|gzip|identity|\*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/.exec(token.trim())
    if (match) weights.set(match[1], Number(match[2] ?? 1))
  }
  // Without an explicit preference, identity is the last resort. Equal
  // qualities prefer Brotli, then gzip. An explicit q=0 overrides '*'.
  const wildcard = weights.get('*')
  const identity = weights.get('identity') ?? (wildcard === 0 ? 0 : undefined)
  if (compressible) {
    const weight = (name: string) => weights.get(name) ?? wildcard ?? 0
    for (const encoding of ['br', 'gzip'].sort((a, b) => weight(b) - weight(a))) {
      if (weight(encoding) <= 0 || weight(encoding) < (identity ?? 0)) continue
      const variant = await fileInfo(original.file + (encoding === 'br' ? '.br' : '.gz'))
      if (variant && variant.mtimeMs >= original.mtimeMs) return { ...variant, encoding }
    }
  }
  return identity === 0 ? null : { ...original, encoding: 'identity' }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
}

function contentType(filePath: string): string {
  const extension = path.extname(filePath)
  return MIME_TYPES[extension] ?? 'application/octet-stream'
}

interface StaticResponseHeaders extends OutgoingHttpHeaders {
  'Content-Type': string
  'Cache-Control': string
  'X-Content-Type-Options': 'nosniff'
  'X-Frame-Options': 'DENY'
  'Referrer-Policy': 'strict-origin-when-cross-origin'
  'Permissions-Policy': string
  'Content-Security-Policy': string
}

function responseHeaders(
  filePath: string,
  distDir: string,
  extraConnectOrigins: readonly string[] = [],
): StaticResponseHeaders {
  return {
    'Content-Type': contentType(filePath),
    'Cache-Control': cacheControl(filePath, distDir),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'usb=(self), camera=(), microphone=(self), geolocation=()',
    'Content-Security-Policy': contentSecurityPolicy(extraConnectOrigins),
  }
}

/**
 * Space-separated extra origins (CSP_CONNECT_SRC). Entries are sanitized:
 * only http(s) origins and 'self' survive; duplicates are removed.
 */
function parseConnectOrigins(raw: string | undefined): string[] {
  if (!raw) {
    return []
  }
  const seen = new Set<string>()
  const origins: string[] = []
  for (const entry of raw.split(/\s+/)) {
    const trimmed = entry.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    if (trimmed === "'self'") {
      seen.add(trimmed)
      origins.push(trimmed)
      continue
    }
    try {
      const url = new URL(trimmed)
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        seen.add(trimmed)
        origins.push(trimmed)
      }
    } catch {
      // ignore malformed entries
    }
  }
  return origins
}

function contentSecurityPolicy(extraConnectOrigins: readonly string[]): string {
  const connectSrc = [
    "'self'",
    'https://generativelanguage.googleapis.com',
    'https://api.openai.com',
    'https://dashscope.aliyuncs.com',
    // Direct fetches used by the UI: repository stats and the pinned
    // ADB Keyboard APK download. Without these the settings counter and the
    // "enable ADB text input" flow fail silently under CSP.
    'https://api.github.com',
    'https://raw.githubusercontent.com',
    ...extraConnectOrigins,
  ].join(' ')
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    `connect-src ${connectSrc}`,
    "font-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ')
}

function cacheControl(filePath: string, distDir: string): string {
  const relativePath = path.relative(distDir, filePath).replaceAll(path.sep, '/')
  if (relativePath.startsWith('assets/')) {
    // Content-hashed by Vite: the bytes behind a name can never change.
    return 'public, max-age=31536000, immutable'
  }
  // Everything else keeps a stable name (index.html, public/ icons, the
  // manifest). A max-age here would keep a swapped logo or a rewritten shell
  // invisible for the whole freshness window, so always revalidate instead:
  // the ETag still turns this into a cheap 304.
  return 'no-cache'
}

function isMainModule(): boolean {
  const entrypoint = process.argv[1]
  return Boolean(entrypoint) && import.meta.url === pathToFileURL(entrypoint).href
}

function requestPathname(requestUrl: string | undefined): string | null {
  try {
    return new URL(requestUrl ?? '/', 'http://localhost').pathname
  } catch {
    return null
  }
}
