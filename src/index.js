// dsh-move-session - host half.
//
// Moves one stored session to another directory: the session log moves into the
// project directory of the target path, its persisted header cwd is rewritten,
// the projection cache identity follows, and the workspace registry membership
// is transferred with the public attach/detach calls.
//
// The moves run behind loopback-only JSON routes; the browser half calls them
// from the session row menu. Every rewrite is preceded by a full backup, and a
// failure after the directory moved is rolled back before the error is returned.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'

const ROUTE_PREFIX = '/dsh-move-session'
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const BACKUP_ROOT = '.dsh-move-session-backup'
const moveChains = new Map()
const MAX_BODY_BYTES = 1024 * 1024

function httpError(status, code, message) {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export function isInsidePath(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

function dshHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return configured
  return path.join(os.homedir(), '.dsh')
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        // Stop collecting, drain the rest so the 413 response can still be
        // delivered, and fail this request.
        req.removeAllListeners('data')
        req.resume()
        reject(httpError(413, 'too-large', 'request body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function readJsonBody(req) {
  const raw = await readBody(req)
  if (raw === '') return {}
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw httpError(400, 'invalid', 'malformed JSON body')
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'invalid', 'JSON body must be an object')
  }
  return value
}

function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false
  return address === '::1' || address === '127.0.0.1'
    || address.startsWith('127.') || address === '::ffff:127.0.0.1'
}

function isLocalHostHeader(host) {
  if (typeof host !== 'string') return false
  const name = host.replace(/:\d+$/, '')
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}

/**
 * Ask the composition's connection service for its rejection first: its
 * Host/Origin fence and browser authentication (the DSH login cookie) gate the
 * request before anything else runs. Compositions without that service fall
 * back to the local fence below.
 */
function admitRequest(ctx, req, res) {
  const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
  if (!connection || typeof connection.requestRejection !== 'function') return true
  const rejection = connection.requestRejection(req)
  if (rejection === undefined) return true
  res.statusCode = rejection
  res.end()
  return false
}

function guard(req, res) {
  if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
    sendJson(res, 403, { ok: false, code: 'forbidden', error: 'loopback only' })
    return false
  }
  if (!isLocalHostHeader(req.headers.host)) {
    sendJson(res, 403, { ok: false, code: 'forbidden', error: 'unexpected host' })
    return false
  }
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    let originHost = null
    try { originHost = new URL(origin).host } catch { originHost = null }
    if (originHost !== req.headers.host) {
      sendJson(res, 403, { ok: false, code: 'forbidden', error: 'cross-origin request' })
      return false
    }
  }
  return true
}

// Mirrors the persistence backend's readable project directory key
// (dsh-session-persistence-jsonl: projectKey). Separators collapse to `-`;
// other unsafe code units keep the `~XXXX` escape.
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw httpError(400, 'invalid', 'empty directory')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

async function canonicalDirectory(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') throw httpError(400, 'invalid', 'directory required')
  if (!path.isAbsolute(raw)) throw httpError(400, 'invalid', 'directory must be absolute')
  let canonical
  try {
    canonical = await fs.promises.realpath(raw)
  } catch {
    throw httpError(400, 'missing', `directory does not exist: ${raw}`)
  }
  const stat = await fs.promises.stat(canonical)
  if (!stat.isDirectory()) throw httpError(400, 'not-a-directory', `not a directory: ${raw}`)
  return canonical
}

async function canonicalOrSelf(raw) {
  try { return await fs.promises.realpath(raw) } catch { return path.resolve(raw) }
}

function scanFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    if (!buffer.subarray(offset, offset + 4).equals(ZSTD_MAGIC)) {
      throw httpError(500, 'corrupt', `bad zstd frame at byte ${offset}`)
    }
    let cursor = offset + 4
    const descriptor = buffer[cursor]
    cursor += 1
    const fcsFlag = descriptor >> 6
    const singleSegment = (descriptor >> 5) & 1
    const checksum = (descriptor >> 2) & 1
    const dictFlag = descriptor & 3
    if (!singleSegment) cursor += 1
    cursor += [0, 1, 2, 4][dictFlag]
    cursor += fcsFlag === 0 ? (singleSegment ? 1 : 0) : [0, 2, 4, 8][fcsFlag]
    for (;;) {
      if (cursor + 3 > buffer.length) throw httpError(500, 'corrupt', 'truncated zstd block header')
      const header = buffer[cursor] | (buffer[cursor + 1] << 8) | (buffer[cursor + 2] << 16)
      cursor += 3
      const last = header & 1
      const type = (header >> 1) & 3
      const size = header >> 3
      cursor += type === 1 ? 1 : size
      if (last) break
    }
    if (checksum) cursor += 4
    frames.push([offset, cursor])
    offset = cursor
  }
  return frames
}

function requireZstd() {
  if (typeof zlib.zstdCompressSync !== 'function' || typeof zlib.zstdDecompressSync !== 'function') {
    throw httpError(500, 'unsupported', 'this Node.js build has no zstd support (Node 22.15+ or 23.8+ is required)')
  }
}

function decodeRecords(file) {
  requireZstd()
  const buffer = fs.readFileSync(file)
  if (!file.endsWith('.zstd')) {
    return buffer.toString('utf8').split('\n').filter((line) => line.length > 0)
  }
  const lines = []
  for (const [start, end] of scanFrames(buffer)) {
    for (const line of zlib.zstdDecompressSync(buffer.subarray(start, end)).toString('utf8').split('\n')) {
      if (line.length > 0) lines.push(line)
    }
  }
  return lines
}

function writeFileAtomic(file, buffer) {
  const tmp = file + '.tmp-' + process.pid
  try {
    fs.writeFileSync(tmp, buffer)
    const fd = fs.openSync(tmp, 'r+')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, file)
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* already renamed */ }
  }
}

export function patchHeaderCwd(file, expectedCwd, nextCwd) {
  const buffer = fs.readFileSync(file)
  const records = decodeRecords(file)
  if (records.length === 0) throw httpError(500, 'corrupt', 'empty session log')
  const header = JSON.parse(records[0])
  if (header.type !== 'session') throw httpError(500, 'corrupt', 'first record is not a session header')
  if (header.cwd !== expectedCwd) {
    throw httpError(409, 'conflict', `header cwd changed under us: ${header.cwd}`)
  }
  header.cwd = nextCwd

  let next
  if (!file.endsWith('.zstd')) {
    next = Buffer.from([JSON.stringify(header), ...records.slice(1)].join('\n') + '\n')
  } else {
    const frames = scanFrames(buffer)
    const firstText = zlib.zstdDecompressSync(buffer.subarray(frames[0][0], frames[0][1])).toString('utf8')
    const firstLines = firstText.split('\n').filter((line) => line.length > 0)
    if (firstLines.length !== 1) throw httpError(500, 'corrupt', 'first frame is not a single header record')
    next = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n')),
      buffer.subarray(frames[0][1]),
    ])
  }

  writeFileAtomic(file, next)

  const after = decodeRecords(file)
  if (after.length !== records.length) {
    throw httpError(500, 'corrupt', `record count changed: ${records.length} -> ${after.length}`)
  }
  const afterHeader = JSON.parse(after[0])
  if (afterHeader.cwd !== nextCwd) throw httpError(500, 'corrupt', 'header rewrite did not stick')
  return { records: after.length }
}

async function updateProjectionCache(ctx, sessionId, nextCwd) {
  // The cache service reads from the storage domain's in-memory table, so the
  // durable checkpoint must be rewritten through that table, not on disk.
  try {
    const cache = ctx.get('sessionProjectionCache')
    const table = cache && cache.table
    if (table && typeof table.update === 'function') {
      const record = typeof table.get === 'function' ? table.get(sessionId) : undefined
      if (record !== undefined) {
        await table.update(sessionId, (current) => ({
          ...current,
          identity: { ...current.identity, cwd: nextCwd },
          rows: current.rows && current.rows.workingDirectory
            ? { ...current.rows, workingDirectory: { ...current.rows.workingDirectory, val: nextCwd } }
            : current.rows,
        }))
        return 'domain'
      }
    }
  } catch { /* fall through to the file patch */ }
  return patchProjectionCache(sessionId, nextCwd) ? 'file' : 'none'
}

function patchProjectionCache(sessionId, nextCwd) {
  const file = path.join(dshHome(), 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
  if (!fs.existsSync(file)) return false
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (cache.record && cache.record.identity && typeof cache.record.identity.cwd === 'string') {
    cache.record.identity.cwd = nextCwd
  }
  const rows = cache.record && cache.record.rows
  if (rows && rows.workingDirectory && typeof rows.workingDirectory.val === 'string') {
    rows.workingDirectory.val = nextCwd
  }
  writeFileAtomic(file, Buffer.from(JSON.stringify(cache)))
  return true
}

async function findStoredSession(ctx, sessionId) {
  const persistence = ctx.get('sessionPersistence')
  if (!persistence || typeof persistence.list !== 'function') {
    throw httpError(503, 'unavailable', 'session persistence is unavailable')
  }
  const snapshots = await persistence.list()
  const matches = snapshots.filter((item) => item && item.header && item.header.id === sessionId)
  if (matches.length === 0) throw httpError(404, 'not-found', 'session not found')
  if (matches.length > 1) {
    const where = matches.map((item) => (item.location && item.location.path) || '?').join(', ')
    throw httpError(409, 'duplicate', `session id appears in ${matches.length} project directories: ${where}`)
  }
  const snapshot = matches[0]
  const location = snapshot.location && snapshot.location.path
  if (typeof location !== 'string') throw httpError(500, 'unavailable', 'session log path is unavailable')
  return { snapshot, logPath: location, header: snapshot.header }
}

function sessionIsRunning(agent, live) {
  try {
    if (agent) {
      if (agent.running === true) return true
      if (agent.status && agent.status.running === true) return true
    }
  } catch { /* fall through */ }
  try {
    const projections = live && live.projections
    if (projections && typeof projections.faceOf === 'function') {
      const boundary = projections.faceOf('turnBoundary').getSnapshot()
      if (boundary && boundary.openTurnStartSeq !== null && boundary.openTurnStartSeq !== undefined) return true
    }
  } catch { /* projection unavailable */ }
  return false
}

/** Stop live writers so the log can be rewritten; refuse a running turn. */
async function quiesce(ctx, sessionId) {
  const sessions = ctx.get('sessions')
  if (!sessions || typeof sessions.get !== 'function') return false
  const live = sessions.get(sessionId)
  if (live === undefined) return false

  const agents = ctx.get('agents')
  const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
  if (sessionIsRunning(agent, live)) {
    throw httpError(409, 'running', 'the session is running; stop it before moving')
  }

  try { if (typeof sessions.flush === 'function') await sessions.flush(live) } catch { /* the rewrite below is the authority */ }
  try {
    const store = sessions.store
    const entry = store && typeof store.get === 'function' ? store.get(sessionId) : undefined
    if (entry && typeof entry.detach === 'function') entry.detach()
  } catch { /* best effort */ }
  // The writer releases its file handle through the persistence retirement;
  // wait for that instead of guessing a fixed delay. Capped so a slow backend
  // cannot stall the request forever.
  const fallback = () => new Promise((resolve) => setTimeout(resolve, 250))
  try {
    const persistence = ctx.get('sessionPersistence')
    const retirement = persistence && persistence.retirements && typeof persistence.retirements.get === 'function'
      ? persistence.retirements.get(sessionId)
      : undefined
    if (retirement && typeof retirement.then === 'function') {
      await Promise.race([retirement.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))])
    } else {
      await fallback()
    }
  } catch {
    await fallback()
  }
  return true
}

async function attachTo(ctx, sessionId, directory) {
  const registry = ctx.get('workspaceRegistry')
  if (!registry) throw httpError(503, 'unavailable', 'workspace registry is unavailable')
  let workspace = await registry.resolveByPath(directory)
  if (workspace === undefined) workspace = await registry.create(directory)
  await workspace.attachSession(sessionId)
  return workspace
}

async function transferWorkspace(ctx, sessionId, target) {
  const registry = ctx.get('workspaceRegistry')
  if (!registry) throw httpError(503, 'unavailable', 'workspace registry is unavailable')

  for (const workspace of registry.list()) {
    if (!Array.isArray(workspace.sessionIds) || !workspace.sessionIds.includes(sessionId)) continue
    try { await workspace.detachSession(sessionId) } catch { /* keep going */ }
  }
  // The registry validates attach against its header index; drop the cached
  // header and canonical path so it re-reads the rewritten log.
  try { if (registry.headers && typeof registry.headers.delete === 'function') registry.headers.delete(sessionId) } catch { /* private */ }
  try { if (registry.sessionPaths && typeof registry.sessionPaths.delete === 'function') registry.sessionPaths.delete(sessionId) } catch { /* private */ }

  return attachTo(ctx, sessionId, target)
}

async function moveDirectory(from, to) {
  try {
    fs.renameSync(from, to)
  } catch (error) {
    if (!error || error.code !== 'EXDEV') throw error
    try {
      fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: true })
    } catch (copyError) {
      try { fs.rmSync(to, { recursive: true, force: true }) } catch { /* nothing to clean */ }
      throw copyError
    }
    fs.rmSync(from, { recursive: true, force: true })
  }
}

function backupSessionDir(dir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let target = path.join(dshHome(), BACKUP_ROOT, `${stamp}-${process.pid}`)
  let attempt = 0
  while (fs.existsSync(target)) {
    attempt += 1
    target = path.join(dshHome(), BACKUP_ROOT, `${stamp}-${process.pid}-${attempt}`)
  }
  fs.mkdirSync(target, { recursive: true })
  fs.cpSync(dir, path.join(target, path.basename(dir)), { recursive: true })
  return target
}

function withSessionLock(sessionId, task) {
  const previous = moveChains.get(sessionId) ?? Promise.resolve()
  const next = previous.then(task, task)
  const settled = next.catch(() => {})
  moveChains.set(sessionId, settled)
  void settled.finally(() => {
    if (moveChains.get(sessionId) === settled) moveChains.delete(sessionId)
  })
  return next
}

async function moveSession(ctx, sessionId, targetRaw) {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw httpError(400, 'invalid', 'invalid session id')
  }
  const target = await canonicalDirectory(targetRaw)
  const { header, logPath } = await findStoredSession(ctx, sessionId)
  const oldCwd = header.cwd
  if (typeof oldCwd !== 'string' || oldCwd === '') {
    throw httpError(409, 'no-cwd', 'the session has no stored working directory')
  }
  const oldCanonical = await canonicalOrSelf(oldCwd)
  if (oldCanonical === target) throw httpError(409, 'same', "the target is the session's current directory")
  if (isInsidePath(dshHome(), target)) {
    throw httpError(400, 'inside-data', 'the target folder is inside the DSH data directory')
  }

  const registry = ctx.get('workspaceRegistry')
  const previousWorkspace = registry
    ? registry.list().find((workspace) => Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId))
    : undefined

  const logDir = path.dirname(logPath)
  const projectRoot = path.dirname(path.dirname(logDir))
  const targetProject = path.join(projectRoot, projectKey(target))
  const targetDir = path.join(targetProject, path.basename(logDir))
  const sameDirectory = path.resolve(targetDir) === path.resolve(logDir)
  if (!sameDirectory && fs.existsSync(targetDir)) {
    throw httpError(409, 'conflict', `target session directory already exists: ${targetDir}`)
  }

  // Only a move that can actually run detaches the live session.
  const attached = await quiesce(ctx, sessionId)

  const movedLog = path.join(targetDir, path.basename(logPath))

  let moved = false
  let backup
  try {
    backup = backupSessionDir(logDir)
    if (!sameDirectory) {
      fs.mkdirSync(targetProject, { recursive: true })
      await moveDirectory(logDir, targetDir)
      moved = true
      try {
        const sourceProject = path.dirname(logDir)
        if (fs.readdirSync(sourceProject).length === 0) fs.rmdirSync(sourceProject)
      } catch { /* leave an empty project directory */ }
    }
    const patch = patchHeaderCwd(movedLog, oldCwd, target)
    const cache = await updateProjectionCache(ctx, sessionId, target)
    const workspace = await transferWorkspace(ctx, sessionId, target)
    return {
      workspace: { id: workspace.id, title: workspace.title, path: workspace.path },
      from: oldCwd,
      to: target,
      attached,
      cache,
      records: patch.records,
      backup,
      moved: movedLog,
    }
  } catch (error) {
    // Best-effort rollback so a failed move never leaves the log under a
    // directory whose header says otherwise.
    try {
      try { patchHeaderCwd(movedLog, target, oldCwd) } catch { /* header was never rewritten */ }
      if (moved) {
        await moveDirectory(targetDir, logDir)
        try { if (fs.readdirSync(targetProject).length === 0) fs.rmdirSync(targetProject) } catch { /* leave it */ }
      }
      try { await updateProjectionCache(ctx, sessionId, oldCwd) } catch { /* keep original error */ }
      if (registry && previousWorkspace) {
        try { await previousWorkspace.attachSession(sessionId) } catch { /* report original error */ }
      }
    } catch { /* keep the original error */ }
    throw error
  }
}

async function listDirectory(ctx, body) {
  let start
  if (typeof body.path === 'string' && body.path !== '') {
    start = await canonicalDirectory(body.path)
  } else if (typeof body.sessionId === 'string' && SESSION_ID_RE.test(body.sessionId)) {
    const { header } = await findStoredSession(ctx, body.sessionId)
    if (typeof header.cwd !== 'string' || header.cwd === '') {
      throw httpError(409, 'no-cwd', 'the session has no stored working directory')
    }
    start = await canonicalDirectory(header.cwd)
  } else {
    start = dshHome()
  }
  const entries = await fs.promises.readdir(start, { withFileTypes: true })
  const dirs = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.')) continue
    dirs.push({ name: entry.name, path: path.join(start, entry.name) })
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  const parent = path.dirname(start)
  return { path: start, parent: parent === start ? null : parent, dirs, home: dshHome() }
}

async function handleBrowse(ctx, req, res) {
  if (!admitRequest(ctx, req, res)) return
  if (!guard(req, res)) return
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method', error: 'POST only' })
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    const status = error && error.status ? error.status : 400
    return sendJson(res, status, { ok: false, code: (error && error.code) || 'invalid', error: String((error && error.message) || error) })
  }
  try {
    sendJson(res, 200, { ok: true, ...(await listDirectory(ctx, body)) })
  } catch (error) {
    const status = error && error.status ? error.status : 500
    sendJson(res, status, { ok: false, code: (error && error.code) || 'internal', error: String((error && error.message) || error) })
  }
}

async function handleMove(ctx, req, res) {
  if (!admitRequest(ctx, req, res)) return
  if (!guard(req, res)) return
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method', error: 'POST only' })
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    const status = error && error.status ? error.status : 400
    return sendJson(res, status, { ok: false, code: (error && error.code) || 'invalid', error: String((error && error.message) || error) })
  }
  try {
    const result = await withSessionLock(body.sessionId, () => moveSession(ctx, body.sessionId, body.targetDir))
    sendJson(res, 200, { ok: true, ...result })
  } catch (error) {
    const fsStatus = { ENOENT: 409, EEXIST: 409, EACCES: 403, EPERM: 403, ENOSPC: 507, EXDEV: 500, EISDIR: 500, ENOTDIR: 500 }
    const fsCode = error && typeof error.code === 'string' && Object.hasOwn(fsStatus, error.code)
    const status = error && error.status ? error.status : (fsCode ? fsStatus[error.code] : 500)
    sendJson(res, status, {
      ok: false,
      code: (error && error.code) || 'internal',
      error: fsCode ? `filesystem error (${error.code}): ${String((error && error.message) || error)}` : String((error && error.message) || error),
    })
  }
}

export function apply(ctx) {
  const mount = (webServer, fiber) => {
    fiber.effect(() => webServer.register({ kind: 'exact', path: `${ROUTE_PREFIX}/browse`, handler: (req, res) => handleBrowse(ctx, req, res) }))
    fiber.effect(() => webServer.register({ kind: 'exact', path: `${ROUTE_PREFIX}/move`, handler: (req, res) => handleMove(ctx, req, res) }))
  }
  const webServer = ctx.get('webServer')
  if (webServer) mount(webServer, ctx)
  else ctx.inject(['webServer'], (sub) => mount(sub.webServer, sub))
}
