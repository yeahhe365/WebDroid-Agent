// Exercise the actual release, including the file names and sidecars produced
// by Vite. An empty request only reaches local validation, never a provider.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createWebDroidServer } from '../dist-server/index.js'
import { OPENAI_PROXY_PATH, OPENAI_PROXY_TOKEN_PATH } from '../dist-server/openAiProxy.js'

const server = createWebDroidServer({ proxyToken: 'release-check' })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const get = (path, headers) => fetch(origin + path, { headers })

try {
  const shell = await get('/')
  const html = await shell.text()
  assert.equal(shell.status, 200)
  const etag = shell.headers.get('etag')
  assert.ok(etag)
  assert.equal((await get('/', { 'If-None-Match': etag })).status, 304)

  const initial = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1])
  assert.ok(initial.length > 0)
  const scripts = []
  for (const path of initial) {
    const original = await readFile('dist' + path)
    if (path.endsWith('.js')) scripts.push(original.toString())
    if (original.length < 1024) continue
    for (const encoding of ['br', 'gzip']) {
      const response = await get(path, { 'Accept-Encoding': encoding })
      assert.equal(response.headers.get('content-encoding'), encoding, path)
      assert.ok(original.equals(Buffer.from(await response.arrayBuffer())), path)
    }
  }
  for (const path of [OPENAI_PROXY_PATH, OPENAI_PROXY_TOKEN_PATH]) {
    assert.ok(scripts.some(script => script.includes(path)), 'Missing proxy route in initial scripts: ' + path)
  }

  const token = await get(OPENAI_PROXY_TOKEN_PATH, { Origin: origin })
  assert.equal(token.headers.get('cache-control'), 'no-store')
  const { token: value } = await token.json()
  const response = await fetch(origin + OPENAI_PROXY_PATH, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'x-proxy-token': value },
    body: '{}',
  })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error.message, 'Base URL is required.')
  console.log('Verified proxy routing, authentication, ETag and compressed startup assets.')
} finally {
  server.close()
}
