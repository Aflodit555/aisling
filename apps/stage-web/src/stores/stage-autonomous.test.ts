import { createHash } from 'node:crypto'
import process from 'node:process'
import { ACTIVITY_OUTPUT_TOKENS, createAutonomousContext, createOpenAICompatibleProvider, type ChatCompletionRequest, type DesktopActivitySnapshot, type ConversationMessage, type VisionRequest } from '@aisling/core'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalStorageConversationStore } from '../conversation/conversation-store'
import type { DesktopDiagnosticRecord, DesktopObserverStatus } from '../runtime/autonomous'
import type { AttentionInput, AttentionResult } from '../runtime/desktop-attention'
import { SITUATION_LIMITS } from '../runtime/situation-working-state'
import { useEmotionStore } from './emotion'
import { useSettingsStore } from './settings'
import { useSpeechStore } from './speech'
import { useStageStore } from './stage'

type Wire = { messages: Array<{ role: string; content: string }>; max_completion_tokens?: number; tools?: unknown; stream?: boolean }
const shown = { app: 'Document viewer', title: 'Public example', text: 'SAMPLE-431. The status panel shows a sample draft.' }
const defer = '{"decision":"defer"}'
const speech = 'That draft has found its second wind.'

const piniaInstances: Array<ReturnType<typeof createPinia>> = []
afterEach(() => {
  for (const pinia of piniaInstances.splice(0)) disposePinia(pinia)
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})

async function setup({ activity = false, history = false, diagnostics = true, noBridge = false }: {
  activity?: boolean; history?: boolean; diagnostics?: boolean; noBridge?: boolean
} = {}) {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  const pinia = createPinia(); piniaInstances.push(pinia); setActivePinia(pinia)
  let enabled = false, available = true, sequence = 0
  let observerStatus: ((status: DesktopObserverStatus) => void) | undefined
  let target: Pick<DesktopActivitySnapshot, 'targetHwnd' | 'focus' | 'media'> = { targetHwnd: '123', focus: shown, media: [] }
  const requests: Wire[] = [], records: DesktopDiagnosticRecord[] = [], storage = new Map<string, string>()
  const activate = vi.fn(async (next: boolean): Promise<DesktopObserverStatus> => ({ enabled: enabled = next, available: false }))
  const read = vi.fn(async (): Promise<DesktopObserverStatus> => ({ enabled, available,
    ...(available && { context: { ...target, capturedAt: Date.now(), sequence: ++sequence, mic: [], idleSeconds: 0, headphones: '',
      textFingerprint: createHash('sha256').update(target.focus.text).digest('hex'), sourceStamp: `fixture/${target.targetHwnd}`, geometry: '96:800:600' } }) }))
  const sink = vi.fn((record: DesktopDiagnosticRecord) => records.push(record))
  const decide = vi.fn<(_request: Wire, _signal?: AbortSignal | null) => Promise<string>>().mockResolvedValue(defer)
  const ordinary = vi.fn<(_request: Wire, _signal?: AbortSignal | null) => Promise<string>>().mockResolvedValue('The ordinary reply.')
  const cancel = vi.fn(async (_id: string) => {})
  const select = vi.fn<(id: string, input: AttentionInput) => Promise<AttentionResult>>()
    .mockImplementation(async (_id, input) => ({ status: 'ok', choice: input.candidates[0]?.id ?? 'NONE', inclination: 1 }))
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    ...(noBridge ? {} : { aislingDesktop: { setDesktopAwareness: activate, readDesktopContext: read,
      onDesktopAwarenessStatus: (listener: (status: DesktopObserverStatus) => void) => {
        observerStatus = listener
        return () => { observerStatus = undefined }
      },
      setDesktopEvidence: async (wanted: boolean) => ({ attention: wanted, background: false, visual: false }),
      selectDesktopAttention: select, cancelDesktopAttention: cancel,
      desktopDiagnostics: { enabled: diagnostics }, recordDesktopDiagnostic: sink } }) })
  const settings = useSettingsStore()
  await settings.load()
  await settings.saveConsciousness({ ...settings.config.consciousness, model: 'synthetic', baseUrl: 'https://mock.invalid/v1', apiKey: 'mock' })
  await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
  await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, cooldownSeconds: 10 })
  const provider = createOpenAICompatibleProvider({ model: 'synthetic', baseUrl: 'https://mock.invalid/v1', apiKey: 'mock',
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as Wire
      requests.push(request)
      const text = await (request.max_completion_tokens === ACTIVITY_OUTPUT_TOKENS || request.max_completion_tokens === 240
        ? decide : ordinary)(request, init?.signal)
      const payload = JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 200, completion_tokens: 12 } })
      if (request.stream) return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } })
      return new Response(payload, { headers: { 'Content-Type': 'application/json' } })
    } })
  settings.activeChatProvider = provider
  settings.activeWebSearchTool = { name: 'synthetic_search', description: 'Search', parameters: {}, run: vi.fn() }
  const stage = useStageStore()
  const speak = vi.spyOn(useSpeechStore(), 'speak').mockResolvedValue(undefined)
  const emotion = vi.spyOn(useEmotionStore(), 'judge').mockResolvedValue(undefined)
  if (!noBridge) await stage.setDesktopAwarenessEnabled(true)
  Object.assign(settings.config.desktopAwareness, { situationEnabled: activity, policyReplyHistoryEnabled: history })
  return { stage, settings, provider, records, requests, decide, ordinary, speak, emotion, read, activate, sink, select, cancel,
    target: (change: Partial<typeof target>) => { target = { ...target, ...change } },
    available: (value: boolean) => { available = value },
    observerStatus: (status: DesktopObserverStatus) => observerStatus?.(status),
    sample: () => stage.tickAutonomous(),
    settled: () => vi.waitFor(() => expect(stage.autonomous.deciding).toBe(false), { interval: 1 }),
    tick: async () => { await stage.tickAutonomous(); await vi.waitFor(() => expect(stage.autonomous.deciding).toBe(false), { interval: 1 }) },
    send: async (text: string) => { stage.send(text); await vi.waitFor(() => expect(stage.sending).toBe(false), { interval: 10 }) },
  }
}

const deliver = (text = speech) => JSON.stringify({ decision: 'deliver', text })
const policyData = (req: Wire) => JSON.parse(req.messages[1]!.content)
const updated = (decision: string, quote = shown.text, text?: string) => JSON.stringify({ decision, text,
  activityUpdate: { claims: [{ evidenceId: 'uia-current', quote }], retracted: [], unknowns: [] } })
const changed = { ...shown, text: 'SAMPLE-431. The worksheet now displays an additional result.' }

it('keeps a newly committed UIA fact in short-term context during quiet', async () => {
  const h = await setup({ activity: true })
  h.settings.config.desktopAwareness.quietCognitionEnabled = true
  await h.send('/quiet')
  h.decide.mockResolvedValueOnce(updated('deliver', shown.text, 'This must stay silent.'))
  vi.setSystemTime(104_000)
  await h.tick()
  expect(h.stage.situationStatus.commits).toBe(1)
  expect(h.speak).not.toHaveBeenCalled()
  expect(h.stage.messages.some(message => message.content === 'This must stay silent.')).toBe(false)
})

it.each(['cooldown', 'quiet'] as const)('updates new evidence during %s while forcibly suppressing a model deliver', async mode => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('deliver', shown.text, speech))
  await h.tick()
  expect(h.speak).toHaveBeenCalledOnce()
  if (mode === 'quiet') {
    await h.send('/quiet')
    h.target({ focus: changed })
    vi.setSystemTime(104_000); await h.tick()
    expect(h.select).toHaveBeenCalledOnce()
  h.settings.config.desktopAwareness.quietCognitionEnabled = true
  }
  h.target({ focus: changed })
  h.decide.mockResolvedValueOnce(updated('deliver', changed.text, 'Forbidden unsolicited speech.'))
  vi.setSystemTime(104_000); await h.tick()
  vi.setSystemTime(105_000); await h.tick()
  expect(h.select).toHaveBeenCalledTimes(2)
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(policyData(h.decide.mock.calls[1]![0]).expressionAllowed).toBe(false)
  expect(h.stage.situationStatus.commits).toBe(2)
  expect(h.speak).toHaveBeenCalledOnce()
  expect(h.stage.messages.some(message => message.content === 'Forbidden unsolicited speech.')).toBe(false)
  for (const at of [106_000, 108_000, 110_000]) { vi.setSystemTime(at); await h.tick() }
  expect(h.decide).toHaveBeenCalledTimes(2)
})

it('uses successive unspoken observations in a normal streamed continuation without waiting for Attention', async () => {
  const h = await setup({ activity: true })
  await h.send('/quiet')
  await h.tick()
  await h.send('I am working on SAMPLE-431')
  h.target({ focus: changed })
  vi.setSystemTime(104_000); await h.tick()
  await h.send('finally got it')
  const request = h.ordinary.mock.calls.at(-1)![0]
  const wire = JSON.stringify(request)
  expect(wire).toContain(changed.text)
  expect(wire).toContain(shown.text)
  expect(wire).toContain('recentObservations')
  expect(h.select).not.toHaveBeenCalled()
  expect(h.decide).not.toHaveBeenCalled()
  expect(request.stream).toBe(true)
  await h.send('What would you cook for dinner?')
  const unrelated = h.ordinary.mock.calls.at(-1)![0]
  expect(unrelated.messages.some(message => message.content.startsWith('[Short-term understanding]'))).toBe(false)
})

it('bounds a five-minute virtual quiet replay and reports its process resource measurements', async () => {
  const metrics = []
  for (const allowed of [false, true]) {
    const h = await setup({ activity: true })
    h.settings.config.desktopAwareness.quietCognitionEnabled = allowed
    await h.send('/quiet')
    h.decide.mockImplementation(async request => updated('deliver', policyData(request).opportunity.target.text, 'Must remain silent'))
    const cpu = process.cpuUsage(), start = vi.getRealSystemTime()
    let registryPeak = 0, rssPeak = process.memoryUsage().rss
    for (let second = 3; second <= 303; second++) {
      h.target({ focus: { ...shown, text: `SAMPLE-431. Synthetic result version ${Math.floor(second / 35)}.` } })
      vi.setSystemTime(100_000 + second * 1000)
      await h.tick()
      registryPeak = Math.max(registryPeak, h.stage.autonomous.observations.length)
      rssPeak = Math.max(rssPeak, process.memoryUsage().rss)
    }
    const texts = h.decide.mock.calls.map(([request]) => policyData(request).opportunity.target.text)
    expect(new Set(texts).size).toBe(texts.length)
    expect(h.select.mock.calls.length).toBeLessThanOrEqual(10)
    expect(h.decide.mock.calls.length).toBeLessThanOrEqual(10)
    expect(h.stage.situationStatus.commits).toBe(h.decide.mock.calls.length)
    expect(registryPeak).toBeLessThanOrEqual(32)
    expect(h.speak).not.toHaveBeenCalled()
    if (!allowed) expect(h.select).not.toHaveBeenCalled()
    metrics.push({ quietRemote: allowed, simulatedSeconds: 301, elapsedMs: vi.getRealSystemTime() - start,
      cpuMicroseconds: process.cpuUsage(cpu), rssPeakBytes: rssPeak, registryPeak,
      imageCachePeak: 0, jev: h.select.mock.calls.length, chat: h.decide.mock.calls.length,
      commits: h.stage.situationStatus.commits, duplicateRequests: texts.length - new Set(texts).size })
  }
  console.log('P4B_VIRTUAL_REPLAY ' + JSON.stringify(metrics))
})

it('keeps a committed recognition and sampling through quiet and a busy ordinary chat, then clears local evidence on shutoff', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('defer'))
  await h.tick()
  const initial = h.stage.autonomous.observations[0]!.candidateId
  await h.send('/quiet')
  let finish!: (text: string) => void
  h.ordinary.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  h.stage.send('A separate question about music.')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { interval: 1 })
  h.target({ focus: changed })
  const startingReads = h.read.mock.calls.length
  for (const at of [101_000, 102_000, 133_000]) { vi.setSystemTime(at); await h.sample() }
  expect(h.read).toHaveBeenCalledTimes(startingReads + 3)
  expect(h.stage.situationStatus).toMatchObject({ enabled: true, revision: 1, commits: 1 })
  expect(h.stage.autonomous.observations[0]!.candidateId).toBe(initial)
  expect(h.select).toHaveBeenCalledOnce()
  expect(h.decide).toHaveBeenCalledOnce()
  finish('The ordinary reply.')
  await vi.waitFor(() => expect(h.stage.sending).toBe(false), { interval: 1 })
  await h.stage.setDesktopAwarenessEnabled(false)
  expect(h.stage.autonomous.observations).toEqual([])
  expect(h.stage.situationStatus).toMatchObject({ enabled: false, revision: 0 })
  await h.sample()
  expect(h.read).toHaveBeenCalledTimes(startingReads + 3)
  expect(h.stage.messages.some(message => message.content === 'The ordinary reply.')).toBe(true)
})

it('revokes Chat during either request type, while retaining local recognition and Jev eligibility', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('defer'))
  await h.tick()
  h.settings.config.desktopAwareness.desktopChatEnabled = false
  h.target({ targetHwnd: '84', focus: changed })
  vi.setSystemTime(105_000)
  await h.tick()
  expect(h.select).toHaveBeenCalledOnce()
  expect(h.decide).toHaveBeenCalledOnce()
  await h.send('What is on the current screen?')
  expect(JSON.stringify(h.ordinary.mock.calls.at(-1)?.[0])).not.toContain(changed.text)

  h.settings.config.desktopAwareness.desktopChatEnabled = true
  let finish!: (text: string) => void
  h.ordinary.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  h.stage.send('What is on the current screen?')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { interval: 1 })
  const [wire, signal] = h.ordinary.mock.calls.at(-1)!
  expect(JSON.stringify(wire)).toContain(changed.text)
  h.settings.config.desktopAwareness.desktopChatEnabled = false
  expect(signal?.aborted).toBe(true)
  finish('Late desktop answer')
  await vi.waitFor(() => expect(h.stage.sending).toBe(false), { interval: 1 })
  expect(h.stage.messages.some(message => message.content === 'Late desktop answer')).toBe(false)
  expect(h.stage.situationStatus.enabled).toBe(true)
  expect(h.stage.autonomous.observations.length).toBeGreaterThan(0)
})

it('revokes and ignores an uncooperative Attention result without affecting ordinary Chat or local evidence', async () => {
  const h = await setup({ activity: true })
  let finish!: (result: AttentionResult) => void
  h.select.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.sample()
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { interval: 1 })
  h.settings.config.desktopAwareness.attentionEnabled = false
  await Promise.resolve()
  expect(h.cancel).toHaveBeenCalledExactlyOnceWith(h.select.mock.calls[0]![0])
  finish({ status: 'ok', choice: 'c1' })
  await h.settled()
  expect(h.decide).not.toHaveBeenCalled()
  expect(h.stage.autonomous.observations).toHaveLength(1)
  await h.send('What is on the current screen?')
  expect(JSON.stringify(h.ordinary.mock.calls.at(-1)?.[0])).toContain(shown.text)
})

it('refuses old route consent and never delivers an old autonomous result after a receiver switch', async () => {
  const h = await setup({ activity: true })
  let finish!: (text: string) => void
  h.decide.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.sample()
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { interval: 1 })
  const original = h.settings.config.consciousness
  await h.settings.saveConsciousness({ ...original, baseUrl: 'https://second.invalid/v1' })
  expect(h.settings.desktopChatAuthorized).toBe(false)
  expect(h.decide.mock.calls[0]![1]?.aborted).toBe(true)
  finish(updated('deliver', shown.text, speech))
  await h.settled()
  expect(h.stage.situationStatus.commits).toBe(0)
  expect(h.speak).not.toHaveBeenCalled()
  h.settings.activeChatProvider = h.provider
  await h.send('What is on the current screen?')
  expect(JSON.stringify(h.ordinary.mock.calls.at(-1)?.[0])).not.toContain(shown.text)
  await h.settings.saveConsciousness(original)
  expect(h.settings.desktopChatAuthorized).toBe(false)
  await h.settings.acceptDesktopAwarenessConsent(h.settings.chatRecipient)
  expect(h.settings.desktopChatAuthorized).toBe(true)
})

it.each([true, false])('sends a user image by the declared route without attention (%s is direct)', async direct => {
  const h = await setup()
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqv0AAAAASUVORK5CYII='), c => c.charCodeAt(0))
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1, close })))
  const complete = vi.fn(async (_request: ChatCompletionRequest) => ({ text: 'The reply about the fixture.' }))
  const analyze = vi.fn(async (_request: VisionRequest) => ({ text: 'There is one blue panel.' }))
  h.settings.activeChatProvider = { id: 'fixture', supportsImages: direct, complete }
  h.settings.activeVisionProvider = { id: 'fixture-vision', analyze }
  await h.stage.sendImage({ data: png.buffer, mimeType: 'image/png' }, 'Which panel is visible?')
  await vi.waitFor(() => expect(h.stage.sending).toBe(false), { interval: 1 })
  expect(h.select).not.toHaveBeenCalled()
  expect(complete).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  const user = complete.mock.calls[0]![0].messages.find(message => message.role === 'user')!
  if (direct) {
    expect(analyze).not.toHaveBeenCalled()
    expect(user.content).toBe('Which panel is visible?')
    expect(user.images?.[0]?.data).toBe(png.buffer)
  } else {
    expect(analyze).toHaveBeenCalledOnce()
    expect(analyze.mock.calls[0]![0].prompt).toContain('Which panel is visible?')
    expect(user.images).toBeUndefined()
    expect(user.content).toContain('one blue panel')
  }
  expect(h.stage.runtime.history[0]).toMatchObject({ role: 'user', content: '[image] Which panel is visible?' })
  expect(h.stage.runtime.history.some(message => message.images?.length)).toBe(false)
})

it('commits on defer and uses that state in the next real candidate, then delivers and updates independently', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('defer'))
  await h.tick()
  expect(h.decide).toHaveBeenCalledOnce()
  expect(h.stage.situationStatus.commits).toBe(1)
  expect(h.speak).not.toHaveBeenCalled()
  expect(h.stage.runtime.history).toEqual([])
  await vi.advanceTimersByTimeAsync(10_000)
  await h.tick()
  expect(h.decide).toHaveBeenCalledOnce()
  expect(h.select).toHaveBeenCalledOnce()
  h.target({ focus: changed })
  h.decide.mockResolvedValueOnce(updated('deliver', changed.text, speech))
  await vi.advanceTimersByTimeAsync(1000); await h.tick()
  await vi.advanceTimersByTimeAsync(1000); await h.tick()
  expect(h.decide).toHaveBeenCalledTimes(2)
  const request = h.decide.mock.calls[1]![0]
  expect(request).not.toHaveProperty('tools')
  expect(request.stream).toBe(false)
  const data = policyData(request)
  expect(data).toMatchObject({ opportunity: { source: 'foreground', target: changed } })
  expect(h.select.mock.calls[1]![1].candidates[0]!.activityContext).toBe(data.activityContext)
  expect(JSON.parse(data.activityContext)).toMatchObject({ mode: 'as-of', revision: 1, asOf: 100_000,
    evidence: [{ id: 'o1', kind: 'observation', source: { app: shown.app } }] })
  expect(h.stage.situationStatus).toMatchObject({ commits: 2, contextRequests: 1 })
  const saved = createLocalStorageConversationStore().get(h.stage.activeSessionId)!.messages
  expect(saved).toMatchObject([{ role: 'assistant', content: speech, activityDerived: true,
    autonomousContext: { source: 'foreground', title: shown.title, observedAt: Date.parse(data.opportunity.observedAt) } }])
  expect(h.stage.runtime.history).toEqual(saved)
  expect(h.speak).toHaveBeenCalledExactlyOnceWith(speech, expect.any(String))
  expect(h.emotion).toHaveBeenCalledOnce()
  expect(h.records.filter(r => r.type === 'policy-fetch')).toHaveLength(2)
  const delivery = h.records.find(r => r.type === 'delivery')!
  const accepted = h.records.find(r => r.type === 'delivery-accepted')!
  for (const type of ['candidate-created', 'attention-result', 'attention-dispatch', 'chat-fetch', 'chat-result', 'activity-update'])
    expect(h.records.some(r => r.type === type && r.requestId === accepted.requestId)).toBe(true)
  expect(h.records.find(r => r.type === 'policy-result' && r.outcome === 'deliver')).toMatchObject({
    stimulusId: delivery.stimulusId, candidateId: delivery.candidateId, inputTokens: 200, outputTokens: 12, injected: true })
  expect(delivery).not.toHaveProperty('replyText')
  await h.send('Why did you say that?')
  expect(JSON.stringify(h.requests.at(-1)!.messages)).toContain('[Past autonomous utterance basis]')
  expect(JSON.stringify(h.requests.at(-1)!.messages)).not.toContain('activityContext')
})

it.each(['defer', 'plain words', 'blank text', 'provider failure'])('keeps %s out of UI, history, TTS and emotion', async kind => {
  const h = await setup()
  if (kind === 'plain words') h.decide.mockResolvedValueOnce('I watched you edit this.')
  if (kind === 'blank text') h.decide.mockResolvedValueOnce(deliver(' '))
  if (kind === 'provider failure') h.decide.mockRejectedValueOnce(new Error('offline'))
  h.target({ focus: { ...shown, text: 'Explorer entry: sample.ts' } })
  await h.tick()
  await vi.advanceTimersByTimeAsync(10_000)
  await h.tick()
  expect(h.decide).toHaveBeenCalledOnce()
  expect(policyData(h.decide.mock.calls[0]![0])).not.toHaveProperty('activityContext')
  expect(h.stage.messages).toEqual([])
  expect(h.stage.runtime.history).toEqual([])
  expect(h.speak).not.toHaveBeenCalled()
  expect(h.emotion).not.toHaveBeenCalled()
  expect(h.records.filter(r => r.type === 'delivery')).toHaveLength(0)
})

it('sends a bounded same-target quotation only with consent', async () => {
  const h = await setup({ history: true })
  h.decide.mockResolvedValueOnce(deliver())
  await h.tick()
  const deliveredAt = h.stage.autonomous.cooldownStartedAt
  await vi.advanceTimersByTimeAsync(10_000)
  h.target({ focus: { ...shown, text: 'A second visible excerpt.' } })
  await h.tick()
  await vi.advanceTimersByTimeAsync(2000)
  await h.tick()
  expect(policyData(h.decide.mock.calls[1]![0]).recentReply).toEqual({ deliveredAt, summary: speech })
  vi.setSystemTime(161_000)
  h.target({ targetHwnd: '456', focus: { ...shown, title: 'Other title', text: 'Another document.' } })
  await h.tick()
  await vi.advanceTimersByTimeAsync(2000)
  await h.tick()
  expect(policyData(h.decide.mock.calls[2]![0])).not.toHaveProperty('recentReply')
  expect(h.speak).toHaveBeenCalledOnce()
  expect(h.stage.situationStatus.commits).toBe(0)
})

it('keeps time and evidence for a media target separate from foreground', async () => {
  const h = await setup({ activity: true })
  h.target({ focus: { app: 'Player', title: 'Playing', text: 'Synthetic lyrics' },
    media: [{ app: 'Player', title: 'Synthetic recording', artist: 'Public artist' }] })
  await h.tick()
  await vi.advanceTimersByTimeAsync(2000)
  await h.tick()
  const request = h.decide.mock.calls[0]![0]
  expect(policyData(request)).toMatchObject({ opportunity: { source: 'media', target: { title: 'Synthetic recording' } } })
  expect(request.messages[0]!.content).toContain('Media metadata gives no choice or preference')
  expect(request.messages[1]!.content).not.toMatch(/Synthetic lyrics|activityContext/)
})

it('sends the actual earlier visible states in one request after a stable change', async () => {
  const h = await setup()
  await h.tick()
  vi.setSystemTime(103_000)
  h.target({ focus: { ...shown, text: 'A transient panel excerpt.' } })
  await h.tick()
  vi.setSystemTime(104_000)
  h.target({ focus: { ...shown, text: 'A new stable panel excerpt.' } })
  await h.tick()
  vi.setSystemTime(105_000)
  h.decide.mockResolvedValueOnce(deliver())
  await h.tick()
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(policyData(h.decide.mock.calls[1]![0]).opportunity).toMatchObject({
    target: { text: 'A new stable panel excerpt.' },
    earlierVisibleEvidence: [
      { source: 'uia', excerpt: shown.text, observedAt: new Date(100_000).toISOString() },
      { source: 'uia', excerpt: 'A transient panel excerpt.', observedAt: new Date(103_000).toISOString() },
    ],
  })
  const saved = createLocalStorageConversationStore().get(h.stage.activeSessionId)!.messages
  expect(saved).toMatchObject([{ role: 'assistant', content: speech, activityDerived: true }])
  expect(JSON.stringify(saved)).not.toContain('A transient panel excerpt.')
})

it.each(['user', 'quiet', 'switch', 'foreground', 'provider'] as const)('invalidates an uncooperative in-flight policy on %s', async reason => {
  const h = await setup()
  let finish!: (text: string) => void
  h.decide.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.sample()
  await vi.waitFor(() => expect(h.decide).toHaveBeenCalledOnce(), { interval: 1 })
  const signal = h.decide.mock.calls[0]![1]
  if (reason === 'user') await h.send('A question came first.')
  if (reason === 'quiet') await h.send('/quiet')
  if (reason === 'switch') h.stage.newConversation()
  if (reason === 'foreground') {
    h.target({ targetHwnd: '456' })
    await h.sample()
  }
  if (reason === 'provider') h.settings.activeChatProvider = { id: 'replacement', complete: vi.fn() }
  expect(signal?.aborted).toBe(true)
  finish(deliver('Late secret phrase.'))
  await h.settled()
  expect(JSON.stringify(h.stage.runtime.history)).not.toContain('Late secret phrase.')
  expect(h.records.filter(r => r.type === 'delivery')).toHaveLength(0)
  expect(h.speak.mock.calls.flat()).not.toContain('Late secret phrase.')
  if (reason === 'user') expect(h.stage.runtime.history.at(-1)?.content).toBe('The ordinary reply.')
})

it('discards context-dependent speech and its update when activity understanding is disabled mid-request', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('defer'))
  await h.tick(); await vi.advanceTimersByTimeAsync(10_000)
  h.target({ focus: changed })
  let finish!: (text: string) => void
  h.decide.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await h.sample()
  await vi.advanceTimersByTimeAsync(1000); await h.sample()
  await vi.waitFor(() => expect(h.decide).toHaveBeenCalledTimes(2), { interval: 1 })
  expect(policyData(h.decide.mock.calls[1]![0])).toHaveProperty('activityContext')
  h.settings.config.desktopAwareness.situationEnabled = false
  finish(updated('deliver', changed.text, speech))
  await h.settled()
  expect(h.speak).not.toHaveBeenCalled()
  expect(h.stage.situationStatus.commits).toBe(1)
  expect(h.records.at(-1)).toMatchObject({ type: 'gate', reason: 'context-stale' })
})

it('honors Quiet during a user question and saves the ordinary answer once', async () => {
  const h = await setup()
  let finish!: (value: { text: string }) => void
  h.settings.activeChatProvider = { id: 'mock', complete: () => new Promise(resolve => { finish = resolve }) }
  h.stage.send('A normal question')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { interval: 1 })
  expect(h.stage.sending).toBe(true)
  h.stage.send('/quiet')
  expect(h.stage.autonomous.preference).toBe('quiet')
  finish({ text: 'The final answer.' })
  await vi.waitFor(() => expect(h.stage.sending).toBe(false), { interval: 1 })
  expect(h.stage.runtime.history.map(m => m.content)).toEqual([
    'A normal question', '/quiet', '我先不主动说话，你找我时我照常回答。', 'The final answer.',
  ])
  expect(h.speak).toHaveBeenCalledExactlyOnceWith('The final answer.')
})

it('falls back when activity expires after a capture gap', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('defer'))
  await h.tick(); await vi.advanceTimersByTimeAsync(2000)
  expect(h.stage.situationStatus.revision).toBe(1)
  h.available(false)
  await h.tick()
  await vi.advanceTimersByTimeAsync(SITUATION_LIMITS.parkedMs + 1)
  h.available(true)
  h.target({ focus: { ...shown, text: 'Another sample draft.' } })
  await h.tick()
  vi.setSystemTime(Date.now() + 1)
  await h.tick()
  expect(h.decide).toHaveBeenCalledTimes(2)
  expect(policyData(h.decide.mock.calls[1]![0])).not.toHaveProperty('activityContext')
  expect(h.stage.situationStatus.commits).toBe(1)
})

it('delivers valid speech when the model cites an unknown source', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('deliver', shown.text, speech).replace('uia-current', 'image-current'))
  await h.tick()
  expect(h.stage.situationStatus.commits).toBe(0)
  expect(h.speak).toHaveBeenCalledExactlyOnceWith(speech, expect.any(String))
})

it('commits valid activity when the delivered-text field is invalid', async () => {
  const h = await setup({ activity: true })
  h.decide.mockResolvedValueOnce(updated('deliver', shown.text, ' '))
  await h.tick()
  expect(h.stage.situationStatus.commits).toBe(1)
  expect(h.speak).not.toHaveBeenCalled()
  expect(h.stage.runtime.history).toEqual([])
})

it('keeps locally observed text usable in ordinary chat after NONE without extracting activity', async () => {
  const h = await setup({ activity: true })
  h.select.mockResolvedValue({ status: 'ok', choice: 'NONE' })
  await h.tick()
  expect(h.select).toHaveBeenCalledOnce()
  expect(h.decide).not.toHaveBeenCalled()
  expect(h.stage.situationStatus.commits).toBe(0)
  await h.send('What is on my current screen?')
  expect(h.select).toHaveBeenCalledOnce()
  expect(h.requests).toHaveLength(1)
  const activity = h.requests[0]!.messages.find(message => message.content.startsWith('[Short-term understanding]'))!
  expect(JSON.parse(activity.content.split('\n').at(-1)!)).toMatchObject({ mode: 'observation-only', claims: [], observation: { excerpt: shown.text } })
})

it('rolls back native activation when persisting the setting fails', async () => {
  const h = await setup()
  await h.stage.setDesktopAwarenessEnabled(false)
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('storage failure') })
  await expect(h.stage.setDesktopAwarenessEnabled(true)).rejects.toThrow('Could not save settings.')
  expect(h.stage.autonomous.enabled).toBe(false)
  expect(h.activate).toHaveBeenLastCalledWith(false)
})

it('does not show a save or active observer when Electron returns a false write acknowledgement', async () => {
  const h = await setup()
  await h.stage.setDesktopAwarenessEnabled(false)
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => false)
  await expect(h.settings.saveDesktopAwareness({ ...h.settings.config.desktopAwareness, jevApiKey: 'unsaved' })).rejects.toThrow('Could not save settings.')
  expect(h.settings.config.desktopAwareness.jevApiKey).toBe('')
  await expect(h.stage.setDesktopAwarenessEnabled(true)).rejects.toThrow('Could not save settings.')
  expect(h.settings.config.desktopAwareness.enabled).toBe(false)
  expect(h.stage.autonomous.enabled).toBe(false)
  expect(h.activate).toHaveBeenLastCalledWith(false)
})

it('keeps collection independent of the optional Emotion key and reports native refusal', async () => {
  const h = await setup()
  expect(h.settings.config.desktopAwareness.jevApiKey).toBe('')
  expect(h.stage.autonomous.enabled).toBe(true)
  await h.stage.setDesktopAwarenessEnabled(false)
  h.activate.mockResolvedValueOnce({ enabled: false, available: false, error: 'Could not start module.' })
  await h.stage.setDesktopAwarenessEnabled(true)
  expect(h.stage.autonomous.error).toBe('Could not start module.')
  await h.tick()
  expect(h.read).not.toHaveBeenCalled()
})

it('remains unavailable without the native desktop bridge', async () => {
  const h = await setup({ noBridge: true })
  await h.stage.setDesktopAwarenessEnabled(true)
  expect(h.stage.desktopAvailable).toBe(false)
  expect(h.stage.autonomous.enabled).toBe(false)
  expect(h.decide).not.toHaveBeenCalled()
})

it('keeps policy and delivery working if diagnostics cannot write', async () => {
  const h = await setup()
  h.sink.mockImplementation(() => { throw new Error('diagnostics failure') })
  h.decide.mockResolvedValueOnce(deliver())
  await h.tick()
  expect(h.speak).toHaveBeenCalledExactlyOnceWith(speech, expect.any(String))
})

it('shows native health independently of saved intent and ignores an old choice after Kernel loss', async () => {
  const h = await setup()
  expect(h.stage.autonomous.health).toBe('starting')
  let resolveChoice!: (result: AttentionResult) => void
  h.select.mockImplementationOnce(() => new Promise(resolve => { resolveChoice = resolve }))
  await h.sample()
  expect(h.stage.autonomous.health).toBe('ready')
  expect(h.select).toHaveBeenCalledOnce()
  h.observerStatus({ enabled: true, available: false, health: 'unavailable', reason: 'kernel-timeout', revision: 5 })
  h.observerStatus({ enabled: true, available: true, health: 'ready', revision: 4 })
  expect(h.stage.autonomous.health).toBe('unavailable')
  expect(h.settings.config.desktopAwareness.enabled).toBe(true)
  expect(h.cancel).toHaveBeenCalledOnce()
  resolveChoice({ status: 'ok', choice: 'c1' })
  await h.settled()
  expect(h.decide).not.toHaveBeenCalled()
  h.observerStatus({ enabled: true, available: false, health: 'starting' })
  await vi.advanceTimersByTimeAsync(1000)
  await h.tick()
  expect(h.stage.autonomous.health).toBe('ready')
  expect(h.decide).toHaveBeenCalledOnce()
})

it('restores more than 200 prior utterances and provenance across sessions and restarts', async () => {
  const h = await setup()
  const store = createLocalStorageConversationStore()
  const session = store.get(h.stage.activeSessionId)!
  const candidate = { id: 'a', objectId: 'song-a', source: 'media' as const, change: 'appeared' as const,
    snapshot: { capturedAt: 100, targetHwnd: '123', sequence: 1 }, target: { app: 'Player', title: 'Song A', artist: 'Public B' } }
  const history: ConversationMessage[] = Array.from({ length: 210 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: '' + i }))
  session.messages = [...history, { role: 'assistant', content: 'Song A comment', autonomousContext: createAutonomousContext(candidate, 200) }]
  store.save(session); h.stage.switchSession(session.id)
  expect(h.stage.runtime.history).toHaveLength(211)
  h.stage.newConversation()
  const newId = h.stage.activeSessionId
  h.stage.switchSession(session.id)
  const restartedPinia = createPinia(); piniaInstances.push(restartedPinia); setActivePinia(restartedPinia)
  const restartedSettings = useSettingsStore(); await restartedSettings.load()
  restartedSettings.activeChatProvider = h.provider
  const restarted = useStageStore()
  expect(restarted.activeSessionId).toBe(session.id)
  expect(restarted.runtime.history[210]!.autonomousContext?.observedAt).toBe(100)
  restarted.deleteSession(session.id)
  expect(store.get(session.id)).toBeUndefined()
  expect(restarted.activeSessionId).toBe(newId)
})
