import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canOpenExternal } from '../shared/network-guard';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorServerPath = path.join(root, 'vendor', 'server-main.cjs');
const desktopAppPath = path.join(root, 'vendor', 'renderer', 'assets', 'desktop-app-CxaLn7oG.js');

const SAMPLE_GOOGLE_OAUTH_URL =
  'https://accounts.google.com/o/oauth2/auth' +
  '?access_type=offline' +
  '&client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com' +
  '&code_challenge=eFj0txhqnI1VDFdK7rN1qykJ3HvJb8Yyh3DXGBd5aUs' +
  '&code_challenge_method=S256' +
  '&prompt=consent' +
  '&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback' +
  '&response_type=code' +
  '&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email+openid' +
  '&state=35c4AlImIMu9jU8E58_OIQ';

const OTHER_AGENT_OAUTH_URLS = [
  'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&scope=openid+profile+email+offline_access&code_challenge=abc123&code_challenge_method=S256&state=xyz789',
  'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile&code_challenge=def456&code_challenge_method=S256&state=st_01',
  'https://console.mistral.ai/oauth/authorize?response_type=code&client_id=vibe-cli&redirect_uri=http%3A%2F%2F127.0.0.1%3A9876%2Fcallback&scope=openid+offline_access&state=vibe_st_1',
  'https://github.com/login/oauth/authorize?client_id=Iv1.123456&redirect_uri=http%3A%2F%2F127.0.0.1%3A4970%2Fcallback&response_type=code&scope=read%3Auser&state=mcp_99',
];

describe('OAuth external URL opening regression guard', () => {
  it('allows multi-parameter OAuth URLs across all agents and rejects control chars', () => {
    for (const url of [SAMPLE_GOOGLE_OAUTH_URL, ...OTHER_AGENT_OAUTH_URLS]) {
      expect(canOpenExternal(url), url).toBe(true);
      const parsed = new URL(url);
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('client_id')).toBeTruthy();
      expect(parsed.searchParams.get('redirect_uri')).toBeTruthy();
      expect(parsed.searchParams.get('state')).toBeTruthy();
    }

    expect(canOpenExternal(`${SAMPLE_GOOGLE_OAUTH_URL}\n&injected=1`)).toBe(false);
    expect(canOpenExternal(`${SAMPLE_GOOGLE_OAUTH_URL}\r\n`)).toBe(false);
    expect(canOpenExternal(`${SAMPLE_GOOGLE_OAUTH_URL}\0`)).toBe(false);
  });

  it('purify-server.mjs patches nUs, fwe, and liteOpenBrowserUrl away from Windows cmd /c start URL truncation', () => {
    const scriptSrc = fs.readFileSync(path.join(root, 'scripts', 'purify-server.mjs'), 'utf8');
    expect(scriptSrc).toContain('safe external URL opener nUs');
    expect(scriptSrc).toContain('safe external URL opener fwe');
    expect(scriptSrc).toContain('safe external URL opener liteOpenBrowserUrl');
    expect(scriptSrc).toContain('KITSUNE_OPEN_URL');
    expect(scriptSrc).toContain('Start-Process -FilePath $u');

    if (fs.existsSync(vendorServerPath)) {
      const bundle = fs.readFileSync(vendorServerPath, 'utf8');
      // Neither nUs nor fwe may spawn cmd /c start "" <url> (which truncates at & on Windows).
      expect(bundle).not.toContain('["cmd",["/c","start","",a10]]');
      expect(bundle).toContain('function nUs(a10,b10,c10){let u=typeof a10=="string"?a10["trim"]():"";');
      expect(bundle).toContain('function fwe(a10){let u=typeof a10=="string"?a10["trim"]():"";');
      expect(bundle).toContain('function liteOpenBrowserUrl(url) {\n  const u = typeof url === "string" ? url.trim() : "";');
      expect(bundle).toContain('Start-Process -FilePath $u');
    }
  });

  it('electron main and portable packager enforce trimmed external URLs and purified openers', () => {
    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');
    expect(mainSrc).toContain('shell.openExternal(url.trim())');
    expect(mainSrc).not.toContain('shell.openExternal(url)');

    const packagerSrc = fs.readFileSync(path.join(root, 'scripts', 'build-portable-win.mjs'), 'utf8');
    expect(packagerSrc).toContain('["cmd",["/c","start","",a10]]');
    expect(packagerSrc).toContain('uz(r,!0,u.useMemo(()=>pz(');
  });

  it('purify-renderer.mjs registers desktop shell openUrl capability in local mode too', () => {
    const scriptSrc = fs.readFileSync(path.join(root, 'scripts', 'purify-renderer.mjs'), 'utf8');
    expect(scriptSrc).toContain('enable uz desktop shellRegister openUrl in local mode');

    if (fs.existsSync(desktopAppPath)) {
      const bundle = fs.readFileSync(desktopAppPath, 'utf8');
      expect(bundle).toContain('fz(r,n.mode==="remote"),uz(r,!0,u.useMemo(()=>pz(');
    }
  });

  it.skipIf(process.platform !== 'win32')(
    'preserves every query parameter (&, %3A, %2F, +) via PowerShell env handoff without cmd.exe truncation',
    () => {
      const psExe = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      );
      const psBin = fs.existsSync(psExe) ? psExe : 'powershell.exe';
      const res = spawnSync(
        psBin,
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          '$u=$env:KITSUNE_OPEN_URL;Remove-Item Env:KITSUNE_OPEN_URL -ErrorAction SilentlyContinue;[Console]::Out.Write($u)',
        ],
        {
          env: { ...process.env, KITSUNE_OPEN_URL: SAMPLE_GOOGLE_OAUTH_URL },
          encoding: 'utf8',
          windowsHide: true,
        },
      );

      expect(res.status).toBe(0);
      expect(res.stdout).toBe(SAMPLE_GOOGLE_OAUTH_URL);

      const parsed = new URL(res.stdout);
      expect(parsed.searchParams.get('access_type')).toBe('offline');
      expect(parsed.searchParams.get('client_id')).toContain('.apps.googleusercontent.com');
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsed.searchParams.get('redirect_uri')).toBe('https://antigravity.google/oauth-callback');
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/cloud-platform');
      expect(parsed.searchParams.get('state')).toBe('35c4AlImIMu9jU8E58_OIQ');
    },
  );
});
