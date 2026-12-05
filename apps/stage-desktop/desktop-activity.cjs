const { spawn } = require('node:child_process')
const path = require('node:path')
const readline = require('node:readline')
const { createHash } = require('node:crypto')

const REQUEST_TIMEOUT_MS = 5000
const NATIVE_CLOCK_SKEW_MS = 16

/** Clamp small native/Node wall-clock disagreement before exposing a sample. */
function nativeCaptureTime(capturedAt, receivedAt, maxAge, sentAt = 0) {
  if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0
    || capturedAt < sentAt - NATIVE_CLOCK_SKEW_MS
    || capturedAt - receivedAt > NATIVE_CLOCK_SKEW_MS || receivedAt - capturedAt > maxAge) return
  return Math.min(Math.max(capturedAt, sentAt), receivedAt)
}

/** Exact normalized text identity; no topic inference or removal of changing numbers. */
function observationTextFingerprint(text) {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex')
}

/** Keep the native wire format out of the renderer and cap every text field. */
function normalizeKernelState(value) {
  const state = value && typeof value === 'object' ? value : {}
  const sequence = state.sequence ?? null
  if (!Number.isSafeInteger(state.capturedAt) || state.capturedAt <= 0
    || typeof state.targetHwnd !== 'string' || !/^\d+$/.test(state.targetHwnd)
    || (sequence !== null && (!Number.isSafeInteger(sequence) || sequence <= 0)))
    throw new Error('Desktop observer returned invalid snapshot metadata.')
  const focus = state.focus && typeof state.focus === 'object' ? state.focus : {}
  const text = (input, cap) => typeof input === 'string' ? input.slice(0, cap) : ''
  const list = (input, cap = 12) => Array.isArray(input) ? input.slice(0, cap) : []
  return {
    capturedAt: state.capturedAt,
    targetHwnd: state.targetHwnd,
    sequence,
    textFingerprint: observationTextFingerprint(text(focus.text, 2000)),
    idleSeconds: Number.isFinite(state.idle_s) && state.idle_s >= 0 ? state.idle_s : 0,
    focus: {
      app: text(focus.app, 120),
      title: text(focus.title, 300),
      text: text(focus.text, 2000),
    },
    ...(!Array.isArray(state.media) && { mediaUnavailable: true }),
    media: list(state.media).map(item => ({
      app: text(item?.app, 120),
      title: text(item?.title, 300),
      artist: text(item?.artist, 200),
    })),
    mic: list(state.mic).map(item => text(item, 120)).filter(Boolean),
    headphones: text(state.headphones, 200),
  }
}

const RESTART_DELAYS_MS = [500, 1000, 2000]
const STABLE_SESSION_MS = 30_000
const MAX_SAMPLE_AGE_MS = 30_000

/** @typedef {'disabled'|'starting'|'ready'|'unavailable'|'stopping'} KernelHealth */
/** @typedef {{ process: import('node:child_process').ChildProcessWithoutNullStreams, reports: import('node:readline').Interface, initialized: boolean, retiring?: string }} Kernel */
/** @typedef {{ enabled: boolean, health: KernelHealth, reason: string, available: boolean, revision: number }} KernelStatus */

/** @param {{ executable?: string, ownPid?: number, spawnImpl?: typeof spawn,
 * onStatus?: (status: KernelStatus) => void, diagnostic?: (record: Record<string, unknown>) => void }} [options] */
function createDesktopObserver(options = {}) {
  const executable = options.executable ?? path.join(__dirname, '..', '..', 'external', 'kernel_c', 'build', 'Release', 'kernel.exe')
  const spawnImpl = options.spawnImpl ?? spawn
  const ownPid = String(options.ownPid ?? process.pid)
  /** @type {Kernel | undefined} */
  let kernel
  let enabled = false
  /** @type {KernelHealth} */
  let health = 'disabled'
  let reason = ''
  let revision = 0
  let sequence = 0
  let latest
  let retries = 0
  let readySince = 0
  let restartTimer
  /** @type {{ sequence: number, sent: boolean, resolve: (v: ReturnType<typeof normalizeKernelState>) => void, reject: (e: Error) => void, timer: NodeJS.Timeout } | undefined} */
  let waiter

  function status() {
    return { enabled, health, reason, revision, available: Boolean(latest), context: latest }
  }

  /** @param {KernelHealth} next */
  function transition(next, cause = '') {
    if (health === next && reason === cause) return
    health = next
    reason = cause
    revision++
    options.onStatus?.({ enabled, health, reason, revision, available: Boolean(latest) })
  }

  function trace(type, cause = '', durationMs = undefined) {
    options.diagnostic?.({ type, status: health, reason: cause, durationMs })
  }

  function clearReading(cause) {
    latest = undefined
    if (!waiter) return
    const pending = waiter
    waiter = undefined
    clearTimeout(pending.timer)
    pending.reject(new Error(cause))
  }

  function scheduleRestart() {
    if (!enabled || kernel || restartTimer || retries >= RESTART_DELAYS_MS.length) return
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      if (enabled && !kernel) launch()
    }, RESTART_DELAYS_MS[retries++])
  }

  /** @param {Kernel} current */
  function retire(current, cause) {
    if (kernel !== current || current.retiring) return
    current.retiring = cause
    current.reports.close()
    clearReading(cause)
    transition(enabled ? 'unavailable' : 'stopping', cause)
    // Keep this generation installed until exit (or close for a failed spawn).
    current.process.kill()
  }

  /** @param {Kernel} current */
  function sendReading(current) {
    if (!current.initialized || !waiter || waiter.sent) return
    waiter.sent = true
    clearTimeout(waiter.timer)
    waiter.timer = setTimeout(() => expireReading(current), REQUEST_TIMEOUT_MS)
    trace('kernel-read-sent')
    current.process.stdin.write(`${waiter.sequence}\n`, error => {
      if (error) retire(current, 'kernel-io')
    })
  }

  /** @param {Kernel} current */
  function expireReading(current) {
    trace('kernel-read-failed', current.initialized ? 'kernel-response-timeout' : 'kernel-handshake-timeout')
    retire(current, 'kernel-timeout')
  }

  function launch() {
    transition('starting')
    trace('kernel-start')
    let child
    try {
      child = spawnImpl(executable, [ownPid], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      transition('unavailable', 'kernel-start-failed')
      trace('kernel-exit', reason)
      scheduleRestart()
      return
    }
    const reports = readline.createInterface({ input: child.stdout })
    /** @type {Kernel} */
    const current = kernel = { process: child, reports, initialized: false }

    reports.on('line', line => {
      if (kernel !== current || current.retiring) return
      let snapshot
      try { snapshot = normalizeKernelState(JSON.parse(line)) }
      catch { trace('kernel-packet-rejected', 'kernel-invalid-packet'); return }
      const at = Date.now()
      const age = at - snapshot.capturedAt
      const checkedTime = nativeCaptureTime(snapshot.capturedAt, at, MAX_SAMPLE_AGE_MS)
      if (checkedTime === undefined) {
        trace('kernel-packet-rejected', age < 0 ? 'kernel-packet-future' : 'kernel-packet-expired', Math.abs(age))
        return
      }
      if (snapshot.sequence === null) {
        // The native startup packet confirms its message pump can accept stdin requests.
        if (!current.initialized) trace('kernel-handshake')
        current.initialized = true
        sendReading(current)
        return
      }
      if (!waiter?.sent || snapshot.sequence !== waiter.sequence) {
        trace('kernel-packet-rejected', 'kernel-sequence-mismatch')
        return
      }
      if (checkedTime !== snapshot.capturedAt) trace('kernel-clock-adjusted', '', -age)
      snapshot.capturedAt = checkedTime
      const pending = waiter
      waiter = undefined
      clearTimeout(pending.timer)
      latest = snapshot
      const first = health !== 'ready'
      transition('ready')
      if (first) {
        readySince = at
        trace('kernel-ready')
      } else if (at - readySince >= STABLE_SESSION_MS) retries = 0
      pending.resolve(snapshot)
    })

    const ended = () => {
      if (kernel !== current) return
      const cause = current.retiring ?? 'kernel-exited'
      reports.close()
      kernel = undefined
      clearReading(cause)
      transition(enabled ? 'unavailable' : 'disabled', enabled ? cause : '')
      trace('kernel-exit', cause)
      scheduleRestart()
    }
    child.once('exit', ended)
    child.once('close', ended)
    child.on('error', () => {
      if (kernel !== current || current.retiring) return
      if (child.pid) retire(current, 'kernel-io')
      else {
        current.retiring = 'kernel-start-failed'
        reports.close()
        clearReading(current.retiring)
        transition(enabled ? 'unavailable' : 'stopping', current.retiring)
      }
    })
    child.stdin.on('error', () => retire(current, 'kernel-io'))
    child.stdout.on('error', () => retire(current, 'kernel-io'))
  }

  function start() {
    if (!enabled) {
      enabled = true
      retries = 0
      if (kernel) transition('starting')
      else launch()
    }
    return status()
  }

  function stop() {
    enabled = false
    clearTimeout(restartTimer)
    restartTimer = undefined
    if (kernel) {
      if (kernel.retiring) transition('stopping', 'disabled')
      else retire(kernel, 'disabled')
    } else {
      clearReading('disabled')
      transition('disabled')
    }
    return status()
  }

  function request() {
    return new Promise((resolve, reject) => {
      const current = kernel
      if (!enabled || !current || current.retiring || current.process.stdin.destroyed) {
        reject(new Error(reason || 'kernel-not-running'))
        return
      }
      if (waiter) {
        reject(new Error('kernel-read-busy'))
        return
      }
      waiter = { sequence: ++sequence, sent: false, resolve, reject,
        timer: setTimeout(() => expireReading(current), REQUEST_TIMEOUT_MS) }
      sendReading(current)
    })
  }

  return { start, stop, status, request }
}

module.exports = { createDesktopObserver, normalizeKernelState, observationTextFingerprint, nativeCaptureTime }
