<div align="center">

# DSH-Magpie

> Embed the official Magpie model management GUI in the DeepSeek Harness sidebar.

[![DSH Web Plugin](https://img.shields.io/badge/DSH-Web%20Plugin-2563eb.svg)](https://github.com/MuChen969/dsh-magpie)
[![version](https://img.shields.io/badge/version-v1.0.0-4d93f8.svg)](https://github.com/MuChen969/dsh-magpie)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](#license)

🌏 [简体中文](README.md) · [English](README.en.md)

</div>

> This is a community-maintained third-party plugin, not an official DeepSeek AI product. The official Magpie GUI belongs to its respective authors.

## Features

Add a **Model workbench** entry to the DSH sidebar. Clicking it shows the official Magpie Web GUI in an iframe in the main area — providers, agents, routes, gateway, usage, desensitization, plugins and more, identical to upstream. Engine installation, startup and configuration are handled entirely inside DSH. The workbench shell uses DSH's slots, theme tokens and locale service; the Client subscribes to the host's `theme/change` / `locale/change` events and forwards the light/dark theme and interface language into the iframe with postMessage.

| | |
|---|---|
| **🖥️ Official model workbench** | A "Model workbench" sidebar entry whose iframe hosts the official Magpie GUI, with full upstream functionality; the workbench follows DSH's theme and language. |
| **📦 Manual engine install** | The plugin does **not** download anything on activation. In the plugin detail page click **Install engine** to fetch the matching binary from Magpie's official GitHub, verified against the official `SHA256SUMS`; a failed check is rejected. The button is disabled while the engine is installed (uninstall it first to install again). |
| **🔁 Configurable GitHub mirror** | Set a custom mirror prefix to speed up binary downloads; saved permanently. For security, release metadata and checksums always come from official GitHub. |
| **🔍 Duplicate detection** | Detects only other Magpie plugins inside DSH and warns you, avoiding duplicated resources. |
| **🧩 Self-contained instance** | The engine runs in a DSH-managed private directory with random ports; it never calls or interferes with an external Magpie installation. |
| **⚡ Starts with DSH** | When the engine is installed it starts automatically on every DSH launch and re-syncs models, so the route always points at the current gateway; when it is not installed the start is skipped (never auto-downloaded). Manual start/stop and on-demand start from the workbench remain available. |
| **🔄 Auto sync + manual model loading** | The engine **automatically syncs once after every start**: it pulls the model list from the built-in gateway, merges it into the bundle's own `llm-pi-ai-magpie` provider row and points `baseURL` at the current gateway (the random port changes on each restart). A **Load models** button on the left of the workbench toolbar re-syncs at any time. The model list mirrors the gateway: missing ids are added, existing ones get refreshed, and ids no longer served by the gateway are removed so no dead routes remain. If the gateway temporarily returns an empty list, the existing models are kept (DSH rejects an empty model route at startup; clearing it would prevent DSH from starting). They are restored automatically once the gateway recovers. The provider row is supplied by the bundle's `cordis.patch.yml` (llm-pi-ai must be enabled); the plugin updates only `baseURL` and the model list, preserving your `apiKeyEnv` and other fields. |
| **🗑️ Manual engine uninstall** | An "Uninstall engine" button on the plugin detail page removes the engine binary and private data, while **keeping** the GitHub mirror config; click **Install engine** again to reinstall. |
| **🧹 Uninstall follows DSH's official mechanism** | When you remove the bundle from the DSH plugin panel, the plugin detects the genuine uninstall through the official `plugin-manager/operation` event (`settled/remove/applied`) and then stops the Magpie child process, removes the engine binary, private data directory and GitHub mirror config. The `llm-pi-ai-magpie` provider row is part of the bundle and disappears with it automatically. Updates, disabling, HMR reloads and DSH shutdown do not trigger cleanup. |

The plugin UI follows DSH's official design language: controls use host theme tokens and the sidebar glyph is an outlined icon matching native entries. The official engine GUI itself is left untouched. UI text goes through DSH's Client locale service and follows the host language.

### Security boundary

The embedded official GUI is a **third-party executable downloaded from GitHub**. This plugin:

- verifies the binary against the official `SHA256SUMS` twice (after download and again after it lands on disk) and refuses it on mismatch; release metadata and checksums always come from official GitHub, so a mirror cannot influence the result;
- passes the child process only 15 platform-essential environment variables, never DSH credentials;
- only downloads from public hosts: a mirror hostname is resolved first and refused when it points at a loopback, private, link-local or cloud-metadata address, and redirects may only go to GitHub-owned hosts;
- accepts only loopback Host and same-origin `Sec-Fetch-Site`/`Origin` on every plugin HTTP route; cross-site requests get 403.

**Known limitation**: the official GUI is served from the DSH origin itself (mounted at `/api/dsh-magpie/ui`), so the embedded third-party page shares DSH's origin and can technically read DSH browser storage and call DSH HTTP routes. This is not an oversight: serving the GUI from its own loopback origin gave real origin isolation, but it rendered the iframe blank inside DSH's Electron window (reproducible across three restarts), so it had to be reverted. To reduce the risk, the leftover proxy from that design has been removed, the routes keep loopback and same-origin checks, and the plugin never treats the GUI as trusted.

Note that a SHA-256 check proves the binary matches the official release; it does **not** prove the program is free of bugs or malicious behavior. Treat it like any third-party software. For stronger isolation, disable this plugin and run Magpie on its own.

## Preview

Install & configuration card on the plugin detail page:

- When installed: a status card with binary name, version and running/ready badge
- An **Install engine** entry (disabled while the engine is installed; uninstall the engine first to install again)
- GitHub mirror config, start/stop and uninstall engine in one place

Model workbench: sidebar entry → main-area iframe with the official Magpie GUI; **Load models** sits on the left of the toolbar, **Plugin details** on the right. If the engine is missing, the panel offers a direct jump back to this plugin's detail page.

## Installation

Requires a working DeepSeek Harness (DSH) installation. Install only through the official DSH plugin installer:

1. Open **Plugins** in the DSH sidebar and click **Add plugin**.
2. Paste the Git URL: `https://github.com/MuChen969/dsh-magpie.git`
3. Enable **Model workbench** (package name `dsh-magpie`) in the plugin list, then restart DSH.
4. Open the **Model workbench** detail page under **Plugins** and click **Install engine** in the install area.

> The desktop `desktop` profile is managed exclusively by Electron and cannot be installed from the command line — use the plugin panel.

## Usage

1. When the engine is not installed, click **Install engine** in the plugin detail page. It downloads the official Magpie binary (~100 MB) from GitHub and verifies it. While installed, the button is disabled; uninstall the engine first to install again.
2. If the official download is slow, set a GitHub mirror prefix under **GitHub mirror** and save, then download again.
   > **Note**: for security, release metadata and `SHA256SUMS` are always fetched from official GitHub, so official GitHub must be reachable; the mirror only accelerates the binary download and cannot replace it.
3. After download, click **Start engine**, or open **Model workbench** from the sidebar to start on demand.
4. **Models sync automatically once after the engine starts**: the plugin reads the model list from the **built-in engine's** current gateway, merges it into the bundle's `llm-pi-ai-magpie` provider row (adds missing ids, refreshes metadata of existing ones, removes ids no longer served by the gateway to avoid dead routes), and points that provider's `baseURL` at the built-in engine gateway so DSH calls these models through the built-in instance too. Once synced, the models appear in DSH's model picker. To re-sync at any time, click **Load models** on the left of the workbench toolbar.
   > The built-in engine uses a random port that changes on restart; each automatic sync after start updates `baseURL` to the new port, so no manual action is needed.
5. To remove only the engine but keep the plugin, click **Uninstall engine** on the detail page and confirm: this removes the engine binary and private data, but **keeps** the GitHub mirror config; click **Install engine** again to reinstall the engine.
6. To remove this plugin, uninstall it from DSH's plugin panel. Removal follows DSH's official plugin lifecycle: the plugin watches the official uninstall event and, once the removal settles, stops the Magpie child process and removes `~/.dsh/dsh-magpie-engine`, `~/.dsh/magpie-shell-engine`, `~/.dsh/dsh-magpie-settings.json` and the migration marker — leaving no residue. Updates, disabling, HMR reloads and DSH shutdown keep all data.

## Local API

All endpoints only accept loopback addresses (`127.0.0.1` / `localhost`):

| Endpoint | Description |
|---|---|
| `GET /api/dsh-magpie/install/status` | Install status, mirror config, duplicate detection |
| `GET` / `POST /api/dsh-magpie/install/config` | Read / save GitHub mirror config |
| `POST /api/dsh-magpie/install` | Trigger manual download (async; poll status for progress) |
| `POST /api/dsh-magpie/uninstall-engine` | Manually uninstall the engine: removes the binary and private data, **keeps** the GitHub mirror config |
| `GET /api/dsh-magpie/status` | Engine state |
| `GET /api/dsh-magpie/gui` | Get the GUI URL, starting the engine on demand |
| `GET /api/dsh-magpie/ui/*` | Reverse proxy for the official Magpie GUI (pages, scripts, styles and APIs) |
| `POST /api/dsh-magpie/start` / `stop` / `reset` | Start / stop / reset the engine |
| `POST /api/dsh-magpie/load-models` | Manually pull models from the built-in engine and merge into the `llm-pi-ai-magpie` provider row (runs only when called) |

## FAQ

| Symptom | Explanation & fix |
|---|---|
| Engine download is slow or fails | Set a working GitHub mirror prefix and retry; official GitHub must still be reachable for checksums. |
| Workbench says the engine is not installed | Click **Go to install** in the panel to open this plugin's detail page directly. |
| Files remain after uninstall | Uninstall removes the engine, data and mirror config; on Windows a brief file lock is retried. If residue remains after a moment, delete manually: `~/.dsh/dsh-magpie-engine`, `~/.dsh/magpie-shell-engine`, `~/.dsh/dsh-magpie-settings.json`, `~/.dsh/.dsh-magpie-legacy-migrated`. |
| Another Magpie plugin detected | This plugin uses a fully independent instance (own directory and random ports), so there is no conflict; decide whether you need two instances. |
| Loading models says the engine is not running | Click **Start engine** on the detail page, then click **Load models** in the workbench. Sync only reads the built-in engine, never the desktop Magpie. |
| Models fail to call after restarting DSH | The engine auto-syncs after each start and updates `baseURL` to the new port; if models still fail, check the engine is running or click **Load models** once manually. |
| `No API key` or `needs an api` after sync | The sync endpoint ensures a placeholder `MAGPIE_GATEWAY_KEY` and writes back the full provider profile, so this should not occur; if it does, restart DSH to load the latest plugin code. |
| UI did not update after code changes | Press DSH's refresh button once (or restart DSH) to load the latest plugin code. |

## Structure

```
DSH-Magpie/
├── index.js               # Host: routes, install config, engine lifecycle, model sync (load-models)
├── magpie-engine.js       # Engine: download & verify, process management, UI reverse proxy under the DSH origin, duplicate detection
├── client.js              # Client: sidebar entry, iframe panel, install/config card, toolbar "Load models"
├── cordis.patch.yml       # DSH Loader patch
├── locale/                # English & Chinese display metadata
├── icon.svg               # Plugin icon
├── README.md              # Default documentation (Chinese)
└── README.en.md           # This document
```

## License

`MIT` (see `package.json` and `LICENSE`). The official Magpie GUI and binaries belong to their respective authors; this plugin only embeds and integrates them.
