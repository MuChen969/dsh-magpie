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
import { existsSync, readFileSync, createReadStream, readdirSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'

const RELEASES_API = 'https://api.github.com/repos/yetone/magpie-releases/releases/latest'
/**
 * Hosts a binary download may be redirected to. GitHub answers release-asset
 * requests with a 302 to its object CDN, so exactly one redirect hop is
 * legitimate; anything outside this set is a mirror trying to reach a target
 * the mirror host checks were meant to block.
 */
const GITHUB_REDIRECT_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])
/**
 * Mount path the embedded GUI is served under, on the DSH origin.
 *
 * SECURITY: the GUI therefore shares DSH's origin. An earlier design gave it a
 * separate loopback origin (and a dedicated proxy for it), but that made the
 * iframe render blank inside DSH's Electron window and had to be reverted; the
 * same-origin proxy is the only configuration verified to work in the real UI.
 * What this origin does NOT give the GUI is any additional privilege beyond
 * what a page on the DSH origin already has, so the plugin never treats the
 * GUI as trusted: see `proxiedCsp()` for the policy imposed on its documents.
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
    // Strip trailing dots BEFORE any host check: `localhost.` is a valid FQDN
    // that resolves to loopback, but every `endsWith` test below would miss it
    // and let an SSRF-capable mirror through.
    const host = u.hostname.toLowerCase().replace(/\.+$/, '')
    const isIpv4 = /^\d+(\.\d+){3}$/.test(host)
    const isIpv6 = host.startsWith('[') || host.includes(':')
    if (u.protocol !== 'https:' || isIpv4 || isIpv6) return ''
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return ''
    // Reject hostnames that embed an address in their labels, which wildcard
    // DNS services resolve back to that address (`127.0.0.1.nip.io`,
    // `10-0-0-1.sslip.io`, ...). Any four consecutive numeric labels are
    // treated as an embedded IPv4.
    const labels = host.split('.')
    if (labels.includes('localhost')) return ''
    for (let i = 0; i + 3 < labels.length; i++) {
      if (labels.slice(i, i + 4).every((label) => /^\d{1,3}$/.test(label))) return ''
    }
    // A trailing all-numeric label is an IP-literal form the URL parser kept.
    if (/^\d+$/.test(labels[labels.length - 1] ?? '')) return ''
    return s
  } catch {
    return ''
  }
}

/**
 * Resolve a mirror host and refuse it when any address it answers with is
 * loopback, private, link-local or otherwise non-public.
 *
 * {@link normalizeMirror} can only inspect the hostname's TEXT, so a wildcard
 * DNS name such as `localtest.me` (which resolves to 127.0.0.1) passes it. The
 * check that actually binds is therefore done here, immediately before the
 * download connects, on the addresses the resolver returns.
 *
 * Returns `{ ok: true }` or `{ ok: false, reason }`; never throws.
 */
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
    // Unresolvable is not an SSRF risk; the download itself will fail loudly.
    return { ok: true, unresolved: String(error?.message ?? error) }
  }
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) {
      return { ok: false, reason: `mirror host ${host} resolves to non-public address ${entry.address}` }
    }
  }
  return { ok: true }
}

/** True for loopback, private, link-local, CGNAT and unspecified addresses. */
function isPrivateAddress(address) {
  const value = String(address ?? '')
  if (value.includes(':')) {
    // IPv6: ::1 loopback, fc00::/7 unique-local, fe80::/10 link-local,
    // and IPv4-mapped forms (::ffff:a.b.c.d) which are checked as IPv4.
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
  if (a === 0 || a === 127) return true            // unspecified, loopback
  if (a === 10) return true                         // private
  if (a === 169 && b === 254) return true           // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true  // private
  if (a === 192 && b === 168) return true           // private
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  return false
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
    const target = applyMirror(url, mirror)
    // Resolve-and-check the actual host before connecting. normalizeMirror only
    // vets the hostname's text, so this is what stops a wildcard-DNS mirror
    // (`localtest.me` → 127.0.0.1) from turning the download into an SSRF probe.
    const hostCheck = await assertMirrorHostPublic(target)
    if (!hostCheck.ok) throw engineError(hostCheck.reason)
    // `redirect: 'manual'` keeps the mirror's own host binding: following a
    // redirect would let a configured mirror bounce the request to an internal
    // endpoint, defeating the host checks above. GitHub release assets answer
    // 302 to their CDN, so one hop to a GitHub-controlled host is followed
    // explicitly below and nothing else is.
    let res = await fetch(target, { signal: controller.signal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw engineError(`download redirected without a Location header for ${url}`)
      let next
      try { next = new URL(location, target) } catch { throw engineError(`download redirect target is not a URL: ${location}`) }
      // Only a GitHub-owned HTTPS host may receive the follow-up request. This
      // is where a hostile mirror would otherwise reach an internal service.
      if (next.protocol !== 'https:' || !GITHUB_REDIRECT_HOSTS.has(next.hostname.toLowerCase())) {
        throw engineError(`download redirected to a non-GitHub host (${next.host}): refusing to follow`)
      }
      res = await fetch(next, { signal: controller.signal, redirect: 'error' })
    }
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
 * Normalize a version marker to `v<digits>[.<digits>...]`, or `null` when it
 * does not look like a release tag at all. Callers use the `null` case to
 * reject junk that would otherwise compare as version 0.
 */
function normalizeVersionTag(value) {
  const text = String(value ?? '').trim().replace(/^v/i, '')
  if (!/^\d+(\.\d+)*([-+][0-9A-Za-z.]+)?$/.test(text)) return null
  return `v${text}`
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

  // The self-update exemption is the one place a changed binary is accepted, so
  // it must be as narrow as possible. The version marker lives inside the
  // engine's own writable data directory, which means it is attacker-controlled
  // in exactly the scenario this check exists for; it is therefore treated as a
  // hint that can only ever *raise* the bar, never lower it:
  //   - it must parse as a real version (`v1.2.3`), so a junk string such as
  //     `x` cannot force a re-anchor through compareTags' non-numeric → 0 path;
  //   - it must be strictly NEWER than the recorded tag, so a downgrade cannot
  //     be smuggled in by writing an older version.
  // A binary swapped without a plausible newer marker still fails closed.
  const reported = readEngineReportedVersion(home)
  const reportedTag = normalizeVersionTag(reported)
  if (reportedTag && recorded.tag && compareTags(reportedTag, recorded.tag) > 0) {
    await writeBinaryVersion(binary, reportedTag, actual)
    logger?.info?.(`[magpie-engine] engine self-updated to ${reportedTag}; re-anchored binary verification`)
    return { ok: true, selfUpdated: true, version: reportedTag }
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
/** Hard bound: the cache is module-level, so it must not grow without limit. */
const DUPLICATE_CACHE_MAX = 8
const duplicateCache = new Map()
export async function detectExistingMagpieCached(options = {}) {
  const key = `${options.dataDir ?? ''}\u0000${options.selfPackageName ?? 'dsh-magpie'}`
  const hit = duplicateCache.get(key)
  if (hit && Date.now() - hit.at < DUPLICATE_CACHE_TTL_MS) return hit.value
  const value = await detectExistingMagpie(options)
  // Evict expired entries first, then the oldest one if still at the bound, so
  // a changing dataDir cannot grow this map without limit.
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

/**
 * Drop cached duplicate-detection results. Called when this plugin's engine is
 * uninstalled or the bundle is torn down, so a later read cannot report a
 * duplicate set that was computed before the filesystem changed.
 */
export function invalidateDuplicateCache() {
  duplicateCache.clear()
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
 * The engine ships no CSP of its own, so one is imposed here. `unsafe-inline`
 * is required by the official UI's inline boot script.
 *
 * `frame-ancestors` is deliberately `*`, and this is an accepted limitation
 * rather than an oversight. The iframe is embedded by DSH's Electron page,
 * whose effective origin can differ from the advertised HTTP origin
 * (`file://`-like opaque origins, `about:blank` hosts, a devtools or docs
 * view). A narrower value makes the browser refuse to render the frame at all
 * — a completely blank workbench panel, reproducible in the real UI. The
 * consequence is that any site may also embed the GUI (clickjacking); it does
 * not grant the GUI any access to DSH, because embedding and same-origin
 * scripting are separate mechanisms.
 */
function proxiedCsp() {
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
      //
      // `pidAlive` alone is not authoritative: Windows recycles PIDs quickly, so
      // a recycled PID makes an already-dead child look alive and this function
      // would throw for a process that is actually gone — which used to abort
      // stop() before its remaining cleanup ran. The child handle's own exit
      // state settles it, and a recycled PID only matters while the handle has
      // not reported exit.
      const deadline = Date.now() + 6000
      while (target.exitCode === null && target.signalCode === null && pidAlive(pid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150))
      }
      if (target.exitCode === null && target.signalCode === null && pidAlive(pid)) {
        throw engineError(`engine process ${pid} is still running after termination`)
      }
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
        // stderr is piped rather than ignored: when the engine fails to start,
        // its own message (missing DLL, bad argument, panic) is the only real
        // diagnosis available, and discarding it left the caller guessing
        // "port may be in use". The tail is kept in a small ring for the error
        // message. stdout stays ignored — the engine logs nothing useful there.
        cwd: home, env: attemptEnv, stdio: ['ignore', 'ignore', 'pipe'], shell: false, windowsHide: true,
      })
      const owned = child
      // Keep the last few KB of stderr so a failed boot can report the reason.
      let stderrTail = ''
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on?.('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-2048)
      })
      child.stderr?.on?.('error', () => { /* diagnostics only */ })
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
          // Report the engine's own stderr when it produced any: that is the
          // only reliable cause, whereas "port may be in use" is a guess.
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
      // before probing a fresh port pair. A termination failure here must not
      // escape the loop: it would replace the real startup error with a
      // kill error and skip the retry that could still succeed.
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
        // Reset the published state BEFORE the kill is attempted. Cleanup must
        // never be conditional on the kill succeeding: a termination failure
        // that skipped the resets below would leave `state` at 'ready' with a
        // live gatewayUrl/webKey, so callers would keep treating a dead engine
        // as usable. The kill error is re-thrown afterwards for the caller.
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
    get webUrl() { return webURL },
    /** OpenAI-compatible gateway origin the synced models are called through. */
    get gatewayUrl() { return gatewayURL },
    get binDir() { return binDir },
  }
}


/** Injected into the official page so its relative URLs go through our mount. */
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

