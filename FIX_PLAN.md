# DSH-Magpie 审查问题修复计划

基于 2026-11-29 代码审查报告，按严重程度与依赖关系排期。

## 修复项总览

| ID | 问题 | 严重度 | 涉及文件 | 策略 |
|---|---|---|---|---|
| F1 | 更新时误删用户数据（`update-state` 的 `requestId` 可选） | 高 | `index.js` | 不依赖单一事件：settled 后延迟复核 bundle 是否仍在安装列表，再决定是否 purge |
| F2 | GET 路由带副作用但无 CSRF 校验 | 中 | `index.js` | 对所有方法统一做 Origin/Sec-Fetch-Site 校验；副作用路径额外要求可信来源 |
| F3 | 模型同步占用共享 provider 并覆写凭据 | 中 | `index.js` | 保留 `magpie` provider 名（兼容已有用户），但先读取凭据、仅在缺失时写占位符；`toDshModel.name` 归一化 |
| F4 | 子进程继承宿主完整环境变量 | 中 | `magpie-engine.js` | 改白名单最小环境 |
| F5 | 反向代理剥离 CSP / 同源 XSS 放大 | 中 | `magpie-engine.js`, `client.js` | 注入严格 CSP（nonce），iframe 加 sandbox |
| F6 | macOS 无法安装（资产名不匹配） | 中 | `magpie-engine.js` | 视调研结果：CLI 裸二进制或 zip 解压定位 |
| F7 | 下载校验 TOCTOU + 启动不复核哈希 | 低 | `magpie-engine.js` | 随机临时名 + rename 后复核 + boot 前复核 `.version.json` |
| F8 | Windows taskkill PID 复用误杀 | 低 | `magpie-engine.js` | 杀前检查子进程是否已退出 |
| F9 | 镜像前缀可指向内网（盲 SSRF） | 低 | `magpie-engine.js` | 限制 https + 拒绝 IP/内网地址 |
| F10 | 代理非 GET body 无大小上限 | 低 | `magpie-engine.js` | 增加上限，超出即 413 |
| F11 | 文档不一致（locale / README.en 仍称"仅点击时同步"） | 低 | `locale/*.json`, `README.en.md` | 同步为"启动后自动同步 + 手动重载" |

## 实施顺序

1. **准备**：核实 DSH 事件契约、Magpie 真实 assets（已完成）
2. **magpie-engine.js**：F4、F7、F8、F9、F10、F5（代理部分）、F6
3. **index.js**：F1、F2、F3、F5（iframe 对应的 host 侧无改动）
4. **文档**：F11
5. **验证**：语法检查、行为回归检查

## 兼容性约束

- 不破坏现有已安装用户：保留 `magpie` provider 名与 `MAGPIE_GATEWAY_KEY` 常量；仅改写入策略。
- 不破坏 DSH 官方契约：所有 Service / Event / Slot 用法维持已被 cordis inspect 核实的签名。
- 不引入新依赖：用 Node 内置模块实现。

## 验证方式

- `node --check` 三个 JS 文件。
- 逐项对照修复后代码与审查问题，确认功能路径（安装/校验/启动/代理/同步/卸载）仍完整。

## 实施结果（2026-11-29）

全部 11 项已完成：

- F1：`index.js` 卸载判定改为 operation 事件配对 + 延迟 + `pluginManager.listBundles()` 二次确认，彻底移除对可选 `requestId` 事件的依赖。
- F2：`admit()` 的 Origin/Sec-Fetch-Site 校验扩展到所有 HTTP 方法，堵住 GET 副作用跨站触发。
- F3：`toDshModel()` 的 name 归一化为字符串；`MAGPIE_GATEWAY_KEY` 仅在不存在时写入占位符，不再覆盖用户真实密钥。
- F4：子进程环境改为白名单最小集，不再继承宿主的 API key/token。
- F5：代理 HTML 设置替代 CSP（object-src/base-uri/frame-ancestors/form-action 收紧），iframe 增加 sandbox 限制顶部导航与弹窗。
- F6：macOS 资产改为 `magpie-cli-darwin-${arch}` 裸文件（官方确认支持 `web` 子命令与 Web GUI）。
- F7：下载临时文件改随机名 + `wx` 独占创建，rename 后与目标处各复核一次 SHA-256；`boot()` 启动前对照 `.version.json` 复核摘要（向后兼容旧版 sidecar）。
- F8：Windows `taskkill` 前检查子进程是否已退出/PID 是否存活，避免误杀被回收的 PID。
- F9：`normalizeMirror` 仅接受 https + DNS 主机名，拒绝 http、IP 字面量与 localhost/.local/.internal。
- F10：代理非 GET 请求体增加 1 MB 上限。
- F11：`locale/zh.json`、`locale/en.json`、`README.en.md` 全部同步为「启动后自动同步 + 手动重载」。

验证：
- `node --check`：index.js / magpie-engine.js / client.js 全部通过。
- 纯函数回归：normalizeMirror 全分支、常量、managedBinaryInfo、detectExistingMagpie 全部通过。
- Host 回归：13 条路由全部注册、仅 1 个 operation 监听（update-state 已移除）、跨站 GET 被 403、同源放行、更新场景不触发数据清理、disposer 正常。
