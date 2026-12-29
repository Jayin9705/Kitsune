# Kitsune

纯本地优先的开源多智能体 AI 桌面工作台（Electron + React 18 + Vite 6 + TypeScript），完全运行在本机回环地址 `127.0.0.1` 上。

- **开源协议**：MIT License（Copyright (c) 2026 jay）
- **纯本地运行**：所有会话、智能体配置与状态均保存在本地目录 `.kitsune-data/home`
- **无云端依赖**：内置本地网络守卫（`webRequest.onBeforeRequest` + 导航/外链拦截），无云端账号体系、无遥测上报

---

## 目录结构

```text
Kitsune/
├─ assets/                    图标等静态资源
├─ public/                    Vite 静态目录
├─ electron/                  Electron 主进程与安全桥接（TypeScript）
│  ├─ main.ts                 窗口、菜单、单实例、本地网络守卫、后端拉起
│  ├─ preload.ts              contextBridge 暴露受控 window.jay API
│  ├─ backend.ts              本地后端守护进程：启动 / 健康检查 / 令牌 / 重启
│  ├─ ipc.ts                  IPC handler 与安全兜底 stub
│  ├─ chat.ts                 本地文件式协作层读写（rooms / jsonl / spool 原子写）
│  ├─ agents.ts               本地智能体目录读取与运行时资源探测
│  ├─ updater.ts              GitHub Releases 便携版检查与校验更新器
│  ├─ settings.ts             shell.json（主题 / 端口 / 界面模式 / 退出行为）
│  └─ paths.ts                .kitsune-data/home 布局与本地 portable.key
├─ server/                    本地扩展服务模块（Work Log / 模型共享 / Agent Dispatch / 插件面板）
├─ kitsune-agent/             内置默认 kitsune 智能体 CLI（纯 Node.js）
├─ shared/
│  ├─ network-guard.ts        本地网络守卫 URL 拦截规则
│  ├─ channels.ts             核心 IPC 通道常量
│  ├─ all-channels.ts         完整工作台 IPC 通道清单（222 项 / 33 个域）
│  ├─ agents.json             本地 CLI / 桌面智能体描述符
│  └─ types.ts                跨进程共享 TypeScript 类型
├─ src/                       React 18 + Vite 控制台界面与扩展面板
├─ scripts/                   构建、运行时获取、净化与冒烟检测脚本
├─ index.html
├─ package.json
├─ tsconfig.json / tsconfig.node.json
├─ vite.config.ts
├─ LICENSE
└─ README.md
```

---

## 快速开始

仓库默认不将大体积预编译运行时二进制（`vendor/`）提交到 Git。首次克隆源码后，先运行 `npm run fetch:vendor` 获取本地运行时资源（自动优先使用本机便携包，找不到时自动从 GitHub Releases 下载并做 SHA-256 校验，同时完成后端与内置智能体同步）。

```bash
# 1) 安装依赖
npm install

# 2) 获取本地运行时资源（自动从 GitHub Releases 下载并校验，或指定本地便携版）
npm run fetch:vendor
# 如已有已解压便携版目录或发布压缩包，也可离线导入：
# node scripts/fetch-vendor.mjs --from <便携版目录或zip路径>
# 或通过环境变量：KITSUNE_VENDOR_SOURCE=<便携版目录或zip路径> npm run fetch:vendor

# 3) 构建全部目标（渲染层 / Electron 主进程 / 内置 kitsune 智能体 / 本地后端）
npm run build

# 4) 无头冒烟检查（验证本地后端健康检查与令牌鉴权）
npm run smoke

# 5) 启动桌面应用
npm start
```

其他常用命令：

```bash
npm run dev                  # Vite HMR + Electron 开发模式
npm run start:original       # 启动完整工作台界面（使用本地 vendor/renderer）
npm run fetch:vendor         # 拉取/同步 vendor/ 运行时（支持 --from / --remote / --mirror / --purify / --no-sync）
npm run purify:vendor        # 执行可重复的本地运行时净化与工作台 UI 补丁（server + renderer + ui）
npm run build:renderer       # 单独构建控制台渲染层（Vite）
npm run build:electron       # 单独构建 Electron 主进程与 preload
npm run build:kitsune-agent  # 单独构建内置 kitsune 智能体 CLI
npm run build:server         # 单独打包 worklog.cjs 并同步 dist-server/
npm run build:portable       # 打包 Windows x64 便携版与增量更新包（含清洁度与内容卫生门禁）
npm run typecheck            # TypeScript 类型检查（renderer + electron）
npm run smoke:ui             # 有头启动冒烟自检
```

> **Windows PowerShell 提示**：如果执行策略拦截 `npm.ps1`，请使用 `npm.cmd`；如果终端环境变量中设置了 `ELECTRON_RUN_AS_NODE`，请在启动 Electron 前先移除（`Remove-Item Env:ELECTRON_RUN_AS_NODE`）。如需通过镜像加速下载 GitHub Release，可设置环境变量 `KITSUNE_GITHUB_MIRROR`。

---

## 本地运行时与安全设计

### 启动流程

```text
electron .
 └─ dist-electron/main.cjs
    1. 初始化 .kitsune-data/home（setting.json / portable.key / run / internal-ports / logs）
    2. 安装本地网络守卫（defaultSession、persist:jay-browser 及所有后续 session / webContents）
    3. 选择本机回环端口（默认 4970，可通过 KITSUNE_PORT 或设置页覆盖）
    4. 拉起本地后端进程，仅监听 127.0.0.1，轮询 /api/health 并读取 <home>/run/local-<port>.token
    5. 加载本地界面并通过 IPC 同步后端状态
```

### 隐私与仓库卫生

- **本地网络守卫**：`shared/network-guard.ts` 与 `electron/main.ts` 在 Chromium `webRequest.onBeforeRequest`、`setWindowOpenHandler`、`will-navigate`、`will-redirect` 以及 `shell.openExternal` 多层强制拦截非本地云端/遥测/邮件链接。
- **敏感数据隔离**：`.gitignore` 默认忽略 `accounts/`、`cli-tools/`、`.kitsune-data/`、`vendor/`、`tests/`、`dist/`、`dist-electron/`、`dist-server/`、`release/`、`acc.json`、`*credentials*.json`、`*secret*`、`auth.json`、`tokens.json`、`*cookie*`、`*.key`、`*.token`、`*.pem`、`*.p12`、`*.pfx`、`*.crt`、`.env*`、`*.log`、`*.asar`、`*.zip`、`smoke-window-*.png` 与 `node_modules/`，防止个人凭据和运行状态被提交到 Git。
- **打包安全门禁**：`scripts/build-portable-win.mjs` 在生成便携版和更新包前会强制校验文件黑名单、零个人路径、零敏感凭据与清洁 `vendor/manifest.json`。
- **自定义状态目录**：可通过环境变量 `KITSUNE_STATE_ROOT` 指定独立的数据目录。

---

## 故障排查

| 现象 | 处理方式 |
|---|---|
| 提示 `missing ...\vendor\server-main.cjs` | 先执行 `npm run fetch:vendor` 自动拉取或导入本地运行时，再执行 `npm run build` |
| 界面显示“后端未就绪” | 检查 `.kitsune-data/home/logs/rebuilt-backend.log`，或通过菜单「后端 → 重启后端」重试 |
| 默认端口 4970 被占用 | 设置 `KITSUNE_PORT=5010` 启动，或在「设置」页修改端口后重启后端 |
| 启动 Electron 报错 `Cannot read properties of undefined (reading 'isPackaged')` | 当前 shell 环境变量包含 `ELECTRON_RUN_AS_NODE=1`，清除该变量后再启动 |
| PowerShell 无法运行 `npm` | 改用 `npm.cmd` |

---

## License

MIT License — Copyright (c) 2026 jay. 详见 [LICENSE](./LICENSE)。
