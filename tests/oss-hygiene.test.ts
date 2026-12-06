import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectFiles(entries: string[]): string[] {
  const out: string[] = [];
  const walk = (target: string) => {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
      out.push(target);
      return;
    }
    for (const child of fs.readdirSync(target)) {
      walk(path.join(target, child));
    }
  };
  for (const entry of entries) walk(path.join(root, entry));
  return out;
}

describe('open-source release hygiene', () => {
  it('sets clean MIT metadata with author jay in package.json and LICENSE', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      author?: string;
      license?: string;
      description?: string;
      homepage?: string;
      repository?: unknown;
    };
    expect(pkg.author).toBe('jay');
    expect(pkg.license).toBe('MIT');
    expect(pkg.description).toBeTruthy();
    expect(pkg.homepage).toBeUndefined();

    const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
    expect(license).toContain('MIT License');
    expect(license).toContain('Copyright (c) 2026 jay');
  });

  it('ignores local runtime state, credentials, and build artifacts in .gitignore', () => {
    const ignoreLines = new Set(
      fs
        .readFileSync(path.join(root, '.gitignore'), 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#')),
    );
    const required = [
      'accounts/',
      'cli-tools/',
      '.kitsune-data/',
      'vendor/',
      'dist/',
      'dist-electron/',
      'dist-server/',
      'smoke-window-*.png',
      '*.log',
      'node_modules/',
    ];
    for (const entry of required) {
      expect(ignoreLines.has(entry), `missing .gitignore entry: ${entry}`).toBe(true);
    }
  });

  it('keeps source and metadata files free of email addresses and external website URLs in docs', () => {
    const files = collectFiles(['package.json', 'LICENSE', 'README.md', 'electron', 'src', 'shared', 'tests']);
    const emailRe = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
    for (const file of files) {
      const rel = path.relative(root, file);
      const text = fs.readFileSync(file, 'utf8');
      expect(text, `unexpected email address in ${rel}`).not.toMatch(emailRe);
    }

    for (const doc of ['package.json', 'LICENSE', 'README.md']) {
      const text = fs.readFileSync(path.join(root, doc), 'utf8');
      expect(text, `unexpected http(s) URL in ${doc}`).not.toMatch(/https?:\/\//i);
    }
  });
});
