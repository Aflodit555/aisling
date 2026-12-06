import type { DesktopActivitySnapshot, DesktopCandidate, DesktopVisualEvidence, InteractionOpportunityContext } from '@aisling/core'

export interface AttentionInput {
  environment: InteractionOpportunityContext['environment']
  candidates: {
    id: string
    source: 'foreground' | 'background' | 'media'
    sourceStamp?: string
    version?: string
    target: DesktopCandidate['target']
    observedAt: number
    earlier?: { text: string; observedAt: number }[]
    activityContext?: string
    visualChange?: boolean
    project?: boolean
    frames: { state: 'current' | 'earlier'; sequence: number | null; capturedAt: number }[]
  }[]
}

export interface AttentionResult {
  status: string
  choice?: string
  inclination?: number
  worthwhile?: number
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
  projection?: {
    sequence: number; capturedAt: number; sourceStamp: string; geometry: string; width: number; height: number
    rect: { x: number; y: number; width: number; height: number }
    global: { jpeg: string; width: number; height: number }; local: { jpeg: string; width: number; height: number }
    processingMs: number
  }
}

export function projectAttention(visual: NonNullable<InteractionOpportunityContext['visual']>, projection: AttentionResult['projection']) {
  const frame = visual.frames[0]
  if (!projection || visual.frames.length !== 1 || !frame || !visual.isCurrent()
    || projection.sequence !== frame.evidence.snapshot.sequence || projection.capturedAt !== frame.evidence.snapshot.capturedAt
    || projection.sourceStamp !== frame.evidence.snapshot.sourceStamp || projection.geometry !== frame.evidence.snapshot.geometry
    || projection.width !== frame.evidence.width || projection.height !== frame.evidence.height) return visual
  try {
    const frames = ([['global', projection.global], ['region', projection.local]] as const).map(([kind, image]) => ({
      evidence: { ...frame.evidence, width: image.width, height: image.height },
      image: { mimeType: 'image/jpeg' as const, data: Uint8Array.from(atob(image.jpeg), c => c.charCodeAt(0)).buffer },
      projection: { kind, originalWidth: projection.width, originalHeight: projection.height, ...(kind === 'region' && { rect: projection.rect }) },
    }))
    return { frames, fullFrame: frame, isCurrent: visual.isCurrent }
  } catch { return visual }
}

export function attentionCandidate(id: string, candidate: DesktopCandidate, context: DesktopActivitySnapshot,
  frames: DesktopVisualEvidence[], activityContext?: string): AttentionInput['candidates'][number] {
  return { id, source: candidate.source === 'foreground' && candidate.background ? 'background' : candidate.source,
    sourceStamp: candidate.snapshot.sourceStamp, version: context.textFingerprint,
    target: candidate.target, observedAt: candidate.snapshot.capturedAt,
    ...(candidate.source === 'foreground' && {
      earlier: candidate.earlierEvidence?.map(item => ({ text: item.excerpt, observedAt: item.snapshot.capturedAt })),
      activityContext,
      visualChange: Boolean(candidate.visual),
    }),
    frames: frames.map((frame, index) => ({ state: index === 0 ? 'current' : 'earlier',
      sequence: frame.snapshot.sequence, capturedAt: frame.snapshot.capturedAt })),
  }
}
