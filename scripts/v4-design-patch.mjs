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
  'panel-left-close': 'sidebar-simple',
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

/* 1. V4 Component Tokens derived from main's authentic default Light (paper) & Dark (graphite) themes,
      plus built-in Satin-Gold themes (ivory-gold / obsidian-gold) and preset harmonization */
:root {
  --th-fg-1: var(--th-fg);
  --th-warn-fg: #1b1b1b;
  --th-err-fg: #ffffff;
  --v4-shell: var(--mx-canvas, var(--surface-1));
  --v4-canvas: var(--mx-panel, var(--surface-0));
  --v4-inset: #f5f5f6;
  --v4-elev: var(--surface-elev);
  --v4-on: var(--surface-3);
  --v4-line: var(--edge-subtle);
  --v4-line-2: var(--edge-default);
  --v4-ink: var(--th-fg);
  --v4-ink-2: var(--th-fg-2);
  --v4-ink-3: var(--th-fg-4);
  --v4-clay: var(--brand-cta-ink);
  --v4-clay-fill: var(--brand-cta);
  --v4-clay-ink: var(--brand-cta-fg);
  --v4-sel: var(--brand-sel);
  --v4-sel-h: var(--brand-sel-h);
  --v4-sel-deep: var(--brand-sel-deep);
  --v4-sel-deep-h: var(--brand-sel-deep-h);
  --v4-good: var(--th-ok);
  --v4-bad: var(--th-err);
  --v4-slash-ink: #245aa3;
  --v4-slash-tint: #2b6cc4;
  --v4-slash-bg-op: 0.14;
  --v4-slash-bd-op: 0.28;
  --v4-git-dirty: #945b0a;
  --v4-git-dirty-dot: #b8730e;
  --v4-scrim: var(--th-overlay);
  --v4-pop: var(--mx-shadow-float);
  --v4-sans: "Inter Variable", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif;
  --v4-mono: "JetBrains Mono Variable", "JetBrains Mono", Consolas, "Noto Sans CJK SC", monospace;
}

/* Keep ONLY V4 layout dimensions on messenger shell — preserve main's authentic Light & Dark colors */
html[data-shell="messenger"],
html[data-shell="messenger"]:not([data-theme="dark"]),
html[data-shell="messenger"][data-theme="dark"] {
  --mx-list-w: 276px;
  --mx-side-w: 400px;
  --mx-rail-w: 56px;
  --tile-head-h: 36px;
  --mx-panel-shadow: none;
}

[data-theme="dark"],
[data-theme=dark] {
  --th-warn-fg: #1b1b1b;
  --th-err-fg: #1b1b1b;
  --v4-inset: #2a2a2a;
  --v4-slash-ink: #8ab8ea;
  --v4-slash-tint: #4f8cd6;
  --v4-slash-bg-op: 0.18;
  --v4-slash-bd-op: 0.32;
  --v4-git-dirty: #dfb05c;
  --v4-git-dirty-dot: #e4b560;
}

/* Built-in V4 harmonization for upstream presets (preserves their native --th-* / --surface-* tokens) */
:root[data-theme-name="solarized-light"] {
  --v4-inset: #f5eeda;
  --v4-on: #e4ddca;
  --v4-clay: #00689f;
  --v4-clay-fill: #268bd2;
  --v4-clay-ink: #fdf6e3;
}
:root[data-theme-name="darcula"] {
  --v4-inset: #303234;
  --v4-on: #3c3f41;
  --v4-clay: #ffad6b;
  --v4-clay-fill: #cc7832;
  --v4-clay-ink: #1e1307;
}
:root[data-theme-name="one-dark"] {
  --v4-inset: #2f343e;
  --v4-on: #3a404c;
  --v4-clay: #7cc0f7;
  --v4-clay-fill: #61afef;
  --v4-clay-ink: #081523;
}
:root[data-theme-name="dracula"] {
  --v4-inset: #2f313f;
  --v4-on: #3c3f52;
  --v4-clay: #caa6ff;
  --v4-clay-fill: #bd93f9;
  --v4-clay-ink: #170f26;
}
:root[data-theme-name="nord"] {
  --v4-inset: #353c4a;
  --v4-on: #434c5e;
  --v4-clay: #9ccbd7;
  --v4-clay-fill: #88c0d0;
  --v4-clay-ink: #0c1a1f;
}
:root[data-theme-name="tokyo-night"] {
  --v4-inset: #222334;
  --v4-on: #2c2f44;
  --v4-clay: #94b6fb;
  --v4-clay-fill: #7aa2f7;
  --v4-clay-ink: #0a1226;
}

/* Built-in Satin-Gold Light Theme: 素玉鎏金 (Ivory Gold / 象牙ゴールド) */
:root[data-theme-name="ivory-gold"] {
  --th-surface: #fdfcfa;
  --th-sidebar: #f4f2ed;
  --surface-0: #fdfcfa;
  --surface-1: #f4f2ed;
  --surface-2: #f6f3ed;
  --surface-3: #ece7dc;
  --surface-elev: #ffffff;
  --th-panel: #f6f3ed;
  --th-panel-h: #ece7dc;
  --th-panel-alt: #f5f2ec;
  --th-inset: #f5f2ec;
  --th-header: #fdfcfae6;
  --th-modal-bg: #fdfcfa;
  --th-dropdown: #ffffff;
  --th-rail: #efece5;
  --th-control-bg: #ffffff;
  --th-control-bg-h: #f6f3ed;
  --th-control-border: rgba(28, 24, 18, 0.16);
  --th-control-border-h: rgba(28, 24, 18, 0.28);
  --th-edge: rgba(28, 24, 18, 0.12);
  --th-edge-h: rgba(28, 24, 18, 0.22);
  --edge-faint: rgba(28, 24, 18, 0.06);
  --edge-subtle: rgba(28, 24, 18, 0.08);
  --edge-default: rgba(28, 24, 18, 0.15);
  --edge-strong: rgba(28, 24, 18, 0.24);
  --th-fg: #1c1a17;
  --th-fg-1: #1c1a17;
  --th-fg-2: #3f3c35;
  --th-fg-3: #524e45;
  --th-fg-4: #5c574d;
  --th-fg-5: #746f64;
  --th-fg-faint: #8e887c;
  --th-fg-6: rgba(28, 26, 23, 0.34);
  --composer-ink-body: #1c1a17;
  --composer-ink-agent: #3f3c35;
  --composer-ink-effort: #3f3c35;
  --composer-ink-attach: #524e45;
  --composer-ink-quiet: #746f64;
  --accent: #8f6922;
  --accent-text: #7c5a1a;
  --accent-fg: #ffffff;
  --accent-dim: rgba(143, 105, 34, 0.55);
  --th-primary: #8f6922;
  --th-primary-h: #7a581a;
  --th-primary-fg: #ffffff;
  --brand-cta: #8f6922;
  --brand-cta-ink: #7c5a1a;
  --brand-cta-fg: #ffffff;
  --brand-cta-grad: linear-gradient(to bottom, #9c7428, #8f6922);
  --brand-cta-grad-h: linear-gradient(to bottom, #89641f, #7a581a);
  --brand-fill: #8f6922;
  --brand-fill-fg: #ffffff;
  --brand-accent: #8f6922;
  --brand-accent-fg: #ffffff;
  --brand-drag: #8f6922;
  --brand-glow-a: rgba(143, 105, 34, 0.28);
  --brand-glow-b: rgba(143, 105, 34, 0.14);
  --brand-sel: rgba(143, 105, 34, 0.09);
  --brand-sel-h: rgba(143, 105, 34, 0.14);
  --brand-sel-deep: rgba(143, 105, 34, 0.12);
  --brand-sel-deep-h: rgba(143, 105, 34, 0.18);
  --brand-sel-ink: #1c1a17;
  --focus-line: #8f6922;
  --focus-ring: rgba(143, 105, 34, 0.32);
  --focus-wash: rgba(143, 105, 34, 0.12);
  --layer-hover: rgba(28, 26, 23, 0.055);
  --layer-selected: #efeae0;
  --layer-selected-h: #e7e0d2;
  --layer-active: #e3dac8;
  --th-selected-bg: #efeae0;
  --th-selected-bg-h: #e7e0d2;
  --pane-bg: #fdfcfa;
  --tab-strip: #efece5;
  --th-ok: #217a4d;
  --th-ok-fg: #ffffff;
  --th-warn: #9c6d14;
  --th-warn-fg: #ffffff;
  --th-err: #b83a32;
  --th-err-fg: #ffffff;
  --th-info: #2563c2;
  --term-bg: #fdfcfa;
  --term-fg: #2a2722;
  --term-cursor: #8f6922;
  --term-cursor-accent: #fdfcfa;
  --term-selection: rgba(143, 105, 34, 0.24);
  --syn-keyword: #8f6922;
  --syn-string: #217a4d;
  --syn-number: #9c6d14;
  --syn-comment: #746f64;
  --syn-func: #2563c2;
  --syn-type: #7c5a1a;
  --syn-meta: #5c574d;
  --v4-shell: #f4f2ed;
  --v4-canvas: #fdfcfa;
  --v4-inset: #f5f2ec;
  --v4-elev: #ffffff;
  --v4-on: #ebe6db;
  --v4-line: rgba(28, 24, 18, 0.08);
  --v4-line-2: rgba(28, 24, 18, 0.15);
  --v4-ink: #1c1a17;
  --v4-ink-2: #4f4b43;
  --v4-ink-3: #706b60;
  --v4-clay: #7c5a1a;
  --v4-clay-fill: #8f6922;
  --v4-clay-ink: #ffffff;
  --v4-sel: rgba(143, 105, 34, 0.09);
  --v4-sel-h: rgba(143, 105, 34, 0.14);
  --v4-sel-deep: #eee8da;
  --v4-sel-deep-h: #e6decb;
  --v4-good: #217a4d;
  --v4-bad: #b83a32;
}

/* Built-in Satin-Gold Dark Theme: 墨玉鎏金 (Obsidian Gold / 黒曜ゴールド) */
:root[data-theme-name="obsidian-gold"] {
  --th-surface: #151619;
  --th-sidebar: #0e0f11;
  --surface-0: #151619;
  --surface-1: #0e0f11;
  --surface-2: #1c1d21;
  --surface-3: #25262b;
  --surface-elev: #222328;
  --th-panel: #1c1d21;
  --th-panel-h: #25262b;
  --th-panel-alt: #191a1e;
  --th-inset: #1c1d21;
  --th-header: #151619cc;
  --th-modal-bg: #18191d;
  --th-dropdown: #222328;
  --th-rail: #0b0c0e;
  --th-control-bg: #1c1d21;
  --th-control-bg-h: #25262b;
  --th-control-border: rgba(245, 232, 200, 0.15);
  --th-control-border-h: rgba(245, 232, 200, 0.26);
  --th-edge: rgba(245, 232, 200, 0.10);
  --th-edge-h: rgba(245, 232, 200, 0.20);
  --edge-faint: rgba(245, 232, 200, 0.06);
  --edge-subtle: rgba(245, 232, 200, 0.08);
  --edge-default: rgba(245, 232, 200, 0.15);
  --edge-strong: rgba(245, 232, 200, 0.24);
  --th-fg: #f0eee9;
  --th-fg-1: #f0eee9;
  --th-fg-2: #c9c5bc;
  --th-fg-3: #b3afa6;
  --th-fg-4: #a6a29a;
  --th-fg-5: #848078;
  --th-fg-faint: #6a6760;
  --th-fg-6: rgba(240, 238, 233, 0.30);
  --composer-ink-body: #f0eee9;
  --composer-ink-agent: #c9c5bc;
  --composer-ink-effort: #c9c5bc;
  --composer-ink-attach: #b3afa6;
  --composer-ink-quiet: #848078;
  --accent: #cfa660;
  --accent-text: #e2be7d;
  --accent-fg: #14110a;
  --accent-dim: rgba(207, 166, 96, 0.55);
  --th-primary: #cfa660;
  --th-primary-h: #deb874;
  --th-primary-fg: #14110a;
  --brand-cta: #cfa660;
  --brand-cta-ink: #e2be7d;
  --brand-cta-fg: #14110a;
  --brand-cta-grad: linear-gradient(to bottom, #dab26d, #cfa660);
  --brand-cta-grad-h: linear-gradient(to bottom, #e2be7d, #deb874);
  --brand-fill: #cfa660;
  --brand-fill-fg: #14110a;
  --brand-accent: #cfa660;
  --brand-accent-fg: #14110a;
  --brand-drag: #cfa660;
  --brand-glow-a: rgba(207, 166, 96, 0.32);
  --brand-glow-b: rgba(207, 166, 96, 0.16);
  --brand-sel: rgba(207, 166, 96, 0.12);
  --brand-sel-h: rgba(207, 166, 96, 0.18);
  --brand-sel-deep: rgba(207, 166, 96, 0.16);
  --brand-sel-deep-h: rgba(207, 166, 96, 0.23);
  --brand-sel-ink: #f0eee9;
  --focus-line: #cfa660;
  --focus-ring: rgba(207, 166, 96, 0.36);
  --focus-wash: rgba(207, 166, 96, 0.16);
  --layer-hover: rgba(245, 232, 200, 0.06);
  --layer-selected: #23211b;
  --layer-selected-h: #2b2820;
  --layer-active: #322e24;
  --th-selected-bg: #23211b;
  --th-selected-bg-h: #2b2820;
  --pane-bg: #151619;
  --tab-strip: #1c1d21;
  --th-ok: #63c494;
  --th-ok-fg: #0f1813;
  --th-warn: #e2b45d;
  --th-warn-fg: #1a150b;
  --th-err: #e87d78;
  --th-err-fg: #1b1111;
  --th-info: #7db2f0;
  --term-bg: #151619;
  --term-fg: #e5e2db;
  --term-cursor: #cfa660;
  --term-cursor-accent: #151619;
  --term-selection: rgba(207, 166, 96, 0.26);
  --syn-keyword: #cfa660;
  --syn-string: #63c494;
  --syn-number: #e2b45d;
  --syn-comment: #848078;
  --syn-func: #7db2f0;
  --syn-type: #e2be7d;
  --syn-meta: #a6a29a;
  --v4-shell: #0e0f11;
  --v4-canvas: #151619;
  --v4-inset: #1c1d21;
  --v4-elev: #222328;
  --v4-on: #25262b;
  --v4-line: rgba(245, 232, 200, 0.08);
  --v4-line-2: rgba(245, 232, 200, 0.15);
  --v4-ink: #f0eee9;
  --v4-ink-2: #c4c0b7;
  --v4-ink-3: #8c8880;
  --v4-clay: #e2be7d;
  --v4-clay-fill: #cfa660;
  --v4-clay-ink: #14110a;
  --v4-sel: rgba(207, 166, 96, 0.12);
  --v4-sel-h: rgba(207, 166, 96, 0.18);
  --v4-sel-deep: #232019;
  --v4-sel-deep-h: #2b271e;
  --v4-good: #63c494;
  --v4-bad: #e87d78;
}

/* Messenger shell + rail/column warm-gold harmonization for built-in Satin-Gold themes */
html[data-shell="messenger"][data-theme-name="ivory-gold"],
html[data-shell="messenger"][data-theme-name="obsidian-gold"] {
  --mx-canvas: var(--surface-1);
  --mx-panel: var(--surface-0);
  --mx-hairline: var(--edge-subtle);
  --mx-badge: var(--brand-cta);
  --mx-tab-on: var(--brand-cta);
  --mx-ink: var(--th-primary);
  --mx-ink-fg: var(--th-primary-fg);
  --mx-row-on: var(--th-selected-bg);
  --mx-field: var(--surface-2);
  --mx-ok: var(--th-ok);
  --mx-danger: var(--th-err);
}
html[data-shell="messenger"][data-theme-name="ivory-gold"] .mx-rail,
html[data-shell="messenger"][data-theme-name="obsidian-gold"] .mx-rail {
  --mx-rail-bg: var(--th-rail, var(--surface-1));
  --mx-rail-hover: var(--layer-hover);
  --mx-rail-on: var(--th-selected-bg);
}
html[data-shell="messenger"][data-theme-name="ivory-gold"] .mx-col,
html[data-shell="messenger"][data-theme-name="obsidian-gold"] .mx-col {
  --mx-col-bg: var(--surface-1);
  --mx-col-hover: var(--layer-hover);
  --mx-col-on-hover: var(--th-selected-bg-h);
}

/* Preserve obsidian-gold text ladder inside sidebar/topbar/dock (overrides base dark warm-beige descendant rule) */
[data-theme="dark"][data-theme-name="obsidian-gold"] :where([data-sidebar-column],[data-app-topbar],[data-dock-column]:not([data-dock-reading])) {
  --th-fg: #f0eee9;
  --th-fg-1: #f0eee9;
  --th-fg-2: #c9c5bc;
  --th-fg-3: #b3afa6;
  --th-fg-4: #a6a29a;
  --th-fg-5: #848078;
  --th-fg-faint: #6a6760;
}

/* Bridge custom JSON themes (.kitsune-data/home/themes/*.json) into V4 tokens without overriding explicit JSON --v4-* overrides */
:root:where([data-theme-name]:not([data-theme-name="paper"]):not([data-theme-name="solarized-light"]):not([data-theme-name="ivory-gold"]):not([data-theme-name="graphite"]):not([data-theme-name="darcula"]):not([data-theme-name="one-dark"]):not([data-theme-name="dracula"]):not([data-theme-name="nord"]):not([data-theme-name="tokyo-night"]):not([data-theme-name="obsidian-gold"])) {
  --v4-shell: var(--surface-1);
  --v4-canvas: var(--surface-0);
  --v4-inset: var(--surface-2);
  --v4-elev: var(--surface-elev);
  --v4-on: var(--surface-3);
  --v4-ink: var(--th-fg);
  --v4-ink-2: var(--th-fg-2);
  --v4-ink-3: var(--th-fg-3);
  --v4-ink-4: var(--th-fg-4);
  --v4-clay: var(--accent-text);
  --v4-clay-fill: var(--accent);
  --v4-clay-ink: var(--accent-fg);
  --v4-line: color-mix(in srgb, var(--th-fg) 9%, transparent);
  --v4-line-2: color-mix(in srgb, var(--th-fg) 16%, transparent);
  --v4-sel: color-mix(in srgb, var(--accent) 12%, transparent);
  --v4-sel-h: color-mix(in srgb, var(--accent) 18%, transparent);
  --v4-sel-deep: color-mix(in srgb, var(--accent) 15%, transparent);
  --v4-sel-deep-h: color-mix(in srgb, var(--accent) 22%, transparent);
}

/* Refined Settings navigation active pill (replaces high-glare inverted bg-fg slab) */
[data-settings-page][aria-current]:not([aria-current="false"]) {
  background: var(--v4-sel-deep, var(--v4-on)) !important;
  color: var(--v4-ink) !important;
  box-shadow: inset 0 0 0 1px var(--v4-line-2);
}

/* 1b. Hard Contrast Safety Guards (fix hardcoded #fff / text-white on light-in-dark theme controls) */
.lite-btn-switch,
.mx-rail-hint-ok,
.mx-side-rail .mx-talk-count,
.mx-side-rail .mx-setup-count,
.mx-auto-save,
.mx-top-talk-count,
.mx-wsp-editor-btn.is-primary,
.mx-tr-swipe-act.is-snooze,
.mx-bar-done {
  color: var(--brand-cta-fg, var(--th-primary-fg, #ffffff)) !important;
}
.mx-docs-card.is-picked .mx-docs-cover:after {
  color: var(--th-primary-fg, #ffffff) !important;
}
.mx-docs-pswitch-track.is-on .mx-docs-pswitch-knob {
  background: var(--brand-cta-fg, var(--th-primary-fg, #ffffff)) !important;
}
.mx-tr-badge.is-p0,
.mx-tr-btn.is-danger,
.mx-tr-dock-btn.is-danger,
.mx-btn-danger {
  color: var(--th-err-fg, #ffffff) !important;
}
.bg-\\[var\\(--brand-cta\\)\\].text-white {
  color: var(--brand-cta-fg, var(--th-primary-fg, #ffffff)) !important;
}
.bg-\\[var\\(--accent\\)\\].text-white,
.bg-\\[var\\(--th-accent\\)\\].text-white {
  color: var(--accent-fg, var(--th-primary-fg, #ffffff)) !important;
}
.bg-\\[var\\(--th-ok\\)\\].text-white {
  color: var(--th-ok-fg, #ffffff) !important;
}
.bg-\\[var\\(--th-warn\\)\\].text-white {
  color: var(--th-warn-fg, #ffffff) !important;
}
.bg-\\[var\\(--th-err\\)\\].text-white {
  color: var(--th-err-fg, #ffffff) !important;
}
[style*="var(--th-primary)"].text-white {
  color: var(--th-primary-fg, #ffffff) !important;
}
[style*="var(--th-warn)"].text-white {
  color: var(--th-warn-fg, #ffffff) !important;
}

/* 1c. Soft Blue Slash Command Chips (/swarm, pinned skills, sent-message /cmd) */
[data-slash-chip],
[data-composer="skill-pins"] [data-slash-chip] {
  background: color-mix(in srgb, var(--v4-slash-tint) 14%, transparent) !important;
  color: var(--v4-slash-ink) !important;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--v4-slash-tint) 28%, transparent);
}
[data-theme="dark"] [data-slash-chip],
[data-theme="dark"] [data-composer="skill-pins"] [data-slash-chip] {
  background: color-mix(in srgb, var(--v4-slash-tint) 18%, transparent) !important;
  color: var(--v4-slash-ink) !important;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--v4-slash-tint) 32%, transparent);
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

/* 5. Native Three-Column Frame (.mx-rail + .mx-col + .mx-stage) preserving main & theme tokens */
.mx-rail-mark svg.v4-i {
  width: 20px;
  height: 20px;
}

.mx-col,
html[data-shell="messenger"] .mx-col,
html[data-shell="messenger"][data-theme="dark"] .mx-col {
  width: var(--mx-list-w, 276px);
}
.mx-col .mx-search,
html[data-shell="messenger"] .mx-col .mx-search,
html[data-shell="messenger"][data-theme="dark"] .mx-col .mx-search {
  border-radius: 8px;
  background: var(--v4-inset);
  border: 1px solid var(--v4-line);
  color: var(--v4-ink-3);
}
.mx-col .mx-search input {
  min-width: 0;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mx-col .mx-search input::placeholder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mx-col .mx-search:hover,
html[data-shell="messenger"][data-theme="dark"] .mx-col .mx-search:hover {
  background: var(--v4-inset);
  border-color: var(--v4-line-2);
}
.mx-col .mx-search:focus-within,
html[data-shell="messenger"][data-theme="dark"] .mx-col .mx-search:focus-within {
  background: var(--v4-canvas);
  border-color: var(--v4-clay-fill);
  box-shadow: 0 0 0 3px var(--focus-wash);
}
.mx-col .wl-sidebar {
  flex: 1 1 0%;
  min-height: 0;
  width: 100%;
  max-width: 100%;
  overflow: hidden;
  background: transparent;
  border: 0;
  margin-top: 0;
  padding-top: 0;
  box-sizing: border-box;
}
.mx-col .wl-sidebar .wl-search {
  border-radius: 8px;
  background: var(--v4-inset);
  border: 1px solid var(--v4-line);
}
.mx-col [data-mx-list-scroll] {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}

.mx-stage,
[data-tour="stage"] {
  margin: 8px 8px 8px 0 !important;
  border-radius: 10px !important;
  border: 1px solid var(--v4-line) !important;
  background: var(--mx-panel, var(--v4-canvas)) !important;
  box-shadow: none !important;
  overflow: hidden !important;
}
.mx-col[data-folded] ~ .mx-stage,
.mx-col[data-mx-peek] ~ .mx-stage {
  margin-left: 8px !important;
}
.mx-side:not([data-folded]) {
  margin: 8px 8px 8px 0 !important;
  border-radius: 10px;
  border: 1px solid var(--v4-line);
  box-shadow: none;
}
.mx-side[data-folded] {
  margin: 0 !important;
  border: 0 !important;
  width: 0 !important;
}
.mx-conv {
  background: var(--mx-panel, var(--v4-canvas));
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

/* Low-intrusion unfold button in solo-strip (visible only while .mx-col[data-folded]) */
[data-v4-unfold-col] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  width: 26px;
  height: 26px;
  margin: 0 4px 0 6px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--v4-ink-2);
  opacity: 1 !important;
  cursor: pointer;
  flex: none;
  -webkit-app-region: no-drag;
  transition: background-color 0.14s ease, color 0.14s ease;
}
[data-v4-unfold-col]:hover {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
[data-v4-unfold-col][hidden] {
  display: none !important;
}
[data-v4-unfold-col] svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
  flex: none;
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
/* Semantic Amber for Dirty Git Diff Pill (• ⑂ repo · branch N) while keeping clean state neutral */
[data-composer="session-checkouts"],
[data-session-checkouts-popover] {
  --accent: var(--v4-git-dirty);
}
.kitsune-foot-left [data-composer="session-checkouts"] > button[data-latest] {
  border-color: color-mix(in srgb, var(--v4-git-dirty) 34%, var(--v4-line));
  background: color-mix(in srgb, var(--v4-git-dirty) 9%, transparent);
  color: var(--v4-ink);
}
.kitsune-foot-left [data-composer="session-checkouts"] > button[data-latest]:hover {
  border-color: color-mix(in srgb, var(--v4-git-dirty) 52%, var(--v4-line-2));
  background: color-mix(in srgb, var(--v4-git-dirty) 14%, transparent);
  color: var(--v4-ink);
}
[data-composer="session-checkouts"] > button[data-latest] > span.rounded-full,
[data-session-checkouts-group="latest"] span.rounded-full {
  background: var(--v4-git-dirty-dot) !important;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--v4-git-dirty-dot) 18%, transparent);
}
[data-composer="session-checkouts"] > button[data-latest] > span.tabular-nums:last-child,
[data-session-checkouts-popover] [data-session-checkout][data-latest] span.tabular-nums {
  color: var(--v4-git-dirty) !important;
  font-weight: 600;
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
  padding-right: 408px;
}

/* V4 Responsive Breakpoints (mirrors docs/ui-preview/v4/html/design.css) */
@media (max-width: 1099px) {
  html[data-v4-tools-open="true"] .mx-desk {
    padding-right: 388px;
  }
  html[data-v4-tools-open="true"] .mx-col {
    display: none !important;
  }
  html[data-v4-tools-open="true"] .mx-stage {
    margin-left: 8px !important;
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

/* Native .mx-side drawer close button (artifacts / files / memory / git) */
.mx-wsart-head {
  padding: 8px 8px 6px 14px !important;
  min-height: 36px;
}
.mx-wsart-head [data-mx-side-close],
.mx-ws-x-head [data-mx-side-close] {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--v4-ink-2);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.mx-wsart-head [data-mx-side-close] {
  margin-left: auto;
}
.mx-wsart-head [data-mx-side-close]:hover,
.mx-ws-x-head [data-mx-side-close]:hover {
  background: var(--layer-hover);
  color: var(--v4-ink);
}
.mx-wsart-head [data-mx-side-close] svg,
.mx-ws-x-head [data-mx-side-close] svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
}

/* 9. Top-Right Tools Toggle Button & Docked 400px V4 Tools Panel */
[data-glide-trail]:has(> [data-v4-tools-toggle]) {
  gap: 4px !important;
  align-items: center !important;
}
[data-glide-trail]:has(> [data-v4-tools-toggle]) > [data-testid="pane-more"] {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
[data-v4-tools-toggle] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  width: 26px;
  height: 26px;
  margin: 0;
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
  width: 15px;
  height: 15px;
  fill: currentColor;
  flex: none;
}

.v4-tools-panel {
  position: fixed;
  top: calc(env(titlebar-area-height, 0px) + 8px);
  right: 8px;
  bottom: 8px;
  width: 400px;
  max-width: calc(100vw - 16px);
  z-index: 45;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--v4-line);
  border-radius: 10px;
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
    width: calc(100vw - 16px);
  }
}
.v4-tools-hd {
  height: var(--tile-head-h, 36px);
  min-height: var(--tile-head-h, 36px);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--v4-line);
  flex: none;
  -webkit-app-region: no-drag;
}
.v4-tools-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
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
  width: 15px;
  height: 15px;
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
.v4-tools-row-badge {
  margin-left: auto;
  max-width: 140px;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--v4-inset);
  border: 1px solid var(--v4-line);
  font-family: var(--v4-mono);
  font-size: 11px;
  color: var(--v4-ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: none;
}
.v4-tools-empty {
  padding: 24px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--v4-ink-3);
}

/* 10. Clean Composer Toolbar Polish (matches main-light.html) */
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
 *  - Show only unpinned places (`x`) in the native More menu (`yP`) in `HP()`.
 *  - Replace `liteSettingsGlyph` with Phosphor `gear-six.svg`.
 *  - Roll back any legacy V4 Back button in `dD` extensions lent stage now that `.mx-rail` is visible.
 */
export function patchV4DesktopApp(s, f, { patchOnce, stats, rootDir }) {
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
  // Show only unpinned places (`x`) in native More menu (`yP`) inside `HP()`
  s = patchOnce(s, f, {
    label: 'V4: pass unpinned places (x) to More popover (yP) in HP()',
    find: 't.jsx(yP,{anchor:w?k:null,open:w,onClose:()=>N(!1),places:h,onGo:M=>{N(!1),a(M.id,"more")}}),',
    replace:
      't.jsx(yP,{anchor:w?k:null,open:w,onClose:()=>N(!1),places:x,/*kitsune-more-unpinned-only*/onGo:M=>{N(!1),a(M.id,"more")}}),',
    already: '/*kitsune-more-unpinned-only*/',
  });
  // Replace bottom rail settings icon (`liteSettingsGlyph`) with Phosphor gear-six.svg
  const gearPath = rootDir ? loadV4IconPath(rootDir, 'gear-six') : null;
  if (gearPath) {
    const origSettingsGlyph =
      'function liteSettingsGlyph(){return t.jsxs("svg",{width:"18",height:"18",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"1.8",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:[t.jsx("circle",{cx:"12",cy:"12",r:"3"}),t.jsx("path",{d:"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"})]})}';
    const newSettingsGlyph = `/*kitsune-v4-settings-glyph-v1*/function liteSettingsGlyph(){return t.jsx("svg",{width:"20",height:"20",viewBox:"0 0 256 256",fill:"currentColor",stroke:"none","aria-hidden":"true",children:t.jsx("path",{d:${JSON.stringify(gearPath)}})})}`;
    s = patchOnce(s, f, {
      label: 'V4: replace liteSettingsGlyph with Phosphor gear-six.svg',
      find: origSettingsGlyph,
      replace: newSettingsGlyph,
      already: '/*kitsune-v4-settings-glyph-v1*/',
    });
  }
  // Idempotent rollback of legacy V4 Back button in extensions lent stage (dD)
  const legacyExtBack =
    'children:t.jsxs("div",{className:"v4-lent-head-row",children:[t.jsx("button",{type:"button",className:"v4-ext-back no-drag",onClick:()=>V.getState().setTab("tasks"),"data-v4-ext-back":"",children:"← 返回"}),t.jsx("h2",{className:"mx-col-title",children:s("m.tab.extensions")})]})';
  const nativeExtHead = 'children:t.jsx("h2",{className:"mx-col-title",children:s("m.tab.extensions")})';
  if (s.includes(legacyExtBack)) {
    s = s.replace(legacyExtBack, nativeExtHead);
    if (stats) stats.applied += 1;
  } else if (s.includes(nativeExtHead)) {
    if (stats) stats.already += 1;
  }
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
  // Localized built-in theme labels in Cq (compact menu), Eq (Settings Appearance grid), Iq (built-in map + slotted banner), & Search aliases
  s = patchOnce(s, f, {
    label: 'V4: support localized label prop in Cq compact theme card',
    find: 'function Cq({def:e,selected:n,inUse:s,inUseLabel:a,onClick:o,onDelete:r,deleteLabel:i}){return t.jsxs("div",{className:"group relative flex min-w-0",children:[t.jsxs("button",{type:"button",onClick:o,"aria-pressed":n,title:r?e.label:void 0,className:P("flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[var(--dur-1)]",n?"bg-[var(--th-selected-bg)]":"hover:bg-[var(--surface-3)]"),children:[t.jsx(N1,{swatch:e.swatch}),t.jsx("span",{className:P("min-w-0 flex-1 truncate text-[11px]",n?"text-fg-2 font-medium":"text-fg-4"),children:e.label}),',
    replace:
      '/*kitsune-theme-label-cq-v1*/function Cq({def:e,label:lb,selected:n,inUse:s,inUseLabel:a,onClick:o,onDelete:r,deleteLabel:i}){const _lbl=lb??e.label;return t.jsxs("div",{className:"group relative flex min-w-0",children:[t.jsxs("button",{type:"button",onClick:o,"aria-pressed":n,title:r?_lbl:void 0,className:P("flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[var(--dur-1)]",n?"bg-[var(--th-selected-bg)]":"hover:bg-[var(--surface-3)]"),children:[t.jsx(N1,{swatch:e.swatch}),t.jsx("span",{className:P("min-w-0 flex-1 truncate text-[11px]",n?"text-fg-2 font-medium":"text-fg-4"),children:_lbl}),',
    already: '/*kitsune-theme-label-cq-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: support localized label prop in Eq Settings theme card',
    find: 'function Eq({def:e,selected:n,inUse:s,inUseLabel:a,onClick:o,onDelete:r,deleteLabel:i}){const{bg:l,chrome:c,fg:d,accent:p}=e.swatch;return t.jsxs("div",{className:"group relative min-w-0",children:[t.jsxs("button",{type:"button",onClick:o,"aria-pressed":n,title:e.label,className:"tap block w-full text-left","data-theme-card":e.id,children:[t.jsxs("span",{"aria-hidden":"true",className:"relative block h-[46px] overflow-hidden rounded-lg transition-shadow duration-[var(--dur-1)]",style:{background:l,boxShadow:n?"0 0 0 2px var(--focus-line)":"inset 0 0 0 1px rgba(128,128,128,0.35)"},children:[t.jsx("span",{className:"absolute inset-y-0 left-0 w-[27%]",style:{background:c}}),t.jsx("span",{className:"absolute left-[35%] top-[13px] h-[3px] w-[42%] rounded-full",style:{background:d,opacity:.8}}),t.jsx("span",{className:"absolute left-[35%] top-[21px] h-[3px] w-[28%] rounded-full",style:{background:d,opacity:.4}}),t.jsx("span",{className:"absolute bottom-[7px] right-[8px] h-[6px] w-[14px] rounded-[3px]",style:{background:p}})]}),t.jsxs("span",{className:"mt-1.5 flex min-w-0 items-center justify-center gap-1.5",children:[t.jsx("span",{className:P("truncate text-[12px]",n?"font-semibold text-fg":"text-fg-4"),children:e.label}),',
    replace:
      '/*kitsune-theme-label-eq-v1*/function Eq({def:e,label:lb,selected:n,inUse:s,inUseLabel:a,onClick:o,onDelete:r,deleteLabel:i}){const _lbl=lb??e.label,{bg:l,chrome:c,fg:d,accent:p}=e.swatch;return t.jsxs("div",{className:"group relative min-w-0",children:[t.jsxs("button",{type:"button",onClick:o,"aria-pressed":n,title:_lbl,className:"tap block w-full text-left","data-theme-card":e.id,children:[t.jsxs("span",{"aria-hidden":"true",className:"relative block h-[46px] overflow-hidden rounded-lg transition-shadow duration-[var(--dur-1)]",style:{background:l,boxShadow:n?"0 0 0 2px var(--focus-line)":"inset 0 0 0 1px rgba(128,128,128,0.35)"},children:[t.jsx("span",{className:"absolute inset-y-0 left-0 w-[27%]",style:{background:c}}),t.jsx("span",{className:"absolute left-[35%] top-[13px] h-[3px] w-[42%] rounded-full",style:{background:d,opacity:.8}}),t.jsx("span",{className:"absolute left-[35%] top-[21px] h-[3px] w-[28%] rounded-full",style:{background:d,opacity:.4}}),t.jsx("span",{className:"absolute bottom-[7px] right-[8px] h-[6px] w-[14px] rounded-[3px]",style:{background:p}})]}),t.jsxs("span",{className:"mt-1.5 flex min-w-0 items-center justify-center gap-1.5",children:[t.jsx("span",{className:P("truncate text-[12px]",n?"font-semibold text-fg":"text-fg-4"),children:_lbl}),',
    already: '/*kitsune-theme-label-eq-v1*/',
  });
  s = patchOnce(s, f, {
    label: 'V4: pass localized built-in theme label in Iq theme picker grid',
    find: 'GC.filter(L=>L.family===F).map(L=>t.jsx(We,{def:L,...y(L),onClick:()=>S(L)},L.id))',
    replace:
      'GC.filter(L=>L.family===F).map(L=>t.jsx(We,{def:L,label:L.labelKey?e(L.labelKey):L.label,...y(L),onClick:()=>S(L)},L.id))',
    already: 'GC.filter(L=>L.family===F).map(L=>t.jsx(We,{def:L,label:L.labelKey?e(L.labelKey):L.label,',
  });
  s = patchOnce(s, f, {
    label: 'V4: localize theme name in Iq slotted follow-system banner',
    find: 'title:e(`appearance.theme.slotted.${h.family}`).replace("{name}",h.label),children:e(`appearance.theme.slotted.${h.family}`).replace("{name}",h.label)',
    replace:
      'title:e(`appearance.theme.slotted.${h.family}`).replace("{name}",h.labelKey?e(h.labelKey):h.label),children:e(`appearance.theme.slotted.${h.family}`).replace("{name}",h.labelKey?e(h.labelKey):h.label)',
    already: 'replace("{name}",h.labelKey?e(h.labelKey):h.label)',
  });
  s = patchOnce(s, f, {
    label: 'V4: add ivory-gold & obsidian-gold aliases to EN/ZH appearance.theme search index',
    find: 'id:"appearance.theme",section:"appearance",titleKey:"appearance.theme",alias:["theme","主题","dark","light","dark mode","深色","浅色","暗色","夜间","配色","皮肤","nord","dracula"]',
    replace:
      'id:"appearance.theme",section:"appearance",titleKey:"appearance.theme",alias:["theme","主题","dark","light","dark mode","深色","浅色","暗色","夜间","配色","皮肤","nord","dracula","素玉鎏金","墨玉鎏金","ivory gold","obsidian gold"]',
    already: '"素玉鎏金","墨玉鎏金","ivory gold","obsidian gold"',
  });
  s = patchOnce(s, f, {
    label: 'V4: add ivory-gold & obsidian-gold aliases to JA appearance.theme search index',
    find: '"appearance.theme":{alias:["テーマ","ダーク","ライト","ダークモード","配色"]}',
    replace:
      '"appearance.theme":{alias:["テーマ","ダーク","ライト","ダークモード","配色","象牙ゴールド","黒曜ゴールド"]}',
    already: '"象牙ゴールド","黒曜ゴールド"',
  });
  return s;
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
 *  - Update U3 Light (paper) & Dark (graphite) swatch cards to softened Graphite Mono
 *  - Color inline composer /cmd SVG chips (S$e / N$e / q5n) & skill/sent-message chips (Oun / t9s) soft blue
 */
export function patchV4TriagePending(s, f, { patchOnce, stats }) {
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

  // Restore main's default Light (paper) & Dark (graphite) swatches AND register built-in ivory-gold & obsidian-gold
  if (patchOnce) {
    s = patchOnce(s, f, {
      label: 'V4: add ivory-gold & obsidian-gold to built-in reserved theme IDs (y2t)',
      find: 'const y2t=["paper","solarized-light","graphite","darcula","one-dark","dracula","nord","tokyo-night"],',
      replace:
        'const y2t=["paper","solarized-light","ivory-gold","graphite","darcula","one-dark","dracula","nord","tokyo-night","obsidian-gold"],',
      already: 'const y2t=["paper","solarized-light","ivory-gold","graphite","darcula","one-dark","dracula","nord","tokyo-night","obsidian-gold"],',
    });
  }
  const swatchUpdates = [
    {
      finds: [
        '{id:"paper",label:"Light",family:"light",swatch:{bg:"#ffffff",chrome:"#f3f4f6",fg:"#141418",accent:"#18181b"}}',
        '{id:"paper",label:"Light",family:"light",swatch:{bg:"#ffffff",chrome:"#f3f4f6",fg:"#181a1f",accent:"#23262d"}}',
      ],
      rep: '{id:"paper",label:"Light",family:"light",swatch:{bg:"#ffffff",chrome:"#f7f7f8",fg:"#000000",accent:"#a65c20"}}',
    },
    {
      finds: [
        '{id:"graphite",label:"Dark",family:"dark",swatch:{bg:"#18181b",chrome:"#111113",fg:"#ededf0",accent:"#dce0e8"}}',
        '{id:"graphite",label:"Dark",family:"dark",swatch:{bg:"#1e2025",chrome:"#17191d",fg:"#d5d8e0",accent:"#b4bcc9"}}',
      ],
      rep: '{id:"graphite",label:"Dark",family:"dark",swatch:{bg:"#1b1b1b",chrome:"#212121",fg:"#ecebe7",accent:"#d97757"}}',
    },
  ];
  for (const { finds, rep } of swatchUpdates) {
    if (s.includes(rep)) {
      stats.already += 1;
    } else {
      const hit = finds.find((needle) => s.includes(needle));
      if (hit) {
        s = s.replace(hit, rep);
        stats.applied += 1;
      }
    }
  }
  if (patchOnce) {
    s = patchOnce(s, f, {
      label: 'V4: register built-in ivory-gold (素玉鎏金) theme card in U3',
      find: '{id:"solarized-light",label:"Solarized",family:"light",swatch:{bg:"#fdf6e3",chrome:"#eee8d5",fg:"#073642",accent:"#268bd2"}},',
      replace:
        '{id:"solarized-light",label:"Solarized",family:"light",swatch:{bg:"#fdf6e3",chrome:"#eee8d5",fg:"#073642",accent:"#268bd2"}},{id:"ivory-gold",label:"Ivory Gold",labelKey:"theme.name.ivory-gold",family:"light",swatch:{bg:"#fdfcfa",chrome:"#f4f2ed",fg:"#1c1a17",accent:"#8f6922"}},',
      already: '{id:"ivory-gold",label:"Ivory Gold",labelKey:"theme.name.ivory-gold",',
    });
    s = patchOnce(s, f, {
      label: 'V4: register built-in obsidian-gold (墨玉鎏金) theme card in U3',
      find: '{id:"tokyo-night",label:"Tokyo Night",family:"dark",swatch:{bg:"#1a1b26",chrome:"#16161e",fg:"#e8ecfc",accent:"#7aa2f7"}}],',
      replace:
        '{id:"tokyo-night",label:"Tokyo Night",family:"dark",swatch:{bg:"#1a1b26",chrome:"#16161e",fg:"#e8ecfc",accent:"#7aa2f7"}},{id:"obsidian-gold",label:"Obsidian Gold",labelKey:"theme.name.obsidian-gold",family:"dark",swatch:{bg:"#151619",chrome:"#0e0f11",fg:"#f0eee9",accent:"#cfa660"}}],',
      already: '{id:"obsidian-gold",label:"Obsidian Gold",labelKey:"theme.name.obsidian-gold",',
    });
    s = patchOnce(s, f, {
      label: 'V4: add EN i18n names for built-in ivory-gold & obsidian-gold',
      find: '"theme.custom.limit":"Up to {n} custom themes."',
      replace:
        '"theme.name.ivory-gold":"Ivory Gold","theme.name.obsidian-gold":"Obsidian Gold","theme.custom.limit":"Up to {n} custom themes."',
      already: '"theme.name.ivory-gold":"Ivory Gold","theme.name.obsidian-gold":"Obsidian Gold"',
    });
    s = patchOnce(s, f, {
      label: 'V4: add ZH i18n names for built-in ivory-gold & obsidian-gold',
      find: '"theme.custom.limit":"最多 {n} 个自定义主题。"',
      replace:
        '"theme.name.ivory-gold":"素玉鎏金","theme.name.obsidian-gold":"墨玉鎏金","theme.custom.limit":"最多 {n} 个自定义主题。"',
      already: '"theme.name.ivory-gold":"素玉鎏金","theme.name.obsidian-gold":"墨玉鎏金"',
    });
    s = patchOnce(s, f, {
      label: 'V4: localize Command Palette theme actions via labelKey',
      find: 'for(const u of mOe())c.push({kind:"action",id:`theme:${u.id}`,label:`${e("palette.theme")}: ${u.label}`,hint:u.id,run:l("theme.name",u.id)});',
      replace:
        'for(const u of mOe())c.push({kind:"action",id:`theme:${u.id}`,label:`${e("palette.theme")}: ${u.labelKey?e(u.labelKey):u.label}`,hint:u.id,run:l("theme.name",u.id)});',
      already: 'label:`${e("palette.theme")}: ${u.labelKey?e(u.labelKey):u.label}`',
    });
  }

  // Soft-blue Composer slash command chip (/swarm) in inline SVG (S$e / N$e / q5n) & DOM pills (Oun / t9s)
  if (patchOnce) {
    s = patchOnce(s, f, {
      label: 'V4: read --v4-slash-* blue tokens in S$e()',
      find: 'function S$e(e){return{ink:e.getPropertyValue("--brand-cta-ink").trim()||"#3b5bdb",tint:e.getPropertyValue("--brand-cta").trim()||"#3b5bdb"}}',
      replace:
        '/*kitsune-v4-slash-chip-v1*/function S$e(e){return{ink:e.getPropertyValue("--brand-cta-ink").trim()||"#3b5bdb",tint:e.getPropertyValue("--brand-cta").trim()||"#3b5bdb",slashInk:e.getPropertyValue("--v4-slash-ink").trim()||e.getPropertyValue("--brand-cta-ink").trim()||"#245aa3",slashTint:e.getPropertyValue("--v4-slash-tint").trim()||e.getPropertyValue("--brand-cta").trim()||"#2b6cc4",slashBgOp:e.getPropertyValue("--v4-slash-bg-op").trim()||"0.18",slashBdOp:e.getPropertyValue("--v4-slash-bd-op").trim()||"0.32"}}',
      already: '/*kitsune-v4-slash-chip-v1*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: destructure slash blue tokens in N$e()',
      find: 'function N$e(e,t,n,s){const a=getComputedStyle(s),{ink:r,tint:i}=S$e(a),',
      replace:
        'function N$e(e,t,n,s){const a=getComputedStyle(s),{ink:r,tint:i,slashInk:si,slashTint:st,slashBgOp:sbo,slashBdOp:sdo}=S$e(a),/*kitsune-v4-slash-nse-v1*/',
      already: '/*kitsune-v4-slash-nse-v1*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: render token slash chip SVG in soft blue with subtle border in N$e()',
      find: 'if(t.kind==="token"){const y=Math.round(d*.94*10)/10,A=Math.round(y*.3),S=rve(Mq(t.label),`500 ${y}px ${l}`,y,v-A*2);b=Sw(`500 ${y}px ${l}`,S,y)+A*2,w=`<svg xmlns="http://www.w3.org/2000/svg" width="${b}" height="${u}" viewBox="0 0 ${b} ${u}">${g}<rect x="0" y="${(u-Math.round(y*1.5))/2}" width="${b}" height="${Math.round(y*1.5)}" rx="${Math.round(y*.3)}" style="fill:${Fo(i)};fill-opacity:0.15"/><text x="${A}" y="${f}" font-family="${Fo(l)}" font-size="${y}" font-weight="500" style="fill:${Fo(r)}">${Fo(S)}</text></svg>`}',
      replace:
        'if(t.kind==="token"){/*kitsune-v4-slash-svg-v1*/const y=Math.round(d*.94*10)/10,A=Math.round(y*.3),S=rve(Mq(t.label),`500 ${y}px ${l}`,y,v-A*2),rh=Math.round(y*1.5),ry=(u-rh)/2;b=Sw(`500 ${y}px ${l}`,S,y)+A*2,w=`<svg xmlns="http://www.w3.org/2000/svg" width="${b}" height="${u}" viewBox="0 0 ${b} ${u}">${g}<rect x="0.5" y="${ry+.5}" width="${Math.max(1,b-1)}" height="${Math.max(1,rh-1)}" rx="${Math.round(y*.3)}" style="fill:${Fo(st)};fill-opacity:${Fo(sbo)};stroke:${Fo(st)};stroke-opacity:${Fo(sdo)};stroke-width:1"/><text x="${A}" y="${f}" font-family="${Fo(l)}" font-size="${y}" font-weight="500" style="fill:${Fo(si)}">${Fo(S)}</text></svg>`}',
      already: '/*kitsune-v4-slash-svg-v1*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: include slash blue tokens in OY/q5n live theme-change cache key',
      find: 'OY.set(x,{word:e,chip:t,px:n,inks:`${r} ${i}`}),x}function q5n(e){const t=e.querySelectorAll("img[data-chip]");if(t.length===0)return;const{ink:n,tint:s}=S$e(getComputedStyle(e)),a=`${n} ${s}`;',
      replace:
        'OY.set(x,{word:e,chip:t,px:n,inks:`${r} ${i} ${si} ${st} ${sbo}`}),x}/*kitsune-v4-slash-q5n-v1*/function q5n(e){const t=e.querySelectorAll("img[data-chip]");if(t.length===0)return;const{ink:n,tint:s,slashInk:si,slashTint:st,slashBgOp:sbo}=S$e(getComputedStyle(e)),a=`${n} ${s} ${si} ${st} ${sbo}`;',
      already: '/*kitsune-v4-slash-q5n-v1*/',
    });
    s = patchOnce(s, f, {
      label: 'V4: tag Oun pinned skill chip with data-slash-chip',
      find: 'function Oun({name:e,store:t,inline:n,title:s,trailing:a,tag:r}){const i=Run(t);return o.jsxs("span",{title:s??(i?`/${e}（${i}）`:r?`/${e} · ${r}`:`/${e}`),',
      replace:
        'function Oun({name:e,store:t,inline:n,title:s,trailing:a,tag:r}){const i=Run(t);return o.jsxs("span",{"data-slash-chip":"",title:s??(i?`/${e}（${i}）`:r?`/${e} · ${r}`:`/${e}`),',
      already: 'function Oun({name:e,store:t,inline:n,title:s,trailing:a,tag:r}){const i=Run(t);return o.jsxs("span",{"data-slash-chip":"",',
    });
    s = patchOnce(s, f, {
      label: 'V4: tag t9s sent-message slash chip with data-slash-chip',
      find: 'function t9s({name:e,inline:t}){return o.jsxs("span",{title:`/${e}`,className:k("inline-flex items-center rounded-md bg-[var(--brand-cta)]/15 font-medium text-[var(--brand-cta-ink)] align-baseline",',
      replace:
        'function t9s({name:e,inline:t}){return o.jsxs("span",{"data-slash-chip":"",title:`/${e}`,className:k("inline-flex items-center rounded-md bg-[var(--brand-cta)]/15 font-medium text-[var(--brand-cta-ink)] align-baseline",',
      already: 'function t9s({name:e,inline:t}){return o.jsxs("span",{"data-slash-chip":"",title:`/${e}`,',
    });
  }

  return s;
}

/**
 * Patch index-BcOibvcg.js (Japanese translations for system.*Hint, config.agentAdvantage*, & built-in gold theme names).
 */
export function patchV4IndexJa(s, f, { patchOnce, stats }) {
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
  if (patchOnce) {
    s = patchOnce(s, f, {
      label: 'V4: add JA i18n names for built-in ivory-gold & obsidian-gold',
      find: '"theme.custom.limit":"カスタムテーマは {n} 個までです。"',
      replace:
        '"theme.name.ivory-gold":"象牙ゴールド","theme.name.obsidian-gold":"黒曜ゴールド","theme.custom.limit":"カスタムテーマは {n} 個までです。"',
      already: '"theme.name.ivory-gold":"象牙ゴールド","theme.name.obsidian-gold":"黒曜ゴールド"',
    });
  }
  return s;
}

/**
 * Patch back-link-CjrrYOzb.js:
 *  - Remove Network & Proxy mode explanatory text (`自动跟随 Windows…` etc.)
 */
export function patchV4BackLink(s, f, { patchOnce, stats }) {
  if (patchOnce) {
    s = patchOnce(s, f, {
      label: 'V4: keep tab strip visible for single-tab panes (restore Q.length?)',
      find: 'children:[Q.length>1?t.jsx("div",{className:"flex h-full min-w-0 flex-1 items-stretch","data-glide-lead":"","data-tab-host":"",children:t.jsx(Wie,{stripId:e.mountKey,',
      replace: 'children:[Q.length?t.jsx("div",{className:"flex h-full min-w-0 flex-1 items-stretch","data-glide-lead":"","data-tab-host":"",children:t.jsx(Wie,{stripId:e.mountKey,',
      already: 'children:[Q.length?t.jsx("div",{className:"flex h-full min-w-0 flex-1 items-stretch","data-glide-lead":"","data-tab-host":"",children:t.jsx(Wie,{stripId:e.mountKey,',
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
 *     placed inside `[data-glide-trail]` directly left of `[data-testid="pane-more"]`,
 *     linked to BOTH `.v4-tools-panel` and native `.mx-side` drawers
 *  2. 400px (380px <1100px) V4 Tools Start Page panel showing ONLY genuinely available tools
 *     (`文件`, `Git` incl. sub-repo session checkouts, `终端`, `浏览器`, `记忆`, `产物`)
 *  3. Low-intrusion `[data-v4-unfold-col]` button in `[data-testid="solo-strip"]` or top-left pane header
 *     shown only while `.mx-col[data-folded]`
 */
export function buildV4RuntimeJs(rootDir) {
  const icon = (name) => loadV4IconPath(rootDir, name) || '';
  const icons = {
    splitH: icon('square-split-horizontal'),
    files: icon('folder-open'),
    git: icon('git-branch'),
    terminal: icon('terminal-window'),
    browser: icon('globe-simple'),
    memory: icon('bookmark-simple'),
    artifacts: icon('package'),
    sidebar: icon('sidebar-simple'),
  };

  return `// Kitsune V4 Runtime Shell Controller (generated by scripts/patch-ui.mjs)
// Self-contained ES module — minimal DOM enhancements without interfering with native React state.
const V4_ICONS = ${JSON.stringify(icons)};

const NO_LIST_TABS = new Set(['extensions', 'apps', 'dispatch']);

function isZh() {
  const lang = (document.documentElement.lang || navigator.language || '').toLowerCase();
  return lang.startsWith('zh');
}

function isJa() {
  const lang = (document.documentElement.lang || navigator.language || '').toLowerCase();
  return lang.startsWith('ja');
}

function tr(zh, en, ja) {
  return isZh() ? zh : isJa() ? (ja || en) : en;
}

function svgEl(name) {
  const d = V4_ICONS[name] || '';
  return '<svg viewBox="0 0 256 256" fill="currentColor" stroke="none" aria-hidden="true"><path d="' + d + '"/></svg>';
}

function isVisibleEl(el) {
  if (!el) return false;
  if (el.closest('[inert], [hidden], [aria-hidden="true"], [data-pane-hidden], .pane-parked')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function findVisibleInScope(selector) {
  const scopes = [
    document.querySelector('[data-glide-front]'),
    document.querySelector('[data-tile-key]:not([data-pane-hidden]):not(.pane-parked)'),
    document.querySelector('[data-tour="stage"]'),
    document,
  ];
  for (const scope of scopes) {
    if (!scope) continue;
    for (const el of scope.querySelectorAll(selector)) {
      if (isVisibleEl(el)) return el;
    }
  }
  return null;
}

function resolveGitTarget() {
  // Priority 1: active workspace itself is a git repository
  const wsChanges = document.querySelector('[data-mx-side-door="ws-changes"]');
  if (wsChanges) return { el: wsChanges, badge: '' };

  // Priority 2: single touched child git repository in current session (exact: true)
  const singleCheckout = findVisibleInScope('[data-composer="session-checkouts"] [data-session-checkout]');
  if (singleCheckout) {
    const rawPath = singleCheckout.getAttribute('data-session-checkout') || '';
    const text = (singleCheckout.textContent || '').trim();
    const parts = rawPath.split(/[\\\\/]/).filter(Boolean);
    const repoName = text || (parts.length ? parts[parts.length - 1] : '');
    return { el: singleCheckout, badge: repoName };
  }

  // Priority 3: multiple touched child git repositories picker trigger
  const multiTrigger = findVisibleInScope('[data-composer="session-checkouts"] [data-session-checkouts-trigger]');
  if (multiTrigger) {
    const label = (multiTrigger.textContent || '').trim();
    return { el: multiTrigger, badge: label };
  }

  return null;
}

function isTerminalAvailable() {
  if (document.querySelector('[data-mx-side-door="terminal"]')) return true;
  return !!document.querySelector('[data-mx-task-desk], [data-testid="solo-strip"], [data-tile-key]');
}

function collectAvailableTools() {
  const items = [];

  const wsFiles = document.querySelector('[data-mx-side-door="ws-files"]');
  if (wsFiles) {
    items.push({
      id: 'files',
      label: tr('文件', 'Files', 'ファイル'),
      kbd: 'Ctrl Shift E',
      badge: '',
      icon: 'files',
      run: () => {
        const live = document.querySelector('[data-mx-side-door="ws-files"]');
        if (live) {
          closePanel();
          live.click();
        }
      },
    });
  }

  const gitTarget = resolveGitTarget();
  if (gitTarget) {
    items.push({
      id: 'git',
      label: 'Git',
      kbd: '',
      badge: gitTarget.badge,
      icon: 'git',
      run: () => {
        const live = resolveGitTarget();
        if (live && live.el) {
          closePanel();
          live.el.click();
        }
      },
    });
  }

  if (isTerminalAvailable()) {
    items.push({
      id: 'terminal',
      label: tr('终端', 'Terminal', 'ターミナル'),
      kbd: 'Ctrl Shift \`',
      badge: '',
      icon: 'terminal',
      run: () => {
        const live = document.querySelector('[data-mx-side-door="terminal"]');
        closePanel();
        if (live) {
          live.click();
        } else {
          window.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: '\`',
              code: 'Backquote',
              ctrlKey: true,
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      },
    });
  }

  const browserDoor = document.querySelector('[data-mx-side-door="browser"]');
  if (browserDoor) {
    items.push({
      id: 'browser',
      label: tr('浏览器', 'Browser', 'ブラウザー'),
      kbd: '',
      badge: '',
      icon: 'browser',
      run: () => {
        const live = document.querySelector('[data-mx-side-door="browser"]');
        if (live) {
          closePanel();
          live.click();
        }
      },
    });
  }

  const memoryDoor = document.querySelector('[data-mx-side-door="ws-memory"]');
  if (memoryDoor) {
    items.push({
      id: 'memory',
      label: tr('记忆', 'Memory', 'メモリ'),
      kbd: '',
      badge: '',
      icon: 'memory',
      run: () => {
        const live = document.querySelector('[data-mx-side-door="ws-memory"]');
        if (live) {
          closePanel();
          live.click();
        }
      },
    });
  }

  const artifactsDoor = document.querySelector('[data-mx-side-door="ws-artifacts"]');
  if (artifactsDoor) {
    items.push({
      id: 'artifacts',
      label: tr('产物', 'Artifacts', '成果物'),
      kbd: '',
      badge: '',
      icon: 'artifacts',
      run: () => {
        const live = document.querySelector('[data-mx-side-door="ws-artifacts"]');
        if (live) {
          closePanel();
          live.click();
        }
      },
    });
  }

  return items;
}

let panelEl = null;
let lastPanelSig = '';

function isToolsOpen() {
  return !!(panelEl && !panelEl.hidden);
}

function isNativeSideOpen() {
  return !!document.querySelector('.mx-side:not([data-folded])');
}

function closeNativeSide() {
  const closeBtn = document.querySelector('.mx-side:not([data-folded]) [data-mx-side-close]');
  if (closeBtn) {
    closeBtn.click();
    return;
  }
  if (typeof window.__kitsuneCloseSide === 'function') {
    window.__kitsuneCloseSide();
  }
}

function syncToolsExpandedAttr() {
  const expanded = isToolsOpen() || isNativeSideOpen() ? 'true' : 'false';
  for (const btn of document.querySelectorAll('[data-v4-tools-toggle]')) {
    btn.setAttribute('aria-expanded', expanded);
  }
}

function closePanel() {
  if (panelEl) panelEl.hidden = true;
  lastPanelSig = '';
  document.documentElement.removeAttribute('data-v4-tools-open');
  syncToolsExpandedAttr();
}

function ensurePanel() {
  if (panelEl && document.body.contains(panelEl)) return panelEl;
  panelEl = document.createElement('aside');
  panelEl.className = 'v4-tools-panel';
  panelEl.setAttribute('data-v4-tools-panel', '');
  panelEl.setAttribute('aria-label', tr('工具', 'Tools', 'ツール'));
  panelEl.hidden = true;
  document.body.appendChild(panelEl);
  return panelEl;
}

function renderPanel(force) {
  const panel = ensurePanel();
  const items = collectAvailableTools();
  const sig = items.map((it) => it.id + ':' + it.badge).join('|');
  if (!force && sig === lastPanelSig && panel.childElementCount > 0) return;
  lastPanelSig = sig;
  panel.innerHTML = '';

  const hd = document.createElement('div');
  hd.className = 'v4-tools-hd';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'v4-tools-close';
  closeBtn.setAttribute('aria-label', tr('关闭工具栏', 'Close tools', 'ツールを閉じる'));
  closeBtn.setAttribute('title', tr('关闭工具栏', 'Close tools', 'ツールを閉じる'));
  closeBtn.innerHTML = svgEl('splitH');
  closeBtn.addEventListener('click', closePanel);
  hd.appendChild(closeBtn);
  panel.appendChild(hd);

  const start = document.createElement('div');
  start.className = 'v4-tools-start';

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'v4-tools-empty';
    empty.textContent = tr('当前会话暂无可用工具', 'No tools available for this session', 'このセッションで利用可能なツールはありません');
    start.appendChild(empty);
  } else {
    for (const item of items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'v4-tools-row';
      row.setAttribute('data-v4-tool-item', item.id);

      const ic = document.createElement('span');
      ic.className = 'v4-tools-row-ic';
      ic.innerHTML = svgEl(item.icon);
      row.appendChild(ic);

      const lbl = document.createElement('span');
      lbl.className = 'v4-tools-row-label';
      lbl.textContent = item.label;
      row.appendChild(lbl);

      if (item.badge) {
        const badge = document.createElement('span');
        badge.className = 'v4-tools-row-badge';
        badge.textContent = item.badge;
        badge.title = item.badge;
        row.appendChild(badge);
      } else if (item.kbd) {
        const kbd = document.createElement('span');
        kbd.className = 'v4-tools-row-kbd';
        kbd.textContent = item.kbd;
        row.appendChild(kbd);
      }

      row.addEventListener('click', () => item.run());
      start.appendChild(row);
    }
  }

  panel.appendChild(start);
}

function togglePanel() {
  if (isToolsOpen()) {
    closePanel();
    return;
  }
  if (isNativeSideOpen()) {
    closeNativeSide();
    return;
  }
  const panel = ensurePanel();
  renderPanel(true);
  panel.hidden = false;
  document.documentElement.setAttribute('data-v4-tools-open', 'true');
  syncToolsExpandedAttr();
}

function createToolsToggleButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-v4-tools-toggle', '');
  btn.setAttribute('aria-label', tr('工具', 'Tools', 'ツール'));
  btn.setAttribute('title', tr('工具', 'Tools', 'ツール'));
  btn.setAttribute('aria-expanded', isToolsOpen() || isNativeSideOpen() ? 'true' : 'false');
  btn.innerHTML = svgEl('splitH');
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    togglePanel();
  });
  return btn;
}

function pickToolsMountTarget() {
  const strip = document.querySelector('[data-testid="solo-strip"]');
  if (strip) {
    const paneMore = strip.querySelector('[data-testid="pane-more"]');
    if (paneMore && paneMore.parentElement) {
      return { container: paneMore.parentElement, before: paneMore };
    }
    const innerTrail = strip.querySelector('[data-glide-trail] [data-glide-trail]') || strip.querySelector('[data-glide-trail]');
    return { container: innerTrail || strip, before: null };
  }

  const stage = document.querySelector('[data-tour="stage"]') || document;
  const candidates = [];
  for (const el of stage.querySelectorAll('[data-testid="pane-more"]')) {
    if (el.closest('[inert], [hidden], [aria-hidden="true"], .pane-parked')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    candidates.push({ container: el.parentElement, before: el, right: rect.right, top: rect.top });
  }
  if (!candidates.length) {
    for (const trail of stage.querySelectorAll('[data-glide-trail]')) {
      if (trail.querySelector('[data-glide-trail]')) continue;
      if (trail.closest('[inert], [hidden], [aria-hidden="true"], .pane-parked')) continue;
      const rect = trail.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      candidates.push({ container: trail, before: null, right: rect.right, top: rect.top });
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => (b.right - a.right) || (a.top - b.top));
  return candidates[0];
}

function syncToolsButton() {
  // Never overlap the V4 tools launcher on top of an open native .mx-side drawer
  if (isToolsOpen() && isNativeSideOpen()) {
    closePanel();
  } else if (isToolsOpen()) {
    renderPanel(false);
  }

  const target = pickToolsMountTarget();
  const existing = Array.from(document.querySelectorAll('[data-v4-tools-toggle]'));
  if (!target || !target.container) {
    for (const el of existing) el.remove();
    return;
  }

  let kept = null;
  for (const el of existing) {
    const inPlace =
      el.parentElement === target.container &&
      (target.before ? el.nextElementSibling === target.before : el === target.container.lastElementChild);
    if (!kept && inPlace) {
      kept = el;
    } else {
      el.remove();
    }
  }

  if (!kept) {
    kept = createToolsToggleButton();
    if (target.before && target.before.parentElement === target.container) {
      target.container.insertBefore(kept, target.before);
    } else {
      target.container.appendChild(kept);
    }
  }
  kept.setAttribute('aria-expanded', isToolsOpen() || isNativeSideOpen() ? 'true' : 'false');
}

function triggerNativeUnfold() {
  const isMac = /mac/i.test(navigator.platform || navigator.userAgent || '');
  window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'b',
    code: 'KeyB',
    ctrlKey: !isMac,
    metaKey: isMac,
    bubbles: true,
    cancelable: true,
  }));
}

function pickUnfoldMountTarget() {
  const strip = document.querySelector('[data-testid="solo-strip"]');
  if (strip) return strip;

  const stage = document.querySelector('[data-tour="stage"]') || document;
  const candidates = [];
  for (const lead of stage.querySelectorAll('[data-glide-lead]')) {
    if (lead.closest('[inert], [hidden], [aria-hidden="true"], .pane-parked')) continue;
    const host = lead.parentElement;
    if (!host) continue;
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    candidates.push({ host, top: rect.top, left: rect.left });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => (a.top - b.top) || (a.left - b.left));
  return candidates[0].host;
}

function syncUnfoldButton() {
  const col = document.querySelector('.mx-col');
  const isFolded = !!(col && col.hasAttribute('data-folded'));
  const listTab = col ? (col.getAttribute('data-messenger-list') || '') : '';
  const shouldShow = isFolded && !NO_LIST_TABS.has(listTab);

  const target = pickUnfoldMountTarget();
  const existing = Array.from(document.querySelectorAll('[data-v4-unfold-col]'));
  if (!target) {
    for (const stale of existing) stale.remove();
    return;
  }

  let kept = null;
  for (const el of existing) {
    if (!kept && el.parentElement === target && el === target.firstElementChild) {
      kept = el;
    } else {
      el.remove();
    }
  }

  if (!shouldShow) {
    if (kept) kept.hidden = true;
    return;
  }
  if (!kept) {
    kept = document.createElement('button');
    kept.type = 'button';
    kept.setAttribute('data-v4-unfold-col', '');
    kept.setAttribute('aria-label', tr('展开侧栏', 'Expand sidebar', 'サイドバーを展開'));
    kept.setAttribute('title', tr('展开侧栏 (Ctrl+B)', 'Expand sidebar (Ctrl+B)', 'サイドバーを展開 (Ctrl+B)'));
    kept.innerHTML = svgEl('sidebar');
    kept.addEventListener('click', (ev) => {
      ev.stopPropagation();
      triggerNativeUnfold();
    });
    target.insertBefore(kept, target.firstChild);
  }
  kept.hidden = false;
}

let rafPending = false;
function scheduleSync() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    try { syncToolsButton(); } catch {}
    try { syncUnfoldButton(); } catch {}
  });
}

function boot() {
  document.documentElement.classList.add('kitsune-v4-ui');
  scheduleSync();
  const observer = new MutationObserver(scheduleSync);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-folded', 'data-messenger-list'],
  });
  window.addEventListener('resize', scheduleSync);

  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || ev.defaultPrevented) return;
    if (isToolsOpen()) {
      closePanel();
      return;
    }
    if (!isNativeSideOpen()) return;
    const active = document.activeElement;
    const tag = active && active.tagName ? active.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (active && active.isContentEditable)) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]')) return;
    closeNativeSide();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
`;
}
