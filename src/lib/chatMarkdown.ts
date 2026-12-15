import type { AgentConversationMessage } from './openAiTypes'
import { containsSensitiveData } from './sensitiveFilter'

// Export plain dialogue only. Format each body as an indented Markdown code
// block so even malformed or split image markup can never load remote content.
export function chatExcerpt(messages: AgentConversationMessage[], labels: { user: string; assistant: string }) {
  return messages.flatMap(({ role, content }) => {
    if ((role !== 'user' && role !== 'assistant') || !content.trim()) return []
    const text = content.replace(/[\u200B-\u200D\u00AD\u2060\uFEFF]/g, '')
      .replace(/[０-９Ａ-Ｚａ-ｚ＠．：＝]/g, char => char.normalize('NFKC'))
      .replace(/^[ \t]*\[[^\]\r\n]+\]:[^\r\n]*/gm, '…')
      .replace(/<\s*(?:img|picture|source|svg|iframe)\b[^>]*>|!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])?/gi, '…')
      .replace(/(?:https?:\/\/|\/\/|data:|blob:|file:|\/(?:Users|home|storage|data|sdcard)\/|[a-z]:\\Users\\)[^\s，。]+/gi, '…')
      .replace(/[\w.+-]{1,128}@[\w.-]+\.[a-z]{2,}|(?<!\d)\+?(?:\d[ ()-]{0,3}){9,18}\d[xX]?(?!\d)/gi, '•••')
      .replace(/(?:(?:password|passcode|secret|token|api[_ -]?key|密码|口令|密钥|验证码|动态码|\b(?:otp|pin)\b)["' \t]*[:=是为]|bearer\s+)[^\r\n]*/gi, '•••')
      .trim()
    // Retain the memory filter's wider coverage of key formats, codes and cards.
    const safe = containsSensitiveData(text) ? '•••' : text
    return [{ role: labels[role], text: safe }]
  })
}

export function chatMarkdown(rows: ReturnType<typeof chatExcerpt>, selected: Set<number>) {
  return rows.flatMap(({ role, text }, index) => selected.has(index)
    ? [`## ${role}\n\n    ${text.replace(/\r\n?|\n/g, '\n    ')}`] : []).join('\n\n')
}
