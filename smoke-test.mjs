/**
 * 端到端冒烟测试：用模拟 ctx 加载 index.js 的 apply()，
 * 验证路由注册、disposer 行为、设置持久化、admit 鉴权。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'magpie-smoke-'))
process.env.DSH_HOME = home

let pass = 0
let fail = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`  PASS  ${name}`)
    pass++
  } catch (error) {
    console.log(`  FAIL  ${name}\n        ${error?.message ?? error}`)
    fail++
  }
}

const routes = []
const upgrades = []
const events = new Map()
const logs = []
const settingsUpdates = []

const ctx = {
  logger: {
    info: (m) => logs.push(['info', String(m)]),
    warn: (m) => logs.push(['warn', String(m)]),
    error: (m) => logs.push(['error', String(m)]),
  },
  webServer: {
    register(route) {
      routes.push(route)
      return () => {
        const i = routes.indexOf(route)
        if (i >= 0) routes.splice(i, 1)
      }
    },
    registerUpgrade(route) {
      upgrades.push(route)
      return () => {
        const i = upgrades.indexOf(route)
        if (i >= 0) upgrades.splice(i, 1)
      }
    },
    getOrigin: () => 'http://127.0.0.1:52903',
  },
  settings: {
    describe: () => [],
    update: async (ns, patch) => { settingsUpdates.push([ns, patch]) },
    mutate: async () => {},
  },
  credentials: { resolve: async () => null, set: async () => {} },
  pluginManager: { listBundles: async () => [{ name: 'dsh-magpie', installed: true }] },
  on(name, handler) {
    events.set(name, handler)
    return () => events.delete(name)
  },
  root: null,
}
ctx.root = ctx

const { apply } = await import('./index.js')

console.log('\n== 加载与注册 ==')
const disposer = apply(ctx)

await check('apply() 返回函数', () => assert.equal(typeof disposer, 'function'))
await check('返回的是 async disposer', () => {
  assert.equal(disposer.constructor.name, 'AsyncFunction')
})
await check('注册了路由', () => assert.ok(routes.length >= 8, `只注册了 ${routes.length} 条`))

const paths = routes.map((r) => `${r.kind}:${r.path}`).sort()
console.log('  路由:', paths.join('\n         '))

await check('包含 status 路由', () => assert.ok(paths.includes('exact:/api/dsh-magpie/status')))
await check('包含 gui 路由', () => assert.ok(paths.includes('exact:/api/dsh-magpie/gui')))
await check('包含 ui 挂载', () => assert.ok(paths.includes('prefix:/api/dsh-magpie/ui')))
await check('包含 load-models', () => assert.ok(paths.includes('exact:/api/dsh-magpie/load-models')))
await check('包含 install', () => assert.ok(paths.includes('exact:/api/dsh-magpie/install')))
await check('包含 uninstall-engine', () => assert.ok(paths.includes('exact:/api/dsh-magpie/uninstall-engine')))
for (const a of ['start', 'stop', 'reset']) {
  await check(`包含 ${a}`, () => assert.ok(paths.includes(`exact:/api/dsh-magpie/${a}`)))
}
await check('不再注册独立 GUI 升级路由', () => assert.equal(upgrades.length, 0))

console.log('\n== 设置持久化 ==')
await new Promise((r) => setTimeout(r, 300))
const settingsFile = join(home, 'dsh-magpie-settings.json')

const configRoute = routes.find((r) => r.path === '/api/dsh-magpie/install/config')
await check('保存镜像写入设置文件', async () => {
  const res = makeRes()
  await configRoute.handler(
    makeReq({ method: 'POST', body: JSON.stringify({ mirror: 'https://ghfast.top/' }) }),
    res,
  )
  assert.equal(res.statusCode, 200)
  assert.ok(existsSync(settingsFile), '设置文件未创建')
  const saved = JSON.parse(readFileSync(settingsFile, 'utf8'))
  assert.equal(saved.mirror, 'https://ghfast.top/')
})
await check('GET 只返回 mirror，不泄露快照', async () => {
  const res = makeRes()
  await configRoute.handler(makeReq({ method: 'GET' }), res)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(Object.keys(res.body.settings), ['mirror'])
})
await check('非法镜像被规范化拒绝', async () => {
  const res = makeRes()
  await configRoute.handler(makeReq({ method: 'POST', body: JSON.stringify({ mirror: 'http://localhost/' }) }), res)
  assert.equal(res.body.settings.mirror, '')
})

console.log('\n== 鉴权（admit）==')
const statusRoute = routes.find((r) => r.path === '/api/dsh-magpie/status')
await check('跨站请求被 403', async () => {
  const res = makeRes()
  await statusRoute.handler(makeReq({ method: 'GET', headers: { host: '127.0.0.1:52903', 'sec-fetch-site': 'cross-site' } }), res)
  assert.equal(res.statusCode, 403)
})
await check('非回环 Host 被 403', async () => {
  const res = makeRes()
  await statusRoute.handler(makeReq({ method: 'GET', headers: { host: 'evil.example' } }), res)
  assert.equal(res.statusCode, 403)
})
await check('跨站 Origin 被 403', async () => {
  const res = makeRes()
  await statusRoute.handler(makeReq({ method: 'GET', headers: { host: '127.0.0.1:52903', origin: 'https://evil.example' } }), res)
  assert.equal(res.statusCode, 403)
})
await check('同源 GET 返回 200', async () => {
  const res = makeRes()
  await statusRoute.handler(makeReq({ method: 'GET', headers: { host: '127.0.0.1:52903', origin: 'http://127.0.0.1:52903', 'sec-fetch-site': 'same-origin' } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.ok, true)
  assert.equal(typeof res.body.state, 'string')
})
await check('方法不允许返回 405', async () => {
  const res = makeRes()
  await statusRoute.handler(makeReq({ method: 'POST' }), res)
  assert.equal(res.statusCode, 405)
})

console.log('\n== install/status 不泄露绝对路径 ==')
const installStatus = routes.find((r) => r.path === '/api/dsh-magpie/install/status')
await check('响应不含 binaryPath 与内部快照', async () => {
  const res = makeRes()
  await installStatus.handler(makeReq({ method: 'GET' }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.binaryPath, undefined, 'binaryPath 仍被暴露')
  assert.deepEqual(Object.keys(res.body.settings), ['mirror'])
  assert.equal(res.body.settings.previousMagpieProvider, undefined)
})

console.log('\n== load-models 错误路径 ==')
const loadRoute = routes.find((r) => r.path === '/api/dsh-magpie/load-models')
await check('引擎未运行时返回明确错误', async () => {
  const res = makeRes()
  await loadRoute.handler(makeReq({ method: 'POST' }), res)
  assert.equal(res.statusCode, 500)
  assert.match(String(res.body.error), /未运行|未启动/)
})

console.log('\n== disposer 清理 ==')
await check('disposer 移除全部路由', async () => {
  await disposer()
  assert.equal(routes.length, 0, `仍剩 ${routes.length} 条路由`)
})
await check('disposer 是 awaitable', async () => {
  await assert.doesNotReject(disposer())
})

rmSync(home, { recursive: true, force: true })
console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)

// ---- helpers ----
function makeReq({ method = 'GET', headers = {}, body } = {}) {
  const h = { host: '127.0.0.1:52903', ...headers }
  return {
    method,
    headers: h,
    url: '/api/dsh-magpie/test',
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(body)
    },
  }
}
function makeRes() {
  const res = {
    statusCode: 200,
    headersSent: false,
    body: null,
    writeHead(code, headers) {
      this.statusCode = code
      this.headersSent = true
      this.headers = headers
    },
    setHeader() {},
    end(payload) {
      if (payload) {
        try { this.body = JSON.parse(String(payload)) } catch { this.body = String(payload) }
      }
    },
  }
  return res
}
