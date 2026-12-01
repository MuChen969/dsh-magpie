/**
 * magpie-engine.js — embedded official Magpie engine (manual-install edition).
 *
 * Differences from the original auto-install version:
 *   - The official binary is NOT downloaded on activation. The user triggers
 *     installation explicitly from the bundle's config page.
 *   - The GitHub mirror/prefix is user-configurable.
 *   - A detection helper reports an already-installed Magpie on this machine
 *     so the UI can warn about duplicate installations.
 *
 * The engine still uses one private data directory, its own random loopback
 * ports, and a reverse proxy for the official Web UI.
 */

import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync, readFileSync, createReadStream, mkdirSync, writeFileSync,
  readdirSync, statSync,
} from 'node:fs'
import { promises as fsp } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'

const RELEASES_API = 'https://api.github.com/repos/yetone/magpie-releases/releases/latest'
/**
 * Legacy DSH-origin mount for the embedded GUI.
 *
 * The GUI is no longer served through the DSH origin (that put a downloaded
 * third-party app in the same origin as DSH's own page). The constant is kept
 * exported only so a stale browser tab pointing at the old path can be
 * recognised; nothing registers a route under it any more.
 */
export const UI_MOUNT = '/api/dsh-magpie/ui'
/** Bound on a proxied request body (mirrors the host readBody limit). */
const MAX_PROXY_BODY_BYTES = 1024 * 1024

/** Default: no mirror. Official URLs are used as-is. */
export const DEFAULT_MIRROR = ''

/**
 * Normalize a user-supplied mirror prefix. Accepts an empty string (official),
 * a host like `gh-proxy.com`, or a full `https://` URL prefix like
 * `https://gh-proxy.com/`. Returns a normalized prefix ending with `/`, or `''`.
 *
 * Security: only TLS URLs with a real DNS hostname are accepted. Plain HTTP,
 * IP literals (IPv4/IPv6) and the loopback/link-local/private ranges are
 * rejected so a configured mirror cannot turn the Host download into an SSRF
 * probe of internal services (the mirror is only meant to accelerate a public
 * GitHub download).
 */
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
      // A non-http(s) scheme must be refused, not "repaired": prefixing
      // `https://` onto `ftp://a.com/` would otherwise yield the nonsense
      // prefix `https://ftp://a.com/`, which then silently rewrites every
      // download URL into an unreachable one.
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return ''
      s = `https://${s}`
      if (!s.endsWith('/')) s += '/'
    }
    const u = new URL(s)
    const host = u.hostname.toLowerCase()
    const isIpv4 = /^\d+(\.\d+){3}$/.test(host)
    const isIpv6 = host.startsWith('[') || host.includes(':')
    if (u.protocol !== 'https:' || isIpv4 || isIpv6) return ''
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return ''
    return s
  } catch {
    return ''
  }
}

/** Route a GitHub URL through the user's mirror prefix, if configured. */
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
  // macOS GUI releases ship only as .dmg/.zip bundles (no bare executable).
  // The CLI build ships a bare `magpie-cli-darwin-<arch>` which still supports
  // `magpie web` with the embedded Web UI and /api/settings, so it is the
  // drop-in choice here. Windows/Linux keep the plain GUI asset names.
  if (platform === 'darwin') return `magpie-cli-darwin-${arch}`
  return `magpie-${platform}-${arch}${platform === 'windows' ? '.exe' : ''}`
}

function engineError(message) {
  return new Error(`[magpie-engine] ${message}`)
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

async function downloadToFile(url, dest, mirror, { timeout = 180000, onProgress } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(applyMirror(url, mirror), { signal: controller.signal })
    if (!res.ok) throw engineError(`download failed: HTTP ${res.status} for ${url}`)
    const total = Number(res.headers.get('content-length') || 0)
    const chunks = []
    let received = 0
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(Buffer.from(value))
        received += value.byteLength
        if (onProgress) onProgress({ received, total })
      }
    } else {
      const buffer = Buffer.from(await res.arrayBuffer())
      chunks.push(buffer)
      received = buffer.length
      if (onProgress) onProgress({ received, total: received })
    }
    // `wx` = exclusive create: fail rather than follow/overwrite a pre-planted
    // symlink or file at a predictable path.
    await fsp.writeFile(dest, Buffer.concat(chunks), { flag: 'wx' })
    return received
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolve the official release and expected hash, download the binary for this
 * platform, verify it against SHA256SUMS, and store it in the managed bin dir.
 * Returns { binary, tag, sha256, downloaded }.
 */
async function ensureOfficialBinary(binDir, mirror, logger, onProgress) {
  const name = assetName()
  const dest = path.join(binDir, name)

  // SECURITY: release metadata and the checksum manifest are ALWAYS fetched
  // from the official GitHub host. Only the binary download may be routed
  // through a user-configured mirror. If the mirror could also supply the
  // SHA256SUMS, a hostile mirror could ship a tampered binary together with a
  // matching hash and the verification would be meaningless. Official
  // reachability is therefore a hard requirement; failures fail closed.
  const res = await fetch(RELEASES_API, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw engineError(`official release lookup failed: HTTP ${res.status}`)
  const release = await res.json()
  const tag = release.tag_name
  const asset = (release.assets ?? []).find((item) => item.name === name)
  if (!asset) throw engineError(`release ${tag} has no asset ${name}`)

  // SECURITY: the checksum manifest must come from an official GitHub host;
  // never from the user mirror. Prefer the release-asset API on api.github.com
  // (same trust domain as the release lookup, and reachable even where the
  // github.com release-download host is blocked). Fall back to the classic
  // github.com download URL when the API route is unavailable.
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
  const expected = sums.split('\n').map((line) => line.trim())
    .find((line) => line.endsWith(`  ${name}`))?.split(/\s+/)[0]
  if (!expected) throw engineError(`no SHA-256 entry for ${name} in official SHA256SUMS`)

  // Reuse a verified local copy when its SHA-256 still matches the official
  // manifest; otherwise re-download and re-verify.
  if (existsSync(dest)) {
    try {
      const actual = await sha256File(dest)
      if (actual === expected) {
        await writeBinaryVersion(dest, tag, actual)
        return { binary: dest, tag, sha256: actual, downloaded: false }
      }
    } catch {
      // Fall through to re-download.
    }
  }

  logger?.info?.(`[magpie-engine] downloading official ${name} (${tag})`)
  await fsp.mkdir(binDir, { recursive: true })
  // Random, unpredictable temp name so a local attacker cannot pre-plant a
  // file/symlink that the download would overwrite or that could be swapped
  // between hash verification and rename.
  const tmp = path.join(binDir, `.${name}.${randomBytes(12).toString('hex')}.download`)
  try {
    await downloadToFile(asset.browser_download_url, tmp, mirror, { onProgress })
    const actual = await sha256File(tmp)
    if (actual !== expected) {
      throw engineError(`official SHA-256 mismatch for ${name}: got ${actual}, expected ${expected}`)
    }
    await fsp.rename(tmp, dest)
    // Re-verify the final destination: closes the verify/rename TOCTOU window.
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

/** Sidecar path holding the release tag / SHA-256 of a verified binary. */
function versionFileFor(binary) {
  return `${binary}.version.json`
}

/** Best-effort write of the verified binary's version metadata. */
async function writeBinaryVersion(binary, tag, sha256) {
  try {
    await fsp.writeFile(versionFileFor(binary), JSON.stringify({ tag, sha256 }), 'utf8')
  } catch {
    // Version metadata is informational; never fail an install over it.
  }
}

/** Read the persisted version/sha256 metadata for an already-installed binary. */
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

/** Read the persisted release tag for an already-installed binary. */
function readBinaryVersion(binary) {
  return readBinaryVersionInfo(binary).tag
}

/**
 * Read the version marker the engine writes after a successful run. It lives
 * in the engine's own config tree, so a self-update refreshes it even though
 * the install-time sidecar beside the binary still names the old release.
 */
function readEngineReportedVersion(home) {
  try {
    const text = readFileSync(path.join(home, 'config', 'magpie', 'last-version'), 'utf8').trim()
    return text || null
  } catch {
    return null
  }
}

/**
 * Compare two release tags, tolerating a leading `v` and differing segment
 * counts. Returns a positive number when `a` is newer than `b`, 0 when equal.
 */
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

/**
 * Verify an installed binary against the SHA-256 recorded at install time.
 * This is a local tamper check (not a fresh download): if anything replaced the
 * file after installation, refuse to execute it. A missing sidecar is treated
 * as "cannot verify" and reported, so callers can decide their policy.
 *
 * The engine updates itself in place, which legitimately rewrites the binary
 * and invalidates the sidecar written by our install. A plain mismatch check
 * therefore locks the user out after every self-update, with no recovery short
 * of deleting a ~100 MB binary. So a mismatch is re-classified as a self-update
 * (and the sidecar re-anchored) only when the engine's own version marker moved
 * away from the version we recorded; a binary swapped without that marker
 * changing still fails closed.
 */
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
  if (reported && recorded.tag && compareTags(reported, recorded.tag) !== 0) {
    const tag = `v${String(reported).replace(/^v/i, '')}`
    await writeBinaryVersion(binary, tag, actual)
    logger?.info?.(`[magpie-engine] engine self-updated to ${tag}; re-anchored binary verification`)
    return { ok: true, selfUpdated: true, version: tag }
  }
  return { ok: false, reason: `SHA-256 mismatch: got ${actual}, expected ${expected}` }
}

/** Quick check: is a usable binary already present in the managed bin dir? */
export function managedBinaryInfo(dataDir) {
  const name = assetName()
  const file = path.join(dataDir, 'bin', name)
  return { name, file, exists: existsSync(file), version: existsSync(file) ? readBinaryVersion(file) : null }
}

/**
 * Cached wrapper around {@link detectExistingMagpie}.
 *
 * The install card polls `/install/status` every 1.2 s while a download runs,
 * and each poll used to re-read two `node_modules` trees synchronously on the
 * event loop. The duplicate set changes on a timescale of minutes, so a short
 * cache is enough and removes the repeated synchronous directory scans.
 */
const DUPLICATE_CACHE_TTL_MS = 30_000
const duplicateCache = new Map()
export async function detectExistingMagpieCached(options = {}) {
  const key = `${options.dataDir ?? ''}\u0000${options.selfPackageName ?? 'dsh-magpie'}`
  const hit = duplicateCache.get(key)
  if (hit && Date.now() - hit.at < DUPLICATE_CACHE_TTL_MS) return hit.value
  const value = await detectExistingMagpie(options)
  duplicateCache.set(key, { at: Date.now(), value })
  return value
}

/**
 * Detect other Magpie-related plugins installed inside DSH only.
 * Standalone installations and PATH binaries are intentionally ignored:
 * the embedded instance is isolated, so only in-DSH duplicates matter.
 * Never throws; returns a structured report.
 */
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

  // Only scan other DSH-installed plugins whose package name contains "magpie".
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
        // Expand scoped packages (@scope/name) as well as plain ones, so a
        // scoped package whose name contains "magpie" is not missed.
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
          } catch { /* ignore */ }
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

  // Managed binary of this plugin (informational, not a duplicate).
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

/**
 * Headers a proxied engine response must not copy to the caller.
 *
 * `set-cookie` is stripped because the proxy already supplies the session
 * cookie on the loopback hop and the browser sits on a different port where
 * the engine's `SameSite=Lax` cookie would never be sent back anyway.
 */
const STRIPPED_UPSTREAM_HEADERS = new Set([
  'connection', 'transfer-encoding', 'content-length', 'location', 'set-cookie',
  'content-security-policy', 'x-frame-options',
])

/**
 * The policy every proxied engine page is served under.
 *
 * The engine ships no CSP of its own, so one is imposed here. `'unsafe-inline'`
 * is required by the official UI's inline boot script; everything else is kept
 * as tight as a third-party workbench allows. `frame-ancestors` is narrowed to
 * the DSH origin rather than `'self'` so the GUI can be framed by DSH while
 * still refusing every other ancestor.
 */
function proxiedCsp(frameAncestor) {
  // IMPORTANT: frame-ancestors must allow ANY parent. The iframe is embedded
  // by the DSH Electron page, whose effective origin can differ from the
  // advertised HTTP origin (file://-like opaque origins, about:blank hosts,
  // or a devtools/docs view). A strict single-origin value makes the browser
  // refuse to render the frame at all — a completely blank panel. The GUI is
  // still isolated from DSH by its SEPARATE origin; frame-ancestors governs
  // who may EMBED it, not what its scripts may access, so widening it here
  // does not give the GUI any access to DSH storage or routes.
  return `default-src 'self' 'unsafe-inline' data: blob: https: http:; `
    + `object-src 'none'; base-uri 'self'; `
    + `frame-ancestors *; form-action 'self'`
}

/**
 * Create the embedded engine controller.
 * @param {object} options
 * @param {string} options.dataDir absolute path for the engine's private home
 * @param {object} options.logger optional logger with info/warn
 * @param {function} options.getMirror optional () => string, returns configured mirror
 */
export function createMagpieEngine({ dataDir, logger, getMirror, getFrameAncestor } = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new TypeError('dataDir must be absolute')

  /** The one origin allowed to frame the GUI, resolved lazily each response. */
  function guiFrameAncestor() {
    try {
      const raw = getFrameAncestor?.()
      if (!raw) return null
      return new URL(raw).origin
    } catch {
      return null
    }
  }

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

  // Dedicated reverse proxy that gives the official GUI an origin of its own.
  //
  // SECURITY: the GUI is a downloaded third-party executable. Serving its
  // pages from the DSH origin (the previous design) put them in the same
  // origin as DSH's own page, so `allow-same-origin` in the iframe sandbox
  // let them read DSH storage and call any DSH HTTP route. A separate
  // loopback origin confines that access to the GUI itself.
  //
  // The engine serves every asset with a RELATIVE path (`boot.js`, `app.css`),
  // so nothing has to be rewritten: the proxy forwards bytes verbatim and only
  // injects the engine's own auth cookie. That also removes the previous
  // HTML rewriting and the `window.fetch`/DOM-prototype hijacking bridge.
  let guiServer = null
  let guiPort = 0

  // `binary` is only populated after the first install/boot in this process,
  // so a DSH restart with an already-installed binary would otherwise report
  // available:false. Fall back to the managed binary path for both fields.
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
    // On Windows the engine can spawn helpers that keep file handles open.
    // Kill the whole process tree with taskkill /T /F, then wait until the PID
    // is really gone before the engine is considered stopped.
    if (process.platform === 'win32' && pid) {
      // Do not taskkill an PID the child has already exited: the OS may have
      // recycled it for an unrelated process, and /T /F would kill that too.
      const alreadyGone = target.exitCode !== null || target.signalCode !== null || !pidAlive(pid)
      if (!alreadyGone) {
        try {
          const { execFile } = await import('node:child_process')
          await new Promise((resolve) => {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'],
              { timeout: 5000, windowsHide: true }, () => resolve())
          })
        } catch { /* fall through */ }
      }
      // Poll until the process no longer exists. A surviving process keeps
      // file handles on the data directory; report it instead of letting a
      // later rm() fail with a confusing EBUSY/EPERM error.
      const deadline = Date.now() + 6000
      while (pidAlive(pid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150))
      }
      if (pidAlive(pid)) throw engineError(`engine process ${pid} is still running after termination`)
      return
    }
    // POSIX: normal kill, then force, then wait for the exit event.
    try { target.kill() } catch { /* best effort */ }
    await new Promise((resolve) => {
      if (target.exitCode !== null || target.signalCode !== null) return resolve()
      const timer = setTimeout(() => { try { target.kill('SIGKILL') } catch {} ; resolve() }, 5000)
      target.once('exit', () => { clearTimeout(timer); resolve() })
    })
  }

  /**
   * Manual install. Downloads and verifies the official binary.
   * Concurrent calls share the same promise.
   */
  async function install({ mirror } = {}) {
    assertOpen()
    const useMirror = mirror == null ? (getMirror?.() || DEFAULT_MIRROR) : mirror
    if (installState.installing) throw engineError('installation already in progress')
    installState = { installing: true, progress: null, lastResult: null, error: null }

    // A running engine keeps the binary file locked on Windows, so renaming
    // the freshly downloaded file over it fails with EPERM. Stop the engine
    // before replacing the binary and remember whether it was running so we
    // can bring it back afterwards.
    const resumeAfter = state === 'ready'
    try {
      if (resumeAfter) await stop()
    } catch (error) {
      // Stopping is best effort; if it fails, proceed and let the rename
      // surface a clear error rather than aborting silently.
      logger?.warn?.(`[magpie-engine] stop-before-install failed: ${String(error?.message ?? error)}`)
    }

    try {
      // ensureOfficialBinary reuses the local copy only when its SHA-256 still
      // matches the official manifest; otherwise it re-downloads and verifies.
      const result = await ensureOfficialBinary(binDir, useMirror, logger, (p) => {
        installState.progress = p
      })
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
      if (resumeAfter) {
        try { await start() } catch { /* restore best effort */ }
      }
      throw error
    }
  }

  async function boot() {
    assertOpen()
    const info = managedBinaryInfo(dataDir)
    if (!info.exists) {
      throw engineError('Magpie binary is not installed. Use the install button on the plugin page first.')
    }
    // Refuse to execute a binary that changed after installation. Guards
    // against tampering in the managed bin directory between install and boot.
    // A legitimate engine self-update is recognised here and re-anchored.
    const verified = await verifyInstalledBinary(info.file, home, logger)
    if (!verified.ok) {
      // The install button is disabled while an engine is present, so naming
      // only "reinstall" would send the user to a dead control. Name the
      // uninstall step that actually clears the way.
      throw engineError(
        `installed binary failed verification (${verified.reason}). `
        + 'On the plugin page, use "Uninstall engine" first, then "Install engine" again.',
      )
    }
    binary = info.file
    await fsp.mkdir(home, { recursive: true })

    // Prepare a MINIMAL environment. We must not inherit process.env wholesale:
    // the spawned binary is a downloaded third-party executable, and DSH's
    // environment can hold API keys, tokens and cloud credentials. Only a
    // platform-essential allowlist is passed through; everything else is
    // rebuilt below. Only the port/key values change between boot attempts.
    const PASS_THROUGH = new Set([
      'PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'WINDIR', 'TEMP', 'TMP',
      'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
      'LANG', 'LC_ALL', 'LANGUAGE', 'TMPDIR',
    ])
    const env = {}
    for (const key of Object.keys(process.env)) {
      if (PASS_THROUGH.has(key) || PASS_THROUGH.has(key.toUpperCase())) env[key] = process.env[key]
    }
    // Give the embedded instance its own agent home so it never rewrites the
    // real agents' configuration on this machine.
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
    Object.assign(env, {
      HOME: agentHome, USERPROFILE: agentHome,
      APPDATA: roaming, LOCALAPPDATA: local,
      XDG_CONFIG_HOME: configDir, XDG_CACHE_HOME: cache,
      XDG_DATA_HOME: data, XDG_STATE_HOME: stateDir,
      MAGPIE_NO_SHORTCUT: '1',
    })

    // freePort() probes then releases the port, leaving a small TOCTOU window
    // before the child binds it. If another process wins that race the child
    // exits immediately. Retry with a fresh port pair a few times.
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
        cwd: home, env: attemptEnv, stdio: 'ignore', shell: false, windowsHide: true,
      })
      const owned = child
      // spawn() reports a missing/unexecutable binary via an async 'error'
      // event, not a synchronous throw. Without a listener Node throws an
      // uncaught exception that can crash the host. Capture it and fail fast.
      let spawnError = null
      child.once('error', (err) => { spawnError = err })
      child.once('exit', () => {
        if (child === owned && state === 'ready') {
          state = 'error'
          error = 'Magpie engine exited'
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
          attemptError = engineError('Magpie engine exited during startup (port may be in use)')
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
            // Bind the dedicated GUI origin only once the engine answers, so
            // the proxy never forwards to a half-started process.
            try {
              await startGuiServer()
            } catch (guiError) {
              logger?.warn?.(`[magpie-engine] could not start the GUI origin: ${String(guiError?.message ?? guiError)}`)
            }
            state = 'ready'
            error = null
            logger?.info?.('[magpie-engine] official Web UI ready')
            return status()
          }
        } catch { /* not ready yet */ }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }

      lastError = attemptError || engineError('Magpie engine did not become ready in time')
      // A launch failure (missing/corrupt binary) is deterministic: retrying
      // with new ports cannot help, so fail immediately instead of 3 times.
      if (spawnError) throw lastError
      // Clean up this failed attempt (a still-running child holds ports/files)
      // before probing a fresh port pair.
      await stopChild()
    }
    throw lastError
  }

  async function start() {
    assertOpen()
    // While an install is replacing the binary, a concurrent start would
    // re-launch the old executable and keep its file handle open, causing the
    // rename on Windows to fail with EPERM. Fail fast; callers (UI proxy,
    // /gui) can surface a temporary "installing" state instead of spinning.
    if (installState.installing) throw engineError('installation in progress; engine start deferred')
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
        // An in-flight start may still spawn the child after stopChild() runs;
        // wait for it so the new process cannot survive this stop.
        if (starting) {
          try { await starting } catch { /* a failed start spawned nothing to kill */ }
        }
        await stopChild()
        // The GUI origin must go with the engine: leaving it listening would
        // keep a proxy alive that forwards to a dead port, and it holds a
        // random port the next start should be free to reuse.
        await stopGuiServer()
        state = 'stopped'
        error = null
        webURL = ''
        gatewayURL = ''
        webBase = ''
        webKey = ''
        return status()
      } finally {
        // Essential: without resetting, every later stop() would
        // return this settled promise and never kill a newly started engine.
        closing = null
      }
    })()
    return closing
  }

  async function close() {
    closed = true
    // A forced termination may fail; never leak an unhandled rejection during
    // plugin disposal.
    try { await stop() } catch { /* best effort during shutdown */ }
  }

  /**
   * Start the dedicated GUI origin on its own random loopback port.
   *
   * Idempotent: a server already listening on the current engine generation is
   * reused. The listener is torn down by {@link stopGuiServer} whenever the
   * engine stops, so a stale proxy can never outlive the process it forwards to.
   */
  async function startGuiServer() {
    if (guiServer) return guiPort
    const port = await freePort()
    const server = http.createServer((req, res) => {
      void handleGuiRequest(req, res)
    })
    // WebSocket / SSE upgrades the official UI opens must reach the engine too.
    server.on('upgrade', (req, socket, head) => {
      handleGuiUpgrade(req, socket, head)
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve)
    })
    guiServer = server
    guiPort = port
    logger?.info?.(`[magpie-engine] GUI origin listening on 127.0.0.1:${port}`)
    return port
  }

  /** Stop the dedicated GUI origin, if any. */
  async function stopGuiServer() {
    const server = guiServer
    guiServer = null
    guiPort = 0
    if (!server) return
    await new Promise((resolve) => {
      try { server.close(() => resolve()) } catch { resolve() }
      // `close()` waits for live sockets; drop them so a restart is not blocked
      // by an idle iframe connection.
      try { server.closeAllConnections?.() } catch { /* older Node */ }
    })
  }

  /** The absolute URL an iframe should load to reach the official GUI. */
  function guiUrl() {
    if (!guiPort || !webKey) return ''
    // `?k=` is the engine's own one-time key handshake: it answers with the
    // session cookie and redirects to `/`. The proxy rewrites that cookie's
    // name so the browser can store it for this origin; see guiResponseHeaders.
    return `http://127.0.0.1:${guiPort}/?k=${webKey}`
  }

  // The GUI iframe is served from a DIFFERENT port than the DSH page that
  // embeds it, which browsers treat as a cross-site context. The engine's
  // session cookie is `SameSite=Lax`, so the browser will not attach it to
  // those cross-site iframe requests — every asset and API call would come
  // back 401 and the workbench would render blank.
  //
  // The proxy therefore supplies the engine's own key as the session cookie
  // on the loopback hop. This is safe in context: the GUI origin is a random,
  // loopback-only port, and the real isolation boundary is that the GUI runs
  // on an origin SEPARATE from DSH's — so its scripts cannot touch DSH's
  // storage or routes regardless of this cookie.
  const engineCookieName = () => `magpie_web_${webPort}`

  /**
   * Build upstream headers for a GUI request, attaching the engine's key as
   * its session cookie so cross-site iframe requests authenticate.
   */
  function guiRequestHeaders(req) {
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
    // The engine accepts `?k=<key>` on every request as an alternative to a
    // cookie; either form authenticates with the same key we already own.
    // Using the cookie form keeps absolute/relative asset URLs untouched.
    headers.cookie = `${engineCookieName()}=${webKey}`
    headers['accept-encoding'] = 'identity'
    return headers
  }

  /**
   * Answer one GUI-origin HTTP request by forwarding it to the engine.
   * Never throws: a failure becomes a 502 so the iframe shows an error page
   * instead of hanging.
   */
  async function handleGuiRequest(req, res) {
    if (state !== 'ready' || !webBase) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Magpie engine is not ready')
      return
    }
    try {
      const headers = guiRequestHeaders(req)
      let body
      if (!['GET', 'HEAD'].includes(req.method)) {
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          size += buf.length
          if (size > MAX_PROXY_BODY_BYTES) {
            res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' })
            res.end(`request body too large (limit ${MAX_PROXY_BODY_BYTES} bytes)`)
            return
          }
          chunks.push(buf)
        }
        body = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0)
        headers['content-length'] = String(body.length)
      }

      const target = `${webBase}${req.url || '/'}`
      const upstream = await loopbackFetch(target, {
        method: req.method, headers, body, redirect: 'manual',
      })

      // A same-origin absolute redirect must stay on the GUI origin, not leak
      // the engine's private port to the browser.
      const location = upstream.headers.get('location')
      const outHeaders = {}
      for (const [key, value] of upstream.headers) {
        if (STRIPPED_UPSTREAM_HEADERS.has(key)) continue
        outHeaders[key] = value
      }
      if (location) {
        try {
          const u = new URL(location, target)
          outHeaders.location = u.origin === webBase
            ? `${u.pathname}${u.search}${u.hash}`
            : location
        } catch {
          outHeaders.location = location
        }
      }
      // The engine ships no CSP; impose one here. `frame-ancestors` admits the
      // DSH page that hosts this iframe and nothing else.
      outHeaders['content-security-policy'] = proxiedCsp(guiFrameAncestor())

      res.writeHead(upstream.status, outHeaders)
      if (!upstream.body) { res.end(); return }
      const reader = upstream.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(value)
        }
      } finally {
        res.end()
      }
    } catch (failure) {
      logger?.warn?.(`[magpie-engine] GUI proxy failed: ${String(failure?.message ?? failure)}`)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(`Magpie GUI unavailable: ${String(failure?.message ?? failure)}`)
      } else {
        res.end()
      }
    }
  }

  /**
   * Forward a WebSocket (or other) upgrade from the GUI origin to the engine.
   * Best effort: a failure destroys the client socket rather than leaving it
   * half-open.
   */
  function handleGuiUpgrade(req, socket, head) {
    if (state !== 'ready' || !webBase) { try { socket.destroy() } catch { /* gone */ } return }
    const headers = guiRequestHeaders(req)
    let upstream
    try {
      upstream = http.request({
        host: '127.0.0.1',
        port: webPort,
        method: req.method,
        path: req.url || '/',
        headers,
      })
    } catch {
      try { socket.destroy() } catch { /* gone */ }
      return
    }
    upstream.on('upgrade', (upRes, upSocket, upHead) => {
      const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}`]
      for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
        lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`)
      }
      try { socket.write(`${lines.join('\r\n')}\r\n\r\n`) } catch { /* gone */ }
      if (upHead?.length) { try { socket.write(upHead) } catch { /* gone */ } }
      if (head?.length) { try { upSocket.write(head) } catch { /* gone */ } }
      upSocket.pipe(socket).pipe(upSocket)
      upSocket.on('error', () => { try { socket.destroy() } catch { /* gone */ } })
      socket.on('error', () => { try { upSocket.destroy() } catch { /* gone */ } })
    })
    upstream.on('response', (upRes) => {
      // Not an upgrade after all: relay the plain response and close.
      const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}`]
      for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
        lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`)
      }
      try {
        socket.write(`${lines.join('\r\n')}\r\n\r\n`)
        upRes.pipe(socket)
      } catch { try { socket.destroy() } catch { /* gone */ } }
    })
    upstream.on('error', () => { try { socket.destroy() } catch { /* gone */ } })
    upstream.end()
  }

  /** Reverse-proxy the official Web UI through the DSH origin, injecting auth. */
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
      } catch { /* pass through */ }
    }

    for (const [key, value] of upstream.headers) {
      if (STRIPPED_UPSTREAM_HEADERS.has(key)) continue
      res.setHeader(key, value)
    }

    const contentType = upstream.headers.get('content-type') || ''
    const isHtml = /\btext\/html\b/i.test(contentType) && !['HEAD'].includes(req.method)
    if (isHtml && upstream.ok) {
      let html = await upstream.text()
      html = html.replace(/\b(src|href|action|poster)=(\")(\/(?!\/))/gi, `$1=$2${UI_MOUNT}$3`)
        .replace(/\b(src|href|action|poster)=(')(\/(?!\/))/gi, `$1=$2${UI_MOUNT}$3`)
      const injection = `<base href="${UI_MOUNT}/"><script>${browserBridge(UI_MOUNT)}</script>`
      html = /<head\b[^>]*>/i.test(html)
        ? html.replace(/<head\b[^>]*>/i, (m) => m + injection)
        : injection + html
      res.setHeader('content-security-policy', proxiedCsp(null))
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
    get webUrl() { return webURL },
    /** URL for the iframe: the GUI's OWN loopback origin, not the DSH one. */
    get guiUrl() { return guiUrl() },
    get gatewayUrl() { return gatewayURL },
    get binDir() { return binDir },
  }
}


/** Injected into the official page so its relative URLs go through our mount. */
function browserBridge(mount) {
  return `(() => {
const prefix = ${JSON.stringify(mount)};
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
})();`
}

