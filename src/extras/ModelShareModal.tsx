/**
 * Kitsune Cross-Agent Model Sharing UI:
 *   1. `ModelShareModal`      — Native Kitsune portal dialog to share an account's models
 *                               across installed CLI agents, with unified OR per-agent model selection.
 *   2. `ModelShareCardAction` — Compact per-card `.lite-icon-act` action button (`共享模型` / `共享 · N智`)
 *                               mounted inside account cards right before `导出`.
 *   3. `ModelShareHubAction`  — Compact header button (`跨智能体共享`) with active-shares count badge
 *                               mounted inside `LiteAccountsHub`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  AccountModelShareRule,
  ModelShareStatePayload,
  ShareableAccountInfo,
  SharedModelEntry,
  SourceModelsPayload,
  TargetAgentShareOption,
} from '../../shared/v122-types';
import { modelShareApi, modelShareStore, normalizeLocale, type ExtrasLocale } from './api';

export interface KitsuneWsClientLike {
  post?: (msg: Record<string, unknown>) => void;
}

export interface ModelShareModalProps {
  open: boolean;
  initialAccountId?: string | null;
  initialSourceAgent?: string | null;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: ((msg: string, ok?: boolean) => void) | null;
  onClose: () => void;
  onSaved?: (rule: AccountModelShareRule, state: ModelShareStatePayload) => void;
}

export interface ModelShareCardActionProps {
  accountId: string;
  sourceAgent: string;
  accountKind?: string;
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: ((msg: string, ok?: boolean) => void) | null;
}

export interface ModelShareHubActionProps {
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: ((msg: string, ok?: boolean) => void) | null;
  accountsCount?: number;
}

export interface ModelShareSectionProps {
  locale?: string;
  client?: KitsuneWsClientLike | null;
  toast?: ((msg: string, ok?: boolean) => void) | null;
}

interface ShareCopy {
  modalTitle: string;
  modalSub: string;
  closeAria: string;
  accountSelectorLabel: string;
  enableToggleLabel: string;
  groupNameLabel: string;
  groupNamePlaceholder: (agentLabel: string) => string;
  groupNameHint: string;
  noAccountsTitle: string;
  noAccountsDesc: string;
  unshareableTitle: string;
  unshareableFallback: string;
  switchToShareable: string;
  // Protocol labels
  protoOpenaiCompat: string;
  protoOpenai: string;
  protoAnthropic: string;
  protoGoogle: string;
  protoUnsupported: string;
  // Section 1: Target agents
  targetsTitle: (selected: number, total: number) => string;
  selectAllInstalled: string;
  clearAll: string;
  noInstalledTargets: string;
  uninstalledHeading: string;
  badgeNotInstalled: string;
  badgeUnsupported: string;
  badgeCustomCount: (n: number) => string;
  bridgeDirect: string;
  bridgeAnthropic: string;
  bridgeResponses: string;
  bridgeChat: string;
  bridgeUnsupported: string;
  // Section 2: Models
  modelsTitle: (selected: number, total: number) => string;
  refreshModels: string;
  refreshingModels: string;
  scopeUnified: (count: number) => string;
  scopeCustomHint: (agentLabel: string) => string;
  scopeInheritHint: (agentLabel: string) => string;
  syncToUnified: string;
  searchPlaceholder: string;
  searchClearAria: string;
  selectAllModels: string;
  clearAllModels: string;
  loadingModels: string;
  emptyModels: string;
  emptySearchModels: string;
  retry: string;
  sourceLive: string;
  sourceCatalog: string;
  sourceMerged: string;
  sourceFallback: string;
  capReasoning: string;
  capVision: string;
  capTools: string;
  // Footer & actions
  summaryDisabled: string;
  summaryNoTargets: string;
  summaryNoModels: string;
  summaryActive: (modelCount: number, agentPreview: string, targetCount: number) => string;
  summaryActiveCustom: (minModels: number, maxModels: number, agentPreview: string, targetCount: number) => string;
  btnDeleteRule: string;
  btnCancel: string;
  btnSaveApply: string;
  btnSaving: string;
  toastSaved: (accountLabel: string, targetCount: number) => string;
  toastDisabled: (accountLabel: string) => string;
  toastDeleted: (accountLabel: string) => string;
  errLoadState: string;
  errLoadModels: string;
  errSave: string;
  // Card & Hub buttons
  cardBtnIdle: string;
  cardBtnIdleTitle: string;
  cardBtnActive: (targetCount: number) => string;
  cardBtnActiveTitle: (modelCount: number, agentNames: string) => string;
  hubBtnLabel: string;
  hubBtnTitle: string;
  defaultProviderLabel: (agentLabel: string) => string;
}

const COPY: Record<ExtrasLocale, ShareCopy> = {
  'zh-CN': {
    modalTitle: '跨智能体共享模型',
    modalSub: '将一个账号的模型开放给其他已安装智能体直接调用，无需重复填写 API Key',
    closeAria: '关闭',
    accountSelectorLabel: '源账号',
    enableToggleLabel: '启用跨智能体共享',
    groupNameLabel: '模型分组名称',
    groupNamePlaceholder: (ag) => `默认：来自 ${ag}`,
    groupNameHint: '显示在目标智能体对话模型选择器的分组标题与来源标签中',
    noAccountsTitle: '暂无可配置共享的账号',
    noAccountsDesc: '请先在账号列表中登录或导入支持 API 密钥的账号（如 Mistral Vibe 或 Token 账号）。',
    unshareableTitle: '当前账号暂不支持跨智能体共享',
    unshareableFallback: '该账号使用专属 OAuth 登录态，无法提取可共享的标准 API 凭据。',
    switchToShareable: '切换到可共享账号',
    protoOpenaiCompat: 'OpenAI 兼容',
    protoOpenai: 'OpenAI',
    protoAnthropic: 'Anthropic',
    protoGoogle: 'Google',
    protoUnsupported: '不可共享',
    targetsTitle: (sel, tot) => `可读取模型的目标智能体（已选 ${sel} / ${tot}）`,
    selectAllInstalled: '全选已安装',
    clearAll: '一键取消',
    noInstalledTargets: '暂未检测到其他已安装且兼容的目标智能体',
    uninstalledHeading: '未安装 / 暂不支持',
    badgeNotInstalled: '未安装',
    badgeUnsupported: '暂不支持',
    badgeCustomCount: (n) => `自定义 ${n}`,
    bridgeDirect: '直连',
    bridgeAnthropic: 'Anthropic 桥接',
    bridgeResponses: 'Responses 桥接',
    bridgeChat: 'Chat 桥接',
    bridgeUnsupported: '不兼容',
    modelsTitle: (sel, tot) => `可读模型（已选 ${sel} / ${tot}）`,
    refreshModels: '刷新模型',
    refreshingModels: '刷新中…',
    scopeUnified: (n) => `统一配置（全部已选智能体共享 · ${n}）`,
    scopeCustomHint: (ag) => `正在为 ${ag} 单独配置可读模型`,
    scopeInheritHint: (ag) => `${ag} 当前跟随统一配置，勾选任意模型即可为其单独定制`,
    syncToUnified: '同步统一列表',
    searchPlaceholder: '搜索模型，如 deepseek / glm / mistral...',
    searchClearAria: '清空搜索',
    selectAllModels: '一键全选',
    clearAllModels: '一键取消',
    loadingModels: '正在获取源账号可用模型列表…',
    emptyModels: '未发现可用模型，请点击右上角「刷新模型」重试',
    emptySearchModels: '没有匹配的模型，请尝试其他关键词',
    retry: '重试',
    sourceLive: '实时拉取',
    sourceCatalog: '本地目录',
    sourceMerged: '实时合并',
    sourceFallback: '内置列表',
    capReasoning: '推理',
    capVision: '视觉',
    capTools: '工具',
    summaryDisabled: '共享已关闭，保存后将停止对其他智能体提供该账号模型',
    summaryNoTargets: '请选择至少 1 个目标智能体以启用共享',
    summaryNoModels: '请勾选至少 1 个可读模型',
    summaryActive: (mc, preview, tc) =>
      `已开放 ${mc} 个模型给 ${preview}${tc > 2 ? ` 等 ${tc} 个智能体` : ''}，保存后可直接在对话框选用`,
    summaryActiveCustom: (minM, maxM, preview, tc) =>
      `已按智能体配置 ${minM === maxM ? `${minM}` : `${minM}–${maxM}`} 个模型给 ${preview}${tc > 2 ? ` 等 ${tc} 个智能体` : ''}，保存后立即生效`,
    btnDeleteRule: '移除规则',
    btnCancel: '取消',
    btnSaveApply: '保存并生效',
    btnSaving: '保存中…',
    toastSaved: (acct, tc) => `已保存「${acct}」模型共享，已同步至 ${tc} 个智能体`,
    toastDisabled: (acct) => `已关闭「${acct}」的跨智能体模型共享`,
    toastDeleted: (acct) => `已移除「${acct}」的模型共享规则`,
    errLoadState: '无法加载模型共享状态，请确认本地服务已就绪。',
    errLoadModels: '拉取源账号模型列表失败',
    errSave: '保存模型共享配置失败',
    cardBtnIdle: '共享模型',
    cardBtnIdleTitle: '将该账号的模型共享给其他智能体使用',
    cardBtnActive: (n) => `共享 · ${n}智`,
    cardBtnActiveTitle: (mc, names) => `正在共享 ${mc} 个模型给：${names}`,
    hubBtnLabel: '跨智能体共享',
    hubBtnTitle: '统一管理所有可共享账号的跨智能体模型权限',
    defaultProviderLabel: (ag) => `来自 ${ag}`,
  },
  en: {
    modalTitle: 'Cross-Agent Model Sharing',
    modalSub: 'Expose models from one account to other installed agents without duplicating API keys',
    closeAria: 'Close',
    accountSelectorLabel: 'Source account',
    enableToggleLabel: 'Enable cross-agent sharing',
    groupNameLabel: 'Model group label',
    groupNamePlaceholder: (ag) => `Default: From ${ag}`,
    groupNameHint: 'Shown as the group header and origin tag in target agent model pickers',
    noAccountsTitle: 'No accounts available to share',
    noAccountsDesc: 'Sign in or import an API-key / token account (e.g. Mistral Vibe) first.',
    unshareableTitle: 'This account cannot be shared across agents',
    unshareableFallback: 'This account uses a proprietary OAuth session that cannot be bridged as a standard API key.',
    switchToShareable: 'Switch to a shareable account',
    protoOpenaiCompat: 'OpenAI-compatible',
    protoOpenai: 'OpenAI',
    protoAnthropic: 'Anthropic',
    protoGoogle: 'Google',
    protoUnsupported: 'Unavailable',
    targetsTitle: (sel, tot) => `Target agents (${sel} / ${tot} selected)`,
    selectAllInstalled: 'Select all installed',
    clearAll: 'Clear all',
    noInstalledTargets: 'No other installed compatible target agents detected',
    uninstalledHeading: 'Not installed / unsupported',
    badgeNotInstalled: 'Not installed',
    badgeUnsupported: 'Unsupported',
    badgeCustomCount: (n) => `Custom ${n}`,
    bridgeDirect: 'Direct',
    bridgeAnthropic: 'Anthropic bridge',
    bridgeResponses: 'Responses bridge',
    bridgeChat: 'Chat bridge',
    bridgeUnsupported: 'Incompatible',
    modelsTitle: (sel, tot) => `Readable models (${sel} / ${tot} selected)`,
    refreshModels: 'Refresh',
    refreshingModels: 'Refreshing…',
    scopeUnified: (n) => `Shared list (all selected agents · ${n})`,
    scopeCustomHint: (ag) => `Customizing readable models specifically for ${ag}`,
    scopeInheritHint: (ag) => `${ag} inherits the shared list; toggle any model to customize`,
    syncToUnified: 'Sync to shared list',
    searchPlaceholder: 'Search models, e.g. deepseek / glm / mistral...',
    searchClearAria: 'Clear search',
    selectAllModels: 'Select all',
    clearAllModels: 'Clear all',
    loadingModels: 'Loading models from source account…',
    emptyModels: 'No models discovered yet. Click Refresh to retry.',
    emptySearchModels: 'No models match your filter',
    retry: 'Retry',
    sourceLive: 'Live API',
    sourceCatalog: 'Catalog',
    sourceMerged: 'Live + Catalog',
    sourceFallback: 'Built-in list',
    capReasoning: 'Reasoning',
    capVision: 'Vision',
    capTools: 'Tools',
    summaryDisabled: 'Sharing is off. Saving stops exposing models from this account.',
    summaryNoTargets: 'Select at least 1 target agent to enable sharing',
    summaryNoModels: 'Select at least 1 readable model',
    summaryActive: (mc, preview, tc) =>
      `Sharing ${mc} model${mc === 1 ? '' : 's'} with ${preview}${tc > 2 ? ` + ${tc - 2} more` : ''}; ready in composer right after saving`,
    summaryActiveCustom: (minM, maxM, preview, tc) =>
      `Sharing ${minM === maxM ? `${minM}` : `${minM}–${maxM}`} models per agent with ${preview}${tc > 2 ? ` + ${tc - 2} more` : ''}`,
    btnDeleteRule: 'Remove rule',
    btnCancel: 'Cancel',
    btnSaveApply: 'Save & Apply',
    btnSaving: 'Saving…',
    toastSaved: (acct, tc) => `Saved model sharing for ${acct} (${tc} agent${tc === 1 ? '' : 's'} updated)`,
    toastDisabled: (acct) => `Disabled model sharing for ${acct}`,
    toastDeleted: (acct) => `Removed model sharing rule for ${acct}`,
    errLoadState: 'Unable to load model sharing state. Ensure the local backend is ready.',
    errLoadModels: 'Failed to load models from source account',
    errSave: 'Failed to save model sharing settings',
    cardBtnIdle: 'Share',
    cardBtnIdleTitle: 'Share models from this account with other agents',
    cardBtnActive: (n) => `Shared · ${n}`,
    cardBtnActiveTitle: (mc, names) => `Sharing ${mc} models with: ${names}`,
    hubBtnLabel: 'Model Sharing',
    hubBtnTitle: 'Manage cross-agent model sharing across all eligible accounts',
    defaultProviderLabel: (ag) => `From ${ag}`,
  },
  ja: {
    modalTitle: 'エージェント間モデル共有',
    modalSub: '1 つのアカウントのモデルを他の導入済みエージェントへ共有します（API キー重複不要）',
    closeAria: '閉じる',
    accountSelectorLabel: '共有元アカウント',
    enableToggleLabel: 'モデル共有を有効にする',
    groupNameLabel: 'モデルグループ名',
    groupNamePlaceholder: (ag) => `既定：${ag} より`,
    groupNameHint: '対象エージェントのモデル選択メニューの見出しとバッジに表示されます',
    noAccountsTitle: '共有設定できるアカウントがありません',
    noAccountsDesc: '先に Mistral Vibe や API キー / トークン方式のアカウントを追加してください。',
    unshareableTitle: 'このアカウントは他エージェントへ共有できません',
    unshareableFallback: '専用の OAuth セッションを使用しているため、標準 API 認証として共有できません。',
    switchToShareable: '共有可能なアカウントへ切替',
    protoOpenaiCompat: 'OpenAI 互換',
    protoOpenai: 'OpenAI',
    protoAnthropic: 'Anthropic',
    protoGoogle: 'Google',
    protoUnsupported: '共有不可',
    targetsTitle: (sel, tot) => `共有先エージェント（${sel} / ${tot} 選択中）`,
    selectAllInstalled: '導入済みを全選択',
    clearAll: 'すべて解除',
    noInstalledTargets: '他に導入済みの対応エージェントが見つかりません',
    uninstalledHeading: '未導入 / 未対応',
    badgeNotInstalled: '未導入',
    badgeUnsupported: '未対応',
    badgeCustomCount: (n) => `個別 ${n}`,
    bridgeDirect: '直接接続',
    bridgeAnthropic: 'Anthropic 橋渡し',
    bridgeResponses: 'Responses 橋渡し',
    bridgeChat: 'Chat 橋渡し',
    bridgeUnsupported: '非対応',
    modelsTitle: (sel, tot) => `共有モデル（${sel} / ${tot} 選択中）`,
    refreshModels: 'モデル更新',
    refreshingModels: '更新中…',
    scopeUnified: (n) => `共通設定（選択中すべてに適用 · ${n}）`,
    scopeCustomHint: (ag) => `${ag} 専用の公開モデルを個別設定中`,
    scopeInheritHint: (ag) => `${ag} は共通設定を継承中（チェック変更で個別設定になります）`,
    syncToUnified: '共通リストに同期',
    searchPlaceholder: 'モデルを検索（例: deepseek / glm / mistral）',
    searchClearAria: '検索をクリア',
    selectAllModels: 'すべて選択',
    clearAllModels: 'すべて解除',
    loadingModels: '共有元アカウントのモデル一覧を取得中…',
    emptyModels: 'モデルが見つかりません。右上の「モデル更新」をお試しください',
    emptySearchModels: '一致するモデルがありません',
    retry: '再試行',
    sourceLive: 'ライブ取得',
    sourceCatalog: 'カタログ',
    sourceMerged: '統合取得',
    sourceFallback: '既定一覧',
    capReasoning: '推論',
    capVision: '画像',
    capTools: 'ツール',
    summaryDisabled: '共有はオフです。保存すると他エージェントからの利用を停止します',
    summaryNoTargets: '共有先エージェントを 1 つ以上選択してください',
    summaryNoModels: '公開するモデルを 1 つ以上選択してください',
    summaryActive: (mc, preview, tc) =>
      `${mc} モデルを ${preview}${tc > 2 ? ` ほか ${tc} エージェント` : ''} へ公開（保存後すぐ利用可能）`,
    summaryActiveCustom: (minM, maxM, preview, tc) =>
      `エージェント別に ${minM === maxM ? `${minM}` : `${minM}〜${maxM}`} モデルを ${preview}${tc > 2 ? ` ほか ${tc} 件` : ''} へ公開`,
    btnDeleteRule: 'ルール削除',
    btnCancel: 'キャンセル',
    btnSaveApply: '保存して適用',
    btnSaving: '保存中…',
    toastSaved: (acct, tc) => `「${acct}」のモデル共有を保存し、${tc} 件に反映しました`,
    toastDisabled: (acct) => `「${acct}」のモデル共有をオフにしました`,
    toastDeleted: (acct) => `「${acct}」のモデル共有ルールを削除しました`,
    errLoadState: 'モデル共有設定を読み込めませんでした。ローカルサービスを確認してください。',
    errLoadModels: 'モデル一覧の取得に失敗しました',
    errSave: 'モデル共有設定の保存に失敗しました',
    cardBtnIdle: 'モデル共有',
    cardBtnIdleTitle: 'このアカウントのモデルを他のエージェントへ共有',
    cardBtnActive: (n) => `共有 · ${n}`,
    cardBtnActiveTitle: (mc, names) => `${mc} モデルを共有中: ${names}`,
    hubBtnLabel: 'モデル共有',
    hubBtnTitle: '全アカウントのエージェント間モデル共有を管理',
    defaultProviderLabel: (ag) => `${ag} より`,
  },
};

export function formatContextWindow(tokens?: number | null): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    // Match familiar LLM context labels (262144 -> 256k, 131072 -> 128k, 32768 -> 32k, 200000 -> 200k)
    const exact1024 = tokens % 1024 === 0 ? tokens / 1024 : null;
    if (exact1024 && exact1024 >= 8) return `${exact1024}k`;
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

export function resolveEffectiveBridgeMode(
  protocolKind: ShareableAccountInfo['protocolKind'] | undefined,
  target: TargetAgentShareOption,
): { supported: boolean; bridgeMode: TargetAgentShareOption['bridgeMode'] } {
  if (!target.supported || target.bridgeMode === 'unsupported') {
    // Respect backend unsupported flag unless we have specific compatibility below for non-default protocol
    if (protocolKind === 'google' && (target.id === 'gemini' || target.id === 'antigravity')) {
      return { supported: true, bridgeMode: 'direct' };
    }
    return { supported: false, bridgeMode: 'unsupported' };
  }
  if (!protocolKind || protocolKind === 'unsupported') {
    return { supported: false, bridgeMode: 'unsupported' };
  }
  if (protocolKind === 'google') {
    if (target.id === 'gemini' || target.id === 'antigravity') {
      return { supported: true, bridgeMode: 'direct' };
    }
    return { supported: false, bridgeMode: 'unsupported' };
  }
  if (protocolKind === 'anthropic') {
    if (
      target.id === 'kitsune' ||
      target.id === 'claude' ||
      target.id === 'opencode' ||
      target.id === 'zcode' ||
      target.id === 'dsh' ||
      target.id === 'pi'
    ) {
      return { supported: true, bridgeMode: 'direct' };
    }
    if (target.id === 'codex') {
      return { supported: true, bridgeMode: 'responses-bridge' };
    }
    if (target.id === 'qwen' || target.id === 'kimi' || target.id === 'antigravity') {
      return { supported: true, bridgeMode: 'chat-bridge' };
    }
    return { supported: target.supported, bridgeMode: target.bridgeMode };
  }
  if (protocolKind === 'openai') {
    if (target.id === 'claude' || target.id === 'pi' || target.id === 'dsh') {
      return { supported: true, bridgeMode: 'anthropic-bridge' };
    }
    if (target.id === 'gemini') {
      return { supported: false, bridgeMode: 'unsupported' };
    }
    return { supported: true, bridgeMode: 'direct' };
  }
  // openai-compatible (default, e.g. Vibe / Mistral)
  if (target.id === 'claude' || target.id === 'pi' || target.id === 'dsh') {
    return { supported: true, bridgeMode: 'anthropic-bridge' };
  }
  if (target.id === 'codex') {
    return { supported: true, bridgeMode: 'responses-bridge' };
  }
  if (target.id === 'gemini') {
    return { supported: false, bridgeMode: 'unsupported' };
  }
  return { supported: target.supported, bridgeMode: target.bridgeMode };
}

export function getRuleEffectiveModelCount(rule: AccountModelShareRule | null | undefined, targetAgent?: string): number {
  if (!rule || !rule.enabled || rule.targetAgents.length === 0) return 0;
  if (targetAgent) {
    const custom = rule.perAgentModels?.[targetAgent];
    if (Array.isArray(custom)) return custom.length;
    return rule.models.length;
  }
  const union = new Set<string>();
  for (const agent of rule.targetAgents) {
    const custom = rule.perAgentModels?.[agent];
    if (Array.isArray(custom)) {
      for (const id of custom) union.add(id);
    } else {
      for (const m of rule.models) union.add(m.id);
    }
  }
  return union.size;
}

export function isRuleActivelySharing(rule: AccountModelShareRule | null | undefined): rule is AccountModelShareRule {
  if (!rule || !rule.enabled || rule.targetAgents.length === 0) return false;
  return getRuleEffectiveModelCount(rule) > 0;
}

function useModelShareStore() {
  const [snap, setSnap] = useState(() => modelShareStore.getSnapshot());
  useEffect(() => {
    setSnap(modelShareStore.getSnapshot());
    return modelShareStore.subscribe(() => {
      setSnap(modelShareStore.getSnapshot());
    });
  }, []);
  return snap;
}

function notifyCatalogRefresh(client: KitsuneWsClientLike | null | undefined, affectedAgents: Iterable<string>): void {
  if (!client?.post) return;
  const unique = new Set<string>();
  for (const agent of affectedAgents) {
    const clean = agent.trim();
    if (clean) unique.add(clean);
  }
  for (const agent of unique) {
    try {
      client.post({ type: 'getCatalog', agent, refresh: true });
    } catch {
      // ignore ws post failure
    }
  }
  try {
    client.post({ type: 'getModelLayer' });
  } catch {
    // ignore ws post failure
  }
}

function ShareNetworkIcon({ size = 12 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="ms-ico"
    >
      <circle cx="12.2" cy="3.4" r="1.9" />
      <circle cx="3.8" cy="8" r="1.9" />
      <circle cx="12.2" cy="12.6" r="1.9" />
      <path d="M5.5 7.1 10.5 4.3" />
      <path d="M5.5 8.9 10.5 11.7" />
    </svg>
  );
}

function CloseIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      className="ms-ico"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function SearchIcon(): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="ms-ico"
    >
      <circle cx="7.2" cy="7.2" r="4.7" />
      <path d="M10.7 10.7 13.8 13.8" />
    </svg>
  );
}

function RefreshIcon({ spinning = false }: { spinning?: boolean }): React.ReactElement {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`ms-ico ${spinning ? 'kx-spin' : ''}`}
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M13.5 2.75V6h-3.25" />
    </svg>
  );
}

function CheckIcon({ size = 10 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="ms-ico"
    >
      <path d="M3.2 8.4 6.5 11.7 12.8 4.8" />
    </svg>
  );
}

function getProtocolLabel(kind: ShareableAccountInfo['protocolKind'], t: ShareCopy): string {
  switch (kind) {
    case 'openai-compatible':
      return t.protoOpenaiCompat;
    case 'openai':
      return t.protoOpenai;
    case 'anthropic':
      return t.protoAnthropic;
    case 'google':
      return t.protoGoogle;
    default:
      return t.protoUnsupported;
  }
}

function getBridgeLabel(mode: TargetAgentShareOption['bridgeMode'], t: ShareCopy): string {
  switch (mode) {
    case 'direct':
      return t.bridgeDirect;
    case 'anthropic-bridge':
      return t.bridgeAnthropic;
    case 'responses-bridge':
      return t.bridgeResponses;
    case 'chat-bridge':
      return t.bridgeChat;
    default:
      return t.bridgeUnsupported;
  }
}

function getSourceTagLabel(source: SourceModelsPayload['source'] | null, t: ShareCopy): string {
  switch (source) {
    case 'live-api':
      return t.sourceLive;
    case 'cli-catalog':
      return t.sourceCatalog;
    case 'merged':
      return t.sourceMerged;
    case 'fallback':
      return t.sourceFallback;
    default:
      return '';
  }
}

/**
 * Computes the persisted `models` & `perAgentModels` fields cleanly so both unified-list
 * and custom per-agent model sets (including models outside the unified list) are preserved.
 */
export function buildShareRulePayload(args: {
  accountId: string;
  sourceAgent: string;
  enabled: boolean;
  providerLabel: string;
  targetAgents: string[];
  unifiedModelIds: string[];
  perAgentOverrides: Record<string, string[]>;
  modelCatalogMap: Map<string, SharedModelEntry>;
}): AccountModelShareRule {
  const {
    accountId,
    sourceAgent,
    enabled,
    providerLabel,
    targetAgents,
    unifiedModelIds,
    perAgentOverrides,
    modelCatalogMap,
  } = args;

  const targetSet = new Set(targetAgents);
  const unifiedSet = new Set(unifiedModelIds);

  // Filter overrides to only selected targets
  const activeOverrides: Record<string, string[]> = {};
  let hasExtraOutsideUnified = false;
  for (const agent of targetAgents) {
    if (Object.prototype.hasOwnProperty.call(perAgentOverrides, agent)) {
      const list = [...new Set(perAgentOverrides[agent])];
      activeOverrides[agent] = list;
      for (const id of list) {
        if (!unifiedSet.has(id)) hasExtraOutsideUnified = true;
      }
    }
  }

  // Ensure every referenced model ID has a SharedModelEntry in `models`.
  // If any custom agent includes models outside `unifiedModelIds`, explicitly bind non-overridden
  // selected targets to `unifiedModelIds` so they never inherit extra custom-only models.
  const allReferencedIds = new Set<string>(unifiedModelIds);
  const finalPerAgent: Record<string, string[]> = { ...activeOverrides };
  if (hasExtraOutsideUnified) {
    for (const agent of targetAgents) {
      if (!Object.prototype.hasOwnProperty.call(finalPerAgent, agent)) {
        finalPerAgent[agent] = [...unifiedModelIds];
      }
    }
    for (const list of Object.values(finalPerAgent)) {
      for (const id of list) allReferencedIds.add(id);
    }
  }

  // Prune any non-target keys defensively
  for (const k of Object.keys(finalPerAgent)) {
    if (!targetSet.has(k)) delete finalPerAgent[k];
  }

  const models: SharedModelEntry[] = [];
  for (const id of allReferencedIds) {
    const entry = modelCatalogMap.get(id);
    models.push(entry ? { ...entry } : { id });
  }

  const cleanLabel = providerLabel.trim();
  return {
    accountId,
    sourceAgent,
    enabled,
    ...(cleanLabel ? { providerLabel: cleanLabel } : {}),
    targetAgents: [...targetAgents],
    models,
    ...(Object.keys(finalPerAgent).length > 0 ? { perAgentModels: finalPerAgent } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. ModelShareModal (Portal Dialog)
// ---------------------------------------------------------------------------

export function ModelShareModal({
  open,
  initialAccountId,
  initialSourceAgent,
  locale,
  client,
  toast,
  onClose,
  onSaved,
}: ModelShareModalProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];

  const [shareState, setShareState] = useState<ModelShareStatePayload | null>(() => modelShareStore.getSnapshot().state);
  const [loadingState, setLoadingState] = useState(false);
  const [stateError, setStateError] = useState<string | null>(null);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(initialAccountId ?? '');
  const [enabled, setEnabled] = useState<boolean>(true);
  const [providerLabel, setProviderLabel] = useState<string>('');
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [unifiedModelIds, setUnifiedModelIds] = useState<string[]>([]);
  const [perAgentOverrides, setPerAgentOverrides] = useState<Record<string, string[]>>({});
  const [activeScope, setActiveScope] = useState<string>('__all__');
  const [modelSearch, setModelSearch] = useState<string>('');

  const [sourceModels, setSourceModels] = useState<SharedModelEntry[]>([]);
  const [modelsSourceTag, setModelsSourceTag] = useState<SourceModelsPayload['source'] | null>(null);
  const [loadingModels, setLoadingModels] = useState<boolean>(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const [saving, setSaving] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const modelsReqSeqRef = useRef(0);
  const hasUserTouchedModelsRef = useRef(false);
  const hydratedAccountRef = useRef<string>('');

  // Escape handler in capture phase so it closes ONLY ModelShareModal (not SettingsModal beneath!)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  const loadState = useCallback(
    async (force = true) => {
      setLoadingState(true);
      setStateError(null);
      try {
        const next = await modelShareStore.load(force);
        setShareState(next);
      } catch (err) {
        setStateError(err instanceof Error ? err.message : t.errLoadState);
      } finally {
        setLoadingState(false);
      }
    },
    [t.errLoadState],
  );

  // Refresh state every time modal opens
  useEffect(() => {
    if (!open) {
      hydratedAccountRef.current = '';
      setSaveError(null);
      setModelSearch('');
      setActiveScope('__all__');
      return;
    }
    setSelectedAccountId(initialAccountId ?? '');
    void loadState(true);
  }, [open, initialAccountId, loadState]);

  // Sort accounts: shareable first, then current, then label
  const sortedAccounts = useMemo(() => {
    const list = shareState?.accounts ?? [];
    return [...list].sort((a, b) => {
      if (a.shareable !== b.shareable) return a.shareable ? -1 : 1;
      if (a.current !== b.current) return a.current ? -1 : 1;
      return `${a.sourceAgentLabel} ${a.label}`.localeCompare(`${b.sourceAgentLabel} ${b.label}`);
    });
  }, [shareState?.accounts]);

  // Pick initial account once state arrives
  useEffect(() => {
    if (!open || !shareState) return;
    const accounts = shareState.accounts;
    if (accounts.length === 0) return;

    const currentExists = selectedAccountId && accounts.some((a) => a.accountId === selectedAccountId);
    if (currentExists) return;

    const byInitialId = initialAccountId ? accounts.find((a) => a.accountId === initialAccountId) : undefined;
    if (byInitialId) {
      setSelectedAccountId(byInitialId.accountId);
      return;
    }
    const byInitialAgent = initialSourceAgent
      ? accounts.find((a) => a.sourceAgent === initialSourceAgent && a.shareable) ??
        accounts.find((a) => a.sourceAgent === initialSourceAgent)
      : undefined;
    if (byInitialAgent) {
      setSelectedAccountId(byInitialAgent.accountId);
      return;
    }
    const firstActiveShare = sortedAccounts.find((a) => isRuleActivelySharing(shareState.shares[a.accountId]));
    const firstShareable = sortedAccounts.find((a) => a.shareable);
    setSelectedAccountId((firstActiveShare ?? firstShareable ?? sortedAccounts[0]).accountId);
  }, [open, shareState, selectedAccountId, initialAccountId, initialSourceAgent, sortedAccounts]);

  const selectedAccount = useMemo(
    () => shareState?.accounts.find((a) => a.accountId === selectedAccountId) ?? null,
    [shareState?.accounts, selectedAccountId],
  );

  const existingRule = useMemo(
    () => (selectedAccountId && shareState?.shares[selectedAccountId]) || null,
    [shareState?.shares, selectedAccountId],
  );

  const fetchModels = useCallback(
    async (accountId: string, refresh: boolean, existingRuleForAcct: AccountModelShareRule | null) => {
      const seq = ++modelsReqSeqRef.current;
      if (!accountId) {
        setSourceModels([]);
        setModelsSourceTag(null);
        setLoadingModels(false);
        return;
      }
      setLoadingModels(true);
      setModelsError(null);
      try {
        const payload = await modelShareApi.getSourceModels(accountId, refresh);
        if (modelsReqSeqRef.current !== seq) return;
        setSourceModels(payload.models);
        setModelsSourceTag(payload.source);
        if (payload.error) {
          setModelsError(payload.error);
        }
        // For brand-new unsaved rules where user hasn't edited model checkboxes yet,
        // pre-select all discovered models for a smooth 2-click setup.
        if (!existingRuleForAcct && !hasUserTouchedModelsRef.current && payload.models.length > 0) {
          setUnifiedModelIds(payload.models.map((m) => m.id));
        }
      } catch (err) {
        if (modelsReqSeqRef.current !== seq) return;
        setModelsError(err instanceof Error ? err.message : t.errLoadModels);
      } finally {
        if (modelsReqSeqRef.current === seq) {
          setLoadingModels(false);
        }
      }
    },
    [t.errLoadModels],
  );

  // Hydrate draft state whenever selectedAccount changes
  useEffect(() => {
    if (!open || !selectedAccount) return;
    if (hydratedAccountRef.current === selectedAccount.accountId) return;
    hydratedAccountRef.current = selectedAccount.accountId;

    const rule = shareState?.shares[selectedAccount.accountId] ?? null;
    hasUserTouchedModelsRef.current = Boolean(rule);
    setSaveError(null);
    setModelSearch('');
    setActiveScope('__all__');
    setSourceModels([]);
    setModelsSourceTag(null);
    setModelsError(null);

    if (rule) {
      setEnabled(rule.enabled);
      setProviderLabel(rule.providerLabel ?? '');
      setSelectedTargets([...rule.targetAgents]);
      setUnifiedModelIds(rule.models.map((m) => m.id));
      const clonedOverrides: Record<string, string[]> = {};
      if (rule.perAgentModels) {
        for (const [k, v] of Object.entries(rule.perAgentModels)) {
          clonedOverrides[k] = [...v];
        }
      }
      setPerAgentOverrides(clonedOverrides);
    } else {
      setEnabled(true);
      setProviderLabel('');
      setSelectedTargets([]);
      setUnifiedModelIds([]);
      setPerAgentOverrides({});
    }

    if (selectedAccount.shareable) {
      void fetchModels(selectedAccount.accountId, false, rule);
    }
  }, [open, selectedAccount, shareState?.shares, fetchModels]);

  // Keep activeScope valid if user deselects the target agent currently being customized
  useEffect(() => {
    if (activeScope !== '__all__' && !selectedTargets.includes(activeScope)) {
      setActiveScope('__all__');
    }
  }, [activeScope, selectedTargets]);

  // Target agents resolved against selectedAccount's protocol (excluding self)
  const { compatibleInstalledTargets, unavailableTargets, targetById } = useMemo(() => {
    const rawTargets = shareState?.targetAgents ?? [];
    const compatible: Array<TargetAgentShareOption & { effectiveBridge: TargetAgentShareOption['bridgeMode'] }> = [];
    const unavailable: Array<
      TargetAgentShareOption & { effectiveBridge: TargetAgentShareOption['bridgeMode']; effectiveSupported: boolean }
    > = [];
    const map = new Map<string, TargetAgentShareOption>();

    for (const item of rawTargets) {
      map.set(item.id, item);
      if (selectedAccount && item.id === selectedAccount.sourceAgent) continue;
      const eff = resolveEffectiveBridgeMode(selectedAccount?.protocolKind, item);
      if (item.installed && eff.supported) {
        compatible.push({ ...item, effectiveBridge: eff.bridgeMode });
      } else {
        unavailable.push({ ...item, effectiveBridge: eff.bridgeMode, effectiveSupported: eff.supported });
      }
    }
    return { compatibleInstalledTargets: compatible, unavailableTargets: unavailable, targetById: map };
  }, [shareState?.targetAgents, selectedAccount]);

  // Merge discovered source models with any saved models in existingRule so saved items never vanish
  const allModels = useMemo(() => {
    const map = new Map<string, SharedModelEntry>();
    for (const m of sourceModels) {
      map.set(m.id, m);
    }
    if (existingRule) {
      for (const m of existingRule.models) {
        if (!map.has(m.id)) {
          map.set(m.id, m);
        }
      }
    }
    return [...map.values()];
  }, [sourceModels, existingRule]);

  const modelCatalogMap = useMemo(() => {
    const map = new Map<string, SharedModelEntry>();
    for (const m of allModels) map.set(m.id, m);
    return map;
  }, [allModels]);

  // Filtered model list for search input
  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return allModels;
    return allModels.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.label ? m.label.toLowerCase().includes(q) : false),
    );
  }, [allModels, modelSearch]);

  // Active selection set for the currently selected scope ('__all__' or specific targetAgent)
  const activeScopeIds = useMemo(() => {
    if (activeScope === '__all__') return unifiedModelIds;
    if (Object.prototype.hasOwnProperty.call(perAgentOverrides, activeScope)) {
      return perAgentOverrides[activeScope];
    }
    return unifiedModelIds;
  }, [activeScope, unifiedModelIds, perAgentOverrides]);

  const activeScopeSet = useMemo(() => new Set(activeScopeIds), [activeScopeIds]);
  const isActiveScopeCustomized =
    activeScope !== '__all__' && Object.prototype.hasOwnProperty.call(perAgentOverrides, activeScope);

  const toggleTargetAgent = useCallback((agentId: string) => {
    setSelectedTargets((prev) => {
      if (prev.includes(agentId)) {
        return prev.filter((id) => id !== agentId);
      }
      return [...prev, agentId];
    });
  }, []);

  const selectAllInstalledTargets = useCallback(() => {
    setSelectedTargets(compatibleInstalledTargets.map((a) => a.id));
  }, [compatibleInstalledTargets]);

  const clearAllTargets = useCallback(() => {
    setSelectedTargets([]);
    setActiveScope('__all__');
  }, []);

  const updateCurrentScopeModels = useCallback(
    (updater: (prevIds: string[]) => string[]) => {
      hasUserTouchedModelsRef.current = true;
      if (activeScope === '__all__') {
        setUnifiedModelIds((prev) => [...new Set(updater(prev))]);
      } else {
        setPerAgentOverrides((prev) => {
          const base = Object.prototype.hasOwnProperty.call(prev, activeScope) ? prev[activeScope] : unifiedModelIds;
          const nextIds = [...new Set(updater(base))];
          return { ...prev, [activeScope]: nextIds };
        });
      }
    },
    [activeScope, unifiedModelIds],
  );

  const toggleModel = useCallback(
    (modelId: string) => {
      updateCurrentScopeModels((prev) =>
        prev.includes(modelId) ? prev.filter((id) => id !== modelId) : [...prev, modelId],
      );
    },
    [updateCurrentScopeModels],
  );

  const selectAllVisibleModels = useCallback(() => {
    const visibleIds = filteredModels.map((m) => m.id);
    updateCurrentScopeModels((prev) => [...prev, ...visibleIds]);
  }, [filteredModels, updateCurrentScopeModels]);

  const clearVisibleModels = useCallback(() => {
    const visibleSet = new Set(filteredModels.map((m) => m.id));
    updateCurrentScopeModels((prev) => prev.filter((id) => !visibleSet.has(id)));
  }, [filteredModels, updateCurrentScopeModels]);

  const resetAgentToUnified = useCallback((agentId: string) => {
    hasUserTouchedModelsRef.current = true;
    setPerAgentOverrides((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, agentId)) return prev;
      const next = { ...prev };
      delete next[agentId];
      return next;
    });
  }, []);

  const getCountForAgent = useCallback(
    (agentId: string): number => {
      if (Object.prototype.hasOwnProperty.call(perAgentOverrides, agentId)) {
        return perAgentOverrides[agentId].length;
      }
      return unifiedModelIds.length;
    },
    [perAgentOverrides, unifiedModelIds.length],
  );

  const handleSelectAccountChange = useCallback((nextAccountId: string) => {
    hydratedAccountRef.current = '';
    setSelectedAccountId(nextAccountId);
  }, []);

  const handleSave = useCallback(async () => {
    if (!selectedAccount || !selectedAccount.shareable || saving || deleting) return;
    setSaving(true);
    setSaveError(null);
    try {
      const prevTargets = existingRule?.targetAgents ?? [];
      const rulePayload = buildShareRulePayload({
        accountId: selectedAccount.accountId,
        sourceAgent: selectedAccount.sourceAgent,
        enabled,
        providerLabel,
        targetAgents: selectedTargets,
        unifiedModelIds,
        perAgentOverrides,
        modelCatalogMap,
      });
      const res = await modelShareApi.saveRule(rulePayload);
      modelShareStore.setState(res.state);
      setShareState(res.state);

      // Immediately refresh Composer model pickers for ALL previously & newly affected target agents!
      notifyCatalogRefresh(client, [...prevTargets, ...rulePayload.targetAgents]);

      const acctLabel = selectedAccount.label || selectedAccount.accountId;
      if (rulePayload.enabled && rulePayload.targetAgents.length > 0 && rulePayload.models.length > 0) {
        toast?.(t.toastSaved(acctLabel, rulePayload.targetAgents.length), true);
      } else {
        toast?.(t.toastDisabled(acctLabel), true);
      }
      onSaved?.(res.rule ?? rulePayload, res.state);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t.errSave);
    } finally {
      setSaving(false);
    }
  }, [
    selectedAccount,
    saving,
    deleting,
    existingRule?.targetAgents,
    enabled,
    providerLabel,
    selectedTargets,
    unifiedModelIds,
    perAgentOverrides,
    modelCatalogMap,
    client,
    toast,
    t,
    onSaved,
    onClose,
  ]);

  const handleDeleteRule = useCallback(async () => {
    if (!selectedAccount || !existingRule || saving || deleting) return;
    setDeleting(true);
    setSaveError(null);
    try {
      const prevTargets = existingRule.targetAgents;
      const res = await modelShareApi.deleteRule(selectedAccount.accountId);
      modelShareStore.setState(res.state);
      setShareState(res.state);
      notifyCatalogRefresh(client, prevTargets);
      toast?.(t.toastDeleted(selectedAccount.label || selectedAccount.accountId), true);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t.errSave);
    } finally {
      setDeleting(false);
    }
  }, [selectedAccount, existingRule, saving, deleting, client, toast, t, onClose]);

  // Footer summary copy
  const footerSummary = useMemo(() => {
    if (!selectedAccount || !selectedAccount.shareable) return '';
    if (!enabled) return t.summaryDisabled;
    if (selectedTargets.length === 0) return t.summaryNoTargets;

    const perCounts = selectedTargets.map((id) => getCountForAgent(id));
    const maxCount = Math.max(0, ...perCounts);
    const minCount = Math.min(...perCounts);
    if (maxCount === 0) return t.summaryNoModels;

    const previewNames = selectedTargets
      .slice(0, 2)
      .map((id) => targetById.get(id)?.label || id)
      .join(loc === 'zh-CN' || loc === 'ja' ? '、' : ', ');

    const hasCustom = selectedTargets.some((id) => Object.prototype.hasOwnProperty.call(perAgentOverrides, id));
    if (hasCustom) {
      return t.summaryActiveCustom(minCount, maxCount, previewNames, selectedTargets.length);
    }
    return t.summaryActive(unifiedModelIds.length, previewNames, selectedTargets.length);
  }, [
    selectedAccount,
    enabled,
    selectedTargets,
    getCountForAgent,
    targetById,
    loc,
    perAgentOverrides,
    unifiedModelIds.length,
    t,
  ]);

  if (!open || typeof document === 'undefined') return null;

  const firstOtherShareable = sortedAccounts.find(
    (a) => a.shareable && a.accountId !== selectedAccount?.accountId,
  );
  const canSave = Boolean(selectedAccount?.shareable) && !saving && !deleting && !loadingState;
  const sourceTagText = getSourceTagLabel(modelsSourceTag, t);

  const modalNode = (
    <div
      className="ms-overlay"
      role="presentation"
      data-kitsune-model-share-modal=""
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        className="ms-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t.modalTitle}
        onMouseDown={(ev) => ev.stopPropagation()}
      >
        {/* Header */}
        <header className="ms-hd">
          <div className="ms-hd-main">
            <div className="ms-hd-title-row">
              <span className="ms-hd-emblem" aria-hidden="true">
                <ShareNetworkIcon size={15} />
              </span>
              <div className="ms-hd-copy">
                <h2 className="ms-hd-title">{t.modalTitle}</h2>
                <p className="ms-hd-sub">{t.modalSub}</p>
              </div>
            </div>
            <div className="ms-hd-right">
              {selectedAccount?.shareable && (
                <label className="ms-master-toggle">
                  <span className="ms-master-toggle-lbl">{t.enableToggleLabel}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={t.enableToggleLabel}
                    className={`kx-switch ms-switch ${enabled ? 'is-on' : ''}`}
                    onClick={() => setEnabled((v) => !v)}
                  >
                    <span className="kx-switch-thumb" aria-hidden="true" />
                  </button>
                </label>
              )}
              <button
                type="button"
                className="kx-icon-btn ms-close-btn"
                aria-label={t.closeAria}
                onClick={onClose}
              >
                <CloseIcon />
              </button>
            </div>
          </div>

          {/* Account bar + Group display label */}
          {selectedAccount && (
            <div className="ms-acct-bar">
              <div className="ms-acct-pick">
                <span className="ms-field-lbl">{t.accountSelectorLabel}</span>
                {sortedAccounts.length > 1 ? (
                  <select
                    className="kx-select ms-acct-select"
                    aria-label={t.accountSelectorLabel}
                    value={selectedAccount.accountId}
                    onChange={(ev) => handleSelectAccountChange(ev.target.value)}
                  >
                    {sortedAccounts.map((acct) => {
                      const activeRule = shareState?.shares[acct.accountId];
                      const activeTag = isRuleActivelySharing(activeRule)
                        ? ` · ✓${activeRule.targetAgents.length}`
                        : '';
                      const unavailTag = !acct.shareable ? ` (${t.protoUnsupported})` : '';
                      return (
                        <option key={acct.accountId} value={acct.accountId}>
                          {acct.sourceAgentLabel} · {acct.label}
                          {activeTag}
                          {unavailTag}
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <span className="ms-acct-badge">
                    <strong>{selectedAccount.sourceAgentLabel}</strong>
                    <span className="ms-acct-dot" aria-hidden="true">
                      ·
                    </span>
                    <span className="kx-mono">{selectedAccount.label || selectedAccount.accountId}</span>
                  </span>
                )}
                <span className={`ms-proto-pill is-${selectedAccount.protocolKind}`}>
                  {getProtocolLabel(selectedAccount.protocolKind, t)}
                </span>
              </div>

              {selectedAccount.shareable && (
                <div className="ms-group-field">
                  <span className="ms-field-lbl">{t.groupNameLabel}</span>
                  <input
                    type="text"
                    className="kx-input ms-group-input"
                    value={providerLabel}
                    placeholder={t.groupNamePlaceholder(selectedAccount.sourceAgentLabel)}
                    title={t.groupNameHint}
                    aria-label={t.groupNameLabel}
                    maxLength={48}
                    onChange={(ev) => setProviderLabel(ev.target.value)}
                  />
                </div>
              )}
            </div>
          )}
        </header>

        {/* Body */}
        <div className="ms-body">
          {loadingState && !shareState ? (
            <div className="ms-state-box">
              <span className="kx-spinner kx-spinner-md" aria-hidden="true" />
              <span>{t.loadingModels}</span>
            </div>
          ) : stateError && !shareState ? (
            <div className="kx-inline-err kx-inline-err-row" role="alert">
              <span>{stateError}</span>
              <button type="button" className="kx-err-retry" onClick={() => void loadState(true)}>
                {t.retry}
              </button>
            </div>
          ) : !selectedAccount ? (
            <div className="ms-empty-panel">
              <div className="ms-empty-title">{t.noAccountsTitle}</div>
              <div className="ms-empty-desc">{t.noAccountsDesc}</div>
            </div>
          ) : !selectedAccount.shareable ? (
            <div className="ms-empty-panel">
              <div className="ms-empty-title">{t.unshareableTitle}</div>
              <div className="ms-empty-desc">{selectedAccount.unavailableReason || t.unshareableFallback}</div>
              {firstOtherShareable && (
                <button
                  type="button"
                  className="kx-btn kx-btn-sm kx-btn-primary"
                  onClick={() => handleSelectAccountChange(firstOtherShareable.accountId)}
                >
                  {t.switchToShareable}: {firstOtherShareable.sourceAgentLabel} · {firstOtherShareable.label}
                </button>
              )}
            </div>
          ) : (
            <div className={`ms-sections ${!enabled ? 'is-disabled' : ''}`}>
              {/* Section 1: Target Agents */}
              <section className="ms-sec" data-model-share-section="targets">
                <div className="ms-sec-hd">
                  <div className="ms-sec-title">
                    {t.targetsTitle(selectedTargets.length, compatibleInstalledTargets.length)}
                  </div>
                  <div className="ms-sec-acts">
                    <button
                      type="button"
                      className="ms-mini-btn"
                      disabled={compatibleInstalledTargets.length === 0}
                      onClick={selectAllInstalledTargets}
                    >
                      {t.selectAllInstalled}
                    </button>
                    <button
                      type="button"
                      className="ms-mini-btn"
                      disabled={selectedTargets.length === 0}
                      onClick={clearAllTargets}
                    >
                      {t.clearAll}
                    </button>
                  </div>
                </div>

                {compatibleInstalledTargets.length === 0 ? (
                  <div className="ms-inline-empty">{t.noInstalledTargets}</div>
                ) : (
                  <div className="ms-agent-grid">
                    {compatibleInstalledTargets.map((agent) => {
                      const checked = selectedTargets.includes(agent.id);
                      const hasCustom =
                        checked && Object.prototype.hasOwnProperty.call(perAgentOverrides, agent.id);
                      const customCount = hasCustom ? perAgentOverrides[agent.id].length : 0;
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          className={`ms-agent-chip ${checked ? 'is-selected' : ''}`}
                          onClick={() => toggleTargetAgent(agent.id)}
                        >
                          <span className={`ms-check ${checked ? 'is-checked' : ''}`} aria-hidden="true">
                            {checked && <CheckIcon size={10} />}
                          </span>
                          <span className="ms-agent-copy">
                            <span className="ms-agent-name">{agent.label}</span>
                            <span className="ms-agent-tags">
                              <span className={`ms-bridge-pill is-${agent.effectiveBridge}`}>
                                {getBridgeLabel(agent.effectiveBridge, t)}
                              </span>
                              {hasCustom && (
                                <span className="ms-custom-pill">{t.badgeCustomCount(customCount)}</span>
                              )}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {unavailableTargets.length > 0 && (
                  <div className="ms-unavail-wrap">
                    <span className="ms-unavail-lbl">{t.uninstalledHeading}</span>
                    <div className="ms-unavail-row">
                      {unavailableTargets.map((agent) => (
                        <span
                          key={agent.id}
                          className="ms-agent-muted"
                          aria-disabled="true"
                          title={agent.installed ? t.badgeUnsupported : t.badgeNotInstalled}
                        >
                          <span>{agent.label}</span>
                          <span className="ms-muted-tag">
                            {!agent.installed ? t.badgeNotInstalled : t.badgeUnsupported}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {/* Section 2: Readable Models */}
              <section className="ms-sec" data-model-share-section="models">
                <div className="ms-sec-hd">
                  <div className="ms-sec-title-grp">
                    <span className="ms-sec-title">{t.modelsTitle(activeScopeIds.length, allModels.length)}</span>
                    {sourceTagText && <span className="ms-source-pill">{sourceTagText}</span>}
                  </div>
                  <div className="ms-sec-acts">
                    <button
                      type="button"
                      className="ms-mini-btn"
                      disabled={loadingModels}
                      onClick={() => void fetchModels(selectedAccount.accountId, true, existingRule)}
                    >
                      <RefreshIcon spinning={loadingModels} />
                      <span>{loadingModels ? t.refreshingModels : t.refreshModels}</span>
                    </button>
                  </div>
                </div>

                {/* Scope pill bar (Unified vs per-agent fine-grained selection) */}
                {selectedTargets.length >= 1 && (
                  <div className="ms-scope-wrap" data-model-share-scope="">
                    <div className="ms-scope-bar" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeScope === '__all__'}
                        className={`ms-scope-pill ${activeScope === '__all__' ? 'is-active' : ''}`}
                        onClick={() => setActiveScope('__all__')}
                      >
                        {t.scopeUnified(unifiedModelIds.length)}
                      </button>
                      {selectedTargets.map((agentId) => {
                        const meta = targetById.get(agentId);
                        const isCustom = Object.prototype.hasOwnProperty.call(perAgentOverrides, agentId);
                        const cnt = getCountForAgent(agentId);
                        return (
                          <button
                            key={agentId}
                            type="button"
                            role="tab"
                            aria-selected={activeScope === agentId}
                            className={`ms-scope-pill ${activeScope === agentId ? 'is-active' : ''} ${isCustom ? 'is-custom' : ''}`}
                            onClick={() => setActiveScope(agentId)}
                          >
                            {isCustom && <span className="ms-scope-dot" aria-hidden="true" />}
                            <span>
                              {meta?.label || agentId} ({cnt})
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {activeScope !== '__all__' && (
                      <div className="ms-scope-sub">
                        <span className="ms-scope-hint">
                          {isActiveScopeCustomized
                            ? t.scopeCustomHint(targetById.get(activeScope)?.label || activeScope)
                            : t.scopeInheritHint(targetById.get(activeScope)?.label || activeScope)}
                        </span>
                        {isActiveScopeCustomized && (
                          <button
                            type="button"
                            className="ms-mini-btn is-accent"
                            onClick={() => resetAgentToUnified(activeScope)}
                          >
                            {t.syncToUnified}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Search + Select All / Clear All toolbar */}
                <div className="ms-model-toolbar">
                  <div className="ms-search-wrap">
                    <span className="ms-search-ico" aria-hidden="true">
                      <SearchIcon />
                    </span>
                    <input
                      type="text"
                      className="kx-input ms-search-input"
                      value={modelSearch}
                      placeholder={t.searchPlaceholder}
                      aria-label={t.searchPlaceholder}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(ev) => setModelSearch(ev.target.value)}
                    />
                    {modelSearch && (
                      <button
                        type="button"
                        className="ms-search-clear"
                        aria-label={t.searchClearAria}
                        onClick={() => setModelSearch('')}
                      >
                        <CloseIcon />
                      </button>
                    )}
                  </div>
                  <div className="ms-sec-acts">
                    <button
                      type="button"
                      className="ms-mini-btn"
                      disabled={filteredModels.length === 0}
                      onClick={selectAllVisibleModels}
                    >
                      {t.selectAllModels}
                    </button>
                    <button
                      type="button"
                      className="ms-mini-btn"
                      disabled={filteredModels.length === 0 || activeScopeIds.length === 0}
                      onClick={clearVisibleModels}
                    >
                      {t.clearAllModels}
                    </button>
                  </div>
                </div>

                {modelsError && (
                  <div className="kx-inline-err kx-inline-err-row" role="alert">
                    <span>{modelsError}</span>
                    <button
                      type="button"
                      className="kx-err-retry"
                      onClick={() => void fetchModels(selectedAccount.accountId, true, existingRule)}
                    >
                      {t.retry}
                    </button>
                  </div>
                )}

                {/* Scrollable Model Checklist */}
                <div className="ms-model-list" role="group" aria-label={t.modelsTitle(activeScopeIds.length, allModels.length)}>
                  {loadingModels && allModels.length === 0 ? (
                    <div className="ms-state-box">
                      <span className="kx-spinner kx-spinner-sm" aria-hidden="true" />
                      <span>{t.loadingModels}</span>
                    </div>
                  ) : allModels.length === 0 ? (
                    <div className="ms-inline-empty">{t.emptyModels}</div>
                  ) : filteredModels.length === 0 ? (
                    <div className="ms-inline-empty">{t.emptySearchModels}</div>
                  ) : (
                    filteredModels.map((m) => {
                      const checked = activeScopeSet.has(m.id);
                      const ctxText = formatContextWindow(m.contextWindow);
                      const displayLabel = m.label && m.label !== m.id ? m.label : m.id;
                      const showRawId = Boolean(m.label && m.label !== m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          className={`ms-model-row ${checked ? 'is-selected' : ''}`}
                          onClick={() => toggleModel(m.id)}
                        >
                          <span className={`ms-check ${checked ? 'is-checked' : ''}`} aria-hidden="true">
                            {checked && <CheckIcon size={10} />}
                          </span>
                          <span className="ms-model-copy">
                            <span className="ms-model-name" title={displayLabel}>
                              {displayLabel}
                            </span>
                            {showRawId && (
                              <span className="ms-model-id kx-mono" title={m.id}>
                                {m.id}
                              </span>
                            )}
                          </span>
                          <span className="ms-model-pills">
                            {ctxText && <span className="ms-meta-pill is-ctx kx-mono">{ctxText}</span>}
                            {m.reasoning && <span className="ms-meta-pill is-cap">{t.capReasoning}</span>}
                            {m.vision && <span className="ms-meta-pill is-cap">{t.capVision}</span>}
                            {m.tools && <span className="ms-meta-pill is-cap">{t.capTools}</span>}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
            </div>
          )}

          {saveError && (
            <div className="kx-inline-err" role="alert">
              {saveError}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="ms-ft">
          <div className="ms-ft-left">
            {footerSummary && <span className="ms-ft-summary">{footerSummary}</span>}
            {existingRule && (
              <button
                type="button"
                className="ms-delete-link"
                disabled={saving || deleting}
                onClick={() => void handleDeleteRule()}
              >
                {t.btnDeleteRule}
              </button>
            )}
          </div>
          <div className="ms-ft-acts">
            <button type="button" className="kx-btn kx-btn-sm kx-btn-secondary" disabled={saving || deleting} onClick={onClose}>
              {t.btnCancel}
            </button>
            <button
              type="button"
              className="kx-btn kx-btn-sm kx-btn-primary"
              disabled={!canSave}
              onClick={() => void handleSave()}
            >
              {saving && <span className="kx-spinner kx-spinner-xs" aria-hidden="true" />}
              <span>{saving ? t.btnSaving : t.btnSaveApply}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}

// ---------------------------------------------------------------------------
// 2. ModelShareCardAction (Per-card action right before 「导出」)
// ---------------------------------------------------------------------------

const OPTIMISTIC_SHAREABLE_AGENTS = new Set(['vibe', 'dsh', 'zcode', 'kimi', 'grok']);

export function ModelShareCardAction({
  accountId,
  sourceAgent,
  accountKind,
  locale,
  client,
  toast,
}: ModelShareCardActionProps): React.ReactElement | null {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = useModelShareStore();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!snap.state && !snap.loading) {
      void modelShareStore.load(false).catch(() => {
        // fail-soft while server boots
      });
    }
  }, [snap.state, snap.loading]);

  const acctInfo = snap.state?.accounts.find((a) => a.accountId === accountId);
  const shareable = acctInfo
    ? acctInfo.shareable
    : accountKind === 'token' || OPTIMISTIC_SHAREABLE_AGENTS.has(sourceAgent);

  const rule = snap.state?.shares[accountId] ?? null;
  const active = isRuleActivelySharing(rule);
  const targetCount = active && rule ? rule.targetAgents.length : 0;
  const effectiveModels = active ? getRuleEffectiveModelCount(rule) : 0;

  const targetNames = useMemo(() => {
    if (!active || !rule || !snap.state) return '';
    const byId = new Map(snap.state.targetAgents.map((a) => [a.id, a.label]));
    return rule.targetAgents.map((id) => byId.get(id) || id).join(', ');
  }, [active, rule, snap.state]);

  if (!shareable) return null;

  const label = active ? t.cardBtnActive(targetCount) : t.cardBtnIdle;
  const title = active ? t.cardBtnActiveTitle(effectiveModels, targetNames) : t.cardBtnIdleTitle;

  return (
    <>
      <button
        type="button"
        className={`lite-icon-act ms-card-btn ${active ? 'is-active' : ''}`}
        data-model-share-card-btn={accountId}
        title={title}
        onClick={(ev) => {
          ev.stopPropagation();
          setOpen(true);
        }}
      >
        <ShareNetworkIcon size={11} />
        <span>{label}</span>
      </button>
      {open && (
        <ModelShareModal
          open={open}
          initialAccountId={accountId}
          initialSourceAgent={sourceAgent}
          locale={locale}
          client={client}
          toast={toast}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 3. ModelShareHubAction (Hub header button next to 「导入 RT / 备份」)
// ---------------------------------------------------------------------------

export function ModelShareHubAction({
  locale,
  client,
  toast,
  accountsCount,
}: ModelShareHubActionProps): React.ReactElement {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const snap = useModelShareStore();
  const [open, setOpen] = useState(false);
  const prevCountRef = useRef<number | undefined>(accountsCount);

  useEffect(() => {
    if (!snap.state && !snap.loading) {
      void modelShareStore.load(false).catch(() => {
        // fail-soft while server boots
      });
    }
  }, [snap.state, snap.loading]);

  // Re-sync shareable account list whenever user imports/deletes accounts in LiteAccountsHub
  useEffect(() => {
    if (prevCountRef.current !== accountsCount) {
      prevCountRef.current = accountsCount;
      void modelShareStore.load(true).catch(() => {
        // ignore transient refresh failure
      });
    }
  }, [accountsCount]);

  const activeShareCount = useMemo(() => {
    if (!snap.state) return 0;
    let count = 0;
    for (const rule of Object.values(snap.state.shares)) {
      if (isRuleActivelySharing(rule)) count += 1;
    }
    return count;
  }, [snap.state]);

  return (
    <>
      <button
        type="button"
        className={`ms-hub-btn ${activeShareCount > 0 ? 'has-active' : ''}`}
        data-model-share-hub-btn=""
        title={t.hubBtnTitle}
        onClick={() => setOpen(true)}
      >
        <ShareNetworkIcon size={12} />
        <span>{t.hubBtnLabel}</span>
        {activeShareCount > 0 && <span className="ms-hub-badge">{activeShareCount}</span>}
      </button>
      {open && (
        <ModelShareModal
          open={open}
          locale={locale}
          client={client}
          toast={toast}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 4. ModelShareSection (Dedicated Settings -> Models section)
// ---------------------------------------------------------------------------

interface SectionCopy {
  title: string;
  desc: string;
  manageAll: string;
  refreshAria: string;
  configure: string;
  editShare: string;
  loading: string;
  emptyTitle: string;
  emptyDesc: string;
  statusInactive: string;
  statusActive: (modelCount: number, targetsPreview: string, targetCount: number) => string;
  badgeActive: (modelCount: number) => string;
  badgePaused: string;
  unshareableFootnote: (names: string) => string;
  toggleAria: (label: string) => string;
}

const SECTION_COPY: Record<ExtrasLocale, SectionCopy> = {
  'zh-CN': {
    title: '跨智能体共享模型',
    desc: '按账号将已登录模型（如 Mistral Vibe）开放给 Claude Code、Codex 等已安装智能体，配置后可直接在对话框选用。',
    manageAll: '管理共享',
    refreshAria: '刷新账号与共享状态',
    configure: '配置共享',
    editShare: '管理模型',
    loading: '正在加载可共享账号…',
    emptyTitle: '暂无可共享的 API / Token 账号',
    emptyDesc: '请先在「设置 → 智能体」中登录或导入 Mistral Vibe 或 API Key / Token 账号，即可在此一键开放给其他智能体。',
    statusInactive: '未开启共享 — 点击右侧「配置共享」勾选目标智能体与可读模型',
    statusActive: (mc, preview, tc) =>
      `已开放 ${mc} 个模型给 ${preview}${tc > 3 ? ` 等 ${tc} 个智能体` : ''}`,
    badgeActive: (mc) => `${mc} 模型共享中`,
    badgePaused: '已暂停',
    unshareableFootnote: (names) =>
      `注：${names} 使用专属 OAuth 登录态，无法提取标准 API Key，不参与跨智能体共享。`,
    toggleAria: (label) => `切换「${label}」跨智能体模型共享`,
  },
  en: {
    title: 'Cross-Agent Model Sharing',
    desc: 'Share models from signed-in API/token accounts (e.g. Mistral Vibe) with installed agents like Claude Code and Codex.',
    manageAll: 'Manage sharing',
    refreshAria: 'Refresh shareable accounts',
    configure: 'Configure',
    editShare: 'Edit models',
    loading: 'Loading shareable accounts…',
    emptyTitle: 'No shareable API / token accounts yet',
    emptyDesc: 'Sign in or import a Mistral Vibe or API-key/token account under Settings → Agents to share its models here.',
    statusInactive: 'Not shared — click Configure to pick target agents and readable models',
    statusActive: (mc, preview, tc) =>
      `Sharing ${mc} model${mc === 1 ? '' : 's'} with ${preview}${tc > 3 ? ` +${tc - 3}` : ''}`,
    badgeActive: (mc) => `${mc} shared`,
    badgePaused: 'Paused',
    unshareableFootnote: (names) =>
      `Note: ${names} use proprietary OAuth sessions and cannot be shared as standard API keys.`,
    toggleAria: (label) => `Toggle cross-agent sharing for ${label}`,
  },
  ja: {
    title: 'クロスエージェントモデル共有',
    desc: 'Mistral Vibe などのアカウントのモデルを Claude Code や Codex など他のインストール済みエージェントへ共有します。',
    manageAll: '共有を管理',
    refreshAria: 'アカウントと共有状態を更新',
    configure: '共有設定',
    editShare: 'モデル編集',
    loading: '共有可能なアカウントを読み込み中…',
    emptyTitle: '共有可能な API / トークンアカウントがありません',
    emptyDesc: '「設定 → エージェント」で Mistral Vibe や API キーアカウントを追加すると、ここで共有設定できます。',
    statusInactive: '共有オフ — 「共有設定」から対象エージェントとモデルを選択してください',
    statusActive: (mc, preview, tc) =>
      `${mc} 件のモデルを ${preview}${tc > 3 ? ` 他${tc - 3}件` : ''} に共有中`,
    badgeActive: (mc) => `${mc} 件共有中`,
    badgePaused: '一時停止',
    unshareableFootnote: (names) =>
      `注：${names} は専用 OAuth 認証のため標準 API キー共有の対象外です。`,
    toggleAria: (label) => `${label} のクロスエージェント共有を切り替え`,
  },
};

export function ModelShareSection({
  locale,
  client,
  toast,
}: ModelShareSectionProps): React.ReactElement {
  const loc = normalizeLocale(locale);
  const t = COPY[loc];
  const st = SECTION_COPY[loc];
  const snap = useModelShareStore();
  const [modalTarget, setModalTarget] = useState<{
    accountId?: string | null;
    sourceAgent?: string | null;
  } | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  useEffect(() => {
    void modelShareStore.load(true).catch(() => {
      // fail-soft on initial load
    });
  }, []);

  const shareableAccounts = useMemo(
    () => (snap.state?.accounts ?? []).filter((a) => a.shareable),
    [snap.state?.accounts],
  );

  const unshareableAccounts = useMemo(
    () => (snap.state?.accounts ?? []).filter((a) => !a.shareable),
    [snap.state?.accounts],
  );

  const targetLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ag of snap.state?.targetAgents ?? []) {
      map.set(ag.id, ag.label);
    }
    return map;
  }, [snap.state?.targetAgents]);

  const handleQuickToggle = useCallback(
    async (acct: ShareableAccountInfo, rule: AccountModelShareRule | null) => {
      if (togglingId) return;
      if (!rule || rule.targetAgents.length === 0 || rule.models.length === 0) {
        setModalTarget({ accountId: acct.accountId, sourceAgent: acct.sourceAgent });
        return;
      }
      setTogglingId(acct.accountId);
      try {
        const nextRule: AccountModelShareRule = {
          ...rule,
          enabled: !rule.enabled,
          updatedAt: new Date().toISOString(),
        };
        const res = await modelShareApi.saveRule(nextRule);
        modelShareStore.setState(res.state);
        notifyCatalogRefresh(client, rule.targetAgents);
        const acctLabel = acct.label || acct.accountId;
        if (nextRule.enabled) {
          toast?.(t.toastSaved(acctLabel, nextRule.targetAgents.length), true);
        } else {
          toast?.(t.toastDisabled(acctLabel), true);
        }
      } catch (err) {
        toast?.(err instanceof Error ? err.message : t.errSave, false);
      } finally {
        setTogglingId(null);
      }
    },
    [togglingId, client, toast, t],
  );

  const handleRefresh = useCallback(() => {
    void modelShareStore.load(true).catch(() => {
      /* ignore transient refresh failure */
    });
  }, []);

  const unshareableSummary = useMemo(() => {
    if (unshareableAccounts.length === 0) return '';
    const uniqueLabels = [...new Set(unshareableAccounts.map((a) => a.sourceAgentLabel || a.sourceAgent))];
    return uniqueLabels.join(loc === 'zh-CN' || loc === 'ja' ? '、' : ', ');
  }, [unshareableAccounts, loc]);

  return (
    <section
      className="ms-sec"
      data-setting="models.share"
      data-kitsune-model-share-section=""
    >
      <div className="ms-sec-head">
        <div className="ms-sec-head-copy">
          <div className="ms-sec-title-row">
            <span className="ms-sec-ico" aria-hidden="true">
              <ShareNetworkIcon size={14} />
            </span>
            <h3 className="ms-sec-title">{st.title}</h3>
          </div>
          <p className="ms-sec-desc">{st.desc}</p>
        </div>
        <div className="ms-sec-head-acts">
          <button
            type="button"
            className="ms-sec-icon-btn"
            aria-label={st.refreshAria}
            title={st.refreshAria}
            disabled={snap.loading}
            onClick={handleRefresh}
          >
            <RefreshIcon spinning={snap.loading} />
          </button>
          <button
            type="button"
            className="ms-sec-manage-btn"
            onClick={() => setModalTarget({})}
          >
            <ShareNetworkIcon size={12} />
            <span>{st.manageAll}</span>
          </button>
        </div>
      </div>

      <div className="ms-sec-card">
        {snap.loading && !snap.state ? (
          <div className="ms-sec-empty">
            <span className="kx-spinner kx-spinner-sm" aria-hidden="true" />
            <span>{st.loading}</span>
          </div>
        ) : snap.error && !snap.state ? (
          <div className="ms-sec-empty">
            <span>{snap.error}</span>
            <button type="button" className="ms-sec-cfg-btn is-edit" onClick={handleRefresh}>
              {t.retry}
            </button>
          </div>
        ) : shareableAccounts.length === 0 ? (
          <div className="ms-sec-empty is-col">
            <div className="ms-sec-empty-title">{st.emptyTitle}</div>
            <div className="ms-sec-empty-desc">{st.emptyDesc}</div>
          </div>
        ) : (
          <div className="ms-sec-rows">
            {shareableAccounts.map((acct) => {
              const rule = snap.state?.shares[acct.accountId] ?? null;
              const active = isRuleActivelySharing(rule);
              const hasSavedTargets = Boolean(rule && rule.targetAgents.length > 0 && rule.models.length > 0);
              const modelCount = rule ? getRuleEffectiveModelCount(rule) : 0;
              const targetPreview = rule
                ? rule.targetAgents
                    .slice(0, 3)
                    .map((id) => targetLabelMap.get(id) || id)
                    .join(loc === 'zh-CN' || loc === 'ja' ? '、' : ', ')
                : '';

              return (
                <div
                  key={acct.accountId}
                  className={`ms-sec-row ${active ? 'is-active' : ''}`}
                  data-model-share-row={acct.accountId}
                >
                  <div className="ms-sec-row-main">
                    <div className="ms-sec-row-top">
                      <span className="ms-sec-acct-agent">{acct.sourceAgentLabel || acct.sourceAgent}</span>
                      <span className="ms-sec-acct-sep" aria-hidden="true">·</span>
                      <span className="ms-sec-acct-name">{acct.label || acct.accountId}</span>
                      <span className="ms-proto-pill">{getProtocolLabel(acct.protocolKind, t)}</span>
                      {active ? (
                        <span className="ms-sec-status-pill is-on">{st.badgeActive(modelCount)}</span>
                      ) : hasSavedTargets ? (
                        <span className="ms-sec-status-pill is-paused">{st.badgePaused}</span>
                      ) : null}
                    </div>
                    <div className="ms-sec-row-sub">
                      {active && rule
                        ? st.statusActive(modelCount, targetPreview, rule.targetAgents.length)
                        : st.statusInactive}
                    </div>
                  </div>
                  <div className="ms-sec-row-ctrl">
                    {hasSavedTargets && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={active}
                        aria-label={st.toggleAria(acct.label || acct.accountId)}
                        className={`ms-switch ${active ? 'is-on' : ''}`}
                        disabled={togglingId === acct.accountId}
                        onClick={() => void handleQuickToggle(acct, rule)}
                      >
                        <span className="ms-switch-thumb" />
                      </button>
                    )}
                    <button
                      type="button"
                      className={`ms-sec-cfg-btn ${active ? 'is-edit' : 'is-primary'}`}
                      data-model-share-cfg-btn={acct.accountId}
                      onClick={() =>
                        setModalTarget({
                          accountId: acct.accountId,
                          sourceAgent: acct.sourceAgent,
                        })
                      }
                    >
                      {active || hasSavedTargets ? st.editShare : st.configure}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {unshareableSummary && (
          <div className="ms-sec-footnote">{st.unshareableFootnote(unshareableSummary)}</div>
        )}
      </div>

      {modalTarget !== null && (
        <ModelShareModal
          open
          initialAccountId={modalTarget.accountId ?? null}
          initialSourceAgent={modalTarget.sourceAgent ?? null}
          locale={locale}
          client={client}
          toast={toast}
          onClose={() => setModalTarget(null)}
        />
      )}
    </section>
  );
}
