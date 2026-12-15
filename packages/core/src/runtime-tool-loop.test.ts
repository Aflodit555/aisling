import { expect, it, vi } from 'vitest'
import { createCharacter } from './character'
import { createCharacterRuntime, type ChatRuntimeDiagnostic } from './runtime'
import { createOpenAICompatibleProvider } from './providers/openai-compatible-provider'
import { createUserTextStimulus } from './stimulus'

function setup(replies: number, recall = false, streaming = false, failTool = false) {
  const requests: Array<{ messages: Array<{ role: string; content: string | null; tool_call_id?: string; tool_calls?: Array<{ id: string }> }> }> = []
  const diagnostic: ChatRuntimeDiagnostic[] = []
  const provider = createOpenAICompatibleProvider({ baseUrl: 'https://offline.invalid', apiKey: 'test', model: 'test',
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init!.body as string))
      const round = requests.length
      const message = round <= replies ? { content: null, tool_calls: [{ id: `call_${round}`, type: 'function',
        function: { name: 'search', arguments: '{"query":"private query"}' } }] } : { content: 'final answer' }
      if (streaming) {
        const delta = { ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map(c => ({ ...c, index: 0 })) } : {}) }
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } })
      }
      return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })
    } })
  const run = vi.fn(async () => { if (failTool) throw new Error('private tool error'); return 'private search result' })
  const runtime = createCharacterRuntime({ character: createCharacter({ id: 'a', name: 'A', persona: 'original', capabilities: [] }),
    getChatProvider: () => provider, getTools: () => [{ name: 'search', description: 'search', parameters: {}, run }],
    ...(recall ? { getRecallEvidence: () => '[{"content":"prior quotation"}]' } : {}), diagnostic: r => diagnostic.push(r) })
  return { runtime, run, requests, diagnostic }
}

it.each([false, true])('allows four tool rounds and their final answer with recall=%s', async recall => {
  const f = setup(4, recall, true)
  const turn = await f.runtime.ingest(createUserTextStimulus({ source: 'test', text: 'ordinary new-session question' }))
  expect(turn.status).toBe('completed'); expect(turn.output?.text).toBe('final answer')
  expect(f.run).toHaveBeenCalledTimes(4); expect(f.requests).toHaveLength(5)
  for (let index = 1; index < f.requests.length; index++) {
    const messages = f.requests[index]!.messages
    expect(messages.filter(m => m.role === 'tool')).toHaveLength(index)
    for (let n = 1; n <= index; n++) {
      expect(messages).toContainEqual({ role: 'tool', content: 'private search result', tool_call_id: `call_${n}` })
      expect(messages.some(m => m.role === 'assistant' && m.tool_calls?.[0]?.id === `call_${n}`)).toBe(true)
    }
  }
  expect(f.diagnostic.filter(r => r.type === 'p2-b-request-start')).toHaveLength(5)
  expect(f.diagnostic).toContainEqual(expect.objectContaining({ type: 'context-assembled', recallIncluded: recall }))
})

it.each([false, true])('stops repeated calls before executing an unconsumable fifth round, recall=%s', async recall => {
  const f = setup(5, recall)
  const turn = await f.runtime.ingest(createUserTextStimulus({ source: 'test', text: 'new session' }))
  expect(turn.status).toBe('failed'); expect(turn.error).toBe('Tool loop exceeded the maximum number of rounds')
  expect(f.run).toHaveBeenCalledTimes(4); expect(f.requests).toHaveLength(5)
  expect(f.runtime.history).toEqual([])
  expect(JSON.stringify(f.diagnostic)).not.toMatch(/private query|private search result|prior quotation|call_1/)
})

it('terminates a new-session ordinary reply once, and reports a failed tool with correctly linked feedback', async () => {
  const ordinary = setup(0)
  expect((await ordinary.runtime.ingest(createUserTextStimulus({ source: 'test', text: 'hello' }))).status).toBe('completed')
  expect(ordinary.requests).toHaveLength(1); expect(ordinary.run).not.toHaveBeenCalled()
  const failed = setup(1, false, false, true)
  expect((await failed.runtime.ingest(createUserTextStimulus({ source: 'test', text: 'search' }))).status).toBe('completed')
  expect(failed.requests[1]!.messages).toContainEqual({ role: 'tool', content: 'Error: private tool error', tool_call_id: 'call_1' })
  expect(failed.run).toHaveBeenCalledOnce()
  expect(failed.requests).toHaveLength(2)
  expect(JSON.stringify(failed.diagnostic)).not.toContain('private tool error')
})

it('attaches transient user images for multimodal tools, enforces redirect:error, and marks history stale on next turn', async () => {
  const requests: Array<{ body: { messages: Array<{ role: string; content: unknown; tool_call_id?: string }> }; redirect?: RequestRedirect }> = []
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://offline.invalid', apiKey: 'test', model: 'test', supportsImages: true,
    fetchImpl: async (_url, init) => {
      requests.push({ body: JSON.parse(init!.body as string), redirect: init?.redirect })
      const round = requests.length
      const message = round === 1
        ? { content: null, tool_calls: [{ id: 'call_vis', type: 'function', function: { name: 'inspect_desktop', arguments: '{"mode":"visual"}' } }] }
        : { content: round === 2 ? 'The status light is orange.' : 'Follow-up reply.' }
      return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })
    },
  })
  const lease = new AbortController()
  const runtime = createCharacterRuntime({
    character: createCharacter({ id: 'a', name: 'A', persona: 'Aisling', capabilities: [] }),
    getChatProvider: () => provider,
    getDesktopChatSignal: () => lease.signal,
    getTools: () => [{
      name: 'inspect_desktop', description: 'inspect', parameters: {},
      async run() {
        return {
          content: JSON.stringify({ app: 'Demo', title: 'Monitor', text: 'Preview OK' }),
          images: [{ mimeType: 'image/jpeg', data: jpeg }],
          desktopEvidence: true,
          evidenceKind: 'desktop',
        }
      },
    }],
  })
  const turn1 = await runtime.ingest(createUserTextStimulus({ source: 'test', text: 'What color is the light?' }))
  expect(turn1.status).toBe('completed')
  expect(turn1.evidenceKind).toBe('desktop')
  expect(turn1.activityDerived).toBe(true)
  expect(requests).toHaveLength(2)
  expect(requests[1]!.redirect).toBe('error')
  const round2Messages = requests[1]!.body.messages
  expect(round2Messages.at(-2)).toEqual({ role: 'tool', content: '{"app":"Demo","title":"Monitor","text":"Preview OK"}', tool_call_id: 'call_vis' })
  expect(round2Messages.at(-1)?.role).toBe('user')
  expect(Array.isArray(round2Messages.at(-1)?.content)).toBe(true)
  expect((round2Messages.at(-1)?.content as Array<{ type: string }>).some(part => part.type === 'image_url')).toBe(true)
  // Transient tool & image messages are never persisted to conversation history.
  expect(runtime.history).toHaveLength(2)
  expect(runtime.history[1]?.evidenceKind).toBe('desktop')

  // Next turn structurally marks the prior desktop reply as STALE historical observation.
  await runtime.ingest(createUserTextStimulus({ source: 'test', text: 'What about later?' }))
  const turn2Messages = requests[2]!.body.messages
  expect(turn2Messages.some(m => m.role === 'system' && typeof m.content === 'string' && m.content.includes('Historical desktop observation reply') && m.content.includes('STALE'))).toBe(true)
})

it('enforces fresh tool execution when Round 0 skips a required live-state refresh (E2 structural guard)', async () => {
  const requests: Array<{ messages: Array<{ role: string; content: unknown; tool_call_id?: string }> }> = []
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://offline.invalid', apiKey: 'test', model: 'test',
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init!.body as string))
      const content = requests.length === 1 ? 'Hallucinated Midnight Drive' : 'Now playing Morning Rain.'
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    },
  })
  const getMedia = vi.fn(async () => ({ content: '{"playing":{"title":"Morning Rain"}}', desktopEvidence: true as const, evidenceKind: 'media' as const }))
  const lease = new AbortController()
  const runtime = createCharacterRuntime({
    character: createCharacter({ id: 'a', name: 'A', persona: 'Aisling', capabilities: [] }),
    getChatProvider: () => provider,
    getDesktopChatSignal: () => lease.signal,
    getTools: () => [{ name: 'get_playing_media', description: 'media', parameters: {}, run: getMedia }],
    requiresFreshTool: () => ({ name: 'get_playing_media', args: {} }),
  })
  const turn = await runtime.ingest(createUserTextStimulus({ source: 'test', text: 'Changed track, what is playing now?' }))
  expect(turn.status).toBe('completed')
  expect(turn.output?.text).toBe('Now playing Morning Rain.')
  expect(turn.evidenceKind).toBe('media')
  expect(getMedia).toHaveBeenCalledOnce()
  expect(requests).toHaveLength(2)
  expect(requests[1]!.messages.some(m => m.role === 'tool' && String(m.content).includes('Morning Rain'))).toBe(true)
})
