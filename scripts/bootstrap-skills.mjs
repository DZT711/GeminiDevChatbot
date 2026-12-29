import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const APPROVED_SOURCE_REPOSITORIES = Object.freeze([
  'https://github.com/vercel-labs/skills',
  'https://github.com/obra/superpowers',
  'https://github.com/anthropics/skills',
  'https://github.com/github/awesome-copilot',
]);

const APPROVED_RAW_HOST = 'raw.githubusercontent.com';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SAFE_SKILL_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const REPO_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const ALLOWED_STATUSES = new Set([
  'vendored-reviewed',
  'unavailable-project-checklist',
  'reference-only',
]);
const REQUIRED_FIELDS = [
  'id',
  'name',
  'status',
  'sourceRepository',
  'sourcePath',
  'pinnedCommit',
  'license',
  'licenseSourcePath',
  'licensePath',
  'licenseSha256',
  'localPath',
  'sha256',
  'reviewedAt',
  'triggers',
  'safetyNotes',
];

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB hard ceiling per asset
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 250;

function isSafeRelativePath(p) {
  if (typeof p !== 'string' || p.trim().length === 0) return false;
  if (p !== p.trim()) return false;
  if (p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p)) return false;
  if (p.includes('\0') || p.includes('\\') || p.includes('?') || p.includes('#')) return false;
  const normalized = path.posix.normalize(p);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return false;
  if (p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) return false;
  return true;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hasSafePathChainNoSymlinks(rootDir, absTarget) {
  const rel = path.relative(rootDir, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, reason: 'Path escapes workspace root.' };
  }
  const parts = rel.split(path.sep);
  let cursor = rootDir;
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]);
    let stat;
    try {
      stat = fs.lstatSync(cursor);
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'ENOENT') {
        return { ok: true, exists: false };
      }
      return { ok: false, reason: `Unable to stat path "${rel}": ${err instanceof Error ? err.message : String(err)}` };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: `Refusing symlink path component: ${path.relative(rootDir, cursor)}` };
    }
    if (i < parts.length - 1 && !stat.isDirectory()) {
      return { ok: false, reason: `Parent path is not a directory: ${path.relative(rootDir, cursor)}` };
    }
  }
  const finalStat = fs.lstatSync(absTarget);
  if (!finalStat.isFile()) {
    return { ok: false, reason: `Destination path is not a regular file: ${rel}` };
  }
  return { ok: true, exists: true };
}

function resolveSafeDestination(rootDir, skillId, relPath) {
  if (!isSafeRelativePath(relPath)) {
    return { ok: false, reason: `Unsafe relative path "${String(relPath)}".` };
  }
  const expectedPrefix = `agents/skills/${skillId}/`;
  if (!relPath.startsWith(expectedPrefix)) {
    return {
      ok: false,
      reason: `Destination "${relPath}" must reside inside "${expectedPrefix}".`,
    };
  }
  const abs = path.resolve(rootDir, relPath);
  const rel = path.relative(rootDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, reason: `Destination escapes root directory: ${relPath}` };
  }
  return { ok: true, abs };
}

function buildPinnedRawUrl(repoUrl, commitSha, sourcePath, approvedSet) {
  if (typeof repoUrl !== 'string' || !REPO_URL_RE.test(repoUrl)) {
    return { ok: false, reason: `Invalid sourceRepository "${String(repoUrl)}".` };
  }
  if (!approvedSet.has(repoUrl)) {
    return { ok: false, reason: `Unapproved sourceRepository "${repoUrl}".` };
  }
  if (typeof commitSha !== 'string' || !COMMIT_SHA_RE.test(commitSha)) {
    return { ok: false, reason: `Invalid pinnedCommit "${String(commitSha)}" (full 40-char lowercase hex SHA required).` };
  }
  if (!isSafeRelativePath(sourcePath)) {
    return { ok: false, reason: `Unsafe sourcePath "${String(sourcePath)}".` };
  }
  const match = REPO_URL_RE.exec(repoUrl);
  const encodedPath = sourcePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const urlString = `https://${APPROVED_RAW_HOST}/${match[1]}/${match[2]}/${commitSha}/${encodedPath}`;
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return { ok: false, reason: `Malformed download URL generated for "${sourcePath}".` };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== APPROVED_RAW_HOST || parsed.port !== '' || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, reason: `Generated URL failed host/protocol policy: ${urlString}` };
  }
  return { ok: true, url: parsed.toString() };
}

function validateRegistryForBootstrap(rootDir, registryRel, routingRel, approvedSet) {
  const errors = [];
  if (!isSafeRelativePath(registryRel)) {
    return { ok: false, errors: [`Unsafe registryPath: ${registryRel}`], assets: [], skillCount: 0 };
  }
  if (!isSafeRelativePath(routingRel)) {
    return { ok: false, errors: [`Unsafe routingPath: ${routingRel}`], assets: [], skillCount: 0 };
  }
  const registryAbs = path.resolve(rootDir, registryRel);
  const regCheck = hasSafePathChainNoSymlinks(rootDir, registryAbs);
  if (!regCheck.ok || !regCheck.exists) {
    return {
      ok: false,
      errors: [regCheck.ok ? `Missing skill registry file: ${registryRel}` : regCheck.reason],
      assets: [],
      skillCount: 0,
    };
  }

  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(registryAbs, 'utf-8'));
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON in ${registryRel}: ${err instanceof Error ? err.message : String(err)}`],
      assets: [],
      skillCount: 0,
    };
  }

  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
    return { ok: false, errors: ['Registry root must be a JSON object.'], assets: [], skillCount: 0 };
  }
  if (typeof registry.schemaVersion !== 'string' || registry.schemaVersion.trim().length === 0) {
    errors.push('Missing or invalid schemaVersion.');
  }
  if (typeof registry.project !== 'string' || registry.project.trim().length === 0) {
    errors.push('Missing or invalid project field.');
  }

  // If the registry declares approvedSourceRepositories, every entry must also be in the hardcoded reviewed allowlist.
  if (registry.approvedSourceRepositories !== undefined) {
    if (!Array.isArray(registry.approvedSourceRepositories) || registry.approvedSourceRepositories.length === 0) {
      errors.push('approvedSourceRepositories must be a non-empty array when declared.');
    } else {
      for (const repo of registry.approvedSourceRepositories) {
        if (typeof repo !== 'string' || !approvedSet.has(repo)) {
          errors.push(`Registry declares unapproved repository in approvedSourceRepositories: ${String(repo)}`);
        }
      }
    }
  }

  if (!Array.isArray(registry.skills) || registry.skills.length === 0) {
    errors.push('Registry skills must be a non-empty array.');
    return { ok: false, errors, assets: [], skillCount: 0 };
  }

  const seenIds = new Set();
  const seenDestinations = new Set();
  const assets = [];

  for (let i = 0; i < registry.skills.length; i++) {
    const entry = registry.skills[i];
    const label = `skills[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${label} must be an object.`);
      continue;
    }
    for (const field of REQUIRED_FIELDS) {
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
    if (!Array.isArray(entry.triggers) || entry.triggers.length === 0 || entry.triggers.some((t) => typeof t !== 'string' || t.trim().length === 0)) {
      errors.push(`Skill "${id}" triggers must be a non-empty array of strings.`);
    }
    if (typeof entry.sha256 !== 'string' || !SHA256_HEX_RE.test(entry.sha256)) {
      errors.push(`Skill "${id}" must specify a valid 64-char lowercase sha256 checksum.`);
    }
    if (typeof entry.licenseSha256 !== 'string' || !SHA256_HEX_RE.test(entry.licenseSha256)) {
      errors.push(`Skill "${id}" must specify a valid 64-char lowercase licenseSha256 checksum.`);
    }

    const skillUrlRes = buildPinnedRawUrl(entry.sourceRepository, entry.pinnedCommit, entry.sourcePath, approvedSet);
    if (!skillUrlRes.ok) {
      errors.push(`Skill "${id}" SKILL.md source rejected: ${skillUrlRes.reason}`);
    }
    const licUrlRes = buildPinnedRawUrl(entry.sourceRepository, entry.pinnedCommit, entry.licenseSourcePath, approvedSet);
    if (!licUrlRes.ok) {
      errors.push(`Skill "${id}" license source rejected: ${licUrlRes.reason}`);
    }

    const skillDestRes = resolveSafeDestination(rootDir, id, entry.localPath);
    if (!skillDestRes.ok) {
      errors.push(`Skill "${id}" localPath rejected: ${skillDestRes.reason}`);
    } else if (seenDestinations.has(entry.localPath)) {
      errors.push(`Duplicate destination path "${entry.localPath}".`);
    } else {
      seenDestinations.add(entry.localPath);
    }

    const licDestRes = resolveSafeDestination(rootDir, id, entry.licensePath);
    if (!licDestRes.ok) {
      errors.push(`Skill "${id}" licensePath rejected: ${licDestRes.reason}`);
    } else if (seenDestinations.has(entry.licensePath)) {
      errors.push(`Duplicate destination path "${entry.licensePath}".`);
    } else {
      seenDestinations.add(entry.licensePath);
    }

    if (entry.notesPath !== undefined) {
      const expected = `docs/engineering/skills/notes/${id}/PROJECT_NOTES.md`;
      if (entry.notesPath !== expected || !isSafeRelativePath(entry.notesPath)) {
        errors.push(`Skill "${id}" notesPath rejected: expected ${expected}`);
        continue;
      }
      const notesRes = hasSafePathChainNoSymlinks(rootDir, path.resolve(rootDir, expected));
      if (!notesRes.ok || !notesRes.exists) {
        errors.push(`Skill "${id}" notesPath rejected: ${notesRes.reason || 'missing tracked project notes'}`);
      }
    }

    if (skillUrlRes.ok && skillDestRes.ok && typeof entry.sha256 === 'string' && SHA256_HEX_RE.test(entry.sha256)) {
      assets.push({
        skillId: id,
        kind: 'skill',
        url: skillUrlRes.url,
        destRel: entry.localPath,
        destAbs: skillDestRes.abs,
        expectedSha256: entry.sha256,
      });
    }
    if (licUrlRes.ok && licDestRes.ok && typeof entry.licenseSha256 === 'string' && SHA256_HEX_RE.test(entry.licenseSha256)) {
      assets.push({
        skillId: id,
        kind: 'license',
        url: licUrlRes.url,
        destRel: entry.licensePath,
        destAbs: licDestRes.abs,
        expectedSha256: entry.licenseSha256,
      });
    }
  }

  // Validate skill-routing.md if present so unknown references fail before any download
  const routingAbs = path.resolve(rootDir, routingRel);
  const routingCheck = hasSafePathChainNoSymlinks(rootDir, routingAbs);
  if (!routingCheck.ok) {
    errors.push(routingCheck.reason);
  } else if (routingCheck.exists) {
    const routingMd = fs.readFileSync(routingAbs, 'utf-8');
    const tableLines = routingMd.split(/\r?\n/).filter((line) => /^\|\s*\*\*\d+\./.test(line));
    for (const line of tableLines) {
      const cols = line.split('|');
      const primaryCol = cols[2] || '';
      for (const m of primaryCol.matchAll(/`([^`]+)`/g)) {
        const rid = m[1].trim();
        if (!seenIds.has(rid)) {
          errors.push(`${routingRel} references unknown skill id "${rid}".`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    assets,
    skillCount: seenIds.size,
  };
}

function validateAssetContent(asset, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, reason: `Empty content received for ${asset.destRel}.` };
  }
  if (buf.includes(0)) {
    return { ok: false, reason: `Unexpected binary NUL byte detected in ${asset.destRel}.` };
  }
  const actualHash = sha256Buffer(buf);
  if (actualHash !== asset.expectedSha256) {
    return {
      ok: false,
      reason: `SHA-256 mismatch for ${asset.destRel} (expected ${asset.expectedSha256}, actual ${actualHash}).`,
    };
  }
  const text = buf.toString('utf-8');
  if (asset.kind === 'skill') {
    if (!/^---\r?\n[\s\S]*?\bname:\s*\S+/m.test(text)) {
      return { ok: false, reason: `SKILL.md missing valid YAML frontmatter with "name:": ${asset.destRel}` };
    }
  } else if (asset.kind === 'license') {
    if (text.trim().length < 20) {
      return { ok: false, reason: `License file content unexpectedly short: ${asset.destRel}` };
    }
  }
  return { ok: true };
}

class NonRetryableDownloadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NonRetryableDownloadError';
  }
}

function defaultHttpsGetBuffer(urlString, { timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      reject(new NonRetryableDownloadError(`Invalid URL: ${urlString}`));
      return;
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== APPROVED_RAW_HOST) {
      reject(new NonRetryableDownloadError(`Unapproved download host/protocol: ${urlString}`));
      return;
    }

    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = https.get(
      parsed,
      {
        headers: {
          'User-Agent': 'DevGenie-Skill-Bootstrap/1.0',
          Accept: 'text/plain',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          finishErr(new NonRetryableDownloadError(`Rejected unexpected HTTP redirect (${status}) for ${urlString}.`));
          return;
        }
        if (status === 429 || status >= 500) {
          res.resume();
          finishErr(new Error(`Transient HTTP ${status} for ${urlString}.`));
          return;
        }
        if (status !== 200) {
          res.resume();
          finishErr(new NonRetryableDownloadError(`HTTP ${status} for ${urlString}.`));
          return;
        }
        const declaredLen = res.headers['content-length'];
        if (declaredLen !== undefined) {
          const parsedLen = Number(declaredLen);
          if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
            res.resume();
            finishErr(new NonRetryableDownloadError(`Response exceeds max size (${parsedLen} > ${maxBytes} bytes) for ${urlString}.`));
            return;
          }
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            finishErr(new NonRetryableDownloadError(`Downloaded stream exceeded max size (${maxBytes} bytes) for ${urlString}.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve(Buffer.concat(chunks));
        });
        res.on('error', (err) => finishErr(err));
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms for ${urlString}.`));
    });
    req.on('error', (err) => finishErr(err));
  });
}

async function fetchWithCustomImpl(fetchImpl, urlString, { timeoutMs, maxBytes }) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new NonRetryableDownloadError(`Invalid URL: ${urlString}`);
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== APPROVED_RAW_HOST) {
    throw new NonRetryableDownloadError(`Unapproved download host/protocol: ${urlString}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetchImpl(urlString, {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'DevGenie-Skill-Bootstrap/1.0',
        Accept: 'text/plain',
      },
    });
    if (!res || typeof res.status !== 'number') {
      throw new Error(`Invalid response object for ${urlString}.`);
    }
    if (res.redirected) {
      throw new NonRetryableDownloadError(`Rejected redirected response for ${urlString}.`);
    }
    const status = res.status;
    if (status >= 300 && status < 400) {
      throw new NonRetryableDownloadError(`Rejected unexpected HTTP redirect (${status}) for ${urlString}.`);
    }
    if (status === 429 || status >= 500) {
      throw new Error(`Transient HTTP ${status} for ${urlString}.`);
    }
    if (status !== 200) {
      throw new NonRetryableDownloadError(`HTTP ${status} for ${urlString}.`);
    }
    const lenHeader = res.headers?.get?.('content-length');
    if (lenHeader !== null && lenHeader !== undefined) {
      const parsedLen = Number(lenHeader);
      if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
        throw new NonRetryableDownloadError(`Response exceeds max size (${parsedLen} > ${maxBytes} bytes) for ${urlString}.`);
      }
    }
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new NonRetryableDownloadError(`Downloaded payload exceeded max size (${maxBytes} bytes) for ${urlString}.`);
    }
    return Buffer.from(ab);
  } finally {
    clearTimeout(timer);
  }
}

async function sleep(ms) {
  if (ms <= 0) return;
  await new Promise((r) => setTimeout(r, ms));
}

async function downloadAssetWithRetries(urlString, opts) {
  const { timeoutMs, maxBytes, maxRetries, retryDelayMs, fetchImpl } = opts;
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return fetchImpl
        ? await fetchWithCustomImpl(fetchImpl, urlString, { timeoutMs, maxBytes })
        : await defaultHttpsGetBuffer(urlString, { timeoutMs, maxBytes });
    } catch (err) {
      if (err instanceof NonRetryableDownloadError) {
        throw err;
      }
      lastErr = err;
      if (attempt < maxRetries) {
        await sleep(retryDelayMs * (attempt + 1));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function writeFileAtomically(destAbs, buf) {
  const dir = path.dirname(destAbs);
  fs.mkdirSync(dir, { recursive: true });
  const tempName = `.${path.basename(destAbs)}.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  const tempAbs = path.join(dir, tempName);
  let created = false;
  try {
    const fd = fs.openSync(tempAbs, 'wx', 0o644);
    created = true;
    try {
      fs.writeFileSync(fd, buf);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempAbs, destAbs);
  } catch (err) {
    if (created) {
      try {
        fs.unlinkSync(tempAbs);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}

export async function bootstrapSkills(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const registryRel = options.registryPath || 'docs/engineering/skills/skill-registry.json';
  const routingRel = options.routingPath || 'docs/engineering/skills/skill-routing.md';
  const offline = Boolean(options.offline);
  const repair = Boolean(options.repair);
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBytes = typeof options.maxBytes === 'number' && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES;
  const maxRetries = typeof options.maxRetries === 'number' && options.maxRetries >= 0 ? options.maxRetries : DEFAULT_MAX_RETRIES;
  const retryDelayMs = typeof options.retryDelayMs === 'number' && options.retryDelayMs >= 0 ? options.retryDelayMs : DEFAULT_RETRY_DELAY_MS;
  const fetchImpl = options.fetchImpl || null;

  // CLI always enforces the hardcoded reviewed allowlist. Tests may inject an isolated allowlist explicitly.
  const approvedSet = new Set(options.approvedRepositories || APPROVED_SOURCE_REPOSITORIES);

  const errors = [];
  const validation = validateRegistryForBootstrap(rootDir, registryRel, routingRel, approvedSet);
  if (!validation.ok) {
    return {
      ok: false,
      offline,
      repair,
      skillCount: validation.skillCount,
      totalAssets: validation.assets.length,
      downloadedCount: 0,
      repairedCount: 0,
      preservedCount: 0,
      missingOffline: [],
      errors: validation.errors,
    };
  }

  let downloadedCount = 0;
  let repairedCount = 0;
  let preservedCount = 0;
  const missingOffline = [];

  for (const asset of validation.assets) {
    const chainCheck = hasSafePathChainNoSymlinks(rootDir, asset.destAbs);
    if (!chainCheck.ok) {
      errors.push(chainCheck.reason);
      continue;
    }

    let needsDownload = false;
    let isRepair = false;

    if (chainCheck.exists) {
      const existingBytes = fs.readFileSync(asset.destAbs);
      const check = validateAssetContent(asset, existingBytes);
      if (check.ok) {
        preservedCount++;
        continue;
      }
      if (!repair) {
        errors.push(`Existing file failed integrity verification (pass --repair to overwrite after pinned download): ${check.reason}`);
        continue;
      }
      if (offline) {
        errors.push(`Offline repair impossible for corrupted file ${asset.destRel}: ${check.reason}`);
        continue;
      }
      needsDownload = true;
      isRepair = true;
    } else {
      if (offline) {
        missingOffline.push(asset.destRel);
        continue;
      }
      needsDownload = true;
    }

    if (!needsDownload) continue;

    let buf;
    try {
      buf = await downloadAssetWithRetries(asset.url, {
        timeoutMs,
        maxBytes,
        maxRetries,
        retryDelayMs,
        fetchImpl,
      });
    } catch (err) {
      errors.push(`Failed to download ${asset.destRel} from ${asset.url}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const contentCheck = validateAssetContent(asset, buf);
    if (!contentCheck.ok) {
      errors.push(`Downloaded asset rejected (file NOT written): ${contentCheck.reason}`);
      continue;
    }

    try {
      writeFileAtomically(asset.destAbs, buf);
      if (isRepair) {
        repairedCount++;
      } else {
        downloadedCount++;
      }
    } catch (err) {
      errors.push(`Failed to atomically write ${asset.destRel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (missingOffline.length > 0) {
    errors.push(
      `Offline mode: ${missingOffline.length} approved skill asset(s) are missing (${missingOffline.join(', ')}). Run "npm run bootstrap:skills" with network access to restore pinned hash-verified assets.`,
    );
  }

  return {
    ok: errors.length === 0,
    offline,
    repair,
    skillCount: validation.skillCount,
    totalAssets: validation.assets.length,
    downloadedCount,
    repairedCount,
    preservedCount,
    missingOffline,
    errors,
  };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const args = new Set(process.argv.slice(2));
  const offline = args.has('--offline');
  const repair = args.has('--repair');
  const asJson = args.has('--json');

  bootstrapSkills({ offline, repair })
    .then((result) => {
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
      }
      if (!result.ok) {
        console.error('SKILL BOOTSTRAP FAILED:');
        for (const err of result.errors) {
          console.error(`  - ${err}`);
        }
        process.exit(1);
      }
      console.log(
        `SKILL BOOTSTRAP PASSED: ${result.skillCount} skills (${result.totalAssets} assets) — downloaded=${result.downloadedCount}, repaired=${result.repairedCount}, preserved=${result.preservedCount}, mode=${result.offline ? 'offline' : result.repair ? 'online-repair' : 'online'}.`,
      );
    })
    .catch((err) => {
      console.error(`SKILL BOOTSTRAP FATAL: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
