import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { build } from 'vite'
import { OPENAI_PROXY_PATH, OPENAI_PROXY_TOKEN_PATH } from '../dist-server/openAiProxy.js'

// Keep the static site independent. Only this build targets our Node server,
// including NAS installations where Vite runs on a different machine.
const result = await build({
  define: {
    'import.meta.env.VITE_OPENAI_PROXY_URL': JSON.stringify(OPENAI_PROXY_PATH),
    'import.meta.env.VITE_OPENAI_PROXY_TOKEN_URL': JSON.stringify(OPENAI_PROXY_TOKEN_PATH),
  },
})
const output = [result].flat().flatMap(bundle => bundle.output)
for (const route of [OPENAI_PROXY_PATH, OPENAI_PROXY_TOKEN_PATH]) {
  if (!output.some(file => file.type === 'chunk' && file.code.includes(route))) {
    throw new Error('Missing Node proxy route in the client build: ' + route)
  }
}

// Only immutable assets get sidecars. Stable paths such as index.html can
// change between deployments and must never use an earlier compressed copy.
let originals = 0
let compressed = 0
for (const file of output) {
  if (!/^assets\/.+\.(js|css|svg)$/.test(file.fileName)) continue
  const bytes = Buffer.from(file.type === 'chunk' ? file.code : file.source)
  if (bytes.length < 1024) continue
  const path = join('dist', file.fileName)
  const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })
  const gz = gzipSync(bytes, { level: 9 })
  if (br.length < bytes.length) await writeFile(path + '.br', br)
  if (gz.length < bytes.length) await writeFile(path + '.gz', gz)
  originals += bytes.length
  compressed += Math.min(br.length, bytes.length)
}
console.log('Proxy build verified. Precompressed assets (Brotli):', originals, '→', compressed, 'bytes')
