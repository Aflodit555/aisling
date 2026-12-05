import type { DesktopActivitySnapshot, DesktopVisualEvidence, ImageInput, InteractionOpportunityContext } from '@aisling/core'

export const VISUAL_INTERVAL_MS = 2000
export const VISUAL_FRESH_MS = 3500
const EARLIER_MS = 12_000
const GRID_WIDTH = 96, GRID_HEIGHT = 64, TILE = 8
const GRID_PIXELS = GRID_WIDTH * GRID_HEIGHT

/** The private capture bridge returns one bounded JPEG and a small BGR grid. */
export interface CapturedWindowImage {
  targetHwnd: string; ownerPid: number; sequence: number; capturedAt: number
  app: string; title: string; width: number; height: number; uiaFingerprint?: string
  jpeg: string; grid: string
  sourceStamp?: string; geometry?: string
  captureMs?: number; gridMs?: number; encodeMs?: number
}

type WindowContext = Pick<DesktopActivitySnapshot, 'targetHwnd' | 'capturedAt' | 'sequence' | 'sourceStamp' | 'geometry' | 'textFingerprint' | 'focus'>
type WindowImageMetadata = Omit<CapturedWindowImage, 'jpeg' | 'grid'>
type RequestedWindowImage = WindowImageMetadata & { jpeg: Uint8Array<ArrayBuffer> }

export interface RequestedWindowObservation {
  requestId: string
  fromStageHandoff?: boolean
  context: WindowContext
  frame?: RequestedWindowImage
}

function matches(frame: Pick<CapturedWindowImage, 'targetHwnd' | 'title' | 'app' | 'sourceStamp' | 'geometry'>, desktop: WindowContext): boolean {
  return frame.targetHwnd === desktop.targetHwnd && frame.title === desktop.focus.title && frame.app === desktop.focus.app
    && (!desktop.sourceStamp || (frame.sourceStamp === desktop.sourceStamp && frame.geometry === desktop.geometry))
}

function windowJpeg(frame: CapturedWindowImage): ImageInput {
  return { mimeType: 'image/jpeg', data: Uint8Array.from(atob(frame.jpeg), c => c.charCodeAt(0)).buffer }
}

function windowFrameEvidence(frame: WindowImageMetadata, version: number): DesktopVisualEvidence {
  const { targetHwnd, capturedAt, sequence, width, height, sourceStamp, geometry } = frame
  return { source: 'window-image', version, snapshot: { targetHwnd, capturedAt, sequence, sourceStamp, geometry }, width, height }
}

export function currentWindowAttachment(frame: RequestedWindowImage, desktop: WindowContext, now: number) {
  if (!desktop.sourceStamp || !desktop.geometry || !desktop.textFingerprint || !matches(frame, desktop)
    || frame.uiaFingerprint !== desktop.textFingerprint || !Number.isSafeInteger(frame.sequence) || frame.sequence <= 0
    || !Number.isSafeInteger(frame.capturedAt) || frame.capturedAt < desktop.capturedAt || frame.capturedAt > now
    || now - desktop.capturedAt > VISUAL_FRESH_MS
    || !Number.isInteger(frame.width) || frame.width < 1 || frame.width > 1600
    || !Number.isInteger(frame.height) || frame.height < 1 || frame.height > 1200) return
  const bytes = frame.jpeg
  if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer)
    || bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength
    || bytes.length < 4 || bytes.length > 400_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8
    || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return
  const image: ImageInput = { mimeType: 'image/jpeg', data: bytes.buffer }
  return { evidence: windowFrameEvidence(frame, frame.sequence), image }
}

function difference(reference: string, current: string) {
  let total = 0, peak = 0
  const tiles = new Uint8Array(GRID_PIXELS / (TILE * TILE))
  for (let i = 0, p = 0; p < GRID_PIXELS; i += 3, p++) {
    const delta = Math.max(Math.abs(reference.charCodeAt(i) - current.charCodeAt(i)),
      Math.abs(reference.charCodeAt(i + 1) - current.charCodeAt(i + 1)), Math.abs(reference.charCodeAt(i + 2) - current.charCodeAt(i + 2)))
    total += delta
    if (delta < 24) continue
    const tile = Math.floor(p / (GRID_WIDTH * TILE)) * (GRID_WIDTH / TILE) + Math.floor(p % GRID_WIDTH / TILE)
    peak = Math.max(peak, ++tiles[tile]!)
  }
  return { material: total / GRID_PIXELS >= 4 || peak >= 7 }
}

/** Keep one baseline grid plus the recent stable and preceding JPEG. No images in Registry records. */
export function createVisualChanges(now = Date.now) {
  let previous: { frame: Omit<CapturedWindowImage, 'jpeg'>; pixels: string } | undefined
  let baseline: string | undefined
  let stableFrame: CapturedWindowImage | undefined
  let earlierFrame: CapturedWindowImage | undefined
  let eligible = false, version = 0, changedAt: number | undefined
  const bytes = new WeakMap<CapturedWindowImage, ImageInput>()

  function clear(): void {
    previous = baseline = stableFrame = earlierFrame = changedAt = undefined
    eligible = false
  }

  function expire(): void {
    if (stableFrame && now() - stableFrame.capturedAt > EARLIER_MS) stableFrame = undefined
    if (earlierFrame && now() - earlierFrame.capturedAt > EARLIER_MS) earlierFrame = undefined
    if (previous && now() - previous.frame.capturedAt > VISUAL_FRESH_MS) clear()
  }

  function ingest(frame: CapturedWindowImage, desktop: DesktopActivitySnapshot): string {
    expire()
    if (!matches(frame, desktop) || frame.uiaFingerprint !== desktop.textFingerprint
      || Math.abs(desktop.capturedAt - frame.capturedAt) > VISUAL_FRESH_MS
      || frame.capturedAt > now() || now() - frame.capturedAt > VISUAL_FRESH_MS
      || (previous && (frame.sequence <= previous.frame.sequence || frame.capturedAt < previous.frame.capturedAt))) return 'visual-stale'
    let pixels: string
    try { pixels = atob(frame.grid) } catch { clear(); return 'visual-unavailable' }
    if (pixels.length !== GRID_PIXELS * 3 || frame.jpeg.length > 533_336) { clear(); return 'visual-unavailable' }
    const before = previous
    const { jpeg: _, ...info } = frame
    previous = { frame: info, pixels }
    if (!baseline || !before || !matches(before.frame, desktop)
      || before.frame.ownerPid !== frame.ownerPid || before.frame.width !== frame.width || before.frame.height !== frame.height) {
      baseline = pixels; stableFrame = frame; earlierFrame = changedAt = undefined; eligible = true
      return 'visual-baseline'
    }
    const delta = difference(baseline, pixels)
    if (!delta.material) {
      stableFrame = frame; eligible = true
      return 'visual-repeat'
    }
    eligible = false
    if (difference(before.pixels, pixels).material || (changedAt !== undefined && frame.capturedAt - changedAt < 4500)) return 'visual-stabilizing'
    earlierFrame = stableFrame
    stableFrame = frame; baseline = pixels; changedAt = frame.capturedAt; version = frame.sourceStamp ? frame.sequence : version + 1; eligible = true
    return 'visual-change'
  }

  function current(desktop: DesktopActivitySnapshot): DesktopVisualEvidence | undefined {
    expire()
    const frame = stableFrame
    if (!eligible || !frame || changedAt === undefined || !matches(frame, desktop) || frame.uiaFingerprint !== desktop.textFingerprint
      || now() - frame.capturedAt > VISUAL_FRESH_MS || Math.abs(desktop.capturedAt - frame.capturedAt) > VISUAL_FRESH_MS) return
    return windowFrameEvidence(frame, version)
  }

  function selectedFrames(target: DesktopVisualEvidence, desktop: DesktopActivitySnapshot): DesktopVisualEvidence[] {
    if (current(desktop)?.snapshot.sequence !== target.snapshot.sequence || !stableFrame) return []
    const prior = earlierFrame
    return [target, ...(prior && target.snapshot.capturedAt - prior.capturedAt <= EARLIER_MS ? [windowFrameEvidence(prior, version - 1)] : [])]
  }

  function freeze(target: DesktopVisualEvidence, desktop: DesktopActivitySnapshot) {
    const evidenceFrames = selectedFrames(target, desktop)
    if (!evidenceFrames.length || !stableFrame) return
    const prior = earlierFrame
    const chosen = [stableFrame, ...(prior && evidenceFrames.length > 1 ? [prior] : [])]
    function select(): InteractionOpportunityContext['visual'] {
      const frames = chosen.map((frame, i) => {
        let image = bytes.get(frame)
        if (!image) {
          image = windowJpeg(frame)
          bytes.set(frame, image)
        }
        return { evidence: evidenceFrames[i]!, image }
      })
      return { frames, isCurrent: () => current(desktop)?.version === target.version && now() - target.snapshot.capturedAt <= VISUAL_FRESH_MS }
    }
    return { evidence: evidenceFrames, select }
  }

  return { ingest, current, freeze, select: (target: DesktopVisualEvidence, desktop: DesktopActivitySnapshot) => freeze(target, desktop)?.select(), clear, expire,
    stabilizing: (desktop: DesktopActivitySnapshot) => !!previous && !eligible && matches(previous.frame, desktop)
      && now() - previous.frame.capturedAt <= VISUAL_FRESH_MS,
    scopeMatches: (desktop: DesktopActivitySnapshot) => !!previous && matches(previous.frame, desktop) }
}
