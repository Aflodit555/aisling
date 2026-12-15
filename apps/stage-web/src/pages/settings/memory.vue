<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../../i18n'
import ConsentDialog, { type ConsentTopic } from '../../components/settings/ConsentDialog.vue'
import EmbeddingForm from '../../components/settings/EmbeddingForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import ObsidianMirror from '../../components/settings/ObsidianMirror.vue'
import { useSettingsStore } from '../../stores/settings'

const settings = useSettingsStore()
const bridge = window.aislingDesktop?.noteReview
const mirror = window.aislingDesktop?.obsidianMirror
const observationBridge = window.aislingDesktop?.observationMemory

type Status = Awaited<ReturnType<NonNullable<typeof bridge>['list']>>
const state = ref<Status>()
const busy = ref(false)
const feedback = ref('')
const visibleReviews = ref(2)

const observationDialog = ref<InstanceType<typeof ConsentDialog>>()
const observationBusy = ref(false)
const observationNote = ref('')
const observationStatus = ref<ObservationMemoryStatus>()
let observationRequest = 0
let request = 0
let checking = false

const memory = computed(() => settings.config.memory)

const observationRecipient = computed(() => {
  if (!settings.chatRecipient) return ''
  try {
    const [, endpoint, model] = JSON.parse(settings.chatRecipient) as [string, string, string]
    return `${new URL(endpoint).host} · ${model}`
  } catch { return '' }
})

const observationTopics = computed<ConsentTopic[]>(() => [
  {
    icon: '◈',
    title: 'What is remembered',
    description: t('Selected visible text from the active window and playing media metadata when observed or checked with Aisling.'),
  },
  {
    icon: '↗',
    title: 'Data recipient',
    description: observationRecipient.value
      ? `${t('Chat model')}: ${observationRecipient.value}`
      : t('Observations are sampled and selected on this device. Selected window text, images, playback details or short context may be sent as needed to TypeSafe / Jev or your configured Chat Provider.'),
  },
  {
    icon: '⌁',
    title: 'Retention and purpose',
    description: t('Stored locally for up to 30 days to help Aisling recall shared context across conversations.'),
  },
  {
    icon: '⛨',
    title: 'You stay in control',
    description: t('Turn off observation memory at any time to stop new collection and delete stored observations and their vector index.'),
  },
])

async function refresh() {
  if (!bridge || !settings.config.memory.enabled || checking) return
  const ticket = ++request
  checking = true
  try {
    const snapshot = await bridge.list()
    if (ticket === request) state.value = snapshot
  } catch {
    if (ticket === request) state.value = undefined
  } finally { checking = false }
}

async function refreshObservation() {
  if (!observationBridge || observationBusy.value) return
  const ticket = ++observationRequest
  try {
    const status = await observationBridge.status()
    if (ticket === observationRequest) observationStatus.value = status
  } catch {
    if (ticket === observationRequest) observationStatus.value = undefined
  }
}

async function toggleMemory(enabled: boolean) {
  observationNote.value = ''
  await settings.setMemoryEnabled(enabled)
  await refreshObservation()
}

async function saveObservation(enabled: boolean, closeDialog = false) {
  if (observationBusy.value) return
  observationBusy.value = true
  observationNote.value = ''
  ++observationRequest
  try {
    observationStatus.value = await settings.setObservationMemory(enabled)
    if (closeDialog) observationDialog.value?.close()
  } catch {
    observationNote.value = 'Could not save observation memory settings.'
  } finally {
    observationBusy.value = false
    await refreshObservation()
  }
}

async function toggleObservation(enabled: boolean) {
  if (observationBusy.value) return
  observationNote.value = ''
  if (!enabled) {
    await saveObservation(false)
    return
  }
  // Ensure legacy configs with Memory=ON but Formation=OFF sync before checking observation prerequisites.
  if (memory.value.enabled && memory.value.formationEnabled !== true) {
    await settings.setMemoryEnabled(true)
    await refreshObservation()
  }
  const status = observationStatus.value
  if (!status || !status.canAuthorize) {
    observationNote.value = status?.state === 'route-changed'
      ? 'The Chat route changed. Review the new route and authorize again.'
      : 'Enable Memory, Desktop Awareness and configure Chat first.'
    return
  }
  if (status.state === 'enabled') return
  observationDialog.value?.open()
}

async function decide(key: string, approved: boolean) {
  if (!bridge || busy.value) return
  busy.value = true
  feedback.value = ''
  try {
    const result = await bridge.decide(key, approved)
    feedback.value = result === 'applied' ? 'Memory saved.' : result === 'rejected'
      ? (approved ? 'The proposal could no longer be applied.' : 'Proposal rejected.')
      : result === 'outcome-unknown' ? 'Waiting to confirm the saved result.'
        : result === 'cancelled' || result === 'busy' ? '' : 'The proposal could no longer be applied.'
  } catch { feedback.value = 'The proposal could no longer be applied.' }
  finally { busy.value = false; await refresh() }
}

watch(() => settings.config, refreshObservation, { immediate: true, deep: true })
const proposals = computed(() => state.value?.items.slice(0, visibleReviews.value) ?? [])
watch(() => state.value?.pending, pending => { if (!pending) visibleReviews.value = 2 })
watch(() => memory.value.enabled, enabled => {
  if (enabled) void refresh()
  else { request++; state.value = undefined; feedback.value = ''; visibleReviews.value = 2 }
})

let timer: ReturnType<typeof setInterval> | undefined
onMounted(async () => {
  // Backwards compatibility: legacy configs with Memory enabled automatically inherit Formation & Recall.
  if (memory.value.enabled && bridge && (memory.value.formationEnabled !== true || (window.aislingDesktop?.noteRecall && memory.value.noteRecallEnabled !== true))) {
    await settings.setMemoryEnabled(true).catch(() => {})
    await refreshObservation()
  }
  if (!bridge) return
  void refresh()
  timer = setInterval(() => { if (!busy.value) void refresh() }, 3000)
})
onUnmounted(() => { request++; clearInterval(timer) })

const actions: Record<string, string> = {
  ADD: 'Add memory', UPDATE: 'Revise memory', NOOP: 'Add evidence', SUPERSEDE: 'Replace memory', RETRACT: 'Retract memory',
}
const kinds: Record<string, string> = {
  event: 'Event', fact: 'Fact', pattern: 'Pattern', preference: 'Preference',
  'project-state': 'Project state', 'open-question': 'Open question',
}
const bases: Record<string, string> = { direct: 'Direct evidence', inferred: 'Inference', mixed: 'Mixed evidence' }
</script>

<template>
  <div class="settings-module memory-page">
    <h2 class="page-title">{{ t('Memory') }}</h2>
    <p class="page-sub">{{ t('Let Aisling remember your conversations and shared experiences.') }}</p>

    <ModuleToggle label="Memory" :enabled="memory.enabled" @change="toggleMemory" />

    <ModuleToggle
      v-if="observationBridge"
      label="Observation memory"
      :enabled="observationStatus?.state === 'enabled'"
      :disabled="observationBusy || !memory.enabled"
      :status="observationNote"
      @change="toggleObservation"
    />

    <ObsidianMirror v-if="mirror" />

    <details class="advanced-settings memory-advanced">
      <summary>
        <span>{{ t('Advanced') }}</span>
        <span class="chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="advanced-body">
        <EmbeddingForm />
      </div>
    </details>

    <template v-if="memory.enabled && bridge && state?.pending">
      <p v-if="feedback" class="memory-state" role="status">{{ t(feedback) }}</p>
      <section class="review" aria-labelledby="review-title">
        <h3 id="review-title" class="module-section-title">{{ t('Review proposals') }}<span> ({{ state.pending }})</span></h3>
        <article v-for="item in proposals" :key="item.key" :data-review-key="item.key">
          <div class="review-summary">
            <div class="review-description">
              <h4>{{ t(actions[item.action] ?? 'Memory') }}</h4>
              <p class="review-preview">{{ item.content }}</p>
            </div>
            <div class="review-actions">
              <button type="button" class="btn" :disabled="busy" @click="decide(item.key, false)">{{ t('Reject') }}</button>
              <button v-if="item.approvable" type="button" class="btn primary" :disabled="busy" @click="decide(item.key, true)">{{ t('Approve') }}</button>
            </div>
          </div>
          <details class="review-evidence">
            <summary>{{ t('Original evidence') }}</summary>
            <p>{{ item.content }}</p>
            <p class="memory-state">{{ t(kinds[item.kind] ?? 'Memory') }} · {{ t(bases[item.basis] ?? 'Direct evidence') }}</p>
            <p v-if="item.uncertainty"><strong>{{ t('Uncertainty') }}</strong> {{ item.uncertainty }}</p>
            <p v-if="item.target"><strong>{{ t('Existing memory') }}</strong> {{ item.target }}</p>
            <blockquote v-for="(quote, i) in item.quotes" :key="i">{{ quote }}</blockquote>
          </details>
          <p v-if="!item.approvable" class="memory-state">{{ t('This proposal cannot be approved because its identity or evidence could not be verified.') }}</p>
        </article>
        <button v-if="proposals.length < state.items.length" type="button" class="btn review-more"
          @click="visibleReviews += 2">{{ t('Show more proposals') }}</button>
      </section>
    </template>

    <ConsentDialog
      ref="observationDialog"
      id="observation-memory-agreement"
      title="Let Aisling remember shared desktop observations"
      subtitle="Observation memory lets Aisling turn selected screen and media observations into long-term memories so she can recall them in later conversations."
      :topics="observationTopics"
      checkbox-label="I’ve read and agree to the observation memory description."
      :busy="observationBusy"
      :status="observationNote"
      @confirm="saveObservation(true, true)"
    />
  </div>
</template>

<style scoped>
.memory-page { max-width: 33rem; }
.memory-state { color: var(--muted); }
.memory-advanced { margin-top: 1rem; }
.memory-advanced > summary {
  display: flex; align-items: center; justify-content: space-between;
  list-style: none; padding: .6rem 0; color: var(--muted); cursor: pointer;
}
.memory-advanced > summary::-webkit-details-marker { display: none; }
.memory-advanced > summary:hover { color: var(--fg); background: transparent; }
.memory-advanced .chevron { font-size: 1rem; line-height: 1; transition: transform .15s ease; }
.memory-advanced[open] .chevron { transform: rotate(180deg); }
.advanced-body { padding-top: .25rem; }
.advanced-body :deep(.embedding-settings) { margin: .5rem 0 0; }
.review { margin-top: 1.5rem; }
.review article { margin: .75rem 0; padding: .75rem 1rem; border: 1px solid var(--rule); border-radius: 4px; background: var(--surface); overflow-wrap: anywhere; }
.review h4 { margin: 0; font: inherit; color: var(--muted); font-size: .85rem; }
.review p { margin: .45rem 0; }
.review-summary { display: flex; align-items: center; gap: 1rem; }
.review-description { flex: 1; min-width: 0; }
.review-preview { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.review-evidence { color: var(--muted); font-size: .85rem; }
.review-evidence[open] { color: var(--fg); }
.review-evidence p, .review blockquote { white-space: pre-wrap; }
.review summary { cursor: pointer; }
.review blockquote { margin: .5rem 0; padding-inline-start: .75rem; border-inline-start: 2px solid var(--rule); white-space: pre-wrap; }
.review-actions { display: flex; flex-wrap: wrap; justify-content: end; gap: .5rem; }
.review-actions .btn { min-height: 42px; }
@media (max-width: 600px) { .review-summary { flex-wrap: wrap; } .review-actions { margin-left: auto; } }
</style>
