import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, createReadStream, readdirSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'

const RELEASES_API = 'https://api.github.com/repos/yetone/magpie-releases/releases/latest'
const GITHUB_REDIRECT_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])
export const UI_MOUNT = '/api/dsh-magpie/ui'
const MAX_PROXY_BODY_BYTES = 1024 * 1024

export const DEFAULT_MIRROR = ''

export function normalizeMirror(input) {
  if (input == null) return ''
  let s = String(input).trim()
  if (!s) return ''
  try {
    if (/^https?:\/\//i.test(s)) {
      const u = new URL(s)
      if (u.protocol !== 'https:') return ''
      s = `${u.protocol}//${u.host}${u.pathname === '/' ? '/' : u.pathname.replace(/\/+$/, '') + '/'}`
    } else {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return ''
      s = `https://${s}`
      if (!s.endsWith('/')) s += '/'
    }
    const u = new URL(s)
    const host = u.hostname.toLowerCase().replace(/\.+$/, '')
    const isIpv4 = /^\d+(\.\d+){3}$/.test(host)
    const isIpv6 = host.startsWith('[') || host.includes(':')
    if (u.protocol !== 'https:' || isIpv4 || isIpv6) return ''
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return ''
    const labels = host.split('.')
    if (labels.includes('localhost')) return ''
    for (let i = 0; i + 3 < labels.length; i++) {
      if (labels.slice(i, i + 4).every((label) => /^\d{1,3}$/.test(label))) return ''
    }
    if (/^\d+$/.test(labels[labels.length - 1] ?? '')) return ''
    return s
  } catch {
    return ''
  }
}

async function assertMirrorHostPublic(mirrorUrl) {
  let host
  try {
    host = new URL(mirrorUrl).hostname
  } catch {
    return { ok: false, reason: 'mirror is not a URL' }
  }
  if (!host) return { ok: true }
  let addresses
  try {
    const { lookup } = await import('node:dns/promises')
    addresses = await lookup(host, { all: true })
  } catch (error) {
    return { ok: true, unresolved: String(error?.message ?? error) }
  }
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) {
      return { ok: false, reason: `mirror host ${host} resolves to non-public address ${entry.address}` }
    }
  }
  return { ok: true }
}

export function isPrivateAddress(address) {
  const value = String(address ?? '')
  if (value.includes(':')) {
    const lower = value.toLowerCase()
    if (lower === '::1' || lower === '::') return true
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateAddress(mapped[1])
    return false
  }
  const parts = value.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return true
  const [a, b] = parts
  if (a === 0 || a === 127) return true
  if (a === 10) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

function applyMirror(url, mirror) {
  const prefix = normalizeMirror(mirror)
  if (!prefix) return url
  if (url.startsWith('https://github.com/') || url.startsWith('https://api.github.com/')) {
    return prefix + url
  }
  return url
}

function targetKey() {
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  return { platform, arch }
}

function assetName() {
  const { platform, arch } = targetKey()
  if (platform === 'darwin') return `magpie-cli-darwin-${arch}`
  return `magpie-${platform}-${arch}${platform === 'windows' ? '.exe' : ''}`
}

function engineError(message) {
  return new Error(`[magpie-engine] ${message}`)
}

export function parseSha256Sums(text, name) {
  const lines = String(text ?? '').split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    const match = line.match(/^([0-9a-fA-F]{64})\s+(?:\*\s*)?(.+)$/)
    if (!match) continue
    const [, hash, file] = match
    const parts = file.trim().split(/\s+/)
    const fileName = parts[parts.length - 1]
    if (fileName === name) return hash.toLowerCase()
  }
  return null
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve)
  })
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function downloadToFile(url, dest, mirror, { connectTimeout = 30000, idleTimeout = 60000, onProgress } = {}) {
  const controller = new AbortController()
  const target = applyMirror(url, mirror)
  const hostCheck = await assertMirrorHostPublic(target)
  if (!hostCheck.ok) throw engineError(hostCheck.reason)
  let idleTimer = null
  let received = 0
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => controller.abort(), idleTimeout)
  }
  const connectTimer = setTimeout(() => controller.abort(), connectTimeout)
  try {
    let res = await fetch(target, { signal: controller.signal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw engineError(`download redirected without a Location header for ${url}`)
      let next
      try { next = new URL(location, target) } catch { throw engineError(`download redirect target is not a URL: ${location}`) }
      if (next.protocol !== 'https:' || !GITHUB_REDIRECT_HOSTS.has(next.hostname.toLowerCase())) {
        throw engineError(`download redirected to a non-GitHub host (${next.host}): refusing to follow`)
      }
      res = await fetch(next, { signal: controller.signal, redirect: 'error' })
    }
    if (!res.ok) throw engineError(`download failed: HTTP ${res.status} for ${url}`)
    clearTimeout(connectTimer)
    const total = Number(res.headers.get('content-length') || 0)
    const chunks = []
    armIdle()
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        clearTimeout(idleTimer)
        chunks.push(Buffer.from(value))
        received += value.byteLength
        armIdle()
        if (onProgress) onProgress({ received, total })
      }
    } else {
      const buffer = Buffer.from(await res.arrayBuffer())
      clearTimeout(idleTimer)
      chunks.push(buffer)
      received = buffer.length
      if (onProgress) onProgress({ received, total: received })
    }
    await fsp.writeFile(dest, Buffer.concat(chunks), { flag: 'wx' })
    return received
  } catch (error) {
    if (controller.signal.aborted && !idleTimer) {
      throw engineError(`download connection timed out after ${connectTimeout}ms`)
    }
    if (controller.signal.aborted) {
      throw engineError(`download stalled (no data for ${idleTimeout}ms) after ${received} bytes`)
    }
    throw error
  } finally {
    clearTimeout(connectTimer)
    if (idleTimer) clearTimeout(idleTimer)
  }
}

async function ensureOfficialBinary(binDir, mirror, logger, onProgress, isCurrent = () => true) {
  const name = assetName()
  const dest = path.join(binDir, name)

  const res = await fetch(RELEASES_API, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw engineError(`official release lookup failed: HTTP ${res.status}`)
  const release = await res.json()
  const tag = release.tag_name
  const asset = (release.assets ?? []).find((item) => item.name === name)
  if (!asset) throw engineError(`release ${tag} has no asset ${name}`)

  let sums = ''
  const sumsAsset = (release.assets ?? []).find((item) => item.name === 'SHA256SUMS')
  try {
    if (!sumsAsset?.url) throw engineError('no SHA256SUMS asset in release')
    const sumsRes = await fetch(sumsAsset.url, {
      headers: { accept: 'application/octet-stream', 'user-agent': 'dsh-magpie' },
      signal: AbortSignal.timeout(20000),
    })
    if (!sumsRes.ok) throw engineError(`HTTP ${sumsRes.status}`)
    sums = await sumsRes.text()
  } catch (apiError) {
    const sumsUrl = `https://github.com/yetone/magpie-releases/releases/download/${tag}/SHA256SUMS`
    try {
      const sumsRes = await fetch(sumsUrl, { signal: AbortSignal.timeout(20000) })
      if (!sumsRes.ok) throw engineError(`HTTP ${sumsRes.status}`)
      sums = await sumsRes.text()
    } catch (fallbackError) {
      throw engineError(`official SHA256SUMS unavailable via API (${String(apiError?.message ?? apiError)}) and github.com (${String(fallbackError?.message ?? fallbackError)})`)
    }
  }
  const expected = parseSha256Sums(sums, name)
  if (!expected) throw engineError(`no SHA-256 entry for ${name} in official SHA256SUMS`)

  if (existsSync(dest)) {
    try {
      const actual = await sha256File(dest)
      if (actual === expected) {
        await writeBinaryVersion(dest, tag, actual)
        return { binary: dest, tag, sha256: actual, downloaded: false }
      }
    } catch {
    }
  }

  logger?.info?.(`[magpie-engine] downloading official ${name} (${tag})`)
  await fsp.mkdir(binDir, { recursive: true })
  const tmp = path.join(binDir, `.${name}.${randomBytes(12).toString('hex')}.download`)
  try {
    await downloadToFile(asset.browser_download_url, tmp, mirror, { onProgress })
    const actual = await sha256File(tmp)
    if (actual !== expected) {
      throw engineError(`official SHA-256 mismatch for ${name}: got ${actual}, expected ${expected}`)
    }
    // 校验通过后、落盘前再确认这次安装仍然有效，避免被取消/取代的安装
    // 在卸载或重置删除目录后又把二进制写回。
    if (!isCurrent()) throw engineError('installation superseded')
    await fsp.rename(tmp, dest)
    const installed = await sha256File(dest)
    if (installed !== expected) {
      throw engineError(`installed binary changed after verification for ${name}: got ${installed}, expected ${expected}`)
    }
    if (process.platform !== 'win32') await fsp.chmod(dest, 0o755)
    await writeBinaryVersion(dest, tag, installed)
    logger?.info?.(`[magpie-engine] official ${name} verified (sha256 ${installed.slice(0, 16)}…)`)
    return { binary: dest, tag, sha256: installed, downloaded: true }
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

function versionFileFor(binary) {
  return `${binary}.version.json`
}

async function writeBinaryVersion(binary, tag, sha256) {
  try {
    await fsp.writeFile(versionFileFor(binary), JSON.stringify({ tag, sha256 }), 'utf8')
  } catch {
  }
}

function readBinaryVersionInfo(binary) {
  try {
    const parsed = JSON.parse(readFileSync(versionFileFor(binary), 'utf8'))
    return {
      tag: typeof parsed?.tag === 'string' ? parsed.tag : null,
      sha256: typeof parsed?.sha256 === 'string' ? parsed.sha256 : null,
    }
  } catch {
    return { tag: null, sha256: null }
  }
}

function readBinaryVersion(binary) {
  return readBinaryVersionInfo(binary).tag
}

function readEngineReportedVersion(home) {
  try {
    const text = readFileSync(path.join(home, 'config', 'magpie', 'last-version'), 'utf8').trim()
    return text || null
  } catch {
    return null
  }
}

function normalizeVersionTag(value) {
  const text = String(value ?? '').trim().replace(/^v/i, '')
  if (!/^\d+(\.\d+)*([-+][0-9A-Za-z.]+)?$/.test(text)) return null
  return `v${text}`
}

function compareTags(a, b) {
  const segments = (value) => String(value ?? '').trim().replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => {
      const n = Number.parseInt(part, 10)
      return Number.isFinite(n) ? n : 0
    })
  const left = segments(a)
  const right = segments(b)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i] ?? 0
    const r = right[i] ?? 0
    if (l !== r) return l - r
  }
  return 0
}

async function verifyInstalledBinary(binary, home, logger) {
  const recorded = readBinaryVersionInfo(binary)
  const expected = recorded.sha256
  if (!expected) return { ok: false, reason: 'no recorded SHA-256 sidecar' }
  let actual
  try {
    actual = await sha256File(binary)
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error) }
  }
  if (actual === expected) return { ok: true }

  const reported = readEngineReportedVersion(home)
  const reportedTag = normalizeVersionTag(reported)
  if (reportedTag && recorded.tag && compareTags(reportedTag, recorded.tag) > 0) {
    await writeBinaryVersion(binary, reportedTag, actual)
    logger?.info?.(`[magpie-engine] engine self-updated to ${reportedTag}; re-anchored binary verification`)
    return { ok: true, selfUpdated: true, version: reportedTag }
  }
  return { ok: false, reason: `SHA-256 mismatch: got ${actual}, expected ${expected}` }
}

export function managedBinaryInfo(dataDir) {
  const name = assetName()
  const file = path.join(dataDir, 'bin', name)
  return { name, file, exists: existsSync(file), version: existsSync(file) ? readBinaryVersion(file) : null }
}

const DUPLICATE_CACHE_TTL_MS = 30_000
const DUPLICATE_CACHE_MAX = 8
const duplicateCache = new Map()
export async function detectExistingMagpieCached(options = {}) {
  const key = `${options.dataDir ?? ''}\u0000${options.selfPackageName ?? 'dsh-magpie'}`
  const hit = duplicateCache.get(key)
  if (hit && Date.now() - hit.at < DUPLICATE_CACHE_TTL_MS) return hit.value
  const value = await detectExistingMagpie(options)
  const now = Date.now()
  for (const [k, entry] of duplicateCache) {
    if (now - entry.at >= DUPLICATE_CACHE_TTL_MS) duplicateCache.delete(k)
  }
  if (duplicateCache.size >= DUPLICATE_CACHE_MAX && !duplicateCache.has(key)) {
    const oldest = duplicateCache.keys().next()
    if (!oldest.done) duplicateCache.delete(oldest.value)
  }
  duplicateCache.set(key, { at: now, value })
  return value
}

export function invalidateDuplicateCache() {
  duplicateCache.clear()
}

export async function detectExistingMagpie({ dataDir, selfPackageName = 'dsh-magpie' } = {}) {
  const found = []
  const notes = []
  const seenLocations = new Set()
  const addFound = (item) => {
    const key = item.path ? path.resolve(item.path).toLowerCase() : `${item.kind}:${item.name}`
    if (seenLocations.has(key)) return
    seenLocations.add(key)
    found.push(item)
  }

  try {
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const profileDir = process.env.DSH_PROFILE_DIR
    const candidates = []
    if (profileDir) candidates.push(path.join(profileDir, 'node_modules'))
    candidates.push(path.join(dshHome, 'plugins', 'node_modules'))
    for (const nodeModules of candidates) {
      if (!existsSync(nodeModules)) continue
      for (const entry of readdirSync(nodeModules)) {
        if (entry.startsWith('.')) continue
        let names
        if (entry.startsWith('@')) {
          try {
            names = readdirSync(path.join(nodeModules, entry)).map((sub) => `${entry}/${sub}`)
          } catch {
            continue
          }
        } else {
          names = [entry]
        }
        for (const name of names) {
          const lower = name.toLowerCase()
          if (!lower.includes('magpie')) continue
          if (name === selfPackageName || lower === selfPackageName.toLowerCase()) continue
          const pkgFile = path.join(nodeModules, name, 'package.json')
          let description = ''
          try {
            const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
            description = String(pkg.description || '')
          } catch { }
          addFound({
            kind: 'dsh-plugin',
            name,
            detail: description,
            path: path.join(nodeModules, name),
          })
        }
      }
    }
  } catch (error) {
    notes.push(`plugin scan: ${String(error?.message ?? error)}`)
  }

  let managed = null
  if (dataDir) {
    const info = managedBinaryInfo(dataDir)
    managed = { name: info.name, exists: info.exists, path: info.file }
  }

  return { duplicates: found, managed, notes, hasDuplicate: found.length > 0 }
}

function loopbackFetch(url, options) {
  return fetch(url, options)
}

const STRIPPED_UPSTREAM_HEADERS = new Set([
  'connection', 'transfer-encoding', 'content-length', 'location', 'set-cookie',
  'content-security-policy', 'x-frame-options',
])

export function proxiedCsp() {
  // 仅放行同源、https 与本机回环的明文 http；任意外部 http 一律拒绝，
  // 避免不可信的第三方 GUI 加载明文外部资源。
  return `default-src 'self' 'unsafe-inline' data: blob: https: http://127.0.0.1:* http://localhost:* http://[::1]:*; `
    + `object-src 'none'; base-uri 'self'; `
    + `frame-ancestors *; form-action 'self'`
}

// 将上游 HTML 中以单斜杠开头的资源路径改写到挂载点下，
// 避免它们落到 DSH 的同源路由上。仅处理 src/href/action/poster 属性。
export function rewriteUpstreamHtmlPaths(html, mount) {
  return String(html ?? '')
    .replace(/\b(src|href|action|poster)=(")(\/(?!\/))/gi, `$1=$2${mount}$3`)
    .replace(/\b(src|href|action|poster)=(')(\/(?!\/))/gi, `$1=$2${mount}$3`)
}

export function createMagpieEngine({ dataDir, logger, getMirror } = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new TypeError('dataDir must be absolute')

  const home = path.join(dataDir, 'magpie')
  const binDir = path.join(dataDir, 'bin')
  let state = 'stopped'
  let error = null
  let child = null
  let binary = null
  let webPort = 0
  let gatewayPort = 0
  let webKey = ''
  let webURL = ''
  let webBase = ''
  let gatewayURL = ''
  let starting = null
  let closing = null
  let closed = false
  let installState = { installing: false, progress: null, lastResult: null, error: null }
  let installGeneration = 0
  let activeInstall = null

  // 取消当前及任何在途安装：递增代次，install 的每个关键 await 后都会校验，
  // 代次不匹配即中止且不会写回二进制或重启引擎。
  function cancelInstall() {
    installGeneration++
  }

  // 等待在途安装结算（无论成功或失败），供卸载/关闭路径串行化。
  async function waitForInstallSettled() {
    if (activeInstall) {
      try { await activeInstall } catch { }
    }
  }

  const status = () => {
    const file = binary || managedBinaryInfo(dataDir).file
    return {
      state,
      available: Boolean(file && existsSync(file)),
      version: readBinaryVersion(file),
      webUrl: webURL,
      gatewayUrl: gatewayURL,
      error,
      install: { ...installState },
    }
  }

  function assertOpen() {
    if (closed) throw engineError('engine is closed')
  }

  function pidAlive(pid) {
    if (!pid) return false
    try { process.kill(pid, 0); return true } catch { return false }
  }

  async function stopChild() {
    const target = child
    if (!target) return
    child = null
    const pid = target.pid
    if (process.platform === 'win32' && pid) {
      const alreadyGone = target.exitCode !== null || target.signalCode !== null || !pidAlive(pid)
      if (!alreadyGone) {
        try {
          const { execFile } = await import('node:child_process')
          await new Promise((resolve) => {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'],
              { timeout: 5000, windowsHide: true }, () => resolve())
          })
        } catch { }
      }
      const deadline = Date.now() + 6000
      while (target.exitCode === null && target.signalCode === null && pidAlive(pid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150))
      }
      if (target.exitCode === null && target.signalCode === null && pidAlive(pid)) {
        throw engineError(`engine process ${pid} is still running after termination`)
      }
      return
    }
    try { target.kill() } catch { }
    await new Promise((resolve) => {
      if (target.exitCode !== null || target.signalCode !== null) return resolve()
      const timer = setTimeout(() => { try { target.kill('SIGKILL') } catch {} ; resolve() }, 5000)
      target.once('exit', () => { clearTimeout(timer); resolve() })
    })
  }

  async function install({ mirror } = {}) {
    assertOpen()
    const useMirror = mirror == null ? (getMirror?.() || DEFAULT_MIRROR) : mirror
    if (installState.installing) throw engineError('installation already in progress')
    const generation = ++installGeneration
    const isCurrent = () => generation === installGeneration && !closed
    installState = { installing: true, progress: null, lastResult: null, error: null }

    const resumeAfter = state === 'ready'
    const task = (async () => {
      try {
        if (resumeAfter) {
          try { await stop() } catch (error) {
            logger?.warn?.(`[magpie-engine] stop-before-install failed: ${String(error?.message ?? error)}`)
          }
        }
        if (!isCurrent()) throw engineError('installation superseded')

        const result = await ensureOfficialBinary(binDir, useMirror, logger, (p) => {
          installState.progress = p
        }, isCurrent)
        if (!isCurrent()) throw engineError('installation superseded')

        binary = result.binary
        installState = { installing: false, progress: null, lastResult: result, error: null }
        if (resumeAfter) {
          try { await start() } catch (error) {
            logger?.warn?.(`[magpie-engine] restart-after-install failed: ${String(error?.message ?? error)}`)
          }
        }
        return { ok: true, ...result }
      } catch (error) {
        installState = { installing: false, progress: null, lastResult: null, error: String(error?.message ?? error) }
        if (resumeAfter && isCurrent()) {
          try { await start() } catch { }
        }
        throw error
      }
    })()
    activeInstall = task
    try {
      return await task
    } finally {
      if (activeInstall === task) activeInstall = null
    }
  }

  async function hideOtherAgents() {
    const cookie = `magpie_web_${webPort}=${webKey}`
    const headers = { cookie, accept: 'application/json' }
    try {
      const stateRes = await loopbackFetch(`${webBase}/api/state`, {
        headers, redirect: 'error', signal: AbortSignal.timeout(3000),
      })
      if (!stateRes.ok) return
      const snapshot = await stateRes.json()
      const agents = Array.isArray(snapshot.agents) ? snapshot.agents : []
      const hidden = agents.map((a) => a && a.id).filter((id) => typeof id === 'string' && id !== 'dsh')
      if (!hidden.length) return
      const order = agents.map((a) => a && a.id).filter((id) => typeof id === 'string')
      const arrangeRes = await loopbackFetch(`${webBase}/api/agents/arrange`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ order, hidden, shown: [] }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      })
      if (arrangeRes.ok) {
        logger?.info?.(`[magpie-engine] hid non-DSH agents from the official GUI: ${hidden.join(', ')}`)
      } else {
        logger?.warn?.(`[magpie-engine] could not hide other agents: HTTP ${arrangeRes.status}`)
      }
    } catch (error) {
      logger?.warn?.(`[magpie-engine] could not hide other agents: ${String(error?.message ?? error)}`)
    }
  }

  async function boot() {
    assertOpen()
    const info = managedBinaryInfo(dataDir)
    if (!info.exists) {
      throw engineError('Magpie binary is not installed. Use the install button on the plugin page first.')
    }
    const verified = await verifyInstalledBinary(info.file, home, logger)
    if (!verified.ok) {
      throw engineError(
        `installed binary failed verification (${verified.reason}). `
        + 'On the plugin page, use "Uninstall engine" first, then "Install engine" again.',
      )
    }
    binary = info.file
    await fsp.mkdir(home, { recursive: true })

    const PASS_THROUGH = new Set([
      'PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'WINDIR', 'TEMP', 'TMP',
      'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
      'LANG', 'LC_ALL', 'LANGUAGE', 'TMPDIR',
    ])
    const env = {}
    for (const key of Object.keys(process.env)) {
      if (PASS_THROUGH.has(key) || PASS_THROUGH.has(key.toUpperCase())) env[key] = process.env[key]
    }
    const agentHome = path.join(home, 'agent-home')
    const roaming = path.join(agentHome, 'AppData', 'Roaming')
    const local = path.join(agentHome, 'AppData', 'Local')
    const configDir = path.join(home, 'config')
    const cache = path.join(home, 'cache')
    const data = path.join(home, 'data')
    const stateDir = path.join(home, 'state')
    for (const dir of [agentHome, roaming, local, configDir, cache, data, stateDir, path.join(configDir, 'magpie')]) {
      await fsp.mkdir(dir, { recursive: true })
    }
    const realDshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    Object.assign(env, {
      HOME: agentHome, USERPROFILE: agentHome,
      APPDATA: roaming, LOCALAPPDATA: local,
      XDG_CONFIG_HOME: configDir, XDG_CACHE_HOME: cache,
      XDG_DATA_HOME: data, XDG_STATE_HOME: stateDir,
      MAGPIE_NO_SHORTCUT: '1',
      DSH_HOME: realDshHome,
    })

    const MAX_BOOT_ATTEMPTS = 3
    let lastError = null
    for (let attempt = 1; attempt <= MAX_BOOT_ATTEMPTS; attempt++) {
      assertOpen()
      gatewayPort = await freePort()
      webPort = await freePort()
      while (webPort === gatewayPort) webPort = await freePort()
      webKey = randomBytes(32).toString('hex')
      webBase = `http://127.0.0.1:${webPort}`
      webURL = `${webBase}/?k=${webKey}`
      gatewayURL = `http://127.0.0.1:${gatewayPort}`

      const attemptEnv = {
        ...env,
        MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`,
        MAGPIE_WEB_KEY: webKey,
      }
      child = spawn(binary, ['web', '--addr', `127.0.0.1:${webPort}`, '--no-open'], {
        cwd: home, env: attemptEnv, stdio: ['ignore', 'ignore', 'pipe'], shell: false, windowsHide: true,
      })
      const owned = child
      let stderrTail = ''
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on?.('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-2048)
      })
      child.stderr?.on?.('error', () => { })
      let spawnError = null
      child.once('error', (err) => { spawnError = err })
      child.once('exit', () => {
        if (child === owned && state === 'ready') {
          state = 'error'
          error = 'Magpie engine exited'
          gatewayURL = ''
          webURL = ''
          webBase = ''
          webKey = ''
        }
      })

      const cookie = `magpie_web_${webPort}=${webKey}`
      const deadline = Date.now() + 20000
      let attemptError = null
      while (Date.now() < deadline) {
        assertOpen()
        if (spawnError) {
          attemptError = engineError(`failed to launch Magpie binary: ${String(spawnError?.message ?? spawnError)}`)
          break
        }
        if (owned.exitCode !== null || owned.signalCode !== null) {
          const detail = stderrTail.trim()
          attemptError = engineError(
            detail
              ? `Magpie engine exited during startup: ${detail}`
              : 'Magpie engine exited during startup (port may be in use)',
          )
          break
        }
        try {
          const res = await loopbackFetch(`${webBase}/api/settings`, {
            headers: { cookie, accept: 'application/json' },
            redirect: 'error',
            signal: AbortSignal.timeout(1500),
          })
          const body = await res.json()
          if (res.ok && body && typeof body === 'object' && !Array.isArray(body)) {
            let gatewayReady = false
            try {
              const gw = await loopbackFetch(`${gatewayURL}/v1/models`, {
                headers: { accept: 'application/json' },
                redirect: 'error',
                signal: AbortSignal.timeout(1500),
              })
              if (gw.ok) {
                const gwBody = await gw.json()
                gatewayReady = Boolean(gwBody && Array.isArray(gwBody.data))
              }
            } catch { }
            if (gatewayReady) {
              state = 'ready'
              error = null
              logger?.info?.('[magpie-engine] official Web UI and gateway ready')
              await hideOtherAgents()
              return status()
            }
          }
        } catch { }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }

      lastError = attemptError || engineError('Magpie engine did not become ready in time')
      gatewayURL = ''
      webURL = ''
      webBase = ''
      webKey = ''
      if (spawnError) throw lastError
      try {
        await stopChild()
      } catch (stopError) {
        logger?.warn?.(`[magpie-engine] could not stop the failed attempt: ${String(stopError?.message ?? stopError)}`)
      }
    }
    throw lastError
  }

  async function start() {
    assertOpen()
    if (installState.installing) throw engineError('installation in progress; engine start deferred')
    // 等待任何在途 stop 结算后再判断状态：stop 在 await stopChild() 期间 state
    // 仍是 'ready'，直接早退会让调用方拿到假 ready 而引擎随后被停掉。
    if (closing) {
      try { await closing } catch { }
    }
    if (state === 'ready') return status()
    if (!starting) {
      starting = (async () => {
        try {
          return await boot()
        } finally {
          starting = null
        }
      })()
    }
    return starting
  }

  function isInstalling() {
    return Boolean(installState.installing)
  }

  async function stop() {
    if (closing) return closing
    closing = (async () => {
      try {
        if (starting) {
          try { await starting } catch { }
        }
        let stopError = null
        try {
          await stopChild()
        } catch (error) {
          stopError = error
        }
        state = 'stopped'
        error = null
        webURL = ''
        gatewayURL = ''
        webBase = ''
        webKey = ''
        if (stopError) throw stopError
        return status()
      } finally {
        closing = null
      }
    })()
    return closing
  }

  async function close() {
    closed = true
    cancelInstall()
    await waitForInstallSettled()
    try { await stop() } catch { }
  }

  async function proxy(req, res, upstreamPath) {
    if (state !== 'ready') throw engineError('engine is not ready')
    const headers = { ...req.headers }
    delete headers.host
    delete headers.connection
    delete headers['content-length']
    delete headers['transfer-encoding']
    for (const key of Object.keys(headers)) {
      if (key.startsWith('sec-fetch-') || key === 'sec-gpc' || key === 'forwarded' || key === 'x-forwarded-for') delete headers[key]
    }
    headers.origin = webBase
    headers.referer = `${webBase}/`
    headers.cookie = `magpie_web_${webPort}=${webKey}`
    headers['accept-encoding'] = 'identity'

    let body
    if (!['GET', 'HEAD'].includes(req.method)) {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buf.length
        if (size > MAX_PROXY_BODY_BYTES) {
          throw engineError(`request body too large (limit ${MAX_PROXY_BODY_BYTES} bytes)`)
        }
        chunks.push(buf)
      }
      body = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0)
      headers['content-length'] = String(body.length)
    }

    const target = `${webBase}${upstreamPath}`
    const upstream = await loopbackFetch(target, {
      method: req.method, headers, body, redirect: 'manual',
    })

    const location = upstream.headers.get('location')
    if (location) {
      try {
        const u = new URL(location, target)
        if (u.origin === webBase) {
          const p = u.pathname === '/' ? `${UI_MOUNT}/` : UI_MOUNT + u.pathname
          res.writeHead(302, { location: p + u.search + u.hash })
          res.end()
          return
        }
      } catch { }
    }

    for (const [key, value] of upstream.headers) {
      if (STRIPPED_UPSTREAM_HEADERS.has(key)) continue
      res.setHeader(key, value)
    }

    const contentType = upstream.headers.get('content-type') || ''
    const isHtml = /\btext\/html\b/i.test(contentType) && !['HEAD'].includes(req.method)
    if (isHtml && upstream.ok) {
      let html = await upstream.text()
      html = rewriteUpstreamHtmlPaths(html, UI_MOUNT)
      const injection = `<base href="${UI_MOUNT}/"><script>${browserBridge(UI_MOUNT)}</script>`
      html = /<head\b[^>]*>/i.test(html)
        ? html.replace(/<head\b[^>]*>/i, (m) => m + injection)
        : injection + html
      res.setHeader('content-security-policy', proxiedCsp())
      res.end(html)
      return
    }

    res.statusCode = upstream.status
    if (upstream.body) {
      const reader = upstream.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(value)
        }
      } finally { res.end() }
    } else { res.end() }
  }

  return {
    start, stop, close, status, proxy, install, isInstalling,
    cancelInstall, waitForInstallSettled,
    get webUrl() { return webURL },
    get gatewayUrl() { return gatewayURL },
    get binDir() { return binDir },
  }
}


function browserBridge(mount) {
  return `(() => {
const prefix = ${JSON.stringify(mount)};
// ---- Host appearance bridge ------------------------------------------------
// The React shell observes DSH's theme/locale services and posts a small JSON
// snapshot here. Mirror the host's palette flag (body[data-ds-dark-theme],
// the exact attribute the host presenter toggles) and the active language onto
// this document. Magpie's own stylesheet decides how to use these signals; the
// plugin never rewrites the third-party GUI's styles or markup.
const APPEARANCE = ${JSON.stringify('dsh-magpie:appearance')};
let latestAppearance = null;
const applyAppearance = data => {
  if (!data || data.channel !== APPEARANCE) return;
  latestAppearance = data;
  // This bridge runs in <head>: document.body may not exist yet when the
  // parent answers the handshake. Re-apply on DOMContentLoaded below.
  if (document.body && (data.theme === 'dark' || data.theme === 'light')) {
    document.body.toggleAttribute('data-ds-dark-theme', data.theme === 'dark');
    document.documentElement.style.colorScheme = data.theme;
  }
  if (typeof data.locale === 'string' && data.locale) {
    document.documentElement.lang = data.locale;
  }
};
// Install the message handler defensively: a failure here must never prevent
// the URL rewrites below from being installed.
try {
window.addEventListener('message', event => {
  if (event.source !== window.parent) return;
  applyAppearance(event.data);
});
window.addEventListener('DOMContentLoaded', () => applyAppearance(latestAppearance));
try { window.parent.postMessage({ channel: APPEARANCE + ':ready' }, '*'); } catch {}
} catch {}

const rewrite = value => {
  if (typeof value !== 'string' && !(value instanceof URL)) return value;
  const text = String(value);
  if (/^(#|data:|blob:|mailto:|javascript:)/i.test(text)) return value;
  let url; try { url = new URL(text, location.href); } catch { return value; }
  if (url.origin !== location.origin) return value;
  if (url.pathname.startsWith(prefix)) return url.pathname + url.search + url.hash;
  if (url.pathname.startsWith('/api/')) return prefix + url.pathname + url.search + url.hash;
  if (url.pathname === '/' || url.pathname === '/index.html') return prefix + '/';
  return value;
};
const origFetch = window.fetch;
window.fetch = function(input, init) {
  try {
    if (typeof input === 'string') input = rewrite(input);
    else if (input instanceof Request) { const u = rewrite(input.url); if (u !== input.url) input = new Request(new URL(u, location.href), input); }
  } catch { /* fall through with the original input */ }
  return origFetch.call(this, input, init);
};
try { const XO = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function(m, u, ...r) { return XO.call(this, m, rewrite(u), ...r); }; } catch {}
for (const name of ['EventSource', 'WebSocket']) {
  try {
    const Orig = window[name];
    if (!Orig) continue;
    window[name] = new Proxy(Orig, { construct(Target, args) { args[0] = rewrite(args[0]); return Reflect.construct(Target, args); } });
  } catch {}
}
for (const [T, p] of [[HTMLScriptElement,'src'],[HTMLLinkElement,'href'],[HTMLImageElement,'src'],[HTMLIFrameElement,'src'],[HTMLAnchorElement,'href'],[HTMLFormElement,'action'],[HTMLSourceElement,'src'],[HTMLMediaElement,'src'],[HTMLVideoElement,'poster'],[HTMLObjectElement,'data']]) {
  try { const d = Object.getOwnPropertyDescriptor(T.prototype, p); if (d?.set) Object.defineProperty(T.prototype, p, {...d, set(v) { d.set.call(this, rewrite(v)); }}); } catch {}
}
for (const name of ['pushState', 'replaceState']) {
  try { const orig = history[name]; history[name] = function (s, t, u) { return orig.call(this, s, t, u == null ? u : rewrite(u)); }; } catch {}
}
const openWindow = window.open;
try { window.open = function (u, ...a) { return openWindow.call(this, rewrite(u), ...a); }; } catch {}
const sa = Element.prototype.setAttribute;
Element.prototype.setAttribute = function(n, v) { return sa.call(this, n, /^(src|href|action|poster|data)$/i.test(n) ? rewrite(v) : v); };
// Channels the earlier version left unpatched. They matter because the GUI
// shares the DSH origin: an unrewritten absolute path would reach a DSH route
// instead of the mount, so each one is redirected through the same rewrite.
try {
  const beacon = navigator.sendBeacon;
  if (beacon) navigator.sendBeacon = function(u, d) { return beacon.call(navigator, rewrite(u), d); };
} catch {}
try {
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function() {
    // The form's own action attribute already went through the setter patch
    // above, so only an unset action needs the mount; leave the rest alone.
    if (!this.getAttribute('action')) this.setAttribute('action', prefix + '/');
    return submit.call(this);
  };
} catch {}
try {
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function() {
    if (this.hasAttribute('href')) this.setAttribute('href', rewrite(this.getAttribute('href')));
    return click.call(this);
  };
} catch {}
})();`
}
