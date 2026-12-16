import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const SERVER_BUILD_DIR = path.join(ROOT_DIR, 'server-build');
const SERVER_BUNDLE = path.join(SERVER_BUILD_DIR, 'server.cjs');
const SERVER_MAP = path.join(SERVER_BUILD_DIR, 'server.cjs.map');
const API_INDEX = path.join(ROOT_DIR, 'api', 'index.js');

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

function countRegexMatches(haystack, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const matches = haystack.match(re);
  return matches ? matches.length : 0;
}

function collectSensitiveEnvValues() {
  const candidates = [];
  const sentinel = process.env.CI_SENTINEL_SECRET;
  if (typeof sentinel === 'string' && sentinel.trim().length >= 8) {
    candidates.push({ id: 'CI_SENTINEL_SECRET', value: sentinel.trim() });
  }

  const envKeysToCheck = [
    'GEMINI_API_KEY',
    'JWT_SECRET',
    'ENCRYPTION_KEY',
    'DATABASE_URL',
    'NOTION_PAT',
    'E2B_API_KEY',
    'GITHUB_CLIENT_SECRET',
    'GOOGLE_CLIENT_SECRET',
  ];

  const placeholderPrefixes = ['your_', 'dummy', 'example', 'changeme', 'test_only', 'placeholder'];
  for (const keyName of envKeysToCheck) {
    const raw = process.env[keyName];
    if (typeof raw !== 'string') continue;
    const val = raw.trim();
    if (val.length < 12) continue;
    const lower = val.toLowerCase();
    if (placeholderPrefixes.some((p) => lower.startsWith(p))) continue;
    candidates.push({ id: `ENV:${keyName}`, value: val });
  }

  return candidates;
}

const findings = [];

function recordFinding(category, identifier, filePath, count = 1) {
  findings.push({
    category,
    identifier,
    path: path.relative(ROOT_DIR, filePath),
    count,
  });
}

// 1. Mandatory build artifact existence checks (fail closed on missing outputs)
const requiredPaths = [
  { p: DIST_DIR, type: 'dir', name: 'dist/' },
  { p: path.join(DIST_DIR, 'index.html'), type: 'file', name: 'dist/index.html' },
  { p: path.join(DIST_DIR, 'assets'), type: 'dir', name: 'dist/assets/' },
  { p: SERVER_BUILD_DIR, type: 'dir', name: 'server-build/' },
  { p: SERVER_BUNDLE, type: 'file', name: 'server-build/server.cjs' },
  { p: SERVER_MAP, type: 'file', name: 'server-build/server.cjs.map' },
  { p: API_INDEX, type: 'file', name: 'api/index.js' },
];

for (const req of requiredPaths) {
  if (!fs.existsSync(req.p)) {
    console.error(`BUILD SECURITY ERROR: Required build artifact missing: ${req.name}`);
    process.exit(1);
  }
  const stat = fs.statSync(req.p);
  if (req.type === 'dir' && !stat.isDirectory()) {
    console.error(`BUILD SECURITY ERROR: Expected directory for ${req.name}`);
    process.exit(1);
  }
  if (req.type === 'file' && (!stat.isFile() || stat.size === 0)) {
    console.error(`BUILD SECURITY ERROR: Required artifact is empty or not a file: ${req.name}`);
    process.exit(1);
  }
}

// 2. Verify browser-deliverable assets in dist/
const distFiles = walkFiles(DIST_DIR);
if (distFiles.length === 0) {
  console.error('BUILD SECURITY ERROR: dist/ contains zero files.');
  process.exit(1);
}

const secretValues = collectSensitiveEnvValues();
const browserCredentialPatterns = [
  { id: 'PATTERN:GOOGLE_AI_KEY', regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/g },
  { id: 'PATTERN:GOOGLE_AQ_KEY', regex: /(?<![A-Za-z0-9_.-])AQ\.[0-9A-Za-z._-]{16,}/g },
  { id: 'PATTERN:SK_CREDENTIAL', regex: /(?<![A-Za-z0-9_-])sk-(?:(?:ant|proj|live|test)-[0-9A-Za-z_-]{16,}|[0-9A-Za-z]{20,})/g },
  { id: 'PATTERN:GITHUB_TOKEN', regex: /(?<![A-Za-z0-9_-])gh[pousr]_[0-9A-Za-z]{20,}/g },
  { id: 'PATTERN:NOTION_TOKEN', regex: /(?<![A-Za-z0-9_-])ntn_[0-9A-Za-z]{20,}/g },
];

const browserForbiddenIdentifiers = [
  { id: 'SDK:GoogleGenAI', needle: 'GoogleGenAI' },
  { id: 'SDK:@google/genai', needle: '@google/genai' },
  { id: 'ENV_REF:GEMINI_API_KEY', needle: 'GEMINI_API_KEY' },
  { id: 'ENV_REF:ALLOW_SHARED_SERVER_GEMINI_KEY', needle: 'ALLOW_SHARED_SERVER_GEMINI_KEY' },
  { id: 'ENV_REF:ENCRYPTION_KEY', needle: 'ENCRYPTION_KEY' },
  { id: 'ENV_REF:DATABASE_URL', needle: 'DATABASE_URL' },
];

for (const df of distFiles) {
  const rel = path.relative(ROOT_DIR, df);
  const base = path.basename(df);

  if (
    rel.endsWith('.cjs') ||
    rel.endsWith('.map') ||
    /server-build/i.test(rel) ||
    /Paste_/i.test(base) ||
    /aistudio/i.test(rel) ||
    /^\.env/i.test(base)
  ) {
    recordFinding('PUBLIC_ARTIFACT_BOUNDARY', `FORBIDDEN_PUBLIC_FILE:${base}`, df, 1);
  }

  if (/\.(js|mjs|cjs|css|html|json|svg|txt)$/i.test(df)) {
    const content = fs.readFileSync(df, 'utf-8');

    for (const { id, value } of secretValues) {
      const count = countOccurrences(content, value);
      if (count > 0) {
        recordFinding('BROWSER_SECRET_LEAK', id, df, count);
      }
    }

    for (const { id, needle } of browserForbiddenIdentifiers) {
      const count = countOccurrences(content, needle);
      if (count > 0) {
        recordFinding('BROWSER_PRIVILEGED_MARKER', id, df, count);
      }
    }

    for (const { id, regex } of browserCredentialPatterns) {
      const count = countRegexMatches(content, regex);
      if (count > 0) {
        recordFinding('BROWSER_CREDENTIAL_PATTERN', id, df, count);
      }
    }
  }
}

// 3. Scan private Node server & Vercel serverless bundles for actual leaked secrets
//    (without flagging harmless process.env.* references)
const serverCredentialPatterns = [
  { id: 'PATTERN:GOOGLE_AI_KEY', regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/g },
  { id: 'PATTERN:GOOGLE_AQ_KEY', regex: /(?<![A-Za-z0-9_.-])AQ\.[0-9A-Za-z._-]{16,}/g },
  { id: 'PATTERN:GITHUB_TOKEN', regex: /(?<![A-Za-z0-9_-])gh[pousr]_[0-9A-Za-z]{20,}/g },
  { id: 'PATTERN:NOTION_TOKEN', regex: /(?<![A-Za-z0-9_-])ntn_[0-9A-Za-z]{20,}/g },
];

for (const serverFile of [SERVER_BUNDLE, API_INDEX]) {
  const content = fs.readFileSync(serverFile, 'utf-8');
  for (const { id, value } of secretValues) {
    const count = countOccurrences(content, value);
    if (count > 0) {
      recordFinding('SERVER_EMBEDDED_SECRET', id, serverFile, count);
    }
  }
  for (const { id, regex } of serverCredentialPatterns) {
    const count = countRegexMatches(content, regex);
    if (count > 0) {
      recordFinding('SERVER_CREDENTIAL_PATTERN', id, serverFile, count);
    }
  }
}

if (findings.length > 0) {
  console.error('BUILD SECURITY SCAN FAILED. Redacted findings (no secret values printed):');
  for (const f of findings) {
    console.error(`  - [${f.category}] identifier=${f.identifier} path=${f.path} occurrences=${f.count}`);
  }
  process.exit(1);
}

console.log('BUILD SECURITY VERIFICATION PASSED:');
console.log(`  - Browser assets scanned (dist/): ${distFiles.length} files (0 server artifacts, 0 prompt dumps, 0 env files)`);
console.log('  - Private Node bundle verified: server-build/server.cjs (+ server.cjs.map)');
console.log('  - Serverless entry verified: api/index.js');
console.log(`  - Sensitive secret identifiers checked (redacted): ${secretValues.map((s) => s.id).join(', ') || 'patterns-only'}`);
