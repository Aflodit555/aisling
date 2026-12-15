import type { ConversationMessage, DesktopActivitySnapshot, ImageInput, Tool, ToolExecutionContext, ToolResult, UserTextStimulus } from '@aisling/core'
import { playingMedia } from './desktop-observations'
import { currentWindowAttachment, type RequestedWindowObservation } from './desktop-visual'
import { waitForDesktop } from './autonomous'

const HOT_TEXT_SNAPSHOT_MS = 1500
const CAPTURE_TIMEOUT_MS = 6000

export interface DesktopToolsDeps {
  isEnabled: () => boolean
  canSendDesktopChat: () => boolean
  visualAllowed: () => boolean
  getHotSnapshot: (maxAgeMs: number) => DesktopActivitySnapshot | undefined
  requestFreshContext: (notBefore: number, signal: AbortSignal) => Promise<DesktopActivitySnapshot | undefined>
  observeWindow?: (requestId: string, page: boolean, image: boolean) => Promise<
    | { requestId: string; timedOut: true }
    | { requestId: string; reason: string }
    | RequestedWindowObservation
    | undefined
  >
  onSnapshot?: (snapshot: DesktopActivitySnapshot) => void
  now?: () => number
}

const PAST_TENSE_CUE = /(?:昨天|前天|上周|上个月|去年|上次|之前|以前|yesterday|last\s+(?:week|time|night|month))/iu
const LIVE_RECHECK_CUE = /(?:现在|当前|换|切|再|变|还有|now|again|next|switch|change)/iu

/**
 * Minimal structural E2 freshness guard:
 * Primary freshness comes from the structural STALE wrapper on historical live replies in context.ts.
 * This guard only intervenes when the immediately preceding turn used live media/desktop evidence
 * and the user's immediate follow-up asks about current/changed state (and is not past-tense).
 */
export function detectRequiredFreshTool(
  stimulus: UserTextStimulus,
  history: readonly ConversationMessage[],
  availableToolNames: readonly string[],
): { name: string; args?: Readonly<Record<string, unknown>> } | undefined {
  const text = stimulus.text.trim()
  if (!text || PAST_TENSE_CUE.test(text) || !LIVE_RECHECK_CUE.test(text)) return
  const immediate = history.slice(-2)
  const hadImmediateMedia = immediate.some(m => m.evidenceKind === 'media' || m.mediaRequested === true || m.autonomousContext?.source === 'media')
  const hadImmediateDesktop = immediate.some(m => m.evidenceKind === 'desktop' || m.environmentRequested === true || m.autonomousContext?.source === 'foreground')

  if (hadImmediateMedia && availableToolNames.includes('get_playing_media')) {
    return { name: 'get_playing_media', args: {} }
  }
  if (hadImmediateDesktop && availableToolNames.includes('inspect_desktop')) {
    return { name: 'inspect_desktop', args: { mode: 'text' } }
  }
  return undefined
}

function unavailableResult(reason: string, note: string, evidenceKind: 'desktop' | 'media'): ToolResult {
  return {
    content: JSON.stringify({ unavailable: reason, note }),
    desktopEvidence: true,
    evidenceKind,
  }
}

export function createDesktopPerceptionTools(deps: DesktopToolsDeps): Tool[] {
  const now = deps.now ?? Date.now

  const inspectDesktop: Tool = {
    name: 'inspect_desktop',
    description: [
      'Inspect the user’s CURRENTLY visible external window or webpage right now.',
      'NEVER call for past-tense mentions ("昨天", "上次", "之前", "yesterday", "last time"), historical memory recall, or casual chat that merely mentions screens/desktops/webpages.',
      'Use mode="text" by default for reading visible text, logs, titles, or errors (fast, no screenshot).',
      'Use mode="visual" ONLY when visual appearance (colors, status lights, charts, progress bars, layout, images) is needed.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['text', 'visual'], description: 'text for logs/articles/errors; visual for colors, layout, charts, or UI appearance.' },
        target: { type: 'string', enum: ['window', 'webpage'], description: 'Optional target hint: window or webpage.' },
      },
      required: ['mode'],
    },
    async run(args, context?: ToolExecutionContext): Promise<ToolResult> {
      if (!deps.isEnabled() || !deps.canSendDesktopChat()) {
        return unavailableResult('unauthorized', 'Desktop Awareness is disabled or not authorized for this chat route.', 'desktop')
      }
      const mode = args.mode === 'visual' ? 'visual' : 'text'
      const page = args.target === 'webpage'
      const wantImage = mode === 'visual' && deps.visualAllowed() && context?.supportsImages === true

      // Fast path: reuse fresh 1Hz hot snapshot for text-only window queries (< 5ms, zero extra UIA/screenshot).
      if (mode === 'text' && !page) {
        const hot = deps.getHotSnapshot(HOT_TEXT_SNAPSHOT_MS)
        if (hot?.sourceStamp && hot.focus.app.trim() && hot.focus.title.trim() && hot.focus.text.trim()) {
          return {
            content: JSON.stringify({
              source: 'foreground-window',
              observedAt: new Date(hot.capturedAt).toISOString(),
              app: hot.focus.app,
              title: hot.focus.title,
              mode: 'text',
              text: hot.focus.text,
            }),
            desktopEvidence: true,
            evidenceKind: 'desktop',
            observation: {
              kind: 'desktop',
              observedAt: hot.capturedAt,
              app: hot.focus.app,
              title: hot.focus.title,
              excerpt: hot.focus.text,
              sourceStamp: hot.sourceStamp,
            },
          }
        }
      }

      if (!deps.observeWindow) {
        return unavailableResult('desktop-unavailable', 'Live window observation is unavailable in this environment.', 'desktop')
      }
      const deadline = AbortSignal.timeout(CAPTURE_TIMEOUT_MS)
      const signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline
      const captureOnce = async (withImage: boolean) => {
        const requestId = crypto.randomUUID()
        return waitForDesktop(deps.observeWindow!(requestId, page, withImage), signal)
      }

      let obs
      try {
        obs = await captureOnce(wantImage)
        // Automatic visual fallback when text-only capture returned empty UIA and visual capture is permitted.
        if (obs && 'context' in obs && !obs.context.focus.text.trim() && !wantImage && deps.visualAllowed() && context?.supportsImages === true) {
          const visualFallback = await captureOnce(true).catch(() => undefined)
          if (visualFallback && 'context' in visualFallback) obs = visualFallback
        }
      } catch {
        return unavailableResult('capture-timeout', 'Could not capture the current window in time.', 'desktop')
      }

      if (!obs || 'timedOut' in obs) {
        return unavailableResult('desktop-unavailable', 'Window capture timed out.', 'desktop')
      }
      if ('reason' in obs) {
        const note = obs.reason === 'handoff-expired' || obs.reason === 'handoff-missing' || obs.reason === 'window-ineligible'
          ? 'No visible external application window is currently available (it may be closed or minimized).'
          : `Window could not be captured (${obs.reason}).`
        return unavailableResult(obs.reason, note, 'desktop')
      }

      const { context: snap, frame: rawFrame } = obs
      deps.onSnapshot?.({ ...snap, idleSeconds: 0, media: [], mic: [], headphones: '' })
      const at = now()
      const attachment = rawFrame && deps.visualAllowed() && context?.supportsImages === true
        ? currentWindowAttachment(rawFrame, snap, at) : undefined
      const images: ImageInput[] | undefined = attachment ? [attachment.image] : undefined

      if (!snap.focus.text.trim() && !images?.length) {
        return unavailableResult('frame-unavailable', `The window "${snap.focus.title}" exposed no readable text or usable image.`, 'desktop')
      }
      return {
        content: JSON.stringify({
          source: 'foreground-window',
          observedAt: new Date(snap.capturedAt).toISOString(),
          app: snap.focus.app,
          title: snap.focus.title,
          mode: images?.length ? 'visual' : 'text',
          text: snap.focus.text,
          ...(images?.length ? { imageAttached: true, width: attachment!.evidence.width, height: attachment!.evidence.height } : {}),
        }),
        ...(images ? { images } : {}),
        desktopEvidence: true,
        evidenceKind: 'desktop',
        observation: {
          kind: 'desktop',
          observedAt: snap.capturedAt,
          app: snap.focus.app,
          title: snap.focus.title,
          excerpt: snap.focus.text,
          sourceStamp: snap.sourceStamp,
        },
      }
    },
  }

  const getPlayingMedia: Tool = {
    name: 'get_playing_media',
    description: [
      'Check what song or media track is CURRENTLY playing on the user’s computer right now.',
      'Always call this again whenever the user says they switched songs or asks what is playing now.',
      'NEVER call for casual music chat or past-tense song mentions.',
    ].join(' '),
    parameters: { type: 'object', properties: {} },
    async run(_args, context?: ToolExecutionContext): Promise<ToolResult> {
      if (!deps.isEnabled() || !deps.canSendDesktopChat()) {
        return unavailableResult('unauthorized', 'Desktop Awareness is disabled or not authorized for this chat route.', 'media')
      }
      const deadline = AbortSignal.timeout(CAPTURE_TIMEOUT_MS)
      const signal = context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline
      let snap: DesktopActivitySnapshot | undefined
      try {
        snap = await deps.requestFreshContext(now(), signal)
      } catch {
        return unavailableResult('desktop-unavailable', 'Could not read current media playback.', 'media')
      }
      if (!snap || snap.mediaUnavailable) {
        return unavailableResult('media-unavailable', 'System media playback information is currently unavailable.', 'media')
      }
      const track = playingMedia(snap.media)
      if (!track) {
        return {
          content: JSON.stringify({
            source: 'system-media',
            observedAt: new Date(snap.capturedAt).toISOString(),
            playing: null,
            note: snap.media.length ? 'Playback metadata is incomplete or ambiguous.' : 'No media is currently playing.',
          }),
          desktopEvidence: true,
          evidenceKind: 'media',
        }
      }
      return {
        content: JSON.stringify({
          source: 'system-media',
          observedAt: new Date(snap.capturedAt).toISOString(),
          playing: { app: track.app, title: track.title, artist: track.artist || null },
        }),
        desktopEvidence: true,
        evidenceKind: 'media',
        observation: {
          kind: 'media',
          observedAt: snap.capturedAt,
          app: track.app,
          title: track.title,
          ...(track.artist ? { artist: track.artist } : {}),
        },
      }
    },
  }

  return [inspectDesktop, getPlayingMedia]
}
