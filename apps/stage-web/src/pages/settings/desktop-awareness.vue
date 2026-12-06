<script setup lang="ts">
import { ref } from 'vue'
import { t } from '../../i18n'
import DesktopAwarenessForm from '../../components/settings/DesktopAwarenessForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import { useSettingsStore } from '../../stores/settings'
import { useStageStore } from '../../stores/stage'

const settings = useSettingsStore()
const stage = useStageStore()
const agreement = ref<HTMLDialogElement>()
const confirmed = ref(false)
const reviewedRecipient = ref<string>()
const topics = [
  { icon: '◈', title: 'What Aisling can see', description: 'Aisling can read text or capture an image of the app window you’re using, including the last verified window when you switch to Aisling. It can also read Windows playback information and use recent observations to follow your activity.' },
  { icon: '↗', title: 'Where that information goes', description: 'Observations are sampled and selected on this device. Selected window text, images, playback details or short context may be sent as needed to TypeSafe / Jev or your configured Chat Provider.' },
  { icon: '⌁', title: 'When Aisling speaks', description: 'Aisling can answer when you ask about your environment and may speak up when something is worth noticing.' },
  { icon: '⛨', title: 'You stay in control', description: 'Turn off desktop awareness at any time to stop new collection and sharing from this feature.' },
]

async function setEnabled(enabled: boolean, accept = false) {
  if (settings.moduleBusy.desktopAwareness || (accept && !confirmed.value)) return
  settings.moduleError.desktopAwareness = ''
  settings.moduleBusy.desktopAwareness = true
  try {
    if (accept) {
      await settings.acceptDesktopAwarenessConsent(reviewedRecipient.value)
      agreement.value?.close()
    }
    await stage.setDesktopAwarenessEnabled(enabled)
    if (stage.autonomous.enabled !== enabled)
      settings.moduleError.desktopAwareness = stage.autonomous.error || 'Could not start module.'
  } catch (error) {
    settings.moduleError.desktopAwareness = error instanceof Error && [
      'Could not save settings.', 'The chat route changed. Review desktop awareness again.',
    ].includes(error.message) ? error.message : 'Could not start module.'
  } finally { settings.moduleBusy.desktopAwareness = false }
}

function toggle(enabled: boolean) {
  if (!enabled || settings.desktopAwarenessConsented) {
    void setEnabled(enabled)
    return
  }
  settings.moduleError.desktopAwareness = stage.desktopAwarenessIssue()
  if (settings.moduleError.desktopAwareness) return
  confirmed.value = false
  reviewedRecipient.value = settings.chatRecipient
  agreement.value?.showModal()
}

function cancel(event: Event) {
  if (settings.moduleBusy.desktopAwareness) event.preventDefault()
}
</script>

<template>
  <div class="settings-module awareness-page">
    <h2 class="page-title">{{ t('Desktop Awareness') }}</h2>
    <ModuleToggle label="Enable desktop awareness" :enabled="settings.config.desktopAwareness.enabled"
      :disabled="!settings.loaded || settings.moduleBusy.desktopAwareness" :status="settings.moduleError.desktopAwareness" @change="toggle" />
    <DesktopAwarenessForm />

    <dialog ref="agreement" class="awareness-agreement" aria-labelledby="awareness-agreement-title" @cancel="cancel">
      <form @submit.prevent="setEnabled(true, true)">
        <header>
          <h2 id="awareness-agreement-title">{{ t('Let Aisling see what you’re doing') }}</h2>
          <p>{{ t('Desktop awareness helps Aisling follow what is happening in the app you’re using and join the conversation at the right moment.') }}</p>
        </header>
        <ul class="agreement-topics">
          <li v-for="topic in topics" :key="topic.title">
            <span class="topic-icon" aria-hidden="true">{{ topic.icon }}</span>
            <div><strong>{{ t(topic.title) }}</strong><p>{{ t(topic.description) }}</p></div>
          </li>
        </ul>
        <label class="agreement-check">
          <input v-model="confirmed" type="checkbox">
          {{ t('I’ve read and agree to the desktop awareness description.') }}
        </label>
        <p v-if="settings.moduleError.desktopAwareness" class="agreement-status" role="status">{{ t(settings.moduleError.desktopAwareness) }}</p>
        <footer class="agreement-actions">
          <button type="button" class="btn" :disabled="settings.moduleBusy.desktopAwareness" @click="agreement?.close()">{{ t('Not now') }}</button>
          <button type="submit" class="btn primary" :disabled="!confirmed || settings.moduleBusy.desktopAwareness">{{ t('Agree and enable') }}</button>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.awareness-page { max-width: 33rem }
.awareness-agreement {
  width: min(35rem, calc(100vw - 2rem)); max-height: calc(100dvh - 2rem); box-sizing: border-box;
  padding: 1.5rem; border: 1px solid var(--rule); border-radius: .8rem; background: var(--bg); color: var(--fg);
}
.awareness-agreement::backdrop { background: rgb(0 0 0 / .55) }
.awareness-agreement h2 { margin: 0 0 .55rem; font-family: var(--display); font-size: 1.35rem }
.awareness-agreement p { margin: 0; color: var(--muted); font-size: .875rem; line-height: 1.5 }
.agreement-topics { display: grid; gap: .75rem; list-style: none; padding: 0; margin: 1.1rem 0 }
.agreement-topics li { display: grid; grid-template-columns: 1.1rem 1fr; gap: .55rem }
.agreement-topics strong { font-size: .9rem }
.topic-icon { color: var(--link); text-align: center }
.agreement-check { display: flex; gap: .55rem; align-items: baseline; font-size: .875rem; padding-block: .8rem; border-top: 1px solid var(--rule) }
.agreement-check input { accent-color: var(--link) }
.agreement-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; margin-top: .4rem }
</style>
