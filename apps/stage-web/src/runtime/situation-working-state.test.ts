import { createHash } from 'node:crypto'
import { createAutonomousStimulus, createUserTextStimulus, type DesktopActivitySnapshot } from '@aisling/core'
import { expect, it } from 'vitest'
import { createSituationWorkingState, SITUATION_LIMITS } from './situation-working-state'

const original = 'FIXTURE-431 shows that the dry run passed all 18 checks.'
const later = 'FIXTURE-431 now shows a new warning.'
const update = (evidenceId = 'uia-current', quote = original, interpretation?: string) => ({
  claims: [{ evidenceId, quote, interpretation }], retracted: [], unknowns: [] as string[],
})

function setup() {
  let now = 100_000
  const state = createSituationWorkingState({ now: () => now })
  state.setEnabled(true)
  function sample(text = original, fields: Partial<DesktopActivitySnapshot> = {}) {
    const snapshot: DesktopActivitySnapshot = { targetHwnd: '17', capturedAt: ++now, sequence: now, geometry: '96:900:700',
      sourceStamp: 'fixtures/17/123:456:789:1', focus: { app: 'Editor', title: 'Worksheet', text },
      media: [], mic: [], headphones: '', idleSeconds: 0, textFingerprint: createHash('sha256').update(text).digest('hex'), ...fields }
    state.observe(snapshot)
    return snapshot
  }
  function stimulus(snapshot: DesktopActivitySnapshot) {
    return createAutonomousStimulus({ at: now, candidate: { id: 'c', objectId: 'o', snapshot, source: 'foreground',
      change: 'content-changed', target: snapshot.focus, background: snapshot.background } })
  }
  const snapshot = sample()
  return { state, sample, snapshot, stimulus, advance: (ms: number) => { now += ms },
    ticket: () => state.prepareUpdate(stimulus(snapshot))! }
}

it('keeps exact UIA quotes separate from provisional interpretations, then suppresses repeat updates', () => {
  const { state, sample, snapshot, ticket, stimulus } = setup()
  const request = ticket()
  const sidecar = update('uia-current', 'dry run passed all 18 checks', 'The readiness check may be progressing.')
  sidecar.unknowns.push('A model-generated unknown')
  sidecar.claims.push({ evidenceId: 'uia-current', quote: 'shows that', interpretation: undefined })
  expect(request.commit(sidecar, sample())).toBe(true)
  expect(state.snapshot()!.claims).toMatchObject([
    { kind: 'inference', text: 'The readiness check may be progressing.', evidence: [{ quote: 'dry run passed all 18 checks' }] },
    { kind: 'fact', text: 'shows that', evidence: [{ quote: 'shows that' }] },
  ])
  expect(request.commit(sidecar, sample())).toBe(false)
  expect(state.prepareUpdate(stimulus(snapshot))).toBeUndefined()
  expect(state.status.commits).toBe(1)
  const assessment = state.selectContext(stimulus(sample(later)))!
  expect(JSON.parse(assessment.content)).toMatchObject({ claims: [{ kind: 'fact', text: 'shows that' }], unknowns: [] })
  expect(assessment.content).not.toContain('The readiness check may be progressing')
})

it.each([
  ['nonexistent', original], ['uia-earlier-1', original], ['image-current', original],
  ['user-report-current', original], ['uia-current', 'production actually deployed'],
])('rejects a claim outside the current wire sources (%s, %s)', (id, quote) => {
  const { state, sample, ticket } = setup()
  expect(ticket().commit(update(id, quote), sample())).toBe(false)
  expect(state.snapshot()).toBeUndefined()
})

it('keeps a text-grounded inference provisional even when images accompany the opportunity', () => {
  const { state, sample, snapshot, stimulus } = setup()
  const turn = stimulus(snapshot)
  if (turn.candidate.source !== 'foreground') throw new Error('Expected a foreground fixture')
  const ticket = state.prepareUpdate(createAutonomousStimulus({ at: snapshot.capturedAt,
    candidate: { ...turn.candidate, visual: { source: 'window-image', snapshot, version: 1, width: 600, height: 480 } } }))!
  expect(ticket.commit(update('uia-current', original, 'The visible status may indicate progress.'), sample())).toBe(true)
  expect(state.snapshot()!.claims[0]?.kind).toBe('inference')
})

it('commits background text in its own scope and restores it only on an exact revisit', () => {
  const h = setup()
  h.sample('OTHER-999. A separate activity.', { targetHwnd: '99', sourceStamp: 'fixture/99' })
  const checked = h.sample(original, { ...h.snapshot, capturedAt: h.snapshot.capturedAt + 2, background: true })
  const ticket = h.state.prepareUpdate(h.stimulus(checked))!
  expect(ticket.commit(update(), checked, undefined, ['uia-current'])).toBe(true)
  const front = h.state.contextFor(createUserTextStimulus({ source: 'test', text: 'What is on the current page?' }))!
  expect(front).not.toContain(original)
  h.sample(original)
  const restored = h.state.contextFor(createUserTextStimulus({ source: 'test', text: 'What is the current progress?' }))!
  expect(restored).toContain(original)
  expect(JSON.parse(restored).claims[0].kind).toBe('fact')
})

it('binds a media report to exact current metadata without claiming a listener preference', () => {
  const h = setup()
  const track = { app: 'Player', title: 'Synthetic track', artist: 'Fixture artist' }
  const checked = h.sample(original, { media: [track] })
  const stimulus = createAutonomousStimulus({ at: checked.capturedAt,
    candidate: { id: 'm1', objectId: 'm', source: 'media', change: 'appeared', snapshot: checked, target: track } })
  const ticket = h.state.prepareUpdate(stimulus)!
  expect(ticket.commit(update('uia-current', 'Synthetic track'), checked, undefined, ['media-current'])).toBe(false)
  expect(ticket.commit(update('media-current', 'Synthetic track'), { ...checked, media: [{ ...track, title: 'Other' }] }, undefined, ['media-current'])).toBe(false)
  expect(ticket.commit(update('media-current', 'Synthetic track'), checked, undefined, ['media-current'])).toBe(true)
  const context = h.state.contextFor(createUserTextStimulus({ source: 'test', text: 'Tell me about Synthetic track' }))!
  expect(JSON.parse(context)).toMatchObject({ claims: [{ kind: 'fact', text: 'Synthetic track' }] })
  expect(context).not.toContain('likes')
})

it('accepts only sent, bound image interpretations and keeps their expired pixels historical', () => {
  const h = setup()
  const s = h.snapshot
  const visual = { source: 'window-image' as const, version: 9, snapshot: s, width: 600, height: 480 }
  const stimulus = createAutonomousStimulus({ at: s.capturedAt, candidate: { ...h.stimulus(s).candidate,
    source: 'foreground', target: s.focus, visual } })
  const image = { frames: [{ evidence: visual, image: { mimeType: 'image/jpeg', data: new ArrayBuffer(4) } }], isCurrent: () => true }
  const ticket = h.state.prepareUpdate(stimulus, image)!
  const inference = { claims: [{ evidenceId: 'image-current', interpretation: 'The graph may have gained a node.' }],
    retracted: [], unknowns: ['The pixels do not establish a user action.'] }
  expect(ticket.commit(inference, s, undefined, ['uia-current'])).toBe(false)
  expect(ticket.commit({ ...inference, unknowns: [] }, s, undefined, ['image-current'])).toBe(false)
  expect(ticket.commit(inference, s, undefined, ['image-current'])).toBe(true)
  h.advance(13_000)
  h.sample(original)
  const context = JSON.parse(h.state.contextFor(createUserTextStimulus({ source: 'test', text: 'What is the current progress?' }))!)
  expect(context.claims[0].kind).toBe('inference')
  expect(context.evidence.some((e: { verifiability: string }) => e.verifiability === 'historical-model-interpretation')).toBe(true)
  expect(h.state.prepareUpdate(stimulus, image)).toBeUndefined()
  h.state.revokeSources(true, false)
  expect(h.state.snapshot()).toBeUndefined()
})

it('keeps global and regional IDs distinct without treating the same frame as corroboration', () => {
  const { state, snapshot, stimulus } = setup()
  const evidence = { source: 'window-image' as const, version: 1, snapshot, width: 600, height: 480 }
  const fullFrame = { evidence, image: { mimeType: 'image/jpeg', data: new ArrayBuffer(4) } }
  const original = { originalWidth: 600, originalHeight: 480 }
  const frames = [
    { ...fullFrame, projection: { kind: 'global' as const, ...original } },
    { ...fullFrame, projection: { kind: 'region' as const, ...original, rect: { x: 20, y: 20, width: 300, height: 100 } } },
  ]
  const ticket = state.prepareUpdate(stimulus(snapshot), { frames, fullFrame, isCurrent: () => true })!
  const claims = ['image-current-region', 'image-current-global'].map(evidenceId => ({ evidenceId, interpretation: 'The panel may show a warning.' }))
  const change = { claims, retracted: [], unknowns: ['Only the display is visible.'] }
  expect(ticket.commit(change, snapshot, undefined, ['image-current-global'])).toBe(false)
  expect(ticket.commit(change, snapshot, undefined, ['image-current-region', 'image-current-global'])).toBe(true)
  expect(state.snapshot()?.claims).toHaveLength(1)
  expect(state.snapshot()?.evidence.filter(item => item.kind === 'visual')).toMatchObject([
    { projection: { kind: 'region' }, snapshot: { sequence: snapshot.sequence, sourceStamp: snapshot.sourceStamp } },
  ])
})

it.each(['expired', 'disabled', 'permission', 'replacement', 'closed', 'geometry', 'changed content', 'old native read', 'background'] as const)(
  'rejects an update when its source is %s', reason => {
    const { state, sample, snapshot, ticket, advance } = setup()
    const pending = ticket()
    let checked = snapshot
    if (reason === 'expired') advance(SITUATION_LIMITS.freshnessMs + 1)
    if (reason === 'disabled') state.setEnabled(false)
    if (reason === 'permission') state.reset('permission-revoked')
    if (reason === 'replacement') checked = sample(original, { sourceStamp: 'fixtures/17/123:456:789:2' })
    if (reason === 'closed') state.observe(undefined)
    if (reason === 'geometry') checked = sample(original, { geometry: '144:900:900' })
    if (reason === 'changed content') checked = sample(later)
    if (reason === 'old native read') checked = { ...snapshot, capturedAt: snapshot.capturedAt - 1 }
    if (reason === 'background') checked = { ...snapshot, background: true }
    expect(pending.commit(update(), checked)).toBe(false)
    expect(state.status.commits).toBe(0)
  },
)

it('gives corrections priority over a late revision and validates reports only when bound to the current sample', () => {
  const { state, sample, stimulus, ticket } = setup()
  expect(ticket().commit(update(), sample())).toBe(true)
  const second = sample(later)
  const pending = state.prepareUpdate(stimulus(second))!
  const correction = 'Correction for the current task: the warning is unresolved.'
  state.feedback(correction, state.currentScope())
  expect(pending.commit(update('uia-current', later), sample(later))).toBe(false)
  const current = state.prepareUpdate(stimulus(second))!
  expect(current.report?.text).toBe(correction)
  expect(current.commit(update('user-report-current', 'the warning is unresolved'), sample(later))).toBe(true)
  expect(state.snapshot()).toMatchObject({ evidence: [{ kind: 'observation' }, { kind: 'user-report', text: correction }] })
  const next = sample('FIXTURE-431. Another warning appeared.')
  expect(state.selectContext(stimulus(next))).toBeUndefined()
  const input = state.contextFor(createUserTextStimulus({ source: 'test', text: 'What is the current progress?' }))!
  expect(input).not.toContain('the warning is unresolved')
})

it('checks retractions against a real prior claim and requires new evidence', () => {
  const { state, sample, stimulus, ticket } = setup()
  expect(ticket().commit(update(), sample())).toBe(true)
  const second = sample(later)
  const pending = state.prepareUpdate(stimulus(second))!
  const retracted = { evidenceId: 'uia-current', quote: 'new warning', text: original }
  const sent = state.selectContext(stimulus(second))!.content
  expect(pending.commit({ claims: [], retracted: [retracted], unknowns: [] }, second)).toBe(false)
  expect(pending.commit({ claims: [], retracted: [{ ...retracted, text: 'A fabricated prior claim' }], unknowns: [] }, second, sent)).toBe(false)
  expect(pending.commit({ claims: [], retracted: [retracted], unknowns: ['Release result unknown.'] }, second, sent)).toBe(true)
  expect(state.snapshot()).toMatchObject({ claims: [], unknowns: ['Release result unknown.'] })
})

it('retains a related historical observation, while the user gets current local observation after replacement', () => {
  const { state, sample, stimulus, ticket } = setup()
  expect(ticket().commit(update(), sample())).toBe(true)
  const changed = sample(later)
  expect(JSON.parse(state.selectContext(stimulus(changed))!.content)).toMatchObject({
    mode: 'as-of', claims: [{ text: original }], asOf: 100_001,
  })
  const newTask = sample('DIFFERENT-998 displays a travel note.')
  expect(state.selectContext(stimulus(newTask))).toBeUndefined()
  const current = state.contextFor(createUserTextStimulus({ source: 'test', text: 'What is on my current screen?' }))!
  expect(JSON.parse(current)).toMatchObject({ mode: 'observation-only', claims: [], observation: { excerpt: newTask.focus.text } })
  expect(current).not.toContain(original)
})
