import { createHash } from 'node:crypto'
import { createOpenAICompatibleProvider, type DesktopActivitySnapshot } from '@aisling/core'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalStorageConversationStore } from '../conversation/conversation-store'
import type { DesktopDiagnosticRecord, DesktopObserverStatus } from '../runtime/autonomous'
import { sourceRef } from '../runtime/formation-evidence'
import type { NoteV2RecallBridge } from '../runtime/note-v2-recall'
import { SITUATION_LIMITS } from '../runtime/situation-working-state'
import { useEmotionStore } from './emotion'
import { useSettingsStore } from './settings'
import { useSpeechStore } from './speech'
import { useStageStore } from './stage'

const question = '截至刚才的观察，我做了哪些事情？'
const oldTopic = '去年我们谈过 xAI 和训练数据。当时的 sample.ts 还是没解决。'
const oldNote = '旧会话里曾讨论 xAI 训练数据，并提到 sample.ts 当时未解决。'
const olderGuess = '我猜用户已经打开了训练数据文件夹并更新了记忆网。'
const unmarkedGuess = '可能运行过训练数据转换。'
const noEvidence = '我没有可核验的近期桌面观察，无法确认你做了哪些操作。'
const currentDisplay = '文件树显示 private-models 和 node_modules。'
const fileDisplay = 'VS Code Explorer displays sample.ts.'
const mockReply = '嗯，我听到了。'
type Wire = { messages: Array<{ role: string; content: string }>; max_completion_tokens?: number; tools?: unknown }

function frame(targetHwnd: string, app: string, text: string, song = 'Sample Track'): DesktopActivitySnapshot {
  return { targetHwnd, sequence: Date.now(), capturedAt: Date.now(), idleSeconds: 0,
    sourceStamp: `fixture/${targetHwnd}`, geometry: '96:800:600',
    focus: { app, title: `${app} sample`, text }, textFingerprint: createHash('sha256').update(text).digest('hex'),
    media: [{ app: 'Player', title: song, artist: 'Synthetic artist' }], mic: [], headphones: '' }
}

let pinia: ReturnType<typeof createPinia> | undefined
afterEach(() => { if (pinia) disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('judges normal conversation without transmitting desktop-derived history or autonomous replies', async () => {
  pinia = createPinia(); setActivePinia(pinia)
  const judgeEmotion = vi.fn(async () => null)
  vi.stubGlobal('window', { aislingDesktop: { judgeEmotion } })
  const emotion = useEmotionStore()
  const history = [
    { role: 'user' as const, content: 'A normal question' },
    { role: 'assistant' as const, content: 'A desktop excerpt', activityDerived: true as const },
  ]
  await emotion.judge(history)
  expect(judgeEmotion).not.toHaveBeenCalled()
  await emotion.judge([...history, { role: 'assistant', content: 'An ordinary reply' }])
  expect(judgeEmotion).toHaveBeenCalledExactlyOnceWith([
    { speaker: 'user', text: 'A normal question' }, { speaker: 'aisling', text: 'An ordinary reply' },
  ])
})

async function setup({ memory = false, history = false, desktop = false }: {
  memory?: boolean; history?: boolean; desktop?: boolean
} = {}) {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  pinia = createPinia(); setActivePinia(pinia)
  const storage = new Map<string, string>(), requests: Wire[] = [], diagnostics: DesktopDiagnosticRecord[] = []
  const snapshot = vi.fn<NoteV2RecallBridge['snapshot']>()
  const current = vi.fn<NoteV2RecallBridge['current']>().mockResolvedValue(true)
  let captured: DesktopActivitySnapshot | undefined
  const read = vi.fn(async (): Promise<DesktopObserverStatus> => ({ enabled: true, available: !!captured, context: captured }))
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    aislingDesktop: { readDesktopContext: read, setDesktopAwareness: async (enabled: boolean) => ({ enabled, available: false }),
      noteRecall: { snapshot, current }, desktopDiagnostics: { enabled: true },
      recordDesktopDiagnostic: (record: DesktopDiagnosticRecord) => diagnostics.push(record) } })
  const settings = useSettingsStore(); await settings.load()
  await settings.setMemoryEnabled(memory)
  const store = createLocalStorageConversationStore()
  if (memory) {
    const old = store.create(); old.messages = [{ role: 'user', content: oldTopic, createdAt: 1 }]; store.save(old)
    const evidence = await sourceRef(old.id, 0, old.messages[0]!)
    snapshot.mockResolvedValue({ reason: 'ready', version: 'v1', notes: [{ note: {
      id: 'synthetic-note', version: 1, createdAt: 1, status: 'active', kind: 'fact', basis: 'direct',
      subject: 'profile-user', eventTime: null, content: oldNote,
    }, grounds: { evidence: [evidence] } }] })
    await settings.setNoteRecallEnabled(true)
  }
  const active = store.create()
  if (history) {
    active.messages = [{ role: 'assistant', content: olderGuess, activityDerived: true }, { role: 'assistant', content: unmarkedGuess }]
    store.save(active)
  }
  store.setActiveId(active.id)
  await settings.saveConsciousness({ ...settings.config.consciousness, baseUrl: 'https://mock.invalid/v1', apiKey: 'synthetic', model: 'mock' })
  if (desktop) await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
  await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, cooldownSeconds: 300 })
  settings.activeChatProvider = createOpenAICompatibleProvider({ baseUrl: 'https://mock.invalid/v1', apiKey: 'synthetic', model: 'mock',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Wire; requests.push(body)
      const content = body.max_completion_tokens ? '{"decision":"defer"}' : mockReply
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { 'Content-Type': 'application/json' } })
    } })
  settings.activeWebSearchTool = { name: 'mock_search', description: 'Synthetic search', parameters: {}, run: async () => 'Mock result' }
  const stage = useStageStore()
  vi.spyOn(useSpeechStore(), 'speak').mockResolvedValue(undefined)
  vi.spyOn(useEmotionStore(), 'judge').mockResolvedValue(undefined)
  if (desktop) await stage.setDesktopAwarenessEnabled(true)
  return { stage, requests, diagnostics, snapshot, current, store,
    async observe(next: DesktopActivitySnapshot | undefined) { captured = next; await stage.tickAutonomous() },
    async send(text: string) {
      const before = requests.length
      stage.send(text)
      await vi.waitFor(() => expect(stage.sending).toBe(false), { interval: 10 })
      return requests.slice(before).reverse().find(r => !r.max_completion_tokens)!
    } }
}

const activityMessage = (request: Wire) => request.messages.find(m => m.role === 'system' && m.content.startsWith('[Short-term understanding]'))
const activity = (request: Wire) => JSON.parse(activityMessage(request)!.content.split('\n').at(-1)!)

async function ready(app: Awaited<ReturnType<typeof setup>>, display = fileDisplay) {
  await app.observe(frame('101', 'VS Code', display))
  await vi.advanceTimersByTimeAsync(1)
  expect(app.stage.situationStatus.commits).toBe(0)
}

it.each(['终于搞定了。', '刚才那个问题又出现了。', '我继续弄刚才的东西。'])('A: attaches a recent user-owned activity to %s', async text => {
  const app = await setup({ desktop: true })
  await ready(app)
  const first = await app.send('我在修 sample.ts')
  expect(activity(first).activityReference).toMatchObject({ kind: 'current-user', object: 'sample.ts' })
  const request = await app.send(text)
  expect(request.messages).toEqual(expect.arrayContaining([
    { role: 'user', content: '我在修 sample.ts' }, { role: 'assistant', content: mockReply },
    { role: 'system', content: expect.stringMatching(/^\[Persona\]/) },
  ]))
  expect(request.messages.at(-1)).toEqual({ role: 'user', content: text })
  expect(request.tools).toBeDefined()
  expect(activity(request)).toMatchObject({ mode: 'observation-only', asOf: 100_000, claims: [],
    activityReference: { object: 'sample.ts', kind: 'prior-user', report: '我在修 sample.ts',
      observation: { id: 'o1', quote: 'sample.ts' } },
    observation: { kind: 'observation', id: 'o1', source: { app: 'VS Code' }, at: 100_000 } })
  expect(app.stage.runtime.history.at(-1)).toMatchObject({ content: mockReply, activityDerived: true })
  expect(app.stage.situationStatus).toMatchObject({ commits: 0, contextRequests: 2 })
})

it('B: keeps the current unresolved report authoritative over an earlier status', async () => {
  const app = await setup({ desktop: true })
  await ready(app, 'VS Code Explorer displays sample.ts. Status: complete.')
  await app.send('我在修 sample.ts')
  const request = await app.send('还是没解决')
  expect(activity(request).observation.excerpt).toContain('Status: complete.')
  expect(activityMessage(request)!.content).toContain('Follow the current topic and the latest user report, including corrections. Stated outcomes are reports.')
  expect(request.messages.at(-1)).toEqual({ role: 'user', content: '还是没解决' })
  expect(app.requests.every(r => !r.max_completion_tokens)).toBe(true)
})

it('C/D: leaves unrelated or unanchored chat on the normal request path', async () => {
  const app = await setup({ desktop: true, history: true })
  await ready(app)
  for (const text of ['终于搞定了', '好了', '继续', '我在修 other.ts', '聊聊周末的旅行吧。']) {
    const request = await app.send(text)
    expect(activityMessage(request)).toBeUndefined()
    expect(request.messages.at(-1)).toEqual({ role: 'user', content: text })
    expect(request.tools).toBeDefined()
    expect(app.stage.runtime.history.at(-1)).toHaveProperty('activityDerived', true)
  }
  await app.send('我在修 sample.ts')
  for (const text of ['sample.ts 终于搞定了，接下来谈旅行。', '刚才那个问题又出现了']) {
    expect(activityMessage(await app.send(text))).toBeUndefined()
  }
  expect(app.stage.situationStatus.contextRequests).toBe(1)
})

it('C: a model-written filename and a bare acknowledgment cannot anchor activity', async () => {
  const app = await setup({ desktop: true })
  await ready(app)
  app.stage.runtime.resetHistory([{ role: 'assistant', content: '我在修 sample.ts', createdAt: Date.now() }])
  expect(activityMessage(await app.send('终于搞定了'))).toBeUndefined()
  await app.send('我在修 sample.ts')
  expect(activityMessage(await app.send('好了'))).toBeUndefined()
})

it.each(['stale-observation', 'scope change', 'source loss', 'source replacement', 'correction', 'session change', 'same-name revisit'])(
  'E: the normal request survives %s', async reason => {
    const app = await setup({ desktop: true })
    await ready(app)
    await app.send('我在修 sample.ts')
    if (reason === 'stale-observation') await vi.advanceTimersByTimeAsync(SITUATION_LIMITS.freshnessMs + 1)
    if (reason === 'scope change') await app.observe(frame('102', 'Other', fileDisplay))
    if (reason === 'source loss') await app.observe(undefined)
    if (reason === 'source replacement') await app.observe(frame('101', 'VS Code', 'Explorer displays other.ts.'))
    if (reason === 'correction') {
      await app.send('纠正当前活动：这个窗口与我正在做的事无关。')
      expect(app.stage.situationStatus.revision).toBe(1)
    }
    if (reason === 'session change') app.stage.newConversation()
    if (reason === 'same-name revisit') {
      await vi.advanceTimersByTimeAsync(1)
      await app.observe(frame('102', 'Other', fileDisplay))
      await vi.advanceTimersByTimeAsync(1)
      await app.observe(frame('101', 'VS Code', fileDisplay))
      expect(app.stage.situationStatus.lastEvent).toBe('restored')
    }
    const request = await app.send('终于搞定了')
    expect(activityMessage(request)).toBeUndefined()
    expect(request.tools).toBeDefined()
    expect(request.messages.at(-1)).toEqual({ role: 'user', content: '终于搞定了' })
  },
)

it('answers anchored ordinary activity after prolonged observations without a single autonomous model request', async () => {
  const app = await setup({ desktop: true })
  for (let n = 0; n < 12; n++) {
    await app.observe(frame('101', 'VS Code', fileDisplay))
    await vi.advanceTimersByTimeAsync(4250)
  }
  expect(app.requests).toHaveLength(0)
  expect(activity(await app.send('我在修 sample.ts'))).toMatchObject({ mode: 'observation-only', claims: [] })
  expect(app.stage.situationStatus).toMatchObject({ commits: 0, contextRequests: 1 })
  await app.observe(frame('999', 'Other', 'Explorer displays other.ts.'))
  expect(activity(await app.send('我在修 sample.ts'))).toMatchObject({ mode: 'as-of', observation: { excerpt: fileDisplay } })
  expect(app.requests.every(r => !r.max_completion_tokens)).toBe(true)
})

it('F: preserves separate history, Raw, Note, activity, Persona and tools in the same actual request', async () => {
  const app = await setup({ desktop: true, memory: true, history: true })
  await ready(app)
  const request = await app.send('sample.ts 还是没解决')
  expect(request.messages.some(m => m.role === 'assistant' && m.content === olderGuess)).toBe(true)
  expect(request.messages.some(m => m.role === 'system' && m.content.startsWith('[Past activity-derived utterance]'))).toBe(true)
  expect(request.messages.some(m => m.role === 'system' && m.content.startsWith('[Cross-session recall evidence]') && m.content.includes(oldTopic))).toBe(true)
  expect(request.messages.some(m => m.role === 'user' && m.content.startsWith('[Note recall evidence]') && m.content.includes(oldNote))).toBe(true)
  expect(request.messages[0]!.content).toMatch(/^\[Persona\]/)
  expect(request.messages.at(-1)).toEqual({ role: 'user', content: 'sample.ts 还是没解决' })
  expect(request.tools).toEqual(expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: 'mock_search' }) })]))
  expect(activity(request).activityReference).toMatchObject({ kind: 'current-user', object: 'sample.ts' })
  expect(activityMessage(request)!.content).not.toContain(oldTopic)
})

it('F: revalidates natural context after Note awaits, keeping the other sources', async () => {
  const app = await setup({ desktop: true, memory: true, history: true })
  await ready(app)
  app.current.mockImplementationOnce(async () => {
    await app.observe(undefined)
    return true
  })
  const request = await app.send('sample.ts 还是没解决')
  expect(activityMessage(request)).toBeUndefined()
  expect(request.messages.some(m => m.role === 'user' && m.content.startsWith('[Note recall evidence]'))).toBe(true)
  expect(request.messages.some(m => m.role === 'assistant' && m.content === olderGuess)).toBe(true)
  expect(app.diagnostics.find(r => r.type === 'p2-b-request-start')).toMatchObject({ situationSelected: true, injected: false, reason: 'context-stale' })
})

it('G: renders a cited display at sampling time without inventing actions, duration or exclusivity', async () => {
  const app = await setup({ desktop: true, memory: true, history: true })
  await ready(app)
  expect(await app.send(question)).toBeUndefined()
  const response = app.stage.runtime.history.at(-1)
  expect(response).toMatchObject({ activityDerived: true, content: expect.stringContaining('界面显示 "VS Code Explorer displays sample.ts."') })
  expect(response!.content).toMatch(/\d{2}:\d{2}:\d{2} 采样时/)
  expect(response!.content).toContain('现有信息不足以独立核实你的操作或持续时间。')
  expect(response!.content).not.toMatch(/盯着|一会儿|除此之外|记忆网|训练数据/)
  expect(app.snapshot).not.toHaveBeenCalled()
  expect(await app.send(question)).toBeUndefined()
  expect(app.stage.runtime.history.at(-1)!.content).toBe(response!.content)
  expect(app.stage.situationStatus.contextRequests).toBe(0)
  expect(app.diagnostics).not.toContainEqual(expect.objectContaining({ type: 'p2-b-request-start' }))
  expect(app.diagnostics).toContainEqual(expect.objectContaining({ type: 'p2-b-delivery', activityObservationQuery: true, delivered: true }))
  expect(app.store.get(app.stage.activeSessionId)?.messages.at(-1)).toMatchObject({ activityDerived: true })
})

it('G: quotes the full user report and preserves uncertainty about execution, including after exact revisit', async () => {
  const app = await setup({ desktop: true })
  await ready(app, currentDisplay)
  const report = '补充当前活动：我执行了 npm test，但还没看到结果。'
  await app.send(report)
  await vi.advanceTimersByTimeAsync(1000)
  await app.observe(frame('102', 'Obsidian', '显示一篇合成笔记。'))
  await vi.advanceTimersByTimeAsync(1000)
  await app.observe(frame('101', 'VS Code', currentDisplay, 'Changed sample track'))
  expect(app.stage.situationStatus.lastEvent).toBe('restored')
  expect(await app.send(question)).toBeUndefined()
  const reply = app.stage.runtime.history.at(-1)!.content
  expect(reply).toContain(currentDisplay)
  expect(reply).toContain(`报告："${report}"`)
  expect(reply).toContain('不足以独立核实')
  expect(reply).not.toMatch(/Obsidian|合成笔记|Changed sample track/)
})

it('G: an empty or unavailable observation gets a local fallback while ordinary recall still works', async () => {
  const app = await setup({ memory: true })
  expect(await app.send(question)).toBeUndefined()
  expect(await app.send('根据你最近的桌面观察，我都做了什么？')).toBeUndefined()
  expect(app.stage.runtime.history.at(-1)).toMatchObject({ content: noEvidence, activityDerived: true })
  expect(app.snapshot).not.toHaveBeenCalled()
  expect(app.stage.memoryRecallDiagnostic).toBeUndefined()
  const ordinary = await app.send('你以前谈过哪些 xAI 训练数据？')
  expect(ordinary.messages.some(m => m.content.startsWith('[Cross-session recall evidence]') && m.content.includes(oldTopic))).toBe(true)
  expect(ordinary.messages.some(m => m.content.startsWith('[Note recall evidence]') && m.content.includes(oldNote))).toBe(true)
  expect(ordinary.messages.some(m => m.role === 'assistant' && m.content === noEvidence)).toBe(false)
  expect((await app.send('我最近做了哪些事情？')).messages.at(-1)).toEqual({ role: 'user', content: '我最近做了哪些事情？' })
})

it('G: an aged source is insufficient even without an available chat Provider', async () => {
  const app = await setup({ desktop: true })
  await ready(app)
  await vi.advanceTimersByTimeAsync(SITUATION_LIMITS.freshnessMs + 1)
  expect(await app.send(question)).toBeUndefined()
  expect(app.stage.runtime.history.at(-1)).toMatchObject({ content: noEvidence, activityDerived: true })
  useSettingsStore().activeChatProvider = undefined
  expect(await app.send(question)).toBeUndefined()
  expect(app.stage.runtime.history.at(-1)).toMatchObject({ content: noEvidence, activityDerived: true })
})
