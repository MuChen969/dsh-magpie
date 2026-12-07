/**
 * @local/dsh-magpie — Client half (manual-install edition).
 *
 * 1. Keeps the 模型工作台 sidebar entry with the official Magpie GUI iframe.
 * 2. Adds an installation / settings card to the bundle's own page in Plugins
 *    (slot `plugins.bundle.config`, key = package name). The card lets the user
 *    manually download the Magpie binary, configure a GitHub mirror, see a
 *    duplicate-install warning and start/stop the engine.
 *
 * Uninstall is handled entirely by DSH's official plugin manager: removing this
 * bundle calls the Host disposer, which only stops the child process. This UI
 * never deletes data under DSH_HOME.
 */

window.__ModuleLoader__.load({
  id: 'dsh-magpie',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // ---- Localized UI strings ----------------------------------------------
    // DSH requires visible UI text to go through the Client locale service, so
    // every string below is registered as a dictionary and read through `t`.
    // `zh` and `en` are complete; the service falls back to `en` otherwise.

    const LOCALE_NS = 'dsh-magpie'

    const zh = {
      'error.statusFailed': '状态获取失败',
      'error.installRequestFailed': '安装请求失败',
      'error.saveFailed': '保存失败',
      'error.startFailed': '启动引擎失败',
      'error.stopFailed': '停止引擎失败',
      'error.uninstallFailed': '卸载引擎失败',
      'panel.title': '模型工作台',
      'panel.loadModels': '加载模型',
      'panel.loading': '加载中',
      'panel.loadModelsHint': '从内置 Magpie 引擎读取模型列表并同步到 DSH（引擎启动时已自动同步一次，可随时手动重新同步）',
      'panel.details': '插件详情',
      'panel.checking': '正在检查安装状态。',
      'panel.starting': '正在启动官方 Magpie 界面。',
      'panel.startFailed': '无法启动 Magpie 界面，请查看上方错误信息或在插件页检查引擎状态。',
      'panel.needInstallTitle': 'Magpie 引擎尚未安装',
      'panel.needInstallDesc': '请点击下方按钮前往插件详情页安装引擎。',
      'panel.needInstallAction': '安装引擎',
      'panel.navUnavailable': '未找到插件导航服务。请点击左侧边栏的「插件」，在列表中选择 DSH-Magpie 打开详情页后安装引擎。',
      'panel.syncDone': '已从内置引擎同步 {fetched} 个模型（新增 {added}，更新 {updated}）',
      'panel.syncFailed': '加载模型失败：{error}',

      'status.failed': '状态获取失败',
      'status.installing': '引擎安装中',
      'status.ready': '引擎运行中',
      'status.starting': '引擎启动中',
      'status.stopped': '引擎已停止',
      'status.error': '引擎状态异常',

      'card.title': 'Magpie 引擎安装与配置',
      'card.notInstalled': '尚未安装内置 Magpie，请点击下方「安装引擎」按钮，程序将经过 SHA-256 校验。',
      'card.installed': 'Magpie 引擎已安装',
      'card.running': '运行中',
      'card.idle': '已就绪',
      'card.mirrorLabel': 'GitHub 镜像',
      'card.mirrorActive': '已生效',
      'card.mirrorPlaceholder': '默认使用官方 GitHub 地址。示例：https://gh-proxy.com/',
      'card.mirrorHint': '填写镜像地址前缀，保存后生效。',
      'card.save': '保存',
      'card.install': '安装引擎',
      'card.installing': '正在安装',
      'card.installDisabled': '引擎已安装，请先卸载引擎再安装',
      'card.start': '启动引擎',
      'card.stop': '停止引擎',
      'card.uninstall': '卸载引擎',
      'card.uninstallHint': '卸载引擎（保留镜像配置）',
      'card.duplicateTitle': '检测到 DSH 中已有其他 Magpie 插件。本插件使用完全独立的内置实例（独立配置目录与随机端口），不会与其冲突；请注意避免重复占用磁盘空间：',
      'card.lastInstallFailed': '上次安装失败：{error}',
      'card.downloading': '正在下载 Magpie 引擎。',
      'card.refreshDone': '状态已刷新',
      'card.refreshFailed': '刷新状态失败：{error}',
      'card.installStarted': '已开始下载 Magpie 引擎，请稍候。',
      'card.installSubmitted': '安装任务已提交',
      'card.installFailed': '安装失败：{error}',
      'card.mirrorSaved': 'GitHub 镜像已保存',
      'card.mirrorCleared': '已恢复官方 GitHub 地址',
      'card.mirrorSaveFailed': '保存镜像失败：{error}',
      'card.stopping': '正在停止引擎。',
      'card.startingEngine': '正在启动引擎。',
      'card.stopped': '引擎已停止',
      'card.started': '引擎已启动',
      'card.stopFailed': '停止引擎失败：{error}',
      'card.startFailed': '启动引擎失败：{error}',
      'card.uninstalling': '正在卸载 Magpie 引擎。',
      'card.uninstalled': 'Magpie 引擎已卸载，镜像配置已保留',
      'card.uninstallFailed': '卸载引擎失败：{error}',

      'dialog.title': '卸载「Magpie 引擎」？',
      'dialog.desc': '移除引擎程序及其运行数据，保留 GitHub 镜像配置。',
      'dialog.cancel': '取消',
      'dialog.confirm': '卸载引擎',
      'dialog.busy': '卸载中。',
      'dialog.close': '关闭',
    }

    const en = {
      'error.statusFailed': 'Status unavailable',
      'error.installRequestFailed': 'Install request failed',
      'error.saveFailed': 'Save failed',
      'error.startFailed': 'Could not start the engine',
      'error.stopFailed': 'Could not stop the engine',
      'error.uninstallFailed': 'Could not uninstall the engine',
      'panel.title': 'Model workbench',
      'panel.loadModels': 'Load models',
      'panel.loading': 'Loading',
      'panel.loadModelsHint': 'Read the model list from the built-in Magpie engine and sync it into DSH. The engine also syncs once on start; re-sync at any time.',
      'panel.details': 'Bundle details',
      'panel.checking': 'Checking installation status.',
      'panel.starting': 'Starting the official Magpie interface.',
      'panel.startFailed': 'The Magpie interface could not start. See the error above or check the engine status on the bundle page.',
      'panel.needInstallTitle': 'The Magpie engine is not installed',
      'panel.needInstallDesc': 'Open the bundle details page to install the engine.',
      'panel.needInstallAction': 'Install engine',
      'panel.navUnavailable': 'Plugin navigation is unavailable. Open Plugins from the left sidebar, select DSH-Magpie, and install the engine from its details page.',
      'panel.syncDone': 'Synced {fetched} models from the built-in engine ({added} added, {updated} updated)',
      'panel.syncFailed': 'Model sync failed: {error}',

      'status.failed': 'Status unavailable',
      'status.installing': 'Installing engine',
      'status.ready': 'Engine running',
      'status.starting': 'Engine starting',
      'status.stopped': 'Engine stopped',
      'status.error': 'Engine error',

      'card.title': 'Magpie engine installation and settings',
      'card.notInstalled': 'The built-in Magpie is not installed yet. Use Install engine below; the download is verified against SHA-256.',
      'card.installed': 'Magpie engine installed',
      'card.running': 'Running',
      'card.idle': 'Ready',
      'card.mirrorLabel': 'GitHub mirror',
      'card.mirrorActive': 'Active',
      'card.mirrorPlaceholder': 'Official GitHub is used by default. Example: https://gh-proxy.com/',
      'card.mirrorHint': 'Enter a mirror URL prefix; it takes effect once saved.',
      'card.save': 'Save',
      'card.install': 'Install engine',
      'card.installing': 'Installing',
      'card.installDisabled': 'The engine is installed; uninstall it before installing again',
      'card.start': 'Start engine',
      'card.stop': 'Stop engine',
      'card.uninstall': 'Uninstall engine',
      'card.uninstallHint': 'Uninstall the engine (keeps the mirror setting)',
      'card.duplicateTitle': 'Another Magpie plugin is installed in DSH. This plugin runs a fully separate built-in instance (own config directory, random ports) and will not conflict with it; be aware of the duplicated disk usage:',
      'card.lastInstallFailed': 'The last installation failed: {error}',
      'card.downloading': 'Downloading the Magpie engine.',
      'card.refreshDone': 'Status refreshed',
      'card.refreshFailed': 'Could not refresh status: {error}',
      'card.installStarted': 'Downloading the Magpie engine, please wait.',
      'card.installSubmitted': 'Installation submitted',
      'card.installFailed': 'Installation failed: {error}',
      'card.mirrorSaved': 'GitHub mirror saved',
      'card.mirrorCleared': 'Switched back to the official GitHub address',
      'card.mirrorSaveFailed': 'Could not save the mirror: {error}',
      'card.stopping': 'Stopping the engine.',
      'card.startingEngine': 'Starting the engine.',
      'card.stopped': 'Engine stopped',
      'card.started': 'Engine started',
      'card.stopFailed': 'Could not stop the engine: {error}',
      'card.startFailed': 'Could not start the engine: {error}',
      'card.uninstalling': 'Uninstalling the Magpie engine.',
      'card.uninstalled': 'Magpie engine uninstalled; the mirror setting was kept',
      'card.uninstallFailed': 'Could not uninstall the engine: {error}',

      'dialog.title': 'Uninstall "Magpie engine"?',
      'dialog.desc': 'Removes the engine program and its runtime data, keeping the GitHub mirror setting.',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Uninstall engine',
      'dialog.busy': 'Uninstalling.',
      'dialog.close': 'Close',
    }

    const PANEL_ID = 'magpie-workbench'
    const GUI_API = '/api/dsh-magpie/gui'
    const API_BASE = '/api/dsh-magpie'
    const BUNDLE_NAME = 'dsh-magpie'

    // Bound in apply() from DSH's locale service. Every visible string goes
    // through `t` so the panel follows the active language.
    let t = (key) => key

    // Set in apply() from DSH's official reflection service. Calling it opens
    // this bundle's detail page directly, in one step.
    let navigateToBundle = null

    // ---- Host appearance bridge --------------------------------------------
    // The embedded official GUI is a third-party document, so it cannot read
    // DSH's theme/locale services. The React shell observes both through the
    // host services and forwards a small, plain-JSON snapshot into the iframe
    // via postMessage; the script injected by the Host proxy applies it.
    const BRIDGE_CHANNEL = 'dsh-magpie:appearance'
    const appearance = { theme: null, locale: null } // current snapshot sent to every iframe
    const frameWindows = new Set() // live iframe contentWindows

    // Read the resolved palette from the host theme service. ThemeSnapshot.active
    // carries `colorScheme` ('light' | 'dark'); `getTheme()` is the current state.
    function readTheme(ctx) {
      try {
        const theme = ctx.get('theme')
        const snapshot = theme?.getTheme?.()
        const scheme = snapshot?.active?.colorScheme
        return scheme === 'dark' || scheme === 'light' ? scheme : null
      } catch {
        return null
      }
    }

    // LocaleSnapshot.active is the active locale id (e.g. 'zh', 'en').
    function readLocale(ctx) {
      try {
        const locale = ctx.get('locale')
        const snapshot = locale?.getSnapshot?.()
        return typeof snapshot?.active === 'string' ? snapshot.active : null
      } catch {
        return null
      }
    }

    function publishAppearance(ctx, patch) {
      Object.assign(appearance, patch)
      const message = { channel: BRIDGE_CHANNEL, theme: appearance.theme, locale: appearance.locale }
      for (const win of frameWindows) {
        // The payload is non-sensitive appearance data only. Use '*' because
        // the desktop shell's effective origin can be opaque; the injected
        // bridge ignores messages that do not match its exact channel.
        try { win.postMessage(message, '*') } catch { /* frame gone */ }
      }
    }

    function attachFrame(contentWindow) {
      if (!contentWindow) return () => {}
      frameWindows.add(contentWindow)
      // The freshly loaded document misses earlier broadcasts, so seed it once
      // with the latest snapshot as soon as it signals readiness (or immediately
      // if it is already there).
      try { contentWindow.postMessage({ channel: BRIDGE_CHANNEL, theme: appearance.theme, locale: appearance.locale }, '*') } catch { /* frame gone */ }
      return () => frameWindows.delete(contentWindow)
    }

    // Sidebar glyph: a line-style workbench window with model nodes, matching
    // the outlined icon language of DSH sidebar entries (currentColor stroke).
    // Built from React elements rather than injected SVG markup so the icon
    // stays inside the component tree, like the host's own line icons.
    function MagpieIcon({ size = 18 } = {}) {
      const s = typeof size === 'number' && size > 0 ? size : 18
      return h('svg', {
        width: s, height: s, viewBox: '0 0 36 36', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block' },
      },
        h('rect', { x: 4, y: 6, width: 28, height: 24, rx: 3 }),
        h('path', { d: 'M4 12 H32' }),
        h('circle', { cx: 8.5, cy: 9, r: 0.6, fill: 'currentColor', stroke: 'none' }),
        h('rect', { x: 8, y: 16, width: 8, height: 6, rx: 1.2 }),
        h('rect', { x: 20, y: 16, width: 8, height: 6, rx: 1.2 }),
        h('path', { d: 'M12 22 V26 M24 22 V26' }),
        h('circle', { cx: 12, cy: 27.5, r: 1, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 24, cy: 27.5, r: 1, fill: 'currentColor', stroke: 'none' }),
      )
    }

    // ---- Shared fetch helpers ---------------------------------------------
    async function apiGet(path) {
      const r = await fetch(`${API_BASE}${path}`, { headers: { accept: 'application/json' } })
      return r.json()
    }
    async function apiPost(path, body) {
      const r = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      return r.json()
    }

    // ---- 共享引擎状态 -------------------------------------------------------
    // 侧边栏状态点与插件页安装卡片共用同一份状态快照。本地发起的启停操作
    // 先发布过渡态，请求完成后立即发布真实状态，避免极快启停时轮询错过变化。
    const statusState = { snapshot: null, failed: false, listeners: new Set() }

    function publishStatus(info, failed = false) {
      statusState.snapshot = info
      statusState.failed = Boolean(failed)
      for (const fn of statusState.listeners) {
        try { fn(statusState.snapshot, statusState.failed) } catch { /* 单个订阅者异常不影响其他订阅者 */ }
      }
    }

    function subscribeStatus(fn) {
      statusState.listeners.add(fn)
      fn(statusState.snapshot, statusState.failed)
      return () => { statusState.listeners.delete(fn) }
    }

    async function refreshStatus() {
      try {
        const info = await apiGet('/install/status')
        publishStatus(info, !info || info.ok === false)
        return info
      } catch {
        publishStatus(null, true)
        return null
      }
    }

    // 本地操作进行中时发布过渡态；保留其余字段以维持状态点语义。
    function publishTransient(engineState) {
      const base = statusState.snapshot && typeof statusState.snapshot === 'object'
        ? statusState.snapshot
        : { ok: true, installed: true }
      publishStatus({ ...base, ok: true, engineState }, false)
    }

    // ---- 侧边栏入口：带引擎状态点的图标 ------------------------------------
    // 状态点严格复用 DSH 主题 token，叠加在官方线性图标右下角；
    // 组件订阅共享状态，由本地操作即时推送状态变化，不依赖定时轮询。
    // 样式在此组件内注入：侧边栏条目不经过 WorkbenchPanel / InstallCard，
    // 因此不能依赖它们内部的 <Styles>。
    const SIDEBAR_STATUS_CSS = `
.dsh-magpie-side-dot{position:absolute;right:-2px;bottom:-2px;width:6px;height:6px;border-radius:50%;box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1));pointer-events:none}
.dsh-magpie-side-dot[data-tone='success']{background:var(--dsw-alias-state-success-primary)}
.dsh-magpie-side-dot[data-tone='warn']{background:var(--dsw-alias-state-warn-primary)}
.dsh-magpie-side-dot[data-tone='error']{background:var(--dsw-alias-state-error-primary)}
.dsh-magpie-side-dot[data-tone='business']{background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-magpie-side-dot[data-tone='dimmed']{background:var(--dsw-alias-label-dimmed)}
.dsh-magpie-side-dot--pulse{animation:dsh-magpie-side-dot-pulse 1.1s var(--ds-ease-in-out,ease) infinite alternate}
@keyframes dsh-magpie-side-dot-pulse{from{opacity:.45}to{opacity:1}}
`

    // Map the install-status payload to a status dot. Returns null when the
    // engine binary is not installed (no dot), so the rail keeps its plain
    // official glyph until Magpie is actually present. Each state carries a
    // concise label for assistive technology and hover title.
    function sidebarStatus(info, failed) {
      if (failed || !info || info.ok === false) return { tone: 'dimmed', label: t('status.failed') }
      if (!info.installed) return null
      if (info.install && info.install.installing) return { tone: 'business', pulse: true, label: t('status.installing') }
      const state = info.engineState
      if (state === 'ready') return { tone: 'success', label: t('status.ready') }
      if (state === 'starting') return { tone: 'business', label: t('status.starting') }
      if (state === 'stopped') return { tone: 'dimmed', label: t('status.stopped') }
      return { tone: 'error', label: t('status.error') }
    }

    function StatusAwareIcon(props) {
      const raw = props && props.size
      const size = typeof raw === 'number' && raw > 0 ? raw : 18
      const [status, setStatus] = React.useState(() => sidebarStatus(statusState.snapshot, statusState.failed))

      React.useEffect(() => {
        const unsubscribe = subscribeStatus((info, failed) => setStatus(sidebarStatus(info, failed)))
        void refreshStatus()
        return unsubscribe
      }, [])

      return h('span', {
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size, lineHeight: 0 },
      },
        h('style', {}, SIDEBAR_STATUS_CSS),
        h(MagpieIcon, { size }),
        status
          ? h('span', {
              className: 'dsh-magpie-side-dot' + (status.pulse ? ' dsh-magpie-side-dot--pulse' : ''),
              'data-tone': status.tone,
              role: 'img',
              'aria-label': status.label,
              title: status.label,
            })
          : null,
      )
    }

    // ---- 模型工作台面板 ----------------------------------------------------
    function WorkbenchPanel() {
      const [url, setUrl] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [navHint, setNavHint] = React.useState(null)
      const [state, setState] = React.useState('checking') // checking | need-install | starting | ready
      const [modelsSync, setModelsSync] = React.useState(null) // null | { busy, result, error }
      const modelsToastTimer = React.useRef(null)
      const frameRef = React.useRef(null)
      const detachRef = React.useRef(null)

      function notifyModels(result) {
        setModelsSync(result)
        if (modelsToastTimer.current) clearTimeout(modelsToastTimer.current)
        modelsToastTimer.current = setTimeout(() => setModelsSync(null), result.error ? 6000 : 3500)
      }
      React.useEffect(() => () => {
        if (modelsToastTimer.current) clearTimeout(modelsToastTimer.current)
        if (detachRef.current) detachRef.current()
      }, [])

      // Manual model sync (the engine also auto-syncs once on start; this is
      // the on-demand re-sync button). Not invoked from any effect or timer.
      async function onLoadModels() {
        if (modelsSync?.busy) return
        setModelsSync({ busy: true, result: null, error: null })
        try {
          const data = await apiPost('/load-models', {})
          if (!data.ok) throw new Error(data.error || t('panel.syncFailed', { error: '' }))
          notifyModels({
            busy: false,
            result: t('panel.syncDone', { fetched: data.fetched, added: data.added, updated: data.updated }),
            error: null,
          })
        } catch (err) {
          notifyModels({ busy: false, result: null, error: t('panel.syncFailed', { error: err?.message ?? err }) })
        }
      }

      // Navigate to this bundle's own install card.
      // Only the official `pluginNavigation` service is used. The previous
      // fallback scanned the whole document for buttons whose text contained a
      // given substring and clicked them; that can hit an unrelated control
      // (a row whose title reads "卸载 DSH-Magpie", for instance) and DSH's
      // plugin rules forbid reading another plugin's DOM to estimate placement.
      // When the service is unavailable the user gets an explicit instruction.
      function openInstallPage() {
        if (typeof navigateToBundle === 'function' && navigateToBundle(BUNDLE_NAME)) {
          setNavHint(null)
          return
        }
        setNavHint(t('panel.navUnavailable'))
      }

      React.useEffect(() => {
        let alive = true
        // First check whether the embedded binary is installed at all.
        apiGet('/install/status').then((info) => {
          if (!alive) return
          publishStatus(info, !info || info.ok === false)
          if (!info.ok) throw new Error(info.error || t('error.statusFailed'))
          if (!info.installed) {
            setState('need-install')
            return
          }
          setState('starting')
          publishTransient('starting')
          return fetch(GUI_API, { headers: { accept: 'application/json' } })
            .then((r) => r.json())
            .then((data) => {
              if (!alive) return
              if (data.ok && data.url) {
                setUrl(data.url)
                setError(null)
                setState('ready')
                void refreshStatus()
              } else {
                throw new Error(data.error ?? t('panel.startFailed'))
              }
            })
        }).catch((err) => {
          if (alive) setError(String(err?.message ?? err))
        })
        return () => { alive = false }
      }, [])

      return h(
        'div',
        { className: 'dsh-magpie-workbench' },
        h(Styles),
        // 面板工具栏：左侧「加载模型」手动同步，右侧「插件详情」
        h('div', { className: 'dsh-magpie-toolbar' },
          h('button', {
            className: btnClass('ghost', 'sm'),
            style: { marginRight: 'auto' },
            title: t('panel.loadModelsHint'),
            disabled: Boolean(modelsSync?.busy),
            onClick: onLoadModels,
          }, modelsSync?.busy
            ? h('span', {}, h(Spinner, { small: true }), t('panel.loading'))
            : t('panel.loadModels')),
          h('button', {
            className: btnClass('ghost', 'sm'),
            onClick: openInstallPage,
          }, t('panel.details')),
        ),
        modelsSync && !modelsSync.busy
          ? h('div', {
              role: 'status',
              className: 'dsh-magpie-toast',
              'data-kind': modelsSync.error ? 'error' : 'success',
            }, modelsSync.error || modelsSync.result)
          : null,
        error ? h('div', { className: 'dsh-magpie-notice dsh-magpie-notice--banner', 'data-tone': 'error', role: 'alert' }, error) : null,
        navHint
          ? h('div', {
              role: 'status',
              className: 'dsh-magpie-notice dsh-magpie-notice--banner',
              'data-tone': 'info',
            }, navHint)
          : null,
        url
          ? h('iframe', {
              ref: (node) => {
                if (detachRef.current) detachRef.current()
                detachRef.current = null
                frameRef.current = node
                if (node) detachRef.current = attachFrame(node.contentWindow)
              },
              // A full document navigation replaces contentWindow; re-attach
              // on every load so the new document receives the seed/broadcasts.
              onLoad: (event) => {
                if (detachRef.current) detachRef.current()
                frameRef.current = event.currentTarget
                detachRef.current = attachFrame(event.currentTarget.contentWindow)
              },
              src: url,
              title: t('panel.title'),
              // SECURITY: the GUI is served from this DSH origin, so
              // `allow-same-origin` makes the embedded third-party page a real
              // document of the DSH origin — it can read DSH storage and call
              // DSH HTTP routes. That is a known, documented limitation of this
              // plugin, not an accident: serving the GUI from its own loopback
              // origin made the iframe render blank inside DSH's Electron
              // window and had to be reverted. The sandbox still blocks
              // popups, top navigation and pointer lock, and the plugin never
              // treats the GUI as trusted. See README "安全边界".
              // `allow-popups-to-escape-sandbox` is deliberately NOT set: it
              // would let the embedded GUI spawn a window outside the sandbox.
              sandbox: 'allow-same-origin allow-scripts allow-forms allow-modals allow-downloads',
              style: { flex: 1, width: '100%', border: 0, background: 'var(--dsw-alias-bg-base)' },
              allow: 'clipboard-read; clipboard-write; fullscreen',
            })
          : state === 'need-install'
            ? h('div', { className: 'dsh-magpie-center' },
                h('div', { className: 'dsh-magpie-section__title' }, t('panel.needInstallTitle')),
                h('div', { className: 'dsh-magpie-section__desc', style: { maxWidth: '360px' } },
                  t('panel.needInstallDesc')),
                h('button', {
                  className: btnClass('primary', 'md'),
                  style: { marginTop: '4px' },
                  onClick: openInstallPage,
                }, t('panel.needInstallAction')),
              )
            : state === 'checking'
              ? h('div', { className: 'dsh-magpie-center' }, t('panel.checking'))
              : error
                ? h('div', { className: 'dsh-magpie-center' }, t('panel.startFailed'))
                : h('div', { className: 'dsh-magpie-center' }, t('panel.starting')),
      )
    }

    // ---- 插件管理页：安装 / 设置卡片 --------------------------------------
    // A tiny inline spinner used by buttons while an action is in flight.
    function Spinner({ small }) {
      return h('span', {
        'aria-hidden': true,
        className: 'dsh-magpie-spinner' + (small ? ' dsh-magpie-spinner--sm' : ''),
        style: { verticalAlign: '-3px', marginRight: '6px' },
      })
    }
    // Download progress bar: determinate when the server reports a total,
    // indeterminate shimmer when only bytes received are known.
    function DownloadProgress({ progress }) {
      const received = Number(progress?.received) || 0
      const total = Number(progress?.total) || 0
      const ratio = total > 0 ? Math.min(1, received / total) : null
      const mb = (n) => `${(n / 1048576).toFixed(1)} MB`
      const percent = ratio === null ? null : Math.round(ratio * 100)
      return h('div', { className: 'dsh-magpie-progress' },
        h('div', { className: 'dsh-magpie-progress__meta' },
          h('span', {}, t('card.downloading')),
          h('span', {}, ratio === null ? mb(received) : `${percent}%  ${mb(received)} / ${mb(total)}`),
        ),
        h('div', { className: 'dsh-magpie-progress__track' },
          h('div', {
            className: 'dsh-magpie-progress__fill' + (ratio === null ? ' dsh-magpie-progress__fill--indeterminate' : ''),
            style: ratio === null ? undefined : { width: `${ratio * 100}%` },
          }),
        ),
      )
    }

    // ---- DSH 官方风格样式 --------------------------------------------------
    // 复刻自已安装 DSH 0.2.2-rc.5 的 primitives 构建产物与官方插件管理页样式。
    // 参照 DSH 开发规范：不 require primitives 包，只复刻 markup/CSS，
    // 只保留主题 token；结构性 token 与扩展 alias 均提供 fallback。
    // 官方引擎 GUI（下方 iframe）不受这些样式影响。
    const MAGPIE_CSS = `
/* ---- Button：对齐官方 Button primitive ---- */
.dsh-magpie-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:none;border-radius:var(--dsw-radius-md,6px);cursor:pointer;font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent;padding:0 14px;transition:background .14s ease,border-color .14s ease}
.dsh-magpie-btn--md{height:36px}
.dsh-magpie-btn--sm{height:28px;font-size:12px;line-height:18px;padding:0 10px;border-radius:var(--dsw-radius-sm,5px)}
.dsh-magpie-btn--primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-on-color,var(--dsw-alias-bg-base)))}
@media(hover:hover){.dsh-magpie-btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}}
.dsh-magpie-btn--outline{border:.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));background:transparent}
@media(hover:hover){.dsh-magpie-btn--outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}}
.dsh-magpie-btn--ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.dsh-magpie-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-bg-layer-2))}
.dsh-magpie-btn:disabled{cursor:not-allowed;opacity:.4}
.dsh-magpie-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
/* DSH primitives 无独立 danger 变体：动作行用描边错误色，实心错误色仅留给确认框 */
.dsh-magpie-btn--danger{border:.5px solid var(--dsw-alias-state-error-primary);background:transparent;color:var(--dsw-alias-state-error-primary)}
@media(hover:hover){.dsh-magpie-btn--danger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}}
.dsh-magpie-btn--danger.dsh-magpie-btn--solid{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-on-color,var(--dsw-alias-bg-base)))}
@media(hover:hover){.dsh-magpie-btn--danger.dsh-magpie-btn--solid:hover:not(:disabled){filter:brightness(1.08)}}

/* ---- Input / Field：对齐官方 Input + ConfigField ---- */
.dsh-magpie-field{display:flex;flex-direction:column;gap:6px;font-size:13px}
.dsh-magpie-field__label{font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-magpie-field__input{box-sizing:border-box;width:100%;height:34px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,6px);outline:none;background:var(--dsw-alias-bg-layer-1);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-magpie-field__input::placeholder{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary))}
.dsh-magpie-field__input:focus{border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));box-shadow:inset 0 0 0 .5px var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-magpie-field__hint{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
@media(pointer:coarse){.dsh-magpie-field__input{font-size:16px}}


/* ---- Tag：对齐官方 Tag primitive ---- */
.dsh-magpie-tag{display:inline-flex;align-items:center;border-radius:999px;padding:1px 8px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap}
.dsh-magpie-tag[data-tone='neutral']{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dsh-magpie-tag[data-tone='outline']{border:.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));color:var(--dsw-alias-label-secondary)}
.dsh-magpie-tag[data-tone='success']{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-magpie-tag[data-tone='warning']{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary)}

/* ---- 已安装状态卡片：对齐官方 settings-card + Tag ---- */
.dsh-magpie-status{display:flex;align-items:flex-start;gap:12px;padding:14px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1))}
.dsh-magpie-status__check{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-magpie-status__body{display:flex;flex-direction:column;gap:7px;min-width:0;flex:1}
.dsh-magpie-status__head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-magpie-status__title{font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-magpie-status__meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-magpie-status__code{padding:1px 7px;border-radius:var(--dsw-radius-sm,5px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:18px}

/* ---- Notice：官方设置区提示条风格 ---- */
.dsh-magpie-notice{display:flex;align-items:flex-start;gap:8px;padding:9px 12px;border-radius:var(--dsw-radius-md,6px);font-size:12px;line-height:1.6}
.dsh-magpie-notice[data-tone='error']{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,var(--dsw-alias-bg-layer-1));border:.5px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 26%,transparent);color:var(--dsw-alias-state-error-primary)}
.dsh-magpie-notice[data-tone='warning']{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,var(--dsw-alias-bg-layer-1));border:.5px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 26%,transparent);color:var(--dsw-alias-state-warn-primary)}
.dsh-magpie-notice[data-tone='info']{background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
/* banner：置于 tone 规则之后并以复合选择器保证覆盖，视觉为分隔线式提示 */
.dsh-magpie-notice.dsh-magpie-notice--banner{border-radius:0;border-width:0 0 .5px}

/* ---- Section / 布局 ---- */
.dsh-magpie-workbench{display:flex;flex-direction:column;height:100%;width:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
/* 面板工具栏：位于 iframe 上方，右对齐；复用官方 token 与细分隔线 */
.dsh-magpie-toolbar{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;min-height:36px;padding:4px 10px;border-bottom:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.dsh-magpie-section{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary)}
.dsh-magpie-section__title{font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-magpie-section__desc{font-size:13px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-magpie-list{margin:6px 0 0;padding-left:18px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-divider{height:.5px;background:var(--dsw-alias-border-l2);margin:2px 0}
.dsh-magpie-muted{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}

/* ---- Spinner：对齐官方 Spinner primitive ---- */
.dsh-magpie-spinner{display:inline-block;position:relative;flex:none;width:20px;height:20px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);animation:dsh-magpie-spin .8s linear infinite}
.dsh-magpie-spinner::after{content:"";position:absolute;inset:-2px;border-radius:50%;background:conic-gradient(var(--dsw-alias-brand-primary) 72deg,transparent 0);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 2px),#000 0);mask:radial-gradient(farthest-side,transparent calc(100% - 2px),#000 0)}
.dsh-magpie-spinner--sm{width:14px;height:14px;border-width:1.5px}
@keyframes dsh-magpie-spin{to{transform:rotate(360deg)}}

/* ---- Progress：DSH 无官方 primitive，采用官方 token 的细条样式 ---- */
.dsh-magpie-progress{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:var(--dsw-radius-md,6px);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2)}
.dsh-magpie-progress__meta{display:flex;justify-content:space-between;gap:12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-progress__track{height:6px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.dsh-magpie-progress__fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:width .25s ease}
.dsh-magpie-progress__fill--indeterminate{width:35%;animation:dsh-magpie-indeterminate 1.2s ease-in-out infinite}
@keyframes dsh-magpie-indeterminate{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}

/* ---- Modal：对齐官方 Modal primitive（卸载引擎确认）---- */
.dsh-magpie-modal-root{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px}
.dsh-magpie-modal-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.46));backdrop-filter:var(--dsw-mask-blur,blur(2px));animation:dsh-magpie-modal-in var(--ds-transition-duration,.16s) var(--ds-ease-in-out,ease)}
.dsh-magpie-modal{box-sizing:border-box;position:relative;z-index:1;display:flex;flex-direction:column;width:100%;max-width:420px;border-radius:var(--dsw-radius-panel,14px);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-2));box-shadow:var(--dsw-elevation-prominent,0 18px 48px rgba(0,0,0,.26));animation:dsh-magpie-modal-in var(--ds-transition-duration,.16s) var(--ds-ease-in-out,ease);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px}
.dsh-magpie-modal:focus{outline:none}
/* 标题与描述同属一个紧凑内容组；按钮区与内容区分隔（官方 Modal 分组规范） */
.dsh-magpie-modal__content{display:flex;flex-direction:column;gap:12px;padding:22px 24px 0}
.dsh-magpie-modal__header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.dsh-magpie-modal__title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsh-magpie-modal__close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin:-2px -4px 0 0;border:none;border-radius:var(--dsw-radius-sm,5px);background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary)}
@media(hover:hover){.dsh-magpie-modal__close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}}
.dsh-magpie-modal__desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-modal__footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:28px 24px 24px}
/* 危险确认按钮：与官方 dangerButton 一致，将 primary 填充覆盖为错误色 */
.dsh-magpie-modal__confirm{--dsw-alias-button-primary-fill:var(--dsw-alias-state-error-primary);--dsw-alias-button-primary-hover:var(--dsw-alias-state-error-primary)}
@keyframes dsh-magpie-modal-in{0%{opacity:0}100%{opacity:1}}

/* ---- Toast：对齐官方 Toast primitive（顶部居中浮层，宽度随内容）---- */
.dsh-magpie-toast{position:fixed;top:40px;left:50%;z-index:1100;pointer-events:none;display:flex;align-items:center;gap:10px;width:max-content;max-width:min(640px,calc(100vw - 48px));padding:12px 16px;border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-toast-bg,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-toast-label,var(--dsw-alias-label-primary));box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.18));font-size:14px;line-height:22px;transform:translateX(-50%);animation:dsh-magpie-toast-in .16s ease-out}
.dsh-magpie-toast[data-kind='error']{color:var(--dsw-alias-state-error-primary)}
.dsh-magpie-toast[data-kind='success']{color:var(--dsw-alias-state-success-primary)}
@keyframes dsh-magpie-toast-in{0%{opacity:0;transform:translate(-50%,-6px)}100%{opacity:1;transform:translate(-50%,0)}}

@media(prefers-reduced-motion:reduce){
  .dsh-magpie-modal-mask,.dsh-magpie-modal,.dsh-magpie-toast{animation:none}
  .dsh-magpie-spinner,.dsh-magpie-progress__fill--indeterminate{animation:none}
}
`

    // 官方风格 Button 的类名拼装；Styles 在两个面板内各自注入一次样式。
    function btnClass(...parts) {
      return ['dsh-magpie-btn', ...parts.filter(Boolean).map((p) => 'dsh-magpie-btn--' + p)].join(' ')
    }
    function Styles() {
      return h('style', {}, MAGPIE_CSS)
    }

    // ---- 卸载引擎确认框：对齐官方插件管理页 ConfirmDialog -----------------
    // 官方风格：标题「卸载「X」？」无图标 + 一句精准描述；标题与描述成组，
    // 按钮区右对齐并分隔；取消 outline、确认 primary 覆盖为错误色；
    // 打开时聚焦取消、Esc 关闭、焦点回到触发元素。
    function TrashIcon({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto', color: 'var(--dsw-alias-state-error-primary)' },
      },
        h('path', { d: 'M3 6h18' }),
        h('path', { d: 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2' }),
        h('path', { d: 'M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6' }),
        h('path', { d: 'M10 11v6M14 11v6' }),
      )
    }

    function UninstallEngineDialog({ onCancel, onConfirm, busy }) {
      const cancelRef = React.useRef(null)
      const panelRef = React.useRef(null)

      React.useEffect(() => {
        const previouslyFocused = document.activeElement
        cancelRef.current?.focus()
        return () => { try { previouslyFocused?.focus?.() } catch { /* element may be gone */ } }
      }, [])

      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape' && !busy) { event.preventDefault(); onCancel(); return }
          if (event.key === 'Tab') {
            const items = panelRef.current?.querySelectorAll('button:not(:disabled)')
            if (!items || items.length === 0) { event.preventDefault(); panelRef.current?.focus(); return }
            const first = items[0]
            const last = items[items.length - 1]
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
          }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [busy, onCancel])

      return h('div', {
        className: 'dsh-magpie-modal-root',
        onClick: (event) => { if (event.target === event.currentTarget && !busy) onCancel() },
      },
        h('div', { className: 'dsh-magpie-modal-mask', 'aria-hidden': true, onClick: (event) => { if (!busy) onCancel() } }),
        h('div', {
          ref: panelRef,
          className: 'dsh-magpie-modal',
          role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': 'dsh-magpie-uninstall-engine-title',
          'aria-describedby': 'dsh-magpie-uninstall-engine-desc',
          tabIndex: -1,
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { className: 'dsh-magpie-modal__content' },
            h('div', { className: 'dsh-magpie-modal__header' },
              h('h2', { id: 'dsh-magpie-uninstall-engine-title', className: 'dsh-magpie-modal__title' }, t('dialog.title')),
              h('button', {
                type: 'button', className: 'dsh-magpie-modal__close', 'aria-label': t('dialog.close'),
                disabled: busy, onClick: onCancel,
              },
                h('svg', {
                  width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
                  'aria-hidden': true, style: { display: 'block' },
                },
                  h('path', { d: 'M6 6l12 12M18 6 6 18' }),
                ),
              ),
            ),
            h('p', { id: 'dsh-magpie-uninstall-engine-desc', className: 'dsh-magpie-modal__desc' },
              t('dialog.desc')),
          ),
          h('div', { className: 'dsh-magpie-modal__footer' },
            h('button', {
              ref: cancelRef, className: btnClass('outline', 'md'),
              disabled: busy, onClick: onCancel,
            }, t('dialog.cancel')),
            h('button', {
              className: btnClass('primary', 'md') + ' dsh-magpie-modal__confirm',
              disabled: busy, onClick: onConfirm,
            }, busy ? h('span', {}, h(Spinner, { small: true }), t('dialog.busy')) : t('dialog.confirm')),
          )
        )
      )
    }

    // ---- 已安装状态卡片 ----------------------------------------------------
    // 对齐官方 card/panel + Tag 风格，把原来两行裸文本组织成有层次的状态摘要。
    function CheckIcon() {
      return h('span', {
        'aria-hidden': true,
        className: 'dsh-magpie-status__check',
      },
        h('svg', {
          width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
          style: { display: 'block' },
        }, h('path', { d: 'M20 6 9 17l-5-5' })),
      )
    }

    function InstalledStatus({ info }) {
      const version = info.version || info.install?.lastResult?.tag || ''
      const running = info.engineState === 'ready'
      return h('div', { className: 'dsh-magpie-status' },
        h(CheckIcon),
        h('div', { className: 'dsh-magpie-status__body' },
          h('div', { className: 'dsh-magpie-status__head' },
            h('span', { className: 'dsh-magpie-status__title' }, t('card.installed')),
            h('span', {
              className: 'dsh-magpie-tag',
              'data-tone': running ? 'success' : 'neutral',
            }, running ? t('card.running') : t('card.idle')),
          ),
          h('div', { className: 'dsh-magpie-status__meta' },
            h('code', { className: 'dsh-magpie-status__code' }, info.binaryName || 'magpie'),
            version ? h('span', { className: 'dsh-magpie-tag', 'data-tone': 'outline' }, version) : null,
          ),
        ),
      )
    }

    function InstallCard() {
      const [info, setInfo] = React.useState(null)
      const [mirror, setMirror] = React.useState('')
      const [confirmUninstall, setConfirmUninstall] = React.useState(false)
      const [busy, setBusy] = React.useState('') // '' or the key of the active button
      const [toast, setToast] = React.useState(null) // { kind: success|error|info, text }
      const toastTimer = React.useRef(null)

      function notify(kind, text) {
        setToast({ kind, text })
        if (toastTimer.current) clearTimeout(toastTimer.current)
        // Keep success/error messages long enough to read; info is brief.
        toastTimer.current = setTimeout(() => setToast(null), kind === 'error' ? 6000 : 3500)
      }
      React.useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current) }, [])

      function refresh(options = {}) {
        const { silent = false } = options
        return apiGet('/install/status').then((data) => {
          if (!data.ok) throw new Error(data.error || t('error.statusFailed'))
          setInfo(data)
          publishStatus(data, false)
          // Only sync the mirror field for user-triggered/initial refreshes.
          // Silent polling during install must not clobber an address the user
          // is currently typing into the input.
          if (!silent) setMirror(data.settings?.mirror || '')
          if (!silent) notify('info', t('card.refreshDone'))
          return data
        }).catch((err) => {
          if (!silent) notify('error', t('card.refreshFailed', { error: err?.message ?? err }))
          // Silent polling must not produce unhandled rejections.
          return null
        })
      }

      React.useEffect(() => {
        let alive = true
        apiGet('/install/status').then((data) => {
          if (!alive) return
          if (data.ok) {
            setInfo(data)
            setMirror(data.settings?.mirror || '')
          } else notify('error', data.error || t('error.statusFailed'))
        }).catch((err) => { if (alive) notify('error', String(err?.message ?? err)) })
        return () => { alive = false }
      }, [])

      // Poll while installing — silent so it doesn't spam toasts.
      React.useEffect(() => {
        if (!info?.install?.installing) return
        const timer = setInterval(() => { void refresh({ silent: true }) }, 1200)
        return () => clearInterval(timer)
      }, [info?.install?.installing])

      async function withAction(key, fn) {
        setBusy(key)
        try {
          await fn()
        } finally {
          setBusy('')
        }
      }

      async function onInstall() {
        await withAction('install', async () => {
          notify('info', t('card.installStarted'))
          try {
            const data = await apiPost('/install', {})
            if (!data.ok) throw new Error(data.error || t('error.installRequestFailed'))
            await refresh({ silent: true })
            await refreshStatus()
            notify('success', t('card.installSubmitted'))
          } catch (err) {
            notify('error', t('card.installFailed', { error: err?.message ?? err }))
          }
        })
      }

      async function onSave() {
        await withAction('save', async () => {
          try {
            const data = await apiPost('/install/config', { mirror })
            if (!data.ok) throw new Error(data.error || t('error.saveFailed'))
            await refresh({ silent: true })
            notify('success', mirror ? t('card.mirrorSaved') : t('card.mirrorCleared'))
          } catch (err) {
            notify('error', t('card.mirrorSaveFailed', { error: err?.message ?? err }))
          }
        })
      }

      async function onToggleEngine() {
        await withAction('engine', async () => {
          const stopping = info?.engineState === 'ready'
          const action = stopping ? 'stop' : 'start'
          notify('info', stopping ? t('card.stopping') : t('card.startingEngine'))
          // Publish the transient state immediately so the sidebar dot reflects
          // the operation even when start/stop completes within milliseconds.
          publishTransient(stopping ? 'stopped' : 'starting')
          try {
            const data = await apiPost(`/${action}`, {})
            if (!data.ok) throw new Error(data.error || t(action === 'stop' ? 'error.stopFailed' : 'error.startFailed'))
            await refresh({ silent: true })
            notify('success', stopping ? t('card.stopped') : t('card.started'))
          } catch (err) {
            await refreshStatus()
            notify('error', (stopping ? t('card.stopFailed', { error: err?.message ?? err }) : t('card.startFailed', { error: err?.message ?? err })))
          }
        })
      }

      function onUninstallEngine() {
        setConfirmUninstall(true)
      }

      async function doUninstallEngine() {
        setConfirmUninstall(false)
        await withAction('uninstall-engine', async () => {
          notify('info', t('card.uninstalling'))
          try {
            const data = await apiPost('/uninstall-engine', {})
            if (!data.ok) throw new Error(data.error || t('error.uninstallFailed'))
            await refresh({ silent: true })
            await refreshStatus()
            notify('success', t('card.uninstalled'))
          } catch (err) {
            notify('error', t('card.uninstallFailed', { error: err?.message ?? err }))
          }
        })
      }

      // Buttons dim while another action is running and show their own spinner.
      const btnContent = (key, text) => busy === key ? h('span', {}, h(Spinner, { small: true }), text) : text
      // Keep other actions visually dimmed while one is in flight (official disabled state).
      const dim = (key) => (busy && busy !== key ? { opacity: 0.4 } : undefined)

      const installed = Boolean(info?.installed)
      const installing = Boolean(info?.install?.installing)
      const progress = info?.install?.progress

      return h(
        'div',
        { className: 'dsh-magpie-section' },
        h(Styles),
        h('div', { className: 'dsh-magpie-section__title' }, t('card.title')),

        // 已安装：有层次的状态卡片；未安装：简短说明
        installed
          ? h(InstalledStatus, { info })
          : h('div', { className: 'dsh-magpie-section__desc' },
              t('card.notInstalled')),

        // duplicate detection — only other Magpie plugins inside DSH.
        info?.detection?.hasDuplicate
          ? h('div', { className: 'dsh-magpie-notice', 'data-tone': 'warning' },
              h('div', {}, t('card.duplicateTitle')),
              h('ul', { className: 'dsh-magpie-list' },
                info.detection.duplicates.map((d, i) =>
                  h('li', { key: i }, `${d.name}${d.detail ? ` — ${d.detail}` : ''}${d.path ? ` (${d.path})` : ''}`)
                )
              )
            )
          : null,

        // install error / last result
        info?.install?.error
          ? h('div', { className: 'dsh-magpie-notice', 'data-tone': 'error' }, t('card.lastInstallFailed', { error: info.install.error }))
          : null,
        installing
          ? h(DownloadProgress, { progress })
          : null,

        // mirror config
        h('div', { className: 'dsh-magpie-field' },
          h('div', { className: 'dsh-magpie-row' },
            h('span', { className: 'dsh-magpie-field__label' }, t('card.mirrorLabel')),
            (info?.settings?.mirror)
              ? h('span', { className: 'dsh-magpie-tag', 'data-tone': 'success' }, t('card.mirrorActive'))
              : null,
          ),
          h('div', { className: 'dsh-magpie-row' },
            h('input', {
              type: 'text',
              className: 'dsh-magpie-field__input',
              style: { flex: '1 1 320px', minWidth: '220px', width: 'auto' },
              value: mirror,
              placeholder: t('card.mirrorPlaceholder'),
              onChange: (e) => setMirror(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter' && !busy) void onSave() },
            }),
            h('button', {
              className: btnClass('outline', 'md'),
              style: dim('save'), disabled: Boolean(busy), onClick: onSave,
            }, btnContent('save', t('card.save'))),
          ),
          h('div', { className: 'dsh-magpie-field__hint' }, t('card.mirrorHint')),
        ),

        // actions
        h('div', { className: 'dsh-magpie-row' },
          h('button', {
            className: btnClass('primary', 'md'),
            style: dim('install'), disabled: Boolean(busy) || installing || installed, onClick: onInstall,
            title: installed ? t('card.installDisabled') : undefined,
          }, btnContent('install', installing ? t('card.installing') : t('card.install'))),
          h('button', {
            className: btnClass('outline', 'md'),
            style: dim('engine'), disabled: Boolean(busy) || !installed, onClick: onToggleEngine,
          }, btnContent('engine', info?.engineState === 'ready' ? t('card.stop') : t('card.start'))),
          h('button', {
            className: btnClass('outline', 'md', 'danger'),
            style: dim('uninstall-engine'), disabled: Boolean(busy) || !installed,
            'aria-label': t('card.uninstall'), onClick: onUninstallEngine,
            title: t('card.uninstallHint'),
          }, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
            h(TrashIcon, { size: 14 }),
            btnContent('uninstall-engine', t('card.uninstall')),
          )),
        ),

        // unified feedback toast for every action
        toast
          ? h('div', {
              role: 'status',
              className: 'dsh-magpie-toast',
              'data-kind': toast.kind === 'error' ? 'error' : toast.kind === 'success' ? 'success' : 'info',
            }, toast.text)
          : null,
        confirmUninstall
          ? h(UninstallEngineDialog, {
              onCancel: () => setConfirmUninstall(false),
              onConfirm: doUninstallEngine,
              busy: busy === 'uninstall-engine',
            })
          : null,
      )
    }

    return {
      // `theme` is a hard dependency: the appearance bridge seeds the embedded
      // GUI from the current palette during apply(), so the theme service must
      // be registered before this plugin starts.
      inject: ['slots', 'locale', 'theme'],
      apply(ctx) {
        // Register this plugin's dictionaries, then bind a translator. The
        // service re-reads the active locale on every projection, so the panel
        // follows a language switch without re-registering.
        ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-magpie: dictionaries')
        t = ctx.locale.bind(LOCALE_NS)

        // Seed the appearance bridge from the host's current snapshot, then
        // keep it in sync with the official theme/locale change events. Both
        // listeners are effects owned by this plugin's context.
        publishAppearance(ctx, { theme: readTheme(ctx), locale: readLocale(ctx) })
        ctx.effect(() => ctx.on('theme/change', (snapshot) => {
          publishAppearance(ctx, { theme: snapshot?.active?.colorScheme ?? null })
        }), 'dsh-magpie: theme bridge')
        ctx.effect(() => ctx.on('locale/change', (snapshot) => {
          publishAppearance(ctx, { locale: typeof snapshot?.active === 'string' ? snapshot.active : null })
        }), 'dsh-magpie: locale bridge')
        // A freshly loaded GUI document asks for the current snapshot. The
        // message is scoped to our own channel and only accepted from the
        // iframe this plugin created (same-origin check).
        ctx.effect(() => {
          const onMessage = (event) => {
            // Accept the handshake only from an iframe this plugin currently
            // tracks, so another same-origin frame cannot drive the bridge.
            if (!frameWindows.has(event.source)) return
            const data = event.data
            if (!data || data.channel !== `${BRIDGE_CHANNEL}:ready`) return
            publishAppearance(ctx, {})
          }
          window.addEventListener('message', onMessage)
          return () => window.removeEventListener('message', onMessage)
        }, 'dsh-magpie: iframe appearance handshake')

        // DSH exposes an official navigation service from the Plugins panel.
        // It is provided only while that panel is mounted AND the current peer
        // may call `pluginManager/listBundles`, so declaring it in `inject`
        // would keep this plugin pending on a page without access. Read it
        // optionally at call time instead; when it is absent `openInstallPage`
        // shows an explicit localized instruction instead of guessing at the
        // Plugin Manager's DOM.
        const readNavigation = () => {
          try {
            return ctx.get('pluginNavigation') ?? null
          } catch {
            return null
          }
        }
        navigateToBundle = (name) => {
          const navigation = readNavigation()
          if (!navigation || typeof navigation.openBundle !== 'function') return false
          navigation.openBundle(name)
          return true
        }
        // Left sidebar entry.
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 8, label: () => t('panel.title') },
            StatusAwareIcon,
          ),
        )
        // Main panel showing the official Magpie GUI.
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            { name: 'main', key: PANEL_ID },
            WorkbenchPanel,
          ),
        )
        // Installation / settings card on this bundle's own Plugins page.
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-magpie' },
            InstallCard,
          ),
        )
      },
    }
  },
})
