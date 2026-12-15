const { app, BaseWindow, WebContentsView, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, screen, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { formationFailure } = require('./note-formation-errors.mjs')
const { randomUUID } = require('node:crypto')
const ICON_PATH = path.join(__dirname, 'assets', 'desktop-mode.png')
const WINDOWS_ICON_PATH = path.join(__dirname, 'assets', 'desktop-mode.ico')
const { createDesktopObserver } = require('./desktop-activity.cjs')
const { createDesktopVisual } = require('./desktop-visual.cjs')
const { createDesktopEvidence } = require('./desktop-evidence.cjs')
const { observationGrant } = require('./observation-contract.mjs')
const desktopPolicy = require('./desktop-awareness-policy.json')
const { createTypeSafeJudge, normalizeConversation } = require('./desktop-judge.cjs')
const {
  buildStageUrl,
  isBuiltRendererAvailable,
  registerStageScheme,
  registerStageProtocol,
} = require('./desktop-protocol.cjs')
const { registerStorageIpc, readStoredConfig, updateStoredConfig, readStoredLanguage, readDesktopData,
  writeDesktopData,configureMemoryLifecycle } = require('./desktop-store.cjs')

// Must run before app.whenReady(): this makes `aisling://` a standard, secure
// origin so the built renderer keeps working localStorage + history routing.
registerStageScheme()

const DEFAULT_STAGE_URL = 'http://localhost:5174'
const DEV_STAGE_ORIGINS = new Set([DEFAULT_STAGE_URL, 'http://127.0.0.1:5174'])
const desktopObserver = createDesktopObserver({ onStatus: observerStatusChanged, diagnostic: writeDesktopDiagnostic })
const desktopVisual = createDesktopVisual()
const desktopEvidence = createDesktopEvidence({ windows: desktopVisual, observer: desktopObserver,
  config: () => ({ desktopAwareness: readDesktopAwarenessPolicy() }) })
const semanticJudge = createTypeSafeJudge()
/** @type {{ id:string, sender:number, controller:AbortController, epoch:number }|undefined} */
let attentionRequest
const desktopDiagnosticsEnabled = process.env.AISLING_DESKTOP_DIAGNOSTICS === '1'
const desktopDiagnosticFile = path.join(__dirname, '..', '..', '.local', 'desktop-awareness-diagnostics.jsonl')
const desktopDiagnosticSession = desktopDiagnosticsEnabled ? randomUUID() : undefined
/** @type {import('node:fs').WriteStream | undefined} */
let desktopDiagnosticStream
let desktopDiagnosticFailed = false

function desktopDiagnosticArguments() {
  return desktopDiagnosticsEnabled ? ['--aisling-desktop-diagnostics'] : []
}

const runtimeEvents = new Set(['kernel-start', 'kernel-ready', 'kernel-exit', 'sample-success', 'sample-failed',
  'kernel-handshake', 'kernel-read-sent', 'kernel-packet-rejected', 'kernel-read-failed', 'kernel-clock-adjusted',
  'source-register', 'source-rejected', 'registry-update', 'media-count', 'candidate-created', 'competition-skipped',
  'attention-fetch', 'attention-result', 'attention-dispatch', 'attention-rejected', 'emotion-fetch', 'emotion-result',
  'chat-fetch', 'chat-response', 'chat-parse-rejected', 'chat-result', 'activity-update', 'delivery-accepted', 'delivery-rejected', 'speech-start', 'speech-playback', 'speech-failed'])
const runtimeCodes = new Set(['disabled', 'starting', 'ready', 'unavailable', 'stopping', 'kernel-start-failed',
  'handoff-missing', 'handoff-expired', 'window-ineligible', 'shell-target', 'window-changed', 'window-sampling-failed', 'window-image-unusable', 'media-sample-unavailable',
  'kernel-exited', 'kernel-io', 'kernel-timeout', 'kernel-not-running', 'kernel-read-busy', 'capture-deadline',
  'kernel-invalid-packet', 'kernel-packet-future', 'kernel-packet-expired', 'kernel-sequence-mismatch', 'kernel-response-timeout', 'kernel-handshake-timeout',
  'readback-unavailable', 'readback-target-mismatch', 'readback-before-request', 'readback-expired',
  'pool-changed', 'content-ready', 'completion-limit', 'reasoning-only', 'missing-content', 'unsupported-content',
  'response-json-error', 'response-shape-error', 'fetch-error', 'provider-error', 'stream-error',
  'policy-tool-calls', 'policy-output-limit', 'policy-json', 'policy-shape', 'policy-text',
  'activity-commit-error', 'stage-delivery-failed',
  'invalid-sample', 'identity-unconfirmed', 'identity-unavailable', 'identity-not-foreground', 'identity-title-changed',
  'identity-sample-replaced', 'identity-sample-expired', 'uia-present', 'uia-empty', 'candidate', 'foreground-stabilizing', 'foreground-unavailable',
  'media-absent', 'media-metadata-unavailable', 'media-invalid-or-ambiguous', 'media-stable', 'media-stabilizing', 'media-ambiguous',
  'attention-disabled', 'chat-permission', 'quiet', 'deduplicated', 'no-eligible-candidate', 'attention-budget',
  'policy-in-flight', 'busy-or-unavailable', 'decision-budget', 'decision-spacing', 'competition-changed',
  'missing-visual-evidence', 'frame-unavailable', 'attention-readback-stale', 'attention-visual-stale', 'attention-permission', 'background-permission',
  'ok', 'none', 'invalid-choice', 'invalid-request', 'timeout', 'network-error', 'http-error', 'invalid-response',
  'cancelled', 'unauthorized', 'stale-evidence', 'busy', 'bridge-error', 'deliver', 'model-defer', 'invalid-output',
  'provider-failed', 'provider-timeout', 'committed', 'rejected', 'delivered', 'deadline', 'target-stale', 'environment-changed',
  'visual-stale', 'context-stale', 'expression-suppressed', 'policy-or-validation-error', 'no-cognitive-gain',
  'human-interaction', 'desktop-unavailable', 'provider-changed', 'history-setting', 'quiet-cognition-permission',
  'visual-disabled', 'desktop-authorization', 'speech-error', 'speech-unconfigured', 'profile-in-use'])
const awarenessFlags = ['enabled', 'visualEnabled', 'backgroundEnabled', 'attentionEnabled', 'attentionImagesEnabled',
  'desktopChatEnabled', 'situationEnabled', 'policyReplyHistoryEnabled', 'quietCognitionEnabled']
const environmentEvents = new Set(['environment-request', 'environment-sample', 'environment-evidence', 'environment-wire', 'environment-result'])
const environmentStatuses = new Set(['unmatched', 'waiting-focus', 'frame-unavailable', 'unsupported-image-route',
  'fetch-start', 'headers-received', 'failed', 'generation-failed', 'empty', 'not-delivered', 'unavailable-replied'])
const observationPhases = new Set(['authorization', 'entry', 'source-binding', 'text', 'aggregation', 'candidate', 'task',
  'provider', 'result', 'write'])
const observationReasons = new Set(['enabled', 'not-authorized', 'prerequisites', 'route-changed', 'save-failed',
  'received', 'bound', 'source-unavailable', 'identity-or-idle', 'empty', 'filtered', 'usable', 'repeated', 'out-of-order',
  'window-changed', 'sampling-gap', 'generated', 'erasure-pending', 'source-changed', 'capacity', 'deduplicated',
  'persisted', 'expired', 'revoked', 'queued', 'dispatched', 'started', 'proposed', 'committed', 'receipt-confirmed', 'closing'])
const observationCounts = new Map()
let observationFlush

function recordObservationStage(phase, reason, count = 1) {
  if (!desktopDiagnosticsEnabled || !observationPhases.has(phase)) return
  const safeReason = observationReasons.has(reason) ? reason : formationFailure(reason).code
  const key = phase + ':' + safeReason
  observationCounts.set(key, (observationCounts.get(key) ?? 0) + count)
  observationFlush ??= setTimeout(() => {
    observationFlush = undefined
    for (const [key, count] of observationCounts) {
      const [phase, reason] = key.split(':')
      writeDesktopDiagnostic({ type: 'observation-stage', phase, reason, count })
    }
    observationCounts.clear()
  }, 2000).unref()
}

/** Local JSONL only. A broken diagnostic sink must not affect capture or models. */
function writeDesktopDiagnostic(record, identity = undefined) {
  if (!desktopDiagnosticsEnabled || desktopDiagnosticFailed || !record || typeof record.type !== 'string') return
  if (['chat-first-text', 'chat-tool-round', 'chat-provider-result'].includes(record.type)) return
  try {
    let safe = { type: record.type }
    if (identity && record.type === 'desktop-runtime-start') Object.assign(safe, identity)
    else if (record.type === 'observation-stage') {
      safe = { type: record.type, phase: record.phase, reason: record.reason, count: record.count }
    } else if (record.type === 'desktop-main-config' || record.type === 'desktop-renderer-config') {
      safe.settings = Object.fromEntries([...awarenessFlags, 'chatAuthorized', 'attentionGranted', 'imagesGranted',
        'visualGranted', 'backgroundGranted', 'runtimeEnabled', 'recipientBound'].filter(key => typeof record.settings?.[key] === 'boolean')
        .map(key => [key, record.settings[key]]))
      if (Number.isInteger(record.settings?.cooldownSeconds)) safe.settings.cooldownSeconds = record.settings.cooldownSeconds
      if (['normal', 'quiet', 'invited'].includes(record.settings?.preference)) safe.settings.preference = record.settings.preference
      if (runtimeCodes.has(record.status)) safe.status = record.status
    } else if (environmentEvents.has(record.type)) {
      for (const key of ['requestId', 'turnId']) {
        if (typeof record[key] === 'string' && /^[a-f0-9-]{36}$/i.test(record[key])) safe[key] = record[key]
      }
      if (['foreground', 'current-page', 'media', 'recent-activity', 'unmatched'].includes(record.goal)) safe.goal = record.goal
      if (['capture', 'delivery'].includes(record.phase)) safe.phase = record.phase
      if (runtimeCodes.has(record.status) || environmentStatuses.has(record.status)) safe.status = record.status
      if (runtimeCodes.has(record.reason)) safe.reason = record.reason
      for (const key of ['notBefore', 'capturedAt', 'sequence', 'imageSequence', 'imageCapturedAt']) {
        if (Number.isSafeInteger(record[key]) && record[key] > 0) safe[key] = record[key]
      }
      for (const [key, max] of Object.entries({ count: 12, imageCount: 1, imageBytes: 400_000, imageWidth: 1600,
        imageHeight: 1200, httpStatus: 599, attachmentIndex: 0 })) {
        if (Number.isSafeInteger(record[key]) && record[key] >= 0 && record[key] <= max) safe[key] = record[key]
      }
      for (const key of ['sourceVerified', 'uiaPresent', 'artistPresent', 'supportsImages', 'redirectBlocked', 'fromStageHandoff']) {
        if (typeof record[key] === 'boolean') safe[key] = record[key]
      }
      for (const key of ['imageHash', 'sourceHash', 'mediaHash']) {
        if (typeof record[key] === 'string' && /^[a-f0-9]{64}$/.test(record[key])) safe[key] = record[key]
      }
      if (record.imageMime === 'image/jpeg') safe.imageMime = record.imageMime
    } else if (runtimeEvents.has(record.type)) {
      if (typeof record.requestId === 'string' && /^[a-f0-9-]{36}$/i.test(record.requestId)) safe.requestId = record.requestId
      const status = record.status ?? record.outcome
      if (runtimeCodes.has(status)) safe.status = status
      if (runtimeCodes.has(record.reason)) safe.reason = record.reason
      if (['kernel-packet-rejected', 'kernel-clock-adjusted'].includes(record.type) && Number.isSafeInteger(record.durationMs) && record.durationMs >= 0
        && record.durationMs <= 86400_000) safe.durationMs = record.durationMs
      if ((record.type === 'media-count' || record.type === 'candidate-created') && Number.isInteger(record.count) && record.count >= 0 && record.count <= 12) safe.count = record.count
    } else if (!['p2-b-context', 'p2-b-request-start', 'p2-b-request-end', 'p2-b-delivery', 'context-assembled'].includes(record.type)) return
    if (record.type.startsWith('p2-') || record.type === 'context-assembled') {
      if (!['p2-b-context', 'p2-b-request-start', 'p2-b-request-end', 'p2-b-delivery', 'context-assembled'].includes(record.type)) return
      // Activity diagnostics accept metadata only, even with reply-text opt-in.
      safe = { type: record.type }
      for (const key of ['conversationId', 'turnId']) {
        if (typeof record[key] === 'string' && /^[a-f0-9-]{36}$/i.test(record[key])) safe[key] = record[key]
      }
      if (typeof record.requestId === 'string' && /^[a-f0-9-]{36}:\d+$/i.test(record.requestId)) safe.requestId = record.requestId
      for (const key of ['startedAt', 'finishedAt', 'durationMs', 'revision', 'contextChars', 'round',
        'historyTokens', 'requiredTokens', 'selectedMessages', 'omittedMessages', 'basisCount']) {
        if (Number.isFinite(record[key]) && record[key] >= 0) safe[key] = record[key]
      }
      for (const key of ['injected', 'delivered', 'statePresent', 'recallIncluded', 'noteIncluded', 'activityDerivedHistoryIncluded',
        'activityObservationQuery', 'situationSelected']) {
        if (typeof record[key] === 'boolean') safe[key] = record[key]
      }
      if (typeof record.scopeMatched === 'boolean' || record.scopeMatched === 'unknown') safe.scopeMatched = record.scopeMatched
      if (['user-text', 'autonomous', 'visual', 'system'].includes(record.source)) safe.source = record.source
      if (['delivered', 'empty', 'generation-failed', 'not-delivered', 'unavailable-replied'].includes(record.outcome)) safe.outcome = record.outcome
      if (['stale-observation', 'feature-disabled', 'scope-unknown', 'target-mismatch',
        'context-limit', 'context-budget', 'context-stale', 'context-error', 'context-unavailable', 'unsupported-source',
        'injected', 'session-window', 'candidate-only', 'observation-only'].includes(record.reason)) safe.reason = record.reason
    }
    const line = JSON.stringify({ ...safe, at: Number.isFinite(record.at) ? record.at : Date.now(), sessionId: desktopDiagnosticSession })
    if (line.length > 16000) return
    if (!desktopDiagnosticStream) {
      fs.mkdirSync(path.dirname(desktopDiagnosticFile), { recursive: true })
      desktopDiagnosticStream = fs.createWriteStream(desktopDiagnosticFile, { flags: 'a' })
      desktopDiagnosticStream.on('error', () => {
        desktopDiagnosticFailed = true
        console.warn('[desktop-awareness] diagnostic file unavailable; diagnostic logging stopped.')
      })
      console.log(`[desktop-awareness] diagnostics: ${desktopDiagnosticFile}`)
      desktopDiagnosticStream.write(`${JSON.stringify({ at: Date.now(), type: 'diagnostics-started', sessionId: desktopDiagnosticSession,
        schema: 'desktop-runtime-v2' })}\n`)
    }
    if (desktopDiagnosticStream.writableLength < 65536 || desktopDiagnosticStream.writableLength === undefined) desktopDiagnosticStream.write(`${line}\n`)
  }
  catch { desktopDiagnosticFailed = true }
}
/** @type {AbortController | undefined} */
let emotionAbort

/**
 * Resolves the Jev API key: the frontend-saved config wins, then the
 * `TYPESAFE_API_KEY` environment variable as a fallback. The saved value is
 * never written back to the environment and never logged.
 * @returns {string}
 */
function resolveJevApiKey() {
  const config = readStoredConfig()
  const awareness = config && typeof config.desktopAwareness === 'object'
    ? /** @type {Record<string, unknown>} */ (config.desktopAwareness)
    : undefined
  const saved = awareness ? awareness.jevApiKey : undefined
  if (typeof saved === 'string' && saved.trim())
    return saved.trim()
  return process.env.TYPESAFE_API_KEY || ''
}

// Matches the renderer's paper/ink --bg so the window does not flash before the Stage paints.
const stageBackground = () => nativeTheme.shouldUseDarkColors ? '#0F0F1A' : '#F4ECD8'

/** @type {import('electron').BaseWindow | undefined} */
let mainWindow
let tray
/** @type {import('electron').BaseWindow | undefined} */
let desktopWindow
/** @type {import('electron').WebContentsView | undefined} */
let stageView
let mode = 'stage'
let switching = false
let quitting = false
let desktopSize = { width: 360, height: 460 }
let desktopDisplayId
let pointerTimer
let pointerBusy = false
let pointerKind = 'none'
let pointerIgnored
let dragTimer
let desktopAlwaysOnTop = true

function stopDesktopPointer() {
  stopDesktopDrag()
  clearInterval(pointerTimer)
  pointerTimer = undefined
  pointerBusy = false
  pointerKind = 'none'
  pointerIgnored = undefined
}

function stopDesktopDrag() {
  clearInterval(dragTimer)
  dragTimer = undefined
}

// Allow the character center just beyond either screen edge, leaving a small half visible.
function clampDesktopX(x, width, work) {
  return Math.round(Math.max(work.x - width * 0.55, Math.min(work.x + work.width - width * 0.45, x)))
}

function startDesktopDrag() {
  if (mode !== 'desktop' || !desktopWindow || desktopWindow.isDestroyed() || dragTimer) return
  const desktop = desktopWindow
  const start = screen.getCursorScreenPoint().x
  // On Windows at fractional DPI, getBounds() rounds the outer frame up.
  // setPosition() reuses that size and grows the window on every move.
  const from = desktop.getContentBounds()
  dragTimer = setInterval(() => {
    if (desktop.isDestroyed()) return stopDesktopDrag()
    const display = screen.getAllDisplays().find(item => item.id === desktopDisplayId)
      ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const bounds = desktop.getContentBounds()
    const work = display.workArea
    const x = clampDesktopX(from.x + screen.getCursorScreenPoint().x - start, from.width, work)
    const y = work.y + work.height - from.height
    if (x !== bounds.x || y !== bounds.y)
      desktop.setContentBounds({ x, y, width: from.width, height: from.height })
  }, 16)
}

function updateDesktopPointer(kind) {
  if (!desktopWindow || desktopWindow.isDestroyed() || !stageView) return
  const ignore = !dragTimer && kind === 'none'
  if (pointerIgnored !== ignore) {
    desktopWindow.setIgnoreMouseEvents(ignore, { forward: true })
    pointerIgnored = ignore
  }
  if (pointerKind !== kind) {
    pointerKind = kind
    stageView.webContents.send('aisling:desktop-pointer', kind)
  }
}

async function pollDesktopPointer() {
  if (mode !== 'desktop' || !desktopWindow || !stageView) return
  const point = screen.getCursorScreenPoint()
  const bounds = desktopWindow.getContentBounds()
  const x = point.x - bounds.x
  const y = point.y - bounds.y
  stageView.webContents.send('aisling:cursor', x, y)
  if (pointerBusy) return
  if (dragTimer) {
    updateDesktopPointer('character')
    return
  }
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) {
    updateDesktopPointer('none')
    return
  }
  pointerBusy = true
  const desktop = desktopWindow
  try {
    const kind = await stageView.webContents.executeJavaScript(`(() => {
      const target = document.elementFromPoint(${x}, ${y})
      if (target?.closest('.character-hit')) return 'character'
      if (target?.closest('.desktop-composer')) return 'input'
      return target?.closest('[data-desktop-hit]') ? 'ui' : 'none'
    })()`)
    if (mode === 'desktop' && desktopWindow === desktop) updateDesktopPointer(kind)
  }
  catch { /* renderer may be loading or switching windows */ }
  finally { pointerBusy = false }
}
let ipcRegistered = false
let appEventsRegistered = false

/**
 * Origin of a Stage URL. Electron registers `aisling` as standard+secure, but
 * Node's `new URL()` (used in the main process) does not know that and returns
 * `"null"` for non-special schemes, so the custom scheme is handled explicitly.
 * @param {string} value
 * @returns {string | null}
 */
function stageOriginOf(value) {
  try {
    const url = new URL(value)
    if (url.username || url.password) return null
    if (url.protocol === 'aisling:')
      return `aisling://${url.host}`
    return url.protocol === 'http:' ? url.origin : null
  }
  catch {
    return null
  }
}

/** @param {string} value @param {string} stageUrl */
function isStageUrl(value, stageUrl) {
  const a = stageOriginOf(value)
  const b = stageOriginOf(stageUrl)
  return Boolean(a && b && a === b)
}

/**
 * Resolves how the Stage is loaded:
 *  - `AISLING_STAGE_URL` set        → development (Vite dev server)
 *  - built renderer available       → production (`aisling://stage`)
 *  - otherwise                      → development fallback (keeps smoke/back-compat)
 * @returns {{ mode: 'dev' | 'prod', url: string, origin: string | null }}
 */
function resolveStageTarget(stageUrl = process.env.AISLING_STAGE_URL) {
  const url = stageUrl || (isBuiltRendererAvailable() || app.isPackaged ? buildStageUrl() : DEFAULT_STAGE_URL)
  const origin = stageOriginOf(url)
  if (origin === 'aisling://stage') return { mode: 'prod', url, origin }
  if (!app.isPackaged && DEV_STAGE_ORIGINS.has(origin)) return { mode: 'dev', url, origin }
  throw new Error('untrusted-stage-origin')
}

function configureDevProfile() {
  const explicit = process.env.AISLING_DEV_PROFILE
  if (!explicit) return
  const directory = explicit
  if (!path.isAbsolute(directory) || !fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory())
    throw new Error('dev-profile-must-be-an-existing-absolute-directory')
  const profile = fs.realpathSync(directory)
  if (path.relative(profile, directory) || fs.lstatSync(directory).isSymbolicLink())
    throw new Error('canonical-memory-profile-required')
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
}

/** @param {boolean} enabled @param {string} message @param {...unknown} rest */
function diagnostic(enabled, message, ...rest) {
  if (enabled)
    console.log(`[desktop] ${message}`, ...rest)
}

/** @param {unknown} error */
function describeError(error) {
  return error instanceof Error ? (error.stack || error.message) : String(error)
}

/** @param {boolean} diagnostics @param {(event: Electron.Event) => boolean} [deferQuit] */
function registerAppDiagnostics(diagnostics, deferQuit) {
  if (appEventsRegistered)
    return
  appEventsRegistered = true
  app.on('child-process-gone', (_event, details) => {
    diagnostic(diagnostics, `child-process-gone: type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`)
  })
  app.on('window-all-closed', () => {
    diagnostic(diagnostics, 'window-all-closed')
    app.quit()
  })
  app.on('before-quit', event => {
    quitting = true
    stopDesktopPointer()
    stopDesktopAwareness()
    if (deferQuit?.(event)) return
    if (stageView && !stageView.webContents.isDestroyed())
      stageView.webContents.close()
  })
}

function resizeView(window) {
  if (!stageView || window.isDestroyed()) return
  const [width, height] = window.getContentSize()
  if (width <= 0 || height <= 0) return
  const bounds = stageView.getBounds()
  if (bounds.width === width && bounds.height === height) return
  stageView.setBounds({ x: 0, y: 0, width, height })
}

function desktopBounds() {
  const display = screen.getAllDisplays().find(item => item.id === desktopDisplayId)
    ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { x, y, width, height } = display.workArea
  const w = Math.min(desktopSize.width, width)
  const h = Math.min(desktopSize.height, height)
  return { x: x + width - w - Math.min(24, Math.max(0, width - w)), y: y + height - h, width: w, height: h }
}

function enterDesktopMode() {
  if (mode === 'desktop' || !mainWindow || !stageView) return
  desktopDisplayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id
  desktopWindow = new BaseWindow({
    ...desktopBounds(), show: false, frame: false, transparent: true,
    backgroundColor: '#00000000', alwaysOnTop: desktopAlwaysOnTop, skipTaskbar: true,
    resizable: false, hasShadow: false, title: `Aisling Desktop v${app.getVersion()}`,
  })
  const desktop = desktopWindow
  desktop.setContentBounds(desktopBounds())
  desktop.setMenu(null)
  desktop.on('close', event => {
    if (!switching && !quitting) {
      event.preventDefault()
      returnToStage()
    }
  })
  desktop.on('closed', () => {
    if (desktopWindow === desktop) {
      stopDesktopPointer()
      desktopWindow = undefined
      if (!switching && !quitting && mode === 'desktop') returnToStage()
    }
  })
  desktop.on('resize', () => resizeView(desktop))
  switching = true
  mainWindow.contentView.removeChildView(stageView)
  desktop.contentView.addChildView(stageView)
  stageView.setBackgroundColor('#00000000')
  resizeView(desktop)
  mode = 'desktop'
  stageView.webContents.send('aisling:mode', mode)
  mainWindow.hide()
  desktop.show()
  // ponytail: one cursor probe every 33 ms; use native hit testing if this becomes measurable.
  pointerTimer = setInterval(() => void pollDesktopPointer(), 33)
  void pollDesktopPointer()
  switching = false
}

function showStage() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  stageView?.webContents.focus()
}

function returnToStage(background = false) {
  if (mode !== 'desktop' || !mainWindow || mainWindow.isDestroyed() || !stageView) return
  switching = true
  stopDesktopPointer()
  if (desktopWindow && !desktopWindow.isDestroyed())
    desktopWindow.contentView.removeChildView(stageView)
  mainWindow.contentView.addChildView(stageView)
  stageView.setBackgroundColor(stageBackground())
  resizeView(mainWindow)
  mode = 'stage'
  stageView.webContents.send('aisling:mode', mode)
  if (background) mainWindow.minimize()
  else showStage()
  desktopWindow?.destroy()
  desktopWindow = undefined
  desktopDisplayId = undefined
  switching = false
}

const desktopText = (en, zh) => readStoredLanguage() === 'zh-CN' ? zh : en
const trayMenu = () => Menu.buildFromTemplate([
  { label: desktopText('Always on top', '始终置顶'), type: 'checkbox', checked: desktopAlwaysOnTop, click: item => {
    desktopAlwaysOnTop = item.checked
    desktopWindow?.setAlwaysOnTop(item.checked)
  } },
  { label: desktopText('Show Aisling', '显示 Aisling'), type: 'checkbox', checked: mode === 'desktop', click: item => {
    if (item.checked) enterDesktopMode()
    else returnToStage(true)
  } },
  { label: desktopText('Electron stage', '打开舞台'), click: () => mode === 'desktop' ? returnToStage() : showStage() },
  { type: 'separator' },
  { label: desktopText('Quit', '退出'), click: () => app.quit() },
])

function openDesktopMenu() {
  if (mode !== 'desktop' || !desktopWindow || desktopWindow.isDestroyed()) return
  trayMenu().popup({ window: desktopWindow })
}

function refreshWindowMenu() {
  mainWindow?.setMenu(Menu.buildFromTemplate([
    { label: desktopText('File', '文件'), submenu: [
      { label: desktopText('Desktop Mode', '桌面模式'), icon: nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 }), click: enterDesktopMode },
      { type: 'separator' }, { label: desktopText('Quit', '退出'), role: 'quit' },
    ] },
    { label: desktopText('Edit', '编辑'), role: 'editMenu' },
    { label: desktopText('View', '视图'), role: 'viewMenu' },
    { label: desktopText('Window', '窗口'), role: 'windowMenu' },
  ]))
}

function stopEvidence() {
  attentionRequest?.controller.abort()
  desktopEvidence.permissions(false)
  desktopEvidence.reset()
  noteFormation?.resetObservation()
}

function observerStatusChanged(status) {
  if (status.health === 'unavailable' || status.health === 'stopping' || status.health === 'disabled') stopEvidence()
  if (status.health === 'starting' && status.enabled && !quitting) desktopEvidence.permissions(true)
  try {
    const contents = stageView?.webContents
    if (contents && !contents.isDestroyed()) contents.send('aisling:desktop-awareness:status', status)
  } catch { /* A replaced Stage receives status when it reattaches. */ }
}

function desktopMainConfig(grant) {
  if (!desktopDiagnosticsEnabled) return
  const saved = readDesktopAwarenessPolicy()
  const runtime = desktopObserver.status()
  writeDesktopDiagnostic({ type: 'desktop-main-config', status: runtime.health, settings: {
    ...Object.fromEntries(awarenessFlags.map(key => [key, saved?.[key] === true])),
    cooldownSeconds: saved?.cooldownSeconds ?? 30, recipientBound: Boolean(saved?.desktopChatRecipient),
    runtimeEnabled: runtime.enabled, visualGranted: grant.visual, backgroundGranted: grant.background,
    attentionGranted: grant.attention && !!resolveJevApiKey(), imagesGranted: grant.images && !!resolveJevApiKey(),
  } })
}

function stopDesktopAwareness() {
  stopEvidence()
  desktopObserver.stop()
}

function readDesktopAwarenessPolicy(config = readStoredConfig()) {
  const { desktopAwareness: awareness, consciousness: route } = /** @type {any} */ (config ?? {})
  const disabled = { enabled: false, cooldownSeconds: awareness?.cooldownSeconds, desktopChatEnabled: false, desktopChatRecipient: '' }
  const consent = awareness?.consent
  if (consent?.agreed !== true || consent.version !== desktopPolicy.version
    || !Number.isSafeInteger(consent.acceptedAt) || consent.acceptedAt <= 0 || consent.acceptedAt > Date.now()) return disabled
  const recipient = desktopChatRecipient(route)
  if (consent.recipient !== recipient) return disabled
  return { ...desktopPolicy.defaults, enabled: awareness.enabled === true, jevApiKey: awareness.jevApiKey,
    cooldownSeconds: awareness.cooldownSeconds, desktopChatEnabled: !!recipient, desktopChatRecipient: recipient }
}

function desktopChatRecipient(route) {
  try {
    const url = new URL(route.baseUrl.trim()), model = route.model.trim()
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && model) {
      const identity = JSON.stringify([route.providerType, url.origin + url.pathname.replace(/\/+$/, ''), model])
      if (identity.length <= 2048) return identity
    }
  } catch { /* Local consent may be granted without configuring Chat. */ }
  return ''
}

function observationAuthorization(config) {
  const { memory, consciousness } = /** @type {any} */ (config ?? {})
  const policy = readDesktopAwarenessPolicy(config)
  const recipient = desktopChatRecipient(consciousness)
  const grant = observationGrant(memory?.observation, policy.desktopChatRecipient)
  const canAuthorize = !!noteFormation && memory?.enabled === true && memory.formationEnabled === true
    && policy.enabled && !!policy.desktopChatRecipient && consciousness?.providerType === 'openai-compatible'
    && typeof consciousness.apiKey === 'string' && !!consciousness.apiKey.trim()
  const routeChanged = memory?.observationRouteChanged === true
    || !!memory?.observation && memory.observation.recipient !== recipient
  const state = routeChanged ? 'route-changed' : !canAuthorize ? 'prerequisites'
    : grant?.version === 2 ? 'enabled' : 'not-authorized'
  return { grant: routeChanged ? undefined : grant, recipient, status: {
    state, canAuthorize, canRevoke: !!memory?.observation || routeChanged,
  } }
}

function preserveObservationAuthorization(previous, next) {
  if (!next || typeof next !== 'object' || Array.isArray(next)) throw new Error('invalid-configuration')
  const memory = { ...next.memory }
  delete memory.observation
  delete memory.observationRouteChanged
  const stored = previous?.memory?.observation
  if (previous?.memory?.observationRouteChanged === true
    || stored && stored.recipient !== desktopChatRecipient(next.consciousness)) memory.observationRouteChanged = true
  else if (stored) memory.observation = stored
  return { ...next, memory }
}

/**
 * Creates the real Stage window. `show: false` exists only for smoke callers;
 * the executable main entry always passes `show: true`.
 * @param {{ show?: boolean, diagnostics?: boolean, stageUrl?: string, noteV2?: boolean }} [options]
 */
async function createWindow(options = {}) {
  const show = options.show ?? true
  const diagnostics = options.diagnostics ?? true
  const { url: stageUrl } = resolveStageTarget(options.stageUrl)
  if (stageUrl.startsWith('aisling:'))
    registerStageProtocol()
  const preloadPath = path.join(__dirname, 'preload.cjs')

  diagnostic(diagnostics, 'creating Stage window')
  diagnostic(diagnostics, `preload: ${preloadPath}`)
  mainWindow = new BaseWindow({
    show,
    width: 1120,
    height: 760,
    minWidth: 720,
    minHeight: 560,
    center: true,
    title: `Aisling v${app.getVersion()}`,
    icon: process.platform === 'win32' ? WINDOWS_ICON_PATH : ICON_PATH,
    backgroundColor: stageBackground(),
  })
  const window = mainWindow
  if (process.platform === 'win32')
    window.setAppDetails({ appId: 'com.aisling.desktop', appIconPath: WINDOWS_ICON_PATH })
  stageView = new WebContentsView({ webPreferences: {
    preload: preloadPath, contextIsolation: true, nodeIntegration: false,
    sandbox: true, backgroundThrottling: false,
    additionalArguments: [...desktopDiagnosticArguments(), ...(options.noteV2 ? ['--aisling-note-v2'] : [])],
  } })
  stageView.setBackgroundColor(stageBackground())
  window.contentView.addChildView(stageView)
  resizeView(window)
  window.on('resize', () => resizeView(window))
  window.on('restore', () => resizeView(window))
  refreshWindowMenu()
  const contents = stageView.webContents
  diagnostic(diagnostics, 'Stage window created')
  contents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) stopDesktopAwareness()
  })
  contents.on('render-process-gone', stopDesktopAwareness)
  contents.once('destroyed', stopDesktopAwareness)

  if (options.noteV2) {
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) revokeNoteDocument()
    })
    contents.on('render-process-gone', revokeNoteDocument)
    contents.once('destroyed', revokeNoteDocument)
  }
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => {
    if (!isStageUrl(url, stageUrl)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url) => {
    if (!isStageUrl(url, stageUrl)) event.preventDefault()
  })
  contents.on('did-start-loading', () => diagnostic(diagnostics, 'did-start-loading'))
  contents.on('did-finish-load', () => {
    diagnostic(diagnostics, 'did-finish-load')
    if (show && !window.isDestroyed()) {
      window.show()
      contents.focus()
    }
    void contents.executeJavaScript(`({
      desktop: typeof window.aislingDesktop,
      readDesktopContext: typeof window.aislingDesktop?.readDesktopContext,
    })`, true).then((bridge) => {
      diagnostic(diagnostics, `renderer bridge: ${bridge.desktop}, readDesktopContext: ${bridge.readDesktopContext}`)
    }).catch(error => console.error('[desktop] renderer bridge check failed:', describeError(error)))
  })
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    console.error(`[desktop] did-fail-load: code=${errorCode} mainFrame=${isMainFrame} url=${validatedURL} ${errorDescription}`)
  })
  contents.on('render-process-gone', (_event, details) => {
    stopDesktopDrag()
    console.error(`[desktop] render-process-gone: reason=${details.reason} exitCode=${details.exitCode}`)
  })
  contents.on('preload-error', (_event, failedPreloadPath, error) => {
    console.error(`[desktop] preload-error: ${failedPreloadPath}`, describeError(error))
  })
  contents.on('console-message', (...args) => {
    if (!diagnostics)
      return
    // Electron 44 supplies one details object after the event. Keep a legacy
    // fallback without declaring the deprecated five-argument listener shape.
    const payload = /** @type {unknown} */ (args[1])
    if (typeof payload === 'object' && payload) {
      const details = /** @type {{ message?: unknown, sourceId?: unknown, lineNumber?: unknown }} */ (payload)
      console.log(`[desktop] renderer console: ${String(details.message ?? '')} (${String(details.sourceId ?? '')}:${String(details.lineNumber ?? '')})`)
    }
    else {
      console.log(`[desktop] renderer console: ${String(args[2] ?? '')} (${String(args[4] ?? '')}:${String(args[3] ?? '')}) level=${String(payload ?? '')}`)
    }
  })
  window.on('closed', () => {
    diagnostic(diagnostics, 'window closed')
    stopDesktopAwareness()
    if (mainWindow === window) mainWindow = undefined
    if (desktopWindow && !desktopWindow.isDestroyed()) desktopWindow.destroy()
    if (stageView && !stageView.webContents.isDestroyed()) stageView.webContents.close()
    stageView = undefined
  })

  // Dev must never depend on ready-to-show: show the Stage before navigation.
  if (show) {
    window.center()
    window.show()
    diagnostic(diagnostics, 'window shown')
  }

  diagnostic(diagnostics, `loading: ${stageUrl}`)
  try {
    await contents.loadURL(stageUrl)
  }
  catch (error) {
    console.error(`[desktop] loadURL failed: ${stageUrl}`, describeError(error))
    if (show && !window.isDestroyed()) {
      window.show()
      contents.focus()
    }
  }
  return window
}

/** @type {ReturnType<typeof import('./memory-database/host.cjs').attachMemoryDatabase> | undefined} */
let memoryDatabase
/** @type {ReturnType<typeof import('./note-formation.cjs').createNoteFormationService> | undefined} */
let noteFormation
let noteDocument = 0
/** @type {{ id: string, attempt: number } | undefined} */
let noteAttempt

function revokeNoteDocument() {
  noteDocument++
  const attempt = noteAttempt
  noteAttempt = undefined
  if (attempt && noteFormation)
    void noteFormation.fail(attempt.id, attempt.attempt, 'cancelled').catch(error => console.error('[note-v2] could not cancel renderer attempt', error.code ?? error.name))
}

/** @param {{ show?: boolean, diagnostics?: boolean, stageUrl?: string,
 * onMemoryDatabase?: (store: import('./memory-database/store').MemoryDatabaseStore | undefined, ready: Promise<void> | undefined) => void,
 * memoryDatabaseDiagnostic?: (event: string, detail: any) => void,
 * noteOnlyForNewProfiles?: boolean, requireUnifiedProfile?: boolean,
 * noteV2?: { resources?: string, embeddingConfig?: () => any, embeddingRequest?: typeof import('./note-embedding.cjs').embed,
 * onService?: (service: ReturnType<typeof import('./note-formation.cjs').createNoteFormationService>) => void } }} [options] */
async function startDesktop(options = {}) {
  const diagnostics = options.diagnostics ?? true
  const target = resolveStageTarget(options.stageUrl)
  if (options.noteOnlyForNewProfiles) configureDevProfile()
  if (fs.existsSync(path.join(app.getPath('userData'), 'memory-maintenance.v1.json'))) throw new Error('memory-maintenance-active')
  const { assertMemoryAuthority, canStartNoteV2, readMigration } = require('./memory-authority.cjs')
  const locked = app.requestSingleInstanceLock()
  if (desktopDiagnosticsEnabled) {
    const renderer = new URL(target.url)
    renderer.search = ''
    renderer.hash = ''
    const userData = app.getPath('userData')
    const gitHead = process.env.AISLING_WORKSPACE_HEAD
    writeDesktopDiagnostic({ type: 'desktop-runtime-start' }, {
      workspaceRoot: path.resolve(__dirname, '..', '..'),
      gitHead: /^[0-9a-f]{40,64}$/i.test(gitHead ?? '') ? gitHead : undefined,
      pid: process.pid, parentPid: process.ppid, cwd: process.cwd(), appPath: app.getAppPath(),
      rendererUrl: renderer.toString(), userData, configSource: path.join(userData, 'aisling-store.json'),
      startedAt: Math.round(Date.now() - process.uptime() * 1000), status: locked ? 'starting' : 'profile-in-use',
    })
  }
  if (!locked)
    throw new Error('The Aisling Profile is already in use by another instance.')
  const { readUnifiedProfile, retiredFile } = require('./desktop-profile.cjs')
  if (fs.existsSync(path.join(app.getPath('userData'), retiredFile))) throw new Error('retired-memory-profile')
  const unified = readUnifiedProfile(app.getPath('userData'))
  if (options.requireUnifiedProfile && !unified) throw new Error('unified-memory-profile-not-prepared')
  const p0Experiment = !!options.onMemoryDatabase && process.env.AISLING_MEMORY_DB_P0 === '1'
  const useNoteV2 = !p0Experiment
  if (useNoteV2 && !canStartNoteV2(app.getPath('userData'))) throw new Error('legacy-memory-profile-cannot-use-v2')
  if (p0Experiment && !memoryDatabase)
    memoryDatabase = require('./memory-database/host.cjs').attachMemoryDatabase(app, options.memoryDatabaseDiagnostic)
  options.onMemoryDatabase?.(memoryDatabase?.store, memoryDatabase?.ready)
  await app.whenReady()
  const profile = app.getPath('userData')
  const resources = app.isPackaged ? path.join(process.resourcesPath, 'memory-database') : require('./memory-database/client.cjs').localWorkerResources
  const migrationState = readMigration(profile)
  if (useNoteV2) {
    const v2Resources = options.noteV2?.resources ?? resources
    const { createNoteFormationService } = require('./note-formation.cjs')
    const archive = unified ? require('./memory-archive.cjs').unifiedArchive(profile, v2Resources)
      : migrationState && require('./memory-archive.cjs').profileArchive(profile, v2Resources)
    noteFormation = createNoteFormationService({
      autonomous: true,
      profile, resources: v2Resources, archive,
      consent: () => {
        const memory = /** @type {any} */ (readStoredConfig()?.memory)
        return memory?.enabled === true && memory?.formationEnabled === true
      },
      reviewConsent: () => /** @type {any} */ (readStoredConfig()?.memory)?.enabled === true,
      recallConsent: () => {
        const memory = /** @type {any} */ (readStoredConfig()?.memory)
        return memory?.enabled === true && memory?.noteRecallEnabled === true
      },
      observationGrant: () => observationAuthorization(readStoredConfig()).grant,
      observationActive: () => readDesktopAwarenessPolicy().enabled,
      observationAdmission: () => observationAuthorization(readStoredConfig()),
      ...(desktopDiagnosticsEnabled && { observationDiagnostic: recordObservationStage }),
      readData: readDesktopData, writeData: writeDesktopData,
      embeddingConfig: options.noteV2?.embeddingConfig ?? (() => require('./note-embedding.cjs').resolveEmbeddingConfig(readStoredConfig())),
      ...(options.noteV2?.embeddingRequest && { embeddingRequest: options.noteV2.embeddingRequest }),
      report: (event, error) => console.error('[note-v2]', event, error.code ?? error.name),
    })
    configureMemoryLifecycle(noteFormation.privacy)
    options.noteV2?.onService?.(noteFormation)
    if (unified) {
      try { await noteFormation.recover() }
      catch (error) {
        console.error('[note-v2] unified startup blocked', error.code ?? error.name)
        throw new Error('invalid-unified-memory-profile')
      }
    }
    else void noteFormation.recover().catch(error => console.error('[note-v2] recovery pending', error.code ?? error.name))
    void noteFormation.configureMirror(require('./obsidian-control.cjs').mirrorConfig(readStoredConfig()))
      .catch(() => console.error('[obsidian-mirror] configuration unavailable'))
  }
  diagnostic(diagnostics, 'app ready')
  if (!tray) {
    tray = new Tray(nativeImage.createFromPath(ICON_PATH).resize({ width: 32, height: 32 }))
    tray.setToolTip('Aisling')
    tray.on('right-click', () => tray.popUpContextMenu(trayMenu()))
  }
  registerAppDiagnostics(diagnostics, event => {
    if(memoryDatabase?.deferQuit(event))return true
    if (noteFormation) {
      const service = noteFormation
      noteFormation = undefined
      event.preventDefault()
      void service.close().catch(() => {}).finally(() => app.quit())
      return true
    }
    return false
  })
  screen.on('display-metrics-changed', () => {
    if (desktopWindow && !desktopWindow.isDestroyed()) desktopWindow.setContentBounds(desktopBounds())
  })
  screen.on('display-removed', () => {
    if (desktopWindow && !desktopWindow.isDestroyed()) desktopWindow.setContentBounds(desktopBounds())
  })

  if (target.mode === 'prod')
    registerStageProtocol()

  if (!ipcRegistered) {
    ipcRegistered = true
    const allowedOrigin = target.origin
    const trusted = event => Boolean(stageView && event.sender === stageView.webContents
      && event.senderFrame
      && event.senderFrame === stageView.webContents.mainFrame
      && stageOriginOf(event.senderFrame.url) === allowedOrigin)
    function configSaved() {
      if (desktopObserver.status().enabled && !readDesktopAwarenessPolicy().enabled) stopDesktopAwareness()
      const grant = desktopEvidence.permissions()
      desktopMainConfig(grant)
      if (attentionRequest && attentionRequest.epoch !== grant.attentionEpoch) attentionRequest.controller.abort()
      noteFormation?.observationAuthorizationChanged()
      recordObservationStage('authorization', observationAuthorization(readStoredConfig()).status.state)
    }
    registerStorageIpc(trusted, configSaved, preserveObservationAuthorization)
    if (noteFormation) {
      recordObservationStage('authorization', observationAuthorization(readStoredConfig()).status.state)
      ipcMain.handle('aisling:observation-memory:status', event => {
        if (!trusted(event) || !noteFormation) throw new Error('untrusted-observation-settings')
        return observationAuthorization(readStoredConfig(readDesktopData())).status
      })
      ipcMain.handle('aisling:observation-memory:set', (event, enabled, expectedRecipient) => {
        if (!trusted(event) || !noteFormation || typeof enabled !== 'boolean') throw new Error('untrusted-observation-settings')
        let changed = false
        try {
          updateStoredConfig(config => {
            const { grant, recipient, status } = observationAuthorization(config)
            if (enabled && (!status.canAuthorize || expectedRecipient !== recipient)) return
            if (!config || (!enabled && !status.canRevoke)) return
            const memory = { ...config.memory }
            delete memory.observation
            delete memory.observationRouteChanged
            if (enabled) {
              const legacy = grant?.version === 2 ? grant.legacy : grant && { app: grant.app, title: grant.title, field: grant.field }
              memory.observation = { version: 2, id: grant?.id ?? randomUUID(), recipient, ...(legacy && { legacy }) }
            }
            changed = true
            return { ...config, memory }
          })
        } catch {
          recordObservationStage('authorization', 'save-failed')
          throw new Error('observation-settings-save-failed')
        }
        if (changed) {
          try { configSaved() }
          catch { console.warn('[desktop] Saved configuration notification failed.') }
        }
        return observationAuthorization(readStoredConfig(readDesktopData())).status
      })
      ipcMain.handle('aisling:note-recall:snapshot', event => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted Note Recall request')
        return noteFormation.recallSnapshot()
      })
      ipcMain.handle('aisling:note-recall:current', (event, version) => {
        return trusted(event) && noteFormation?.recallCurrent(version) === true
      })
      ipcMain.handle('aisling:note-recall:neighbors', (event, ids, version, evolution = false, history = false) => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted Note Recall request')
        return noteFormation.recallNeighbors(ids, version, evolution, history)
      })
      ipcMain.handle('aisling:note-recall:candidates', (event, query, version) => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted Note Recall request')
        return noteFormation.recallCandidates(query, version)
      })
      ipcMain.handle('aisling:note-review:list', event => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted Note review request')
        return noteFormation.reviews()
      })
      ipcMain.handle('aisling:note-review:retry', async (event, id, attempt) => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted Note retry request')
        try { return await noteFormation.retry(id, attempt) }
        catch (error) { throw new Error(formationFailure(error, 'prepare').code) }
      })
      ipcMain.handle('aisling:obsidian:configure', async event => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted mirror request')
        try { return await noteFormation.configureMirror(require('./obsidian-control.cjs').mirrorConfig(readStoredConfig())) }
        catch { return { running: false, error: 'Memory database unavailable.' } }
      })
      ipcMain.handle('aisling:obsidian:status', event => {
        if (!trusted(event) || !noteFormation) throw new Error('Untrusted mirror request')
        return noteFormation.mirrorStatus()
      })
      ipcMain.handle('aisling:obsidian:open', event => {
        if (!trusted(event)) throw new Error('Untrusted mirror request')
        const vault = require('./obsidian-control.cjs').mirrorConfig(readStoredConfig()).vault
        return require('./obsidian-control.cjs').openObsidian(vault, path.join(app.getPath('appData'), 'obsidian', 'obsidian.json'),
          uri => shell.openExternal(uri))
      })
      let confirming = false
      ipcMain.handle('aisling:note-review:decide', async (event, key, approved) => {
        if (!trusted(event) || !noteFormation || typeof key !== 'string' || typeof approved !== 'boolean')
          throw new Error('Untrusted Note review decision')
        const service = noteFormation
        if (!approved) return service.decide(key, false)
        if (confirming) return 'busy'
        confirming = true
        try {
          const item = (await service.reviews()).items.find(row => row.key === key)
          if (!item?.approvable) return service.approvalOutcome(key)
          const chinese = readStoredLanguage() === 'zh-CN'
          const action = {
            ADD: ['Add memory', '新增记忆'], UPDATE: ['Revise memory', '修订记忆'],
            NOOP: ['Add evidence', '补充证据'], SUPERSEDE: ['Replace memory', '取代记忆'],
            RETRACT: ['Retract memory', '撤回记忆'],
          }[item.action]?.[chinese ? 1 : 0]
          const confirmed = await dialog.showMessageBox({
            type: 'question', message: chinese ? '批准此记忆操作？' : 'Approve this memory operation?',
            detail: [action, item.content, item.target, item.uncertainty].filter(Boolean).join('\n\n'),
            buttons: chinese ? ['取消', '批准'] : ['Cancel', 'Approve'], defaultId: 0, cancelId: 0, noLink: true,
          })
          if (confirmed.response !== 1 || service !== noteFormation || !trusted(event)) return 'cancelled'
          return service.decide(key, true)
        } finally { confirming = false }
      })
      for (const method of ['delivered', 'flush', 'next', 'prepare', 'submit', 'fail', 'recordInteractiveObservation']) {
        ipcMain.handle('aisling:note-formation:' + method, async (event, ...args) => {
          const service = noteFormation
          if (!trusted(event) || !service) throw new Error('Untrusted Note Formation request')
          try {
            if (method === 'next') {
              const document = noteDocument
              const job = await service.next(args[0])
              if (job && (document !== noteDocument || !trusted(event))) {
                await service.fail(job.id, job.attempt, 'cancelled')
                return null
              }
              if (job) noteAttempt = job
              return job
            }
            if (['prepare', 'submit', 'fail'].includes(method)
              && (!noteAttempt || noteAttempt.id !== args[0] || noteAttempt.attempt !== args[1]))
              throw new Error('stale-formation-attempt')
            return await service[method](...args)
          } catch (error) {
            // Electron serializes Error.message, not custom error.code; send only the shared stable code.
            throw new Error(formationFailure(error, method === 'submit' ? 'submit' : method === 'prepare' || method === 'next' ? 'prepare' : 'source').code)
          }
        })
      }
    }
    ipcMain.on('aisling:desktop-awareness:diagnostic', (event, record) => {
      if (!desktopDiagnosticsEnabled || !trusted(event)) return
      if (record?.type === 'observation-stage') {
        if (record.phase === 'provider' && record.reason === 'started') recordObservationStage('provider', 'started')
        return
      }
      writeDesktopDiagnostic(record)
    })
    const workspaceReader = require('./workspace-files.cjs').createWorkspaceReader(process.env.AISLING_WORKSPACE_ROOT || null)
    ipcMain.handle('aisling:workspace:status', event => {
      if (!trusted(event)) throw new Error('Untrusted workspace request')
      return workspaceReader.status()
    })
    ipcMain.handle('aisling:workspace:set-root', (event, dir) => {
      if (!trusted(event)) throw new Error('Untrusted workspace request')
      return workspaceReader.setRoot(dir)
    })
    ipcMain.handle('aisling:workspace:choose-root', async event => {
      if (!trusted(event)) throw new Error('Untrusted workspace request')
      const picked = await dialog.showOpenDialog({ properties: ['openDirectory'] })
      if (picked.canceled || !picked.filePaths?.[0]) return workspaceReader.status()
      return workspaceReader.setRoot(picked.filePaths[0])
    })
    ipcMain.handle('aisling:workspace:list', (event, subpath) => {
      if (!trusted(event)) throw new Error('Untrusted workspace request')
      return workspaceReader.list(subpath)
    })
    ipcMain.handle('aisling:workspace:read', (event, filePath, startLine, maxLines) => {
      if (!trusted(event)) throw new Error('Untrusted workspace request')
      return workspaceReader.read(filePath, startLine, maxLines)
    })
    ipcMain.on('aisling:language:set', (event, language) => {
      if (!trusted(event) || (language !== 'en' && language !== 'zh-CN')) return
      refreshWindowMenu()
    })
    ipcMain.on('aisling:desktop-size', (event, width, height) => {
      if (!trusted(event) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
        || width < 1 || height < 1 || mode !== 'desktop' || !desktopWindow) return
      desktopSize = { width, height }
      const next = desktopBounds()
      const current = desktopWindow.getContentBounds()
      if (current.width === next.width && current.height === next.height) return
      const area = screen.getDisplayMatching(current).workArea
      next.x = clampDesktopX(current.x + (current.width - next.width) / 2, next.width, area)
      desktopWindow.setContentBounds(next)
    })
    ipcMain.on('aisling:desktop-drag', (event, enabled) => {
      if (!trusted(event) || typeof enabled !== 'boolean') return
      if (enabled) startDesktopDrag()
      else {
        stopDesktopDrag()
        void pollDesktopPointer()
      }
    })
    ipcMain.handle('aisling:mode:get', event => {
      if (!trusted(event)) throw new Error('Untrusted mode request')
      return mode
    })
    ipcMain.on('aisling:desktop-menu', event => {
      if (trusted(event)) openDesktopMenu()
    })
    ipcMain.handle('aisling:desktop-awareness:set', (event, enabled) => {
      if (!trusted(event) || typeof enabled !== 'boolean')
        throw new Error('Untrusted desktop awareness request')
      if (!enabled || quitting || !readDesktopAwarenessPolicy().enabled) stopDesktopAwareness()
      else desktopObserver.start()
      const { context: _context, ...status } = desktopObserver.status()
      desktopMainConfig(desktopEvidence.permissions(status.enabled && !quitting && status.health !== 'unavailable'))
      return status
    })
    ipcMain.handle('aisling:desktop-awareness:read', async (event, windowRequest) => {
      if (!trusted(event))
        throw new Error('Untrusted desktop awareness request')
      if (windowRequest !== undefined) {
        const { requestId, page, image } = windowRequest ?? {}
        if (quitting || typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)
          || typeof page !== 'boolean' || typeof image !== 'boolean') return
        const result = await desktopEvidence.observeWindow(requestId, page, image)
        return trusted(event) ? result : undefined
      }
      const { context: _context, ...current } = desktopObserver.status()
      const requestId = desktopDiagnosticsEnabled ? randomUUID() : undefined
      if (quitting || !current.enabled || current.health === 'unavailable' || current.health === 'stopping') {
        if (current.enabled) writeDesktopDiagnostic({ type: 'sample-failed', requestId, reason: current.reason, status: current.health })
        return { ...current, requestId, available: false }
      }
      const { epoch, local } = desktopEvidence.permissions()
      if (!local) return { ...current, available: false }
      try {
        const context = await desktopObserver.request()
        writeDesktopDiagnostic({ type: 'sample-success', requestId, status: 'ready',
          reason: context.focus.text.trim() ? 'uia-present' : 'uia-empty' })
        let identityFailure = 'identity-unconfirmed'
        const observation = await desktopEvidence.register(context, reason => { identityFailure = reason }, epoch)
        const { context: _latest, ...status } = desktopObserver.status()
        // register refreshes permissions after identity; check the in-memory epoch before delivery.
        if (!trusted(event) || !observation || !desktopEvidence.isLocalCurrent(epoch)) {
          recordObservationStage('source-binding', 'source-unavailable')
          writeDesktopDiagnostic({ type: 'source-rejected', requestId, reason: 'stale-evidence' })
          return { ...status, requestId, available: false }
        }
        writeDesktopDiagnostic(observation.sourceStamp ? { type: 'source-register', requestId, status: 'ok' }
          : { type: 'source-rejected', requestId, reason: identityFailure })
        recordObservationStage('source-binding', observation.sourceStamp ? 'bound' : 'source-unavailable')
        noteFormation?.acceptObservation(observation)
        return { ...status, requestId, available: true, context: observation }
      }
      catch (cause) {
        noteFormation?.resetObservation()
        const { context: _latest, ...status } = desktopObserver.status()
        const reason = runtimeCodes.has(cause?.message) ? cause.message : 'invalid-sample'
        writeDesktopDiagnostic({ type: 'sample-failed', requestId, status: status.health, reason })
        return { ...status, requestId, available: false }
      }
    })
    ipcMain.handle('aisling:desktop-visual:set', (event, enabled) => {
      if (!trusted(event) || typeof enabled !== 'boolean') throw new Error('Untrusted window image request')
      if (!enabled) { stopEvidence(); return false }
      return desktopEvidence.permissions(true).visual
    })
    ipcMain.handle('aisling:desktop-visual:read', async (event, stamp, ...extra) => {
      if (!trusted(event)) throw new Error('Untrusted window image request')
      if ((stamp !== undefined && typeof stamp !== 'string') || extra.length) return
      const frame = await desktopEvidence.capture(stamp)
      if (!trusted(event)) return
      return frame
    })
    ipcMain.handle('aisling:desktop-evidence:grant', (event, enabled) => {
      if (!trusted(event) || typeof enabled !== 'boolean') throw new Error('Untrusted desktop evidence request')
      const grant = desktopEvidence.permissions(enabled)
      desktopMainConfig(grant)
      if (attentionRequest && attentionRequest.epoch !== grant.attentionEpoch) attentionRequest.controller.abort()
      return { visual: grant.visual, background: grant.background, attention: grant.attention && !!resolveJevApiKey() }
    })
    ipcMain.handle('aisling:desktop-evidence:read', async (event, stamp) => {
      if (!trusted(event)) throw new Error('Untrusted desktop evidence request')
      const target = await desktopEvidence.read(stamp)
      return trusted(event) ? target : undefined
    })
    ipcMain.handle('aisling:desktop-attention:cancel', (event, id) => {
      if (trusted(event) && attentionRequest?.sender === event.sender.id && attentionRequest.id === id)
        attentionRequest.controller.abort()
    })
    ipcMain.handle('aisling:desktop-attention:select', async (event, id, input) => {
      if (!trusted(event) || typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id)) throw new Error('Untrusted desktop attention request')
      if (attentionRequest) return { status: 'busy' }
      const grant = desktopEvidence.permissions()
      const request = desktopEvidence.validate(input)
      if (!request) return { status: grant.attention ? 'stale-evidence' : 'unauthorized' }
      const apiKey = resolveJevApiKey()
      if (!apiKey) return { status: 'unavailable' }
      const slot = attentionRequest = { id, sender: event.sender.id, controller: new AbortController(), epoch: grant.attentionEpoch }
      try {
        const reply = await semanticJudge.judgeAttention(request, slot.controller.signal, apiKey,
          () => writeDesktopDiagnostic({ type: 'attention-fetch', requestId: id }))
        if (!trusted(event) || slot.epoch !== desktopEvidence.permissions().attentionEpoch) return { status: 'unauthorized' }
        if (slot.controller.signal.aborted) return { status: 'cancelled' }
        return desktopEvidence.project(input, reply, nativeImage)
      } finally { if (attentionRequest === slot) attentionRequest = undefined }
    })
    ipcMain.handle('aisling:emotion:judge', async (event, conversation) => {
      if (!trusted(event))
        throw new Error('Untrusted emotion request')
      const turns = normalizeConversation(conversation)
      if (!turns.length)
        throw new Error('No conversation to judge.')
      // No key is the default setup, not an error: the character simply stays neutral.
      const apiKey = resolveJevApiKey()
      if (!apiKey)
        return null
      emotionAbort?.abort()
      const abort = new AbortController()
      const requestId = desktopDiagnosticsEnabled ? randomUUID() : undefined
      emotionAbort = abort
      try {
        const reply = await semanticJudge.judgeEmotion({ conversation: turns }, abort.signal, apiKey,
          () => writeDesktopDiagnostic({ type: 'emotion-fetch', requestId }))
        writeDesktopDiagnostic({ type: 'emotion-result', requestId, status: 'ok' })
        return reply
      }
      catch (error) {
        writeDesktopDiagnostic({ type: 'emotion-result', requestId, status: abort.signal.aborted ? 'cancelled' : 'provider-failed' })
        // A newer reply superseded this request; its verdict is the one that matters.
        if (emotionAbort !== abort && abort.signal.aborted)
          return null
        throw error
      }
      finally {
        if (emotionAbort === abort)
          emotionAbort = undefined
      }
    })
  }
  return createWindow({ ...options, stageUrl: target.url, noteV2: !!noteFormation })
}

module.exports = { DEFAULT_STAGE_URL, createWindow, startDesktop, enterDesktopMode, returnToStage, writeDesktopDiagnostic, desktopDiagnosticArguments }
