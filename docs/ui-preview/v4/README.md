# 界面方案（第四版）

静态设计图，程序代码没有改动。会话、额度和模型是演示数据。

- `*.png`：设计图，文件名里的数字是窗口宽度
- `html/`：对应的静态网页，下载后可以直接打开量尺寸；颜色和间距都在 `html/design.css`
- `icons/`：新图标的 SVG，来自 Phosphor 2.1.1（MIT）

## 主页面

![主页面](main-1440-light.png)

![侧栏收起](main-folded-1440-light.png)

![新会话](new-1440-light.png)

![待批准](approval-1440-light.png)

![多个标签](tabs-1440-light.png)

## 右侧工具

![打开工具](tools-1440-light.png)

![文件](tools-files-1440-light.png)

![Git](tools-git-1440-light.png)

## 收起来的内容

![菜单](menus-1440-light.png)

## 图标

![图标对照](icons-1440-light.png)

## 设置

![模型](settings-models-1440-light.png)

![智能体](settings-agents-1440-light.png)

![系统](settings-system-1440-light.png)

![外观与语言](settings-appearance-1440-light.png)

## 深色

![主页面](main-1440-dark.png)

![工具](tools-1440-dark.png)

![模型](settings-models-1440-dark.png)

## 最小窗口 900×600

![主页面](main-900-light.png)

![工具](tools-900-light.png)

---

# 改动说明

## 从哪里改

`vendor/` 不进 Git，直接改里面的文件会丢。界面补丁写在 `scripts/patch-ui.mjs`，自己的组件在 `src/extras/` 和 `src/worklog/`。下面的函数名是打包后的短名，只对当前这份 `vendor/` 有效，换版本后按 `data-*` 属性重新找。

## 1. 用量条

保留现有内容、顺序、点击弹窗和变色规则：5h/7d 是剩余额度，剩 35% 以下变黄，15% 以下变红。只微调外观：

- 高 24px，圆角 7px，进度条 24×4px
- 数字用等宽字体，标签用正文字体
- 输入区窄于 560px 时，隐藏速度和缓存；窄于 380px 时，再隐藏进度条

位置：`patch-ui.mjs` 里的 `kitsune-foot-*`、`kitsune-lq-*`、`kitsune-hud-*`。

## 2. 右侧工具

右侧图标栏整条去掉，换成右上角一个按钮。点开后面板宽 400px；窗口窄于 1100px 时宽 380px，并收起左侧栏。面板没有打开任何工具时显示开始页。

| 现在的入口 | 去向 |
| --- | --- |
| 文件 `ws-files` | 工具：文件（Ctrl Shift E） |
| Git `ws-changes` | 工具：Git，没有仓库时不显示 |
| 终端 | 工具：终端（Ctrl Shift `） |
| 浏览器 `browser` | 工具：浏览器 |
| 产物 `ws-artifacts` | 更多工具，没有产物时不显示 |
| 记忆 | 更多工具 |
| 屏幕 `screen`、网页 `pages`、语音 `talk` | 更多工具，沿用现在的显示条件 |
| 全景 `map` | 删除 |
| 外观 | 删除，只留 设置 → 外观与语言 |

- 全景：`desktop-app-*.js` 里的按钮 `t_`、面板和命令 `e_`（`messenger.board`）一起删。
- 外观按钮：`desktop-app-*.js` 里的 `Aq`，左右两处 `foot` 都用到它。

## 3. 主页面

- 左侧栏宽 256px，只留新会话、搜索、等你处理、工作区、更多、设置。可以整条收起（Ctrl B）。
- 工作日志、工作区、插件、协同调度收进“更多”。
- 左侧“文件”收进右侧的文件工具，分成工作区、最近、收藏、文档。分组、回收站、新建和上传放进文件工具的三点菜单，这个菜单没有画。
- “等你处理”只放待批准和失败的会话。有新结果的会话留在自己的工作区里，标题前加空心圆点。
- 工作区右侧的加号和三个点，鼠标移上去才出现。
- 输入框只留加号、智能体和模型、权限、发送。协同和展开收进加号；账号和推理强度收进智能体菜单。
- 只有一个会话时顶栏显示标题，两个以上才显示标签。
- 顶栏高 44px。`electron/ipc.ts` 的 `buildTitleBarOverlay` 要改成同样的底色：浅色 `#ffffff`，深色 `#22211f`。

## 4. 图标

统一用 `icons/` 里的 SVG，颜色跟随文字。侧栏和菜单 16px，工具开始页 18px，小箭头 12px。三个点用 bold，停止用 fill，其余用 regular。智能体的品牌标志不换；Codex、Kimi、Grok 的黑色标志在深色下反色。

## 5. 设置里的说明文字

规则：删掉标题下面的解释，保留状态、数值和报错。中、英、日三种语言一起删。

| 文字 | 位置 |
| --- | --- |
| 按账号将已登录模型… | `scripts/patch-ui.mjs`、`src/extras/ModelShareModal.tsx` |
| 注：Antigravity 使用专属 OAuth… | `src/extras/ModelShareModal.tsx` |
| 请先在「设置 → 智能体」… | `src/extras/ModelShareModal.tsx` |
| 将已启用插件包管理的本地账号池… | `src/extras/PluginPackPanel.tsx` |
| 启动后静默检查…、下载缓慢时可填写…、新对话自动生成…、关闭后不再后台生成… | `src/extras/SystemExtras.tsx` |
| 填地址和 API key…、从已接入的供应商导入…、在本机运行开源模型…、供应商和模型带到另一台…、尚未保存任何账号… | `locked-section-*.js` |
| 扫描会用这个 key…、本机模型网关…、其他 OpenAI 兼容端点、新会话默认使用的智能体、智能体空闲时自动升级 | `triage-pending-*.js` |
| 各智能体的介绍 | `triage-pending-*.js`，如 `config.agentAdvantageClaude` |
| 工作区内读写与安全命令… | `scripts/patch-ui.mjs` |
| `system.modelFallbackHint`、`preventDisplaySleepHint`、`ecoModeHint`、`restartContinueHint`、`storageHint`、`concurrentTurnsHint`、`accountUsageProbeHint` | `triage-pending-*.js` |
| 出网与代理设置、自动跟随 Windows… | `back-link-*.js` |
| `appearance.shell.note`、`appearance.notifySound.note`、`appearance.notifyLevel.note`、`closeAction.quitDesc` | `file-shell-*.js` |

供应商的接口地址不在列表里显示，点“编辑”再看。

## 颜色

| 用途 | 浅色 | 深色 |
| --- | --- | --- |
| 侧栏 | `#f8f7f4` | `#1a1918` |
| 主画布 | `#ffffff` | `#22211f` |
| 代码、消息底色 | `#f6f5f2` | `#2a2926` |
| 选中 | `#ebe8e2` | `#353330` |
| 正文 | `#1f1e1c` | `#eeebe5` |
| 次要文字 | `#67635c` | `#a8a399` |
| 主按钮 | `#b9562f` | `#d97a52` |

圆角：行 7px，按钮 8px，代码块 10px，卡片 12px，输入框和设置窗口 14px。

## 还没画

设置里的插件、用量、网络；工作日志、工作区、插件、协同调度的整页；终端和浏览器打开后的样子；多窗格并排。工作日志和插件页可以先参考 `../v3/`。
