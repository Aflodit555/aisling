const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const judgeModule = require('./desktop-judge.cjs')
const { version: agreementVersion } = require('./desktop-awareness-policy.json')
const consent = () => ({ agreed: true, version: agreementVersion, acceptedAt: Date.now(), recipient: '' })

// Exercise the real main/preload code with memory-only filesystem, Electron
// and HTTP substitutes: no native capture, GUI, files or paid model requests.
function fixture(enabled = false, replyText = false, authorized = true) {
  const lines = [], handles = new Map(), listeners = new Map(), requests = [], appDetails = [], healthEvents = []
  let directories = 0, streams = 0, streamError, timeOffset = 0
  let visualEnabled = false, configSaved, respond, configReads = 0, kernelWait, identityWait
  const awareness = { enabled: true, jevApiKey: 'private-key', visualEnabled: false, consent: authorized ? consent() : undefined }
  const visualTargets = []
  const context = { capturedAt: 1000, targetHwnd: '123', sequence: 1,
    focus: { app: 'chrome', title: 'Private article', text: 'Private screen text' }, textFingerprint: 'a'.repeat(64),
    media: [], mic: [], idleSeconds: 0 }
  const mainFrame = { url: 'http://localhost:5174' }
  const contents = { mainFrame,isDestroyed:()=>false,send(channel, status){ if (channel === 'aisling:desktop-awareness:status') healthEvents.push(status) } }
  const image = { resize: () => image }
  const electron = {
    app: { whenReady: async () => {}, on: (name, fn) => listeners.set(name, fn), requestSingleInstanceLock: () => true, quit() {},
      getPath:()=>path.resolve('synthetic-user-data'), getAppPath: () => __dirname, getVersion:()=>require('./package.json').version },
    Tray: class { setToolTip() {} on() {} },
    nativeImage: { createFromPath: () => image }, nativeTheme: { shouldUseDarkColors: false }, screen: { on: () => {} },
    BaseWindow: class { setAppDetails(details) { appDetails.push(details) } },
    WebContentsView: class {
      webContents = contents
      setBackgroundColor() { throw new Error('fixture stops before creating a real window') }
    },
    ipcMain: { handle: (name, handler) => handles.set(name, handler), on: (name, handler) => listeners.set(name, handler) },
  }
  const module = { exports: {} }
  const env = { AISLING_DESKTOP_DIAGNOSTICS: enabled ? '1' : '0', AISLING_DESKTOP_DIAGNOSTICS_REPLY_TEXT: replyText ? '1' : '0',
    AISLING_WORKSPACE_HEAD: 'a'.repeat(40) }
  vm.runInNewContext(readFileSync(path.join(__dirname, 'desktop-app.cjs'), 'utf8'), {
    module, __dirname, process: { env, platform: 'win32', pid: 123, ppid: 100, cwd: () => __dirname, uptime: () => 1 }, URL, AbortController, clearInterval, setTimeout, clearTimeout,
    console: { log() {}, warn() {} },
    require: name => {
      if (name === 'electron') return electron
      if (name === 'node:fs') return {
        existsSync: () => false,
        mkdirSync: () => { directories++ },
        createWriteStream: () => { streams++; return { on: (_name, callback) => { streamError = callback }, write: line => lines.push(JSON.parse(line)) } },
      }
      if (name === './desktop-activity.cjs') return {
        createDesktopObserver: ({ onStatus }) => {
          let enabled = authorized, health = authorized ? 'ready' : 'disabled'
          const status = () => ({ enabled, health, context: enabled && health === 'ready' ? context : undefined, available: enabled && health === 'ready' })
          return { status, request: async () => {
            if (kernelWait) await kernelWait
            health = 'ready'
            onStatus({ enabled, health, available: true })
            return context
          }, start: () => {
            enabled = true
            health = 'starting'
            onStatus({ enabled, health, available: false })
          }, stop: () => {
            enabled = false
            health = 'disabled'
            onStatus({ enabled, health, available: false })
          } }
        },
      }
      if (name === './desktop-visual.cjs') return { MAX_WINDOW_AGE: 3500, createDesktopVisual: () => ({
        setEnabled: value => visualEnabled = value,
        identify: async hwnd => {
          if (identityWait) await identityWait
          return { foreground: true, title: context.focus.title, sourceStamp: `native/${hwnd}`, geometry: '96:800:600' }
        },
        capture: async hwnd => {
          if (!visualEnabled) return
          visualTargets.push(hwnd)
          return { targetHwnd: hwnd, capturedAt: Date.now(), title: context.focus.title, jpeg: 'synthetic image',
            sourceStamp: `native/${hwnd}`, geometry: '96:800:600' }
        },
      }) }
      if (name === './desktop-protocol.cjs') return { registerStageScheme() {}, registerStageProtocol() {} }
      if (name === './desktop-evidence.cjs') return {
        createDesktopEvidence: options => require('./desktop-evidence.cjs').createDesktopEvidence({ ...options, now: () => Date.now() + timeOffset }),
      }
      if (name === './desktop-store.cjs') return { registerStorageIpc(_trusted, notify) { configSaved = notify },
        configureMemoryLifecycle(){},readDesktopData:()=>({}),writeDesktopData(){},readStoredConfig: () => { configReads++; return { desktopAwareness: awareness } } }
      if (name === './memory-authority.cjs') return { canStartNoteV2: () => true, readMigration: () => undefined }
      if (name === './note-formation.cjs') return { createNoteFormationService: () => ({ privacy: {}, recover: async () => {}, configureMirror: async () => {}, close: async () => {}, observationAuthorizationChanged() {}, resetObservation() {}, acceptObservation() {} }) }
      if (name === './desktop-judge.cjs') return { ...judgeModule, createTypeSafeJudge: () => judgeModule.createTypeSafeJudge({ fetchImpl: async (_url, options) => {
        requests.push(JSON.parse(options.body))
        if (respond) return respond(options.signal)
        return new Response(JSON.stringify({ answers: { emotion: { type: 'choice', choice: 'joy', confidence: 0.9 }, intensity: { type: 'score', score: 1 } } }))
      } }) }
      return require(name)
    },
  })
  return { api: module.exports, lines, handles, listeners, requests, context, appDetails, visualTargets, healthEvents,
    advanceTime: ms => { timeOffset += ms },
    configReads: () => configReads,
    hold: phase => {
      let release
      const pending = new Promise(resolve => { release = resolve })
      if (phase === 'kernel') kernelWait = pending
      else identityWait = pending
      return () => {
        if (phase === 'kernel') kernelWait = undefined
        else identityWait = undefined
        release()
      }
    },
    configure: settings => { Object.assign(awareness, settings); configSaved() }, respond: fn => { respond = fn },
    event: { sender: contents, senderFrame: mainFrame }, counters: () => ({ directories, streams }), failStream: () => streamError() }
}

test('Main binds local UIA without a key and aborts only Attention when its own grant changes', async () => {
  const f = fixture()
  await assert.rejects(f.api.startDesktop({ stageUrl: 'http://localhost:5174' }), /fixture stops/)
  const grant = f.handles.get('aisling:desktop-evidence:grant')
  const read = f.handles.get('aisling:desktop-awareness:read')
  const select = f.handles.get('aisling:desktop-attention:select')
  f.context.capturedAt = Date.now()
  f.configure({ attentionEnabled: true, jevApiKey: '' })
  assert.equal(grant(f.event, true).attention, false)
  const { context } = await read(f.event)
  assert.equal(context.sourceStamp, 'native/123')
  const input = { candidates: [{ id: 'c1', source: 'foreground', sourceStamp: context.sourceStamp,
    version: context.textFingerprint, observedAt: context.capturedAt, target: context.focus, frames: [] }] }
  const requestId = '11111111-1111-4111-8111-111111111111'
  assert.equal((await select(f.event, requestId, input)).status, 'unavailable')
  assert.equal(f.requests.length, 0)
  f.configure({ jevApiKey: 'synthetic-key' })
  let finish, signal
  f.respond(value => { signal = value; return new Promise(resolve => { finish = resolve }) })
  const pending = select(f.event, requestId, input)
  f.configure({ desktopChatEnabled: false })
  assert.equal(signal.aborted, false)
  f.configure({ jevApiKey: '' })
  assert.equal(signal.aborted, true)
  finish(new Response(JSON.stringify({ answers: { select: { type: 'choice', choice: 'c1' } } })))
  assert.equal((await pending).status, 'unauthorized')
  assert.equal((await read(f.event)).context.sourceStamp, context.sourceStamp)
})

test('reads permissions three times on the shared sample and rejects a changed local epoch during either wait', async () => {
  const f = fixture()
  await assert.rejects(f.api.startDesktop({ stageUrl: 'http://localhost:5174' }), /fixture stops/)
  const set = f.handles.get('aisling:desktop-awareness:set')
  const read = f.handles.get('aisling:desktop-awareness:read')
  set(f.event, true)
  f.context.capturedAt = Date.now()
  const before = f.configReads()
  assert.equal((await read(f.event)).context.sourceStamp, 'native/123')
  assert.equal(f.configReads() - before, 3)
  for (const phase of ['kernel', 'identity']) {
    const finish = f.hold(phase)
    const started = f.configReads()
    const pending = read(f.event)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.configReads() - started, phase === 'kernel' ? 1 : 2)
    set(f.event, false)
    set(f.event, true)
    finish()
    assert.equal((await pending).available, false)
  }
  f.context.capturedAt = Date.now()
  assert.equal((await read(f.event)).context.sourceStamp, 'native/123')
})

test('Main requires a current agreement before starting and derives the only capture target from fresh UIA', async () => {
  const f = fixture(true, false, false)
  await assert.rejects(f.api.startDesktop({ stageUrl: 'http://localhost:5174' }), /fixture stops/)
  const set = f.handles.get('aisling:desktop-visual:set'), read = f.handles.get('aisling:desktop-visual:read')
  const start = f.handles.get('aisling:desktop-awareness:set')
  assert.throws(() => set({}, true), /Untrusted/)
  f.context.capturedAt = Date.now()
  assert.equal(set(f.event, true), false)
  assert.equal(await read(f.event), undefined)
  f.configure({ visualEnabled: true, backgroundEnabled: true, attentionEnabled: true })
  assert.equal(start(f.event, true).enabled, false)
  assert.equal((await f.handles.get('aisling:desktop-attention:select')(
    f.event, '11111111-1111-4111-8111-111111111111', { candidates: [] })).status, 'unauthorized')
  assert.equal(f.requests.length, 0)
  f.configure({ consent: { ...consent(), version: agreementVersion - 1 } })
  assert.equal(start(f.event, true).enabled, false)
  f.configure({ consent: { ...consent(), recipient: 'changed-route' } })
  assert.equal(start(f.event, true).enabled, false)
  f.configure({ consent: consent() })
  assert.equal(start(f.event, true).enabled, true)
  assert.equal(set(f.event, true), true)
  assert.equal((await f.handles.get('aisling:desktop-awareness:read')(f.event)).available, true)
  assert.equal(await read(f.event, 'arbitrary-window'), undefined)
  assert.equal(await read(f.event, undefined, true), undefined)
  assert.equal((await read(f.event)).targetHwnd, f.context.targetHwnd)
  assert.deepEqual(f.visualTargets, [f.context.targetHwnd])
  assert.equal(f.handles.get('aisling:desktop-evidence:grant')(f.event, true).background, false)
  f.advanceTime(5000)
  assert.equal(await read(f.event), undefined)
  assert.equal(set(f.event, false), false)
  f.context.capturedAt = Date.now()
  assert.equal(await read(f.event), undefined)
  f.api.writeDesktopDiagnostic({ type: 'sample-success', status: 'ready', grid: 'private grid', jpeg: 'private jpeg' })
  assert.equal(f.lines.at(-1).status, 'ready')
  assert.doesNotMatch(JSON.stringify(f.lines), /private/)
  f.configure({ enabled: false })
  assert.equal(start(f.event, true).enabled, false)
})

test('diagnostics default off: no ID arguments, directory, stream or file output even with text flag', () => {
  const f = fixture(false, true)
  f.api.writeDesktopDiagnostic({ type: 'delivery', delivered: true, replyText: 'Private reply' })
  assert.deepEqual(Array.from(f.api.desktopDiagnosticArguments()), [])
  assert.deepEqual(f.counters(), { directories: 0, streams: 0 })
  assert.deepEqual(f.lines, [])
})

test('environment trace accepts only metadata and never writes screen, music or provider secrets', () => {
  const f = fixture(true, true)
  const requestId = '11111111-1111-4111-8111-111111111111'
  f.api.writeDesktopDiagnostic({ type: 'environment-evidence', requestId, goal: 'current-page', status: 'ok', sequence: 17,
    imageMime: 'image/jpeg', imageBytes: 400, imageHash: 'a'.repeat(64), sourceHash: 'b'.repeat(64),
    imageWidth: 24, imageHeight: 16, title: 'Private title', text: 'Private UIA', jpeg: 'Private JPEG', apiKey: 'Private key' })
  f.api.writeDesktopDiagnostic({ type: 'environment-wire', requestId, goal: 'media', status: 'headers-received', httpStatus: 200,
    imageCount: 0, redirectBlocked: true, mediaHash: 'raw private track', artist: 'Private artist', baseUrl: 'https://private.invalid' })
  assert.deepEqual(f.lines.slice(-2).map(row => [row.requestId, row.goal, row.status]), [
    [requestId, 'current-page', 'ok'], [requestId, 'media', 'headers-received'],
  ])
  assert.equal(f.lines.at(-2).imageHash, 'a'.repeat(64))
  assert.equal(f.lines.at(-1).httpStatus, 200)
  assert.doesNotMatch(JSON.stringify(f.lines), /private/i)
  f.api.writeDesktopDiagnostic({ type: 'environment-evidence', requestId, goal: 'current-page',
    phase: 'capture', status: 'failed', reason: 'stale-evidence', error: 'Private native details' })
  f.api.writeDesktopDiagnostic({ type: 'environment-result', requestId, goal: 'current-page',
    phase: 'delivery', status: 'unavailable-replied', replyText: 'Private fallback reply' })
  assert.deepEqual(f.lines.slice(-2).map(({ requestId, phase, status, reason }) => [requestId, phase, status, reason]), [
    [requestId, 'capture', 'failed', 'stale-evidence'], [requestId, 'delivery', 'unavailable-replied', undefined],
  ])
  assert.doesNotMatch(JSON.stringify(f.lines), /private/i)
})

test('retired latency events are ignored while formal diagnostics reject experiment fields', () => {
  const f = fixture(true, true)
  for (const type of ['p2-latency', 'p2-b-http', 'chat-first-text', 'chat-tool-round', 'chat-provider-result'])
    f.api.writeDesktopDiagnostic({ type, at: 100, text: 'private text' })
  assert.deepEqual(f.counters(), { directories: 0, streams: 0 })
  f.api.writeDesktopDiagnostic({ type: 'context-assembled', selectedMessages: 2, recallIncluded: true,
    traceId: '22222222-2222-4222-8222-222222222222', requestBytes: 100, elapsedMs: 20, assemblyMs: 1,
    maxLoopLagMs: 5, firstAfterMemorySwitch: true, thinkingMode: 'disabled', prompt: 'private quotation' })
  assert.equal(f.lines[1].selectedMessages, 2); assert.equal(f.lines[1].recallIncluded, true)
  for (const key of ['traceId', 'requestBytes', 'elapsedMs', 'assemblyMs', 'maxLoopLagMs', 'firstAfterMemorySwitch', 'thinkingMode'])
    assert.equal(f.lines[1][key], undefined)
  assert.doesNotMatch(JSON.stringify(f.lines), /private/)
})

test('local JSONL strips content and accepts only safe reason codes, even with the obsolete flag', () => {
  const f = fixture(true)
  f.api.writeDesktopDiagnostic({ type: 'delivery-accepted', status: 'delivered', reason: 'Private title',
    requestId: '11111111-1111-4111-8111-111111111111', replyText: 'Private reply', prompt: 'Secret prompt', apiKey: 'Secret key',
    snapshot: { title: 'Private title' } })
  assert.equal(f.lines[0].type, 'diagnostics-started')
  assert.deepEqual(f.counters(), { directories: 1, streams: 1 })
  assert.equal(f.lines[1].status, 'delivered')
  assert.equal(f.lines[1].reason, undefined)
  assert.equal(f.lines[1].snapshot, undefined)
  assert.equal(f.lines[1].replyText, undefined)
  assert.equal(f.lines[1].prompt, undefined)
  assert.equal(f.lines[1].apiKey, undefined)
  assert.equal(typeof f.lines[1].at, 'number')
  assert.equal(f.lines[1].sessionId, f.lines[0].sessionId)
  const opted = fixture(true, true)
  opted.api.writeDesktopDiagnostic({ type: 'delivery-accepted', status: 'delivered', replyText: 'x'.repeat(2001) })
  assert.equal(opted.lines[1].replyText, undefined)
})

test('stream failure disables only diagnostic output', () => {
  const f = fixture(true)
  f.api.writeDesktopDiagnostic({ type: 'sample-success' })
  f.failStream()
  assert.doesNotThrow(() => f.api.writeDesktopDiagnostic({ type: 'gate', reason: 'allowed' }))
  assert.equal(f.lines.length, 2)
})

test('P2 uses the existing opt-in sink and accepts only bounded metadata, never content or raw scope', () => {
  const record = { type: 'p2-b-request-start', at: 100, updateId: '11111111-1111-4111-8111-111111111111',
    turnId: '22222222-2222-4222-8222-222222222222', requestId: '22222222-2222-4222-8222-222222222222:0',
    scopeId: '33333333-3333-4333-8333-333333333333', injected: true, revision: 1, contextChars: 120,
    activityObservationQuery: true, situationSelected: true, recognitionAgeMs: 12, aBudgetExhausted: false,
    aCalls: 3, aOutboundRequests: 2, aCommits: 1, bContextRequests: 4,
    aWaitMs: 0, usage: 'unknown', source: 'user-text', reason: 'injected',
    scope: 'Private title with URL token', text: 'Private desktop', prompt: 'Private prompt', replyText: 'Private reply',
    versions: [{ id: 'o1', kind: 'observation', version: 'a'.repeat(64), at: 99, text: 'Private quote' }] }
  const off = fixture(false); off.api.writeDesktopDiagnostic(record)
  assert.deepEqual(off.counters(), { directories: 0, streams: 0 })
  const on = fixture(true, true); on.api.writeDesktopDiagnostic(record)
  assert.equal(on.lines[1].updateId, undefined)
  assert.equal(on.lines[1].revision, 1); assert.equal(on.lines[1].contextChars, 120)
  assert.equal(on.lines[1].activityObservationQuery, true); assert.equal(on.lines[1].situationSelected, true)
  assert.equal(on.lines[1].recognitionAgeMs, undefined); assert.equal(on.lines[1].aBudgetExhausted, undefined)
  assert.equal(on.lines[1].aCalls, undefined); assert.equal(on.lines[1].aOutboundRequests, undefined)
  assert.equal(on.lines[1].aCommits, undefined); assert.equal(on.lines[1].bContextRequests, undefined)
  assert.equal(on.lines[1].aWaitMs, undefined); assert.equal(on.lines[1].usage, undefined)
  assert.equal(JSON.stringify(on.lines).includes('Private'), false)
  assert.equal(on.lines[1].versions, undefined)
  on.api.writeDesktopDiagnostic({ type: 'p2-b-context', reason: 'Private reason', updateId: 'Private ID',
    scopeId: 'Private title', durationMs: Infinity, recognitionAgeMs: 'Private text',
    versions: [{ id: 'Private text', kind: 'observation', version: 'secret', at: 1 }] })
  assert.equal(on.lines[2].reason, undefined); assert.equal(on.lines[2].scopeId, undefined)
  assert.equal(on.lines[2].durationMs, undefined); assert.equal(on.lines[2].versions, undefined)
  assert.equal(on.lines[2].recognitionAgeMs, undefined)
})

test('keeps only activity status and ignores retired A diagnostics', () => {
  const record = { type: 'activity-update', outcome: 'committed', durationMs: 1, revision: 2,
    body: 'Private prompt', quote: 'Private evidence', replyText: 'Private speech' }
  const off = fixture(false); off.api.writeDesktopDiagnostic(record)
  assert.deepEqual(off.lines, [])
  const on = fixture(true, true)
  for (const type of ['p2-a-update-start', 'p2-a-update-end', 'p2-a-settled', 'p2-a-http'])
    on.api.writeDesktopDiagnostic({ ...record, type })
  assert.deepEqual(on.lines, [])
  on.api.writeDesktopDiagnostic(record)
  assert.equal(on.lines[1].status, 'committed')
  assert.equal(on.lines[1].durationMs, undefined); assert.equal(on.lines[1].revision, undefined)
  assert.doesNotMatch(JSON.stringify(on.lines), /Private/)
})

test('Context selection survives the real sink without leaking basis or text', () => {
  const record = { type: 'context-assembled', turnId: '22222222-2222-4222-8222-222222222222',
    source: 'user-text', reason: 'session-window', historyTokens: 4090, requiredTokens: 500,
    selectedMessages: 90, omittedMessages: 200, basisCount: 2, noteIncluded: true, activityDerivedHistoryIncluded: true,
    reflectionCount: 2, reflectionChars: 1000, reflectionTokens: 2000, reflectionRetrievalMs: 1.5, reflectionReason: 'injected',
    text: 'Private reply', app: 'Private app', autonomousContext: { title: 'Private song' }, prompt: 'Private prompt' }
  const off = fixture(false); off.api.writeDesktopDiagnostic(record)
  assert.deepEqual(off.lines, [])
  const on = fixture(true, true); on.api.writeDesktopDiagnostic(record)
  assert.equal(on.lines[1].historyTokens, 4090); assert.equal(on.lines[1].requiredTokens, 500)
  assert.equal(on.lines[1].selectedMessages, 90); assert.equal(on.lines[1].omittedMessages, 200)
  assert.equal(on.lines[1].basisCount, 2)
  assert.equal(on.lines[1].noteIncluded, true); assert.equal(on.lines[1].activityDerivedHistoryIncluded, true)
  assert.equal(on.lines[1].reason, 'session-window')
  assert.equal(on.lines[1].reflectionCount, undefined); assert.equal(on.lines[1].reflectionChars, undefined)
  assert.equal(on.lines[1].reflectionTokens, undefined); assert.equal(on.lines[1].reflectionRetrievalMs, undefined)
  assert.equal(on.lines[1].reflectionReason, undefined)
  on.api.writeDesktopDiagnostic({ ...record, basisCount: -1, reflectionCount: -1, reflectionRetrievalMs: Infinity, reflectionReason: 'Private error' })
  assert.equal(on.lines[2].basisCount, undefined)
  assert.equal(on.lines[2].reflectionCount, undefined); assert.equal(on.lines[2].reflectionRetrievalMs, undefined)
  assert.equal(on.lines[2].reflectionReason, undefined)
  assert.equal(JSON.stringify(on.lines).includes('Private'), false)
})

test('retired diagnostics cannot leak obsolete candidate data, source IDs or content', () => {
  const f = fixture(true)
  f.api.writeDesktopDiagnostic({ type: 'context-assembled', reflectionSelection: [
    { label: 'R1', kind: 'pattern', score: 1.2, matched: 4, eligible: true, reason: 'selected', order: 1,
      chars: 1000, bytes: 2000, reflectionId: 'private-id', content: 'private summary', sourceRefs: ['private-session'] },
    { label: 'R2', kind: 'event', score: 2, matched: 4, eligible: true, reason: 'candidate-budget' },
    { label: 'R3', kind: 'event', score: 2, matched: 4, eligible: false, reason: 'invalid-source' },
    { label: 'private-label', kind: 'event', score: 2, matched: 4, eligible: false, reason: 'relevance' },
    { label: 'R4', kind: 'pattern', score: Infinity, matched: 4, eligible: true, reason: 'selected' },
  ] })
  assert.equal(f.lines[1].reflectionSelection, undefined)
  assert.doesNotMatch(JSON.stringify(f.lines), /private|sourceRefs|content|reflectionId/)
  const off = fixture(false)
  off.api.writeDesktopDiagnostic({ type: 'context-assembled', reflectionSelection: f.lines[1].reflectionSelection })
  assert.deepEqual(off.lines, [])
})

test('removes the autonomous judgment IPC while preserving the genuine Emotion request', async () => {
  const f = fixture(true)
  await assert.rejects(f.api.startDesktop({ stageUrl: 'http://localhost:5174' }), /fixture stops/)
  assert.equal(f.appDetails[0].appId, 'com.aisling.desktop')
  assert.equal(f.appDetails[0].appIconPath, path.join(__dirname, 'assets', 'desktop-mode.ico'))
  assert.equal(f.handles.has('aisling:desktop-awareness:judge'), false)
  const emotion = f.handles.get('aisling:emotion:judge')
  const conversation = [{ speaker: 'aisling', text: 'A public synthetic reply.' }]
  await assert.rejects(emotion({ ...f.event, senderFrame: { url: f.event.senderFrame.url } }, conversation), /Untrusted emotion/)
  assert.deepEqual(await emotion(f.event, conversation), { emotion: 'joy', confidence: 0.9, intensity: 1 / 3 })
  assert.equal(f.requests.length, 1)
  assert.deepEqual(Object.keys(f.requests[0].questions), ['emotion', 'intensity'])
})

test('correlates outbound policy and result without retaining the prompt or undecided speech', () => {
  const f = fixture(true, true)
  const requestId = '11111111-1111-4111-8111-111111111111'
  f.api.writeDesktopDiagnostic({ type: 'chat-fetch', requestId })
  f.api.writeDesktopDiagnostic({ type: 'chat-result', requestId, status: 'deliver', durationMs: 212,
    inputTokens: 400, outputTokens: 20, injected: true, replyText: 'Private undecided speech', prompt: 'Private prompt' })
  assert.equal(f.lines[0].schema, 'desktop-runtime-v2')
  const [, fetch, result] = f.lines
  assert.equal(fetch.requestId, requestId)
  assert.equal(result.requestId, requestId)
  assert.equal(result.status, 'deliver')
  assert.equal(result.durationMs, undefined)
  assert.doesNotMatch(JSON.stringify(f.lines), /Private/)
})

test('sandboxed preload exposes flags and sends diagnostics only when enabled', () => {
  for (const enabled of [false, true]) {
    let bridge
    const sent = []
    vm.runInNewContext(readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
      process: { argv: enabled ? ['--aisling-desktop-diagnostics', '--aisling-desktop-diagnostics-reply-text'] : [] },
      require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value } }, ipcRenderer: { send: (...args) => sent.push(args) } }),
    })
    assert.equal(bridge.judgeDesktopContext, undefined)
    assert.equal(bridge.desktopDiagnostics.enabled, enabled)
    assert.equal(bridge.desktopDiagnostics.replyText, undefined)
    bridge.recordDesktopDiagnostic({ type: 'sample-success' })
    assert.equal(sent.length, enabled ? 1 : 0)
  }
})

test('Main logs actual identity and stored grant metadata, publishes health, and stops before deferred quit', async () => {
  const f = fixture(true)
  await assert.rejects(f.api.startDesktop({ stageUrl: 'http://localhost:5174' }), /fixture stops/)
  assert.equal(f.lines[1].type, 'desktop-runtime-start')
  assert.equal(f.lines[1].appPath, __dirname)
  assert.equal(f.lines[1].gitHead, 'a'.repeat(40))
  assert.match(f.lines[1].configSource, /aisling-store\.json$/)
  f.configure({ enabled: true, visualEnabled: true, attentionEnabled: true, attentionImagesEnabled: true })
  f.context.capturedAt = Date.now()
  const set = f.handles.get('aisling:desktop-awareness:set')
  const read = f.handles.get('aisling:desktop-awareness:read')
  assert.equal(set(f.event, true).health, 'starting')
  assert.equal(f.lines.at(-1).settings.imagesGranted, true)
  assert.equal((await read(f.event)).health, 'ready')
  assert.deepEqual(f.healthEvents.map(event => event.health), ['starting', 'ready'])
  let deferred = false
  f.listeners.get('before-quit')({ preventDefault: () => { deferred = true } })
  assert.equal(deferred, true)
  assert.equal(set(f.event, true).health, 'disabled')
  assert.doesNotMatch(JSON.stringify(f.lines), /private-key|Private article|Private screen text/)
})
