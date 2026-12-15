const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const { createDesktopEvidence } = require('./desktop-evidence.cjs')
const { observationTextFingerprint } = require('./desktop-activity.cjs')

test('Main crops only exact registered frozen bytes and rejects stale, revoked, changed and temporal evidence', async () => {
  let now = 2000, calls = 0, geometry = '96:800:600'
  const desktopAwareness = { enabled: true, visualEnabled: true, attentionEnabled: true, attentionImagesEnabled: true }
  let current = { capturedAt: now, sequence: 1, targetHwnd: '10', focus: { app: 'fixture', title: 'Panel', text: 'Result' },
    textFingerprint: observationTextFingerprint('Result'), media: [], mic: [], idleSeconds: 0 }
  const windows = { setEnabled() {}, identify: async () => ({ foreground: true, sourceStamp: 'worker/10/1', geometry, title: 'Panel' }),
    capture: async () => ({ targetHwnd: '10', sequence: 2, capturedAt: now, sourceStamp: 'worker/10/1', geometry, title: 'Panel', width: 800, height: 600,
      jpeg: Buffer.alloc(64, 1).toString('base64') }) }
  const owner = createDesktopEvidence({ windows, observer: { status: () => ({ enabled: true, context: current }) }, config: () => ({ desktopAwareness }), now: () => now })
  owner.permissions(true);const sample=await owner.register(current);const frame=await owner.capture()
  const input={ candidates:[{id:'c1',source:'foreground',sourceStamp:sample.sourceStamp,version:sample.textFingerprint,observedAt:sample.capturedAt,target:sample.focus,
    project:true,frames:[{state:'current',sequence:frame.sequence,capturedAt:frame.capturedAt}]}] }
  const region={candidateId:'c1',state:'current',sequence:2,at:2000,sourceStamp:sample.sourceStamp,geometry,width:800,height:600,box:{left:.101,top:.203,right:.503,bottom:.607}}
  const reply={status:'ok',choice:'c1',regions:[region]}
  const nativeImage={createFromBuffer(buffer){calls++;assert.equal(buffer.toString('base64'),frame.jpeg);return {
    getSize:()=>({width:800,height:600}),isEmpty:()=>false,
    resize:({width,height})=>({getSize:()=>({width,height}),toJPEG:()=>Buffer.from('global')}),
    crop(rect){assert.deepEqual(rect,{x:80,y:121,width:323,height:244});return {getSize:()=>({width:rect.width,height:rect.height}),toJPEG:()=>Buffer.from('local')}}
  }}}
  assert.ok(owner.project(input,reply,nativeImage).projection)
  for(const change of [{candidateId:'c2'},{sequence:3},{at:1999},{sourceStamp:'other'},{geometry:'144:800:600'},{state:'earlier'}])
    assert.equal(owner.project(input,{...reply,regions:[{...region,...change}]},nativeImage).projection,undefined)
  assert.equal(calls,1)
  assert.equal(owner.project(input,{...reply,choice:'NONE'},nativeImage).projection,undefined)
  now+=4000;assert.equal(owner.project(input,reply,nativeImage).projection,undefined)
  now=2000;desktopAwareness.attentionImagesEnabled=false;assert.equal(owner.project(input,reply,nativeImage).projection,undefined)
  desktopAwareness.attentionImagesEnabled=true;geometry='144:1200:900';current={...current,capturedAt:2001,sequence:3};now=2001;await owner.register(current)
  assert.equal(owner.project(input,reply,nativeImage).projection,undefined)
  assert.equal(calls,1)
})

test('revisits only recent, registered window generations and rechecks consent after an in-flight read', async () => {
  let now = 1000, seq = 0, release
  const desktopAwareness = { enabled: true, attentionEnabled: false, desktopChatEnabled: false, backgroundEnabled: true, visualEnabled: true }
  const snapshot = (hwnd, text) => ({ capturedAt: now, sequence: ++seq, targetHwnd: hwnd, focus: { app: 'fixture', title: 'Same title', text },
    textFingerprint: observationTextFingerprint(text), media: [], mic: [], idleSeconds: 0 })
  let current = snapshot('10', 'Window A')
  const windows = {
    setEnabled() {},
    async identify(hwnd) { return { foreground: true, sourceStamp: `stamp-${hwnd}`, geometry: '96:800:600', title: 'Same title' } },
    async readWindow(hwnd, stamp) {
      const probe = await (release ?? Promise.resolve({ sourceStamp: stamp }))
      return { sequence: ++seq, capturedAt: now, ...probe, targetHwnd: hwnd, foreground: false, geometry: '96:800:600', title: 'Same title', text: 'New text in A' }
    },
    async capture() { throw Error('arbitrary frame must not reach the worker') },
  }
  const evidence = createDesktopEvidence({ windows, observer: { status: () => ({ enabled: true, context: current }) }, config: () => ({ desktopAwareness }), now: () => now })
  evidence.permissions(true)
  const a = await evidence.register(current)
  now += 1000
  current = snapshot('20', 'Window B')
  const b = await evidence.register(current)
  assert.notEqual(a.sourceStamp, b.sourceStamp)
  assert.equal(await evidence.read('unregistered'), undefined)
  assert.equal(await evidence.capture('unregistered'), undefined)
  const fresh = await evidence.read(a.sourceStamp)
  assert.equal(fresh.focus.text, 'New text in A')
  assert.equal(fresh.background, true)
  const candidate = { id: 'c1', source: 'background', observedAt: fresh.capturedAt,
    sourceStamp: a.sourceStamp, version: fresh.textFingerprint, target: fresh.focus, frames: [],
    earlier: [{ text: 'forged', observedAt: a.capturedAt }, { text: 'Window A', observedAt: a.capturedAt }] }
  assert.equal(evidence.validate({ candidates: [candidate] }), undefined)
  desktopAwareness.attentionEnabled = true
  assert.equal(evidence.validate({ candidates: [candidate] }).candidates[0].earlier[0].text, 'Window A')
  assert.equal(evidence.validate({ candidates: [{ ...candidate, version: a.textFingerprint }] }), undefined)
  let resume
  release = new Promise(resolve => { resume = resolve })
  const inFlight = evidence.read(a.sourceStamp)
  desktopAwareness.backgroundEnabled = false
  resume({ sourceStamp: a.sourceStamp })
  assert.equal(await inFlight, undefined)
  assert.equal(evidence.validate({ candidates: [candidate] }), undefined)
})

test('local identity and frames survive independent remote changes, and local revocation rejects an old capture', async () => {
  let now = 2000, generation = 1, geometry = '96:800:600', finish
  const desktopAwareness = { enabled: true, visualEnabled: true }
  const snapshot = text => ({ capturedAt: now, sequence: now, targetHwnd: '10', focus: { app: 'fixture', title: 'Document', text },
    textFingerprint: observationTextFingerprint(text), media: [], mic: [], idleSeconds: 0 })
  let current = snapshot('First sample')
  const windows = {
    setEnabled() {},
    async identify() { return { foreground: true, title: 'Document', sourceStamp: `worker/10/${generation}`, geometry } },
    async capture(hwnd, stamp) {
      const image = { sequence: now, capturedAt: now, targetHwnd: hwnd, title: 'Document',
        sourceStamp: stamp, geometry, width: 800, height: 600, jpeg: 'mock' }
      if (!finish) return image
      return new Promise(resolve => { finish = () => resolve(image) })
    },
  }
  const evidence = createDesktopEvidence({ windows, observer: { status: () => ({ enabled: true, context: current }) },
    config: () => ({ desktopAwareness }), now: () => now })
  const local = evidence.permissions(true)
  const sample = await evidence.register(current)
  assert.equal(sample.sourceStamp, 'worker/10/1')
  const frame = await evidence.capture()
  assert.equal(frame.uiaFingerprint, sample.textFingerprint)
  assert.equal((await evidence.capture(sample.sourceStamp)).sourceStamp, sample.sourceStamp)
  const input = { candidates: [{ id: 'c1', source: 'foreground', observedAt: sample.capturedAt,
    sourceStamp: sample.sourceStamp, version: sample.textFingerprint, target: sample.focus,
    frames: [{ state: 'current', sequence: frame.sequence, capturedAt: frame.capturedAt }] }] }
  assert.equal(evidence.validate(input), undefined)
  Object.assign(desktopAwareness, { attentionEnabled: true, attentionImagesEnabled: true })
  assert.equal(evidence.permissions().epoch, local.epoch)
  assert.equal(evidence.validate(input).candidates[0].frames[0].jpeg, 'mock')
  Object.assign(desktopAwareness, { desktopChatEnabled: false, attentionImagesEnabled: false })
  assert.equal(evidence.validate(input), undefined)
  assert.ok(evidence.validate({ candidates: [{ ...input.candidates[0], frames: [] }] }))
  Object.assign(desktopAwareness, { attentionImagesEnabled: true })
  now++
  geometry = '144:1200:900'
  current = snapshot('First sample')
  await evidence.register(current)
  assert.equal(evidence.validate(input), undefined, 'old geometry invalidates frames')

  generation++
  now++
  current = snapshot('First sample')
  const reopened = await evidence.register(current)
  assert.notEqual(reopened.sourceStamp, sample.sourceStamp, 'a reused HWND and title get a new generation')
  assert.equal(evidence.validate({ candidates: [{ ...input.candidates[0], frames: [] }] }), undefined)
  assert.equal(await evidence.read(sample.sourceStamp), undefined, 'background collection needs separate local consent')
  finish = true
  const old = evidence.capture()
  evidence.permissions(false)
  evidence.permissions(true)
  finish()
  assert.equal(await old, undefined)
  assert.equal(evidence.validate({ candidates: [{ ...input.candidates[0], frames: [] }] }), undefined)
})

test('binds one user window snapshot independently of polling and strips images after visual consent changes', async () => {
  let now = 1000, finish, configReadable = true
  const desktopAwareness = { enabled: true, visualEnabled: true, backgroundEnabled: false }
  const reading = () => ({
    app: 'fixture', title: 'Document', text: 'Page body', sequence: now, capturedAt: now,
    ownerPid: 100, targetHwnd: '21', sourceStamp: 'verified', geometry: '96:800:600',
    frame: { sequence: now, capturedAt: now, targetHwnd: '21', sourceStamp: 'verified', geometry: '96:800:600',
      jpeg: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) },
  })
  const windows = { setEnabled() {}, observe: (_page, image) => {
    assert.equal(image, configReadable && desktopAwareness.visualEnabled)
    return new Promise(resolve => { finish = resolve })
  } }
  const evidence = createDesktopEvidence({ windows, observer: { status: () => ({ enabled: true, context: { sequence: now + 100 } }) },
    config: () => configReadable ? { desktopAwareness } : null, now: () => now })
  evidence.permissions(true)
  const request = evidence.observeWindow('request-a', true, true)
  const sample = reading()
  now++
  finish(sample)
  const result = await request
  assert.equal(result.requestId, 'request-a')
  assert.equal(result.context.sequence, sample.sequence)
  assert.equal(result.frame.uiaFingerprint, observationTextFingerprint('Page body'))
  assert.equal(result.frame.jpeg, sample.frame.jpeg)
  assert.equal('grid' in result.frame, false)

  const revoked = evidence.observeWindow('request-b', false, true)
  desktopAwareness.visualEnabled = false
  finish(reading())
  assert.equal((await revoked).frame, undefined)

  desktopAwareness.visualEnabled = true
  const configLost = evidence.observeWindow('request-config-lost', false, true)
  configReadable = false
  finish(reading())
  assert.equal(await configLost, undefined)
  const configUnreadable = evidence.observeWindow('request-config-unreadable', false, true)
  assert.equal(await configUnreadable, undefined)
  configReadable = true

  const disabled = evidence.observeWindow('request-disabled', false, true)
  evidence.permissions(false)
  evidence.permissions(true)
  finish(reading())
  assert.equal(await disabled, undefined)

  const stale = evidence.observeWindow('request-c', false, true)
  finish(sample)
  assert.equal(await stale, undefined)

  const timedOut = evidence.observeWindow('request-d', false, true)
  finish({ timedOut: true })
  assert.deepEqual(await timedOut, { requestId: 'request-d', timedOut: true })
  const changed = evidence.observeWindow('request-e', false, true)
  finish({ reason: 'window-changed' })
  assert.deepEqual(await changed, { requestId: 'request-e', reason: 'window-changed' })
})

test('native bridge returns exact JPEG bytes for explicit requests and preserves the continuing vision grid', async () => {
  const input = new PassThrough(), output = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdin: input, stdout: output, stderr: new PassThrough(), kill() { output.end(); this.emit('close') },
  })
  const module = { exports: {} }
  runInNewContext(readFileSync(join(__dirname, 'desktop-visual.cjs'), 'utf8'), {
    module, __dirname, process: { platform: 'win32', pid: 123, env: {} }, Buffer, Uint8Array, setTimeout, clearTimeout,
    require: name => name === 'node:child_process' ? { spawn: () => child } : require(name),
  })
  const windows = module.exports.createDesktopVisual()
  const jpeg = Buffer.from([0xff, 0xd8, 0xa5, 0xff, 0xd9])
  const grid = Buffer.alloc(96 * 64 * 3, 160).toString('base64')
  let alterFrame
  input.on('data', line => {
    const [sequence, hwnd, mode, scope, requestTime] = line.toString().trim().split(' ')
    if (hwnd === '0') assert.ok(Number.isSafeInteger(Number(requestTime)) && Number(requestTime) > 0 && Number(requestTime) <= Date.now())
    const metadata = { sequence: Number(sequence), targetHwnd: hwnd === '0' ? '21' : hwnd, ownerPid: 456,
      capturedAt: Date.now(), title: Buffer.from('Fixture').toString('base64') }
    const frame = { ...metadata, width: 24, height: 16, jpeg: jpeg.toString('base64'), ...alterFrame }
    const data = { ...metadata, identity: '456:2:3:4', geometry: '96:24:16' }
    const packet = mode === 'capture' ? { ...frame, ...data, grid }
      : { ...data, app: Buffer.from('fixture').toString('base64'), frame: scope === 'image' ? frame : undefined }
    output.write(JSON.stringify(packet) + '\n')
  })
  windows.setEnabled(true)
  output.write('ready\n')
  try {
    const { frame } = await windows.observe(false, true)
    assert.equal('grid' in frame, false)
    assert.deepEqual(Buffer.from(frame.jpeg), jpeg)
    assert.equal(frame.jpeg.byteOffset, 0)
    assert.equal(frame.jpeg.buffer.byteLength, jpeg.byteLength)
    assert.deepEqual([frame.width, frame.height], [24, 16])
    assert.equal((await windows.capture('21')).grid, grid)
    for (const invalid of [
      { jpeg: Buffer.from([0, 0, 0, 0]).toString('base64') },
      { jpeg: jpeg.subarray(0, -1).toString('base64') },
      { jpeg: Buffer.concat([jpeg, Buffer.alloc(400_000)]).toString('base64') },
      { sequence: -1 }, { targetHwnd: '22' }, { capturedAt: Date.now() - 10_000 },
    ]) {
      alterFrame = invalid
      assert.equal((await windows.observe(false, true)).frame, undefined)
    }
    assert.equal((await windows.observe(false, false)).frame, undefined)
  } finally { windows.setEnabled(false) }
})

test('recovers fallback UIA text during foreground registration when Kernel returns empty text', async () => {
  let now = 1000
  const calls = []
  let latest = {
    sequence: 1, capturedAt: 1000, targetHwnd: '42', textFingerprint: observationTextFingerprint(''),
    idleSeconds: 0, focus: { app: 'Notepad', title: 'Draft.txt', text: '' }, media: [], mic: [],
  }
  const windows = {
    setEnabled() {},
    async identify(hwnd, _stamp, _bg, includeText) {
      calls.push({ hwnd, includeText })
      return {
        foreground: true, title: latest.focus.title, sourceStamp: 'stamp-42', geometry: '96:800:600',
        text: includeText ? 'Recovered document body from TextPattern' : '',
      }
    },
  }
  const evidence = createDesktopEvidence({
    windows, observer: { status: () => ({ enabled: true, context: latest }) },
    config: () => ({ desktopAwareness: { enabled: true } }), now: () => now,
  })
  evidence.permissions(true)
  const recovered = await evidence.register(latest)
  assert.equal(calls[0].includeText, true)
  assert.equal(recovered.focus.text, 'Recovered document body from TextPattern')
  assert.equal(recovered.textFingerprint, observationTextFingerprint('Recovered document body from TextPattern'))

  latest = { ...latest, sequence: 2, capturedAt: 1100, focus: { app: 'Notepad', title: 'Draft.txt', text: 'Kernel text present' },
    textFingerprint: observationTextFingerprint('Kernel text present') }
  now = 1100
  const kept = await evidence.register(latest)
  assert.equal(calls[1].includeText, false)
  assert.equal(kept.focus.text, 'Kernel text present')

  // Negative cache: a genuinely textless window suppresses 1Hz UIA fallback scans for 15s unless its title changes.
  let fallbackReply = ''
  windows.identify = async (hwnd, _stamp, _bg, includeText) => {
    calls.push({ hwnd, includeText })
    return { foreground: true, title: latest.focus.title, sourceStamp: 'stamp-99', geometry: '96:1280:720', text: includeText ? fallbackReply : '' }
  }
  now = 2000
  latest = { ...latest, sequence: 3, capturedAt: 2000, targetHwnd: '99', focus: { app: 'CanvasApp', title: 'Scene A', text: '' },
    textFingerprint: observationTextFingerprint('') }
  await evidence.register(latest)
  assert.equal(calls.at(-1).includeText, true)

  now = 3000
  latest = { ...latest, sequence: 4, capturedAt: 3000 }
  await evidence.register(latest)
  assert.equal(calls.at(-1).includeText, false)

  // Title change immediately bypasses cooldown.
  now = 4000
  fallbackReply = 'Scene B Inspector'
  latest = { ...latest, sequence: 5, capturedAt: 4000, focus: { app: 'CanvasApp', title: 'Scene B', text: '' } }
  const sceneB = await evidence.register(latest)
  assert.equal(calls.at(-1).includeText, true)
  assert.equal(sceneB.focus.text, 'Scene B Inspector')
})
