<script setup lang="ts">
import { t } from '../i18n'
import type { ImageInput } from '@aisling/core'
import { onScopeDispose, ref, watch } from 'vue'

import type { ConversationSession } from '../conversation/conversation-store'
import type { SelectedImage } from '../image/file'
import type { DisplayMessage } from '../stores/stage'
import { recognizeInteractionPreference } from '../runtime/interaction-preference'

import Composer from './Composer.vue'
import Icon from './Icon.vue'
import CharacterDisplayControl from './CharacterDisplayControl.vue'
import ConversationBrow from './ConversationBrow.vue'
import ImageInputButton from './ImageInput.vue'
import MessageList from './MessageList.vue'

defineProps<{
  messages: DisplayMessage[]
  sending: boolean
  environmentPending?: boolean
  environmentStatus?: string
  sessions: ConversationSession[]
  activeSessionId: string
}>()

const emit = defineEmits<{
  (event: 'send', text: string): void
  (event: 'image', payload: { image: ImageInput; caption: string }): void
  (event: 'select-session', id: string): void
  (event: 'new-conversation'): void
  (event: 'delete-session', id: string): void
  (event: 'cancel-environment'): void
}>()

const selectedImage = ref<SelectedImage>()
watch(selectedImage, (next, previous) => {
  if (previous && previous !== next) URL.revokeObjectURL(previous.previewUrl)
}, { flush: 'sync' })
onScopeDispose(() => { if (selectedImage.value) URL.revokeObjectURL(selectedImage.value.previewUrl) })

function onSend(text: string): void {
  if (recognizeInteractionPreference(text)) {
    emit('send', text)
    return
  }
  if (selectedImage.value) {
    const { previewUrl: _preview, ...image } = selectedImage.value
    emit('image', { image, caption: text })
    selectedImage.value = undefined
    return
  }
  emit('send', text)
}
</script>

<template>
  <aside class="dock">
    <ConversationBrow
      :sessions="sessions"
      :active-id="activeSessionId"
      @select="emit('select-session', $event)"
      @delete="emit('delete-session', $event)"
    />

    <MessageList :messages="messages" />

    <p v-if="environmentStatus" class="reply-status" role="status">{{ t(environmentStatus) }}</p>
    <div class="input-row">
      <ImageInputButton
        :image="selectedImage"
        @select="selectedImage = $event"
        @remove="selectedImage = undefined"
      />
      <CharacterDisplayControl />
      <button type="button" class="icon-btn" :title="t('New conversation')" :aria-label="t('New conversation')" @click="emit('new-conversation')">
        <Icon name="plus" />
      </button>
      <Composer :disabled="sending" @send="onSend" />
      <button v-if="environmentPending" type="button" class="icon-btn" :title="t('Cancel desktop request')"
        :aria-label="t('Cancel desktop request')" @click="emit('cancel-environment')">
        <Icon name="close" />
      </button>
    </div>
  </aside>
</template>

<style scoped>
.dock { display: flex; flex-direction: column; flex: none; gap: .75rem; width: clamp(392px, 45vw, 500px); min-width: 0; min-height: 0; overflow: hidden; padding: 0 1.5rem 1.5rem }
.input-row { display: flex; align-items: flex-end; gap: .5rem }
.reply-status { margin: 0; color: var(--muted); font-size: .875rem }
</style>
