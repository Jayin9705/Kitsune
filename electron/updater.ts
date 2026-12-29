import { shell } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canOpenExternal } from '../shared/network-guard';
import {
  DEFAULT_UPDATER_CONFIG,
  type UpdateManifest,
  type UpdateManifestAsset,
  type UpdatePackageKind,
  type UpdaterConfig,
  type UpdaterRpcRequest,
  type UpdateStatus,
} from '../shared/v122-types';

export const GITHUB_OWNER = 'Jayin9705';
export const GITHUB_REPO = 'Kitsune';
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
export const UPDATE_MANIFEST_ASSET_NAME = 'update-manifest.json';
export const PROTECTED_PORTABLE_ENTRIES = ['.kitsune-data', 'accounts', 'cli-tools'] as const;

const API_TIMEOUT_MS = 15_000;
const PROGRESS_EMIT_INTERVAL_MS = 200;
const DEFAULT_STARTUP_CHECK_DELAY_MS = 4_000;
const SHA256_EXACT_RE = /^[0-9a-f]{64}$/i;
const SHA256_TOKEN_RE = /(?<![0-9a-f])([0-9a-f]{64})(?![0-9a-f])/i;
const SHA256_LABEL_RE = /sha-?256\s*[:：]\s*`?([0-9a-f]{64})`?(?![0-9a-f])/gi;

export interface GitHubReleaseAsset {
  name: string;
  size?: number;
  browser_download_url: string;
  content_type?: string;
  /** `sha256:<hex>`, computed by GitHub and read straight from its API, never through a mirror. */
  digest?: string | null;
}

export interface GitHubRelease {
  tag_name: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface SelectedReleasePackage {
  packageKind: UpdatePackageKind;
  assetName: string;
  downloadUrl: string;
  size?: number;
  sha256?: string;
}

export interface ApplyScriptParams {
  oldPid: number;
  portableDir: string;
  stagingDir: string;
  updatesVersionDir: string;
  packageKind: UpdatePackageKind;
  exePath: string;
  logPath?: string;
}

export interface ReadyMarker {
  version: string;
  packageKind: UpdatePackageKind;
  assetName: string;
  sha256: string;
  stagedAt: string;
}

export interface PortableUpdaterOptions {
  currentVersion: string;
  homeDir: string;
  isPackaged: boolean;
  exePath: string;
  electronVersion?: string;
  platform?: NodeJS.Platform;
  fetchImpl?: typeof fetch;
  extractZip?: (zipPath: string, destDir: string, signal?: AbortSignal) => Promise<void>;
  spawnApplyScript?: (scriptPath: string) => void;
  openExternal?: (url: string) => Promise<void>;
  tempDir?: string;
  pid?: number;
  startupCheckDelayMs?: number;
  onStatus?: (status: UpdateStatus) => void;
  onPrepareQuit?: () => void | Promise<void>;
}

interface PendingRelease {
  version: string;
  pkg: SelectedReleasePackage;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl: string;
  publishedAt?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Strips leading `v`/`V` and surrounding whitespace from a release tag or version string.
 */
export function normalizeVersion(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^v/i, '');
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = normalizeVersion(raw).split('+')[0] ?? '';
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx === -1 ? cleaned : cleaned.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? '' : cleaned.slice(dashIdx + 1);
  const nums = corePart.split('.').map((seg) => {
    const n = Number.parseInt(seg, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return {
    major: nums[0] ?? 0,
    minor: nums[1] ?? 0,
    patch: nums[2] ?? 0,
    prerelease: prePart ? prePart.split('.').filter((s) => s.length > 0) : [],
  };
}

/**
 * SemVer 2.0.0 comparator supporting optional `v` prefix, prerelease tags, and build metadata.
 * Returns -1 when a < b, 0 when equal, 1 when a > b.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre) return 1;
  if (!bHasPre) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;

    const aNum = /^\d+$/.test(ia);
    const bNum = /^\d+$/.test(ib);
    if (aNum && bNum) {
      const na = Number(ia);
      const nb = Number(ib);
      if (na !== nb) return na > nb ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Sanitizes an optional GitHub download mirror prefix.
 * Empty string disables mirror; non-empty values must be valid `http://` or `https://` URLs.
 * Returns `null` when non-empty input is malformed or uses a disallowed scheme.
 */
export function sanitizeMirrorPrefix(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[\r\n\0\t]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!parsed.hostname) return null;
  if (trimmed.endsWith('/') || trimmed.endsWith('=') || trimmed.endsWith('?')) {
    return trimmed;
  }
  return `${trimmed}/`;
}

export function sanitizeUpdaterConfig(
  raw: unknown,
  base: UpdaterConfig = DEFAULT_UPDATER_CONFIG,
): UpdaterConfig {
  const src = isPlainObject(raw) ? raw : {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(src, k);

  const autoCheckOnStart =
    has('autoCheckOnStart') && typeof src.autoCheckOnStart === 'boolean'
      ? src.autoCheckOnStart
      : base.autoCheckOnStart;

  let mirrorPrefix = base.mirrorPrefix;
  if (has('mirrorPrefix')) {
    const sanitized = sanitizeMirrorPrefix(src.mirrorPrefix);
    if (sanitized !== null) {
      mirrorPrefix = sanitized;
    }
  }

  return {
    autoCheckOnStart,
    mirrorPrefix,
  };
}

export function updaterConfigFile(homeDir: string): string {
  return path.join(homeDir, 'updater.json');
}

export function readUpdaterConfig(homeDir: string): UpdaterConfig {
  const file = updaterConfigFile(homeDir);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return sanitizeUpdaterConfig(parsed, DEFAULT_UPDATER_CONFIG);
  } catch {
    return { ...DEFAULT_UPDATER_CONFIG };
  }
}

export function writeUpdaterConfig(
  homeDir: string,
  patch: Partial<UpdaterConfig> | unknown,
): UpdaterConfig {
  const file = updaterConfigFile(homeDir);
  const next = sanitizeUpdaterConfig(patch, readUpdaterConfig(homeDir));
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.updater.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
  return { ...next };
}

/**
 * Fallback SHA-256 extraction from GitHub Release markdown notes.
 * Supports asset-scoped bullets (`- \`asset.zip\` ... SHA-256: \`<64hex>\``),
 * inline `sha256sum` lines (`<64hex>  asset.zip`), and single-asset `- SHA-256: \`<64hex>\`` notes.
 */
export function parseSha256FromReleaseBody(
  body: string | null | undefined,
  assetName?: string,
): string | undefined {
  if (typeof body !== 'string' || !body.trim()) return undefined;
  const lines = body.split(/\r?\n/);
  const wanted = typeof assetName === 'string' && assetName.trim() ? assetName.trim().toLowerCase() : '';

  if (wanted) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.toLowerCase().includes(wanted)) continue;
      const sameLineHash = SHA256_TOKEN_RE.exec(line);
      if (sameLineHash?.[1]) return sameLineHash[1].toLowerCase();

      // Look ahead up to 3 subsequent non-empty lines belonging to the same asset block.
      let seenNonEmpty = 0;
      for (let j = i + 1; j < lines.length && seenNonEmpty < 3; j += 1) {
        const nextLine = lines[j].trim();
        if (!nextLine) continue;
        seenNonEmpty += 1;
        if (/^#{1,6}\s/.test(nextLine)) break;
        const otherAsset = /\bKitsune-[^\s`"'()]+?\.(?:zip|exe|json)\b/i.exec(nextLine);
        if (otherAsset && otherAsset[0].toLowerCase() !== wanted) break;
        if (/sha-?256/i.test(nextLine)) {
          const m = SHA256_TOKEN_RE.exec(nextLine);
          if (m?.[1]) return m[1].toLowerCase();
        }
      }
    }
  }

  // Fallback: labeled `SHA-256: <64hex>` entries in the body.
  // Only return if unambiguous (single unique labeled checksum) and not explicitly bound to a different asset.
  const labeledMatches = new Map<string, string>();
  for (const line of lines) {
    SHA256_LABEL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SHA256_LABEL_RE.exec(line)) !== null) {
      const hash = m[1].toLowerCase();
      labeledMatches.set(hash, line);
    }
  }
  if (labeledMatches.size === 1) {
    const [[hash, sourceLine]] = [...labeledMatches.entries()];
    if (wanted) {
      const mentionedArchive = /\b[^\s`"'()]+?\.zip\b/i.exec(sourceLine);
      if (mentionedArchive && mentionedArchive[0].toLowerCase() !== wanted) {
        return undefined;
      }
    }
    return hash;
  }

  return undefined;
}

/**
 * Builds ordered download URL candidates for a release asset.
 * When `mirrorPrefix` is configured, returns `[mirroredUrl, rawUrl]` so mirror failure
 * automatically falls back to direct GitHub.
 */
export function buildDownloadUrls(rawUrl: string, mirrorPrefix?: string): string[] {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!canOpenExternal(trimmed)) return [];

  const sanitizedPrefix = sanitizeMirrorPrefix(mirrorPrefix ?? '');
  if (!sanitizedPrefix) return [trimmed];
  if (trimmed.startsWith(sanitizedPrefix)) return [trimmed];

  const mirrored = `${sanitizedPrefix}${trimmed}`;
  if (!canOpenExternal(mirrored)) return [trimmed];
  return [mirrored, trimmed];
}

function validateManifestAsset(raw: unknown): UpdateManifestAsset | null {
  if (!isPlainObject(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const size = typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size > 0 ? raw.size : 0;
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
  if (!name || !size || !SHA256_EXACT_RE.test(sha256)) return null;
  return { name, size, sha256 };
}

export function validateUpdateManifest(raw: unknown): UpdateManifest | null {
  if (!isPlainObject(raw)) return null;
  if (raw.schemaVersion !== 1) return null;
  const version = typeof raw.version === 'string' ? normalizeVersion(raw.version) : '';
  const electronVersion =
    typeof raw.electronVersion === 'string' ? normalizeVersion(raw.electronVersion) : '';
  const portableZip = validateManifestAsset(raw.portableZip);
  if (!version || !electronVersion || !portableZip) return null;

  const appUpdate = raw.appUpdate === undefined ? undefined : (validateManifestAsset(raw.appUpdate) ?? undefined);
  const publishedAt = typeof raw.publishedAt === 'string' && raw.publishedAt.trim() ? raw.publishedAt.trim() : undefined;

  return {
    schemaVersion: 1,
    version,
    electronVersion,
    ...(publishedAt ? { publishedAt } : {}),
    portableZip,
    ...(appUpdate ? { appUpdate } : {}),
  };
}

function findReleaseAssetByName(
  assets: GitHubReleaseAsset[],
  expectedName: string,
): GitHubReleaseAsset | undefined {
  const exact = assets.find((a) => a.name === expectedName);
  if (exact) return exact;
  const lower = expectedName.toLowerCase();
  return assets.find((a) => a.name.toLowerCase() === lower);
}

/**
 * Selects the optimal Windows release asset to download.
 * Prefers the fast ~25 MB `app-update.zip` when `canUseAppUpdate` is true, `manifest.appUpdate` exists,
 * `manifest.electronVersion === currentElectronVersion`, and the matching asset exists in `release.assets`.
 * Otherwise selects the full `win-x64-portable.zip` with SHA-256 from manifest or release body fallback.
 */
export function sha256FromAssetDigest(asset: GitHubReleaseAsset): string | undefined {
  const hex = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest?.trim() ?? '')?.[1];
  return hex?.toLowerCase();
}

export function selectReleasePackage(
  release: GitHubRelease,
  manifest: UpdateManifest | null | undefined,
  currentElectronVersion: string,
  canUseAppUpdate: boolean,
): SelectedReleasePackage | null {
  const assets = (Array.isArray(release.assets) ? release.assets : []).filter(
    (a): a is GitHubReleaseAsset =>
      Boolean(a) &&
      typeof a.name === 'string' &&
      a.name.trim().length > 0 &&
      typeof a.browser_download_url === 'string' &&
      canOpenExternal(a.browser_download_url),
  );
  if (assets.length === 0) return null;

  const normElectron = normalizeVersion(currentElectronVersion);

  if (
    canUseAppUpdate &&
    manifest?.appUpdate &&
    normElectron &&
    normalizeVersion(manifest.electronVersion) === normElectron
  ) {
    const appAsset = findReleaseAssetByName(assets, manifest.appUpdate.name);
    if (appAsset) {
      return {
        packageKind: 'app',
        assetName: appAsset.name,
        downloadUrl: appAsset.browser_download_url.trim(),
        size: typeof appAsset.size === 'number' && appAsset.size > 0 ? appAsset.size : manifest.appUpdate.size,
        sha256: sha256FromAssetDigest(appAsset) ?? manifest.appUpdate.sha256.toLowerCase(),
      };
    }
  }

  let portableAsset: GitHubReleaseAsset | undefined;
  if (manifest?.portableZip?.name) {
    portableAsset = findReleaseAssetByName(assets, manifest.portableZip.name);
  }
  if (!portableAsset) {
    portableAsset =
      assets.find((a) => /^Kitsune-.*win-x64-portable\.zip$/i.test(a.name)) ??
      assets.find((a) => /win.*portable.*\.zip$/i.test(a.name));
  }
  if (!portableAsset) return null;

  const manifestSha =
    manifest?.portableZip &&
    manifest.portableZip.name.toLowerCase() === portableAsset.name.toLowerCase() &&
    SHA256_EXACT_RE.test(manifest.portableZip.sha256)
      ? manifest.portableZip.sha256.toLowerCase()
      : undefined;

  const sha256 =
    sha256FromAssetDigest(portableAsset) ??
    manifestSha ??
    parseSha256FromReleaseBody(release.body, portableAsset.name);
  const size =
    typeof portableAsset.size === 'number' && portableAsset.size > 0
      ? portableAsset.size
      : manifest?.portableZip?.size;

  return {
    packageKind: 'portable',
    assetName: portableAsset.name,
    downloadUrl: portableAsset.browser_download_url.trim(),
    ...(size ? { size } : {}),
    ...(sha256 ? { sha256 } : {}),
  };
}

export function cleanReleaseNotes(body: string | null | undefined, maxLength = 2400): string {
  if (typeof body !== 'string') return '';
  const cleaned = body
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/**
 * Emits a PowerShell 5.1 string expression that is always pure 7-bit ASCII,
 * ensuring UTF-8-without-BOM `.ps1` scripts parse identically on all Windows ANSI codepages
 * (including Chinese GBK/CP936 paths with non-ASCII directory names).
 */
function psStringExpr(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) {
    return `'${value.replace(/'/g, "''")}'`;
  }
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  return `([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')))`;
}

/**
 * Generates a Windows PowerShell 5.1 self-update apply script (pure ASCII / UTF-8 without BOM, CRLF).
 *
 * Guarantees:
 * - Waits up to 25 seconds for `oldPid` and any child process running inside `portableDir` to exit.
 * - NEVER touches `.kitsune-data`, `accounts`, or `cli-tools`.
 * - Performs atomic swap with full automatic rollback on any failure.
 * - Relaunches `exePath`, cleans up backups & `updatesVersionDir`, and self-deletes cleanly.
 */
export function buildWindowsApplyScript(params: ApplyScriptParams): string {
  const oldPid = Math.max(0, Math.floor(params.oldPid));
  const portableDirExpr = psStringExpr(path.win32.resolve(params.portableDir));
  const stagingDirExpr = psStringExpr(path.win32.resolve(params.stagingDir));
  const updatesVersionDirExpr = psStringExpr(path.win32.resolve(params.updatesVersionDir));
  const exePathExpr = psStringExpr(path.win32.resolve(params.exePath));
  const logPathExpr = psStringExpr(
    params.logPath
      ? path.win32.resolve(params.logPath)
      : path.win32.join(os.tmpdir(), 'kitsune-updater-apply.log'),
  );
  const kindLiteral = params.packageKind === 'app' ? 'app' : 'portable';

  const lines: string[] = [
    "$ErrorActionPreference = 'Stop'",
    `$oldPid = ${oldPid}`,
    `$portableDir = ${portableDirExpr}`,
    `$stagingDir = ${stagingDirExpr}`,
    `$updatesVersionDir = ${updatesVersionDirExpr}`,
    `$packageKind = '${kindLiteral}'`,
    `$exePath = ${exePathExpr}`,
    `$logPath = ${logPathExpr}`,
    "$protectedNames = @('.kitsune-data', 'accounts', 'cli-tools')",
    '',
    'function Write-Log([string]$msg) {',
    '  try {',
    '    $logDir = Split-Path -Parent $logPath',
    '    if ($logDir -and -not (Test-Path -LiteralPath $logDir)) {',
    '      New-Item -ItemType Directory -Path $logDir -Force | Out-Null',
    '    }',
    "    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')",
    '    Add-Content -LiteralPath $logPath -Value "[$stamp] $msg" -Encoding UTF8',
    '  } catch {}',
    '}',
    '',
    'function Test-IsProtectedName([string]$name) {',
    '  if ([string]::IsNullOrWhiteSpace($name)) { return $false }',
    '  $lower = $name.ToLowerInvariant()',
    '  foreach ($p in $protectedNames) {',
    '    if ($lower -eq $p) { return $true }',
    '  }',
    "  if ($lower.StartsWith('.kitsune-update-bak-')) { return $true }",
    '  return $false',
    '}',
    '',
    'function Get-BlockingProcesses([string]$rootDir, [int]$targetPid) {',
    "  $rootPrefix = $rootDir.TrimEnd('\\') + '\\'",
    "  $cliToolsPrefix = (Join-Path $rootDir 'cli-tools').TrimEnd('\\') + '\\'",
    "  $appPrefix = (Join-Path (Join-Path $rootDir 'resources') 'app').TrimEnd('\\') + '\\'",
    "  $exePrefix = Join-Path $rootDir 'Kitsune.exe'",
    '  $found = @()',
    '  try {',
    '    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue',
    '    foreach ($proc in $procs) {',
    '      $id = [int]$proc.ProcessId',
    '      if ($id -eq $PID) { continue }',
    '      $exe = [string]$proc.ExecutablePath',
    '      $cmd = [string]$proc.CommandLine',
    '      if ($cmd -and $cmd.IndexOf("kitsune-apply-update-", [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {',
    '        continue',
    '      }',
    '      $matchPid = ($targetPid -gt 0 -and $id -eq $targetPid)',
    '      if (-not $matchPid -and $exe -and $exe.StartsWith($cliToolsPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {',
    '        continue',
    '      }',
    '      $matchCmd = ($cmd -and (($cmd.IndexOf($appPrefix, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($cmd.IndexOf($exePrefix, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)))',
    "      if ($packageKind -eq 'app') {",
    '        $matchExe = ($exe -and ($exe.Equals($exePrefix, [System.StringComparison]::OrdinalIgnoreCase) -or $exe.StartsWith($appPrefix, [System.StringComparison]::OrdinalIgnoreCase)))',
    '      } else {',
    '        $matchExe = ($exe -and $exe.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase))',
    '      }',
    '      if ($matchPid -or $matchExe -or $matchCmd) {',
    '        $found += $proc',
    '      }',
    '    }',
    '  } catch {',
    '    if ($targetPid -gt 0) {',
    '      $p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue',
    '      if ($p) { $found += [PSCustomObject]@{ ProcessId = $targetPid; Name = $p.ProcessName } }',
    '    }',
    '    try {',
    '      foreach ($gp in (Get-Process -ErrorAction SilentlyContinue)) {',
    '        if ($gp.Id -eq $PID -or $gp.Id -eq $targetPid) { continue }',
    '        $gpath = $null',
    '        try { $gpath = $gp.Path } catch {}',
    '        if (-not $gpath) { continue }',
    '        if ($gpath.StartsWith($cliToolsPrefix, [System.StringComparison]::OrdinalIgnoreCase)) { continue }',
    "        if ($packageKind -eq 'app') {",
    '          $gpMatch = ($gpath.Equals($exePrefix, [System.StringComparison]::OrdinalIgnoreCase) -or $gpath.StartsWith($appPrefix, [System.StringComparison]::OrdinalIgnoreCase))',
    '        } else {',
    '          $gpMatch = $gpath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)',
    '        }',
    '        if ($gpMatch) {',
    '          $found += [PSCustomObject]@{ ProcessId = $gp.Id; Name = $gp.ProcessName }',
    '        }',
    '      }',
    '    } catch {}',
    '  }',
    '  return $found',
    '}',
    '',
    'function Wait-ForPortableExit([string]$rootDir, [int]$targetPid) {',
    '  $deadline = (Get-Date).AddSeconds(25)',
    '  $graceDeadline = (Get-Date).AddSeconds(5)',
    '  $stoppedLeftovers = $false',
    '  while ((Get-Date) -lt $deadline) {',
    '    $blocking = @(Get-BlockingProcesses -rootDir $rootDir -targetPid $targetPid)',
    '    if ($blocking.Count -eq 0) {',
    '      Start-Sleep -Milliseconds 400',
    '      return $true',
    '    }',
    '    if (-not $stoppedLeftovers -and (Get-Date) -ge $graceDeadline) {',
    '      $stoppedLeftovers = $true',
    '      foreach ($proc in $blocking) {',
    '        try {',
    '          Write-Log "Stopping lingering process PID=$($proc.ProcessId) Name=$($proc.Name)"',
    '          Stop-Process -Id ([int]$proc.ProcessId) -Force -ErrorAction SilentlyContinue',
    '        } catch {}',
    '      }',
    '    }',
    '    Start-Sleep -Milliseconds 300',
    '  }',
    '  $remaining = @(Get-BlockingProcesses -rootDir $rootDir -targetPid $targetPid)',
    '  return ($remaining.Count -eq 0)',
    '}',
    '',
    'function Move-OrCopyTree([string]$src, [string]$dst) {',
    '  if (Test-Path -LiteralPath $dst) {',
    '    Remove-Item -LiteralPath $dst -Recurse -Force -ErrorAction SilentlyContinue',
    '  }',
    '  $srcRoot = [System.IO.Path]::GetPathRoot($src)',
    '  $dstRoot = [System.IO.Path]::GetPathRoot($dst)',
    '  if ($srcRoot -and $dstRoot -and $srcRoot.Equals($dstRoot, [System.StringComparison]::OrdinalIgnoreCase)) {',
    '    try {',
    '      Move-Item -LiteralPath $src -Destination $dst -Force',
    '      return',
    '    } catch {',
    '      Write-Log "Move-Item failed ($src -> $dst): $($_.Exception.Message); falling back to Copy-Item"',
    '      if (Test-Path -LiteralPath $dst) {',
    '        Remove-Item -LiteralPath $dst -Recurse -Force -ErrorAction SilentlyContinue',
    '      }',
    '    }',
    '  }',
    '  Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force',
    '}',
    '',
    'function Invoke-WithRetry([scriptblock]$action, [int]$attempts = 15, [int]$delayMs = 400) {',
    '  for ($i = 1; $i -le $attempts; $i++) {',
    '    try {',
    '      & $action',
    '      return',
    '    } catch {',
    '      if ($i -ge $attempts) { throw }',
    '      Start-Sleep -Milliseconds $delayMs',
    '    }',
    '  }',
    '}',
    '',
    'Write-Log "Updater apply started (kind=$packageKind, oldPid=$oldPid, portableDir=$portableDir)"',
    '$exitCode = 0',
    'try {',
    '  if (-not (Wait-ForPortableExit -rootDir $portableDir -targetPid $oldPid)) {',
    '    throw "Timed out waiting for Kitsune processes inside $portableDir to exit."',
    '  }',
    '',
    "  if ($packageKind -eq 'app') {",
    '    $newAppDir = $null',
    "    $cand1 = Join-Path $stagingDir 'app'",
    "    $cand2 = Join-Path (Join-Path $stagingDir 'resources') 'app'",
    "    if (Test-Path -LiteralPath (Join-Path $cand1 'dist-electron\\main.cjs')) {",
    '      $newAppDir = $cand1',
    "    } elseif (Test-Path -LiteralPath (Join-Path $cand2 'dist-electron\\main.cjs')) {",
    '      $newAppDir = $cand2',
    "    } elseif (Test-Path -LiteralPath (Join-Path $stagingDir 'dist-electron\\main.cjs')) {",
    '      $newAppDir = $stagingDir',
    '    }',
    '    if (-not $newAppDir) {',
    '      throw "Staged app-update directory missing dist-electron\\main.cjs: $stagingDir"',
    '    }',
    '',
    "    $resourcesDir = Join-Path $portableDir 'resources'",
    "    $targetAppDir = Join-Path $resourcesDir 'app'",
    "    $backupAppDir = Join-Path $resourcesDir 'app.bak'",
    '    if (-not (Test-Path -LiteralPath $targetAppDir)) {',
    '      throw "Existing resources\\app directory not found: $targetAppDir"',
    '    }',
    '    if (Test-Path -LiteralPath $backupAppDir) {',
    '      Remove-Item -LiteralPath $backupAppDir -Recurse -Force',
    '    }',
    '',
    '    Write-Log "Backing up resources\\app -> resources\\app.bak"',
    "    Invoke-WithRetry { Rename-Item -LiteralPath $targetAppDir -NewName 'app.bak' -Force }",
    '    try {',
    '      Write-Log "Installing new resources\\app from $newAppDir"',
    '      Invoke-WithRetry { Move-OrCopyTree -src $newAppDir -dst $targetAppDir }',
    "      if (-not (Test-Path -LiteralPath (Join-Path $targetAppDir 'dist-electron\\main.cjs'))) {",
    '        throw "Verification failed: resources\\app\\dist-electron\\main.cjs missing after swap."',
    '      }',
    '    } catch {',
    '      $swapErr = $_',
    '      Write-Log "App swap failed, rolling back: $swapErr"',
    '      try {',
    '        if (Test-Path -LiteralPath $targetAppDir) {',
    '          Remove-Item -LiteralPath $targetAppDir -Recurse -Force -ErrorAction SilentlyContinue',
    '        }',
    '        if (Test-Path -LiteralPath $backupAppDir) {',
    "          Rename-Item -LiteralPath $backupAppDir -NewName 'app' -Force",
    '        }',
    '      } catch {',
    '        Write-Log "Rollback encountered error: $_"',
    '      }',
    '      throw $swapErr',
    '    }',
    '',
    '    Write-Log "App swap verified; relaunching $exePath"',
    '    if (Test-Path -LiteralPath $exePath) {',
    '      Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '      Start-Process -FilePath $exePath -WorkingDirectory $portableDir',
    '    }',
    '    try { if (Test-Path -LiteralPath $backupAppDir) { Remove-Item -LiteralPath $backupAppDir -Recurse -Force } } catch {}',
    '    try { if (Test-Path -LiteralPath $updatesVersionDir) { Remove-Item -LiteralPath $updatesVersionDir -Recurse -Force } } catch {}',
    '  } else {',
    '    $sourceRoot = $null',
    "    if (Test-Path -LiteralPath (Join-Path $stagingDir 'Kitsune.exe')) {",
    '      $sourceRoot = $stagingDir',
    '    } else {',
    '      $dirs = @(Get-ChildItem -LiteralPath $stagingDir -Directory -Force)',
    '      foreach ($d in $dirs) {',
    "        if (Test-Path -LiteralPath (Join-Path $d.FullName 'Kitsune.exe')) {",
    '          $sourceRoot = $d.FullName',
    '          break',
    '        }',
    '      }',
    '    }',
    '    if (-not $sourceRoot) {',
    '      throw "Staged portable directory missing Kitsune.exe: $stagingDir"',
    '    }',
    '',
    '    $backupDir = Join-Path $portableDir (".kitsune-update-bak-" + $oldPid)',
    '    if (Test-Path -LiteralPath $backupDir) {',
    '      Remove-Item -LiteralPath $backupDir -Recurse -Force',
    '    }',
    '    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null',
    '',
    '    $movedOld = New-Object System.Collections.Generic.List[string]',
    '    $installedNew = New-Object System.Collections.Generic.List[string]',
    '    try {',
    '      Write-Log "Backing up non-data portable entries to $backupDir"',
    '      $existingEntries = @(Get-ChildItem -LiteralPath $portableDir -Force)',
    '      foreach ($entry in $existingEntries) {',
    '        if (Test-IsProtectedName $entry.Name) { continue }',
    '        $bakTarget = Join-Path $backupDir $entry.Name',
    '        Invoke-WithRetry { Move-Item -LiteralPath $entry.FullName -Destination $bakTarget -Force }',
    '        $movedOld.Add($entry.Name)',
    '      }',
    '',
    '      Write-Log "Installing new portable entries from $sourceRoot"',
    '      $newEntries = @(Get-ChildItem -LiteralPath $sourceRoot -Force)',
    '      foreach ($entry in $newEntries) {',
    '        if (Test-IsProtectedName $entry.Name) { continue }',
    '        $dstTarget = Join-Path $portableDir $entry.Name',
    '        Invoke-WithRetry { Move-OrCopyTree -src $entry.FullName -dst $dstTarget }',
    '        $installedNew.Add($entry.Name)',
    '      }',
    '',
    "      if (-not (Test-Path -LiteralPath (Join-Path $portableDir 'Kitsune.exe'))) {",
    '        throw "Verification failed: Kitsune.exe missing after portable swap."',
    '      }',
    "      if (-not (Test-Path -LiteralPath (Join-Path $portableDir 'resources\\app\\dist-electron\\main.cjs'))) {",
    '        throw "Verification failed: resources\\app\\dist-electron\\main.cjs missing after portable swap."',
    '      }',
    '    } catch {',
    '      $swapErr = $_',
    '      Write-Log "Portable swap failed, rolling back: $swapErr"',
    '      try {',
    '        foreach ($name in $installedNew) {',
    '          if (Test-IsProtectedName $name) { continue }',
    '          $p = Join-Path $portableDir $name',
    '          if (Test-Path -LiteralPath $p) {',
    '            Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue',
    '          }',
    '        }',
    '        foreach ($name in $movedOld) {',
    '          if (Test-IsProtectedName $name) { continue }',
    '          $srcBak = Join-Path $backupDir $name',
    '          $dstOrig = Join-Path $portableDir $name',
    '          if (Test-Path -LiteralPath $srcBak) {',
    '            Move-Item -LiteralPath $srcBak -Destination $dstOrig -Force -ErrorAction SilentlyContinue',
    '          }',
    '        }',
    '        if (Test-Path -LiteralPath $backupDir) {',
    '          Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue',
    '        }',
    '      } catch {',
    '        Write-Log "Portable rollback encountered error: $_"',
    '      }',
    '      throw $swapErr',
    '    }',
    '',
    '    Write-Log "Portable swap verified; relaunching $exePath"',
    '    if (Test-Path -LiteralPath $exePath) {',
    '      Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '      Start-Process -FilePath $exePath -WorkingDirectory $portableDir',
    '    }',
    '    try { if (Test-Path -LiteralPath $backupDir) { Remove-Item -LiteralPath $backupDir -Recurse -Force } } catch {}',
    '    try { if (Test-Path -LiteralPath $updatesVersionDir) { Remove-Item -LiteralPath $updatesVersionDir -Recurse -Force } } catch {}',
    '  }',
    '  Write-Log "Updater apply completed successfully"',
    '} catch {',
    '  Write-Log "Updater apply ERROR: $_"',
    '  $exitCode = 1',
    '} finally {',
    '  try {',
    '    if ($PSCommandPath -and (Test-Path -LiteralPath $PSCommandPath)) {',
    '      Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
    '    }',
    '  } catch {}',
    '}',
    'exit $exitCode',
    '',
  ];

  return lines.join('\r\n');
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function isInsideDir(parentDir: string, candidatePath: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const a = process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  const b = process.platform === 'win32' ? resolvedParent.toLowerCase() : resolvedParent;
  const rel = path.relative(b, a);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function verifyRendererIntegrity(rendererDir: string): { ok: true } | { ok: false; reason: string } {
  const integrityPath = path.join(rendererDir, 'integrity.json');
  if (!fs.existsSync(integrityPath)) return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(integrityPath, 'utf8'));
  } catch (err) {
    return { ok: false, reason: `invalid integrity.json: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: 'invalid integrity.json root' };
  const entries = isPlainObject(parsed.files) ? parsed.files : parsed;

  for (const [rel, meta] of Object.entries(entries)) {
    if (!isPlainObject(meta) || typeof meta.sha256 !== 'string') continue;
    const expected = meta.sha256.trim().toLowerCase();
    if (!SHA256_EXACT_RE.test(expected)) continue;
    if (path.isAbsolute(rel) || rel.includes('\0')) {
      return { ok: false, reason: `unsafe path in integrity.json: ${rel}` };
    }
    const target = path.resolve(rendererDir, rel);
    if (!isInsideDir(rendererDir, target)) {
      return { ok: false, reason: `path traversal in integrity.json: ${rel}` };
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return { ok: false, reason: `missing renderer file: ${rel}` };
    }
    if (sha256File(target) !== expected) {
      return { ok: false, reason: `checksum mismatch for renderer file: ${rel}` };
    }
  }
  return { ok: true };
}

/**
 * Validates an extracted staging directory for either `'app'` or `'portable'` package layout.
 */
export function validateStagedUpdate(
  stagingDir: string,
  packageKind: UpdatePackageKind,
): { ok: true; appRoot: string } | { ok: false; reason: string } {
  if (!fs.existsSync(stagingDir) || !fs.statSync(stagingDir).isDirectory()) {
    return { ok: false, reason: 'staging directory does not exist' };
  }

  let appRootDir: string | null = null;

  if (packageKind === 'app') {
    const candidates = [
      path.join(stagingDir, 'app'),
      path.join(stagingDir, 'resources', 'app'),
      stagingDir,
    ];
    for (const cand of candidates) {
      const mainCjs = path.join(cand, 'dist-electron', 'main.cjs');
      if (fs.existsSync(mainCjs) && fs.statSync(mainCjs).isFile() && fs.statSync(mainCjs).size > 0) {
        appRootDir = cand;
        break;
      }
    }
    if (!appRootDir) {
      return { ok: false, reason: 'missing app/dist-electron/main.cjs' };
    }
  } else {
    let portableRootDir: string | null = null;
    if (fs.existsSync(path.join(stagingDir, 'Kitsune.exe'))) {
      portableRootDir = stagingDir;
    } else {
      for (const entry of fs.readdirSync(stagingDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const cand = path.join(stagingDir, entry.name);
        if (fs.existsSync(path.join(cand, 'Kitsune.exe'))) {
          portableRootDir = cand;
          break;
        }
      }
    }
    if (!portableRootDir) {
      return { ok: false, reason: 'missing Kitsune.exe in extracted portable package' };
    }
    const exeStat = fs.statSync(path.join(portableRootDir, 'Kitsune.exe'));
    if (!exeStat.isFile() || exeStat.size <= 0) {
      return { ok: false, reason: 'invalid Kitsune.exe in extracted portable package' };
    }
    const candApp = path.join(portableRootDir, 'resources', 'app');
    const mainCjs = path.join(candApp, 'dist-electron', 'main.cjs');
    if (!fs.existsSync(mainCjs) || !fs.statSync(mainCjs).isFile() || fs.statSync(mainCjs).size <= 0) {
      return { ok: false, reason: 'missing resources/app/dist-electron/main.cjs' };
    }
    appRootDir = candApp;
  }

  const rendererCheck = verifyRendererIntegrity(path.join(appRootDir, 'vendor', 'renderer'));
  if (!rendererCheck.ok) return rendererCheck;

  return { ok: true, appRoot: appRootDir };
}

export function computeCanAutoApply(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  exePath: string,
): boolean {
  if (platform !== 'win32' || !isPackaged) return false;
  const trimmed = typeof exePath === 'string' ? exePath.trim() : '';
  if (!trimmed) return false;
  const normalizedSlashes = trimmed.replace(/\\/g, '/').toLowerCase();
  if (normalizedSlashes.includes('/node_modules/')) return false;
  const portableDir = path.dirname(trimmed);
  const resourcesApp = path.join(portableDir, 'resources', 'app');
  try {
    return fs.statSync(resourcesApp).isDirectory();
  } catch {
    return false;
  }
}

function defaultExtractZipWindows(
  zipPath: string,
  destDir: string,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Update extraction cancelled.'));
      return;
    }
    fs.mkdirSync(destDir, { recursive: true });
    const command = `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath ${psStringExpr(zipPath)} -DestinationPath ${psStringExpr(destDir)} -Force`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk;
    });

    const onAbort = () => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.once('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.once('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        reject(new Error('Update extraction cancelled.'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        const detail = stderr.trim().split(/\r?\n/).slice(-3).join(' ').trim();
        reject(new Error(detail || `Expand-Archive exited with code ${code ?? 'unknown'}`));
      }
    });
  });
}

function resolveWindowsPowerShellPath(): string {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* continue */
    }
  }
  return 'powershell.exe';
}

function resolveWindowsWScriptPath(): string {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.win32.join(systemRoot, 'System32', 'wscript.exe'),
    'C:\\Windows\\System32\\wscript.exe',
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* continue */
    }
  }
  return 'wscript.exe';
}

function vbsStringExpr(value: string): string {
  const parts: string[] = [];
  let chunk = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      chunk += value[i] === '"' ? '""' : value[i];
    } else {
      if (chunk.length > 0) {
        parts.push(`"${chunk}"`);
        chunk = '';
      }
      parts.push(`ChrW(${code})`);
    }
  }
  if (chunk.length > 0 || parts.length === 0) {
    parts.push(`"${chunk}"`);
  }
  return parts.join(' & ');
}

function envWithoutElectronRunAsNode(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.toUpperCase() === 'ELECTRON_RUN_AS_NODE') continue;
    env[k] = v;
  }
  return env;
}

/**
 * Launches a Windows PowerShell 5.1 self-update apply script in its own hidden console session
 * so it reliably executes `-File` and survives immediate parent process termination (`app.exit(0)`).
 *
 * Avoids Node's `spawn(..., { detached: true })` which passes Win32 `DETACHED_PROCESS` and causes
 * Windows PowerShell 5.1 to exit 0 immediately without running `-File`.
 * Falls back to `wscript.exe //B //NoLogo` + `WScript.Shell.Run(..., 0, False)` if `Start-Process` fails.
 */
export function launchWindowsApplyScript(scriptPath: string): void {
  const resolvedScript = path.win32.resolve(scriptPath);
  const psExe = resolveWindowsPowerShellPath();
  const cleanEnv = envWithoutElectronRunAsNode();

  const startCommand = [
    `$p = ${psStringExpr(resolvedScript)}`,
    `Start-Process -FilePath ${psStringExpr(psExe)} -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',([char]34 + $p + [char]34)) -WindowStyle Hidden`,
  ].join('; ');

  const psResult = spawnSync(
    psExe,
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', startCommand],
    {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 10_000,
      env: cleanEnv,
    },
  );

  if (!psResult.error && psResult.status === 0) {
    return;
  }

  const psReason = psResult.error
    ? psResult.error.message
    : psResult.signal
      ? `terminated by signal ${psResult.signal}`
      : `exited with code ${psResult.status ?? 'unknown'}`;

  const vbsDir = path.dirname(resolvedScript);
  const vbsPath = path.join(
    vbsDir,
    `kitsune-launch-update-${process.pid}-${crypto.randomBytes(4).toString('hex')}.vbs`,
  );
  const cmdLine = `"${psExe}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${resolvedScript}"`;
  const vbsContent = `CreateObject("WScript.Shell").Run ${vbsStringExpr(cmdLine)}, 0, False\r\n`;

  let vbsReason = 'unknown error';
  try {
    fs.mkdirSync(vbsDir, { recursive: true });
    fs.writeFileSync(vbsPath, vbsContent, 'ascii');
    const wscriptExe = resolveWindowsWScriptPath();
    const vbsResult = spawnSync(wscriptExe, ['//B', '//NoLogo', vbsPath], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5_000,
      env: cleanEnv,
    });
    if (!vbsResult.error && vbsResult.status === 0) {
      return;
    }
    vbsReason = vbsResult.error
      ? vbsResult.error.message
      : vbsResult.signal
        ? `terminated by signal ${vbsResult.signal}`
        : `exited with code ${vbsResult.status ?? 'unknown'}`;
  } catch (err) {
    vbsReason = formatError(err);
  } finally {
    try {
      fs.rmSync(vbsPath, { force: true });
    } catch {
      /* ignore cleanup error */
    }
  }

  throw new Error(
    `Failed to launch Windows apply script (${resolvedScript}): Start-Process failed (${psReason}); WScript fallback failed (${vbsReason}).`,
  );
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return 'Request timed out while contacting GitHub.';
    }
    return err.message || err.name;
  }
  return String(err ?? 'Unknown error');
}

export class PortableUpdater {
  private readonly currentVersion: string;
  private readonly homeDir: string;
  private readonly exePath: string;
  private readonly electronVersion: string;
  private readonly canAutoApply: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly extractZip: (zipPath: string, destDir: string, signal?: AbortSignal) => Promise<void>;
  private readonly spawnApplyScript: (scriptPath: string) => void;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly tempDir: string;
  private readonly pid: number;
  private readonly startupCheckDelayMs: number;
  private readonly onStatus?: (status: UpdateStatus) => void;
  private readonly onPrepareQuit?: () => void | Promise<void>;

  private config: UpdaterConfig;
  private status: UpdateStatus;
  private pendingRelease: PendingRelease | null = null;
  private inFlightCheck: Promise<UpdateStatus> | null = null;
  private inFlightDownload: Promise<UpdateStatus> | null = null;
  private downloadAbort: AbortController | null = null;
  private startupTimer: NodeJS.Timeout | null = null;

  constructor(opts: PortableUpdaterOptions) {
    this.currentVersion = normalizeVersion(opts.currentVersion || '0.0.0');
    this.homeDir = opts.homeDir;
    this.exePath = opts.exePath;
    this.electronVersion = normalizeVersion(opts.electronVersion ?? process.versions.electron ?? '');
    this.canAutoApply = computeCanAutoApply(
      opts.platform ?? process.platform,
      opts.isPackaged,
      opts.exePath,
    );
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.extractZip = opts.extractZip ?? defaultExtractZipWindows;
    this.spawnApplyScript = opts.spawnApplyScript ?? launchWindowsApplyScript;
    this.openExternal = opts.openExternal ?? ((url: string) => shell.openExternal(url));
    this.tempDir = opts.tempDir ?? os.tmpdir();
    this.pid = opts.pid ?? process.pid;
    this.startupCheckDelayMs = opts.startupCheckDelayMs ?? DEFAULT_STARTUP_CHECK_DELAY_MS;
    this.onStatus = opts.onStatus;
    this.onPrepareQuit = opts.onPrepareQuit;

    this.config = readUpdaterConfig(this.homeDir);
    this.status = {
      phase: 'idle',
      currentVersion: this.currentVersion,
      canAutoApply: this.canAutoApply,
      autoCheckOnStart: this.config.autoCheckOnStart,
      mirrorPrefix: this.config.mirrorPrefix,
    };
  }

  private emitStatus(patch: Partial<UpdateStatus>): UpdateStatus {
    this.status = {
      ...this.status,
      ...patch,
      currentVersion: this.currentVersion,
      canAutoApply: this.canAutoApply,
      autoCheckOnStart: this.config.autoCheckOnStart,
      mirrorPrefix: this.config.mirrorPrefix,
    };
    const snapshot = this.getStatus();
    try {
      this.onStatus?.(snapshot);
    } catch {
      /* ignore listener errors */
    }
    return snapshot;
  }

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  getConfig(): UpdaterConfig {
    return { ...this.config };
  }

  setConfig(patch: Partial<UpdaterConfig> | unknown): UpdateStatus {
    this.config = writeUpdaterConfig(this.homeDir, patch);
    return this.emitStatus({
      autoCheckOnStart: this.config.autoCheckOnStart,
      mirrorPrefix: this.config.mirrorPrefix,
    });
  }

  scheduleStartupCheck(): void {
    if (!this.config.autoCheckOnStart) return;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkForUpdates({ silent: true });
    }, this.startupCheckDelayMs);
    if (typeof this.startupTimer.unref === 'function') {
      this.startupTimer.unref();
    }
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    this.downloadAbort?.abort();
    this.downloadAbort = null;
  }

  private updatesRootDir(): string {
    return path.join(this.homeDir, 'updates');
  }

  private versionUpdateDir(version: string): string {
    const safeVersion = normalizeVersion(version).replace(/[^0-9A-Za-z._-]/g, '_');
    return path.join(this.updatesRootDir(), safeVersion);
  }

  private readValidReadyMarker(
    version: string,
    expectedPkg: SelectedReleasePackage,
  ): ReadyMarker | null {
    const dir = this.versionUpdateDir(version);
    const markerPath = path.join(dir, 'ready.json');
    const stagingDir = path.join(dir, 'staging');
    if (!fs.existsSync(markerPath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as unknown;
      if (!isPlainObject(raw)) return null;
      const mVersion = typeof raw.version === 'string' ? normalizeVersion(raw.version) : '';
      const mKind = raw.packageKind === 'app' || raw.packageKind === 'portable' ? raw.packageKind : null;
      const mAsset = typeof raw.assetName === 'string' ? raw.assetName : '';
      const mSha = typeof raw.sha256 === 'string' ? raw.sha256.toLowerCase() : '';
      const mStagedAt = typeof raw.stagedAt === 'string' ? raw.stagedAt : '';
      if (mVersion !== normalizeVersion(version) || !mKind || mKind !== expectedPkg.packageKind) {
        return null;
      }
      if (mAsset !== expectedPkg.assetName) return null;
      if (expectedPkg.sha256 && mSha !== expectedPkg.sha256.toLowerCase()) return null;
      const check = validateStagedUpdate(stagingDir, mKind);
      if (!check.ok) return null;
      return {
        version: mVersion,
        packageKind: mKind,
        assetName: mAsset,
        sha256: mSha,
        stagedAt: mStagedAt,
      };
    } catch {
      return null;
    }
  }

  private pruneOldUpdateDirs(keepVersion?: string): void {
    const root = this.updatesRootDir();
    if (!fs.existsSync(root)) return;
    const keepSafe = keepVersion ? normalizeVersion(keepVersion).replace(/[^0-9A-Za-z._-]/g, '_') : null;
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (keepSafe && entry.name === keepSafe) continue;
        fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
      }
    } catch {
      /* best-effort cleanup */
    }
  }

  private async fetchJsonWithTimeout<T>(
    url: string,
    headers: Record<string, string>,
    expectedSha256?: string,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 403 || res.status === 429) {
          throw new Error(`GitHub API rate limit exceeded (HTTP ${res.status}).`);
        }
        if (res.status === 404) {
          throw new Error('No GitHub releases published yet (HTTP 404).');
        }
        throw new Error(`GitHub request failed (HTTP ${res.status}).`);
      }
      if (!expectedSha256) return (await res.json()) as T;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== expectedSha256) {
        throw new Error('SHA-256 does not match the digest published by GitHub.');
      }
      return JSON.parse(bytes.toString('utf8')) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchManifestForRelease(
    release: GitHubRelease,
    expectedVersion: string,
  ): Promise<UpdateManifest | null> {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const manifestAsset = findReleaseAssetByName(assets, UPDATE_MANIFEST_ASSET_NAME);
    if (!manifestAsset?.browser_download_url) return null;

    // The manifest carries the package hashes, so a mirror may only serve it when GitHub's digest can prove it
    const digest = sha256FromAssetDigest(manifestAsset);
    const urls = buildDownloadUrls(
      manifestAsset.browser_download_url,
      digest ? this.config.mirrorPrefix : '',
    );
    for (const url of urls) {
      try {
        const raw = await this.fetchJsonWithTimeout<unknown>(
          url,
          { Accept: 'application/json', 'User-Agent': `Kitsune/${this.currentVersion}` },
          digest,
        );
        const validated = validateUpdateManifest(raw);
        if (validated && normalizeVersion(validated.version) === normalizeVersion(expectedVersion)) {
          return validated;
        }
      } catch (err) {
        console.warn('[updater] update-manifest fetch failed:', url, formatError(err));
      }
    }
    return null;
  }

  async checkForUpdates(options?: { silent?: boolean }): Promise<UpdateStatus> {
    const silent = options?.silent === true;
    if (
      this.status.phase === 'downloading' ||
      this.status.phase === 'verifying' ||
      this.status.phase === 'installing'
    ) {
      return this.getStatus();
    }
    if (this.inFlightCheck) return this.inFlightCheck;

    const task = this.runCheckForUpdates(silent).finally(() => {
      if (this.inFlightCheck === task) this.inFlightCheck = null;
    });
    this.inFlightCheck = task;
    return task;
  }

  private async runCheckForUpdates(silent: boolean): Promise<UpdateStatus> {
    if (!silent) {
      this.emitStatus({ phase: 'checking', error: undefined });
    }
    const checkedAt = new Date().toISOString();

    try {
      const release = await this.fetchJsonWithTimeout<GitHubRelease>(GITHUB_LATEST_RELEASE_API, {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Kitsune/${this.currentVersion}`,
        'X-GitHub-Api-Version': '2022-11-28',
      });

      if (!release || typeof release.tag_name !== 'string' || !release.tag_name.trim()) {
        throw new Error('Invalid GitHub release payload: missing tag_name.');
      }

      const latestVersion = normalizeVersion(release.tag_name);
      const releaseUrl =
        release.html_url && canOpenExternal(release.html_url)
          ? release.html_url.trim()
          : GITHUB_RELEASES_URL;
      const releaseName =
        typeof release.name === 'string' && release.name.trim()
          ? release.name.trim()
          : `Kitsune v${latestVersion}`;
      const releaseNotes = cleanReleaseNotes(release.body);
      const publishedAt =
        typeof release.published_at === 'string' && release.published_at.trim()
          ? release.published_at.trim()
          : undefined;

      if (compareSemver(latestVersion, this.currentVersion) <= 0) {
        this.pendingRelease = null;
        this.pruneOldUpdateDirs();
        return this.emitStatus({
          phase: 'up-to-date',
          latestVersion,
          packageKind: undefined,
          assetName: undefined,
          progress: undefined,
          downloadedBytes: undefined,
          totalBytes: undefined,
          releaseName,
          releaseNotes,
          releaseUrl,
          publishedAt,
          checkedAt,
          error: undefined,
        });
      }

      const manifest = await this.fetchManifestForRelease(release, latestVersion);
      const selected = selectReleasePackage(release, manifest, this.electronVersion, this.canAutoApply);
      if (!selected) {
        this.pendingRelease = null;
        if (silent) {
          console.warn('[updater] silent check found release without compatible Windows asset:', latestVersion);
          return this.getStatus();
        }
        return this.emitStatus({
          phase: 'error',
          latestVersion,
          releaseName,
          releaseNotes,
          releaseUrl,
          publishedAt,
          checkedAt,
          error: 'No compatible Windows release asset found for this release.',
        });
      }

      this.pendingRelease = {
        version: latestVersion,
        pkg: selected,
        releaseName,
        releaseNotes,
        releaseUrl,
        publishedAt,
      };

      const staged = this.readValidReadyMarker(latestVersion, selected);
      if (staged) {
        return this.emitStatus({
          phase: 'ready',
          latestVersion,
          packageKind: selected.packageKind,
          assetName: selected.assetName,
          progress: 100,
          downloadedBytes: selected.size,
          totalBytes: selected.size,
          releaseName,
          releaseNotes,
          releaseUrl,
          publishedAt,
          checkedAt,
          error: undefined,
        });
      }

      return this.emitStatus({
        phase: 'available',
        latestVersion,
        packageKind: selected.packageKind,
        assetName: selected.assetName,
        progress: undefined,
        downloadedBytes: undefined,
        totalBytes: selected.size,
        releaseName,
        releaseNotes,
        releaseUrl,
        publishedAt,
        checkedAt,
        error: undefined,
      });
    } catch (err) {
      const message = formatError(err);
      if (silent) {
        console.warn('[updater] silent startup update check failed:', message);
        return this.getStatus();
      }
      return this.emitStatus({
        phase: 'error',
        checkedAt,
        error: message,
      });
    }
  }

  async downloadUpdate(): Promise<UpdateStatus> {
    if (this.inFlightDownload) return this.inFlightDownload;
    if (this.status.phase === 'ready' || this.status.phase === 'installing') {
      return this.getStatus();
    }
    if (!this.pendingRelease) {
      const checked = await this.checkForUpdates({ silent: false });
      if (!this.pendingRelease || checked.phase === 'ready') {
        return this.getStatus();
      }
    }

    const pending = this.pendingRelease;
    const task = this.runDownloadUpdate(pending).finally(() => {
      if (this.inFlightDownload === task) this.inFlightDownload = null;
    });
    this.inFlightDownload = task;
    return task;
  }

  private async streamUrlToFile(
    url: string,
    destPath: string,
    expectedSize: number | undefined,
    signal: AbortSignal,
  ): Promise<{ sha256: string; downloadedBytes: number; totalBytes?: number }> {
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': `Kitsune/${this.currentVersion}`,
        Accept: 'application/octet-stream',
      },
      signal,
    });
    if (!res.ok) {
      throw new Error(`Download failed (HTTP ${res.status})`);
    }

    const headerLen = Number(res.headers.get('content-length'));
    const totalBytes =
      Number.isFinite(headerLen) && headerLen > 0 ? headerLen : expectedSize;

    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destPath);
    let downloadedBytes = 0;
    let lastEmitAt = 0;
    let lastPct = -1;
    let streamError: Error | null = null;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let rejectStreamError: ((err: Error) => void) | null = null;
    let streamErrorSettled = false;

    const streamErrorPromise = new Promise<never>((_resolve, reject) => {
      rejectStreamError = reject;
    });
    // Prevent unhandled rejection when the download completes without stream errors.
    streamErrorPromise.catch(() => undefined);

    const cancelResponseBody = () => {
      try {
        if (activeReader) {
          activeReader.cancel().catch(() => undefined);
        } else if (res.body && typeof res.body.cancel === 'function' && !res.body.locked) {
          res.body.cancel().catch(() => undefined);
        }
      } catch {
        /* ignore cancel error */
      }
    };

    const failStream = (err: unknown) => {
      const normalized = err instanceof Error ? err : new Error(String(err));
      if (!streamError) {
        streamError = normalized;
      }
      if (!out.destroyed) {
        out.destroy();
      }
      cancelResponseBody();
      if (!streamErrorSettled) {
        streamErrorSettled = true;
        rejectStreamError?.(streamError);
      }
    };

    // Keep an error listener attached for the full lifetime of `out` so async
    // open/write/destroy errors (e.g. ENOSPC, EBUSY, AV lock) never go unhandled
    // and crash the Electron main process.
    out.on('error', failStream);

    const waitForCloseBestEffort = () =>
      new Promise<void>((resolve) => {
        if (out.closed || typeof out.once !== 'function') {
          resolve();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 250);
        if (typeof timer.unref === 'function') {
          timer.unref();
        }
        out.once('close', finish);
      });

    const emitProgress = (force: boolean) => {
      const now = Date.now();
      const pct =
        totalBytes && totalBytes > 0
          ? Math.min(100, Math.max(0, Math.round((downloadedBytes / totalBytes) * 100)))
          : 0;
      if (force || now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS || (totalBytes && pct >= lastPct + 1)) {
        lastEmitAt = now;
        lastPct = pct;
        this.emitStatus({
          phase: 'downloading',
          progress: pct,
          downloadedBytes,
          totalBytes,
          error: undefined,
        });
      }
    };

    const writeChunk = async (buf: Uint8Array): Promise<void> => {
      if (streamError) throw streamError;
      if (out.destroyed) throw new Error('Download write stream closed unexpectedly.');
      if (buf.byteLength === 0) return;
      hash.update(buf);
      downloadedBytes += buf.byteLength;
      if (!out.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          if (streamError) {
            reject(streamError);
            return;
          }
          if (out.destroyed) {
            reject(new Error('Download write stream closed unexpectedly.'));
            return;
          }
          let done = false;
          const cleanup = () => {
            out.off('drain', onDrain);
            out.off('error', onError);
            out.off('close', onClose);
          };
          const onDrain = () => {
            if (done) return;
            done = true;
            cleanup();
            resolve();
          };
          const onError = (err: Error) => {
            if (done) return;
            done = true;
            cleanup();
            reject(streamError ?? err);
          };
          const onClose = () => {
            if (done) return;
            done = true;
            cleanup();
            reject(streamError ?? new Error('Download write stream closed unexpectedly.'));
          };
          out.once('drain', onDrain);
          out.once('error', onError);
          out.once('close', onClose);
        });
      }
      if (streamError) throw streamError;
      emitProgress(false);
    };

    try {
      emitProgress(true);
      if (streamError) throw streamError;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        activeReader = reader;
        try {
          while (true) {
            if (streamError) throw streamError;
            if (signal.aborted) {
              await reader.cancel().catch(() => undefined);
              throw new Error('Download cancelled.');
            }
            const { done, value } = await Promise.race([reader.read(), streamErrorPromise]);
            if (streamError) throw streamError;
            if (done) break;
            if (value) await writeChunk(value);
          }
        } finally {
          activeReader = null;
          try {
            reader.releaseLock();
          } catch {
            /* ignore if stream already errored/cancelled */
          }
        }
      } else {
        const ab = await Promise.race([res.arrayBuffer(), streamErrorPromise]);
        if (streamError) throw streamError;
        if (signal.aborted) throw new Error('Download cancelled.');
        await writeChunk(new Uint8Array(ab));
      }

      if (streamError) throw streamError;

      await new Promise<void>((resolve, reject) => {
        if (streamError) {
          reject(streamError);
          return;
        }
        if (out.destroyed) {
          reject(new Error('Download write stream closed unexpectedly.'));
          return;
        }
        let done = false;
        const cleanup = () => {
          out.off('finish', onFinish);
          out.off('error', onError);
          out.off('close', onClose);
        };
        const onFinish = () => {
          if (done) return;
          done = true;
          cleanup();
          if (streamError) reject(streamError);
          else resolve();
        };
        const onError = (err: Error) => {
          if (done) return;
          done = true;
          cleanup();
          reject(streamError ?? err);
        };
        const onClose = () => {
          if (done) return;
          done = true;
          cleanup();
          reject(streamError ?? new Error('Download write stream closed unexpectedly.'));
        };
        out.once('finish', onFinish);
        out.once('error', onError);
        out.once('close', onClose);
        out.end();
      });

      if (streamError) throw streamError;

      emitProgress(true);
      return {
        sha256: hash.digest('hex'),
        downloadedBytes,
        totalBytes: totalBytes ?? downloadedBytes,
      };
    } catch (err) {
      failStream(streamError ?? err);
      await waitForCloseBestEffort();
      try {
        fs.rmSync(destPath, { force: true });
      } catch {
        /* ignore cleanup error */
      }
      throw streamError ?? err;
    }
  }

  private async runDownloadUpdate(pending: PendingRelease): Promise<UpdateStatus> {
    const abort = new AbortController();
    this.downloadAbort = abort;

    const updatesDir = this.versionUpdateDir(pending.version);
    const tmpZipPath = path.join(updatesDir, 'package.zip.tmp');
    const zipPath = path.join(updatesDir, 'package.zip');
    const stagingDir = path.join(updatesDir, 'staging');
    const readyMarkerPath = path.join(updatesDir, 'ready.json');

    try {
      fs.mkdirSync(updatesDir, { recursive: true });
      fs.rmSync(tmpZipPath, { force: true });
      fs.rmSync(zipPath, { force: true });
      fs.rmSync(readyMarkerPath, { force: true });
      fs.rmSync(stagingDir, { recursive: true, force: true });

      this.emitStatus({
        phase: 'downloading',
        latestVersion: pending.version,
        packageKind: pending.pkg.packageKind,
        assetName: pending.pkg.assetName,
        progress: 0,
        downloadedBytes: 0,
        totalBytes: pending.pkg.size,
        releaseName: pending.releaseName,
        releaseNotes: pending.releaseNotes,
        releaseUrl: pending.releaseUrl,
        publishedAt: pending.publishedAt,
        error: undefined,
      });

      const expectedSha256 = pending.pkg.sha256?.toLowerCase();
      if (!expectedSha256) {
        throw new Error('This release has no published SHA-256, so the update cannot be verified.');
      }

      const urls = buildDownloadUrls(pending.pkg.downloadUrl, this.config.mirrorPrefix);
      if (urls.length === 0) {
        throw new Error('No valid download URL available for this release.');
      }

      let downloadResult: { sha256: string; downloadedBytes: number; totalBytes?: number } | null = null;
      let lastError: unknown = null;

      for (let i = 0; i < urls.length; i += 1) {
        if (abort.signal.aborted) break;
        const url = urls[i];
        try {
          downloadResult = await this.streamUrlToFile(url, tmpZipPath, pending.pkg.size, abort.signal);
          break;
        } catch (err) {
          lastError = err;
          if (abort.signal.aborted) break;
          if (i + 1 < urls.length) {
            console.warn('[updater] mirror download failed, falling back to direct GitHub:', formatError(err));
          }
        }
      }

      if (abort.signal.aborted) {
        fs.rmSync(tmpZipPath, { force: true });
        return this.emitStatus({
          phase: this.pendingRelease ? 'available' : 'idle',
          progress: undefined,
          downloadedBytes: undefined,
          error: undefined,
        });
      }

      if (!downloadResult) {
        throw lastError ?? new Error('Download failed.');
      }

      fs.renameSync(tmpZipPath, zipPath);

      this.emitStatus({
        phase: 'verifying',
        progress: 100,
        downloadedBytes: downloadResult.downloadedBytes,
        totalBytes: downloadResult.totalBytes ?? downloadResult.downloadedBytes,
        error: undefined,
      });

      if (downloadResult.sha256.toLowerCase() !== expectedSha256) {
        fs.rmSync(zipPath, { force: true });
        throw new Error(
          `SHA-256 verification failed (expected ${expectedSha256.slice(0, 12)}…, got ${downloadResult.sha256.slice(0, 12)}…).`,
        );
      }

      await this.extractZip(zipPath, stagingDir, abort.signal);

      if (abort.signal.aborted) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        fs.rmSync(zipPath, { force: true });
        return this.emitStatus({
          phase: this.pendingRelease ? 'available' : 'idle',
          progress: undefined,
          downloadedBytes: undefined,
          error: undefined,
        });
      }

      const validation = validateStagedUpdate(stagingDir, pending.pkg.packageKind);
      if (!validation.ok) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        fs.rmSync(zipPath, { force: true });
        throw new Error(`Extracted update failed validation: ${validation.reason}`);
      }

      const marker: ReadyMarker = {
        version: pending.version,
        packageKind: pending.pkg.packageKind,
        assetName: pending.pkg.assetName,
        sha256: downloadResult.sha256.toLowerCase(),
        stagedAt: new Date().toISOString(),
      };
      const markerTmp = `${readyMarkerPath}.tmp`;
      fs.writeFileSync(markerTmp, JSON.stringify(marker, null, 2) + '\n', 'utf8');
      fs.renameSync(markerTmp, readyMarkerPath);

      // Clean up archive now that verified files are staged.
      fs.rmSync(zipPath, { force: true });
      this.pruneOldUpdateDirs(pending.version);

      return this.emitStatus({
        phase: 'ready',
        progress: 100,
        downloadedBytes: downloadResult.totalBytes ?? downloadResult.downloadedBytes,
        totalBytes: downloadResult.totalBytes ?? downloadResult.downloadedBytes,
        error: undefined,
      });
    } catch (err) {
      fs.rmSync(tmpZipPath, { force: true });
      if (abort.signal.aborted) {
        return this.emitStatus({
          phase: this.pendingRelease ? 'available' : 'idle',
          progress: undefined,
          downloadedBytes: undefined,
          error: undefined,
        });
      }
      return this.emitStatus({
        phase: 'error',
        progress: undefined,
        downloadedBytes: undefined,
        error: formatError(err),
      });
    } finally {
      if (this.downloadAbort === abort) {
        this.downloadAbort = null;
      }
    }
  }

  cancelUpdate(): UpdateStatus {
    if (this.downloadAbort) {
      this.downloadAbort.abort();
      this.downloadAbort = null;
    }
    if (this.status.phase === 'downloading' || this.status.phase === 'verifying') {
      return this.emitStatus({
        phase: this.pendingRelease ? 'available' : 'idle',
        progress: undefined,
        downloadedBytes: undefined,
        error: undefined,
      });
    }
    return this.getStatus();
  }

  async applyUpdate(): Promise<UpdateStatus> {
    if (
      this.status.phase === 'installing' ||
      this.status.phase === 'downloading' ||
      this.status.phase === 'verifying'
    ) {
      return this.getStatus();
    }

    if (this.status.phase === 'available' || this.status.phase === 'error') {
      return this.downloadUpdate();
    }

    if (this.status.phase !== 'ready') {
      return this.getStatus();
    }

    if (!this.canAutoApply) {
      await this.openReleasesPage();
      return this.emitStatus({
        phase: 'error',
        error: 'Automatic installation requires the packaged Windows portable build. Opened GitHub Releases.',
      });
    }

    const version = this.status.latestVersion ?? this.pendingRelease?.version;
    const packageKind = this.status.packageKind ?? this.pendingRelease?.pkg.packageKind ?? 'portable';
    if (!version) {
      return this.emitStatus({ phase: 'error', error: 'No staged update version available.' });
    }

    const updatesVersionDir = this.versionUpdateDir(version);
    const stagingDir = path.join(updatesVersionDir, 'staging');
    const validation = validateStagedUpdate(stagingDir, packageKind);
    if (!validation.ok) {
      fs.rmSync(path.join(updatesVersionDir, 'ready.json'), { force: true });
      return this.emitStatus({
        phase: 'error',
        error: `Staged update is no longer valid (${validation.reason}). Please download again.`,
      });
    }

    const portableDir = path.dirname(this.exePath);
    const scriptContent = buildWindowsApplyScript({
      oldPid: this.pid,
      portableDir,
      stagingDir,
      updatesVersionDir,
      packageKind,
      exePath: this.exePath,
      logPath: path.join(this.homeDir, 'logs', 'updater-apply.log'),
    });

    const scriptPath = path.join(this.tempDir, `kitsune-apply-update-${this.pid}.ps1`);
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    // Pure ASCII (UTF-8 without BOM), CRLF line endings.
    fs.writeFileSync(scriptPath, scriptContent, 'utf8');

    const status = this.emitStatus({
      phase: 'installing',
      error: undefined,
    });

    try {
      this.spawnApplyScript(scriptPath);
    } catch (err) {
      fs.rmSync(scriptPath, { force: true });
      return this.emitStatus({
        phase: 'error',
        error: `Failed to launch update installer: ${formatError(err)}`,
      });
    }

    await this.onPrepareQuit?.();
    return status;
  }

  async openReleasesPage(): Promise<boolean> {
    const target =
      this.status.releaseUrl && canOpenExternal(this.status.releaseUrl)
        ? this.status.releaseUrl
        : GITHUB_RELEASES_URL;
    if (!canOpenExternal(target)) return false;
    try {
      await this.openExternal(target);
      return true;
    } catch (err) {
      console.warn('[updater] openReleasesPage failed:', formatError(err));
      return false;
    }
  }

  async handleRpc(raw: unknown): Promise<UpdateStatus> {
    if (!isPlainObject(raw) || typeof raw.action !== 'string') {
      return this.getStatus();
    }
    const req = raw as UpdaterRpcRequest;
    switch (req.action) {
      case 'status':
      case 'getConfig':
        return this.getStatus();
      case 'setConfig':
        return this.setConfig({
          ...(req.autoCheckOnStart !== undefined ? { autoCheckOnStart: req.autoCheckOnStart } : {}),
          ...(req.mirrorPrefix !== undefined ? { mirrorPrefix: req.mirrorPrefix } : {}),
        });
      case 'check':
        return this.checkForUpdates({ silent: false });
      case 'download':
        return this.downloadUpdate();
      case 'apply':
        return this.applyUpdate();
      case 'cancel':
        return this.cancelUpdate();
      default:
        return this.getStatus();
    }
  }
}
