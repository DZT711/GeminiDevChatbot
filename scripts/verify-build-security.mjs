import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

export const MONITORED_SECRET_ENV_KEYS = [
  'GEMINI_API_KEY',
  'JWT_SECRET',
  'ENCRYPTION_MASTER_KEY',
  'ENCRYPTION_KEY',
  'SESSION_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DATABASE_URL',
  'NOTION_PAT',
  'E2B_API_KEY',
  'GITHUB_TOKEN',
  'GITHUB_CLIENT_SECRET',
  'GOOGLE_CLIENT_SECRET',
];

export function collectSensitiveEnvValues(env = process.env) {
  const candidates = [];
  const sentinel = env.CI_SENTINEL_SECRET;
  if (typeof sentinel === 'string' && sentinel.trim().length >= 8) {
    candidates.push({ id: 'CI_SENTINEL_SECRET', value: sentinel.trim() });
  }

  const placeholderPrefixes = ['your_', 'dummy', 'example', 'changeme', 'test_only', 'placeholder'];
  for (const keyName of MONITORED_SECRET_ENV_KEYS) {
    const raw = env[keyName];
    if (typeof raw !== 'string') continue;
    const val = raw.trim();
    if (val.length < 12) continue;
    const lower = val.toLowerCase();
    if (placeholderPrefixes.some((p) => lower.startsWith(p))) continue;
    candidates.push({ id: `ENV:${keyName}`, value: val });
  }

  return candidates;
}

export const FORBIDDEN_PUBLIC_BOUNDARY_RULES = [
  {
    id: 'SERVER_BUNDLE_CJS',
    reason: 'CommonJS server artifact must not be exposed in public/ or dist/.',
    remediation: 'Remove the .cjs file from public/ and rebuild dist/.',
    test: (rel) => rel.endsWith('.cjs'),
  },
  {
    id: 'SOURCE_MAP',
    reason: 'Source map must not be exposed in public/ or dist/.',
    remediation: 'Remove the .map file from public/ and disable public sourcemaps before rebuilding.',
    test: (rel) => rel.endsWith('.map'),
  },
  {
    id: 'SERVER_BUILD_PATH',
    reason: 'Server build directory artifact must not be exposed in public/ or dist/.',
    remediation: 'Remove the server-build artifact from public/ and rebuild dist/.',
    test: (rel) => /server-build/i.test(rel),
  },
  {
    id: 'PROMPT_DUMP_PASTE',
    reason: 'Accidental Paste_* prompt dump artifact must not be exposed in public/ or dist/.',
    remediation: 'Remove the Paste_* file from public/ (intentional historical archives belong only under docs/archive/aistudio/) and rebuild dist/.',
    test: (_rel, base) => /Paste_/i.test(base),
  },
  {
    id: 'AISTUDIO_ARTIFACT',
    reason: 'AI Studio screenshot/upload artifact must not exist in public/ or dist/.',
    remediation: 'Confirm it has no application references, remove the file and empty parent directories from public/, and rebuild dist/.',
    test: (rel) => /aistudio/i.test(rel),
  },
  {
    id: 'DEV_SKILL_SOURCES',
    reason: 'Internal skill registry, routing and project notes must stay out of public/ and dist/.',
    remediation: 'Remove the copied docs/engineering/skills directory and rebuild.',
    test: (rel) => /(^|[\\/])docs[\\/]engineering[\\/]skills([\\/]|$)/i.test(rel),
  },
  {
    id: 'DEV_SKILLS_DIRECTORY',
    reason: 'Internal agents/ or legacy .agents/ engineering directory must not be exposed in public/ or dist/.',
    remediation: 'Remove agents/ or legacy .agents/ copies from public/ and rebuild dist/.',
    test: (rel) => /(^|[\\/])\.?agents([\\/]|$)/i.test(rel),
  },
  {
    id: 'AGENTS_INSTRUCTIONS',
    reason: 'Internal AGENTS.md file must not be exposed in public/ or dist/.',
    remediation: 'Remove AGENTS.md from public/ and rebuild dist/.',
    test: (_rel, base) => /^AGENTS\.md$/i.test(base),
  },
  {
    id: 'DEVELOPER_BRAIN_PATH',
    reason: 'Internal docs/brain/ directory must not be exposed in public/ or dist/.',
    remediation: 'Remove docs/brain/ copies from public/ and rebuild dist/.',
    test: (rel) => /docs[\\/]brain([\\/]|$)/i.test(rel),
  },
  {
    id: 'ENV_FILE',
    reason: 'Environment file (.env*) must not be exposed in public/ or dist/.',
    remediation: 'Remove the .env* file from public/ immediately (do not inspect or commit secrets) and rebuild dist/.',
    test: (_rel, base) => /^\.env/i.test(base),
  },
];

export function matchForbiddenPublicArtifact(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const base = path.posix.basename(normalized);
  for (const rule of FORBIDDEN_PUBLIC_BOUNDARY_RULES) {
    if (rule.test(normalized, base)) {
      return rule;
    }
  }
  return null;
}

export function runBuildSecurityScan(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const env = options.env || process.env;
  const requireSentinels = Boolean(options.requireSentinels || env.CI_REQUIRE_SENTINELS === 'true');
  const distDir = path.join(rootDir, 'dist');
  const serverBuildDir = path.join(rootDir, 'server-build');
  const serverBundle = path.join(serverBuildDir, 'server.cjs');
  const serverMap = path.join(serverBuildDir, 'server.cjs.map');
  const apiIndex = path.join(rootDir, 'api', 'index.js');

  const findings = [];
  const recordFinding = (category, identifier, filePath, count = 1) => {
    findings.push({
      category,
      identifier,
      path: path.relative(rootDir, filePath) || path.basename(filePath),
      count,
    });
  };

  // 1. Mandatory build artifact existence checks (fail closed on missing outputs)
  const requiredPaths = [
    { p: distDir, type: 'dir', name: 'dist/' },
    { p: path.join(distDir, 'index.html'), type: 'file', name: 'dist/index.html' },
    { p: path.join(distDir, 'assets'), type: 'dir', name: 'dist/assets/' },
    { p: serverBuildDir, type: 'dir', name: 'server-build/' },
    { p: serverBundle, type: 'file', name: 'server-build/server.cjs' },
    { p: serverMap, type: 'file', name: 'server-build/server.cjs.map' },
    { p: apiIndex, type: 'file', name: 'api/index.js' },
  ];

  for (const req of requiredPaths) {
    if (!fs.existsSync(req.p)) {
      return {
        ok: false,
        error: `BUILD SECURITY ERROR: Required build artifact missing: ${req.name}`,
        findings,
        distFileCount: 0,
        checkedIdentifiers: [],
      };
    }
    const stat = fs.statSync(req.p);
    if (req.type === 'dir' && !stat.isDirectory()) {
      return {
        ok: false,
        error: `BUILD SECURITY ERROR: Expected directory for ${req.name}`,
        findings,
        distFileCount: 0,
        checkedIdentifiers: [],
      };
    }
    if (req.type === 'file' && (!stat.isFile() || stat.size === 0)) {
      return {
        ok: false,
        error: `BUILD SECURITY ERROR: Required artifact is empty or not a file: ${req.name}`,
        findings,
        distFileCount: 0,
        checkedIdentifiers: [],
      };
    }
  }

  const distFiles = walkFiles(distDir);
  if (distFiles.length === 0) {
    return {
      ok: false,
      error: 'BUILD SECURITY ERROR: dist/ contains zero files.',
      findings,
      distFileCount: 0,
      checkedIdentifiers: [],
    };
  }

  const secretValues = collectSensitiveEnvValues(env);
  if (requireSentinels && !secretValues.some((s) => s.id === 'CI_SENTINEL_SECRET' || s.id === 'ENV:GEMINI_API_KEY')) {
    return {
      ok: false,
      error: 'BUILD SECURITY ERROR: --require-sentinels enabled, but CI_SENTINEL_SECRET or sentinel GEMINI_API_KEY is missing.',
      findings,
      distFileCount: distFiles.length,
      checkedIdentifiers: secretValues.map((s) => s.id),
    };
  }

  const browserCredentialPatterns = [
    { id: 'PATTERN:GOOGLE_AI_KEY', regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/g },
    { id: 'PATTERN:GOOGLE_AQ_KEY', regex: /(?<![A-Za-z0-9_.-])AQ\.[0-9A-Za-z._-]{16,}/g },
    { id: 'PATTERN:SK_CREDENTIAL', regex: /(?<![A-Za-z0-9_-])sk-(?:(?:ant|proj|live|test)-[0-9A-Za-z_-]{16,}|[0-9A-Za-z]{20,})/g },
    { id: 'PATTERN:GITHUB_TOKEN', regex: /(?<![A-Za-z0-9_-])gh[pousr]_[0-9A-Za-z]{20,}/g },
    { id: 'PATTERN:NOTION_TOKEN', regex: /(?<![A-Za-z0-9_-])ntn_[0-9A-Za-z]{20,}/g },
    { id: 'PATTERN:PRIVATE_KEY_PEM', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  ];

  const browserForbiddenIdentifiers = [
    { id: 'SDK:GoogleGenAI', needle: 'GoogleGenAI' },
    { id: 'SDK:@google/genai', needle: '@google/genai' },
    { id: 'ENV_REF:GEMINI_API_KEY', needle: 'GEMINI_API_KEY' },
    { id: 'ENV_REF:ALLOW_SHARED_SERVER_GEMINI_KEY', needle: 'ALLOW_SHARED_SERVER_GEMINI_KEY' },
    { id: 'ENV_REF:ENCRYPTION_MASTER_KEY', needle: 'ENCRYPTION_MASTER_KEY' },
    { id: 'ENV_REF:ENCRYPTION_KEY', needle: 'ENCRYPTION_KEY' },
    { id: 'ENV_REF:SESSION_SECRET', needle: 'SESSION_SECRET' },
    { id: 'ENV_REF:SUPABASE_SERVICE_ROLE_KEY', needle: 'SUPABASE_SERVICE_ROLE_KEY' },
    { id: 'ENV_REF:OPENROUTER_API_KEY', needle: 'OPENROUTER_API_KEY' },
    { id: 'ENV_REF:OPENAI_API_KEY', needle: 'OPENAI_API_KEY' },
    { id: 'ENV_REF:DATABASE_URL', needle: 'DATABASE_URL' },
    { id: 'ENV_REF:E2B_API_KEY', needle: 'E2B_API_KEY' },
    { id: 'ENV_REF:SANDBOX_PROVIDER', needle: 'SANDBOX_PROVIDER' },
  ];

  for (const df of distFiles) {
    const rel = path.relative(rootDir, df);
    const base = path.basename(df);

    if (matchForbiddenPublicArtifact(rel)) {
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
        const count = id.startsWith('ENV_REF:')
          ? countRegexMatches(content, new RegExp(`(?<![A-Za-z0-9_])${needle}(?![A-Za-z0-9_])`, 'g'))
          : countOccurrences(content, needle);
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

  // 3. Scan private Node server, server sourcemap, and Vercel serverless bundles
  //    for actual leaked secrets (never echo actual values).
  const serverCredentialPatterns = [
    { id: 'PATTERN:GOOGLE_AI_KEY', regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/g },
    { id: 'PATTERN:GOOGLE_AQ_KEY', regex: /(?<![A-Za-z0-9_.-])AQ\.[0-9A-Za-z._-]{16,}/g },
    { id: 'PATTERN:GITHUB_TOKEN', regex: /(?<![A-Za-z0-9_-])gh[pousr]_[0-9A-Za-z]{20,}/g },
    { id: 'PATTERN:NOTION_TOKEN', regex: /(?<![A-Za-z0-9_-])ntn_[0-9A-Za-z]{20,}/g },
    { id: 'PATTERN:PRIVATE_KEY_PEM', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  ];

  for (const serverFile of [serverBundle, serverMap, apiIndex]) {
    const content = fs.readFileSync(serverFile, 'utf-8');
    const isMap = serverFile.endsWith('.map');
    for (const { id, value } of secretValues) {
      const count = countOccurrences(content, value);
      if (count > 0) {
        recordFinding(isMap ? 'SOURCEMAP_EMBEDDED_SECRET' : 'SERVER_EMBEDDED_SECRET', id, serverFile, count);
      }
    }
    for (const { id, regex } of serverCredentialPatterns) {
      const count = countRegexMatches(content, regex);
      if (count > 0) {
        recordFinding(isMap ? 'SOURCEMAP_CREDENTIAL_PATTERN' : 'SERVER_CREDENTIAL_PATTERN', id, serverFile, count);
      }
    }
  }

  return {
    ok: findings.length === 0,
    error: findings.length > 0 ? 'BUILD SECURITY SCAN FAILED. Redacted findings (no secret values printed):' : undefined,
    findings,
    distFileCount: distFiles.length,
    checkedIdentifiers: secretValues.map((s) => s.id),
  };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const requireSentinels = process.argv.includes('--require-sentinels');
  const result = runBuildSecurityScan({ requireSentinels });

  if (!result.ok) {
    console.error(result.error);
    for (const f of result.findings) {
      console.error(`  - [${f.category}] identifier=${f.identifier} path=${f.path} occurrences=${f.count}`);
    }
    process.exit(1);
  }

  console.log('BUILD SECURITY VERIFICATION PASSED:');
  console.log(
    `  - Browser assets scanned (dist/): ${result.distFileCount} files (0 server artifacts, 0 prompt dumps, 0 env files)`,
  );
  console.log('  - Private Node bundle & sourcemap verified: server-build/server.cjs, server-build/server.cjs.map');
  console.log('  - Serverless entry verified: api/index.js');
  console.log(
    `  - Sensitive secret identifiers checked (redacted): ${result.checkedIdentifiers.join(', ') || 'patterns-only'}`,
  );
}

