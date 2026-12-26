import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const ROOT_DIR = process.cwd();
const OUT_DIR = join(ROOT_DIR, '.output', 'chrome-mv3');
const SRC_DIR = join(ROOT_DIR, 'src');
const MAX_BYTES = 250 * 1024;
const MAX_SRC_LINES = 500;

const FORBIDDEN_DEPS = [
  'react',
  'react-dom',
  'preact/compat',
  'sql.js',
  'openai',
  '@anthropic-ai/sdk',
  '@google/genai',
  'microsoft-cognitiveservices-speech-sdk',
];

const FORBIDDEN_CONTENT_LITERALS = [
  '127.0.0.1',
  'localhost',
  'apiKey',
  'azureTtsKey',
  'ankiApiKey',
  'withanki.settings.v1',
  'withanki.sessionKeys.v1',
  'WithAnki_SpeakChunk_v2',
];

function walk(dir, baseDir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, baseDir, files);
    } else {
      files.push({
        full,
        path: relative(baseDir, full).replaceAll('\\', '/'),
        bytes: stat.size,
      });
    }
  }
  return files;
}

const files = walk(OUT_DIR, OUT_DIR).sort((a, b) => b.bytes - a.bytes);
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

// Dependency hygiene: forbid React, preact/compat, WASM DBs, and heavy AI/TTS SDKs.
const pkg = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
const prodDeps = Object.keys(pkg.dependencies ?? {});
for (const dep of prodDeps) {
  if (FORBIDDEN_DEPS.includes(dep)) {
    failures.push(`Forbidden production dependency in package.json: ${dep}`);
  }
}

// Content script isolation gate: built content.js must never contain secrets, localhost, or settings keys.
const contentFile = files.find((f) => f.path === 'content-scripts/content.js');
if (!contentFile) {
  failures.push('Missing built content-scripts/content.js');
} else {
  const contentCode = readFileSync(contentFile.full, 'utf8');
  for (const token of FORBIDDEN_CONTENT_LITERALS) {
    if (contentCode.includes(token)) {
      failures.push(`Content script isolation violation: "${token}" found in content.js`);
    }
  }
}

// Hard 500-line single-file cap & zero preact/compat imports across src/ (AGENTS.md §1.1, §1.4).
const PREACT_COMPAT_RE = /['"]preact\/compat(?:\/[^'"]*)?['"]/;
for (const srcFile of walk(SRC_DIR, ROOT_DIR)) {
  const source = readFileSync(srcFile.full, 'utf8');
  if (PREACT_COMPAT_RE.test(source)) {
    failures.push(`Forbidden preact/compat import found in ${srcFile.path}`);
  }
  const lines = source.split('\n').length;
  if (lines > MAX_SRC_LINES) {
    failures.push(
      `Source file exceeds ${MAX_SRC_LINES}-line hard cap: ${srcFile.path} (${lines} lines)`,
    );
  }
}

if (failures.length > 0) {
  for (const msg of failures) console.error(`FAIL: ${msg}`);
  process.exit(1);
}

console.log(
  'PASS: Bundle size, zero-WASM, zero-sourcemap, content isolation, dependency, and 500-line gates satisfied.',
);
