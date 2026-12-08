import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const purifyScriptPath = path.join(root, 'scripts', 'purify-renderer.mjs');
const assetsDir = path.join(root, 'vendor', 'renderer', 'assets');

const desktopAppPath = path.join(assetsDir, 'desktop-app-CxaLn7oG.js');
const readingZoomPath = path.join(assetsDir, 'reading-zoom-qwdZ1T5c.js');
const triagePendingPath = path.join(assetsDir, 'triage-pending-lCQ0IVcJ.js');
const docStagePath = path.join(assetsDir, 'doc-stage-0qgziWt0.js');
const starterPath = path.join(assetsDir, 'starter-CO6ywkCF.js');

const hasVendorAssets = [
  desktopAppPath,
  readingZoomPath,
  triagePendingPath,
  docStagePath,
  starterPath,
].every((p) => fs.existsSync(p));

describe('Kitsune v1.2.1 UI feature removals (7 prune targets)', () => {
  it('registers all 7 prune targets and anchors in scripts/purify-renderer.mjs', () => {
    const scriptSrc = fs.readFileSync(purifyScriptPath, 'utf8');
    const requiredAnchors = [
      // #1: Files/Docs ... menus
      'v121 remove sendChat, share, copyLink from Files row menu',
      'v121 remove sendChat from secondary QD card menu',
      'v121 remove share, link, chat from doc-stage we menu',
      'v121 remove link, chat from doc-stage Oe app menu',
      'v121 remove art-chat, art-share, art-link, art-link-ver from starter artifact menu',
      // #2: Member filter
      'v121 remove member filter submenu in uk',
      'v121 remove people active-filter chip in pD',
      // #3: Right-rail Mini-Apps & Files Outputs app tab
      'v121 stub M_ right-rail mini-apps divider and launcher',
      'v121 force FJ apps stage flag to false',
      'v121 stub mls classic right-rail mini-apps divider and launcher',
      'v121 stub bis space-apps launcher component',
      'v121 guard ue.setKind app -> all',
      'v121 route VD outputs stage directly to XD',
      'v121 remove app tab & separator in $k and guard kind="app"',
      'v121 guard XD kind app -> all',
      // #4: Files sidebar scope strip, Outside links nav item & default scope="all"
      'v121 disable scope strip in uk (parts="scope" returns null and scope list empty)',
      'v121 remove scope strip, shared nav item, and linked RPC in Files .lib-nav',
      'v121 route Files section="shared" safely to GD (Recent)',
      'v121 default b6 docs filter scope to all',
      'v121 default enterDocs scope reset to all',
      // #5: Files help modal & trigger
      'v121 stub Sk files help trigger button',
      'v121 stub d$ files help modal',
      // #6: Document detail Share button & Share popover
      'v121 remove top-right share button [data-sd-share] from doc-stage hs toolbar',
      'v121 stub cms document share popover',
      'v121 stub kms global share popover host',
      // #7: Turn Island toggle, search index, background watcher & tips
      'appearance.turnIsland',
      'v121 stub nH turn island geometry probe',
      'v121 stub sH turn island background watcher',
      'v121 noop Iq turn island IPC effect preserving hook order',
      'v121 hide Iq turn island toggle row while keeping Ae divider',
      'v121 strip ja appearance.turnIsland search alias',
      'v121 stub xzt turn island tip check',
    ];
    for (const label of requiredAnchors) {
      expect(scriptSrc, `missing anchor in scripts/purify-renderer.mjs: ${label}`).toContain(label);
    }
  });

  it.skipIf(!hasVendorAssets)(
    '#1 removes share, copyLink, and sendChat from Files row/card, doc-stage, and artifact menus',
    () => {
      const rz = fs.readFileSync(readingZoomPath, 'utf8');
      expect(rz).not.toContain('docs.row.sendChat');
      expect(rz).not.toContain('data-mx-docs-row-share');
      expect(rz).not.toContain('docs.row.copyLink');
      expect(rz).toContain('l.row.download');
      expect(rz).toContain('docs.menu.askAgent');

      const ds = fs.readFileSync(docStagePath, 'utf8');
      expect(ds).not.toContain('id:"share",icon:s.jsx(L,{name:"share"');
      expect(ds).not.toContain('id:"link",icon:s.jsx(L,{name:"copyLink"');
      expect(ds).not.toContain('id:"chat",icon:s.jsx(L,{name:"toChat"');
      expect(ds).toContain('id:"save",icon:s.jsx(Je');
      expect(ds).toContain('id:"agent",icon:s.jsx(L,{name:"toAgent"');

      const st = fs.readFileSync(starterPath, 'utf8');
      expect(st).not.toContain('id:"art-chat"');
      expect(st).not.toContain('id:"art-share"');
      expect(st).not.toContain('id:"art-link"');
      expect(st).not.toContain('id:"art-link-ver"');
      expect(st).toContain(
        'return v.push({id:"art-download",label:t("b.downloadVer"),icon:a.jsx(z,{name:"download",size:12}),onClick:()=>void Je(d,c.id,x,l),group:n}),',
      );
    },
  );

  it.skipIf(!hasVendorAssets)(
    '#2 removes member filter submenu and active people chip in Files filter dropdown',
    () => {
      const rz = fs.readFileSync(readingZoomPath, 'utf8');
      expect(rz).not.toContain('label:o("l.person")');
      expect(rz).not.toContain('...n.people.map(');
      expect(rz).toContain('label:o("l.agent")');
    },
  );

  it.skipIf(!hasVendorAssets)(
    '#3 removes right-rail Mini-Apps button/dividers in both shells and Outputs app tab',
    () => {
      const da = fs.readFileSync(desktopAppPath, 'utf8');
      expect(da).toContain('function M_(){return null}');
      expect(da).not.toContain('className:"mx-side-apps"');
      expect(da).toContain('extensions:la("extensions",n,s),apps:!1');

      const tp = fs.readFileSync(triagePendingPath, 'utf8');
      expect(tp).toContain('function mls(){return null}');
      expect(tp).toContain('function bis({max:e=5,vertical:t=!0}){return null;');

      const rz = fs.readFileSync(readingZoomPath, 'utf8');
      expect(rz).not.toContain('data-lib-tab');
      expect(rz).not.toContain('lib-tabs-sep');
      expect(rz).toContain('function VD(){return t.jsx(XD,{})}');
      expect(rz).toContain('setKind:s=>e({kind:s==="app"?"all":s})');
      expect(rz).toContain('n=ue(j=>j.kind==="app"?"all":j.kind)');
    },
  );

  it.skipIf(!hasVendorAssets)(
    '#4 removes Files scope strip and Outside links nav item, keeps hook order, and defaults scope to all',
    () => {
      const rz = fs.readFileSync(readingZoomPath, 'utf8');
      expect(rz).toContain('w=[],g=f.useMemo(');
      expect(rz).toContain('if(n==="scope")return null;');
      expect(rz).not.toContain('parts:"scope"');
      expect(rz).not.toContain('id:"shared",icon:t.jsx(vd');
      expect(rz).toContain('const m=mt(null,null),h=gk(),');
      expect(rz).toContain(':s==="docs"?t.jsx(s$,{}):s==="shared"?t.jsx(GD,{}):');
      expect(rz).toContain('"lib.recent.subOpen":"你最近打开、编辑和收到的文件"');
      expect(rz).toContain('"lib.recent.subOpen":"What you opened, edited and were handed lately"');
      expect(rz).toContain('"lib.guide.saved.3":"收藏的文件会固定在这里，随时一键打开"');
      expect(rz).toContain('"lib.guide.saved.3":"Saved files stay pinned here for one-click access"');

      const tp = fs.readFileSync(triagePendingPath, 'utf8');
      expect(tp).toContain('b6={scope:"all",people:[],kinds:[],formats:[]');
      expect(tp).toContain('{filters:{...t.filters,scope:"all"},picked:[],landing:null}');
    },
  );

  it.skipIf(!hasVendorAssets)('#5 removes Files help modal (d$) and help trigger (Sk)', () => {
    const rz = fs.readFileSync(readingZoomPath, 'utf8');
    expect(rz).toContain('function Sk(){return null}');
    expect(rz).not.toContain('data-lib-how');
    expect(rz).toContain('function d$(){return null;');
  });

  it.skipIf(!hasVendorAssets)(
    '#6 removes document detail Share icon while preserving Star and More buttons, and stubs Share popovers',
    () => {
      const ds = fs.readFileSync(docStagePath, 'utf8');
      expect(ds).not.toContain('data-sd-share');
      expect(ds).toContain('"data-sd-save":xe?"on":"off"');
      expect(ds).toContain('"data-sd-more":""');

      const tp = fs.readFileSync(triagePendingPath, 'utf8');
      expect(tp).toContain(
        'function cms({meta:e,open:t,onClose:n,mayLock:s,anchor:a,phone:r=!1,from:i="doc",added:l=!1,tab:c}){return null;',
      );
      expect(tp).toContain('function kms(){return null;');
    },
  );

  it.skipIf(!hasVendorAssets)(
    '#7 removes Turn Island toggle, search entries, background WS watchers, and tip eligibility',
    () => {
      const da = fs.readFileSync(desktopAppPath, 'utf8');
      expect(da).toContain('Z=null,Le=window.jay?.getNotificationSound&&');
      expect(da).toContain('_e,Ae("my-1"),Z,Le,ge,Ge');
      expect(da).toContain('[te,Q]=u.useState(null);u.useEffect(()=>{},[]);const[G,J]=u.useState(null);');
      expect(da).not.toContain('appearance.turnIsland');
      expect(da).toContain('function nH(){return;');
      expect(da).toContain('function sH(e,n,s){return;');

      const tp = fs.readFileSync(triagePendingPath, 'utf8');
      expect(tp).toContain('function xzt(){return null}');
    },
  );
});
