import { memo } from 'react';

export type PageId = 'overview' | 'chat' | 'agents' | 'original' | 'settings' | 'about';

interface NavItem {
  id: PageId;
  icon: string;
  label: string;
  hint: string;
}

const NAV: NavItem[] = [
  { id: 'overview', icon: '📊', label: '概览', hint: '后端健康 / 运行环境 / 目录' },
  { id: 'chat', icon: '💬', label: '会话', hint: '文件式 chat 房间与事件流' },
  { id: 'agents', icon: '🤖', label: '智能体', hint: '15 个 AI 员工模板' },
  { id: 'original', icon: '🗂️', label: '工作台界面', hint: '切换到完整工作台渲染层' },
  { id: 'settings', icon: '⚙️', label: '设置', hint: '主题 / 端口 / 退出行为' },
  { id: 'about', icon: 'ℹ️', label: '关于', hint: '本地开源架构与版本信息' },
];

export interface SidebarProps {
  page: PageId;
  onNavigate: (page: PageId) => void;
  counts?: Partial<Record<PageId, number>>;
  version: string;
  ui: 'rebuilt' | 'original';
}

const EMPTY_COUNTS: Partial<Record<PageId, number>> = {};

export const Sidebar = memo(function Sidebar({ page, onNavigate, counts = EMPTY_COUNTS, version, ui }: SidebarProps) {
  return (
    <nav className="sidebar">
      <div className="sidebar__hint">导航</div>
      <ul className="sidebar__list">
        {NAV.map((item) => {
          const count = counts[item.id];
          return (
            <li key={item.id}>
              <button
                type="button"
                className={item.id === page ? 'navitem navitem--active' : 'navitem'}
                onClick={() => onNavigate(item.id)}
                title={item.hint}
              >
                <span className="navitem__icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="navitem__label">{item.label}</span>
                {typeof count === 'number' ? <span className="navitem__count mono">{count}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="sidebar__foot">
        <div className="sidebar__footline mono">v{version}</div>
        <div className={ui === 'original' ? 'sidebar__footline sidebar__footline--warn' : 'sidebar__footline'}>
          ui: {ui}
        </div>
        <div className="sidebar__footline sidebar__footline--dim">vite 6 · react 18 · ts 5.7</div>
      </div>
    </nav>
  );
});
