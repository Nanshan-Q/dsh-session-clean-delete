window.__ModuleLoader__.load({
  id: '@mingze26120/dsh-session-clean-delete',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    let primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
    } catch {
      try {
        primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      } catch {
        primitives = null
      }
    }

    const Modal = primitives?.Modal
    const Button = primitives?.Button

    const API_BASE = '/dsh-session-clean-delete/api'

    // Minimal external store so the shell.overlay dialog re-renders without extra dependencies
    function createDialogStore() {
      let state = null
      const listeners = new Set()
      return {
        getSnapshot: () => state,
        subscribe: (fn) => {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
        set: (next) => {
          state = next
          for (const fn of listeners) {
            try { fn() } catch { /* ignore */ }
          }
        },
      }
    }

    async function apiRequest(path, options = {}) {
      const res = await fetch(`${API_BASE}${path}`, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options,
      })
      let data = null
      try {
        data = await res.json()
      } catch {
        data = { ok: false, error: `HTTP ${res.status}` }
      }
      return { status: res.status, data }
    }

    /**
     * If the currently viewed main-view session was just deleted, navigate away cleanly.
     */
    function navigateAwayIfCurrent(ctx, deletedIds) {
      try {
        const deletedSet = new Set(deletedIds)
        const snap = ctx.get?.('sessions')?.list?.getSnapshot?.()
        const byId = snap?.byId || {}
        const current = Object.values(byId).find((row) => (row?.retainedBy?.mainView ?? 0) > 0)
        if (!current || !deletedSet.has(current.id)) return

        // Prefer starting a clean session via registered workspace shortcut if available
        const shortcuts = ctx.get?.('shortcuts')
        if (typeof shortcuts?.run === 'function') {
          try {
            shortcuts.run('session.new')
            return
          } catch { /* fallback below */ }
        }
        // Fallback: navigate to root SPA route
        if (typeof window !== 'undefined' && window.location) {
          if (window.location.pathname && window.location.pathname.includes(current.id)) {
            window.history.replaceState(null, '', '/')
            window.dispatchEvent(new PopStateEvent('popstate'))
          }
        }
      } catch { /* ignore */ }
    }

    // Fallback modal wrapper when primitives.Modal is unavailable on older DSH builds
    function DialogFrame({ title, description, onClose, footer, children }) {
      if (Modal) {
        return h(
          Modal,
          { open: true, onClose, closeLabel: '关闭', title, description, footer },
          children,
        )
      }
      return h(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0,0,0,0.52)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          },
          onClick: (e) => { if (e.target === e.currentTarget) onClose() },
        },
        h(
          'div',
          {
            style: {
              background: 'var(--bg-surface, #1e1e1e)',
              color: 'var(--text-primary, #f3f4f6)',
              border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
              borderRadius: '12px',
              width: '100%',
              maxWidth: '520px',
              padding: '20px',
              boxShadow: '0 16px 48px rgba(0,0,0,0.4)',
            },
          },
          h('div', { style: { fontSize: '16px', fontWeight: 600, marginBottom: '6px' } }, title),
          description
            ? h('div', { style: { fontSize: '13px', opacity: 0.8, marginBottom: '14px' } }, description)
            : null,
          children,
          footer
            ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' } }, footer)
            : null,
        ),
      )
    }

    function ActionButton({ onClick, disabled, danger, children }) {
      const style = danger
        ? {
            color: '#ef4444',
            borderColor: 'rgba(239, 68, 68, 0.45)',
          }
        : undefined
      if (Button) {
        return h(
          Button,
          { variant: 'outline', disabled, onClick, style },
          children,
        )
      }
      return h(
        'button',
        {
          type: 'button',
          disabled,
          onClick,
          style: {
            padding: '6px 14px',
            borderRadius: '6px',
            border: danger ? '1px solid rgba(239,68,68,0.5)' : '1px solid rgba(128,128,128,0.35)',
            background: danger ? 'rgba(239,68,68,0.12)' : 'transparent',
            color: danger ? '#ef4444' : 'inherit',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.55 : 1,
            fontSize: '13px',
          },
        },
        children,
      )
    }

    function SingleDeleteDialog({ ctx, target, onClose }) {
      const [cascadeChildren, setCascadeChildren] = React.useState(true)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [activeInfo, setActiveInfo] = React.useState(null)

      const runDelete = async (force) => {
        setBusy(true)
        setError(null)
        try {
          const { status, data } = await apiRequest('/delete', {
            method: 'POST',
            body: JSON.stringify({
              sessionId: target.sessionId,
              force,
              cascadeChildren,
            }),
          })
          if (status === 409 && data?.code === 'SESSION_ACTIVE') {
            setActiveInfo(data.activeSessions || [])
            setBusy(false)
            return
          }
          if (!data?.ok) {
            setError(data?.error || data?.message || '删除失败')
            setBusy(false)
            return
          }
          navigateAwayIfCurrent(ctx, data.deletedSessionIds || [target.sessionId])
          setBusy(false)
          onClose()
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
          setBusy(false)
        }
      }

      const displayName = (target.displayTitle || '').trim() || target.sessionId

      return h(
        DialogFrame,
        {
          title: '彻底删除历史会话',
          description: `确定要永久删除「${displayName}」吗？此操作不可恢复。`,
          onClose: () => { if (!busy) onClose() },
          footer: h(
            React.Fragment,
            null,
            h(ActionButton, { disabled: busy, onClick: onClose }, '取消'),
            activeInfo
              ? h(ActionButton, { danger: true, disabled: busy, onClick: () => runDelete(true) }, busy ? '正在强制停止并删除…' : '强制停止并彻底删除')
              : h(ActionButton, { danger: true, disabled: busy, onClick: () => runDelete(false) }, busy ? '正在彻底删除…' : '彻底删除'),
          ),
        },
        h(
          'div',
          { style: { fontSize: '12.5px', lineHeight: 1.6 } },
          h(
            'div',
            {
              style: {
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.22)',
                marginBottom: '12px',
              },
            },
            h('div', { style: { fontWeight: 600, marginBottom: '4px' } }, '将会完整清理以下数据：'),
            h(
              'ul',
              { style: { margin: 0, paddingLeft: '18px' } },
              h('li', null, '会话日志文件（$DSH_HOME/sessions/ 对应目录）'),
              h('li', null, '会话投影缓存（$DSH_HOME/storages/session_projcache/）'),
              h('li', null, '工作区索引、归档与置顶记录（workspace.json）'),
            ),
          ),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginBottom: '10px' } },
            h('input', {
              type: 'checkbox',
              checked: cascadeChildren,
              disabled: busy,
              onChange: (e) => setCascadeChildren(e.target.checked),
            }),
            h('span', null, '同时清理该会话派生的子代理（Subagent）会话'),
          ),
          h('div', { style: { fontSize: '11.5px', opacity: 0.65, wordBreak: 'break-all' } }, `Session ID: ${target.sessionId}`),
          activeInfo
            ? h(
                'div',
                {
                  style: {
                    marginTop: '10px',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    color: '#f59e0b',
                  },
                },
                '检测到该会话或其子会话正在运行中。你可以先停止任务，或点击下方「强制停止并彻底删除」。',
              )
            : null,
          error
            ? h('div', { style: { marginTop: '10px', color: '#ef4444' }, role: 'alert' }, error)
            : null,
        ),
      )
    }

    function BatchWorkspaceDeleteDialog({ ctx, target, onClose }) {
      const [loading, setLoading] = React.useState(true)
      const [sessions, setSessions] = React.useState([])
      const [selected, setSelected] = React.useState(() => new Set())
      const [cascadeChildren, setCascadeChildren] = React.useState(true)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [needForce, setNeedForce] = React.useState(false)

      const load = React.useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
          const { data } = await apiRequest(`/workspace-sessions?workspaceId=${encodeURIComponent(target.workspaceId)}`)
          if (!data?.ok) {
            setError(data?.error || '读取工作区会话失败')
            setSessions([])
          } else {
            const list = Array.isArray(data.sessions) ? data.sessions : []
            setSessions(list)
            // Default: select all non-active historical sessions
            setSelected(new Set(list.filter((s) => !s.active).map((s) => s.sessionId)))
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
        } finally {
          setLoading(false)
        }
      }, [target.workspaceId])

      React.useEffect(() => { load() }, [load])

      const toggle = (id) => {
        setSelected((prev) => {
          const next = new Set(prev)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
        setNeedForce(false)
      }

      const selectNonActive = () => {
        setSelected(new Set(sessions.filter((s) => !s.active).map((s) => s.sessionId)))
        setNeedForce(false)
      }

      const selectArchivedOnly = () => {
        setSelected(new Set(sessions.filter((s) => s.archived && !s.active).map((s) => s.sessionId)))
        setNeedForce(false)
      }

      const clearSelection = () => {
        setSelected(new Set())
        setNeedForce(false)
      }

      const runBatchDelete = async (force) => {
        const ids = [...selected]
        if (ids.length === 0) return
        setBusy(true)
        setError(null)
        setResult(null)
        try {
          const { status, data } = await apiRequest('/delete-batch', {
            method: 'POST',
            body: JSON.stringify({ sessionIds: ids, force, cascadeChildren }),
          })
          if (status === 409 && data?.code === 'SESSION_ACTIVE') {
            setNeedForce(true)
            setError(data.message || '所选会话中包含正在运行中的会话。')
            setBusy(false)
            return
          }
          if (!data?.ok) {
            setError(data?.error || data?.message || '批量删除失败')
            setBusy(false)
            return
          }
          navigateAwayIfCurrent(ctx, data.deletedSessionIds || ids)
          setResult(data)
          setNeedForce(false)
          await load()
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
        } finally {
          setBusy(false)
        }
      }

      const wsName = (target.displayTitle || '').trim() || target.workspaceId

      return h(
        DialogFrame,
        {
          title: `清理工作区历史会话 — ${wsName}`,
          description: '勾选要彻底删除的历史会话（含已归档会话），将同步清除日志、子代理、缓存与索引。',
          onClose: () => { if (!busy) onClose() },
          footer: h(
            React.Fragment,
            null,
            h(ActionButton, { disabled: busy, onClick: onClose }, '关闭'),
            needForce
              ? h(
                  ActionButton,
                  { danger: true, disabled: busy || selected.size === 0, onClick: () => runBatchDelete(true) },
                  busy ? '正在强制停止并删除…' : `强制停止并删除 (${selected.size})`,
                )
              : h(
                  ActionButton,
                  { danger: true, disabled: busy || selected.size === 0, onClick: () => runBatchDelete(false) },
                  busy ? '正在清理…' : `彻底删除所选 (${selected.size})`,
                ),
          ),
        },
        h(
          'div',
          { style: { fontSize: '12.5px' } },
          h(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
            h(ActionButton, { disabled: loading || busy, onClick: selectNonActive }, '全选非运行中'),
            h(ActionButton, { disabled: loading || busy, onClick: selectArchivedOnly }, '仅选已归档'),
            h(ActionButton, { disabled: loading || busy, onClick: clearSelection }, '清空选择'),
          ),
          loading
            ? h('div', { style: { padding: '16px 0', opacity: 0.7 } }, '正在扫描工作区会话…')
            : sessions.length === 0
              ? h('div', { style: { padding: '16px 0', opacity: 0.7 } }, '该工作区下没有可清理的历史会话。')
              : h(
                  'div',
                  {
                    style: {
                      maxHeight: '280px',
                      overflowY: 'auto',
                      border: '1px solid var(--border-subtle, rgba(128,128,128,0.25))',
                      borderRadius: '8px',
                      padding: '4px 6px',
                    },
                  },
                  sessions.map((item) => h(
                    'label',
                    {
                      key: item.sessionId,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '6px 6px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                      },
                    },
                    h('input', {
                      type: 'checkbox',
                      checked: selected.has(item.sessionId),
                      disabled: busy,
                      onChange: () => toggle(item.sessionId),
                    }),
                    h(
                      'div',
                      { style: { flex: 1, minWidth: 0 } },
                      h(
                        'div',
                        { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 } },
                        item.title || item.sessionId,
                      ),
                      h(
                        'div',
                        { style: { fontSize: '11px', opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        item.sessionId,
                      ),
                    ),
                    item.active
                      ? h('span', { style: { fontSize: '11px', color: '#f59e0b' } }, '运行中')
                      : null,
                    item.archived
                      ? h('span', { style: { fontSize: '11px', opacity: 0.65 } }, '已归档')
                      : null,
                    item.pinned
                      ? h('span', { style: { fontSize: '11px', opacity: 0.65 } }, '置顶')
                      : null,
                  )),
                ),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginTop: '10px' } },
            h('input', {
              type: 'checkbox',
              checked: cascadeChildren,
              disabled: busy,
              onChange: (e) => setCascadeChildren(e.target.checked),
            }),
            h('span', null, '同时清理关联的子代理（Subagent）会话'),
          ),
          result
            ? h(
                'div',
                {
                  style: {
                    marginTop: '10px',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    background: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    color: '#10b981',
                  },
                },
                `已彻底清理 ${result.deletedSessionIds.length} 个会话`
                + (result.cascadedChildIds?.length ? `（含 ${result.cascadedChildIds.length} 个子代理会话）` : '')
                + `，移除 ${result.removedSessionDirs.length} 个日志目录、${result.removedCacheFiles.length} 个缓存文件`
                + (result.leftovers?.length ? `（警告：仍有 ${result.leftovers.length} 个残留项）` : '，无残留。'),
              )
            : null,
          error
            ? h('div', { style: { marginTop: '10px', color: '#ef4444' }, role: 'alert' }, error)
            : null,
        ),
      )
    }

    function DeleteDialogOverlay({ ctx, store }) {
      const dialog = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      if (!dialog) return null
      const close = () => store.set(null)
      if (dialog.kind === 'session') {
        return h(SingleDeleteDialog, { ctx, target: dialog, onClose: close })
      }
      if (dialog.kind === 'workspace') {
        return h(BatchWorkspaceDeleteDialog, { ctx, target: dialog, onClose: close })
      }
      return null
    }

    exports.name = '@mingze26120/dsh-session-clean-delete'
    exports.inject = ['slots']

    function SessionMenuItem(props) {
      const { sessionId, displayTitle, useMenuOpenState, openDelete } = props
      const [, setMenuOpen] = useMenuOpenState ? useMenuOpenState() : [false, () => {}]
      const onSelect = () => {
        setMenuOpen(false)
        openDelete({ sessionId, displayTitle: displayTitle || '' })
      }
      const MenuItemButton = primitives?.MenuItemButton
      if (MenuItemButton) {
        return h(MenuItemButton, { danger: true, separatorBefore: true, onSelect }, '彻底删除会话')
      }
      return h('button', { type: 'button', role: 'menuitem', onClick: onSelect, style: { color: '#ef4444' } }, '彻底删除会话')
    }

    // Batch entry lives in the same session menu: DSH declares no slot for the
    // workspace row menu, so resolve the session's workspace via useWorkspaces.
    function BatchMenuItem(props) {
      const { sessionId, useMenuOpenState, useWorkspaces, openBatch } = props
      const [, setMenuOpen] = useMenuOpenState ? useMenuOpenState() : [false, () => {}]
      let workspace = null
      try {
        const items = typeof useWorkspaces === 'function' ? useWorkspaces((s) => s?.items) : null
        if (Array.isArray(items)) {
          workspace = items.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId)) || null
        }
      } catch {
        workspace = null
      }
      if (!workspace) return null
      const workspaceId = workspace.workspaceId || workspace.id
      if (!workspaceId) return null
      const onSelect = () => {
        setMenuOpen(false)
        openBatch({ workspaceId, displayTitle: workspace.title || '' })
      }
      const MenuItemButton = primitives?.MenuItemButton
      if (MenuItemButton) {
        return h(MenuItemButton, { danger: true, onSelect }, '批量清理本工作区…')
      }
      return h('button', { type: 'button', role: 'menuitem', onClick: onSelect, style: { color: '#ef4444' } }, '批量清理本工作区…')
    }

    exports.apply = function apply(ctx) {
      const dialogStore = createDialogStore()
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
        {
          name: 'sidebar.workspaces.session.menu.item',
          id: 'dsh-session-clean-delete',
          order: 900,
          inject: () => ({ openDelete: (target) => dialogStore.set({ kind: 'session', ...target }) }),
        },
        SessionMenuItem,
      ))
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
        {
          name: 'sidebar.workspaces.session.menu.item',
          id: 'dsh-session-clean-delete-batch',
          order: 910,
          inject: () => ({ openBatch: (target) => dialogStore.set({ kind: 'workspace', ...target }) }),
        },
        BatchMenuItem,
      ))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'dsh-session-clean-delete.dialog' },
        () => h(DeleteDialogOverlay, { ctx, store: dialogStore }),
      ))
    }

    return module.exports
  },
})
