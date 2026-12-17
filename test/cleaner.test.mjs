import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  assertSafeSessionId,
  deleteSessionsCleanly,
  listWorkspaceSessionsForCleanup,
} from '../lib/cleaner.js'

async function createTempEnv() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-clean-delete-test-'))
  const sessionsRoot = path.join(root, 'sessions')
  const storagesRoot = path.join(root, 'storages')
  const projCacheSessionsDir = path.join(storagesRoot, 'session_projcache', 'sessions')
  await fs.mkdir(sessionsRoot, { recursive: true })
  await fs.mkdir(projCacheSessionsDir, { recursive: true })
  return { root, sessionsRoot, storagesRoot, projCacheSessionsDir }
}

async function seedSessionFiles(env, projectName, sessionId) {
  const dir = path.join(env.sessionsRoot, projectName, sessionId)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'session.v4.jsonl.zstd'), 'dummy-log')
  await fs.writeFile(path.join(env.projCacheSessionsDir, `${sessionId}.json`), JSON.stringify({ rows: {} }))
  await fs.writeFile(path.join(env.projCacheSessionsDir, `${sessionId}.json.bak.12345`), '{}')
  return dir
}

function createMockCtx({ workspaces = [], archived = [], pinned = [], activeMap = {}, storedHeaders = [], liveSessions = [] } = {}) {
  const emitted = []
  const stopped = []
  const cacheMap = new Map()
  for (const h of storedHeaders) {
    cacheMap.set(h.id, { identity: { createdAt: h.createdAt || 1000 }, rows: { title: { val: `Title of ${h.id}` } } })
  }

  const wsEntities = workspaces.map((w) => ({
    id: w.id,
    title: w.title,
    path: w.path,
    record: { sessionIds: [...w.sessionIds] },
    get sessionIds() { return this.record.sessionIds },
    async detachSession(id) {
      this.record.sessionIds = this.record.sessionIds.filter((s) => s !== id)
    },
  }))

  const headersMap = new Map(storedHeaders.map((h) => [h.id, h]))
  const sessionPathsMap = new Map(storedHeaders.map((h) => [h.id, h.cwd || '/tmp']))

  const registry = {
    archivedSessionIds: [...archived],
    pinnedSessionIds: [...pinned],
    headers: headersMap,
    sessionPaths: sessionPathsMap,
    missingSessionPaths: new Set(),
    invalidSessionPaths: new Map(),
    list: () => wsEntities,
    get: (id) => wsEntities.find((w) => w.id === id),
    async unarchiveSession(id) {
      this.archivedSessionIds = this.archivedSessionIds.filter((s) => s !== id)
    },
    async unpinSession(id) {
      this.pinnedSessionIds = this.pinnedSessionIds.filter((s) => s !== id)
    },
  }

  const liveMap = new Map()
  const storeMap = new Map()
  for (const s of liveSessions) {
    liveMap.set(s.id, s)
    storeMap.set(s.id, {
      id: s.id,
      session: s,
      detach() {
        liveMap.delete(s.id)
        storeMap.delete(s.id)
      },
    })
  }

  const dirtyTimers = new Map()
  const projCache = {
    dirty: dirtyTimers,
    markClean(session) {
      const st = dirtyTimers.get(session)
      if (st?.timer) clearTimeout(st.timer)
      dirtyTimers.delete(session)
    },
    table: {
      get: (id) => cacheMap.get(id),
      async delete(id) {
        cacheMap.delete(id)
      },
    },
  }

  const persistence = {
    async list() {
      return storedHeaders.map((header) => ({ header }))
    },
    tracker: {
      openHandles: new Set(),
      pending: new Map(),
      writers: new Map(),
      closeCompletion: () => undefined,
    },
  }

  const services = {
    workspaceRegistry: registry,
    sessionProjectionCache: projCache,
    sessionPersistence: persistence,
    sessions: {
      store: storeMap,
      get: (id) => liveMap.get(id),
      list: () => [...liveMap.values()],
    },
    agents: {
      get: () => undefined,
    },
  }

  return {
    emitted,
    stopped,
    cacheMap,
    registry,
    projCache,
    ctx: {
      get: (key) => services[key],
      ...services,
      emit: (event, ...args) => emitted.push([event, ...args]),
      async waterfall(event, payload) {
        if (event === 'workspace/session-activity') {
          return activeMap[payload.sessionId] || []
        }
        return []
      },
      async parallel(event, payload) {
        if (event === 'workspace/session-stop') {
          stopped.push(payload.sessionId)
        }
      },
    },
  }
}

test('assertSafeSessionId rejects path traversal and invalid ids', () => {
  assert.equal(assertSafeSessionId('session-abc-123_4.5'), 'session-abc-123_4.5')
  assert.throws(() => assertSafeSessionId('../etc/passwd'))
  assert.throws(() => assertSafeSessionId('a/b'))
  assert.throws(() => assertSafeSessionId('a\\b'))
  assert.throws(() => assertSafeSessionId(''))
  assert.throws(() => assertSafeSessionId('..'))
})

test('deleteSessionsCleanly removes logs, empty project dir, projcache, bak files, and workspace refs', async () => {
  const env = await createTempEnv()
  try {
    const sid = 'session-1111'
    await seedSessionFiles(env, '--C-Users-Test-proj--', sid)

    const mock = createMockCtx({
      workspaces: [{ id: 'ws-1', title: 'proj', path: 'C:\\Users\\Test\\proj', sessionIds: [sid] }],
      archived: [sid],
      pinned: [sid],
      storedHeaders: [{ id: sid, cwd: 'C:\\Users\\Test\\proj', createdAt: 1700000000000 }],
    })

    const res = await deleteSessionsCleanly(mock.ctx, [sid], { storageOverrides: env })
    assert.equal(res.ok, true)
    assert.deepEqual(res.deletedSessionIds, [sid])
    assert.deepEqual(res.detachedFromWorkspaces, ['ws-1'])
    assert.equal(res.removedSessionDirs.length, 1)
    assert.equal(res.removedEmptyProjectDirs.length, 1)
    assert.equal(res.removedCacheFiles.length, 2) // .json + .json.bak.12345
    assert.deepEqual(res.leftovers, [])

    // Registry & memory cleaned
    assert.deepEqual(mock.registry.get('ws-1').sessionIds, [])
    assert.deepEqual(mock.registry.archivedSessionIds, [])
    assert.deepEqual(mock.registry.pinnedSessionIds, [])
    assert.equal(mock.registry.headers.has(sid), false)
    assert.equal(mock.cacheMap.has(sid), false)
    assert.ok(mock.emitted.some(([ev, id]) => ev === 'api-session/removed' && id === sid))

    // Disk verified clean
    const remainingProjects = await fs.readdir(env.sessionsRoot)
    assert.deepEqual(remainingProjects, [])
    const remainingCache = await fs.readdir(env.projCacheSessionsDir)
    assert.deepEqual(remainingCache, [])
  } finally {
    await fs.rm(env.root, { recursive: true, force: true })
  }
})

test('deleteSessionsCleanly cascades child subagent sessions', async () => {
  const env = await createTempEnv()
  try {
    const parentId = 'session-parent'
    const childId = 'session-child'
    await seedSessionFiles(env, '--proj--', parentId)
    await seedSessionFiles(env, '--proj--', childId)

    const mock = createMockCtx({
      workspaces: [{ id: 'ws-1', title: 'proj', path: '/proj', sessionIds: [parentId] }],
      storedHeaders: [
        { id: parentId, cwd: '/proj', createdAt: 1000 },
        { id: childId, cwd: '/proj', parentSessionId: parentId, createdAt: 2000 },
      ],
    })

    const res = await deleteSessionsCleanly(mock.ctx, [parentId], {
      cascadeChildren: true,
      storageOverrides: env,
    })

    assert.equal(res.ok, true)
    assert.deepEqual(res.cascadedChildIds, [childId])
    assert.deepEqual(res.deletedSessionIds, [childId, parentId])
    assert.deepEqual(res.leftovers, [])
  } finally {
    await fs.rm(env.root, { recursive: true, force: true })
  }
})

test('deleteSessionsCleanly refuses active session unless force=true', async () => {
  const env = await createTempEnv()
  try {
    const sid = 'session-running'
    await seedSessionFiles(env, '--proj--', sid)

    const mock = createMockCtx({
      workspaces: [{ id: 'ws-1', title: 'proj', path: '/proj', sessionIds: [sid] }],
      activeMap: { [sid]: [{ kind: 'turn' }] },
      storedHeaders: [{ id: sid, cwd: '/proj', createdAt: 1000 }],
    })

    const blocked = await deleteSessionsCleanly(mock.ctx, [sid], {
      force: false,
      storageOverrides: env,
    })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'SESSION_ACTIVE')
    assert.equal(mock.registry.get('ws-1').sessionIds.length, 1)

    const forced = await deleteSessionsCleanly(mock.ctx, [sid], {
      force: true,
      storageOverrides: env,
    })
    assert.equal(forced.ok, true)
    assert.deepEqual(mock.stopped, [sid])
    assert.deepEqual(forced.leftovers, [])
  } finally {
    await fs.rm(env.root, { recursive: true, force: true })
  }
})

test('listWorkspaceSessionsForCleanup includes archived sessions and metadata', async () => {
  const mock = createMockCtx({
    workspaces: [{ id: 'ws-1', title: 'my-ws', path: '/ws', sessionIds: ['s-1', 's-2'] }],
    archived: ['s-2'],
    pinned: ['s-1'],
    storedHeaders: [
      { id: 's-1', cwd: '/ws', createdAt: 100 },
      { id: 's-2', cwd: '/ws', createdAt: 200 },
    ],
  })

  const data = await listWorkspaceSessionsForCleanup(mock.ctx, 'ws-1')
  assert.equal(data.workspace.title, 'my-ws')
  assert.equal(data.sessions.length, 2)
  assert.equal(data.sessions[0].pinned, true)
  assert.equal(data.sessions[1].archived, true)
  assert.equal(data.sessions[0].title, 'Title of s-1')
})
