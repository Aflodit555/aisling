const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

function fixture(onConfigSaved) {
  const file = path.join('user-data', 'aisling-store.json'), files = new Map(), handlers = new Map()
  let failWrite = false, failRead = false
  const module = { exports: {} }
  vm.runInNewContext(readFileSync(path.join(__dirname, 'desktop-store.cjs'), 'utf8'), {
    module, require: name => name === 'electron'
      ? { app: { getPath: () => 'user-data' }, ipcMain: { on: (channel, handler) => handlers.set(channel, handler) } }
      : name === 'node:fs' ? {
        mkdirSync() {},
        readFileSync: target => {
          if (failRead) throw Object.assign(new Error('private path'), { code: 'EACCES' })
          if (!files.has(target)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
          return files.get(target)
        },
        writeFileSync: (target, text) => {
          files.set(target, failWrite ? 'partial' : text)
          if (failWrite) throw Object.assign(new Error('private path'), { code: 'ENOSPC' })
        },
        renameSync: (source, target) => { files.set(target, files.get(source)); files.delete(source) },
        unlinkSync: target => { files.delete(target) },
      } : require(name),
  })
  module.exports.registerStorageIpc(event => event.trusted, onConfigSaved)
  return { files, file, handlers, api:module.exports,setFailWrite: value => { failWrite = value }, setFailRead: value => { failRead = value },
    invoke(channel, ...args) { return this.invokeFrom(true, channel, ...args) },
    invokeFrom(trusted, channel, ...args) {
      let response, answered = false
      const event = { trusted }
      // Electron sendSync observes the first reply, not the handler's last assignment.
      Object.defineProperty(event, 'returnValue', { set(value) { if (!answered) { response = value; answered = true } } })
      handlers.get(channel)(event, ...args)
      return response
    } }
}

test('acknowledges the committed configuration even when its post-write notification fails', () => {
  const f = fixture(() => { throw new Error('synthetic notification failure') })
  const config = '{"desktopAwareness":{"enabled":true}}'
  assert.equal(f.invoke('aisling:storage:set', 'aisling.config.v1', config), true)
  assert.equal(f.invoke('aisling:storage:get', 'aisling.config.v1'), config)
})

test('source deletion prunes archived candidates and generated text while retaining unrelated origins',()=>{
  const f=fixture(), file=path.join('user-data','aisling-reflections.v1.json')
  const message={role:'user',content:'synthetic private report'}
  const digest=require('node:crypto').createHash('sha256').update(JSON.stringify(message)).digest('hex')
  const ref=id=>({sessionId:id,messageIndex:0,digest})
  const state={version:1,progress:[],reflections:['a','b'].map(id=>({id,content:id+' private',sourceRefs:[ref(id==='a'?'a':'common')],relatedReflectionIds:[]})),
    batches:['a','b'].map(id=>({id,sourceRefs:id==='a'?[ref('a'),ref('common')]:[ref('common')],reflectionIds:[id],organization:{version:1,items:[],settled:true}}))}
  f.files.set(file,JSON.stringify(state))
  f.api.configureMemoryLifecycle({
    beforeConversationChange:(old,next)=>{assert(JSON.parse(old['aisling.conversations.v1']).sessions.some(s=>s.id==='a'));f.files.set(file,JSON.stringify(require('./memory-lifecycle.cjs').pruneReflections(state,next).state))},
    sanitizedData:v=>v,
  })
  f.files.set(f.file,JSON.stringify({'aisling.conversations.v1':JSON.stringify({sessions:[{id:'a',messages:[message]},{id:'common',messages:[message]}]})}))
  assert.equal(f.invoke('aisling:storage:set','aisling.conversations.v1',JSON.stringify({sessions:[{id:'common',messages:[message]}]})),true)
  const remaining=JSON.parse(f.files.get(file))
  assert.deepEqual(remaining.reflections.map(r=>r.id),['b'])
  assert.deepEqual(remaining.batches.map(b=>b.id),['b'])
  assert(!f.files.get(file).includes('a private'))
})

test('failed desktop write returns a result and preserves all previously durable keys', () => {
  const f = fixture(), old = JSON.stringify({ 'aisling.conversations.v1': 'old history', 'aisling.config.v1': 'old config' })
  f.files.set(f.file, old); f.setFailWrite(true)
  assert.equal(f.invoke('aisling:storage:set', 'aisling.conversations.v1', 'new history'), false)
  assert.equal(f.files.get(f.file), old)
  assert.equal(f.files.size, 1)
  f.setFailWrite(false)
  assert.equal(f.invoke('aisling:storage:set', 'aisling.conversations.v1', 'new history'), true)
  assert.deepEqual(JSON.parse(f.files.get(f.file)), { 'aisling.conversations.v1': 'new history', 'aisling.config.v1': 'old config' })
})

test('storage rejects untrusted senders and no Reflection IPC is registered', () => {
  const f = fixture()
  f.setFailRead(true)
  assert.equal(f.invokeFrom(false, 'aisling:storage:get', 'aisling.config.v1'), null)
  assert.equal(f.invokeFrom(false, 'aisling:storage:set', 'aisling.config.v1', '{}'), false)
  assert.equal(f.handlers.has('aisling:reflections:read'), false)
  assert.equal(f.handlers.has('aisling:reflections:write'), false)
  assert.equal(f.files.size, 0)
})

test('unreadable or corrupt desktop storage cannot be replaced by an empty fallback', () => {
  const f = fixture(), old = JSON.stringify({ 'aisling.config.v1': 'preserve' })
  f.files.set(f.file, old); f.setFailRead(true)
  assert.equal(f.invoke('aisling:storage:set', 'aisling.conversations.v1', 'new'), false)
  assert.equal(f.files.get(f.file), old)
  f.setFailRead(false); f.files.set(f.file, '{invalid')
  assert.equal(f.invoke('aisling:storage:set', 'aisling.conversations.v1', 'new'), false)
  assert.equal(f.files.get(f.file), '{invalid')
})

test('preload preserves the desktop write result without paths or content', () => {
  let bridge, response = false
  vm.runInNewContext(readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
    process: { argv: [] }, require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value } },
      ipcRenderer: { sendSync: () => response } }),
  })
  assert.equal(bridge.storage.setItem('key', 'private content'), false)
  response = true; assert.doesNotThrow(() => bridge.storage.setItem('key', 'value'))
  response = null; assert.equal(bridge.storage.getItem('key'), null)
  response = 'stored'; assert.equal(bridge.storage.getItem('key'), 'stored')
})
