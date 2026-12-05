import type { DesktopActivitySnapshot, DesktopCandidate, DesktopEvidenceSample, DesktopMediaSnapshot, DesktopVisualEvidence } from '@aisling/core'

export const OBSERVATION_RETENTION_MS = 10 * 60_000
export const REPLY_REVISIT_MS = 5 * 60_000
export const CAPTURE_MAX_GAP_MS = 30_000
export const IDLE_OPPORTUNITY_SECONDS = 60
export const MAX_OBSERVATIONS = 32
export const MAX_PENDING_OPPORTUNITIES = 8
export const OPPORTUNITY_TTL_MS = 30_000
export const MAX_DECISIONS_PER_OPPORTUNITY = 6
export const MEDIA_STABLE_SAMPLES = 2
export const FOREGROUND_STABLE_SAMPLES = 2

export interface DesktopObservation {
  objectId: string
  candidateId: string
  source: DesktopCandidate['source']
  app: string
  identity: string
  content: string
  textVersion?: string
  visualVersion?: number
  // shortcut: app/HWND/title scopes lifecycle; distinguishing same-title documents needs stronger capture data.
  foregroundScope?: string
  backgroundOnly?: true
  change: DesktopCandidate['change']
  lastSeenAt: number
  readyAt?: number
  status: 'new' | 'reserved' | 'assessed' | 'handled' | 'superseded' | 'expired'
  deliveredAt: number | null
  idleOffered: boolean
  recentReply?: { deliveredAt: number; summary: string }
  policyKeys?: string[]
  lastPolicyOutcome?: string
  earlierEvidence?: readonly DesktopEvidenceSample[]
}

export function normalizeApp(app: string): string { return app.trim().toLowerCase().replace(/\.exe$/, '') }
export function mediaIdentity(item: DesktopMediaSnapshot): string {
  return JSON.stringify([normalizeApp(item.app), item.title.trim(), item.artist.trim()])
}

/** Order and duplicate sessions are not track changes. Incomplete or competing identities are unknown. */
export function playingMedia(media: readonly DesktopMediaSnapshot[]): DesktopMediaSnapshot | undefined {
  if (!media.length || media.some(item => !item.app.trim() || !item.title.trim() || item.app.length >= 120 || item.title.length >= 300 || item.artist.length >= 200)) return undefined
  const unique = new Map(media.map(item => [mediaIdentity(item), item]))
  return unique.size === 1 ? unique.values().next().value : undefined
}

export function mediaCandidateMatches(candidate: DesktopCandidate, context: DesktopActivitySnapshot): boolean {
  if (candidate.source !== 'media') return true
  const current = playingMedia(context.media)
  return Boolean(current && mediaIdentity(current) === mediaIdentity(candidate.target))
}

export function candidateMatches(candidate: DesktopCandidate, context: DesktopActivitySnapshot): boolean {
  return candidate.source === 'media' ? mediaCandidateMatches(candidate, context)
    : sameWindowEvidence(candidate.snapshot, candidate.target, context)
      && !context.media.some(item => normalizeApp(item.app) === normalizeApp(context.focus.app))
}

export function sameWindowEvidence(snapshot: DesktopCandidate['snapshot'], target: DesktopActivitySnapshot['focus'], context: DesktopActivitySnapshot): boolean {
  return snapshot.targetHwnd === context.targetHwnd && target.app === context.focus.app
    && target.title === context.focus.title && target.text === context.focus.text
    && (!snapshot.sourceStamp || (snapshot.sourceStamp === context.sourceStamp && snapshot.geometry === context.geometry))
}

export function boundedReplyText(text: string): string {
  if (/password|api.?key|验证码|密码/i.test(text)) return '[redacted]'
  return text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\bsk-[\w-]{8,}|\d{7,}/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
}

/** One bounded registry owns reservation, successful delivery and recent target replies. */
export function createDesktopObservations(records: DesktopObservation[], now = Date.now) {
  let mediaProbe: { identity: string; count: number; capturedAt: number } | undefined
  let foregroundProbe: { content: string; scope: string; count: number; sample: DesktopEvidenceSample;
    stable?: DesktopEvidenceSample; earlier: readonly DesktopEvidenceSample[] } | undefined
  const backgroundProbes = new Map<string, NonNullable<typeof foregroundProbe>>()
  let activeForegroundScope: string | undefined
  const lastServed = { media: -Infinity, foreground: -Infinity }
  const counts = { created: 0, merged: 0, deduplicated: 0, evicted: 0, expired: 0, superseded: 0 }

  function retire(record: DesktopObservation, status: 'superseded' | 'expired'): void {
    record.status = status
    delete record.earlierEvidence
    delete record.policyKeys
    counts[status]++
  }

  function supersedePending(scope: string, except?: DesktopObservation): void {
    for (const record of records) {
      if (record.foregroundScope !== scope || record.candidateId === except?.candidateId || record.status !== 'new') continue
      if (except?.visualVersion && !record.visualVersion && record.textVersion === except.textVersion) continue
      retire(record, 'superseded')
    }
  }
  function leaveForeground(): void {
    if (activeForegroundScope && records.some(record => record.foregroundScope === activeForegroundScope && record.deliveredAt !== null)) supersedePending(activeForegroundScope)
    activeForegroundScope = undefined
    foregroundProbe = undefined
  }

  function expire(): void {
    const at = now()
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i]!
      if (record.recentReply && at - record.recentReply.deliveredAt > OBSERVATION_RETENTION_MS) delete record.recentReply
      if (record.earlierEvidence?.some(sample => at - sample.snapshot.capturedAt > CAPTURE_MAX_GAP_MS)) {
        const fresh = record.earlierEvidence.filter(sample => at - sample.snapshot.capturedAt <= CAPTURE_MAX_GAP_MS)
        if (fresh.length) record.earlierEvidence = fresh
        else delete record.earlierEvidence
      }
      if (record.status !== 'reserved' && (at < record.lastSeenAt || at - record.lastSeenAt > OBSERVATION_RETENTION_MS)) {
        records.splice(i, 1)
        counts.expired++
      } else if (record.status === 'new' && record.readyAt !== undefined && at - record.readyAt > OPPORTUNITY_TTL_MS) retire(record, 'expired')
    }
    const pending = records.filter(record => record.status === 'new' && record.readyAt !== undefined)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    for (const record of pending.slice(MAX_PENDING_OPPORTUNITIES)) {
      retire(record, 'superseded')
      counts.evicted++
    }
    while (records.length > MAX_OBSERVATIONS) {
      const priority = (record: DesktopObservation) => Number(record.status === 'assessed' || record.status === 'handled' || !!record.recentReply)
      const oldest = records.filter(record => record.status !== 'reserved').reduce<DesktopObservation | undefined>((a, b) =>
        !a || priority(b) < priority(a) || (priority(b) === priority(a) && b.lastSeenAt < a.lastSeenAt) ? b : a, undefined)
      const index = oldest ? records.indexOf(oldest) : -1
      if (index < 0) break
      records.splice(index, 1)
      counts.evicted++
    }
  }

  function compare(a: DesktopObservation, b: DesktopObservation): number {
    const at = now()
    const score = (record: DesktopObservation) =>
      Math.min(12_000, at - (record.readyAt ?? at))
      + Math.min(8_000, at - lastServed[record.source])
      + (record.change === 'content-changed' || record.change === 'track-changed' ? 3000 : 0)
      - (record.status === 'assessed' ? 4000 : 0)
    return score(b) - score(a) || (b.readyAt ?? at) - (a.readyAt ?? at)
  }

  function observe(context: DesktopActivitySnapshot, eligible = (_candidate: DesktopCandidate, _observation: DesktopObservation) => true,
    visual?: DesktopVisualEvidence, visualOnly = false):
    { candidate?: DesktopCandidate; observation?: DesktopObservation; reason: string; choices: { candidate: DesktopCandidate; observation: DesktopObservation }[] } {
    expire()
    const selected = playingMedia(context.media)
    const mediaKey = selected ? mediaIdentity(selected) : ''
    const contiguous = mediaProbe && mediaProbe.identity === mediaKey && context.capturedAt > mediaProbe.capturedAt
      && context.capturedAt - mediaProbe.capturedAt <= CAPTURE_MAX_GAP_MS
    if (!visualOnly && !context.background) mediaProbe = selected ? { identity: mediaKey, count: contiguous ? mediaProbe!.count + 1 : 1, capturedAt: context.capturedAt } : undefined
    const choices: { candidate: DesktopCandidate; observation: DesktopObservation }[] = []
    let foregroundStabilizing = false
    const { focus, textFingerprint, sourceStamp } = context
    const identity = JSON.stringify([sourceStamp ?? context.targetHwnd, focus.app])
    const scope = JSON.stringify([identity, focus.title])
    if (!context.background && activeForegroundScope && scope !== activeForegroundScope) leaveForeground()
    let probe = context.background && sourceStamp ? backgroundProbes.get(sourceStamp) : foregroundProbe

    function add(source: DesktopCandidate['source'], identity: string, content: string, target: DesktopCandidate['target']): void {
      const priorMedia = source === 'media' ? records.filter(record => record.source === 'media')
        .reduce<DesktopObservation | undefined>((a, b) => !a || b.lastSeenAt > a.lastSeenAt ? b : a, undefined) : undefined
      let observation = records.find(record => record.source === source && record.identity === identity && record.content === content)
      if (!observation) {
        const known = records.find(record => record.source === source && record.identity === identity)
        if (source === 'foreground' && known && !visual && probe!.count < FOREGROUND_STABLE_SAMPLES) {
          foregroundStabilizing = true
          return
        }
        const objectId = known?.objectId ?? crypto.randomUUID()
        observation = { objectId, candidateId: crypto.randomUUID(), source, app: target.app, identity, content,
          change: source === 'media' ? records.some(record => record.source === 'media' && normalizeApp(record.app) === normalizeApp(target.app)) ? 'track-changed' : 'appeared'
            : records.some(record => record.objectId === objectId) ? 'content-changed' : 'appeared',
          ...(source === 'foreground' ? { foregroundScope: scope, textVersion: context.textFingerprint, visualVersion: visual?.version } : {}),
          lastSeenAt: now(), status: 'new', deliveredAt: null, idleOffered: context.idleSeconds >= IDLE_OPPORTUNITY_SECONDS }
        records.push(observation)
        if (context.background) observation.backgroundOnly = true
        if (source === 'foreground' && probe?.earlier.length) observation.earlierEvidence = probe.earlier
      }
      else {
        if (!context.background) delete observation.backgroundOnly
        counts.deduplicated++
        observation.lastSeenAt = now()
        if (source === 'media' && priorMedia && priorMedia.identity !== identity && observation.status === 'handled'
          && observation.deliveredAt !== null && now() - observation.deliveredAt >= REPLY_REVISIT_MS) {
          observation.candidateId = crypto.randomUUID()
          delete observation.policyKeys
          delete observation.lastPolicyOutcome
          observation.change = 'track-changed'
          observation.status = 'new'
          delete observation.readyAt
          observation.deliveredAt = null
        }
        if (source === 'foreground' && observation.status !== 'superseded' && observation.status !== 'expired') {
          if (context.idleSeconds < IDLE_OPPORTUNITY_SECONDS) observation.idleOffered = false
          else if (!observation.idleOffered && observation.status !== 'reserved') {
            observation.idleOffered = true
            if (observation.deliveredAt === null || now() - observation.deliveredAt >= REPLY_REVISIT_MS) {
              observation.candidateId = crypto.randomUUID()
              delete observation.policyKeys
              delete observation.lastPolicyOutcome
              observation.change = 'idle'
              observation.status = 'new'
              delete observation.readyAt
              observation.deliveredAt = null
            }
          }
        }
      }
      if (source === 'foreground' && observation.status === 'new' && observation.change !== 'appeared') {
        if (!visual && (!probe || probe.count < FOREGROUND_STABLE_SAMPLES)) { foregroundStabilizing = true; return }
        supersedePending(scope, observation)
      }
      if (observation.readyAt === undefined && observation.status === 'new') {
        observation.readyAt = now()
        counts.created++
      }
      const base = { id: observation.candidateId, objectId: observation.objectId, change: observation.change,
        snapshot: { capturedAt: context.capturedAt, targetHwnd: context.targetHwnd, sequence: context.sequence,
          ...(sourceStamp && { sourceStamp, geometry: context.geometry }) } }
      const earlierEvidence = observation.earlierEvidence?.filter(sample => context.capturedAt > sample.snapshot.capturedAt
        && context.capturedAt - sample.snapshot.capturedAt <= CAPTURE_MAX_GAP_MS)
      const candidate: DesktopCandidate = source === 'media'
        ? { ...base, source, target: target as DesktopMediaSnapshot }
        : { ...base, source, target: context.focus, ...(earlierEvidence?.length && { earlierEvidence }), ...(visual && { visual }),
          ...(context.background && { background: true as const }), ...(sourceStamp && { textChanged: Boolean(earlierEvidence?.length) }) }
      choices.push({ candidate, observation })
    }

    if (!visualOnly && !context.background && selected && mediaProbe!.count >= MEDIA_STABLE_SAMPLES) add('media', mediaKey, mediaKey, selected)
    // No application-specific lyrics rules: when an app owns Playing media,
    // its changing UIA is background, including brief session dropouts.
    const mediaOwned = context.media.some(item => normalizeApp(item.app) === normalizeApp(focus.app))
      || records.some(record => record.source === 'media' && normalizeApp(record.app) === normalizeApp(focus.app))
    const trusted = focus.app.trim() && focus.app.length < 120 && focus.title.trim() && focus.title.length < 300
      && focus.text.length <= 2000 && (visual || (focus.text.trim() && textFingerprint && /^[a-f0-9]{64}$/.test(textFingerprint)))
      && /^\d+$/.test(context.targetHwnd) && context.targetHwnd !== '0'
    if (!mediaOwned && trusted) {
      if (!context.background) activeForegroundScope = scope
      const content = JSON.stringify([focus.title, textFingerprint, ...(visual ? [visual.version] : [])])
      const before = probe?.scope === scope && context.capturedAt >= probe.sample.snapshot.capturedAt
        && context.capturedAt - probe.sample.snapshot.capturedAt <= CAPTURE_MAX_GAP_MS ? probe : undefined
      const repeated = before?.content === content
      const sample: DesktopEvidenceSample = { source: 'uia', version: textFingerprint ?? '',
        snapshot: { capturedAt: context.capturedAt, targetHwnd: context.targetHwnd, sequence: context.sequence,
          ...(sourceStamp && { sourceStamp, geometry: context.geometry }) },
        excerpt: focus.text.slice(0, 420), truncated: focus.text.length > 420 || focus.text.length === 2000 }
      const recentlyVisible = before && !repeated ? [before.stable, before.sample] : before?.earlier ?? []
      const earlier = recentlyVisible.filter((item): item is DesktopEvidenceSample => !!item?.excerpt.trim() && item.version !== sample.version
        && context.capturedAt - item.snapshot.capturedAt <= CAPTURE_MAX_GAP_MS)
        .filter((item, index, all) => index === all.length - 1 || item.version !== all[index + 1]?.version)
      if (before && !repeated) counts.merged++
      const count = before && repeated ? Math.min(FOREGROUND_STABLE_SAMPLES, before.count + Number(context.capturedAt > before.sample.snapshot.capturedAt)) : 1
      probe = { scope, content, count, sample, earlier, stable: count >= FOREGROUND_STABLE_SAMPLES || !before ? sample : before.stable }
      add('foreground', identity, content, focus)
    }
    else probe = undefined
    if (context.background && sourceStamp) {
      backgroundProbes.delete(sourceStamp)
      if (probe) backgroundProbes.set(sourceStamp, probe)
      while (backgroundProbes.size > 2) backgroundProbes.delete(backgroundProbes.keys().next().value!)
    } else foregroundProbe = probe
    expire()
    choices.sort((a, b) => compare(a.observation, b.observation))
    const choice = choices.find(item => (item.observation.status === 'new' || item.observation.status === 'assessed')
      && eligible(item.candidate, item.observation)) ?? choices[0]
    return choice ? { ...choice, choices, reason: 'candidate' } : { choices, reason: foregroundStabilizing ? 'foreground-stabilizing'
      : mediaOwned ? selected ? 'media-stabilizing' : 'media-ambiguous' : 'foreground-unavailable' }
  }

  function find(id: string) { return records.find(record => record.candidateId === id) }
  function reserve(id: string, key?: string): void {
    const record = find(id)
    if (!record) return
    record.status = 'reserved'
    lastServed[record.source] = now()
    if (key !== undefined) (record.policyKeys ??= []).push(key)
  }
  function complete(id: string, text: string | undefined, includeHistory: boolean, reason?: string): boolean {
    const record = find(id)
    if (!record) return false
    if (!text?.trim()) {
      if (record.status === 'reserved') {
        record.status = record.policyKeys?.length ? 'assessed' : 'new'
        record.lastPolicyOutcome = reason
      }
      if (reason === 'model-defer' && record.visualVersion) {
        for (const other of records) if (other.status === 'new' && !other.visualVersion
          && other.foregroundScope === record.foregroundScope && other.textVersion === record.textVersion) retire(other, 'superseded')
      }
      return false
    }
    record.status = 'handled'
    delete record.lastPolicyOutcome
    record.deliveredAt = now()
    // Consume already observed pending versions of this reading context, not future content or another title.
    if (record.foregroundScope) supersedePending(record.foregroundScope)
    if (includeHistory) record.recentReply = { deliveredAt: now(), summary: boundedReplyText(text) }
    return includeHistory
  }
  function clearReplyHistory(): void { for (const record of records) delete record.recentReply }
  function clearAssessments(): void {
    for (const record of records) {
      delete record.policyKeys
      delete record.lastPolicyOutcome
      if (record.status === 'assessed') {
        record.status = 'new'
        delete record.readyAt
      }
    }
  }
  function recentReply(target: DesktopObservation, at: number) {
    return records.reduce<DesktopObservation['recentReply']>((latest, record) => {
      const reply = record.recentReply
      if (!reply || record.source !== target.source || record.identity !== target.identity || record.foregroundScope !== target.foregroundScope
        || at < reply.deliveredAt || at - reply.deliveredAt > OBSERVATION_RETENTION_MS) return latest
      return !latest || reply.deliveredAt > latest.deliveredAt ? reply : latest
    }, undefined)
  }
  function interrupt(): void {
    mediaProbe = undefined
    leaveForeground()
    backgroundProbes.clear()
    for (const record of records) delete record.earlierEvidence
  }
  function clearBackground(): void {
    backgroundProbes.clear()
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i]!.backgroundOnly) records.splice(i, 1)
      else delete records[i]!.earlierEvidence
    }
  }
  function clear(): void {
    records.splice(0)
    interrupt()
    lastServed.foreground = lastServed.media = -Infinity
  }
  function metrics() {
    return { ...counts, retained: records.length,
      pending: records.filter(record => record.status === 'new' && record.readyAt !== undefined).length }
  }
  return { observe, find, reserve, complete, clearReplyHistory, clearAssessments, recentReply, interrupt, expire, clear, clearBackground, metrics }
}
