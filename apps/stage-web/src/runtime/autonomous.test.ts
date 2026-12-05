import { createHash } from 'node:crypto'
import { createTextOutput, type DesktopActivitySnapshot, type TurnRecord } from '@aisling/core'
import { afterEach, expect, it, vi } from 'vitest'
import { AUTONOMOUS_DECISION_BUDGET, createAutonomousController, createAutonomousState, type DesktopDiagnosticRecord, type DesktopObserverStatus } from './autonomous'

const display = (text = 'A public excerpt.') => ({ app: 'Document reader', title: 'A note', text })
const track = (title = 'A') => ({ app: 'Player', title, artist: 'Artist' })

function harness(cooldown = 10_000, maxAttempts: number = AUTONOMOUS_DECISION_BUDGET.maxAttempts) {
  let time = 1000, busy = false, ready = true, history = false, available = true
  let context: DesktopActivitySnapshot = { capturedAt: time, sequence: 1, targetHwnd: '123',
    focus: display(), idleSeconds: 0, media: [], mic: [], headphones: '' }
  const state = createAutonomousState(), logs: DesktopDiagnosticRecord[] = []
  const read = vi.fn(async (): Promise<DesktopObserverStatus> => ({ enabled: true, available, context: available ? context : undefined }))
  const decide = vi.fn<Parameters<typeof createAutonomousController>[0]['decide']>((stimulus) => Promise.resolve({
    id: 't', stimulus, status: 'completed', policyOutcome: 'model-defer', startedAt: time, finishedAt: time, durationMs: 0,
  }))
  const selectSituation = vi.fn<Parameters<typeof createAutonomousController>[0]['selectSituation']>()
  const deliver = vi.fn<(turn: TurnRecord) => void>()
  const onSnapshot = vi.fn()
  const selectAttention = vi.fn<Parameters<typeof createAutonomousController>[0]['selectAttention']>(async input => ({ status: 'ok', choice: input.candidates[0]!.id }))
  const controller = createAutonomousController({ state, readDesktop: read, decide, deliver, selectSituation, selectAttention, now: () => time,
    isBusy: () => busy, isReady: () => ready, getCooldownMs: () => cooldown, getReplyHistoryEnabled: () => history, onSnapshot,
    decisionBudget: { ...AUTONOMOUS_DECISION_BUDGET, maxAttempts },
    diagnostic: record => logs.push(record) })
  controller.setEnabled(true)
  controller.setEvidencePermissions({ attention: true, background: false, visual: false }, false)
  async function tick(at: number, patch: Partial<DesktopActivitySnapshot> = {}) {
    time = at; context = { ...context, ...patch, capturedAt: at, sequence: context.sequence! + 1 }
    context = { ...context, sourceStamp: `fixture/${context.targetHwnd}`, geometry: '96:800:600', textFingerprint: createHash('sha256').update(context.focus.text).digest('hex') }
    await controller.tick()
  }
  function delivered(stimulus: TurnRecord['stimulus']): TurnRecord {
    return { id: 't', stimulus, status: 'completed', output: createTextOutput('One relevant line.'),
      startedAt: time, finishedAt: time, durationMs: 0 }
  }
  return { state, logs, read, decide, deliver, selectSituation, selectAttention, onSnapshot, controller, tick, delivered,
    settled: () => vi.waitFor(() => expect(state.deciding).toBe(false), { interval: 1 }),
    advance: (at: number) => { time = at }, busy: (value: boolean) => { busy = value },
    ready: (value: boolean) => { ready = value }, history: (value: boolean) => { history = value },
    available: (value: boolean) => { available = value } }
}

afterEach(() => vi.useRealTimers())

it('keeps the post-Chat timestamp gate when a shared foreground read predates completion', async () => {
  const h = harness()
  let finishChat!: () => void
  h.decide.mockImplementationOnce(stimulus => new Promise(resolve => { finishChat = () => resolve(h.delivered(stimulus)) }))
  await h.tick(1000)
  await vi.waitFor(() => expect(h.decide).toHaveBeenCalledOnce())
  const snapshot = h.onSnapshot.mock.lastCall![0] as DesktopActivitySnapshot
  let finishPoll!: () => void
  h.read.mockImplementationOnce(() => new Promise(resolve => {
    finishPoll = () => resolve({ enabled: true, available: true, context: { ...snapshot, sequence: 3, capturedAt: 2000 } })
  }))
  h.read.mockResolvedValueOnce({ enabled: true, available: true, context: { ...snapshot, sequence: 4, capturedAt: 3000 } })
  h.advance(2000)
  const poll = h.controller.tick()
  h.advance(3000)
  finishChat()
  await Promise.resolve()
  finishPoll()
  await poll
  await h.settled()
  expect(h.deliver).toHaveBeenCalledOnce()
  expect(h.read).toHaveBeenCalledTimes(3)
})

it('keeps a stable media competition across unrelated foreground identity changes', async () => {
  const h = harness()
  h.selectAttention.mockResolvedValue({ status: 'ok', choice: 'NONE' })
  const media = [track()]
  const focus = display('')
  await h.tick(1000, { media, focus })
  await h.tick(2000)
  await h.settled()
  expect(h.selectAttention).toHaveBeenCalledOnce()
  await h.tick(3000, { targetHwnd: '456' })
  await h.settled()
  expect(h.selectAttention).toHaveBeenCalledOnce()
})

it('counts a Stage failure separately without starting cooldown or stranding the next target', async () => {
  const h = harness()
  h.decide.mockImplementation(async stimulus => h.delivered(stimulus))
  h.deliver.mockImplementationOnce(() => { throw new Error('fixture delivery error') })
  await h.tick(1000)
  await h.settled()
  expect(h.state.cooldownStartedAt).toBeNull()
  expect(h.logs.some(r => r.type === 'delivery-rejected' && r.reason === 'stage-delivery-failed')).toBe(true)
  await h.tick(6000, { targetHwnd: '456' })
  await h.settled()
  expect(h.deliver).toHaveBeenCalledTimes(2)
  expect(h.state.cooldownStartedAt).toBe(6000)
})

it.each([[30_000, 2], [10_000, 2], [10_000, 6]])('uses an independent rolling budget at %s ms delivery cooldown (%s attempts)', async (interval, count) => {
  const h = harness(interval, count)
  for (let i = 0; i < 30; i++) await h.tick(1000 + i * 2000, { targetHwnd: String(i + 1) })
  expect(h.decide).toHaveBeenCalledTimes(count)
  expect(h.selectAttention).toHaveBeenCalledTimes(count)
  expect(h.onSnapshot).toHaveBeenCalledTimes(30)
  expect(h.deliver).not.toHaveBeenCalled()
  expect(h.state.cooldownStartedAt).toBeNull()
})

it('caches a defer through many polls, idle growth within one band and a window round trip', async () => {
  const h = harness()
  await h.tick(1000)
  for (let at = 3000; at <= 29_000; at += 2000) await h.tick(at, { idleSeconds: at / 1000 })
  expect(h.decide).toHaveBeenCalledOnce()
  await h.tick(31_000, { focus: { app: 'Reader', title: 'B', text: 'Another target' } })
  await h.tick(43_000, { focus: display() })
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.deliver).not.toHaveBeenCalled()
})

it('does not reconsider an unchanged candidate when activity context appears or expires', async () => {
  const h = harness()
  await h.tick(1000)
  h.selectSituation.mockReturnValue({ content: 'P2 revision one', isCurrent: () => true })
  await h.tick(3000)
  expect(h.decide).toHaveBeenCalledOnce()
  await h.tick(11_000)
  expect(h.decide).toHaveBeenCalledOnce()
  h.selectSituation.mockReturnValue({ content: 'expired revision', isCurrent: () => false })
  await h.tick(21_000)
  expect(h.decide).toHaveBeenCalledOnce()
  expect(h.selectAttention).toHaveBeenCalledOnce()
})

it('lets a distinct stable revision run and shares only separately consented same-target delivered speech', async () => {
  const h = harness()
  h.history(true)
  h.decide.mockImplementationOnce(async stimulus => h.delivered(stimulus))
  await h.tick(1000)
  await h.settled()
  await h.tick(11_000, { focus: display('A different excerpt.') })
  expect(h.decide).toHaveBeenCalledOnce()
  await h.tick(13_000)
  const [changed, context] = h.decide.mock.calls[1]!
  expect(changed.candidate.objectId).toBe(h.decide.mock.calls[0]![0].candidate.objectId)
  expect(changed.candidate.id).not.toBe(h.decide.mock.calls[0]![0].candidate.id)
  expect(context.recentReply).toEqual({ summary: 'One relevant line.', deliveredAt: 1000 })
  h.history(false)
  await h.tick(61_000, { focus: display('A newer excerpt after authorization changed.') })
  await h.tick(62_000)
  expect(h.decide.mock.calls[2]![1].recentReply).toBeUndefined()
})

it('caches NONE for unchanged evidence and rejects a choice outside the frozen pool', async () => {
  const h = harness()
  h.selectAttention.mockResolvedValueOnce({ status: 'ok', choice: 'NONE', worthwhile: 1 })
  await h.tick(1000)
  await h.tick(3000)
  expect(h.selectAttention).toHaveBeenCalledOnce()
  expect(h.decide).not.toHaveBeenCalled()
  expect(h.state.observations).toHaveLength(1)
  h.selectAttention.mockResolvedValueOnce({ status: 'ok', choice: 'foreign-id' })
  await h.tick(5000, { focus: display('Replacement time is 14:30.') })
  await h.tick(6000)
  expect(h.selectAttention).toHaveBeenCalledTimes(2)
  expect(h.decide).not.toHaveBeenCalled()
})

it('keeps observation bounded and expires inactive records while quiet without either remote grant', async () => {
  const h = harness()
  h.controller.setEvidencePermissions({ attention: false, background: false, visual: false }, false)
  h.controller.setPreference('quiet', 'local-only')
  for (let n = 1; n <= 35; n++) await h.tick(n * 1000, { targetHwnd: String(n) })
  expect(h.onSnapshot).toHaveBeenCalledTimes(35)
  expect(h.state.observations.length).toBeGreaterThan(0)
  expect(h.state.observations.length).toBeLessThanOrEqual(32)
  expect(h.selectAttention).not.toHaveBeenCalled()
  expect(h.decide).not.toHaveBeenCalled()
  h.available(false)
  await h.tick(636_000)
  expect(h.state.observations).toEqual([])
})

it('preempts an uncommitted Jev result when a second source becomes stable', async () => {
  const h = harness()
  let finish!: (result: {status: string; choice: string}) => void
  h.selectAttention.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.tick(1000, { media: [track()] })
  await h.tick(2000)
  expect(h.selectAttention.mock.calls[0]![1].aborted).toBe(true)
  expect(h.selectAttention).toHaveBeenCalledOnce()
  expect(h.decide).not.toHaveBeenCalled()
  finish({ status: 'ok', choice: 'c1' })
  await h.settled()
  expect(h.selectAttention).toHaveBeenCalledTimes(2)
  expect(h.selectAttention.mock.calls[1]![0].candidates.map(item => item.source).sort()).toEqual(['foreground','media'])
  expect(h.decide).toHaveBeenCalledOnce()
})

it('lets another stable source through after a media defer without using unrelated foreground in media data', async () => {
  const h = harness()
  await h.tick(1000, { focus: { app: 'Player', title: 'A', text: 'Lyric' }, media: [track()] })
  await h.tick(3000)
  expect(h.decide.mock.calls[0]![0].candidate.source).toBe('media')
  await h.tick(13_000, { focus: display(), media: [track(), track()] })
  expect(h.decide.mock.calls[1]![0].candidate.source).toBe('foreground')
  await h.tick(23_000, { media: [track('B'), track()] })
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.deliver).not.toHaveBeenCalled()
})

it('fails closed before dispatch while busy, not ready, quiet or the native capture is unavailable', async () => {
  const h = harness()
  h.busy(true); await h.tick(1000)
  h.busy(false); h.ready(false); await h.tick(3000)
  h.ready(true); h.available(false); await h.tick(5000)
  h.available(true); h.controller.setPreference('quiet', 'user'); await h.tick(7000)
  expect(h.decide).not.toHaveBeenCalled()
  h.controller.setPreference('invited', 'user'); await h.tick(9000)
  expect(h.decide.mock.calls[0]![1].environment.preference).toBe('invited')
})

it.each(['human', 'quiet', 'disabled', 'provider', 'new target', 'deadline', 'busy', 'expired'] as const)(
  'discards an in-flight reply after %s without a second policy request', async reason => {
    const h = harness()
    vi.useFakeTimers()
    let finish!: (turn: TurnRecord) => void
    h.decide.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = h.tick(1000)
    await pending
    const [stimulus, opportunity] = h.decide.mock.calls[0]!
    if (reason === 'human') h.controller.noteHumanInteraction()
    if (reason === 'quiet') h.controller.setPreference('quiet', 'user')
    if (reason === 'disabled') h.controller.setEnabled(false)
    if (reason === 'provider') h.controller.invalidate('provider-changed')
    if (reason === 'new target') await h.tick(3000, { targetHwnd: '88' })
    if (reason === 'deadline') await vi.advanceTimersByTimeAsync(15_000)
    if (reason === 'busy') h.busy(true)
    if (reason === 'expired') h.advance(33_000)
    finish(h.delivered(stimulus))
    await h.settled()
    expect(h.deliver).not.toHaveBeenCalled()
    expect(h.decide).toHaveBeenCalledOnce()
    expect(opportunity.signal.aborted).toBe(reason !== 'busy')
  },
)

it('rechecks foreground and media even when the desktop changed without another poll', async () => {
  for (const source of ['foreground', 'media']) {
    const h = harness()
    if (source === 'media') await h.tick(1000, { focus: { app: 'Player', title: 'A', text: 'Lyrics' }, media: [track()] })
    h.decide.mockImplementationOnce(async stimulus => {
      const fresh = source === 'foreground'
        ? { capturedAt: 3000, targetHwnd: '123', focus: display('New text'), media: [] }
        : { capturedAt: 3000, targetHwnd: '123', focus: display(), media: [track('B')] }
      h.read.mockResolvedValueOnce({ enabled: true, available: true,
        context: { ...fresh, sequence: 4, headphones: '', mic: [], idleSeconds: 0 } })
      return h.delivered(stimulus)
    })
    await h.tick(3000)
    await h.settled()
    expect(h.deliver).not.toHaveBeenCalled()
    expect(h.onSnapshot).toHaveBeenCalledTimes(source === 'foreground' ? 1 : 2)
    expect(h.logs.at(-1)).toMatchObject({ type: 'gate', reason: 'target-stale' })
  }
})

it('samples independently while a timed-out provider holds the only physical decision slot', async () => {
  const h = harness()
  vi.useFakeTimers()
  let finish!: (turn: TurnRecord) => void
  h.decide.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.tick(1000)
  expect(h.state).toMatchObject({ sampling: false, deciding: true, cooldownStartedAt: null })
  await h.tick(2000)
  await vi.advanceTimersByTimeAsync(15_000)
  await h.tick(17_000, { targetHwnd: '456' })
  await h.tick(18_000)
  expect(h.onSnapshot).toHaveBeenCalledTimes(4)
  expect(h.decide).toHaveBeenCalledOnce()
  expect(h.decide.mock.calls[0]![1].signal.reason).toBe('deadline')
  finish(h.delivered(h.decide.mock.calls[0]![0]))
  await h.settled()
  await h.tick(19_000)
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.deliver).not.toHaveBeenCalled()
})

it('applies the capture deadline without opening a second capture slot, then rejects old sequences', async () => {
  const h = harness()
  vi.useFakeTimers()
  await h.tick(1000)
  const first = h.onSnapshot.mock.calls[0]![0] as DesktopActivitySnapshot
  let finish!: (sample: DesktopObserverStatus) => void
  h.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const capture = h.tick(2000)
  await vi.advanceTimersByTimeAsync(6000)
  await h.tick(8000)
  expect(h.read).toHaveBeenCalledTimes(2)
  expect(h.onSnapshot.mock.lastCall).toEqual([undefined])
  finish({ enabled: true, available: true, context: { ...first, sequence: 3, capturedAt: 3000 } })
  await capture
  h.read.mockResolvedValueOnce({ enabled: true, available: true, context: first })
  await h.tick(9000)
  expect(h.onSnapshot).toHaveBeenCalledTimes(2)
  expect(h.logs.at(-1)?.reason).toBe('observation-out-of-order')
  await h.tick(10_000)
  expect(h.onSnapshot).toHaveBeenCalledTimes(3)
})

it('consumes decision budget on a defer but reserves delivery cooldown for real speech', async () => {
  const h = harness(30_000)
  await h.tick(1000)
  expect(h.state.cooldownStartedAt).toBeNull()
  h.decide.mockImplementationOnce(async stimulus => h.delivered(stimulus))
  await h.tick(4000, { targetHwnd: '456' })
  expect(h.decide).toHaveBeenCalledOnce()
  await h.tick(5000)
  await h.settled()
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.deliver).toHaveBeenCalledOnce()
  expect(h.state.cooldownStartedAt).toBe(5000)
  await h.tick(7000, { targetHwnd: '789' })
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(h.onSnapshot).toHaveBeenCalledTimes(4)
})

it('may observe a fresh read across Quiet without accepting the cancelled delivery', async () => {
  const h = harness()
  let finish!: (sample: DesktopObserverStatus) => void
  const started = new Promise<void>(resolve => h.decide.mockImplementationOnce(async stimulus => {
    h.read.mockImplementationOnce(() => new Promise(done => { finish = done; resolve() }))
    return h.delivered(stimulus)
  }))
  await h.tick(1000)
  await started
  h.controller.setPreference('quiet', 'user')
  h.controller.setPreference('normal', 'user')
  const resumed = h.tick(2000)
  finish({ enabled: true, available: true, context: { ...h.onSnapshot.mock.calls[0]![0], capturedAt: 2000, sequence: 3 } })
  await resumed
  expect(h.onSnapshot).toHaveBeenCalledTimes(2)
  expect(h.deliver).not.toHaveBeenCalled()
  await h.tick(3000)
  expect(h.onSnapshot).toHaveBeenCalledTimes(3)
})
