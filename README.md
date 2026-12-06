# Kitsune

纯本地优先的开源多智能体 AI 桌面工作台（Electron + React 18 + Vite 6 + TypeScript），完全运行在本机回环地址 `127.0.0.1` 上。

- **开源协议**：MIT License（Copyright (c) 2026 jay）
- **纯本地运行**：所有会话、智能体配置与状态均保存在本地目录 `.kitsune-data/home`
- **无云端依赖**：内置本地网络守卫（`webRequest.onBeforeRequest` + 导航/外链拦截），无云端账号体系、无遥测上报、无自动更新拉取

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
│  ├─ settings.ts             shell.json（主题 / 端口 / 界面模式 / 退出行为）
│  └─ paths.ts                .kitsune-data/home 布局与本地 portable.key
├─ shared/
│  ├─ network-guard.ts        本地网络守卫 URL 拦截规则
│  ├─ channels.ts             核心 IPC 通道常量
│  ├─ all-channels.ts         完整工作台 IPC 通道清单（222 项 / 33 个域）
│  ├─ agents.json             15 个本地 CLI / 桌面智能体描述符
│  └─ types.ts                跨进程共享 TypeScript 类型
├─ src/                       React 18 + Vite 控制台界面（概览 / 会话 / 智能体 / 工作台 / 设置 / 关于）
├─ scripts/                   构建、开发与冒烟检测脚本
├─ tests/                     Vitest 单元测试套件
├─ index.html
├─ package.json
├─ tsconfig.json / tsconfig.node.json
├─ vite.config.ts / vitest.config.ts
├─ LICENSE
└─ README.md
```

---

## 快速开始

```bash
# 1) 安装依赖
npm install

# 2) 构建渲染层与 Electron 主进程
npm run build:renderer
npm run build:electron

# 3) 启动桌面应用（控制台界面）
npm start
```

其他常用命令：

```bash
npm run dev              # Vite HMR + Electron 开发模式
npm run start:original   # 启动完整工作台界面（需本地 vendor/renderer 就位）
npm run purify:vendor    # 执行可重复的本地运行时净化与工作台 UI 补丁（server + renderer + ui）
npm run typecheck        # TypeScript 类型检查（renderer + electron）
npm test                 # 运行 Vitest 单元测试
npm run smoke            # 无头后端健康检查
npm run smoke:ui         # 有头启动冒烟自检
```

> **Windows PowerShell 提示**：如果执行策略拦截 `npm.ps1`，请使用 `npm.cmd`；如果终端环境变量中设置了 `ELECTRON_RUN_AS_NODE`，请在启动 Electron 前先移除（`Remove-Item Env:ELECTRON_RUN_AS_NODE`）。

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
- **敏感数据隔离**：`.gitignore` 默认忽略 `accounts/`、`cli-tools/`、`.kitsune-data/`、`vendor/`、`dist/`、`dist-electron/`、`dist-server/`、`*.key`、`*.token`、`*.log`、`smoke-window-*.png` 与 `node_modules/`，防止个人凭据和运行状态被提交到 Git。
- **自定义状态目录**：可通过环境变量 `KITSUNE_STATE_ROOT` 指定独立的数据目录。

---

## 故障排查

| 现象 | 处理方式 |
|---|---|
| 界面显示“后端未就绪” | 检查 `.kitsune-data/home/logs/rebuilt-backend.log`，或通过菜单「后端 → 重启后端」重试 |
| 默认端口 4970 被占用 | 设置 `KITSUNE_PORT=5010` 启动，或在「设置」页修改端口后重启后端 |
| 启动 Electron 报错 `Cannot read properties of undefined (reading 'isPackaged')` | 当前 shell 环境变量包含 `ELECTRON_RUN_AS_NODE=1`，清除该变量后再启动 |
| PowerShell 无法运行 `npm` | 改用 `npm.cmd` |

---

## License

MIT License — Copyright (c) 2026 jay. 详见 [LICENSE](./LICENSE)。
