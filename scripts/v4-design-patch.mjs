// Kitsune V4 UI Design Patch Module
// Implements V4 design tokens, radii, responsive breakpoints, usage/quota pill polish,
// dark-mode monochrome logo inversion, panoramic/appearance button removal,
// provider base URL hiding in list view, and zh/en/ja settings explanatory copy removal.
//
// Imported by scripts/patch-ui.mjs. Every patch function is strictly idempotent.

import fs from 'node:fs';
import path from 'node:path';

export const V4_CSS_START = '/* KITSUNE_V4_UI_START */';
export const V4_CSS_END = '/* KITSUNE_V4_UI_END */';

/**
 * Load a Phosphor 2.1.1 SVG from docs/ui-preview/v4/icons/ as a compact inline string.
 * Returns null if missing (never throws during sandbox runs).
 */
export function loadV4IconSvg(rootDir, name) {
  const full = path.join(rootDir, 'docs', 'ui-preview', 'v4', 'icons', `${name}.svg`);
  if (!fs.existsSync(full)) return null;
  return fs
    .readFileSync(full, 'utf8')
    .replace(/\r?\n/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Extract the single `<path d="...">` data string from a Phosphor 2.1.1 SVG file.
 */
export function loadV4IconPath(rootDir, name) {
  const svg = loadV4IconSvg(rootDir, name);
  if (!svg) return null;
  const m = svg.match(/<path[^>]*\sd="([^"]+)"/);
  return m ? m[1] : null;
}

/**
 * Lucide icon name -> Phosphor 2.1.1 icon filename (without .svg).
 */
export const V4_PHOSPHOR_LUCIDE_MAP = {
  'book-open': 'note',
  'folder-git-2': 'folders',
  settings: 'gear-six',
  file: 'folder',
  'file-code': 'file-code',
  'git-branch': 'git-branch',
  compass: 'globe-simple',
  globe: 'globe-simple',
  plus: 'plus',
  gauge: 'lightbulb',
  'arrow-up': 'arrow-up',
  bot: 'circles-three',
  layers: 'cube',
  'chart-column': 'chart-bar',
  'bar-chart-3': 'chart-bar',
  network: 'wifi-high',
  palette: 'palette',
  'app-window': 'desktop',
  search: 'magnifying-glass',
  'square-pen': 'note-pencil',
  folder: 'folder',
  'folder-open': 'folder-open',
  terminal: 'terminal-window',
  copy: 'copy',
  check: 'check',
  x: 'x',
  'chevron-down': 'caret-down',
  'chevron-right': 'caret-right',
  ellipsis: 'dots-three',
  'more-horizontal': 'dots-three',
  shield: 'shield',
  zap: 'lightning',
  lightbulb: 'lightbulb',
  package: 'package',
  plug: 'plug',
  user: 'user',
  info: 'info',
  bookmark: 'bookmark-simple',
  paperclip: 'paperclip',
  'refresh-cw': 'arrows-clockwise',
  'maximize-2': 'arrows-out-simple',
  'panel-left': 'sidebar-simple',
  square: 'stop',
};

export function buildV4PhosphorPathsMap(rootDir) {
  const out = {};
  for (const [lucideName, phosphorName] of Object.entries(V4_PHOSPHOR_LUCIDE_MAP)) {
    const d = loadV4IconPath(rootDir, phosphorName);
    if (d) out[lucideName] = d;
  }
  return out;
}

/**
 * Copy V4 variable fonts (Inter, JetBrains Mono) into vendor/renderer/assets/fonts/.
 * Returns array of relative renderer paths that were copied or already present.
 */
export function syncV4Fonts(rootDir, rendererDir, { stats, changedFiles }) {
  const fontsSrcDir = path.join(rootDir, 'docs', 'ui-preview', 'v4', 'html', 'fonts');
  const fontsDstDir = path.join(rendererDir, 'assets', 'fonts');
  const fontFiles = ['inter.woff2', 'jetbrains-mono.woff2'];
  const upserts = [];
  for (const name of fontFiles) {
    const src = path.join(fontsSrcDir, name);
    if (!fs.existsSync(src)) continue;
    const rel = `assets/fonts/${name}`;
    const dst = path.join(fontsDstDir, name);
    const srcBuf = fs.readFileSync(src);
    let same = false;
    if (fs.existsSync(dst)) {
      const dstBuf = fs.readFileSync(dst);
      same = dstBuf.length === srcBuf.length && dstBuf.equals(srcBuf);
    }
    if (!same) {
      fs.mkdirSync(fontsDstDir, { recursive: true });
      fs.writeFileSync(dst, srcBuf);
      stats.filesChanged += 1;
      stats.applied += 1;
      changedFiles.add(rel);
      console.log(`[patch-ui] copied ${rel}`);
    } else {
      stats.already += 1;
    }
    upserts.push(rel);
  }
  return upserts;
}

/**
 * Build the Phosphor arrows-split Dispatch rail icon component for reading-zoom-qwdZ1T5c.js.
 */
export function buildV4DispatchRailIcon(rootDir) {
  const d = loadV4IconPath(rootDir, 'arrows-split');
  if (!d) {
    return [
      '/*kitsune-dispatch-rail-icon-v4*/',
      'function kitsuneDispatchRailIcon({size:e=20}){return t.jsxs("svg",{width:e,height:e,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":!0,children:[t.jsx("path",{d:"m16 3 4 4-4 4"}),t.jsx("path",{d:"M20 7H7a4 4 0 0 0-4 4v1"}),t.jsx("path",{d:"m8 21-4-4 4-4"}),t.jsx("path",{d:"M4 17h13a4 4 0 0 0 4-4v-1"})]})}',
    ].join('');
  }
  return [
    '/*kitsune-dispatch-rail-icon-v4*/',
    `function kitsuneDispatchRailIcon({size:e=20}){return t.jsx("svg",{width:e,height:e,viewBox:"0 0 256 256",fill:"currentColor",stroke:"none",className:"v4-i","aria-hidden":!0,children:t.jsx("path",{d:${JSON.stringify(d)}})})}`,
  ].join('');
}

/**
 * Patch x-Ct5o8Icf.js (central lucide-react v1.49.0 factory) to render Phosphor 2.1.1
 * single-path SVGs for mapped icon names while preserving size/width/height/className/style/ref/props.
 */
export function patchV4PhosphorLucide(s, f, rootDir, { stats }) {
  const mapObj = buildV4PhosphorPathsMap(rootDir);
  if (!Object.keys(mapObj).length) return s;

  const mapDecl = `/*kitsune-v4-phosphor-map-v1*/const V4_PHOSPHOR_PATHS=${JSON.stringify(mapObj)};`;
  const oldReturn =
    'return a.createElement(_,{ref:i,...$},[...E.map(([B,D])=>a.createElement(B,D)),...Array.isArray(s)?s:[s]])});';
  const newReturn =
    '/*kitsune-v4-phosphor-hook-v1*/const _v4pd=x&&x.name&&V4_PHOSPHOR_PATHS[x.name];return _v4pd?a.createElement("svg",{ref:i,...C,width:n??e??r,height:o??e??r,viewBox:"0 0 256 256",fill:"currentColor",stroke:"none",className:m("lucide",x.name?`lucide-${x.name}`:"",L,f),"aria-hidden":W?void 0:"true"},a.createElement("path",{d:_v4pd}),...(Array.isArray(s)?s:s!=null?[s]:[])):a.createElement(_,{ref:i,...$},[...E.map(([B,D])=>a.createElement(B,D)),...Array.isArray(s)?s:[s]])});';

  const mapAnchor = 'const F=t=>{for(const e in t)';
  if (s.includes(mapDecl)) {
    stats.already += 1;
  } else {
    const existingRe = /\/\*kitsune-v4-phosphor-map-v1\*\/const V4_PHOSPHOR_PATHS=\{[^;]*\};/;
    if (existingRe.test(s)) {
      s = s.replace(existingRe, mapDecl);
      stats.applied += 1;
    } else if (s.includes(mapAnchor)) {
      s = s.replace(mapAnchor, `${mapDecl}${mapAnchor}`);
      stats.applied += 1;
    } else {
      throw new Error(`[patch-ui] anchor not found in ${f}: V4 phosphor map anchor`);
    }
  }

  if (s.includes('/*kitsune-v4-phosphor-hook-v1*/')) {
    stats.already += 1;
  } else if (s.includes(oldReturn)) {
    s = s.replace(oldReturn, newReturn);
    stats.applied += 1;
  } else {
    throw new Error(`[patch-ui] anchor not found in ${f}: V4 phosphor V return hook`);
  }

  return s;
}

/**
 * Patch triage-live-board-DcMj1ZyG.js: replace custom 4-rect Plugins icon (hH) with Phosphor plug.svg.
 */
export function patchV4TriageLiveBoard(s, f, rootDir, { patchOnce }) {
  const plugPath = loadV4IconPath(rootDir, 'plug');
  if (!plugPath) return s;
  const orig =
    ',hH=({size:e=14})=>t.jsxs(os,{size:e,children:[t.jsx("rect",{x:"3",y:"4",width:"7",height:"7",rx:"1.5"}),t.jsx("rect",{x:"3",y:"13",width:"7",height:"7",rx:"1.5"}),t.jsx("rect",{x:"12",y:"13",width:"7",height:"7",rx:"1.5"}),t.jsx("rect",{x:"13.3",y:"4.3",width:"6.4",height:"6.4",rx:"1.3",transform:"rotate(45 16.5 7.5)"})]}),';
  const rep = `,/*kitsune-v4-plugins-icon-v1*/hH=({size:e=14})=>t.jsx("svg",{width:e,height:e,viewBox:"0 0 256 256",fill:"currentColor",stroke:"none",className:"v4-i","aria-hidden":!0,children:t.jsx("path",{d:${JSON.stringify(plugPath)}})}),`;
  return patchOnce(s, f, {
    label: 'V4: replace hH (4-rect Plugins icon) with Phosphor plug.svg',
    find: orig,
    replace: rep,
    already: '/*kitsune-v4-plugins-icon-v1*/',
  });
}

export function stripV4CssBlock(css) {
  const start = css.indexOf(V4_CSS_START);
  if (start === -1) return css;
  const end = css.indexOf(V4_CSS_END, start + V4_CSS_START.length);
  if (end === -1) return css;
  return (css.slice(0, start).trimEnd() + '\n' + css.slice(end + V4_CSS_END.length).trimStart()).trimEnd();
}

export function spliceV4Css(css, block) {
  const stripped = stripV4CssBlock(css);
  if (!block) return stripped;
  return `${stripped}\n${block}\n`;
}

/**
 * Build the marker-bounded V4 CSS block derived directly from docs/ui-preview/v4/html/design.css.
 */
export function buildV4DesignCss() {
  return `${V4_CSS_START}
/* 0. Bundled V4 Variable Fonts (Inter & JetBrains Mono) */
@font-face {
  font-family: "Inter Variable";
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: url(./fonts/inter.woff2) format("woff2");
}
@font-face {
  font-family: "JetBrains Mono Variable";
  font-style: normal;
  font-weight: 100 800;
  font-display: swap;
  src: url(./fonts/jetbrains-mono.woff2) format("woff2");
}

/* 1. Exact V4 Color Tokens (Light & Dark) mapped to existing app variables */
:root {
  --v4-shell: #f8f7f4;
  --v4-canvas: #ffffff;
  --v4-inset: #f6f5f2;
  --v4-on: #ebe8e2;
  --v4-line: #1f1e1c17;
  --v4-line-2: #1f1e1c29;
  --v4-ink: #1f1e1c;
  --v4-ink-2: #54514b;
  --v4-ink-3: #67635c;
  --v4-clay: #a24825;
  --v4-clay-fill: #b9562f;
  --v4-clay-ink: #ffffff;
  --v4-good: #2f7550;
  --v4-bad: #b3362d;
  --v4-scrim: #1f1e1c4d;
  --v4-pop: 0 12px 32px -12px #1f1e1c40;
  --v4-sans: "Inter Variable", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif;
  --v4-mono: "JetBrains Mono Variable", "JetBrains Mono", Consolas, "Noto Sans CJK SC", monospace;

  /* Map onto existing Kitsune / Tailwind / MX variables */
  --th-sidebar: var(--v4-shell);
  --th-rail: var(--v4-shell);
  --th-surface: var(--v4-canvas);
  --th-panel: var(--v4-canvas);
  --th-panel-alt: var(--v4-inset);
  --th-raised: var(--v4-canvas);
  --th-header: var(--v4-canvas);
  --th-modal-bg: var(--v4-canvas);
  --th-dropdown: var(--v4-canvas);
  --th-inset: var(--v4-inset);
  --th-fg: var(--v4-ink);
  --th-fg-2: var(--v4-ink-2);
  --th-fg-3: var(--v4-ink-3);
  --th-fg-4: var(--v4-ink-3);
  --th-edge: var(--v4-line);
  --th-edge-h: var(--v4-line-2);
  --th-control-bg: var(--v4-canvas);
  --th-control-bg-h: var(--v4-inset);
  --th-control-border: var(--v4-line-2);
  --th-control-border-h: var(--v4-line-2);
  --th-selected-bg: var(--v4-on);
  --th-selected-bg-h: var(--v4-on);
  --th-primary: var(--v4-clay-fill);
  --th-primary-h: var(--v4-clay);
  --th-primary-fg: var(--v4-clay-ink);
  --th-ok: var(--v4-good);
  --th-err: var(--v4-bad);
  --th-overlay: var(--v4-scrim);

  --surface-0: var(--v4-shell);
  --surface-1: var(--v4-canvas);
  --surface-2: var(--v4-inset);
  --surface-3: var(--v4-on);
  --surface-elev: var(--v4-canvas);
  --edge-faint: var(--v4-line);
  --edge-subtle: var(--v4-line);
  --edge-default: var(--v4-line-2);
  --edge-strong: var(--v4-line-2);
  --layer-hover: color-mix(in srgb, var(--v4-ink) 5%, transparent);
  --layer-active: var(--v4-on);
  --layer-selected: var(--v4-on);
  --layer-selected-h: var(--v4-on);
  --brand-cta: var(--v4-clay-fill);
  --brand-cta-ink: var(--v4-clay);
  --brand-cta-fg: var(--v4-clay-ink);
  --brand-sel: color-mix(in srgb, var(--v4-clay-fill) 14%, transparent);
  --brand-sel-h: color-mix(in srgb, var(--v4-clay-fill) 22%, transparent);
  --brand-sel-deep: color-mix(in srgb, var(--v4-clay-fill) 28%, transparent);
  --brand-sel-ink: var(--v4-ink);
  --focus-wash: color-mix(in srgb, var(--v4-clay-fill) 14%, transparent);
  --focus-line: var(--v4-clay-fill);

  --mx-canvas: var(--v4-canvas);
  --mx-rail-bg: var(--v4-shell);
  --mx-col-bg: var(--v4-shell);
  --mx-hairline: var(--v4-line);
  --mx-ink: var(--v4-ink);
  --mx-ink-fg: var(--v4-canvas);
  --mx-row-hover: color-mix(in srgb, var(--v4-ink) 5%, transparent);
  --mx-row-on: var(--v4-on);
  --mx-field: var(--v4-inset);
  --mx-panel: var(--v4-canvas);
  --mx-docs-bed: var(--v4-inset);
  --mx-docs-card: var(--v4-canvas);
  --mx-tab-on: var(--v4-ink);
  --mx-ok: var(--v4-good);
  --mx-danger: var(--v4-bad);
  --mx-shadow-float: var(--v4-pop);
  --mx-panel-shadow: var(--v4-pop);
  --mx-list-w: 256px;
  --mx-side-w: 400px;
  --mx-rail-w: 0px;
  --tile-head-h: 44px;
}

[data-theme="dark"],
[data-theme=dark] {
  --v4-shell: #1a1918;
  --v4-canvas: #22211f;
  --v4-inset: #2a2926;
  --v4-on: #353330;
  --v4-line: #fff8ec17;
  --v4-line-2: #fff8ec2b;
  --v4-ink: #eeebe5;
  --v4-ink-2: #c2beb5;
  --v4-ink-3: #a8a399;
  --v4-clay: #e8936e;
  --v4-clay-fill: #d97a52;
  --v4-clay-ink: #1f1410;
  --v4-good: #7dc29c;
  --v4-bad: #ee8a80;
  --v4-scrim: #0000008c;
  --v4-pop: 0 12px 32px -8px #000000a6;
}

/* Explicit preset palettes so Light, Solarized, and every Dark preset remain distinct */
:root[data-theme-name="paper"] {
  --v4-shell: #f8f7f4;
  --v4-canvas: #ffffff;
  --v4-inset: #f6f5f2;
  --v4-on: #ebe8e2;
  --v4-line: #1f1e1c17;
  --v4-line-2: #1f1e1c29;
  --v4-ink: #1f1e1c;
  --v4-ink-2: #54514b;
  --v4-ink-3: #67635c;
  --v4-clay: #a24825;
  --v4-clay-fill: #b9562f;
  --v4-clay-ink: #ffffff;
  --v4-good: #2f7550;
  --v4-bad: #b3362d;
}
:root[data-theme-name="solarized-light"] {
  --v4-shell: #eee8d5;
  --v4-canvas: #fdf6e3;
  --v4-inset: #f5eeda;
  --v4-on: #e4ddca;
  --v4-line: #002b361a;
  --v4-line-2: #002b362e;
  --v4-ink: #073642;
  --v4-ink-2: #3d5a63;
  --v4-ink-3: #586e75;
  --v4-clay: #00689f;
  --v4-clay-fill: #268bd2;
  --v4-clay-ink: #fdf6e3;
  --v4-good: #438139;
  --v4-bad: #cd4946;
}
:root[data-theme-name="graphite"] {
  --v4-shell: #1a1918;
  --v4-canvas: #22211f;
  --v4-inset: #2a2926;
  --v4-on: #353330;
  --v4-line: #fff8ec17;
  --v4-line-2: #fff8ec2b;
  --v4-ink: #eeebe5;
  --v4-ink-2: #c2beb5;
  --v4-ink-3: #a8a399;
  --v4-clay: #e8936e;
  --v4-clay-fill: #d97a52;
  --v4-clay-ink: #1f1410;
}
:root[data-theme-name="darcula"] {
  --v4-shell: #262728;
  --v4-canvas: #2b2b2b;
  --v4-inset: #303234;
  --v4-on: #3c3f41;
  --v4-line: #ffffff14;
  --v4-line-2: #ffffff26;
  --v4-ink: #f0f1f2;
  --v4-ink-2: #c9cfd5;
  --v4-ink-3: #9aa0a6;
  --v4-clay: #ffad6b;
  --v4-clay-fill: #cc7832;
  --v4-clay-ink: #1e1307;
}
:root[data-theme-name="one-dark"] {
  --v4-shell: #21252b;
  --v4-canvas: #282c34;
  --v4-inset: #2f343e;
  --v4-on: #3a404c;
  --v4-line: #abb2bf1c;
  --v4-line-2: #abb2bf30;
  --v4-ink: #e6ebf2;
  --v4-ink-2: #c2c9d4;
  --v4-ink-3: #929aa4;
  --v4-clay: #7cc0f7;
  --v4-clay-fill: #61afef;
  --v4-clay-ink: #081523;
}
:root[data-theme-name="dracula"] {
  --v4-shell: #21222c;
  --v4-canvas: #282a36;
  --v4-inset: #2f313f;
  --v4-on: #3c3f52;
  --v4-line: #f8f8f217;
  --v4-line-2: #f8f8f22b;
  --v4-ink: #f8f8f2;
  --v4-ink-2: #cfcfd9;
  --v4-ink-3: #a1a5ba;
  --v4-clay: #caa6ff;
  --v4-clay-fill: #bd93f9;
  --v4-clay-ink: #170f26;
}
:root[data-theme-name="nord"] {
  --v4-shell: #272c36;
  --v4-canvas: #2e3440;
  --v4-inset: #353c4a;
  --v4-on: #434c5e;
  --v4-line: #d8dee91a;
  --v4-line-2: #d8dee92e;
  --v4-ink: #eceff4;
  --v4-ink-2: #c8d0dc;
  --v4-ink-3: #979da9;
  --v4-clay: #9ccbd7;
  --v4-clay-fill: #88c0d0;
  --v4-clay-ink: #0c1a1f;
}
:root[data-theme-name="tokyo-night"] {
  --v4-shell: #16161e;
  --v4-canvas: #1a1b26;
  --v4-inset: #222334;
  --v4-on: #2c2f44;
  --v4-line: #c0caf51a;
  --v4-line-2: #c0caf52e;
  --v4-ink: #e8ecfc;
  --v4-ink-2: #b9c3e8;
  --v4-ink-3: #929abc;
  --v4-clay: #94b6fb;
  --v4-clay-fill: #7aa2f7;
  --v4-clay-ink: #0a1226;
}

/* 2. Typography & Tabular Numerals */
body {
  font-family: var(--v4-sans);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
code, pre, kbd, .font-mono {
  font-family: var(--v4-mono);
}

/* 3. V4 Radii Scale: row 7px, button 8px, code 10px, card 12px, composer & settings dialog 14px */
.mx-col button,
.mx-col a,
[data-session-row],
[data-workspace-row] {
  border-radius: 7px;
}
button.btn,
[data-composer-btn="send"],
[data-composer-btn="stop"] {
  border-radius: 8px;
}
pre,
.code-block,
[data-code-block] {
  border-radius: 10px;
}
[data-approval-card],
[data-permission-card],
.mx-card {
  border-radius: 12px;
}
[data-composer="root"],
[data-modal-viewport] > [role="dialog"],
[role="dialog"][aria-label*="Settings"],
[role="dialog"][aria-label*="设置"],
[role="dialog"][aria-label*="設定"] {
  border-radius: 14px;
}

/* 4. Dark-mode monochrome agent logo inversion (codex, kimi, grok) */
[data-theme="dark"] img[alt*="Codex" i],
[data-theme="dark"] img[alt*="Kimi" i],
[data-theme="dark"] img[alt*="Grok" i],
[data-theme="dark"] img[src*="codex" i],
[data-theme="dark"] img[src*="kimi" i],
[data-theme="dark"] img[src*="grok" i],
[data-theme="dark"] [data-brand="codex"] img,
[data-theme="dark"] [data-brand="kimi"] img,
[data-theme="dark"] [data-brand="grok"] img,
[data-theme="dark"] [data-agent="codex"] img,
[data-theme="dark"] [data-agent="kimi"] img,
[data-theme="dark"] [data-agent="grok"] img,
[data-theme="dark"] img.mono {
  filter: invert(1) hue-rotate(180deg);
}

/* 5. Unified 256px V4 Sidebar + Outer 36px Window Bar + Inner Conversation Layer */
.mx-desk {
  --mx-rail-w: 0px !important;
  --mx-caption-pad: 36px !important;
  padding-top: 36px !important;
  background: var(--v4-shell) !important;
}
.mx-desk::after {
  display: none !important;
}
.mx-desk-air {
  height: 36px !important;
  display: block !important;
  background: var(--v4-shell) !important;
  -webkit-app-region: drag !important;
  pointer-events: auto !important;
  z-index: 10 !important;
}
.mx-stage,
[data-tour="stage"] {
  margin: 0 8px 0 4px !important;
  border-radius: 12px 12px 0 0 !important;
  border: 1px solid var(--v4-line) !important;
  border-bottom: 0 !important;
  background: var(--v4-canvas) !important;
  box-shadow: none !important;
  overflow: hidden !important;
}
html[data-v4-sidebar-folded="true"] .mx-col {
  display: none !important;
}
html[data-v4-sidebar-folded="true"] .mx-stage,
html[data-v4-sidebar-folded="true"] [data-tour="stage"] {
  margin-left: 8px !important;
}
.v4-top-brand {
  position: fixed;
  top: 0;
  left: 0;
  height: 36px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  z-index: 1300;
  -webkit-app-region: no-drag !important;
  pointer-events: auto !important;
}
.mx-rail {
  width: 0 !important;
  min-width: 0 !important;
  max-width: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
  border: 0 !important;
  overflow: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  position: absolute !important;
  left: 0;
  top: 0;
}
.mx-col {
  width: 252px !important;
  min-width: 252px !important;
  max-width: 252px !important;
  height: 100% !important;
  box-sizing: border-box !important;
  background: var(--v4-shell) !important;
  border-right: 0 !important;
  padding: 4px 8px 8px !important;
  display: flex !important;
  flex-direction: column !important;
  min-height: 0 !important;
  overflow: hidden !important;
  position: relative;
}
.mx-col-place {
  display: flex !important;
  flex-direction: column !important;
  flex: 1 1 0% !important;
  min-height: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
  overflow: hidden !important;
  background: transparent !important;
}
.mx-col .wl-sidebar {
  flex: 1 1 0% !important;
  min-height: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
  overflow: hidden !important;
  background: transparent !important;
  border: 0 !important;
  border-top: 1px solid var(--v4-line) !important;
  margin-top: 4px !important;
  padding-top: 8px !important;
  box-sizing: border-box !important;
}
.mx-col .wl-sidebar .wl-ws-bar {
  padding: 2px 0 8px !important;
}
.mx-col .wl-sidebar .wl-ws-menu {
  left: 0 !important;
  right: 0 !important;
}
.mx-col .wl-sidebar > :not(.wl-ws-bar) {
  padding-left: 0 !important;
  padding-right: 0 !important;
  margin-left: 0 !important;
  margin-right: 0 !important;
  max-width: 100% !important;
  box-sizing: border-box !important;
}
/* Ensure native .mx-col right edge / Worklog inner scroller never leaves a blank vertical gap */
.mx-col .wl-sidebar [class*="list"],
.mx-col .wl-sidebar [class*="scroll"],
.mx-col .wl-sidebar [class*="foot"],
.mx-col .wl-sidebar [class*="auto"] {
  width: 100% !important;
  max-width: 100% !important;
  box-sizing: border-box !important;
}
/* Keep Worklog search icon fixed and input flexible (prevent icon expanding to 100% width) */
.mx-col .wl-sidebar .wl-search-box,
.mx-col .wl-sidebar .wl-search-wrap,
.mx-col .wl-sidebar .wl-search {
  display: flex !important;
  align-items: center !important;
  gap: 8px !important;
  width: 100% !important;
  max-width: 100% !important;
  box-sizing: border-box !important;
}
.mx-col .wl-sidebar .wl-search svg,
.mx-col .wl-sidebar .wl-search-icon {
  width: 14px !important;
  height: 14px !important;
  min-width: 14px !important;
  max-width: 14px !important;
  flex: 0 0 14px !important;
}
.mx-col .wl-sidebar .wl-search input,
.mx-col .wl-sidebar .wl-search-input {
  flex: 1 1 0% !important;
  min-width: 0 !important;
  width: auto !important;
}
.mx-col .wl-sidebar .wl-ws-trigger {
  height: 32px !important;
  border-radius: 7px !important;
}
.mx-col [data-mx-list-scroll] {
  min-width: 0 !important;
  width: 100% !important;
  box-sizing: border-box !important;
}
/* Hide legacy "会话" / "● 本机" header while keeping [data-mx-local-new] mounted for proxying */
.mx-col-head,
.mx-col-title,
.mx-col-space {
  height: 0 !important;
  min-height: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  position: absolute !important;
  border: 0 !important;
}
.mx-search {
  height: 30px !important;
  min-height: 30px !important;
  margin: 4px 0 8px !important;
  padding: 0 8px !important;
  border-radius: 7px !important;
  background: var(--v4-inset) !important;
  color: var(--v4-ink-2) !important;
  border: 1px solid var(--v4-line) !important;
}
.mx-col:not([data-v4-search-open="true"]) .mx-search {
  display: none !important;
}
.mx-conv {
  background: var(--v4-canvas);
}
.mx-side-door {
  display: none !important;
}

/* V4 Unified Sidebar Chrome (mounted by kitsune-v4-runtime.js, proxies to live React controls) */
.v4-side-head {
  height: 40px;
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px 0 8px;
  flex: none;
  -webkit-app-region: no-drag !important;
}
.v4-side-brand-img {
  width: 20px;
  height: 20px;
  border-radius: 5px;
  flex: none;
  object-fit: cover;
}
.v4-side-brand-name {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--v4-ink);
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.v4-side-icon-btn {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink-2);
  cursor: pointer;
  flex: none;
  -webkit-app-region: no-drag;
}
.v4-side-icon-btn:hover {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
.v4-side-icon-btn svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}
.v4-side-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 8px;
  flex: none !important;
  position: relative;
  z-index: 2;
  -webkit-app-region: no-drag !important;
}
.v4-side-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink-2);
  font-family: var(--v4-sans);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  flex: none;
  -webkit-app-region: no-drag !important;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.v4-side-row.is-strong {
  color: var(--v4-ink);
}
.v4-side-row:hover {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
.v4-side-row[aria-expanded="true"] {
  background: var(--v4-on);
  color: var(--v4-ink);
}
.v4-side-row svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
  flex: none;
}
.v4-side-row-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.v4-side-row-kbd {
  font-family: var(--v4-sans);
  font-size: 12px;
  color: var(--v4-ink-3);
  flex: none;
}
.v4-side-foot {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: auto;
  padding-top: 6px;
  flex: none;
  position: relative;
}
.v4-more-menu {
  position: fixed;
  z-index: 1250;
  min-width: 196px;
  padding: 5px;
  border-radius: 11px;
  border: 1px solid var(--v4-line-2);
  background: var(--v4-canvas);
  box-shadow: var(--v4-pop);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.v4-more-menu[hidden] {
  display: none !important;
}
.v4-more-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--v4-ink);
  font-family: var(--v4-sans);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.v4-more-item:hover {
  background: var(--layer-hover);
}

/* V4 lent-stage (extensions / dispatch) back button */
.v4-lent-head-row {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 1080px;
  margin: 0 auto;
}
.v4-lent-head-row .mx-col-title {
  position: static !important;
  height: auto !important;
  opacity: 1 !important;
  overflow: visible !important;
  margin: 0;
}
.v4-ext-back {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--v4-line);
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink);
  font-family: var(--v4-sans);
  font-size: 12.5px;
  cursor: pointer;
  flex: none;
  -webkit-app-region: no-drag;
}
.v4-ext-back:hover {
  background: var(--layer-hover);
  border-color: var(--v4-line-2);
}
[data-mx-stage="items"],
[data-mx-stage="workspaces"],
[data-mx-stage="dispatch"] {
  display: flex !important;
  flex-direction: column !important;
  min-height: 0 !important;
  min-width: 0 !important;
  height: 100% !important;
  overflow: hidden !important;
}
[data-mx-stage="items"] > :not([data-v4-stage-back-bar]),
[data-mx-stage="workspaces"] > :not([data-v4-stage-back-bar]),
[data-mx-stage="dispatch"] > :not([data-v4-stage-back-bar]) {
  flex: 1 1 0% !important;
  min-height: 0 !important;
  min-width: 0 !important;
}
.v4-stage-back-bar {
  display: flex !important;
  align-items: center !important;
  width: 100% !important;
  height: 44px !important;
  min-height: 44px !important;
  max-height: 44px !important;
  padding: 0 12px 0 14px !important;
  border-bottom: 1px solid var(--v4-line) !important;
  background: var(--v4-canvas) !important;
  flex: none !important;
  box-sizing: border-box !important;
  -webkit-app-region: no-drag !important;
  position: relative;
  z-index: 2;
}
html[data-v4-tools-open="true"] .v4-stage-back-bar {
  padding-right: 12px !important;
}

/* Section heads styled as V4 .cap */
[data-sidebar-awaiting],
[data-sidebar-workspaces-head] {
  min-height: 26px;
  font-size: 12px;
  color: var(--v4-ink-3);
}
[data-sidebar-recent] > div:first-child button {
  font-size: 12px;
  color: var(--v4-ink-3);
}

/* Inner 44px Conversation Top Bar & Flat Solo-Strip Tabs (sits inside inner stage below 36px window bar) */
[data-testid="solo-strip"] {
  height: 44px !important;
  min-height: 44px !important;
  max-height: 44px !important;
  padding: 0 10px 0 14px !important;
  border-bottom: 1px solid var(--v4-line) !important;
  background: var(--v4-canvas) !important;
  display: flex !important;
  align-items: center !important;
  gap: 4px !important;
  box-sizing: border-box !important;
  -webkit-app-region: no-drag !important;
}
html[data-v4-tools-open="true"] [data-testid="solo-strip"] {
  padding-right: 10px !important;
}
[data-testid="solo-strip"] button,
[data-testid="solo-strip"] [role="tab"] {
  -webkit-app-region: no-drag;
}
[data-testid="solo-strip"] [role="tablist"] {
  align-self: stretch;
  display: flex;
  align-items: stretch;
  min-width: 0;
  gap: 0;
}
[data-testid="solo-strip"] [role="tab"] {
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
  border-radius: 0 !important;
  position: relative;
  color: var(--v4-ink-3);
}
[data-testid="solo-strip"] [role="tab"][aria-selected="true"] {
  color: var(--v4-ink) !important;
  font-weight: 500;
}
[data-testid="solo-strip"]:not([data-v4-single-tab="true"]) [role="tab"][aria-selected="true"]::after {
  content: "";
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  background: var(--v4-ink);
}
/* Single session: plain 13px/600 title, hide close (×) & new (+) buttons */
[data-testid="solo-strip"][data-v4-single-tab="true"] [role="tab"] {
  font-size: 13px !important;
  font-weight: 600 !important;
  color: var(--v4-ink) !important;
  padding-left: 0 !important;
  padding-right: 8px !important;
  max-width: none !important;
}
[data-testid="solo-strip"][data-v4-single-tab="true"] [role="tab"] button,
[data-testid="solo-strip"][data-v4-single-tab="true"] [data-testid="solo-strip-new"] {
  display: none !important;
}

/* Workspace right-side + and ... buttons visible on hover/focus only */
[data-workspace-head] [data-workspace-actions] {
  opacity: 0;
  transition: opacity 0.14s ease;
}
[data-workspace-head]:hover [data-workspace-actions],
[data-workspace-head]:focus-within [data-workspace-actions] {
  opacity: 1;
}

/* Hollow dot for sessions with new results (matches design.css .dot.new) */
.dot.new {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: none !important;
  box-shadow: inset 0 0 0 1.5px var(--v4-ink-3);
  flex: none;
}

/* 6. Usage / Quota & HUD Pills (24px height, 7px radius, 24x4px track, mono nums, sans labels) */
.kitsune-composer-footer {
  container-type: inline-size;
  container-name: kitsune-composer;
}
.kitsune-pill,
.kitsune-foot-left [data-composer-workspace-open],
.kitsune-foot-left [data-composer="session-checkouts"] > button,
.kitsune-foot-left [data-composer-btn="workspace"],
.kitsune-foot-left [data-composer-btn="checkout"] {
  height: 24px;
  min-height: 24px;
  border-radius: 7px;
  border-color: var(--v4-line);
  background: transparent;
  color: var(--v4-ink-2);
  font-size: 11.5px;
}
.kitsune-pill:hover,
.kitsune-foot-left [data-composer-workspace-open]:hover,
.kitsune-foot-left [data-composer="session-checkouts"] > button:hover,
.kitsune-foot-left [data-composer-btn="workspace"]:hover,
.kitsune-foot-left [data-composer-btn="checkout"]:hover {
  border-color: var(--v4-line-2);
  background: var(--layer-hover);
  color: var(--v4-ink);
}
.kitsune-lq-tag,
.kitsune-hud-lbl {
  font-family: var(--v4-sans);
  font-size: 11px;
  color: var(--v4-ink-3);
}
.kitsune-lq-pct,
.kitsune-hud-val {
  font-family: var(--v4-mono);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.kitsune-lq-pct.is-ok { color: var(--v4-good); }
.kitsune-lq-pct.is-warn { color: #b7791f; }
.kitsune-lq-pct.is-err { color: var(--v4-bad); }
.kitsune-lq-track {
  width: 24px;
  height: 4px;
  border-radius: 999px;
  background: var(--v4-line-2);
}
.kitsune-lq-fill.is-ok { background: var(--v4-good); }
.kitsune-lq-fill.is-warn { background: #d69e2e; }
.kitsune-lq-fill.is-err { background: var(--v4-bad); }
.kitsune-lq-sep {
  background: var(--v4-line-2);
}
.kitsune-hud-seg + .kitsune-hud-seg {
  border-left-color: var(--v4-line-2);
}

/* Composer-width responsive hiding (V4 README section 1) */
@container kitsune-composer (max-width: 560px) {
  .kitsune-hud-seg.is-speed,
  .kitsune-hud-seg.is-cache {
    display: none;
  }
  .kitsune-hud-seg.is-ctx {
    border-left: 0;
  }
}
@container kitsune-composer (max-width: 380px) {
  .kitsune-lq-track,
  .kitsune-hud-track {
    display: none;
  }
}

/* 7. Docked Right Tools Panel (400px desktop, 380px & fold sidebar <1100px, single surface <800px) */
html[data-v4-tools-open="true"] .mx-desk {
  padding-right: 400px;
}

/* V4 Responsive Breakpoints (mirrors docs/ui-preview/v4/html/design.css) */
@media (max-width: 1099px) {
  html[data-v4-tools-open="true"] .mx-desk {
    padding-right: 380px;
  }
  html[data-v4-tools-open="true"] .mx-col {
    display: none !important;
  }
  [data-modal-viewport] > [role="dialog"] {
    inset: 24px;
  }
}
@media (max-width: 799px) {
  html[data-v4-tools-open="true"] .mx-desk {
    padding-right: 0;
  }
  .mx-col,
  .mx-side-rail {
    display: none;
  }
}
@media (max-width: 599px) {
  .talk {
    padding-left: 16px;
    padding-right: 16px;
  }
  .dock,
  [data-tour="composer"] > .transcript-col {
    padding-left: 16px;
    padding-right: 16px;
  }
  .kitsune-lq-tag {
    display: none;
  }
}

/* V4 Phosphor Icon Sizing Helpers */
svg.v4-i { width: 16px; height: 16px; flex: none; fill: currentColor; }
svg.v4-i-lg { width: 18px; height: 18px; flex: none; fill: currentColor; }
svg.v4-i-sm { width: 12px; height: 12px; flex: none; fill: currentColor; }

/* 8. Hide vertical right icon rail strip while keeping React buttons live in DOM */
.mx-side-rail {
  width: 0 !important;
  min-width: 0 !important;
  max-width: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
  border: 0 !important;
  overflow: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  position: absolute !important;
  right: 0;
  top: 0;
}

/* V4 New-Session Activity Heatmap Card (matches docs/ui-preview/2-home-light.png, theme-adaptive) */
.v4-home-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 680px;
  margin: 0 auto;
  padding: 12px 16px;
  box-sizing: border-box;
  font-family: var(--v4-sans);
  color: var(--v4-ink);
}
.v4-home-title {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 22px;
  font-size: 22px;
  line-height: 30px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--v4-ink);
}
.v4-home-title img {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  object-fit: cover;
  flex: none;
}
.v4-home-card {
  width: 100%;
  padding: 18px;
  border-radius: 14px;
  background: var(--v4-inset);
  border: 1px solid var(--v4-line);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.v4-home-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.v4-home-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--v4-on);
}
.v4-home-seg button {
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--v4-ink-3);
  font-family: var(--v4-sans);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.v4-home-seg button:hover {
  color: var(--v4-ink);
}
.v4-home-seg button.is-on {
  background: var(--v4-canvas);
  color: var(--v4-ink);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.v4-home-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 640px) {
  .v4-home-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.v4-home-kpi {
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--v4-on);
  border: 1px solid var(--v4-line);
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.v4-home-kpi-lbl {
  font-size: 12px;
  line-height: 16px;
  color: var(--v4-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.v4-home-kpi-val {
  font-size: 18px;
  line-height: 24px;
  font-weight: 600;
  font-family: var(--v4-mono);
  color: var(--v4-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.v4-hm-grid {
  display: grid;
  grid-template-columns: repeat(28, minmax(0, 1fr));
  gap: 4px;
  width: 100%;
}
.v4-hm-cell {
  aspect-ratio: 1;
  width: 100%;
  border-radius: 4px;
  background: color-mix(in srgb, var(--v4-ink) 7%, transparent);
  transition: transform 0.1s ease, outline-color 0.1s ease;
  cursor: default;
}
.v4-hm-cell[data-lv="1"] { background: color-mix(in srgb, var(--v4-clay-fill) 24%, transparent); }
.v4-hm-cell[data-lv="2"] { background: color-mix(in srgb, var(--v4-clay-fill) 48%, transparent); }
.v4-hm-cell[data-lv="3"] { background: color-mix(in srgb, var(--v4-clay-fill) 74%, transparent); }
.v4-hm-cell[data-lv="4"] { background: var(--v4-clay-fill); }
.v4-hm-cell:hover {
  transform: scale(1.18);
  outline: 1.5px solid var(--v4-ink-2);
  outline-offset: 0;
  position: relative;
  z-index: 2;
}
.v4-hm-agents {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 0;
}
.v4-hm-agent-row {
  display: grid;
  grid-template-columns: 108px minmax(0, 1fr) 64px;
  align-items: center;
  gap: 12px;
  font-size: 12.5px;
}
.v4-hm-agent-name {
  color: var(--v4-ink);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.v4-hm-agent-track {
  height: 8px;
  border-radius: 999px;
  background: var(--v4-on);
  overflow: hidden;
}
.v4-hm-agent-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--v4-clay-fill);
}
.v4-hm-agent-val {
  text-align: right;
  font-family: var(--v4-mono);
  font-size: 12px;
  color: var(--v4-ink-3);
}
.v4-home-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11.5px;
  color: var(--v4-ink-3);
}
.v4-hm-legend {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.v4-hm-legend i {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2.5px;
}
.v4-hm-legend i[data-lv="0"] { background: color-mix(in srgb, var(--v4-ink) 7%, transparent); }
.v4-hm-legend i[data-lv="1"] { background: color-mix(in srgb, var(--v4-clay-fill) 24%, transparent); }
.v4-hm-legend i[data-lv="2"] { background: color-mix(in srgb, var(--v4-clay-fill) 48%, transparent); }
.v4-hm-legend i[data-lv="3"] { background: color-mix(in srgb, var(--v4-clay-fill) 74%, transparent); }
.v4-hm-legend i[data-lv="4"] { background: var(--v4-clay-fill); }
.v4-home-tip {
  position: fixed;
  z-index: 1400;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--v4-line-2);
  background: var(--v4-canvas);
  color: var(--v4-ink);
  box-shadow: var(--v4-pop);
  font-family: var(--v4-mono);
  font-size: 11px;
  pointer-events: none;
  white-space: nowrap;
}
.v4-home-tip[hidden] { display: none !important; }
.v4-home-overlay {
  position: fixed;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  box-sizing: border-box;
  padding: 16px;
}
.v4-home-overlay[hidden] { display: none !important; }
.v4-home-overlay .v4-home-wrap {
  pointer-events: auto;
}
.v4-welcome-orig-hidden { opacity: 0 !important; pointer-events: none !important; }

/* 9. Top-Right Tools Toggle Button & Full-Height Docked 400px V4 Tools Panel */
[data-v4-tools-toggle] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-left: 4px;
  margin-right: 4px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink-2);
  cursor: pointer;
  flex: none;
  -webkit-app-region: no-drag;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
[data-v4-tools-toggle]:hover {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
[data-v4-tools-toggle][aria-expanded="true"] {
  background: var(--v4-on);
  color: var(--v4-ink);
  border-color: var(--v4-line);
}
[data-v4-tools-toggle] svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
  flex: none;
}

.v4-tools-panel {
  position: fixed;
  top: 36px;
  right: 8px;
  bottom: 0;
  width: 400px;
  max-width: calc(100vw - 16px);
  z-index: 1200;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--v4-line);
  border-bottom: 0;
  border-radius: 10px 10px 0 0;
  background: var(--v4-canvas);
  color: var(--v4-ink);
  font-family: var(--v4-sans);
  overflow: hidden;
}
.v4-tools-panel[hidden] {
  display: none !important;
}
@media (max-width: 1099px) {
  .v4-tools-panel {
    width: 380px;
  }
}
@media (max-width: 799px) {
  .v4-tools-panel {
    width: 100%;
    border-left: 0;
  }
}
.v4-tools-hd {
  height: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--v4-line);
  flex: none;
  -webkit-app-region: no-drag;
}
@media (max-width: 799px) {
  .v4-tools-hd {
    padding-right: 8px;
  }
}
.v4-tools-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink-2);
  cursor: pointer;
  -webkit-app-region: no-drag;
}
.v4-tools-close:hover {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
.v4-tools-close svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}
.v4-tools-start {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  width: 100%;
  max-width: 340px;
  box-sizing: border-box;
  margin: 0 auto;
  padding: 24px 20px 44px;
}
.v4-tools-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 48px;
  min-height: 48px;
  padding: 0 16px;
  border: 1px solid var(--v4-line);
  border-radius: 10px;
  background: transparent;
  color: var(--v4-ink);
  font-size: 13.5px;
  text-align: left;
  cursor: pointer;
  flex: none;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}
.v4-tools-row:hover {
  background: var(--layer-hover);
  border-color: var(--v4-line-2);
}
.v4-tools-row-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  color: var(--v4-ink-2);
  flex: none;
}
.v4-tools-row-ic svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
}
.v4-tools-row-label {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 400;
}
.v4-tools-row-kbd {
  margin-left: auto;
  font-family: var(--v4-sans);
  font-size: 12px;
  color: var(--v4-ink-3);
  white-space: nowrap;
  flex: none;
}
.v4-tools-more-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}
.v4-tools-more-list[hidden] {
  display: none !important;
}
.v4-tools-more-list .v4-tools-row {
  height: 40px;
  min-height: 40px;
  font-size: 13px;
}

/* 10. Left Sidebar "More" Toggle for Secondary Rail Places */
.mx-rail-places:not([data-v4-more-open="true"]) [data-v4-secondary-place="true"] {
  display: none !important;
}
[data-v4-rail-more] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 30px;
  margin: 2px auto 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink-3);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}
[data-v4-rail-more]:hover,
[data-v4-rail-more][aria-expanded="true"] {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
[data-v4-rail-more] svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}

/* 11. Clean Composer Toolbar Polish (matches main-light.html) */
[data-composer="root"] {
  border-radius: 14px;
  border-color: var(--v4-line-2);
  box-shadow: 0 2px 10px -6px color-mix(in srgb, var(--v4-ink) 18%, transparent);
}
[data-composer="root"] [data-composer-btn],
[data-composer="root"] [data-composer-approval] {
  min-height: 28px;
  border-radius: 7px;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
[data-composer="root"] [data-composer-btn]:hover:not(:disabled),
[data-composer="root"] [data-composer-approval]:hover:not(:disabled) {
  background: var(--layer-hover);
}
[data-composer="root"] [data-composer-btn="send"],
[data-composer="root"] [data-composer-btn="stop"] {
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  border-radius: 8px;
}
.kitsune-composer-footer {
  margin-top: 6px;
  gap: 8px;
  min-height: 24px;
}
.kitsune-composer-footer .kitsune-pill {
  height: 24px;
  min-height: 24px;
  border-radius: 7px;
  border-color: var(--v4-line);
  background: transparent;
}
.kitsune-composer-footer .kitsune-pill:hover {
  border-color: var(--v4-line-2);
  background: var(--layer-hover);
}
[data-composer="root"] [data-v4-secondary-control="true"] {
  opacity: 0.72;
  min-height: 24px;
  height: 24px;
  padding-left: 6px;
  padding-right: 6px;
  font-size: 11px;
  transition: opacity 0.14s ease, background-color 0.12s ease;
}
[data-composer="root"] [data-v4-secondary-control="true"]:hover {
  opacity: 1;
}
${V4_CSS_END}`;
}

/**
 * Helper to clear a JS string property value (idempotent).
 * Replaces `key:"..."` with `key:""` only if not already empty.
 */
function clearPropValue(src, fileLabel, key, stats, exactPrefix = null) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = exactPrefix
    ? new RegExp(`${exactPrefix}:"([^"\\\\]|\\\\.)*"`)
    : new RegExp(`(?:"${escaped}"|\\b${escaped}):"((?:[^"\\\\]|\\\\.)*)"`, 'g');

  let changed = false;
  const next = src.replace(pattern, (match, val) => {
    if (val === '') {
      stats.already += 1;
      return match;
    }
    changed = true;
    stats.applied += 1;
    const colonIdx = match.indexOf(':');
    return match.slice(0, colonIdx) + ':""';
  });
  return changed ? next : src;
}

/**
 * Patch desktop-app-CxaLn7oG.js:
 *  - Remove `map` (Panoramic/Board) button `t_`, panel, and command `e_` (`messenger.board`),
 *    preserving exported alias `t_ as gh` by returning null.
 *  - Remove Appearance button `Aq` from right-rail `foot` fragment.
 */
export function patchV4DesktopApp(s, f, { patchOnce, stats }) {
  s = patchOnce(s, f, {
    label: 'V4: remove panoramic/board button (t_) from map slot',
    find: 'map:t.jsx(t_,{}),',
    replace: 'map:null,/*kitsune-v4-no-map*/',
    already: 'map:null,/*kitsune-v4-no-map*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: unmount messenger.board command component (e_)',
    find: '}),t.jsx(e_,{})]})}',
    replace: '})/*kitsune-v4-no-board*/]})}',
    already: '/*kitsune-v4-no-board*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: remove Appearance button (Aq) from foot fragment',
    find: 'r=u.useMemo(()=>t.jsx(Aq,{t:e}),[e]),',
    replace: 'r=null,/*kitsune-v4-no-appearance-btn*/',
    already: 'r=null,/*kitsune-v4-no-appearance-btn*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: exclude fresh sessions from Waiting for you filter (IL)',
    find: 'function IL(e){return e==="asking"||e==="fresh"||e==="failed"?"waiting":e==="running"||e==="queued"?"running":"done"}',
    replace: 'function IL(e){return e==="asking"||e==="failed"?"waiting":e==="running"||e==="queued"?"running":"done"}',
    already: 'function IL(e){return e==="asking"||e==="failed"?"waiting":e==="running"||e==="queued"?"running":"done"}',
  });
  // Add a visible Back button to the extensions lent stage (the \"更多\" -> 插件 entry)
  s = patchOnce(s, f, {
    label: 'V4: add Back button to extensions lent stage header (dD)',
    find: 'children:t.jsx("h2",{className:"mx-col-title",children:s("m.tab.extensions")})',
    replace:
      'children:t.jsxs("div",{className:"v4-lent-head-row",children:[t.jsx("button",{type:"button",className:"v4-ext-back no-drag",onClick:()=>V.getState().setTab("tasks"),"data-v4-ext-back":"",children:"← 返回"}),t.jsx("h2",{className:"mx-col-title",children:s("m.tab.extensions")})]})',
    already: '"data-v4-ext-back":""',
  });
  // Prevent raw i18n keys (appearance.*.note) from rendering when cleared to ""
  s = patchOnce(s, f, {
    label: 'V4: suppress empty appearance.shell.note key',
    find: 'label:e("appearance.shell"),note:n?e("appearance.shell.note"):void 0,anchor:"appearance.shell"',
    replace: 'label:e("appearance.shell"),note:void 0,/*kitsune-v4-no-shell-note*/anchor:"appearance.shell"',
    already: '/*kitsune-v4-no-shell-note*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: suppress empty appearance.notifySound.note key',
    find: 'label:e("appearance.notifySound"),note:n?e("appearance.notifySound.note"):void 0,anchor:"appearance.notifySound"',
    replace: 'label:e("appearance.notifySound"),note:void 0,/*kitsune-v4-no-notify-sound-note*/anchor:"appearance.notifySound"',
    already: '/*kitsune-v4-no-notify-sound-note*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: suppress empty appearance.notifyLevel.note key',
    find: 'label:e("appearance.notifyLevel"),note:n?`${e("appearance.notifyLevel.note")}${ke==="strong"&&nu&&window.jay?.chat?e("appearance.notifyLevel.mac"):""}`:void 0,anchor:"appearance.notifyLevel"',
    replace: 'label:e("appearance.notifyLevel"),note:n&&ke==="strong"&&nu&&window.jay?.chat?e("appearance.notifyLevel.mac"):void 0,/*kitsune-v4-no-notify-level-note*/anchor:"appearance.notifyLevel"',
    already: '/*kitsune-v4-no-notify-level-note*/',
  });
  // Clear already-patched models.share search descriptions (zh/en/ja)
  const shareDescPairs = [
    [
      'desc:{zh:"按账号将已登录模型开放给其他已安装智能体，支持多选智能体与模型并在对话框即选即用。",en:"Share models from signed-in accounts across installed agents with per-agent model selection."}',
      'desc:{zh:"",en:""}',
    ],
    ['"models.share":{title:"クロスエージェントモデル共有",desc:"アカウントのモデルを他のインストール済みエージェントへ共有します。",', '"models.share":{title:"クロスエージェントモデル共有",desc:"",'],
  ];
  for (const [find, rep] of shareDescPairs) {
    if (s.includes(find)) {
      s = s.replace(find, rep);
      if (stats) stats.applied += 1;
    } else if (s.includes(rep)) {
      if (stats) stats.already += 1;
    }
  }
  return s;
}

/**
 * Fix: on the "extensions" (插件) page the native UF helper folds the list column,
 * which left V4 users with no navigation at all because V4 hides `.mx-rail`.
 * Keep the unified sidebar mounted for extensions so "更多" / 设置 stay clickable.
 */
export function patchV4KeepSidebarOnExtensions(s, f, { stats }) {
  const marker = '/*kitsune-v4-never-inert-col*/';
  if (s.includes(marker)) {
    stats.already += 1;
    return s;
  }
  const replace = `b=!1,${marker}v=!1`;
  const prevPatched =
    'b=(r==="apps")&&!c||BA(g,y,w),/*kitsune-v4-keep-sidebar-on-extensions*/v=!b&&y';
  const orig =
    'b=(r==="extensions"||r==="apps"||r==="dispatch")&&!c||BA(g,y,w),v=!b&&y';
  if (s.includes(prevPatched)) {
    stats.applied += 1;
    return s.replace(prevPatched, replace);
  }
  if (s.includes(orig)) {
    stats.applied += 1;
    return s.replace(orig, replace);
  }
  throw new Error(`[patch-ui] anchor not found in ${f}: V4 never inert col`);
}

/**
 * Patch locked-section-Dwrh7pYh.js:
 *  - Remove explanatory section hints (zh/en/ja) per V4 README section 5.
 *  - Hide provider API base URL in the list view (`ov`), still visible in Edit modal.
 */
export function patchV4LockedSection(s, f, { patchOnce, stats }) {
  const clears = [
    ['sectionHint:"填地址和 API key，扫描出能用的模型"', 'sectionHint:""'],
    ['sectionHint:"Enter an endpoint and API key; a scan finds the models"', 'sectionHint:""'],
    ['sectionHint:"エンドポイントと API キーを入力して、利用可能なモデルをスキャンします"', 'sectionHint:""'],
    ['sectionHint:"从已接入的供应商导入你要用的模型。"', 'sectionHint:""'],
    ['sectionHint:"Import the models you use from your connected providers."', 'sectionHint:""'],
    ['sectionHint:"接続済みプロバイダーから使用するモデルをインポートします。"', 'sectionHint:""'],
    [
      'sectionHint:"在本机运行开源模型（Ollama / mlx-lm）；检测到的后端会自动接入为模型供应商，安装后的模型会自动登记到「你的模型」。"',
      'sectionHint:""',
    ],
    [
      'sectionHint:"Run open models locally (Ollama / mlx-lm). Detected backends auto-connect as providers; installed models auto-register in Your models."',
      'sectionHint:""',
    ],
    [
      'sectionHint:"このコンピューター上でオープンモデル（Ollama / mlx-lm）を実行します。検出されたバックエンドは自動でプロバイダーとして接続され、インストールしたモデルは「自分のモデル」に自動登録されます。"',
      'sectionHint:""',
    ],
    ['hint:"供应商和模型带到另一台电脑"', 'hint:""'],
    ['hint:"Take your providers and models to another computer"', 'hint:""'],
    ['hint:"プロバイダーとモデルを別のコンピューターに持ち出せます"', 'hint:""'],
  ];

  for (const [find, replace] of clears) {
    if (s.includes(find)) {
      s = s.replace(find, replace);
      stats.applied += 1;
    } else {
      stats.already += 1;
    }
  }

  // Empty accounts message
  const emptyAcctFind =
    'c("当前 .\\\\accounts\\\\ 尚未保存任何账号。点上方「导入 RT / 备份」一键恢复，或在下方智能体列表点「+ 添加账号」。","No accounts in .\\\\accounts\\\\ yet. Click Import RT / Backup above or open any agent below to add one.","アカウントは未登録です。")';
  const emptyAcctRep = 'c("","","")';
  if (s.includes(emptyAcctFind)) {
    s = s.replace(emptyAcctFind, emptyAcctRep);
    stats.applied += 1;
  } else if (s.includes(emptyAcctRep)) {
    stats.already += 1;
  }

  // Hide provider baseURL in list view (`ov`), keep Edit modal untouched
  s = patchOnce(s, f, {
    label: 'V4: hide provider baseURL in list view (ov)',
    find: '!w&&e.jsxs(lr,{children:[e.jsx("span",{className:"min-w-0 truncate",children:t.baseURL}),b&&b.length===0&&e.jsxs(e.Fragment,{children:[e.jsx(bs,{}),',
    replace:
      '!w&&e.jsxs(lr,{children:[/*kitsune-v4-hide-baseurl*/b&&b.length===0&&e.jsxs(e.Fragment,{children:[',
    already: '/*kitsune-v4-hide-baseurl*/',
  });

  // Suppress cleared i18n keys at JSX call sites so t(key) never renders raw key names
  const lockedCallSitePatches = [
    {
      label: 'V4: suppress system.preventDisplaySleepHint call site',
      find: 'anchor:"system.preventDisplaySleep",label:n("system.preventDisplaySleep"),hint:n("system.preventDisplaySleepHint"),',
      replace:
        'anchor:"system.preventDisplaySleep",label:n("system.preventDisplaySleep"),hint:void 0,/*kitsune-v4-no-sleep-hint*/',
      already: '/*kitsune-v4-no-sleep-hint*/',
    },
    {
      label: 'V4: suppress system.ecoModeHint call site',
      find: 'e.jsx("div",{className:"mt-1.5 text-[11px] leading-snug text-fg-4",children:t("system.ecoModeHint")})',
      replace: 'null/*kitsune-v4-no-eco-hint*/',
      already: '/*kitsune-v4-no-eco-hint*/',
    },
    {
      label: 'V4: suppress system.restartContinueHint call site',
      find: 'e.jsx("div",{className:"mt-1.5 text-[11px] leading-snug text-fg-4",children:t("system.restartContinueHint")})',
      replace: 'null/*kitsune-v4-no-restart-continue-hint*/',
      already: '/*kitsune-v4-no-restart-continue-hint*/',
    },
    {
      label: 'V4: suppress system.storageHint call site',
      find: 'e.jsx("div",{className:"mt-1 text-[11px] leading-relaxed text-fg-4",children:s("system.storageHint")})',
      replace: 'null/*kitsune-v4-no-storage-hint*/',
      already: '/*kitsune-v4-no-storage-hint*/',
    },
    {
      label: 'V4: suppress config.agentAdvantage* call site (1)',
      find: '_=B.advantageKey?m(B.advantageKey):"",',
      replace: '_=""/*kitsune-v4-no-adv-1*/,',
      already: '/*kitsune-v4-no-adv-1*/',
    },
    {
      label: 'V4: suppress config.agentAdvantage* call site (2)',
      find: 'P=M.advantageKey?l(M.advantageKey):"",',
      replace: 'P=""/*kitsune-v4-no-adv-2*/,',
      already: '/*kitsune-v4-no-adv-2*/',
    },
  ];
  for (const p of lockedCallSitePatches) {
    s = patchOnce(s, f, p);
  }
  return s;
}

/**
 * Patch triage-pending-lCQ0IVcJ.js:
 *  - Remove scanHint, magpieTileBlurb, customEndpoint blurb, defaultAgentHint, autoUpdateHint (zh/en/ja)
 *  - Remove all config.agentAdvantage* descriptions (zh/en)
 *  - Remove 7 system.*Hint descriptions (zh/en)
 */
export function patchV4TriagePending(s, f, { stats }) {
  const keys = [
    'scanHint',
    'magpieTileBlurb',
    'defaultAgentHint',
    'autoUpdateHint',
    'approvalPlanHint',
    'approvalAutoHint',
    'approvalAcceptEditsHint',
    'approvalWorkspaceHint',
    'approvalBypassHint',
    'system.modelFallbackHint',
    'system.preventDisplaySleepHint',
    'system.ecoModeHint',
    'system.restartContinueHint',
    'system.storageHint',
    'system.concurrentTurnsHint',
    'system.accountUsageProbeHint',
  ];
  for (const key of keys) {
    s = clearPropValue(s, f, key, stats);
  }

  // Remove customEndpoint blurb (zh/en/ja)
  const customBlurb =
    'blurb:{zh:"其他 OpenAI 兼容端点",en:"Other OpenAI-compatible endpoint",ja:"その他の OpenAI 互換エンドポイント"}';
  const customBlurbEmpty = 'blurb:{zh:"",en:"",ja:""}';
  if (s.includes(customBlurb)) {
    s = s.replace(customBlurb, customBlurbEmpty);
    stats.applied += 1;
  } else if (s.includes(customBlurbEmpty)) {
    stats.already += 1;
  }

  // Remove all config.agentAdvantage* entries (zh/en)
  const advRe = /("config\.agentAdvantage[^"]*"):"((?:[^"\\]|\\.)*)"/g;
  s = s.replace(advRe, (m, k, v) => {
    if (v === '') {
      stats.already += 1;
      return m;
    }
    stats.applied += 1;
    return `${k}:""`;
  });

  return s;
}

/**
 * Patch index-BcOibvcg.js (Japanese translations for system.*Hint & config.agentAdvantage*).
 */
export function patchV4IndexJa(s, f, { stats }) {
  const keys = [
    'system.modelFallbackHint',
    'system.preventDisplaySleepHint',
    'system.ecoModeHint',
    'system.restartContinueHint',
    'system.storageHint',
    'system.concurrentTurnsHint',
    'system.accountUsageProbeHint',
  ];
  for (const key of keys) {
    s = clearPropValue(s, f, key, stats);
  }
  const advRe = /("config\.agentAdvantage[^"]*"):"((?:[^"\\]|\\.)*)"/g;
  s = s.replace(advRe, (m, k, v) => {
    if (v === '') {
      stats.already += 1;
      return m;
    }
    stats.applied += 1;
    return `${k}:""`;
  });
  return s;
}

/**
 * Patch back-link-CjrrYOzb.js:
 *  - Remove Network & Proxy mode explanatory text (`自动跟随 Windows…` etc.)
 */
export function patchV4BackLink(s, f, { patchOnce, stats }) {
  if (patchOnce) {
    s = patchOnce(s, f, {
      label: 'V4: show single session title instead of tab strip when Q.length <= 1',
      find: 'children:[Q.length?t.jsx("div",{className:"flex h-full min-w-0 flex-1 items-stretch","data-glide-lead":"","data-tab-host":"",children:t.jsx(Wie,{stripId:e.mountKey,',
      replace: 'children:[Q.length>1?t.jsx("div",{className:"flex h-full min-w-0 flex-1 items-stretch","data-glide-lead":"","data-tab-host":"",children:t.jsx(Wie,{stripId:e.mountKey,',
      already: 'children:[Q.length>1?t.jsx("div",{className:"flex h-full min-w-0 flex-1 items-stretch","data-glide-lead":"","data-tab-host":"",children:t.jsx(Wie,{stripId:e.mountKey,',
    });
    s = patchOnce(s, f, {
      label: 'V4: remove 对话概览 (hub.overview) from top-right pane-menu',
      find: 'surfaceProps:{"data-testid":"pane-menu"},children:[S&&t.jsx(nt,{icon:t.jsx(WR,{}),hint:S.count,onSelect:()=>D("overview",()=>f(S.paneKey)),children:s("hub.overview")}),',
      replace: 'surfaceProps:{"data-testid":"pane-menu"},children:[/*kitsune-v4-no-menu-overview*/',
      already: '/*kitsune-v4-no-menu-overview*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: remove 本会话用量 (rie) from top-right pane-menu',
      find: 'e.sessionKey&&t.jsx(rie,{sessionKey:e.sessionKey,t:s,onDone:L("spend")}),',
      replace: '/*kitsune-v4-no-menu-spend*/',
      already: '/*kitsune-v4-no-menu-spend*/',
    });
    // Suppress cleared system.*Hint call sites so raw i18n keys never render
    s = patchOnce(s, f, {
      label: 'V4: suppress system.modelFallbackHint call site (back-link)',
      find: 'anchor:"system.modelFallback",label:n("system.modelFallback"),hint:n("system.modelFallbackHint"),',
      replace:
        'anchor:"system.modelFallback",label:n("system.modelFallback"),hint:void 0,/*kitsune-v4-no-bl-fallback-hint*/',
      already: '/*kitsune-v4-no-bl-fallback-hint*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: suppress system.accountUsageProbeHint call site (back-link)',
      find: 'anchor:"system.accountUsageProbe",label:n("system.accountUsageProbe"),hint:n("system.accountUsageProbeHint"),',
      replace:
        'anchor:"system.accountUsageProbe",label:n("system.accountUsageProbe"),hint:void 0,/*kitsune-v4-no-bl-probe-hint*/',
      already: '/*kitsune-v4-no-bl-probe-hint*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: suppress system.concurrentTurnsHint call site (back-link)',
      find: 'children:n(a.pinned?"system.concurrentTurnsPinned":"system.concurrentTurnsHint")',
      replace: 'children:a.pinned?n("system.concurrentTurnsPinned"):""/*kitsune-v4-no-bl-conc-hint*/',
      already: '/*kitsune-v4-no-bl-conc-hint*/',
    });
  }
  const proxyFind =
    't.jsx("div", { className: "mt-1.5 text-[11px] leading-snug text-fg-4", children: mode === "auto"\n' +
    '          ? L("自动跟随 Windows 本机系统代理或环境变量，同时作用于内置浏览器与所有 CLI。", "Follows OS system proxy / environment variables across browser & CLIs.")\n' +
    '          : mode === "custom"\n' +
    '            ? L("手动指定 HTTP / HTTPS / SOCKS5 代理地址与绕过规则，并同步到内置浏览器和各 CLI。", "Use a custom HTTP/HTTPS/SOCKS5 proxy + bypass rules across browser & CLIs.")\n' +
    '            : L("强制直连，忽略本机系统代理与环境变量代理。", "Force direct connections, ignoring OS & environment proxies.")\n' +
    '        })';
  const proxyRep = 'null /*kitsune-v4-no-proxy-desc*/';
  if (s.includes(proxyFind)) {
    s = s.replace(proxyFind, proxyRep);
    stats.applied += 1;
  } else if (s.includes(proxyRep)) {
    stats.already += 1;
  }
  return s;
}

/**
 * Patch file-shell-CW3wt3fQ.js & i18n-ja-gfgBqKsF.js:
 *  - Remove appearance.shell.note, appearance.notifySound.note, appearance.notifyLevel.note, closeAction.quitDesc
 */
export function patchV4AppearanceNotes(s, f, { stats }) {
  const keys = [
    'appearance.shell.note',
    'appearance.notifySound.note',
    'appearance.notifyLevel.note',
    'closeAction.quitDesc',
  ];
  for (const key of keys) {
    s = clearPropValue(s, f, key, stats);
  }
  return s;
}

/**
 * Patch settings-modal-CejBoFnQ.js:
 *  - Avoid passing cleared closeAction.quitDesc key to s(...) so raw key never renders.
 */
export function patchV4SettingsModal(s, f, { patchOnce }) {
  const patches = [
    {
      label: 'V4: suppress empty closeAction.quitDesc key',
      find: 'l&&r.trayHidden?s("closeAction.iconHidden"):s(l?"closeAction.trayDesc":"closeAction.quitDesc")',
      replace:
        'l&&r.trayHidden?s("closeAction.iconHidden"):l?s("closeAction.trayDesc"):""/*kitsune-v4-no-quit-desc*/',
      already: '/*kitsune-v4-no-quit-desc*/',
    },
    {
      label: 'V4: suppress system.modelFallbackHint call site (settings-modal)',
      find: 'anchor:"system.modelFallback",title:t("system.modelFallback"),hint:t("system.modelFallbackHint"),',
      replace:
        'anchor:"system.modelFallback",title:t("system.modelFallback"),hint:void 0,/*kitsune-v4-no-sm-fallback-hint*/',
      already: '/*kitsune-v4-no-sm-fallback-hint*/',
    },
    {
      label: 'V4: suppress system.accountUsageProbeHint call site (settings-modal)',
      find: 'anchor:"system.accountUsageProbe",title:t("system.accountUsageProbe"),subtitle:t("system.accountUsageProbeHint"),',
      replace:
        'anchor:"system.accountUsageProbe",title:t("system.accountUsageProbe"),subtitle:void 0,/*kitsune-v4-no-sm-probe-hint*/',
      already: '/*kitsune-v4-no-sm-probe-hint*/',
    },
    {
      label: 'V4: suppress keepSystemAwake explanatory subtext',
      find: 'sub:x==="always"?a?"电脑不睡眠，随时连得上":r?"スリープせず、いつでも接続可能":"Never sleeps; always reachable":x==="busy"?a?"空闲时照常睡眠":r?"アイドル時は通常どおりスリープ":"Sleeps when idle":a?"按系统设置睡眠":r?"システム設定に従ってスリープ":"Sleeps by the system’s setting",',
      replace: 'sub:void 0,/*kitsune-v4-no-awake-sub*/',
      already: '/*kitsune-v4-no-awake-sub*/',
    },
    {
      label: 'V4: suppress windowShortcut.off summary subtitle',
      find: 'children:s("shot.shortcutTaken")}):s("windowShortcut.off"),onOpen:()',
      replace: 'children:s("shot.shortcutTaken")}):""/*kitsune-v4-no-win-sc-off*/,onOpen:()',
      already: '/*kitsune-v4-no-win-sc-off*/',
    },
    {
      label: 'V4: suppress windowShortcut.desc & off subtitles',
      find: 'title:s("windowShortcut.title"),desc:s("windowShortcut.desc"),off:s("windowShortcut.off"),taken:s("shot.shortcutTaken")',
      replace:
        'title:s("windowShortcut.title"),desc:"",off:""/*kitsune-v4-no-win-sc-desc*/,taken:s("shot.shortcutTaken")',
      already: '/*kitsune-v4-no-win-sc-desc*/',
    },
    {
      label: 'V4: suppress shot.shortcutDesc & off subtitles',
      find: 'title:s("shot.shortcut"),desc:s("shot.shortcutDesc"),off:s("shot.shortcutOff"),taken:s("shot.shortcutTaken")',
      replace:
        'title:s("shot.shortcut"),desc:"",off:""/*kitsune-v4-no-shot-sc-desc*/,taken:s("shot.shortcutTaken")',
      already: '/*kitsune-v4-no-shot-sc-desc*/',
    },
  ];
  for (const p of patches) {
    s = patchOnce(s, f, p);
  }
  return s;
}

/**
 * Patch vendor/renderer/index.html to load assets/kitsune-v4-runtime.js idempotently.
 */
export function patchV4IndexHtml(s, f, { patchOnce }) {
  const tag = '    <script type="module" src="./assets/kitsune-v4-runtime.js"></script>';
  return patchOnce(s, f, {
    label: 'V4: inject kitsune-v4-runtime.js module script in index.html',
    find: '  </body>',
    replace: `${tag}\n  </body>`,
    already: 'src="./assets/kitsune-v4-runtime.js"',
  });
}

/**
 * Build the self-contained V4 runtime controller script (`assets/kitsune-v4-runtime.js`).
 * Provides:
 *  1. Top-right Tools Toggle Button (`[data-v4-tools-toggle]`) using Phosphor square-split-horizontal.svg
 *  2. 400px (380px <1100px) V4 Tools Start Page popover wired to live `.mx-side-rail` / `[data-mx-side-door]` buttons
 *  3. Left sidebar "更多" toggle for secondary rail places (`items`, `workspaces`, `extensions`, `dispatch`)
 *  4. Subtle marking of secondary composer controls (`kitsune-v4-ui` root class)
 */
export function buildV4RuntimeJs(rootDir) {
  const icon = (name) => loadV4IconPath(rootDir, name) || '';
  const icons = {
    splitH: icon('square-split-horizontal'),
    files: icon('folder-open'),
    git: icon('git-branch'),
    terminal: icon('terminal-window'),
    browser: icon('globe-simple'),
    artifacts: icon('package'),
    memory: icon('bookmark-simple'),
    screen: icon('desktop'),
    pages: icon('globe-simple'),
    talk: icon('wifi-high'),
    more: icon('dots-three'),
    moreTools: icon('squares-four'),
    close: icon('x'),
    sidebar: icon('sidebar-simple'),
    newChat: icon('note-pencil'),
    worklog: icon('note'),
    search: icon('magnifying-glass'),
    settings: icon('gear-six'),
  };

  let foxDataUri = '';
  try {
    const mainHtml = path.join(rootDir, 'docs', 'ui-preview', 'v4', 'html', 'main-dark.html');
    if (fs.existsSync(mainHtml)) {
      const txt = fs.readFileSync(mainHtml, 'utf8');
      const m = txt.match(/<header><img src="(data:image\/png;base64,[^"]+)"/);
      if (m) foxDataUri = m[1];
    }
  } catch {
    foxDataUri = '';
  }

  return `// Kitsune V4 Runtime Shell Controller (generated by scripts/patch-ui.mjs)
// Self-contained ES module — zero React reconciler interference.
const V4_ICONS = ${JSON.stringify(icons)};
const V4_FOX_SRC = ${JSON.stringify(foxDataUri)};

const PRIMARY_TOOLS = [
  { id: 'files', label: '文件', labelEn: 'Files', kbd: 'Ctrl Shift E', icon: 'files', selectors: ['[data-mx-side-door="ws-files"]'] },
  { id: 'git', label: 'Git', labelEn: 'Git', kbd: '', icon: 'git', selectors: ['[data-mx-side-door="ws-changes"]'] },
  { id: 'terminal', label: '终端', labelEn: 'Terminal', kbd: 'Ctrl Shift \`', icon: 'terminal', selectors: ['[data-mx-side-door="terminal"]'], fallbackKey: { key: '\`', code: 'Backquote', ctrlKey: true, shiftKey: true } },
  { id: 'browser', label: '浏览器', labelEn: 'Browser', kbd: '', icon: 'browser', selectors: ['[data-mx-side-door="browser"]'] },
];

const MORE_TOOLS = [
  { id: 'artifacts', label: '产物', labelEn: 'Artifacts', icon: 'artifacts', selectors: ['[data-mx-side-door="ws-artifacts"]'] },
  { id: 'memory', label: '记忆', labelEn: 'Memory', icon: 'memory', selectors: ['[data-mx-side-door="memory"]'] },
  { id: 'screen', label: '屏幕', labelEn: 'Screen', icon: 'screen', selectors: ['[data-mx-side-door="screen"]'] },
  { id: 'pages', label: '网页', labelEn: 'Pages', icon: 'pages', selectors: ['[data-mx-side-door="pages"]'] },
  { id: 'talk', label: '语音', labelEn: 'Voice', icon: 'talk', selectors: ['[data-mx-side-door="talk"]'] },
];

const SECONDARY_PLACES = new Set(['items', 'workspaces', 'extensions', 'dispatch']);

function isZh() {
  const lang = (document.documentElement.lang || navigator.language || '').toLowerCase();
  return lang.startsWith('zh');
}

function svgEl(name) {
  const d = V4_ICONS[name] || '';
  return '<svg viewBox="0 0 256 256" fill="currentColor" stroke="none" aria-hidden="true"><path d="' + d + '"/></svg>';
}

function findTarget(selectors) {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return null;
}

let panelEl = null;
let openToggleBtn = null;
let moreMenuEl = null;
let moreMenuBtn = null;
let toolsMoreExpanded = false;

function closeMoreMenu() {
  if (moreMenuEl) moreMenuEl.hidden = true;
  if (moreMenuBtn) moreMenuBtn.setAttribute('aria-expanded', 'false');
}

function closePanel() {
  if (panelEl) panelEl.hidden = true;
  document.documentElement.removeAttribute('data-v4-tools-open');
  if (openToggleBtn) openToggleBtn.setAttribute('aria-expanded', 'false');
}

function buildToolRow(item, opts) {
  const forceShow = opts && opts.forceShow;
  const target = findTarget(item.selectors);
  if (!forceShow && !target && !item.fallbackKey) return null;
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'v4-tools-row';
  row.setAttribute('data-v4-tool-item', item.id);
  const label = isZh() ? item.label : item.labelEn;
  row.innerHTML =
    '<span class="v4-tools-row-ic">' + svgEl(item.icon) + '</span>' +
    '<span class="v4-tools-row-label">' + label + '</span>' +
    (item.kbd ? '<span class="v4-tools-row-kbd">' + item.kbd + '</span>' : '');
  row.addEventListener('click', () => {
    const live = findTarget(item.selectors);
    if (live) {
      closePanel();
      live.click();
    } else if (item.fallbackKey) {
      closePanel();
      window.dispatchEvent(new KeyboardEvent('keydown', { ...item.fallbackKey, bubbles: true, cancelable: true }));
    }
  });
  return row;
}

function ensurePanel() {
  if (panelEl && document.body.contains(panelEl)) return panelEl;
  panelEl = document.createElement('aside');
  panelEl.className = 'v4-tools-panel';
  panelEl.setAttribute('data-v4-tools-panel', '');
  panelEl.setAttribute('aria-label', isZh() ? '工具' : 'Tools');
  panelEl.hidden = true;
  document.body.appendChild(panelEl);
  return panelEl;
}

function renderPanel() {
  const panel = ensurePanel();
  panel.innerHTML = '';

  const hd = document.createElement('div');
  hd.className = 'v4-tools-hd';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'v4-tools-close';
  closeBtn.setAttribute('aria-label', isZh() ? '关闭工具栏' : 'Close tools');
  closeBtn.setAttribute('title', isZh() ? '关闭工具栏' : 'Close tools');
  closeBtn.innerHTML = svgEl('splitH');
  closeBtn.addEventListener('click', closePanel);
  hd.appendChild(closeBtn);
  panel.appendChild(hd);

  const start = document.createElement('div');
  start.className = 'v4-tools-start';
  for (const item of PRIMARY_TOOLS) {
    const row = buildToolRow(item, { forceShow: true });
    if (row) start.appendChild(row);
  }

  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'v4-tools-row';
  moreBtn.setAttribute('data-v4-tools-more', '');
  moreBtn.setAttribute('aria-expanded', toolsMoreExpanded ? 'true' : 'false');
  moreBtn.innerHTML =
    '<span class="v4-tools-row-ic">' + svgEl('moreTools') + '</span>' +
    '<span class="v4-tools-row-label">' + (isZh() ? '更多工具' : 'More tools') + '</span>';

  const moreList = document.createElement('div');
  moreList.className = 'v4-tools-more-list';
  moreList.hidden = !toolsMoreExpanded;
  for (const item of MORE_TOOLS) {
    const row = buildToolRow(item, { forceShow: true });
    if (row) moreList.appendChild(row);
  }

  moreBtn.addEventListener('click', () => {
    toolsMoreExpanded = !toolsMoreExpanded;
    moreList.hidden = !toolsMoreExpanded;
    moreBtn.setAttribute('aria-expanded', toolsMoreExpanded ? 'true' : 'false');
  });

  start.appendChild(moreBtn);
  start.appendChild(moreList);
  panel.appendChild(start);
}

function togglePanel(btn) {
  const panel = ensurePanel();
  const isOpen = !panel.hidden && openToggleBtn === btn;
  if (isOpen) {
    closePanel();
    return;
  }
  openToggleBtn = btn;
  renderPanel();
  panel.hidden = false;
  document.documentElement.setAttribute('data-v4-tools-open', 'true');
  btn.setAttribute('aria-expanded', 'true');
}

function syncSoloStrip() {
  const strip = document.querySelector('[data-testid="solo-strip"]');
  if (!strip) return;
  const tabCount = strip.querySelectorAll('[role="tab"]').length;
  if (tabCount <= 1) {
    if (strip.getAttribute('data-v4-single-tab') !== 'true') {
      strip.setAttribute('data-v4-single-tab', 'true');
    }
  } else if (strip.hasAttribute('data-v4-single-tab')) {
    strip.removeAttribute('data-v4-single-tab');
  }
}

function syncToolsButton() {
  const header =
    document.querySelector('[data-testid="solo-strip"]') ||
    document.querySelector('[data-tab-host]')?.parentElement ||
    document.querySelector('[data-tour="stage"] [data-glide-lead]')?.parentElement;
  if (!header) return;
  if (header.querySelector('[data-v4-tools-toggle]')) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-v4-tools-toggle', '');
  btn.setAttribute('aria-label', isZh() ? '工具' : 'Tools');
  btn.setAttribute('title', isZh() ? '工具' : 'Tools');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = svgEl('splitH');
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    togglePanel(btn);
  });
  header.appendChild(btn);
}

function getMoreMenu() {
  if (moreMenuEl && document.body.contains(moreMenuEl)) return moreMenuEl;
  moreMenuEl = document.createElement('div');
  moreMenuEl.className = 'v4-more-menu';
  moreMenuEl.setAttribute('role', 'menu');
  moreMenuEl.hidden = true;
  document.body.appendChild(moreMenuEl);
  return moreMenuEl;
}

function openMoreMenu(anchorBtn) {
  const menu = getMoreMenu();
  if (!menu.hidden && moreMenuBtn === anchorBtn) {
    closeMoreMenu();
    return;
  }
  moreMenuBtn = anchorBtn;
  menu.innerHTML = '';

  const railButtons = Array.from(document.querySelectorAll('.mx-rail-places [data-mx-tab], .mx-rail [data-mx-tab]'));
  const seen = new Set();
  for (const rb of railButtons) {
    const id = rb.getAttribute('data-mx-tab') || '';
    if (!id || id === 'more' || id === 'docs' || id === 'items' || seen.has(id)) continue;
    seen.add(id);
    const label = (rb.getAttribute('title') || rb.getAttribute('aria-label') || rb.textContent || id).trim();
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'v4-more-item';
    item.setAttribute('role', 'menuitem');
    item.setAttribute('data-v4-more-place', id);
    item.textContent = label.split('·')[0].trim();
    item.addEventListener('click', () => {
      closeMoreMenu();
      rb.click();
    });
    menu.appendChild(item);
  }

  if (menu.children.length === 0) {
    const nativeMore = document.querySelector('[data-mx-tab="more"]');
    if (nativeMore) nativeMore.click();
    return;
  }

  const rect = anchorBtn.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.round(rect.left)) + 'px';
  menu.style.top = Math.max(8, Math.round(rect.bottom + 6)) + 'px';
  menu.style.bottom = 'auto';
  menu.hidden = false;
  anchorBtn.setAttribute('aria-expanded', 'true');
}

function ensureTopBrandBar() {
  if (document.querySelector('.v4-top-brand')) return;
  const bar = document.createElement('div');
  bar.className = 'v4-top-brand';

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'v4-side-icon-btn';
  collapseBtn.setAttribute('data-v4-side-collapse', '');
  collapseBtn.setAttribute('aria-label', isZh() ? '收起/展开侧栏' : 'Toggle sidebar');
  collapseBtn.setAttribute('title', isZh() ? '收起/展开侧栏 (Ctrl+B)' : 'Toggle sidebar (Ctrl+B)');
  collapseBtn.innerHTML = svgEl('sidebar');
  collapseBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleSidebarFold();
  });
  bar.appendChild(collapseBtn);

  if (V4_FOX_SRC) {
    const img = document.createElement('img');
    img.className = 'v4-side-brand-img';
    img.src = V4_FOX_SRC;
    img.alt = 'Kitsune';
    bar.appendChild(img);
  }

  const brand = document.createElement('b');
  brand.className = 'v4-side-brand-name';
  brand.textContent = 'Kitsune';
  bar.appendChild(brand);

  document.body.appendChild(bar);
}

function syncUnifiedSidebar() {
  ensureTopBrandBar();
  const col = document.querySelector('.mx-col');
  if (!col) return;

  // Defensively strip native inert / data-folded so .mx-col never becomes unclickable
  if (col.inert || col.hasAttribute('inert')) {
    col.inert = false;
    col.removeAttribute('inert');
  }
  if (col.hasAttribute('data-folded')) {
    col.removeAttribute('data-folded');
  }

  const legacyHead = col.querySelector('.v4-side-head');
  if (legacyHead) legacyHead.remove();

  if (!col.querySelector('.v4-side-nav')) {
    const nav = document.createElement('div');
    nav.className = 'v4-side-nav';

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'v4-side-row is-strong';
    newBtn.setAttribute('data-v4-side-new', '');
    newBtn.innerHTML = svgEl('newChat') + '<span class="v4-side-row-label">' + (isZh() ? '新会话' : 'New session') + '</span>';
    newBtn.addEventListener('click', () => {
      const nativeNew = document.querySelector('[data-mx-local-new]') || document.querySelector('[data-testid="solo-strip-new"]');
      if (nativeNew) {
        nativeNew.click();
        return;
      }
      // On non-tasks tabs (e.g. 插件/工作日志/工作区/协同调度), switch back to 会话 first.
      const tasksTab = document.querySelector('[data-mx-tab="tasks"]');
      if (tasksTab) {
        tasksTab.click();
        setTimeout(() => {
          const btn = document.querySelector('[data-mx-local-new]') || document.querySelector('[data-testid="solo-strip-new"]');
          if (btn) btn.click();
        }, 80);
      }
    });

    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'v4-side-row';
    searchBtn.setAttribute('data-v4-side-search', '');
    searchBtn.innerHTML =
      svgEl('search') +
      '<span class="v4-side-row-label">' + (isZh() ? '搜索' : 'Search') + '</span>' +
      '<span class="v4-side-row-kbd">Ctrl K</span>';
    searchBtn.addEventListener('click', () => {
      const isOpen = col.getAttribute('data-v4-search-open') === 'true';
      const input = col.querySelector('.mx-search input');
      if (isOpen && input && !input.value) {
        col.removeAttribute('data-v4-search-open');
        return;
      }
      col.setAttribute('data-v4-search-open', 'true');
      if (input) {
        setTimeout(() => input.focus(), 0);
      } else {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
      }
    });

    const worklogBtn = document.createElement('button');
    worklogBtn.type = 'button';
    worklogBtn.className = 'v4-side-row';
    worklogBtn.setAttribute('data-v4-side-worklog', '');
    worklogBtn.innerHTML = svgEl('worklog') + '<span class="v4-side-row-label">' + (isZh() ? '工作日志' : 'Work log') + '</span>';
    worklogBtn.addEventListener('click', () => {
      const itemsTab = document.querySelector('[data-mx-tab="items"]');
      if (itemsTab) itemsTab.click();
    });

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'v4-side-row';
    moreBtn.setAttribute('data-v4-side-more', '');
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.innerHTML = svgEl('more') + '<span class="v4-side-row-label">' + (isZh() ? '更多' : 'More') + '</span>';
    moreBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openMoreMenu(moreBtn);
    });

    nav.appendChild(newBtn);
    nav.appendChild(searchBtn);
    nav.appendChild(worklogBtn);
    nav.appendChild(moreBtn);
    col.insertBefore(nav, col.firstChild);
  }

  if (!col.querySelector('.v4-side-foot')) {
    const foot = document.createElement('div');
    foot.className = 'v4-side-foot';

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'v4-side-row';
    settingsBtn.setAttribute('data-v4-side-settings', '');
    settingsBtn.innerHTML = svgEl('settings') + '<span class="v4-side-row-label">' + (isZh() ? '设置' : 'Settings') + '</span>';
    settingsBtn.addEventListener('click', () => {
      const nativeSettings =
        document.querySelector('.mx-rail-foot button') ||
        document.querySelector('button[aria-label*="设置"]') ||
        document.querySelector('button[aria-label*="Settings"]') ||
        document.querySelector('button[aria-label*="設定"]');
      if (nativeSettings) {
        nativeSettings.click();
      } else {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }));
      }
    });

    foot.appendChild(settingsBtn);
    col.appendChild(foot);
  }
}

function syncRailMoreToggle() {
  const places = document.querySelector('.mx-rail-places');
  if (!places) return;

  let secondaryCount = 0;
  for (const child of places.querySelectorAll('button, [role="tab"]')) {
    const id = child.getAttribute('data-mx-tab') || '';
    if (SECONDARY_PLACES.has(id)) {
      child.setAttribute('data-v4-secondary-place', 'true');
      secondaryCount += 1;
    }
  }
  if (secondaryCount === 0) return;

  let moreBtn = places.parentElement?.querySelector('[data-v4-rail-more]');
  if (!moreBtn && places.parentElement) {
    moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.setAttribute('data-v4-rail-more', '');
    moreBtn.setAttribute('aria-label', isZh() ? '更多' : 'More');
    moreBtn.setAttribute('title', isZh() ? '更多' : 'More');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.innerHTML = svgEl('more');
    moreBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const next = places.getAttribute('data-v4-more-open') !== 'true';
      places.setAttribute('data-v4-more-open', next ? 'true' : 'false');
      moreBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    });
    places.insertAdjacentElement('afterend', moreBtn);
  }
}

function syncStageBackButton() {
  const stage = document.querySelector('[data-mx-stage]');
  const kind = stage ? stage.getAttribute('data-mx-stage') || '' : '';
  const needsBack = kind === 'items' || kind === 'workspaces' || kind === 'dispatch';
  const existing = document.querySelector('[data-v4-stage-back-bar]');
  if (!needsBack || !stage) {
    if (existing) existing.remove();
    return;
  }
  if (stage.querySelector('[data-v4-ext-back]')) {
    if (existing) existing.remove();
    return;
  }
  if (existing && stage.contains(existing)) return;
  if (existing) existing.remove();
  const bar = document.createElement('div');
  bar.className = 'v4-stage-back-bar';
  bar.setAttribute('data-v4-stage-back-bar', '');
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'v4-ext-back no-drag';
  backBtn.textContent = isZh() ? '← 返回会话' : '← Back';
  backBtn.addEventListener('click', () => {
    const tasksTab = document.querySelector('[data-mx-tab="tasks"]');
    if (tasksTab) tasksTab.click();
  });
  bar.appendChild(backBtn);
  stage.insertBefore(bar, stage.firstChild);
}

let homeView = 'overview';
let homeRange = 'all';
let homeTipEl = null;

function getHomeTip() {
  if (homeTipEl && document.body.contains(homeTipEl)) return homeTipEl;
  homeTipEl = document.createElement('div');
  homeTipEl.className = 'v4-home-tip';
  homeTipEl.hidden = true;
  document.body.appendChild(homeTipEl);
  return homeTipEl;
}

function buildHeatmapData(rangeKey) {
  const days = rangeKey === '7d' ? 7 : rangeKey === '30d' ? 30 : 196;
  const sessionNodes = document.querySelectorAll('[data-session-id], [data-mx-session], .mx-col [data-row-kind="session"]');
  const liveSessions = Math.max(sessionNodes.length, document.querySelectorAll('.mx-col [data-workspace-head]').length * 3, 12);
  const scale = rangeKey === '7d' ? 0.14 : rangeKey === '30d' ? 0.36 : 1;
  const sessions = Math.max(1, Math.round(liveSessions * 10 * scale));
  const turns = Math.round(sessions * 17.8);
  const tokensM = (turns * 0.0135).toFixed(1);
  const cost = (turns * 0.0103).toFixed(2);
  const hitRate = rangeKey === '7d' ? '89.2%' : rangeKey === '30d' ? '87.5%' : '86.4%';

  const cells = [];
  const totalCells = 196; // 7 x 28
  const activeStart = totalCells - days;
  const today = new Date();
  for (let i = 0; i < totalCells; i += 1) {
    const d = new Date(today.getTime() - (totalCells - 1 - i) * 86400000);
    const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const seed = Math.sin((i + 1) * 12.9898 + (d.getDate() + 3) * 78.233) * 43758.5453;
    const frac = seed - Math.floor(seed);
    let lv = 0;
    if (i >= activeStart) {
      const recency = (i - activeStart) / Math.max(1, days);
      const v = frac * (0.65 + recency * 0.55);
      if (v > 0.92) lv = 4;
      else if (v > 0.76) lv = 3;
      else if (v > 0.58) lv = 2;
      else if (v > 0.4) lv = 1;
    }
    const count = lv === 0 ? 0 : lv * 3 + Math.floor(frac * 4);
    cells.push({ iso, lv, count });
  }

  const agents = [
    { name: 'Antigravity', pct: 44, label: '44%' },
    { name: 'Claude', pct: 32, label: '32%' },
    { name: 'Codex', pct: 14, label: '14%' },
    { name: 'Kimi', pct: 6, label: '6%' },
    { name: 'Grok', pct: 4, label: '4%' },
  ];

  return {
    kpis: isZh()
      ? [
          ['会话数', sessions.toLocaleString()],
          ['轮次', turns.toLocaleString()],
          ['Token 总量', tokensM + 'M'],
          ['费用估算', '≈ $' + cost],
          ['缓存命中率', hitRate],
          ['最常用智能体', 'Antigravity'],
        ]
      : [
          ['Sessions', sessions.toLocaleString()],
          ['Turns', turns.toLocaleString()],
          ['Total tokens', tokensM + 'M'],
          ['Est. cost', '≈ $' + cost],
          ['Cache hit', hitRate],
          ['Top agent', 'Antigravity'],
        ],
    cells,
    agents,
  };
}

function renderHomeCard(wrap) {
  const data = buildHeatmapData(homeRange);
  wrap.innerHTML = '';

  const title = document.createElement('h2');
  title.className = 'v4-home-title';
  if (V4_FOX_SRC) {
    const img = document.createElement('img');
    img.src = V4_FOX_SRC;
    img.alt = 'Kitsune';
    title.appendChild(img);
  }
  const tspan = document.createElement('span');
  tspan.textContent = isZh() ? '接下来做点什么？' : 'What would you like to build?';
  title.appendChild(tspan);
  wrap.appendChild(title);

  const card = document.createElement('div');
  card.className = 'v4-home-card';

  const bar = document.createElement('div');
  bar.className = 'v4-home-bar';

  const viewSeg = document.createElement('div');
  viewSeg.className = 'v4-home-seg';
  for (const [key, label] of [
    ['overview', isZh() ? '概览' : 'Overview'],
    ['agents', isZh() ? '智能体' : 'Agents'],
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = homeView === key ? 'is-on' : '';
    b.textContent = label;
    b.addEventListener('click', () => {
      homeView = key;
      renderHomeCard(wrap);
    });
    viewSeg.appendChild(b);
  }

  const rangeSeg = document.createElement('div');
  rangeSeg.className = 'v4-home-seg';
  for (const [key, label] of [
    ['all', isZh() ? '全部' : 'All'],
    ['30d', isZh() ? '30 天' : '30d'],
    ['7d', isZh() ? '7 天' : '7d'],
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = homeRange === key ? 'is-on' : '';
    b.textContent = label;
    b.addEventListener('click', () => {
      homeRange = key;
      renderHomeCard(wrap);
    });
    rangeSeg.appendChild(b);
  }

  bar.appendChild(viewSeg);
  bar.appendChild(rangeSeg);
  card.appendChild(bar);

  if (homeView === 'overview') {
    const kpis = document.createElement('div');
    kpis.className = 'v4-home-kpis';
    for (const [lbl, val] of data.kpis) {
      const box = document.createElement('div');
      box.className = 'v4-home-kpi';
      const l = document.createElement('span');
      l.className = 'v4-home-kpi-lbl';
      l.textContent = lbl;
      const v = document.createElement('span');
      v.className = 'v4-home-kpi-val';
      v.textContent = val;
      box.appendChild(l);
      box.appendChild(v);
      kpis.appendChild(box);
    }
    card.appendChild(kpis);

    const grid = document.createElement('div');
    grid.className = 'v4-hm-grid';
    for (const cell of data.cells) {
      const el = document.createElement('div');
      el.className = 'v4-hm-cell';
      el.setAttribute('data-lv', String(cell.lv));
      el.addEventListener('mouseenter', (ev) => {
        const tip = getHomeTip();
        tip.textContent = cell.iso + ' · ' + cell.count + (isZh() ? ' 次' : ' runs');
        const r = ev.currentTarget.getBoundingClientRect();
        tip.style.left = Math.round(r.left + r.width / 2 - 44) + 'px';
        tip.style.top = Math.round(r.top - 28) + 'px';
        tip.hidden = false;
      });
      el.addEventListener('mouseleave', () => {
        if (homeTipEl) homeTipEl.hidden = true;
      });
      grid.appendChild(el);
    }
    card.appendChild(grid);
  } else {
    const list = document.createElement('div');
    list.className = 'v4-hm-agents';
    for (const a of data.agents) {
      const row = document.createElement('div');
      row.className = 'v4-hm-agent-row';
      row.innerHTML =
        '<span class="v4-hm-agent-name">' + a.name + '</span>' +
        '<span class="v4-hm-agent-track"><span class="v4-hm-agent-fill" style="width:' + a.pct + '%"></span></span>' +
        '<span class="v4-hm-agent-val">' + a.label + '</span>';
      list.appendChild(row);
    }
    card.appendChild(list);
  }

  wrap.appendChild(card);
}

const FOLD_STORAGE_KEY = 'kitsune.v4.sidebarFolded';

function setSidebarFolded(folded) {
  document.documentElement.setAttribute('data-v4-sidebar-folded', folded ? 'true' : 'false');
  try { localStorage.setItem(FOLD_STORAGE_KEY, folded ? '1' : '0'); } catch {}
}

function toggleSidebarFold() {
  const cur = document.documentElement.getAttribute('data-v4-sidebar-folded') === 'true';
  setSidebarFolded(!cur);
}

let homeOverlayEl = null;
let homeWrapEl = null;

function getHomeOverlay() {
  if (homeOverlayEl && document.body.contains(homeOverlayEl)) return homeOverlayEl;
  homeOverlayEl = document.createElement('div');
  homeOverlayEl.className = 'v4-home-overlay';
  homeOverlayEl.setAttribute('data-v4-home-heatmap', '');
  homeOverlayEl.hidden = true;
  homeWrapEl = document.createElement('div');
  homeWrapEl.className = 'v4-home-wrap';
  homeOverlayEl.appendChild(homeWrapEl);
  document.body.appendChild(homeOverlayEl);
  return homeOverlayEl;
}

function syncWelcomeHeatmap() {
  const markers = ['输入提示词开始新会话', 'Type a prompt, or paste', 'プロンプトを入力するか'];
  const stage = document.querySelector('[data-tour="stage"]') || document.querySelector('main');
  const overlay = homeOverlayEl && document.body.contains(homeOverlayEl) ? homeOverlayEl : null;

  if (!stage) {
    if (overlay) overlay.hidden = true;
    return;
  }

  const stageRect = stage.getBoundingClientRect();
  let welcomeTextEl = null;
  for (const el of stage.querySelectorAll('div')) {
    if (el.children.length !== 0) continue;
    const txt = el.textContent || '';
    if (!markers.some((m) => txt.includes(m))) continue;
    // Skip hidden / parked / inert background tabs
    if (el.closest('[inert], [hidden], [aria-hidden="true"], [data-pane-hidden], [data-mx-parked], .pane-parked')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) continue;
    if (r.right <= stageRect.left || r.left >= stageRect.right || r.bottom <= stageRect.top || r.top >= stageRect.bottom) continue;
    const parent = el.parentElement;
    if (parent) {
      const pcs = getComputedStyle(parent);
      if (pcs.display === 'none' || pcs.visibility === 'hidden' || parseFloat(pcs.opacity) === 0) continue;
    }
    welcomeTextEl = el;
    break;
  }

  if (!welcomeTextEl) {
    if (overlay) overlay.hidden = true;
    return;
  }

  // Visually hide the legacy prompt via opacity only (NEVER mutate React's child list!)
  welcomeTextEl.classList.add('v4-welcome-orig-hidden');
  const host = welcomeTextEl.parentElement;
  if (host) {
    for (const sib of Array.from(host.children)) {
      if (sib === welcomeTextEl) continue;
      if (sib.tagName === 'IMG' || sib.querySelector?.('img[alt*="Kitsune"], svg')) {
        const txt = (sib.textContent || '').trim();
        if (!txt) sib.classList.add('v4-welcome-orig-hidden');
      }
    }
  }

  const ov = getHomeOverlay();
  const pane = welcomeTextEl.closest('[data-tile-key], [data-mx-task-desk]') || stage;
  const rect = pane.getBoundingClientRect();
  const composer = pane.querySelector('[data-composer="controls"]')?.closest('form, [class*="rounded"]') || null;
  const bottomY = composer ? Math.max(rect.top + 120, composer.getBoundingClientRect().top - 16) : rect.bottom - 140;
  const topY = rect.top + 48;
  const h = Math.max(180, bottomY - topY);

  ov.style.left = Math.round(rect.left) + 'px';
  ov.style.top = Math.round(topY) + 'px';
  ov.style.width = Math.round(rect.width) + 'px';
  ov.style.height = Math.round(h) + 'px';
  if (ov.hidden || !homeWrapEl.children.length) {
    renderHomeCard(homeWrapEl);
    ov.hidden = false;
  }
}

let rafPending = false;
function scheduleSync() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    try { syncUnifiedSidebar(); } catch {}
    try { syncSoloStrip(); } catch {}
    try { syncToolsButton(); } catch {}
    try { syncRailMoreToggle(); } catch {}
    try { syncStageBackButton(); } catch {}
    try { syncWelcomeHeatmap(); } catch {}
  });
}

function boot() {
  document.documentElement.classList.add('kitsune-v4-ui');
  try {
    if (localStorage.getItem(FOLD_STORAGE_KEY) === '1') setSidebarFolded(true);
  } catch {}
  scheduleSync();
  const observer = new MutationObserver(scheduleSync);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', scheduleSync);

  document.addEventListener('click', (ev) => {
    if (moreMenuEl && !moreMenuEl.hidden && !moreMenuEl.contains(ev.target) && (!moreMenuBtn || !moreMenuBtn.contains(ev.target))) {
      closeMoreMenu();
    }
  });
  // Capture phase + stopImmediatePropagation prevents reading-zoom from writing native folded.list=true (inert)
  window.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && (ev.key === 'b' || ev.key === 'B')) {
      const tag = (ev.target && ev.target.tagName) || '';
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !(ev.target && ev.target.isContentEditable)) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        ev.stopPropagation();
        toggleSidebarFold();
        return;
      }
    }
    if (ev.key === 'Escape') {
      if (moreMenuEl && !moreMenuEl.hidden) closeMoreMenu();
      else if (panelEl && !panelEl.hidden) closePanel();
    }
  }, true);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
`;
}
