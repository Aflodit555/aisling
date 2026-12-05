import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createCharacterRuntime, createCharacter, createAutonomousStimulus, createUserTextStimulus, type ChatCompletionRequest, type DesktopActivitySnapshot } from '@aisling/core'
import corpus from './__tests__/fixtures/p2-public-sequences.json'
import { createSituationWorkingState } from './situation-working-state'

afterEach(() => vi.useRealTimers())

// Literal mocks verify scope, bounded retention and prompt assembly, not model semantics.
it.each(corpus.cases)('replays $id through bounded recognition and ordinary input offline', async sequence => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  const s = createSituationWorkingState()
  s.setEnabled(true)
  try {
    const scopes: string[] = []
    for (const observation of sequence.observations) {
      const snapshot: DesktopActivitySnapshot = { capturedAt: Date.now(), sequence: Date.now(), targetHwnd: '123', sourceStamp: 'fixture/123/1:2:3:1', geometry: '96:800:600',
        textFingerprint: createHash('sha256').update(observation.text).digest('hex'),
        focus: { app: 'public-replay', title: observation.refs[0]!.split(':')[0]!, text: observation.text },
        idleSeconds: 0, media: [], mic: [], headphones: '' }
      s.observe(snapshot)
      scopes.push(s.currentScope()!.scope)
      const ticket = s.prepareUpdate(createAutonomousStimulus({ at: Date.now(), candidate: { source: 'foreground', change: 'appeared',
        target: snapshot.focus, snapshot, id: 'candidate', objectId: 'window' } }))
      ticket?.commit({ claims: [{ evidenceId: 'uia-current', quote: observation.text.slice(0, 150) }], retracted: [], unknowns: [] }, snapshot)
      vi.setSystemTime(Date.now() + 1000)
    }
    if (sequence.id === 'S06') {
      expect(scopes[0]).not.toBe(scopes.at(-1))
      expect(JSON.stringify(s.snapshot()!.claims)).not.toContain('main context')
    }
    const requests: ChatCompletionRequest[] = []
    const runtime = createCharacterRuntime({
      character: createCharacter({ id: 'regression', name: 'Aisling', persona: 'Use source evidence only.', capabilities: [] }),
      getSituationContext: stimulus => s.selectContext(stimulus),
      getChatProvider: () => ({ id: 'offline-capture', complete: async request => { requests.push(request); return { text: '' } } }),
    })
    try {
      await runtime.ingest(createUserTextStimulus({ source: 'test', text: '当前页面相对此前有什么进展？' }))
      await runtime.ingest(createUserTextStimulus({ source: 'test', text: 'An unrelated question' }))
      expect(JSON.stringify(requests[0])).toContain('[Short-term understanding]')
      expect(JSON.stringify(requests[1])).not.toContain('[Short-term understanding]')
      expect(JSON.stringify(runtime.history)).not.toContain('[Short-term understanding]')
    }
    finally { runtime.dispose() }
  }
  finally { s.dispose() }
})
