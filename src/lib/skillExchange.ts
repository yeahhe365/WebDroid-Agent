import { sensitiveCategory } from './sensitiveFilter'
import { SKILL_MAX_STEPS, SKILL_STEP_MAX, SKILL_TITLE_MAX, type SkillText } from './skillDraft'

export const SKILL_FILE_LIMIT = 32 * 1024
export const SKILL_HISTORY_LIMIT = 5

/** Explicit allowlist. A shared recipe never contains a local id, source, history or scores. */
export function skillText(value: unknown, mask = false): SkillText | null {
  if (!value || typeof value !== 'object') return null
  const { title, app, whenToUse, steps } = value as Partial<SkillText>
  if (typeof title !== 'string' || !title.trim() || title.length > SKILL_TITLE_MAX ||
    (app !== undefined && (typeof app !== 'string' || app.length > SKILL_STEP_MAX)) ||
    (whenToUse !== undefined && (typeof whenToUse !== 'string' || whenToUse.length > SKILL_TITLE_MAX * 3)) ||
    !Array.isArray(steps) || !steps.length || steps.length > SKILL_MAX_STEPS ||
    steps.some((step) => typeof step !== 'string' || !step.trim() || step.length > SKILL_STEP_MAX)) return null
  const lines = [title, app ?? '', ...steps]
  if (lines.some((line) => /[\r\n]/.test(line))) return null
  const all = [whenToUse ?? '', ...lines]
  if (all.some((line) => sensitiveCategory(line) || /[\p{Cc}\p{Cf}\uFFFD]|```|<\/?[a-z][^>]*>/iu.test(line.replace(/[\r\n\t]/g, ''))) ||
    sensitiveCategory(steps.join('\n'))) return null
  const clean = (s: string) => mask ? s.trim()
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/g, '[phone]') : s.trim()
  return {
    title: clean(title), whenToUse: clean(whenToUse || '') || clean(title), steps: steps.map(clean),
    ...(app?.trim() ? { app: clean(app) } : {}),
  }
}

export function exportSkill(skill: SkillText) {
  const data = skillText(skill, true)
  return data ? { type: 'webdroid-skill', version: 1, data } : null
}

/** Local, inert text only. No execution, external references, downloads or model calls. */
export function previewSkill(input: string): SkillText | null {
  if (input.length > SKILL_FILE_LIMIT) return null
  const source = input.trim()
  if (/^[{[]/.test(source)) {
    try {
      const { type, version, data } = JSON.parse(source)
      if (type !== 'webdroid-skill' || version !== 1 || !data ||
        Object.keys(data).some((key) => !['title', 'steps', 'app', 'whenToUse'].includes(key))) return null
      return skillText(data, true)
    } catch {
      return null
    }
  }
  const [heading, ...lines] = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (!heading || heading === '---') return null
  return skillText({
    title: heading.replace(/^#+\s+/, ''),
    steps: lines.map((line) => line.replace(/^(?:[-*]|\d+[.)、])\s+/, '')),
  }, true)
}
