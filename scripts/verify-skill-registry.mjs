import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SAFE_SKILL_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const REQUIRED_SKILL_FIELDS = [
  'id',
  'name',
  'status',
  'sourceRepository',
  'sourcePath',
  'pinnedCommit',
  'license',
  'licensePath',
  'localPath',
  'sha256',
  'reviewedAt',
  'triggers',
  'safetyNotes',
];

const ALLOWED_STATUSES = new Set([
  'vendored-reviewed',
  'unavailable-project-checklist',
  'reference-only',
]);

function isSafeRelativePath(p) {
  if (typeof p !== 'string' || p.trim().length === 0) return false;
  if (p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p)) return false;
  if (p.includes('\0') || p.includes('\\')) return false;
  const normalized = path.posix.normalize(p);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return false;
  if (p.split('/').some((seg) => seg === '..' || seg === '')) return false;
  return true;
}

function resolveInsideRoot(rootDir, relPath) {
  const abs = path.resolve(rootDir, relPath);
  const rel = path.relative(rootDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return abs;
}

function sha256File(absPath) {
  const bytes = fs.readFileSync(absPath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function extractRoutingSkillIds(routingMarkdown, knownSkillIds) {
  const referenced = new Set();
  const backtickMatches = routingMarkdown.matchAll(/`([a-z0-9][a-z0-9-]{1,63})`/g);
  // Only check tokens appearing in the routing table rows (lines starting with | **<num>.)
  const tableLines = routingMarkdown
    .split(/\r?\n/)
    .filter((line) => /^\|\s*\*\*\d+\./.test(line));
  for (const line of tableLines) {
    const cols = line.split('|');
    const primaryCol = cols[2] || '';
    for (const m of primaryCol.matchAll(/`([^`]+)`/g)) {
      referenced.add(m[1].trim());
    }
  }
  // Suppress unused warning while keeping explicit extraction
  void backtickMatches;
  void knownSkillIds;
  return referenced;
}

export function verifySkillRegistry(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const registryRel = options.registryPath || 'docs/engineering/skills/skill-registry.json';
  const routingRel = options.routingPath || 'docs/engineering/skills/skill-routing.md';
  const requireLicenseIntegrity = Boolean(options.requireLicenseIntegrity);
  const errors = [];

  if (!isSafeRelativePath(registryRel)) {
    return { ok: false, errors: [`Unsafe registryPath: ${registryRel}`], skillCount: 0 };
  }
  if (!isSafeRelativePath(routingRel)) {
    return { ok: false, errors: [`Unsafe routingPath: ${routingRel}`], skillCount: 0 };
  }

  const registryAbs = resolveInsideRoot(rootDir, registryRel);
  if (!registryAbs || !fs.existsSync(registryAbs) || !fs.statSync(registryAbs).isFile()) {
    return { ok: false, errors: [`Missing skill registry file: ${registryRel}`], skillCount: 0 };
  }

  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(registryAbs, 'utf-8'));
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON in ${registryRel}: ${err instanceof Error ? err.message : String(err)}`],
      skillCount: 0,
    };
  }

  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
    return { ok: false, errors: ['Registry root must be a JSON object.'], skillCount: 0 };
  }
  if (typeof registry.schemaVersion !== 'string' || registry.schemaVersion.trim().length === 0) {
    errors.push('Missing or invalid schemaVersion.');
  }
  if (typeof registry.project !== 'string' || registry.project.trim().length === 0) {
    errors.push('Missing or invalid project field.');
  }
  if (!Array.isArray(registry.skills) || registry.skills.length === 0) {
    errors.push('Registry skills must be a non-empty array.');
    return { ok: false, errors, skillCount: 0 };
  }

  const seenIds = new Set();
  for (let i = 0; i < registry.skills.length; i++) {
    const entry = registry.skills[i];
    const label = `skills[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${label} must be an object.`);
      continue;
    }

    for (const field of REQUIRED_SKILL_FIELDS) {
      if (!(field in entry) || entry[field] === undefined || entry[field] === null) {
        errors.push(`${label} missing required field "${field}".`);
      }
    }

    const id = entry.id;
    if (typeof id !== 'string' || !SAFE_SKILL_ID_RE.test(id)) {
      errors.push(`${label} has invalid skill id "${String(id)}".`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Duplicate skill id "${id}".`);
    }
    seenIds.add(id);

    if (!ALLOWED_STATUSES.has(entry.status)) {
      errors.push(`Skill "${id}" has invalid status "${String(entry.status)}".`);
    }

    if (typeof entry.sourceRepository !== 'string' || !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+$/.test(entry.sourceRepository)) {
      errors.push(`Skill "${id}" must have a valid https://github.com/<owner>/<repo> sourceRepository.`);
    }

    if (typeof entry.sourcePath !== 'string' || !isSafeRelativePath(entry.sourcePath)) {
      errors.push(`Skill "${id}" has unsafe or invalid sourcePath "${String(entry.sourcePath)}".`);
    }

    if (typeof entry.pinnedCommit !== 'string' || !COMMIT_SHA_RE.test(entry.pinnedCommit)) {
      errors.push(`Skill "${id}" must specify a full 40-char lowercase pinnedCommit SHA.`);
    }

    if (!Array.isArray(entry.triggers) || entry.triggers.length === 0 || entry.triggers.some((t) => typeof t !== 'string' || t.trim().length === 0)) {
      errors.push(`Skill "${id}" triggers must be a non-empty array of strings.`);
    }

    if (typeof entry.sha256 !== 'string' || !SHA256_HEX_RE.test(entry.sha256)) {
      errors.push(`Skill "${id}" must specify a valid 64-char lowercase sha256 checksum.`);
    }

    if (typeof entry.localPath !== 'string' || !isSafeRelativePath(entry.localPath)) {
      errors.push(`Skill "${id}" has unsafe or invalid localPath "${String(entry.localPath)}".`);
    } else if (!entry.localPath.startsWith('agents/skills/')) {
      errors.push(`Skill "${id}" localPath must live under "agents/skills/".`);
    } else {
      const absLocal = resolveInsideRoot(rootDir, entry.localPath);
      if (!absLocal || !fs.existsSync(absLocal) || !fs.statSync(absLocal).isFile()) {
        errors.push(`Skill "${id}" localPath does not exist: ${entry.localPath}`);
      } else {
        const content = fs.readFileSync(absLocal, 'utf-8');
        if (!/^---\r?\n[\s\S]*?\bname:\s*\S+/m.test(content)) {
          errors.push(`Skill "${id}" SKILL.md is missing valid YAML frontmatter with "name:".`);
        }
        const actualHash = sha256File(absLocal);
        if (typeof entry.sha256 === 'string' && SHA256_HEX_RE.test(entry.sha256) && actualHash !== entry.sha256) {
          errors.push(`Skill "${id}" sha256 mismatch (expected ${entry.sha256}, actual ${actualHash}).`);
        }
      }
    }

    if (requireLicenseIntegrity && entry.licenseSourcePath === undefined) {
      errors.push(`Skill "${id}" missing required field "licenseSourcePath".`);
    } else if (entry.licenseSourcePath !== undefined && (typeof entry.licenseSourcePath !== 'string' || !isSafeRelativePath(entry.licenseSourcePath))) {
      errors.push(`Skill "${id}" has unsafe or invalid licenseSourcePath "${String(entry.licenseSourcePath)}".`);
    }

    if (requireLicenseIntegrity && entry.licenseSha256 === undefined) {
      errors.push(`Skill "${id}" missing required field "licenseSha256".`);
    } else if (entry.licenseSha256 !== undefined && (typeof entry.licenseSha256 !== 'string' || !SHA256_HEX_RE.test(entry.licenseSha256))) {
      errors.push(`Skill "${id}" must specify a valid 64-char lowercase licenseSha256 checksum.`);
    }

    if (typeof entry.licensePath !== 'string' || !isSafeRelativePath(entry.licensePath)) {
      errors.push(`Skill "${id}" has unsafe or invalid licensePath "${String(entry.licensePath)}".`);
    } else {
      const absLic = resolveInsideRoot(rootDir, entry.licensePath);
      if (!absLic || !fs.existsSync(absLic) || !fs.statSync(absLic).isFile() || fs.statSync(absLic).size === 0) {
        errors.push(`Skill "${id}" licensePath is missing or empty: ${entry.licensePath}`);
      } else if (typeof entry.licenseSha256 === 'string' && SHA256_HEX_RE.test(entry.licenseSha256)) {
        const actualLicHash = sha256File(absLic);
        if (actualLicHash !== entry.licenseSha256) {
          errors.push(`Skill "${id}" licenseSha256 mismatch (expected ${entry.licenseSha256}, actual ${actualLicHash}).`);
        }
      }
    }

    if (entry.notesPath !== undefined) {
      if (typeof entry.notesPath !== 'string' || !isSafeRelativePath(entry.notesPath) ||
          entry.notesPath !== `docs/engineering/skills/notes/${id}/PROJECT_NOTES.md`) {
        errors.push(`Skill "${id}" has unsafe or invalid notesPath "${String(entry.notesPath)}".`);
      } else {
        const absNotes = resolveInsideRoot(rootDir, entry.notesPath);
        if (!absNotes || !fs.existsSync(absNotes) || !fs.statSync(absNotes).isFile()) {
          errors.push(`Skill "${id}" notesPath does not exist: ${entry.notesPath}`);
        }
      }
    }
  }

  // Validate coverageAssessment references if present
  if (registry.coverageAssessment !== undefined) {
    if (!Array.isArray(registry.coverageAssessment)) {
      errors.push('coverageAssessment must be an array when provided.');
    } else {
      for (const item of registry.coverageAssessment) {
        if (!item || typeof item !== 'object' || typeof item.category !== 'string' || typeof item.status !== 'string') {
          errors.push('Each coverageAssessment entry must have string category and status.');
          continue;
        }
        if (Array.isArray(item.skillIds)) {
          for (const sid of item.skillIds) {
            if (!seenIds.has(sid)) {
              errors.push(`coverageAssessment category "${item.category}" references unknown skill id "${sid}".`);
            }
          }
        }
      }
    }
  }

  // Validate skill-routing.md exists and references only registered skill IDs
  const routingAbs = resolveInsideRoot(rootDir, routingRel);
  if (!routingAbs || !fs.existsSync(routingAbs) || !fs.statSync(routingAbs).isFile()) {
    errors.push(`Missing skill routing file: ${routingRel}`);
  } else {
    const routingMd = fs.readFileSync(routingAbs, 'utf-8');
    const routedIds = extractRoutingSkillIds(routingMd, seenIds);
    if (routedIds.size === 0) {
      errors.push(`${routingRel} must declare at least one routed skill ID in the routing table.`);
    }
    for (const rid of routedIds) {
      if (!seenIds.has(rid)) {
        errors.push(`${routingRel} references unknown skill id "${rid}".`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    skillCount: seenIds.size,
  };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const result = verifySkillRegistry({ requireLicenseIntegrity: true });
  if (!result.ok) {
    console.error('SKILL REGISTRY VERIFICATION FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`SKILL REGISTRY VERIFICATION PASSED: ${result.skillCount} registered skills validated (schema, provenance, licenses, license SHA-256, frontmatter, SHA-256, routing).`);
}
