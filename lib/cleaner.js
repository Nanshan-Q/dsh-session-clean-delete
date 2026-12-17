import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/

/**
 * Validate a session ID as a safe single path segment.
 * Prevents path traversal or accidental deletion outside session directories.
 */
export function assertSafeSessionId(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256) {
    throw new TypeError(`Invalid sessionId: ${String(sessionId)}`)
  }
  if (sessionId === '.' || sessionId === '..' || !SAFE_ID_RE.test(sessionId)) {
    throw new TypeError(`Unsafe sessionId: ${sessionId}`)
  }
  return sessionId
}

/**
 * Resolve DSH home, sessions root, and storages root from runtime services
 * with safe fallback to $DSH_HOME / ~/.dsh.
 */
export function resolveStorageRoots(ctx, overrides = {}) {
  const dshHome = overrides.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const persistence = ctx?.get?.('sessionPersistence') ?? ctx?.sessionPersistence
  const sessionsRoot = overrides.sessionsRoot
    || (typeof persistence?.root === 'string' && persistence.root ? persistence.root : path.join(dshHome, 'sessions'))
  const storagesRoot = overrides.storagesRoot || path.join(dshHome, 'storages')
  const projCacheSessionsDir = overrides.projCacheSessionsDir
    || path.join(storagesRoot, 'session_projcache', 'sessions')
  return { dshHome, sessionsRoot, storagesRoot, projCacheSessionsDir }
}

/**
 * Query whether a session currently has running work (active turn, subagent, job).
 */
export async function checkSessionActivity(ctx, sessionId) {
  const activity = []
  if (ctx?.waterfall) {
    try {
      const reported = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
      if (Array.isArray(reported)) {
        for (const item of reported) {
          if (item) activity.push(item)
        }
      }
    } catch {
      // ignore waterfall errors when optional providers are absent
    }
  }
  const agents = ctx?.get?.('agents') ?? ctx?.agents
  const agent = agents?.get?.(sessionId)
  if (agent?.status === 'running' && !activity.some((a) => a?.kind === 'agent' || a?.kind === 'turn')) {
    activity.push({ kind: 'turn', reason: 'Agent is currently running' })
  }
  return activity
}

/**
 * Stop active work for a session when the user explicitly requests force deletion.
 */
async function stopSessionWork(ctx, sessionId, warnings) {
  try {
    if (ctx?.parallel) {
      await ctx.parallel('workspace/session-stop', { sessionId })
    }
  } catch (err) {
    warnings.push(`workspace/session-stop warning for ${sessionId}: ${String(err?.message || err)}`)
  }
  const agents = ctx?.get?.('agents') ?? ctx?.agents
  const agent = agents?.get?.(sessionId)
  if (agent) {
    try {
      if (typeof agent.abort === 'function') await agent.abort()
      else if (typeof agent.stop === 'function') await agent.stop()
    } catch (err) {
      warnings.push(`agent stop warning for ${sessionId}: ${String(err?.message || err)}`)
    }
  }
  // Brief settle window so in-flight writes finish before handle teardown
  await new Promise((r) => setTimeout(r, 150))
}

/**
 * Discover descendant subagent/child sessions whose parentSessionId or rootSessionId
 * belongs to the target session set.
 */
export async function collectDescendantSessionIds(ctx, rootIds) {
  const targetSet = new Set(rootIds)
  const headers = []

  const sessions = ctx?.get?.('sessions') ?? ctx?.sessions
  if (sessions?.list) {
    try {
      for (const s of sessions.list()) {
        if (s?.header?.id) headers.push(s.header)
      }
    } catch { /* ignore */ }
  }

  const persistence = ctx?.get?.('sessionPersistence') ?? ctx?.sessionPersistence
  if (persistence?.list) {
    try {
      const stored = await persistence.list()
      for (const snap of stored) {
        if (snap?.header?.id) headers.push(snap.header)
      }
    } catch { /* ignore */ }
  }

  let changed = true
  while (changed) {
    changed = false
    for (const h of headers) {
      if (!h?.id || targetSet.has(h.id)) continue
      if ((h.parentSessionId && targetSet.has(h.parentSessionId))
        || (h.rootSessionId && targetSet.has(h.rootSessionId))) {
        targetSet.add(h.id)
        changed = true
      }
    }
  }

  // Return descendants first (children before parents)
  const descendants = [...targetSet].filter((id) => !rootIds.includes(id))
  return [...descendants, ...rootIds]
}

/**
 * Cancel any pending write-behind projection cache timer for a live session
 * so it cannot resurrect the cache file after deletion.
 */
function clearProjectionDirtyState(ctx, liveSession) {
  if (!liveSession) return
  const projCache = ctx?.get?.('sessionProjectionCache') ?? ctx?.sessionProjectionCache
  if (!projCache) return
  try {
    if (typeof projCache.markClean === 'function') {
      projCache.markClean(liveSession)
    }
    if (projCache.dirty instanceof Map) {
      const state = projCache.dirty.get(liveSession)
      if (state?.timer !== void 0) clearTimeout(state.timer)
      projCache.dirty.delete(liveSession)
    }
  } catch { /* ignore */ }
}

/**
 * Cleanly detach a live session from memory and wait for any persistence handles
 * (file locks on Windows) to finish closing.
 */
async function teardownLiveSession(ctx, sessionId, warnings) {
  const sessions = ctx?.get?.('sessions') ?? ctx?.sessions
  const live = sessions?.get?.(sessionId)

  if (live) {
    clearProjectionDirtyState(ctx, live)

    // Dispose live agent bound to this session if any
    const agents = ctx?.get?.('agents') ?? ctx?.agents
    const agent = agents?.get?.(sessionId)
    if (agent) {
      try {
        if (typeof agent.dispose === 'function') await agent.dispose()
      } catch (err) {
        warnings.push(`agent.dispose warning for ${sessionId}: ${String(err?.message || err)}`)
      }
    }

    // Detach from SessionStore if still entered
    try {
      const entry = sessions?.store instanceof Map ? sessions.store.get(sessionId) : undefined
      if (entry && typeof entry.detach === 'function') {
        entry.detach()
      } else if (typeof sessions?.detach === 'function') {
        sessions.detach(sessionId)
      }
    } catch (err) {
      warnings.push(`session detach warning for ${sessionId}: ${String(err?.message || err)}`)
    }

    // session/disposed triggers SessionProjectionCache.flushSoft; clear dirty state again
    clearProjectionDirtyState(ctx, live)
  }

  // Ensure persistence writer/handles for this session are closed before deleting files (critical on Windows)
  const persistence = ctx?.get?.('sessionPersistence') ?? ctx?.sessionPersistence
  const tracker = persistence?.tracker
  if (tracker) {
    try {
      const closing = tracker.closeCompletion?.(sessionId)
      if (closing) await closing
    } catch (err) {
      warnings.push(`persistence closeCompletion warning for ${sessionId}: ${String(err?.message || err)}`)
    }
    if (tracker.openHandles instanceof Set) {
      const matching = [...tracker.openHandles].filter((h) => h?.id === sessionId)
      for (const handle of matching) {
        try {
          if (typeof handle.close === 'function') await handle.close()
        } catch (err) {
          warnings.push(`persistence handle.close warning for ${sessionId}: ${String(err?.message || err)}`)
        }
      }
    }
    try {
      tracker.pending?.delete?.(sessionId)
      tracker.writers?.delete?.(sessionId)
    } catch { /* ignore */ }
  }

  // Always notify connected clients to drop the session from ctx.sessions.list
  try {
    ctx?.emit?.('api-session/removed', sessionId)
  } catch { /* ignore */ }
}

/**
 * Remove all references to sessionId from workspaceRegistry (both durable workspace.json
 * and in-memory indexes).
 */
async function cleanWorkspaceRegistry(ctx, sessionId, report) {
  const registry = ctx?.get?.('workspaceRegistry') ?? ctx?.workspaceRegistry
  if (!registry) return

  // 1. Detach from every workspace entity that accounts this session
  try {
    const workspaces = registry.list?.() ?? []
    for (const ws of workspaces) {
      const rawIds = ws?.record?.sessionIds ?? ws?.sessionIds ?? []
      if (rawIds.includes(sessionId)) {
        await ws.detachSession(sessionId)
        report.detachedFromWorkspaces.push(ws.id)
      }
    }
  } catch (err) {
    report.warnings.push(`workspace detach warning for ${sessionId}: ${String(err?.message || err)}`)
  }

  // 2. Remove from archivedSessionIds and pinnedSessionIds
  try {
    if (registry.archivedSessionIds?.includes(sessionId)) {
      await registry.unarchiveSession(sessionId)
    }
  } catch (err) {
    report.warnings.push(`unarchiveSession warning for ${sessionId}: ${String(err?.message || err)}`)
  }

  try {
    if (registry.pinnedSessionIds?.includes(sessionId)) {
      await registry.unpinSession(sessionId)
    }
  } catch (err) {
    report.warnings.push(`unpinSession warning for ${sessionId}: ${String(err?.message || err)}`)
  }

  // 3. Purge internal in-memory header/path caches so no ghost header remains
  try {
    registry.headers?.delete?.(sessionId)
    registry.sessionPaths?.delete?.(sessionId)
    registry.missingSessionPaths?.delete?.(sessionId)
    registry.invalidSessionPaths?.delete?.(sessionId)
  } catch { /* ignore */ }
}

/**
 * Remove projection cache entry both from in-memory domain table and from disk
 * (including any .json.bak.* backup files).
 */
async function cleanProjectionCache(ctx, sessionId, projCacheSessionsDir, report) {
  const projCache = ctx?.get?.('sessionProjectionCache') ?? ctx?.sessionProjectionCache
  if (projCache?.table) {
    try {
      const existed = projCache.table.get?.(sessionId) !== undefined
      if (typeof projCache.table.delete === 'function') {
        await projCache.table.delete(sessionId)
        if (existed) report.cleanedCacheKeys.push(sessionId)
      }
    } catch (err) {
      report.warnings.push(`sessionProjectionCache.table.delete warning for ${sessionId}: ${String(err?.message || err)}`)
    }
  }

  // Also remove any lingering files on disk (<id>.json, <id>.json.bak.*, <id>.tmp*)
  try {
    const entries = await fs.readdir(projCacheSessionsDir, { withFileTypes: true })
    const exactJson = `${sessionId}.json`
    const bakPrefix = `${sessionId}.json.bak.`
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (entry.name === exactJson || entry.name.startsWith(bakPrefix)) {
        const fullPath = path.join(projCacheSessionsDir, entry.name)
        await fs.rm(fullPath, { force: true, maxRetries: 5, retryDelay: 80 })
        report.removedCacheFiles.push(fullPath)
      }
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      report.warnings.push(`projcache dir scan warning: ${String(err?.message || err)}`)
    }
  }
}

/**
 * Remove all session log directories and files under $DSH_HOME/sessions/<project>/<sessionId>
 * and prune empty project directories.
 */
async function cleanSessionDiskFiles(sessionId, sessionsRoot, report) {
  let projectEntries = []
  try {
    projectEntries = await fs.readdir(sessionsRoot, { withFileTypes: true })
  } catch (err) {
    if (err?.code === 'ENOENT') return
    throw err
  }

  for (const proj of projectEntries) {
    if (!proj.isDirectory()) continue
    const projectDir = path.join(sessionsRoot, proj.name)
    let sessionEntries = []
    try {
      sessionEntries = await fs.readdir(projectDir, { withFileTypes: true })
    } catch (err) {
      if (err?.code === 'ENOENT') continue
      report.warnings.push(`read project dir warning (${projectDir}): ${String(err?.message || err)}`)
      continue
    }

    let touchedProject = false
    for (const entry of sessionEntries) {
      const isTargetDir = entry.isDirectory() && entry.name === sessionId
      const isLegacyFile = entry.isFile() && (
        entry.name === `${sessionId}.jsonl`
        || entry.name === `${sessionId}.jsonl.zstd`
        || entry.name.startsWith(`${sessionId}.`)
      )
      if (!isTargetDir && !isLegacyFile) continue

      const targetPath = path.join(projectDir, entry.name)
      await fs.rm(targetPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      touchedProject = true
      if (isTargetDir) report.removedSessionDirs.push(targetPath)
      else report.removedSessionFiles.push(targetPath)
    }

    // Prune completely empty project directory so sessions/ stays tidy
    if (touchedProject) {
      try {
        const remaining = await fs.readdir(projectDir)
        if (remaining.length === 0) {
          await fs.rmdir(projectDir)
          report.removedEmptyProjectDirs.push(projectDir)
        }
      } catch {
        // non-empty or concurrently modified — safe to ignore
      }
    }
  }
}

/**
 * Verify that no session directory or projection cache file remains on disk.
 */
async function verifyClean(sessionIds, sessionsRoot, projCacheSessionsDir) {
  const leftovers = []
  const idSet = new Set(sessionIds)

  try {
    const projectEntries = await fs.readdir(sessionsRoot, { withFileTypes: true })
    for (const proj of projectEntries) {
      if (!proj.isDirectory()) continue
      const projectDir = path.join(sessionsRoot, proj.name)
      const entries = await fs.readdir(projectDir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (idSet.has(entry.name)) {
          leftovers.push(path.join(projectDir, entry.name))
        }
      }
    }
  } catch { /* ignore */ }

  try {
    const cacheEntries = await fs.readdir(projCacheSessionsDir, { withFileTypes: true })
    for (const entry of cacheEntries) {
      for (const id of idSet) {
        if (entry.name === `${id}.json` || entry.name.startsWith(`${id}.json.bak.`)) {
          leftovers.push(path.join(projCacheSessionsDir, entry.name))
        }
      }
    }
  } catch { /* ignore */ }

  return leftovers
}

/**
 * Permanently and cleanly delete one or more sessions from DSH:
 *  - Checks active work (refuses unless force=true)
 *  - Optionally cascades to child/subagent sessions (default true)
 *  - Detaches live sessions & closes Windows file handles
 *  - Removes from workspaceRegistry (workspace.json + archived + pinned + in-memory maps)
 *  - Removes from sessionProjectionCache (in-memory table + disk .json & .bak files)
 *  - Deletes session log directories under $DSH_HOME/sessions/ and prunes empty project dirs
 *  - Emits api-session/removed for instant UI sync
 *  - Verifies zero leftover files on disk
 */
export async function deleteSessionsCleanly(ctx, sessionIds, options = {}) {
  const {
    force = false,
    cascadeChildren = true,
    storageOverrides = {},
  } = options

  if (!Array.isArray(sessionIds) || sessionIds.length === 0) {
    throw new TypeError('sessionIds must be a non-empty array')
  }

  const normalizedRoots = [...new Set(sessionIds.map(assertSafeSessionId))]
  const allTargets = cascadeChildren
    ? await collectDescendantSessionIds(ctx, normalizedRoots)
    : normalizedRoots

  // Validate every discovered ID too
  for (const id of allTargets) assertSafeSessionId(id)

  // Step 1: Check active work across all target sessions BEFORE mutating anything
  const activeSessions = []
  for (const id of allTargets) {
    const activity = await checkSessionActivity(ctx, id)
    if (activity.length > 0) {
      activeSessions.push({ sessionId: id, activity })
    }
  }

  if (activeSessions.length > 0 && !force) {
    return {
      ok: false,
      code: 'SESSION_ACTIVE',
      message: `${activeSessions.length} 个会话正在运行中，请先停止或选择“强制停止并彻底删除”。`,
      activeSessions,
    }
  }

  const { sessionsRoot, projCacheSessionsDir } = resolveStorageRoots(ctx, storageOverrides)
  const report = {
    ok: true,
    deletedSessionIds: [],
    cascadedChildIds: allTargets.filter((id) => !normalizedRoots.includes(id)),
    detachedFromWorkspaces: [],
    cleanedCacheKeys: [],
    removedCacheFiles: [],
    removedSessionDirs: [],
    removedSessionFiles: [],
    removedEmptyProjectDirs: [],
    warnings: [],
    leftovers: [],
  }

  // Step 2: Stop active sessions if force=true
  if (activeSessions.length > 0 && force) {
    for (const { sessionId } of activeSessions) {
      await stopSessionWork(ctx, sessionId, report.warnings)
    }
  }

  // Step 3: Clean each session thoroughly
  for (const id of allTargets) {
    await teardownLiveSession(ctx, id, report.warnings)
    await cleanWorkspaceRegistry(ctx, id, report)
    await cleanProjectionCache(ctx, id, projCacheSessionsDir, report)
    await cleanSessionDiskFiles(id, sessionsRoot, report)
    // Emit api-session/removed once more after disk & registry cleanup so cold listings drop it immediately
    try {
      ctx?.emit?.('api-session/removed', id)
    } catch { /* ignore */ }
    report.deletedSessionIds.push(id)
  }

  // Step 4: Post-delete verification
  report.leftovers = await verifyClean(allTargets, sessionsRoot, projCacheSessionsDir)
  report.detachedFromWorkspaces = [...new Set(report.detachedFromWorkspaces)]
  return report
}

/**
 * List sessions for a given workspace (including archived ones!) with basic metadata
 * for the batch cleanup dialog.
 */
export async function listWorkspaceSessionsForCleanup(ctx, workspaceId) {
  const registry = ctx?.get?.('workspaceRegistry') ?? ctx?.workspaceRegistry
  if (!registry) return { workspace: null, sessions: [] }

  const ws = registry.get?.(workspaceId)
  if (!ws) return { workspace: null, sessions: [] }

  const archivedSet = new Set(registry.archivedSessionIds ?? [])
  const pinnedSet = new Set(registry.pinnedSessionIds ?? [])
  const projCache = ctx?.get?.('sessionProjectionCache') ?? ctx?.sessionProjectionCache
  const rawIds = ws?.record?.sessionIds ?? ws?.sessionIds ?? []

  const items = []
  for (const id of rawIds) {
    const activity = await checkSessionActivity(ctx, id)
    let title = ''
    let updatedAt = null

    // Try projection cache for title / updatedAt without opening heavy zstd logs
    try {
      const rec = projCache?.table?.get?.(id)
      const rows = rec?.rows
      if (rows) {
        title = rows.title?.val?.title || rows.title?.val || rows.sessionTitle?.val || ''
        if (typeof title === 'object' && title !== null) title = title.title || title.text || ''
      }
      if (rec?.identity?.createdAt) updatedAt = rec.identity.createdAt
    } catch { /* ignore */ }

    const header = registry.headers?.get?.(id)
    if (!updatedAt && header?.createdAt) updatedAt = header.createdAt

    items.push({
      sessionId: id,
      title: typeof title === 'string' && title.trim() ? title.trim() : id,
      archived: archivedSet.has(id),
      pinned: pinnedSet.has(id),
      active: activity.length > 0,
      activity,
      createdAt: header?.createdAt ?? updatedAt ?? null,
    })
  }

  return {
    workspace: {
      workspaceId: ws.id,
      title: ws.title,
      path: ws.path,
    },
    sessions: items,
  }
}
