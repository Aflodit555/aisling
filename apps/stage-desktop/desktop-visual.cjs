const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { nativeCaptureTime } = require('./desktop-activity.cjs')

const MAX_IMAGE = 400_000
const GRID_BYTES = 96 * 64 * 3
const MAX_WINDOW_AGE = 3500
const USER_WINDOW_FAILURES = new Set(['handoff-missing', 'handoff-expired', 'window-ineligible', 'shell-target', 'window-changed', 'window-sampling-failed'])

/** @typedef {{sequence:number,targetHwnd:string,ownerPid:number,capturedAt:number,width:number,height:number,grid:string,jpeg:string,captureMs:number,gridMs:number,encodeMs:number,title:string,sourceStamp?:string,geometry?:string}} VisualFrame */
/** @typedef {{sequence:number,targetHwnd:string,ownerPid:number,capturedAt:number,title:string,sourceStamp:string,geometry:string,text:string,foreground:boolean}} WindowReading */
/** @typedef {Omit<VisualFrame, 'grid'|'jpeg'> & {jpeg:Uint8Array<ArrayBuffer>}} UserVisualFrame */
/** @typedef {WindowReading & {app:string, frame?:UserVisualFrame}} UserWindowReading */
function createDesktopVisual() {
  let enabled = false
  let sequence = 0
  /** @type {import('node:child_process').ChildProcessWithoutNullStreams | undefined} */
  let child
  let ready = false
  let stopping = false
  let workerId = ''
  let observing = false
  /** @type {{hwnd:string, sequence:number, sentAt:number, mode:string, background:boolean, expected:string, image:boolean, requestedAt:number, resolve:(frame:any)=>void, finished:Promise<any>, timer:ReturnType<typeof setTimeout>}|undefined} */
  let pending

  function finish(frame) {
    if (!pending) return
    const job = pending; pending = undefined
    clearTimeout(job.timer)
    job.resolve(frame)
  }

  function write() {
    if (!enabled || !ready || !pending || pending.sentAt || stopping) return
    pending.sentAt = Date.now()
    const { sequence, hwnd, mode, background, expected, image, requestedAt } = pending
    const scope = hwnd === '0' ? `${image ? 'image' : 'text'} ${requestedAt}` : `${background ? 'background' : 'foreground'} ${expected}`
    child?.stdin.write(`${sequence} ${hwnd} ${mode} ${scope}\n`)
  }

  function stop() {
    if (child && !stopping) {
      stopping = true
      child.kill()
    }
    finish(undefined)
  }

  function expire() {
    if (pending?.hwnd === '0') finish({ timedOut: true })
    stop()
  }

  function start() {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const command = `Add-Type -Path $env:AISLING_WINDOW_CAPTURE_CODE -ReferencedAssemblies System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase -ErrorAction Stop; [AislingWindowCapture]::Run(${process.pid})`
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(SystemRoot|WINDIR|TEMP|TMP|PATH|ComSpec)$/i.test(name)))
    const current = child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
      windowsHide: true, env: { ...env, AISLING_WINDOW_CAPTURE_CODE: path.join(__dirname, 'window-capture.cs') },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    workerId = randomUUID()
    current.stderr.resume()
    current.stdin.on('error', () => { if (child === current) stop() })
    current.on('error', () => { if (child === current) stop() })
    const lines = createInterface({ input: current.stdout })
    lines.on('line', line => {
      if (!enabled || stopping || child !== current) return
      if (line === 'ready') { ready = true; write(); return }
      if (!pending) return
      try {
        if (line.length > 580_000) { stop(); return }
        const data = JSON.parse(line)
        if (!pending.sentAt || data.sequence !== pending.sequence) return
        const at = Date.now()
        const userRequest = pending.hwnd === '0'
        if (userRequest && USER_WINDOW_FAILURES.has(data.reason)) { finish({ reason: data.reason }); return }
        // This sequence can only be sampled after the command is sent. Use the same small clock tolerance as Kernel.
        const sentAt = userRequest ? pending.sentAt : 0
        const capturedAt = nativeCaptureTime(data.capturedAt, at, MAX_WINDOW_AGE, sentAt)
        const hwnd = data.targetHwnd
        if ((userRequest ? typeof hwnd !== 'string' || !/^[1-9]\d{0,19}$/.test(hwnd) : hwnd !== pending.hwnd)
          || !Number.isSafeInteger(data.ownerPid) || data.ownerPid <= 0 || data.ownerPid === process.pid
          || capturedAt === undefined
          || typeof data.identity !== 'string' || !/^\d+:\d+:\d+:\d+$/.test(data.identity)
          || typeof data.geometry !== 'string' || !/^\d+:\d+:\d+$/.test(data.geometry)) { finish(undefined); return }
        const sourceStamp = `${workerId}/${hwnd}/${data.identity}`
        if (!userRequest && pending.expected !== '-' && pending.expected !== data.identity) { finish(undefined); return }
        const decode = value => Buffer.from(value ?? '', 'base64').toString('utf8')
        const identity = { sequence: data.sequence, targetHwnd: hwnd, ownerPid: data.ownerPid, capturedAt,
          title: decode(data.title), sourceStamp, geometry: data.geometry }
        function frameFrom(frame) {
          if (!frame || frame.sequence !== data.sequence || frame.targetHwnd !== hwnd || frame.ownerPid !== data.ownerPid
            || frame.title !== data.title) return
          const frameAt = nativeCaptureTime(frame.capturedAt, at, MAX_WINDOW_AGE, sentAt)
          if (frameAt === undefined || frameAt < capturedAt) return
          const image = typeof frame.jpeg === 'string' && Buffer.from(frame.jpeg, 'base64')
          if (!Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height)
            || frame.width < 1 || frame.width > 1600 || frame.height < 1 || frame.height > 1200
            || !image || image.length < 4 || image.length > MAX_IMAGE || image[0] !== 0xff || image[1] !== 0xd8) return
          const metadata = { ...identity, capturedAt: frameAt, width: frame.width, height: frame.height,
            captureMs: frame.captureMs, gridMs: frame.gridMs, encodeMs: frame.encodeMs }
          if (userRequest) {
            if (image[image.length - 2] !== 0xff || image[image.length - 1] !== 0xd9) return
            // IPC may clone the entire backing buffer, so copy only if the JPEG occupies a slice.
            const jpeg = image.byteOffset === 0 && image.buffer.byteLength === image.byteLength
              ? new Uint8Array(image.buffer) : new Uint8Array(image)
            return { ...metadata, jpeg }
          }
          const grid = typeof frame.grid === 'string' && Buffer.from(frame.grid, 'base64')
          if (grid && grid.length === GRID_BYTES) return { ...metadata, grid: frame.grid, jpeg: frame.jpeg }
        }
        if (userRequest) {
          finish({ ...identity, foreground: data.foreground === true, app: decode(data.app).slice(0, 120),
            text: decode(data.text).slice(0, 2000), frame: pending.image ? frameFrom(data.frame) : undefined })
          return
        }
        if (pending.mode !== 'capture') {
          finish({ ...identity, foreground: data.foreground === true, text: decode(data.text).slice(0, 2000) })
          return
        }
        finish(frameFrom(data))
      } catch { stop() }
    })
    current.once('close', () => {
      lines.close()
      if (child !== current) return
      child = undefined; ready = false; stopping = false
      finish(undefined)
    })
  }

  function setEnabled(allowed) {
    const wasEnabled = enabled
    enabled = allowed === true && process.platform === 'win32'
    if (!enabled) stop()
    else if (!wasEnabled && !child) start()
    return enabled
  }

  /** @returns {Promise<VisualFrame|undefined>} */
  async function capture(hwnd, sourceStamp = '', background = false) {
    return request(hwnd, 'capture', sourceStamp, background)
  }

  async function request(hwnd, mode, sourceStamp = '', background = false, image = false, requestedAt = 0) {
    const userRequest = hwnd === '0' && (mode === 'page' || mode === 'window')
    if (!enabled || stopping || pending || (!userRequest && (observing || !/^[1-9]\d{0,19}$/.test(hwnd)))) return
    if (!child) start()
    const expectedPrefix = `${workerId}/${hwnd}/`
    if (sourceStamp && !sourceStamp.startsWith(expectedPrefix)) return
    const expected = sourceStamp ? sourceStamp.slice(expectedPrefix.length) : '-'
    if (expected !== '-' && !/^\d+:\d+:\d+:\d+$/.test(expected)) return
    let settle
    const finished = new Promise(resolve => { settle = resolve })
    pending = { hwnd, sequence: ++sequence, sentAt: 0, resolve: settle, finished, mode, expected, background, image, requestedAt,
      timer: setTimeout(expire, ready ? (userRequest ? 2200 : background ? 750 : 1200) : 4500) }
    write()
    return finished
  }

  return { setEnabled, capture,
    /** @returns {Promise<UserWindowReading|{timedOut: true}|{reason: string}|undefined>} */
    async observe(page, image) {
      if (!enabled || observing) return
      const requestedAt = Date.now()
      observing = true
      try {
        if (pending) await pending.finished
        return await request('0', page ? 'page' : 'window', '', false, image, requestedAt)
      } finally { observing = false }
    },
    /** @returns {Promise<WindowReading|undefined>} */
    async identify(hwnd, sourceStamp = '', background = false, includeText = false) {
      // Foreground identity gets the next turn after the one physical capture already in progress.
      if (pending) await pending.finished
      return request(hwnd, includeText ? 'identity-text' : 'identity', sourceStamp, background)
    },
    /** @returns {Promise<WindowReading|undefined>} */
    readWindow: (hwnd, sourceStamp) => request(hwnd, 'uia', sourceStamp, true),
  }
}

module.exports = { createDesktopVisual, MAX_WINDOW_AGE }
