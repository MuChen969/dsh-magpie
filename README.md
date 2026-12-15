<div align="center">

# DSH-Magpie

> 在 DeepSeek Harness 侧边栏嵌入官方 Magpie 模型管理界面。

[![DSH Web Plugin](https://img.shields.io/badge/DSH-Web%20Plugin-2563eb.svg)](https://github.com/MuChen969/dsh-magpie)
[![version](https://img.shields.io/badge/version-v1.1.0-4d93f8.svg)](https://github.com/MuChen969/dsh-magpie)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](#许可)

🌏 [简体中文](README.md) · [English](README.en.md)

</div>

> 本插件是社区维护的第三方插件，并非 DeepSeek AI 官方产品；Magpie 官方 GUI 归其各自作者所有。

## 功能概览

在 DSH 侧边栏新增一个「模型工作台」入口，点击后在主区域以 iframe 显示官方 Magpie Web GUI —— 供应商、Agent、路由、网关、用量、脱敏、插件等功能与官方一致。引擎的安装、启动与配置完全在 DSH 内完成。工作台外壳使用 DSH 的 slot、主题 token 与语言服务；Client 订阅宿主的 `theme/change` / `locale/change`，通过 postMessage 把明暗主题与界面语言同步给 iframe 内的官方页面。

| | |
|---|---|
| **🖥️ 官方模型工作台** | 侧边栏「模型工作台」入口，主区域 iframe 承载官方 Magpie GUI，功能与官方一致；工作台跟随 DSH 主题与语言。 |
| **📦 手动安装引擎** | 插件激活时**不自动下载**。在插件详情页点击「安装引擎」，从 Magpie 官方 GitHub 下载对应平台程序，并用官方 `SHA256SUMS` 校验，校验失败即拒绝使用。引擎已安装时该按钮禁用（需先卸载引擎才能再次安装）；已校验的本地副本会复用。 |
| **🔁 可配置 GitHub 镜像** | 可填写自定义镜像前缀加速二进制下载，保存后永久生效；出于安全，发布元数据与校验和始终走官方 GitHub。 |
| **🔍 重复安装检测** | 仅检测 DSH 内的其他 Magpie 插件并给出提示，避免重复占用资源。 |
| **🧩 独立内置实例** | 引擎运行在 DSH 管理的私有目录，端口随机分配，不调用、不干扰本机外部安装的 Magpie。 |
| **⚡ 随 DSH 自动启动** | 引擎已安装时，每次 DSH 启动都会自动启动引擎；未安装时跳过（不会自动下载）。也可手动启停，或打开模型工作台时按需启动。 |
| **🔗 模型由 Magpie 官方接入提供** | 插件**不自行同步模型、不写入任何 provider**。模型列表完全由 Magpie 官方的「接入 DeepSeek Harness」功能管理（官方写入 `magpie-ai` provider、默认模型等）。请在嵌入的官方 Magpie GUI 中使用其官方接入功能来配置模型。这样避免与桌面版 Magpie 的模型设置冲突。 |
| **🗑️ 手动卸载引擎** | 插件详情页提供「卸载引擎」按钮：删除引擎二进制与私有数据，**保留** GitHub 镜像配置；卸载后可再次点击「安装引擎」重新安装。 |
| **🧹 卸载遵循 DSH 官方机制** | 从 DSH 插件面板卸载本插件时，插件通过官方 `plugin-manager/operation` 事件识别真实卸载（`settled/remove/applied`），随后停止 Magpie 子进程并清理引擎二进制、私有数据目录与 GitHub 镜像配置。插件不写入任何 provider，卸载无需还原模型配置；更新、禁用、HMR 重载与 DSH 关闭不会触发清理。 |

插件界面沿用 DSH 官方设计语言：控件样式基于宿主 token，侧边栏图标为线性描边风格，与原生入口保持一致；官方引擎 GUI 本身不做任何改动。界面文案通过 DSH 的 Client 语言服务提供，随宿主语言切换。

### 安全边界

内嵌的官方 GUI 是一个**从 GitHub 下载的第三方可执行程序**。本插件对它的处理方式：

- 二进制经官方 `SHA256SUMS` 双重校验（下载后一次、落盘后再一次），校验失败拒绝使用。发布元数据与校验和始终取自官方 GitHub，镜像无法影响校验结果。
- 子进程只继承平台必需环境变量，不把 DSH 的 API 密钥等凭据传给该程序。为了让官方 Magpie GUI 的「接入 DeepSeek Harness」能定位并写入 DSH 配置，会向子进程传入 `DSH_HOME`（指向本机真实 DSH 配置目录）——这意味着该程序能读写 DSH 的 profile 配置（含模型路由），请知悉这一信任边界。其余敏感环境变量仍不传递。
- 下载仅允许指向公网主机：镜像域名会先解析，若指向回环、私网、链路本地或云元数据地址则拒绝；重定向只允许跳转到 GitHub 自有域名。
- 所有插件 HTTP 接口仅接受回环 Host、同源 `Sec-Fetch-Site`/`Origin` 请求，跨站请求一律 403。

**已知限制（请务必了解）**：官方 GUI 页面由 DSH 自身的来源提供（挂载在 `/api/dsh-magpie/ui`），因此 iframe 中的第三方页面与 DSH 页面**同源**，技术上可以读取 DSH 的浏览器存储并调用 DSH 的 HTTP 接口。

这不是疏忽：曾尝试让 GUI 使用独立的回环来源（`127.0.0.1:<随机端口>`）以实现真正的来源隔离，但该方案在 DSH 的 Electron 窗口内会导致 iframe 白屏（真实界面中三次重启均可复现），只能回退。为降低风险，插件已移除该方案遗留的独立代理，接口层保持回环 + 同源校验，且从不把 GUI 视为可信组件。

需要说明的是：SHA-256 校验证明「这个程序与官方发布的一致」，**不证明它没有漏洞或恶意行为**。请把它当作任何第三方软件一样评估。若需要更强隔离，建议停用本插件并单独运行 Magpie。

## 界面预览

插件详情页的安装与配置卡片：

- 已安装时显示状态卡片（文件名、版本、运行中/已就绪）
- 提供「安装引擎」入口（引擎已安装时该按钮禁用，需先卸载引擎才能再次安装）
- GitHub 镜像配置、启动/停止、卸载引擎等操作一应俱全

模型工作台：侧边栏入口 → 主区域 iframe 显示官方 Magpie GUI；工具栏为「插件详情」。引擎未安装时可直接跳转回本插件详情页。模型配置请在官方 Magpie GUI 中用其官方「接入」功能完成。

## 安装

需要已安装并能正常运行的 DeepSeek Harness（DSH）。仅支持通过 DSH 官方插件安装器安装：

1. 在 DSH 侧边栏打开 **插件（Plugins）** 页面，点击 **添加插件 / Add plugin**。
2. 粘贴 Git 地址：`https://github.com/MuChen969/dsh-magpie.git`
3. 安装完成后，在插件列表中启用 **模型工作台**（包名 `dsh-magpie`），重启 DSH。
4. 打开 **插件（Plugins）** 页面中的 **模型工作台** 详情页，在安装区域点击「安装引擎」。

> 桌面版 `desktop` profile 由 Electron 独占管理，无法通过命令行安装，请使用插件面板。

## 使用

1. 引擎未安装时，在插件详情页点击「安装引擎」，会从 GitHub 下载官方 Magpie 二进制（约 100 MB）并校验。已安装时该按钮禁用，需先卸载引擎才能再次安装。
2. 如官方二进制下载不畅，可在「GitHub 镜像」中填入镜像地址并保存，再下载。
   > **注意**：出于安全，发布元数据与 `SHA256SUMS` 始终从官方 GitHub 获取，因此官方 GitHub 必须可达；镜像仅加速二进制文件下载，不能替代官方地址。
3. 下载完成后点击「启动引擎」，或直接从侧边栏打开「模型工作台」按需启动。
4. **模型由 Magpie 官方接入管理**：插件不自行同步模型。请在嵌入的官方 Magpie GUI 中使用其「接入 DeepSeek Harness」功能——官方会把配置的模型写入 `magpie-ai` provider 并设置默认模型。这样模型由官方维护，不会与桌面版 Magpie 冲突。
5. 仅移除引擎而保留插件时，在插件详情页点击「卸载引擎」并确认：会删除引擎二进制与私有数据，但**保留 GitHub 镜像配置**，之后点击「安装引擎」即可重新获取引擎。
6. 需要移除本插件时，在 DSH 的插件面板中卸载即可。卸载遵循 DSH 官方插件生命周期：插件监听官方卸载事件，在真实卸载完成后自动停止 Magpie 子进程，并清理 `~/.dsh/dsh-magpie-engine`、`~/.dsh/magpie-shell-engine`（旧版数据目录）、`~/.dsh/dsh-magpie-settings.json` 与迁移标记。插件不写入任何 provider，卸载无需还原模型配置。更新、禁用、HMR 重载与 DSH 关闭不会删除数据。

## 本地接口

所有接口仅允许本机回环地址（`127.0.0.1` / `localhost`）访问：

| 接口 | 说明 |
|---|---|
| `GET /api/dsh-magpie/install/status` | 安装状态、镜像配置、重复安装检测 |
| `GET` / `POST /api/dsh-magpie/install/config` | 读取 / 保存 GitHub 镜像配置 |
| `POST /api/dsh-magpie/install` | 手动触发下载安装（异步，轮询 status 查看进度） |
| `POST /api/dsh-magpie/uninstall-engine` | 手动卸载引擎：删除引擎二进制与私有数据，**保留** GitHub 镜像配置 |
| `GET /api/dsh-magpie/status` | 引擎状态 |
| `GET /api/dsh-magpie/gui` | 获取 DSH 来源下的 GUI 挂载地址（`/api/dsh-magpie/ui/`），必要时按需启动 |
| `GET /api/dsh-magpie/ui/*` | 官方 Magpie GUI 的反向代理（页面、脚本、样式与接口） |
| `POST /api/dsh-magpie/start` / `stop` / `reset` | 启动 / 停止 / 重置引擎 |

## 常见问题

| 现象 | 说明与处理 |
|---|---|
| 下载引擎很慢或失败 | 配置可用的 GitHub 镜像前缀再下载；官方 GitHub 仍需可达（用于校验和）。 |
| 模型工作台提示引擎未安装 | 点击面板中的「安装引擎」，会直接打开本插件详情页。 |
| 卸载后仍有文件残留 | 卸载会清理引擎、数据与镜像配置；Windows 上若进程短暂占用目录，清理会重试。稍等片刻后若仍有残留，可手动删除：`~/.dsh/dsh-magpie-engine`、`~/.dsh/magpie-shell-engine`、`~/.dsh/dsh-magpie-settings.json`、`~/.dsh/.dsh-magpie-legacy-migrated`。 |
| 检测到其他 Magpie 插件 | 本插件使用完全独立的内置实例（独立目录与随机端口），不会冲突；请自行评估是否需要两份实例。 |
| 模型工作台里没有模型 | 插件不自行同步模型。请在嵌入的官方 Magpie GUI 中使用其「接入 DeepSeek Harness」功能，由官方写入 `magpie-ai` provider。 |
| 重启 DSH 后模型无法调用 | 模型由 Magpie 官方接入管理，请在 Magpie GUI 中检查其接入状态；插件不修改任何模型路由。 |
| 修改代码后界面未更新 | 按一次 DSH 界面的刷新（或重启 DSH）以加载最新插件代码。 |

## 目录结构

```
DSH-Magpie/
├── index.js               # Host 端：路由、安装配置、引擎生命周期
├── magpie-engine.js       # 引擎：二进制下载校验、进程管理、DSH 来源下的 GUI 反向代理、重复检测
├── client.js              # Client 端：侧边栏入口、iframe 面板、插件页安装/配置卡片
├── cordis.patch.yml       # DSH Loader 补丁
├── locale/                # 中英文显示元数据
├── icon.svg               # 插件图标
├── README.md              # 默认说明（中文，本文件）
└── README.en.md           # 英文说明
```

## 许可

`MIT`（见 `package.json` 与 `LICENSE`）。Magpie 官方图形界面与二进制归其各自作者所有，本插件仅做嵌入与集成。
