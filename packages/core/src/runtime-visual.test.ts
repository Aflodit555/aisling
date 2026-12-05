import { describe, expect, it } from 'vitest'

import { createCharacter } from './character'
import type { ChatMessage, ChatProvider } from './provider'
import { createCharacterRuntime } from './runtime'
import { createUserTextStimulus, createVisualStimulus } from './stimulus'
import { createOpenAICompatibleProvider } from './providers/openai-compatible-provider'

describe('runtime visual stimulus', () => {
  it('frames the observation as context and replies', async () => {
    let captured: readonly ChatMessage[] = []
    const provider: ChatProvider = {
      id: 'stub',
      async complete(request) {
        captured = request.messages
        return { text: 'I see a cat on a windowsill' }
      },
    }
    const character = createCharacter({ id: 'a', name: 'A', persona: 'p', capabilities: [] })
    const runtime = createCharacterRuntime({ character, createId: () => 't', getChatProvider: () => provider })

    const turn = await runtime.ingest(createVisualStimulus({
      source: 'web',
      observation: 'a cat on a windowsill',
      caption: 'what do you see?',
    }))

    expect(turn.status).toBe('completed')
    expect(turn).toMatchObject({ activityDerived: true, visualDerived: true })
    expect(turn.output).toEqual({ kind: 'text', text: 'I see a cat on a windowsill' })
    expect(captured.some(message => message.role === 'system' && message.content?.includes('a cat on a windowsill'))).toBe(false)
    expect(JSON.parse(captured.find(message => message.role === 'user')!.content!)).toEqual({
      question: 'what do you see?', visualObservation: { source: 'vision-provider', text: 'a cat on a windowsill' },
    })
  })

  it('fails the turn when no chat provider is configured', async () => {
    const character = createCharacter({ id: 'a', name: 'A', persona: 'p', capabilities: [] })
    const runtime = createCharacterRuntime({ character, createId: () => 't', getChatProvider: () => undefined })

    const turn = await runtime.ingest(createVisualStimulus({ source: 'web', observation: 'x' }))

    expect(turn.status).toBe('failed')
  })

  it('places a direct upload beside its caption on each legitimate tool round and only keeps text history', async () => {
    const wires: Array<{ messages: Array<{ role: string; content: unknown }> }> = []
    const provider = createOpenAICompatibleProvider({ baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture', model: 'fixture', supportsImages: true,
      fetchImpl: async (_url, init) => {
        wires.push(JSON.parse(String(init?.body)))
        const delta = wires.length === 1 ? { tool_calls: [{ index: 0, id: 't1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } : { content: 'Found it.' }
        return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: wires.length === 1 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } })
      } })
    const runtime = createCharacterRuntime({ character: createCharacter({ id: 'a', name: 'A', persona: 'p', capabilities: [] }),
      getChatProvider: () => provider, getDesktopChatSignal: () => undefined,
      getTools: () => [{ name: 'lookup', description: 'Lookup', parameters: {}, run: async () => 'source' }] })
    const turn = await runtime.ingest(createVisualStimulus({ source: 'web', observation: '', caption: 'Read this route sign' }), undefined,
      { signal: new AbortController().signal, image: { mimeType: 'image/png', data: Uint8Array.of(137, 80, 78, 71).buffer } })
    expect(turn.output?.text).toBe('Found it.')
    expect(turn).toMatchObject({ activityDerived: true, visualDerived: true })
    expect(wires).toHaveLength(2)
    for (const wire of wires) expect(wire.messages.find(m => m.role === 'user')?.content).toEqual([
      { type: 'text', text: 'Read this route sign' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw==' } },
    ])
    expect(runtime.history.map(m => m.content)).toEqual(['[image] Read this route sign', 'Found it.'])
    expect(runtime.history.some(m => 'images' in m)).toBe(false)
    const followUp = await runtime.ingest(createUserTextStimulus({ source: 'web', text: 'What did that sign say?' }))
    expect(followUp).toMatchObject({ status: 'completed', activityDerived: true, visualDerived: true })
    expect(JSON.stringify(wires[2])).toContain('Found it.')
  })
})
