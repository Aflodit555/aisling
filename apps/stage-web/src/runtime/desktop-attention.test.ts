import { expect, it } from 'vitest'
import { projectAttention, type AttentionResult } from './desktop-attention'
import type { InteractionOpportunityContext } from '@aisling/core'

it('applies a Main projection only to its exact single frozen frame and leaves temporal pairs complete', () => {
  const evidence = { source: 'window-image' as const, version: 1, width: 800, height: 600,
    snapshot: { sourceStamp: 's', geometry: '96:800:600', targetHwnd: '42', sequence: 2, capturedAt: 1000 } }
  const visual: NonNullable<InteractionOpportunityContext['visual']> = { frames: [{ evidence, image: { mimeType: 'image/jpeg', data: new ArrayBuffer(4) } }], isCurrent: () => true }
  const projection: NonNullable<AttentionResult['projection']> = { sequence: 2, capturedAt: 1000, sourceStamp: 's', geometry: '96:800:600', width: 800, height: 600,
    rect: { x: 20, y: 20, width: 200, height: 200 }, global: { jpeg: '/9j/2Q==', width: 448, height: 336 }, local: { jpeg: '/9j/2Q==', width: 200, height: 200 }, processingMs: 1 }
  const projected = projectAttention(visual, projection)
  expect(projected.frames.map(f => f.projection?.kind)).toEqual(['global', 'region'])
  expect(projected.frames[1]!.evidence.snapshot).toEqual(evidence.snapshot)
  for (const change of [{ sequence: 3 }, { capturedAt: 999 }, { sourceStamp: 'other' }, { geometry: '144:1200:900' }, { width: 801 }])
    expect(projectAttention(visual, { ...projection, ...change })).toBe(visual)
  const temporal = { ...visual, frames: [...visual.frames, ...visual.frames] }
  expect(projectAttention(temporal, projection)).toBe(temporal)
  const expired = { ...visual, isCurrent: () => false }
  expect(projectAttention(expired, projection)).toBe(expired)
})
