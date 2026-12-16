import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  createMagpieEngine, UI_MOUNT, DEFAULT_MIRROR, normalizeMirror,
  detectExistingMagpieCached, managedBinaryInfo, invalidateDuplicateCache,
} from './magpie-engine.js'

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const DATA_DIR = join(DSH_HOME, 'dsh-magpie-engine')
const LEGACY_DATA_DIR = join(DSH_HOME, 'magpie-shell-engine')
const SETTINGS_FILE = join(DSH_HOME, 'dsh-magpie-settings.json')
const LEGACY_MIGRATION_MARKER = join(DSH_HOME, '.dsh-magpie-legacy-migrated')

const BUNDLE_PACKAGE = 'dsh-magpie'

const DEFAULT_SETTINGS = {
  mirror: DEFAULT_MIRROR,
}

function sanitizeSettings(input) {
  const source = input && typeof input === 'object' ? input : {}
  return {
    mirror: normalizeMirror(source.mirror ?? DEFAULT_MIRROR),
  }
}

async function migrateLegacyData(logger) {
  const marker = LEGACY_MIGRATION_MARKER
  try {
    const { access } = await import('node:fs/promises')
    await access(marker)
    return
  } catch {
  }
  try {
    const { access, mkdir, cp, writeFile, readdir } = await import('node:fs/promises')
    await access(LEGACY_DATA_DIR)
    await mkdir(DATA_DIR, { recursive: true })
    for (const name of ['config', 'agent-home', 'data', 'state']) {
      const from = join(LEGACY_DATA_DIR, 'magpie', name)
      const to = join(DATA_DIR, 'magpie', name)
      try {
        await access(from)
        const entries = await readdir(from)
        await mkdir(to, { recursive: true })
        let copied = 0
        for (const entry of entries) {
          try {
            await cp(join(from, entry), join(to, entry), { recursive: true, force: true })
            copied++
          } catch {
          }
        }
        if (copied) logger?.info?.(`[dsh-magpie] migrated legacy ${name} (${copied} entries)`)
      } catch {
      }
    }
    await writeFile(marker, new Date().toISOString(), 'utf8')
  } catch {
  }
}

export const inject = ['webServer', 'settings', 'pluginManager']

export function apply(ctx) {
  const migration = migrateLegacyData(ctx.logger).catch((error) => {
    ctx.logger?.warn?.(`[dsh-magpie] legacy data migration failed: ${String(error?.message ?? error)}`)
  })
  const settingsReady = migration.then(() => loadSettings())

  let settings = { ...DEFAULT_SETTINGS }
  let settingsLoaded = false
  let saveQueue = Promise.resolve()
  let disposed = false

  async function loadSettings() {
    const { readFile, unlink } = await import('node:fs/promises')
    try {
      const text = await readFile(SETTINGS_FILE, 'utf8')
      settings = sanitizeSettings(JSON.parse(text))
    } catch {
      try {
        const text = await readFile(join(DATA_DIR, 'settings.json'), 'utf8')
        const migrated = sanitizeSettings(JSON.parse(text))
        settings = migrated
        settingsLoaded = true
        try {
          await saveSettings(migrated)
          await unlink(join(DATA_DIR, 'settings.json')).catch(() => {})
          ctx.logger?.info?.('[dsh-magpie] migrated settings out of engine data directory')
        } catch (error) {
          // 写盘失败：内存仍保留迁移来的配置（writeSettings 已回滚为 migrated），
          // 旧文件也保留供下次重试；记录警告，不静默丢弃、不误报成功。
          settings = migrated
          ctx.logger?.warn?.(`[dsh-magpie] could not persist migrated settings, keeping in memory: ${String(error?.message ?? error)}`)
        }
      } catch {
        settings = { ...DEFAULT_SETTINGS }
      }
    }
    settingsLoaded = true
    return settings
  }

  async function saveSettings(next) {
    const run = saveQueue.then(() => writeSettings(next))
    saveQueue = run.catch(() => {})
    return run
  }

  async function writeSettings(next) {
    const { writeFile, rename, mkdir, rm } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    if (!settingsLoaded) {
      throw new Error('settings are still loading; retry in a moment')
    }
    const previous = settings
    settings = sanitizeSettings({ ...settings, ...next })
    const body = JSON.stringify(settings, null, 2)
    const tmp = `${SETTINGS_FILE}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await mkdir(dirname(SETTINGS_FILE), { recursive: true })
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, SETTINGS_FILE)
    } catch (error) {
      // 写盘失败时回滚内存，避免 UI 显示"已生效"但重启后回退的分叉。
      settings = previous
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }
    return settings
  }

  const engine = createMagpieEngine({
    dataDir: DATA_DIR,
    logger: ctx.logger,
    getMirror: () => settings.mirror,
  })

  const disposers = []

  const CORDIS_ROOT = Symbol.for('cordis.root')
  function resolveRoot() {
    try {
      const root = ctx[CORDIS_ROOT]
      if (root && typeof root.on === 'function' && typeof root.parallel === 'function') return root
    } catch {
    }
    try {
      const root = ctx.root
      if (root && root !== ctx && typeof root.on === 'function') return root
    } catch {
    }
    return ctx
  }
  const eventHost = resolveRoot()
  const pluginManager = ctx.pluginManager ?? eventHost.pluginManager
  let removeStarted = false
  let purgeDone = false
  let purgeTimer = null

  function disposeUninstallEvents() {
    try { disposeOperation?.() } catch { }
    if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
  }

  async function bundleStillInstalled() {
    try {
      const bundles = await pluginManager?.listBundles?.()
      if (!Array.isArray(bundles)) {
        ctx.logger?.warn?.('[dsh-magpie] uninstall: listBundles() did not return an array; keeping data')
        return true
      }
      const self = bundles.find((b) => b && b.name === BUNDLE_PACKAGE)
      return Boolean(self && self.installed)
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-magpie] uninstall: could not confirm bundle removal, keeping data: ${String(error?.message ?? error)}`)
      return true
    }
  }

  async function purgeAll() {
    const { rm } = await import('node:fs/promises')
    let lastRmError = null
    invalidateDuplicateCache()
    try {
      try { await engine.stop() } catch { }
      try { await engine.close() } catch { }

      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          await rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
          lastRmError = null
          break
        } catch (error) {
          lastRmError = error
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      }
      await rm(LEGACY_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
      await rm(SETTINGS_FILE, { force: true }).catch(() => {})
      await rm(LEGACY_MIGRATION_MARKER, { force: true }).catch(() => {})
      if (lastRmError) {
        ctx.logger?.warn?.(`[dsh-magpie] uninstall: data removal incomplete: ${String(lastRmError?.message ?? lastRmError)}`)
        return { ok: false, error: String(lastRmError?.message ?? lastRmError) }
      }
      ctx.logger?.info?.('[dsh-magpie] uninstalled: engine, data and mirror settings removed')
      return { ok: true }
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-magpie] uninstall cleanup failed: ${String(error?.message ?? error)}`)
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  const disposeOperation = eventHost.on('plugin-manager/operation', (op) => {
    if (!op || typeof op !== 'object') return
    const reason = op.reason
    const stage = op.stage
    const target = String(op.target ?? '')

    if (reason === 'install' || stage === 'enable') {
      removeStarted = false
      const wasPending = Boolean(purgeTimer)
      if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
      if (wasPending) disposeUninstallEvents()
      return
    }

    if (reason !== 'remove' || stage !== 'remove') return
    if (target !== BUNDLE_PACKAGE && !(target === '' && removeStarted)) return

    if (op.phase === 'started') {
      removeStarted = true
      return
    }
    if (op.phase === 'unknown') {
      removeStarted = false
      if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
      return
    }
    if (op.phase !== 'settled') return
    if (op.application !== 'applied') {
      removeStarted = false
      if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
      return
    }

    const applied = removeStarted && op.application === 'applied'
    removeStarted = false
    if (!applied || purgeDone || purgeTimer) return

    purgeTimer = setTimeout(() => {
      purgeTimer = null
      void (async () => {
        if (purgeDone) return
        let stillInstalled = true
        try {
          stillInstalled = await bundleStillInstalled()
        } catch {
          stillInstalled = true
        }
        if (stillInstalled) {
          ctx.logger?.info?.('[dsh-magpie] remove settled but bundle is still installed (update path); keeping data')
          disposeUninstallEvents()
          return
        }
        purgeDone = true
        disposeUninstallEvents()
        await purgeAll()
      })()
    }, 1500)
  })

  let operationEpoch = 0
  let maintenance = false
  function bumpEpoch() {
    operationEpoch++
    return operationEpoch
  }
  function epochChanged(epoch) {
    return epoch !== operationEpoch
  }

  function sendJson(res, code, body) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }

  function isLoopbackHost(host) {
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(host ?? ''))
  }

  function dshOrigin() {
    try {
      const raw = ctx.webServer?.getOrigin?.()
      return raw ? new URL(raw).origin : null
    } catch {
      return null
    }
  }

  function admit(req, res) {
    const host = String(req.headers.host ?? '')
    if (!isLoopbackHost(host)) {
      sendJson(res, 403, { ok: false, error: 'forbidden' })
      return false
    }
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin' && site !== 'none') {
      sendJson(res, 403, { ok: false, error: 'forbidden site' })
      return false
    }
    const origin = req.headers.origin
    if (origin) {
      let originOrigin = null
      try { originOrigin = new URL(origin).origin } catch { }
      const sameOrigin = originOrigin === `http://${host}` || originOrigin === `https://${host}`
      const advertisedOrigin = dshOrigin()
      const advertised = advertisedOrigin && originOrigin === advertisedOrigin
      if (!originOrigin || !(sameOrigin || advertised)) {
        sendJson(res, 403, { ok: false, error: 'forbidden origin' })
        return false
      }
    }
    return true
  }

  const MAX_BODY_BYTES = 1024 * 1024
  class BodyTooLargeError extends Error {
    constructor() {
      super(`request body exceeds ${MAX_BODY_BYTES} bytes`)
      this.name = 'BodyTooLargeError'
      this.statusCode = 413
    }
  }
  async function readBody(req) {
    const chunks = []
    let size = 0
    let tooLarge = false
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > MAX_BODY_BYTES) {
        tooLarge = true
        continue
      }
      if (!tooLarge) chunks.push(buf)
    }
    if (tooLarge) throw new BodyTooLargeError()
    if (chunks.length === 0) return {}
    const body = Buffer.concat(chunks).toString('utf8')
    try { return JSON.parse(body) } catch { return {} }
  }

  const MAX_DIAG_BYTES = 2 * 1024 * 1024
  async function appendDiag(file, line) {
    try {
      const { appendFile, stat, rename, rm } = await import('node:fs/promises')
      try {
        const info = await stat(file)
        if (info.size > MAX_DIAG_BYTES) {
          await rm(`${file}.1`, { force: true }).catch(() => {})
          await rename(file, `${file}.1`).catch(() => {})
        }
      } catch { }
      await appendFile(file, line, 'utf8')
    } catch { }
  }

  function diag(line) {
    void appendDiag(join(DATA_DIR, 'host-diag.log'), `[${new Date().toISOString()}] ${line}\n`)
  }

  function registerRoute(route) {
    try {
      disposers.push(ctx.webServer.register(route))
    } catch (error) {
      const message = String(error?.message ?? error)
      if (!message.includes('duplicate')) throw error
      ctx.logger?.warn?.(`[dsh-magpie] route ${route.path} already registered; keeping the existing one (${message})`)
    }
  }


  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/install/status',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      const s = engine.status()
      const managed = managedBinaryInfo(DATA_DIR)
      const detection = await detectExistingMagpieCached({ dataDir: DATA_DIR })
      sendJson(res, 200, {
        ok: true,
        installed: managed.exists,
        binaryName: managed.name,
        version: s.version,
        engineState: s.state,
        gatewayUrl: s.gatewayUrl,
        available: s.available,
        error: s.error,
        install: s.install,
        settings: { mirror: settings.mirror },
        detection,
      })
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/install/config',
    handler: async (req, res) => {
      if (!admit(req, res)) return
      try { await settingsReady } catch { }
      if (req.method === 'GET' || req.method === 'HEAD') {
        return sendJson(res, 200, { ok: true, settings: { mirror: settings.mirror } })
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        try {
          const body = await readBody(req)
          const next = {}
          if (body.mirror !== undefined) next.mirror = normalizeMirror(body.mirror)
          const saved = await saveSettings(next)
          return sendJson(res, 200, { ok: true, settings: saved })
        } catch (error) {
          const code = error instanceof BodyTooLargeError ? 413 : 500
          return sendJson(res, code, { ok: false, error: String(error?.message ?? error) })
        }
      }
      return sendJson(res, 405, { ok: false, error: 'method not allowed' })
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/install',
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      let body
      try {
        body = await readBody(req)
      } catch (error) {
        const code = error instanceof BodyTooLargeError ? 413 : 500
        return sendJson(res, code, { ok: false, error: String(error?.message ?? error) })
      }
      const mirror = body.mirror === undefined ? undefined : normalizeMirror(body.mirror)
      try { await settingsReady } catch { }
      if (disposed) return sendJson(res, 503, { ok: false, code: 'shuttingDown', error: 'plugin is shutting down' })
      if (maintenance) return sendJson(res, 503, { ok: false, code: 'maintenance', error: 'maintenance in progress, please retry shortly' })
      // 入口即 bump epoch：使在途的 GUI 代理请求失效并重试，避免它们用旧
      // 端口/密钥发出注定失败的请求。engine.install 内部再按代次校验写回。
      const epoch = bumpEpoch()
      void engine.install({ mirror }).then((result) => {
        if (disposed || epoch !== operationEpoch) return
        bumpEpoch()
        ctx.logger?.info?.(`[dsh-magpie] manual install finished: ${result.tag}`)
      }).catch((error) => {
        ctx.logger?.warn?.(`[dsh-magpie] manual install failed: ${String(error?.message ?? error)}`)
      })
      sendJson(res, 202, { ok: true, accepted: true })
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/uninstall-engine',
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      if (maintenance) return sendJson(res, 503, { ok: false, code: 'maintenance', error: 'maintenance in progress, please retry shortly' })
      // 同步置位，封住 check 与 set 之间的竞态窗口（import 是 await 挂起点）。
      maintenance = true
      let lastRmError = null
      try {
        const { rm } = await import('node:fs/promises')
        bumpEpoch()
        engine.cancelInstall()
        invalidateDuplicateCache()
        // 与在途安装串行化：先取消并等待其结算，避免下载完成后把二进制
        // 写回已被删除的目录或再次拉起子进程。
        await engine.waitForInstallSettled()
        try { await engine.stop() } catch { }
        for (let attempt = 0; attempt < 10; attempt++) {
          try {
            await rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
            lastRmError = null
            break
          } catch (error) {
            lastRmError = error
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
        }
        await rm(LEGACY_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
        if (lastRmError) {
          ctx.logger?.warn?.(`[dsh-magpie] uninstall-engine: data removal incomplete: ${String(lastRmError?.message ?? lastRmError)}`)
          return sendJson(res, 500, {
            ok: false,
            error: `数据目录仍被占用，请稍后重试：${DATA_DIR}`,
          })
        }
        ctx.logger?.info?.('[dsh-magpie] engine uninstalled: binary and data removed (mirror settings kept)')
        return sendJson(res, 200, { ok: true, uninstalled: true })
      } catch (error) {
        ctx.logger?.warn?.(`[dsh-magpie] uninstall-engine failed: ${String(error?.message ?? error)}`)
        return sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
      } finally {
        maintenance = false
      }
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/status',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      const s = engine.status()
      sendJson(res, 200, {
        ok: true,
        state: s.state,
        available: s.available,
        version: s.version,
        error: s.error,
        gatewayUrl: s.gatewayUrl,
        dataDir: DATA_DIR,
        install: s.install,
      })
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/gui',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      if (maintenance) return sendJson(res, 503, { ok: false, code: 'maintenance', error: 'maintenance in progress, please retry shortly' })
      if (engine.isInstalling()) return sendJson(res, 503, { ok: false, code: 'reinstalling', error: 'Magpie engine is being reinstalled, please retry shortly' })
      if (engine.status().state !== 'ready') {
        try { await engine.start() } catch (error) {
          return sendJson(res, 503, { ok: false, error: String(error?.message ?? error) })
        }
      }
      sendJson(res, 200, { ok: true, url: `${UI_MOUNT}/` })
    },
  })

  registerRoute({
    kind: 'prefix',
    path: UI_MOUNT,
    handler: async (req, res) => {
      if (!admit(req, res)) return
      if (maintenance) return sendJson(res, 503, { ok: false, code: 'maintenance', error: 'maintenance in progress, please retry shortly' })
      if (engine.isInstalling()) return sendJson(res, 503, { ok: false, code: 'reinstalling', error: 'Magpie engine is being reinstalled, please retry shortly' })
      const epoch = operationEpoch
      const url = new URL(req.url || '/', 'http://localhost')
      const upstreamPath = url.pathname.slice(UI_MOUNT.length) || '/'
      try {
        const deadline = Date.now() + 30000
        while (engine.status().state !== 'ready') {
          if (epochChanged(epoch)) throw new Error('engine changed during GUI request; retry')
          if (Date.now() > deadline) throw new Error('engine did not become ready in time')
          await engine.start()
          if (engine.status().state === 'ready') break
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await engine.proxy(req, res, upstreamPath + url.search)
            return
          } catch (error) {
            diag(`proxy attempt ${attempt} failed: ${String(error?.message ?? error)} | method=${req.method} path=${upstreamPath}`)
            if (res.headersSent) throw error
            if (attempt === 2) throw error
            if (epochChanged(epoch)) throw new Error('engine changed during GUI request; retry')
            await engine.start()
            await new Promise((resolve) => setTimeout(resolve, 150))
          }
        }
      } catch (error) {
        diag(`ui route failed: ${String(error?.message ?? error)} | method=${req.method} path=${upstreamPath}`)
        if (!res.headersSent) sendJson(res, 503, { ok: false, error: String(error?.message ?? error) })
        else res.end()
      }
    },
  })

  for (const action of ['start', 'stop', 'reset']) {
    registerRoute({
      kind: 'exact',
      path: `/api/dsh-magpie/${action}`,
      handler: async (req, res) => {
        if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        if (!admit(req, res)) return
        if (maintenance) return sendJson(res, 503, { ok: false, code: 'maintenance', error: 'maintenance in progress, please retry shortly' })
        try {
          if (action === 'start') {
            const before = engine.status().state
            const epoch = operationEpoch
            const s = await engine.start()
            if (epochChanged(epoch)) throw new Error('engine changed during start; retry')
            if (before !== s.state || s.state === 'ready') {
              bumpEpoch()
            }
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/`, error: s.error })
          } else if (action === 'stop') {
            bumpEpoch()
            const s = await engine.stop()
            sendJson(res, 200, { ok: true, state: s.state })
          } else {
            if (maintenance) return sendJson(res, 503, { ok: false, code: 'maintenance', error: 'maintenance in progress, please retry shortly' })
            maintenance = true
            try {
              bumpEpoch()
              engine.cancelInstall()
              await engine.waitForInstallSettled()
              await engine.stop()
              const { rm } = await import('node:fs/promises')
              // 删除 home 前后各 bump 一次：期间到达的 GUI 请求捕获到的 epoch
              // 会因此失效并重试，不会在 home 被删时使用/拉起子进程。
              bumpEpoch()
              await rm(join(DATA_DIR, 'magpie'), { recursive: true, force: true })
              bumpEpoch()
              const s = await engine.start()
              bumpEpoch()
              sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/` })
            } finally {
              maintenance = false
            }
          }
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    })
  }

  void settingsReady.then(async () => {
    if (disposed) return
    if (!managedBinaryInfo(DATA_DIR).exists) {
      ctx.logger?.info?.('[dsh-magpie] engine not installed; skipping automatic start')
      return
    }
    try {
      const s = await engine.start()
      if (disposed) return
      bumpEpoch()
      if (s.state !== 'ready') {
        ctx.logger?.warn?.(`[dsh-magpie] automatic engine start ended in state=${s.state}: ${s.error ?? ''}`)
        return
      }
      ctx.logger?.info?.(`[dsh-magpie] engine started at ${s.gatewayUrl}`)
    } catch (error) {
      if (!disposed) ctx.logger?.warn?.(`[dsh-magpie] automatic engine start failed: ${String(error?.message ?? error)}`)
    }
  }).catch((error) => {
    if (!disposed) ctx.logger?.warn?.(`[dsh-magpie] settings load failed: ${String(error?.message ?? error)}`)
  })

  return async () => {
    disposed = true
    for (const disposer of disposers) disposer()
    if (!removeStarted && !purgeTimer) disposeUninstallEvents()
    invalidateDuplicateCache()
    // 等待在途设置写入排空后再关闭引擎：避免在途 config POST 在卸载清理
    // 删除 SETTINGS_FILE 之后又把镜像配置写回，留下残留。
    await saveQueue
    await engine.close()
  }
}
