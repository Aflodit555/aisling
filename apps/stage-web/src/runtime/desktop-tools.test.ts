import { describe, expect, it, vi } from 'vitest'
import { createUserTextStimulus, type ConversationMessage, type DesktopActivitySnapshot } from '@aisling/core'
import { createDesktopPerceptionTools, detectRequiredFreshTool } from './desktop-tools'

function snapshot(overrides: Partial<DesktopActivitySnapshot> = {}): DesktopActivitySnapshot {
  return {
    capturedAt: 10_000,
    targetHwnd: '42',
    sequence: 5,
    sourceStamp: 'stamp-42',
    geometry: '96:800:600',
    textFingerprint: 'a'.repeat(64),
    idleSeconds: 0,
    focus: { app: 'Code', title: 'runtime.ts', text: 'Error: missing export verification' },
    media: [{ app: 'Spotify', title: 'Nightfall Drift', artist: 'Synth Lab' }],
    mic: [],
    headphones: '',
    ...overrides,
  }
}

describe('createDesktopPerceptionTools', () => {
  it('reuses a fresh hot snapshot for text-only desktop queries without calling observeWindow', async () => {
    const observeWindow = vi.fn()
    const [inspectDesktop] = createDesktopPerceptionTools({
      isEnabled: () => true,
      canSendDesktopChat: () => true,
      visualAllowed: () => true,
      getHotSnapshot: () => snapshot(),
      requestFreshContext: vi.fn(),
      observeWindow,
      now: () => 10_500,
    })
    const result = await inspectDesktop!.run({ mode: 'text' }, { supportsImages: true })
    expect(typeof result).toBe('object')
    if (typeof result !== 'string') {
      expect(result.images).toBeUndefined()
      expect(result.desktopEvidence).toBe(true)
      expect(result.evidenceKind).toBe('desktop')
      expect(JSON.parse(result.content)).toMatchObject({ app: 'Code', title: 'runtime.ts', mode: 'text' })
    }
    expect(observeWindow).not.toHaveBeenCalled()
  })

  it('captures a live JPEG only when mode="visual" or UIA text is empty, and updates SituationWorkingState', async () => {
    const onSnapshot = vi.fn()
    const jpeg = new Uint8Array([0xff, 0xd8, 0xa5, 0xff, 0xd9])
    const observeWindow = vi.fn(async (requestId: string, _page: boolean, image: boolean) => ({
      requestId,
      fromStageHandoff: true,
      context: snapshot({ focus: { app: 'Monitor', title: 'Atlas', text: image ? '' : '' } }),
      ...(image ? {
        frame: {
          sequence: 5, targetHwnd: '42', ownerPid: 100, capturedAt: 10_200, width: 800, height: 600,
          jpeg, captureMs: 20, gridMs: 5, encodeMs: 10, title: 'Atlas', sourceStamp: 'stamp-42',
          geometry: '96:800:600', app: 'Monitor', uiaFingerprint: 'a'.repeat(64),
        },
      } : {}),
    }))
    const [inspectDesktop] = createDesktopPerceptionTools({
      isEnabled: () => true,
      canSendDesktopChat: () => true,
      visualAllowed: () => true,
      getHotSnapshot: () => undefined,
      requestFreshContext: vi.fn(),
      observeWindow,
      onSnapshot,
      now: () => 10_500,
    })
    const visualRes = await inspectDesktop!.run({ mode: 'visual' }, { supportsImages: true })
    expect(observeWindow).toHaveBeenCalledTimes(1)
    expect(observeWindow.mock.calls[0]![2]).toBe(true)
    expect(onSnapshot).toHaveBeenCalledOnce()
    if (typeof visualRes !== 'string') {
      expect(visualRes.images).toHaveLength(1)
      expect(JSON.parse(visualRes.content)).toMatchObject({ mode: 'visual', imageAttached: true })
    }

    // Automatic visual fallback when mode="text" yields empty UIA
    observeWindow.mockClear()
    const fallbackRes = await inspectDesktop!.run({ mode: 'text' }, { supportsImages: true })
    expect(observeWindow).toHaveBeenCalledTimes(2)
    expect(observeWindow.mock.calls[0]![2]).toBe(false)
    expect(observeWindow.mock.calls[1]![2]).toBe(true)
    if (typeof fallbackRes !== 'string') expect(fallbackRes.images).toHaveLength(1)
  })

  it('fetches live playing media via requestFreshContext with zero UIA or screenshot overhead', async () => {
    const requestFreshContext = vi.fn(async () => snapshot())
    const observeWindow = vi.fn()
    const [, getMedia] = createDesktopPerceptionTools({
      isEnabled: () => true,
      canSendDesktopChat: () => true,
      visualAllowed: () => true,
      getHotSnapshot: () => undefined,
      requestFreshContext,
      observeWindow,
      now: () => 10_500,
    })
    const res = await getMedia!.run({})
    expect(requestFreshContext).toHaveBeenCalledOnce()
    expect(observeWindow).not.toHaveBeenCalled()
    if (typeof res !== 'string') {
      expect(res.evidenceKind).toBe('media')
      expect(res.images).toBeUndefined()
      expect(JSON.parse(res.content).playing).toEqual({ app: 'Spotify', title: 'Nightfall Drift', artist: 'Synth Lab' })
    }
  })
})

describe('detectRequiredFreshTool (E2 structural guard & A4 past-tense exclusion)', () => {
  const mediaHistory: ConversationMessage[] = [
    { role: 'user', content: '现在放啥歌？' },
    { role: 'assistant', content: '正在放 Nightfall Drift', evidenceKind: 'media', createdAt: 1000 },
  ]
  const desktopHistory: ConversationMessage[] = [
    { role: 'user', content: '看看我桌面' },
    { role: 'assistant', content: '你在看构建日志', evidenceKind: 'desktop', createdAt: 1000 },
  ]
  const tools = ['search', 'inspect_desktop', 'get_playing_media']

  it('requires fresh get_playing_media on state-change follow-ups after media turns', () => {
    for (const text of ['换了一首，现在放的是什么？', '切歌了，现在呢', '再听一下', 'what is playing now?']) {
      expect(detectRequiredFreshTool(createUserTextStimulus({ source: 'test', text }), mediaHistory, tools)?.name)
        .toBe('get_playing_media')
    }
  })

  it('requires fresh inspect_desktop on state-change follow-ups after desktop turns', () => {
    for (const text of ['我改好了，再看看现在屏幕还有报错吗', '刷新了，再看一下', 'check again']) {
      expect(detectRequiredFreshTool(createUserTextStimulus({ source: 'test', text }), desktopHistory, tools)?.name)
        .toBe('inspect_desktop')
    }
  })

  it('never forces live tools for past-tense mentions or casual opinion follow-ups', () => {
    for (const text of ['昨天那个网页设计得太丑了', '你觉得这首歌好听吗？', '上次听的那首歌叫什么来着', '明天开会好紧张']) {
      expect(detectRequiredFreshTool(createUserTextStimulus({ source: 'test', text }), [...mediaHistory, ...desktopHistory], tools))
        .toBeUndefined()
    }
  })
})
