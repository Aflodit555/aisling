// Production loading smoke: no dev server. Loads the built renderer through the
// `aisling://stage` custom scheme and verifies the renderer mounts, the desktop
// bridge is present, and the file-backed storage bridge round-trips.
const { app, BaseWindow, ipcMain, Menu, nativeImage, screen } = require('electron')
const assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')
const { writeFileSync, mkdtempSync, readFileSync, existsSync } = require('node:fs')
const seedSpeech = `function seedSpeech(stage, sessionId, turn) {
  const storage = window.aislingDesktop.storage
  const store = JSON.parse(storage.getItem('aisling.conversations.v1'))
  const { candidate } = turn.stimulus
  const deliveredAt = Date.now()
  store.sessions.find(s => s.id === sessionId).messages.push({ role: 'assistant', content: turn.output.text, createdAt: deliveredAt,
    autonomousContext: { source: candidate.source, change: candidate.change, candidateId: candidate.id, objectId: candidate.objectId,
      observedAt: candidate.snapshot.capturedAt, deliveredAt, app: candidate.target.app, title: candidate.target.title,
      excerpt: candidate.target.text.slice(0, 240) } })
  storage.setItem('aisling.conversations.v1', JSON.stringify(store))
  stage.switchSession(sessionId)
}`
const { startDesktop, enterDesktopMode, returnToStage } = require('./desktop-app.cjs')

// The smoke runs hidden and may execute without a compositor/GPU; keep it
// deterministic on headless/CI Windows hosts too.
app.disableHardwareAcceleration()

delete process.env.AISLING_STAGE_URL
// Replies would otherwise send the smoke conversation to the real Jev emotion judge.
delete process.env.TYPESAFE_API_KEY
app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'aisling-desktop-prod-smoke-')))
const timeout = setTimeout(() => { console.error('Desktop prod smoke timed out'); app.exit(1) }, 45000)

;(async () => {
  // Pixel truth: cropping is performed by the real Electron decoder on the frozen JPEG.
  const pixels = Buffer.alloc(100 * 100 * 4)
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
    const i = (y * 100 + x) * 4
    pixels[i] = x; pixels[i + 1] = y; pixels[i + 2] = 100; pixels[i + 3] = 255
  }
  const pixelImage = nativeImage.createFromBitmap(pixels, { width: 100, height: 100 })
  const croppedPixels = pixelImage.crop({ x: 12, y: 23, width: 30, height: 40 }).toBitmap()
  for (let y = 0; y < 40; y++) for (let x = 0; x < 30; x++)
    assert.deepEqual(croppedPixels.subarray((y * 30 + x) * 4, (y * 30 + x + 1) * 4), pixels.subarray(((y + 23) * 100 + x + 12) * 4, ((y + 23) * 100 + x + 13) * 4))
  const visible = process.env.AISLING_FOCUS_SMOKE === '1'
  let memoryDatabaseFailure
  const win = await startDesktop({ show: visible, diagnostics: false, onMemoryDatabase(store, ready) {
    if (process.env.AISLING_MEMORY_DB_P0_EXPECT_FAILURE === '1') memoryDatabaseFailure = { store, ready }
  } })
  if (process.env.AISLING_MEMORY_DB_P0_EXPECT_FAILURE === '1') {
    assert.ok(memoryDatabaseFailure?.ready)
    await assert.rejects(memoryDatabaseFailure.ready, { code: 'ENOENT' })
    assert.equal(memoryDatabaseFailure.store.status(), 'failed')
    console.log(JSON.stringify({ memoryDatabaseStartupFailure: 'passed' }))
  }
  const contents = win.contentView.children[0].webContents
  const desktopMenus = []
  Menu.prototype.popup = function (options) { desktopMenus.push({ menu: this, options }) }
  if (visible) assert.equal(contents.isFocused(), true, 'Stage renderer must own focus after startup')
  const preferences = contents.getLastWebPreferences()
  assert.equal(preferences.contextIsolation, true)
  assert.equal(preferences.nodeIntegration, false)
  assert.equal(preferences.sandbox, true)
  assert.equal(nativeImage.createFromPath(path.join(__dirname, 'assets', 'desktop-mode.png')).isEmpty(), false)

  const result = await contents.executeJavaScript(`(async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const stage = document.querySelector('.stage')
      const bridge = window.aislingDesktop
      if (stage && bridge && typeof bridge.readDesktopContext === 'function' && bridge.storage) {
        bridge.storage.setItem('aisling.prod-smoke', 'hello')
        const stored = bridge.storage.getItem('aisling.prod-smoke')
        return {
          stageMounted: true,
          bridge: typeof bridge.readDesktopContext,
          windowObservationDisabled: typeof bridge.observeDesktopWindow === 'function'
            && await bridge.observeDesktopWindow(crypto.randomUUID(), false, true) === undefined,
          storageGet: stored,
          nodeAccess: typeof window.require,
          origin: window.location.origin,
          appChildCount: document.getElementById('app')?.childElementCount ?? 0,
        }
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return { stageMounted: false, bridge: typeof window.aislingDesktop?.readDesktopContext, origin: window.location.origin }
  })()`)

  assert.equal(result.stageMounted, true)
  assert.equal(result.bridge, 'function')
  assert.equal(result.windowObservationDisabled, true)
  assert.equal(result.storageGet, 'hello')
  assert.equal(result.nodeAccess, 'undefined')
  assert.equal(result.origin, 'aisling://stage')
  assert.ok(result.appChildCount > 0)

  const backgroundThrottling = contents.getBackgroundThrottling()
  contents.setBackgroundThrottling(false)
  const characterRendered = await contents.executeJavaScript(`(async () => {
    for (let n = 0; n < 200; n++) {
      const canvas = document.querySelector('.live2d-canvas')
      if (canvas && !document.querySelector('.renderer-state')) {
        await new Promise(requestAnimationFrame)
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
        const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        return pixels.some((value, index) => index % 4 === 3 && value > 0)
      }
      if (document.querySelector('.renderer-error')) return false
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    return false
  })()`)
  assert.equal(characterRendered, true, 'Live2D must draw visible pixels, not just mount a canvas')
  const screenshot = path.join(app.getPath('userData'), 'stage-prod-smoke.png')
  await contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  writeFileSync(screenshot, (await contents.capturePage()).toPNG())
  contents.setBackgroundThrottling(backgroundThrottling)

  if (process.env.AISLING_SPEECH_SMOKE === '1') {
    // Local tone only: exercise the production relay, audio decoder and real mouth source without paid calls.
    const samples = 22050, audio = Buffer.alloc(44 + samples * 2)
    audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8)
    audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22)
    audio.writeUInt32LE(22050, 24); audio.writeUInt32LE(44100, 28)
    audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(samples * 2, 40)
    for (let n = 0; n < samples; n++) audio.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 440 / 22050) * 8000), 44 + n * 2)
    const nativeFetch = globalThis.fetch
    let upstreamCalls = 0
    globalThis.fetch = async url => {
      upstreamCalls++
      if (String(url) === 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer')
        return Response.json({ output: { audio: { url: 'https://audio.aliyuncs.com/offline-smoke.wav' } } })
      if (String(url) === 'https://audio.aliyuncs.com/offline-smoke.wav') return new Response(audio)
      throw new Error('Unexpected network request in offline speech smoke')
    }
    contents.setAudioMuted(true)
    try {
      const report = await contents.executeJavaScript(`(async () => {
        const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
        const settings = pinia._s.get('settings'), speech = pinia._s.get('speech')
        function mouthSource(vnode) {
          if (!vnode || typeof vnode !== 'object') return
          const source = vnode.component?.props?.sources?.find(source => source.id === 'speech-mouth')
          if (source) return source
          const nested = mouthSource(vnode.component?.subTree)
          if (nested) return nested
          for (const child of Array.isArray(vnode.children) ? vnode.children : []) {
            const found = mouthSource(child)
            if (found) return found
          }
        }
        let mouth
        for (let n = 0; n < 200 && !mouth; n++) {
          mouth = mouthSource(document.querySelector('#app')._vnode)
          if (!mouth) await new Promise(resolve => setTimeout(resolve, 25))
        }
        if (!mouth) throw new Error('Live2D mouth source did not become ready')
        await settings.saveSpeech({ ...settings.config.speech, providerType: 'alibaba', apiKey: 'MOCK_ONLY', model: 'mock', voice: 'mock',
          transport: 'http', endpoint: 'https://dashscope.aliyuncs.com/api/v1' })
        await settings.setModuleEnabled('speech', true)
        let done = false, playing = false, peak = 0, mouthOpen = 0
        const spoken = speech.speak('Offline speech smoke').finally(() => { done = true })
        for (let n = 0; n < 400 && !done; n++) {
          playing ||= speech.speaking
          peak = Math.max(peak, speech.readLevel() ?? 0)
          const frame = mouth.sample({ readBase: () => 0, dtMs: 16 })
          if (frame) for (const value of frame.values()) mouthOpen = Math.max(mouthOpen, value)
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        if (!done) { speech.stop(); throw new Error('Speech did not finish') }
        await spoken
        await settings.setModuleEnabled('speech', false)
        return { playing, peak, mouthOpen, phase: speech.phase }
      })()`, true)
      assert.equal(upstreamCalls, 2)
      assert.equal(report.playing, true)
      assert.ok(report.peak > 0.01, 'real decoded audio must reach the analyser')
      assert.ok(report.mouthOpen > 0.01, 'the existing speech mouth source must produce an open mouth')
      assert.equal(report.phase, 'idle')
      console.log(JSON.stringify({ productionSpeechSmoke: 'passed', upstream: 'mocked', ...report }))
    }
    finally { globalThis.fetch = nativeFetch }
    clearTimeout(timeout)
    win.destroy()
    app.exit(0)
    return
  }

  if (process.env.AISLING_MEMORY_SMOKE === '1') {
    contents.setBackgroundThrottling(false)
    // Hidden windows can stall route-leave animations; load the settings route directly.
    await contents.loadURL('aisling://stage/settings/memory')
    const report = await contents.executeJavaScript(String.raw`(async () => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const stage = pinia._s.get('stage'), settings = pinia._s.get('settings'), requests = []
      let reply = '', pending, reject = false
      await settings.saveConsciousness({ ...settings.config.consciousness, baseUrl: 'https://smoke.invalid/v1', model: 'fixture', apiKey: 'synthetic' })
      await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
      await stage.setDesktopAwarenessEnabled(true)
      settings.activeChatProvider = { id: 'memory-smoke', complete: async request => {
        requests.push(request)
        if (pending) return new Promise(resolve => { pending.resolve = resolve })
        if (reject) throw new Error('Synthetic generation failure')
        return { text: reply }
      } }
      async function settled() {
        for (let n = 0; n < 200 && stage.sending; n++) await new Promise(resolve => setTimeout(resolve, 10))
        if (stage.sending) throw new Error('Memory smoke did not settle')
      }
      const saved = () => JSON.parse(window.aislingDesktop.storage.getItem('aisling.conversations.v1')).sessions
      ${seedSpeech}
      const marker = '[Cross-session recall evidence]'
      const evidence = request => request.messages.find(message => message.content?.startsWith(marker))?.content
      for (let n = 0; n < 100 && !document.querySelector('.settings-module input[role="switch"]'); n++)
        await new Promise(resolve => setTimeout(resolve, 10))
      const toggle = document.querySelector('.settings-module input[role="switch"]')
      if (!toggle) throw new Error('Memory settings switch did not mount: ' + document.body.innerText.slice(0, 500))
      const defaultOn = toggle.checked && stage.memoryRecallEnabled === true
      const memorySwitch = label => [...document.querySelectorAll('.settings-module input[role="switch"]')]
        .find(input => input.closest('label')?.textContent.trim() === label)
      const formationDefaultOff = ['Formation', 'Recall']
        .every(label => memorySwitch(label)?.checked === false)
      async function setMemory(enabled) {
        toggle.checked = enabled
        toggle.dispatchEvent(new Event('change', { bubbles: true }))
        for (let n = 0; n < 100; n++) {
          const config = JSON.parse(window.aislingDesktop.storage.getItem('aisling.config.v1') || '{}')
          if (config.memory?.enabled === enabled && stage.memoryRecallEnabled === enabled) return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error('Memory consent did not persist')
      }
      async function setFormation(enabled) {
        if (!window.aislingDesktop.noteFormation) { await settings.setMemoryFormationEnabled(enabled); return }
        for (let n = 0; n < 100 && !memorySwitch('Formation'); n++)
          await new Promise(resolve => setTimeout(resolve, 10))
        const formation = memorySwitch('Formation')
        if (!formation) throw new Error('Formation switch did not expand')
        formation.checked = enabled
        formation.dispatchEvent(new Event('change', { bubbles: true }))
        for (let n = 0; n < 100; n++) {
          const config = JSON.parse(window.aislingDesktop.storage.getItem('aisling.config.v1') || '{}')
          if (config.memory?.formationEnabled === enabled) return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error('Formation switch did not persist')
      }
      await setFormation(true)
      const noteToggle = memorySwitch('Recall')
      if (window.aislingDesktop.noteRecall && (!noteToggle || noteToggle.checked)) throw new Error('Note Recall must start off')
      function enableNoteRecall() {
        if (!window.aislingDesktop.noteRecall) return
        const input = memorySwitch('Recall')
        if (!input) throw new Error('Note Recall switch did not mount')
        input.checked = true
        input.dispatchEvent(new Event('change', { bubbles: true }))
        if (JSON.parse(window.aislingDesktop.storage.getItem('aisling.config.v1') || '{}').memory?.noteRecallEnabled !== true)
          throw new Error('Note Recall switch did not persist')
      }
      enableNoteRecall()
      await setMemory(false)
      await new Promise(resolve => setTimeout(resolve, 0))
      const collapsedWhenOff = !memorySwitch('Formation') && !memorySwitch('Recall')
        && settings.config.memory.formationEnabled === false
        && settings.config.memory.noteRecallEnabled !== true
      await setMemory(true)
      const formationNotReenabled = settings.config.memory.formationEnabled === false
      const oldId = stage.activeSessionId
      reply = '萤桥发布：我猜它稳定了。'
      stage.send('萤桥发布：2026-03-01 是实验版。'); await settled()
      reply = '萤桥发布：我之前的判断错了。'
      stage.send('萤桥发布：纠正，2026-04-02 才发布稳定版，2026-04-05 又发现崩溃。'); await settled()
      const autonomous = () => ({ id: 'smoke-turn', kind: 'autonomous', source: 'desktop', at: Date.now(), candidate: {
        id: 'private-candidate', objectId: 'private-object', source: 'foreground', change: 'appeared',
        snapshot: { capturedAt: 1000, targetHwnd: '1', sequence: 1 },
        target: { app: 'Synthetic browser', title: '萤桥发布', text: 'An old photograph.' }
      } })
      await setMemory(true)
      reply = JSON.stringify({ decision: 'deliver', text: '萤桥发布：窗口旧照片不能证明你刚刚发布。' })
      const turn = await stage.runtime.ingest(autonomous())
      seedSpeech(stage, oldId, turn)
      const autonomousIsolated = !evidence(requests.at(-1))
      pending = {}
      const abort = new AbortController()
      const cancelled = stage.runtime.ingest(autonomous(), {
        signal: abort.signal, environment: { desktopIdle: false, microphoneActive: false, preference: 'normal' },
      })
      stage.send('/quiet'); abort.abort()
      pending.resolve({ text: JSON.stringify({ decision: 'deliver', text: '萤桥发布：取消草稿，不是已交付经历。' }) })
      pending = undefined
      if ((await cancelled).output) throw new Error('Cancelled policy produced output')
      reject = true; stage.send('萤桥发布：这条请求会生成失败。'); await settled(); reject = false
      const stored = saved().find(session => session.id === oldId).messages
      stage.newConversation(); await setMemory(false); reply = ''
      const question = '萤桥发布：你以前说过哪些话，当前状态能否确定？'
      stage.send(question); await settled()
      const offIsolated = !JSON.stringify(requests.at(-1)).includes('2026-04-05') && !evidence(requests.at(-1))
      await setMemory(true); stage.send(question); await settled()
      const packed = evidence(requests.at(-1)), records = JSON.parse(packed.split('\n').at(-1))
      const scopes = new Set(records.map(record => record.sourceScope))
      const positions = records.map(record => record.position)
      const report = { defaultOn, formationDefaultOff, collapsedWhenOff, formationNotReenabled,
        autonomousIsolated, offIsolated, injected: !!packed,
        rolesSeparated: ['stored-user-report', 'stored-assistant-utterance', 'stored-autonomous-utterance'].every(scope => scopes.has(scope)),
        quotesIntact: stored.every(message => records.some(record => record.content === message.content)),
        positionOrder: positions.every((position, i) => i === 0 || position > positions[i - 1]),
        timeScope: records.some(record => record.autonomousBasis?.observedAt === '1970-01-01T00:00:01.000Z')
          && records.filter(record => !record.autonomousBasis).every(record => !('deliveredAt' in record)),
        discarded: !packed.includes('取消草稿') && !stored.some(message => message.content.includes('取消草稿')),
        idsIsolated: !packed.includes(oldId) && !packed.includes('private-candidate') && !packed.includes('private-object'),
        bounded: new TextEncoder().encode(JSON.stringify(records)).length <= 6000,
        noPersistedEvidence: !JSON.stringify(saved()).includes(marker) }
      stage.send('还记得有什么吗'); await settled()
      const followupAnchored = stage.memoryRecallDiagnostic?.sessionIds[0] === oldId
        && !!evidence(requests.at(-1))
      stage.deleteSession(oldId); stage.send(question); await settled()
      const size = text => new TextEncoder().encode(text).length
      const contextBounded = requests.every(request => request.messages.reduce((n, message) => n + 8 + size(message.content || ''),
        request.tools?.length ? size(JSON.stringify(request.tools)) : 0) <= 14336)
      const deletionEffective = !evidence(requests.at(-1))
      await setFormation(true)
      enableNoteRecall()
      return { ...report, followupAnchored, contextBounded, deletionEffective, calls: requests.length }
    })()`)
    for (const [key, value] of Object.entries(report)) if (key !== 'calls') assert.equal(value, true, key)
    assert.equal(report.calls, 9)
    async function reloadMemorySettings() {
      await new Promise(resolve => { contents.once('did-finish-load', resolve); contents.reload() })
      return contents.executeJavaScript(`(async () => {
        for (let n = 0; n < 200; n++) {
          const globals = document.querySelector('#app')?.__vue_app__?.config.globalProperties
          const settings = globals?.$pinia?._s.get('settings'), stage = globals?.$pinia?._s.get('stage')
          if (settings?.loaded && stage) {
            await globals.$router.push('/settings/memory')
            await new Promise(resolve => setTimeout(resolve, 20))
            const toggle = document.querySelector('.settings-module input[role="switch"]')
            const switches = [...document.querySelectorAll('.settings-module input[role="switch"]')]
            const checked = label => switches.some(input => input.closest('label')?.textContent.trim() === label && input.checked)
            const restored = settings.config.memory.enabled && stage.memoryRecallEnabled && toggle?.checked === true
              && settings.config.memory.formationEnabled
              && settings.config.memory.noteRecallEnabled === true && checked('Formation') && checked('Recall')
            if (toggle?.checked) {
              toggle.checked = false
              toggle.dispatchEvent(new Event('change', { bubbles: true }))
            }
            await new Promise(resolve => setTimeout(resolve, 0))
            return { restored, disabled: settings.config.memory.enabled === false && stage.memoryRecallEnabled === false
              && settings.config.memory.formationEnabled === false
              && JSON.parse(window.aislingDesktop.storage.getItem('aisling.config.v1')).memory.formationEnabled === false
              && JSON.parse(window.aislingDesktop.storage.getItem('aisling.config.v1')).memory.enabled === false
              && settings.config.memory.noteRecallEnabled !== true
              && ![...document.querySelectorAll('.settings-module input[role="switch"]')].some(input =>
                ['Formation', 'Recall'].includes(input.closest('label')?.textContent.trim())),
              checked: toggle?.checked }
          }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error('Memory settings did not recover after reload')
      })()`)
    }
    const enabledReload = await reloadMemorySettings()
    assert.equal(enabledReload.restored, true, 'Memory opt-in must survive renderer restart')
    assert.equal(enabledReload.disabled, true, 'Memory UI must persist opt-out after restart')
    const disabledReload = await reloadMemorySettings()
    assert.equal(disabledReload.restored, false)
    assert.equal(disabledReload.disabled, true)
    assert.equal(disabledReload.checked, false)
    report.restartConsent = true
    console.log(JSON.stringify({ memorySmoke: 'passed', modelResponses: 'mocked', ...report }))
    clearTimeout(timeout)
    if (memoryDatabaseFailure) app.quit()
    else { win.destroy(); app.exit(0) }
    return
  }

  if (process.env.AISLING_CONTEXT_SMOKE === '1') {
    const report = await contents.executeJavaScript(`(async () => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const stage = pinia._s.get('stage'), settings = pinia._s.get('settings'), requests = []
      await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
      await stage.setDesktopAwarenessEnabled(true)
      const localWithoutProvider = stage.autonomous.enabled && !settings.activeChatProvider && !settings.config.desktopAwareness.jevApiKey
      await settings.saveConsciousness({ ...settings.config.consciousness, baseUrl: 'https://smoke.invalid/v1', model: 'fixture', apiKey: 'synthetic' })
      await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
      await stage.setDesktopAwarenessEnabled(true)
      settings.activeChatProvider = { id: 'context-smoke', complete: async request => {
        requests.push(request); return { text: request.maxOutputTokens ? JSON.stringify({ decision: 'deliver', text: '这首歌听起来有些忧伤。' }) : '这首歌听起来有些忧伤。' }
      } }
      async function settled() {
        for (let n = 0; n < 200 && stage.sending; n++) await new Promise(resolve => setTimeout(resolve, 10))
        if (stage.sending) throw new Error('Context smoke did not settle')
      }
      const sessionId = stage.activeSessionId, observedAt = Date.now() - 1000
      ${seedSpeech}
      const turn = await stage.runtime.ingest({ id: 'context-smoke', kind: 'autonomous', source: 'desktop', at: Date.now(), candidate: {
        id: 'candidate-smoke', objectId: 'object-smoke', source: 'foreground', change: 'appeared',
        snapshot: { capturedAt: observedAt, targetHwnd: '123', sequence: 1 },
        target: { app: 'Synthetic player', title: 'Amber Lantern / Mira Vale', text: 'Public synthetic observation. '.repeat(40) }
      } })
      seedSpeech(stage, sessionId, turn)
      const saved = () => JSON.parse(window.aislingDesktop.storage.getItem('aisling.conversations.v1')).sessions
      const speech = saved().find(session => session.id === sessionId).messages[0]
      stage.send('你刚才说的是什么歌？'); await settled()
      const followUp = requests[1].messages
      stage.newConversation(); stage.send('新的会话'); await settled()
      const isolated = !JSON.stringify(requests[2]).includes('Amber Lantern')
      stage.switchSession(sessionId)
      const restored = stage.runtime.history[0].autonomousContext?.objectId === 'object-smoke'
      stage.send('/quiet')
      const quietStateRetained = stage.situationStatus.enabled && stage.autonomous.enabled
        && settings.config.desktopAwareness.quietCognitionEnabled === false
      stage.deleteSession(sessionId)
      await stage.setDesktopAwarenessEnabled(false)
      const collectionStopped = !stage.autonomous.enabled && !(await window.aislingDesktop.readDesktopContext()).enabled
      return { localWithoutProvider, collectionStopped, quietStateRetained, delivered: speech.content === '这首歌听起来有些忧伤。',
        basisSaved: speech.autonomousContext?.observedAt === observedAt && speech.autonomousContext?.deliveredAt >= observedAt,
        excerptBounded: speech.autonomousContext?.excerpt.length <= 240,
        basisInjected: followUp.some(message => message.content?.includes('[Past autonomous utterance basis]')),
        protocolClean: followUp.every(message => !('autonomousContext' in message)), isolated, restored,
        deleted: !saved().some(session => session.id === sessionId), calls: requests.length }
    })()`)
    for (const key of ['localWithoutProvider', 'collectionStopped', 'quietStateRetained', 'delivered', 'basisSaved', 'excerptBounded', 'basisInjected', 'protocolClean', 'isolated', 'restored', 'deleted'])
      assert.equal(report[key], true, key)
    assert.equal(report.calls, 3)
    console.log(JSON.stringify({ contextSmoke: 'passed', modelResponses: 'mocked', ...report }))
    clearTimeout(timeout)
    win.destroy()
    app.exit(0)
    return
  }

  if (process.env.AISLING_DESKTOP_CANDIDATE_SMOKE === '1') {
    const report = await contents.executeJavaScript(`(async () => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const stage = pinia._s.get('stage'), settings = pinia._s.get('settings')
      await settings.saveConsciousness({ ...settings.config.consciousness, baseUrl: 'https://smoke.invalid/v1', model: 'fixture', apiKey: 'synthetic' })
      await settings.acceptDesktopAwarenessConsent(settings.chatRecipient)
      const requests = []
      settings.activeChatProvider = { id: 'smoke', complete: async request => {
        requests.push(request)
        return { text: JSON.stringify({ decision: 'deliver', text: 'One candidate comment. (smoke)' }) }
      } }
      await stage.setDesktopAwarenessEnabled(true)
      for (let n = 0; n < 120; n++) {
        if (stage.autonomous.decisions.some(d => d.reason === 'output-delivered') && stage.autonomous.decisions.some(d => d.reason === 'duplicate')) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      const delivered = stage.autonomous.decisions.filter(d => d.reason === 'output-delivered')
      const duplicate = stage.autonomous.decisions.find(d => d.reason === 'duplicate' && d.candidateId === delivered[0]?.candidateId)
      const result = { deliveryCount: delivered.length, candidateId: delivered[0]?.candidateId, duplicateId: duplicate?.candidateId,
        gate: duplicate?.reason, policyCalls: requests.length, hasTarget: !!JSON.parse(requests[0]?.messages[1]?.content ?? 'null')?.opportunity?.target, historyRecorded: !!stage.autonomous.observations.find(o => o.candidateId === delivered[0]?.candidateId)?.recentReply }
      await stage.setDesktopAwarenessEnabled(false)
      return result
    })()`)
    assert.equal(report.deliveryCount, 1)
    assert.equal(report.duplicateId, report.candidateId)
    assert.equal(report.gate, 'duplicate')
    assert.equal(report.historyRecorded, true)
    assert.equal(report.hasTarget, true)
    assert.equal(report.policyCalls, 1)
    console.log(JSON.stringify({ candidateSmoke: 'passed', realNativeCapture: true, modelResponses: 'mocked', ...report }))
    clearTimeout(timeout)
    win.destroy()
    app.exit(0)
    return
  }

  if (process.env.AISLING_MINIMIZE_SMOKE === '1') {
    const view = win.contentView.children[0]
    const before = view.getBounds()
    win.minimize()
    win.emit('resize') // Reproduce a delayed Windows resize while content size is 0×0.
    assert.deepEqual(view.getBounds(), before, 'minimizing must not erase the Stage view bounds')
    win.restore()
    await new Promise(resolve => setTimeout(resolve, 200))
    const [width, height] = win.getContentSize()
    assert.deepEqual(view.getBounds(), { x: 0, y: 0, width, height })
    assert.equal(await contents.executeJavaScript('!!document.querySelector(".stage")'), true)
    console.log(JSON.stringify({ minimizeSmoke: 'passed' }))
    clearTimeout(timeout)
    win.destroy()
    app.exit(0)
    return
  }

  // Feed the host's real hit testing without sampling the user's pointer.
  const primaryWorkArea = screen.getPrimaryDisplay().workArea
  const outside = { x: primaryWorkArea.x, y: primaryWorkArea.y }
  let cursor = outside
  screen.getCursorScreenPoint = () => cursor

  // Route transitions need a visible renderer; the smoke starts with a hidden Stage window.
  enterDesktopMode()
  returnToStage()
  if (process.env.AISLING_HISTORY_SETTING_SMOKE === '1') {
    const awarenessSettings = await contents.executeJavaScript(`(async () => {
    const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router
    await router.push('/settings/desktop-awareness')
    for (let n = 0; n < 50 && !document.querySelector('.awareness-page details'); n++)
      await new Promise(resolve => setTimeout(resolve, 50))
    const page = document.querySelector('.awareness-page')
    const advanced = page.querySelector('details')
    const toggle = page.querySelector('[role="switch"]')
    const dialog = page.querySelector('dialog')
    const initiallyCollapsed = !advanced.open
    toggle.click()
    const agreementRequired = dialog.open && dialog.querySelector('[type="submit"]').disabled
    dialog.querySelector('[type="button"]').click()
    return { initiallyCollapsed, cooldownOnly: advanced.querySelectorAll('input').length === 1
      && !!advanced.querySelector('[type="range"]'), agreementRequired, inactiveAfterDecline: !toggle.checked
      && !(await window.aislingDesktop.readDesktopContext()).enabled }
  })()`)
    assert.deepEqual(awarenessSettings, { initiallyCollapsed: true, cooldownOnly: true, agreementRequired: true, inactiveAfterDecline: true })
    console.log(JSON.stringify({ desktopAwarenessSettings: 'passed', ...awarenessSettings }))
    clearTimeout(timeout)
    win.destroy()
    app.exit(0)
    return
  }
  const nativeFetch = globalThis.fetch
  let searchUrl = ''
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://lite.duckduckgo.com/lite/?')) {
      searchUrl = String(url)
      const html = Array.from({ length: 6 }, (_, index) =>
        `<a class="result-link">Title ${index + 1}</a><div class="result-snippet">Snippet   ${index + 1}</div>`).join('')
      return new Response(html, { headers: { 'Content-Type': 'text/html' } })
    }
    return nativeFetch(url, options)
  }
  try {
    const searchUi = await contents.executeJavaScript(`(async () => {
      const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router
      const settings = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')
      await router.push('/settings/web-search')
      for (let n = 0; n < 50 && !document.querySelector('.settings-module .module-toggle input'); n++)
        await new Promise(resolve => setTimeout(resolve, 50))
      const module = document.querySelector('.settings-module')
      const toggle = module?.querySelector('.module-toggle input')
      if (!toggle) throw new Error('Web Search settings did not render at ' + location.pathname)
      const provider = settings.config.webSearch.providerType
      const hasKeyField = !!module.querySelector('input[type=password]')
      const initiallyOn = toggle.checked
      toggle.click()
      for (let n = 0; n < 50 && settings.activeWebSearchTool; n++)
        await new Promise(resolve => setTimeout(resolve, 20))
      const disabledBeforeSearch = !settings.activeWebSearchTool
      toggle.click()
      for (let n = 0; n < 50 && !settings.activeWebSearchTool; n++)
        await new Promise(resolve => setTimeout(resolve, 20))
      if (!settings.activeWebSearchTool) throw new Error('Web Search toggle did not enable the tool')
      const results = await settings.activeWebSearchTool.run({ query: 'OpenAI' })
      toggle.click()
      for (let n = 0; n < 50 && settings.activeWebSearchTool; n++)
        await new Promise(resolve => setTimeout(resolve, 20))
      const toolDisabled = !settings.activeWebSearchTool
      const savedSearch = JSON.parse(window.aislingDesktop.storage.getItem('aisling.config.v1')).webSearch
      await router.push('/')
      return { provider, hasKeyField, initiallyOn, disabledBeforeSearch, results, toolDisabled, savedSearch }
    })()`)
    assert.equal(searchUi.provider, 'duckduckgo')
    assert.equal(searchUi.hasKeyField, false)
    assert.equal(searchUi.initiallyOn, true)
    assert.equal(searchUi.disabledBeforeSearch, true)
    assert.equal(searchUi.results, Array.from({ length: 5 }, (_, index) => `Title ${index + 1}\nSnippet ${index + 1}`).join('\n\n'))
    assert.equal(searchUi.toolDisabled, true)
    assert.deepEqual(searchUi.savedSearch, { providerType: 'duckduckgo', enabled: false })
    assert.equal(new URL(searchUrl).searchParams.get('q'), 'OpenAI')
  }
  finally {
    globalThis.fetch = nativeFetch
  }

  const desktopScreenshot = path.join(app.getPath('userData'), 'desktop-prod-smoke.png')
  const entryScreenshot = path.join(app.getPath('userData'), 'desktop-entry-smoke.png')
  if (process.env.AISLING_LAYOUT_SMOKE === '1') {
    assert.equal(await contents.executeJavaScript(`(async () => {
      for (let n = 0; n < 100; n++) {
        if (document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('presentation')?.stageLayout) return true
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return false
    })()`), true, 'Stage geometry must be ready before desktop inheritance')
  }
  const contextId = await contents.executeJavaScript('window.__smokeContext = crypto.randomUUID()')
  for (let i = 0; i < 2; i++) {
    cursor = outside
    enterDesktopMode()
    const floatingWindow = BaseWindow.getAllWindows().find(window => window !== win)
    assert.equal(floatingWindow?.isAlwaysOnTop(), true)
    const { x, y } = floatingWindow.getContentBounds()
    const outsideFloatingWindow = { x: x - 1, y }
    cursor = outsideFloatingWindow
    assert.equal(await contents.executeJavaScript('window.aislingDesktop.getMode()'), 'desktop')
    assert.equal(await contents.executeJavaScript('document.querySelectorAll(".desktop-surface").length'), 1)
    assert.equal(await contents.executeJavaScript('window.__smokeContext'), contextId)
    assert.equal(await contents.executeJavaScript(`(async () => {
      for (let n = 0; n < 100; n++) {
        if (document.querySelector('.desktop-surface .character.entered .live2d-canvas')) return true
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return false
    })()`), true, 'Live2D must appear and replay the entrance after every switch')
    assert.equal(await contents.executeJavaScript(`(() => {
      const presence = document.querySelector('.desktop-surface .presence')
      const canvas = document.querySelector('.desktop-surface .live2d-canvas')
      return canvas.getBoundingClientRect().height > presence.getBoundingClientRect().height
    })()`), true, 'the complete model canvas must extend behind the desktop bottom edge')
    if (process.env.AISLING_LAYOUT_SMOKE === '1') {
      const work = screen.getDisplayMatching(floatingWindow.getContentBounds()).workArea
      cursor = { x: work.x + work.width / 2, y: work.y + work.height / 2 }
      try {
        for (const direction of [-1, 1]) {
          cursor = { ...cursor, x: work.x + work.width / 2 }
          await contents.executeJavaScript('window.aislingDesktop.setDragging(true)')
          await new Promise(resolve => setTimeout(resolve, 60))
          cursor = { ...cursor, x: cursor.x + direction * work.width * 4 }
          await new Promise(resolve => setTimeout(resolve, 120))
          await contents.executeJavaScript('window.aislingDesktop.setDragging(false)')
          const bounds = floatingWindow.getContentBounds()
          const expected = direction < 0 ? work.x - bounds.width * 0.55 : work.x + work.width - bounds.width * 0.45
          assert.ok(Math.abs(bounds.x - Math.round(expected)) <= 1, 'both edges must allow a partial character')
          cursor = { x: direction < 0 ? work.x + 12 : work.x + work.width - 12, y: work.y + work.height / 2 }
          const ui = await contents.executeJavaScript(`(async () => {
            document.querySelector('.character-hit').click()
            await new Promise(resolve => setTimeout(resolve, 0))
            const composer = document.querySelector('.desktop-composer').getBoundingClientRect()
            document.querySelector('.character-hit').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
            return { composer: { left: composer.left + screenX, right: composer.right + screenX, width: composer.width }, backRemoved: !document.querySelector('.return-button') }
          })()`)
          assert.ok(ui.composer.width <= 320 && ui.composer.width > 150)
          assert.ok(ui.composer.left >= work.x && ui.composer.right <= work.x + work.width, JSON.stringify({work,bounds,ui}))
          assert.equal(ui.backRemoved, true)
          await new Promise(resolve => setTimeout(resolve, 30))
          assert.equal(desktopMenus.length, direction < 0 ? 1 : 2)
          const menu = desktopMenus.at(-1)
          assert.ok(menu)
          assert.deepEqual(menu.options, { window: floatingWindow })
        }
      } finally { cursor = outside }
      console.log(JSON.stringify({ desktopLayout: 'passed', partialDrag: 'both edges', composer: '320px maximum' }))
      clearTimeout(timeout)
      win.destroy()
      app.exit(0)
      return
    }
    if (i === 0) {
      await new Promise(resolve => setTimeout(resolve, 300))
      writeFileSync(entryScreenshot, (await contents.capturePage()).toPNG())
      await new Promise(resolve => setTimeout(resolve, 600))
      assert.equal(await contents.executeJavaScript('!document.querySelector(".desktop-surface .speech-bubble:not([hidden]), .desktop-surface .desktop-composer")'), true)
      const hitPoint = await contents.executeJavaScript(`(() => {
        const hit = document.querySelector('.desktop-surface .character-hit')
        if (!hit) return null
        const bounds = hit.getBoundingClientRect()
        const x = Math.round(bounds.x + bounds.width / 2)
        const y = Math.round(bounds.y + bounds.height / 2)
        return document.elementFromPoint(x, y)?.closest('.character-hit') === hit ? { x, y } : null
      })()`)
      assert.ok(hitPoint, 'the character must have a hittable hover point')
      const bounds = floatingWindow.getContentBounds()
      cursor = { x: bounds.x + hitPoint.x, y: bounds.y + hitPoint.y }
      await new Promise(resolve => setTimeout(resolve, 350))
      const desktopUi = await contents.executeJavaScript(`(async () => {
        const settings = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')
        settings.activeChatProvider = { id: 'smoke', complete: async request => ({ text: 'Echo: ' + request.messages.at(-1).content }) }
        const root = document.querySelector('.desktop-surface')
        // The 300 ms hover timer and Vue render may finish after the host's fixed delay.
        for (let n = 0; n < 100 && !root.querySelector('.desktop-composer'); n++)
          await new Promise(resolve => setTimeout(resolve, 50))
        const composer = root.querySelector('.desktop-composer')
        const composerWidth = composer?.getBoundingClientRect().width
        if (composer) {
          const input = composer.querySelector('input')
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
          setter.call(input, 'desktop smoke')
          input.dispatchEvent(new Event('input', { bubbles: true }))
          composer.requestSubmit()
        }
        for (let n = 0; n < 40 && !root.querySelector('.speech-bubble .line'); n++)
          await new Promise(resolve => setTimeout(resolve, 50))
        const reply = root.querySelector('.speech-bubble .line')?.textContent
        return { entered: !!root.querySelector('.character.entered'), composerShown: !!composer, composerWidth, reply }
      })()`)
      assert.equal(desktopUi.entered, true)
      assert.equal(desktopUi.composerShown, true)
      assert.equal(desktopUi.composerWidth, 320)
      assert.match(desktopUi.reply, /desktop smoke/)
      cursor = outsideFloatingWindow
      // The host must sample the leave before the renderer starts its hide timer.
      await contents.executeJavaScript(`(async () => {
        for (let n = 0; n < 20 && document.querySelector('.desktop-composer'); n++)
          await new Promise(resolve => setTimeout(resolve, 50))
      })()`)
      assert.equal(await contents.executeJavaScript('!document.querySelector(".desktop-composer")'), true)
      assert.equal(await contents.executeJavaScript(`(() => {
        document.querySelector('.character-hit').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        return !document.querySelector('.return-button')
      })()`), true)
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(desktopMenus.length, 1)
      const menu = desktopMenus[0].menu
      assert.deepEqual(menu.items.map(item => item.type), ['checkbox', 'checkbox', 'normal', 'separator', 'normal'])
      assert.equal(menu.items[1].checked, true)
      await contents.executeJavaScript(`document.querySelector('.desktop-surface').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`)
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(desktopMenus.length, 2, 'the character edge also opens the menu')
      await new Promise(resolve => setTimeout(resolve, 100))
      const desktopImage = await contents.capturePage()
      assert.equal(desktopImage.toBitmap()[3], 0, 'desktop corner must be transparent')
      writeFileSync(desktopScreenshot, desktopImage.toPNG())
      menu.items[2].click()
    }
    else returnToStage()
    assert.equal(await contents.executeJavaScript('window.aislingDesktop.getMode()'), 'stage')
    assert.equal(win.contentView.children[0].webContents, contents)
  }
  // Session title, user message and one assistant reply all contain the prompt.
  assert.equal(await contents.executeJavaScript('(document.body.innerText.match(/desktop smoke/g) || []).length'), 3)
  enterDesktopMode()
  returnToStage(true)
  assert.equal(win.isMinimized(), true, 'hiding Aisling must leave Stage minimized in the background')
  assert.equal(await contents.executeJavaScript('window.aislingDesktop.getMode()'), 'stage')
  win.restore()
  enterDesktopMode()
  BaseWindow.getAllWindows().find(window => window !== win).close()
  assert.equal(await contents.executeJavaScript('window.aislingDesktop.getMode()'), 'stage')
  writeFileSync(screenshot, (await contents.capturePage()).toPNG())
  // Exercise invoke and the sandboxed context bridge with a synthetic JPEG from Main.
  const observationChannel = 'aisling:desktop-awareness:read'
  const requestId = randomUUID()
  const jpeg = Uint8Array.from(pixelImage.toJPEG(84))
  ipcMain.removeHandler(observationChannel)
  ipcMain.handle(observationChannel, (event, request) => {
    if (event.sender === contents && request?.requestId === requestId && request.image === true)
      return { requestId, frame: { jpeg, width: 100, height: 100 } }
  })
  const binary = await contents.executeJavaScript(`(async () => {
    const { requestId, frame } = await window.aislingDesktop.observeDesktopWindow(${JSON.stringify(requestId)}, false, true)
    const exact = frame.jpeg instanceof Uint8Array && frame.jpeg.buffer instanceof ArrayBuffer
      && frame.jpeg.byteOffset === 0 && frame.jpeg.byteLength === frame.jpeg.buffer.byteLength
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', frame.jpeg.buffer)),
      byte => byte.toString(16).padStart(2, '0')).join('')
    const bitmap = await createImageBitmap(new Blob([frame.jpeg.buffer], { type: 'image/jpeg' }))
    const dimensions = [bitmap.width, bitmap.height]
    bitmap.close()
    return { requestId, exact, hash, dimensions, grid: 'grid' in frame }
  })()`)
  assert.deepEqual(binary, { requestId, exact: true, hash: createHash('sha256').update(jpeg).digest('hex'),
    dimensions: [100, 100], grid: false })
  ipcMain.removeHandler(observationChannel)
  console.log(JSON.stringify({ ok: true, ...result, binaryWindowObservation: true }))
  console.log(`Screenshot: ${screenshot}`)
  console.log(`Desktop screenshot: ${desktopScreenshot}`)
  console.log(`Entry screenshot: ${entryScreenshot}`)
  clearTimeout(timeout)
  win.destroy()
  app.exit(0)
})().catch((error) => {
  console.error(error)
  clearTimeout(timeout)
  app.exit(1)
})
