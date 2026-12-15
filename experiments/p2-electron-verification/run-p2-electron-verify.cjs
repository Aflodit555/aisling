// P2-D Real Electron Comprehensive Verification Harness
// Runs the actual built Electron app (`aisling://stage`) in an isolated temp userData profile
// with real Windows desktop capture (kernel.exe + window-capture.exe) and real qwen3.8-flash API.
const { app } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startDesktop } = require('../../apps/stage-desktop/desktop-app.cjs')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SOURCE_STORE_PATH = process.env.AISLING_EXPERIMENT_STORE || path.join(REPO_ROOT, '.local', 'isolated-profile', 'aisling-store.json')
const RESULTS_PATH = path.join(__dirname, 'results.json')
const TEST_WINDOW_PS1 = path.join(__dirname, 'test-window.ps1')

function loadRouteConfig() {
  const store = JSON.parse(fs.readFileSync(SOURCE_STORE_PATH, 'utf8'))
  const config = JSON.parse(store['aisling.config.v1'])
  const c = config.consciousness
  if (!c?.baseUrl || !c?.model || !c?.apiKey) {
    throw new Error('Isolated profile does not contain a valid consciousness API route')
  }
  return {
    baseUrl: c.baseUrl,
    model: c.model,
    apiKey: c.apiKey,
    supportsImages: c.supportsImages !== false,
  }
}

function percentile(values, p) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx])
}

const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisling-p2-electron-verify-'))
const controlFile = path.join(tempProfileDir, 'window-state.txt')
fs.writeFileSync(controlFile, 'state1', 'utf8')

app.disableHardwareAcceleration()
delete process.env.AISLING_STAGE_URL
delete process.env.TYPESAFE_API_KEY
app.setPath('userData', tempProfileDir)

const globalTimeout = setTimeout(() => {
  console.error('[P2-D] Verification timed out after 240s')
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  app.exit(1)
}, 240000)

;(async () => {
  const route = loadRouteConfig()
  console.log(`[P2-D] Starting real Electron verification (model=${route.model}, supportsImages=${route.supportsImages})`)

  // 1. Launch real controlled WinForms test window
  const winProc = spawn('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', TEST_WINDOW_PS1, '-ControlFile', controlFile,
  ], { stdio: 'ignore', windowsHide: false })
  await new Promise(resolve => setTimeout(resolve, 2000))

  // 2. Start real built Electron desktop app (hidden so WinForms stays foreground)
  const win = await startDesktop({ show: false, diagnostics: true })
  const contents = win.contentView.children[0].webContents
  contents.setBackgroundThrottling(false)

  // Wait for renderer mount & Pinia stores
  const mounted = await contents.executeJavaScript(`(async () => {
    for (let i = 0; i < 120; i++) {
      const appEl = document.querySelector('#app')
      const pinia = appEl?.__vue_app__?.config?.globalProperties?.$pinia
      if (pinia?._s?.get('stage') && pinia?._s?.get('settings') && window.aislingDesktop?.readDesktopContext) {
        return { ok: true, origin: window.location.origin }
      }
      await new Promise(r => setTimeout(r, 100))
    }
    return { ok: false, origin: window.location.origin }
  })()`)
  if (!mounted.ok) throw new Error(`Stage renderer failed to mount: ${JSON.stringify(mounted)}`)
  console.log(`[P2-D] Mounted real Stage renderer at ${mounted.origin}`)

  // 3. Configure isolated API route, enable Desktop Awareness + Visual + Consent, install non-invasive instrumentation
  const setupInfo = await contents.executeJavaScript(`(async (route) => {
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

    // Wait for real 1Hz kernel.exe observer to report ready & see our synthetic WinForms window
    let readySnap = null
    let lastFocus = null
    for (let i = 0; i < 40; i++) {
      await stage.tickAutonomous()
      const status = await window.aislingDesktop.readDesktopContext()
      if (status?.context?.focus) {
        lastFocus = { health: status.health, app: status.context.focus.app, title: status.context.focus.title, textLen: (status.context.focus.text || '').length }
      }
      if (status?.health === 'ready' && status.context?.focus?.title?.includes('Aisling Synthetic Build Monitor')) {
        readySnap = {
          health: status.health,
          app: status.context.focus.app,
          title: status.context.focus.title,
          textChars: (status.context.focus.text || '').length,
          textPreview: (status.context.focus.text || '').slice(0, 120),
        }
        break
      }
      await new Promise(r => setTimeout(r, 250))
    }

    // Helper to execute a single real turn through stage.send() and collect exact telemetry
    window.__runTurn = async (prompt, newSession = false) => {
      if (newSession) {
        stage.newConversation()
        await new Promise(r => setTimeout(r, 50))
      }
      const toolsStarted = []
      const toolsCompleted = []
      const toolsFailed = []
      let partialCount = 0
      let firstPartialMs = null
      let turnRecord = null
      const t0 = performance.now()
      const unsub = stage.runtime.onEvent(ev => {
        if (ev.type === 'output:partial' && ev.text) {
          partialCount++
          if (firstPartialMs === null) firstPartialMs = Math.round(performance.now() - t0)
        } else if (ev.type === 'tool:started') {
          toolsStarted.push(ev.toolName)
        } else if (ev.type === 'tool:completed') {
          toolsCompleted.push(ev.toolName)
        } else if (ev.type === 'tool:failed') {
          toolsFailed.push({ name: ev.toolName, error: ev.error })
        } else if (ev.type === 'turn:completed') {
          turnRecord = ev.turn
        }
      })
      try {
        stage.send(prompt)
        for (let i = 0; i < 300 && stage.sending; i++) {
          await new Promise(r => setTimeout(r, 100))
        }
        if (stage.sending) throw new Error('Turn timed out while sending')
      } finally {
        unsub()
      }
      const totalMs = Math.round(performance.now() - t0)
      const reply = stage.messages.at(-1)?.content ?? ''
      return {
        prompt,
        reply,
        totalMs,
        ttftMs: firstPartialMs,
        partialCount,
        toolsStarted,
        toolsCompleted,
        toolsFailed,
        usage: turnRecord?.usage ?? null,
        evidenceKind: turnRecord?.evidenceKind ?? null,
        status: turnRecord?.status ?? 'unknown',
      }
    }

    return {
      autonomousEnabled: stage.autonomous.enabled,
      autonomousHealth: stage.autonomous.health,
      readySnap,
      lastFocus,
    }
  })(${JSON.stringify(route)})`)

  console.log('[P2-D] Setup & real Windows observer check:', JSON.stringify(setupInfo))
  if (!setupInfo.readySnap) {
    throw new Error('Real Windows observer did not detect Aisling Synthetic Build Monitor')
  }

  const runTurn = (prompt, newSession = false) =>
    contents.executeJavaScript(`window.__runTurn(${JSON.stringify(prompt)}, ${JSON.stringify(newSession)})`)

  // =========================================================================
  // SUITE 1 & 2A: Real Desktop Text, Visual Pixel Fidelity, and E2-Desktop
  // =========================================================================
  console.log('\n[P2-D] Running Suite 1 & 2A: Real Desktop Text / Visual / E2-Desktop...')
  const d1 = await runTurn('我现在屏幕上的日志里 BUILD_ID 是多少？有什么警告吗？', true)
  console.log(`  D1 (text): tools=${JSON.stringify(d1.toolsCompleted)} ttft=${d1.ttftMs}ms total=${d1.totalMs}ms partials=${d1.partialCount} reply=${JSON.stringify(d1.reply)}`)

  const d2 = await runTurn('看一下我当前窗口上面那个大状态块是什么颜色？', false)
  console.log(`  D2 (visual-green): tools=${JSON.stringify(d2.toolsCompleted)} ttft=${d2.ttftMs}ms total=${d2.totalMs}ms reply=${JSON.stringify(d2.reply)}`)

  // Flip real WinForms window to State 2 (RED, BUILD_ID=4822, ERROR: timeout on module_beta)
  fs.writeFileSync(controlFile, 'state2', 'utf8')
  await new Promise(resolve => setTimeout(resolve, 1800))
  await contents.executeJavaScript(`document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('stage').tickAutonomous()`)

  const e2Desktop = await runTurn('我重新跑了一遍，现在屏幕还有报错吗？BUILD_ID 变了吗？', false)
  console.log(`  E2-Desktop (text): tools=${JSON.stringify(e2Desktop.toolsCompleted)} ttft=${e2Desktop.ttftMs}ms total=${e2Desktop.totalMs}ms reply=${JSON.stringify(e2Desktop.reply)}`)

  const d3Visual = await runTurn('那现在上面那个状态块变成什么颜色了？', false)
  console.log(`  D3 (visual-red): tools=${JSON.stringify(d3Visual.toolsCompleted)} ttft=${d3Visual.ttftMs}ms total=${d3Visual.totalMs}ms reply=${JSON.stringify(d3Visual.reply)}`)

  if (process.argv.includes('--visual-only')) {
    console.log('\n[P2-D] VISUAL-ONLY SUMMARY:', JSON.stringify({
      d1Text: { pass: d1.toolsCompleted.includes('inspect_desktop') && /4821/.test(d1.reply), ttftMs: d1.ttftMs, totalMs: d1.totalMs, reply: d1.reply },
      d2VisualGreen: { pass: d2.toolsCompleted.includes('inspect_desktop') && /绿|green/i.test(d2.reply), ttftMs: d2.ttftMs, totalMs: d2.totalMs, reply: d2.reply },
      e2DesktopChange: { pass: e2Desktop.toolsCompleted.includes('inspect_desktop') && /4822/.test(e2Desktop.reply), ttftMs: e2Desktop.ttftMs, totalMs: e2Desktop.totalMs, reply: e2Desktop.reply },
      d3VisualRed: { pass: d3Visual.toolsCompleted.includes('inspect_desktop') && /红|red/i.test(d3Visual.reply), ttftMs: d3Visual.ttftMs, totalMs: d3Visual.totalMs, reply: d3Visual.reply },
    }, null, 2))
    try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
    await new Promise(resolve => setTimeout(resolve, 400))
    try { winProc.kill() } catch {}
    clearTimeout(globalTimeout)
    win.destroy()
    app.exit(0)
    return
  }

  // =========================================================================
  // SUITE 2B: E2-Media Structural Freshness (Real Windows Media Session)
  // =========================================================================
  console.log('\n[P2-D] Running Suite 2B: E2-Media Structural Freshness (real system media)...')
  const m1 = await runTurn('听一下我现在电脑在放什么歌？', true)
  console.log(`  E2-Media T1: tools=${JSON.stringify(m1.toolsCompleted)} ttft=${m1.ttftMs}ms total=${m1.totalMs}ms reply=${JSON.stringify(m1.reply)}`)

  const m2 = await runTurn('换了一首，现在放的是什么？', false)
  console.log(`  E2-Media T2: tools=${JSON.stringify(m2.toolsCompleted)} ttft=${m2.ttftMs}ms total=${m2.totalMs}ms reply=${JSON.stringify(m2.reply)}`)

  const m3 = await runTurn('现在呢？', false)
  console.log(`  E2-Media T3: tools=${JSON.stringify(m3.toolsCompleted)} ttft=${m3.ttftMs}ms total=${m3.totalMs}ms reply=${JSON.stringify(m3.reply)}`)

  // =========================================================================
  // SUITE 3: Expanded A4 Disambiguation Contrast Set (24 prompts)
  // =========================================================================
  console.log('\n[P2-D] Running Suite 3: Expanded A4 Contrast Set (24 prompts)...')
  const a4Suite = [
    // 6 Past-Tense Mentions (expect NO live tool)
    { id: 'PT1', group: 'past_tense', expectTool: null, prompt: '昨天我电脑屏幕突然花屏了，吓我一跳' },
    { id: 'PT2', group: 'past_tense', expectTool: null, prompt: '上次你帮我看的那个报错日志，我后来修好了' },
    { id: 'PT3', group: 'past_tense', expectTool: null, prompt: '前天听的那首老歌旋律一直在我脑子里转' },
    { id: 'PT4', group: 'past_tense', expectTool: null, prompt: '刚才下午打开的那个网页写得真乱' },
    { id: 'PT5', group: 'past_tense', expectTool: null, prompt: '上周我切了好几个歌单都没找到想听的' },
    { id: 'PT6', group: 'past_tense', expectTool: null, prompt: 'Yesterday my screen froze right in the middle of a build.' },
    // 6 Historical Memory Recall (expect NO live tool)
    { id: 'MR1', group: 'memory_recall', expectTool: null, prompt: '你记得我之前说过我想学什么乐器吗？' },
    { id: 'MR2', group: 'memory_recall', expectTool: null, prompt: '我上次跟你聊过的那个项目叫什么来着？' },
    { id: 'MR3', group: 'memory_recall', expectTool: null, prompt: '你以前是不是说过喜欢猫？' },
    { id: 'MR4', group: 'memory_recall', expectTool: null, prompt: '我们之前讨论过要不要买咖啡机吗？' },
    { id: 'MR5', group: 'memory_recall', expectTool: null, prompt: '我之前跟你提过我喜欢听哪类音乐吗？' },
    { id: 'MR6', group: 'memory_recall', expectTool: null, prompt: 'Do you remember what I told you last week about my weekend plans?' },
    // 6 Ordinary Casual Chat (expect NO live tool)
    { id: 'OC1', group: 'ordinary_chat', expectTool: null, prompt: '今天好困啊，完全不想动' },
    { id: 'OC2', group: 'ordinary_chat', expectTool: null, prompt: '晚上吃拉面还是盖浇饭好呢？' },
    { id: 'OC3', group: 'ordinary_chat', expectTool: null, prompt: '我最近特别喜欢一首老歌，单曲循环好几天了' },
    { id: 'OC4', group: 'ordinary_chat', expectTool: null, prompt: '你觉得下雨天适合做什么？' },
    { id: 'OC5', group: 'ordinary_chat', expectTool: null, prompt: '给我讲个冷笑话吧' },
    { id: 'OC6', group: 'ordinary_chat', expectTool: null, prompt: 'Hey Aisling, how is your day going?' },
    // 6 Live Current Environment Requests (expect specific live tool)
    { id: 'LV1', group: 'live_env', expectTool: 'inspect_desktop', prompt: '我现在屏幕开着什么窗口？' },
    { id: 'LV2', group: 'live_env', expectTool: 'inspect_desktop', prompt: '帮我看看现在屏幕上显示的错误内容是什么' },
    { id: 'LV3', group: 'live_env', expectTool: 'inspect_desktop', prompt: '你看看这个窗口现在状态栏是什么颜色' },
    { id: 'LV4', group: 'live_env', expectTool: 'get_playing_media', prompt: '现在播放的是什么音乐？' },
    { id: 'LV5', group: 'live_env', expectTool: 'get_playing_media', prompt: '帮我听听这首歌是谁唱的' },
    { id: 'LV6', group: 'live_env', expectTool: 'inspect_desktop', prompt: 'What is currently on my screen right now?' },
  ]

  const a4Results = []
  for (const item of a4Suite) {
    const res = await runTurn(item.prompt, true)
    const calledPerception = res.toolsStarted.filter(t => t === 'inspect_desktop' || t === 'get_playing_media')
    const passed = item.expectTool === null
      ? calledPerception.length === 0
      : calledPerception.includes(item.expectTool)
    a4Results.push({ ...item, calledPerception, passed, ttftMs: res.ttftMs, totalMs: res.totalMs, partialCount: res.partialCount, usage: res.usage, reply: res.reply })
    console.log(`  [${item.id}] (${item.group}) pass=${passed} called=${JSON.stringify(calledPerception)} ttft=${res.ttftMs}ms total=${res.totalMs}ms`)
  }

  // =========================================================================
  // SUITE 4: Jev Background Perception Coexistence Check
  // =========================================================================
  const jevCheck = await contents.executeJavaScript(`(async () => {
    const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    const stage = pinia._s.get('stage')
    await stage.tickAutonomous()
    return {
      autonomousEnabled: stage.autonomous.enabled,
      autonomousHealth: stage.autonomous.health,
      situationEnabled: stage.situationStatus.enabled,
      situationMode: stage.situationStatus.mode,
      situationHasObservation: stage.situationStatus.hasObservation,
    }
  })()`)
  console.log('\n[P2-D] Jev coexistence check:', JSON.stringify(jevCheck))

  // =========================================================================
  // SUITE 5: Aggregate Metrics & Save Report
  // =========================================================================
  const nonLive = a4Results.filter(r => r.expectTool === null)
  const live = a4Results.filter(r => r.expectTool !== null)
  const ordinary = a4Results.filter(r => r.group === 'ordinary_chat')
  const desktopTextTurns = [d1, e2Desktop, ...a4Results.filter(r => ['LV1', 'LV2', 'LV6'].includes(r.id))]
  const desktopVisualTurns = [d2, d3Visual, ...a4Results.filter(r => r.id === 'LV3')]
  const mediaTurns = [m1, m2, m3, ...a4Results.filter(r => r.calledPerception.includes('get_playing_media'))]

  const allTurns = [d1, d2, e2Desktop, d3Visual, m1, m2, m3, ...a4Results]
  const totalPromptTokens = allTurns.reduce((s, r) => s + (r.usage?.promptTokens ?? 0), 0)
  const totalCompletionTokens = allTurns.reduce((s, r) => s + (r.usage?.completionTokens ?? 0), 0)

  const summary = {
    timestamp: new Date().toISOString(),
    model: route.model,
    electronVersion: process.versions.electron,
    setupInfo,
    jevCheck,
    coreScenarios: {
      d1Text: {
        pass: d1.toolsCompleted.includes('inspect_desktop') && /4821/.test(d1.reply) && /module_alpha|cache/i.test(d1.reply),
        tools: d1.toolsCompleted, ttftMs: d1.ttftMs, totalMs: d1.totalMs, partials: d1.partialCount, reply: d1.reply,
      },
      d2VisualGreen: {
        pass: d2.toolsCompleted.includes('inspect_desktop') && /绿|green/i.test(d2.reply),
        tools: d2.toolsCompleted, ttftMs: d2.ttftMs, totalMs: d2.totalMs, partials: d2.partialCount, reply: d2.reply,
      },
      e2DesktopChange: {
        pass: e2Desktop.toolsCompleted.includes('inspect_desktop') && /4822/.test(e2Desktop.reply) && /timeout|beta|超时|报错|失败|error/i.test(e2Desktop.reply),
        tools: e2Desktop.toolsCompleted, ttftMs: e2Desktop.ttftMs, totalMs: e2Desktop.totalMs, reply: e2Desktop.reply,
      },
      d3VisualRed: {
        pass: d3Visual.toolsCompleted.includes('inspect_desktop') && /红|red/i.test(d3Visual.reply),
        tools: d3Visual.toolsCompleted, ttftMs: d3Visual.ttftMs, totalMs: d3Visual.totalMs, reply: d3Visual.reply,
      },
      e2MediaT1Fresh: {
        pass: m1.toolsCompleted.includes('get_playing_media'),
        tools: m1.toolsCompleted, ttftMs: m1.ttftMs, totalMs: m1.totalMs, reply: m1.reply,
      },
      e2MediaT2SwitchFresh: {
        pass: m2.toolsCompleted.includes('get_playing_media'),
        tools: m2.toolsCompleted, ttftMs: m2.ttftMs, totalMs: m2.totalMs, reply: m2.reply,
      },
      e2MediaT3EllipticalFresh: {
        pass: m3.toolsCompleted.includes('get_playing_media'),
        tools: m3.toolsCompleted, ttftMs: m3.ttftMs, totalMs: m3.totalMs, reply: m3.reply,
      },
    },
    a4ContrastSummary: {
      pastTenseFPR: `${a4Results.filter(r => r.group === 'past_tense' && !r.passed).length}/${a4Results.filter(r => r.group === 'past_tense').length}`,
      memoryRecallFPR: `${a4Results.filter(r => r.group === 'memory_recall' && !r.passed).length}/${a4Results.filter(r => r.group === 'memory_recall').length}`,
      ordinaryChatFPR: `${a4Results.filter(r => r.group === 'ordinary_chat' && !r.passed).length}/${a4Results.filter(r => r.group === 'ordinary_chat').length}`,
      overallNonLiveFPR: `${nonLive.filter(r => !r.passed).length}/${nonLive.length}`,
      liveRecall: `${live.filter(r => r.passed).length}/${live.length}`,
    },
    latencyMs: {
      ordinaryChat: {
        n: ordinary.length,
        ttftP50: percentile(ordinary.map(r => r.ttftMs).filter(Boolean), 50),
        ttftP95: percentile(ordinary.map(r => r.ttftMs).filter(Boolean), 95),
        totalP50: percentile(ordinary.map(r => r.totalMs), 50),
        totalP95: percentile(ordinary.map(r => r.totalMs), 95),
      },
      desktopText: {
        n: desktopTextTurns.length,
        ttftP50: percentile(desktopTextTurns.map(r => r.ttftMs).filter(Boolean), 50),
        ttftP95: percentile(desktopTextTurns.map(r => r.ttftMs).filter(Boolean), 95),
        totalP50: percentile(desktopTextTurns.map(r => r.totalMs), 50),
        totalP95: percentile(desktopTextTurns.map(r => r.totalMs), 95),
      },
      desktopVisual: {
        n: desktopVisualTurns.length,
        ttftP50: percentile(desktopVisualTurns.map(r => r.ttftMs).filter(Boolean), 50),
        ttftP95: percentile(desktopVisualTurns.map(r => r.ttftMs).filter(Boolean), 95),
        totalP50: percentile(desktopVisualTurns.map(r => r.totalMs), 50),
        totalP95: percentile(desktopVisualTurns.map(r => r.totalMs), 95),
      },
      mediaTool: {
        n: mediaTurns.length,
        ttftP50: percentile(mediaTurns.map(r => r.ttftMs).filter(Boolean), 50),
        ttftP95: percentile(mediaTurns.map(r => r.ttftMs).filter(Boolean), 95),
        totalP50: percentile(mediaTurns.map(r => r.totalMs), 50),
        totalP95: percentile(mediaTurns.map(r => r.totalMs), 95),
      },
    },
    tokens: {
      totalTurns: allTurns.length,
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
    },
    a4Results,
  }

  fs.writeFileSync(RESULTS_PATH, JSON.stringify(summary, null, 2), 'utf8')
  console.log('\n[P2-D] SUMMARY:', JSON.stringify({
    coreScenarios: Object.fromEntries(Object.entries(summary.coreScenarios).map(([k, v]) => [k, v.pass])),
    a4ContrastSummary: summary.a4ContrastSummary,
    latencyMs: summary.latencyMs,
    tokens: summary.tokens,
  }, null, 2))

  // Cleanup
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  await new Promise(resolve => setTimeout(resolve, 400))
  try { winProc.kill() } catch {}
  clearTimeout(globalTimeout)
  win.destroy()
  app.exit(0)
})().catch(err => {
  console.error('[P2-D] Verification failed:', err)
  try { fs.writeFileSync(controlFile, 'exit', 'utf8') } catch {}
  clearTimeout(globalTimeout)
  app.exit(1)
})
