import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWebDroidServer } from './index.js'

let distDir: string | undefined
const tempDirs: string[] = []
const servers: Server[] = []

beforeEach(async () => {
  distDir = await mkdtemp(path.join(tmpdir(), 'webdroid-dist-'))
  tempDirs.push(distDir)
  await writeFile(path.join(distDir, 'index.html'), '<main>WebDroid</main>')
  await writeFile(path.join(distDir, 'app.js'), 'console.log("ok")')
  await mkdir(path.join(distDir, 'assets'))
  await writeFile(path.join(distDir, 'assets/index-abc123.js'), 'console.log("asset")')
})

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        }),
    ),
  )

  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })))
  distDir = undefined
})

describe('createWebDroidServer', () => {
  it('serves static assets from the configured dist directory', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const response = await fetch(`${serverUrl}/app.js`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await response.text()).toBe('console.log("ok")')
  })

  it('falls back to index.html for client-side routes', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const response = await fetch(`${serverUrl}/thread/abc123`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await response.text()).toBe('<main>WebDroid</main>')
  })

  it('omits the response body for HEAD requests', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const response = await fetch(`${serverUrl}/`, { method: 'HEAD' })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  it('serves immutable cache headers for built assets and no-cache for HTML', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const assetResponse = await fetch(`${serverUrl}/assets/index-abc123.js`, { method: 'HEAD' })
    const htmlResponse = await fetch(`${serverUrl}/`, { method: 'HEAD' })

    expect(assetResponse.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    )
    expect(htmlResponse.headers.get('cache-control')).toBe('no-cache')
    expect(htmlResponse.headers.get('permissions-policy')).toBe(
      'usb=(self), camera=(), microphone=(self), geolocation=()',
    )
  })

  it('revalidates unhashed public files instead of caching them for an hour', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    // `app.js` stands in for anything copied verbatim out of public/: same
    // filename across deploys, so a max-age would serve yesterday's bytes.
    const response = await fetch(`${serverUrl}/app.js`, { method: 'HEAD' })

    expect(response.headers.get('cache-control')).toBe('no-cache')
  })

  it('appends extra CSP connect-src origins from server options', async () => {
    const serverUrl = await listen(
      createWebDroidServer({ distDir: distDir!, extraConnectOrigins: ['https://api.moonshot.cn'] }),
    )

    const response = await fetch(`${serverUrl}/`)

    expect(response.status).toBe(200)
    await response.text()
    const csp = response.headers.get('content-security-policy') ?? ''
    expect(csp).toContain(
      "connect-src 'self' https://generativelanguage.googleapis.com https://api.openai.com https://dashscope.aliyuncs.com https://api.github.com https://raw.githubusercontent.com https://api.moonshot.cn",
    )
  })

  it('keeps the default CSP connect-src list when no extra origins are provided', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const response = await fetch(`${serverUrl}/`)

    expect(response.status).toBe(200)
    await response.text()
    const csp = response.headers.get('content-security-policy') ?? ''
    expect(csp).toContain(
      "connect-src 'self' https://generativelanguage.googleapis.com https://api.openai.com https://dashscope.aliyuncs.com https://api.github.com https://raw.githubusercontent.com",
    )
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('serves the health check even when a query string is present', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const response = await fetch(`${serverUrl}/healthz?source=compose`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('rejects malformed encoded paths before serving files', async () => {
    const serverUrl = await listen(createWebDroidServer({ distDir: distDir! }))

    const response = await fetch(`${serverUrl}/%E0%A4%A`)

    expect(response.status).toBe(400)
  })

  it('serves the configured proxy token to same-origin callers only', async () => {
    const serverUrl = await listen(
      createWebDroidServer({ distDir: distDir!, proxyToken: 'letmein' }),
    )

    const sameOrigin = await fetch(`${serverUrl}/api/proxy-token`, {
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(sameOrigin.status).toBe(200)
    expect(sameOrigin.headers.get('cache-control')).toBe('no-store')
    expect(await sameOrigin.json()).toEqual({ token: 'letmein' })

    const crossSite = await fetch(`${serverUrl}/api/proxy-token`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    })
    expect(crossSite.status).toBe(403)
  })

  it('does not expose a proxy token endpoint when no token is configured', async () => {
    const serverUrl = await listen(
      createWebDroidServer({ distDir: distDir!, proxyToken: '' }),
    )

    const response = await fetch(`${serverUrl}/api/proxy-token`)

    expect(response.status).toBe(404)
  })

  it('returns 404 for client-side routes when the SPA entry is missing', async () => {
    const emptyDistDir = await mkdtemp(path.join(tmpdir(), 'webdroid-empty-dist-'))
    tempDirs.push(emptyDistDir)
    const serverUrl = await listen(createWebDroidServer({ distDir: emptyDistDir }))

    const response = await fetch(`${serverUrl}/thread/abc123`)

    expect(response.status).toBe(404)
  })
})

function listen(server: Server): Promise<string> {
  servers.push(server)

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Could not bind test server.'))
        return
      }
      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
}
