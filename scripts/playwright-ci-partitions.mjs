import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const PARTITION_SCHEMA_VERSION = 1;
export const PARTITION_GROUP_IDS = Object.freeze(['group-a', 'group-b', 'group-c']);
export const DEFAULT_CONFIG_PATH = 'playwright.config.ts';
export const DEFAULT_DB_CONFIG_PATH = 'playwright.db.config.ts';
export const DEFAULT_PARTITIONS_DIR = 'test-results/ci-partitions';
export const DEFAULT_HTML_REPORT_ROOT = 'playwright-report';
export const DEFAULT_OUTPUT_ROOT = 'test-results';
export const TEST_LIST_DELIMITER = ' \u203A ';
export const DB_EXCLUDED_FILE_PATTERNS = Object.freeze([/(^|\/)liveDb[^/]*\.spec\.[jt]s$/i]);

const PLAYWRIGHT_CLI_REL = path.join('node_modules', '@playwright', 'test', 'cli.js');
const GROUP_ID_SET = new Set(PARTITION_GROUP_IDS);

export function sha256Hex(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function isValidGroupId(groupId) {
  return typeof groupId === 'string' && GROUP_ID_SET.has(groupId);
}

export function isDbExcludedFile(relativeFile, extraExcludedFiles = []) {
  const normalized = String(relativeFile || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (DB_EXCLUDED_FILE_PATTERNS.some((re) => re.test(normalized))) {
    return true;
  }
  const extraSet = new Set(
    (extraExcludedFiles || []).map((f) => String(f || '').replace(/\\/g, '/').replace(/^\.\//, '')),
  );
  return extraSet.has(normalized);
}

export function assertSafeRelativePath(relPath, label = 'path') {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    throw new Error(`Invalid empty ${label}`);
  }
  if (relPath.includes('\0') || relPath.includes('\r') || relPath.includes('\n')) {
    throw new Error(`Invalid control characters in ${label}`);
  }
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (path.isAbsolute(relPath) || normalized.startsWith('/')) {
    throw new Error(`Absolute ${label} is not allowed: "${normalized}"`);
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`Traversal or empty segment in ${label}: "${normalized}"`);
  }
  return normalized;
}

export function normalizeRelativeSpecPath(filePath, testDir) {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new Error('Discovered test is missing file path');
  }
  let candidate = filePath.replace(/\\/g, '/');
  if (testDir && path.isAbsolute(filePath)) {
    candidate = path.relative(testDir, filePath).replace(/\\/g, '/');
  }
  const normalized = assertSafeRelativePath(candidate, 'spec file path');
  if (normalized.startsWith('[')) {
    throw new Error(`Spec file path must not start with "[": "${normalized}"`);
  }
  if (normalized.includes('\u203A')) {
    throw new Error(`Spec file path contains unsupported delimiter "›": "${normalized}"`);
  }
  return normalized;
}

export function assertSafeTitleSegment(segment, label = 'title segment') {
  if (typeof segment !== 'string' || segment.trim().length === 0) {
    throw new Error(`Empty ${label} is not allowed`);
  }
  if (segment.includes('\0') || segment.includes('\r') || segment.includes('\n')) {
    throw new Error(`Control characters in ${label} are not allowed`);
  }
  if (segment.includes('\u203A')) {
    throw new Error(`Title segment contains unsupported test-list delimiter "›": "${segment}"`);
  }
  return segment.trim();
}

export function computeCanonicalTestId({ project = '', file, titlePath }) {
  if (!Array.isArray(titlePath) || titlePath.length === 0) {
    throw new Error(`Test in "${file}" has empty titlePath`);
  }
  const normalizedProject = String(project || '');
  const normalizedFile = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return `${normalizedProject}\0${normalizedFile}\0${titlePath.join('\0')}`;
}

export function formatDisplayKey({ project = '', file, titlePath }) {
  const parts = [];
  if (project) parts.push(`[${project}]`);
  parts.push(file, ...titlePath);
  return parts.join(TEST_LIST_DELIMITER);
}

/**
 * Formats an unambiguous Playwright 1.66+ `--test-list` line using U+203A (`›`)
 * so titles containing ASCII `->` or `>` are never split incorrectly.
 */
export function formatTestListLine(testEntry) {
  const file = assertSafeRelativePath(testEntry.file, 'test-list file');
  if (file.startsWith('[') || file.includes('\u203A')) {
    throw new Error(`Unsafe file name for --test-list: "${file}"`);
  }
  const project = String(testEntry.project || '');
  if (project.includes('\u203A') || project.includes(']') || project.includes('\r') || project.includes('\n')) {
    throw new Error(`Unsafe project name for --test-list: "${project}"`);
  }
  if (!Array.isArray(testEntry.titlePath) || testEntry.titlePath.length === 0) {
    throw new Error(`Cannot format --test-list entry with empty titlePath in "${file}"`);
  }
  const safeTitles = testEntry.titlePath.map((t) => assertSafeTitleSegment(t, 'titlePath segment'));
  const parts = [];
  if (project) parts.push(`[${project}]`);
  parts.push(file, ...safeTitles);
  return parts.join(TEST_LIST_DELIMITER);
}

function getDisallowedAnnotations(annotations = []) {
  const bad = [];
  for (const ann of annotations || []) {
    const type = String(ann?.type || '').toLowerCase();
    if (type === 'skip' || type === 'fixme' || type === 'only') {
      bad.push(type);
    }
  }
  return bad;
}

/**
 * Extracts canonical discovered test identities from Playwright JSON reporter output.
 * Fails closed on load errors, duplicates, skipped/fixme/only tests, DB contamination,
 * retries > 0, or workers > 1.
 */
export function extractDiscoveredTestsFromJsonReport(report, options = {}) {
  const {
    excludedDbFiles = [],
    enforceConfigGuards = true,
    allowDbFiles = false,
  } = options;
  const errors = [];

  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return { ok: false, tests: [], errors: ['Playwright discovery JSON report is not an object'] };
  }
  if (!Array.isArray(report.suites)) {
    return { ok: false, tests: [], errors: ['Playwright discovery JSON report is missing suites[]'] };
  }
  if (Array.isArray(report.errors) && report.errors.length > 0) {
    errors.push(`Playwright discovery reported ${report.errors.length} error(s)`);
  }

  const config = report.config || {};
  const testDir = config.rootDir || '';
  if (enforceConfigGuards) {
    if (typeof config.workers === 'number' && config.workers > 1) {
      errors.push(`Mocked Playwright config workers=${config.workers} exceeds required workers=1`);
    }
    if (typeof config.retries === 'number' && config.retries > 0) {
      errors.push(`Mocked Playwright config retries=${config.retries} must be 0`);
    }
    for (const proj of config.projects || []) {
      if (typeof proj?.retries === 'number' && proj.retries > 0) {
        errors.push(`Project "${proj.name || 'default'}" retries=${proj.retries} must be 0`);
      }
    }
  }

  const tests = [];
  const seenIds = new Map();

  function walkSuite(suite, fileHint, parentTitles) {
    if (!suite || typeof suite !== 'object') {
      errors.push('Encountered malformed suite node in Playwright discovery report');
      return;
    }
    const currentFile = suite.file || fileHint || '';
    const isFileSuite = Boolean(suite.file && suite.title === suite.file);
    const nextTitles =
      !isFileSuite && typeof suite.title === 'string' && suite.title.length > 0
        ? [...parentTitles, suite.title]
        : parentTitles;

    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        if (!spec || typeof spec !== 'object') {
          errors.push('Encountered malformed spec node in Playwright discovery report');
          continue;
        }
        let file;
        try {
          file = normalizeRelativeSpecPath(spec.file || currentFile, testDir);
        } catch (err) {
          errors.push(err.message);
          continue;
        }

        if (!allowDbFiles && isDbExcludedFile(file, excludedDbFiles)) {
          errors.push(`DB-only spec file contaminated mocked discovery: "${file}"`);
        }

        let specTitle;
        try {
          specTitle = assertSafeTitleSegment(spec.title, `spec title in ${file}`);
        } catch (err) {
          errors.push(err.message);
          continue;
        }

        const titlePath = [];
        let titleInvalid = false;
        for (const seg of nextTitles) {
          try {
            titlePath.push(assertSafeTitleSegment(seg, `suite title in ${file}`));
          } catch (err) {
            errors.push(err.message);
            titleInvalid = true;
          }
        }
        if (titleInvalid) continue;
        titlePath.push(specTitle);

        const specTests = Array.isArray(spec.tests) ? spec.tests : [];
        if (specTests.length === 0) {
          errors.push(`Spec "${file} › ${specTitle}" has zero discovered test instances`);
          continue;
        }

        for (const testObj of specTests) {
          const project = String(testObj?.projectName || '');
          const expectedStatus = String(testObj?.expectedStatus || 'passed');
          const badAnns = getDisallowedAnnotations(testObj?.annotations);

          if (badAnns.length > 0) {
            errors.push(
              `Disallowed annotation(s) [${badAnns.join(', ')}] on "${formatDisplayKey({ project, file, titlePath })}"`,
            );
          }
          if (expectedStatus === 'skipped') {
            errors.push(
              `Skipped test in discovery (expectedStatus=skipped): "${formatDisplayKey({ project, file, titlePath })}"`,
            );
          }
          if (typeof testObj?.retries === 'number' && testObj.retries > 0) {
            errors.push(
              `Test "${formatDisplayKey({ project, file, titlePath })}" sets retries=${testObj.retries} (must be 0)`,
            );
          }

          const id = computeCanonicalTestId({ project, file, titlePath });
          if (seenIds.has(id)) {
            errors.push(
              `Duplicate/ambiguous canonical test identity in discovery: "${formatDisplayKey({ project, file, titlePath })}"`,
            );
            continue;
          }
          seenIds.set(id, true);

          const entry = {
            id,
            displayKey: formatDisplayKey({ project, file, titlePath }),
            project,
            file,
            titlePath,
            line: Number.isFinite(spec.line) ? spec.line : 0,
            column: Number.isFinite(spec.column) ? spec.column : 0,
            expectedStatus,
          };

          try {
            entry.testListLine = formatTestListLine(entry);
          } catch (err) {
            errors.push(err.message);
            continue;
          }

          tests.push(entry);
        }
      }
    }

    if (Array.isArray(suite.suites)) {
      for (const child of suite.suites) {
        walkSuite(child, currentFile, nextTitles);
      }
    }
  }

  for (const rootSuite of report.suites) {
    walkSuite(rootSuite, rootSuite?.file || '', []);
  }

  if (tests.length === 0) {
    errors.push('Zero tests discovered in Playwright discovery JSON report');
  }

  tests.sort(compareCanonicalTests);

  return {
    ok: errors.length === 0,
    tests,
    errors,
    configSummary: {
      workers: config.workers ?? null,
      retries: config.retries ?? null,
      timeout: config.timeout ?? null,
      projectCount: Array.isArray(config.projects) ? config.projects.length : 0,
    },
  };
}

export function compareCanonicalTests(a, b) {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.column !== b.column) return a.column - b.column;
  if (a.project !== b.project) return a.project < b.project ? -1 : 1;
  if (a.displayKey !== b.displayKey) return a.displayKey < b.displayKey ? -1 : 1;
  return 0;
}

/**
 * Detects spec files that use file/describe-level shared hooks or serial execution
 * so they remain indivisible inside a single CI partition group.
 */
export function detectIndivisibleFiles(specFiles, e2eDir = path.resolve('e2e')) {
  const indivisible = new Set();
  const serialOrHookRe =
    /\b(?:test\.)?(?:beforeAll|afterAll)\s*\(|\bdescribe\.serial\s*\(|\bmode\s*:\s*['"]serial['"]/;

  for (const relFile of specFiles) {
    let safeRel;
    try {
      safeRel = assertSafeRelativePath(relFile, 'spec file');
    } catch {
      continue;
    }
    const fullPath = path.resolve(e2eDir, safeRel);
    if (!fs.existsSync(fullPath)) continue;
    const source = fs.readFileSync(fullPath, 'utf8');
    // Strip single-line and block comments before checking for hooks/serial declarations
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (serialOrHookRe.test(stripped)) {
      indivisible.add(safeRel);
    }
  }
  return indivisible;
}

/**
 * Deterministically partitions discovered mocked Playwright tests across K non-empty,
 * pairwise-disjoint groups with zero hard-coded test counts or filenames.
 *
 * Strategy:
 * 1. Whole files that are indivisible (beforeAll/afterAll/serial) OR fit within targetPerGroup
 *    are kept completely intact in a single group (first fitting group, else lightest group).
 * 2. Oversized splittable files (> targetPerGroup) are split in canonical source order across
 *    groups to fill remaining capacity and keep all groups balanced within ±1 test.
 */
export function buildDeterministicPartitionPlan(discoveredTests, options = {}) {
  const {
    groupIds = PARTITION_GROUP_IDS,
    indivisibleFiles = new Set(),
    configPath = DEFAULT_CONFIG_PATH,
    excludedDbFiles = [],
  } = options;

  const errors = [];
  if (!Array.isArray(groupIds) || groupIds.length === 0) {
    return { ok: false, plan: null, errors: ['Partition groupIds must be a non-empty array'] };
  }
  if (new Set(groupIds).size !== groupIds.length) {
    return { ok: false, plan: null, errors: ['Partition groupIds contain duplicates'] };
  }
  if (!Array.isArray(discoveredTests) || discoveredTests.length === 0) {
    return { ok: false, plan: null, errors: ['Cannot partition zero discovered tests'] };
  }
  if (discoveredTests.length < groupIds.length) {
    return {
      ok: false,
      plan: null,
      errors: [
        `Cannot create ${groupIds.length} non-empty groups from only ${discoveredTests.length} discovered tests`,
      ],
    };
  }

  const indivisibleSet =
    indivisibleFiles instanceof Set ? indivisibleFiles : new Set(indivisibleFiles || []);
  const sorted = [...discoveredTests].sort(compareCanonicalTests);
  const byFile = new Map();
  for (const t of sorted) {
    if (!byFile.has(t.file)) byFile.set(t.file, []);
    byFile.get(t.file).push(t);
  }

  const targetPerGroup = Math.ceil(sorted.length / groupIds.length);
  const groups = groupIds.map((id) => ({
    id,
    tests: [],
    testIds: [],
    testListLines: [],
    files: [],
    count: 0,
  }));

  const pickLightestIndex = () => {
    let bestIdx = 0;
    for (let i = 1; i < groups.length; i++) {
      if (groups[i].tests.length < groups[bestIdx].tests.length) {
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const wholeFiles = [];
  const splittableLargeFiles = [];
  const fileNames = [...byFile.keys()].sort();

  for (const file of fileNames) {
    const fileTests = byFile.get(file);
    if (indivisibleSet.has(file) || fileTests.length <= targetPerGroup) {
      wholeFiles.push({ file, tests: fileTests, indivisible: indivisibleSet.has(file) });
    } else {
      splittableLargeFiles.push({ file, tests: fileTests });
    }
  }

  // Place indivisible files first (largest first) so they never get pushed into an awkward slot
  const sortedWhole = [...wholeFiles].sort((a, b) => {
    if (a.indivisible !== b.indivisible) return a.indivisible ? -1 : 1;
    if (a.indivisible && b.tests.length !== a.tests.length) return b.tests.length - a.tests.length;
    return a.file < b.file ? -1 : 1;
  });

  for (const entry of sortedWhole) {
    let targetIdx = groups.findIndex((g) => g.tests.length + entry.tests.length <= targetPerGroup);
    if (targetIdx === -1) {
      targetIdx = pickLightestIndex();
    }
    groups[targetIdx].tests.push(...entry.tests);
  }

  // Split oversized splittable files deterministically across remaining capacity in canonical order
  const warnings = [];
  for (const entry of splittableLargeFiles) {
    let cursor = 0;
    const totalRemaining = entry.tests.length;
    const capacities = groups.map((g) => Math.max(0, targetPerGroup - g.tests.length));
    const capacitySum = capacities.reduce((sum, c) => sum + c, 0);

    if (capacitySum >= totalRemaining) {
      for (let i = 0; i < groups.length && cursor < totalRemaining; i++) {
        const take = Math.min(capacities[i], totalRemaining - cursor);
        if (take > 0) {
          groups[i].tests.push(...entry.tests.slice(cursor, cursor + take));
          cursor += take;
        }
      }
    } else {
      for (let i = 0; i < groups.length && cursor < totalRemaining; i++) {
        const take = Math.min(capacities[i], totalRemaining - cursor);
        if (take > 0) {
          groups[i].tests.push(...entry.tests.slice(cursor, cursor + take));
          cursor += take;
        }
      }
      while (cursor < totalRemaining) {
        const idx = pickLightestIndex();
        groups[idx].tests.push(entry.tests[cursor]);
        cursor++;
      }
    }

    if (cursor !== totalRemaining) {
      errors.push(`Partitioning failed to assign all tests from "${entry.file}"`);
    }
  }

  // Rebalance single tests only if an indivisible file left another group empty
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].tests.length === 0) {
      let donorIdx = -1;
      for (let idx = 0; idx < groups.length; idx++) {
        if (idx === i) continue;
        const candidate = groups[idx];
        const hasSplittable = candidate.tests.some((t) => !indivisibleSet.has(t.file));
        if (candidate.tests.length > 1 && hasSplittable) {
          if (donorIdx === -1 || candidate.tests.length > groups[donorIdx].tests.length) {
            donorIdx = idx;
          }
        }
      }
      if (donorIdx !== -1) {
        const donor = groups[donorIdx];
        const splittableIdx = donor.tests.findIndex((t) => !indivisibleSet.has(t.file));
        const [moved] = donor.tests.splice(splittableIdx, 1);
        groups[i].tests.push(moved);
      } else {
        errors.push(`Group "${groups[i].id}" is empty and no splittable test is available`);
      }
    }
  }

  // Canonicalize each group's internal ordering and finalize metadata
  const finalizedGroups = groups.map((g) => {
    const ordered = [...g.tests].sort(compareCanonicalTests);
    const fileCounts = {};
    for (const t of ordered) {
      fileCounts[t.file] = (fileCounts[t.file] || 0) + 1;
    }
    const testListLines = ordered.map((t) => t.testListLine || formatTestListLine(t));
    const testListContent = `${testListLines.join('\n')}\n`;
    return {
      id: g.id,
      count: ordered.length,
      files: Object.keys(fileCounts).sort(),
      fileCounts,
      testIds: ordered.map((t) => t.id),
      testListSha256: sha256Hex(testListContent),
      testListLines,
      tests: ordered,
      outputDir: `${DEFAULT_OUTPUT_ROOT}/${g.id}`,
      htmlReportDir: `${DEFAULT_HTML_REPORT_ROOT}/${g.id}`,
      resultsFile: `${DEFAULT_PARTITIONS_DIR}/${g.id}-results.json`,
      metaFile: `${DEFAULT_PARTITIONS_DIR}/${g.id}-meta.json`,
      testListFile: `${DEFAULT_PARTITIONS_DIR}/${g.id}.test-list`,
    };
  });

  // Self-verify exact mathematical invariants (non-empty, disjoint, union = D)
  const expectedIds = new Set(sorted.map((t) => t.id));
  const assignedIds = new Set();
  for (const g of finalizedGroups) {
    if (g.count === 0) {
      errors.push(`Partition group "${g.id}" is empty`);
    }
    for (const id of g.testIds) {
      if (assignedIds.has(id)) {
        errors.push(`Duplicate test assignment detected in group "${g.id}"`);
      }
      assignedIds.add(id);
      if (!expectedIds.has(id)) {
        errors.push(`Unexpected test assignment detected in group "${g.id}"`);
      }
    }
  }
  for (const id of expectedIds) {
    if (!assignedIds.has(id)) {
      errors.push(`Unassigned test missing from partition plan: ${id.replace(/\0/g, ' › ')}`);
    }
  }

  for (const file of indivisibleSet) {
    const groupsWithFile = finalizedGroups.filter((g) => g.files.includes(file));
    if (groupsWithFile.length > 1) {
      errors.push(`Indivisible file "${file}" was split across groups: ${groupsWithFile.map((g) => g.id).join(', ')}`);
    }
    if (groupsWithFile.length === 1 && groupsWithFile[0].count > targetPerGroup + 10) {
      warnings.push(
        `Indivisible file "${file}" kept whole in "${groupsWithFile[0].id}" (${groupsWithFile[0].count} tests vs target ${targetPerGroup})`,
      );
    }
  }

  const plan = {
    schemaVersion: PARTITION_SCHEMA_VERSION,
    configPath,
    totalDiscovered: sorted.length,
    groupCount: finalizedGroups.length,
    targetPerGroup,
    excludedDbFiles: [...excludedDbFiles].sort(),
    indivisibleFiles: [...indivisibleSet].sort(),
    warnings,
    discoveredTests: sorted.map(({ id, displayKey, project, file, titlePath, line, column, testListLine }) => ({
      id,
      displayKey,
      project,
      file,
      titlePath,
      line,
      column,
      testListLine,
    })),
    groups: finalizedGroups.map(({ testListLines: _lines, tests: _tests, ...summary }) => summary),
  };

  return {
    ok: errors.length === 0,
    plan,
    groupTestLists: new Map(finalizedGroups.map((g) => [g.id, `${g.testListLines.join('\n')}\n`])),
    errors,
  };
}

export function writePartitionArtifacts(planResult, outDir = DEFAULT_PARTITIONS_DIR) {
  const safeOutDir = assertSafeRelativePath(outDir, 'partitions output directory');
  const absOutDir = path.resolve(safeOutDir);
  fs.mkdirSync(absOutDir, { recursive: true });

  const manifestPath = path.join(absOutDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(planResult.plan, null, 2)}\n`, 'utf8');

  for (const group of planResult.plan.groups) {
    if (!isValidGroupId(group.id)) {
      throw new Error(`Invalid group ID: "${group.id}"`);
    }
    const content = planResult.groupTestLists.get(group.id);
    if (typeof content !== 'string' || content.length === 0) {
      throw new Error(`Missing test-list content for group "${group.id}"`);
    }
    const testListPath = path.join(absOutDir, `${group.id}.test-list`);
    fs.writeFileSync(testListPath, content, 'utf8');
  }

  return { manifestPath, outDir: absOutDir };
}

function runPlaywrightDiscovery(configPath) {
  const cliPath = path.resolve(PLAYWRIGHT_CLI_REL);
  if (!fs.existsSync(cliPath)) {
    throw new Error(`Local Playwright CLI not found at "${PLAYWRIGHT_CLI_REL}"`);
  }
  const res = spawnSync(
    process.execPath,
    [cliPath, 'test', '-c', configPath, '--list', '--reporter=json'],
    {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    },
  );
  if (res.error) {
    throw new Error(`Failed to execute Playwright discovery for "${configPath}": ${res.error.message}`);
  }
  if (res.status !== 0) {
    const tail = (res.stderr || res.stdout || '').slice(-800);
    throw new Error(`Playwright discovery failed for "${configPath}" (exit ${res.status}): ${tail}`);
  }
  let report;
  try {
    report = JSON.parse(res.stdout);
  } catch (err) {
    throw new Error(`Invalid JSON from Playwright discovery for "${configPath}": ${err.message}`);
  }
  return report;
}

function parseCliArgs(argv) {
  const command = argv[2] || '';
  const opts = {};
  for (let i = 3; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' && argv[i + 1]) opts.config = argv[++i];
    else if (arg === '--db-config' && argv[i + 1]) opts.dbConfig = argv[++i];
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg === '--manifest' && argv[i + 1]) opts.manifest = argv[++i];
    else if (arg === '--group' && argv[i + 1]) opts.group = argv[++i];
    else {
      throw new Error(`Unknown or incomplete CLI argument: "${arg}"`);
    }
  }
  return { command, opts };
}

function runPlanCommand(opts) {
  const configPath = assertSafeRelativePath(opts.config || DEFAULT_CONFIG_PATH, 'config path');
  const dbConfigPath = assertSafeRelativePath(opts.dbConfig || DEFAULT_DB_CONFIG_PATH, 'db config path');
  const outDir = assertSafeRelativePath(opts.outDir || DEFAULT_PARTITIONS_DIR, 'out-dir');

  let excludedDbFiles = [];
  if (fs.existsSync(path.resolve(dbConfigPath))) {
    const dbReport = runPlaywrightDiscovery(dbConfigPath);
    const dbDisc = extractDiscoveredTestsFromJsonReport(dbReport, {
      enforceConfigGuards: false,
      allowDbFiles: true,
    });
    if (!dbDisc.ok) {
      throw new Error(`DB Playwright discovery failed: ${dbDisc.errors.join('; ')}`);
    }
    excludedDbFiles = [...new Set(dbDisc.tests.map((t) => t.file))].sort();
  }

  const report = runPlaywrightDiscovery(configPath);
  const discovery = extractDiscoveredTestsFromJsonReport(report, {
    excludedDbFiles,
    enforceConfigGuards: true,
    allowDbFiles: false,
  });
  if (!discovery.ok) {
    console.error('MOCKED PLAYWRIGHT DISCOVERY FAILED:');
    for (const err of discovery.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const uniqueFiles = [...new Set(discovery.tests.map((t) => t.file))].sort();
  const e2eDir = path.resolve('e2e');
  const indivisibleFiles = detectIndivisibleFiles(uniqueFiles, e2eDir);

  const planResult = buildDeterministicPartitionPlan(discovery.tests, {
    groupIds: PARTITION_GROUP_IDS,
    indivisibleFiles,
    configPath,
    excludedDbFiles,
  });
  if (!planResult.ok) {
    console.error('PLAYWRIGHT PARTITION PLANNING FAILED:');
    for (const err of planResult.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const { manifestPath } = writePartitionArtifacts(planResult, outDir);
  console.log(
    `PLAYWRIGHT PARTITION PLAN READY: ${planResult.plan.totalDiscovered} tests across ${planResult.plan.groupCount} groups (excludedDbFiles=${excludedDbFiles.length}, indivisibleFiles=${indivisibleFiles.size}) -> ${path.relative(process.cwd(), manifestPath)}`,
  );
  for (const g of planResult.plan.groups) {
    console.log(`  - ${g.id}: ${g.count} tests across ${g.files.length} file(s) [${g.testListSha256.slice(0, 12)}]`);
  }
  for (const w of planResult.plan.warnings) {
    console.warn(`  ! Warning: ${w}`);
  }
}

function runGroupCommand(opts) {
  const groupId = opts.group;
  if (!isValidGroupId(groupId)) {
    throw new Error(`Invalid --group "${groupId}". Allowed: ${PARTITION_GROUP_IDS.join(', ')}`);
  }
  const manifestRel = assertSafeRelativePath(
    opts.manifest || path.posix.join(DEFAULT_PARTITIONS_DIR, 'manifest.json'),
    'manifest path',
  );
  const manifestPath = path.resolve(manifestRel);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Partition manifest not found at "${manifestRel}"`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const group = (manifest.groups || []).find((g) => g.id === groupId);
  if (!group) {
    throw new Error(`Group "${groupId}" not found in manifest "${manifestRel}"`);
  }

  const testListRel = assertSafeRelativePath(group.testListFile, 'group test-list file');
  const resultsRel = assertSafeRelativePath(group.resultsFile, 'group results file');
  const metaRel = assertSafeRelativePath(group.metaFile, 'group meta file');
  const outputDirRel = assertSafeRelativePath(group.outputDir, 'group output dir');
  const htmlReportRel = assertSafeRelativePath(group.htmlReportDir, 'group html report dir');
  const configRel = assertSafeRelativePath(manifest.configPath || DEFAULT_CONFIG_PATH, 'config path');

  const testListPath = path.resolve(testListRel);
  if (!fs.existsSync(testListPath)) {
    throw new Error(`Group test-list file missing: "${testListRel}"`);
  }
  const actualSha = sha256Hex(fs.readFileSync(testListPath, 'utf8'));
  if (actualSha !== group.testListSha256) {
    throw new Error(
      `Group "${groupId}" test-list SHA-256 mismatch (expected ${group.testListSha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})`,
    );
  }

  const resultsPath = path.resolve(resultsRel);
  const metaPath = path.resolve(metaRel);
  fs.mkdirSync(path.dirname(resultsPath), { recursive: true });
  fs.mkdirSync(path.resolve(outputDirRel), { recursive: true });
  fs.mkdirSync(path.resolve(htmlReportRel), { recursive: true });

  // Always clear stale prior results/meta before executing so timeouts cannot reuse stale green JSON
  if (fs.existsSync(resultsPath)) fs.unlinkSync(resultsPath);
  if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);

  const cliPath = path.resolve(PLAYWRIGHT_CLI_REL);
  if (!fs.existsSync(cliPath)) {
    throw new Error(`Local Playwright CLI not found at "${PLAYWRIGHT_CLI_REL}"`);
  }

  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const res = spawnSync(
    process.execPath,
    [
      cliPath,
      'test',
      '-c',
      configRel,
      '--test-list',
      testListRel,
      '--output',
      outputDirRel,
      '--reporter=list,html,json',
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        CI: 'true',
        PLAYWRIGHT_HTML_OUTPUT_DIR: htmlReportRel,
        PLAYWRIGHT_JSON_OUTPUT_FILE: resultsRel,
      },
    },
  );
  const durationMs = Date.now() - startMs;
  const finishedAt = new Date().toISOString();
  const exitCode = typeof res.status === 'number' ? res.status : null;
  const signal = res.signal || null;

  const meta = {
    schemaVersion: PARTITION_SCHEMA_VERSION,
    groupId,
    expectedCount: group.count,
    testListSha256: actualSha,
    exitCode,
    signal,
    durationMs,
    startedAt,
    finishedAt,
    resultsFileExists: fs.existsSync(resultsPath),
    spawnError: res.error ? res.error.message : null,
  };
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  if (res.error) {
    console.error(`GROUP ${groupId} SPAWN ERROR: ${res.error.message}`);
    process.exit(1);
  }
  if (signal) {
    console.error(`GROUP ${groupId} TERMINATED BY SIGNAL: ${signal}`);
    process.exit(1);
  }
  if (exitCode !== 0) {
    console.error(`GROUP ${groupId} FAILED WITH EXIT CODE: ${exitCode}`);
    process.exit(exitCode || 1);
  }
  if (!meta.resultsFileExists) {
    console.error(`GROUP ${groupId} DID NOT PRODUCE JSON RESULTS FILE: ${resultsRel}`);
    process.exit(1);
  }
  console.log(`GROUP ${groupId} COMPLETED: exitCode=0, durationMs=${durationMs}, results=${resultsRel}`);
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  try {
    const { command, opts } = parseCliArgs(process.argv);
    if (command === 'plan') {
      runPlanCommand(opts);
    } else if (command === 'run') {
      runGroupCommand(opts);
    } else {
      throw new Error(`Unknown command "${command}". Expected "plan" or "run".`);
    }
  } catch (err) {
    console.error(`PLAYWRIGHT PARTITION ERROR: ${err.message}`);
    process.exit(1);
  }
}
