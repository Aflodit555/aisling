import type { AutonomousStimulus, ConversationMessage, DesktopActivitySnapshot, InteractionOpportunityContext, Stimulus, UserTextStimulus } from '@aisling/core'
import { mediaIdentity, playingMedia } from './desktop-observations'
import { reactive } from 'vue'
import type { DesktopDiagnosticRecord } from './autonomous'
import { recognizeEnvironmentGoal } from './interaction-preference'

export const SITUATION_LIMITS = { ttlMs: 600_000, freshnessMs: 30_000, parkedMs: 60_000, parkedScopes: 2, contextChars: 3000 } as const

interface SituationEvidence {
  id: string; kind: 'observation' | 'user-report' | 'visual'; version: string; at: number; receivedAt: number
  text: string; truncated: boolean; source: { app: string; title: string }
  snapshot?: { sourceStamp?: string; geometry?: string; targetHwnd: string; sequence: number | null }
  projection?: { kind: 'global' | 'region'; originalWidth: number; originalHeight: number; rect?: { x: number; y: number; width: number; height: number } }
}
interface Reference { id: string; version: string; quote: string }
interface Claim { kind: 'fact' | 'inference'; text: string; evidence: Reference[] }
interface Recognition { at: number; observation: SituationEvidence; evidence: SituationEvidence[]; claims: Claim[]; unknowns: string[]; visualVersion?: number }

function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

function windowScope(hwnd: string, app: string, title: string, stamp?: string): string {
  return JSON.stringify([hwnd, app, title, stamp])
}
const scopeOf = (s: DesktopActivitySnapshot) => windowScope(s.targetHwnd, s.focus.app, s.focus.title, s.sourceStamp)

// shortcut: only one exact issue key per full sample; extend when collectors expose stronger object identity.
function workObject(text: string): string | undefined {
  const ids = new Set(text.match(/\b[A-Z][A-Z0-9]{2,15}-[1-9]\d{2,8}\b/g))
  return ids.size === 1 ? ids.values().next().value : undefined
}

function namedActivityObject(text: string): string | undefined {
  const key = workObject(text)
  if (key) return key
  const files = new Set(text.match(/(?<![\w./\\@-])[\w-]+(?:\.[\w-]+)*\.[a-z][a-z0-9]{0,7}(?![\w/\\-]|\.\w)/gi))
  const file = files.size === 1 ? files.values().next().value : undefined
  return boundedText(file, 96) ? file : undefined
}

function turnClause(text: string): string {
  return text.trim().replace(/[。.!！]$/u, '').trimEnd()
}

// shortcut: narrow single-clause forms; expand only with examples that preserve topic ownership.
function namesActivity(text: string, object: string): boolean {
  const [before, after, extra] = turnClause(text).split(object)
  if (before === undefined || after === undefined || extra !== undefined) return false
  return (/^(?:我(?:正在|还在|在|继续)(?:修|改|调试|处理|弄)|I(?: am|'m) (?:working on|fixing|debugging))\s*$/iu.test(before) && /^\s*$/.test(after))
    || (/^\s*$/.test(before) && /^\s*(?:终于搞定了|还是(?:没有|没)解决|又出问题了|is (?:fixed|still broken))$/iu.test(after))
}

function continuesConversation(text: string): boolean {
  return /^(?:终于(?:搞定|解决)了|还是(?:没有|没)解决|刚才那个问题又出现了|我继续弄刚才的东西|finally (?:fixed|got) it|still (?:not fixed|broken)|that issue came back)$/iu.test(turnClause(text))
}

function inventoryText(text: string, observation?: SituationEvidence, report?: SituationEvidence): string {
  const chinese = /\p{Script=Han}/u.test(text)
  if (!observation && !report) return chinese ? '我没有可核验的近期桌面观察，无法确认你做了哪些操作。'
    : 'I don’t have a verifiable recent desktop observation of what you did.'
  const time = (source: SituationEvidence) => new Date(source.at).toLocaleTimeString(chinese ? 'zh-CN' : 'en-GB', { hour12: false })
  const quote = (value: string) => {
    const chars = Array.from(value.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim())
    return JSON.stringify(chars.slice(0, 240).join('') + (chars.length > 240 ? '…' : ''))
  }
  return [
    observation && (chinese ? `${time(observation)} 采样时，${quote(observation.source.app)} 界面显示 ${quote(observation.text)}。`
      : `At ${time(observation)}, the ${quote(observation.source.app)} interface displayed ${quote(observation.text)}.`),
    report && (chinese ? `你在 ${time(report)} 报告：${quote(report.text)}。` : `At ${time(report)}, you reported ${quote(report.text)}.`),
    chinese ? '现有信息不足以独立核实你的操作或持续时间。' : 'This evidence is insufficient to verify your actions or their duration.',
  ].filter(Boolean).join(chinese ? '' : ' ')
}

function linkedTitle(text: string): string | undefined {
  const line = text.trim()
  return /^当前窗口和「([^」\r\n]{1,120})」属于同一个活动[。.]?$/u.exec(line)?.[1]
    ?? /^The current window and "([^"\r\n]{1,120})" are part of the same task\.?$/i.exec(line)?.[1]
}

interface ActivityScope {
  key: string
  enteredAt: number
  latest: DesktopActivitySnapshot
  observation: SituationEvidence
  report?: SituationEvidence
  recognition?: Recognition
  revision: number
  gap: boolean
  earlier?: SituationEvidence[]
  media?: true
}

export interface SituationSelection {
  reason: string
  statePresent: boolean
  revision?: number
  scopeMatched: boolean | 'unknown'
}

function parseUpdate(raw: unknown, sources: Record<string, SituationEvidence | undefined>, allowInterpretation: boolean, sentContext?: string) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const { claims, retracted, unknowns } = raw as Record<string, unknown>
  if (!Array.isArray(claims) || claims.length > 2 || !Array.isArray(retracted) || retracted.length > 2
    || !Array.isArray(unknowns) || unknowns.length > 2 || !unknowns.every(value => boundedText(value, 160))
    || (!claims.length && !retracted.length)) return
  const reference = (item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return
    const { evidenceId, quote } = item as Record<string, unknown>
    const source = typeof evidenceId === 'string' ? sources[evidenceId] : undefined
    if (source?.kind === 'visual') {
      if (!boundedText((item as Record<string, unknown>).interpretation, 180) || !unknowns.length) return
      return { id: source.id, version: source.version, quote: '' }
    }
    if (!source || !boundedText(quote, 160) || !source.text.includes(quote)) return
    return { id: source.id, version: source.version, quote }
  }
  const accepted: Claim[] = []
  const withdrawn = new Set<string>()
  for (const item of claims) {
    const ref = reference(item)
    if (!ref || (item.interpretation !== undefined && (!allowInterpretation || !boundedText(item.interpretation, 180)))) return
    const kind = item.interpretation === undefined ? 'fact' : 'inference'
    const text = item.interpretation ?? ref.quote
    // Facts are the verified quotation, even if the model returns a paraphrase in another field.
    const sameFrame = (id: string) => id.replace(/^image-current-(?:global|region):/, 'image-current:')
    if (!accepted.some(claim => claim.kind === kind && claim.text === text && sameFrame(claim.evidence[0]!.id) === sameFrame(ref.id)))
      accepted.push({ kind, text, evidence: [ref] })
  }
  const priorClaims: Claim[] = sentContext && retracted.length ? JSON.parse(sentContext).claims : []
  for (const item of retracted) {
    if (!reference(item) || !priorClaims.some(claim => claim.text === item.text)
      || accepted.some(claim => claim.text === item.text)) return
    withdrawn.add(item.text)
  }
  return { claims: accepted, withdrawn, unknowns: [...new Set(unknowns)] as string[] }
}

function view(evidence: SituationEvidence) {
  const { id, kind, version, at, source, truncated, snapshot, projection } = evidence
  return { id, kind, version, at, source, truncated, snapshot, ...(projection && { projection }),
    ...(kind === 'visual' && { verifiability: 'historical-model-interpretation', pixelsRetained: false }) }
}

function relates(older: SituationEvidence, newer: SituationEvidence, claims: readonly Claim[]) {
  if (older.id === newer.id) return true
  if (older.truncated || newer.truncated) return false
  const target = namedActivityObject(newer.text)
  return Boolean(target && target === namedActivityObject(older.text)) || claims.some(claim => claim.evidence.some(ref =>
    ref.id === older.id && ref.quote.length >= 48 && newer.text.includes(ref.quote)))
}

/** Local evidence stays usable between autonomous turns. This owner never schedules a request. */
export function createSituationWorkingState(options: { now?: () => number; diagnostic?: (record: DesktopDiagnosticRecord) => void } = {}) {
  const now = options.now ?? Date.now
  const status = reactive({ enabled: false, revision: 0, commits: 0, contextRequests: 0, lastEvent: 'disabled' })
  const parked = new Map<string, { entry: ActivityScope; expiresAt: number }>()
  let current: ActivityScope | undefined
  let media: ActivityScope | undefined
  let epoch = 0, serial = 0, lastCaptureAt = -Infinity
  const fresh = (at: number) => at <= now() && now() - at <= SITUATION_LIMITS.freshnessMs
  const recognized = (entry: ActivityScope) => entry.recognition && now() - entry.recognition.at <= SITUATION_LIMITS.ttlMs
    ? entry.recognition : undefined
  const reportFor = (entry: ActivityScope) => entry.report?.version === entry.observation.version && fresh(entry.report.at)
    ? entry.report : undefined

  function prune(): void {
    for (const [key, value] of parked) if (value.expiresAt < now()) parked.delete(key)
    while (parked.size > SITUATION_LIMITS.parkedScopes) parked.delete(parked.keys().next().value!)
    for (const entry of [current, media, ...[...parked.values()].map(value => value.entry)]) {
      if (!entry) continue
      if (entry.recognition && !recognized(entry)) entry.recognition = undefined
      if (entry.earlier) entry.earlier = entry.earlier.filter(item => fresh(item.at))
    }
  }

  function leave(reason: string): void {
    if (current && !current.observation.truncated) {
      parked.delete(current.key)
      parked.set(current.key, { entry: current, expiresAt: current.latest.capturedAt + SITUATION_LIMITS.parkedMs })
    }
    current = undefined
    epoch++
    status.revision = 0
    status.lastEvent = reason
  }

  function reset(reason = 'session-invalidated'): void {
    current = undefined
    parked.clear()
    media = undefined
    epoch++
    lastCaptureAt = -Infinity
    status.revision = 0
    status.lastEvent = reason
  }

  function setEnabled(enabled: boolean): void {
    if (status.enabled === enabled) return
    status.enabled = enabled
    reset(enabled ? 'enabled' : 'disabled')
  }

  function validWindowSample(snapshot: DesktopActivitySnapshot): boolean {
    return Number.isSafeInteger(snapshot.capturedAt) && fresh(snapshot.capturedAt)
      && boundedText(snapshot.focus.app, 119) && boundedText(snapshot.focus.title, 299) && snapshot.focus.text.length <= 2000
      && (!!snapshot.focus.text.trim() || !!snapshot.sourceStamp)
      && /^[a-f0-9]{64}$/.test(snapshot.textFingerprint ?? '') && /^[1-9]\d*$/.test(snapshot.targetHwnd)
  }

  function observe(snapshot: DesktopActivitySnapshot | undefined): void {
    if (!status.enabled) return
    if (snapshot && fresh(snapshot.capturedAt) && !snapshot.background) {
      const track = playingMedia(snapshot.media)
      if (track) {
        const key = 'media:' + mediaIdentity(track)
        if (!media || media.key !== key) {
          const observation: SituationEvidence = { id: key, kind: 'observation', text: JSON.stringify(track), version: key,
            at: snapshot.capturedAt, receivedAt: now(), source: { app: track.app, title: track.title }, truncated: false }
          media = { key, enteredAt: now(), latest: snapshot, observation, revision: 0, gap: false, media: true }
        } else media.latest = snapshot
      } else media = undefined
    }
    if (snapshot?.background) {
      if (!validWindowSample(snapshot) || !snapshot.sourceStamp || !snapshot.geometry || !snapshot.focus.text.trim()) return
      const key = scopeOf(snapshot)
      const previous = parked.get(key)?.entry
      if (previous && snapshot.capturedAt <= previous.latest.capturedAt) return
      const entry: ActivityScope = previous && previous.observation.version === snapshot.textFingerprint ? previous
        : { key, enteredAt: previous?.enteredAt ?? now(), latest: snapshot,
            observation: evidence(snapshot.focus.text, snapshot.textFingerprint!, snapshot, snapshot.focus),
            revision: previous?.revision ?? 0, gap: previous?.gap ?? true,
            recognition: previous && recognized(previous), earlier: previous ? [previous.observation, ...(previous.earlier ?? [])].slice(0, 2) : [] }
      entry.latest = snapshot
      parked.delete(key)
      parked.set(key, { entry, expiresAt: snapshot.capturedAt + SITUATION_LIMITS.parkedMs })
      prune()
      return
    }
    if (!snapshot || !validWindowSample(snapshot)) {
      leave('invalid-observation'); prune(); return
    }
    if (snapshot.capturedAt <= lastCaptureAt) return
    lastCaptureAt = snapshot.capturedAt
    const key = scopeOf(snapshot)
    if (current && (current.key !== key || snapshot.capturedAt - current.latest.capturedAt > SITUATION_LIMITS.freshnessMs)) leave('scope-changed')
    const previous = parked.get(key)
    parked.delete(key)
    prune()
    const returning = previous && previous.expiresAt >= now() ? previous.entry : undefined
    if (!current && returning && returning.observation.version === snapshot.textFingerprint && returning.observation.text === snapshot.focus.text) {
      current = { ...returning, latest: snapshot, gap: true, enteredAt: now() }
      status.lastEvent = 'restored'
    }
    if (!current || current.observation.version !== snapshot.textFingerprint || current.observation.text !== snapshot.focus.text) {
      const { app, title, text } = snapshot.focus
      const observation = evidence(text, snapshot.textFingerprint!, snapshot, { app, title })
      current = { key, observation, latest: snapshot, enteredAt: current?.enteredAt ?? now(), revision: current?.revision ?? 0,
        gap: current?.gap ?? false, recognition: current && recognized(current), report: current?.report,
        earlier: current ? [current.observation, ...(current.earlier ?? [])].filter(item => item.version !== observation.version).slice(0, 2) : [] }
      status.lastEvent = 'observed'
    }
    current.latest = snapshot
    if (current.recognition && !recognized(current)) current.recognition = undefined
    if (current.report && !fresh(current.report.at)) current.report = undefined
    status.revision = current.revision
  }

  function evidence(text: string, version: string, snapshot: DesktopActivitySnapshot, source: { app: string; title: string }): SituationEvidence {
    return { id: `o${++serial}`, kind: 'observation', version, at: snapshot.capturedAt, receivedAt: now(),
      source: { app: source.app, title: source.title }, text, truncated: text.length >= 2000,
      snapshot: { sourceStamp: snapshot.sourceStamp, geometry: snapshot.geometry, targetHwnd: snapshot.targetHwnd, sequence: snapshot.sequence } }
  }

  function entryFor(stimulus: AutonomousStimulus) {
    prune()
    return stimulus.candidate.source === 'media' ? media
      : current?.key === scopeOf({ ...stimulus.candidate.snapshot, focus: stimulus.candidate.target } as DesktopActivitySnapshot)
        ? current : parked.get(windowScope(stimulus.candidate.snapshot.targetHwnd, stimulus.candidate.target.app,
          stimulus.candidate.target.title, stimulus.candidate.snapshot.sourceStamp))?.entry
  }

  function revokeSources(background: boolean, visual: boolean): void {
    if (!background) for (const [key, value] of parked) if (value.entry.latest.background) parked.delete(key)
    if (!visual) for (const entry of [current, media, ...[...parked.values()].map(value => value.entry)]) {
      if (entry?.recognition?.evidence.some(source => source.kind === 'visual')) {
        entry.recognition = undefined
        entry.revision++
      }
    }
  }

  function feedback(text: string, expected: { scope: string; epoch: number } | undefined): void {
    if (!current || !expected || expected.scope !== current.key || expected.epoch !== epoch || !fresh(current.latest.capturedAt) || !text.trim()) return
    const { observation } = current
    current.report = { id: `f${++serial}`, kind: 'user-report', version: observation.version, at: now(), receivedAt: now(),
      source: observation.source, text: text.slice(0, 1000), truncated: text.length > 1000 }
    current.recognition = undefined
    status.revision = ++current.revision
    status.lastEvent = 'corrected'
  }

  function matching(stimulus: AutonomousStimulus, entry: ActivityScope) {
    const candidate = stimulus.candidate
    if (candidate.source === 'media') return entry.media && entry.key === 'media:' + mediaIdentity(candidate.target)
    return candidate.target.text === entry.observation.text
      && candidate.snapshot.sourceStamp === entry.latest.sourceStamp && candidate.snapshot.geometry === entry.latest.geometry
      && windowScope(candidate.snapshot.targetHwnd, candidate.target.app, candidate.target.title, candidate.snapshot.sourceStamp) === entry.key
  }

  function prepareUpdate(stimulus: AutonomousStimulus, visual?: InteractionOpportunityContext['visual']) {
    const selectedEntry = entryFor(stimulus)
    if (!status.enabled || !selectedEntry || (!selectedEntry.media && !selectedEntry.latest.sourceStamp) || !fresh(selectedEntry.latest.capturedAt) || !matching(stimulus, selectedEntry)) return
    const entry = selectedEntry
    const { observation, revision, latest: selected } = entry
    const prior = recognized(entry)
    const report = reportFor(entry)
    const visualVersion = stimulus.candidate.source === 'foreground' ? stimulus.candidate.visual?.version : undefined
    const attachments = visual?.fullFrame ? [...visual.frames, visual.fullFrame] : visual?.frames ?? []
    const images = visual?.isCurrent() ? attachments.flatMap(({ evidence: frame, projection }, i) => {
      if (frame.snapshot.sourceStamp !== selected.sourceStamp || frame.snapshot.geometry !== selected.geometry
        || frame.snapshot.targetHwnd !== selected.targetHwnd || !fresh(frame.snapshot.capturedAt)) return []
      const alias = projection ? `image-current-${projection.kind}` : i === 0 || visual.fullFrame ? 'image-current' : 'image-earlier'
      return [{ alias, source: { app: selected.focus.app, title: selected.focus.title }, version: String(frame.version), at: frame.snapshot.capturedAt, receivedAt: now(),
        ...(projection && { projection }),
        text: '', truncated: false,
        snapshot: { sourceStamp: frame.snapshot.sourceStamp, geometry: frame.snapshot.geometry,
          targetHwnd: frame.snapshot.targetHwnd, sequence: frame.snapshot.sequence },
        id: `${alias}:${selected.sourceStamp}:${frame.snapshot.sequence}`,
        kind: 'visual' as const }]
    }) : []
    if (!observation.text.trim() && !images.length) return
    if (prior?.observation.id === observation.id && prior.visualVersion === visualVersion && (!report || prior.evidence.some(source => source.id === report.id))) return
    const selectedEpoch = epoch
    const isCurrent = () => status.enabled && entryFor(stimulus) === entry && epoch === selectedEpoch && entry.revision === revision
      && fresh(entry.latest.capturedAt) && entry.latest.sourceStamp === selected.sourceStamp && entry.latest.geometry === selected.geometry
      && (!report || reportFor(entry) === report)
    function commit(raw: unknown, checked: DesktopActivitySnapshot, sentContext?: string, evidenceIds: readonly string[] = ['uia-current', 'user-report-current'],
      requestId?: string): boolean {
      const started = now()
      const sameSource = entry.media ? mediaIdentity(playingMedia(checked.media) ?? { app: '', title: '', artist: '' }) === entry.key.slice(6)
        : Boolean(checked.background) === Boolean(selected.background) && scopeOf(checked) === entry.key
          && checked.sourceStamp === selected.sourceStamp && checked.geometry === selected.geometry
          && checked.textFingerprint === observation.version && checked.focus.text === observation.text
      if (!isCurrent() || !fresh(checked.capturedAt) || checked.capturedAt < observation.at || !sameSource) return false
      const allSources = { 'uia-current': observation, 'media-current': entry.media ? observation : undefined,
        'user-report-current': report, ...Object.fromEntries(images.map(({ alias, ...image }) => [alias, image])) }
      const sources = Object.fromEntries(Object.entries(allSources).filter(([id]) => evidenceIds.includes(id)
        && (!entry.media || id !== 'uia-current')))
      const update = parseUpdate(raw, sources, true, sentContext)
      if (!update) {
        diagnose('rejected', revision, now() - started, requestId)
        return false
      }
      const retainedSources = [observation, ...(report ? [report] : []), ...images.filter(image => update.claims.some(claim => claim.evidence.some(ref => ref.id === image.id)))]
      const priorClaims = (prior?.claims ?? []).filter(claim => !update.withdrawn.has(claim.text) && claim.kind === 'fact'
        && claim.evidence.some(ref => ref.id === observation.id || ref.id === report?.id))
      const claims = [...update.claims, ...priorClaims.filter(claim => !update.claims.some(next => next.text === claim.text))].slice(0, 2)
      if (prior?.observation.id === observation.id && JSON.stringify([claims, update.unknowns]) === JSON.stringify([prior.claims, prior.unknowns])) return false
      entry.recognition = { at: now(), observation, evidence: retainedSources, claims, unknowns: update.unknowns, visualVersion }
      status.revision = ++entry.revision
      status.commits++
      status.lastEvent = 'updated'
      diagnose('committed', entry.revision, now() - started, requestId)
      return true
    }
    return { isCurrent, commit, ...(report && { report: { text: report.text, at: report.at } }) }
  }

  function diagnose(outcome: 'committed' | 'rejected', revision: number, durationMs: number, requestId?: string) {
    try { options.diagnostic?.({ type: 'activity-update', at: now(), outcome, revision, durationMs, requestId }) }
    catch { /* Diagnostics cannot affect local state. */ }
  }

  function linkedObservation(entry: ActivityScope) {
    prune()
    const title = reportFor(entry) && linkedTitle(reportFor(entry)!.text)
    const anchor = workObject(entry.observation.text)
    const matches = [...parked.values()].map(value => value.entry).filter(other => !other.observation.truncated && !other.report &&
      (title ? other.observation.source.title === title : !entry.report && anchor && workObject(other.observation.text) === anchor))
    if (matches.length !== 1) return
    return { basis: title ? 'user-report' : 'shared-key', ...view(matches[0]!.observation), excerpt: matches[0]!.observation.text.slice(0, 240) }
  }

  function contextFor(stimulus: Stimulus, onSelection?: (selection: SituationSelection) => void, history: readonly ConversationMessage[] = []) {
    const autonomous = stimulus.kind === 'autonomous'
    let entry = autonomous ? entryFor(stimulus) : current
    if (stimulus.kind === 'user-text') {
      const alternatives = [...[...parked.values()].map(value => value.entry), ...(media ? [media] : [])]
        .filter(value => fresh(value.latest.capturedAt) && value !== current && (
          value.media ? stimulus.text.includes(value.observation.source.title)
            : namesActivity(stimulus.text, namedActivityObject(value.observation.text) ?? '\u0000')))
      if (alternatives.length === 1) entry = alternatives[0]
    }
    function selected(reason: string, scopeMatched: boolean | 'unknown' = 'unknown') {
      try { onSelection?.({ reason, statePresent: !!entry?.recognition, revision: entry?.revision, scopeMatched }) }
      catch { /* Selection diagnostics are optional. */ }
    }
    if (!status.enabled) { selected('feature-disabled'); return }
    if (!entry || !fresh(entry.latest.capturedAt)) { selected(entry ? 'stale-observation' : 'scope-unknown'); return }
    if (!entry.media && (!entry.latest.sourceStamp || !entry.latest.geometry)) { selected('scope-unknown'); return }
    const recognition = recognized(entry)
    const { observation } = entry
    const report = reportFor(entry)
    const related = recognition && relates(recognition.observation, observation, recognition.claims)
    const direct = recognition?.observation.id === observation.id
    if (autonomous && (!matching(stimulus, entry) || !related || direct || !recognition?.claims.length)) { selected('target-mismatch', false); return }
    if (stimulus.kind !== 'user-text' && !autonomous) { selected('unsupported-source', false); return }
    const progress = stimulus.kind === 'user-text' && referencesActivity(stimulus.text)
    const explicit = stimulus.kind === 'user-text' && (progress || referencesCurrentSituation(stimulus.text))
    let activityReference: { object: string; observation: Reference; kind: 'current-user' | 'prior-user'; report?: string } | undefined
    if (stimulus.kind === 'user-text' && !explicit) {
      const object = entry.media ? observation.source.title : !observation.truncated && namedActivityObject(observation.text)
      if (!object) { selected('target-mismatch', false); return }
      const anchor = { id: observation.id, version: observation.version, quote: object }
      if ((entry.media && stimulus.text.includes(object)) || namesActivity(stimulus.text, object)) activityReference = { object, observation: anchor, kind: 'current-user' }
      else {
        const prior = history.slice(-8).reverse().find(message => message.role === 'user')
        if (!continuesConversation(stimulus.text) || typeof prior?.content !== 'string' || !namesActivity(prior.content, object)
          || prior.createdAt === undefined || !fresh(prior.createdAt)
          || prior.createdAt < entry.enteredAt
          || (report && report.receivedAt > prior.createdAt)
          || (entry.earlier ?? []).some(item => namedActivityObject(item.text) !== object)) {
          selected('target-mismatch', false); return
        }
        activityReference = { object, observation: anchor, kind: 'prior-user', report: prior.content }
      }
    }
    const includeRecognition = related && (direct || autonomous || progress || !!activityReference)
    const claims = includeRecognition ? recognition.claims.filter(claim => (!autonomous || claim.kind === 'fact') && claim.evidence.every(ref =>
      recognition.evidence.some(source => source.id === ref.id && source.version === ref.version && (source.kind === 'visual' || source.text.includes(ref.quote))
        && (source.kind !== 'user-report' || (!autonomous && source.id === report?.id))))) : []
    if (autonomous && !claims.length) { selected('context-unavailable'); return }
    const ids = new Set(claims.flatMap(claim => claim.evidence.map(ref => ref.id)))
    const evidence = (recognition?.evidence ?? []).filter(source => ids.has(source.id)).map(view)
    const linked = progress ? linkedObservation(entry) : undefined
    const recentObservations = !autonomous ? (entry.earlier ?? []).filter(item => fresh(item.at) && !item.truncated && !ids.has(item.id)
      && relates(item, observation, []) && item.text !== observation.text
      && !history.some(message => message.role === 'user' && message.content === item.text))
      .map(item => ({ ...view(item), mode: 'as-of', excerpt: item.text.slice(0, 240) })) : []
    const content = JSON.stringify({ revision: entry.revision,
      mode: claims.length ? (direct && entry === current && !evidence.some(item => item.kind === 'visual') ? 'matched-observation' : 'as-of')
        : entry !== current && !entry.media ? 'as-of' : 'observation-only',
      asOf: claims.length ? recognition!.observation.at : observation.at, observationGap: entry.gap,
      ...(activityReference && { activityReference }), ...(linked && { linkedObservation: linked }),
      claims, evidence, ...(claims.length && { unknowns: autonomous ? [] : recognition?.unknowns }),
      ...(recentObservations.length && { recentObservations }),
      ...(!autonomous && { observation: { ...view(observation), excerpt: observation.text.slice(0, 420) } }),
      ...(!autonomous && report && { userReport: { ...view(report), excerpt: report.text.slice(0, 240) } }),
    })
    if (content.length > (autonomous ? 1600 : SITUATION_LIMITS.contextChars)) { selected('context-limit', true); return }
    selected('injected', true)
    return content
  }

  function selectContext(stimulus: Stimulus, onSelection?: (selection: SituationSelection) => void, history?: readonly ConversationMessage[]) {
    const selectedEpoch = epoch
    const content = contextFor(stimulus, onSelection, history)
    return content ? { content, isCurrent: () => selectedEpoch === epoch && contextFor(stimulus, undefined, history) === content } : undefined
  }

  function answerActivityObservation(stimulus: UserTextStimulus) {
    if (!isActivityObservationQuestion(stimulus.text)) return
    const entry = current && fresh(current.latest.capturedAt) ? current : undefined
    return inventoryText(stimulus.text, entry?.observation, entry && reportFor(entry))
  }

  return { status, setEnabled, observe, feedback, prepareUpdate, contextFor, selectContext, reset, answerActivityObservation,
    revokeSources,
    dispose: () => setEnabled(false), recordContextRequest: () => { status.contextRequests++ },
    currentScope: () => current ? { scope: current.key, epoch } : undefined,
    snapshot: () => current?.recognition && structuredClone(current.recognition),
  }
}

/** Deliberately explicit reference; unrelated user chat gets no desktop context. */
export function referencesCurrentSituation(text: string): boolean {
  return /当前屏幕|当前页面|这个页面|刚才屏幕|current screen|current page|this page/i.test(text)
}
function referencesActivity(text: string): boolean {
  return /当前活动|当前任务|这个任务|正在做的事|当前进展|最近进展|\bcurrent (?:activity|task|progress)\b|\bthis task\b|\brecent progress\b/i.test(text)
    || (referencesCurrentSituation(text) && /进展|\bprogress\b/i.test(text))
}
export function isActivityObservationQuestion(text: string): boolean {
  const input = text.normalize('NFKC').trim()
  return recognizeEnvironmentGoal(input) === 'recent-activity'
    || /^(?:截至|根据|基于)(?:你?(?:刚才|最近|当前|目前)的?)?(?:桌面|屏幕)?观察\s*,?\s*我(?:刚才|最近)?都?做了(?:哪些|什么)(?:事情|事|操作)?\s*[?。]?$/u.test(input)
    || /^你(?:刚才|最近)(?:在(?:桌面|屏幕)上)?观察到我都?做了(?:哪些|什么)(?:事情|事|操作)?[?。]?$/u.test(input)
    || /^Based on (?:your (?:recent )?(?:desktop|screen) observations?|what you saw on my (?:desktop|screen)),? what did I (?:just )?do\??$/i.test(input)
}
export function isSituationCorrection(text: string): boolean {
  if (linkedTitle(text)) return true
  if (/[?？]/.test(text)) return false
  if (referencesCurrentSituation(text)) return /纠正|更正|补充|实际是|应为|\bcorrection\b|\badditional information\b|\bactually\b|\binstead\b/i.test(text)
  return referencesActivity(text) && /^(?:纠正|更正|补充|correction\b|additional information\b)/i.test(text.trim())
}
