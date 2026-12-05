<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '../../i18n'
import { useSaveFlash } from '../../composables/use-save-flash'
import { useSettingsStore } from '../../stores/settings'

const settings = useSettingsStore()
const { saved, flashSaved } = useSaveFlash()
const key = ref(settings.config.desktopAwareness.jevApiKey)
const cooldown = ref(settings.config.desktopAwareness.cooldownSeconds)
const dirty = computed(() => key.value.trim() !== settings.config.desktopAwareness.jevApiKey
  || cooldown.value !== settings.config.desktopAwareness.cooldownSeconds)
watch(() => settings.config.desktopAwareness.jevApiKey, next => { key.value = next })
watch(() => settings.config.desktopAwareness.cooldownSeconds, next => { cooldown.value = next })

async function save(): Promise<void> {
  if (!dirty.value || settings.moduleBusy.desktopAwareness) return
  settings.moduleError.desktopAwareness = ''
  settings.moduleBusy.desktopAwareness = true
  try {
    await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, jevApiKey: key.value.trim(), cooldownSeconds: cooldown.value })
    key.value = settings.config.desktopAwareness.jevApiKey
    flashSaved()
  } catch { settings.moduleError.desktopAwareness = 'Could not save settings.' }
  finally { settings.moduleBusy.desktopAwareness = false }
}
</script>

<template>
  <form class="form awareness-form" @submit.prevent="save">
    <label class="field long-label">
      <span class="label">{{ t('TypeSafe / Jev API Key') }}</span>
      <input v-model="key" type="password" placeholder="sk-…" autocomplete="off" />
    </label>
    <details class="advanced-settings">
      <summary>{{ t('Advanced settings') }}</summary>
      <label class="field long-label">
        <span class="label">{{ t('Autonomous delivery cooldown') }} <output>{{ cooldown }} s</output></span>
        <input v-model.number="cooldown" type="range" min="10" max="300" step="5" :aria-label="t('Desktop Awareness cooldown')" />
      </label>
    </details>
    <div class="actions">
      <p v-if="saved" class="status saved" role="status">{{ t('Saved.') }}</p>
      <button type="submit" class="btn primary" :disabled="settings.moduleBusy.desktopAwareness || !dirty">{{ t('Save') }}</button>
    </div>
  </form>
</template>

<style scoped>
.awareness-form { gap: .65rem }
.advanced-settings label { margin-top: .5rem }
.advanced-settings output { color: var(--muted); white-space: nowrap }
input[type="range"] { width: 100%; margin: 0 }
.actions .status { margin: 0 }
</style>
