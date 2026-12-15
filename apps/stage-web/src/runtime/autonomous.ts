import { createAutonomousStimulus, type AutonomousStimulus, type DesktopActivitySnapshot, type DesktopCandidate,
  type InteractionOpportunityContext, type SituationContext, type TurnRecord } from '@aisling/core'
import { CAPTURE_MAX_GAP_MS, IDLE_OPPORTUNITY_SECONDS, MAX_DECISIONS_PER_OPPORTUNITY, candidateMatches, createDesktopObservations, playingMedia,
  type DesktopObservation } from './desktop-observations'
import type { InteractionPreference } from './interaction-preference'
import { createVisualChanges, VISUAL_FRESH_MS, VISUAL_INTERVAL_MS, type CapturedWindowImage } from './desktop-visual'
import { attentionCandidate, projectAttention, type AttentionInput, type AttentionResult } from './desktop-attention'

export interface DesktopDiagnosticRecord { at: number; type: string; [key: string]: unknown }
export type DesktopObserverHealth = 'disabled' | 'starting' | 'ready' | 'unavailable' | 'stopping'
export interface DesktopObserverStatus {
  enabled: boolean; available: boolean; health?: DesktopObserverHealth; reason?: string
  context?: DesktopActivitySnapshot; error?: string; revision?: number; requestId?: string
}
export interface AutonomousDecision {
  at: number; source: string; outcome: 'allowed' | 'blocked' | 'updated'; reason: string
  preference: InteractionPreference; candidateId?: string; objectId?: string; stimulusId?: string
}
export interface AutonomousState {
  enabled: boolean; preference: InteractionPreference; decisions: AutonomousDecision[]; observations: DesktopObservation[]
  cooldownStartedAt: number | null; sampling: boolean; deciding: boolean; error: string
  health: DesktopObserverHealth; healthReason: string
}
export const DESKTOP_POLL_MS = 1_000
export const DESKTOP_FALLBACK_POLL_MS = 2_000
export const AUTONOMOUS_DECISION_BUDGET = Object.freeze({ minDispatchMs: 4_000, windowMs: 60_000, maxAttempts: 2 })
const CAPTURE_DEADLINE_MS = 6_000
const STARTUP_CAPTURE_DEADLINE_MS = 15_000
const POLICY_DEADLINE_MS = 15_000
const HUMAN_GRACE_MS = 2_000
const ATTENTION_FRESH_MS = 4500
const BACKGROUND_TTL_MS = 15_000

/** Cancel the caller's wait without releasing or terminating a shared native read. */
export function waitForDesktop<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

export function createAutonomousState(): AutonomousState {
  return { enabled: false, preference: 'normal', decisions: [], observations: [], cooldownStartedAt: null,
    sampling: false, deciding: false, error: '', health: 'disabled', healthReason: '' }
}

/** Informational fingerprint, never used in business identity. */
function diagnosticFingerprint(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function createAutonomousController(options: {
  state: AutonomousState
  readDesktop: () => Promise<DesktopObserverStatus>
  isBusy: () => boolean; isReady: () => boolean; getCooldownMs: () => number
  canSendChat?: () => boolean
  canUnderstandQuietly?: () => boolean
  selectSituation: (stimulus: AutonomousStimulus) => SituationContext | undefined
  prepareActivity?: (stimulus: AutonomousStimulus, visual?: InteractionOpportunityContext['visual']) => (NonNullable<InteractionOpportunityContext['activity']> & {
    commit(raw: unknown, checked: DesktopActivitySnapshot, sentContext?: string, evidenceIds?: readonly string[], requestId?: string): boolean
  }) | undefined
  decide: (stimulus: AutonomousStimulus, context: InteractionOpportunityContext) => Promise<TurnRecord>
  deliver: (turn: TurnRecord, requestId: string) => void
  getReplyHistoryEnabled?: () => boolean; diagnostic?: (record: DesktopDiagnosticRecord) => void; now?: () => number
  onSnapshot?: (snapshot: DesktopActivitySnapshot | undefined) => void
  decisionBudget?: Readonly<{ minDispatchMs: number; windowMs: number; maxAttempts: number }>
  readVisual?: (sourceStamp?: string) => Promise<CapturedWindowImage | undefined>
  supportsVisual?: () => boolean
  selectAttention: (input: AttentionInput, signal: AbortSignal, requestId: string) => Promise<AttentionResult>
  readTarget?: (stamp: string) => Promise<DesktopActivitySnapshot | undefined>
}) {
  const { state } = options
  const now = options.now ?? (() => Date.now())
  const observations = createDesktopObservations(state.observations, now)
  const visual = createVisualChanges(now)
  const budget = options.decisionBudget ?? AUTONOMOUS_DECISION_BUDGET
  const attempts: number[] = []
  let captureEpoch = 0, lastHumanAt = -Infinity, backoffUntil = -Infinity
  let latest: DesktopActivitySnapshot | undefined
  let latestSample: DesktopActivitySnapshot | undefined
  let lastObserved: { sequence: number; capturedAt: number } | undefined
  let lastHealthRevision = -1
  let physicalRead: { epoch: number; result: Promise<DesktopObserverStatus> } | undefined
  let historyEnabled = options.getReplyHistoryEnabled?.() === true
  let active: { candidate: DesktopCandidate; controller: AbortController } | undefined
  let previousSample: Record<string, string> | undefined
  let visualEnabled = false, visualEpoch = 0, nextVisualAt = -Infinity
  let visualRead: Promise<void> | undefined
  let attentionEnabled = false, attentionImages = false, backgroundEnabled = false
  let chatEpoch = 0
  let attention: { controller: AbortController; key: string } | undefined
  const competed = new Map<string, number>()
  const attentionAttempts: number[] = []
  let lastCompetitionSkip = ''
  type Entry = { candidate: DesktopCandidate; record: DesktopObservation; context: DesktopActivitySnapshot }
  const pool = new Map<string, Entry[]>()
  const recent = new Map<string, { at: number; visual: ReturnType<typeof createVisualChanges>; polled: number }>()
  let backgroundRead: Promise<void> | undefined

  function diagnose(type: string, details: Record<string, unknown>): void {
    try { options.diagnostic?.({ at: now(), type, ...details }) }
    catch { /* A diagnostic sink failure cannot change product behavior. */ }
  }

  function record(outcome: AutonomousDecision['outcome'], reason: string, candidate?: DesktopCandidate, stimulusId?: string, sampleId?: string): void {
    const source = candidate ? observedSource(candidate) : 'desktop-poll'
    const decision = { at: now(), source, outcome, reason, preference: state.preference, stimulusId,
      candidateId: candidate?.id, objectId: candidate?.objectId }
    state.decisions.push(decision)
    if (state.decisions.length > 50) state.decisions.shift()
    diagnose('gate', { ...decision, sampleId })
  }

  function invalidate(reason: string): void {
    active?.controller.abort(reason)
    if (reason === 'provider-changed' || reason === 'chat-permission' || reason === 'history-setting') {
      chatEpoch++
      return
    }
    attention?.controller.abort(reason)
  }

  function setEvidencePermissions(grant: { attention: boolean; background: boolean; visual: boolean }, images: boolean): void {
    setVisualEnabled(grant.visual)
    if (backgroundEnabled !== grant.background) {
      backgroundEnabled = grant.background
      if (!backgroundEnabled) {
        for (const stamp of recent.keys()) pool.delete(stamp)
        recent.clear()
        observations.clearBackground()
        if (active && isBackground(active.candidate)) active.controller.abort('background-permission')
      }
      attention?.controller.abort('background-permission')
      competed.clear()
    }
    setAttentionPermission(grant.attention, images)
  }

  function setAttentionPermission(enabled: boolean, images: boolean): void {
    const allowImages = enabled && images && visualEnabled
    if (enabled === attentionEnabled && allowImages === attentionImages) return
    attentionEnabled = enabled
    attentionImages = allowImages
    attention?.controller.abort('attention-permission')
    competed.clear()
  }

  function clearVisual(reason: string): void {
    visual.clear()
    visualEpoch++
    nextVisualAt = -Infinity
    if (active?.candidate.source === 'foreground' && !active.candidate.background && active.candidate.visual) active.controller.abort(reason)
  }

  function setVisualEnabled(enabled: boolean): void {
    if (visualEnabled === enabled) return
    visualEnabled = enabled
    clearVisual('visual-disabled')
    for (const item of recent.values()) item.visual.clear()
    if (!enabled && active?.candidate.source === 'foreground' && active.candidate.visual) active.controller.abort('visual-disabled')
  }

  function tickVisual(checked?: DesktopActivitySnapshot): Promise<void> | undefined {
    if (!visualEnabled || !state.enabled || !options.readVisual) return
    visual.expire()
    const target = checked ?? latest
    if (!target || now() - target.capturedAt > VISUAL_FRESH_MS) return
    if (visualRead || (!checked && now() < nextVisualAt)) return visualRead
    const epoch = visualEpoch, start = now()
    nextVisualAt = start + VISUAL_INTERVAL_MS
    const acquisition = options.readVisual
    visualRead = Promise.resolve().then(() => acquisition()).then(frame => {
      if (epoch !== visualEpoch) return
      const current = checked ?? latest
      const reason = frame && current ? visual.ingest(frame, current) : 'visual-unavailable'
      if (reason === 'visual-unavailable' || reason === 'visual-stale') visual.clear()
      diagnose('visual-sample', { reason, durationMs: now() - start, width: frame?.width, height: frame?.height,
        captureMs: frame?.captureMs, gridMs: frame?.gridMs, encodeMs: frame?.encodeMs, imageBytes: frame && Math.floor(frame.jpeg.length * 3 / 4) })
      if (current && active?.candidate.source === 'foreground' && !active.candidate.background && active.candidate.visual
        && visual.current(current)?.version !== active.candidate.visual.version) active.controller.abort('visual-stale')
      if (reason === 'visual-change' && !checked && current) consider(current, undefined, true)
    }).catch(() => {
      if (epoch === visualEpoch) {
        clearVisual('visual-unavailable')
        nextVisualAt = start + VISUAL_INTERVAL_MS
        diagnose('visual-sample', { reason: 'visual-unavailable', durationMs: now() - start })
      }
    }).finally(() => { visualRead = undefined })
    return visualRead
  }

  function syncHistorySetting(): void {
    const enabled = options.getReplyHistoryEnabled?.() === true
    if (enabled === historyEnabled) return
    historyEnabled = enabled
    observations.clearReplyHistory()
    invalidate('history-setting')
    diagnose('history-setting', { enabled })
  }

  function noteHumanInteraction(): void {
    lastHumanAt = now()
    invalidate('human-interaction')
  }

  function setPreference(preference: InteractionPreference, stimulusId: string): void {
    state.preference = preference
    invalidate(preference)
    record('updated', 'explicit-command', undefined, stimulusId)
    diagnose('preference', { preference, stimulusId })
  }

  function setEnabled(enabled: boolean): void {
    if (state.enabled === enabled) return
    state.enabled = enabled
    captureEpoch++
    latest = undefined
    latestSample = undefined
    lastObserved = undefined
    backoffUntil = -Infinity
    clearVisual('desktop-authorization')
    pool.clear()
    recent.clear()
    competed.clear()
    previousSample = undefined
    invalidate(enabled ? 'enabled' : 'disabled')
    if (!enabled) {
      state.health = 'disabled'
      state.healthReason = ''
      setEvidencePermissions({ attention: false, background: false, visual: false }, false)
      observations.clear()
      state.decisions.splice(0)
      publish(undefined)
      state.error = ''
    }
  }

  function setObserverStatus(status: DesktopObserverStatus): void {
    if (status.revision !== undefined) {
      if (status.revision < lastHealthRevision) return
      lastHealthRevision = status.revision
    }
    const health = status.health ?? (status.enabled ? (status.available ? 'ready' : 'starting') : 'disabled')
    const changed = health !== state.health
    state.health = health
    state.healthReason = status.reason ?? ''
    if (!changed || !state.enabled || (health !== 'unavailable' && health !== 'stopping' && health !== 'disabled')) return
    captureEpoch++
    latest = undefined
    latestSample = undefined
    pool.clear()
    recent.clear()
    competed.clear()
    observations.interrupt()
    clearVisual('desktop-unavailable')
    invalidate('desktop-unavailable')
    publish(undefined)
  }

  function logSample(context: DesktopActivitySnapshot, sampleId: string, candidate: DesktopCandidate | undefined, observation: DesktopObservation | undefined, reason: string): void {
    const fields = { focus: diagnosticFingerprint(JSON.stringify([context.targetHwnd, context.focus.app, context.focus.title])),
      screen_text: diagnosticFingerprint(context.focus.text), media: diagnosticFingerprint(JSON.stringify(context.media)),
      mic: diagnosticFingerprint(JSON.stringify(context.mic)), idle: String(context.idleSeconds) }
    const changedFields = previousSample ? Object.keys(fields).filter(key => fields[key as keyof typeof fields] !== previousSample![key]) : Object.keys(fields)
    const compact = previousSample && changedFields.every(field => field === 'idle')
    diagnose('sample', { sampleId, snapshot: { capturedAt: context.capturedAt, targetHwnd: context.targetHwnd, sequence: context.sequence },
      changedFields, initial: !previousSample, reason, candidateId: candidate?.id, objectId: candidate?.objectId,
      candidateSource: candidate?.source, change: candidate?.change,
      ...(candidate?.source === 'foreground' && candidate.visual && { visualVersion: candidate.visual.version }),
      ...(compact ? { idleSeconds: context.idleSeconds } : { app: context.focus.app, titleFingerprint: diagnosticFingerprint(context.focus.title),
        uiaLength: context.focus.text.length, uiaFingerprint: context.textFingerprint, mediaCount: context.media.length,
        mediaFingerprints: context.media.map(item => diagnosticFingerprint(JSON.stringify(item))), micActive: context.mic.length > 0, idleSeconds: context.idleSeconds }),
      observation: observation ? { status: observation.status, assessment: observation.lastPolicyOutcome,
        deliveredAt: observation.deliveredAt, recentReplyPresent: Boolean(observation.recentReply) } : undefined,
      registry: observations.metrics() })
    previousSample = fields
  }

  function freshContext(sample: DesktopObserverStatus): DesktopActivitySnapshot | undefined {
    const context = sample.enabled && sample.available ? sample.context : undefined
    return context && Number.isSafeInteger(context.capturedAt) && context.capturedAt <= now()
      && now() - context.capturedAt <= CAPTURE_MAX_GAP_MS && context.sequence !== null
      && Number.isSafeInteger(context.sequence) && context.sequence > 0 ? context : undefined
  }

  function read() {
    return physicalRead ??= { epoch: captureEpoch,
      result: Promise.resolve(options.readDesktop()).finally(() => { physicalRead = undefined }) }
  }

  async function requestFreshContext(notBefore: number, signal: AbortSignal): Promise<DesktopActivitySnapshot | undefined> {
    const epoch = captureEpoch
    const previousSequence = lastObserved?.sequence ?? 0
    const qualifies = (context: DesktopActivitySnapshot) => context.capturedAt >= notBefore
      && context.sequence !== null && context.sequence > previousSequence
      && context.capturedAt <= now() && now() - context.capturedAt <= ATTENTION_FRESH_MS
    const capture = async () => {
      signal.throwIfAborted()
      const pending = read()
      const sample = await waitForDesktop(pending.result, signal)
      signal.throwIfAborted()
      if (epoch !== captureEpoch || pending.epoch !== epoch) return
      setObserverStatus(sample)
      if (epoch !== captureEpoch) return
      const context = freshContext(sample)
      return context && qualifies(context) ? context : undefined
    }
    if (!state.enabled) return
    const joined = Boolean(physicalRead)
    let context = await capture()
    if (joined && epoch === captureEpoch && !context)
      context = await capture()
    if (!context || epoch !== captureEpoch) return
    if (outOfOrder(context)) return latestSample && qualifies(latestSample) ? latestSample : undefined
    acceptContext(context)
    return context
  }

  function publish(context: DesktopActivitySnapshot | undefined): void {
    try { options.onSnapshot?.(context) }
    catch { /* Optional activity understanding cannot block policy. */ }
  }

  function canDecide(): boolean {
    return state.enabled && (state.preference !== 'quiet' || options.canUnderstandQuietly?.() === true) && options.isReady() && !options.isBusy()
      && now() - lastHumanAt >= HUMAN_GRACE_MS
  }

  function expressionAllowed(): boolean {
    if (state.preference === 'quiet') return false
    const at = now()
    const configured = options.getCooldownMs()
    const cooldown = Math.max(10_000, Number.isFinite(configured) ? configured : 30_000)
    return state.cooldownStartedAt === null || at - state.cooldownStartedAt >= cooldown
  }

  function dispatchBlock(): string | undefined {
    if (active) return 'policy-in-flight'
    if (!canDecide()) return 'busy-or-unavailable'
    const at = now()
    while (attempts.length && at - attempts[0]! >= budget.windowMs) attempts.shift()
    if (attempts.length >= budget.maxAttempts) return 'decision-budget'
    if (at - (attempts.at(-1) ?? -Infinity) < budget.minDispatchMs) return 'decision-spacing'
  }

  function isBackground(candidate: DesktopCandidate): boolean { return candidate.source === 'foreground' && candidate.background === true }
  function observedSource(candidate: DesktopCandidate): 'foreground' | 'background' | 'media' {
    return isBackground(candidate) ? 'background' : candidate.source
  }

  function targetMatches(candidate: DesktopCandidate, checked: DesktopActivitySnapshot): boolean {
    return isBackground(candidate) === Boolean(checked.background) && candidateMatches(candidate, checked)
  }

  async function readFor(candidate: DesktopCandidate, notBefore: number, signal: AbortSignal): Promise<DesktopActivitySnapshot | undefined> {
    if (isBackground(candidate)) {
      if (backgroundRead) await backgroundRead
      return !signal.aborted && candidate.snapshot.sourceStamp && backgroundEnabled ? options.readTarget?.(candidate.snapshot.sourceStamp) : undefined
    }
    const shared = physicalRead
    const captured = freshContext(await read().result)
    if (!shared || !captured || captured.capturedAt >= notBefore || signal.aborted) return captured
    // A poll already in flight may have sampled before the model completed.
    return freshContext(await read().result)
  }

  async function verifyVisual(candidate: DesktopCandidate, checked: DesktopActivitySnapshot, finishedAt: number, afterChat = false): Promise<boolean> {
    if (candidate.source !== 'foreground' || !candidate.visual) return true
    let verified
    if (isBackground(candidate)) {
      const engine = recent.get(candidate.snapshot.sourceStamp!)?.visual
      const frame = await options.readVisual?.(candidate.snapshot.sourceStamp)
      if (!engine || !frame) return false
      engine.ingest(frame, checked)
      verified = engine.current(checked)
    } else {
      if (visualRead) await visualRead
      const pending = visual.current(checked)
      if (afterChat || !pending || pending.snapshot.sequence! <= candidate.visual.snapshot.sequence! || pending.snapshot.capturedAt < finishedAt)
        await tickVisual(checked)
      verified = visual.current(checked)
    }
    return !!verified && verified.version === candidate.visual.version && verified.snapshot.sequence! > candidate.visual.snapshot.sequence!
      && verified.snapshot.capturedAt >= finishedAt
  }

  async function evaluate(stimulus: AutonomousStimulus, environment: InteractionOpportunityContext['environment'],
    recentReply: InteractionOpportunityContext['recentReply'], situation: SituationContext | undefined,
    imageContext: InteractionOpportunityContext['visual'], assessment: string, readyAt: number, sampleId?: string,
    advice?: InteractionOpportunityContext['attention'], requestId = stimulus.id): Promise<void> {
    const { candidate } = stimulus
    const observationEpoch = captureEpoch
    const controller = new AbortController()
    const signal = controller.signal
    const trace = { sampleId, stimulusId: stimulus.id, candidateId: candidate.id, objectId: candidate.objectId,
      candidateSource: observedSource(candidate), change: candidate.change, snapshot: candidate.snapshot }
    active = { candidate, controller }
    state.deciding = true
    observations.reserve(candidate.id, assessment)
    const startedAt = now()
    const timeout = setTimeout(() => controller.abort('deadline'), POLICY_DEADLINE_MS)
    let reason = 'provider-failed', delivered: string | undefined, chatReturned = false
    try {
      record('allowed', 'policy-dispatched', candidate, stimulus.id, sampleId)
      diagnose('policy-request', { ...trace, queueDelayMs: startedAt - readyAt, historyIncluded: !!recentReply,
        ...(imageContext && { imageCount: imageContext.frames.length }) })
      const activity = options.prepareActivity?.(stimulus, imageContext)
      const maySpeak = expressionAllowed()
      if (!maySpeak && !activity) { reason = 'no-cognitive-gain'; return }
      attempts.push(startedAt)
      const turn = await options.decide(stimulus, { environment, recentReply, situation, activity, visual: imageContext, attention: advice, signal,
        expressionAllowed: maySpeak,
        onFetch: () => { diagnose('policy-fetch', trace); diagnose('chat-fetch', { requestId }) },
        onPolicyDiagnostic: (event, reason) => diagnose(event, { requestId, reason }) })
      chatReturned = true
      const finishedAt = now()
      if (finishedAt - startedAt >= POLICY_DEADLINE_MS) controller.abort('deadline')
      diagnose('policy-result', { ...trace, turnId: turn.id, durationMs: finishedAt - startedAt,
        outcome: signal.aborted ? 'cancelled' : turn.policyOutcome ?? (turn.output ? 'deliver' : 'provider-failed'),
        inputTokens: turn.usage?.inputTokens, outputTokens: turn.usage?.outputTokens, injected: turn.activityDerived === true })
      diagnose('chat-result', { requestId, status: signal.aborted ? 'cancelled' : turn.policyOutcome ?? (turn.output ? 'deliver' : 'provider-failed') })
      const text = turn.output?.text.trim() ? turn.output.text : undefined
      if (signal.aborted) { reason = String(signal.reason); return }
      if (turn.status !== 'completed' || (!text && (turn.activityUpdate === undefined || !activity?.isCurrent()))) {
        reason = turn.policyOutcome ?? 'provider-failed'; return
      }
      if (!canDecide()) { reason = 'busy-or-unavailable'; return }
      const checked = await readFor(candidate, finishedAt, signal)
      if (now() - startedAt >= POLICY_DEADLINE_MS) controller.abort('deadline')
      if (signal.aborted || !canDecide()) { reason = signal.aborted ? String(signal.reason) : 'busy-or-unavailable'; return }
      if (now() - candidate.snapshot.capturedAt > CAPTURE_MAX_GAP_MS || !checked
        || checked.capturedAt < finishedAt || (!isBackground(candidate) && latest && (checked.sequence! < latest.sequence! || checked.capturedAt < latest.capturedAt))
        || !targetMatches(candidate, checked)) { reason = 'target-stale'; return }
      if (environment.microphoneActive !== (checked.mic.length > 0)
        || (environment.desktopIdle && checked.idleSeconds < IDLE_OPPORTUNITY_SECONDS)) { reason = 'environment-changed'; return }
      let speechCurrent = !!text && maySpeak && expressionAllowed()
      let visualCurrent = true
      if ((speechCurrent || turn.activityUpdate !== undefined) && candidate.source === 'foreground' && candidate.visual) {
        const verified = await verifyVisual(candidate, checked, finishedAt, true)
        if (now() - startedAt >= POLICY_DEADLINE_MS) controller.abort('deadline')
        if (signal.aborted || !canDecide()) { reason = signal.aborted ? String(signal.reason) : 'busy-or-unavailable'; return }
        const targetMoved = latest && (isBackground(candidate) ? latest.sourceStamp === candidate.snapshot.sourceStamp : !targetMatches(candidate, latest))
        visualCurrent = !!verified && !targetMoved
        if (!visualCurrent) { reason = 'visual-stale'; speechCurrent = false }
      }
      if ((turn.activityContextUsed && !situation?.isCurrent()) || (turn.activityReportUsed && !activity?.isCurrent())) {
        reason = 'context-stale'; speechCurrent = false
      }
      if (activity && turn.activityUpdate !== undefined) {
        try { activity.commit(turn.activityUpdate, checked, turn.activityContextUsed ? situation?.content : undefined,
          turn.activityEvidenceIds?.filter(id => visualCurrent || !id.startsWith('image-')), requestId) }
        catch { diagnose('activity-update', { requestId, status: 'rejected', reason: 'activity-commit-error' }) }
      }
      if (!text || !speechCurrent) { if (!maySpeak || !expressionAllowed()) reason = 'expression-suppressed'; else if (!text) reason = turn.policyOutcome ?? 'invalid-output'; return }
      try { options.deliver(turn, requestId) }
      catch { reason = 'stage-delivery-failed'; return }
      delivered = text
      state.cooldownStartedAt = now()
      const historyWritten = observations.complete(candidate.id, delivered, historyEnabled)
      record('allowed', 'output-delivered', candidate, stimulus.id, sampleId)
      diagnose('delivery', { ...trace, turnId: turn.id, delivered: true, replyHistoryWritten: historyWritten,
        intendedTarget: observedSource(candidate), replyTarget: 'unknown', replyLength: text.length, replyFingerprint: diagnosticFingerprint(text),
        checkedSnapshot: { capturedAt: checked.capturedAt, targetHwnd: checked.targetHwnd, sequence: checked.sequence,
          sourceStamp: checked.sourceStamp, geometry: checked.geometry } })
    } catch {
      reason = signal.aborted ? String(signal.reason) : 'policy-or-validation-error'
      if (!chatReturned) diagnose('chat-result', { requestId, status: signal.aborted ? 'cancelled' : 'provider-failed' })
    } finally {
      clearTimeout(timeout)
      if (!delivered) diagnose('delivery-rejected', { requestId, reason })
      if (!delivered && observationEpoch === captureEpoch) {
        observations.complete(candidate.id, undefined, false, reason)
        record('blocked', reason, candidate, stimulus.id, sampleId)
      }
      active = undefined
      state.deciding = false
    }
  }

  async function tick(): Promise<void> {
    syncHistorySetting()
    if (!state.enabled || state.sampling || now() < backoffUntil) return
    for (const [stamp, item] of recent) {
      if (now() - item.at > BACKGROUND_TTL_MS) { recent.delete(stamp); pool.delete(stamp) }
      else item.visual.expire()
    }
    const ticket = captureEpoch
    const requestedAt = now()
    let sampleId: string | undefined = options.diagnostic ? crypto.randomUUID() : undefined
    state.sampling = true
    let context: DesktopActivitySnapshot | undefined
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      if (captureEpoch !== ticket) return
      state.error = 'Desktop capture timed out.'
      setObserverStatus({ enabled: true, available: false, health: 'unavailable', reason: 'capture-deadline' })
      record('blocked', 'capture-deadline', undefined, undefined, sampleId)
    }, state.health === 'starting' && lastHealthRevision >= 0 ? STARTUP_CAPTURE_DEADLINE_MS : CAPTURE_DEADLINE_MS)
    try {
      const capture = read()
      const sample = await capture.result
      if (captureEpoch !== ticket || capture.epoch !== ticket || timedOut) return
      sampleId = sample.requestId ?? sampleId
      state.error = sample.error ?? ''
      setObserverStatus(sample)
      context = freshContext(sample)
    } catch {
      if (captureEpoch !== ticket || timedOut) return
      state.error = 'Desktop capture unavailable.'
      setObserverStatus({ enabled: true, available: false, health: 'unavailable', reason: 'bridge-error' })
    } finally {
      clearTimeout(timeout)
      state.sampling = false
    }
    if (!context) backoffUntil = now() + DESKTOP_FALLBACK_POLL_MS
    else if (now() - requestedAt >= DESKTOP_POLL_MS) backoffUntil = requestedAt + DESKTOP_FALLBACK_POLL_MS
    if (context && outOfOrder(context)) {
      record('blocked', 'observation-out-of-order', undefined, undefined, sampleId)
      return
    }
    if (!context) {
      latestSample = undefined
      publish(undefined)
      observations.interrupt()
      observations.expire()
      clearVisual('desktop-unavailable')
      active?.controller.abort('target-stale')
      record('blocked', 'desktop-unavailable', undefined, undefined, sampleId)
      return
    }
    if (!acceptContext(context, sampleId)) return
    if (options.readTarget) {
      const frames = tickVisual()
      if (frames) void frames.then(() => { if (latest === context) pollBackground(context) })
      else pollBackground(context)
    }
  }

  function outOfOrder(context: DesktopActivitySnapshot): boolean {
    return context !== latestSample && !!lastObserved
      && (context.capturedAt < lastObserved.capturedAt || context.sequence! <= lastObserved.sequence)
  }

  function acceptContext(context: DesktopActivitySnapshot, sampleId?: string): boolean {
    if (context === latestSample) return context === latest
    latestSample = context
    lastObserved = { sequence: context.sequence!, capturedAt: context.capturedAt }
    if (latest && context.capturedAt - latest.capturedAt > CAPTURE_MAX_GAP_MS) {
      observations.interrupt()
      clearVisual('observation-gap')
    }
    if (latest?.sourceStamp && !context.sourceStamp && context.targetHwnd === latest.targetHwnd
      && context.focus.app === latest.focus.app && context.focus.title === latest.focus.title && context.textFingerprint === latest.textFingerprint) {
      record('blocked', 'identity-unconfirmed', undefined, undefined, sampleId)
      return false
    }
    if (visualEnabled && !visual.scopeMatches(context)) visual.clear()
    latest = context
    publish(context)
    if (active && !isBackground(active.candidate) && !candidateMatches(active.candidate, context)) active.controller.abort('target-stale')
    if (context.sourceStamp) {
      const cached = recent.get(context.sourceStamp)
      recent.delete(context.sourceStamp)
      recent.set(context.sourceStamp, { at: now(), visual: cached?.visual ?? createVisualChanges(now), polled: cached?.polled ?? -Infinity })
      while (recent.size > 3) {
        const stamp = recent.keys().next().value!
        recent.delete(stamp); pool.delete(stamp)
      }
    }
    consider(context, sampleId)
    return true
  }

  function visualFor(context: DesktopActivitySnapshot) {
    return context.background ? recent.get(context.sourceStamp!)?.visual : visual
  }

  function consider(context: DesktopActivitySnapshot, sampleId?: string, visualOnly = false): void {
    const engine = visualFor(context)
    const current = visualEnabled ? engine?.current(context) : undefined
    if (visualOnly && !current) return
    const result = observations.observe(context, undefined, current, visualOnly)
    if (sampleId) logSample(context, sampleId, result.candidate, result.observation, result.reason)
    if (options.diagnostic) {
      diagnose('registry-update', { requestId: sampleId, status: result.reason })
      if (sampleId) diagnose('media-count', { requestId: sampleId, count: context.media.length, reason: !context.media.length ? 'media-absent'
        : !playingMedia(context.media) ? 'media-invalid-or-ambiguous'
          : result.choices.some(entry => entry.candidate.source === 'media') ? 'media-stable' : 'media-stabilizing' })
    }
    const entries = result.choices.map(({ candidate, observation }) => ({ candidate, record: observation, context }))
    const windows = entries.filter(entry => entry.candidate.source === 'foreground' && context.sourceStamp
      && (entry.candidate.visual || !visualEnabled || entry.candidate.change !== 'content-changed'
        || options.supportsVisual?.() !== true || !engine?.stabilizing(context)))
    if (context.background) pool.set(context.sourceStamp!, windows)
    else {
      pool.set('front', windows)
      if (!visualOnly) pool.set('media', entries.filter(entry => entry.candidate.source === 'media'))
    }
    compete()
  }

  function pollBackground(context: DesktopActivitySnapshot): void {
    if (!backgroundEnabled || !context.sourceStamp || !options.readTarget || backgroundRead || visualRead) return
    const at = now()
    const chosen = [...recent].filter(([stamp, item]) => stamp !== context.sourceStamp && at - item.at <= BACKGROUND_TTL_MS && at - item.polled >= VISUAL_INTERVAL_MS)
      .sort((a, b) => a[1].polled - b[1].polled)[0]
    if (!chosen) return
    const [stamp, item] = chosen
    item.polled = at
    const acquire = options.readTarget
    backgroundRead = Promise.resolve().then(() => acquire(stamp)).then(async checked => {
      if (!backgroundEnabled || recent.get(stamp) !== item || !checked || !checked.background
        || checked.sourceStamp !== stamp || now() - checked.capturedAt > ATTENTION_FRESH_MS) { pool.delete(stamp); return }
      if (visualEnabled && options.readVisual) {
        const pictureEpoch = visualEpoch
        const frame = await options.readVisual(stamp)
        if (recent.get(stamp) !== item || !backgroundEnabled) return
        if (pictureEpoch === visualEpoch) {
          if (frame) item.visual.ingest(frame, checked)
          else item.visual.clear()
        }
      }
      if (active && isBackground(active.candidate) && active.candidate.snapshot.sourceStamp === stamp && !candidateMatches(active.candidate, checked))
        active.controller.abort('target-stale')
      publish(checked)
      consider(checked)
    }).catch(() => { pool.delete(stamp) }).finally(() => { backgroundRead = undefined })
  }

  function competition() {
    if (!latest || !attentionEnabled || (state.preference === 'quiet' && options.canUnderstandQuietly?.() !== true)) return
    const at = now()
    const environment = { microphoneActive: latest.mic.length > 0, desktopIdle: latest.idleSeconds >= IDLE_OPPORTUNITY_SECONDS, preference: state.preference }
    const seen = new Set<string>()
    const eligible = [...pool.values()].flat().filter(({ candidate, record, context }) => {
      if (at - context.capturedAt > ATTENTION_FRESH_MS || record.candidateId !== candidate.id || record.readyAt === undefined
        || at - record.readyAt > CAPTURE_MAX_GAP_MS || !(record.status === 'new' || record.status === 'assessed')) return false
      if (isBackground(candidate) && (!backgroundEnabled || context.sourceStamp === latest?.sourceStamp
        || at - (recent.get(context.sourceStamp!)?.at ?? -Infinity) > BACKGROUND_TTL_MS)) return false
      if (!isBackground(candidate) && latest && !candidateMatches(candidate, latest)) return false
      if (candidate.source === 'foreground' && candidate.visual && visualFor(context)?.current(context)?.version !== candidate.visual.version) return false
      return true
    }).sort((a, b) => Number(b.candidate.change !== 'appeared') - Number(a.candidate.change !== 'appeared')
      || b.record.readyAt! - a.record.readyAt! || a.candidate.id.localeCompare(b.candidate.id))
    const entries = eligible.flatMap(entry => {
      const { candidate, record } = entry
      if (seen.has(candidate.objectId)) return []
      const stimulus = createAutonomousStimulus({ candidate, at })
      if (!expressionAllowed() && candidate.change === 'idle') return []
      if (!expressionAllowed() && !options.prepareActivity?.(stimulus,
        candidate.source === 'foreground' && candidate.visual ? visualFor(entry.context)?.freeze(candidate.visual, entry.context)?.select() : undefined)) return []
      let situation: SituationContext | undefined
      {
        try {
          const selected = options.selectSituation(stimulus)
          if (selected?.content && selected.content.length <= 3000 && selected.isCurrent()) situation = selected
        } catch { /* Optional ready context may expire. */ }
      }
      const recentReply = historyEnabled ? observations.recentReply(record, at) : undefined
      const policyKey = JSON.stringify([environment, recentReply?.deliveredAt])
      if (record.policyKeys?.includes(policyKey) || (record.policyKeys?.length ?? 0) >= MAX_DECISIONS_PER_OPPORTUNITY) return []
      seen.add(candidate.objectId)
      return [{ ...entry, stimulus, situation, recentReply, policyKey }]
    }).slice(0, 4)
    if (!entries.length) return
    // Newly committed activity is input to the next observation, never a reason to reopen this competition.
    const key = JSON.stringify(entries.map(({ candidate, context }) => [candidate.id, candidate.source === 'foreground' && candidate.snapshot.sourceStamp,
      candidate.source === 'foreground' && candidate.visual?.version, context.background, environment]))
    return { key, entries, environment }
  }

  function compete(): void {
    const skip = (reason: string) => {
      if (reason !== lastCompetitionSkip) diagnose('competition-skipped', { reason })
      lastCompetitionSkip = reason
    }
    if (!attentionEnabled) return skip('attention-disabled')
    if (options.canSendChat?.() === false) return skip('chat-permission')
    if (state.preference === 'quiet' && options.canUnderstandQuietly?.() !== true) return skip('quiet')
    const frozen = competition()
    if (attention) {
      if (frozen?.key !== attention.key) attention.controller.abort('pool-changed')
      return
    }
    const blocked = dispatchBlock()
    if (!frozen || competed.has(frozen.key)) return skip(frozen ? 'deduplicated' : 'no-eligible-candidate')
    if (blocked) { record('blocked', blocked, frozen.entries[0]?.candidate); return skip(blocked) }
    const at = now()
    while (attentionAttempts.length && at - attentionAttempts[0]! >= budget.windowMs) attentionAttempts.shift()
    if (attentionAttempts.length >= Math.max(4, budget.maxAttempts * 3)) return skip('attention-budget')
    lastCompetitionSkip = ''
    const controller = new AbortController()
    const job = attention = { controller, key: frozen.key }
    const receiver = chatEpoch
    state.deciding = true
    const signal = controller.signal
    const candidates = frozen.entries.map((entry, index) => {
      const engine = visualFor(entry.context)
      const visualEvidence = entry.candidate.source === 'foreground' && entry.candidate.visual ? engine?.current(entry.context) : undefined
      const candidate = entry.candidate.source === 'foreground' && visualEvidence ? { ...entry.candidate, visual: visualEvidence } : entry.candidate
      const photo = visualEvidence && engine?.freeze(visualEvidence, entry.context)
      return { ...entry, candidate, id: `c${index + 1}`, photo,
        frames: attentionImages ? (photo?.evidence ?? []).filter(frame => Math.min(frame.width, frame.height) >= 280) : [] }
    })
    // Give each visual candidate a current image first. A spare slot completes a source-bound pair.
    let remaining = 2
    const withCurrent = candidates.map(entry => entry.frames.length && remaining > 0 ? (remaining--, entry.frames.slice(0, 1)) : [])
    if (remaining) {
      const index = candidates.findIndex((entry, i) => withCurrent[i]?.length && entry.frames.length > 1)
      if (index >= 0) withCurrent[index] = candidates[index]!.frames.slice(0, 2)
    }
    const input = { environment: frozen.environment, candidates: candidates.map((entry, index) => ({
      ...attentionCandidate(entry.id, entry.candidate, entry.context, withCurrent[index]!, entry.situation?.content),
      ...(entry.photo?.evidence.length === 1 && options.supportsVisual?.() && { project: true }),
    })) }
    const send = options.selectAttention
    const requestId = crypto.randomUUID()
    const rejectChoice = (reason: string) => diagnose('attention-rejected', { requestId, reason })
    const startedAt = now()
    attentionAttempts.push(startedAt)
    diagnose('candidate-created', { requestId, count: candidates.length })
    diagnose('attention-request', { count: candidates.length, imageCount: 2 - remaining + Number(withCurrent.some(frames => frames.length === 2)),
      queueDelayMs: startedAt - Math.max(...candidates.map(entry => entry.record.readyAt!)) })
    void (async () => {
      try {
        const result = await send(input, signal, requestId)
        const returnedAt = now()
        if (!signal.aborted) competed.set(frozen.key, returnedAt)
        while (competed.size > 32) competed.delete(competed.keys().next().value!)
        diagnose('attention-result', { requestId, status: signal.aborted ? 'cancelled' : result.choice === 'NONE' ? 'none' : result.status,
          outcome: signal.aborted ? 'cancelled' : result.status, durationMs: result.durationMs ?? returnedAt - startedAt,
          candidateId: result.choice, inputTokens: result.inputTokens, outputTokens: result.outputTokens, worthwhile: result.worthwhile })
        if (signal.aborted) return rejectChoice(typeof signal.reason === 'string' ? signal.reason : 'cancelled')
        if (result.status !== 'ok' || result.choice === 'NONE') return rejectChoice(result.choice === 'NONE' ? 'none' : result.status)
        if (receiver !== chatEpoch || options.canSendChat?.() === false) return rejectChoice('chat-permission')
        if (dispatchBlock() || competition()?.key !== frozen.key) return rejectChoice('competition-changed')
        const entry = candidates.find(candidate => candidate.id === result.choice)
        if (!entry) return rejectChoice('invalid-choice')
        const { candidate } = entry
        const stimulus = { ...entry.stimulus, candidate }
        let images: InteractionOpportunityContext['visual']
        if (candidate.source === 'foreground' && candidate.visual) {
          images = options.supportsVisual?.() ? entry.photo?.select() : undefined
          if (!images && !candidate.textChanged) { record('blocked', 'missing-visual-evidence', candidate); return rejectChoice('missing-visual-evidence') }
        }
        const current = latest
        const checked = !isBackground(candidate) && current && current.capturedAt >= startedAt && candidateMatches(candidate, current)
          ? current : await readFor(candidate, startedAt, signal)
        if (signal.aborted) return rejectChoice(typeof signal.reason === 'string' ? signal.reason : 'cancelled')
        const readbackReason = !checked ? 'readback-unavailable'
          : !targetMatches(candidate, checked) ? 'readback-target-mismatch'
          : checked.capturedAt < startedAt ? 'readback-before-request'
          : now() - checked.capturedAt > ATTENTION_FRESH_MS ? 'readback-expired'
          : frozen.environment.microphoneActive !== Boolean(checked.mic.length)
            || (checked.idleSeconds >= IDLE_OPPORTUNITY_SECONDS) !== frozen.environment.desktopIdle ? 'environment-changed' : undefined
        if (readbackReason || !checked) {
          record('blocked', 'attention-readback-stale', candidate); return rejectChoice(readbackReason ?? 'readback-unavailable')
        }
        if (images && !await verifyVisual(candidate, checked, startedAt)) { record('blocked', 'attention-visual-stale', candidate); return rejectChoice('attention-visual-stale') }
        if (signal.aborted) return rejectChoice('cancelled')
        if (receiver !== chatEpoch || options.canSendChat?.() === false) return rejectChoice('chat-permission')
        if (dispatchBlock() || competition()?.key !== frozen.key) return rejectChoice('competition-changed')
        if (images && !images.isCurrent()) return rejectChoice('attention-visual-stale')
        if (images) images = projectAttention(images, result.projection)
        const projection = images?.fullFrame && result.projection
        diagnose('attention-dispatch', { requestId, candidateId: candidate.id, durationMs: now() - returnedAt,
          ...(projection && { projectionMs: projection.processingMs, projectionSequence: projection.sequence,
            projectionWidth: projection.width, projectionHeight: projection.height,
            projectionX: projection.rect.x, projectionY: projection.rect.y,
            projectionCropWidth: projection.rect.width, projectionCropHeight: projection.rect.height }) })
        void evaluate(stimulus, frozen.environment, entry.recentReply, entry.situation, images, entry.policyKey, entry.record.readyAt ?? now(), undefined,
          { inclination: result.inclination, selection: 'selected' }, requestId)
      } catch {
        if (!signal.aborted) { competed.set(frozen.key, now()); diagnose('attention-result', { requestId, status: 'bridge-error', outcome: 'bridge-error' }) }
        rejectChoice(signal.aborted ? 'cancelled' : 'bridge-error')
      } finally {
        if (attention === job) attention = undefined
        if (!active) state.deciding = false
        if (competition()?.key !== frozen.key) compete()
      }
    })()
  }

  return { tick, tickVisual, requestFreshContext,
    getHotSnapshot: (maxAgeMs: number) => state.enabled && latest && now() - latest.capturedAt <= maxAgeMs ? latest : undefined,
    setVisualEnabled, setEvidencePermissions, noteHumanInteraction, setEnabled, setObserverStatus, setPreference, syncHistorySetting, invalidate }
}
