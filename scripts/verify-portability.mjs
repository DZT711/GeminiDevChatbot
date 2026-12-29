import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifySkillRegistry } from './verify-skill-registry.mjs';
import { matchForbiddenPublicArtifact } from './verify-build-security.mjs';

const CORE_MANDATORY_FILES = [
  'AGENTS.md',
  '.gitignore',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'vercel.json',
  'index.html',
  '.github/workflows/ci.yml',
  'playwright.config.ts',
  'e2e/postA02Regressions.spec.ts',
  'src/server/tests/agentActivityPersistence.test.ts',
  'src/shared/pricingPolicy.ts',
  'src/server/services/routing/fallbackEligibility.ts',
  'src/client/services/modelSelectionPolicy.ts',
  'scripts/bootstrap-skills.mjs',
  'scripts/verify-skill-registry.mjs',
  'scripts/verify-portability.mjs',
];

const PRIVATE_MUST_STAY_IGNORED = [
  { path: '.gemini/settings.json', isDir: false },
  { path: '.claude/settings.json', isDir: false },
  { path: '.env', isDir: false },
  { path: '.env.local', isDir: false },
  { path: 'node_modules/example/index.js', isDir: false },
  { path: 'test-results/.last-run.json', isDir: false },
  { path: 'playwright-report/index.html', isDir: false },
  { path: 'blob-report/report.zip', isDir: false },
  { path: 'agents/unreviewed/evil.sh', isDir: false },
  { path: 'agents/skills/find-skills/unreviewed.py', isDir: false },
  { path: 'agents/skills/unknown-skill/SKILL.md', isDir: false },
];

const REPO_REF_PATTERNS = [
  /\bscripts\/[A-Za-z0-9._/-]+\.(?:mjs|js|cjs|ts)\b/g,
  /\bsrc\/server\/tests\/[A-Za-z0-9._/-]+\.(?:ts|js|mjs)\b/g,
  /\be2e\/[A-Za-z0-9._/-]+\.(?:spec|test)\.(?:ts|js)\b/g,
  /\bagents\/[A-Za-z0-9._/-]+\.(?:json|md|txt)\b/g,
  /\bAGENTS\.md\b/g,
];

const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);
const ALLOWED_PASTE_ARCHIVE_PREFIX = 'docs/archive/aistudio/';
const TRANSIENT_REPORT_DIR_NAMES = new Set(['test-results', 'playwright-report', 'blob-report']);
const TRANSIENT_AUTH_DIR_PATTERN = /(?:^|\/)playwright\/\.auth$/i;
const TRANSIENT_FILE_PATTERNS = [
  /^storageState.*\.json$/i,
  /^playwright-state.*\.json$/i,
  /(?:^|\.)trace\.zip$/i,
  /\.tmp\.png$/i,
];
const WORKSPACE_SKIP_DIR_NAMES = new Set(['node_modules', '.git']);
const ROOT_ONLY_SKIP_DIR_NAMES = new Set(['server-build']);

function toPosixRel(rootDir, fullPath) {
  return path.relative(rootDir, fullPath).split(path.sep).join('/');
}

/**
 * Shared transient report/auth directory classifier (`LFR-R1.1-01`).
 * Matches report and Playwright auth directories at root or nested inside any scanned zone.
 */
export function isTransientReportDir(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return false;
  const base = path.posix.basename(normalized).toLowerCase();
  return TRANSIENT_REPORT_DIR_NAMES.has(base) || TRANSIENT_AUTH_DIR_PATTERN.test(normalized);
}

/**
 * Shared transient artifact file classifier (`LFR-R1.1-01` / `LFR-R1.1-02`).
 * Matches storageState*.json, playwright-state*.json, bare/prefixed trace.zip, and *.tmp.png.
 */
export function isTransientArtifactFile(baseName) {
  const base = String(baseName || '');
  if (!base) return false;
  return TRANSIENT_FILE_PATTERNS.some((pat) => pat.test(base));
}

function classifyHygieneDirectory({ rel, scanZone }) {
  const errors = [];
  let skipDescent = false;

  if ((scanZone === 'public' || scanZone === 'dist') && /aistudio/i.test(rel)) {
    errors.push({
      category: scanZone === 'public' ? 'forbidden-public-dir' : 'forbidden-dist-dir',
      path: `${rel}/`,
      reason: 'AI Studio screenshot/artifact directory must not exist in public/ or dist/ (even when empty).',
      remediation: `Remove "${rel}/" after confirming no application references exist; rebuild dist/ if applicable.`,
    });
  }

  if (isTransientReportDir(rel)) {
    errors.push({
      category: 'transient-report-dir',
      path: `${rel}/`,
      reason: 'Transient Playwright/test output directory must be removed before export or handoff.',
      remediation: `Delete "${rel}/" after inspecting results and re-run npm run verify:portability.`,
    });
    skipDescent = true;
  }

  return { errors, skipDescent };
}

function classifyHygieneFile({ rel, base, scanZone, rootDir, rules, hasGit, strictPrivateEnv }) {
  const errors = [];
  const warnings = [];

  if (scanZone === 'public' || scanZone === 'dist') {
    const matchedRule = matchForbiddenPublicArtifact(rel);
    if (matchedRule) {
      errors.push({
        category: scanZone === 'public' ? 'forbidden-public-file' : 'forbidden-dist-file',
        path: rel,
        reason: `${matchedRule.id}: ${matchedRule.reason}`,
        remediation: matchedRule.remediation,
      });
    }
  } else {
    // Accidental Paste_* outside intentional archive
    if (/^Paste_/i.test(base) && !rel.startsWith(ALLOWED_PASTE_ARCHIVE_PREFIX)) {
      errors.push({
        category: 'accidental-paste-artifact',
        path: rel,
        reason: 'Accidental Paste_* artifact outside docs/archive/aistudio/.',
        remediation: `Review and remove "${rel}" (only intentional archives belong under docs/archive/aistudio/).`,
      });
    }

    // Private .env* files (never read or print contents)
    if (/^\.env/i.test(base) && !SAFE_ENV_TEMPLATES.has(base.toLowerCase())) {
      const isRootLevel = !rel.includes('/');
      const ignoredByRules = isIgnoredByGitignore(rel, rules, false);
      const ignoredByGit = hasGit ? gitCheckIgnored(rootDir, rel) : null;
      const trackedByGit = hasGit ? gitIsTracked(rootDir, rel) : false;
      const safelyIgnored = hasGit ? ignoredByGit === true && !trackedByGit : ignoredByRules;

      if (!isRootLevel || trackedByGit || !safelyIgnored || strictPrivateEnv) {
        errors.push({
          category: 'private-env-file',
          path: rel,
          reason: trackedByGit
            ? 'Private .env* file is tracked by Git (contents not read).'
            : !isRootLevel
              ? 'Private .env* file exists inside a subdirectory (contents not read).'
              : !safelyIgnored
                ? 'Private .env* file is not ignored by .gitignore (contents not read).'
                : 'Private .env* file present under strict export check (contents not read).',
          remediation: `Ensure "${rel}" is excluded from exports and Git tracking; keep only .env.example in source control.`,
        });
      } else {
        warnings.push({
          category: 'private-env-root-local',
          path: rel,
          reason: 'Ignored local root .env* file detected (contents not read). Common in hosted AI Studio sandboxes, but must NOT be copied into manual exports or commits.',
          remediation: `Verify "${rel}" stays excluded when exporting or syncing outside this workspace.`,
        });
      }
    }
  }

  // Transient report / state / trace / temp screenshot files across ALL zones (workspace, public/, dist/)
  if (isTransientArtifactFile(base)) {
    errors.push({
      category: 'transient-artifact-file',
      path: rel,
      reason: 'Transient test state, trace, or temporary screenshot artifact must not be left in the workspace before export.',
      remediation: `Remove "${rel}" and re-run npm run verify:portability.`,
    });
  }

  return { errors, warnings };
}

/**
 * Deterministic, read-only pre-export artifact hygiene scanner (`LFR-R1-02` / `LFR-R1.1`).
 * Uses a single unified traversal across workspace, `public/`, and `dist/`.
 * Never follows symlinks, never deletes files, and never opens, reads, parses, or prints `.env*` contents.
 */
export function scanExportHygiene(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  const hasGit = Boolean(options.hasGit);
  const strictPrivateEnv = Boolean(options.strictPrivateEnv);
  const rules = Array.isArray(options.rules)
    ? options.rules
    : fs.existsSync(path.join(rootDir, '.gitignore'))
      ? parseGitignore(fs.readFileSync(path.join(rootDir, '.gitignore'), 'utf-8'))
      : [];

  const findings = [];
  const warnings = [];
  const seenFindings = new Set();
  const seenWarnings = new Set();

  const addFinding = (finding) => {
    const key = `${finding.category}\0${finding.path}`;
    if (seenFindings.has(key)) return;
    seenFindings.add(key);
    findings.push(finding);
  };
  const addWarning = (warning) => {
    const key = `${warning.category}\0${warning.path}`;
    if (seenWarnings.has(key)) return;
    seenWarnings.add(key);
    warnings.push(warning);
  };

  const walk = (current, scanZone) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      // Never follow symlinks outside or within the scan root
      if (entry.isSymbolicLink()) continue;

      const full = path.join(current, entry.name);
      const resolved = path.resolve(full);
      if (!resolved.startsWith(rootPrefix)) continue;

      const rel = toPosixRel(rootDir, resolved);
      const base = entry.name;

      if (entry.isDirectory()) {
        // Apply dependency/Git directory exclusions only in the workspace zone; never suppress public/ or dist/ boundary checks (LFR-R1.1-F01)
        if (scanZone === 'workspace' && WORKSPACE_SKIP_DIR_NAMES.has(base)) continue;
        if (current === rootDir && ROOT_ONLY_SKIP_DIR_NAMES.has(base)) continue;

        const nextZone =
          current === rootDir && (base === 'public' || base === 'dist') ? base : scanZone;

        const { errors: dirErrors, skipDescent } = classifyHygieneDirectory({
          rel,
          scanZone: nextZone,
        });
        for (const f of dirErrors) addFinding(f);
        if (skipDescent) continue;

        walk(resolved, nextZone);
        continue;
      }

      if (!entry.isFile()) continue;

      const { errors: fileErrors, warnings: fileWarnings } = classifyHygieneFile({
        rel,
        base,
        scanZone,
        rootDir,
        rules,
        hasGit,
        strictPrivateEnv,
      });
      for (const f of fileErrors) addFinding(f);
      for (const w of fileWarnings) addWarning(w);
    }
  };

  walk(rootDir, 'workspace');

  findings.sort((a, b) => a.path.localeCompare(b.path) || a.category.localeCompare(b.category));
  warnings.sort((a, b) => a.path.localeCompare(b.path) || a.category.localeCompare(b.category));

  return {
    ok: findings.length === 0,
    errors: findings,
    warnings,
  };
}

function globToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$+?.()|{}[]'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return new RegExp(`^${out}$`);
}

export function parseGitignore(content) {
  const rules = [];
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    let line = rawLine;
    if (!line || line.trim().length === 0) continue;
    if (line.startsWith('#')) continue;
    line = line.replace(/\s+$/, '');
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    }
    if (!line) continue;

    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    if (!line) continue;

    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    } else if (line.includes('/')) {
      anchored = true;
    }

    const regex = anchored
      ? globToRegExp(line)
      : new RegExp(`(?:^|/)${globToRegExp(line).source.slice(1)}`);

    rules.push({ raw: rawLine, negated, dirOnly, anchored, regex });
  }
  return rules;
}

function matchRules(relPath, rules, isDir) {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    if (rule.regex.test(relPath)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * Snapshot-compatible .gitignore evaluator approximating Git's directory-descent semantics:
 * if a parent directory is ignored and not explicitly re-included via a `!` rule,
 * children inside that directory remain ignored.
 */
export function isIgnoredByGitignore(relPath, rules, isDir = false) {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!normalized) return false;
  const parts = normalized.split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    const ancestor = parts.slice(0, i + 1).join('/');
    if (matchRules(ancestor, rules, true)) {
      return true;
    }
  }
  return matchRules(normalized, rules, isDir);
}

function detectGitRepository(rootDir) {
  const dotGit = path.join(rootDir, '.git');
  if (!fs.existsSync(dotGit)) {
    return false;
  }
  const res = cp.spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: rootDir,
    encoding: 'utf-8',
  });
  return res.status === 0 && res.stdout.trim() === 'true';
}

function gitCheckIgnored(rootDir, relPath) {
  const res = cp.spawnSync('git', ['check-ignore', '-q', '--', relPath], {
    cwd: rootDir,
    encoding: 'utf-8',
  });
  if (res.status === 0) return true;
  if (res.status === 1) return false;
  return null;
}

function gitIsTracked(rootDir, relPath) {
  const res = cp.spawnSync('git', ['ls-files', '--error-unmatch', '--', relPath], {
    cwd: rootDir,
    encoding: 'utf-8',
  });
  return res.status === 0;
}

function extractReferencedPaths(text) {
  const refs = new Set();
  for (const pat of REPO_REF_PATTERNS) {
    const re = new RegExp(pat.source, pat.flags);
    let m;
    while ((m = re.exec(text)) !== null) {
      refs.add(m[0]);
    }
  }
  return refs;
}

export function collectMandatoryExportFiles(rootDir) {
  const entries = new Map();
  const add = (relPath, category, source) => {
    const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm) return;
    if (!entries.has(norm)) {
      entries.set(norm, { path: norm, category, sources: [source] });
    } else {
      const existing = entries.get(norm);
      if (!existing.sources.includes(source)) {
        existing.sources.push(source);
      }
    }
  };

  for (const f of CORE_MANDATORY_FILES) {
    add(f, 'core-ci-input', 'core-manifest');
  }

  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      const scriptText = Object.values(pkg.scripts || {}).join('\n');
      for (const ref of extractReferencedPaths(scriptText)) {
        add(ref, 'package-script-input', 'package.json');
      }
    } catch {
      // handled in verifyPortability
    }
  }

  const ciPath = path.join(rootDir, '.github/workflows/ci.yml');
  if (fs.existsSync(ciPath)) {
    const ciText = fs.readFileSync(ciPath, 'utf-8');
    for (const ref of extractReferencedPaths(ciText)) {
      add(ref, 'ci-workflow-input', '.github/workflows/ci.yml');
    }
  }

  add('docs/engineering/skills/skill-registry.json', 'required-tracked-source', 'skill-registry');
  add('docs/engineering/skills/skill-routing.md', 'required-tracked-source', 'skill-registry');

  const regPath = path.join(rootDir, 'docs/engineering/skills/skill-registry.json');
  if (fs.existsSync(regPath)) {
    try {
      const reg = JSON.parse(fs.readFileSync(regPath, 'utf-8'));
      if (Array.isArray(reg.skills)) {
        for (const s of reg.skills) {
          if (s && typeof s === 'object') {
            if (typeof s.localPath === 'string') add(s.localPath, 'reproducible-reviewed-asset', `skill:${s.id}`);
            if (typeof s.licensePath === 'string') add(s.licensePath, 'reproducible-reviewed-asset', `skill:${s.id}:license`);
            if (typeof s.notesPath === 'string') add(s.notesPath, 'required-tracked-source', `skill:${s.id}:notes`);
          }
        }
      }
    } catch {
      // handled by verifySkillRegistry
    }
  }

  return Array.from(entries.values()).sort((a, b) => a.path.localeCompare(b.path));
}

export function verifyPortability(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const errors = [];
  const warnings = [];
  const gitignoreAbs = path.join(rootDir, '.gitignore');

  const hasGit = options.forceNoGit ? false : detectGitRepository(rootDir);
  const mode = hasGit ? 'git-authoritative' : 'snapshot-gitignore-fallback';

  if (!fs.existsSync(gitignoreAbs)) {
    return {
      ok: false,
      mode,
      hasGit,
      gitTrackingVerified: false,
      errors: ['Missing root .gitignore file.'],
      warnings,
      files: [],
      requiredExportFiles: [],
      privateExclusions: [],
      exportHygiene: { ok: false, errors: [], warnings: [] },
      skillRegistryOk: false,
    };
  }

  const allowMissingReproducibleAssets = Boolean(options.allowMissingReproducibleAssets);
  const requireLicenseIntegrity = Boolean(options.requireLicenseIntegrity);
  const rules = parseGitignore(fs.readFileSync(gitignoreAbs, 'utf-8'));
  const skillResult = verifySkillRegistry({ rootDir, requireLicenseIntegrity });
  const missingReproducibleAssets = [];

  const mandatory = collectMandatoryExportFiles(rootDir);
  const fileReports = [];

  for (const item of mandatory) {
    const abs = path.join(rootDir, item.path);
    const exists = fs.existsSync(abs) && fs.statSync(abs).isFile();
    const isReproducible = item.category === 'reproducible-reviewed-asset';
    const gitignoreExcluded = isIgnoredByGitignore(item.path, rules, false);
    const gitIgnored = hasGit ? gitCheckIgnored(rootDir, item.path) : null;
    const gitTracked = hasGit ? gitIsTracked(rootDir, item.path) : null;
    const exportEligible = exists && !(hasGit ? Boolean(gitIgnored) : gitignoreExcluded);

    if (!exists) {
      if (isReproducible && allowMissingReproducibleAssets) {
        missingReproducibleAssets.push(item.path);
      } else {
        errors.push(`Missing mandatory file (${item.category}): ${item.path}`);
      }
    }
    // Generated downloads must exist after bootstrap, but never belong in the export.
    if (isReproducible) {
      if (!gitignoreExcluded || gitTracked === true) {
        errors.push(`Reproducible skill cache must be ignored and untracked: ${item.path}`);
      }
    } else if (gitignoreExcluded) {
      errors.push(`Mandatory file excluded by .gitignore (${item.category}): ${item.path}`);
    } else if (hasGit && gitIgnored === true && !gitTracked) {
      errors.push(`Mandatory file ignored by Git and untracked (${item.category}): ${item.path}`);
    }
    if (hasGit && exists && !gitTracked && !isReproducible) {
      if (item.path.startsWith('docs/engineering/skills/')) {
        errors.push(`Engineering source missing from Git index: ${item.path}`);
      } else {
        warnings.push(`Required tracked source file exists locally but is not yet tracked by Git: ${item.path}`);
      }
    }

    fileReports.push({
      path: item.path,
      category: item.category,
      sources: item.sources,
      exists,
      gitignoreExcluded,
      exportEligible,
      gitTracked: hasGit ? gitTracked : 'unverified-no-git-metadata',
    });
  }

  if (!skillResult.ok) {
    if (allowMissingReproducibleAssets) {
      const nonMissingErrors = skillResult.errors.filter(
        (e) => !/localPath does not exist:|licensePath is missing or empty:/.test(e),
      );
      for (const err of nonMissingErrors) {
        errors.push(`Skill registry error: ${err}`);
      }
      if (missingReproducibleAssets.length > 0) {
        warnings.push(
          `Pre-bootstrap mode: ${missingReproducibleAssets.length} reproducible reviewed asset(s) absent locally and eligible for deterministic restoration via "npm run bootstrap:skills".`,
        );
      }
    } else {
      for (const err of skillResult.errors) {
        errors.push(`Skill registry error: ${err}`);
      }
    }
  }

  // Check CI workflow for mandatory unconditional bootstrap/verify/portability steps
  const ciAbs = path.join(rootDir, '.github/workflows/ci.yml');
  if (fs.existsSync(ciAbs)) {
    const ciText = fs.readFileSync(ciAbs, 'utf-8');
    if (!ciText.includes('npm run verify:skills')) {
      errors.push('.github/workflows/ci.yml is missing mandatory npm run verify:skills step.');
    }
    if (/if\s+\[\s+-f\s+(?:\.?agents|docs\/engineering\/skills)\/skill-registry\.json\s+\]/.test(ciText)) {
      errors.push('.github/workflows/ci.yml still conditionally skips verify:skills on missing docs/engineering/skills/skill-registry.json.');
    }
    const idxBootstrap = ciText.indexOf('npm run bootstrap:skills');
    const idxVerifySkills = ciText.indexOf('npm run verify:skills');
    const idxVerifyPortability = ciText.indexOf('npm run verify:portability');
    if (options.enforceCiBootstrapOrder && (idxBootstrap === -1 || idxVerifySkills === -1 || idxVerifyPortability === -1 || !(idxBootstrap < idxVerifySkills && idxVerifySkills < idxVerifyPortability))) {
      errors.push('.github/workflows/ci.yml must run npm run bootstrap:skills -> npm run verify:skills -> npm run verify:portability unconditionally in order.');
    }
  }

  // Ensure private/sensitive paths remain excluded
  const privateExclusions = [];
  for (const priv of PRIVATE_MUST_STAY_IGNORED) {
    const ignoredByRules = isIgnoredByGitignore(priv.path, rules, priv.isDir);
    const ignoredByGit = hasGit ? gitCheckIgnored(rootDir, priv.path) : null;
    const properlyIgnored = hasGit ? ignoredByGit === true : ignoredByRules;
    if (!properlyIgnored) {
      errors.push(`Private/sensitive path is NOT ignored by .gitignore: ${priv.path}`);
    }
    privateExclusions.push({
      path: priv.path,
      ignoredByRules,
      ignoredByGit: hasGit ? ignoredByGit : 'unverified-no-git-metadata',
      ok: properlyIgnored,
    });
  }

  // Run read-only pre-export artifact hygiene check (LFR-R1-02)
  const exportHygiene = scanExportHygiene({
    rootDir,
    rules,
    hasGit,
    strictPrivateEnv: Boolean(options.strictPrivateEnv),
  });
  for (const finding of exportHygiene.errors) {
    errors.push(
      `Export hygiene error [${finding.category}]: ${finding.path} — ${finding.reason} Remediation: ${finding.remediation}`,
    );
  }
  for (const warning of exportHygiene.warnings) {
    warnings.push(
      `Export hygiene warning [${warning.category}]: ${warning.path} — ${warning.reason} Remediation: ${warning.remediation}`,
    );
  }

  if (!hasGit) {
    warnings.push(
      'Snapshot mode active (no .git directory). Local existence and .gitignore export eligibility were verified, but actual Git index tracking cannot be confirmed without .git metadata.',
    );
  }

  const trackedSourceFiles = fileReports
    .filter((f) => f.category !== 'reproducible-reviewed-asset')
    .map((f) => f.path);
  const reproducibleAssets = fileReports
    .filter((f) => f.category === 'reproducible-reviewed-asset')
    .map((f) => f.path);

  return {
    ok: errors.length === 0,
    mode,
    preBootstrap: allowMissingReproducibleAssets,
    hasGit,
    gitTrackingVerified: hasGit,
    errors,
    warnings,
    skillRegistryOk: allowMissingReproducibleAssets
      ? errors.filter((e) => e.startsWith('Skill registry error:')).length === 0
      : skillResult.ok,
    skillCount: skillResult.skillCount,
    trackedSourceFiles,
    reproducibleAssets,
    missingReproducibleAssets,
    requiredExportFiles: fileReports
      .filter(
        (f) =>
          f.path.startsWith('docs/engineering/skills/') ||
          f.path === 'AGENTS.md' ||
          f.path === '.gitignore' ||
          f.path === '.github/workflows/ci.yml' ||
          f.path === 'scripts/bootstrap-skills.mjs' ||
          f.path === 'scripts/verify-skill-registry.mjs' ||
          f.path === 'scripts/verify-portability.mjs',
      )
      .map((f) => f.path),
    files: fileReports,
    privateExclusions,
    exportHygiene,
  };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const args = new Set(process.argv.slice(2));
  const asJson = args.has('--json');
  const preBootstrap = args.has('--pre-bootstrap');
  const strictPrivateEnv = args.has('--strict-env');
  const result = verifyPortability({
    allowMissingReproducibleAssets: preBootstrap,
    requireLicenseIntegrity: !preBootstrap,
    enforceCiBootstrapOrder: true,
    strictPrivateEnv,
  });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  }
  if (!result.ok) {
    console.error('PORTABILITY VERIFICATION FAILED:');
    console.error(`  Mode: ${result.mode} | Pre-bootstrap: ${result.preBootstrap} | Git tracking verified: ${result.gitTrackingVerified}`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log('PORTABILITY VERIFICATION PASSED:');
  console.log(`  - Mode: ${result.mode} | Pre-bootstrap: ${result.preBootstrap} | Git tracking verified: ${result.gitTrackingVerified}`);
  console.log(`  - Required tracked source files: ${result.trackedSourceFiles.length}`);
  console.log(`  - Reproducible reviewed assets (SKILL.md + LICENSE*): ${result.reproducibleAssets.length} (missing: ${result.missingReproducibleAssets.length})`);
  console.log(`  - Registered engineering skills verified: ${result.skillCount}`);
  console.log(`  - Private exclusion rules verified: ${result.privateExclusions.length}/${result.privateExclusions.length}`);
  console.log(`  - Export hygiene scan: ${result.exportHygiene.ok ? 'PASS' : 'FAIL'} (${result.exportHygiene.errors.length} error(s), ${result.exportHygiene.warnings.length} warning(s))`);
  console.log(`  - Engineering files required for Git sync (${result.requiredExportFiles.length}):`);
  for (const f of result.requiredExportFiles) {
    console.log(`      * ${f}`);
  }
  for (const w of result.warnings) {
    console.log(`  - Note: ${w}`);
  }
}
