// Stages the backend bundle into dist-server/ so a build is self-contained:
//   vendor/server-main.cjs -> dist-server/server-main.cjs
//   vendor/server-shim.cjs -> dist-server/server-shim.cjs
// electron/backend.ts prefers dist-server/ and falls back to vendor/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'vendor');
const out = path.join(root, 'dist-server');
fs.mkdirSync(out, { recursive: true });

const pairs = [
  ['server-main.cjs', true],
  ['server-shim.cjs', false],
];
let total = 0;
for (const [name, required] of pairs) {
  const from = path.join(vendor, name);
  if (!fs.existsSync(from)) {
    if (required) {
      console.error(`[build-server] missing ${from} — run "npm run fetch:vendor" first`);
      process.exit(1);
    }
    continue;
  }
  const to = path.join(out, name);
  fs.copyFileSync(from, to);
  total += fs.statSync(to).size;
  console.log(`[build-server] ${name} ${(fs.statSync(to).size / 1024 / 1024).toFixed(1)} MB`);
}
console.log(`[build-server] dist-server ready (${(total / 1024 / 1024).toFixed(1)} MB)`);
