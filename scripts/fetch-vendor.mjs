// Populates ./vendor runtime assets from a local Kitsune portable/app-update
// source or automatically from GitHub Releases (Jayin9705/Kitsune).
//
// Supported sources (in priority order):
//   1. Explicit --from <path> or KITSUNE_VENDOR_SOURCE / KITSUNE_INSTALL:
//        - unpacked Kitsune portable dir  (<dir>/resources/app/vendor/)
//        - unpacked app-update dir        (<dir>/app/vendor/)
//        - direct vendor dir              (<dir>/server-main.cjs + renderer/index.html)
//        - local Kitsune release archive  (*.zip with app/vendor/ or */resources/app/vendor/)
//   2. Auto-detected local repo release/ artifacts (unpacked portable or version-matched ZIP)
//   3. Automatic GitHub Releases fetch (prefers Kitsune-v*-app-update.zip, falls back to
//      Kitsune-v*-win-x64-portable.zip; verifies SHA-256 against update-manifest.json)
//
// Flags:
//   --from <path>         Use a specific local directory or ZIP archive
//   --remote              Skip local release/ auto-detection and fetch from GitHub Releases
//   --version <x.y.z>     Fetch a specific GitHub Release tag (defaults to package.json version, falling back to latest)
//   --mirror <url>        Optional GitHub download mirror prefix (or KITSUNE_GITHUB_MIRROR)
//   --purify              Force running purify:vendor even when versions already match
//   --no-sync             Skip post-fetch build:kitsune-agent / purify / build:server steps
//   --allow-unverified    Allow remote download if neither update-manifest.json nor release notes publish a SHA-256
//   --help, -h            Print usage
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const thisFile = fileURLToPath(import.meta.url);
const defaultRoot = path.resolve(path.dirname(thisFile), '..');

export const GITHUB_OWNER = 'Jayin9705';
export const GITHUB_REPO = 'Kitsune';
export const UPDATE_MANIFEST_ASSET_NAME = 'update-manifest.json';

export const ALLOWED_VENDOR_ROOT_FILES = new Set([
  'server-main.cjs',
  'server-shim.cjs',
  'preload.cjs',
  'package.json',
  'agents.json',
  'worklog.cjs',
  'computer-use-uia-helper.exe',
]);

export const ALLOWED_VENDOR_SUBDIRS = new Set([
  'renderer',
  'native',
  'gui',
  'kitsune-agent',
]);

const FORBIDDEN_DIR_SEGMENTS = new Set([
  '.kitsune-data',
  '.jay-data',
  'accounts',
  'cli-tools',
  'node_modules',
  '.git',
  '.gemini',
  '.claude',
  '.codex',
  '.vscode',
  'tests',
]);

const FORBIDDEN_EXACT_FILENAMES = new Set([
  '.env',
  'acc.json',
  'auth.json',
  'tokens.json',
  'setting.json',
  'portable.key',
  'default_app.asar',
  'electron.exe',
]);

const FORBIDDEN_EXTS = new Set([
  '.key',
  '.token',
  '.log',
  '.map',
  '.pem',
  '.p12',
  '.pfx',
  '.crt',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.bak',
  '.asar',
]);

const SHA256_EXACT_RE = /^[0-9a-f]{64}$/i;
const SHA256_TOKEN_RE = /(?<![0-9a-f])([0-9a-f]{64})(?![0-9a-f])/i;
const SHA256_LABEL_RE = /sha-?256\s*[:：]\s*`?([0-9a-f]{64})`?(?![0-9a-f])/gi;

const API_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_SINGLE_FILE_BYTES = 256 * 1024 * 1024;
const MAX_TOTAL_EXTRACT_BYTES = 512 * 1024 * 1024;

const log = (...args) => console.log('[vendor]', ...args);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeVersion(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^v/i, '');
}

export function sanitizeMirrorPrefix(raw) {
  if (typeof raw !== 'string') return null;
  if (/[\r\n\0\t]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let parsed;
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

function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  if (/[\r\n\0\t]/.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function buildDownloadUrls(rawUrl, mirrorPrefix = '') {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!isSafeHttpUrl(trimmed)) return [];
  const sanitized = sanitizeMirrorPrefix(mirrorPrefix ?? '');
  if (!sanitized) return [trimmed];
  if (trimmed.startsWith(sanitized)) return [trimmed];
  const mirrored = `${sanitized}${trimmed}`;
  if (!isSafeHttpUrl(mirrored)) return [trimmed];
  return [mirrored, trimmed];
}

function validateManifestAsset(raw) {
  if (!isPlainObject(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const size = typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size > 0 ? raw.size : 0;
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : '';
  if (!name || !size || !SHA256_EXACT_RE.test(sha256)) return null;
  return { name, size, sha256 };
}

export function validateUpdateManifest(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.schemaVersion !== 1) return null;
  const version = typeof raw.version === 'string' ? normalizeVersion(raw.version) : '';
  const electronVersion =
    typeof raw.electronVersion === 'string' ? normalizeVersion(raw.electronVersion) : '';
  const portableZip = validateManifestAsset(raw.portableZip);
  if (!version || !electronVersion || !portableZip) return null;
  const appUpdate = raw.appUpdate === undefined ? undefined : (validateManifestAsset(raw.appUpdate) ?? undefined);
  const publishedAt =
    typeof raw.publishedAt === 'string' && raw.publishedAt.trim() ? raw.publishedAt.trim() : undefined;
  return {
    schemaVersion: 1,
    version,
    electronVersion,
    ...(publishedAt ? { publishedAt } : {}),
    portableZip,
    ...(appUpdate ? { appUpdate } : {}),
  };
}

export function parseSha256FromReleaseBody(body, assetName) {
  if (typeof body !== 'string' || !body.trim()) return undefined;
  const lines = body.split(/\r?\n/);
  const wanted = typeof assetName === 'string' && assetName.trim() ? assetName.trim().toLowerCase() : '';

  if (wanted) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.toLowerCase().includes(wanted)) continue;
      const sameLineHash = SHA256_TOKEN_RE.exec(line);
      if (sameLineHash?.[1]) return sameLineHash[1].toLowerCase();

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

  const labeledMatches = new Map();
  for (const line of lines) {
    SHA256_LABEL_RE.lastIndex = 0;
    let m;
    while ((m = SHA256_LABEL_RE.exec(line)) !== null) {
      labeledMatches.set(m[1].toLowerCase(), line);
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

/** Reads GitHub's own `sha256:<hex>` asset digest; it comes from the API, never through a mirror. */
export function sha256FromAssetDigest(asset) {
  const digest = typeof asset?.digest === 'string' ? asset.digest.trim() : '';
  return /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1].toLowerCase();
}

function findReleaseAssetByName(assets, expectedName) {
  const exact = assets.find((a) => a.name === expectedName);
  if (exact) return exact;
  const lower = expectedName.toLowerCase();
  return assets.find((a) => a.name.toLowerCase() === lower);
}

/**
 * Selects the optimal GitHub Release ZIP asset for seeding `vendor/`:
 * prefers the lightweight `Kitsune-v*-app-update.zip` (~23 MB) and falls back
 * to `Kitsune-v*-win-x64-portable.zip` (~153 MB).
 */
export function selectReleaseAsset(release, manifest = null) {
  const assets = (Array.isArray(release?.assets) ? release.assets : []).filter(
    (a) =>
      Boolean(a) &&
      typeof a.name === 'string' &&
      a.name.trim().length > 0 &&
      typeof a.browser_download_url === 'string' &&
      isSafeHttpUrl(a.browser_download_url),
  );
  if (assets.length === 0) return null;

  // 1. Prefer app-update.zip (manifest first, then asset regex fallback)
  let appAsset = manifest?.appUpdate?.name
    ? findReleaseAssetByName(assets, manifest.appUpdate.name)
    : undefined;
  if (!appAsset) {
    appAsset = assets.find((a) => /^Kitsune-.*app-update\.zip$/i.test(a.name));
  }
  if (appAsset) {
    const manifestSha =
      manifest?.appUpdate &&
      manifest.appUpdate.name.toLowerCase() === appAsset.name.toLowerCase() &&
      SHA256_EXACT_RE.test(manifest.appUpdate.sha256)
        ? manifest.appUpdate.sha256.toLowerCase()
        : undefined;
    const sha256 =
      sha256FromAssetDigest(appAsset) ??
      manifestSha ??
      parseSha256FromReleaseBody(release?.body, appAsset.name);
    const size =
      typeof appAsset.size === 'number' && appAsset.size > 0
        ? appAsset.size
        : manifest?.appUpdate?.size;
    return {
      packageKind: 'app',
      assetName: appAsset.name,
      downloadUrl: appAsset.browser_download_url.trim(),
      ...(size ? { size } : {}),
      ...(sha256 ? { sha256 } : {}),
    };
  }

  // 2. Fallback to win-x64-portable.zip
  let portableAsset = manifest?.portableZip?.name
    ? findReleaseAssetByName(assets, manifest.portableZip.name)
    : undefined;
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
    parseSha256FromReleaseBody(release?.body, portableAsset.name);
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

/**
 * Normalizes a ZIP entry path cross-platform (`\` -> `/`) and rejects unsafe paths
 * (NUL bytes, drive letters, `..` traversal, empty segments).
 */
export function normalizeZipEntryName(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) return null;
  if (rawName.includes('\0')) return null;

  let norm = rawName.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(norm)) return null;
  if (norm.startsWith('/')) return null;

  while (norm.startsWith('./')) {
    norm = norm.slice(2);
  }
  norm = norm.replace(/\/+$/, '');
  if (!norm) return null;

  const segments = norm.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
  }
  return segments.join('/');
}

/**
 * Maps a normalized ZIP entry path from a Kitsune archive to its relative path
 * inside `vendor/`:
 *   - `app/vendor/<rel>`
 *   - `resources/app/vendor/<rel>`
 *   - `<outerDir>/resources/app/vendor/<rel>`
 *   - `vendor/<rel>`
 */
export function extractVendorRelPathFromZipEntry(normalizedPath) {
  if (typeof normalizedPath !== 'string' || !normalizedPath) return null;
  const segments = normalizedPath.split('/');

  if (segments.length >= 3 && segments[0].toLowerCase() === 'app' && segments[1].toLowerCase() === 'vendor') {
    return segments.slice(2).join('/');
  }
  if (
    segments.length >= 4 &&
    segments[0].toLowerCase() === 'resources' &&
    segments[1].toLowerCase() === 'app' &&
    segments[2].toLowerCase() === 'vendor'
  ) {
    return segments.slice(3).join('/');
  }
  if (
    segments.length >= 5 &&
    segments[1].toLowerCase() === 'resources' &&
    segments[2].toLowerCase() === 'app' &&
    segments[3].toLowerCase() === 'vendor'
  ) {
    return segments.slice(4).join('/');
  }
  if (segments.length >= 2 && segments[0].toLowerCase() === 'vendor') {
    return segments.slice(1).join('/');
  }
  return null;
}

function isForbiddenFilename(lowerName) {
  if (FORBIDDEN_EXACT_FILENAMES.has(lowerName)) return true;
  if (lowerName.startsWith('.env.')) return true;
  if (lowerName.startsWith('smoke-window')) return true;
  if (lowerName.includes('credentials') || lowerName.includes('cookie') || lowerName.includes('secret')) {
    return true;
  }
  if (/(?:^|[._-])acc\.json$/i.test(lowerName)) return true;
  const ext = path.posix.extname(lowerName);
  if (ext && FORBIDDEN_EXTS.has(ext)) return true;
  return false;
}

/**
 * Strict allowlist + denylist validator for relative paths inside `vendor/`.
 * Root `manifest.json` is intentionally rejected so fetch-vendor always generates
 * a clean sanitized manifest, while `gui/extension/manifest.json` is allowed.
 */
export function isAllowedVendorRelPath(relPath) {
  const norm = normalizeZipEntryName(relPath);
  if (!norm) return false;
  const segments = norm.split('/');

  if (segments.length === 1 && segments[0].toLowerCase() === 'manifest.json') {
    return false;
  }

  for (let i = 0; i < segments.length - 1; i += 1) {
    if (FORBIDDEN_DIR_SEGMENTS.has(segments[i].toLowerCase())) {
      return false;
    }
  }

  const fileNameLower = segments[segments.length - 1].toLowerCase();
  if (FORBIDDEN_DIR_SEGMENTS.has(fileNameLower) || isForbiddenFilename(fileNameLower)) {
    return false;
  }

  if (segments.length === 1) {
    return ALLOWED_VENDOR_ROOT_FILES.has(segments[0]);
  }
  return ALLOWED_VENDOR_SUBDIRS.has(segments[0]);
}

let fallbackCrcTable = null;
function computeCrc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0;
  }
  if (!fallbackCrcTable) {
    fallbackCrcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      fallbackCrcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = fallbackCrcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readZip64ExtraFields(extraBuf, { needUncomp, needComp, needOffset }) {
  let pos = 0;
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos);
    const dataSize = extraBuf.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extraBuf.length) break;
    if (headerId === 0x0001) {
      let cur = pos;
      const out = {};
      if (needUncomp && cur + 8 <= pos + dataSize) {
        out.uncompressedSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needComp && cur + 8 <= pos + dataSize) {
        out.compressedSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needOffset && cur + 8 <= pos + dataSize) {
        out.localHeaderOffset = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      return out;
    }
    pos += dataSize;
  }
  return {};
}

/**
 * Pure-Node zero-dependency ZIP parser (Store=0 & Deflate=8, ZIP32 + ZIP64 EOCD).
 * Handles Windows backslash separators (`\`) cross-platform.
 */
export function parseZipBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('Invalid ZIP buffer: file too short');
  }

  let eocdOff = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOff = i;
        break;
      }
    }
  }
  if (eocdOff === -1) {
    throw new Error('Invalid ZIP buffer: End of Central Directory signature not found');
  }

  let totalEntries = buf.readUInt16LE(eocdOff + 10);
  let cdSize = buf.readUInt32LE(eocdOff + 12);
  let cdOffset = buf.readUInt32LE(eocdOff + 16);

  // Check for ZIP64 EOCD locator immediately before EOCD
  if (
    (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdOff >= 20 &&
    buf.readUInt32LE(eocdOff - 20) === 0x07064b50
  ) {
    const zip64EocdOff = Number(buf.readBigUInt64LE(eocdOff - 12));
    if (
      !Number.isSafeInteger(zip64EocdOff) ||
      zip64EocdOff < 0 ||
      zip64EocdOff + 56 > buf.length ||
      buf.readUInt32LE(zip64EocdOff) !== 0x06064b50
    ) {
      throw new Error('Invalid ZIP64 End of Central Directory');
    }
    totalEntries = Number(buf.readBigUInt64LE(zip64EocdOff + 32));
    cdSize = Number(buf.readBigUInt64LE(zip64EocdOff + 40));
    cdOffset = Number(buf.readBigUInt64LE(zip64EocdOff + 48));
  }

  if (
    !Number.isSafeInteger(cdOffset) ||
    !Number.isSafeInteger(cdSize) ||
    cdOffset < 0 ||
    cdSize < 0 ||
    cdOffset + cdSize > buf.length
  ) {
    throw new Error('Invalid ZIP Central Directory bounds');
  }

  const entries = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (pos < cdEnd) {
    if (pos + 46 > cdEnd || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Invalid ZIP Central Directory entry at offset ${pos}`);
    }
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc32 = buf.readUInt32LE(pos + 16);
    let compressedSize = buf.readUInt32LE(pos + 20);
    let uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttr = buf.readUInt32LE(pos + 38);
    let localHeaderOffset = buf.readUInt32LE(pos + 42);

    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdEnd) {
      throw new Error(`Truncated ZIP Central Directory entry at offset ${pos}`);
    }

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const extraBuf = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      const z64 = readZip64ExtraFields(extraBuf, {
        needUncomp: uncompressedSize === 0xffffffff,
        needComp: compressedSize === 0xffffffff,
        needOffset: localHeaderOffset === 0xffffffff,
      });
      if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize;
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset;
    }

    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\');
    const isUnix = (versionMadeBy >>> 8) === 3;
    const unixMode = (externalAttr >>> 16) & 0o170000;
    const isSymlink = isUnix && unixMode === 0o120000;
    const isEncrypted = (flags & 0x0001) !== 0;

    const entry = {
      rawName,
      normalizedName: isDirectory ? null : normalizeZipEntryName(rawName),
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory,
      isSymlink,
      isEncrypted,
      readData() {
        if (isEncrypted) {
          throw new Error(`Encrypted ZIP entry not supported: ${rawName}`);
        }
        if (uncompressedSize > MAX_SINGLE_FILE_BYTES) {
          throw new Error(`ZIP entry exceeds size limit (${uncompressedSize} bytes): ${rawName}`);
        }
        if (
          localHeaderOffset < 0 ||
          localHeaderOffset + 30 > buf.length ||
          buf.readUInt32LE(localHeaderOffset) !== 0x04034b50
        ) {
          throw new Error(`Invalid ZIP local file header for: ${rawName}`);
        }
        const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > buf.length) {
          throw new Error(`ZIP entry data exceeds archive bounds: ${rawName}`);
        }
        const rawSlice = buf.subarray(dataStart, dataEnd);
        let out;
        if (method === 0) {
          out = Buffer.from(rawSlice);
        } else if (method === 8) {
          out = zlib.inflateRawSync(rawSlice, { maxOutputLength: MAX_SINGLE_FILE_BYTES });
        } else {
          throw new Error(`Unsupported ZIP compression method ${method} for: ${rawName}`);
        }
        if (out.length !== uncompressedSize) {
          throw new Error(
            `ZIP size mismatch for ${rawName} (expected ${uncompressedSize}, got ${out.length})`,
          );
        }
        if (computeCrc32(out) !== crc32) {
          throw new Error(`ZIP CRC-32 mismatch for ${rawName}`);
        }
        return out;
      },
    };

    entries.push(entry);
    pos = headerEnd;
  }

  return entries;
}

function isInsideDir(parentDir, candidatePath) {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const a = process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  const b = process.platform === 'win32' ? resolvedParent.toLowerCase() : resolvedParent;
  const rel = path.relative(b, a);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Extracts only allowlisted `vendor/` files from a Kitsune release ZIP buffer
 * (`app-update.zip`, `win-x64-portable.zip`, or bare `vendor.zip`) into `destDir`.
 */
export function extractVendorFromZipBuffer(zipBuffer, destDir) {
  const entries = parseZipBuffer(zipBuffer);
  const resolvedDest = path.resolve(destDir);
  fs.mkdirSync(resolvedDest, { recursive: true });

  let files = 0;
  let bytes = 0;
  let skipped = 0;
  let sawServerMain = false;
  let sawRendererIndex = false;

  for (const entry of entries) {
    if (entry.isDirectory || entry.isSymlink) {
      skipped += 1;
      continue;
    }
    if (!entry.normalizedName) {
      skipped += 1;
      continue;
    }
    const vendorRel = extractVendorRelPathFromZipEntry(entry.normalizedName);
    if (!vendorRel || !isAllowedVendorRelPath(vendorRel)) {
      skipped += 1;
      continue;
    }

    const dstPath = path.resolve(resolvedDest, ...vendorRel.split('/'));
    if (!isInsideDir(resolvedDest, dstPath)) {
      throw new Error(`[vendor] refusing unsafe archive path: ${entry.rawName}`);
    }

    const data = entry.readData();
    if (bytes + data.length > MAX_TOTAL_EXTRACT_BYTES) {
      throw new Error(`[vendor] extracted size exceeds safety limit (${MAX_TOTAL_EXTRACT_BYTES} bytes)`);
    }

    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.writeFileSync(dstPath, data);
    files += 1;
    bytes += data.length;
    if (vendorRel === 'server-main.cjs') sawServerMain = true;
    if (vendorRel === 'renderer/index.html') sawRendererIndex = true;
  }

  if (!sawServerMain || !sawRendererIndex) {
    throw new Error(
      `[vendor] archive did not contain a complete vendor/ layout (server-main.cjs=${sawServerMain}, renderer/index.html=${sawRendererIndex})`,
    );
  }

  return { files, bytes, skipped };
}

function isCompleteVendorDir(dirPath) {
  try {
    return (
      fs.statSync(path.join(dirPath, 'server-main.cjs')).isFile() &&
      fs.statSync(path.join(dirPath, 'renderer', 'index.html')).isFile()
    );
  } catch {
    return false;
  }
}

/**
 * Resolves a user-supplied local vendor source path into one of:
 *   - `{ kind: 'local-zip', zipPath }`
 *   - `{ kind: 'local-vendor', vendorDir }`
 *   - `{ kind: 'local-portable', vendorDir }`
 *   - `{ kind: 'local-app-update', vendorDir }`
 */
export function resolveLocalVendorSource(inputPath) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) return null;
  const resolved = path.resolve(inputPath.trim());
  if (!fs.existsSync(resolved)) return null;

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    if (resolved.toLowerCase().endsWith('.zip')) {
      return { kind: 'local-zip', zipPath: resolved };
    }
    return null;
  }
  if (!stat.isDirectory()) return null;

  if (isCompleteVendorDir(resolved)) {
    return { kind: 'local-vendor', vendorDir: resolved };
  }

  const portableVendor = path.join(resolved, 'resources', 'app', 'vendor');
  if (isCompleteVendorDir(portableVendor)) {
    return { kind: 'local-portable', vendorDir: portableVendor };
  }

  const appUpdateVendor = path.join(resolved, 'app', 'vendor');
  if (isCompleteVendorDir(appUpdateVendor)) {
    return { kind: 'local-app-update', vendorDir: appUpdateVendor };
  }

  // Handle outer folder containing a single extracted `Kitsune-win-x64-portable/` child
  try {
    const subdirs = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((e) => e.isDirectory());
    if (subdirs.length === 1) {
      const nestedPortable = path.join(resolved, subdirs[0].name, 'resources', 'app', 'vendor');
      if (isCompleteVendorDir(nestedPortable)) {
        return { kind: 'local-portable', vendorDir: nestedPortable };
      }
      const nestedApp = path.join(resolved, subdirs[0].name, 'app', 'vendor');
      if (isCompleteVendorDir(nestedApp)) {
        return { kind: 'local-app-update', vendorDir: nestedApp };
      }
    }
  } catch {
    /* ignore unreadable directory */
  }

  return null;
}

/**
 * Auto-detects a local vendor source strictly inside `<repoRoot>/release/`.
 * Never probes parent directories (`..`) so unrelated sibling files cannot be touched.
 */
export function detectAutoLocalVendorSource(repoRoot, targetVersion) {
  const releaseDir = path.join(repoRoot, 'release');
  if (!fs.existsSync(releaseDir)) return null;

  const unpackedPortable = path.join(releaseDir, 'Kitsune-win-x64-portable', 'resources', 'app', 'vendor');
  if (isCompleteVendorDir(unpackedPortable)) {
    return { kind: 'local-portable', vendorDir: unpackedPortable };
  }

  const normVer = normalizeVersion(targetVersion);
  if (normVer) {
    const appUpdateZip = path.join(releaseDir, `Kitsune-v${normVer}-app-update.zip`);
    if (fs.existsSync(appUpdateZip) && fs.statSync(appUpdateZip).isFile()) {
      return { kind: 'local-zip', zipPath: appUpdateZip };
    }
    const portableZip = path.join(releaseDir, `Kitsune-v${normVer}-win-x64-portable.zip`);
    if (fs.existsSync(portableZip) && fs.statSync(portableZip).isFile()) {
      return { kind: 'local-zip', zipPath: portableZip };
    }
  }

  return null;
}

/**
 * Copies strictly allowlisted vendor files from `srcVendorDir` into `dstVendorDir`,
 * skipping symlinks, forbidden credentials/runtime directories, and old root `manifest.json`.
 */
export function copyVendorTreeClean(srcVendorDir, dstVendorDir) {
  const resolvedSrc = path.resolve(srcVendorDir);
  const resolvedDst = path.resolve(dstVendorDir);
  fs.mkdirSync(resolvedDst, { recursive: true });

  let files = 0;
  let bytes = 0;
  let skipped = 0;

  const walk = (currDir) => {
    for (const entry of fs.readdirSync(currDir, { withFileTypes: true })) {
      const full = path.join(currDir, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      const rel = path.relative(resolvedSrc, full).replace(/\\/g, '/');
      if (st.isDirectory()) {
        const firstSeg = rel.split('/')[0];
        if (!ALLOWED_VENDOR_SUBDIRS.has(firstSeg) || FORBIDDEN_DIR_SEGMENTS.has(entry.name.toLowerCase())) {
          skipped += 1;
          continue;
        }
        walk(full);
        continue;
      }
      if (!st.isFile() || !isAllowedVendorRelPath(rel)) {
        skipped += 1;
        continue;
      }
      const dst = path.resolve(resolvedDst, ...rel.split('/'));
      if (!isInsideDir(resolvedDst, dst)) {
        throw new Error(`[vendor] refusing unsafe copy target: ${rel}`);
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(full, dst);
      files += 1;
      bytes += st.size;
    }
  };

  walk(resolvedSrc);
  if (!isCompleteVendorDir(resolvedDst)) {
    throw new Error('[vendor] source directory did not yield a complete vendor/ layout');
  }
  return { files, bytes, skipped };
}

export function generateServerShimSource() {
  return `'use strict';
// Ensure ./native is on NODE_PATH so createRequire(execPath)("node-pty") resolves
// even when server-shim.cjs is invoked directly outside Electron's backend supervisor.
(function () {
  try {
    var fs = require('node:fs');
    var path = require('node:path');
    var mod = require('node:module');
    var nativeDir = path.join(__dirname, 'native');
    if (fs.existsSync(nativeDir)) {
      var cur = String(process.env.NODE_PATH || '');
      var parts = cur ? cur.split(path.delimiter).filter(Boolean) : [];
      var lower = process.platform === 'win32' ? nativeDir.toLowerCase() : nativeDir;
      var has = parts.some(function (p) {
        return (process.platform === 'win32' ? p.toLowerCase() : p) === lower;
      });
      if (!has) {
        process.env.NODE_PATH = [nativeDir].concat(parts).join(path.delimiter);
        if (typeof mod._initPaths === 'function') mod._initPaths();
      }
    }
  } catch (_) {}
})();
// Enable V8's on-disk compile cache, then load the backend bundle beside this file.
(function () {
  try {
    var mod = require('node:module');
    if (typeof mod.enableCompileCache !== 'function') return;
    var path = require('node:path');
    var home = String(process.env.JAY_HOME || '').trim() || path.join(require('node:os').homedir(), '.jay');
    var dir = path.join(home, 'cache', 'compile');
    var enabled = mod.enableCompileCache(dir);
    if (enabled && enabled.status === 1 && typeof mod.flushCompileCache === 'function') {
      var flush = function () { try { mod.flushCompileCache(); } catch (_) {} };
      var early = setTimeout(flush, 2500);
      if (early && early.unref) early.unref();
      var late = setTimeout(flush, 15000);
      if (late && late.unref) late.unref();
    }
  } catch (_) {}
})();
// Apply safe portable defaults when launched in portable mode.
(function () {
  if (process.env.JAY_LITE_PORTABLE === '1') {
    if (process.env.JAY_NO_AGENT_EGRESS === undefined) process.env.JAY_NO_AGENT_EGRESS = '1';
    if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === undefined) process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
  }
})();
module.exports = require('./server-main.cjs');
`;
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function verifySha256(dataOrFilePath, expectedHex) {
  const expected = String(expectedHex ?? '').trim().toLowerCase();
  if (!SHA256_EXACT_RE.test(expected)) {
    throw new Error(`[vendor] invalid expected SHA-256 hex: ${expectedHex}`);
  }
  const buf = Buffer.isBuffer(dataOrFilePath) ? dataOrFilePath : fs.readFileSync(dataOrFilePath);
  const actual = sha256Buffer(buf).toLowerCase();
  if (actual !== expected) {
    throw new Error(
      `[vendor] SHA-256 verification failed (expected ${expected.slice(0, 12)}..., got ${actual.slice(0, 12)}...)`,
    );
  }
  return actual;
}

function sanitizeSourceMeta(raw) {
  const allowedKinds = new Set([
    'github-release',
    'local-portable',
    'local-app-update',
    'local-vendor',
    'local-zip',
  ]);
  const kind = typeof raw?.kind === 'string' && allowedKinds.has(raw.kind) ? raw.kind : 'local-vendor';
  const out = { kind };

  const cleanToken = (val) => {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    // Reject any path-like value so machine paths can never enter vendor/manifest.json
    if (/[\\/:]/.test(trimmed) || trimmed.includes('..')) return null;
    return trimmed;
  };

  const ver = cleanToken(raw?.version);
  if (ver) out.version = ver;
  const asset = cleanToken(raw?.asset);
  if (asset) out.asset = asset;
  if (typeof raw?.sha256 === 'string' && SHA256_EXACT_RE.test(raw.sha256.trim())) {
    out.sha256 = raw.sha256.trim().toLowerCase();
  }
  return out;
}

/**
 * Generates a sanitized schema v2 `vendor/manifest.json` object with ZERO local
 * filesystem paths. Excludes only root `<vendorDir>/manifest.json`, preserving
 * nested files such as `gui/extension/manifest.json`.
 */
export function buildSanitizedManifest(vendorDir, sourceMeta = { kind: 'local-vendor' }) {
  const resolvedVendor = path.resolve(vendorDir);
  const rootManifestPath = path.resolve(resolvedVendor, 'manifest.json');
  const filePaths = [];

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && path.resolve(full) !== rootManifestPath) {
        filePaths.push(full);
      }
    }
  };
  walk(resolvedVendor);

  const files = filePaths
    .map((f) => {
      const buf = fs.readFileSync(f);
      return {
        file: path.relative(resolvedVendor, f).split(path.sep).join('/'),
        bytes: buf.length,
        sha256: sha256Buffer(buf),
      };
    })
    .sort((a, b) => a.file.localeCompare(b.file));

  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    source: sanitizeSourceMeta(sourceMeta),
    files,
  };
}

async function fetchJsonWithTimeout(url, headers, fetchImpl = globalThis.fetch, expectedSha256 = undefined) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} for ${url}`);
      err.status = res.status;
      throw err;
    }
    if (!expectedSha256) return await res.json();
    const bytes = Buffer.from(await res.arrayBuffer());
    if (sha256Buffer(bytes) !== expectedSha256) {
      throw new Error('SHA-256 does not match the digest published by GitHub');
    }
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    clearTimeout(timer);
  }
}

async function downloadBufferWithFallback(urls, headers, fetchImpl = globalThis.fetch) {
  let lastError = null;
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } catch (err) {
      lastError = err;
      if (i + 1 < urls.length) {
        log(`download from ${url} failed (${err?.message ?? err}), falling back to direct GitHub...`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error('Download failed');
}

export async function fetchReleaseFromGitHub({
  targetVersion,
  owner = GITHUB_OWNER,
  repo = GITHUB_REPO,
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  mirrorPrefix = process.env.KITSUNE_GITHUB_MIRROR || '',
  allowUnverified = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const apiHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `Kitsune-FetchVendor/${normalizeVersion(targetVersion) || '0.0.0'}`,
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const normTarget = normalizeVersion(targetVersion);
  let release = null;

  if (normTarget) {
    const tagUrl = `https://api.github.com/repos/${owner}/${repo}/releases/tags/v${encodeURIComponent(normTarget)}`;
    try {
      release = await fetchJsonWithTimeout(tagUrl, apiHeaders, fetchImpl);
      log(`resolved GitHub Release tag v${normTarget}`);
    } catch (err) {
      if (err?.status !== 404) throw err;
      log(`release tag v${normTarget} not published yet; falling back to latest release`);
    }
  }

  if (!release) {
    const latestUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
    release = await fetchJsonWithTimeout(latestUrl, apiHeaders, fetchImpl);
  }

  if (!release || typeof release.tag_name !== 'string' || !release.tag_name.trim()) {
    throw new Error('[vendor] invalid GitHub release response: missing tag_name');
  }
  const releaseVersion = normalizeVersion(release.tag_name);

  let manifest = null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const manifestAsset = findReleaseAssetByName(assets, UPDATE_MANIFEST_ASSET_NAME);
  if (manifestAsset?.browser_download_url) {
    // The manifest carries the package hashes, so a mirror may only serve it when GitHub's digest can prove it
    const digest = sha256FromAssetDigest(manifestAsset);
    const manifestUrls = buildDownloadUrls(manifestAsset.browser_download_url, digest ? mirrorPrefix : '');
    for (const url of manifestUrls) {
      try {
        const raw = await fetchJsonWithTimeout(
          url,
          { Accept: 'application/json', 'User-Agent': apiHeaders['User-Agent'] },
          fetchImpl,
          digest,
        );
        const validated = validateUpdateManifest(raw);
        if (validated && normalizeVersion(validated.version) === releaseVersion) {
          manifest = validated;
          break;
        }
      } catch (err) {
        log(`update-manifest.json fetch failed from ${url}: ${err?.message ?? err}`);
      }
    }
  }

  const selected = selectReleaseAsset(release, manifest);
  if (!selected) {
    throw new Error(`[vendor] no compatible Windows release asset found in v${releaseVersion}`);
  }

  if (!selected.sha256 && !allowUnverified) {
    throw new Error(
      `[vendor] release v${releaseVersion} (${selected.assetName}) has no published SHA-256 (pass --allow-unverified to bypass)`,
    );
  }

  const downloadUrls = buildDownloadUrls(selected.downloadUrl, mirrorPrefix);
  const sizeLabel = selected.size ? ` (${(selected.size / 1024 / 1024).toFixed(2)} MB)` : '';
  log(`downloading ${selected.assetName}${sizeLabel} from release v${releaseVersion}...`);

  const zipBuffer = await downloadBufferWithFallback(
    downloadUrls,
    { Accept: 'application/octet-stream', 'User-Agent': apiHeaders['User-Agent'] },
    fetchImpl,
  );

  let actualSha256;
  if (selected.sha256) {
    actualSha256 = verifySha256(zipBuffer, selected.sha256);
    log(`verified SHA-256 (${actualSha256.slice(0, 12)}...)`);
  } else {
    actualSha256 = sha256Buffer(zipBuffer);
    log(`WARN: unverified download SHA-256 (${actualSha256.slice(0, 12)}...)`);
  }

  return {
    releaseVersion,
    assetName: selected.assetName,
    packageKind: selected.packageKind,
    sha256: actualSha256,
    zipBuffer,
  };
}

/** On Windows an antivirus scan can hold a directory open for a moment, which makes rename fail. */
function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
}

function replaceDirectoryAtomic(stagingDir, targetDir) {
  const parent = path.dirname(targetDir);
  const backupDir = path.join(parent, `.vendor-bak-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  const hadExisting = fs.existsSync(targetDir);

  if (hadExisting) {
    renameWithRetry(targetDir, backupDir);
  }
  try {
    renameWithRetry(stagingDir, targetDir);
  } catch (err) {
    if (hadExisting && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try {
        renameWithRetry(backupDir, targetDir);
      } catch {
        /* best-effort rollback */
      }
    }
    throw err;
  }
  if (hadExisting && fs.existsSync(backupDir)) {
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
}

function runNodeScript(repoRoot, relScript) {
  const scriptPath = path.join(repoRoot, relScript);
  if (!fs.existsSync(scriptPath)) return false;
  log(`running ${relScript}...`);
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    throw new Error(`[vendor] ${relScript} failed with exit code ${res.status ?? 'unknown'}`);
  }
  return true;
}

function readVendorPkgVersion(vendorDir) {
  const pkgPath = path.join(vendorDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return '';
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return normalizeVersion(parsed?.version ?? '');
  } catch {
    return '';
  }
}

export function parseCliArgs(argv) {
  const opts = {
    from: '',
    remote: false,
    version: '',
    mirror: '',
    purify: false,
    noSync: false,
    allowUnverified: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--remote' || arg === '--force-remote') {
      opts.remote = true;
    } else if (arg === '--purify') {
      opts.purify = true;
    } else if (arg === '--no-sync') {
      opts.noSync = true;
    } else if (arg === '--allow-unverified') {
      opts.allowUnverified = true;
    } else if (arg === '--from' && i + 1 < argv.length) {
      opts.from = argv[++i];
    } else if (arg.startsWith('--from=')) {
      opts.from = arg.slice('--from='.length);
    } else if (arg === '--version' && i + 1 < argv.length) {
      opts.version = argv[++i];
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length);
    } else if (arg === '--mirror' && i + 1 < argv.length) {
      opts.mirror = argv[++i];
    } else if (arg.startsWith('--mirror=')) {
      opts.mirror = arg.slice('--mirror='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function printUsage() {
  console.log(`Usage: node scripts/fetch-vendor.mjs [options]

Populates ./vendor from a local Kitsune portable/app-update source or GitHub Releases.

Options:
  --from <path>       Path to unpacked Kitsune portable, app-update, vendor/, or release .zip
                      (also via KITSUNE_VENDOR_SOURCE or KITSUNE_INSTALL)
  --remote            Skip local release/ auto-detection and fetch from GitHub Releases
  --version <x.y.z>   Target GitHub Release version (defaults to package.json version -> latest)
  --mirror <url>      Optional GitHub download mirror prefix (also via KITSUNE_GITHUB_MIRROR)
  --purify            Force running purify-server / purify-renderer / patch-ui after fetch
  --no-sync           Skip post-fetch build:kitsune-agent / purify / build:server steps
  --allow-unverified  Allow remote archive if no SHA-256 is published
  -h, --help          Show this help message
`);
}

export async function fetchVendor({
  repoRoot = defaultRoot,
  from = process.env.KITSUNE_VENDOR_SOURCE || process.env.KITSUNE_INSTALL || '',
  remote = false,
  version = '',
  mirror = process.env.KITSUNE_GITHUB_MIRROR || '',
  purify = false,
  noSync = false,
  allowUnverified = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const pkgPath = path.join(repoRoot, 'package.json');
  const rootPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const targetVersion = normalizeVersion(version || rootPkg.version || '0.0.0');
  const vendorDir = path.join(repoRoot, 'vendor');

  const stagingDir = path.join(
    repoRoot,
    `.vendor-stage-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );

  let sourceMeta = { kind: 'local-vendor' };
  let fetchedVersion = '';
  let stats = { files: 0, bytes: 0, skipped: 0 };

  try {
    fs.mkdirSync(stagingDir, { recursive: true });

    let localSource = null;
    if (from && !remote) {
      localSource = resolveLocalVendorSource(from);
      if (!localSource) {
        throw new Error(
          `[vendor] no valid Kitsune vendor/ layout found at: ${from}\n` +
            '[vendor] expected a Kitsune portable dir (resources/app/vendor/), app-update dir (app/vendor/), vendor/ dir, or release .zip',
        );
      }
    } else if (!remote) {
      localSource = detectAutoLocalVendorSource(repoRoot, targetVersion);
    }

    if (localSource) {
      if (localSource.kind === 'local-zip') {
        log(`extracting local archive (${path.basename(localSource.zipPath)})...`);
        const zipBuf = fs.readFileSync(localSource.zipPath);
        stats = extractVendorFromZipBuffer(zipBuf, stagingDir);
        sourceMeta = {
          kind: 'local-zip',
          asset: path.basename(localSource.zipPath),
          sha256: sha256Buffer(zipBuf),
        };
      } else {
        log(`copying local ${localSource.kind} vendor assets...`);
        stats = copyVendorTreeClean(localSource.vendorDir, stagingDir);
        sourceMeta = { kind: localSource.kind };
      }
      fetchedVersion = readVendorPkgVersion(stagingDir);
      if (fetchedVersion) sourceMeta.version = fetchedVersion;
    } else {
      const remoteRes = await fetchReleaseFromGitHub({
        targetVersion,
        mirrorPrefix: mirror,
        allowUnverified,
        fetchImpl,
      });
      stats = extractVendorFromZipBuffer(remoteRes.zipBuffer, stagingDir);
      fetchedVersion = remoteRes.releaseVersion;
      sourceMeta = {
        kind: 'github-release',
        version: remoteRes.releaseVersion,
        asset: remoteRes.assetName,
        sha256: remoteRes.sha256,
      };
    }

    // Refresh vendor/agents.json from shared/agents.json and regenerate clean vendor/server-shim.cjs
    const catalogSrc = path.join(repoRoot, 'shared', 'agents.json');
    if (fs.existsSync(catalogSrc)) {
      fs.copyFileSync(catalogSrc, path.join(stagingDir, 'agents.json'));
    }
    fs.writeFileSync(path.join(stagingDir, 'server-shim.cjs'), generateServerShimSource(), 'utf8');

    // Write sanitized v2 manifest (ZERO local filesystem paths)
    const initialManifest = buildSanitizedManifest(stagingDir, sourceMeta);
    fs.writeFileSync(
      path.join(stagingDir, 'manifest.json'),
      JSON.stringify(initialManifest, null, 2) + '\n',
      'utf8',
    );

    // Atomically swap into ./vendor
    replaceDirectoryAtomic(stagingDir, vendorDir);
    log(
      `staged ${stats.files} files (${(stats.bytes / 1024 / 1024).toFixed(1)} MB, skipped=${stats.skipped}) from ${sourceMeta.kind}`,
    );
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

  if (!noSync) {
    const stagedVersion = readVendorPkgVersion(vendorDir) || fetchedVersion;
    const versionSkew = Boolean(targetVersion && stagedVersion && stagedVersion !== targetVersion);
    if (versionSkew) {
      log(`detected version skew (vendor v${stagedVersion} -> repo v${targetVersion}); running purify & sync`);
    }

    runNodeScript(repoRoot, path.join('scripts', 'build-kitsune-agent.mjs'));

    if (purify || versionSkew) {
      runNodeScript(repoRoot, path.join('scripts', 'purify-server.mjs'));
      runNodeScript(repoRoot, path.join('scripts', 'purify-renderer.mjs'));
      runNodeScript(repoRoot, path.join('scripts', 'patch-ui.mjs'));
    } else {
      runNodeScript(repoRoot, path.join('scripts', 'build-worklog-ui.mjs'));
      runNodeScript(repoRoot, path.join('scripts', 'build-extras-ui.mjs'));
    }

    runNodeScript(repoRoot, path.join('scripts', 'build-server.mjs'));

    // Final sanitized manifest pass so every synced/built artifact is tracked cleanly with zero local paths
    const finalManifest = buildSanitizedManifest(vendorDir, {
      ...sourceMeta,
      ...(targetVersion ? { version: readVendorPkgVersion(vendorDir) || targetVersion } : {}),
    });
    fs.writeFileSync(
      path.join(vendorDir, 'manifest.json'),
      JSON.stringify(finalManifest, null, 2) + '\n',
      'utf8',
    );
    log(
      `manifest: ${finalManifest.files.length} files, ${(finalManifest.files.reduce((a, b) => a + b.bytes, 0) / 1024 / 1024).toFixed(1)} MB`,
    );
  }

  return { vendorDir, source: sourceMeta, stats };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  await fetchVendor({
    repoRoot: defaultRoot,
    from: opts.from || process.env.KITSUNE_VENDOR_SOURCE || process.env.KITSUNE_INSTALL || '',
    remote: opts.remote,
    version: opts.version,
    mirror: opts.mirror || process.env.KITSUNE_GITHUB_MIRROR || '',
    purify: opts.purify,
    noSync: opts.noSync,
    allowUnverified: opts.allowUnverified,
  });
}

const argvPath = typeof process.argv[1] === 'string' ? path.resolve(process.argv[1]) : '';
const isMain =
  process.platform === 'win32'
    ? argvPath.toLowerCase() === path.resolve(thisFile).toLowerCase()
    : argvPath === path.resolve(thisFile);

if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
