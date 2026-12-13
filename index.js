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
const MAGPIE_GATEWAY_CREDENTIAL = 'MAGPIE_GATEWAY_KEY'
const SETTINGS_FILE = join(DSH_HOME, 'dsh-magpie-settings.json')
const LEGACY_MIGRATION_MARKER = join(DSH_HOME, '.dsh-magpie-legacy-migrated')

const BUNDLE_PACKAGE = 'dsh-magpie'
const MAGPIE_PROVIDER_ROW = 'llm-pi-ai-magpie'
const PLACEHOLDER_MODEL_ID = 'magpie-loading'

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

export const inject = ['webServer', 'settings', 'credentials', 'pluginManager', 'configEditor']

const DSH_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

function toDshModel(m) {
  if (!m || typeof m.id !== 'string' || !m.id) return null
  const positive = (value) => {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }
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
      if (level === 'ultra') continue
      const key = level === 'none' ? 'off' : level
      if (typeof key === 'string' && DSH_THINKING_LEVELS.has(key)) efforts[key] = level
    }
  }
  if (Object.keys(efforts).length) model.reasoningEfforts = efforts
  return model
}

function modelsUrlFromBase(base) {
  let value = typeof base === 'string' ? base.trim().replace(/\/+$/, '') : ''
  if (!value) value = 'http://127.0.0.1:3425/v1'
  return /\/v1$/i.test(value) ? `${value}/models` : `${value}/v1/models`
}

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
      if (!Array.isArray(bundles)) return true
      const self = bundles.find((b) => b && b.name === BUNDLE_PACKAGE)
      return Boolean(self && self.installed)
    } catch {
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
  function bumpEpoch() {
    operationEpoch++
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


  let syncInFlight = null
  let autoSyncedToken = null
  let engineGeneration = 0
  const emptySyncUntilByToken = new Map()
  const EMPTY_SYNC_COOLDOWN_MS = 60000
  const pendingSyncs = new Set()

  function bumpEngineGeneration() {
    engineGeneration++
    autoSyncedToken = null
  }
  function currentSyncToken() {
    if (disposed) return null
    const s = engine.status()
    if (s.state !== 'ready' || !s.gatewayUrl) return null
    return `${engineGeneration}:${s.gatewayUrl}`
  }
  function tokenGeneration(token) {
    return token ? String(token).split(':')[0] : null
  }
  function trackSync(promise) {
    pendingSyncs.add(promise)
    promise.finally(() => pendingSyncs.delete(promise))
    return promise
  }

  function providerDescriptor() {
    return (ctx.settings?.describe?.() ?? [])
      .find((row) => row && row.ns === MAGPIE_PROVIDER_ROW)
  }

  function providerEntry() {
    const config = ctx.configEditor?.configuration?.() ?? []
    const found = config.find((row) => row && row.entry?.options?.id === MAGPIE_PROVIDER_ROW)
    return found?.entry
  }

  async function ensureProviderRow(config, token) {
    if (disposed || currentSyncToken() !== token) throw new Error('引擎已变更或插件正在卸载，放弃写入')
    const descriptor = providerDescriptor()
    if (descriptor) {
      await ctx.settings.update(MAGPIE_PROVIDER_ROW, config, descriptor.revision)
      return { action: 'updated' }
    }
    const editor = ctx.configEditor
    if (!editor) throw new Error('配置编辑器不可用，无法添加 Magpie 路由')
    await editor.insert({
      id: MAGPIE_PROVIDER_ROW,
      name: '@deepseek-ai/dsh-llm-pi-ai/provider',
      config: { provider: 'magpie', ...config },
    })
    return { action: 'inserted' }
  }

  async function removeProviderRow(token) {
    if (disposed) return false
    const entry = providerEntry()
    if (!entry) return false
    const editor = ctx.configEditor
    if (!editor) return false
    try {
      await editor.remove(entry)
      diag('removed empty Magpie provider row')
      return true
    } catch (error) {
      diag(`remove provider row failed: ${String(error?.message ?? error)}`)
      return false
    }
  }

  function mergeModels(existing, mapped) {
    const existingById = new Map()
    for (const model of Array.isArray(existing) ? existing : []) {
      if (model && typeof model.id === 'string' && model.id !== PLACEHOLDER_MODEL_ID) {
        existingById.set(model.id, model)
      }
    }
    const byId = new Map()
    let added = 0
    let updated = 0
    const mappedIds = new Set()
    for (const model of mapped) {
      if (mappedIds.has(model.id)) continue
      mappedIds.add(model.id)
      const previous = existingById.get(model.id)
      if (!previous) {
        added++
        byId.set(model.id, model)
        continue
      }
      const merged = { ...previous }
      let changed = false
      for (const [key, value] of Object.entries(model)) {
        if (value === undefined || value === null) continue
        if (JSON.stringify(merged[key]) !== JSON.stringify(value)) changed = true
        merged[key] = value
      }
      if (changed) updated++
      byId.set(model.id, merged)
    }
    let removed = 0
    for (const id of existingById.keys()) {
      if (!mappedIds.has(id)) removed++
    }
    return { models: [...byId.values()], added, updated, removed }
  }

  function buildProviderPatch(current, base, models) {
    const patch = { ...current }
    if (!patch.displayName) patch.displayName = 'Magpie'
    if (!patch.api) patch.api = 'openai-completions'
    if (!patch.apiKeyEnv) patch.apiKeyEnv = MAGPIE_GATEWAY_CREDENTIAL
    patch.baseURL = `${base.replace(/\/+$/, '')}/v1`
    patch.models = models
    return patch
  }

  async function fetchGatewayModels(base, token) {
    const url = modelsUrlFromBase(base)
    const deadline = Date.now() + 20000
    let lastError = null
    for (let attempt = 0; attempt < 4; attempt++) {
      if (disposed || currentSyncToken() !== token) {
        throw new Error('引擎已变更或插件正在卸载，同步中止')
      }
      let response = null
      try {
        response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(Math.max(1000, Math.min(15000, deadline - Date.now()))),
        })
        if (!response.ok) {
          lastError = new Error(`模型列表请求失败：HTTP ${response.status} (${url})`)
          try { await response.body?.cancel() } catch { }
        } else {
          try {
            const payload = await response.json()
            if (!payload || typeof payload !== 'object') throw new Error('响应不是 JSON 对象')
            const data = Array.isArray(payload.data) ? payload.data : []
            const fetched = data.length
            const mapped = data.map(toDshModel).filter(Boolean)
            return { url, fetched, mapped }
          } catch (error) {
            lastError = new Error(`模型列表解析失败 (${url})：${String(error?.message ?? error)}`)
          }
        }
      } catch (error) {
        lastError = error
      }
      if (attempt < 3 && Date.now() + 400 < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
    }
    throw lastError || new Error(`模型列表请求失败 (${url})`)
  }

  async function writeProviderPatch(patch, token) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (disposed || currentSyncToken() !== token) {
        throw new Error('引擎已变更或插件正在卸载，放弃写入')
      }
      const descriptor = providerDescriptor()
      const current = descriptor?.value && typeof descriptor.value === 'object' ? descriptor.value : {}
      const merged = buildProviderPatch(current, patch.baseURL, patch.models)
      try {
        const result = await ensureProviderRow(merged, token)
        return { ok: true, merged, action: result.action }
      } catch (error) {
        const message = String(error?.message ?? error)
        const conflict = /revision|conflict|stale/i.test(message)
        diag(`sync update failed (attempt ${attempt + 1}${conflict ? ', conflict' : ''}): ${message}`)
        if (!conflict || attempt === 2) throw error
      }
    }
    throw new Error('模型路由写入失败')
  }

  async function syncModelsFromEngine(token) {
    const live = engine.status()
    if (live.state !== 'ready' || !live.gatewayUrl) {
      throw new Error('内置 Magpie 引擎未运行。请先在插件详情页启动引擎，再加载模型。')
    }
    const base = live.gatewayUrl
    const gateway = await fetchGatewayModels(base, token)
    if (gateway.mapped.length === 0) {
      const removedRow = await removeProviderRow(token)
      emptySyncUntilByToken.set(token, Date.now() + EMPTY_SYNC_COOLDOWN_MS)
      ctx.logger?.warn?.(`[dsh-magpie] gateway reports no models; ${removedRow ? 'removed' : 'no'} Magpie provider row`)
      return {
        ok: true,
        source: base,
        fetched: gateway.fetched,
        usable: 0,
        added: 0,
        updated: 0,
        removed: 0,
        total: 0,
        credentialOk: true,
        credentialError: null,
        gatewayModels: false,
        rowRemoved: removedRow,
      }
    }
    const descriptor = providerDescriptor()
    const current = descriptor?.value && typeof descriptor.value === 'object' ? descriptor.value : {}
    const { models, added, updated, removed } = mergeModels(current.models, gateway.mapped)
    const patch = {
      baseURL: base,
      models,
      apiKeyEnv: current.apiKeyEnv || MAGPIE_GATEWAY_CREDENTIAL,
    }
    const wrote = await writeProviderPatch(patch, token)

    let credentialOk = true
    let credentialError = null
    if (wrote.merged.apiKeyEnv) {
      try {
        const existingCredential = await ctx.credentials?.resolve?.(wrote.merged.apiKeyEnv)
        if (!existingCredential) {
          await ctx.credentials?.set?.(wrote.merged.apiKeyEnv, 'magpie')
        }
      } catch (error) {
        credentialOk = false
        credentialError = String(error?.message ?? error)
        ctx.logger?.warn?.(`[dsh-magpie] could not ensure gateway credential: ${credentialError}`)
      }
    }
    ctx.logger?.info?.(`[dsh-magpie] loaded ${gateway.mapped.length} models from ${gateway.url} (added ${added}, updated ${updated}, removed ${removed})`)
    return {
      ok: credentialOk,
      source: base,
      fetched: gateway.fetched,
      usable: gateway.mapped.length,
      added,
      updated,
      removed,
      total: models.length,
      credentialOk,
      credentialError,
      gatewayModels: true,
      action: wrote.action,
      ...(credentialOk ? {} : { error: `模型已同步，但凭据未就绪：${credentialError}` }),
    }
  }

  async function runSyncForToken(token) {
    if (disposed) throw new Error('插件正在卸载')
    const sync = syncModelsFromEngine(token)
    return trackSync(sync)
  }

  async function performSync() {
    const token = currentSyncToken()
    if (!token) throw new Error('内置 Magpie 引擎未运行。请先在插件详情页启动引擎，再加载模型。')
    const generation = tokenGeneration(token)
    if (syncInFlight && syncInFlight.token === token) return syncInFlight.promise
    if (syncInFlight) {
      try { await syncInFlight.promise } catch { }
    }
    const nextToken = currentSyncToken()
    if (!nextToken || nextToken !== token || tokenGeneration(nextToken) !== generation || disposed) {
      throw new Error('引擎已变更或插件正在卸载，同步中止')
    }
    const promise = runSyncForToken(token)
    syncInFlight = { token, promise }
    try {
      const result = await promise
      if (currentSyncToken() === token) {
        autoSyncedToken = token
        if (result.gatewayModels) emptySyncUntilByToken.delete(token)
      }
      return result
    } catch (error) {
      if (autoSyncedToken === token) autoSyncedToken = null
      throw error
    } finally {
      if (syncInFlight && syncInFlight.promise === promise) syncInFlight = null
    }
  }

  async function syncIfEngineChanged() {
    if (disposed) return
    const token = currentSyncToken()
    if (!token) return
    if (autoSyncedToken === token) return
    const until = emptySyncUntilByToken.get(token) || 0
    if (until > Date.now()) return
    emptySyncUntilByToken.delete(token)
    try {
      const result = await performSync()
      if (!result.ok) {
        diag(`sync completed without credential: ${result.credentialError}`)
      }
      ctx.logger?.info?.(`[dsh-magpie] auto-synced ${result.usable} models after engine start (${token})`)
    } catch (error) {
      diag(`auto-sync failed: ${String(error?.message ?? error)}`)
      ctx.logger?.warn?.(`[dsh-magpie] auto model sync after engine start failed: ${String(error?.message ?? error)}`)
    }
  }
  function requestSync() {
    trackSync(syncIfEngineChanged())
  }

  registerRoute({
    kind: 'exact',
    path: '/api/dsh-magpie/load-models',
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      if (!admit(req, res)) return
      try {
        const result = await performSync()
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
      await syncIfEngineChanged()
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
      if (disposed) return sendJson(res, 503, { ok: false, error: 'plugin is shutting down' })
      const epoch = operationEpoch
      void engine.install({ mirror }).then((result) => {
        if (disposed || epoch !== operationEpoch) return
        bumpEpoch()
        ctx.logger?.info?.(`[dsh-magpie] manual install finished: ${result.tag}`)
        requestSync()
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
      const { rm } = await import('node:fs/promises')
      let lastRmError = null
      bumpEpoch()
      invalidateDuplicateCache()
      try {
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
      await syncIfEngineChanged()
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
      requestSync()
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
          if (epochChanged(epoch)) throw new Error('engine changed during GUI request; retry')
          if (Date.now() > deadline) throw new Error('engine did not become ready in time')
          await engine.start()
          if (engine.status().state === 'ready') break
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        if (engine.status().state === 'ready') requestSync()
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
            if (engine.status().state === 'ready') requestSync()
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
            const before = engine.status().state
            const epoch = operationEpoch
            const s = await engine.start()
            if (epochChanged(epoch)) throw new Error('engine changed during start; retry')
            if (before !== s.state || s.state === 'ready') {
              bumpEpoch()
              if (s.state === 'ready') requestSync()
            }
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/`, error: s.error })
          } else if (action === 'stop') {
            bumpEpoch()
            const s = await engine.stop()
            sendJson(res, 200, { ok: true, state: s.state })
          } else {
            const epoch = bumpEpoch()
            await engine.stop()
            if (epochChanged(epoch)) throw new Error('engine changed during reset; retry')
            const { rm } = await import('node:fs/promises')
            await rm(join(DATA_DIR, 'magpie'), { recursive: true, force: true })
            if (epochChanged(epoch)) throw new Error('engine changed during reset; retry')
            const s = await engine.start()
            bumpEpoch()
            if (s.state === 'ready') requestSync()
            sendJson(res, 200, { ok: true, state: s.state, guiUrl: `${UI_MOUNT}/` })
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
      ctx.logger?.info?.(`[dsh-magpie] engine started at ${s.gatewayUrl}; model sync pending on the next request`)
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
    await Promise.race([
      Promise.allSettled([...pendingSyncs]),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ])
    await engine.close()
  }
}
