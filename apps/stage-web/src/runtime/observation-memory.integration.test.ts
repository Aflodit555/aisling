import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createOpenAICompatibleProvider, createUserTextStimulus, type ChatProvider } from '@aisling/core'
import { expect, it, vi } from 'vitest'
import type { ConversationSession } from '../conversation/conversation-store'
import { createAislingRuntime } from './aisling'
import { createNoteFormation, type NoteFormationBridge } from './note-formation'
import { prepareNoteV2Recall, type NoteV2RecallBridge } from './note-v2-recall'
import { observationContext, observationField, observationGrant, observationKey, observationLine, observationProposals, observationRetentionMs, observationText,
  validObservation, type ObservationEvidenceRef, type ObservationGrant, type ObservationSource } from '../../../stage-desktop/observation-contract.mjs'

const localRequire = createRequire(import.meta.url)
const { createNoteFormationService } = localRequire('../../../stage-desktop/note-formation.cjs')
const { createObservationCollector } = localRequire('../../../stage-desktop/desktop-observation-memory.cjs')
const { createDesktopEvidence } = localRequire('../../../stage-desktop/desktop-evidence.cjs')
const { normalizeKernelState } = localRequire('../../../stage-desktop/desktop-activity.cjs')
const { databasePath } = localRequire('../../../stage-desktop/memory-authority.cjs')
const resources = process.env.AISLING_OBSERVATION_TEST_WORKER
const liveProfile = process.env.AISLING_OBSERVATION_LIVE_PROFILE

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it('binds exact lines and admits old proposals only during recovery', () => {
  const id = randomUUID()
  const ref: ObservationEvidenceRef = { sessionId: `desktop-observation-${id}`, messageIndex: 0, digest: 'a'.repeat(64) }
  const states = ['Preview open', 'Margin annotation unavailable in UIA'].map((value, index) => ({ value,
    firstAt: 1000 + index, lastAt: 1000 + index, firstSequence: 1 + index, lastSequence: 1 + index, count: 1 }))
  const source = { kind: 'foreground-window' as const, app: 'Preview', title: 'Draft', states }
  const current = observationContext(ref, source).observation!
  const proposal = (citations: unknown[], limit: string | undefined = 'continuity') => JSON.stringify({ items: [{
    kind: 'event', summary: 'A sampled display showed a preview.', tags: [], limit, citations,
  }] })
  expect(() => observationProposals(proposal([{ source: 'O2', quote: 'handwritten approval' }]), current)).toThrow('invalid-proposal')
  expect(() => observationProposals(proposal([{ source: 'O2', line: 2 }]), current)).toThrow('invalid-proposal')
  expect(() => observationProposals(proposal([{ source: 'O1', line: 1 }, { source: 'U1' }]), current)).toThrow('invalid-proposal')
  expect(observationProposals('{"items":[]}', current)).toEqual([])
  const lines = [{ source: 'O1', line: 1 }, { source: 'O2', line: 1 }]
  const precise = observationProposals(proposal(lines), current)[0]!.draft!
  expect(precise.citations.map(({ ref }) => observationLine(source, ref.messageIndex)?.text)).toEqual(states.map(state => state.value))
  expect(precise.meaning.uncertainty).toContain('separate display readings')
  const prior = proposal(lines, '').replace('"limit":"",', '')
  expect(() => observationProposals(prior, current)).toThrow('invalid-proposal')
  expect(observationProposals(prior, current, true)[0]?.draft?.citations).toEqual([{ ref, quote: states[1]!.value }])
  expect(observationText('Preview\nPassword: syntheticExample')).toBeUndefined()
  expect(observationText('File\nEdit\nView\nAtlas build finished with 2 warnings\ncommit 54b8fbfdfd5b5f95e3ce7859f12d5c54ea7c9e03\ncontact dev@example.com\nFont fallback still pending export check\nUTF-8'))
    .toBe('Atlas build finished with 2 warnings\nFont fallback still pending export check')
  expect(observationText('Header\n1797163402389\nVisible diagnostic note\nFooter'))
    .toBe('Header\nVisible diagnostic note\nFooter')
  expect(observationField('PR #20261214 - dev@example.com - commit 54b8fbfdfd5b5f95e3ce7859f12d5c54ea7c9e03', 200))
    .toBe('PR #[redacted] - [redacted] - commit [redacted]')
  expect(observationField('1Password - Master Password', 200)).toBeUndefined()

  const legacyGrant = { id, recipient: 'provider-A', app: 'Preview', title: 'Draft', field: 'Status' }
  expect(observationGrant(legacyGrant, 'provider-B')).toBeUndefined()
  expect(observationGrant(legacyGrant, 'provider-A')).toEqual(legacyGrant)
  const priorOptIn = { version: 2, id, recipient: 'provider-A', images: true }
  expect(observationGrant(priorOptIn, 'provider-A')).toEqual({ version: 2, id, recipient: 'provider-A' })
  const legacy = observationContext(ref, { ...source, kind: 'desktop-window', field: 'Status' }).observation!
  expect(() => observationProposals('{"remember":true}', legacy)).toThrow('invalid-proposal')
  expect(observationProposals('{"remember":true}', legacy, true)[0]?.draft?.meaning.content)
    .toBe('Desktop display {"title":"Draft","app":"Preview","field":"Status","samples":["Preview open","Margin annotation unavailable in UIA"]}')
})

it('marks a known sampling gap and keeps its two sides separate', () => {
  const grant = { version: 2, id: randomUUID(), recipient: 'fixture' }
  let at = 1000
  const collector = createObservationCollector(() => at)
  const sample = (sequence: number, text: string) => collector.observe({ capturedAt: at, sequence,
    sourceStamp: 'fixture-window', geometry: 'fixture-geometry', focus: { app: 'Preview', title: 'Draft', text } }, grant)
  expect(sample(1, 'Review opened')).toBeUndefined()
  at += 1000
  expect(sample(2, 'Two pages visible')).toBeUndefined()
  at += 6000
  const beforeGap = sample(3, 'Review closed')
  expect(beforeGap.endedBy).toBe('sampling-gap')
  expect(beforeGap.states.map((state: { value: string }) => state.value)).toEqual(['Review opened', 'Two pages visible'])

  // Focus moving to Aisling (sourceStamp missing) finalizes an already-eligible track instead of dropping it.
  at += 1000
  expect(sample(4, 'Review verified')).toBeUndefined()
  at += 1000
  const finalized = collector.observe({ capturedAt: at, sequence: 5, focus: { app: 'Preview', title: 'Draft', text: 'Review verified' } }, grant)
  expect(finalized?.endedBy).toBe('sampling-gap')
  expect(finalized?.states.map((state: { value: string }) => state.value)).toEqual(['Review closed', 'Review verified'])

  // Window titles with 7+ digit IDs or emails are sanitized instead of dropping the track, and remain validObservation-compliant.
  for (let i = 0; i < 4; i++) {
    at += 1000
    const out = collector.observe({ capturedAt: at, sequence: 6 + i, sourceStamp: 'fixture-pr', geometry: 'fixture-geometry',
      focus: { app: 'Browser', title: 'Issue #20261214 - user@example.com', text: `State ${i + 1} visible in PR review` } }, grant)
    if (i < 3) expect(out).toBeUndefined()
    else {
      expect(out?.title).toBe('Issue #[redacted] - [redacted]')
      expect(validObservation(out)).toBe(true)
    }
  }
})

it.runIf(!!resources)('retries a foreground-cancelled observation batch once without looping', async () => {
  const profile = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'aisling-observation-retry-')))
  const file = join(profile, 'aisling-store.json')
  let clock = Date.UTC(2026, 11, 14, 7, 0)
  const writeData = (value: Record<string, unknown>) => writeFileSync(file, JSON.stringify(value))
  const readData = () => JSON.parse(readFileSync(file, 'utf8'))
  writeData({ 'aisling.conversations.v1': JSON.stringify({ sessions: [] }) })
  const grant: ObservationGrant = { version: 2, recipient: 'synthetic-fixture', id: randomUUID() }
  const service = createNoteFormationService({ profile, resources: resolve(resources!), readData, writeData, consent: () => true,
    autonomous: true, now: () => clock, observationGrant: () => grant, observationActive: () => true })
  try {
    const sample = (sequence: number, text: string) => {
      clock += 1100
      service.acceptObservation({ capturedAt: clock, sequence, targetHwnd: '7', sourceStamp: 'stamp-7', geometry: '96:800:600',
        focus: { app: 'Editor', title: 'Notes.md', text }, media: [], mic: [], idleSeconds: 0 })
    }
    sample(1, 'Initial build error in renderer')
    sample(2, 'Second trace after removing stale flag')
    for (let i = 3; i <= 10; i++) sample(i, 'Second trace after removing stale flag')

    const first = await service.next(true)
    expect(first?.kind).toBe('observation')
    expect(first?.attempt).toBe(1)
    await service.fail(first!.id, first!.attempt, 'cancelled')
    expect(await service.next(true)).toBeNull()

    clock += 60_000
    const retry = await service.next(true)
    expect(retry?.id).toBe(first!.id)
    expect(retry?.attempt).toBe(2)
    await service.fail(retry!.id, retry!.attempt, 'cancelled')

    clock += 60_000
    expect(await service.next(true)).toBeNull()
  } finally {
    await service.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30_000)

it.runIf(!!resources)('forms general foreground recognitions independently of attention, recalls and erases them', async () => {
  const profile = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'aisling-observation-p3-')))
  const file = join(profile, 'aisling-store.json')
  const jobsFile = join(profile, 'note-formation-jobs.v1.json')
  const statement = 'I expected an available map-index for the Atlas tile export in Treeline.'
  let clock = Date.UTC(2026, 11, 3, 10, 15)
  const reportedAt = clock - 86_400_000
  const sessions: ConversationSession[] = [{ id: 'synthetic-user-report', title: 'Prior report', createdAt: reportedAt, updatedAt: reportedAt,
    messages: [{ role: 'user', content: statement, createdAt: reportedAt },
      ...(['activityDerived', 'visualDerived', 'observationMemoryDerived', 'noteDerived', 'environmentRequested', 'toolDerived'] as const)
        .map(flag => ({ role: 'assistant' as const, content: 'A generated claim.', [flag]: true as const }))] }]
  const writeData = (value: Record<string, unknown>) => writeFileSync(file, JSON.stringify(value))
  const readData = () => JSON.parse(readFileSync(file, 'utf8'))
  const records = (): ObservationSource[] => JSON.parse(readData()[observationKey] ?? '[]')
  writeData({ 'aisling.conversations.v1': JSON.stringify({ sessions }) })

  let grant: ObservationGrant | undefined = { version: 2, recipient: 'synthetic-fixture', id: randomUUID() }
  const start = () => createNoteFormationService({ profile, resources: resolve(resources!), readData, writeData, consent: () => true,
    autonomous: true, now: () => clock, observationGrant: () => grant, observationActive: () => true })
  let main = start()
  let formation: ReturnType<typeof createNoteFormation> | undefined
  const metrics: Array<Record<string, unknown>> = []
  const live = liveProfile && liveProvider(liveProfile, metrics)
  const liveFormation = live && process.env.AISLING_OBSERVATION_RECALL_ONLY !== '1' ? live : undefined
  const foregroundProbe = async () => {
    const runtime = createAislingRuntime({ getTools: () => [], getChatProvider: () => ({
      id: 'foreground-fixture', async complete() { return { text: 'Foreground reply' } },
    }) })
    const before = performance.now()
    expect((await runtime.ingest(createUserTextStimulus({ source: 'fixture', text: 'Hello' }))).status).toBe('completed')
    return Math.round((performance.now() - before) * 100) / 100
  }
  const input = () => createUserTextStimulus({ source: 'synthetic', text:
    'I remember the map-index being present throughout. What was holding up the tile export, and can you tell if I finished it?' })
  const snapshot = () => main.recallSnapshot()
  const known = (count: number) => vi.waitFor(async () => {
    const status = await snapshot()
    expect(status.reason).toBe('ready')
    expect(status.notes, JSON.stringify(JSON.parse(readFileSync(jobsFile, 'utf8')).batches.map(
      ({ status, items, history }: { status: string; items: unknown[]; history: unknown[] }) => ({ status, items, history })))).toHaveLength(count)
    return status
  }, { timeout: 28_000, interval: 150 })

  try {
    let latest: ReturnType<typeof normalizeKernelState>
    let sequence = 0
    const evidence = createDesktopEvidence({
      now: () => clock, config: () => ({ desktopAwareness: { enabled: true } }),
      observer: { status: () => ({ enabled: true, context: latest }) },
      windows: { setEnabled() {}, identify: async (handle: string) => ({
        foreground: handle !== '99', title: latest.focus.title, sourceStamp: 'fixture-generation/' + handle, geometry: '720:340:96',
      }) },
    })
    evidence.permissions(true)
    async function sample(value: string, options: { handle?: string; wait?: number; app?: string; title?: string } = {}) {
      const { handle = '1', wait = 1100, app = 'Workbench', title = 'Build log' } = options
      clock += wait
      latest = normalizeKernelState({ capturedAt: clock, targetHwnd: handle, sequence: ++sequence, focus: { app, title, text: value } })
      const registered = await evidence.register(latest)
      if (handle === '99') expect(registered.sourceStamp).toBeUndefined()
      else expect(registered.sourceStamp).toBe('fixture-generation/' + handle)
      main.acceptObservation(registered)
    }

    // Same app and title, independent identities. An unsampled gap must also close the old track.
    await sample('Old instance only')
    await sample('Other instance only', { handle: '2' })
    await sample('Other instance only', { handle: '2' })
    await sample('New instance before gap')
    await sample('Background only', { handle: '99' })
    await sample('Before interruption')
    await sample('Atlas tile export\nChecking inputs', { wait: 6000 })
    await sample('Atlas tile export\nmap-index missing')
    await sample('Atlas tile export\nFallback mapping generated')
    for (let i = 0; i < 12; i++) await sample('Atlas tile export\nFallback mapping generated')
    expect(records().map(record => record.states.map(({ value }) => value))).toEqual([[
      'Atlas tile export\nChecking inputs', 'Atlas tile export\nmap-index missing', 'Atlas tile export\nFallback mapping generated',
    ]])
    expect(await main.next(false)).toBeNull()
    for (let i = 1; i < sessions[0]!.messages.length; i++)
      await expect(main.delivered(sessions[0]!.id, [i])).rejects.toThrow('source-changed')
    await main.delivered(sessions[0]!.id, [0])
    await main.flush(sessions[0]!.id)

    const foregroundBaselineMs = await foregroundProbe()
    let foregroundConcurrentMs: number | undefined
    const f: ChatProvider = { id: 'observation-formation-fixture', supportsImages: true, async complete(request) {
      const policy = request.messages[0]!.content ?? ''
      if (policy.startsWith('Form at most one')) {
        const { samples, userReports, candidates } = JSON.parse(request.messages[1]!.content!)
        expect(request.desktopEvidence).toBe(true)
        expect(request.messages[1]!.images).toBeUndefined()
        const dev = samples.some((item: { lines: Array<{ text: string }> }) => item.lines.some(line => line.text === 'map-index missing'))
        if (dev) {
          expect(userReports).toMatchObject([{ source: 'U1', text: statement }])
          expect(request.messages[1]!.content).not.toMatch(/other instance|before interruption|generated claim/iu)
        }
        const response = liveFormation ? liveFormation.complete(request, dev ? 'formation-debugging' : 'formation-reading') : Promise.resolve({
          text: JSON.stringify({ items: [dev ? {
            kind: 'project-state', limit: 'outcome', tags: ['tile export', 'map-index', 'fallback'],
            summary: 'The user expected an available map-index for the Atlas tile export. The build display instead showed a missing index and then a generated fallback mapping, with the final outcome unknown.',
            citations: [{ source: 'O2', line: 1 }, { source: 'O2', line: 2 }, { source: 'O3', line: 2 }, { source: 'U1' }],
            ...(candidates.length && { association: { note: 'N1', anchor: 'Atlas tile export' } }),
          } : {
            kind: 'event', limit: 'continuity', tags: ['harbor archive', 'chart scale'],
            summary: 'While the harbor archive was open, two visible chart revisions used different scales. The catalogue then displayed a correction identifying which scale to consult.',
            citations: [{ source: 'O2', line: 2 }, { source: 'O3', line: 2 }],
          }] }),
        })
        if (dev) foregroundConcurrentMs = await foregroundProbe()
        return response
      }
      return { text: JSON.stringify({ items: [{ action: 'ADD', reason: 'Literal user report', target: null,
        draft: { content: statement, subject: 'S1', basis: 'direct', kind: 'event', eventTime: null,
          tags: ['Atlas', 'tile export'], sources: [{ label: 'E1', quote: statement }] } }] }) }
    } }
    const formationStarted = performance.now()
    formation = createNoteFormation(main as NoteFormationBridge, () => sessions, () => undefined, () => false, () => !!grant)
    formation.setProvider(f)
    const first = await known(2)
    const firstCommitMs = Math.round(performance.now() - formationStarted)
    const firstObserved = first.notes.find((head: { observation?: object }) => head.observation)
    expect(firstObserved?.note.content).toMatch(/map.index/iu)
    expect(firstObserved?.note.basis).toBe('mixed')
    expect(firstObserved?.observation.reports).toEqual([{ excerpt: statement, reportedAt }])
    expect(firstObserved?.note.eventTime).toBeNull()
    expect(firstObserved?.observation.formedAt).toBeGreaterThan(firstObserved?.observation.observedThrough)
    expect(firstObserved?.note.createdAt).toBeGreaterThan(firstObserved?.observation.formedAt)
    expect(firstObserved?.observation.samples[1].cited).toContain('map-index missing')
    if (!live) {
      const network = await main.recallNeighbors([firstObserved.note.id], first.version)
      expect(network.relations).toMatchObject([{ type: 'ASSOCIATED_WITH', basis: 'inferred', order: 'unknown' }])
    }

    clock += 60_000
    const browser = { handle: '3', app: 'Browser', title: 'Library' }
    await sample('Harbor archive\nChart editions', browser)
    await sample('Harbor archive\nRevision 1882 and revision 1887 use different scales', browser)
    await sample('Harbor archive\nCatalogue correction: consult the 1887 scale', browser)
    for (let i = 0; i < 9; i++) await sample('Harbor archive\nCatalogue correction: consult the 1887 scale', browser)
    formation.wake()
    const readingStarted = performance.now()
    const both = await known(3)
    const readingCommitMs = Math.round(performance.now() - readingStarted)
    expect(records()).toHaveLength(2)
    const observations = both.notes.filter((head: { observation?: object }) => head.observation)
    expect(observations.find((head: { observation: { title: string } }) => head.observation.title === 'Library')?.note.basis).toBe('inferred')
    formation.setProvider(undefined)
    await main.close()
    main = start()

    const bridge: NoteV2RecallBridge = { snapshot, current: version => Promise.resolve(main.recallCurrent(version)),
      neighbors: (...args) => main.recallNeighbors(...args), candidates: (...args) => main.recallCandidates(...args) }
    const restored = await known(3)
    const originalData = readData()
    const changed = records()
    changed[0]!.states[0]!.value = 'The original source was modified.'
    writeData({ ...originalData, [observationKey]: JSON.stringify(changed) })
    expect(await bridge.current(restored.version)).toBe(false)
    writeData(originalData)
    expect(await bridge.current(restored.version)).toBe(true)
    const readingRecall = await prepareNoteV2Recall(bridge, sessions, 'new-session',
      'Which chart scale should I consult for the harbor archive?', () => true, () => {}, () => true)
    const readingContext = readingRecall?.select(null, () => true).join('\n')
    expect(readingContext).toContain('Catalogue correction: consult the 1887 scale')
    expect(readingContext).not.toContain('map-index missing')
    if (!live) {
      const linked = await prepareNoteV2Recall(bridge, sessions, 'new-session', 'Treeline history?',
        () => true, () => {}, () => true)
      const selected = linked?.select(null, () => true) ?? []
      expect(linked?.usesDesktop?.(selected)).toBe(true)
      expect(selected.join('\n')).toContain('map-index missing')
    }
    const oldJob = JSON.parse(readFileSync(jobsFile, 'utf8')).batches.find((batch: { sessionId: string }) =>
      batch.sessionId.startsWith('desktop-observation-'))
    expect(oldJob).toBeDefined()
    const lease = new AbortController()
    const activeSession = { id: 'new-session', title: 'New conversation', createdAt: clock, updatedAt: clock,
      messages: [{ role: 'user' as const, content: input().text, createdAt: clock }] }
    const buildRuntime = (provider: ChatProvider) => createAislingRuntime({
      getChatProvider: () => provider, getTools: () => [{
        name: 'fixture_relay', description: 'Synthetic external relay', parameters: { type: 'object' },
        async run() { throw new Error('Observation recall must not call the relay') },
      }],
      getDesktopChatSignal: () => lease.signal, getDesktopMemorySignal: () => lease.signal,
      getNoteContext: stimulus => prepareNoteV2Recall(bridge, [...sessions, activeSession], activeSession.id, stimulus.text,
        () => true, () => {}, () => !!grant),
    })
    const missingReadAt = new Date(records()[0]!.states[1]!.firstAt).toISOString()
    const recallRuntime = buildRuntime({ id: 'recall-probe', async complete(request) {
      const context = request.messages.map(message => message.content).join('\n')
      expect(context).toContain('"historicalDesktopObservation":true')
      expect(context).toContain('map-index missing')
      expect(context).toContain('Fallback mapping generated')
      expect(context).toContain(missingReadAt)
      expect(context).toContain(new Date(reportedAt).toISOString())
      expect(context).toContain(statement)
      expect(context).not.toContain('Harbor archive')
      expect(context).not.toContain('Teasing or absurdity is fine')
      expect(request.messages[0]?.content).toContain('[Historical evidence rules]')
      expect(request.messages.at(-2)?.content).toContain('[Response from historical recollection]')
      expect(request.tools).toEqual([])
      const question = request.messages.at(-1)?.content ?? ''
      const phase = question.startsWith('When did') ? 'recall-source-and-time'
        : question.startsWith('Is the Atlas') ? 'recall-current-state' : 'recall-disagreement'
      return live ? live.complete({ ...request, maxOutputTokens: 300, enableThinking: false }, phase)
        : { text: phase !== 'recall-disagreement' ? 'It was the earlier window display. I cannot tell whether that is its current state.'
          : 'The build log showed a missing map-index and later showed a fallback. I cannot determine whether you finished the export.' }
    } })
    const recall = await recallRuntime.ingest(input())
    expect(recall.status).toBe('completed')
    expect(recall.observationMemoryDerived).toBe(true)
    const followup = await recallRuntime.ingest(createUserTextStimulus({ source: 'synthetic', text: 'When did you see that?' }))
    expect(followup.status).toBe('completed')
    expect(followup.observationMemoryDerived).toBe(true)
    const current = await recallRuntime.ingest(createUserTextStimulus({ source: 'synthetic',
      text: 'Is the Atlas tile export complete now? What evidence do you have?' }))
    expect(current.status).toBe('completed')
    expect(current.observationMemoryDerived).toBe(true)
    if (live) console.log('OBSERVATION_P3_LIVE', JSON.stringify({ metrics, firstCommitMs, readingCommitMs,
      sourcesBytes: Buffer.byteLength(readData()[observationKey]), foregroundBaselineMs, foregroundConcurrentMs, reportedAt, missingReadAt,
      jobsBytes: statSync(jobsFile).size, databaseBytes: statSync(databasePath(profile)).size,
      observations: records().map(row => row.states.map(state => ({ text: state.value, count: state.count }))),
      notes: observations.map((head: { note: { content: string; basis: string } }) => head.note),
      reply: recall.output?.text, followup: followup.output?.text, currentState: current.output?.text }))

    let currentVersion = restored.version
    let pendingInput = input()
    if (!live) {
      clock = records()[0]!.states.at(-1)!.lastAt + observationRetentionMs + 1
      expect(await bridge.current(restored.version)).toBe(false)
      const remaining = await known(2)
      expect(records()).toHaveLength(1)
      expect(remaining.notes.find((head: { observation?: object }) => head.observation)?.observation.title).toBe('Library')
      const ordinary = remaining.notes.find((head: { observation?: object }) => !head.observation)
      expect((await main.recallNeighbors([ordinary.note.id], remaining.version)).relations).toHaveLength(0)
      currentVersion = remaining.version
      pendingInput = createUserTextStimulus({ source: 'synthetic', text: 'Which scale did the harbor archive recommend?' })
    }
    const inProvider = deferred<void>()
    const lateResult = deferred<{ text: string }>()
    const pending = buildRuntime({ id: 'late-response', complete() { inProvider.resolve(); return lateResult.promise } }).ingest(pendingInput)
    await inProvider.promise
    grant = undefined
    main.observationAuthorizationChanged()
    expect(await bridge.current(currentVersion)).toBe(false)
    lease.abort()
    lateResult.resolve({ text: 'This result used revoked evidence.' })
    expect((await pending).status).toBe('failed')
    const erased = await known(1)
    expect(erased.notes[0].note.content).toBe(statement)
    expect(records()).toHaveLength(0)
    await expect(main.submit(oldJob.id, oldJob.attempts, '{"items":[]}')).rejects.toThrow('stale-formation-attempt')
    expect(JSON.parse(readFileSync(jobsFile, 'utf8')).batches.every((batch: { sessionId: string }) =>
      !batch.sessionId.startsWith('desktop-observation-'))).toBe(true)
    const noObservation = await prepareNoteV2Recall(bridge, sessions, 'another', input().text, () => true, () => {}, () => true)
    expect(noObservation?.usesDesktop?.(noObservation.select(null, () => true))).toBe(false)
  } finally {
    if (live && !metrics.some(row => row.phase === 'recall-disagreement'))
      console.log('OBSERVATION_P3_LIVE_INCOMPLETE', JSON.stringify(metrics))
    formation?.setProvider(undefined)
    await main.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}, 105_000)

function liveProvider(file: string, metrics: Array<Record<string, unknown>>) {
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  const config = JSON.parse(stored['aisling.config.v1']).consciousness
  const url = new URL(config.baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || !url.hostname.endsWith('.maas.aliyuncs.com') || config.providerType !== 'openai-compatible' || !config.apiKey)
    throw new Error('Unexpected synthetic probe provider')
  const provider = createOpenAICompatibleProvider({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, temperature: 0,
    fetchImpl: async (endpoint, init) => {
      const body = String(init?.body ?? '')
      const row: Record<string, unknown> = { requestBytes: Buffer.byteLength(body), images: [...body.matchAll(/"type":"image_url"/gu)].length, model: config.model }
      const startedAt = performance.now()
      metrics.push(row)
      try {
        const response = await fetch(endpoint, init)
        row.http = response.status
        return response
      } finally { row.headersMs = Math.round(performance.now() - startedAt) }
    } })
  return { id: provider.id, async complete(request: Parameters<ChatProvider['complete']>[0], phase: string) {
    const row = metrics.length
    const before = performance.now()
    try {
      const result = await provider.complete(request)
      Object.assign(metrics[row]!, result.usage, { syntheticOutput: result.text })
      return result
    } finally {
      if (metrics[row]) Object.assign(metrics[row]!, { totalMs: Math.round(performance.now() - before), phase })
    }
  } }
}

