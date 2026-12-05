const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { assertPreparedWorkerSource, localWorkerResources } = require('../apps/stage-desktop/memory-database/client.cjs')

async function snapshotWorker(destination) {
  const lock = `${localWorkerResources}.update.lock`
  const deadline = Date.now() + 15_000
  let handle
  while (handle === undefined) {
    try { handle = fs.openSync(lock, 'wx') }
    catch (error) {
      if (error.code !== 'EEXIST' || Date.now() >= deadline) throw error
      await delay(50)
    }
  }
  try {
    assertPreparedWorkerSource(localWorkerResources)
    const entries = ['runtime', 'node_modules', 'adapter.cjs', 'protocol.cjs', 'worker.cjs', 'note-v1.cjs',
      'erasure.cjs', 'obsidian-mirror.cjs', 'package.json', 'package-lock.json']
    if (fs.existsSync(path.join(localWorkerResources, '.lbdb'))) entries.push('.lbdb')
    fs.mkdirSync(destination)
    for (const entry of entries) {
      fs.cpSync(path.join(localWorkerResources, entry), path.join(destination, entry), { recursive: true, filter(source) {
        if (fs.lstatSync(source).isSymbolicLink()) throw new Error(`Worker snapshot contains a link: ${source}`)
        return true
      } })
    }
    assertPreparedWorkerSource(destination)
  } finally {
    fs.closeSync(handle)
    fs.unlinkSync(lock)
  }
}

async function main() {
  const parent = fs.realpathSync(tmpdir())
  const run = fs.mkdtempSync(path.join(parent, 'aisling-desktop-test-'))
  try {
    const resources = path.join(run, 'memory-database')
    await snapshotWorker(resources)
    const files = process.argv.slice(2)
    if (files.length === 0) files.push('apps/stage-desktop/*.test.cjs', 'scripts/*.test.cjs')
    // Electron fixtures use a fixed loopback origin. Separate history-only runs have no listener there.
    const args = ['--test', '--test-concurrency=1', '--test-reporter=spec', '--', ...files]
    const node = path.join(resources, 'runtime', 'node.exe')
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(AISLING_|ELECTRON_RUN_AS_NODE$)|API_KEY$/i.test(name)))
    env.AISLING_MEMORY_DB_P0_TEST_RESOURCES = resources
    console.log(JSON.stringify({ node, args, resources }))
    const result = spawnSync(node, args, { cwd: path.resolve(__dirname, '..'), env, stdio: 'inherit' })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
    if (result.signal) console.error(`Desktop tests exited on ${result.signal}`)
  } finally {
    const resolved = fs.realpathSync(run)
    if (path.dirname(resolved) !== parent || !path.basename(resolved).startsWith('aisling-desktop-test-'))
      throw new Error(`Unexpected Desktop test directory: ${resolved}`)
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
