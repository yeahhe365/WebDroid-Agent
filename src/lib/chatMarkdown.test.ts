import { expect, it } from 'vitest'
import { chatExcerpt, chatMarkdown } from './chatMarkdown'

const labels = { user: '用户', assistant: '助手' }

it('exports only checked messages in display order without metadata, observations, or active Markdown', () => {
  const messages = [
    { id: 'private-id', role: 'user' as const, content: '示例一\r\n# 标题' },
    { id: '2', role: 'observation' as const, content: 'Internal screen state' },
    { id: '3', role: 'user' as const, content: 'not selected' },
    { id: '4', role: 'assistant' as const, content: '示例二\n\n```html\n<video src="test"></video>\n```' },
  ]
  const rows = chatExcerpt(messages, labels)
  expect(rows).toHaveLength(3)
  expect(chatMarkdown(rows, new Set())).toBe('')
  expect(chatMarkdown(rows, new Set([2, 0]))).toBe('## 用户\n\n    示例一\n    # 标题\n\n## 助手\n\n    示例二\n    \n    ```html\n    <video src="test"></video>\n    ```')
  expect(messages[0].content).toContain('\r\n')
})

it.each([
  '张三 １３８００１３８０００ 电话 +1 (415) 555-0123',
  'address@example.org /storage/emulated/0/private /Users/private/Contacts',
  '验证码：1234',
  '密码是 2345',
  'Bearer abcdefghijklmnopqrst',
  'sk-abcdefghijklmnopqrstuvw',
  '![capture](data:image/png;base64,AAAA) <img src="//example.org/pixel.gif">',
  '![capture][src]\n[src]: https://example.org/a.png',
  'https://example.org/secret#abc',
])('removes common private data and image resources from %s', content => {
  const rows = chatExcerpt([{ id: 'm', role: 'assistant', content }], labels)
  expect(rows[0].text).not.toMatch(/\d|[０-９]|[a-z]|@|!\[|</i)
})
