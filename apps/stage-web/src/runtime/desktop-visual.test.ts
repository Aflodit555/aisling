import { createHash } from 'node:crypto'
import { createTextOutput, type DesktopActivitySnapshot, type TurnRecord } from '@aisling/core'
import { expect, it, vi } from 'vitest'
import { createAutonomousController, createAutonomousState } from './autonomous'
import { createVisualChanges, type CapturedWindowImage } from './desktop-visual'

function snapshot(at: number, sequence: number, text = 'A stable accessibility tree'): DesktopActivitySnapshot {
  return { capturedAt: at, sequence, targetHwnd: '42', focus: { app: 'Lab', title: 'Panel', text }, media: [], mic: [], idleSeconds: 0, headphones: '',
    textFingerprint: createHash('sha256').update(text).digest('hex') }
}

function frame(target: DesktopActivitySnapshot, sequence: number, level: number, whole = false): CapturedWindowImage {
  const grid = Buffer.alloc(96 * 64 * 3, 90)
  for (let y = 0; y < (whole ? 64 : 4); y++) {
    for (let x = 0; x < (whole ? 96 : 4); x++) grid.fill(level, (y * 96 + x) * 3, (y * 96 + x + 1) * 3)
  }
  return { ownerPid: 100, targetHwnd: target.targetHwnd, capturedAt: target.capturedAt, sequence,
    app: target.focus.app, title: target.focus.title, uiaFingerprint: target.textFingerprint, width: 980, height: 730,
    grid: grid.toString('base64'), jpeg: '/9j/2Q==' }
}

it('catches a small delta and accumulated small changes with an unchanged fingerprint, rejecting noise and other windows', () => {
  let now = 0, sequence = 0
  const tracker = createVisualChanges(() => now)
  const get = () => snapshot(now, sequence)
  const feed = (level: number, whole = false) => {
    now += 1000; sequence++
    return tracker.ingest(frame(get(), sequence, level, whole), get())
  }
  expect(feed(90)).toBe('visual-baseline')
  expect(feed(98)).toBe('visual-repeat')
  expect(feed(106)).toBe('visual-repeat')
  expect(feed(114)).toBe('visual-change')
  const current = tracker.current(get())!
  expect(tracker.select(current, get())?.frames).toHaveLength(2)
  for (let i = 0; i < 4; i++) {
    expect(feed(160)).toBe('visual-stabilizing')
    expect(tracker.current(get())).toBeUndefined()
    expect(feed(114)).toBe('visual-repeat')
  }
  expect(tracker.current(get())?.version).toBe(current.version)
  expect(tracker.current({ ...get(), targetHwnd: '9' })).toBeUndefined()
  expect(tracker.ingest(frame(get(), sequence - 1, 90), get())).toBe('visual-stale')
  now += 4000
  expect(tracker.current(get())).toBeUndefined()
})

function harness() {
  let now = 1000, sequence = 0, visualSequence = 0, gridLevel = 90, text = '', available = true, hwnd = '42'
  const state = createAutonomousState()
  const current = () => ({ ...snapshot(now, sequence, text), targetHwnd: hwnd, sourceStamp: `fixture/${hwnd}`, geometry: '96:800:600' })
  const readVisual = vi.fn(async (): Promise<CapturedWindowImage | undefined> => available
    ? { ...frame(current(), ++visualSequence, gridLevel, true), sourceStamp: current().sourceStamp, geometry: current().geometry } : undefined)
  const deliver = vi.fn()
  const decide = vi.fn<Parameters<typeof createAutonomousController>[0]['decide']>(async stimulus => ({ stimulus,
    id: 'model', status: 'completed', startedAt: now, finishedAt: now, durationMs: 0, policyOutcome: 'model-defer' }))
  const diagnostics = vi.fn()
  const controller = createAutonomousController({ state, now: () => now, supportsVisual: () => true,
    selectAttention: async input => ({ status: 'ok', choice: input.candidates[0]!.id }),
    readDesktop: async () => { sequence++; return { enabled: true, available: true, context: current() } },
    isReady: () => true, isBusy: () => false, getCooldownMs: () => 30_000, selectSituation: () => undefined,
    readVisual, decide, deliver, diagnostic: diagnostics })
  controller.setEnabled(true); controller.setEvidencePermissions({ attention: true, background: false, visual: true }, true)
  async function step(at: number, local: boolean) { now = at; await controller.tick(); if (local) await controller.tickVisual() }
  return { controller, decide, deliver, readVisual, state, diagnostics, step, change: (level: number) => { gridLevel = level },
    text: (value: string) => { text = value }, window: (value: string) => { hwnd = value }, available: (value: boolean) => { available = value },
    spoken: (stimulus: TurnRecord['stimulus']): TurnRecord => ({ stimulus, id: 'model', status: 'completed', startedAt: now,
      finishedAt: now, durationMs: 0, output: createTextOutput('Synthetic speech') }) }
}

it('uses the P0 slot for visual-only change, never sends repeatedly, and discards a visual result that fails fresh verification', async () => {
  const h = harness()
  await h.step(1000, true)
  h.change(180)
  await h.step(3000, true)
  expect(h.decide).not.toHaveBeenCalled()
  h.decide.mockImplementationOnce(async stimulus => {
    h.available(false)
    return h.spoken(stimulus)
  })
  await h.step(5000, true)
  await vi.waitFor(() => expect(h.decide).toHaveBeenCalledOnce(), { interval: 1 })
  expect(h.decide).toHaveBeenCalledOnce()
  const [stimulus, opportunity] = h.decide.mock.calls[0]!
  expect(stimulus.candidate).toMatchObject({ source: 'foreground', target: { text: '' }, visual: { source: 'window-image' } })
  expect(opportunity.visual?.frames).toHaveLength(2)
  await vi.waitFor(() => expect(h.state.deciding).toBe(false))
  expect(h.deliver).not.toHaveBeenCalled()
  expect(h.state.cooldownStartedAt).toBeNull()
  h.available(true)
  await h.step(8000, true); await h.step(10_000, true)
  expect(h.decide).toHaveBeenCalledOnce()
})

it('uses a free decision slot without a fixed visual wait for meaningful text', async () => {
  const h = harness()
  h.text('First target')
  await h.step(1000, false)
  h.window('43'); h.text('Second target')
  await h.step(5000, false)
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.decide.mock.calls[1]![1].visual).toBeUndefined()
})

it('merges UIA and visual changes on the same target and ignores a late image after permission revocation', async () => {
  const h = harness()
  h.text('old view')
  await h.step(1000, true)
  h.text('current view'); h.change(180)
  await h.step(3000, true); await h.step(4000, false)
  expect(h.decide).toHaveBeenCalledOnce()
  await h.step(5000, true)
  await vi.waitFor(() => expect(h.decide).toHaveBeenCalledTimes(2), { interval: 1 })
  await h.step(7000, false)
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.decide.mock.calls[1]![0].candidate).toMatchObject({ target: { text: 'current view' }, visual: { version: expect.any(Number) } })
  let finish!: (image: CapturedWindowImage) => void
  h.readVisual.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = h.controller.tickVisual()
  await Promise.resolve()
  h.controller.setVisualEnabled(false)
  finish(frame(snapshot(7000, 8, 'current view'), 99, 200, true))
  await pending
  await h.step(9000, true)
  expect(h.decide).toHaveBeenCalledTimes(2)
})

it('keeps capturing during an unresolved policy and requires a fresh visual read to deliver', async () => {
  const h = harness()
  await h.step(1000, true)
  h.change(180)
  await h.step(3000, true)
  let finish!: (turn: TurnRecord) => void
  h.decide.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.step(5000, true)
  await vi.waitFor(() => expect(h.decide).toHaveBeenCalledOnce(), { interval: 1 })
  expect(h.state.deciding).toBe(true)
  await h.step(7000, true); await h.step(8000, false)
  expect(h.readVisual).toHaveBeenCalledTimes(5)
  expect(h.decide).toHaveBeenCalledOnce()
  finish(h.spoken(h.decide.mock.calls[0]![0]))
  await vi.waitFor(() => expect(h.state.deciding).toBe(false))
  expect(h.readVisual).toHaveBeenCalledTimes(6)
  expect(h.deliver).toHaveBeenCalledOnce()
  expect(h.state.cooldownStartedAt).toBe(8000)
})

it.each([false, true])('revalidates a background visual against its own HWND (geometry changes: %s)', async gainDpi => {
  let now = 1000, seq = 0, front = '42', pixels = 90, geometry = '96:800:600'
  const state = createAutonomousState()
  const context = (hwnd: string, background: boolean) => ({
    ...snapshot(now, ++seq, `Displayed evidence for ${hwnd}`), targetHwnd: hwnd, sourceStamp: `fixture/${hwnd}`,
    geometry: hwnd === '42' ? geometry : '96:800:600', ...(background && { background: true as const }),
  })
  const deliver = vi.fn()
  const decide = vi.fn<Parameters<typeof createAutonomousController>[0]['decide']>(async stimulus => {
    if (gainDpi) geometry = '144:1200:900'
    return { id: 'background', stimulus, status: 'completed', startedAt: now, finishedAt: now, durationMs: 0, output: createTextOutput('Grounded remark') }
  })
  const selectAttention = vi.fn<Parameters<typeof createAutonomousController>[0]['selectAttention']>(async input => ({
    status: 'ok', choice: input.candidates.find(c => c.source === 'background' && c.frames?.length)?.id ?? 'NONE',
  }))
  const readTarget = vi.fn(async () => front === '42' ? undefined : context('42', true))
  const readVisual = vi.fn(async (stamp?: string) => {
    const sample = stamp ? context('42', true) : context(front, false)
    return { ...frame(sample, ++seq, stamp ? pixels : 90, true), sourceStamp: sample.sourceStamp, geometry: sample.geometry }
  })
  const controller = createAutonomousController({
    state, now: () => now, isBusy: () => false, isReady: () => true, supportsVisual: () => true,
    readDesktop: async () => ({ enabled: true, available: true, context: context(front, false) }),
    readTarget, readVisual, selectAttention, decide, deliver, selectSituation: () => undefined, getCooldownMs: () => 30_000,
  })
  controller.setEnabled(true)
  controller.setEvidencePermissions({ attention: true, background: true, visual: true }, true)
  async function tick(at: number) {
    now = at
    await controller.tick()
    await controller.tickVisual()
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  await tick(1000)
  front = '84'
  await tick(3000)
  pixels = 180
  await tick(5000)
  await tick(7000)
  expect(decide).toHaveBeenCalledOnce()
  const [stimulus, opportunity] = decide.mock.calls[0]!
  expect(stimulus.candidate).toMatchObject({ background: true, snapshot: { targetHwnd: '42' } })
  expect(opportunity.visual?.frames).toHaveLength(2)
  expect(deliver).toHaveBeenCalledTimes(gainDpi ? 0 : 1)
})
