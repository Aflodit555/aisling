const { observationTextFingerprint } = require('./desktop-activity.cjs')

const WINDOW_TTL = 15_000
const EMPTY_TEXT_COOLDOWN_MS = 15_000
const FRESH_MS = 4500
const FOCUS_LIMIT = 3

function createDesktopEvidence({ windows, observer, config, now = Date.now }) {
  const sources = new Map()
  const emptyTextUntil = new Map()
  let epoch = 0, attentionEpoch = 0, visualEpoch = 0, backgroundEpoch = 0
  let active = false, foreground, previous
  let backgroundBusy = false

  function reset() {
    epoch++
    sources.clear()
    emptyTextUntil.clear()
    foreground = undefined
  }

  function permissions(enabled = active) {
    const desktop = config()?.desktopAwareness
    const local = enabled && desktop?.enabled === true && observer.status().enabled
    const visual = local && desktop?.visualEnabled === true
    const attention = local && desktop?.attentionEnabled === true
    const background = local && desktop?.backgroundEnabled === true
    const images = visual && attention && desktop?.attentionImagesEnabled === true
    const key = desktop?.jevApiKey
    active = enabled
    if (previous?.local !== local) reset()
    if (previous?.visual !== visual) {
      visualEpoch++
      for (const item of sources.values()) item.frames = []
    }
    if (previous?.background !== background) {
      backgroundEpoch++
      if (!background) {
        for (const [stamp, item] of sources) {
          if (stamp !== foreground || item.latest.background) sources.delete(stamp)
        }
      }
    }
    if (previous?.attention !== attention || previous?.images !== images || previous?.key !== key || previous?.background !== background)
      attentionEpoch++
    previous = { local, visual, attention, background, images, key }
    windows.setEnabled(local)
    prune()
    return { local, visual, attention, background, images, epoch, attentionEpoch, visualEpoch, backgroundEpoch }
  }

  function prune() {
    const at = now()
    for (const [stamp, item] of sources) {
      if (at - item.seenAt > WINDOW_TTL) sources.delete(stamp)
      else if (item.frames.some(frame => at - frame.capturedAt > 12_000))
        item.frames = item.frames.filter(frame => at - frame.capturedAt <= 12_000)
    }
    while (sources.size > FOCUS_LIMIT) sources.delete(sources.keys().next().value)
    for (const [key, until] of emptyTextUntil) if (at >= until) emptyTextUntil.delete(key)
    while (emptyTextUntil.size > 16) emptyTextUntil.delete(emptyTextUntil.keys().next().value)
  }

  function source(stamp) { prune(); return typeof stamp === 'string' ? sources.get(stamp) : undefined }
  const isFresh = at => Number.isSafeInteger(at) && now() >= at && now() - at <= FRESH_MS
  const titleOf = value => value.trim().slice(0, 300)
  function keepText(prior, snapshot) {
    return [...(prior ?? []).filter(entry => entry.capturedAt >= snapshot.capturedAt - WINDOW_TTL),
      { capturedAt: snapshot.capturedAt, title: snapshot.focus.title, text: snapshot.focus.text,
        geometry: snapshot.geometry, background: snapshot.background === true }].slice(-12)
  }

  /**
   * @param {(reason: string) => void} [onReject]
   * @param {number} [expectedEpoch]
   */
  async function register(context, onReject, expectedEpoch) {
    const grant = permissions()
    if (!grant.local || (expectedEpoch !== undefined && grant.epoch !== expectedEpoch)) return
    if (typeof context?.targetHwnd !== 'string') return context
    const missingKernelText = !context.focus?.text?.trim()
    const textKey = `${context.targetHwnd}\n${context.focus?.title ?? ''}`
    const needsText = missingKernelText && now() >= (emptyTextUntil.get(textKey) ?? -Infinity)
    const identity = await windows.identify(context.targetHwnd, '', false, needsText)
    if (grant.epoch !== permissions().epoch) return
    const reason = !identity ? 'identity-unavailable'
      : !identity.foreground ? 'identity-not-foreground'
      : titleOf(identity.title) !== context.focus.title ? 'identity-title-changed'
      : observer.status().context?.sequence !== context.sequence ? 'identity-sample-replaced'
      : !isFresh(context.capturedAt) ? 'identity-sample-expired' : undefined
    if (reason) {
      onReject?.(reason)
      return context
    }
    const stamp = identity.sourceStamp
    const fallbackText = needsText && typeof identity.text === 'string' && identity.text.trim()
      ? identity.text.slice(0, 2000) : undefined
    if (needsText) {
      if (fallbackText) emptyTextUntil.delete(textKey)
      else emptyTextUntil.set(textKey, now() + EMPTY_TEXT_COOLDOWN_MS)
    } else if (!missingKernelText) emptyTextUntil.delete(textKey)
    const snapshot = {
      ...context,
      ...(fallbackText ? { focus: { ...context.focus, text: fallbackText }, textFingerprint: observationTextFingerprint(fallbackText) } : {}),
      sourceStamp: stamp, geometry: identity.geometry,
    }
    const prior = source(stamp)
    sources.delete(stamp)
    sources.set(stamp, Object.assign(prior ?? {}, { seenAt: now(), latest: snapshot, foreground: snapshot,
      text: keepText(prior?.text, snapshot),
      frames: prior?.frames.filter(frame => frame.title === identity.title && frame.geometry === identity.geometry) ?? [] }))
    foreground = stamp
    prune()
    return snapshot
  }

  async function read(stamp) {
    const grant = permissions()
    const item = source(stamp)
    if (!grant.background || !item || backgroundBusy || stamp === foreground) return
    backgroundBusy = true
    try {
      const seen = await windows.readWindow(item.latest.targetHwnd, stamp)
      const currentGrant = permissions()
      if (grant.epoch !== currentGrant.epoch || grant.backgroundEpoch !== currentGrant.backgroundEpoch
        || source(stamp) !== item || stamp === foreground || !seen || seen.sourceStamp !== stamp || seen.foreground
        || !isFresh(seen.capturedAt) || !seen.text.trim() || !titleOf(seen.title)) return
      const current = observer.status().context
      if (!current || !isFresh(current.capturedAt)) return
      const text = seen.text.slice(0, 2000)
      const textFingerprint = observationTextFingerprint(text)
      item.latest = { ...current, focus: { app: item.foreground.focus.app, title: titleOf(seen.title), text },
        sequence: seen.sequence, capturedAt: seen.capturedAt, targetHwnd: seen.targetHwnd, sourceStamp: stamp,
        geometry: seen.geometry, textFingerprint, background: true }
      item.text = keepText(item.text, item.latest)
      return item.latest
    } finally { backgroundBusy = false }
  }

  async function capture(stamp) {
    const grant = permissions()
    if (!grant.visual) return
    const item = source(stamp ?? foreground)
    const target = item?.latest ?? (!stamp ? observer.status().context : undefined)
    if (!target?.sequence || !isFresh(target.capturedAt) || !target.focus.title.trim()) return
    const background = Boolean(stamp && (stamp !== foreground || target.background))
    if (background && (!grant.background || !item)) return
    const frame = await windows.capture(target.targetHwnd, target.sourceStamp, background)
    const currentGrant = permissions()
    if (!frame || grant.epoch !== currentGrant.epoch || grant.visualEpoch !== currentGrant.visualEpoch
      || (background && grant.backgroundEpoch !== currentGrant.backgroundEpoch) || titleOf(frame.title) !== target.focus.title
      || frame.capturedAt < target.capturedAt || (target.sourceStamp && (frame.sourceStamp !== target.sourceStamp || frame.geometry !== target.geometry))) return
    const latest = item ? source(stamp ?? foreground)?.latest : observer.status().context
    if (!latest || latest.targetHwnd !== target.targetHwnd || latest.focus.app !== target.focus.app
      || latest.focus.title !== target.focus.title || latest.textFingerprint !== target.textFingerprint
      || latest.geometry !== target.geometry || Boolean(latest.background) !== Boolean(target.background)) return
    const bound = { ...frame, app: target.focus.app, title: target.focus.title, uiaFingerprint: target.textFingerprint }
    if (item && source(stamp ?? foreground) === item) item.frames = [...item.frames.filter(prior => now() - prior.capturedAt <= 12_000), bound].slice(-8)
    return bound
  }

  async function observeWindow(requestId, page, image) {
    const grant = permissions()
    if (!grant.local) return
    const notBefore = now()
    const reading = await windows.observe(page, image && grant.visual)
    const current = permissions()
    if (!reading || !current.local || grant.epoch !== current.epoch) return
    if ('timedOut' in reading) return { requestId, timedOut: true }
    if ('reason' in reading) return { requestId, reason: reading.reason }
    if (!reading.sourceStamp || !reading.geometry || !isFresh(reading.capturedAt) || reading.capturedAt < notBefore) return
    const focus = { app: reading.app, title: titleOf(reading.title), text: reading.text }
    if (!focus.app.trim() || !focus.title) return
    const { sequence, capturedAt, targetHwnd, sourceStamp, geometry } = reading
    const textFingerprint = observationTextFingerprint(focus.text)
    const frame = image && grant.visual && current.visual && grant.visualEpoch === current.visualEpoch && reading.frame
    return { requestId, fromStageHandoff: reading.foreground === false,
      context: { sequence, capturedAt, targetHwnd, sourceStamp, geometry, focus, textFingerprint },
      frame: frame ? { ...frame, app: focus.app, title: focus.title, uiaFingerprint: textFingerprint } : undefined }
  }

  function validate(input) {
    const grant = permissions()
    if (!grant.attention || !Array.isArray(input?.candidates) || input.candidates.length < 1 || input.candidates.length > 4) return
    const state = observer.status().context
    if (!state || !isFresh(state.capturedAt)) return
    const candidates = []
    let imageCount = 0
    for (const candidate of input.candidates) {
      if (!candidate || typeof candidate.id !== 'string' || !/^c[1-4]$/.test(candidate.id) || !isFresh(candidate.observedAt)) return
      const common = { id: candidate.id, source: candidate.source, observedAt: new Date(candidate.observedAt).toISOString() }
      if (candidate.source === 'media') {
        const target = state.media.find(value => value.app === candidate.target?.app && value.title === candidate.target?.title && value.artist === candidate.target?.artist)
        if (!target || candidate.frames?.length) return
        candidates.push({ ...common, target }); continue
      }
      if (candidate.source !== 'foreground' && candidate.source !== 'background') return
      const item = source(candidate.sourceStamp)
      const latest = item?.latest
      if (!latest || (candidate.source === 'background') !== Boolean(latest.background)
        || (candidate.source === 'foreground'
          ? candidate.sourceStamp !== foreground || latest.sequence !== state.sequence || latest.targetHwnd !== state.targetHwnd
          : candidate.sourceStamp === foreground)
        || !isFresh(latest.capturedAt) || candidate.version !== latest.textFingerprint || candidate.target?.title !== latest.focus.title
        || candidate.target?.text !== latest.focus.text || (candidate.source === 'background' && !grant.background)
        || !item.text.some(prior => prior.capturedAt === candidate.observedAt && prior.title === latest.focus.title && prior.text === latest.focus.text
          && prior.background === (candidate.source === 'background'))) return
      const frames = []
      for (const requested of Array.isArray(candidate.frames) ? candidate.frames : []) {
        if (!grant.images || ++imageCount > 2 || !['earlier', 'current'].includes(requested?.state)) return
        const frame = item.frames.find(entry => entry.sequence === requested.sequence && entry.capturedAt === requested.capturedAt
          && entry.sourceStamp === candidate.sourceStamp && entry.geometry === latest.geometry && titleOf(entry.title) === latest.focus.title)
        if (!frame || frame.capturedAt > now() || now() - frame.capturedAt > (requested.state === 'current' ? 3500 : 12_000)) return
        if (frames.length === 0 ? requested.state !== 'current' : requested.state !== 'earlier' || frame.capturedAt >= frames[0].at) return
        if (requested.state === 'current' && frame.uiaFingerprint !== latest.textFingerprint) return
        frames.push({ jpeg: frame.jpeg, width: frame.width, height: frame.height, state: requested.state, at: frame.capturedAt,
          sequence: frame.sequence, sourceStamp: frame.sourceStamp, geometry: frame.geometry,
          observedAt: new Date(frame.capturedAt).toISOString() })
      }
      const earlier = (Array.isArray(candidate.earlier) ? candidate.earlier : []).slice(0, 2).flatMap(entry =>
        typeof entry?.text === 'string' && Number.isSafeInteger(entry.observedAt) && entry.observedAt >= latest.capturedAt - WINDOW_TTL
          && item.text.some(prior => prior.capturedAt === entry.observedAt && prior.title === latest.focus.title && prior.text.slice(0, 420) === entry.text)
          && entry.observedAt < candidate.observedAt ? [{ text: entry.text.slice(0, 420), observedAt: new Date(entry.observedAt).toISOString() }] : [])
      candidates.push({ ...common, target: latest.focus, version: latest.textFingerprint, frames, earlier,
        project: candidate.project === true,
        activityContext: typeof candidate.activityContext === 'string' && candidate.activityContext.length <= 1600 ? candidate.activityContext : undefined,
        visualChange: candidate.visualChange === true })
    }
    return { candidates, environment: { microphoneActive: Boolean(state.mic.length), desktopIdle: state.idleSeconds >= 60,
      preference: ['invited', 'quiet'].includes(input.environment?.preference) ? input.environment.preference : 'normal' } }
  }

  function project(input, result, nativeImage) {
    if (result.status !== 'ok' || result.choice === 'NONE' || !result.regions?.length) return result
    const checked = validate(input)
    const candidate = checked?.candidates.find(item => item.id === result.choice)
    // Temporal evidence keeps both complete frames. No Box is transferred between them.
    if (!candidate || !('frames' in candidate) || !candidate.project || candidate.frames.length !== 1) return { ...result, regions: undefined }
    const frame = candidate.frames[0]
    const region = result.regions.find(item => item.candidateId === candidate.id && item.state === 'current' && item.sequence === frame.sequence && item.at === frame.at
      && item.sourceStamp === frame.sourceStamp && item.geometry === frame.geometry && item.width === frame.width && item.height === frame.height)
    if (!region) return { ...result, regions: undefined }
    return projectFrozenFrame(frame, region, nativeImage, { ...result, regions: undefined })
  }

  return { register, read, capture, observeWindow, permissions, reset, validate, project,
    isLocalCurrent: expectedEpoch => epoch === expectedEpoch && active && observer.status().enabled }
}

function projectFrozenFrame(frame, region, nativeImage, result = {}) {
  try {
    const { left, top, right, bottom } = region.box
    if (![left, top, right, bottom].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)
      || left >= right || top >= bottom) return { ...result, regions: undefined }
    const x = Math.floor(left * frame.width), y = Math.floor(top * frame.height)
    const rect = { x, y, width: Math.ceil(right * frame.width) - x, height: Math.ceil(bottom * frame.height) - y }
    if (Math.min(rect.width, rect.height) < 24 || rect.width * rect.height > frame.width * frame.height * 0.8) return result
    const started = performance.now()
    const original = Buffer.from(frame.jpeg, 'base64')
    const image = nativeImage.createFromBuffer(original)
    const size = image.getSize()
    if (image.isEmpty() || size.width !== frame.width || size.height !== frame.height) return { ...result, regions: undefined }
    const scale = Math.min(1, 448 / Math.max(size.width, size.height))
    const global = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' })
    const local = image.crop(rect)
    const overviewSize = global.getSize(), regionSize = local.getSize()
    if (overviewSize.width * overviewSize.height + regionSize.width * regionSize.height >= size.width * size.height * 0.8) return result
    const jpeg = global.toJPEG(84), detail = local.toJPEG(84)
    if (!jpeg.length || !detail.length || jpeg.length + detail.length >= original.length) return result
    return { ...result, projection: { sequence: frame.sequence, capturedAt: frame.at, sourceStamp: frame.sourceStamp,
      geometry: frame.geometry, width: frame.width, height: frame.height, rect,
      global: { jpeg: jpeg.toString('base64'), ...overviewSize }, local: { jpeg: detail.toString('base64'), ...regionSize },
      processingMs: performance.now() - started } }
  } catch { return { ...result, regions: undefined } }
}

module.exports = { createDesktopEvidence, projectFrozenFrame }
