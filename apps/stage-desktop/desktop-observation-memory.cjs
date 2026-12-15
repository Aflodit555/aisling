const { randomUUID } = require('node:crypto')
const { hash } = require('./memory-database/erasure.cjs')
const { observationField, observationText, observationGapMs } = require('./observation-contract.mjs')

const normalized = value => value.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/gu, '#clock')

/** Main-only short window. The native binding owns window identity. */
function createObservationCollector(now = Date.now, diagnostic) {
  let track

  function finish(endedBy) {
    if (!track || track.emitted || (track.states.length < 2 && track.last.lastAt - track.last.firstAt < 8_000)) return
    const { scope, grant, app, title, states } = track
    return { kind: 'foreground-window', id: 'desktop-observation-' + randomUUID(), grant, scope, app, title, states, ...(endedBy && { endedBy }) }
  }

  return {
    interrupt() { track = undefined },
    observe(sample, grant) {
      const at = sample?.capturedAt, seq = sample?.sequence
      const grantKey = grant?.version === 2 ? hash([grant.version, grant.recipient, grant.id]) : undefined
      const closePrior = boundary => {
        const prior = grantKey && track?.grant === grantKey ? finish(boundary) : undefined
        track = undefined
        return prior
      }
      if (grant?.version !== 2 || !sample?.sourceStamp || !sample.geometry || sample.background
        || !Number.isSafeInteger(seq) || seq <= 0 || !Number.isSafeInteger(at) || at <= 0
        || at > now() || now() - at > observationGapMs) {
        if (grant?.version === 2) diagnostic?.('text', 'source-unavailable')
        return closePrior('sampling-gap')
      }
      const { app, title, text } = sample.focus
      if (!app || app.length > 100 || !title || title.length > 200) {
        diagnostic?.('text', 'identity-or-idle'); return closePrior('sampling-gap')
      }
      const safeApp = observationField(app, 100), safeTitle = observationField(title, 200)
      if (!safeApp || !safeTitle || (sample.idleSeconds ?? 0) >= 60) {
        diagnostic?.('text', 'identity-or-idle'); return closePrior('sampling-gap')
      }
      const value = observationText(text)
      if (value === undefined) {
        diagnostic?.('text', typeof text === 'string' && text.trim() ? 'filtered' : 'empty')
        return closePrior('sampling-gap')
      }
      diagnostic?.('text', 'usable')
      const scope = hash([sample.sourceStamp, safeApp, safeTitle])
      if (track?.scope === scope && (seq <= track.last.lastSequence || at <= track.last.lastAt)) {
        diagnostic?.('aggregation', 'out-of-order')
        return
      }
      const state = { value, firstAt: at, lastAt: at, firstSequence: seq, lastSequence: seq, count: 1 }
      if (!track || track.scope !== scope || track.grant !== grantKey
        || seq !== track.last.lastSequence + 1 || at - track.last.lastAt > observationGapMs) {
        const boundary = track?.scope === scope ? 'sampling-gap' : 'window-changed'
        if (track) diagnostic?.('aggregation', boundary)
        const prior = track?.grant === grantKey ? finish(boundary) : undefined
        track = { scope, grant: grantKey, app: safeApp, title: safeTitle, states: [state], last: state }
        return prior
      }
      if (normalized(track.last.value) === normalized(value)) {
        diagnostic?.('aggregation', 'repeated')
        track.last.lastAt = at
        track.last.lastSequence = seq
        track.last.count++
      } else {
        if (track.emitted) track.emitted = false
        track.states.push(state)
        track.last = state
      }
      if (track.states.length < 4 && at - track.states[0].firstAt < 8_000) return
      const output = finish()
      if (output) {
        track.last = { ...state }
        track.states = [track.last]
        track.emitted = true
      }
      return output
    },
  }
}

module.exports = { createObservationCollector }

