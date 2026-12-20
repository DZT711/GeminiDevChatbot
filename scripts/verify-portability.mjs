import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifySkillRegistry } from './verify-skill-registry.mjs';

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
  { path: '.agents/unreviewed/evil.sh', isDir: false },
  { path: '.agents/skills/find-skills/unreviewed.py', isDir: false },
  { path: '.agents/skills/unknown-skill/SKILL.md', isDir: false },
];

const REPO_REF_PATTERNS = [
  /\bscripts\/[A-Za-z0-9._/-]+\.(?:mjs|js|cjs|ts)\b/g,
  /\bsrc\/server\/tests\/[A-Za-z0-9._/-]+\.(?:ts|js|mjs)\b/g,
  /\be2e\/[A-Za-z0-9._/-]+\.(?:spec|test)\.(?:ts|js)\b/g,
  /\.agents\/[A-Za-z0-9._/-]+\.(?:json|md|txt)\b/g,
  /\bAGENTS\.md\b/g,
];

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

  add('.agents/skill-registry.json', 'required-tracked-source', 'skill-registry');
  add('.agents/skill-routing.md', 'required-tracked-source', 'skill-registry');

  const regPath = path.join(rootDir, '.agents/skill-registry.json');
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
    if (gitignoreExcluded) {
      errors.push(`Mandatory file excluded by .gitignore (${item.category}): ${item.path}`);
    } else if (hasGit && gitIgnored === true && !gitTracked) {
      errors.push(`Mandatory file ignored by Git and untracked (${item.category}): ${item.path}`);
    }
    if (hasGit && exists && !gitTracked && !isReproducible) {
      warnings.push(`Required tracked source file exists locally but is not yet tracked by Git: ${item.path}`);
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
    if (/if\s+\[\s+-f\s+\.agents\/skill-registry\.json\s+\]/.test(ciText)) {
      errors.push('.github/workflows/ci.yml still conditionally skips verify:skills on missing .agents/skill-registry.json.');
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
          f.path.startsWith('.agents/') ||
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
  };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const args = new Set(process.argv.slice(2));
  const asJson = args.has('--json');
  const preBootstrap = args.has('--pre-bootstrap');
  const result = verifyPortability({
    allowMissingReproducibleAssets: preBootstrap,
    requireLicenseIntegrity: !preBootstrap,
    enforceCiBootstrapOrder: true,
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
  console.log(`  - Engineering files required for Git sync (${result.requiredExportFiles.length}):`);
  for (const f of result.requiredExportFiles) {
    console.log(`      * ${f}`);
  }
  for (const w of result.warnings) {
    console.log(`  - Note: ${w}`);
  }
}
