<script setup lang="ts">
import { ref } from 'vue'
import { t } from '../../i18n'

export interface ConsentTopic {
  icon: string
  title: string
  description: string
}

const props = defineProps<{
  id: string
  title: string
  subtitle: string
  topics: readonly ConsentTopic[]
  checkboxLabel: string
  confirmLabel?: string
  cancelLabel?: string
  busy?: boolean
  status?: string
}>()

const emit = defineEmits<{ confirm: [] }>()

const dialog = ref<HTMLDialogElement>()
const confirmed = ref(false)

function open() {
  confirmed.value = false
  dialog.value?.showModal()
}

function close() {
  dialog.value?.close()
}

function onCancel(event: Event) {
  if (props.busy) event.preventDefault()
}

function onSubmit() {
  if (props.busy || !confirmed.value) return
  emit('confirm')
}

defineExpose({ open, close })
</script>

<template>
  <dialog ref="dialog" class="consent-dialog" :aria-labelledby="`${id}-title`" @cancel="onCancel">
    <form @submit.prevent="onSubmit">
      <header>
        <h2 :id="`${id}-title`">{{ t(title) }}</h2>
        <p>{{ t(subtitle) }}</p>
      </header>
      <ul class="agreement-topics">
        <li v-for="topic in topics" :key="topic.title">
          <span class="topic-icon" aria-hidden="true">{{ topic.icon }}</span>
          <div><strong>{{ t(topic.title) }}</strong><p>{{ topic.description }}</p></div>
        </li>
      </ul>
      <label class="agreement-check">
        <input v-model="confirmed" type="checkbox">
        {{ t(checkboxLabel) }}
      </label>
      <p v-if="status" class="agreement-status" role="status">{{ t(status) }}</p>
      <footer class="agreement-actions">
        <button type="button" class="btn" :disabled="busy" @click="close">{{ t(cancelLabel ?? 'Not now') }}</button>
        <button type="submit" class="btn primary" :disabled="!confirmed || busy">{{ t(confirmLabel ?? 'Agree and enable') }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.consent-dialog {
  width: min(35rem, calc(100vw - 2rem)); max-height: calc(100dvh - 2rem); box-sizing: border-box;
  padding: 1.5rem; border: 1px solid var(--rule); border-radius: .8rem; background: var(--bg); color: var(--fg);
}
.consent-dialog::backdrop { background: rgb(0 0 0 / .55) }
.consent-dialog h2 { margin: 0 0 .55rem; font-family: var(--display); font-size: 1.35rem }
.consent-dialog p { margin: 0; color: var(--muted); font-size: .875rem; line-height: 1.5 }
.agreement-topics { display: grid; gap: .75rem; list-style: none; padding: 0; margin: 1.1rem 0 }
.agreement-topics li { display: grid; grid-template-columns: 1.1rem 1fr; gap: .55rem }
.agreement-topics strong { font-size: .9rem }
.topic-icon { color: var(--link); text-align: center }
.agreement-check { display: flex; gap: .55rem; align-items: baseline; font-size: .875rem; padding-block: .8rem; border-top: 1px solid var(--rule) }
.agreement-check input { accent-color: var(--link) }
.agreement-status { margin: .25rem 0 .4rem; color: var(--danger); font-size: .85rem }
.agreement-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; margin-top: .4rem }
</style>
