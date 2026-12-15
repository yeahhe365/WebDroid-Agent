/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version?: string }

/**
 * Vendor groups, kept deliberately coarse.
 *
 * The entry chunk used to carry React, the icon set and the app code together,
 * which left it a few hundred bytes under Vite's 500 kB warning and made every
 * new screen a threat to the build. Splitting the framework out gives the app
 * code room to grow without turning the budget into a tripwire.
 *
 * The markdown stack is deliberately *not* listed. Pulling it into a manual
 * chunk makes Vite preload it from `index.html`, which would undo the lazy
 * `MarkdownContent` import; left alone it stays inside that dynamic chunk.
 */
const vendorChunks: ReadonlyArray<readonly [RegExp, string]> = [
  [/node_modules\/(react|react-dom|scheduler)\//, 'react'],
  [/node_modules\/@yume-chan\//, 'adb'],
]

// Use the same short property names in the main stylesheet and lazy panels.
// Only tokens declared by theme.css are private. Runtime properties such as
// --phone-aspect and --workspace-split keep their public names.
function compactTheme() {
  const theme = readFileSync(new URL('./src/styles/theme.css', import.meta.url), 'utf8')
  // Single-value layout tokens are fixed across both themes. Inline their
  // numeric values so the minifier can simplify shorthand and calc() rules.
  const constants = new Map<string, string>()
  const tokens = new Map<string, string>()
  for (const [, name, value] of theme.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) {
    if (!constants.has(name) && !tokens.has(name) && /^[\d.]+(?:px|ms)?$/.test(value)) {
      constants.set(name, value)
    } else if (!tokens.has(name)) {
      constants.delete(name)
      tokens.set(name, `--${tokens.size.toString(36)}`)
    }
  }
  return {
    postcssPlugin: 'webdroid-theme',
    Declaration(decl: { prop: string; value: string; remove(): void }) {
      if (constants.has(decl.prop)) return decl.remove()
      decl.value = decl.value.replace(/var\((--[\w-]+)\)/g, (ref, name) => constants.get(name) ?? ref)
      decl.prop = tokens.get(decl.prop) ?? decl.prop
      decl.value = decl.value.replace(/var\((--[\w-]+)/g, (ref, name) =>
        tokens.has(name) ? `var(${tokens.get(name)}` : ref)
    },
  }
}

export default defineConfig(({ command }) => ({
  css: command === 'build' ? { postcss: { plugins: [compactTheme()] } } : undefined,
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version ?? '0.0.0'),
  },
  plugins: [react()],
  build: {
    // Provider icons can be cached independently of the application code.
    assetsInlineLimit: file => file.endsWith('.svg') ? false : undefined,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined
          }
          for (const [pattern, name] of vendorChunks) {
            if (pattern.test(id)) {
              return name
            }
          }
          return undefined
        },
      },
    },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/dist-server/**'],
  },
}))
