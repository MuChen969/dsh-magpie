<div align="center">

# DSH-Magpie

> 在 DeepSeek Harness 中嵌入官方 Magpie 模型管理工作台。

[![DSH Web Plugin](https://img.shields.io/badge/DSH-Web%20Plugin-2563eb.svg)](https://github.com/MuChen969/dsh-magpie)
[![version](https://img.shields.io/badge/version-v1.0.0-4d93f8.svg)](https://github.com/MuChen969/dsh-magpie)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](#许可)

🌏 [简体中文](../README.zh.md) · [English](../README.en.md)

</div>

> 本插件为社区维护的第三方插件，非 DeepSeek AI 官方产品。Magpie 官方 GUI 归其各自作者所有。

## 功能

在 DSH 侧边栏新增「模型工作台」入口，于主区域以 iframe 承载官方 Magpie Web GUI，功能与官方一致。引擎的安装、启动与配置均在 DSH 内完成。工作台外壳使用 DSH 的 slot、主题 token 与语言服务；Client 订阅宿主的 `theme/change` / `locale/change`，通过 postMessage 把明暗主题与界面语言同步给 iframe 内的官方页面。

| 功能 | 说明 |
|---|---|
| 引擎安装 | 从 Magpie 官方 GitHub 下载对应平台程序，经官方 `SHA256SUMS` 双重校验，校验失败即拒绝使用。 |
| GitHub 镜像 | 可配置镜像前缀加速下载；发布元数据与校验和始终取自官方 GitHub。 |
| 自动启动 | 引擎已安装时随 DSH 启动并自动同步模型；未安装时跳过，不自动下载。 |
| 模型同步 | 每次引擎启动后从内置网关拉取模型列表，合并至 DSH 的 `magpie` provider，并将 `baseURL` 指向当前网关。工作台工具栏提供手动同步入口。 |
| 引擎管理 | 支持手动启动、停止、重置与卸载；卸载引擎保留镜像配置。 |
| 重复检测 | 检测 DSH 内的其他 Magpie 插件并提示。 |

## 安全边界

内嵌 GUI 为从 GitHub 下载的第三方可执行程序。插件采取以下措施：

- 二进制经官方校验和双重校验，失败即拒绝执行。
- 子进程仅继承 15 个平台必需环境变量，不传递 DSH 凭据。
- 下载仅指向公网主机；镜像若解析至回环、私网、链路本地或云元数据地址将被拒绝，重定向仅允许 GitHub 自有域名。
- 插件 HTTP 接口仅接受回环 Host 与同源请求，跨站请求返回 403。

**已知限制**：GUI 页面由 DSH 自身来源提供，因此 iframe 中的第三方页面与 DSH 页面同源，技术上可读取 DSH 浏览器存储并调用其 HTTP 接口。独立回环来源方案因 Electron 窗口内 iframe 白屏已回退。SHA-256 校验仅证明程序与官方发布一致，不证明其无漏洞或恶意行为；如需更强隔离，请停用本插件并单独运行 Magpie。

## 安装

1. 在 DSH 侧边栏打开「插件（Plugins）」页面，点击「添加插件 / Add plugin」。
2. 粘贴 Git 地址：`https://github.com/MuChen969/dsh-magpie.git`。
3. 启用「模型工作台」（包名 `dsh-magpie`）并重启 DSH。
4. 在插件详情页点击「安装引擎」。桌面版 `desktop` profile 由 Electron 独占管理，请使用插件面板安装。

## 使用

- **安装引擎**：插件详情页点击「安装引擎」下载并校验官方二进制（约 100 MB）。已安装时按钮禁用，需先卸载。
- **GitHub 镜像**：下载不畅时配置镜像前缀并保存。官方 GitHub 须可达以获取校验和。
- **启动与同步**：引擎随 DSH 启动自动运行；也可手动启停或从工作台按需启动。每次启动后自动同步模型，端口变化时自动更新 `baseURL`。工作台工具栏「加载模型」可随时手动同步。
- **卸载引擎**：插件详情页点击「卸载引擎」，删除引擎与私有数据，保留镜像配置。
- **卸载插件**：在 DSH 插件面板卸载。真实卸载时清理引擎、数据与镜像配置，并恢复原有 `llm-pi-ai → magpie` 路由；由本插件创建的路由会被移除。更新、禁用与 HMR 重载不删除数据。

## 本地接口

所有接口仅允许本机回环地址（`127.0.0.1` / `localhost`）访问。

| 接口 | 说明 |
|---|---|
| `GET /api/dsh-magpie/install/status` | 安装状态、镜像配置、重复安装检测 |
| `GET` / `POST /api/dsh-magpie/install/config` | 读取 / 保存 GitHub 镜像配置 |
| `POST /api/dsh-magpie/install` | 触发下载安装（异步，轮询 status 查看进度） |
| `POST /api/dsh-magpie/uninstall-engine` | 卸载引擎，保留镜像配置 |
| `GET /api/dsh-magpie/status` | 引擎状态 |
| `GET /api/dsh-magpie/gui` | 获取 GUI 挂载地址（`/api/dsh-magpie/ui/`），必要时按需启动 |
| `GET /api/dsh-magpie/ui/*` | GUI 反向代理（页面、脚本、样式与接口） |
| `POST /api/dsh-magpie/start` / `stop` / `reset` | 启动 / 停止 / 重置引擎 |
| `POST /api/dsh-magpie/load-models` | 手动同步模型 |

## 常见问题

| 现象 | 说明与处理 |
|---|---|
| 下载很慢或失败 | 配置可用镜像前缀；官方 GitHub 仍需可达用于校验和。 |
| 提示引擎未安装 | 在插件详情页点击「安装引擎」。 |
| 卸载后文件残留 | Windows 短暂占用目录时清理会重试；仍残留可手动删除 `~/.dsh/dsh-magpie-engine`、`~/.dsh/dsh-magpie-settings.json` 与迁移标记。 |
| 检测到其他 Magpie 插件 | 本插件使用独立实例，不冲突；请自行评估是否需要两份实例。 |
| 模型无法调用 | 引擎启动后会自动同步并更新 `baseURL`；若仍不可用，检查引擎状态或手动同步。 |
| 报 `No API key` 或 `needs an api` | 仅在 provider 无凭据引用时写入占位值；若已配置 `apiKeyEnv`，请确认该凭据可用。 |
| 界面未更新 | 刷新 DSH 界面或重启以加载最新插件代码。 |

## 目录结构

```
DSH-Magpie/
├── index.js               # Host 端：路由、安装配置、引擎生命周期与模型同步
├── magpie-engine.js       # 引擎：下载校验、进程管理、GUI 反向代理与重复检测
├── client.js              # Client 端：侧边栏入口、工作台面板与安装卡片
├── cordis.patch.yml       # DSH Loader 补丁
├── locale/                # 中英文显示元数据
├── docs/DETAIL.md         # 插件详情页说明
├── icon.svg               # 插件图标
├── README.zh.md           # 中文说明
└── README.en.md           # 英文说明
```

## 许可

`MIT`（见 `package.json` 与 `LICENSE`）。Magpie 官方图形界面与二进制归其各自作者所有，本插件仅做嵌入与集成。
