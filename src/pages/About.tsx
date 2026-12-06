import { hasBridge } from '@/lib/bridge';
import { Badge, Card, KV } from '@/components/Card';

const TREE = `Kitsune/
├─ electron/                 Electron 主进程（ts → dist-electron/main.cjs）
│  ├─ main.ts                窗口、菜单、本地网络守卫、应用生命周期
│  ├─ backend.ts             本地后端进程拉起 / 健康检查 / 令牌读取 / 重启
│  ├─ agents.ts              智能体目录读取 + 运行时资源检测
│  ├─ chat.ts                本地 chat/rooms 读取与 spool/{tmp,new} 原子写入
│  ├─ ipc.ts                 IPC handler 注册与安全兜底 stub
│  ├─ paths.ts               状态目录 / 运行时目录 / 本地 portable.key
│  ├─ preload.ts             contextBridge 暴露受控 window.jay API
│  └─ settings.ts            shell.json（theme / ui / port / keepBackendOnQuit）
├─ shared/
│  ├─ network-guard.ts       本地白名单网络守卫规则
│  ├─ types.ts               跨进程共享 TypeScript 类型
│  ├─ channels.ts            核心 IPC 通道常量
│  ├─ all-channels.ts        工作台 IPC 通道全表（222 项 / 33 个域）
│  └─ agents.json            15 个本地 CLI / 桌面智能体描述符
├─ src/                      React 18 控制台界面（Vite 6 + TypeScript strict）
│  ├─ App.tsx                外壳：顶部状态条 + 左侧导航 + 内容区
│  ├─ components/            StatusBar / Sidebar / Card / LogViewer
│  ├─ pages/                 Overview / Chat / Agents / OriginalUI / Settings / About
│  ├─ lib/                   bridge.ts（window.jay 安全包装）· format.ts
│  └─ styles.css             全部样式（暗色 + [data-theme='light'] 覆盖）
└─ dist/                     Vite 构建产物（base './'，支持 file:// 本地加载）`;

export function About() {
  return (
    <div className="stack">
      <Card
        title="Kitsune · 本地开源多智能体工作台"
        subtitle="纯本地运行 · MIT License · Author: jay"
        actions={<Badge tone="gold">MIT · local</Badge>}
      >
        <p className="prose">
          Kitsune 是一个纯本地优先的开源多智能体桌面工作台，基于 Electron、React 18、Vite 6 与 TypeScript
          构建。所有会话日志、智能体配置与运行状态均保存在本机目录中，后端仅监听本机回环地址
          <code className="mono"> 127.0.0.1 </code>
          ，不依赖云端服务、不上传遥测数据。
        </p>
        <KV
          columns={2}
          rows={[
            { k: '作者', v: <span className="mono">jay</span> },
            { k: '开源协议', v: <span className="mono">MIT License</span> },
            { k: '版本', v: <span className="mono">0.0.867</span> },
            { k: '默认本地端口', v: <span className="mono">4970（127.0.0.1）</span> },
            {
              k: 'window.jay',
              v: hasBridge ? <Badge tone="ok">preload 已注入</Badge> : <Badge tone="warn">no bridge · mock</Badge>,
            },
            { k: '渲染技术栈', v: 'React 18 · Vite 6 · TypeScript 5.7' },
            { k: '网络策略', v: <span className="mono">仅本地资源与 loopback 白名单</span> },
            { k: '智能体目录', v: '15 个本地可调用 agent（14 个 LLM CLI + gui）' },
            { k: '本地存储协议', v: <span className="mono">文件式 append-only JSONL + spool 原子写</span> },
          ]}
        />
      </Card>

      <Card title="三层本地架构" subtitle="职责清晰的桌面端分层设计">
        <ol className="prose prose--list">
          <li>
            <b>Electron 主进程</b>：负责窗口、菜单、本地网络白名单守卫与本地后端进程管理。启动后端后从
            <code className="mono"> run/local-&lt;port&gt;.token </code>
            读取本地令牌，并通过 <code className="mono">jay:server:status</code> 同步运行状态。
          </li>
          <li>
            <b>本地回环后端</b>：监听 <code className="mono">127.0.0.1</code>，提供本地 HTTP 与 WebSocket
            服务，负责管理本地会话、房间事件流与 CLI 智能体调度。
          </li>
          <li>
            <b>沙盒渲染层</b>：通过受控的 <code className="mono">window.jay</code> 预加载桥接与主进程通信，
            默认隔离 Node 权限并启用严格的本地网络白名单。
          </li>
        </ol>
      </Card>

      <Card title="本地文件式 chat 协议" subtitle="纯文件持久化，方便审计与备份">
        <pre className="codeblock mono">{`chat/rooms/<room>/log/<firstSeq>.jsonl   仅追加事件日志，一行一个 JSON（ChatEvent）
chat/rooms/<room>/room.json              派生快照（roomKind / title）
chat/spool/{tmp,new,bad}/                原子写入队列
  写：tmp/<id>.json → rename → new/<id>.json（原子改名，由本地后端消费落盘）
  读：只信任完整事件行；最新分段末行可能仍在写入中`}</pre>
        <p className="prose">
          在控制台发送消息时，主进程会将事件写入 <code className="mono">spool/new</code>，随后由本地后端消费并追加至
          JSONL 事件日志。
        </p>
      </Card>

      <Card title="目录结构" subtitle="开源仓库核心目录">
        <pre className="codeblock mono">{TREE}</pre>
      </Card>
    </div>
  );
}
