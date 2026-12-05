const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { createDesktopObserver, nativeCaptureTime, normalizeKernelState, observationTextFingerprint } = require('./desktop-activity.cjs')

const packet = (sequence = null) => ({
  capturedAt: Date.now(), targetHwnd: '18446744073709551615', sequence,
  idle_s: 2, focus: { app: 'Code', title: 'test', text: 'screen' },
})

test('preserves the distinction between an empty media list and an unavailable list', () => {
  assert.equal(normalizeKernelState(packet()).mediaUnavailable, true)
  assert.equal(normalizeKernelState({ ...packet(), media: null }).mediaUnavailable, true)
  assert.equal(normalizeKernelState({ ...packet(), media: [] }).mediaUnavailable, undefined)
})

test('text fingerprints normalize whitespace, retain changed numbers and cover the actual capped sample', () => {
  assert.equal(observationTextFingerprint('A\n detail  42 '), observationTextFingerprint('A detail 42'))
  assert.notEqual(observationTextFingerprint('A detail 42'), observationTextFingerprint('A detail 43'))
  const context = normalizeKernelState({ ...packet(), focus: { text: 'x'.repeat(2000) + 'uncaptured' } })
  assert.equal(context.textFingerprint, observationTextFingerprint(context.focus.text))
})

function setup(t, options = {}) {
  const children = [], states = []
  const observer = createDesktopObserver({ ownPid: 123, onStatus: status => states.push(status), diagnostic: options.diagnostic, spawnImpl: (_executable, args) => {
    assert.deepEqual(args, ['123'], 'no kernel polling argument')
    if (options.throwOnSpawn) throw new Error('synthetic spawn failure')
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stdin = new PassThrough()
    child.requests = []
    child.kills = 0
    child.kill = () => { child.kills++; return true }
    child.push = value => child.stdout.write(`${JSON.stringify(value)}\n`)
    child.stdin.on('data', bytes => child.requests.push(bytes.toString()))
    children.push(child)
    return child
  } })
  t.after(() => {
    observer.stop()
    for (const child of children) {
      child.emit('exit', 0)
      child.stdout.destroy()
      child.stdin.destroy()
    }
  })
  observer.start()
  return { observer, children, states, child: children[0], requests: children[0]?.requests, emit: children[0]?.push }
}

test('capture metadata is preserved and invalid/legacy metadata is rejected', () => {
  const input = packet()
  const context = normalizeKernelState(input)
  assert.equal(context.capturedAt, input.capturedAt)
  assert.equal(context.targetHwnd, packet().targetHwnd)
  assert.equal(context.sequence, null)
  assert.equal(context.focus.text, 'screen')
  for (const value of [
    {}, { ...packet(), capturedAt: undefined }, { ...packet(), capturedAt: -1 },
    { ...packet(), targetHwnd: 123 }, { ...packet(), sequence: '1' }, { ...packet(), sequence: 0 },
  ])
    assert.throws(() => normalizeKernelState(value), /invalid snapshot metadata/)
})

test('startup, mismatched and invalid reports cannot satisfy a request', async (t) => {
  const { observer, child, requests, emit } = setup(t)
  const pending = observer.request()
  let settled = false
  void pending.then(() => { settled = true })
  assert.deepEqual(requests, [])
  assert.equal(observer.status().health, 'starting')
  await assert.rejects(observer.request(), /kernel-read-busy/)
  emit(packet(99))
  child.stdout.write('invalid JSON\n')
  assert.deepEqual(requests, [])
  emit(packet())
  assert.deepEqual(requests, ['1\n'])
  assert.equal(observer.status().health, 'starting')
  emit({ ...packet(1), capturedAt: undefined })
  emit({ ...packet(1), capturedAt: Date.now() - 31000 })
  await Promise.resolve()
  assert.equal(settled, false)
  emit({ ...packet(1), media: [{ app: 'Player', title: 'Synthetic song', artist: 'Synthetic artist' }] })
  emit(packet(100))
  const sample = await pending
  assert.equal(sample.sequence, 1, 'return the matched snapshot, not a later cached report')
  assert.equal(sample.focus.app, 'Code')
  assert.equal(sample.media[0].title, 'Synthetic song')
  assert.equal(observer.status().health, 'ready')
  assert.equal(observer.status().context.sequence, 1, 'unmatched packets cannot replace validated evidence')
})

test('timeout kills the generation and waits for exit before another physical read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { observer, child, children, requests, emit } = setup(t)
  emit(packet())
  const timedOut = assert.rejects(observer.request(), /kernel-timeout/)
  t.mock.timers.tick(5000)
  await timedOut
  assert.equal(observer.status().available, false)
  assert.equal(observer.status().health, 'unavailable')
  assert.equal(observer.status().enabled, true)
  assert.equal(child.kills, 1)
  await assert.rejects(observer.request(), /kernel-timeout/)
  assert.deepEqual(requests, ['1\n'])
  emit(packet(1))
  t.mock.timers.tick(30_000)
  assert.equal(children.length, 1)
  child.emit('exit', 1)
  t.mock.timers.tick(500)
  assert.equal(children.length, 2)
  assert.equal(observer.status().health, 'starting')

  const pending = observer.request()
  let settled = false
  void pending.then(() => { settled = true })
  emit(packet(2))
  children[1].push(packet())
  children[1].push(packet(1))
  await Promise.resolve()
  assert.equal(settled, false)
  children[1].push(packet(2))
  assert.equal((await pending).sequence, 2)
  assert.deepEqual(requests, ['1\n'])
  assert.deepEqual(children[1].requests, ['2\n'])
})

test('unexpected exit and spawn failure recover with bounded backoff, then disable cancels retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { observer, child, children, states } = setup(t)
  const exited = assert.rejects(observer.request(), /kernel-exited/)
  child.emit('exit', 1)
  child.emit('close', 1)
  await exited
  assert.equal(states.at(-1).health, 'unavailable')
  t.mock.timers.tick(499)
  assert.equal(children.length, 1)
  t.mock.timers.tick(1)
  assert.equal(children.length, 2)
  children[1].emit('error', new Error('synthetic ENOENT'))
  assert.equal(observer.status().reason, 'kernel-start-failed')
  children[1].emit('close', 1)
  t.mock.timers.tick(1000)
  children[2].emit('exit', 1)
  t.mock.timers.tick(2000)
  children[3].emit('exit', 1)
  t.mock.timers.tick(60000)
  assert.equal(children.length, 4)
  assert.equal(observer.status().health, 'unavailable')
  observer.stop()
  assert.equal(observer.status().health, 'disabled')
  observer.start()
  children[4].emit('exit', 1)
  observer.stop()
  t.mock.timers.tick(60000)
  assert.equal(children.length, 5)
})

test('disable rejects collection immediately and a new enable waits for the old process to exit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { observer, child, children } = setup(t)
  const stopped = assert.rejects(observer.request(), /disabled/)
  assert.equal(observer.stop().health, 'stopping')
  await stopped
  assert.equal(observer.status().enabled, false)
  observer.start()
  assert.equal(children.length, 1)
  child.emit('exit', 0)
  t.mock.timers.tick(500)
  assert.equal(children.length, 2)
  observer.stop()
  children[1].emit('exit', 0)
  t.mock.timers.tick(60000)
  assert.equal(observer.status().health, 'disabled')
  assert.equal(children.length, 2)
})

test('a synchronous spawn failure keeps permission enabled and usable status unavailable', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { observer } = setup(t, { throwOnSpawn: true })
  assert.deepEqual(observer.status(), { enabled: true, health: 'unavailable', reason: 'kernel-start-failed', available: false, context: undefined, revision: 2 })
})

test('a slow valid startup leaves the full response budget and identifies each timeout phase', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const traces = []
  const { observer, child, emit, children } = setup(t, { diagnostic: record => traces.push(record) })
  const first = observer.request()
  t.mock.timers.tick(4500)
  emit(packet())
  t.mock.timers.tick(4500)
  emit(packet(1))
  assert.equal((await first).sequence, 1)
  const failure = assert.rejects(observer.request(), /kernel-timeout/)
  t.mock.timers.tick(5000)
  await failure
  child.emit('exit', 1)
  t.mock.timers.tick(500)
  assert.equal(children.length, 2)
  const bootFailure = assert.rejects(observer.request(), /kernel-timeout/)
  t.mock.timers.tick(5000)
  await bootFailure
  assert.deepEqual(traces.filter(r => r.type === 'kernel-read-failed').map(r => r.reason),
    ['kernel-response-timeout', 'kernel-handshake-timeout'])
})

test('normalizes a matching small native clock skew, rejecting far-future or expired packets', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 })
  const traces = []
  const { observer, emit } = setup(t, { diagnostic: record => traces.push(record) })
  const first = observer.request()
  emit({ ...packet(), capturedAt: 100_001 })
  emit({ ...packet(1), capturedAt: 100_200 })
  emit({ ...packet(1), capturedAt: 69_000 })
  assert.equal(observer.status().health, 'starting')
  emit({ ...packet(1), capturedAt: 100_001 })
  assert.equal((await first).capturedAt, 100_000)
  assert.deepEqual(traces.filter(r => r.type === 'kernel-packet-rejected').map(r => r.reason),
    ['kernel-packet-future', 'kernel-packet-expired'])
  assert.equal(traces.find(r => r.type === 'kernel-clock-adjusted').durationMs, 1)
  assert.equal(nativeCaptureTime(99_991, 100_030, 3500, 100_000), 100_000)
  assert.equal(nativeCaptureTime(99_980, 100_030, 3500, 100_000), undefined)
})

test('a stable generation renews the bounded restart budget', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 })
  const { observer, children } = setup(t)
  for (const [attempt, delay] of [500, 1000, 2000].entries()) {
    children[attempt].emit('exit', 1)
    t.mock.timers.tick(delay)
  }
  const recovered = children[3]
  recovered.push(packet())
  const first = observer.request()
  recovered.push(packet(1))
  await first
  t.mock.timers.tick(30_000)
  const stable = observer.request()
  recovered.push(packet(2))
  await stable
  recovered.emit('exit', 1)
  t.mock.timers.tick(500)
  assert.equal(children.length, 5)
})
