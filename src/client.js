// dsh-move-session - browser half.
//
// Adds "Move to another folder..." to a Session row's menu (the row menu is
// also what the sidebar's right-click context menu renders), opens a folder
// browser, and asks the Host half to relocate the session.
window.__ModuleLoader__.load({
  id: 'dsh-move-session',
  factory: (require) => {
    const NS = 'dsh-move-session'
    const react = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = react.createElement

    const zh = {
      menu: '移动到其他目录…',
      title: '移动会话',
      subtitle: '把「{name}」连同对话记录搬到你选择的文件夹。',
      subtitleNoName: '把这个会话连同对话记录搬到你选择的文件夹。',
      target: '目标文件夹',
      up: '上一级',
      choose: '移动到此目录',
      cancel: '取消',
      moving: '正在移动…',
      loading: '正在读取目录…',
      empty: '这个文件夹下没有子目录',
      emptyHint: '可以直接移动到这里',
      sameHere: '目标就是当前目录，选一个别的文件夹',
      moved: '已移动到「{title}」',
      failed: '移动失败：',
      running: '该会话正在运行，请先停止后再移动。',
      same: '目标目录就是会话当前目录。',
      openSession: '该会话正在当前窗口打开，请切换其他会话后再移动。',
      noCwd: '这个会话没有记录工作目录，无法移动。',
      duplicate: '检测到同一会话出现在多个目录（重复日志），已停止移动，请先修复重复文件。',
      notFound: '找不到这个会话（可能已被删除）。',
      conflict: '目标目录已存在同名会话目录，请换一个目录。',
      missing: '目标目录不存在。',
      notDirectory: '目标不是目录。',
      corrupt: '会话日志校验失败，已停止移动。',
      unavailable: '宿主暂不可用，请稍后重试。',
      generic: '移动失败，请重试。',
      fs: '文件系统操作失败（可能被其它进程占用），请重试。',
      retry: '重试',
    }
    const en = {
      menu: 'Move to another folder…',
      title: 'Move session',
      subtitle: 'Move “{name}” and its history into the folder you pick.',
      subtitleNoName: 'Move this session and its history into the folder you pick.',
      target: 'Target folder',
      up: 'Up',
      choose: 'Move here',
      cancel: 'Cancel',
      moving: 'Moving…',
      loading: 'Reading folders…',
      empty: 'This folder has no subfolders',
      emptyHint: 'You can move it here',
      sameHere: 'That is already the current folder — pick another one',
      moved: 'Moved to “{title}”',
      failed: 'Move failed: ',
      running: 'This session is running; stop it before moving.',
      same: 'That is already the session’s folder.',
      openSession: 'This session is open in this window; switch away before moving it.',
      noCwd: 'This session has no stored working directory, so it cannot be moved.',
      duplicate: 'This session appears in more than one folder (duplicate logs). Fix the duplicate first.',
      notFound: 'Session not found (it may have been deleted).',
      conflict: 'The target folder already holds a session directory with this id. Pick another folder.',
      missing: 'The target folder does not exist.',
      notDirectory: 'The target is not a folder.',
      corrupt: 'The session log failed validation; the move was stopped.',
      unavailable: 'The host is unavailable; try again shortly.',
      generic: 'The move failed; try again.',
      fs: 'A filesystem operation failed (a file may be busy). Try again.',
      retry: 'Retry',
    }

    const CSS = `
.dsmsm-modal[role="dialog"]{width:min(480px,calc(100vw - 96px))}
.dsmsm-root{display:flex;flex-direction:column;gap:10px;width:100%;color:var(--dsw-alias-label-primary,inherit);font-family:var(--dsw-font-family,inherit)}
.dsmsm-sub{margin:0;font-size:var(--dsw-font-xs-13,13px);line-height:1.5;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}
.dsmsm-path{display:flex;align-items:center;gap:6px;min-height:34px;padding:0 6px 0 4px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.06))}
.dsmsm-back{display:flex;align-items:center;justify-content:center;width:26px;height:26px;flex:none;padding:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}
.dsmsm-back:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.dsmsm-back:disabled{opacity:.35;cursor:default}
.dsmsm-path-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.dsmsm-list{display:flex;flex-direction:column;gap:2px;min-height:140px;max-height:300px;padding:4px;overflow-y:auto;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:var(--dsw-radius-md,8px)}
.dsmsm-row{display:flex;align-items:center;gap:9px;width:100%;height:32px;flex:none;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer}
.dsmsm-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsmsm-row:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#4c8dff);outline-offset:-2px}
.dsmsm-row-icon{display:flex;flex:none;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}
.dsmsm-row-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsmsm-row-go{display:flex;flex:none;opacity:0;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}
.dsmsm-row:hover .dsmsm-row-go,.dsmsm-row:focus-visible .dsmsm-row-go{opacity:1}
.dsmsm-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:26px 12px;text-align:center}
.dsmsm-empty-title{font-size:13px;color:var(--dsw-alias-label-secondary,inherit)}
.dsmsm-empty-hint{font-size:12px;color:var(--dsw-alias-label-caption,rgba(127,127,127,.7))}
.dsmsm-loading{display:flex;align-items:center;justify-content:center;gap:8px;padding:26px 12px;font-size:13px;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}
.dsmsm-spin{width:13px;height:13px;border-radius:50%;border:2px solid currentColor;border-top-color:transparent;animation:dsmsm-spin .8s linear infinite;opacity:.7}
@keyframes dsmsm-spin{to{transform:rotate(360deg)}}
.dsmsm-note{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}
.dsmsm-error{display:flex;align-items:flex-start;gap:8px;justify-content:space-between;padding:8px 10px;border-radius:var(--dsw-radius-sm,6px);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d9534f) 12%,transparent);color:var(--dsw-alias-state-error-primary,#d9534f);font-size:12.5px;line-height:1.5;white-space:pre-wrap}
.dsmsm-retry{flex:none;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;text-decoration:underline;cursor:pointer;padding:0}
.dsmsm-toast{position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:9999;padding:9px 16px;border-radius:999px;font-size:13px;color:#fff;background:rgba(28,30,34,.92);box-shadow:0 6px 22px rgba(0,0,0,.28);pointer-events:none}
`

    const state = { dialog: null, toast: null, ctx: null, browseSeq: 0 }
    const listeners = new Set()
    const publish = () => { for (const listener of listeners) listener() }

    function useStore() {
      const [, force] = react.useState(0)
      react.useEffect(() => {
        const listener = () => force((value) => value + 1)
        listeners.add(listener)
        return () => listeners.delete(listener)
      }, [])
    }

    function interpolate(template, params) {
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    // The locale service's t(key, params) resolves a plain string template and
    // fills {name} placeholders. Passing params through keeps the active
    // language chosen by DSH (zh, en, ...) for every string, including the ones
    // that carry a session title or a workspace name.
    function translator(injected) {
      return (key, params) => {
        if (typeof injected === 'function') {
          try {
            const value = params === undefined ? injected(key) : injected(key, params)
            if (typeof value === 'string' && value !== key) return value
          } catch { /* fall through to the built-in Chinese copy */ }
        }
        const template = zh[key]
        if (typeof template !== 'string') return String(key)
        return interpolate(template, params)
      }
    }

    function currentMainSessionId(ctx) {
      try {
        const sessions = ctx.get('sessions')
        const list = sessions && sessions.list ? sessions.list.getSnapshot() : undefined
        if (!list) return null
        const row = Object.values(list.byId || {}).find((item) => item && item.retainedBy && (item.retainedBy.mainView || 0) > 0)
        return row ? row.id : null
      } catch {
        return null
      }
    }

    async function post(url, body) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      })
      let data = {}
      try { data = await res.json() } catch { /* keep {} */ }
      if (!res.ok || !data.ok) {
        const error = new Error((data && data.error) || `HTTP ${res.status}`)
        error.code = (data && data.code) || null
        throw error
      }
      return data
    }

    function showToast(text, error) {
      state.toast = { text, error: error === true }
      publish()
      setTimeout(() => {
        if (state.toast && state.toast.text === text) { state.toast = null; publish() }
      }, 3200)
    }

    function openDialog(sessionId, displayTitle, translate) {
      state.dialog = {
        sessionId,
        translate,
        title: displayTitle || '',
        phase: 'loading',
        path: null,
        startPath: null,
        parent: null,
        dirs: [],
        error: null,
      }
      publish()
      void browse(null, sessionId)
    }

    async function browse(target, sessionId) {
      const dialog = state.dialog
      if (!dialog) return
      dialog.phase = 'loading'
      dialog.error = null
      publish()
      const seq = ++state.browseSeq
      dialog.retryPath = target
      try {
        const body = target === null ? { sessionId: sessionId || dialog.sessionId } : { path: target }
        const data = await post('/dsh-move-session/browse', body)
        if (seq !== state.browseSeq || state.dialog !== dialog) return
        dialog.path = data.path
        if (dialog.startPath === null) dialog.startPath = data.path
        dialog.parent = data.parent
        dialog.dirs = Array.isArray(data.dirs) ? data.dirs : []
        dialog.phase = 'ready'
      } catch (error) {
        if (seq !== state.browseSeq || state.dialog !== dialog) return
        dialog.phase = 'error'
        dialog.error = String((error && error.message) || error)
      }
      publish()
    }

    async function commitMove() {
      const dialog = state.dialog
      if (!dialog || dialog.phase === 'moving' || !dialog.path) return
      const t = dialog.translate || ((key) => zh[key] || String(key))
      const current = currentMainSessionId(state.ctx)
      if (current !== null && current === dialog.sessionId) {
        dialog.error = t('openSession')
        publish()
        return
      }
      dialog.phase = 'moving'
      dialog.error = null
      publish()
      try {
        const data = await post('/dsh-move-session/move', { sessionId: dialog.sessionId, targetDir: dialog.path })
        if (state.dialog !== dialog) return
        state.dialog = null
        showToast(t('moved', { title: data.workspace && data.workspace.title ? data.workspace.title : dialog.path }), false)
        // Let the Host's workspace membership events land first, then reload the
        // session list so the row also carries its new summary. Refreshing
        // synchronously here can apply a list computed before the attach and
        // briefly hide the row.
        setTimeout(() => {
          try {
            if (state.ctx && state.ctx.sessions && typeof state.ctx.sessions.refresh === 'function') {
              state.ctx.sessions.refresh().catch(() => {})
            }
          } catch { /* list refresh is best-effort */ }
        }, 600)
      } catch (error) {
        if (state.dialog !== dialog) return
        dialog.phase = 'ready'
        const code = error && error.code
        const mapped = {
          running: 'running',
          same: 'same',
          'no-cwd': 'noCwd',
          duplicate: 'duplicate',
          'not-found': 'notFound',
          conflict: 'conflict',
          missing: 'missing',
          'not-a-directory': 'notDirectory',
          corrupt: 'corrupt',
          unavailable: 'unavailable',
          fs: 'fs',
          ENOENT: 'fs',
          EACCES: 'fs',
          EPERM: 'fs',
          ENOSPC: 'fs',
          EEXIST: 'conflict',
          EXDEV: 'fs',
        }[code]
        const message = String((error && error.message) || '')
        if (mapped) dialog.error = t(mapped)
        else if (/duplicate JSONL session id|multiple project directories/i.test(message)) dialog.error = t('duplicate')
        else if (/corrupt session log/i.test(message)) dialog.error = t('corrupt')
        else dialog.error = message || t('generic')
        publish()
      }
    }

    function IconFolder() {
      return h(primitives.IconFolderCloseRegular, { size: 16 })
    }

    function DialogView(props) {
      useStore()
      const t = translator(props.t)
      const dialog = state.dialog
      if (!dialog) return null

      const isSame = dialog.path !== null && dialog.startPath !== null && dialog.path === dialog.startPath
      const busy = dialog.phase === 'moving'
      const loading = dialog.phase === 'loading'

      let listContent
      if (loading) {
        listContent = h('div', { className: 'dsmsm-loading' },
          h('span', { className: 'dsmsm-spin' }), t('loading'))
      } else if (dialog.dirs.length === 0) {
        listContent = h('div', { className: 'dsmsm-empty' },
          h('div', { className: 'dsmsm-empty-title' }, t('empty')),
          h('div', { className: 'dsmsm-empty-hint' }, t('emptyHint')))
      } else {
        listContent = dialog.dirs.map((entry) => h('button', {
          key: entry.path,
          type: 'button',
          className: 'dsmsm-row',
          onClick: () => { if (!busy) void browse(entry.path) },
          title: entry.path,
        },
        h('span', { className: 'dsmsm-row-icon' }, h(IconFolder)),
        h('span', { className: 'dsmsm-row-name' }, entry.name),
        h('span', { className: 'dsmsm-row-go' }, h(primitives.IconChevronRightOutlineRegular, { size: 14 }))))
      }

      const body = h('div', { className: 'dsmsm-root' },
        h('style', { key: 'style', dangerouslySetInnerHTML: { __html: CSS } }),
        h('div', { key: 'path', className: 'dsmsm-path' },
          h('button', {
            type: 'button',
            className: 'dsmsm-back',
            title: t('up'),
            'aria-label': t('up'),
            disabled: !dialog.parent || busy,
            onClick: () => { if (dialog.parent) void browse(dialog.parent) },
          }, h(primitives.IconChevronLeftOutlineRegular, { size: 15 })),
          h('span', { className: 'dsmsm-path-text', title: dialog.path || '' }, dialog.path || '…')),
        h('div', { key: 'list', className: 'dsmsm-list', 'aria-busy': loading ? 'true' : 'false' }, listContent),
        isSame ? h('div', { key: 'same', className: 'dsmsm-note' }, t('sameHere')) : null,
        dialog.error ? h('div', { key: 'error', className: 'dsmsm-error' },
          h('span', null, dialog.error),
          h('button', {
            type: 'button',
            className: 'dsmsm-retry',
            onClick: () => { if (!busy) void browse(dialog.retryPath ?? null, dialog.sessionId) },
          }, t('retry'))) : null)

      const footer = [
        h(primitives.Button, {
          key: 'cancel',
          variant: 'outline',
          disabled: busy,
          onClick: () => { state.dialog = null; publish() },
          children: t('cancel'),
        }),
        h(primitives.Button, {
          key: 'move',
          variant: 'primary',
          disabled: busy || loading || dialog.phase === 'error' || dialog.path === null || isSame,
          onClick: () => { void commitMove() },
          children: busy ? t('moving') : t('choose'),
        }),
      ]

      return h(primitives.Modal, {
        open: true,
        onClose: () => { if (!busy) { state.dialog = null; publish() } },
        closeLabel: t('cancel'),
        title: t('title'),
        description: dialog.title ? t('subtitle', { name: dialog.title }) : t('subtitleNoName'),
        className: 'dsmsm-modal',
        footer,
        children: body,
      })
    }

    function ToastView() {
      useStore()
      const toast = state.toast
      if (!toast) return null
      return h('div', {
        className: 'dsmsm-toast',
        style: toast.error ? { background: 'var(--dsw-alias-state-error-primary,#c0392b)' } : undefined,
      }, toast.text)
    }

    function MenuRow(props) {
      const t = translator(props.t)
      const menu = typeof props.useMenuOpenState === 'function' ? props.useMenuOpenState() : [null, () => {}]
      const setOpen = menu[1]
      return h(primitives.MenuItemButton, {
        icon: h(IconFolder),
        onSelect: () => {
          if (typeof setOpen === 'function') setOpen(false)
          openDialog(props.sessionId, props.displayTitle, t)
        },
        children: t('menu'),
      })
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        state.ctx = ctx
        // `locale` is an optional service: it may arrive through `ctx.get` or only
        // through `ctx.inject` after mount. Either way the dictionaries must be
        // registered, otherwise the host's injected `t` returns raw keys and
        // English sessions would see the Chinese fallback.
        let localeSubscribed = false
        const adoptLocale = (svc) => {
          if (!svc) return
          if (!localeSubscribed && typeof svc.subscribe === 'function') {
            localeSubscribed = true
            try {
              const off = svc.subscribe(() => publish())
              if (typeof ctx.effect === 'function' && typeof off === 'function') ctx.effect(() => off, `${NS}: language changes`)
            } catch { /* a host without subscribe still renders on its own */ }
          }
          if (typeof svc.register !== 'function') return
          const registerDictionary = () => {
            try { svc.register(NS, { zh, en }) } catch { /* already registered */ }
          }
          if (typeof ctx.effect === 'function') ctx.effect(registerDictionary, `${NS}: dictionaries`)
          else registerDictionary()
        }
        const locale = ctx.get('locale')
        if (locale) adoptLocale(locale)
        else {
          try { ctx.inject(['locale'], (sub) => adoptLocale(sub.locale)) } catch { /* optional */ }
        }

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: NS, order: 405, locale: NS },
          MenuRow,
        ))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: `${NS}-dialog`, locale: NS }, DialogView))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: `${NS}-toast`, order: 5 }, ToastView))
      },
    }
  },
})
