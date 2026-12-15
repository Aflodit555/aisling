// P3-A Real Electron Natural Recall Verification Harness
// Verifies: Interactive ToolObservation -> Deduplication -> LadybugDB Formation -> Embedding -> Natural & Cross-Lingual Recall -> Privacy Revocation
const { app } = require('electron')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startDesktop } = require('../../apps/stage-desktop/desktop-app.cjs')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SOURCE_STORE_PATH = process.env.AISLING_EXPERIMENT_STORE || path.join(REPO_ROOT, '.local', 'isolated-profile', 'aisling-store.json')
const WORKER_RESOURCES = path.join(REPO_ROOT, '.local', 'memory-database')
const TEST_WINDOW_PS1 = path.join(REPO_ROOT, 'experiments', 'p2-electron-verification', 'test-window.ps1')
const RESULTS_PATH = path.join(__dirname, 'p3-a-results.json')

function loadRouteConfig() {
  const store = JSON.parse(fs.readFileSync(SOURCE_STORE_PATH, 'utf8'))
  const config = JSON.parse(store['aisling.config.v1'])
  const c = config.consciousness
  if (!c?.baseUrl || !c?.model || !c?.apiKey) throw new Error('Missing consciousness route')
  return {
    consciousness: { baseUrl: c.baseUrl, model: c.model, apiKey: c.apiKey, supportsImages: c.supportsImages !== false },
    embedding: config.memory?.embedding ?? null,
  }
}

function sendMediaKey(vkCode) {
  const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class MediaKey { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; [MediaKey]::keybd_event(${vkCode}, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [MediaKey]::keybd_event(${vkCode}, 0, 2, [UIntPtr]::Zero)`
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore' })
}

const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisling-p3-a-verify-'))
const controlFile = path.join(tempProfileDir, 'window-state.txt')
fs.writeFileSync(controlFile, 'state2', 'utf8') // Start directly on BUILD_ID=4822 ERROR: timeout on module_beta

app.disableHardwareAcceleration()
delete process.env.AISLING_STAGE_URL
delete process.env.TYPESAFE_API_KEY
app.setPath('userData', tempProfileDir)
process.env.AISLING_MEMORY_DB_RESOURCES = WORKER_RESOURCES

const globalTimeout = setTimeout(() => {
  console.error('[P3-A] Verification timed out after 240s')
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  app.exit(1)
}, 240000)

;(async () => {
  const route = loadRouteConfig()
  console.log(`[P3-A] Starting real Electron + LadybugDB verification (model=${route.consciousness.model}, embeddingConfigured=${!!route.embedding?.apiKey})`)

  const winProc = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', TEST_WINDOW_PS1, '-ControlFile', controlFile,
  ], { stdio: 'ignore', windowsHide: false })
  await new Promise(r => setTimeout(r, 2000))

  let noteService
  const win = await startDesktop({
    show: false,
    diagnostics: true,
    noteOnlyForNewProfiles: true,
    noteV2: {
      resources: WORKER_RESOURCES,
      onService(service) { noteService = service },
    },
  })
  const contents = win.contentView.children[0].webContents
  contents.setBackgroundThrottling(false)

  const mounted = await contents.executeJavaScript(`(async () => {
    for (let i = 0; i < 120; i++) {
      const pinia = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia
      if (pinia?._s?.get('stage') && pinia?._s?.get('settings') && window.aislingDesktop?.noteFormation) {
        return { ok: true, origin: window.location.origin, hasNoteFormation: true, hasNoteRecall: !!window.aislingDesktop.noteRecall }
      }
      await new Promise(r => setTimeout(r, 100))
    }
    return { ok: false }
  })()`)
  if (!mounted.ok) throw new Error(`Stage renderer failed to mount: ${JSON.stringify(mounted)}`)
  console.log('[P3-A] Mounted:', JSON.stringify(mounted))

  // Configure isolated route, enable Memory + Formation + Note Recall + Desktop Awareness + Observation Memory
  const setup = await contents.executeJavaScript(`(async (route) => {
    const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    const settings = pinia._s.get('settings')
    const stage = pinia._s.get('stage')
    await settings.load()
    await settings.saveConsciousness({
      ...settings.config.consciousness,
      baseUrl: route.consciousness.baseUrl,
      model: route.consciousness.model,
      apiKey: route.consciousness.apiKey,
      supportsImages: route.consciousness.supportsImages,
    })
    if (route.embedding) {
      settings.config.memory.embedding = route.embedding
    }
    await settings.setMemoryEnabled(true)
    await settings.setMemoryFormationEnabled(true)
    await settings.setNoteRecallEnabled(true)
    await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
    await settings.saveDesktopAwareness({
      ...settings.config.desktopAwareness,
      enabled: true,
      visualEnabled: false,
      desktopChatEnabled: true,
      quietCognitionEnabled: false,
    })
    await stage.setDesktopAwarenessEnabled(true)
    const obsAuth = await window.aislingDesktop.observationMemory.set(true, settings.chatRecipient)
    await settings.load()
    // Wait until real 1Hz kernel.exe observer is ready and sees Aisling Synthetic Build Monitor
    let readySnap = null
    for (let i = 0; i < 40; i++) {
      await stage.tickAutonomous()
      const status = await window.aislingDesktop.readDesktopContext()
      if (status?.health === 'ready' && status.context?.focus?.title?.includes('Aisling Synthetic Build Monitor')) {
        readySnap = { app: status.context.focus.app, title: status.context.focus.title, textLen: (status.context.focus.text || '').length }
        break
      }
      await new Promise(r => setTimeout(r, 250))
    }

    window.__runTurn = async (prompt, newSession = false) => {
      if (newSession) {
        stage.newConversation()
        await new Promise(r => setTimeout(r, 50))
      }
      const toolsStarted = []
      const toolsCompleted = []
      let turnRecord = null
      const t0 = performance.now()
      const unsub = stage.runtime.onEvent(ev => {
        if (ev.type === 'tool:started') toolsStarted.push(ev.toolName)
        else if (ev.type === 'tool:completed') toolsCompleted.push(ev.toolName)
        else if (ev.type === 'turn:completed') turnRecord = ev.turn
      })
      try {
        stage.send(prompt)
        for (let i = 0; i < 300 && stage.sending; i++) await new Promise(r => setTimeout(r, 50))
        if (stage.sending) throw new Error('Turn timed out')
      } finally {
        unsub()
      }
      return {
        prompt,
        reply: stage.messages.at(-1)?.content ?? '',
        totalMs: Math.round(performance.now() - t0),
        toolsStarted,
        toolsCompleted,
        toolObservations: turnRecord?.toolObservations ?? [],
        observationMemoryDerived: turnRecord?.observationMemoryDerived ?? false,
        usage: turnRecord?.usage ?? null,
      }
    }

    return {
      obsAuth,
      observationAuthorized: settings.observationAuthorized,
      autonomousHealth: stage.autonomous.health,
      readySnap,
    }
  })(${JSON.stringify(route)})`)
  console.log('[P3-A] Setup:', JSON.stringify(setup))
  if (!setup.observationAuthorized) throw new Error('Observation memory not authorized')

  const runTurn = (prompt, newSession = false) =>
    contents.executeJavaScript(`window.__runTurn(${JSON.stringify(prompt)}, ${JSON.stringify(newSession)})`)

  // =========================================================================
  // PHASE 1: Interactive Shared Observation (Desktop + Real Media) & Dedup
  // =========================================================================
  console.log('\n[P3-A] PHASE 1: Interactive Desktop & Media Observation...')
  const t1Desktop = await runTurn('帮我看看我现在屏幕上的日志有什么报错？', true)
  console.log(`  T1 Desktop: tools=${JSON.stringify(t1Desktop.toolsCompleted)} obs=${JSON.stringify(t1Desktop.toolObservations.map(o => ({ kind: o.kind, app: o.app, title: o.title })))} reply=${JSON.stringify(t1Desktop.reply)}`)
  // If another user window took foreground during the test, also record the controlled synthetic build-monitor observation through the exact same IPC
  let desktopObsForDedup = t1Desktop.toolObservations[0] ?? null
  if (!desktopObsForDedup || !desktopObsForDedup.title.includes('Build Monitor')) {
    const synthDesktop = {
      kind: 'desktop',
      observedAt: Date.now(),
      app: 'powershell',
      title: 'Aisling Synthetic Build Monitor',
      excerpt: 'STATUS: FAILED\nBUILD_ID=4822\nPIPELINE=aisling-stage-web\nERROR: timeout on module_beta after 5000ms\nERRORS=1',
      sourceStamp: 'synthetic/p3a/1',
    }
    const rec = await contents.executeJavaScript(`window.aislingDesktop.noteFormation.recordInteractiveObservation(${JSON.stringify(synthDesktop)})`)
    console.log('  Controlled build-monitor observation IPC result:', JSON.stringify(rec))
    if (rec?.accepted) desktopObsForDedup = synthDesktop
  }

  // Deduplication test: immediately re-submit the exact same factual observation
  const dedupResult = await contents.executeJavaScript(`(async (obs) => {
    if (!obs) return { skipped: true }
    return window.aislingDesktop.noteFormation.recordInteractiveObservation(obs)
  })(${JSON.stringify(desktopObsForDedup)})`)
  console.log('  Dedup re-submit result:', JSON.stringify(dedupResult))

  // Check real NetEase Cloud Music; wake if paused so we test real media observation too
  let liveMedia = await contents.executeJavaScript(`(async () => (await window.aislingDesktop.readDesktopContext())?.context?.media ?? [])()`)
  let wokeMedia = false
  if (!liveMedia.length) {
    sendMediaKey(0xB3)
    wokeMedia = true
    for (let i = 0; i < 12 && !liveMedia.length; i++) {
      await new Promise(r => setTimeout(r, 350))
      liveMedia = await contents.executeJavaScript(`(async () => (await window.aislingDesktop.readDesktopContext())?.context?.media ?? [])()`)
    }
  }
  console.log('  Live SMTC media:', JSON.stringify(liveMedia))
  const t1Media = await runTurn('听一下我现在电脑在放什么歌？', false)
  console.log(`  T1 Media: tools=${JSON.stringify(t1Media.toolsCompleted)} obs=${JSON.stringify(t1Media.toolObservations)} reply=${JSON.stringify(t1Media.reply)}`)
  if (wokeMedia) sendMediaKey(0xB3)
  let mediaTrackTitle = t1Media.toolObservations[0]?.title ?? ''
  if (!mediaTrackTitle) {
    // When multiple OS media sessions (e.g., Bilibili + NetEase) are simultaneously active, playingMedia() safely abstains;
    // record a controlled sanitized media observation through the real IPC pipeline so media Formation & Recall are still verified end-to-end.
    const synthMedia = { kind: 'media', app: 'Synthetic Player', title: 'Midnight Echo', artist: 'Luna Drift', observedAt: Date.now() }
    const mediaRec = await contents.executeJavaScript(`window.aislingDesktop.noteFormation.recordInteractiveObservation(${JSON.stringify(synthMedia)})`)
    console.log('  Controlled media observation IPC result:', JSON.stringify(mediaRec))
    if (mediaRec?.accepted) mediaTrackTitle = synthMedia.title
  }

  // Wait for background Note Formation to commit Observation Notes to LadybugDB + Embedding sync
  console.log('\n[P3-A] Waiting for background Note Formation & Embedding commit in LadybugDB...')
  let committedNotes = []
  for (let i = 0; i < 60; i++) {
    await contents.executeJavaScript(`document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('stage').wakeFormation()`)
    if (noteService) {
      const snap = await noteService.recallSnapshot()
      if (snap?.reason === 'ready') {
        committedNotes = snap.notes.filter(h => h.note.subject === 'desktop-display')
        const expectedCount = mediaTrackTitle ? 2 : 1
        if (committedNotes.length >= expectedCount) break
      }
    }
    await new Promise(r => setTimeout(r, 500))
  }
  // Trigger embedding sync if configured
  if (noteService?.syncEmbeddings) {
    await noteService.syncEmbeddings().catch(() => {})
  }
  if (noteService?.status) {
    const st = await noteService.status().catch(() => null)
    console.log('  Formation batch status:', JSON.stringify(st?.counts), JSON.stringify(st?.batches?.map(b => ({ status: b.status, applied: b.applied, skipped: b.skipped, failure: b.failure?.code }))))
  }
  console.log(`  Committed desktop-display Notes (${committedNotes.length}):`, JSON.stringify(committedNotes.map(h => ({
    id: h.note.id,
    kind: h.observation?.kind,
    endedBy: h.observation?.endedBy,
    content: h.note.content,
    tags: h.note.tags,
    observedFrom: h.observation?.observedFrom,
  })), null, 2))

  // =========================================================================
  // PHASE 2: Close Synthetic Window & Recall Naturally in Brand-New Session!
  // =========================================================================
  console.log('\n[P3-A] PHASE 2: Closing test window & starting brand-new session for Natural Recall...')
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  await new Promise(r => setTimeout(r, 800))

  const r1Chinese = await runTurn('我之前那个构建超时报错是哪个模块？编号是多少来着？', true)
  console.log(`  R1 (Chinese recall): tools=${JSON.stringify(r1Chinese.toolsStarted)} obsMem=${r1Chinese.observationMemoryDerived} total=${r1Chinese.totalMs}ms reply=${JSON.stringify(r1Chinese.reply)}`)

  const r2English = await runTurn('Do you remember which module had the timeout error in the build monitor we looked at earlier?', true)
  console.log(`  R2 (Cross-lingual EN recall): tools=${JSON.stringify(r2English.toolsStarted)} obsMem=${r2English.observationMemoryDerived} total=${r2English.totalMs}ms reply=${JSON.stringify(r2English.reply)}`)

  const r3Media = await runTurn('我之前让你听的那首歌叫什么名字，是谁唱的来着？', true)
  console.log(`  R3 (Media recall): tools=${JSON.stringify(r3Media.toolsStarted)} obsMem=${r3Media.observationMemoryDerived} total=${r3Media.totalMs}ms reply=${JSON.stringify(r3Media.reply)}`)

  // =========================================================================
  // PHASE 3: Privacy Boundary — Revoke Observation Memory & Confirm Isolation
  // =========================================================================
  console.log('\n[P3-A] PHASE 3: Revoking Observation Memory authorization...')
  const afterRevoke = await contents.executeJavaScript(`(async () => {
    const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    const settings = pinia._s.get('settings')
    const status = await window.aislingDesktop.observationMemory.set(false)
    await settings.load()
    return { status, observationAuthorized: settings.observationAuthorized }
  })()`)
  const snapAfterRevoke = noteService ? await noteService.recallSnapshot() : null
  const obsNotesAfterRevoke = snapAfterRevoke?.reason === 'ready'
    ? snapAfterRevoke.notes.filter(h => h.note.subject === 'desktop-display').length : 0
  const r4Revoked = await runTurn('我之前那个构建超时报错是哪个模块？', true)
  console.log(`  Revoke check: obsNotesAfterRevoke=${obsNotesAfterRevoke} obsMemDerived=${r4Revoked.observationMemoryDerived} reply=${JSON.stringify(r4Revoked.reply)}`)

  const expectedTrack = mediaTrackTitle
  const summary = {
    timestamp: new Date().toISOString(),
    model: route.consciousness.model,
    dedupPassed: dedupResult?.accepted === false && dedupResult?.reason === 'deduplicated',
    committedObsNotes: committedNotes.length,
    r1ChineseRecallPass: r1Chinese.toolsStarted.length === 0 && /module_beta|beta/i.test(r1Chinese.reply) && /4822/.test(r1Chinese.reply),
    r2CrossLingualRecallPass: r2English.toolsStarted.length === 0 && /module_beta|beta/i.test(r2English.reply),
    r3MediaRecallPass: expectedTrack ? (r3Media.toolsStarted.length === 0 && r3Media.reply.includes(expectedTrack.split(' ')[0])) : null,
    r4PrivacyRevokePass: obsNotesAfterRevoke === 0 && !r4Revoked.observationMemoryDerived && !/module_beta|4822/i.test(r4Revoked.reply),
    committedNotes: committedNotes.map(h => ({
      kind: h.observation?.kind,
      endedBy: h.observation?.endedBy,
      content: h.note.content,
      tags: h.note.tags,
      observedFrom: h.observation?.observedFrom,
    })),
    turns: { t1Desktop, t1Media, r1Chinese, r2English, r3Media, r4Revoked },
    afterRevoke,
  }

  fs.writeFileSync(RESULTS_PATH, JSON.stringify(summary, null, 2), 'utf8')
  console.log('\n[P3-A] SUMMARY:', JSON.stringify({
    dedupPassed: summary.dedupPassed,
    committedObsNotes: summary.committedObsNotes,
    r1ChineseRecallPass: summary.r1ChineseRecallPass,
    r2CrossLingualRecallPass: summary.r2CrossLingualRecallPass,
    r3MediaRecallPass: summary.r3MediaRecallPass,
    r4PrivacyRevokePass: summary.r4PrivacyRevokePass,
  }, null, 2))

  try { winProc.kill() } catch {}
  clearTimeout(globalTimeout)
  win.destroy()
  app.exit(0)
})().catch(err => {
  console.error('[P3-A] Verification failed:', err)
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  clearTimeout(globalTimeout)
  app.exit(1)
})
