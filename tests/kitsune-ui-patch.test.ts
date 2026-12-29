import { transformSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveEffectiveBridgeMode } from '../src/extras/ModelShareModal';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const liveVendorDir = path.join(root, 'vendor');
const liveRendererDir = path.join(liveVendorDir, 'renderer');

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function copyFileIfExists(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function setupSandboxVendor(): string {
  const sandboxVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-ui-patch-'));
  const sandboxRenderer = path.join(sandboxVendor, 'renderer');

  copyFileIfExists(path.join(liveVendorDir, 'manifest.json'), path.join(sandboxVendor, 'manifest.json'));
  copyFileIfExists(path.join(liveRendererDir, 'integrity.json'), path.join(sandboxRenderer, 'integrity.json'));

  const filesToCopy = [
    'assets/react-vendor-NrB_b0s1.js',
    'assets/triage-pending-lCQ0IVcJ.js',
    'assets/browser-shell-ySQ-EQV8.js',
    'assets/media-stream-jQAMA3zy.js',
    'assets/desktop-app-CxaLn7oG.js',
    'assets/reading-zoom-qwdZ1T5c.js',
    'assets/i18n-ja-D3POLEzl.js',
    'assets/index-BcOibvcg.js',
    'assets/triage-live-board-DcMj1ZyG.js',
    'assets/back-link-CjrrYOzb.js',
    'assets/settings-modal-CejBoFnQ.js',
    'assets/locked-section-Dwrh7pYh.js',
    'assets/index-Y0VoBNNF.css',
    'assets/worklog-ui.js',
  ];
  for (const rel of filesToCopy) {
    copyFileIfExists(path.join(liveRendererDir, rel), path.join(sandboxRenderer, rel));
  }
  return sandboxVendor;
}

describe('kitsune built-in agent UI & 3-mode permission patches (patch-ui.mjs)', () => {
  it('applies cleanly, is strictly idempotent, passes --verify, and keeps valid JS/CSS syntax', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = setupSandboxVendor();
    const sandboxAssets = path.join(sandboxVendor, 'renderer', 'assets');

    try {
      const runPatch = (args: string[] = []) =>
        spawnSync(process.execPath, [path.join(root, 'scripts', 'patch-ui.mjs'), ...args], {
          cwd: root,
          env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxVendor },
          encoding: 'utf8',
        });

      const pass1 = runPatch();
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      const trackedFiles = [
        'triage-pending-lCQ0IVcJ.js',
        'index-BcOibvcg.js',
        'desktop-app-CxaLn7oG.js',
        'locked-section-Dwrh7pYh.js',
        'back-link-CjrrYOzb.js',
        'index-Y0VoBNNF.css',
        'kitsune-extras-ui.js',
      ];
      const hashesAfterPass1 = new Map(
        trackedFiles.map((file) => [file, sha256File(path.join(sandboxAssets, file))]),
      );

      // Second pass must be a strict no-op
      const pass2 = runPatch();
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0');
      for (const file of trackedFiles) {
        expect(sha256File(path.join(sandboxAssets, file))).toBe(hashesAfterPass1.get(file));
      }

      // --verify pass must succeed
      const verify = runPatch(['--verify']);
      expect(verify.status, verify.stderr || verify.stdout).toBe(0);

      const tpSrc = fs.readFileSync(path.join(sandboxAssets, 'triage-pending-lCQ0IVcJ.js'), 'utf8');
      const bcSrc = fs.readFileSync(path.join(sandboxAssets, 'index-BcOibvcg.js'), 'utf8');
      const daSrc = fs.readFileSync(path.join(sandboxAssets, 'desktop-app-CxaLn7oG.js'), 'utf8');
      const lsSrc = fs.readFileSync(path.join(sandboxAssets, 'locked-section-Dwrh7pYh.js'), 'utf8');
      const blSrc = fs.readFileSync(path.join(sandboxAssets, 'back-link-CjrrYOzb.js'), 'utf8');
      const cssSrc = fs.readFileSync(path.join(sandboxAssets, 'index-Y0VoBNNF.css'), 'utf8');
      const extrasSrc = fs.readFileSync(path.join(sandboxAssets, 'kitsune-extras-ui.js'), 'utf8');

      // Syntax validation on every patched JS & CSS asset
      for (const [label, src] of [
        ['triage-pending', tpSrc],
        ['index-BcOibvcg', bcSrc],
        ['desktop-app', daSrc],
        ['locked-section', lsSrc],
        ['back-link', blSrc],
        ['kitsune-extras-ui', extrasSrc],
      ] as const) {
        expect(() => transformSync(src, { loader: 'js', format: 'esm' }), `syntax error in ${label}`).not.toThrow();
      }
      expect(() => transformSync(cssSrc, { loader: 'css' })).not.toThrow();

      // 1. Built-in `kitsune` UI wiring assertions
      expect(tpSrc).toContain('function yI(e){if(e==="jay"||e==="kitsune")return{kind:"mark"};');
      expect(tpSrc).toContain('Tgt={kitsune:{label:"Kitsune",shortLabel:"Kitsune",');
      expect(tpSrc).toContain('const q9e=["kitsune","claude",');
      expect(tpSrc).toContain('"config.agentAdvantageKitsune":"Built-in minimalist Kitsune agent');
      expect(tpSrc).toContain('"config.agentAdvantageKitsune":"Kitsune 内置极简智能体');
      expect(bcSrc).toContain('"config.agentAdvantageKitsune":"Kitsune 組み込みのミニマルエージェント');

      expect(blSrc).toContain('const AX={kitsune:"chat-completions",');
      expect(blSrc).toContain('_E=new Set(["kitsune","zcode","opencode"]);');
      expect(blSrc).toContain('const Mp={kitsune:["anthropic","openai","openai-compatible"],');

      expect(lsSrc).toContain('Hh=new Set(["kitsune","claude",');
      expect(extrasSrc).toContain('kitsune:{abbr:"KT",tone:"kitsune"}');
      expect(cssSrc).toContain('.ad-monogram.is-kitsune');

      // 2. 5-Mode permission management restoration & risk-gradient color assertions
      expect(tpSrc).toContain('approvalPlan:"只读规划",');
      expect(tpSrc).toContain('approvalAcceptEdits:"自动编辑",');
      expect(tpSrc).toContain('approvalWorkspace:"工作区",');
      expect(tpSrc).toContain('approvalPlan:"Read-only",');
      expect(tpSrc).toContain('approvalAcceptEdits:"Auto Edit",');
      expect(tpSrc).toContain('approvalWorkspace:"Workspace",');
      expect(tpSrc).toContain('approvalPlan:"読み取り専用",');
      expect(tpSrc).toContain('approvalAcceptEdits:"自動編集",');
      expect(tpSrc).toContain('approvalWorkspace:"ワークスペース",');

      expect(blSrc).toContain('/*kitsune-perm-ui-v2*/');
      expect(blSrc).toContain('/*kitsune-perm-ace-v3*/');
      expect(blSrc).toContain('/*kitsune-perm-ece-v2*/');
      expect(blSrc).toContain('const cacheWrite=cacheObj?(cacheObj.write??null):(tr?.latestCacheWrite??null);');
      expect(blSrc).toContain('onOpenTui:v&&(ne==="claude"||ne==="codex"||ne==="kitsune")?');
      expect(blSrc).toContain('tail:jt?t.jsx(eS,{rung:jt,onRung:S,t:n,placement:"route"})');
      expect(blSrc).not.toContain('if(e!=="auto"||l!==(a==="route"))return null;');

      // Behavioral verification of Composer 5-tier permission helpers (ordered safest -> highest privilege)
      const helperStart = blSrc.indexOf('function kitsuneNormPermMode(');
      const helperEnd = blSrc.indexOf('function kitsunePermShield(');
      expect(helperStart).toBeGreaterThan(-1);
      expect(helperEnd).toBeGreaterThan(helperStart);
      const evalHelpers = new Function(
        `${blSrc.slice(helperStart, helperEnd)}; return { kitsuneNormPermMode, kitsunePermOptions, kitsunePermTitle };`,
      )() as {
        kitsuneNormPermMode: (v: string) => string;
        kitsunePermOptions: (loc: string) => Array<{ id: string; label: string; desc: string; tone: string }>;
        kitsunePermTitle: (loc: string) => string;
      };

      expect(evalHelpers.kitsuneNormPermMode('plan')).toBe('plan');
      expect(evalHelpers.kitsuneNormPermMode('read-only')).toBe('plan');
      expect(evalHelpers.kitsuneNormPermMode('auto')).toBe('auto');
      expect(evalHelpers.kitsuneNormPermMode('ask')).toBe('auto');
      expect(evalHelpers.kitsuneNormPermMode('acceptEdits')).toBe('acceptEdits');
      expect(evalHelpers.kitsuneNormPermMode('accept-edits')).toBe('acceptEdits');
      expect(evalHelpers.kitsuneNormPermMode('workspace')).toBe('workspace');
      expect(evalHelpers.kitsuneNormPermMode('bypassPermissions')).toBe('bypassPermissions');
      expect(evalHelpers.kitsuneNormPermMode('full')).toBe('bypassPermissions');

      for (const [loc, expectedLabels] of [
        ['zh-CN', ['只读规划', '询问确认', '自动编辑', '工作区', '全权限']],
        ['en', ['Read-only', 'Ask', 'Auto Edit', 'Workspace', 'Full']],
        ['ja', ['読み取り専用', '確認あり', '自動編集', 'ワークスペース', 'フル権限']],
      ] as const) {
        const opts = evalHelpers.kitsunePermOptions(loc);
        expect(opts.map((o) => o.id)).toEqual(['plan', 'auto', 'acceptEdits', 'workspace', 'bypassPermissions']);
        expect(opts.map((o) => o.tone)).toEqual(['plan', 'auto', 'edit', 'workspace', 'full']);
        expect(opts.map((o) => o.label)).toEqual([...expectedLabels]);
        expect(opts.every((o) => o.desc.length > 0)).toBe(true);
      }

      // Settings -> Agents 5-mode selector, gp summary, top-level Default Agent Permission row
      expect(lsSrc).toContain(
        'Xe=u.useMemo(()=>[{value:"plan",label:r.approvalPlan||"Read-only"},{value:"auto",label:r.approvalAuto},{value:"acceptEdits",label:r.approvalAcceptEdits||"Auto Edit"},{value:"workspace",label:r.approvalWorkspace||"Workspace"},{value:"bypassPermissions",label:r.approvalBypass}]',
      );
      expect(lsSrc).toContain(
        'hint:Y==="plan"?(r.approvalPlanHint||r.approvalAutoHint):Y==="auto"?r.approvalAutoHint:Y==="acceptEdits"?',
      );
      expect(lsSrc).toContain(
        's.approvalMode==="plan"?(n.approvalPlan||"Read-only"):s.approvalMode==="auto"?n.approvalAuto:s.approvalMode==="acceptEdits"?',
      );
      expect(lsSrc).toContain('/*kitsune-default-perm-row-v2*/');
      expect(lsSrc).toContain('anchor:"agents.approval"');

      // Settings Search aJ access & autoCompact rows include kitsune & 5-mode aliases
      expect(daSrc).toContain(
        '"只读","规划","plan","read-only","询问","ask","自动编辑","acceptEdits","工作区","全权限"',
      );
      expect(daSrc).toContain(
        'agents:["kitsune","claude","codex","antigravity","vibe","opencode","kimi","grok","qwen","zcode","codebuddy"]}',
      );
      expect(daSrc).toContain(
        '{row:"autoCompact",alias:["auto-compact","auto compact","autocompact","compact","压缩","自动压缩","触发点","trigger","context","上下文"],agents:["kitsune","claude","codex"]}',
      );
      expect(lsSrc).toContain('const Oh=[50,60,70,80,85,90];');
      expect(lsSrc).toContain('hint:t==="kitsune"?');

      // CSS visibility & 5-tier risk-gradient permission pill/option styles
      expect(cssSrc).toContain('[data-composer-approval]{display:inline-flex!important;align-items:center}');
      expect(cssSrc).toContain('.kitsune-perm-popover{width:336px;max-width:calc(100vw - 24px)}');
      expect(cssSrc).toContain('.kitsune-perm-pill.is-plan,.kitsune-perm-route.is-plan{color:var(--th-ok)}');
      expect(cssSrc).toContain('.kitsune-perm-pill.is-auto,.kitsune-perm-route.is-auto{color:var(--th-info)}');
      expect(cssSrc).toContain('.kitsune-perm-pill.is-edit,.kitsune-perm-route.is-edit{color:var(--th-warn)}');
      expect(cssSrc).toContain('.kitsune-perm-pill.is-workspace,.kitsune-perm-route.is-workspace{color:var(--th-act,#f97316)}');
      expect(cssSrc).toContain('.kitsune-perm-pill.is-full,.kitsune-perm-route.is-full{color:var(--th-err)}');
      expect(cssSrc).toContain('.kitsune-perm-opt.is-full .kitsune-perm-opt-title{color:var(--th-err)}');
      expect(cssSrc).toContain('.kitsune-perm-opt.is-active');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('ModelShareModal resolveEffectiveBridgeMode for kitsune', () => {
  const kitsuneTarget = {
    id: 'kitsune',
    label: 'Kitsune',
    installed: true,
    supported: true,
    bridgeMode: 'direct' as const,
  };

  it('supports direct multi-protocol routing for anthropic, openai, and openai-compatible', () => {
    expect(resolveEffectiveBridgeMode('anthropic', kitsuneTarget)).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveEffectiveBridgeMode('openai', kitsuneTarget)).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveEffectiveBridgeMode('openai-compatible', kitsuneTarget)).toEqual({
      supported: true,
      bridgeMode: 'direct',
    });
    expect(resolveEffectiveBridgeMode('google', kitsuneTarget)).toEqual({
      supported: false,
      bridgeMode: 'unsupported',
    });
  });
});
