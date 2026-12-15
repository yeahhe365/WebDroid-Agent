/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version?: string }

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
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: 'adb', test: /node_modules\/@yume-chan\// },
            // Coalesce tiny shared imports already needed at startup. Excluding
            // dynamic-only modules keeps device, markdown and tool code lazy.
            { name: 'common', tags: ['$initial'], minShareCount: 2 },
          ],
        },
      },
    },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/dist-server/**'],
  },
}))
