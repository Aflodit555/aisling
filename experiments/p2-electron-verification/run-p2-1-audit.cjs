// P2.1 Real Electron Segmented Latency Audit, Real NetEase Cloud Music E2 Test & Jev Contention Test
const { app } = require('electron')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startDesktop } = require('../../apps/stage-desktop/desktop-app.cjs')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SOURCE_STORE_PATH = process.env.AISLING_EXPERIMENT_STORE || path.join(REPO_ROOT, '.local', 'isolated-profile', 'aisling-store.json')
const RESULTS_PATH = path.join(__dirname, 'p2-1-audit-results.json')
const TEST_WINDOW_PS1 = path.join(__dirname, 'test-window.ps1')

function loadRouteConfig() {
  const store = JSON.parse(fs.readFileSync(SOURCE_STORE_PATH, 'utf8'))
  const config = JSON.parse(store['aisling.config.v1'])
  const c = config.consciousness
  if (!c?.baseUrl || !c?.model || !c?.apiKey) throw new Error('Missing consciousness route in isolated profile')
  return { baseUrl: c.baseUrl, model: c.model, apiKey: c.apiKey, supportsImages: c.supportsImages !== false }
}

function sendMediaKey(vkCode) {
  const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class MediaKey { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; [MediaKey]::keybd_event(${vkCode}, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [MediaKey]::keybd_event(${vkCode}, 0, 2, [UIntPtr]::Zero)`
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore' })
}

function percentile(values, p) {
  const valid = values.filter(v => typeof v === 'number' && Number.isFinite(v))
  if (!valid.length) return null
  const sorted = [...valid].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx])
}

const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisling-p2-1-audit-'))
const controlFile = path.join(tempProfileDir, 'window-state.txt')
fs.writeFileSync(controlFile, 'state1', 'utf8')

app.disableHardwareAcceleration()
delete process.env.AISLING_STAGE_URL
delete process.env.TYPESAFE_API_KEY
app.setPath('userData', tempProfileDir)

const globalTimeout = setTimeout(() => {
  console.error('[P2.1] Audit timed out after 240s')
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  app.exit(1)
}, 240000)

;(async () => {
  const route = loadRouteConfig()
  console.log(`[P2.1] Starting real Electron audit (model=${route.model})`)

  const winProc = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', TEST_WINDOW_PS1, '-ControlFile', controlFile,
  ], { stdio: 'ignore', windowsHide: false })
  await new Promise(resolve => setTimeout(resolve, 2000))

  const win = await startDesktop({ show: false, diagnostics: true })
  const contents = win.contentView.children[0].webContents
  contents.setBackgroundThrottling(false)

  const mounted = await contents.executeJavaScript(`(async () => {
    for (let i = 0; i < 120; i++) {
      const pinia = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia
      if (pinia?._s?.get('stage') && pinia?._s?.get('settings') && window.aislingDesktop?.readDesktopContext) {
        return { ok: true, origin: window.location.origin }
      }
      await new Promise(r => setTimeout(r, 100))
    }
    return { ok: false }
  })()`)
  if (!mounted.ok) throw new Error('Stage renderer failed to mount')

  const setup = await contents.executeJavaScript(`(async (route) => {
    const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    const settings = pinia._s.get('settings')
    const stage = pinia._s.get('stage')
    await settings.load()
    await settings.saveConsciousness({
      ...settings.config.consciousness,
      baseUrl: route.baseUrl,
      model: route.model,
      apiKey: route.apiKey,
      supportsImages: route.supportsImages,
    })
    await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
    await settings.saveDesktopAwareness({
      ...settings.config.desktopAwareness,
      enabled: true,
      visualEnabled: true,
      desktopChatEnabled: true,
      quietCognitionEnabled: false,
    })
    await stage.setDesktopAwarenessEnabled(true)
    await new Promise(r => setTimeout(r, 1500))
    await stage.tickAutonomous()

    // Wrap activeChatProvider.stream to capture exact segmented timing & reasoningChars without changing behavior
    window.__forceEnableThinking = undefined
    const rawProvider = settings.activeChatProvider
    window.__roundLogs = []
    settings.activeChatProvider = {
      ...rawProvider,
      async complete(req) {
        return rawProvider.complete(req)
      },
      async stream(req, onText) {
        const roundStart = performance.now()
        const entry = {
          roundStart,
          messageCount: req.messages.length,
          toolCount: req.tools?.length ?? 0,
          hasImages: req.messages.some(m => m.images?.length > 0),
          enableThinking: window.__forceEnableThinking !== undefined ? window.__forceEnableThinking : req.enableThinking,
          events: {},
          reasoningChars: 0,
          reasoningDeltas: 0,
          contentChars: 0,
          finishReason: null,
          usage: null,
        }
        window.__roundLogs.push(entry)
        const nextReq = {
          ...req,
          ...(window.__forceEnableThinking !== undefined ? { enableThinking: window.__forceEnableThinking } : {}),
          onTiming(rec) {
            req.onTiming?.(rec)
            entry.events[rec.event] = Math.round(performance.now() - roundStart)
            if (typeof rec.reasoningChars === 'number') entry.reasoningChars = Math.max(entry.reasoningChars, rec.reasoningChars)
            if (typeof rec.reasoningDeltaCount === 'number') entry.reasoningDeltas = Math.max(entry.reasoningDeltas, rec.reasoningDeltaCount)
            if (typeof rec.contentChars === 'number') entry.contentChars = Math.max(entry.contentChars, rec.contentChars)
            if (rec.finishReason) entry.finishReason = rec.finishReason
          },
        }
        const res = await rawProvider.stream(nextReq, onText)
        entry.totalRoundMs = Math.round(performance.now() - roundStart)
        entry.toolCalls = res.toolCalls?.map(c => ({ name: c.name, args: c.arguments })) ?? []
        entry.usage = res.usage ?? null
        return res
      },
    }

    // Measure direct local IPC latencies (readDesktopContext & observeDesktopWindow)
    const ipcBench = { readContextMs: [], observeTextMs: [], observeVisualMs: [] }
    for (let i = 0; i < 3; i++) {
      let t = performance.now()
      await window.aislingDesktop.readDesktopContext()
      ipcBench.readContextMs.push(Math.round(performance.now() - t))
      t = performance.now()
      await window.aislingDesktop.observeDesktopWindow(crypto.randomUUID(), false, false)
      ipcBench.observeTextMs.push(Math.round(performance.now() - t))
      t = performance.now()
      await window.aislingDesktop.observeDesktopWindow(crypto.randomUUID(), false, true)
      ipcBench.observeVisualMs.push(Math.round(performance.now() - t))
    }

    window.__runSegmentedTurn = async (prompt, newSession = false) => {
      if (newSession) {
        stage.newConversation()
        await new Promise(r => setTimeout(r, 30))
      }
      const roundOffset = window.__roundLogs.length
      const toolSpans = []
      const activeTools = new Map()
      let firstVisiblePartialMs = null
      let partialCount = 0
      let turnStartedMs = null
      let providerCalledMs = null
      let turnCompletedMs = null
      let turnRecord = null
      const t0 = performance.now()
      const unsub = stage.runtime.onEvent(ev => {
        const dt = Math.round(performance.now() - t0)
        if (ev.type === 'turn:started') turnStartedMs = dt
        else if (ev.type === 'provider:called') providerCalledMs = dt
        else if (ev.type === 'tool:started') activeTools.set(ev.toolCallId, { name: ev.toolName, startMs: dt })
        else if (ev.type === 'tool:completed' || ev.type === 'tool:failed') {
          const item = activeTools.get(ev.toolCallId)
          if (item) {
            toolSpans.push({ name: item.name, startMs: item.startMs, durationMs: dt - item.startMs, failed: ev.type === 'tool:failed', forced: ev.toolCallId.startsWith('fresh_') })
            activeTools.delete(ev.toolCallId)
          }
        }
        else if (ev.type === 'output:partial' && ev.text) {
          partialCount++
          if (firstVisiblePartialMs === null) firstVisiblePartialMs = dt
        }
        else if (ev.type === 'turn:completed') {
          turnCompletedMs = dt
          turnRecord = ev.turn
        }
      })
      try {
        stage.send(prompt)
        for (let i = 0; i < 300 && stage.sending; i++) await new Promise(r => setTimeout(r, 25))
        if (stage.sending) throw new Error('Turn timed out')
      } finally {
        unsub()
      }
      const totalMs = Math.round(performance.now() - t0)
      const rounds = window.__roundLogs.slice(roundOffset).map(r => ({
        messageCount: r.messageCount,
        toolCount: r.toolCount,
        hasImages: r.hasImages,
        enableThinking: r.enableThinking,
        headersMs: r.events['headers-received'] ?? null,
        firstTextMs: r.events['first-text'] ?? null,
        streamEndMs: r.events['stream-end'] ?? r.totalRoundMs,
        totalRoundMs: r.totalRoundMs,
        reasoningChars: r.reasoningChars,
        reasoningDeltas: r.reasoningDeltas,
        contentChars: r.contentChars,
        finishReason: r.finishReason,
        toolCalls: r.toolCalls,
        usage: r.usage,
      }))
      const preRuntimeMs = turnStartedMs ?? 0
      const recallAndCompileMs = (providerCalledMs ?? 0) - preRuntimeMs
      const postDeliveryMs = turnCompletedMs != null ? totalMs - turnCompletedMs : 0
      return {
        prompt,
        reply: stage.messages.at(-1)?.content ?? '',
        totalMs,
        ttftMs: firstVisiblePartialMs,
        partialCount,
        segments: { preRuntimeMs, recallAndCompileMs, toolSpans, postDeliveryMs },
        rounds,
        usage: turnRecord?.usage ?? null,
      }
    }

    return { ipcBench, autonomousHealth: stage.autonomous.health }
  })(${JSON.stringify(route)})`)

  console.log('[P2.1] Direct IPC benchmark:', JSON.stringify(setup.ipcBench))

  const runTurn = (prompt, newSession = false) =>
    contents.executeJavaScript(`window.__runSegmentedTurn(${JSON.stringify(prompt)}, ${JSON.stringify(newSession)})`)

  // =========================================================================
  // PART 1: Segmented Latency Audit (Default enable_thinking vs explicit false)
  // =========================================================================
  console.log('\n[P2.1] PART 1A: Ordinary Chat (default enable_thinking=undefined on qwen3.8-flash)...')
  const ordinaryPrompts = [
    '今天好困啊，完全不想动',
    '晚上吃拉面还是盖浇饭好呢？',
    '你觉得下雨天适合做什么？',
    '给我讲个冷笑话吧',
  ]
  const ordinaryDefault = []
  for (const p of ordinaryPrompts) {
    const r = await runTurn(p, true)
    ordinaryDefault.push(r)
    const r0 = r.rounds[0]
    console.log(`  [default] total=${r.totalMs}ms ttft=${r.ttftMs}ms pre=${r.segments.preRuntimeMs}ms recall+compile=${r.segments.recallAndCompileMs}ms headers=${r0?.headersMs}ms firstText=${r0?.firstTextMs}ms reasoningChars=${r0?.reasoningChars} usage=${JSON.stringify(r.usage)}`)
  }

  console.log('\n[P2.1] PART 1B: Ordinary Chat (enable_thinking=false)...')
  await contents.executeJavaScript(`window.__forceEnableThinking = false`)
  const ordinaryNoThink = []
  for (const p of ordinaryPrompts) {
    const r = await runTurn(p, true)
    ordinaryNoThink.push(r)
    const r0 = r.rounds[0]
    console.log(`  [noThink] total=${r.totalMs}ms ttft=${r.ttftMs}ms pre=${r.segments.preRuntimeMs}ms recall+compile=${r.segments.recallAndCompileMs}ms headers=${r0?.headersMs}ms firstText=${r0?.firstTextMs}ms reasoningChars=${r0?.reasoningChars} usage=${JSON.stringify(r.usage)}`)
  }

  console.log('\n[P2.1] PART 1C: Tool Calling Segmented Breakdown (enable_thinking=false)...')
  const toolDesktopText = await runTurn('我现在屏幕上的日志里 BUILD_ID 是多少？', true)
  console.log(`  [desktop_text] total=${toolDesktopText.totalMs}ms ttft=${toolDesktopText.ttftMs}ms recall+compile=${toolDesktopText.segments.recallAndCompileMs}ms tools=${JSON.stringify(toolDesktopText.segments.toolSpans)} rounds=${JSON.stringify(toolDesktopText.rounds.map(r => ({ headers: r.headersMs, firstText: r.firstTextMs, roundMs: r.totalRoundMs, reason: r.reasoningChars, usage: r.usage })))}`)
  const toolDesktopVisual = await runTurn('看一下我当前窗口上面那个大状态块是什么颜色？', false)
  console.log(`  [desktop_visual] total=${toolDesktopVisual.totalMs}ms ttft=${toolDesktopVisual.ttftMs}ms tools=${JSON.stringify(toolDesktopVisual.segments.toolSpans)} rounds=${JSON.stringify(toolDesktopVisual.rounds.map(r => ({ headers: r.headersMs, firstText: r.firstTextMs, roundMs: r.totalRoundMs, img: r.hasImages, usage: r.usage })))}`)

  // =========================================================================
  // PART 2: Real Windows NetEase Cloud Music Play / Switch / Pause / Follow-up
  // =========================================================================
  console.log('\n[P2.1] PART 2: Real Windows NetEase Cloud Music Play -> Next Track -> Pause -> Restore...')
  const readLiveMedia = () => contents.executeJavaScript(`(async () => {
    const s = await window.aislingDesktop.readDesktopContext()
    return { health: s?.health, mediaUnavailable: s?.context?.mediaUnavailable, media: s?.context?.media ?? [] }
  })()`)

  let mediaBefore = await readLiveMedia()
  let resumedBeforeTest = false
  if (!mediaBefore.media.length) {
    // Player is paused; press Play/Pause to start playback and wait for Windows SMTC to report Playing Track A
    sendMediaKey(0xB3)
    resumedBeforeTest = true
    for (let i = 0; i < 15 && !mediaBefore.media.length; i++) {
      await new Promise(r => setTimeout(r, 350))
      mediaBefore = await readLiveMedia()
    }
    if (!mediaBefore.media.length) {
      // Fallback: Next Track starts playback in NetEase Cloud Music if Play/Pause didn't wake it
      sendMediaKey(0xB0)
      for (let i = 0; i < 15 && !mediaBefore.media.length; i++) {
        await new Promise(r => setTimeout(r, 350))
        mediaBefore = await readLiveMedia()
      }
    }
  }
  console.log('  SMTC State 1 (Playing Track A):', JSON.stringify(mediaBefore.media))
  const mediaT1 = await runTurn('听一下我现在电脑在放什么歌？', true)
  console.log(`  Media T1: tools=${JSON.stringify(mediaT1.segments.toolSpans)} total=${mediaT1.totalMs}ms usage=${JSON.stringify(mediaT1.usage)} reply=${JSON.stringify(mediaT1.reply)}`)

  // Switch to Next Track via real OS VK_MEDIA_NEXT_TRACK (0xB0)
  const trackATitle = mediaBefore.media[0]?.title ?? ''
  sendMediaKey(0xB0)
  let mediaAfterNext = await readLiveMedia()
  for (let i = 0; i < 15 && (!mediaAfterNext.media.length || mediaAfterNext.media[0]?.title === trackATitle); i++) {
    await new Promise(r => setTimeout(r, 350))
    mediaAfterNext = await readLiveMedia()
  }
  console.log('  SMTC State 2 (After Next Track):', JSON.stringify(mediaAfterNext.media))
  const mediaT2 = await runTurn('换了一首，现在放的是什么？', false)
  console.log(`  Media T2: tools=${JSON.stringify(mediaT2.segments.toolSpans)} total=${mediaT2.totalMs}ms usage=${JSON.stringify(mediaT2.usage)} reply=${JSON.stringify(mediaT2.reply)}`)

  // Pause playback via real OS VK_MEDIA_PLAY_PAUSE (0xB3)
  sendMediaKey(0xB3)
  let mediaAfterPause = await readLiveMedia()
  for (let i = 0; i < 15 && mediaAfterPause.media.length > 0; i++) {
    await new Promise(r => setTimeout(r, 350))
    mediaAfterPause = await readLiveMedia()
  }
  console.log('  SMTC State 3 (After Pause):', JSON.stringify(mediaAfterPause.media))
  const mediaT3 = await runTurn('现在呢？', false)
  console.log(`  Media T3: tools=${JSON.stringify(mediaT3.segments.toolSpans)} total=${mediaT3.totalMs}ms usage=${JSON.stringify(mediaT3.usage)} reply=${JSON.stringify(mediaT3.reply)}`)

  // Restore original playback state if it was originally playing
  if (!resumedBeforeTest && mediaBefore.media.length > 0) {
    sendMediaKey(0xB3)
    await new Promise(r => setTimeout(r, 500))
  }

  // =========================================================================
  // PART 3: Sustained Jev 1Hz Polling + Concurrent Interactive Tool Contention (20s)
  // =========================================================================
  console.log('\n[P2.1] PART 3: Sustained 20s Jev 1Hz + Interactive Tool Contention Test...')
  const memBefore = process.memoryUsage().rss
  const contention = await contents.executeJavaScript(`(async () => {
    const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    const stage = pinia._s.get('stage')
    const jevTickMs = []
    let jevErrors = 0
    const toolCalls = []
    const start = performance.now()
    const tickLoop = (async () => {
      for (let i = 0; i < 20; i++) {
        const t = performance.now()
        try { await stage.tickAutonomous(); jevTickMs.push(Math.round(performance.now() - t)) }
        catch { jevErrors++ }
        await new Promise(r => setTimeout(r, 900))
      }
    })()
    const interactiveLoop = (async () => {
      for (let i = 0; i < 6; i++) {
        await new Promise(r => setTimeout(r, 2500))
        const mode = i % 3
        const t = performance.now()
        try {
          if (mode === 0) {
            const res = await window.aislingDesktop.readDesktopContext()
            toolCalls.push({ kind: 'media_read', ms: Math.round(performance.now() - t), ok: res?.health === 'ready' })
          } else if (mode === 1) {
            const res = await window.aislingDesktop.observeDesktopWindow(crypto.randomUUID(), false, false)
            toolCalls.push({ kind: 'observe_text', ms: Math.round(performance.now() - t), ok: !!(res && 'context' in res), reason: res?.reason ?? null })
          } else {
            const res = await window.aislingDesktop.observeDesktopWindow(crypto.randomUUID(), false, true)
            toolCalls.push({ kind: 'observe_visual', ms: Math.round(performance.now() - t), ok: !!(res && 'context' in res), hasFrame: !!(res?.frame), reason: res?.reason ?? null })
          }
        } catch (err) {
          toolCalls.push({ kind: 'error', ms: Math.round(performance.now() - t), ok: false, error: String(err) })
        }
      }
    })()
    await Promise.all([tickLoop, interactiveLoop])
    return {
      durationMs: Math.round(performance.now() - start),
      jevTicks: jevTickMs.length,
      jevErrors,
      jevTickMs,
      toolCalls,
      finalHealth: stage.autonomous.health,
    }
  })()`)
  const memAfter = process.memoryUsage().rss
  const contentionSummary = {
    durationMs: contention.durationMs,
    jevTicks: contention.jevTicks,
    jevErrors: contention.jevErrors,
    jevTickP50Ms: percentile(contention.jevTickMs, 50),
    jevTickP95Ms: percentile(contention.jevTickMs, 95),
    toolCallsOk: `${contention.toolCalls.filter(c => c.ok).length}/${contention.toolCalls.length}`,
    toolCalls: contention.toolCalls,
    finalHealth: contention.finalHealth,
    mainRssDeltaMB: Number(((memAfter - memBefore) / (1024 * 1024)).toFixed(2)),
  }
  console.log('  Contention summary:', JSON.stringify(contentionSummary))

  const report = {
    timestamp: new Date().toISOString(),
    model: route.model,
    ipcBench: setup.ipcBench,
    ordinaryDefaultSummary: {
      totalP50: percentile(ordinaryDefault.map(r => r.totalMs), 50),
      ttftP50: percentile(ordinaryDefault.map(r => r.ttftMs), 50),
      headersP50: percentile(ordinaryDefault.map(r => r.rounds[0]?.headersMs), 50),
      firstTextP50: percentile(ordinaryDefault.map(r => r.rounds[0]?.firstTextMs), 50),
      recallCompileP50: percentile(ordinaryDefault.map(r => r.segments.recallAndCompileMs), 50),
      anyReasoningChars: ordinaryDefault.some(r => (r.rounds[0]?.reasoningChars ?? 0) > 0),
      maxReasoningChars: Math.max(...ordinaryDefault.map(r => r.rounds[0]?.reasoningChars ?? 0)),
    },
    ordinaryNoThinkSummary: {
      totalP50: percentile(ordinaryNoThink.map(r => r.totalMs), 50),
      ttftP50: percentile(ordinaryNoThink.map(r => r.ttftMs), 50),
      headersP50: percentile(ordinaryNoThink.map(r => r.rounds[0]?.headersMs), 50),
      firstTextP50: percentile(ordinaryNoThink.map(r => r.rounds[0]?.firstTextMs), 50),
      recallCompileP50: percentile(ordinaryNoThink.map(r => r.segments.recallAndCompileMs), 50),
      anyReasoningChars: ordinaryNoThink.some(r => (r.rounds[0]?.reasoningChars ?? 0) > 0),
    },
    ordinaryDefault,
    ordinaryNoThink,
    toolDesktopText,
    toolDesktopVisual,
    realMediaTest: {
      smtcState1: mediaBefore.media,
      smtcState2: mediaAfterNext.media,
      smtcState3: mediaAfterPause.media,
      t1: mediaT1,
      t2: mediaT2,
      t3: mediaT3,
    },
    contentionSummary,
  }

  fs.writeFileSync(RESULTS_PATH, JSON.stringify(report, null, 2), 'utf8')
  console.log('\n[P2.1] SUMMARY:', JSON.stringify({
    ordinaryDefaultSummary: report.ordinaryDefaultSummary,
    ordinaryNoThinkSummary: report.ordinaryNoThinkSummary,
    contentionSummary,
  }, null, 2))

  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  await new Promise(resolve => setTimeout(resolve, 400))
  try { winProc.kill() } catch {}
  clearTimeout(globalTimeout)
  win.destroy()
  app.exit(0)
})().catch(err => {
  console.error('[P2.1] Audit failed:', err)
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  clearTimeout(globalTimeout)
  app.exit(1)
})
