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
 *   POST /api/dsh-magpie/load-models       sync the gateway catalogue into DSH
 *   POST /api/dsh-magpie/start / stop / reset
 *
 * The official GUI is proxied through the DSH origin, under UI_MOUNT. It
 * therefore shares DSH's origin: the iframe's `allow-same-origin` makes the
 * embedded third-party page a real document of this origin, able to read DSH
 * storage and call DSH HTTP routes. That is a known and documented limitation,
 * not an oversight — serving the GUI from its own loopback origin rendered the
 * iframe blank inside DSH's Electron window and had to be reverted. The plugin
 * never treats the GUI as trusted, and README "安全边界" states the same.
 */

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
// Credential reference a NEWLY CREATED Magpie gateway route authenticates
// through. `llm-pi-ai` declares `apiKeyEnv` with `role('credential-ref')`, not
// `role('secret')`, so `settings.describe()` does NOT redact it and an existing
// route keeps whatever reference the user configured. This constant is only a
// default for a route the plugin has to create from scratch; it must never
// overwrite a user-chosen reference.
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
// abandoned fields from earlier versions.
// `previousMagpieProvider` is a one-time snapshot of the user's own
// `llm-pi-ai.providers.magpie` route taken before this plugin first rewrote
// it, so a genuine uninstall can restore it rather than leave a dead route.
function sanitizeSettings(input) {
  const source = input && typeof input === 'object' ? input : {}
  const next = {
    mirror: normalizeMirror(source.mirror ?? DEFAULT_MIRROR),
  }
  const previous = source.previousMagpieProvider
  if (previous && typeof previous === 'object' && !Array.isArray(previous)) {
    next.previousMagpieProvider = previous
  } else if (previous === null) {
    // An explicit null is the upgrade path dropping a stale snapshot that
    // actually held one of this plugin's own routes.
    next.previousMagpieProvider = null
  }
  // The exact baseURL this plugin last wrote. Uninstall compares against it to
  // prove the route is still the one the plugin created before touching it.
  if (typeof source.pluginOwnedBaseURL === 'string' && source.pluginOwnedBaseURL) {
    next.pluginOwnedBaseURL = source.pluginOwnedBaseURL
  }
  return next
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
  // One shared promise for the initial settings load. Routes that need settings
  // await this instead of racing the async load and reading defaults.
  const settingsReady = migration.then(() => loadSettings())

  // ---- Settings persistence (mirror, etc.) --------------------------------
  let settings = { ...DEFAULT_SETTINGS }
  // Set once loadSettings() has read the real file. Until then `settings` holds
  // defaults, and persisting them would DESTROY fields this plugin has not read
  // yet — notably `previousMagpieProvider`/`pluginOwnedBaseURL`, which uninstall
  // needs to restore the user's own route. Routes are registered synchronously
  // while the load is async, so a request can genuinely arrive first.
  let settingsLoaded = false
  let saveQueue = Promise.resolve()
  // Set by the disposer before it tears anything down. The fire-and-forget
  // autostart chain checks it after every await so a late start() cannot
  // resurrect the engine once DSH has begun unloading this plugin.
  let disposed = false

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
        settingsLoaded = true
        await saveSettings(settings)
        await unlink(join(DATA_DIR, 'settings.json')).catch(() => {})
        ctx.logger?.info?.('[dsh-magpie] migrated settings out of engine data directory')
      } catch {
        settings = { ...DEFAULT_SETTINGS }
      }
    }
    settingsLoaded = true
    return settings
  }

  async function saveSettings(next) {
    // Serialize writes: concurrent callers (a mirror save racing the automatic
    // model sync) would otherwise interleave their read-merge-write steps.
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
    settings = sanitizeSettings({ ...settings, ...next })
    const body = JSON.stringify(settings, null, 2)
    // Atomic write: a crash mid-write must not leave a truncated file that the
    // next activation silently treats as "no settings" and resets to defaults.
    // The random suffix keeps two concurrent writers from sharing one temp file
    // (the PID alone is identical across calls in the same process).
    const tmp = `${SETTINGS_FILE}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await mkdir(dirname(SETTINGS_FILE), { recursive: true })
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, SETTINGS_FILE)
    } catch (error) {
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
  // DSH 0.2.x exposed `ctx.root` (the shared root context); DSH 0.3.0 removed
  // it, so a bare `ctx.root` read now throws "cannot get property 'root'
  // without inject" and blocks activation. The root context is still shared
  // across every scoped context under cordis's registered `cordis.root`
  // symbol: any symbol property passes the context proxy straight to
  // Reflect.get (never the inject gate), so we can reach it without importing
  // @deepseek-ai/cordis. Root-emitted `plugin-manager/operation` is only heard
  // by a listener registered on the root context, so the listener is attached
  // there; the authoritative listBundles() gate below still protects the
  // destructive purge even if resolution falls back to this context.
  const CORDIS_ROOT = Symbol.for('cordis.root')
  function resolveRoot() {
    try {
      const root = ctx[CORDIS_ROOT]
      if (root && typeof root.on === 'function' && typeof root.parallel === 'function') return root
    } catch {
      // Symbol accessor unavailable on this runtime.
    }
    try {
      const root = ctx.root
      if (root && root !== ctx && typeof root.on === 'function') return root
    } catch {
      // 0.3.0: `ctx.root` is no longer an accessible property.
    }
    return ctx
  }
  const eventHost = resolveRoot()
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
  // data, the GitHub mirror settings file and the migration marker, and the
  // `llm-pi-ai.providers.magpie` route this plugin owns.
  // Invoked only for a genuine uninstall.
  async function purgeAll() {
    const { rm } = await import('node:fs/promises')
    let lastRmError = null
    invalidateDuplicateCache()
    try {
      try { await engine.stop() } catch { /* best effort */ }
      try { await engine.close() } catch { /* best effort */ }

      // Restore the DSH route BEFORE deleting the settings file, because the
      // snapshot lives there. Without this the model picker keeps a `magpie`
      // provider pointing at a loopback port that no longer exists, and every
      // request against it fails.
      await restoreMagpieProvider()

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
      ctx.logger?.info?.('[dsh-magpie] uninstalled: engine, data, mirror settings and magpie route removed')
      return { ok: true }
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-magpie] uninstall cleanup failed: ${String(error?.message ?? error)}`)
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  /**
   * Undo this plugin's write to `llm-pi-ai.providers.magpie`.
   *
   * Ownership is decided by the exact URL this plugin last wrote, not by a
   * shape test: a desktop Magpie also listens on a loopback port
   * (`127.0.0.1:3425`), so "loopback + /v1" would wrongly claim the user's own
   * route and delete it. `pluginOwnedBaseURL` remembers the precise value the
   * last sync produced.
   *
   * - With a snapshot, the user's original route is put back verbatim.
   * - With no snapshot and a plugin-owned URL, the route is removed outright.
   * - Anything else was set up by the user or another tool and is left alone.
   *
   * Best effort: a failure is logged and never blocks the rest of the purge.
   */
  async function restoreMagpieProvider() {
    try {
      const descriptor = (ctx.settings?.describe?.() ?? []).find((row) => row && row.ns === 'llm-pi-ai')
      if (!descriptor) return
      const current = descriptor.value?.providers?.magpie
      if (!current || typeof current !== 'object') return
      const baseURL = typeof current.baseURL === 'string' ? current.baseURL : ''
      const previous = settings.previousMagpieProvider
      const owned = typeof settings.pluginOwnedBaseURL === 'string' ? settings.pluginOwnedBaseURL : ''
      const pluginOwned = Boolean(owned) && baseURL === owned
      if (!pluginOwned && !previous) {
        ctx.logger?.info?.('[dsh-magpie] uninstall: magpie route was not created by this plugin; leaving it in place')
        return
      }
      if (!pluginOwned) {
        ctx.logger?.info?.('[dsh-magpie] uninstall: magpie route was changed after this plugin wrote it; leaving it in place')
        return
      }
      if (previous && typeof previous === 'object') {
        await ctx.settings.update('llm-pi-ai', { providers: { magpie: previous } }, descriptor.revision)
        ctx.logger?.info?.('[dsh-magpie] uninstall: restored the previous magpie route')
        return
      }
      await ctx.settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', 'magpie'] }], descriptor.revision)
      ctx.logger?.info?.('[dsh-magpie] uninstall: removed the magpie route this plugin created')
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-magpie] uninstall: magpie route cleanup failed: ${String(error?.message ?? error)}`)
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
      const wasPending = Boolean(purgeTimer)
      if (purgeTimer) { clearTimeout(purgeTimer); purgeTimer = null }
      // The update path ends here: the bundle is installed again, so this
      // generation will never purge. Release the root listener now instead of
      // leaking one per update — otherwise the next genuine uninstall runs
      // several stale purgeAll() calls concurrently.
      if (wasPending) disposeUninstallEvents()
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
        // Every path out of this callback must release the root listener. The
        // plugin's own disposer has already run by now (remove precedes
        // settled), and it kept the listener alive only because a purge was
        // pending; returning early without dropping it would leak one listener
        // per update, and the stale generation would then run purgeAll()
        // concurrently with the next genuine uninstall.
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

  // Bumped by every operation that can change the engine's identity (install,
  // reset, start, stop, uninstall), so a long async operation (the GUI proxy)
  // can detect that the gateway it was talking to is gone and abort instead of
  // restarting an engine the user just stopped.
  let operationEpoch = 0
  function bumpEpoch() {
    operationEpoch++
    // An epoch bump always means the engine identity changed (start/stop/reset/
    // install/uninstall). Fold the auto-sync generation bump in here so no call
    // site can forget it: a restarted process on a recycled port still re-syncs.
    bumpEngineGeneration()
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
  /** Raised by {@link readBody} so callers answer 413 instead of acting on `{}`. */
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
        // Keep draining without retaining data, so a multi-byte UTF-8 sequence
        // is never split across chunks and decoded twice into replacement chars.
        continue
      }
      if (!tooLarge) chunks.push(buf)
    }
    // Refuse oversized bodies loudly. Returning `{}` here used to let a
    // truncated payload through as "no fields supplied", which for
    // /install/config meant "save an empty mirror" and for /install meant
    // "install with the default mirror" — both silently wrong.
    if (tooLarge) throw new BodyTooLargeError()
    if (chunks.length === 0) return {}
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
      // A duplicate (kind, path) happens when an HMR reload registers before the
      // previous generation's disposer ran. Swallowing it silently used to
      // leave the plugin with NO routes at all — every UI call would 404.
      const message = String(error?.message ?? error)
      if (!message.includes('duplicate')) throw error
      ctx.logger?.warn?.(`[dsh-magpie] route ${route.path} already registered; keeping the existing one (${message})`)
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
      // whole list must be rebuilt here.
      //
      // A missing `providers.magpie` is the NORMAL state of a fresh install,
      // not an error: `settings.update()` -> `configEditor.edit()` creates the
      // row when it does not exist yet. Only an unreadable `llm-pi-ai`
      // descriptor means the plugin cannot write the route at all.
      if (!descriptor) {
        throw new Error('DSH 未加载 llm-pi-ai 插件，无法写入 magpie 模型路由。请在设置中确认该插件已启用后重启 DSH。')
      }
      const hasProvider = currentProvider && typeof currentProvider === 'object'
      const existing = hasProvider && Array.isArray(currentProvider.models) ? currentProvider.models : []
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
      // api". `settings.describe()` does NOT redact `apiKeyEnv` (its schema
      // role is `credential-ref`, not `secret`), so an existing route's
      // credential reference and every other user field survive the spread.
      const providerPatch = { ...(hasProvider ? currentProvider : {}), models }
      if (!providerPatch.api) providerPatch.api = 'openai-completions'
      // Only supply a credential reference when the route has none. Overwriting
      // it would silently repoint a user-configured route at this plugin's key.
      if (!providerPatch.apiKeyEnv) providerPatch.apiKeyEnv = MAGPIE_GATEWAY_CREDENTIAL
      // `baseURL` must be overwritten: the built-in gateway port is random and
      // changes on every start, so a stale value cannot reach the engine.
      providerPatch.baseURL = `${base.replace(/\/+$/, '')}/v1`

      // Snapshot the user's pre-existing route ONCE, before the first write
      // ever changes it, so a genuine bundle uninstall can put it back instead
      // of leaving a provider that points at a dead loopback port. The exact
      // URL written is recorded too, so uninstall can prove ownership instead
      // of guessing from the URL's shape (a desktop Magpie also uses loopback).
      //
      // Do NOT snapshot a route this plugin (or a previous version of it)
      // already wrote: on upgrade the live route carries the plugin's own
      // constant key and a loopback baseURL. Restoring that on uninstall would
      // recreate a dead route. Only a route with independent settings is a
      // genuine user profile worth preserving.
      const nextSettings = {}
      const looksLikeOwnWrite = (route) => {
        if (!route || typeof route !== 'object') return false
        const key = route.apiKeyEnv
        const url = typeof route.baseURL === 'string' ? route.baseURL : ''
        return key === MAGPIE_GATEWAY_CREDENTIAL
          || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/v1$/i.test(url)
      }
      if (hasProvider && !settings.previousMagpieProvider && !looksLikeOwnWrite(currentProvider)) {
        nextSettings.previousMagpieProvider = currentProvider
      }
      // On upgrade from an older version the snapshot can already hold one of
      // the plugin's own routes. Drop it rather than resurrect a dead endpoint.
      if (settings.previousMagpieProvider && looksLikeOwnWrite(settings.previousMagpieProvider)) {
        nextSettings.previousMagpieProvider = null
      }
      if (settings.pluginOwnedBaseURL !== providerPatch.baseURL) nextSettings.pluginOwnedBaseURL = providerPatch.baseURL
      if (Object.keys(nextSettings).length) {
        try {
          await saveSettings(nextSettings)
        } catch (error) {
          ctx.logger?.warn?.(`[dsh-magpie] could not record magpie route ownership: ${String(error?.message ?? error)}`)
        }
      }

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
  // Consecutive calls that reuse an already-ready engine must not trigger
  // repeated syncs. The marker used to be the gateway URL, but a recycled port
  // could give a NEW process the same URL and skip a needed sync; instead use
  // an identity token that is replaced whenever the engine generation changes.
  // A failed auto-sync clears the token so a later start can retry.
  let autoSyncedToken = null
  let engineGeneration = 0
  function bumpEngineGeneration() {
    engineGeneration++
    autoSyncedToken = null
  }
  function autoSyncAfterStart() {
    const s = engine.status()
    if (s.state !== 'ready' || !s.gatewayUrl) return
    // One token per engine generation: all callers for the same live process
    // collapse to one sync, but a restarted process (even on a recycled port)
    // gets a fresh generation and therefore a fresh sync.
    const token = `${engineGeneration}:${s.gatewayUrl}`
    if (autoSyncedToken === token) return
    autoSyncedToken = token
    void syncModelsFromEngine().then((result) => {
      ctx.logger?.info?.(`[dsh-magpie] auto-synced ${result.fetched} models after engine start (${s.gatewayUrl})`)
    }).catch((error) => {
      if (autoSyncedToken === token) autoSyncedToken = null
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
      const detection = await detectExistingMagpieCached({ dataDir: DATA_DIR })
      // Only the settings the UI actually renders are exposed. The raw settings
      // object also carries `previousMagpieProvider` — a snapshot of the user's
      // own route — which has no business being readable over HTTP.
      sendJson(res, 200, {
        ok: true,
        installed: managed.exists,
        binaryName: managed.name,
        version: s.version,
        engineState: s.state,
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
      // Wait for the initial load: without this a save racing migration writes
      // over defaults, and a GET can report the default mirror as if it were
      // the user's configured value.
      try { await settingsReady } catch { /* load errors are already logged */ }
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
      // engine.install falls back to settings.mirror when no mirror is supplied,
      // so the initial load must settle first or the user's mirror is bypassed.
      try { await settingsReady } catch { /* load errors are already logged */ }
      if (disposed) return sendJson(res, 503, { ok: false, error: 'plugin is shutting down' })
      const epoch = operationEpoch
      // Fire-and-forget: the UI polls /install/status for progress.
      void engine.install({ mirror }).then((result) => {
        // A reset or newer install may have started while the download was in
        // flight; its epoch bump wins, so we must not apply stale results.
        if (disposed || epoch !== operationEpoch) return
        bumpEpoch()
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
      // Invalidate any in-flight GUI proxy: the binary and data are about to be
      // deleted, so a pending retry must not try to start the engine again.
      bumpEpoch()
      invalidateDuplicateCache()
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
            // A manual start changes the engine's identity too: any GUI proxy
            // still waiting on the old generation must not fight it.
            bumpEpoch()
            if (s.state === 'ready') autoSyncAfterStart()
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/`, error: s.error })
          } else if (action === 'stop') {
            // Bump BEFORE stopping so an in-flight GUI request sees the change
            // immediately and stops retrying instead of restarting the engine
            // the user just stopped.
            bumpEpoch()
            const s = await engine.stop()
            sendJson(res, 200, { ok: true, state: s.state })
          } else {
            const epoch = bumpEpoch()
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
            bumpEpoch()
            if (s.state === 'ready') autoSyncAfterStart()
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/` })
          }
        } catch (error) {
          sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    })
  }

  // Bring the engine up automatically on every DSH start.
  //
  // The gateway binds a random loopback port in this process, so a `magpie`
  // provider left over from a previous run points at a dead endpoint until it
  // is re-synced. Doing that here — on the activation path, which is NOT subject
  // to the 5 s shutdown budget — is reliable. A binary that is not installed
  // yet is simply skipped: we never download anything without an explicit user
  // action.
  //
  // Every await is followed by a `disposed` check: without it, a start() that
  // was still booting when DSH disposed this plugin could spawn a child after
  // teardown finished and leave an orphan holding ports and data files.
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
      if (s.state === 'ready') autoSyncAfterStart()
      else ctx.logger?.warn?.(`[dsh-magpie] automatic engine start ended in state=${s.state}: ${s.error ?? ''}`)
    } catch (error) {
      // A failed autostart must not prevent activation: the user can still start
      // it manually from the workbench or the bundle page.
      if (!disposed) ctx.logger?.warn?.(`[dsh-magpie] automatic engine start failed: ${String(error?.message ?? error)}`)
    }
  }).catch((error) => {
    if (!disposed) ctx.logger?.warn?.(`[dsh-magpie] settings load failed: ${String(error?.message ?? error)}`)
  })

  // DSH's official plugin contract: apply() returns a disposer that DSH calls
  // on bundle uninstall, update, disable, HMR reload and shutdown. It tears
  // down only what this plugin registered — HTTP routes and the running child
  // process. Data cleanup is NOT done here because this disposer also runs on
  // updates/reloads; it is driven by the official operation event above, whose
  // 'settled' phase arrives only after pnpm has finished the uninstall.
  //
  // The disposer is ASYNC on purpose: DSH awaits the value returned here, so
  // the child is gone before teardown resolves. It uses close() rather than
  // stop() because close() first sets the engine's `closed` flag, which makes
  // assertOpen() reject any late start() — essential now that activation kicks
  // off a fire-and-forget autostart. Marking `disposed` here closes the same
  // door on the Host side, after every await in that chain.
  return async () => {
    // Set before any await so an in-flight autostart observes it at its next
    // check, and no new autostart can begin after this point.
    disposed = true
    for (const disposer of disposers) disposer()
    // The disposer runs during the remove phase, BEFORE the settled event is
    // emitted. While a removal is pending (or a deferred purge is scheduled)
    // we must keep the root listener alive so the settled handler can still
    // perform the purge. For every other teardown (disable / update / HMR /
    // shutdown with no pending removal), drop it here to avoid leaking a
    // listener on the root context.
    if (!removeStarted && !purgeTimer) disposeUninstallEvents()
    invalidateDuplicateCache()
    // close() is best-effort (it swallows a failed kill) so teardown never
    // rejects, but it does set `closed` synchronously before awaiting the stop.
    await engine.close()
  }
}
