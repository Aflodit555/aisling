import { expect, it, vi } from 'vitest'
import { createCharacter } from './character'
import { createCharacterRuntime, type UserEnvironmentInput } from './runtime'
import { createUserTextStimulus } from './stimulus'
import type { ChatCompletionRequest } from './provider'

const character = createCharacter({ id: 'test', name: 'Test', persona: 'Speak clearly.', capabilities: [] })
const stimulus = (text = 'What changed?') => createUserTextStimulus({ source: 'test', text })
const note = '{"content":"Note evidence"}'
const messagesContain = (request: ChatCompletionRequest, text: string) => request.messages.some(m => m.content?.includes(text))

it('drops multibyte situation as a whole, preserving the exact baseline request with history, Raw and Note', async () => {
  const requests: ChatCompletionRequest[] = []
  for (const enabled of [false, true]) {
    const runtime = createCharacterRuntime({ character, history: [{ role: 'user', content: 'History message' }],
      getSituationContext: () => enabled ? { content: '界'.repeat(2900), isCurrent: () => true } : undefined,
      getRecallEvidence: () => '[{"conversation":"C1","content":"Raw evidence"}]',
      getNoteContext: async () => ({ current: async () => true, select: (_raw, fits) => fits([note]) ? [note] : [] }),
      getChatProvider: () => ({ id: 'mock', complete: async request => { requests.push(request); return { text: 'Reply' } } }) })
    expect(await runtime.ingest(stimulus('界'.repeat(3550)))).toMatchObject({ status: 'completed' })
    expect(runtime.history.at(-1)).not.toHaveProperty('activityDerived')
  }
  for (const text of ['History message', 'Raw evidence', 'Note evidence']) expect(messagesContain(requests[0]!, text)).toBe(true)
  expect(requests[1]).toEqual(requests[0])
})

it.each(['prepare', 'current'])('rechecks the original selection after Note %s and leaves Note in the request', async step => {
  let valid = true
  const requests: ChatCompletionRequest[] = []
  const getSituationContext = vi.fn(() => ({ content: 'Original activity', isCurrent: () => valid }))
  const runtime = createCharacterRuntime({ character, getSituationContext,
    getNoteContext: async () => {
      if (step === 'prepare') valid = false
      return { current: async () => { if (step === 'current') valid = false; return true }, select: () => [note] }
    },
    getChatProvider: () => ({ id: 'mock', complete: async request => { requests.push(request); return { text: 'Reply' } } }) })
  expect((await runtime.ingest(stimulus())).status).toBe('completed')
  expect(getSituationContext).toHaveBeenCalledOnce()
  expect(messagesContain(requests[0]!, 'Original activity')).toBe(false)
  expect(messagesContain(requests[0]!, 'Note evidence')).toBe(true)
})

it('drops a stale tool-round selection without switching activities or breaking tool result IDs', async () => {
  let valid = true
  const requests: ChatCompletionRequest[] = []
  const getSituationContext = vi.fn(() => ({ content: 'Original activity', isCurrent: () => valid }))
  const runtime = createCharacterRuntime({ character, getSituationContext,
    getTools: () => [{ name: 'local', description: 'Mock', parameters: {}, run: async () => { valid = false; return 'Tool result' } }],
    getChatProvider: () => ({ id: 'mock', complete: async request => {
      requests.push(request)
      return requests.length === 1 ? { text: '', toolCalls: [{ id: 'call', name: 'local', arguments: '{}' }] } : { text: 'Reply' }
    } }) })
  expect(await runtime.ingest(stimulus())).toMatchObject({ status: 'completed', activityDerived: true })
  expect(getSituationContext).toHaveBeenCalledOnce()
  expect(messagesContain(requests[0]!, 'Original activity')).toBe(true)
  expect(messagesContain(requests[1]!, 'Original activity')).toBe(false)
  expect(requests[1]!.messages.slice(-2)).toMatchObject([
    { role: 'assistant', toolCalls: [{ id: 'call' }] }, { role: 'tool', toolCallId: 'call', content: 'Tool result' },
  ])
  expect(await runtime.ingest(stimulus())).not.toHaveProperty('activityDerived')
  expect(messagesContain(requests[2]!, 'Original activity')).toBe(false)
  expect(messagesContain(requests[2]!, '[Past activity-derived utterance]')).toBe(true)
  expect(requests[2]!.messages.some(m => 'activityDerived' in m)).toBe(false)
})

it('keeps a large valid tool result and drops the optional situation when the continuation exceeds budget', async () => {
  const requests: ChatCompletionRequest[] = []
  const result = '界'.repeat(4050)
  const runtime = createCharacterRuntime({ character, getSituationContext: () => ({ content: '题'.repeat(800), isCurrent: () => true }),
    getTools: () => [{ name: 'local', description: 'Mock', parameters: {}, run: async () => result }],
    getChatProvider: () => ({ id: 'mock', complete: async request => {
      requests.push(request)
      return requests.length === 1 ? { text: '', toolCalls: [{ id: 'call', name: 'local', arguments: '{}' }] } : { text: 'Reply' }
    } }) })
  expect(await runtime.ingest(stimulus())).toMatchObject({ status: 'completed', activityDerived: true })
  expect(messagesContain(requests[0]!, '[Short-term understanding]')).toBe(true)
  expect(messagesContain(requests[1]!, '[Short-term understanding]')).toBe(false)
  expect(requests[1]!.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'call', content: result })
})

const environmentAt = 50_000
const currentMedia = (requestId: string, isAuthorized = () => true): UserEnvironmentInput => ({
  goal: 'media', snapshot: { sequence: 8, capturedAt: environmentAt }, signal: new AbortController().signal,
  target: { app: 'Fixture', title: 'A synthetic track', artist: '' }, requestId, isAuthorized,
})

it('keeps ordinary history while excluding earlier desktop turns and Recall only from the current environment query', async () => {
  const lease = new AbortController()
  const requests: ChatCompletionRequest[] = []
  const runtime = createCharacterRuntime({ character, now: () => environmentAt,
    history: [{ role: 'user', content: 'History message' }, { role: 'assistant', content: 'Conversation context' },
      { role: 'user', content: 'Earlier environment question' }, { role: 'assistant', content: 'Unmarked prior environment answer' },
      { role: 'assistant', content: 'Prior autonomous environment answer', activityDerived: true }],
    getDesktopChatSignal: () => lease.signal,
    isEnvironmentQuestion: text => text === 'Earlier environment question',
    getRecallEvidence: () => '[{"conversation":"C1","content":"Raw evidence"}]',
    getNoteContext: async () => ({ current: async () => true, select: (_raw, fits) => fits([note]) ? [note] : [] }),
    getChatProvider: () => ({ id: 'mock', complete: async request => { requests.push(request); return { text: 'Synthetic old song reply' } } }) })
  const question = createUserTextStimulus({ text: 'What song is playing?', source: 'test', at: environmentAt })
  expect(await runtime.ingest(question, undefined, undefined, currentMedia(question.id))).toMatchObject({
    status: 'completed', environmentRequested: true, output: { text: 'Synthetic old song reply' },
  })
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ desktopEvidence: true })
  for (const text of ['History message', 'Conversation context', 'A synthetic track']) expect(messagesContain(requests[0]!, text)).toBe(true)
  for (const text of ['Earlier environment question', 'Unmarked prior environment answer', 'Prior autonomous environment answer', 'Raw evidence', 'Note evidence'])
    expect(messagesContain(requests[0]!, text)).toBe(false)
  expect(requests[0]!.messages.at(-1)?.content).toBe(question.text)
  expect(runtime.history.every(message => !message.content?.includes('A synthetic track'))).toBe(true)
  lease.abort()
  expect((await runtime.ingest(stimulus('Unrelated chat.'))).status).toBe('completed')
  expect(requests[1]!.desktopEvidence).toBeUndefined()
  expect(messagesContain(requests[1]!, 'Synthetic old song reply')).toBe(false)
  expect(messagesContain(requests[1]!, 'Raw evidence')).toBe(true)
  expect(messagesContain(requests[1]!, 'Note evidence')).toBe(true)
})

it('validates the request ID and authorization before dispatch and rejects unsolicited tools', async () => {
  const complete = vi.fn(async (_request: ChatCompletionRequest) => ({ text: '',
    toolCalls: [{ id: 'synthetic', name: 'fixture_search', arguments: '{}' }] }))
  const run = vi.fn(async () => 'unexpected')
  const getNoteContext = vi.fn(async () => undefined)
  const runtime = createCharacterRuntime({ character, now: () => environmentAt,
    getDesktopChatSignal: () => new AbortController().signal,
    getNoteContext,
    getTools: () => [{ name: 'fixture_search', description: 'Fixture', parameters: {}, run }],
    getChatProvider: () => ({ id: 'mock', complete }) })
  const question = createUserTextStimulus({ text: 'What song is playing?', source: 'test', at: environmentAt })
  expect((await runtime.ingest(question, undefined, undefined, currentMedia('another-request'))).status).toBe('failed')
  expect((await runtime.ingest(question, undefined, undefined, currentMedia(question.id, () => false))).status).toBe('failed')
  expect(complete).not.toHaveBeenCalled()
  expect((await runtime.ingest(question, undefined, undefined, currentMedia(question.id))).status).toBe('failed')
  expect(complete).toHaveBeenCalledOnce()
  expect(complete.mock.calls[0]![0].tools).toBeUndefined()
  expect(run).not.toHaveBeenCalled()
  expect(getNoteContext).not.toHaveBeenCalled()
})

it('drops evidence that expires during assembly and dispatches only the evidence-free reply', async () => {
  let now = environmentAt
  const complete = vi.fn(async (_request: ChatCompletionRequest) => ({ text: 'I couldn’t tell this time.' }))
  const diagnostic = vi.fn((row: { type: string }) => {
    if (row.type === 'context-assembled') now = environmentAt + 4501
  })
  const runtime = createCharacterRuntime({ character, now: () => now, diagnostic,
    history: [{ role: 'assistant', content: 'An earlier desktop observation' }],
    getDesktopChatSignal: () => new AbortController().signal,
    getChatProvider: () => ({ id: 'mock', complete }) })
  const question = createUserTextStimulus({ text: 'What song is playing?', source: 'test', at: environmentAt })
  expect(await runtime.ingest(question, undefined, undefined, currentMedia(question.id))).toMatchObject({
    status: 'completed', environmentRequested: true, environmentUnavailable: true,
  })
  expect(complete).toHaveBeenCalledOnce()
  const request = complete.mock.calls[0]![0]
  expect(messagesContain(request, '[Observation unavailable]')).toBe(true)
  for (const text of ['A synthetic track', 'An earlier desktop observation', '[External desktop evidence]'])
    expect(messagesContain(request, text)).toBe(false)
  expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ type: 'environment-evidence', requestId: question.id, reason: 'stale-evidence' }))
})
