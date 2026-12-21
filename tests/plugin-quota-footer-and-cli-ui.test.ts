import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const liveVendorDir = path.join(root, 'vendor');
const liveRendererDir = path.join(liveVendorDir, 'renderer');

const SANDBOX_RENDERER_FILES = [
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

function copyFileIfExists(src: string, dst: string) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function createSandboxVendor(): string {
  const sandboxVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'kitsune-pq-footer-cli-'));
  const sandboxRenderer = path.join(sandboxVendor, 'renderer');
  copyFileIfExists(path.join(liveVendorDir, 'manifest.json'), path.join(sandboxVendor, 'manifest.json'));
  copyFileIfExists(path.join(liveRendererDir, 'integrity.json'), path.join(sandboxRenderer, 'integrity.json'));
  for (const rel of SANDBOX_RENDERER_FILES) {
    copyFileIfExists(path.join(liveRendererDir, rel), path.join(sandboxRenderer, rel));
  }
  return sandboxVendor;
}

function runPatchUi(sandboxVendor: string, args: string[] = []) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'patch-ui.mjs'), ...args], {
    cwd: root,
    env: { ...process.env, KITSUNE_VENDOR_DIR: sandboxVendor },
    encoding: 'utf8',
  });
}

function findBalancedEnd(str: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let inStr: string | null = null;
  let esc = false;
  for (let i = openIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractYrFunction(src: string): string {
  const start = src.indexOf('function yr(t){');
  if (start === -1) throw new Error('yr(t) not found');
  const braceOpen = src.indexOf('{', start);
  const braceClose = findBalancedEnd(src, braceOpen, '{', '}');
  if (braceClose === -1) throw new Error('unbalanced yr(t)');
  return src.slice(start, braceClose + 1);
}

function extractQjCliStatusHandler(src: string): string {
  const start = src.indexOf('Ae(t,"cliStatus",A=>{');
  if (start === -1) throw new Error('Qj cliStatus handler not found');
  const arrowIdx = src.indexOf('A=>{', start);
  const braceOpen = src.indexOf('{', arrowIdx);
  const braceClose = findBalancedEnd(src, braceOpen, '{', '}');
  if (braceClose === -1) throw new Error('unbalanced Qj cliStatus handler');
  return src.slice(arrowIdx, braceClose + 1);
}

describe('Task 1 (plugin quota pill in composer footer) & Task 3 P1 (cliUninstalling error cleanup)', () => {
  it('patches sandbox vendor cleanly, moves quota pill to footer, keeps sheet-mode modal host, verifies syntax & idempotency', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = createSandboxVendor();
    const sandboxAssets = path.join(sandboxVendor, 'renderer', 'assets');

    try {
      const pass1 = runPatchUi(sandboxVendor);
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      const pass2 = runPatchUi(sandboxVendor);
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0, applied=0');

      const verify = runPatchUi(sandboxVendor, ['--verify']);
      expect(verify.status, verify.stderr || verify.stdout).toBe(0);

      const blSrc = fs.readFileSync(path.join(sandboxAssets, 'back-link-CjrrYOzb.js'), 'utf8');
      const lsSrc = fs.readFileSync(path.join(sandboxAssets, 'locked-section-Dwrh7pYh.js'), 'utf8');
      const extrasSrc = fs.readFileSync(path.join(sandboxAssets, 'kitsune-extras-ui.js'), 'utf8');
      const cssSrc = fs.readFileSync(path.join(sandboxAssets, 'index-Y0VoBNNF.css'), 'utf8');

      // Task 1: lazy decls + stripped toolbar + footer left mount + sheet-mode modal host outside !Bn
      expect(blSrc).toContain('/*kitsune-plugin-quota-lazy-v2*/');
      expect(blSrc).not.toContain('/*kitsune-plugin-quota-lazy-v1*/');
      expect(blSrc).not.toContain('/*kitsune-plugin-quota-toolbar-v1*/');
      expect(blSrc).toContain('/*kitsune-dispatch-toolbar-v1*/I&&$&&t.jsx(uS,');
      expect(blSrc).toContain(
        '/*kitsune-plugin-modal-host-v1*/t.jsx(kitsunePluginPanelModalHostWrap,{locale:li,toast:vn}),!Bn&&t.jsxs("div",{className:"kitsune-composer-footer kitsune-composer-footer-v5","data-composer":"session-git",',
      );
      expect(blSrc).toContain(
        't.jsx(kitsuneLeftQuota,{agent:p,model:x,t:n}),/*kitsune-plugin-quota-footer-v1*/t.jsx(kitsunePluginQuotaPillWrap,{agentId:p??null,modelId:x??null,models:m,routeLabel:Ta??null,busy:!!o,locale:li,toast:vn,renderModalHost:!1}),t.jsx(DW,{sessionKey:Se??null})',
      );
      expect(blSrc.indexOf('/*kitsune-plugin-modal-host-v1*/')).toBeLessThan(
        blSrc.indexOf('!Bn&&t.jsxs("div",{className:"kitsune-composer-footer'),
      );
      expect(blSrc.indexOf('/*kitsune-plugin-quota-footer-v1*/')).toBeGreaterThan(
        blSrc.indexOf('"data-composer-foot-left":""'),
      );
      expect(blSrc.indexOf('/*kitsune-plugin-quota-footer-v1*/')).toBeLessThan(
        blSrc.indexOf('"data-composer-foot-right":""'),
      );

      // CSS grammar check (24px footer pill + container truncation + no-drag overlay)
      const extStart = cssSrc.indexOf('/*kitsune-extras-css-start*/');
      const extEnd = cssSrc.indexOf('/*kitsune-extras-css-end*/');
      expect(extEnd).toBeGreaterThan(extStart);
      const extCss = cssSrc.slice(extStart, extEnd);
      expect(extCss).toMatch(/\.kx-pq-pill\{[^}]*height:24px/);
      expect(extCss).toMatch(/\.kx-pq-pill\{[^}]*border-radius:6px/);
      expect(extCss).toMatch(/\.kx-pq-pill\{[^}]*font-size:11px/);
      expect(extCss).toMatch(/\.kx-pq-pill\{[^}]*padding:0 7px/);
      expect(extCss).toMatch(/\.kx-pq-pill\{[^}]*flex-shrink:1/);
      expect(extCss).toMatch(/\.kx-pq-pill\{[^}]*min-width:0/);
      expect(extCss).toContain('var(--edge-default)');
      expect(extCss).toContain('var(--th-badge-warn-border)');
      expect(extCss).toContain('var(--th-badge-err-border)');
      expect(extCss).toContain('var(--focus-ring)');
      expect(extCss).toContain('.kitsune-foot-left .kx-pq-pill');
      expect(extCss).toContain('@container session-pane');
      expect(extCss).toMatch(/\.kx-pp-overlay\{[^}]*-webkit-app-region:no-drag/);

      // Task 3 P1: markers preserved + new error-clear markers present
      expect(lsSrc).toContain('/*kitsune-cli-bg-yr-v1*/');
      expect(lsSrc).toContain('/*kitsune-cli-bg-qj-v1*/');
      expect(lsSrc).toContain('/*kitsune-cli-uninst-err-yr-v1*/');
      expect(lsSrc).toContain('/*kitsune-cli-uninst-err-qj-v1*/');

      // Syntax validation via esbuild
      expect(() => transformSync(blSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(lsSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(extrasSrc, { loader: 'js', format: 'esm' })).not.toThrow();
      expect(() => transformSync(cssSrc, { loader: 'css' })).not.toThrow();
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });

  it('upgrades an already-patched v1.2.10 sandbox bundle (strips toolbar mount, upgrades lazy-v1 -> lazy-v2, idempotent on pass 2)', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = createSandboxVendor();
    const blPath = path.join(sandboxVendor, 'renderer', 'assets', 'back-link-CjrrYOzb.js');

    try {
      // Simulate a v1.2.10 pre-patched back-link bundle with toolbar mount + lazy-v1
      let bl = fs.readFileSync(blPath, 'utf8');
      const ddeAnchor = 'function Dde({rows:e,sourceRow:n,cascadePos:s,leaving:a=!1,t:r}){';
      const liveLazyStart = bl.indexOf(
        'kitsuneDispatchLiveLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner})));',
      );
      const ddeIdx = bl.indexOf(ddeAnchor, liveLazyStart);
      expect(liveLazyStart).toBeGreaterThanOrEqual(0);
      expect(ddeIdx).toBeGreaterThan(liveLazyStart);
      bl =
        bl.slice(0, liveLazyStart) +
        'kitsuneDispatchLiveLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.AgentDispatchLiveBanner})));/*kitsune-plugin-quota-lazy-v1*/const kitsunePluginQuotaPillLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackComposerQuotaPill}))),kitsunePluginPickerQuotaLazy=d.lazy(()=>import("./kitsune-extras-ui.js").then(m=>({default:m.PluginPackPickerQuotaBadge})));function kitsunePluginQuotaPillWrap(e){const n=ir()?.client??null;return t.jsx(d.Suspense,{fallback:null,children:t.jsx(kitsunePluginQuotaPillLazy,{...e,client:n})})}' +
        bl.slice(ddeIdx);
      bl = bl.replace(
        '/*kitsune-plugin-modal-host-v1*/t.jsx(kitsunePluginPanelModalHostWrap,{locale:li,toast:vn}),',
        '',
      );
      bl = bl.replace(
        '/*kitsune-plugin-quota-footer-v1*/t.jsx(kitsunePluginQuotaPillWrap,{agentId:p??null,modelId:x??null,models:m,routeLabel:Ta??null,busy:!!o,locale:li,toast:vn,renderModalHost:!1}),',
        '',
      );
      const tbAnchor = '/*kitsune-dispatch-toolbar-v1*/I&&$&&t.jsx(uS,';
      expect(bl).toContain(tbAnchor);
      bl = bl.replace(
        tbAnchor,
        () =>
          '/*kitsune-dispatch-toolbar-v1*/t.jsx(kitsunePluginQuotaPillWrap,{agentId:p??null,modelId:x??null,models:m,routeLabel:Ta??null,busy:!!o,locale:li,toast:vn}),/*kitsune-plugin-quota-toolbar-v1*/I&&$&&t.jsx(uS,',
      );
      fs.writeFileSync(blPath, bl, 'utf8');

      const pass1 = runPatchUi(sandboxVendor);
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);

      const upgraded = fs.readFileSync(blPath, 'utf8');
      expect(upgraded).toContain('/*kitsune-plugin-quota-lazy-v2*/');
      expect(upgraded).not.toContain('/*kitsune-plugin-quota-lazy-v1*/');
      expect(upgraded).not.toContain('/*kitsune-plugin-quota-toolbar-v1*/');
      expect(upgraded).toContain('/*kitsune-dispatch-toolbar-v1*/I&&$&&t.jsx(uS,');
      expect(upgraded).toContain('/*kitsune-plugin-modal-host-v1*/');
      expect(upgraded).toContain('/*kitsune-plugin-quota-footer-v1*/');
      expect(() => transformSync(upgraded, { loader: 'js', format: 'esm' })).not.toThrow();

      const pass2 = runPatchUi(sandboxVendor);
      expect(pass2.status, pass2.stderr || pass2.stdout).toBe(0);
      expect(pass2.stdout).toContain('filesChanged=0, applied=0');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });

  it('clears cliUninstalling on error, cancel, node-needed, and completion in both yr(t) and Qj cliStatus handlers', () => {
    if (!fs.existsSync(liveRendererDir)) return;

    const sandboxVendor = createSandboxVendor();
    const lsPath = path.join(sandboxVendor, 'renderer', 'assets', 'locked-section-Dwrh7pYh.js');

    try {
      const pass1 = runPatchUi(sandboxVendor);
      expect(pass1.status, pass1.stderr || pass1.stdout).toBe(0);
      const lsSrc = fs.readFileSync(lsPath, 'utf8');

      // 1) Execute extracted yr(t) in vm
      const yrCode = extractYrFunction(lsSrc);
      const listeners: Array<(frame: Record<string, unknown>) => void> = [];
      const mockClient = {
        onFrame(fn: (frame: Record<string, unknown>) => void) {
          listeners.push(fn);
        },
      };
      const yrCtx = vm.createContext({
        vl: new WeakMap(),
        nu: (r: unknown) => r === 'managed-by-host',
        pn: (obj: Record<string, unknown>, id: string, val: unknown) => {
          const next = { ...obj };
          if (val == null) delete next[id];
          else next[id] = val;
          return next;
        },
      });
      const yrFn = vm.runInContext(`(${yrCode})`, yrCtx) as (c: typeof mockClient) => {
        cliUninstalling: Set<string>;
        cliUpdating: Set<string>;
        cliError: Record<string, string>;
        _qjMounted: boolean;
      };
      const cache = yrFn(mockClient);
      expect(listeners).toHaveLength(1);
      const emitYr = listeners[0];

      // Generic error during uninstall
      cache.cliUninstalling = new Set(['claude']);
      cache.cliUpdating = new Set(['claude']);
      emitYr({ type: 'cliStatus', id: 'claude', phase: 'error', message: 'uninstall boom', reason: 'failed' });
      expect(cache.cliUninstalling.has('claude')).toBe(false);
      expect(cache.cliUpdating.has('claude')).toBe(false);
      expect(cache.cliError.claude).toBe('uninstall boom');

      // Cancelled error during uninstall
      cache.cliUninstalling = new Set(['codex']);
      cache.cliUpdating = new Set(['codex']);
      emitYr({ type: 'cliStatus', id: 'codex', phase: 'error', reason: 'cancelled' });
      expect(cache.cliUninstalling.has('codex')).toBe(false);
      expect(cache.cliUpdating.has('codex')).toBe(false);
      expect('codex' in cache.cliError).toBe(false);

      // Managed error (`nu(reason)`) during uninstall
      cache.cliUninstalling = new Set(['gemini']);
      cache.cliUpdating = new Set(['gemini']);
      emitYr({ type: 'cliStatus', id: 'gemini', phase: 'error', reason: 'managed-by-host' });
      expect(cache.cliUninstalling.has('gemini')).toBe(false);
      expect(cache.cliUpdating.has('gemini')).toBe(false);

      // Normal completion during uninstall
      cache.cliUninstalling = new Set(['vibe']);
      cache.cliUpdating = new Set(['vibe']);
      emitYr({ type: 'cliStatus', id: 'vibe', phase: 'done' });
      expect(cache.cliUninstalling.has('vibe')).toBe(false);
      expect(cache.cliUpdating.has('vibe')).toBe(false);

      // 2) Execute extracted Qj cliStatus handler in vm across all terminal branches
      const qjCode = extractQjCliStatusHandler(lsSrc);
      const runQjScenario = (
        initialUninstalling: string[],
        frame: Record<string, unknown>,
        installed = true,
      ) => {
        let stateZ = new Set(initialUninstalling);
        let stateW = new Set(initialUninstalling);
        let stateT: Record<string, string> = {};
        let stateF = new Set<string>();
        const toasts: Array<{ msg: string; ok?: boolean }> = [];
        const ctx = vm.createContext({
          Z: stateZ,
          Y: {},
          d: false,
          s: 'zh-CN',
          c: [{ id: 'claude', label: 'Claude Code', installed }],
          o: {
            needsNodeHint: 'need-node',
            updateCancelled: 'upd-cancel:{agent}',
            installCancelled: 'inst-cancel:{agent}',
            uninstallFailed: 'UNINSTALL_FAILED',
            installFailed: 'INSTALL_FAILED',
            updateFailed: 'UPDATE_FAILED',
            failedToast: '{agent}:{failed}',
            uninstalled: 'UNINSTALLED:{agent}',
          },
          nu: (r: unknown) => r === 'managed-by-host',
          Re: (id: string) => ({ label: id }),
          Pn: (r: unknown) => (r === 'managed-by-host' ? 'MANAGED' : null),
          ha: (obj: Record<string, unknown>, id: string) => {
            const next = { ...obj };
            delete next[id];
            return next;
          },
          pn: (obj: Record<string, unknown>, id: string, val: unknown) => {
            const next = { ...obj };
            if (val == null) delete next[id];
            else next[id] = val;
            return next;
          },
          _: (fn: (s: Set<string>) => Set<string>) => {
            stateZ = fn(stateZ);
          },
          v: (fn: (s: Set<string>) => Set<string>) => {
            stateW = fn(stateW);
          },
          $: () => {},
          R: () => {},
          T: (fn: (s: Record<string, string>) => Record<string, string>) => {
            stateT = fn(stateT);
          },
          B: () => {},
          F: (fn: (s: Set<string>) => Set<string>) => {
            stateF = fn(stateF);
          },
          a: (msg: string, ok?: boolean) => {
            toasts.push({ msg, ok });
          },
        });
        const handler = vm.runInContext(`(${qjCode})`, ctx) as (f: Record<string, unknown>) => void;
        handler(frame);
        return { stateZ, stateW, stateT, stateF, toasts };
      };

      // Failed uninstall clears Z, yet still reports uninstallFailed for THIS failure
      const firstErr = runQjScenario(['claude'], { id: 'claude', phase: 'error', reason: 'failed' });
      expect(firstErr.stateZ.has('claude')).toBe(false);
      expect(firstErr.stateW.has('claude')).toBe(false);
      expect(firstErr.stateT.claude).toBe('UNINSTALL_FAILED');
      expect(firstErr.toasts[0]?.msg).toBe('Claude Code:UNINSTALL_FAILED');

      // Subsequent update failure (with cleared Z) reports updateFailed, NOT uninstallFailed
      const nextErr = runQjScenario([...firstErr.stateZ], { id: 'claude', phase: 'error', reason: 'failed' });
      expect(nextErr.stateT.claude).toBe('UPDATE_FAILED');
      expect(nextErr.toasts[0]?.msg).toBe('Claude Code:UPDATE_FAILED');

      // needs === 'node', nu(reason), cancelled, and success all clear Z
      const nodeErr = runQjScenario(['claude'], { id: 'claude', phase: 'error', needs: 'node' });
      expect(nodeErr.stateZ.has('claude')).toBe(false);
      expect(nodeErr.stateF.has('claude')).toBe(true);

      const managedErr = runQjScenario(['claude'], { id: 'claude', phase: 'error', reason: 'managed-by-host' });
      expect(managedErr.stateZ.has('claude')).toBe(false);

      const cancelErr = runQjScenario(['claude'], { id: 'claude', phase: 'error', reason: 'cancelled' });
      expect(cancelErr.stateZ.has('claude')).toBe(false);

      const doneOk = runQjScenario(['claude'], { id: 'claude', phase: 'done' });
      expect(doneOk.stateZ.has('claude')).toBe(false);
      expect(doneOk.toasts[0]?.msg).toBe('UNINSTALLED:Claude Code');
    } finally {
      fs.rmSync(sandboxVendor, { recursive: true, force: true });
    }
  });
});
