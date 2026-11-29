/**
 * @local/dsh-magpie — Host half (manual-install edition).
 *
 * Uninstall follows DSH's official plugin lifecycle. apply() returns a disposer
 * that tears down what this plugin registered (HTTP routes, event listeners,
 * the running child process); DSH calls it on uninstall, update, disable and
 * shutdown. To additionally remove the engine binary, its data and the GitHub
 * mirror config ONLY on a genuine bundle uninstall, we listen to the two
 * official events from @deepseek-ai/dsh-plugin-manager:
 *   - 'plugin-manager/update-state' marks an in-progress update (step=removing)
 *   - 'plugin-manager/operation' reports settled(remove, applied, target=self)
 * An update also runs a remove internally, but it is preceded by update-state,
 * so it is excluded. No globalThis, cwd probing or fixed delays are used.
 *
 * HTTP routes (loopback only, under the DSH origin):
 *   GET  /api/dsh-magpie/status            engine + install status
 *   GET  /api/dsh-magpie/install/status    install state, mirror, duplicate detection
 *   POST /api/dsh-magpie/install/config    save GitHub mirror / settings
 *   POST /api/dsh-magpie/install           start manual download (async)
 *   POST /api/dsh-magpie/uninstall-engine  manually remove the engine (keeps mirror settings)
 *   GET  /api/dsh-magpie/gui               embedded GUI URL (starts engine on demand)
 *   GET  /api/dsh-magpie/ui/*              reverse proxy to the official Web UI
 *   POST /api/dsh-magpie/start / stop / reset
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  createMagpieEngine, UI_MOUNT, DEFAULT_MIRROR, normalizeMirror,
  detectExistingMagpie, managedBinaryInfo,
} from './magpie-engine.js'

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const DATA_DIR = join(DSH_HOME, 'dsh-magpie-engine')
const LEGACY_DATA_DIR = join(DSH_HOME, 'magpie-shell-engine')
// Credential reference the Magpie gateway profiles authenticate through.
// DSH marks `apiKeyEnv` as a secret, so `settings.describe()` redacts it from
// the descriptor's value/base/user views. A model sync that rebuilds a provider
// from those views would silently drop this field and leave the route with no
// credential at all ("No API key for provider: magpie"). Keep the reference as
// a plugin-owned constant so writes always restore it.
const MAGPIE_GATEWAY_CREDENTIAL = 'MAGPIE_GATEWAY_KEY'
// Plugin settings live OUTSIDE the engine data directory so a reset (which
// clears DATA_DIR/magpie) never destroys the user's mirror.
const SETTINGS_FILE = join(DSH_HOME, 'dsh-magpie-settings.json')
// Migration marker lives outside DATA_DIR so it survives engine resets and
// the one-time legacy migration is not repeated.
const LEGACY_MIGRATION_MARKER = join(DSH_HOME, '.dsh-magpie-legacy-migrated')

// Bundle package name, matched against the official operation event's target.
const BUNDLE_PACKAGE = 'dsh-magpie'

const DEFAULT_SETTINGS = {
  mirror: DEFAULT_MIRROR,
}

// Only these keys are persisted/exposed. Keeps the settings file free of
// abandoned fields (e.g. the old `autoStart`, which is not implemented).
function sanitizeSettings(input) {
  const source = input && typeof input === 'object' ? input : {}
  return {
    mirror: normalizeMirror(source.mirror ?? DEFAULT_MIRROR),
  }
}

/**
 * One-time migration from the pre-rename data directory. Copies user-owned
 * Magpie state (config, agent home, plugins) into the new directory while
 * keeping the new directory's already-downloaded binary and cache.
 */
async function migrateLegacyData(logger) {
  const marker = LEGACY_MIGRATION_MARKER
  try {
    const { access } = await import('node:fs/promises')
    await access(marker)
    return // already migrated
  } catch {
    // no marker yet — continue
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
            // Skip locked/unreadable entry; the engine will recreate it.
          }
        }
        if (copied) logger?.info?.(`[dsh-magpie] migrated legacy ${name} (${copied} entries)`)
      } catch {
        // Missing in legacy dir — nothing to migrate for this part.
      }
    }
    await writeFile(marker, new Date().toISOString(), 'utf8')
  } catch {
    // Legacy directory absent or unreadable — nothing to migrate.
  }
}

export const inject = ['webServer', 'settings', 'credentials', 'pluginManager']

/** DSH selector levels accepted as reasoningEfforts keys by llm-pi-ai. */
const DSH_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** Turn one Magpie `/v1/models` entry into a DSH llm-pi-ai model profile. */
function toDshModel(m) {
  if (!m || typeof m.id !== 'string' || !m.id) return null
  const positive = (value) => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }
  // Normalize the label to a string: a gateway returning an object/array here
  // would otherwise crash DSH's model picker at render time.
  const label = [m.magpie_label, m.display_name, m.name].find((v) => typeof v === 'string' && v)
  const model = {
    id: m.id,
    name: label || m.id,
    contextWindow: positive(m.context_window ?? m.context_length ?? m.max_input_tokens) || 1000000,
    maxTokens: positive(m.max_output_tokens) || 128000,
  }
  const input = Array.isArray(m.modalities?.input)
    ? m.modalities.input.filter((v) => v === 'text' || v === 'image')
    : []
  if (input.length) model.input = input
  const efforts = {}
  if (Array.isArray(m.reasoning_levels)) {
    for (const level of m.reasoning_levels) {
      if (level === 'ultra') continue // DSH has no matching selector level
      const key = level === 'none' ? 'off' : level
      if (typeof key === 'string' && DSH_THINKING_LEVELS.has(key)) efforts[key] = level
    }
  }
  if (Object.keys(efforts).length) model.reasoningEfforts = efforts
  return model
}

/** Resolve a Magpie OpenAI-compatible base URL to its models endpoint. */
function modelsUrlFromBase(base) {
  let value = typeof base === 'string' ? base.trim().replace(/\/+$/, '') : ''
  if (!value) value = 'http://127.0.0.1:3425/v1'
  return /\/v1$/i.test(value) ? `${value}/models` : `${value}/v1/models`
}

export function apply(ctx) {
  // Migration must finish before any engine work.
  const migration = migrateLegacyData(ctx.logger).catch((error) => {
    ctx.logger?.warn?.(`[dsh-magpie] legacy data migration failed: ${String(error?.message ?? error)}`)
  })

  // ---- Settings persistence (mirror, etc.) --------------------------------
  let settings = { ...DEFAULT_SETTINGS }

  async function loadSettings() {
    const { readFile, unlink } = await import('node:fs/promises')
    try {
      const text = await readFile(SETTINGS_FILE, 'utf8')
      settings = sanitizeSettings(JSON.parse(text))
    } catch {
      // One-time migration: older versions stored settings inside DATA_DIR.
      // Pull the mirror out, then remove the stale file so nothing is left over.
      try {
        const text = await readFile(join(DATA_DIR, 'settings.json'), 'utf8')
        settings = sanitizeSettings(JSON.parse(text))
        await saveSettings(settings)
        await unlink(join(DATA_DIR, 'settings.json')).catch(() => {})
        ctx.logger?.info?.('[dsh-magpie] migrated settings out of engine data directory')
      } catch {
        settings = { ...DEFAULT_SETTINGS }
      }
    }
    return settings
  }

  async function saveSettings(next) {
    const { writeFile } = await import('node:fs/promises')
    settings = sanitizeSettings({ ...settings, ...next })
    await writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8')
    return settings
  }

  const engine = createMagpieEngine({
    dataDir: DATA_DIR,
    logger: ctx.logger,
    getMirror: () => settings.mirror,
  })

  const disposers = []

  // ---- Official-uninstall driven cleanup -----------------------------------
  // A genuine bundle uninstall is a `remove` operation that settles as
  // `applied` and is NOT followed by a reinstall. An update performs the same
  // internal remove, then immediately installs the new version. We deliberately
  // do NOT rely on `plugin-manager/update-state`: its emission depends on an
  // optional `requestId`, so a programmatic update without one emits NO
  // update-state at all (verified in @deepseek-ai/dsh-plugin-manager source:
  // `if (requestId !== undefined) emit('plugin-manager/update-state', ...)`).
  // Instead: after a remove settles we wait briefly, cancel on any following
  // install, and finally confirm with listBundles() that the bundle is really
  // gone before performing the destructive purge.
  const eventHost = ctx.root ?? ctx
  const pluginManager = ctx.pluginManager ?? eventHost.pluginManager
  let removeStarted = false
  let purgeDone = false
  let purgeTimer = null

  function disposeUninstallEvents() {
    try { disposeOperation?.() } catch { /* best effort */ }
    if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
  }

  // Final safety gate: never delete user data unless the manager confirms the
  // bundle is no longer installed. Fail closed on any uncertainty.
  async function bundleStillInstalled() {
    try {
      const bundles = await pluginManager?.listBundles?.()
      if (!Array.isArray(bundles)) return true
      const self = bundles.find((b) => b && b.name === BUNDLE_PACKAGE)
      return Boolean(self && self.installed)
    } catch {
      return true
    }
  }

  // Remove every artifact this plugin created: the engine binary + private
  // data, the GitHub mirror settings file and the migration marker.
  // Invoked only for a genuine uninstall.
  async function purgeAll() {
    const { rm } = await import('node:fs/promises')
    let lastRmError = null
    try {
      try { await engine.stop() } catch { /* best effort */ }
      try { await engine.close() } catch { /* best effort */ }
      // Windows keeps file handles briefly after the child exits; retry before
      // giving up so a transient lock does not strand the ~100 MB binary.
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

    // Any install / re-enable supersedes a pending purge. During an update the
    // manager removes this bundle and then immediately installs the new one;
    // that install arrives after the remove's settled event, which is exactly
    // why we defer the purge and watch for it here.
    if (reason === 'install' || stage === 'enable') {
      removeStarted = false
      if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
      return
    }

    if (reason !== 'remove' || stage !== 'remove') return
    // The manager reports the bare package name for a remove; tolerate an
    // empty/null target while a removal for this bundle is already pending.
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
    // DSH's application enum has five members, not three: `restart-required`
    // is the default when no HMR service is present, and `overridden` means a
    // higher-priority layer won. Only `applied` proves the bundle is really
    // gone, so anything else clears the pending state rather than purging.
    if (op.application !== 'applied') {
      removeStarted = false
      if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
      return
    }

    const applied = removeStarted && op.application === 'applied'
    removeStarted = false
    if (!applied || purgeDone || purgeTimer) return

    // Defer so an update's immediate reinstall can cancel the purge. Even if
    // that install event is missed, the listBundles() gate below is authoritative.
    purgeTimer = setTimeout(() => {
      purgeTimer = null
      void (async () => {
        if (purgeDone) return
        if (await bundleStillInstalled()) {
          ctx.logger?.info?.('[dsh-magpie] remove settled but bundle is still installed (update path); keeping data')
          return
        }
        purgeDone = true
        disposeUninstallEvents()
        await purgeAll()
      })()
    }, 1500)
  })

  // Bumped by install and reset so a long async operation (GUI proxy) can
  // detect that the gateway port changed mid-flight and abort.
  let operationEpoch = 0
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

  // The DSH GUI origin, used to reject cross-site state-changing requests.
  // Computed lazily because the webServer service may settle after apply().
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
    // CSRF defence. This check applies to EVERY method, not only state-changing
    // ones: `GET /gui` and `GET /ui/*` have side effects (they start the
    // downloaded engine and can trigger a settings/credential sync), so a
    // cross-site <img>/fetch(no-cors) must not be able to drive them.
    // Browsers attach Sec-Fetch-Site/Origin on cross-site requests; a
    // malicious page cannot forge these headers. Requests without either
    // header (curl, CLI tools) are not browser-CSRF-capable and pass.
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin' && site !== 'none') {
      sendJson(res, 403, { ok: false, error: 'forbidden site' })
      return false
    }
    const origin = req.headers.origin
    if (origin) {
      let originOrigin = null
      try { originOrigin = new URL(origin).origin } catch { /* malformed */ }
      // A genuine same-origin request's Origin always equals scheme://Host.
      // Accept both http and https variants of this Host, plus the DSH-
      // advertised origin when available.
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
  async function readBody(req) {
    const chunks = []
    let size = 0
    let tooLarge = false
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > MAX_BODY_BYTES) {
        tooLarge = true
        // Keep draining without retaining data, so a multi-byte UTF-8 sequence
        // is never split across chunks and decoded twice into replacement chars.
        continue
      }
      if (!tooLarge) chunks.push(buf)
    }
    if (tooLarge || chunks.length === 0) return {}
    // Decode once, as a whole: per-chunk toString() corrupts multi-byte chars
    // that straddle a TCP chunk boundary.
    const body = Buffer.concat(chunks).toString('utf8')
    try { return JSON.parse(body) } catch { return {} }
  }

  const MAX_DIAG_BYTES = 2 * 1024 * 1024
  async function appendDiag(file, line) {
    // Keep diagnostic logs bounded: rotate to .1 once they exceed the cap.
    // Best effort only — never let logging affect the request path.
    try {
      const { appendFile, stat, rename, rm } = await import('node:fs/promises')
      try {
        const info = await stat(file)
        if (info.size > MAX_DIAG_BYTES) {
          await rm(`${file}.1`, { force: true }).catch(() => {})
          await rename(file, `${file}.1`).catch(() => {})
        }
      } catch { /* file absent — fine */ }
      await appendFile(file, line, 'utf8')
    } catch { /* logging must never throw */ }
  }

  function diag(line) {
    void appendDiag(join(DATA_DIR, 'host-diag.log'), `[${new Date().toISOString()}] ${line}\n`)
  }

  function registerRoute(route) {
    try {
      disposers.push(ctx.webServer.register(route))
    } catch (error) {
      if (!String(error?.message ?? error).includes('duplicate')) throw error
    }
  }

  // ---- Install / settings / detection routes ------------------------------

  // ---- Model sync: Magpie gateway -> DSH llm-pi-ai provider ----------------
  // `syncModelsFromEngine()` is the single source of truth for pulling the
  // model catalogue from the plugin's OWN embedded engine and merging it into
  // DSH's `llm-pi-ai.magpie` provider. It is called by the manual "加载模型"
  // route and, automatically, once after each engine start.
  let syncInFlight = null

  async function syncModelsFromEngine() {
    // Coalesce concurrent callers (manual click + auto-sync racing on start).
    if (syncInFlight) return syncInFlight
    syncInFlight = (async () => {
      const descriptor = (ctx.settings?.describe?.() ?? [])
        .find((row) => row && row.ns === 'llm-pi-ai')

      // Source is ALWAYS the plugin's OWN embedded engine - never the desktop
      // Magpie. The built-in engine runs on its private, isolated data dir
      // and a random loopback port, so the two instances never conflict. We
      // also write that gateway URL into the route's baseURL so DSH calls
      // these models through the built-in engine too, keeping the model
      // list and the calling endpoint consistent.
      const live = engine.status()
      if (live.state !== 'ready' || !live.gatewayUrl) {
        throw new Error('内置 Magpie 引擎未运行。请先在插件详情页启动引擎，再加载模型。')
      }
      const currentProvider = descriptor?.value?.providers?.magpie
      const base = live.gatewayUrl
      const url = modelsUrlFromBase(base)
      // The gateway can accept connections before its /v1/models handler is
      // fully warmed up. Retry a few times for the automatic sync in particular.
      let response = null
      let lastError = null
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          response = await fetch(url, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(15000),
          })
          if (response.ok) break
          lastError = new Error(`模型列表请求失败：HTTP ${response.status} (${url})`)
        } catch (error) {
          lastError = error
        }
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 400))
      }
      if (!response || !response.ok) throw lastError || new Error(`模型列表请求失败 (${url})`)
      const payload = await response.json()
      const data = Array.isArray(payload?.data) ? payload.data : []
      const mapped = data.map(toDshModel).filter(Boolean)
      if (mapped.length === 0) throw new Error('Magpie 网关未返回任何可用模型')

      // Merge with the existing catalog: add missing ids, refresh metadata
      // of ids already present, and keep every unrelated model untouched.
      // `settings.update()` merges plain objects but REPLACES arrays, so the
      // whole list must be rebuilt here. Reading it from a descriptor that is
      // momentarily unavailable would yield `[]` and silently delete every
      // model the user configured, so an unreadable provider aborts instead.
      if (!currentProvider || typeof currentProvider !== 'object') {
        throw new Error('无法读取 DSH 的 llm-pi-ai → magpie provider 配置，已中止同步以免覆盖现有模型。请重启 DSH 后重试。')
      }
      const existing = Array.isArray(currentProvider.models) ? currentProvider.models : []
      const byId = new Map()
      for (const model of existing) {
        if (model && typeof model.id === 'string') byId.set(model.id, model)
      }
      let added = 0
      let updated = 0
      for (const model of mapped) {
        if (byId.has(model.id)) {
          updated++
          byId.set(model.id, { ...byId.get(model.id), ...model })
        } else {
          added++
          byId.set(model.id, model)
        }
      }
      const models = [...byId.values()]

      // Write back the WHOLE provider profile, not just `models`. DSH's
      // strict validator re-parses the full route, so route-level fields
      // (`api`, `baseURL`, `apiKeyEnv`, ...) must be present or models that
      // the installed catalog does not describe are rejected as "needs an
      // api". Reusing the descriptor's value keeps the ordinary fields, but
      // NOT `apiKeyEnv`: DSH marks it a secret and redacts it from every
      // descriptor view, so it must be restored explicitly. Otherwise the
      // route loses its credential and pi-ai reports
      // "No API key for provider: magpie" on the next request.
      const providerPatch = { ...(currentProvider || {}), models }
      if (!providerPatch.api) providerPatch.api = 'openai-completions'
      // Restore the credential reference from the plugin-owned constant;
      // never trust the redacted descriptor to carry it.
      providerPatch.apiKeyEnv = MAGPIE_GATEWAY_CREDENTIAL
      // DSH must call these models through the same built-in gateway we
      // discovered them from, not the desktop Magpie on 3425.
      providerPatch.baseURL = `${base.replace(/\/+$/, '')}/v1`
      await ctx.settings.update(
        'llm-pi-ai',
        { providers: { magpie: providerPatch } },
        descriptor?.revision,
      )

      // The built-in gateway needs no real key, but pi-ai's OpenAI client
      // insists on an apiKey for the route. Keep the referenced credential
      // populated with a harmless placeholder so DSH requests are admitted.
      // IMPORTANT: only write when the credential is absent. An unconditional
      // `set(..., 'magpie')` would destroy a real secret the user may have
      // stored under MAGPIE_GATEWAY_KEY.
      if (providerPatch.apiKeyEnv) {
        try {
          const existing = await ctx.credentials?.resolve?.(providerPatch.apiKeyEnv)
          if (!existing) {
            await ctx.credentials?.set?.(providerPatch.apiKeyEnv, 'magpie')
          }
        } catch (error) {
          ctx.logger?.warn?.(`[dsh-magpie] could not ensure gateway credential: ${String(error?.message ?? error)}`)
        }
      }
      ctx.logger?.info?.(`[dsh-magpie] loaded ${mapped.length} models from ${url} (added ${added}, updated ${updated})`)
      return {
        ok: true,
        source: base,
        fetched: mapped.length,
        added,
        updated,
        total: models.length,
      }
    })().finally(() => { syncInFlight = null })
    return syncInFlight
  }

  // Automatically sync once after the engine becomes ready. The built-in
  // gateway uses a random loopback port that changes on every start/restart,
  // so sync is needed both to refresh the catalogue and to update `baseURL`.
  // Deduplicate by gateway URL: consecutive start() calls that reuse an
  // already-ready engine must not trigger repeated syncs. A failed auto-sync
  // clears the marker so a later start can retry.
  let autoSyncedGateway = null
  function autoSyncAfterStart() {
    const s = engine.status()
    if (s.state !== 'ready' || !s.gatewayUrl) return
    if (autoSyncedGateway === s.gatewayUrl) return
    autoSyncedGateway = s.gatewayUrl
    void syncModelsFromEngine().then((result) => {
      ctx.logger?.info?.(`[dsh-magpie] auto-synced ${result.fetched} models after engine start (${s.gatewayUrl})`)
    }).catch((error) => {
      if (autoSyncedGateway === s.gatewayUrl) autoSyncedGateway = null
      ctx.logger?.warn?.(`[dsh-magpie] auto model sync after engine start failed: ${String(error?.message ?? error)}`)
    })
  }

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/load-models',
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      try {
        const result = await syncModelsFromEngine()
        sendJson(res, 200, result)
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
      }
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/install/status',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      const s = engine.status()
      const managed = managedBinaryInfo(DATA_DIR)
      const detection = await detectExistingMagpie({ dataDir: DATA_DIR })
      sendJson(res, 200, {
        ok: true,
        installed: managed.exists,
        binaryName: managed.name,
        binaryPath: managed.file,
        version: s.version,
        engineState: s.state,
        install: s.install,
        settings: { ...settings },
        detection,
      })
    },
  })

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/install/config',
    handler: async (req, res) => {
      if (!admit(req, res)) return
      if (req.method === 'GET' || req.method === 'HEAD') {
        return sendJson(res, 200, { ok: true, settings: { ...settings } })
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        try {
          const body = await readBody(req)
          const next = {}
          if (body.mirror !== undefined) next.mirror = normalizeMirror(body.mirror)
          const saved = await saveSettings(next)
          return sendJson(res, 200, { ok: true, settings: saved })
        } catch (error) {
          return sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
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
      const body = await readBody(req)
      const mirror = body.mirror === undefined ? undefined : normalizeMirror(body.mirror)
      const epoch = operationEpoch
      // Fire-and-forget: the UI polls /install/status for progress.
      void engine.install({ mirror }).then((result) => {
        // A reset or newer install may have started while the download was in
        // flight; its epoch bump wins, so we must not apply stale results.
        if (epoch !== operationEpoch) return
        operationEpoch++
        ctx.logger?.info?.(`[dsh-magpie] manual install finished: ${result.tag}`)
        // install() restarts a previously running engine; sync against the
        // (possibly new) gateway once it is ready again.
        autoSyncAfterStart()
      }).catch((error) => {
        ctx.logger?.warn?.(`[dsh-magpie] manual install failed: ${String(error?.message ?? error)}`)
      })
      sendJson(res, 202, { ok: true, accepted: true })
    },
  })

  // Manual "uninstall engine": remove only the engine binary and its private
  // data. The plugin, its GitHub mirror settings and the migration marker are
  // kept so the engine can be installed again without losing configuration.
  // Unlike purgeAll (whole bundle uninstall), this leaves SETTINGS_FILE in place.
  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/uninstall-engine',
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      const { rm } = await import('node:fs/promises')
      let lastRmError = null
      try {
        try { await engine.stop() } catch { /* best effort */ }
        // Windows keeps file handles briefly after the child exits; retry.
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
        guiUrl: `${UI_MOUNT}/`,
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
      if (engine.isInstalling()) return sendJson(res, 503, { ok: false, error: 'Magpie engine is being reinstalled, please retry shortly' })
      if (engine.status().state !== 'ready') {
        try { await engine.start() } catch (error) {
          return sendJson(res, 503, { ok: false, error: String(error?.message ?? error) })
        }
      }
      autoSyncAfterStart()
      sendJson(res, 200, { ok: true, url: `${UI_MOUNT}/` })
    },
  })

  registerRoute({
    kind: 'prefix',
    path: UI_MOUNT,
    handler: async (req, res) => {
      if (!admit(req, res)) return
      if (engine.isInstalling()) return sendJson(res, 503, { ok: false, error: 'Magpie engine is being reinstalled, please retry shortly' })
      const epoch = operationEpoch
      const url = new URL(req.url || '/', 'http://localhost')
      const upstreamPath = url.pathname.slice(UI_MOUNT.length) || '/'
      try {
        const deadline = Date.now() + 30000
        while (engine.status().state !== 'ready') {
          // A reset/reinstall may have changed the engine while we were waiting.
          if (epochChanged(epoch)) throw new Error('engine changed during GUI request; retry')
          if (Date.now() > deadline) throw new Error('engine did not become ready in time')
          await engine.start()
          if (engine.status().state === 'ready') break
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        if (engine.status().state === 'ready') autoSyncAfterStart()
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
            if (engine.status().state === 'ready') autoSyncAfterStart()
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
        try {
          if (action === 'start') {
            const s = await engine.start()
            if (s.state === 'ready') autoSyncAfterStart()
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/`, error: s.error })
          } else if (action === 'stop') {
            const s = await engine.stop()
            sendJson(res, 200, { ok: true, state: s.state })
          } else {
            const epoch = operationEpoch
            await engine.stop()
            if (epochChanged(epoch)) throw new Error('engine changed during reset; retry')
            // Reset means "clear the engine's private DATA and restart", not
            // uninstall. Delete only the engine home (config/cache/data/state)
            // and keep bin/: removing DATA_DIR wholesale also deleted the
            // verified binary, so the subsequent start() always failed.
            const { rm } = await import('node:fs/promises')
            await rm(join(DATA_DIR, 'magpie'), { recursive: true, force: true })
            if (epochChanged(epoch)) throw new Error('engine changed during reset; retry')
            const s = await engine.start()
            operationEpoch++
            if (s.state === 'ready') autoSyncAfterStart()
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/` })
          }
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    })
  }

  // Load settings on activation. NO automatic engine start — the user drives
  // installation and startup from the UI.
  void migration.then(() => loadSettings()).catch((error) => {
    ctx.logger?.warn?.(`[dsh-magpie] settings load failed: ${String(error?.message ?? error)}`)
  })

  // DSH's official plugin contract: apply() returns a disposer that DSH calls
  // on bundle uninstall, update, disable, HMR reload and shutdown. It tears
  // down only what this plugin registered — HTTP routes and the running child
  // process. Data cleanup is NOT done here because this disposer also runs on
  // updates/reloads; it is driven by the official operation event above, whose
  // 'settled' phase arrives only after pnpm has finished the uninstall.
  return () => {
    for (const disposer of disposers) disposer()
    void engine.stop()
    // The disposer runs during the remove phase, BEFORE the settled event is
    // emitted. While a removal is pending (or a deferred purge is scheduled)
    // we must keep the root listener alive so the settled handler can still
    // perform the purge. For every other teardown (disable / update / HMR /
    // shutdown with no pending removal), drop it here to avoid leaking a
    // listener on the root context.
    if (!removeStarted && !purgeTimer) disposeUninstallEvents()
  }
}
