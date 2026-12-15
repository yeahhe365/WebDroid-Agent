import type { DeviceScreenTree, ScreenTreeNode } from '../adapters/uiAutomator'

/**
 * How much of the screen the UI tree actually describes.
 *
 * The quality controls the prompt budget and the warning about missing data.
 * Only an adequate tree can be considered for a text-only request.
 */
export type TreeQuality = 'adequate' | 'partial' | 'unusable'

export type TreeQualityReason =
  | 'empty_tree'
  | 'unlabeled_controls'
  | 'no_text'
  | 'blind_area'

export type TreeQualityCheck = {
  quality: TreeQuality
  reason?: TreeQualityReason
}

/** Named controls below this count make the tree ambiguous rather than clearly good. */
export const TREE_ENOUGH_NAMED = 6
/** A clickable, nameless node covering this share of the screen is a blind region. */
export const TREE_BLIND_AREA_RATIO = 0.2
/** Named nodes inside that region mean it is a background plate, not a blind region. */
export const TREE_NAMED_INSIDE_MIN = 3
/** A tree with four or more controls where at most a third are named is missing labels. */
export const TREE_UNLABELED_SHARE = 3

/** Ref-only prompts require several named, bounded targets to avoid guessing. */
export const TREE_ONLY_MIN_ACTIONABLE_NODES = 3

const VISION_DEPENDENT_TASK = /(?:\b(?:images?|screenshots?|photos?|pictures?|icons?|charts?|graphs?|diagrams?|maps?|canvas|qr(?:\s+code)?|captcha|colou?rs?|visual(?:ly)?|appearance|look(?:s|ing)? like)\b|图片|图像|图标|照片|截图|图表|走势图|曲线|地图|画布|二维码|验证码|颜色|视觉|外观|长什么样|看起来)/iu

/**
 * Node budget per quality. A poor tree gets MORE nodes, because the details are
 * all the model has; an adequate one is trimmed, because the screenshot already
 * shows what the extra nodes would repeat.
 */
export const TREE_PROMPT_NODE_LIMITS: Record<TreeQuality, number> = {
  adequate: 60,
  partial: 120,
  unusable: 160,
}

export function isEditableNode(node: ScreenTreeNode) {
  return /EditText|AutoCompleteTextView|SearchView|TextInput/i.test(node.className ?? '')
}

export function isNamedNode(node: ScreenTreeNode) {
  return Boolean(node.text?.trim() || node.contentDescription?.trim())
}

function area(bounds: ScreenTreeNode['bounds']) {
  if (!bounds) {
    return 0
  }
  return (
    Math.max(0, bounds.right - bounds.left) * Math.max(0, bounds.bottom - bounds.top)
  )
}

function centerInside(node: ScreenTreeNode, bounds: NonNullable<ScreenTreeNode['bounds']>) {
  if (!node.bounds) {
    return false
  }
  const x = (node.bounds.left + node.bounds.right) / 2
  const y = (node.bounds.top + node.bounds.bottom) / 2
  return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
}

/**
 * The dump is flat (no parent/child links), so a "blind area" is approximated:
 * a large nameless clickable node with almost nothing named inside it.
 */
export function hasBlindArea(nodes: readonly ScreenTreeNode[]) {
  const named = nodes.filter(isNamedNode)
  const screenArea = nodes.reduce((max, node) => {
    if (!node.bounds) {
      return max
    }
    return Math.max(max, node.bounds.right * node.bounds.bottom)
  }, 0)
  if (screenArea <= 0) {
    return false
  }
  return nodes.some((node) => {
    if (!node.clickable || isNamedNode(node) || !node.bounds) {
      return false
    }
    if (area(node.bounds) / screenArea < TREE_BLIND_AREA_RATIO) {
      return false
    }
    const inside = named.filter((candidate) => centerInside(candidate, node.bounds!)).length
    return inside < TREE_NAMED_INSIDE_MIN
  })
}

export function assessTreeQuality(tree?: DeviceScreenTree): TreeQualityCheck {
  const nodes = tree?.nodes ?? []
  if (nodes.length === 0) {
    return { quality: 'unusable', reason: 'empty_tree' }
  }
  const named = nodes.filter(isNamedNode)
  // A resource id is a developer-facing identifier, not something the user can
  // recognise, so it does not count as a name here even though it is shown.
  const controls = nodes.filter((node) => node.clickable || node.focusable)
  const namedControls = controls.filter(isNamedNode).length
  if (
    controls.length >= 4 &&
    namedControls * TREE_UNLABELED_SHARE <= controls.length
  ) {
    return {
      quality: named.length === 0 ? 'unusable' : 'partial',
      reason: 'unlabeled_controls',
    }
  }
  if (named.length === 0) {
    return { quality: 'unusable', reason: 'no_text' }
  }
  const blindArea = hasBlindArea(nodes)
  if (named.length < TREE_ENOUGH_NAMED || blindArea) {
    return { quality: 'partial', reason: blindArea ? 'blind_area' : undefined }
  }
  return { quality: 'adequate' }
}

export function promptNodeLimit(check: TreeQualityCheck) {
  return TREE_PROMPT_NODE_LIMITS[check.quality]
}

export type TreeOnlyEligibilityInput = {
  enabled?: boolean
  tree?: DeviceScreenTree
  screen?: { width: number; height: number }
  task: string
  userMessages?: readonly string[]
  hasRecalledScreenshots?: boolean
}

/**
 * The screenshot stays attached by default. Ref-only requests require an
 * explicit preference, an adequate tree with several usable targets, and a
 * task whose user instructions do not depend on visual details.
 */
export function canUseTreeOnly({
  enabled = false,
  tree,
  screen,
  task,
  userMessages = [],
  hasRecalledScreenshots = false,
}: TreeOnlyEligibilityInput): boolean {
  if (!enabled || !screen || !tree || hasRecalledScreenshots ||
    !Number.isFinite(screen.width) || !Number.isFinite(screen.height) ||
    screen.width <= 0 || screen.height <= 0) {
    return false
  }
  if (VISION_DEPENDENT_TASK.test([task, ...userMessages].join('\n'))) {
    return false
  }
  if (tree.nodes.length > TREE_PROMPT_NODE_LIMITS.adequate || assessTreeQuality(tree).quality !== 'adequate') {
    return false
  }

  const names = new Set<string>()
  for (const node of tree.nodes) {
    if (node.password || /WebView|SurfaceView|TextureView|MapView|Canvas/i.test(node.className ?? '')) {
      return false
    }
    if (!(node.clickable || node.focusable || isEditableNode(node))) continue
    if (node.enabled === false) return false
    const name = (node.text?.trim() || node.contentDescription?.trim())?.toLowerCase()
    const { bounds } = node
    if (!name || names.has(name) || !bounds ||
      !(bounds.right > bounds.left && bounds.bottom > bounds.top &&
        bounds.left >= 0 && bounds.top >= 0 &&
        bounds.right <= screen.width && bounds.bottom <= screen.height)) {
      return false
    }
    names.add(name)
  }
  return names.size >= TREE_ONLY_MIN_ACTIONABLE_NODES
}

/** One prompt line telling the model how far it may trust the tree, or null when it may. */
export function treeQualityPromptNote(check: TreeQualityCheck): string | null {
  if (check.quality === 'adequate') {
    return null
  }
  const cause =
    check.reason === 'blind_area'
      ? 'part of the screen has no readable nodes (a canvas, an image, or a page the dump cannot see)'
      : check.reason === 'unlabeled_controls'
        ? 'many controls carry no text'
        : check.reason === 'no_text'
          ? 'the tree contains no text at all'
          : 'the tree is empty'
  return [
    `Screen tree quality: ${check.quality} (${cause}).`,
    'The tree is incomplete: read the screenshot and take coordinates from it,',
    'and do not conclude that something is absent just because it is missing from the tree.',
  ].join(' ')
}
