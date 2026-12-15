<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../../i18n'
import ConsentDialog from '../../components/settings/ConsentDialog.vue'
import DesktopAwarenessForm from '../../components/settings/DesktopAwarenessForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import { useSettingsStore } from '../../stores/settings'
import { useStageStore } from '../../stores/stage'

const settings = useSettingsStore()
const stage = useStageStore()
const agreement = ref<InstanceType<typeof ConsentDialog>>()
const reviewedRecipient = ref<string>()
const workspaceError = ref('')
const hasWorkspaceBridge = computed(() => typeof window !== 'undefined' && !!window.aislingDesktop?.workspaceFiles?.chooseRoot)

const topics = computed(() => [
  { icon: '◈', title: 'What Aisling can see', description: t('Aisling can read text or capture an image of the app window you’re using, including the last verified window when you switch to Aisling. It can also read Windows playback information and use recent observations to follow your activity.') },
  { icon: '↗', title: 'Where that information goes', description: t('Observations are sampled and selected on this device. Selected window text, images, playback details or short context may be sent as needed to TypeSafe / Jev or your configured Chat Provider.') },
  { icon: '⌁', title: 'When Aisling speaks', description: t('Aisling can answer when you ask about your environment and may speak up when something is worth noticing.') },
  { icon: '⛨', title: 'You stay in control', description: t('Turn off desktop awareness at any time to stop new collection and sharing from this feature.') },
])

async function setEnabled(enabled: boolean, accept = false) {
  if (settings.moduleBusy.desktopAwareness) return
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
  reviewedRecipient.value = settings.chatRecipient
  agreement.value?.open()
}

async function chooseWorkspace() {
  workspaceError.value = ''
  try { await stage.chooseWorkspaceRoot() } catch { workspaceError.value = 'Could not save settings.' }
}

async function revokeWorkspace() {
  workspaceError.value = ''
  try { await stage.setWorkspaceRoot(null) } catch { workspaceError.value = 'Could not save settings.' }
}
</script>

<template>
  <div class="settings-module awareness-page">
    <h2 class="page-title">{{ t('Desktop Awareness') }}</h2>
    <ModuleToggle label="Enable desktop awareness" :enabled="settings.config.desktopAwareness.enabled"
      :disabled="!settings.loaded || settings.moduleBusy.desktopAwareness" :status="settings.moduleError.desktopAwareness" @change="toggle" />
    <DesktopAwarenessForm />

    <div v-if="hasWorkspaceBridge" class="module-toggle workspace-row">
      <span class="workspace-label">{{ t('Workspace folder (read-only)') }}</span>
      <div class="workspace-controls">
        <span class="workspace-status">{{ stage.workspaceRootActive ? stage.workspaceRootName : t('Off') }}</span>
        <button type="button" class="btn workspace-btn" @click="chooseWorkspace">{{ t('Choose folder') }}</button>
        <button v-if="stage.workspaceRootActive" type="button" class="btn workspace-btn" @click="revokeWorkspace">{{ t('Revoke') }}</button>
      </div>
    </div>
    <p v-if="workspaceError" class="error" role="status">{{ t(workspaceError) }}</p>

    <ConsentDialog
      ref="agreement"
      id="awareness-agreement"
      title="Let Aisling see what you’re doing"
      subtitle="Desktop awareness helps Aisling follow what is happening in the app you’re using and join the conversation at the right moment."
      :topics="topics"
      checkbox-label="I’ve read and agree to the desktop awareness description."
      :busy="settings.moduleBusy.desktopAwareness"
      :status="settings.moduleError.desktopAwareness"
      @confirm="setEnabled(true, true)"
    />
  </div>
</template>

<style scoped>
.awareness-page { max-width: 33rem }
.workspace-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 1.25rem; }
.workspace-label { flex: none; white-space: nowrap; }
.workspace-controls { display: flex; align-items: center; gap: 8px; min-width: 0; }
.workspace-status { color: var(--muted); font-size: .875rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.workspace-btn { min-height: 28px; padding: 3px 10px; font-size: .82rem; }
</style>
