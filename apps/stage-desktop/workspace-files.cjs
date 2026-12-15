const fs = require('node:fs')
const path = require('node:path')

const MAX_LIST_ENTRIES = 60
const MAX_LIST_DEPTH = 2
const MAX_READ_BYTES = 8192
const MAX_READ_LINES = 120

const DENIED_DIR_NAMES = new Set(['.git', 'node_modules', '.local', '.hg', '.svn'])
const DENIED_FILE_PATTERN = /^(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*|aisling-store\.json|.*(?:secret|credential|password|private.?key).*|\..*token.*)$|\.(?:pem|key|p12|pfx|jks|keystore)$/iu
const INLINE_SECRET_PATTERN = /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{8,}\b|\bghp_[A-Za-z0-9]{20,}\b|\bAIza[0-9A-Za-z_-]{20,}\b|((?:api[_-]?key|access[_-]?token|secret[_-]?key|password|passwd|private[_-]?key)\s*[:=]\s*['"]?)[^\s'"`,;]{6,})/giu

function redactSecrets(line) {
  return line.replace(INLINE_SECRET_PATTERN, (match, prefix) => prefix ? `${prefix}[redacted-secret]` : '[redacted-secret]')
}

function isDeniedSegment(name, isDir) {
  if (!name || name === '.' || name === '..') return true
  if (isDir && DENIED_DIR_NAMES.has(name.toLowerCase())) return true
  if (!isDir && DENIED_FILE_PATTERN.test(name)) return true
  return false
}

function withinRoot(canonicalRoot, candidateRealPath) {
  const normRoot = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot
  const normTarget = process.platform === 'win32' ? candidateRealPath.toLowerCase() : candidateRealPath
  return normTarget === normRoot || normTarget.startsWith(normRoot + path.sep)
}

/**
 * Strictly read-only, fail-closed workspace file reader owned by Electron Main.
 * Never allows writes, deletes, command execution, path traversal, or sensitive/binary file reads.
 */
function createWorkspaceReader(initialRoot = null) {
  let canonicalRoot = null

  function setRoot(dir) {
    if (dir === null || dir === undefined || dir === '') {
      canonicalRoot = null
      return status()
    }
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
      throw new Error('invalid-workspace-root')
    }
    const real = fs.realpathSync(dir)
    if (!fs.statSync(real).isDirectory()) {
      throw new Error('workspace-root-not-directory')
    }
    canonicalRoot = real
    return status()
  }

  function status() {
    return canonicalRoot
      ? { enabled: true, rootName: path.basename(canonicalRoot) }
      : { enabled: false }
  }

  function resolveSafePath(relPath, expectDir) {
    if (!canonicalRoot) return { error: 'workspace-disabled' }
    const raw = typeof relPath === 'string' ? relPath.trim() : ''
    if (raw.includes('\0') || path.isAbsolute(raw)) return { error: 'path-outside-workspace' }
    const joined = path.resolve(canonicalRoot, raw || '.')
    if (!withinRoot(canonicalRoot, joined)) return { error: 'path-outside-workspace' }
    const relative = path.relative(canonicalRoot, joined)
    if (relative.startsWith('..') || path.isAbsolute(relative)) return { error: 'path-outside-workspace' }
    if (relative) {
      const segments = relative.split(path.sep)
      for (let i = 0; i < segments.length; i++) {
        const isLast = i === segments.length - 1
        if (isDeniedSegment(segments[i], isLast ? expectDir : true)) {
          return { error: 'denied-sensitive' }
        }
      }
    }
    let real
    try { real = fs.realpathSync(joined) }
    catch { return { error: 'not-found' } }
    if (!withinRoot(canonicalRoot, real)) return { error: 'path-outside-workspace' }
    const stat = fs.statSync(real)
    if (expectDir && !stat.isDirectory()) return { error: 'not-a-directory' }
    if (!expectDir && !stat.isFile()) return { error: 'not-a-file' }
    return { real, relative: relative.replace(/\\/g, '/') || '.' }
  }

  function list(subpath = '') {
    const resolved = resolveSafePath(subpath, true)
    if (resolved.error) return { ok: false, error: resolved.error }
    const entries = []
    let truncated = false

    function walk(dirReal, relPrefix, depth) {
      if (entries.length >= MAX_LIST_ENTRIES) { truncated = true; return }
      let items
      try { items = fs.readdirSync(dirReal, { withFileTypes: true }) }
      catch { return }
      items.sort((a, b) => a.name.localeCompare(b.name))
      for (const item of items) {
        if (entries.length >= MAX_LIST_ENTRIES) { truncated = true; return }
        const isDir = item.isDirectory()
        const isFile = item.isFile()
        if (!isDir && !isFile) continue // skip symlinks/sockets/fifos
        if (isDeniedSegment(item.name, isDir)) continue
        const childRel = relPrefix ? `${relPrefix}/${item.name}` : item.name
        entries.push({ path: childRel, kind: isDir ? 'dir' : 'file' })
        if (isDir && depth < MAX_LIST_DEPTH) {
          walk(path.join(dirReal, item.name), childRel, depth + 1)
        }
      }
    }

    walk(resolved.real, resolved.relative === '.' ? '' : resolved.relative, 1)
    return { ok: true, rootName: path.basename(canonicalRoot), basePath: resolved.relative, entries, truncated }
  }

  function read(filePath, startLine = 1, maxLines = 80) {
    if (typeof filePath !== 'string' || !filePath.trim()) return { ok: false, error: 'invalid-path' }
    const resolved = resolveSafePath(filePath, false)
    if (resolved.error) return { ok: false, error: resolved.error }
    const start = Number.isInteger(startLine) && startLine >= 1 ? startLine : 1
    const limit = Number.isInteger(maxLines) && maxLines >= 1 ? Math.min(maxLines, MAX_READ_LINES) : 80

    const fd = fs.openSync(resolved.real, 'r')
    let buf
    let statSize = 0
    try {
      statSize = fs.fstatSync(fd).size
      const probeLen = Math.min(statSize, 4096)
      const probe = Buffer.alloc(probeLen)
      fs.readSync(fd, probe, 0, probeLen, 0)
      if (probe.includes(0)) return { ok: false, error: 'binary-file' }
      const readLen = Math.min(statSize, 65536)
      buf = Buffer.alloc(readLen)
      fs.readSync(fd, buf, 0, readLen, 0)
    } finally {
      fs.closeSync(fd)
    }

    const allLines = buf.toString('utf8').split(/\r?\n/u)
    const slice = allLines.slice(start - 1, start - 1 + limit)
    let text = ''
    let emitted = 0
    let truncated = statSize > 65536 || (start - 1 + slice.length) < allLines.length
    for (let i = 0; i < slice.length; i++) {
      const formatted = `${start + i}: ${redactSecrets(slice[i])}`
      if (Buffer.byteLength(text + (text ? '\n' : '') + formatted, 'utf8') > MAX_READ_BYTES) {
        truncated = true
        break
      }
      text += (text ? '\n' : '') + formatted
      emitted++
    }
    return {
      ok: true,
      path: resolved.relative,
      startLine: start,
      endLine: emitted ? start + emitted - 1 : start,
      totalLinesApprox: allLines.length,
      truncated,
      content: text,
    }
  }

  if (initialRoot) {
    try { setRoot(initialRoot) } catch { canonicalRoot = null }
  }

  return { status, setRoot, list, read }
}

module.exports = { createWorkspaceReader }
