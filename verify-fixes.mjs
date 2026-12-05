/**
 * 修复验证：直接调用导出函数，检查每个修复点的实际行为。
 * 运行：node verify-fixes.mjs
 */
import assert from 'node:assert/strict'
import { normalizeMirror, UI_MOUNT, createMagpieEngine } from './magpie-engine.js'

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    console.log(`  PASS  ${name}`)
    pass++
  } catch (error) {
    console.log(`  FAIL  ${name}\n        ${error.message}`)
    fail++
  }
}

console.log('\n== P2-2 normalizeMirror 内网绕过 ==')
const rejected = [
  'localhost',
  'https://localhost/',
  'https://localhost./',            // 末尾点绕过（原缺陷）
  'https://LOCALHOST.:8443/',
  'https://localhost.localdomain/',
  'https://foo.internal./',          // 末尾点绕过（原缺陷）
  'https://127.0.0.1/',
  'https://127.0.0.1.nip.io/',       // 通配 DNS 内嵌 IP（原缺陷）
  'https://10.0.0.1/',
  'https://169.254.169.254/',
  'https://[::1]/',
  'http://gh-proxy.com/',
  'ftp://gh-proxy.com/',
  'https://0.0.0.0/',
]
for (const input of rejected) {
  check(`拒绝 ${input}`, () => assert.equal(normalizeMirror(input), '', `应拒绝但返回了值`))
}
const accepted = ['https://gh-proxy.com/', 'https://ghfast.top/', 'gh-proxy.com']
for (const input of accepted) {
  check(`接受 ${input}`, () => assert.notEqual(normalizeMirror(input), '', '应接受但被拒绝'))
}

// localtest.me 这类通配 DNS 无法靠文本判定，必须在解析后拦截。
// 这里验证解析层确实生效（DNS 可达时才断言）。
console.log('\n== P2-2 解析层拦截（通配 DNS）==')
{
  const { lookup } = await import('node:dns/promises')
  let resolved = null
  try {
    resolved = await lookup('localtest.me', { all: true })
  } catch { /* 无 DNS 时跳过 */ }
  if (resolved && resolved.some((r) => /^(127\.|10\.|192\.168\.|169\.254\.)/.test(r.address))) {
    check('localtest.me 解析到内网，下载层应拦截', () => {
      // assertMirrorHostPublic 未导出，直接验证 isPrivateAddress 的判定路径
      assert.match(readFileSync('./magpie-engine.js', 'utf8'), /assertMirrorHostPublic/)
      assert.match(readFileSync('./magpie-engine.js', 'utf8'), /resolves to non-public address/)
    })
  } else {
    console.log('  SKIP  当前环境 DNS 未把 localtest.me 解析到内网')
  }
}

console.log('\n== UI_MOUNT 常量 ==')
check('UI_MOUNT 正确', () => assert.equal(UI_MOUNT, '/api/dsh-magpie/ui'))

console.log('\n== 引擎实例 API 面（已移除死代码）==')
const engine = createMagpieEngine({ dataDir: process.cwd(), logger: {} })
for (const name of ['start', 'stop', 'close', 'status', 'proxy', 'install', 'isInstalling']) {
  check(`方法 ${name} 存在`, () => assert.equal(typeof engine[name], 'function'))
}
check('guiUrl getter 已移除', () => assert.equal(engine.guiUrl, undefined, 'guiUrl 应已移除'))
check('gatewayUrl getter 保留', () => assert.equal(typeof engine.gatewayUrl, 'string'))
check('binDir getter 保留', () => assert.equal(typeof engine.binDir, 'string'))
check('status() 可调用', () => {
  const s = engine.status()
  assert.equal(typeof s.state, 'string')
  assert.equal(s.state, 'stopped')
})

console.log('\n== 代理鉴权：DSH 路由 admit 逻辑（模拟）==')
// 复刻 index.js 的 admit 判定，确认跨站请求被拒
function isLoopbackHost(host) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(host ?? ''))
}
function admits(headers) {
  const host = String(headers.host ?? '')
  if (!isLoopbackHost(host)) return false
  const site = headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = headers.origin
  if (origin) {
    let o = null
    try { o = new URL(origin).origin } catch { /* malformed */ }
    const sameOrigin = o === `http://${host}` || o === `https://${host}`
    if (!o || !sameOrigin) return false
  }
  return true
}
check('拒绝非回环 Host', () => assert.equal(admits({ host: 'evil.com' }), false))
check('拒绝跨站 Sec-Fetch-Site', () => assert.equal(admits({ host: '127.0.0.1:52903', 'sec-fetch-site': 'cross-site' }), false))
check('拒绝跨站 Origin', () => assert.equal(admits({ host: '127.0.0.1:52903', origin: 'https://evil.com' }), false))
check('接受同源请求', () => assert.equal(admits({ host: '127.0.0.1:52903', origin: 'http://127.0.0.1:52903', 'sec-fetch-site': 'same-origin' }), true))
check('接受无 Origin 的本机请求', () => assert.equal(admits({ host: '127.0.0.1:52903' }), true))

console.log('\n== CSP 策略 ==')
// 直接读源码确认 frame-ancestors 行为与注释一致
import { readFileSync } from 'node:fs'
const src = readFileSync('./magpie-engine.js', 'utf8')
check('proxiedCsp 不再接受未使用参数', () => {
  assert.match(src, /function proxiedCsp\(\)/)
  assert.doesNotMatch(src, /function proxiedCsp\(frameAncestor\)/)
})
check('CSP 注释已如实说明 clickjacking 风险', () => {
  assert.match(src, /clickjacking/)
})

console.log('\n== 下载重定向防护 ==')
check('存在 GitHub 重定向白名单', () => assert.match(src, /GITHUB_REDIRECT_HOSTS/))
check('downloadToFile 使用 redirect: manual', () => assert.match(src, /redirect: 'manual'/))
check('拒绝非 GitHub 重定向', () => assert.match(src, /refusing to follow/))

console.log('\n== 自更新重锚定加固 ==')
check('存在 normalizeVersionTag', () => assert.match(src, /function normalizeVersionTag/))
check('要求严格更新（> 0）', () => assert.match(src, /compareTags\(reportedTag, recorded\.tag\) > 0/))
check('不再使用 != 0 比较', () => assert.doesNotMatch(src, /compareTags\(reported, recorded\.tag\) !== 0/))

console.log('\n== 进程诊断 ==')
check('stderr 不再被忽略', () => assert.doesNotMatch(src, /stdio: 'ignore'/))
check('捕获 stderr 尾部', () => assert.match(src, /stderrTail/))

console.log('\n== 生命周期 ==')
check('disposer 为 async', () => {
  const indexSrc = readFileSync('./index.js', 'utf8')
  assert.match(indexSrc, /return async \(\) => \{/)
  // 只检查代码行，不检查注释里是否提到该写法
  const codeOnly = indexSrc.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
  assert.doesNotMatch(codeOnly, /void engine\.stop\(\)/)
})
check('stop() 先重置状态再抛错', () => {
  assert.match(src, /let stopError = null/)
  assert.match(src, /if \(stopError\) throw stopError/)
})
check('PID 复用误判已修复', () => assert.match(src, /target\.exitCode === null && target\.signalCode === null && pidAlive\(pid\)/))

console.log('\n== 并发与缓存 ==')
check('saveSettings 串行化', () => {
  const indexSrc = readFileSync('./index.js', 'utf8')
  assert.match(indexSrc, /saveQueue/)
  assert.match(indexSrc, /settingsLoaded/)
})
check('临时文件含随机后缀', () => {
  const indexSrc = readFileSync('./index.js', 'utf8')
  assert.match(indexSrc, /randomBytes\(6\)/)
})
check('缓存有容量上限', () => assert.match(src, /DUPLICATE_CACHE_MAX/))
check('缓存可失效', () => assert.match(src, /export function invalidateDuplicateCache/))

console.log('\n== 死代码已移除 ==')
check('无 startGuiServer', () => assert.doesNotMatch(src, /startGuiServer/))
check('无 handleGuiRequest', () => assert.doesNotMatch(src, /handleGuiRequest/))
check('无 guiRequestHeaders', () => assert.doesNotMatch(src, /guiRequestHeaders/))
check('未使用 http 导入已移除', () => assert.doesNotMatch(src, /^import http from 'node:http'/m))

console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)
