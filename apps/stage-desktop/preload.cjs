const { contextBridge, ipcRenderer } = require('electron')
const noteV2 = process.argv.includes('--aisling-note-v2')

// Expose a fixed, narrow surface — never raw IPC or Node primitives. Desktop
// awareness accepts its toggle and a snapshot-bound response candidate; `storage` is a minimal `localStorage`-shaped
// bridge (get/set only) so the renderer can keep its existing persistence while
// Electron owns a single stable data file in userData.
contextBridge.exposeInMainWorld('aislingDesktop', {
  ...(noteV2 ? {
    observationMemory: {
      status: () => ipcRenderer.invoke('aisling:observation-memory:status'),
      set: (enabled, recipient) => ipcRenderer.invoke('aisling:observation-memory:set', enabled, recipient),
    },
    obsidianMirror: {
      configure: () => ipcRenderer.invoke('aisling:obsidian:configure'),
      status: () => ipcRenderer.invoke('aisling:obsidian:status'),
      open: () => ipcRenderer.invoke('aisling:obsidian:open'),
    },
    noteRecall: {
      snapshot: () => ipcRenderer.invoke('aisling:note-recall:snapshot'),
      current: version => ipcRenderer.invoke('aisling:note-recall:current', version),
      neighbors: (ids, version, evolution = false, history = false) => ipcRenderer.invoke('aisling:note-recall:neighbors', ids, version, evolution, history),
      candidates: (query, version) => ipcRenderer.invoke('aisling:note-recall:candidates', query, version),
    },
    noteReview: {
      list: () => ipcRenderer.invoke('aisling:note-review:list'),
      decide: (key, approved) => ipcRenderer.invoke('aisling:note-review:decide', key, approved),
      retry: (id, attempt) => ipcRenderer.invoke('aisling:note-review:retry', id, attempt),
    },
    noteFormation: {
      delivered: (sessionId, indices) => ipcRenderer.invoke('aisling:note-formation:delivered', sessionId, indices),
      flush: sessionId => ipcRenderer.invoke('aisling:note-formation:flush', sessionId),
      next: (allowSemantic = true) => ipcRenderer.invoke('aisling:note-formation:next', allowSemantic),
      prepare: (id, attempt, history) => ipcRenderer.invoke('aisling:note-formation:prepare', id, attempt, history),
      submit: (id, attempt, raw) => ipcRenderer.invoke('aisling:note-formation:submit', id, attempt, raw),
      fail: (id, attempt, reason) => ipcRenderer.invoke('aisling:note-formation:fail', id, attempt, reason),
      recordInteractiveObservation: observation => ipcRenderer.invoke('aisling:note-formation:recordInteractiveObservation', observation),
    },
  } : {}),
  getMode: () => ipcRenderer.invoke('aisling:mode:get'),
  workspaceFiles: {
    status: () => ipcRenderer.invoke('aisling:workspace:status'),
    setRoot: dir => ipcRenderer.invoke('aisling:workspace:set-root', dir),
    chooseRoot: () => ipcRenderer.invoke('aisling:workspace:choose-root'),
    list: subpath => ipcRenderer.invoke('aisling:workspace:list', subpath),
    read: (filePath, startLine, maxLines) => ipcRenderer.invoke('aisling:workspace:read', filePath, startLine, maxLines),
  },
  setLanguage: language => ipcRenderer.send('aisling:language:set', language),
  openDesktopMenu: () => ipcRenderer.send('aisling:desktop-menu'),
  resizeDesktop: (width, height) => ipcRenderer.send('aisling:desktop-size', width, height),
  setDragging: enabled => ipcRenderer.send('aisling:desktop-drag', enabled),
  onCursor: callback => {
    const listener = (_event, x, y) => callback(x, y)
    ipcRenderer.on('aisling:cursor', listener)
    return () => ipcRenderer.removeListener('aisling:cursor', listener)
  },
  onDesktopPointer: callback => {
    const listener = (_event, kind) => callback(kind)
    ipcRenderer.on('aisling:desktop-pointer', listener)
    return () => ipcRenderer.removeListener('aisling:desktop-pointer', listener)
  },
  onModeChange: callback => {
    const listener = (_event, mode) => callback(mode)
    ipcRenderer.on('aisling:mode', listener)
    return () => ipcRenderer.removeListener('aisling:mode', listener)
  },
  setDesktopAwareness: enabled => ipcRenderer.invoke('aisling:desktop-awareness:set', enabled),
  readDesktopContext: () => ipcRenderer.invoke('aisling:desktop-awareness:read'),
  observeDesktopWindow: (requestId, page, image) => ipcRenderer.invoke('aisling:desktop-awareness:read', { requestId, page, image }),
  onDesktopAwarenessStatus: callback => {
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('aisling:desktop-awareness:status', listener)
    return () => ipcRenderer.removeListener('aisling:desktop-awareness:status', listener)
  },
  setDesktopVisual: enabled => ipcRenderer.invoke('aisling:desktop-visual:set', enabled),
  readDesktopVisual: (...args) => ipcRenderer.invoke('aisling:desktop-visual:read', ...args),
  setDesktopEvidence: enabled => ipcRenderer.invoke('aisling:desktop-evidence:grant', enabled),
  readDesktopWindow: stamp => ipcRenderer.invoke('aisling:desktop-evidence:read', stamp),
  selectDesktopAttention: (id, input) => ipcRenderer.invoke('aisling:desktop-attention:select', id, input),
  cancelDesktopAttention: id => ipcRenderer.invoke('aisling:desktop-attention:cancel', id),
  desktopDiagnostics: {
    enabled: process.argv.includes('--aisling-desktop-diagnostics'),
  },
  recordDesktopDiagnostic: record => {
    if (process.argv.includes('--aisling-desktop-diagnostics'))
      ipcRenderer.send('aisling:desktop-awareness:diagnostic', record)
  },
  judgeEmotion: conversation => ipcRenderer.invoke('aisling:emotion:judge', conversation),
  storage: {
    getItem: key => {const value=ipcRenderer.sendSync('aisling:storage:get',key);if(value?.storageError)throw new Error('Memory storage unavailable');return value},
    setItem: (key, value) => ipcRenderer.sendSync('aisling:storage:set', key, value),
  },
})
