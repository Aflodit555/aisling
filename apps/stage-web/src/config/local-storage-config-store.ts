import {
  createDefaultPlatformConfig,
  type ConfigStore,
  type DesktopAwarenessConfig,
  type PlatformConfig,
} from '@aisling/core'

import policy from '../../../stage-desktop/desktop-awareness-policy.json'
import { observationGrant } from '../../../stage-desktop/observation-contract.mjs'
import { desktopChatRecipient } from '../runtime/provider-factory'
import type { PersistentStorage } from '../storage/desktop-storage'

const KEY = 'aisling.config.v1'
const LEGACY_CONSCIOUSNESS_KEY = 'aisling.consciousness.config.v1'
export const DESKTOP_CONSENT_VERSION = policy.version

export function hasDesktopConsent(awareness: DesktopAwarenessConfig, recipient: string | undefined): boolean {
  const consent = awareness.consent
  return consent?.agreed === true && consent.version === DESKTOP_CONSENT_VERSION
    && Number.isSafeInteger(consent.acceptedAt) && consent.acceptedAt > 0 && consent.acceptedAt <= Date.now()
    && consent.recipient === (recipient ?? '')
}

export function desktopAwarenessConfig(awareness: DesktopAwarenessConfig, recipient: string | undefined): DesktopAwarenessConfig {
  const consent = hasDesktopConsent(awareness, recipient) ? awareness.consent : undefined
  return {
    enabled: !!consent && awareness.enabled === true,
    cooldownSeconds: Number.isFinite(awareness.cooldownSeconds)
      ? Math.max(10, Math.min(300, Math.round(awareness.cooldownSeconds / 5) * 5)) : 30,
    jevApiKey: typeof awareness.jevApiKey === 'string' ? awareness.jevApiKey : '',
    ...(consent && { consent: { agreed: true, version: consent.version, acceptedAt: consent.acceptedAt, recipient: consent.recipient } }),
  }
}

export function desktopAwarenessWithPolicy(awareness: DesktopAwarenessConfig, recipient: string | undefined): DesktopAwarenessConfig {
  const config = desktopAwarenessConfig(awareness, recipient)
  return config.consent ? { ...config, ...policy.defaults, desktopChatEnabled: !!recipient, desktopChatRecipient: recipient } : config
}

/**
 * localStorage-backed `ConfigStore` for the unified platform config. All module
 * settings share one store; the API keys live
 * only in the browser and never in source control. Swap the storage
 * implementation behind the same `ConfigStore` interface to move to a file or
 * service later.
 */
export function createLocalStorageConfigStore(storage: PersistentStorage = window.localStorage): ConfigStore {
  return {
    async get() {
      const defaults = createDefaultPlatformConfig()
      try {
        const raw = storage.getItem(KEY)
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PlatformConfig>
          const consciousness = { ...defaults.consciousness, ...parsed.consciousness, providerType: 'openai-compatible' as const }
          const desktopAwareness = desktopAwarenessConfig(
            { ...defaults.desktopAwareness, ...parsed.desktopAwareness }, desktopChatRecipient(consciousness))
          const storedSpeech = parsed.speech as Partial<PlatformConfig['speech']> | undefined
          // v0.1.6 had only HTTP TTS and no transport field. Preserve that
          // behavior for existing users while new configurations default to WS.
          const migratedTransport = storedSpeech?.transport
            ?? (storedSpeech?.endpoint?.startsWith('http://') || storedSpeech?.endpoint?.startsWith('https://') ? 'http' : defaults.speech.transport)
          const webSearch: PlatformConfig['webSearch'] = {
            providerType: parsed.webSearch?.providerType === 'none' ? 'none' : 'duckduckgo',
            enabled: parsed.webSearch?.enabled ?? parsed.webSearch?.providerType !== 'none',
          }
          const memoryEnabled = parsed.memory?.enabled === undefined ? defaults.memory.enabled : parsed.memory.enabled === true
          const observation = observationGrant(parsed.memory?.observation, desktopChatRecipient(consciousness))
          const config = {
            consciousness,
            desktopAwareness,
            speech: { ...defaults.speech, ...parsed.speech, enabled: storedSpeech?.enabled ?? (storedSpeech?.providerType !== undefined && storedSpeech.providerType !== 'none'), transport: migratedTransport },
            vision: { ...defaults.vision, ...parsed.vision, enabled: parsed.vision?.enabled ?? (parsed.vision?.providerType !== undefined && parsed.vision.providerType !== 'none') },
            webSearch,
            memory: { enabled: memoryEnabled, formationEnabled: memoryEnabled && parsed.memory?.formationEnabled === true,
              ...(observation && { observation }),
              ...(parsed.memory?.obsidianMirror && { obsidianMirror: {
                enabled: parsed.memory.obsidianMirror.enabled === true,
                vault: typeof parsed.memory.obsidianMirror.vault === 'string' ? parsed.memory.obsidianMirror.vault : '',
              } }),
              ...(memoryEnabled && parsed.memory?.noteRecallEnabled === true ? { noteRecallEnabled: true } : {}),
              ...(parsed.memory?.embedding && { embedding: {
                ...(parsed.memory.embedding.credentialSource === 'dedicated' ? {credentialSource: 'dedicated' as const, apiKey: typeof parsed.memory.embedding.apiKey === 'string' ? parsed.memory.embedding.apiKey : ''}
                  : parsed.memory.embedding.credentialSource === 'reuse' ? {credentialSource: 'reuse' as const} : {}),
                ...(typeof parsed.memory.embedding.endpoint === 'string' && {endpoint: parsed.memory.embedding.endpoint}),
                ...(typeof parsed.memory.embedding.model === 'string' && {model: parsed.memory.embedding.model}),
              } }) },
          }
          if (Object.hasOwn(parsed, 'hearing')
            || Object.hasOwn(parsed.memory ?? {}, 'organizationEnabled')
            || (parsed.memory?.formationEnabled === true && !memoryEnabled)
            || parsed.speech?.enabled === undefined || parsed.vision?.enabled === undefined || parsed.webSearch?.enabled === undefined
            || parsed.consciousness?.providerType !== 'openai-compatible'
            || JSON.stringify(parsed.desktopAwareness) !== JSON.stringify(desktopAwareness)
            || (parsed.webSearch && (parsed.webSearch.providerType !== webSearch.providerType || Object.keys(parsed.webSearch).some(key => key !== 'providerType' && key !== 'enabled'))))
            storage.setItem(KEY, JSON.stringify(config))
          return config
        }

        // v0.1.1 stored only the consciousness config under a different key.
        const legacy = storage.getItem(LEGACY_CONSCIOUSNESS_KEY)
        if (legacy) {
          const old = JSON.parse(legacy) as Record<string, unknown>
          return { ...defaults, consciousness: { ...defaults.consciousness, ...old, providerType: 'openai-compatible' } }
        }

        return defaults
      }
      catch {
        return defaults
      }
    },
    async set(config) {
      const stored = { ...config, desktopAwareness: desktopAwarenessConfig(config.desktopAwareness, desktopChatRecipient(config.consciousness)) }
      if ((storage.setItem(KEY, JSON.stringify(stored)) as unknown) === false)
        throw new Error('Configuration storage write failed')
    },
  }
}
