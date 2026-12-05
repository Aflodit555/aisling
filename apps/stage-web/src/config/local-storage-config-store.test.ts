import { expect, it } from 'vitest'
import { createDefaultPlatformConfig } from '@aisling/core'
import { createLocalStorageConfigStore, DESKTOP_CONSENT_VERSION, desktopAwarenessWithPolicy } from './local-storage-config-store'

it('never treats legacy window-image flags as acceptance of the current agreement', async () => {
  for (const consent of [undefined, false, 'true', true]) {
    const defaults = createDefaultPlatformConfig()
    let raw = JSON.stringify({ ...defaults, desktopAwareness: { ...defaults.desktopAwareness, enabled: true, visualEnabled: consent } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
    const loaded = await store.get()
    await store.set(loaded)
    expect((await store.get()).desktopAwareness).toEqual(defaults.desktopAwareness)
  }
})

it('retires old quiet networking grants and keeps quiet networking off in the consented product policy', async () => {
  for (const quietCognitionEnabled of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), desktopAwareness: {
      enabled: true, cooldownSeconds: 30, jevApiKey: 'synthetic', situationEnabled: true, quietCognitionEnabled,
    } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
    const config = await store.get()
    expect(config.desktopAwareness.enabled).toBe(false)
    await store.set(config)
    expect((await store.get()).desktopAwareness.quietCognitionEnabled).toBeUndefined()
    expect(desktopAwarenessWithPolicy({ ...config.desktopAwareness,
      consent: { agreed: true, acceptedAt: Date.now(), version: DESKTOP_CONSENT_VERSION, recipient: '' } }, undefined)
      .quietCognitionEnabled).toBe(false)
  }
})

it('restores an explicitly dedicated embedding credential using the existing local configuration',async()=>{
  let raw=JSON.stringify({...createDefaultPlatformConfig(),memory:{enabled:true,embedding:{credentialSource:'dedicated',apiKey:'synthetic-only',endpoint:'https://dashscope.aliyuncs.com',model:'qwen3.7-text-embedding'}}})
  const store=createLocalStorageConfigStore({getItem:()=>raw,setItem:(_key,value)=>{raw=value}})
  const loaded=await store.get();await store.set(loaded);expect((await store.get()).memory.embedding?.apiKey).toBe('synthetic-only')
})

it('preserves backend embedding endpoint and model without retaining a duplicate credential', async () => {
  let raw=JSON.stringify({...createDefaultPlatformConfig(),memory:{enabled:true,embedding:{endpoint:'https://dashscope.aliyuncs.com',model:'qwen3.7-text-embedding',apiKey:'must-not-duplicate'}}})
  const store=createLocalStorageConfigStore({getItem:()=>raw,setItem:(_key,text)=>{raw=text}})
  const config=await store.get();await store.set(config)
  expect((await store.get()).memory.embedding).toEqual({endpoint:'https://dashscope.aliyuncs.com',model:'qwen3.7-text-embedding'})
  expect(raw).not.toContain('must-not-duplicate')
})

it('defaults missing Memory settings to on and preserves explicit opt-out', async () => {
  for (const memory of [undefined, {}, { enabled: 'true' }, { enabled: false }, { enabled: true }]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), memory })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { raw = text } })
    const loaded = await store.get()
    expect(loaded.memory.enabled).toBe(memory?.enabled === undefined || memory.enabled === true)
    expect(loaded.memory.formationEnabled).toBe(false)
    await store.set(loaded)
    expect((await store.get()).memory.enabled).toBe(memory?.enabled === undefined || memory.enabled === true)
  }
})

it('restores Formation only with Memory on and persists cleanup of legacy independent opt-in', async () => {
  for (const enabled of [false, true]) for (const value of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), memory: { enabled, formationEnabled: value } })
    const loaded = await createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { raw = text } }).get()
    expect(loaded.memory.formationEnabled).toBe(enabled && value === true)
    expect(loaded.memory.enabled).toBe(enabled)
    if (!enabled && value === true) expect(JSON.parse(raw).memory.formationEnabled).toBe(false)
  }
})

it('drops the retired organization flag in every runtime and does not translate it into consent', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), memory: {
    enabled: true, formationEnabled: false, organizationEnabled: true, noteRecallEnabled: true,
  } })
  const storage = { getItem: () => raw, setItem: (_key: string, text: string) => { raw = text } }
  const updated = await createLocalStorageConfigStore(storage).get()
  expect(updated.memory).toEqual({ enabled: true, formationEnabled: false, noteRecallEnabled: true })
  expect(JSON.parse(raw).memory).toEqual(updated.memory)
})

it('ignores old short-term context flags and derives short-term context only after the current agreement', async () => {
  for (const value of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), desktopAwareness: {
      ...createDefaultPlatformConfig().desktopAwareness, situationEnabled: value } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { raw = text } })
    const result = await store.get()
    expect(desktopAwarenessWithPolicy(result.desktopAwareness, undefined).situationEnabled).toBeUndefined()
    await store.set(result)
    expect(JSON.parse(raw).desktopAwareness.situationEnabled).toBeUndefined()
  }
})

it('removes obsolete awareness settings from memory and persistence on load', async () => {
  const config = createDefaultPlatformConfig()
  let raw = JSON.stringify({ ...config, desktopAwareness: {
    enabled: true, cooldownSeconds: 15, maxBusyScore: 1.6, remarkable: 0.8, topicOpportunity: 0.65,
  } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  const loaded = await store.get()
  expect(loaded.desktopAwareness).toEqual({ enabled: false, cooldownSeconds: 15, jevApiKey: '' })
  expect(JSON.parse(raw)).toEqual(loaded)
  expect(loaded.consciousness).toEqual(config.consciousness)
})

it('discards saved Hearing credentials while preserving other settings', async () => {
  const defaults = createDefaultPlatformConfig()
  let raw = JSON.stringify({ ...defaults, hearing: { providerType: 'alibaba', apiKey: 'old-secret' } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  const expected = defaults
  expect(await store.get()).toEqual(expected)
  expect(JSON.parse(raw)).toEqual(expected)
  expect(raw).not.toContain('old-secret')
})

it('drops legacy same-target history switches on disk regardless of their value', async () => {
  for (const value of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), desktopAwareness: { enabled: false, cooldownSeconds: 30,
      jevApiKey: 'saved-key', policyReplyHistoryEnabled: value } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, next) => { raw = next } })
    const loaded = await store.get()
    expect(loaded.desktopAwareness.policyReplyHistoryEnabled).toBeUndefined()
    await store.set(loaded)
    expect(JSON.parse(raw).desktopAwareness.policyReplyHistoryEnabled).toBeUndefined()
  }
})

it('does not transfer Jev consent to the chat provider, and preserves formal settings', async () => {
  for (const value of [true, false, 'true']) {
    const original = createDefaultPlatformConfig()
    let raw = JSON.stringify({ ...original, desktopAwareness: { enabled: true, cooldownSeconds: 45, jevApiKey: 'saved', eventHistoryEnabled: value, replyHistoryEnabled: value } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, next) => { raw = next } })
    const result = await store.get()
    expect(result.desktopAwareness).toEqual({ enabled: false, cooldownSeconds: 45, jevApiKey: 'saved' })
    expect(raw).not.toContain('eventHistoryEnabled')
    expect(result.consciousness).toEqual(original.consciousness)
    expect(result.speech).toEqual(original.speech)
  }
})

it('keeps only a valid, current recipient-bound consent and migrates idempotently', async () => {
  const defaults = createDefaultPlatformConfig()
  const consciousness = { ...defaults.consciousness, baseUrl: 'https://example.com/v1', model: 'mock' }
  const recipient = JSON.stringify(['openai-compatible', consciousness.baseUrl, consciousness.model])
  const acceptedAt = Date.now()
  const consent = { agreed: true, acceptedAt, version: DESKTOP_CONSENT_VERSION, recipient } as const
  for (const [grant, valid] of [[consent, true], [{ ...consent, agreed: false }, false],
    [{ ...consent, version: DESKTOP_CONSENT_VERSION + 1 }, false], [{ ...consent, recipient: '' }, false],
    [{ ...consent, acceptedAt: acceptedAt + 60_000 }, false]] as const) {
    let raw = JSON.stringify({ ...defaults, consciousness, desktopAwareness: { enabled: true, consent: grant,
      cooldownSeconds: 75, jevApiKey: 'fixture-key', backgroundEnabled: true, quietCognitionEnabled: true } })
    let writes = 0
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { writes++; raw = text } })
    const { desktopAwareness } = await store.get()
    expect(desktopAwareness).toEqual({ enabled: valid, cooldownSeconds: 75, jevApiKey: 'fixture-key', ...(valid && { consent }) })
    expect((await store.get()).desktopAwareness).toEqual(desktopAwareness)
    expect(writes).toBe(1)
    if (valid) expect(desktopAwarenessWithPolicy(desktopAwareness, recipient)).toMatchObject({
      visualEnabled: true, backgroundEnabled: false, quietCognitionEnabled: false, situationEnabled: true,
      policyReplyHistoryEnabled: true, desktopChatRecipient: recipient,
    })
  }
})

it('migrates Tavily settings to keyless DuckDuckGo search', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), webSearch: { providerType: 'tavily', apiKey: 'old-key' } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  expect((await store.get()).webSearch).toEqual({ providerType: 'duckduckgo', enabled: true })
  expect(JSON.parse(raw).webSearch).toEqual({ providerType: 'duckduckgo', enabled: true })
})

it('keeps an explicitly disabled search disabled without retaining its old key', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), webSearch: { providerType: 'none', apiKey: 'old-key' } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  expect((await store.get()).webSearch).toEqual({ providerType: 'none', enabled: false })
  expect(JSON.parse(raw).webSearch).toEqual({ providerType: 'none', enabled: false })
})

it('migrates an old mock chat setting without losing its real provider fields', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), consciousness: {
    providerType: 'mock', baseUrl: 'https://example.com/v1', apiKey: 'saved-key', model: 'saved-model', temperature: 0.7,
  } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  const loaded = await store.get()
  expect(loaded.consciousness).toEqual({
    providerType: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: 'saved-key', model: 'saved-model', temperature: 0.7,
  })
  expect(JSON.parse(raw).consciousness).toEqual(loaded.consciousness)
})
