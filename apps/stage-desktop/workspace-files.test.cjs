const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createWorkspaceReader } = require('./workspace-files.cjs')

describe('P3-B / P3.1 read-only workspace reader security and bounds', () => {
  it('fails closed when no workspace root is configured and after revocation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisling-ws-revoke-'))
    try {
      fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n')
      const reader = createWorkspaceReader()
      assert.deepEqual(reader.status(), { enabled: false })
      assert.deepEqual(reader.list(), { ok: false, error: 'workspace-disabled' })
      assert.deepEqual(reader.read('README.md'), { ok: false, error: 'workspace-disabled' })

      assert.equal(reader.setRoot(dir).enabled, true)
      assert.equal(reader.read('README.md').ok, true)

      assert.deepEqual(reader.setRoot(null), { enabled: false })
      assert.deepEqual(reader.list(), { ok: false, error: 'workspace-disabled' })
      assert.deepEqual(reader.read('README.md'), { ok: false, error: 'workspace-disabled' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('blocks Windows path traversal, Junction escape, sensitive filenames, and binary files', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aisling-ws-parent-'))
    const dir = path.join(parent, 'workspace')
    const outside = path.join(parent, 'outside')
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.mkdirSync(path.join(dir, '.git'))
      fs.mkdirSync(path.join(dir, 'node_modules'))
      fs.mkdirSync(outside, { recursive: true })
      fs.writeFileSync(path.join(outside, 'escape.txt'), 'OUTSIDE_SECRET_DATA\n')
      fs.writeFileSync(path.join(dir, 'README.md'), '# Sample Workspace\nLine two\n')
      fs.writeFileSync(path.join(dir, 'src', 'config.ts'), 'export const TIMEOUT_MS = 3500\n')
      fs.writeFileSync(path.join(dir, '.env'), 'API_KEY=super-secret-value\n')
      fs.writeFileSync(path.join(dir, 'private.key'), '-----BEGIN PRIVATE KEY-----')
      fs.writeFileSync(path.join(dir, 'aisling-store.json'), '{"secret":"no"}')
      fs.writeFileSync(path.join(dir, '.git', 'config'), '[core]')
      fs.writeFileSync(path.join(dir, 'node_modules', 'pkg.js'), 'module.exports = 1')
      fs.writeFileSync(path.join(dir, 'image.bin'), Buffer.from([0x89, 0x50, 0x00, 0x47]))

      // Create a Windows directory junction pointing outside the workspace root
      const junctionPath = path.join(dir, 'escaped-junction')
      fs.symlinkSync(outside, junctionPath, 'junction')

      const reader = createWorkspaceReader(dir)
      const listed = reader.list()
      assert.equal(listed.ok, true)
      const paths = listed.entries.map(e => e.path)
      assert.ok(paths.includes('README.md'))
      assert.ok(paths.includes('src/config.ts'))
      assert.ok(!paths.some(p => p.includes('escaped-junction') || p.includes('.env') || p.includes('private.key') || p.includes('aisling-store.json') || p.includes('.git') || p.includes('node_modules')))

      // Junction escape must be blocked by canonical realpath containment
      assert.equal(reader.read('escaped-junction/escape.txt').error, 'path-outside-workspace')
      assert.equal(reader.list('escaped-junction').error, 'path-outside-workspace')

      // Traversal, absolute, UNC, sensitive filenames, and binaries
      assert.equal(reader.read('..\\outside\\escape.txt').error, 'path-outside-workspace')
      assert.equal(reader.read('../outside/escape.txt').error, 'path-outside-workspace')
      assert.equal(reader.read(path.join(outside, 'escape.txt')).error, 'path-outside-workspace')
      assert.equal(reader.read('\\\\localhost\\c$\\Windows\\win.ini').error, 'path-outside-workspace')
      assert.equal(reader.read('.env').error, 'denied-sensitive')
      assert.equal(reader.read('private.key').error, 'denied-sensitive')
      assert.equal(reader.read('aisling-store.json').error, 'denied-sensitive')
      assert.equal(reader.read('.git/config').error, 'denied-sensitive')
      assert.equal(reader.read('image.bin').error, 'binary-file')
    } finally {
      fs.rmSync(parent, { recursive: true, force: true })
    }
  })

  it('redacts inline secrets in ordinary text files and bounds huge files strictly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisling-ws-content-'))
    try {
      fs.writeFileSync(path.join(dir, 'notes.txt'), [
        'Normal project note about latency.',
        'openai_key = sk-live-9876543210abcdef',
        'api_key: "my_super_secret_token_value"',
        'password=hunter2secret',
      ].join('\n'))

      // Create a 200KB huge file with 2500 lines
      const hugeLines = Array.from({ length: 2500 }, (_, i) => `line-${i + 1}: ` + 'x'.repeat(80))
      fs.writeFileSync(path.join(dir, 'huge.log'), hugeLines.join('\n'))

      const reader = createWorkspaceReader(dir)
      const notes = reader.read('notes.txt', 1, 20)
      assert.equal(notes.ok, true)
      assert.ok(notes.content.includes('Normal project note about latency.'))
      assert.ok(!notes.content.includes('sk-live-9876543210abcdef'))
      assert.ok(!notes.content.includes('my_super_secret_token_value'))
      assert.ok(!notes.content.includes('hunter2secret'))
      assert.ok(notes.content.includes('[redacted-secret]'))

      const huge = reader.read('huge.log', 1, 500)
      assert.equal(huge.ok, true)
      assert.equal(huge.truncated, true)
      assert.ok(Buffer.byteLength(huge.content, 'utf8') <= 8192)
      assert.ok(huge.endLine - huge.startLine + 1 <= 120)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
