window.__ModuleLoader__.load({
  id: 'dsh-magpie',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // Reuse the official DSH UI primitives (token-styled Button) so toolbar
    // controls match the host look; fall back to plain buttons when the host
    // module is unavailable.
    const UI = (() => {
      try {
        const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
        const pick = (name) => primitives && typeof primitives[name] === 'function' ? primitives[name] : null
        const Button = pick('Button')
        const Tag = pick('Tag')
        const icons = {
          download: pick('IconDownloadOutlineRegular'),
          trash: pick('IconTrashOutlineRegular'),
          check: pick('IconCheckOutlineRegular'),
        }
        return { Button, Tag, icons }
      } catch {
        return { Button: null, Tag: null, icons: {} }
      }
    })()

    // The official DSH settings-outline glyph (6-tooth gear + center circle),
    // inlined from the ui-primitives icon source so the shape is identical to
    // the account-menu Settings icon regardless of how the theme sprite renders.
    // Official Magpie logo from usemagpie.ai (currentColor-tinted, inlined as a
    // data URI so the status card needs no network request).
    const MAGPIE_LOGO = 'data:image/svg+xml;base64,PHN2ZyBmaWxsPSJjdXJyZW50Q29sb3IiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgdmlld0JveD0iMCAwIDQ0IDQ0Ij48cGF0aCBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0xLjUgNS41QzEuMyA1LjcgMS4yIDYuNSAxLjIgNi45QzEuMiA2LjkgMS4yIDcgMS4yIDcuMUMxLjEgNy40IDEuMyA4IDEuNCA4LjNDMS40IDguNCAxLjUgOC41IDEuNSA4LjdDMS41IDguOSAxLjcgOSAxLjggOS4zQzIuMiA5LjkgMi4yIDEwIDIuMyAxMC4xQzIuNCAxMC4yIDIuNSAxMC4zIDIuNiAxMC41QzIuOCAxMC44IDMgMTEuMSAzLjIgMTEuM0MzLjMgMTEuMyAzLjQgMTEuNiAzLjYgMTEuOEMzLjggMTIgNC4xIDEyLjQgNC4yIDEyLjVDNC43IDEzIDUuMiAxMy43IDUuNCAxMy45QzYgMTQuNSA2LjUgMTUuMSA2LjcgMTUuM0M2LjcgMTUuNCA2LjkgMTUuNSA2LjkgMTUuN0M3LjMgMTUuOSA3LjcgMTYuNSA3LjkgMTYuOEM3LjkgMTYuOCA4IDE2LjkgOCAxNi45QzguMSAxNi45IDguMiAxNy4yIDguMiAxNy4zQzguMiAxNy4zIDguMSAxNy4yIDguMSAxNy4xQzcuOSAxNi45IDcuOSAxNi45IDcuNiAxNi42QzcuNSAxNi41IDcuNCAxNi41IDcuNCAxNi4zQzcuMiAxNi4yIDYuNyAxNS43IDYuMyAxNS4yQzYuMSAxNS4xIDYgMTQuOSA2IDE0LjlDNS45IDE0LjggNS43IDE0LjcgNS43IDE0LjZDNS42IDE0LjUgNS40IDE0LjMgNS4zIDE0LjJDNS4xIDE0LjEgNC45IDEzLjggNC43IDEzLjVDNC41IDEzLjMgNC4yIDEzLjEgNC4xIDEyLjlDNC4xIDEyLjkgMy44IDEyLjcgMy44IDEyLjVDMy41IDEyLjMgMyAxMS44IDIuOCAxMS40QzEuOCAxMC41IDAuOSA5LjYgMC43IDkuNkMwLjYgOS43IDAuNiA5LjggMC41IDEwQzAuNSAxMC4xIDAuNiAxMC4yIDAuNSAxMC4zQzAuNSAxMC40IDAuNiAxMC41IDAuNiAxMC42QzAuNSAxMC43IDAuNSAxMC45IDAuNiAxMUMwLjUgMTEuMSAwLjYgMTEuNCAwLjYgMTEuNUMwLjkgMTIuOSAxLjMgMTMuOCAyLjggMTQuOUMyLjkgMTUuMSAzLjMgMTUuMyAzLjQgMTUuNEMzLjQgMTUuNSAzLjYgMTUuNiAzLjcgMTUuN0M0LjIgMTYgNi40IDE3LjggNyAxOC40QzcuNCAxOC44IDcuNCAxOC44IDcuNSAxOC45QzcuNiAxOSA3LjcgMTkgNy43IDE5LjFDNy43IDE5LjIgNy44IDE5LjIgNy45IDE5LjJDNy45IDE5LjMgOC4xIDE5LjQgOC4xIDE5LjVDOC4yIDE5LjYgOC4yIDE5LjcgOC4zIDE5LjdDOC4zIDE5LjcgOC4zIDE5LjcgOC4yIDE5LjdDOC4yIDE5LjYgOC4xIDE5LjYgOCAxOS42QzcuOSAxOS41IDcuOSAxOS40IDcuOCAxOS40QzcuNyAxOS4zIDcuNiAxOS4yIDcuNiAxOS4yQzcuNiAxOS4xIDcuNSAxOSA3LjMgMTguOUM3LjIgMTguOSA2LjkgMTguNiA2LjcgMTguNEM2LjEgMTcuOCA0LjUgMTYuNiAzLjUgMTZDMy40IDE1LjggMyAxNS42IDIuOSAxNS41QzIuNiAxNS4zIDEuNSAxNC42IDAuOSAxNC4zQzAuNyAxNC4xIDAuNiAxNC4xIDAuNiAxNC4yQzAuNSAxNC41IDAuOCAxNS45IDAuOSAxNi4xQzAuOSAxNi4yIDEgMTYuMiAwLjkgMTYuM0MxLjIgMTYuOCAxLjkgMTcuNiAyLjcgMTguM0MyLjggMTguNSA0IDE5LjIgNC43IDE5LjVDNi4yIDIwLjUgNi42IDIwLjcgNy40IDIxLjVDOC4yIDIyLjIgOC43IDIyLjcgOS4zIDIzLjZDOS41IDI0LjEgOS45IDI0LjQgMTAuMyAyNS4zQzEwLjQgMjUuNSAxMC41IDI1LjggMTAuNSAyNS44QzEwLjcgMjUuOCAxMC44IDI1LjcgMTEgMjUuNEMxMS42IDI1IDExLjkgMjQuNiAxMi4zIDI0LjNDMTIuOCAyNCAxMyAyMy44IDEzIDIzLjdDMTMuMSAyMy43IDEzLjEgMjMuOCAxMyAyNEMxMiAyNC44IDExIDI2IDEwLjIgMjYuOUMxMC4xIDI3LjEgOS45IDI3LjUgOS43IDI3LjdDOS41IDI3LjggOS40IDI4IDkuNCAyOEM5LjQgMjggOS4zIDI4LjMgOS4xIDI4LjVDOC42IDI5LjIgNy43IDMwLjggNy43IDMwLjlDNy43IDMxIDcuOCAzMSA4LjMgMzAuOEM5IDMwLjQgOS41IDMwLjIgMTAuNCAzMEMxMS43IDI5LjYgMTIuNSAyOS42IDExLjYgMzBDMTAuNSAzMC4yIDkuNyAzMC42IDkuMiAzMS4yQzguOCAzMS43IDguOCAzMS43IDkuMyAzMS43QzEwLjEgMzEuOCAxMC45IDMxLjkgMTEuNiAzMi4yQzEyLjggMzIuNyAxMy41IDMzLjEgMTUuNSAzNC44QzE2LjQgMzUuNSAxNy4zIDM2LjIgMTcuOCAzNi40QzE3LjkgMzYuNSAxOC4xIDM2LjcgMTguMiAzNi44QzE5LjEgMzcuMyAyMS4yIDM4LjEgMjIuMyAzOC4zQzIyLjQgMzguMyAyMi43IDM4LjMgMjIuOCAzOC4zQzIyLjggMzguNSAyMyAzOC41IDIzIDM4LjVDMjMuMSAzOC41IDIzLjIgMzguNSAyMy4zIDM4LjVDMjMuNiAzOC42IDI1LjkgMzguNiAyNi4xIDM4LjVDMjYuMiAzOC41IDI2LjMgMzguNSAyNi40IDM4LjVDMjYuNSAzOC41IDI2LjYgMzguNSAyNi43IDM4LjNDMjYuNyAzOC4zIDI3IDM4LjMgMjcuMSAzOC4zQzI4LjMgMzguMSAzMC4yIDM3LjMgMzEuNCAzNi43QzMxLjUgMzYuNyAzMS43IDM2LjQgMzEuOCAzNi40QzMyLjIgMzYuMiAzMy4yIDM1LjQgMzMuNCAzNS4yQzM0LjIgMzQuNSAzNS41IDMzIDM1LjggMzIuNkMzNS44IDMyLjUgMzYgMzIuMiAzNi4xIDMyQzM2LjQgMzEuOCAzNi42IDMxLjQgMzYuNiAzMS4yQzM2LjcgMzEuMSAzNi44IDMwLjkgMzYuOSAzMC44QzM3LjIgMzAuNCAzNy41IDI5LjYgMzcuNyAyOS4yQzM3LjcgMjkuMSAzNy44IDI4LjcgMzcuOSAyOC43QzM4LjEgMjguNSAzOC40IDI3LjEgMzguNSAyNi44QzM5IDI1LjIgMzkuMSAyMy43IDM5IDIyLjRDMzkgMjIuMiAzOC45IDIxLjkgMzguOSAyMS44QzM4LjkgMjEuNyAzOC45IDIxLjYgMzguOSAyMS40QzM4LjYgMjAuNSAzOC41IDE5LjkgMzguMiAxOUMzNy45IDE4LjUgMzcuNSAxNy41IDM3LjMgMTcuMkMzNyAxNi44IDM2LjggMTUuOCAzNi44IDE1LjJDMzYuOCAxMy44IDM3LjcgMTIuNyAzOS42IDEyLjJDNDAuMSAxMi4xIDQxLjMgMTEuOCA0Mi4xIDExLjdDNDMuNSAxMS41IDQzLjUgMTEuNSA0My40IDExLjNDNDIuOSAxMC43IDQwLjkgOS45IDM5LjIgOS43QzM3LjkgOS41IDM4LjEgOS41IDM3LjYgOUMzNyA4LjYgMzYuNCA4IDM2IDcuOUMzNiA3LjggMzUuOCA3LjggMzUuNyA3LjdDMzUuMSA3LjMgMzQuMiA3IDMzLjEgNi45QzMyLjYgNi43IDMxLjYgNi45IDMxIDdDMjkuNiA3LjMgMjguMyA4IDI3LjMgOS4yQzI2LjcgOS44IDI2LjIgMTAuOCAyNS43IDExLjdDMjUuNSAxMi4xIDI0LjggMTMuNCAyNC43IDEzLjdDMjQuNiAxMy45IDI0LjUgMTQuMSAyNC4xIDE0LjdDMjMuNSAxNS43IDIyLjEgMTYuOSAyMC42IDE3LjhDMjAuNSAxOCAyMC4zIDE4LjIgMjAuMSAxOC4zQzE5LjcgMTguNSAxOS40IDE4LjggMTkuMSAxOUMxOC45IDE5LjEgMTguNyAxOS4zIDE4LjUgMTkuNEMxOCAxOS44IDE3LjIgMjAuMyAxNyAyMC41QzE2LjkgMjAuNSAxNi44IDIwLjYgMTYuNyAyMC43QzE2LjMgMjAuOCAxNi4xIDIwLjkgMTYgMjAuOUMxNS41IDIwLjggMTQuOSAyMC41IDE0LjIgMjAuMkMxMy43IDE5LjggMTIuNyAxOC45IDEyLjQgMTguNkMxMi4zIDE4LjUgMTIuMiAxOC40IDEyLjEgMTguMkMxMS45IDE4IDExLjIgMTcuMSAxMSAxNi42QzEwLjkgMTYuNSAxMC44IDE2LjQgMTAuNyAxNi4zQzEwLjcgMTYuMiAxMC42IDE2LjEgMTAuNiAxNS45QzEwLjUgMTUuOSAxMC40IDE1LjcgMTAuNCAxNS42QzEwLjMgMTUuNSAxMC4yIDE1LjIgMTAuMSAxNUMxMCAxNC44IDkuOCAxNC40IDkuNyAxNC4yQzkuNiAxNCA5LjUgMTMuNyA5LjQgMTMuNkM5LjQgMTMuNCA5LjMgMTMuMiA5LjIgMTNDOS4yIDEyLjggOSAxMi42IDkgMTIuNUM4LjkgMTIuMyA4LjcgMTIuMSA4LjcgMTJDOC43IDEyIDguNSAxMS43IDguNSAxMS43QzguMyAxMS4yIDguMiAxMC45IDcuNSAxMEM2LjQgOC4zIDQuMiA2LjQgMi43IDUuOEMyIDUuNSAxLjYgNS40IDEuNSA1LjVaTTI4LjQgMTYuN0MyOS4yIDE2LjkgMjkuNyAxNy4yIDI5LjkgMTcuN0MzMC4xIDE4LjIgMzAgMTguOSAyOS42IDE5LjRDMjkuMiAxOS45IDI4LjIgMjAuOSAyNy42IDIxLjJDMjYuOCAyMS43IDI1LjMgMjIuNCAyNC4yIDIyLjdDMjMuOSAyMi44IDIzLjYgMjIuOSAyMy41IDIyLjlDMjIuOCAyMy4yIDIwLjcgMjMuNyAxOS42IDI0QzE5IDI0LjIgMTguNCAyNC4zIDE4LjEgMjQuNEMxNy45IDI0LjQgMTYuMSAyNC45IDE1LjMgMjUuMUMxNC42IDI1LjIgMTQuNyAyNS4xIDE1LjcgMjMuNkMxNi40IDIyLjcgMTguNSAyMC42IDE5LjQgMTkuOUMyMC44IDE4LjggMjEuNCAxOC40IDIzLjIgMTcuNkMyMy44IDE3LjQgMjUuNiAxNi44IDI1LjkgMTYuOEMyNS45IDE2LjggMjYuMyAxNi44IDI2LjYgMTYuN0MyNi44IDE2LjcgMjguMiAxNi43IDI4LjQgMTYuN1pNMzAuNCAyMC4yQzMwLjUgMjAuMyAzMC42IDIwLjYgMzAuNiAyMC43QzMxLjcgMjMuMSAzMy40IDI0LjYgMzUuNiAyNS4zQzM2LjEgMjUuNSAzNi43IDI1LjcgMzcuMiAyNS44QzM3LjcgMjUuOCAzNy44IDI1LjkgMzcuOCAyNi4xQzM3LjcgMjYuMiAzNy43IDI2LjMgMzcuNyAyNi41QzM3LjcgMjYuNiAzNy43IDI2LjggMzcuNiAyN0MzNy40IDI4LjUgMzYuOCAyOS45IDM2LjEgMzFDMzYuMSAzMS4yIDM1LjkgMzEuNCAzNS45IDMxLjZDMzUuNyAzMS45IDM1LjIgMzIuNiAzNC43IDMzLjNDMzIuNiAzNS42IDI5LjcgMzcuMyAyNi42IDM3LjhDMjYuNSAzNy44IDI2LjMgMzcuOSAyNi4yIDM3LjlDMjUuOCAzNy45IDIzLjcgMzcuOSAyMy4zIDM3LjlDMjMuMiAzNy45IDIzIDM3LjggMjIuOSAzNy44QzIxLjEgMzcuNiAxOS4zIDM2LjggMTggMzUuN0MxNy43IDM1LjQgMTcgMzQuNyAxNi44IDM0LjVDMTYuMyAzMy44IDE2LjEgMzMgMTYuMyAzMi41QzE2LjUgMzEuOCAxNi44IDMxLjYgMTcuOSAzMS4xQzE5LjEgMzAuNSAxOS40IDMwLjQgMjAuMiAzMEMyMS40IDI5LjQgMjMuMiAyOC40IDIzLjkgMjcuOUMyMy45IDI3LjggMjQuMiAyNy43IDI0LjUgMjcuNkMyNi4zIDI2LjMgMjggMjQuNiAyOC45IDIyLjlDMjkuNSAyMi4yIDI5LjcgMjEuNiAyOS45IDIwLjdDMzAuMSAyMCAzMC4yIDE5LjkgMzAuNCAyMC4yWiIvPjwvc3ZnPg=='
    function MagpieLogo({ size = 24 } = {}) {
      return h('span', {
        'aria-hidden': true,
        style: {
          display: 'inline-block', flex: 'none', width: size, height: size,
          backgroundColor: 'currentColor',
          WebkitMaskImage: `url("${MAGPIE_LOGO}")`, maskImage: `url("${MAGPIE_LOGO}")`,
          WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center', maskPosition: 'center',
          WebkitMaskSize: 'contain', maskSize: 'contain',
        },
      })
    }

    function GearGlyph({ size = 16 } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '.5 .5 15 15', fill: 'none',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      },
        h('path', {
          d: 'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z',
          stroke: 'currentColor',
        }),
        h('path', {
          d: 'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z',
          stroke: 'currentColor', 'stroke-miterlimit': 10,
        }),
      )
    }

    // Power symbol for Start/Stop: no power glyph exists in the official
    // product icon set, so draw one in the same 1px outline style.
    function PowerGlyph({ size = 16 } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: 'none' },
      },
        h('path', { d: 'M8 2v6' }),
        h('path', { d: 'M12.27 4.4a6 6 0 1 1-8.51.03' }),
      )
    }

    const LOCALE_NS = 'dsh-magpie'

    const zh = {
      'error.statusFailed': '状态获取失败',
      'error.installRequestFailed': '安装请求失败',
      'error.saveFailed': '保存失败',
      'error.startFailed': '启动引擎失败',
      'error.stopFailed': '停止引擎失败',
      'error.uninstallFailed': '卸载引擎失败',
      'error.maintenance': '维护操作进行中，请稍后重试',
      'error.shuttingDown': '插件正在关闭',
      'error.reinstalling': '引擎正在重新安装，请稍后重试',
      'panel.title': '模型工作台',
      'panel.settings': '插件设置',
      'panel.back': '引擎设置',
      'panel.checking': '正在检查安装状态。',
      'panel.starting': '正在启动官方 Magpie 界面。',
      'panel.startFailed': '无法启动 Magpie 界面，请查看上方错误信息或在插件页检查引擎状态。',
      'panel.needInstallTitle': 'Magpie 引擎尚未安装',
      'panel.needInstallDesc': '请点击下方按钮前往「插件设置」页安装引擎。',
      'panel.needInstallAction': '安装引擎',

      'status.failed': '状态获取失败',
      'status.installing': '引擎安装中',
      'status.ready': '引擎运行中',
      'status.starting': '引擎启动中',
      'status.stopped': '引擎已停止',
      'status.error': '引擎状态异常',

      'card.title': 'Magpie 引擎安装与配置',
      'card.notInstalled': '尚未安装内置 Magpie，请点击下方「安装引擎」按钮，程序将经过 SHA-256 校验。',
      'card.notInstalledShort': '尚未安装 Magpie 引擎',
      'card.installed': 'Magpie 引擎已安装',
      'card.statusTitle': '引擎状态',
      'card.engineName': 'Magpie 引擎',
      'card.engineDesc': '内置实例 · 独立配置与随机端口',
      'card.metaVersion': '版本',
      'card.metaGateway': '网关地址',
      'card.metaIntegration': '模型接入',
      'card.metaIntegrationValue': 'Magpie 模型路由器',
      'card.running': '运行中',
      'card.idle': '已就绪',
      'card.actionsTitle': '引擎操作',
      'card.installHint': '从官方 GitHub 下载并校验 Magpie 引擎。',
      'card.toggleEngine': '运行控制',
      'card.toggleEngineHint': '启动或停止内置的 Magpie 引擎。',
      'card.mirrorLabel': 'GitHub 镜像',
      'card.mirrorActive': '已生效',
      'card.mirrorPlaceholder': '默认使用官方 GitHub 地址。示例：https://gh-proxy.com/',
      'card.mirrorHint': '填写镜像地址前缀，保存后生效。',
      'card.mirrorSaveHint': '保留官方地址请留空。',
      'card.save': '保存',
      'card.install': '安装引擎',
      'card.installing': '正在安装',
      'card.installDisabled': '引擎已安装，请先卸载引擎再安装',
      'card.start': '启动引擎',
      'card.stop': '停止引擎',
      'card.uninstall': '卸载引擎',
      'card.uninstallHint': '卸载引擎（保留镜像配置）',
      'card.duplicateTitle': '检测到 DSH 中已有其他 Magpie 插件。本插件使用完全独立的内置实例（独立配置目录与随机端口），不会与其冲突；请注意避免重复占用磁盘空间：',
      'card.lastInstallFailed': '上次安装失败：{error}',
      'card.downloading': '正在下载 Magpie 引擎。',
      'card.refreshDone': '状态已刷新',
      'card.refreshFailed': '刷新状态失败：{error}',
      'card.installStarted': '已开始下载 Magpie 引擎，请稍候。',
      'card.installSubmitted': '安装任务已提交',
      'card.installFailed': '安装失败：{error}',
      'card.mirrorSaved': 'GitHub 镜像已保存',
      'card.mirrorCleared': '已恢复官方 GitHub 地址',
      'card.mirrorSaveFailed': '保存镜像失败：{error}',
      'card.stopping': '正在停止引擎。',
      'card.startingEngine': '正在启动引擎。',
      'card.stopped': '引擎已停止',
      'card.started': '引擎已启动',
      'card.stopFailed': '停止引擎失败：{error}',
      'card.startFailed': '启动引擎失败：{error}',
      'card.uninstalling': '正在卸载 Magpie 引擎。',
      'card.uninstalled': 'Magpie 引擎已卸载，镜像配置已保留',
      'card.uninstallFailed': '卸载引擎失败：{error}',

      'dialog.title': '卸载「Magpie 引擎」？',
      'dialog.desc': '移除引擎程序及其运行数据，保留 GitHub 镜像配置。',
      'dialog.cancel': '取消',
      'dialog.confirm': '卸载引擎',
      'dialog.busy': '卸载中。',
      'dialog.close': '关闭',
    }

    const en = {
      'error.statusFailed': 'Status unavailable',
      'error.installRequestFailed': 'Install request failed',
      'error.saveFailed': 'Save failed',
      'error.startFailed': 'Could not start the engine',
      'error.stopFailed': 'Could not stop the engine',
      'error.uninstallFailed': 'Could not uninstall the engine',
      'error.maintenance': 'Maintenance in progress, please retry shortly',
      'error.shuttingDown': 'Plugin is shutting down',
      'error.reinstalling': 'Magpie engine is being reinstalled, please retry shortly',
      'panel.title': 'Model workbench',
      'panel.settings': 'Bundle settings',
      'panel.back': 'Engine settings',
      'panel.checking': 'Checking installation status.',
      'panel.starting': 'Starting the official Magpie interface.',
      'panel.startFailed': 'The Magpie interface could not start. See the error above or check the engine status on the bundle page.',
      'panel.needInstallTitle': 'The Magpie engine is not installed',
      'panel.needInstallDesc': 'Use the button below to open the Bundle settings page and install the engine.',
      'panel.needInstallAction': 'Install engine',

      'status.failed': 'Status unavailable',
      'status.installing': 'Installing engine',
      'status.ready': 'Engine running',
      'status.starting': 'Engine starting',
      'status.stopped': 'Engine stopped',
      'status.error': 'Engine error',

      'card.title': 'Magpie engine installation and settings',
      'card.notInstalled': 'The built-in Magpie is not installed yet. Use Install engine below; the download is verified against SHA-256.',
      'card.notInstalledShort': 'Magpie engine is not installed',
      'card.installed': 'Magpie engine installed',
      'card.statusTitle': 'Engine status',
      'card.engineName': 'Magpie engine',
      'card.engineDesc': 'Built-in instance · isolated config and random port',
      'card.metaVersion': 'Version',
      'card.metaGateway': 'Gateway',
      'card.metaIntegration': 'Model integration',
      'card.metaIntegrationValue': 'Magpie model router',
      'card.running': 'Running',
      'card.idle': 'Ready',
      'card.actionsTitle': 'Engine actions',
      'card.installHint': 'Download and verify the Magpie engine from official GitHub.',
      'card.toggleEngine': 'Run control',
      'card.toggleEngineHint': 'Start or stop the built-in Magpie engine.',
      'card.mirrorLabel': 'GitHub mirror',
      'card.mirrorActive': 'Active',
      'card.mirrorPlaceholder': 'Official GitHub is used by default. Example: https://gh-proxy.com/',
      'card.mirrorHint': 'Enter a mirror URL prefix; it takes effect once saved.',
      'card.mirrorSaveHint': 'Leave empty to keep the official address.',
      'card.save': 'Save',
      'card.install': 'Install engine',
      'card.installing': 'Installing',
      'card.installDisabled': 'The engine is installed; uninstall it before installing again',
      'card.start': 'Start engine',
      'card.stop': 'Stop engine',
      'card.uninstall': 'Uninstall engine',
      'card.uninstallHint': 'Uninstall the engine (keeps the mirror setting)',
      'card.duplicateTitle': 'Another Magpie plugin is installed in DSH. This plugin runs a fully separate built-in instance (own config directory, random ports) and will not conflict with it; be aware of the duplicated disk usage:',
      'card.lastInstallFailed': 'The last installation failed: {error}',
      'card.downloading': 'Downloading the Magpie engine.',
      'card.refreshDone': 'Status refreshed',
      'card.refreshFailed': 'Could not refresh status: {error}',
      'card.installStarted': 'Downloading the Magpie engine, please wait.',
      'card.installSubmitted': 'Installation submitted',
      'card.installFailed': 'Installation failed: {error}',
      'card.mirrorSaved': 'GitHub mirror saved',
      'card.mirrorCleared': 'Switched back to the official GitHub address',
      'card.mirrorSaveFailed': 'Could not save the mirror: {error}',
      'card.stopping': 'Stopping the engine.',
      'card.startingEngine': 'Starting the engine.',
      'card.stopped': 'Engine stopped',
      'card.started': 'Engine started',
      'card.stopFailed': 'Could not stop the engine: {error}',
      'card.startFailed': 'Could not start the engine: {error}',
      'card.uninstalling': 'Uninstalling the Magpie engine.',
      'card.uninstalled': 'Magpie engine uninstalled; the mirror setting was kept',
      'card.uninstallFailed': 'Could not uninstall the engine: {error}',

      'dialog.title': 'Uninstall "Magpie engine"?',
      'dialog.desc': 'Removes the engine program and its runtime data, keeping the GitHub mirror setting.',
      'dialog.cancel': 'Cancel',
      'dialog.confirm': 'Uninstall engine',
      'dialog.busy': 'Uninstalling.',
      'dialog.close': 'Close',
    }

    const PANEL_ID = 'magpie-workbench'
    const SETTINGS_PANEL_ID = 'magpie-settings'
    const GUI_API = '/api/dsh-magpie/gui'
    const API_BASE = '/api/dsh-magpie'

    let t = (key) => key
    let layout = null

    function openPanel(id) {
      try { layout?.selectPanel?.(id) } catch { }
    }
    function openSettingsPanel() { openPanel(SETTINGS_PANEL_ID) }
    function openWorkbenchPanel() { openPanel(PANEL_ID) }

    const BRIDGE_CHANNEL = 'dsh-magpie:appearance'
    const appearance = { theme: null, locale: null }
    const frameWindows = new Set()

    function readTheme(ctx) {
      try {
        const theme = ctx.get('theme')
        const snapshot = theme?.getTheme?.()
        const scheme = snapshot?.active?.colorScheme
        return scheme === 'dark' || scheme === 'light' ? scheme : null
      } catch {
        return null
      }
    }

    function readLocale(ctx) {
      try {
        const locale = ctx.get('locale')
        const snapshot = locale?.getSnapshot?.()
        return typeof snapshot?.active === 'string' ? snapshot.active : null
      } catch {
        return null
      }
    }

    function publishAppearance(ctx, patch) {
      Object.assign(appearance, patch)
      const message = { channel: BRIDGE_CHANNEL, theme: appearance.theme, locale: appearance.locale }
      for (const win of frameWindows) {
        try { win.postMessage(message, '*') } catch { }
      }
    }

    function attachFrame(contentWindow) {
      if (!contentWindow) return () => {}
      frameWindows.add(contentWindow)
      try { contentWindow.postMessage({ channel: BRIDGE_CHANNEL, theme: appearance.theme, locale: appearance.locale }, '*') } catch { }
      return () => frameWindows.delete(contentWindow)
    }

    function MagpieIcon({ size = 18 } = {}) {
      const s = typeof size === 'number' && size > 0 ? size : 18
      return h('svg', {
        width: s, height: s, viewBox: '0 0 36 36', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block' },
      },
        h('rect', { x: 4, y: 6, width: 28, height: 24, rx: 3 }),
        h('path', { d: 'M4 12 H32' }),
        h('circle', { cx: 8.5, cy: 9, r: 0.6, fill: 'currentColor', stroke: 'none' }),
        h('rect', { x: 8, y: 16, width: 8, height: 6, rx: 1.2 }),
        h('rect', { x: 20, y: 16, width: 8, height: 6, rx: 1.2 }),
        h('path', { d: 'M12 22 V26 M24 22 V26' }),
        h('circle', { cx: 12, cy: 27.5, r: 1, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 24, cy: 27.5, r: 1, fill: 'currentColor', stroke: 'none' }),
      )
    }

    // 服务端稳定的错误码 → locale key；未知 code / 无 code 时回退服务端原文。
    const SERVER_ERROR_KEYS = {
      maintenance: 'error.maintenance',
      shuttingDown: 'error.shuttingDown',
      reinstalling: 'error.reinstalling',
    }
    function errText(err) {
      const code = err && typeof err === 'object' ? err.code : null
      const key = code && SERVER_ERROR_KEYS[code]
      if (key) return t(key)
      return String(err?.message ?? err)
    }
    async function readApi(r) {
      const data = await r.json()
      if (data && data.ok === false && data.code && SERVER_ERROR_KEYS[data.code]) {
        const err = new Error(t(SERVER_ERROR_KEYS[data.code]))
        err.code = data.code
        throw err
      }
      return data
    }
    async function apiGet(path) {
      const r = await fetch(`${API_BASE}${path}`, { headers: { accept: 'application/json' } })
      return readApi(r)
    }
    async function apiPost(path, body) {
      const r = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      return readApi(r)
    }

    const statusState = { snapshot: null, failed: false, listeners: new Set() }

    function publishStatus(info, failed = false) {
      statusState.snapshot = info
      statusState.failed = Boolean(failed)
      for (const fn of statusState.listeners) {
        try { fn(statusState.snapshot, statusState.failed) } catch { }
      }
    }

    function subscribeStatus(fn) {
      statusState.listeners.add(fn)
      fn(statusState.snapshot, statusState.failed)
      return () => { statusState.listeners.delete(fn) }
    }

    async function refreshStatus(isAlive = () => true) {
      try {
        const info = await apiGet('/install/status')
        if (!isAlive()) return null
        publishStatus(info, !info || info.ok === false)
        return info
      } catch {
        if (!isAlive()) return null
        publishStatus(null, true)
        return null
      }
    }

    function publishTransient(engineState) {
      const base = statusState.snapshot && typeof statusState.snapshot === 'object'
        ? statusState.snapshot
        : { ok: true, installed: true }
      publishStatus({ ...base, ok: true, engineState }, false)
    }

    const SIDEBAR_STATUS_CSS = `
.dsh-magpie-side-dot{position:absolute;right:-2px;bottom:-2px;width:6px;height:6px;border-radius:50%;box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1));pointer-events:none}
.dsh-magpie-side-dot[data-tone='success']{background:var(--dsw-alias-state-success-primary)}
.dsh-magpie-side-dot[data-tone='warn']{background:var(--dsw-alias-state-warn-primary)}
.dsh-magpie-side-dot[data-tone='error']{background:var(--dsw-alias-state-error-primary)}
.dsh-magpie-side-dot[data-tone='business']{background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-magpie-side-dot[data-tone='dimmed']{background:var(--dsw-alias-label-dimmed)}
.dsh-magpie-side-dot--pulse{animation:dsh-magpie-side-dot-pulse 1.1s var(--ds-ease-in-out,ease) infinite alternate}
@keyframes dsh-magpie-side-dot-pulse{from{opacity:.45}to{opacity:1}}
`

    function sidebarStatus(info, failed) {
      if (failed || !info || info.ok === false) return { tone: 'dimmed', label: t('status.failed') }
      if (!info.installed) return null
      if (info.install && info.install.installing) return { tone: 'business', pulse: true, label: t('status.installing') }
      const state = info.engineState
      if (state === 'ready') return { tone: 'success', label: t('status.ready') }
      if (state === 'starting') return { tone: 'business', label: t('status.starting') }
      if (state === 'stopped') return { tone: 'dimmed', label: t('status.stopped') }
      return { tone: 'error', label: t('status.error') }
    }

    function StatusAwareIcon(props) {
      const raw = props && props.size
      const size = typeof raw === 'number' && raw > 0 ? raw : 18
      const [status, setStatus] = React.useState(() => sidebarStatus(statusState.snapshot, statusState.failed))

      React.useEffect(() => {
        let alive = true
        const unsubscribe = subscribeStatus((info, failed) => setStatus(sidebarStatus(info, failed)))
        void refreshStatus(() => alive)
        return () => { alive = false; unsubscribe() }
      }, [])

      return h('span', {
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size, lineHeight: 0 },
      },
        h('style', {}, SIDEBAR_STATUS_CSS),
        h(MagpieIcon, { size }),
        status
          ? h('span', {
              className: 'dsh-magpie-side-dot' + (status.pulse ? ' dsh-magpie-side-dot--pulse' : ''),
              'data-tone': status.tone,
              role: 'img',
              'aria-label': status.label,
              title: status.label,
            })
          : null,
      )
    }

    function WorkbenchPanel() {
      const [url, setUrl] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [state, setState] = React.useState('checking')
      const frameRef = React.useRef(null)
      const detachRef = React.useRef(null)

      React.useEffect(() => () => {
        if (detachRef.current) detachRef.current()
      }, [])

      function openInstallPage() {
        // 设置是独立的 main 面板，通过 layout 导航过去。
        openSettingsPanel()
      }

      React.useEffect(() => {
        let alive = true
        apiGet('/install/status').then((info) => {
          if (!alive) return
          publishStatus(info, !info || info.ok === false)
          if (!info.ok) throw new Error(info.error || t('error.statusFailed'))
          if (!info.installed) {
            setState('need-install')
            return
          }
          setState('starting')
          publishTransient('starting')
          return fetch(GUI_API, { headers: { accept: 'application/json' } })
            .then(readApi)
            .then((data) => {
              if (!alive) return
              if (data.ok && data.url) {
                setUrl(data.url)
                setError(null)
                setState('ready')
                void refreshStatus(() => alive)
              } else {
                throw new Error(data.error || t('panel.startFailed'))
              }
            })
        }).catch((err) => {
          if (alive) setError(errText(err))
        })
        return () => { alive = false }
      }, [])

      return h(
        'div',
        { className: 'dsh-magpie-workbench' },
        h(Styles),
        h('div', { className: 'dsh-magpie-toolbar' },
          UI.Button
            ? h(UI.Button, {
                variant: 'toolbar',
                size: 'sm',
                icon: h(GearGlyph, { size: 16 }),
                onClick: openSettingsPanel,
                'aria-label': t('panel.settings'),
              }, t('panel.settings'))
            : h('button', {
                className: btnClass('ghost', 'sm'),
                onClick: openSettingsPanel,
              }, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                h(GearGlyph, { size: 14 }), t('panel.settings'))),
        ),
        error ? h('div', { className: 'dsh-magpie-notice dsh-magpie-notice--banner', 'data-tone': 'error', role: 'alert' }, error) : null,
        url
          ? h('iframe', {
              style: { flex: 1, width: '100%', border: 0, background: 'var(--dsw-alias-bg-base)' },
              ref: (node) => {
                if (detachRef.current) detachRef.current()
                detachRef.current = null
                frameRef.current = node
                if (node) detachRef.current = attachFrame(node.contentWindow)
              },
              onLoad: (event) => {
                if (detachRef.current) detachRef.current()
                frameRef.current = event.currentTarget
                detachRef.current = attachFrame(event.currentTarget.contentWindow)
              },
              src: url,
              title: t('panel.title'),
              sandbox: 'allow-same-origin allow-scripts allow-forms allow-modals allow-downloads',
              allow: 'clipboard-read; clipboard-write; fullscreen',
            })
          : state === 'need-install'
            ? h('div', { className: 'dsh-magpie-center' },
                h('div', { className: 'dsh-magpie-section__title' }, t('panel.needInstallTitle')),
                h('div', { className: 'dsh-magpie-section__desc', style: { maxWidth: '360px' } },
                  t('panel.needInstallDesc')),
                h('button', {
                  className: btnClass('primary', 'md'),
                  style: { marginTop: '4px' },
                  onClick: openInstallPage,
                }, t('panel.needInstallAction')),
              )
            : state === 'checking'
              ? h('div', { className: 'dsh-magpie-center' }, t('panel.checking'))
              : error
                ? h('div', { className: 'dsh-magpie-center' }, t('panel.startFailed'))
                : h('div', { className: 'dsh-magpie-center' }, t('panel.starting')),
      )
    }

    // Standalone settings page: its own main panel, selected by the
    // "magpie-settings" sidebar entry. Not folded into the workbench view.
    function SettingsPanel() {
      return h(
        'div',
        { className: 'dsh-magpie-workbench' },
        h(Styles),
        h('div', { className: 'dsh-magpie-toolbar' },
          UI.Button
            ? h(UI.Button, {
                variant: 'toolbar',
                size: 'sm',
                icon: h(GearGlyph, { size: 16 }),
                onClick: openWorkbenchPanel,
                'aria-label': t('panel.back'),
              }, t('panel.back'))
            : h('button', {
                className: btnClass('ghost', 'sm'),
                onClick: openWorkbenchPanel,
              }, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                h(GearGlyph, { size: 14 }), t('panel.back'))),
        ),
        h('div', { className: 'dsh-magpie-view' }, h(InstallCard)),
      )
    }

    function Spinner({ small }) {
      return h('span', {
        'aria-hidden': true,
        className: 'dsh-magpie-spinner' + (small ? ' dsh-magpie-spinner--sm' : ''),
        style: { verticalAlign: '-3px', marginRight: '6px' },
      })
    }
    function DownloadProgress({ progress }) {
      const received = Number(progress?.received) || 0
      const total = Number(progress?.total) || 0
      const ratio = total > 0 ? Math.min(1, received / total) : null
      const mb = (n) => `${(n / 1048576).toFixed(1)} MB`
      const percent = ratio === null ? null : Math.round(ratio * 100)
      return h('div', { className: 'dsh-magpie-progress' },
        h('div', { className: 'dsh-magpie-progress__meta' },
          h('span', {}, t('card.downloading')),
          h('span', {}, ratio === null ? mb(received) : `${percent}%  ${mb(received)} / ${mb(total)}`),
        ),
        h('div', { className: 'dsh-magpie-progress__track' },
          h('div', {
            className: 'dsh-magpie-progress__fill' + (ratio === null ? ' dsh-magpie-progress__fill--indeterminate' : ''),
            style: ratio === null ? undefined : { width: `${ratio * 100}%` },
          }),
        ),
      )
    }

    const MAGPIE_CSS = `
/* ---- Button：对齐官方 Button primitive ---- */
.dsh-magpie-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:none;border-radius:var(--dsw-radius-md,6px);cursor:pointer;font:inherit;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent;padding:0 14px;transition:background .14s ease,border-color .14s ease}
.dsh-magpie-btn--md{height:36px}
.dsh-magpie-btn--sm{height:28px;font-size:12px;line-height:18px;padding:0 10px;border-radius:var(--dsw-radius-sm,5px)}
.dsh-magpie-btn--primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-on-color,var(--dsw-alias-bg-base)))}
@media(hover:hover){.dsh-magpie-btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}}
.dsh-magpie-btn--outline{border:.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));background:transparent}
@media(hover:hover){.dsh-magpie-btn--outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}}
.dsh-magpie-btn--ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.dsh-magpie-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-bg-layer-2))}
.dsh-magpie-btn:disabled{cursor:not-allowed;opacity:.4}
.dsh-magpie-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
/* DSH primitives 无独立 danger 变体：动作行用描边错误色，实心错误色仅留给确认框 */
.dsh-magpie-btn--danger{border:.5px solid var(--dsw-alias-state-error-primary);background:transparent;color:var(--dsw-alias-state-error-primary)}
@media(hover:hover){.dsh-magpie-btn--danger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}}
.dsh-magpie-btn--danger.dsh-magpie-btn--solid{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-label-on-color,var(--dsw-alias-bg-base)))}
@media(hover:hover){.dsh-magpie-btn--danger.dsh-magpie-btn--solid:hover:not(:disabled){filter:brightness(1.08)}}

/* ---- Input / Field：对齐官方 Input + ConfigField ---- */
.dsh-magpie-field{display:flex;flex-direction:column;gap:6px;font-size:13px}
.dsh-magpie-field__label{font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-magpie-field__input{box-sizing:border-box;width:100%;height:34px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,6px);outline:none;background:var(--dsw-alias-bg-layer-1);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-magpie-field__input::placeholder{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary))}
.dsh-magpie-field__input:focus{border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));box-shadow:inset 0 0 0 .5px var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-magpie-field__hint{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
@media(pointer:coarse){.dsh-magpie-field__input{font-size:16px}}


/* ---- Tag：对齐官方 Tag primitive ---- */
.dsh-magpie-tag{display:inline-flex;align-items:center;border-radius:999px;padding:1px 8px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap}
.dsh-magpie-tag[data-tone='neutral']{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dsh-magpie-tag[data-tone='outline']{border:.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));color:var(--dsw-alias-label-secondary)}
.dsh-magpie-tag[data-tone='success']{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-magpie-tag[data-tone='warning']{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary)}

/* ---- 已安装状态卡片：对齐官方 settings-card + Tag ---- */
.dsh-magpie-status{display:flex;align-items:flex-start;gap:12px;padding:14px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1))}
.dsh-magpie-status__check{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-magpie-status__body{display:flex;flex-direction:column;gap:7px;min-width:0;flex:1}
.dsh-magpie-status__head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-magpie-status__title{font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-magpie-status__meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-magpie-status__code{padding:1px 7px;border-radius:var(--dsw-radius-sm,5px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:18px}

/* ---- Notice：官方设置区提示条风格 ---- */
.dsh-magpie-notice{display:flex;align-items:flex-start;gap:8px;padding:9px 12px;border-radius:var(--dsw-radius-md,6px);font-size:12px;line-height:1.6}
.dsh-magpie-notice[data-tone='error']{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,var(--dsw-alias-bg-layer-1));border:.5px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 26%,transparent);color:var(--dsw-alias-state-error-primary)}
.dsh-magpie-notice[data-tone='warning']{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,var(--dsw-alias-bg-layer-1));border:.5px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 26%,transparent);color:var(--dsw-alias-state-warn-primary)}
.dsh-magpie-notice[data-tone='info']{background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
/* banner：置于 tone 规则之后并以复合选择器保证覆盖，视觉为分隔线式提示 */
.dsh-magpie-notice.dsh-magpie-notice--banner{border-radius:0;border-width:0 0 .5px}

/* ---- Section / 布局 ---- */
.dsh-magpie-workbench{display:flex;flex-direction:column;height:100%;width:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);animation:dsh-magpie-panel-in .2s cubic-bezier(.22,.61,.36,1) both}
/* 面板切换（工作台 ↔ 插件设置）是宿主卸载/挂载独立 main 面板，用柔和的
   淡入+轻微上移承接挂载瞬间，避免 iframe 重新出现时的生硬撕裂感。 */
@keyframes dsh-magpie-panel-in{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.dsh-magpie-workbench{animation:none}}
/* 面板工具栏：位于 iframe 上方，右对齐；复用官方 token 与细分隔线 */
.dsh-magpie-toolbar{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;min-height:36px;padding:4px 10px;border-bottom:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
/* 设置视图：在工作台内展开安装/配置卡片；跟随宿主背景与滚动 */
.dsh-magpie-view{flex:1;min-height:0;overflow-y:auto;padding:16px 20px;background:var(--dsw-alias-bg-base)}
.dsh-magpie-section{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary)}
.dsh-magpie-section__title{font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-magpie-section__desc{font-size:13px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-magpie-list{margin:6px 0 0;padding-left:18px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-divider{height:.5px;background:var(--dsw-alias-border-l2);margin:2px 0}
.dsh-magpie-muted{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}

/* ---- 原生设置页布局：对齐官方 GeneralSection / settings-form / WebSearchCard ---- */
/* 页面容器：居中、960px 上限、官方 page inset */
.nset-page{--nset-inset:clamp(24px,4vw,48px);box-sizing:border-box;display:flex;flex-direction:column;align-items:center;width:100%;height:100%;padding:0 var(--nset-inset) 48px;overflow-y:auto;color:var(--dsw-alias-label-primary)}
.nset-page>*{flex:none;width:100%;max-width:960px}
/* 区块：官方 section 节奏 28px / 段间 32px */
.nset-section{display:flex;flex-direction:column;gap:28px;width:100%;min-width:0;padding:8px 0}
.nset-section+.nset-section{margin-top:32px}
.nset-title{margin:0 0 -4px;font-size:18px;line-height:28px;font-weight:500;color:var(--dsw-alias-label-primary)}
.nset-desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.nset-group{display:flex;flex-direction:column;gap:10px;min-width:0}
.nset-group-title{margin:0;font-size:13px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary)}
/* 设置卡片：官方 settings-card 材质，radius-xl，内行 16px 节奏 + hairline 分隔 */
.nset-card{min-width:0;padding:0 16px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4));border-radius:var(--dsw-radius-xl,20px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2))}
.nset-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:16px 0}
.nset-row+.nset-row{border-top:.5px solid var(--dsw-alias-border-l2)}
.nset-row--stack{display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:12px}
.nset-row-text{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
.nset-row-title{font-size:14px;line-height:22px;font-weight:400;color:var(--dsw-alias-label-primary)}
.nset-row-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
/* 字段：官方 settings-form fields 规范 */
.nset-field{display:flex;flex-direction:column;gap:6px}
.nset-head{display:flex;align-items:center;gap:8px}
.nset-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.nset-input{box-sizing:border-box;width:100%;height:34px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary);outline:none}
.nset-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.nset-input:focus-visible{border-color:var(--dsw-alias-state-business-primary)}
.nset-input:disabled{color:var(--dsw-alias-label-tertiary)}
.nset-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
@media(pointer:coarse){.nset-input{font-size:16px}}
@media(max-width:767px){.nset-page{--nset-inset:20px}}

/* ---- 引擎状态面板：官方 token 的有层次状态卡（图标井 + 状态点 + 信息带） ---- */
.nstat{display:flex;flex-direction:column;gap:16px}
.nstat-main{display:flex;align-items:center;gap:14px}
.nstat-icon{position:relative;flex:none;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}
.nstat-icon[data-active='true']{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,var(--dsw-alias-bg-module-platform));color:var(--dsw-alias-state-success-primary)}
.nstat-text{display:flex;flex-direction:column;gap:3px;flex:1;min-width:0}
.nstat-name{font-size:14px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.nstat-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nstat-meta{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center}
.nstat-code{padding:1px 7px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:17px}
.nstat-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:1px;border-radius:var(--dsw-radius-md,12px);overflow:hidden;background:var(--dsw-alias-border-l2)}
.nstat-cell{display:flex;flex-direction:column;gap:3px;padding:10px 12px;background:var(--dsw-alias-bg-layer-3);min-width:0}
.nstat-cell-k{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.nstat-cell-v{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nstat-cell-v--mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px}

/* ---- Spinner：对齐官方 Spinner primitive ---- */
.dsh-magpie-spinner{display:inline-block;position:relative;flex:none;width:20px;height:20px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);animation:dsh-magpie-spin .8s linear infinite}
.dsh-magpie-spinner::after{content:"";position:absolute;inset:-2px;border-radius:50%;background:conic-gradient(var(--dsw-alias-brand-primary) 72deg,transparent 0);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 2px),#000 0);mask:radial-gradient(farthest-side,transparent calc(100% - 2px),#000 0)}
.dsh-magpie-spinner--sm{width:14px;height:14px;border-width:1.5px}
@keyframes dsh-magpie-spin{to{transform:rotate(360deg)}}

/* ---- Progress：DSH 无官方 primitive，采用官方 token 的细条样式 ---- */
.dsh-magpie-progress{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:var(--dsw-radius-md,6px);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2)}
.dsh-magpie-progress__meta{display:flex;justify-content:space-between;gap:12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-progress__track{height:6px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.dsh-magpie-progress__fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:width .25s ease}
.dsh-magpie-progress__fill--indeterminate{width:35%;animation:dsh-magpie-indeterminate 1.2s ease-in-out infinite}
@keyframes dsh-magpie-indeterminate{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}

/* ---- Modal：对齐官方 Modal primitive（卸载引擎确认）---- */
.dsh-magpie-modal-root{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px}
.dsh-magpie-modal-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.46));backdrop-filter:var(--dsw-mask-blur,blur(2px));animation:dsh-magpie-modal-in var(--ds-transition-duration,.16s) var(--ds-ease-in-out,ease)}
.dsh-magpie-modal{box-sizing:border-box;position:relative;z-index:1;display:flex;flex-direction:column;width:100%;max-width:420px;border-radius:var(--dsw-radius-panel,14px);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-2));box-shadow:var(--dsw-elevation-prominent,0 18px 48px rgba(0,0,0,.26));animation:dsh-magpie-modal-in var(--ds-transition-duration,.16s) var(--ds-ease-in-out,ease);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px}
.dsh-magpie-modal:focus{outline:none}
/* 标题与描述同属一个紧凑内容组；按钮区与内容区分隔（官方 Modal 分组规范） */
.dsh-magpie-modal__content{display:flex;flex-direction:column;gap:12px;padding:22px 24px 0}
.dsh-magpie-modal__header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.dsh-magpie-modal__title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsh-magpie-modal__close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin:-2px -4px 0 0;border:none;border-radius:var(--dsw-radius-sm,5px);background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary)}
@media(hover:hover){.dsh-magpie-modal__close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}}
.dsh-magpie-modal__desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsh-magpie-modal__footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:28px 24px 24px}
/* 危险确认按钮：与官方 dangerButton 一致，将 primary 填充覆盖为错误色 */
.dsh-magpie-modal__confirm{--dsw-alias-button-primary-fill:var(--dsw-alias-state-error-primary);--dsw-alias-button-primary-hover:var(--dsw-alias-state-error-primary)}
@keyframes dsh-magpie-modal-in{0%{opacity:0}100%{opacity:1}}

/* ---- Toast：对齐官方 Toast primitive（顶部居中浮层，宽度随内容）---- */
.dsh-magpie-toast{position:fixed;top:40px;left:50%;z-index:1100;pointer-events:none;display:flex;align-items:center;gap:10px;width:max-content;max-width:min(640px,calc(100vw - 48px));padding:12px 16px;border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-toast-bg,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-toast-label,var(--dsw-alias-label-primary));box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.18));font-size:14px;line-height:22px;transform:translateX(-50%);animation:dsh-magpie-toast-in .16s ease-out}
.dsh-magpie-toast[data-kind='error']{color:var(--dsw-alias-state-error-primary)}
.dsh-magpie-toast[data-kind='success']{color:var(--dsw-alias-state-success-primary)}
@keyframes dsh-magpie-toast-in{0%{opacity:0;transform:translate(-50%,-6px)}100%{opacity:1;transform:translate(-50%,0)}}

@media(prefers-reduced-motion:reduce){
  .dsh-magpie-modal-mask,.dsh-magpie-modal,.dsh-magpie-toast{animation:none}
  .dsh-magpie-spinner,.dsh-magpie-progress__fill--indeterminate{animation:none}
}
`

    function btnClass(...parts) {
      return ['dsh-magpie-btn', ...parts.filter(Boolean).map((p) => 'dsh-magpie-btn--' + p)].join(' ')
    }
    function Styles() {
      return h('style', {}, MAGPIE_CSS)
    }

    function TrashIcon({ size = 13 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto', color: 'var(--dsw-alias-state-error-primary)' },
      },
        h('path', { d: 'M3 6h18' }),
        h('path', { d: 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2' }),
        h('path', { d: 'M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6' }),
        h('path', { d: 'M10 11v6M14 11v6' }),
      )
    }

    function UninstallEngineDialog({ onCancel, onConfirm, busy }) {
      const cancelRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const onCancelRef = React.useRef(onCancel)
      onCancelRef.current = onCancel

      React.useEffect(() => {
        const previouslyFocused = document.activeElement
        cancelRef.current?.focus()
        return () => { try { previouslyFocused?.focus?.() } catch { } }
      }, [])

      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape' && !busy) { event.preventDefault(); onCancelRef.current(); return }
          if (event.key === 'Tab') {
            const items = panelRef.current?.querySelectorAll('button:not(:disabled)')
            if (!items || items.length === 0) { event.preventDefault(); panelRef.current?.focus(); return }
            const first = items[0]
            const last = items[items.length - 1]
            const active = document.activeElement
            // 边界环绕，外加焦点落在按钮集合之外（对话框外/body）时拉回对话框。
            if (event.shiftKey && (active === first || !panelRef.current?.contains(active))) {
              event.preventDefault(); last.focus()
            } else if (!event.shiftKey && (active === last || !panelRef.current?.contains(active))) {
              event.preventDefault(); first.focus()
            }
          }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [busy])

      return h('div', {
        className: 'dsh-magpie-modal-root',
        onClick: (event) => { if (event.target === event.currentTarget && !busy) onCancel() },
      },
        h('div', { className: 'dsh-magpie-modal-mask', 'aria-hidden': true, onClick: (event) => { if (!busy) onCancel() } }),
        h('div', {
          ref: panelRef,
          className: 'dsh-magpie-modal',
          role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': 'dsh-magpie-uninstall-engine-title',
          'aria-describedby': 'dsh-magpie-uninstall-engine-desc',
          tabIndex: -1,
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { className: 'dsh-magpie-modal__content' },
            h('div', { className: 'dsh-magpie-modal__header' },
              h('h2', { id: 'dsh-magpie-uninstall-engine-title', className: 'dsh-magpie-modal__title' }, t('dialog.title')),
              h('button', {
                type: 'button', className: 'dsh-magpie-modal__close', 'aria-label': t('dialog.close'),
                disabled: busy, onClick: onCancel,
              },
                h('svg', {
                  width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
                  'aria-hidden': true, style: { display: 'block' },
                },
                  h('path', { d: 'M6 6l12 12M18 6 6 18' }),
                ),
              ),
            ),
            h('p', { id: 'dsh-magpie-uninstall-engine-desc', className: 'dsh-magpie-modal__desc' },
              t('dialog.desc')),
          ),
          h('div', { className: 'dsh-magpie-modal__footer' },
            h('button', {
              ref: cancelRef, className: btnClass('outline', 'md'),
              disabled: busy, onClick: onCancel,
            }, t('dialog.cancel')),
            h('button', {
              className: btnClass('primary', 'md') + ' dsh-magpie-modal__confirm',
              disabled: busy, onClick: onConfirm,
            }, busy ? h('span', {}, h(Spinner, { small: true }), t('dialog.busy')) : t('dialog.confirm')),
          )
        )
      )
    }

    function CheckIcon() {
      return h('span', {
        'aria-hidden': true,
        className: 'dsh-magpie-status__check',
      },
        h('svg', {
          width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
          style: { display: 'block' },
        }, h('path', { d: 'M20 6 9 17l-5-5' })),
      )
    }

    function InstalledStatus({ info }) {
      const version = info.version || info.install?.lastResult?.tag || ''
      const running = info.engineState === 'ready'
      return h('div', { className: 'dsh-magpie-status' },
        h(CheckIcon),
        h('div', { className: 'dsh-magpie-status__body' },
          h('div', { className: 'dsh-magpie-status__head' },
            h('span', { className: 'dsh-magpie-status__title' }, t('card.installed')),
            h('span', {
              className: 'dsh-magpie-tag',
              'data-tone': running ? 'success' : 'neutral',
            }, running ? t('card.running') : t('card.idle')),
          ),
          h('div', { className: 'dsh-magpie-status__meta' },
            h('code', { className: 'dsh-magpie-status__code' }, info.binaryName || 'magpie'),
            version ? h('span', { className: 'dsh-magpie-tag', 'data-tone': 'outline' }, version) : null,
          ),
        ),
      )
    }

    function InstallCard() {
      const [info, setInfo] = React.useState(null)
      const [mirror, setMirror] = React.useState('')
      const [confirmUninstall, setConfirmUninstall] = React.useState(false)
      const [busy, setBusy] = React.useState('')
      const [toast, setToast] = React.useState(null)
      const toastTimer = React.useRef(null)
      const aliveRef = React.useRef(true)
      const refreshSeq = React.useRef(0)

      React.useEffect(() => {
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])

      function notify(kind, text) {
        if (!aliveRef.current) return
        setToast({ kind, text })
        if (toastTimer.current) clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), kind === 'error' ? 6000 : 3500)
      }
      React.useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current) }, [])

      function refresh(options = {}) {
        const { silent = false } = options
        const seq = ++refreshSeq.current
        return apiGet('/install/status').then((data) => {
          if (!aliveRef.current || seq !== refreshSeq.current) return null
          if (!data.ok) throw new Error(data.error || t('error.statusFailed'))
          setInfo(data)
          publishStatus(data, false)
          if (!silent) setMirror(data.settings?.mirror || '')
          if (!silent) notify('info', t('card.refreshDone'))
          return data
        }).catch((err) => {
          if (aliveRef.current && seq === refreshSeq.current && !silent) {
            notify('error', t('card.refreshFailed', { error: errText(err) }))
          }
          return null
        })
      }

      React.useEffect(() => {
        let alive = true
        apiGet('/install/status').then((data) => {
          if (!alive) return
          if (data.ok) {
            setInfo(data)
            setMirror(data.settings?.mirror || '')
          } else notify('error', data.error || t('error.statusFailed'))
        }).catch((err) => { if (alive) notify('error', errText(err)) })
        return () => { alive = false }
      }, [])

      React.useEffect(() => {
        if (!info?.install?.installing) return
        const timer = setInterval(() => { void refresh({ silent: true }) }, 1200)
        return () => clearInterval(timer)
      }, [info?.install?.installing])

      async function withAction(key, fn) {
        setBusy(key)
        try {
          await fn()
        } finally {
          setBusy('')
        }
      }

      async function onInstall() {
        await withAction('install', async () => {
          notify('info', t('card.installStarted'))
          try {
            const data = await apiPost('/install', {})
            if (!data.ok) throw new Error(data.error || t('error.installRequestFailed'))
            await refresh({ silent: true })
            await refreshStatus(() => aliveRef.current)
            notify('success', t('card.installSubmitted'))
          } catch (err) {
            notify('error', t('card.installFailed', { error: errText(err) }))
          }
        })
      }

      async function onSave() {
        await withAction('save', async () => {
          try {
            const data = await apiPost('/install/config', { mirror })
            if (!data.ok) throw new Error(data.error || t('error.saveFailed'))
            await refresh({ silent: true })
            notify('success', mirror ? t('card.mirrorSaved') : t('card.mirrorCleared'))
          } catch (err) {
            notify('error', t('card.mirrorSaveFailed', { error: errText(err) }))
          }
        })
      }

      async function onToggleEngine() {
        await withAction('engine', async () => {
          const stopping = info?.engineState === 'ready'
          const action = stopping ? 'stop' : 'start'
          notify('info', stopping ? t('card.stopping') : t('card.startingEngine'))
          publishTransient(stopping ? 'stopped' : 'starting')
          try {
            const data = await apiPost(`/${action}`, {})
            if (!data.ok) throw new Error(data.error || t(action === 'stop' ? 'error.stopFailed' : 'error.startFailed'))
            await refresh({ silent: true })
            notify('success', stopping ? t('card.stopped') : t('card.started'))
          } catch (err) {
            await refreshStatus(() => aliveRef.current)
            notify('error', (stopping ? t('card.stopFailed', { error: errText(err) }) : t('card.startFailed', { error: errText(err) })))
          }
        })
      }

      function onUninstallEngine() {
        setConfirmUninstall(true)
      }

      async function doUninstallEngine() {
        // 保持对话框挂载直到操作结算，使 busy 态的 Spinner/disabled/Escape 守卫真正生效。
        await withAction('uninstall-engine', async () => {
          notify('info', t('card.uninstalling'))
          try {
            const data = await apiPost('/uninstall-engine', {})
            if (!data.ok) throw new Error(data.error || t('error.uninstallFailed'))
            await refresh({ silent: true })
            await refreshStatus(() => aliveRef.current)
            notify('success', t('card.uninstalled'))
          } catch (err) {
            notify('error', t('card.uninstallFailed', { error: errText(err) }))
          } finally {
            setConfirmUninstall(false)
          }
        })
      }

      const btnContent = (key, text) => busy === key ? h('span', {}, h(Spinner, { small: true }), text) : text
      // Leading icon for action buttons: official DSH icons where they exist
      // (download / trash / check), and the power glyph for start/stop.
      const btnIcon = (kind, size = 16) => {
        if (kind === 'download') return UI.icons.download ? h(UI.icons.download, { size }) : null
        if (kind === 'trash') return UI.icons.trash ? h(UI.icons.trash, { size }) : h(TrashIcon, { size: size - 2 })
        if (kind === 'check') return UI.icons.check ? h(UI.icons.check, { size }) : null
        if (kind === 'power') return h(PowerGlyph, { size })
        return null
      }
      const btnLabel = (kind, content) => h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
        btnIcon(kind),
        content,
      )
      const dim = (key) => (busy && busy !== key ? { opacity: 0.4 } : undefined)
      const statusTag = (tone, text) => UI.Tag
        ? h(UI.Tag, { tone }, text)
        : h('span', { className: 'dsh-magpie-tag', 'data-tone': tone }, text)

      const installed = Boolean(info?.installed)
      const installing = Boolean(info?.install?.installing)
      const progress = info?.install?.progress
      const version = info?.version || info?.install?.lastResult?.tag || ''
      const engineState = info?.engineState || 'stopped'
      const running = installed && engineState === 'ready'
      const gatewayHost = (() => {
        try { return info?.gatewayUrl ? new URL(info.gatewayUrl).host : '' } catch { return '' }
      })()
      const statusTone = running ? 'success' : engineState === 'error' ? 'danger' : installing ? 'info' : 'neutral'
      const statusLabel = running
        ? t('status.ready')
        : engineState === 'error'
          ? t('status.error')
          : installing
            ? t('status.installing')
            : t('status.stopped')

      return h(
        'div',
        { className: 'nset-page' },
        h(Styles),

        h('div', { className: 'nset-section' },
          h('h2', { className: 'nset-title' }, t('card.title')),
        ),

        // 引擎状态分组
        h('div', { className: 'nset-section' },
          h('div', { className: 'nset-group' },
            h('h3', { className: 'nset-group-title' }, t('card.statusTitle')),
            h('div', { className: 'nset-card' },
              h('div', { className: 'nset-row' },
                h('div', { className: 'nstat' , style: { width: '100%' } },
                  h('div', { className: 'nstat-main' },
                    h('span', { className: 'nstat-icon', 'data-active': running ? 'true' : 'false' },
                      h(MagpieLogo, { size: 24 }),
                    ),
                    h('div', { className: 'nstat-text' },
                      h('span', { className: 'nstat-name' }, t('card.engineName')),
                      h('span', { className: 'nstat-sub' },
                        installed ? t('card.engineDesc') : t('card.notInstalledShort')),
                      h('span', { className: 'nstat-meta' },
                        h('code', { className: 'nstat-code' }, info?.binaryName || 'magpie'),
                        version ? statusTag('outline', version) : null,
                      ),
                    ),
                    statusTag(statusTone, statusLabel),
                  ),
                  h('div', { className: 'nstat-strip' },
                    h('div', { className: 'nstat-cell' },
                      h('span', { className: 'nstat-cell-k' }, t('card.metaVersion')),
                      h('span', { className: 'nstat-cell-v nstat-cell-v--mono' }, version || '—'),
                    ),
                    h('div', { className: 'nstat-cell' },
                      h('span', { className: 'nstat-cell-k' }, t('card.metaGateway')),
                      h('span', { className: 'nstat-cell-v nstat-cell-v--mono' }, gatewayHost || '—'),
                    ),
                    h('div', { className: 'nstat-cell' },
                      h('span', { className: 'nstat-cell-k' }, t('card.metaIntegration')),
                      h('span', { className: 'nstat-cell-v' }, t('card.metaIntegrationValue')),
                    ),
                  ),
                ),
              ),
              info?.detection?.hasDuplicate
                ? h('div', { className: 'nset-row nset-row--stack' },
                    h('div', { className: 'dsh-magpie-notice', 'data-tone': 'warning' },
                      h('div', {}, t('card.duplicateTitle')),
                      h('ul', { className: 'dsh-magpie-list' },
                        info.detection.duplicates.map((d, i) =>
                          h('li', { key: i }, `${d.name}${d.detail ? ` — ${d.detail}` : ''}${d.path ? ` (${d.path})` : ''}`)
                        )
                      )
                    )
                  )
                : null,
              info?.install?.error
                ? h('div', { className: 'nset-row nset-row--stack' },
                    h('div', { className: 'dsh-magpie-notice', 'data-tone': 'error' }, t('card.lastInstallFailed', { error: info.install.error }))
                  )
                : null,
              installing
                ? h('div', { className: 'nset-row nset-row--stack' }, h(DownloadProgress, { progress }))
                : null,
            ),
          ),
        ),

        // GitHub 镜像分组
        h('div', { className: 'nset-section' },
          h('div', { className: 'nset-group' },
            h('h3', { className: 'nset-group-title' }, t('card.mirrorLabel')),
            h('div', { className: 'nset-card' },
              h('div', { className: 'nset-row nset-row--stack' },
                h('div', { className: 'nset-head' },
                  h('label', { className: 'nset-label' }, t('card.mirrorLabel')),
                  (info?.settings?.mirror)
                    ? statusTag('success', t('card.mirrorActive'))
                    : null,
                ),
                h('input', {
                  type: 'text',
                  className: 'nset-input',
                  value: mirror,
                  placeholder: t('card.mirrorPlaceholder'),
                  onChange: (e) => setMirror(e.target.value),
                  onKeyDown: (e) => { if (e.key === 'Enter' && !busy) void onSave() },
                }),
                h('p', { className: 'nset-hint' }, t('card.mirrorHint')),
              ),
              h('div', { className: 'nset-row' },
                h('div', { className: 'nset-row-text' },
                  h('span', { className: 'nset-row-desc' }, t('card.mirrorSaveHint')),
                ),
                h('button', {
                  className: btnClass('outline', 'md'),
                  style: dim('save'), disabled: Boolean(busy), onClick: onSave,
                }, btnLabel('check', btnContent('save', t('card.save')))),
              ),
            ),
          ),
        ),

        // 引擎操作分组
        h('div', { className: 'nset-section' },
          h('div', { className: 'nset-group' },
            h('h3', { className: 'nset-group-title' }, t('card.actionsTitle')),
            h('div', { className: 'nset-card' },
              h('div', { className: 'nset-row' },
                h('div', { className: 'nset-row-text' },
                  h('span', { className: 'nset-row-title' }, t('card.install')),
                  h('span', { className: 'nset-row-desc' }, t('card.installHint')),
                ),
                h('button', {
                  className: btnClass('primary', 'md'),
                  style: dim('install'), disabled: Boolean(busy) || installing || installed, onClick: onInstall,
                  title: installed ? t('card.installDisabled') : undefined,
                }, btnLabel('download', btnContent('install', installing ? t('card.installing') : t('card.install')))),
              ),
              h('div', { className: 'nset-row' },
                h('div', { className: 'nset-row-text' },
                  h('span', { className: 'nset-row-title' }, t('card.toggleEngine')),
                  h('span', { className: 'nset-row-desc' }, t('card.toggleEngineHint')),
                ),
                h('button', {
                  className: btnClass('outline', 'md'),
                  style: dim('engine'), disabled: Boolean(busy) || !installed, onClick: onToggleEngine,
                }, btnLabel('power', btnContent('engine', info?.engineState === 'ready' ? t('card.stop') : t('card.start')))),
              ),
              h('div', { className: 'nset-row' },
                h('div', { className: 'nset-row-text' },
                  h('span', { className: 'nset-row-title' }, t('card.uninstall')),
                  h('span', { className: 'nset-row-desc' }, t('card.uninstallHint')),
                ),
                h('button', {
                  className: btnClass('outline', 'md', 'danger'),
                  style: dim('uninstall-engine'), disabled: Boolean(busy) || !installed,
                  'aria-label': t('card.uninstall'), onClick: onUninstallEngine,
                }, btnLabel('trash', btnContent('uninstall-engine', t('card.uninstall')))),
              ),
            ),
          ),
        ),

        toast
          ? h('div', {
              role: 'status',
              className: 'dsh-magpie-toast',
              'data-kind': toast.kind === 'error' ? 'error' : toast.kind === 'success' ? 'success' : 'info',
            }, toast.text)
          : null,
        confirmUninstall
          ? h(UninstallEngineDialog, {
              onCancel: () => setConfirmUninstall(false),
              onConfirm: doUninstallEngine,
              busy: busy === 'uninstall-engine',
            })
          : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'theme', 'layout'],
      apply(ctx) {
        layout = ctx.layout || null
        ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-magpie: dictionaries')
        t = ctx.locale.bind(LOCALE_NS)

        publishAppearance(ctx, { theme: readTheme(ctx), locale: readLocale(ctx) })
        ctx.effect(() => ctx.on('theme/change', (snapshot) => {
          publishAppearance(ctx, { theme: snapshot?.active?.colorScheme ?? null })
        }), 'dsh-magpie: theme bridge')
        ctx.effect(() => ctx.on('locale/change', (snapshot) => {
          publishAppearance(ctx, { locale: typeof snapshot?.active === 'string' ? snapshot.active : null })
        }), 'dsh-magpie: locale bridge')
        ctx.effect(() => {
          const onMessage = (event) => {
            if (!frameWindows.has(event.source)) return
            const data = event.data
            if (!data || data.channel !== `${BRIDGE_CHANNEL}:ready`) return
            publishAppearance(ctx, {})
          }
          window.addEventListener('message', onMessage)
          return () => window.removeEventListener('message', onMessage)
        }, 'dsh-magpie: iframe appearance handshake')

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 8, label: () => t('panel.title') },
            StatusAwareIcon,
          ),
        )
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            { name: 'main', key: PANEL_ID },
            WorkbenchPanel,
          ),
        )
        // Engine settings is an independent main panel but has no sidebar
        // entry; it is reached only via the workbench toolbar gear, which
        // calls layout.selectPanel(SETTINGS_PANEL_ID).
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            { name: 'main', key: SETTINGS_PANEL_ID },
            SettingsPanel,
          ),
        )
      },
    }
  },
})
