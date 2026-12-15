const { app, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { observationKey } = require('./observation-contract.mjs')
const configKey = 'aisling.config.v1'

/**
 * Thin Desktop persistence bridge. The renderer keeps its existing
 * `localStorage`-shaped stores; when it runs inside Electron those stores are
 * routed through this file-backed store so Settings and Conversations have a
 * single, stable home in the Electron userData directory regardless of the
 * renderer origin (dev server vs built `aisling://stage`).
 *
 * Synchronous `ipcMain.on` + `event.returnValue` handlers back the renderer's
 * `sendSync` calls. The store is a single small JSON file; reads/writes are
 * infrequent and tiny, so this stays a bridge rather than a database.
 */
const CHANNELS = {
  get: 'aisling:storage:get',
  set: 'aisling:storage:set',
}

function storeFilePath() {
  return path.join(app.getPath('userData'), 'aisling-store.json')
}

/** @returns {Record<string, unknown>} */
function readStore(strict = false, file = storeFilePath()) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    if (strict) throw new Error('Invalid desktop storage')
    return {}
  }
  catch (error) {
    if (strict && error.code !== 'ENOENT') throw error
    return {}
  }
}

function writeStore(data, file = storeFilePath(), flush = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(data), { flush })
    fs.renameSync(temporary, file)
  }
  finally {
    try { fs.unlinkSync(temporary) }
    catch { /* A failed cleanup must not replace the original write result. */ }
  }
}

/** @param {unknown} key */
function isValidKey(key) {
  return typeof key === 'string' && key.length > 0 && key.length <= 256 && key !== observationKey
}

/**
 * Reads the renderer's saved platform config (`aisling.config.v1`) straight from
 * the same JSON file the storage bridge writes, so the main process can use
 * renderer-persisted settings (e.g. the Jev API Key) without an IPC round-trip.
 * @returns {Record<string, unknown> | null}
 */
function readStoredConfig(data = readStore()) {
  const raw = data[configKey]
  if (typeof raw !== 'string')
    return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  }
  catch {
    return null
  }
}

function updateStoredConfig(update) {
  const data = readStore(true)
  const next = update(readStoredConfig(data))
  if (next) writeDesktopData({ ...data, [configKey]: JSON.stringify(next) })
}

function readStoredLanguage() {
  return readStore()['aisling.language.v1'] === 'zh-CN' ? 'zh-CN' : 'en'
}

function readDesktopData() { return readStore(true) }
let memoryLifecycle
function configureMemoryLifecycle(value){memoryLifecycle=value}
function writeDesktopData(data){writeStore(data, storeFilePath(), true)}

let registered = false

/** @param {(event: Electron.IpcMainEvent) => boolean} trusted */
function registerStorageIpc(trusted, onConfigSaved = () => {}, mergeConfig = (_previous, next) => next) {
  if (registered)
    return
  registered = true

  ipcMain.on(CHANNELS.get, (event, key) => {
    if (!trusted(event) || !isValidKey(key)) {
      event.returnValue = null
      return
    }
    try {
      const raw=readStore()
      const value = key==='aisling.conversations.v1'&&memoryLifecycle?memoryLifecycle.sanitizedData(raw)[key]:raw[key]
      event.returnValue = typeof value === 'string' ? value : null
    }catch{event.returnValue={storageError:true}}
  })

  ipcMain.on(CHANNELS.set, (event, key, value) => {
    if (!trusted(event) || !isValidKey(key) || typeof value !== 'string') {
      event.returnValue = false
      return
    }
    try {
      const data = readStore(true)
      if(key==='aisling.conversations.v1'&&memoryLifecycle)memoryLifecycle.beforeConversationChange(data,{...data,[key]:value})
      data[key] = key === configKey ? JSON.stringify(mergeConfig(readStoredConfig(data), JSON.parse(value))) : value
      if(key==='aisling.conversations.v1'&&memoryLifecycle)Object.assign(data,memoryLifecycle.sanitizedData(data))
      writeStore(data)
      event.returnValue = true
    }
    catch {
      event.returnValue = false
      return
    }
    if (key === 'aisling.config.v1') {
      try { onConfigSaved() }
      catch { console.warn('[desktop] Saved configuration notification failed.') }
    }
  })

}

module.exports = { CHANNELS, registerStorageIpc, readStoredConfig, updateStoredConfig, readStoredLanguage, readDesktopData, writeDesktopData,configureMemoryLifecycle }
