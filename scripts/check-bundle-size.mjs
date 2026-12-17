import { readdirSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const OUT_DIR = join(process.cwd(), '.output', 'chrome-mv3');
const MAX_BYTES = 250 * 1024;

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, files);
    } else {
      files.push({ path: relative(OUT_DIR, full), bytes: stat.size });
    }
  }
  return files;
}

const files = walk(OUT_DIR).sort((a, b) => b.bytes - a.bytes);
const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
const wasmFiles = files.filter((f) => extname(f.path).toLowerCase() === '.wasm');
const mapFiles = files.filter((f) => extname(f.path).toLowerCase() === '.map');

console.log(`Bundle size report (.output/chrome-mv3):`);
for (const file of files) {
  console.log(`  ${(file.bytes / 1024).toFixed(2).padStart(7)} KB  ${file.path}`);
}
console.log(`  -------`);
console.log(
  `  ${(totalBytes / 1024).toFixed(2).padStart(7)} KB  TOTAL (limit ${(MAX_BYTES / 1024).toFixed(0)} KB)`,
);

const failures = [];
for (const icon of ['icon/16.png', 'icon/32.png', 'icon/48.png', 'icon/128.png']) {
  if (!files.some((f) => f.path === icon)) {
    failures.push(`Missing required manifest icon in build output: ${icon}`);
  }
}
if (totalBytes > MAX_BYTES) {
  failures.push(`Total bundle size ${totalBytes} bytes exceeds ${MAX_BYTES} bytes limit.`);
}
if (wasmFiles.length > 0) {
  failures.push(`Forbidden .wasm assets found: ${wasmFiles.map((f) => f.path).join(', ')}`);
}
if (mapFiles.length > 0) {
  failures.push(`Forbidden .map source maps found: ${mapFiles.map((f) => f.path).join(', ')}`);
}

if (failures.length > 0) {
  for (const msg of failures) console.error(`FAIL: ${msg}`);
  process.exit(1);
}

console.log('PASS: Bundle size, zero-WASM, and zero-sourcemap gates satisfied.');
