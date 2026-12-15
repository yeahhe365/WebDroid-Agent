import type { DeviceScreenshot } from '../../adapters/deviceTypes'
import type { ActionCoordinateMode } from '../actionProtocol'
import type { AgentAction, ExecutableAtomicAction, ScreenSize } from '../actionTypes'

export const MODEL_SCREENSHOT_MAX_SIDE = 1536
export const MODEL_SCREENSHOT_MIME_TYPE = 'image/jpeg'
export const MODEL_SCREENSHOT_QUALITY = 0.82

export type ModelScreenshotView = {
  dataUrl: string
  screen: ScreenSize
}

export type ScreenshotContextInput = {
  modelScreen: ScreenSize
  deviceScreen?: ScreenSize
  coordinateMode?: ActionCoordinateMode
}

export function fitDimensionsToMaxSide(
  screen: ScreenSize,
  maxSide = MODEL_SCREENSHOT_MAX_SIDE,
): ScreenSize {
  if (screen.width <= 0 || screen.height <= 0) {
    throw new Error('Image dimensions must be positive.')
  }

  if (Math.max(screen.width, screen.height) <= maxSide) {
    return screen
  }

  const scale = maxSide / Math.max(screen.width, screen.height)
  return {
    width: Math.max(1, Math.round(screen.width * scale)),
    height: Math.max(1, Math.round(screen.height * scale)),
  }
}

export function chooseGridDivisions(screen: ScreenSize) {
  const longestSide = Math.max(screen.width, screen.height)
  let divisions = Math.round(longestSide / 220)
  divisions = Math.max(6, Math.min(12, divisions))

  if (divisions % 2 === 1) {
    divisions = divisions === 12 ? 10 : divisions + 1
  }

  return divisions
}

export function modelScreenshotView(screenshot: DeviceScreenshot): ModelScreenshotView {
  return {
    dataUrl: screenshot.modelDataUrl ?? screenshot.dataUrl,
    screen: screenshot.modelScreen ?? screenshot.screen,
  }
}

export function buildScreenshotContext({
  modelScreen,
  deviceScreen,
  coordinateMode = 'screenshot_pixels',
}: ScreenshotContextInput) {
  const resized =
    deviceScreen !== undefined &&
    (deviceScreen.width !== modelScreen.width || deviceScreen.height !== modelScreen.height)
  const normalized = coordinateMode === 'normalized_0_1000'

  return {
    model_screen_size: `${modelScreen.width}x${modelScreen.height}`,
    ...(deviceScreen
      ? { device_screen_size: `${deviceScreen.width}x${deviceScreen.height}` }
      : {}),
    coordinate_mode: coordinateMode,
    coordinate_origin: 'top_left',
    ...(normalized ? { coordinate_range: '0..1000' } : {}),
    grid_divisions: chooseGridDivisions(modelScreen),
    grid_labels: normalized ? '0_1000_major_lines' : 'major_lines_only',
    execution_mapping: normalized
      ? 'normalized_coordinates_are_mapped_to_model_screenshot_pixels_then_device_pixels'
      : 'model_coordinates_are_mapped_back_to_device_pixels',
    ...(resized ? { resized: true } : {}),
  }
}

export function mapActionCoordinates(
  action: ExecutableAtomicAction,
  fromScreen: ScreenSize,
  toScreen: ScreenSize,
): ExecutableAtomicAction
export function mapActionCoordinates(
  action: AgentAction,
  fromScreen: ScreenSize,
  toScreen: ScreenSize,
): AgentAction
export function mapActionCoordinates(
  action: AgentAction,
  fromScreen: ScreenSize,
  toScreen: ScreenSize,
): AgentAction {
  switch (action.action) {
    case 'tap': {
      const point = mapPoint(action.x, action.y, fromScreen, toScreen)
      return { ...action, ...point }
    }
    case 'long_press': {
      const point = mapPoint(action.x, action.y, fromScreen, toScreen)
      return { ...action, ...point }
    }
    case 'double_tap': {
      const point = mapPoint(action.x, action.y, fromScreen, toScreen)
      return { ...action, ...point }
    }
    case 'swipe': {
      const from = mapPoint(action.fromX, action.fromY, fromScreen, toScreen)
      const to = mapPoint(action.toX, action.toY, fromScreen, toScreen)
      return {
        ...action,
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
      }
    }
    case 'sequence':
      return {
        ...action,
        actions: action.actions.map((childAction) =>
          mapActionCoordinates(childAction, fromScreen, toScreen),
        ),
      }
    case 'repeat':
      return {
        ...action,
        actionToRepeat: mapActionCoordinates(action.actionToRepeat, fromScreen, toScreen),
      }
    default:
      return action
  }
}

function mapPoint(x: number, y: number, fromScreen: ScreenSize, toScreen: ScreenSize) {
  return {
    x: mapAxis(x, fromScreen.width, toScreen.width),
    y: mapAxis(y, fromScreen.height, toScreen.height),
  }
}

// Scale by the ratio of image sizes, just like the preview. Pin the last
// source pixel to the edge even when that pixel spans several device pixels.
function mapAxis(value: number, from: number, to: number) {
  if (value <= 0 || from <= 1 || to <= 1) return 0
  if (value >= from - 1) return to - 1
  return Math.min(to - 1, Math.round(value * to / from))
}
