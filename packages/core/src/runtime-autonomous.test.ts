import { expect, it, vi } from 'vitest'
import { createCharacter } from './character'
import type { ChatCompletionRequest, ChatCompletionResult } from './provider'
import { ACTIVITY_OUTPUT_TOKENS, createCharacterRuntime } from './runtime'
import { createAutonomousStimulus, createUserTextStimulus } from './stimulus'
import { createOpenAICompatibleProvider } from './providers/openai-compatible-provider'

const character = createCharacter({ id: 'aisling', name: 'Aisling', persona: 'Stay in character.', capabilities: [] })
const stimulus = createAutonomousStimulus({ candidate: { source: 'foreground', change: 'appeared', id: 'candidate', objectId: 'object',
  snapshot: { capturedAt: 200, targetHwnd: '2', sequence: 3 }, target: { app: 'Viewer', title: 'Page B', text: 'Current UI text' } } })
const context = { signal: new AbortController().signal, environment: { desktopIdle: false, microphoneActive: true, preference: 'normal' as const } }

function setup(result: ChatCompletionResult) {
  const complete = vi.fn(async (_request: ChatCompletionRequest) => result)
  const stream = vi.fn()
  const getTools = vi.fn(), getRecallEvidence = vi.fn(), getNoteContext = vi.fn()
  const runtime = createCharacterRuntime({ character, getTools, getRecallEvidence, getNoteContext,
    history: [{ role: 'assistant', content: 'unrelated old conversation' }],
    getChatProvider: () => ({ id: 'mock', complete, stream }) })
  return { runtime, complete, stream, getTools, getRecallEvidence, getNoteContext }
}

it('decides and creates final speech in one nonstreamed request, with no ordinary-chat sources or tools', async () => {
  const test = setup({ text: '{"decision":"deliver","text":"A relevant reaction."}', usage: { inputTokens: 204, outputTokens: 17 } })
  const result = await test.runtime.ingest(stimulus, { ...context,
    situation: { content: 'Validated short-term context', isCurrent: () => true },
    recentReply: { deliveredAt: 100, summary: 'We already mentioned the title.' } })
  expect(result).toMatchObject({ output: { text: 'A relevant reaction.' }, activityDerived: true, usage: { inputTokens: 204, outputTokens: 17 } })
  expect(test.complete).toHaveBeenCalledOnce()
  const [{ messages, tools, signal, maxOutputTokens }] = test.complete.mock.calls[0]!
  expect(tools).toBeUndefined()
  expect(signal).toBe(context.signal)
  expect(maxOutputTokens).toBe(240)
  expect(messages.map(m => m.role)).toEqual(['system', 'user'])
  expect(messages[0]!.content).toContain('Interface text shows what appeared')
  expect(JSON.parse(messages[1]!.content!)).toMatchObject({ opportunity: { source: 'foreground', observedAt: '1970-01-01T00:00:00.200Z',
    target: { text: 'Current UI text' } }, environment: context.environment,
    recentReply: { summary: 'We already mentioned the title.' }, activityContext: 'Validated short-term context' })
  expect(JSON.stringify(messages)).not.toMatch(/unrelated old conversation|targetHwnd/)
  for (const callback of [test.stream, test.getTools, test.getRecallEvidence, test.getNoteContext]) expect(callback).not.toHaveBeenCalled()
  expect(test.runtime.history).toEqual([{ role: 'assistant', content: 'unrelated old conversation' }])
})

it.each([
  ['{"decision":"defer"}', 'model-defer'],
  ['', 'invalid-output'],
  ['plain speech', 'invalid-output'],
  ['```json\n{"decision":"deliver","text":"A reply."}\n```', 'invalid-output'],
  ['{"decision":"deliver","text":" "}', 'invalid-output'],
  ['{"decision":"deliver","text":"A reply.","behavior_type":"comment"}', 'invalid-output'],
  ['{"decision":"defer","text":"internal"}', 'invalid-output'],
  [JSON.stringify({ decision: 'deliver', text: 'x'.repeat(241) }), 'invalid-output'],
])('silently handles %s', async (text, outcome) => {
  const { runtime, complete } = setup({ text })
  const listener = vi.fn(); runtime.onEvent(listener)
  const result = await runtime.ingest(stimulus, context)
  expect(result.policyOutcome).toBe(outcome)
  expect(result.output).toBeUndefined()
  expect(listener).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'output:produced' }))
  expect(complete).toHaveBeenCalledOnce()
})

it('rejects unsolicited tools even with a valid envelope, and drops stale or oversized activity', async () => {
  const { runtime, complete, getTools } = setup({ text: '{"decision":"deliver","text":"A reply."}',
    toolCalls: [{ name: 'search', id: 'tc', arguments: '{}' }] })
  for (const situation of [{ content: 'stale activity', isCurrent: () => false },
    { content: 'z'.repeat(3001), isCurrent: () => true }]) {
    const turn = await runtime.ingest(stimulus, { ...context, situation })
    expect(turn.policyOutcome).toBe('invalid-output')
    expect(turn.activityDerived).toBe(true)
    expect(JSON.stringify(complete.mock.calls.at(-1)![0].messages)).not.toContain('activityContext')
  }
  expect(getTools).not.toHaveBeenCalled()
})

it('preserves ordinary chat history and response shape after a policy defer', async () => {
  const { runtime, complete, stream, getTools } = setup({ text: '{"decision":"defer"}' })
  await runtime.ingest(stimulus, context)
  stream.mockResolvedValueOnce({ text: 'Normal answer.' })
  getTools.mockReturnValue([])
  const turn = await runtime.ingest(createUserTextStimulus({ text: 'Hello', source: 'test' }))
  expect(turn.output?.text).toBe('Normal answer.')
  expect(complete).toHaveBeenCalledOnce()
  expect(stream.mock.calls[0]![0].messages).toContainEqual({ role: 'assistant', content: 'unrelated old conversation' })
})

it.each([
  { decision: 'defer', expected: 'model-defer' },
  { decision: 'deliver', text: 'A useful remark.' },
  { decision: 'deliver', text: ' ', expected: 'invalid-output' },
])('returns the optional update separately from speech ($decision / $expected)', async ({ expected, ...policy }) => {
  const activityUpdate = { claims: [{ evidenceId: 'uia-current', quote: 'Current UI text' }], retracted: [], unknowns: [] }
  const { runtime, complete } = setup({ text: JSON.stringify({ ...policy, activityUpdate }) })
  const turn = await runtime.ingest(stimulus, { ...context, activity: {
    isCurrent: () => true, report: { text: 'I am still checking this.', at: 190 },
  } })
  expect(turn.activityUpdate).toEqual(activityUpdate)
  expect(turn.policyOutcome).toBe(expected)
  expect(turn.output?.text).toBe(expected ? undefined : policy.text)
  expect(turn.activityReportUsed).toBe(true)
  expect(turn.activityContextUsed).toBeUndefined()
  expect(complete).toHaveBeenCalledOnce()
  const request = complete.mock.calls[0]![0]
  expect(request.maxOutputTokens).toBe(ACTIVITY_OUTPUT_TOKENS)
  expect(JSON.parse(request.messages[1]!.content!)).toMatchObject({ opportunity: { evidenceId: 'uia-current' },
    userReport: { evidenceId: 'user-report-current', text: 'I am still checking this.', at: 190 } })
  expect(runtime.history).toHaveLength(1)
})

it('discards model-produced updates from an ineligible request', async () => {
  const { runtime, complete } = setup({ text: '{"decision":"defer","activityUpdate":{}}' })
  const turn = await runtime.ingest(stimulus, { ...context, activity: { isCurrent: () => false } })
  expect(turn.activityUpdate).toBeUndefined()
  expect(turn.policyOutcome).toBe('invalid-output')
  expect(complete.mock.calls[0]![0].maxOutputTokens).toBe(240)
})

it('sends labeled window images through the real adapter once, and drops revoked visual candidates before fetch', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"defer"}' } }] })))
  const provider = createOpenAICompatibleProvider({ baseUrl: 'https://mock.invalid/v1', model: 'mock', apiKey: 'mock', fetchImpl, supportsImages: true })
  const runtime = createCharacterRuntime({ character, getChatProvider: () => provider })
  const evidence = { source: 'window-image' as const, version: 2, width: 640, height: 480, snapshot: { ...stimulus.candidate.snapshot, sequence: 9 } }
  const earlier = { ...evidence, version: 1, snapshot: { ...evidence.snapshot, capturedAt: 100, sequence: 8 } }
  const wrongWindow = { ...earlier, snapshot: { ...earlier.snapshot, targetHwnd: '3' } }
  if (stimulus.candidate.source !== 'foreground') throw new Error('Expected a front window fixture')
  const visualStimulus = createAutonomousStimulus({ candidate: { ...stimulus.candidate, visual: evidence } })
  const image = { mimeType: 'image/jpeg', data: Uint8Array.of(255, 216, 255, 217).buffer }
  const earlierImage = { ...image, data: Uint8Array.of(255, 216, 73, 255, 217).buffer }
  const frames = [{ evidence, image }, { evidence: earlier, image: earlierImage }]
  const round = await runtime.ingest(visualStimulus, { ...context, visual: { frames, isCurrent: () => true },
    situation: { content: 'Existing P2', isCurrent: () => true } })
  expect(round.policyOutcome).toBe('model-defer')
  expect(fetchImpl).toHaveBeenCalledOnce()
  const wire = JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body))
  expect(fetchImpl.mock.calls[0]![1]!.redirect).toBe('error')
  expect(wire).toMatchObject({ stream: false, messages: [{ role: 'system' }, { role: 'user', content: [{ type: 'text' },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9hJ/9k=' } },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/2Q==' } }] }] })
  expect(JSON.parse(wire.messages[1].content[0].text)).toMatchObject({ activityContext: 'Existing P2', visualEvidence: [
    { state: 'earlier', attachmentIndex: 0, evidenceId: 'image-earlier' }, { state: 'current', attachmentIndex: 1, evidenceId: 'image-current' },
  ] })
  expect(wire.tools).toBeUndefined()
  expect(JSON.stringify(round)).not.toContain('base64')
  expect(runtime.history).toEqual([])
  await runtime.ingest(visualStimulus, { ...context, visual: { frames, isCurrent: () => false } })
  expect(fetchImpl).toHaveBeenCalledOnce()
  await runtime.ingest(visualStimulus, { ...context, visual: { frames: [frames[0]!, { evidence: wrongWindow, image }], isCurrent: () => true } })
  const second = JSON.parse(String(fetchImpl.mock.calls[1]![1]!.body))
  expect(second.messages[1].content).toHaveLength(2)
  expect(JSON.parse(second.messages[1].content[0].text).visualEvidence).toMatchObject([{ state: 'current', attachmentIndex: 0 }])
  const projected = [{ evidence, image, projection: { kind: 'global' as const, originalWidth: 640, originalHeight: 480 } },
    { evidence: { ...evidence, width: 240, height: 100 }, image, projection: { kind: 'region' as const, originalWidth: 640, originalHeight: 480,
      rect: { x: 50, y: 20, width: 240, height: 100 } } }]
  const result = await runtime.ingest(visualStimulus, { ...context, visual: { frames: projected, isCurrent: () => true }, activity: { isCurrent: () => true } })
  expect(result.activityEvidenceIds).toEqual(['uia-current', 'image-current-global', 'image-current-region'])
  const projectedWire = JSON.parse(String(fetchImpl.mock.calls[2]![1]!.body))
  expect(JSON.parse(projectedWire.messages[1].content[0].text).visualEvidence).toMatchObject([
    { state: 'current', attachmentIndex: 0, evidenceId: 'image-current-global' },
    { state: 'current', attachmentIndex: 1, evidenceId: 'image-current-region', projection: { kind: 'region' } },
  ])
  expect(projectedWire.messages[0].content).toContain('one source, not independent corroboration')
  const fallback = await runtime.ingest(visualStimulus, { ...context,
    visual: { frames: [projected[0]!, { ...projected[1]!, image: { ...image, data: new ArrayBuffer(400_001) } }], fullFrame: frames[0]!, isCurrent: () => true },
    activity: { isCurrent: () => true } })
  expect(fallback.activityEvidenceIds).toEqual(['uia-current', 'image-current'])
  const fallbackWire = JSON.parse(String(fetchImpl.mock.calls[3]![1]!.body))
  expect(fallbackWire.messages[1].content).toHaveLength(2)
  expect(JSON.parse(fallbackWire.messages[1].content[0].text).visualEvidence).toMatchObject([{ evidenceId: 'image-current', attachmentIndex: 0 }])
})
