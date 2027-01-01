import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_PARTITIONS_DIR,
  PARTITION_GROUP_IDS,
  assertSafeRelativePath,
  assertSafeTitleSegment,
  buildDeterministicPartitionPlan,
  computeCanonicalTestId,
  detectIndivisibleFiles,
  extractDiscoveredTestsFromJsonReport,
  formatDisplayKey,
  formatTestListLine,
  isDbExcludedFile,
  isValidGroupId,
  normalizeRelativeSpecPath,
  sha256Hex,
} from './playwright-ci-partitions.mjs';

export function extractExecutedTestsFromJsonReport(report, options = {}) {
  const { excludedDbFiles = [], allowDbFiles = false } = options;
  const errors = [];

  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return { ok: false, tests: [], errors: ['Execution JSON report is not an object'] };
  }
  if (!Array.isArray(report.suites)) {
    return { ok: false, tests: [], errors: ['Execution JSON report is missing suites[]'] };
  }
  if (Array.isArray(report.errors) && report.errors.length > 0) {
    errors.push(`Execution JSON report contains ${report.errors.length} top-level error(s)`);
  }

  const testDir = report.config?.rootDir || '';
  const tests = [];
  const seenIds = new Set();

  function walkSuite(suite, fileHint, parentTitles) {
    if (!suite || typeof suite !== 'object') {
      errors.push('Encountered malformed suite node in execution JSON report');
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
          errors.push('Encountered malformed spec node in execution JSON report');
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
          errors.push(`DB-only spec file contaminated execution report: "${file}"`);
        }

        let specTitle;
        try {
          specTitle = assertSafeTitleSegment(spec.title, `executed spec title in ${file}`);
        } catch (err) {
          errors.push(err.message);
          continue;
        }

        const titlePath = [];
        let badTitle = false;
        for (const seg of nextTitles) {
          try {
            titlePath.push(assertSafeTitleSegment(seg, `executed suite title in ${file}`));
          } catch (err) {
            errors.push(err.message);
            badTitle = true;
          }
        }
        if (badTitle) continue;
        titlePath.push(specTitle);

        const specTests = Array.isArray(spec.tests) ? spec.tests : [];
        for (const testObj of specTests) {
          const project = String(testObj?.projectName || '');
          const id = computeCanonicalTestId({ project, file, titlePath });
          const displayKey = formatDisplayKey({ project, file, titlePath });
          if (seenIds.has(id)) {
            errors.push(`Duplicate executed test identity within group report: "${displayKey}"`);
            continue;
          }
          seenIds.add(id);

          const results = Array.isArray(testObj?.results) ? testObj.results : [];
          const attempts = results.length;
          const lastResult = attempts > 0 ? results[attempts - 1] : null;
          const maxRetry = results.reduce(
            (max, r) => (typeof r?.retry === 'number' && r.retry > max ? r.retry : max),
            0,
          );
          const totalDurationMs = results.reduce(
            (sum, r) => sum + (typeof r?.duration === 'number' && Number.isFinite(r.duration) ? r.duration : 0),
            0,
          );
          const statuses = results.map((r) => String(r?.status || 'unknown'));
          const finalStatus = lastResult ? String(lastResult.status || 'unknown') : 'missing';
          const outcomeStatus = String(testObj?.status || '');
          const expectedStatus = String(testObj?.expectedStatus || 'passed');
          const annotations = (testObj?.annotations || []).map((a) => String(a?.type || '').toLowerCase());

          tests.push({
            id,
            displayKey,
            project,
            file,
            titlePath,
            attempts,
            maxRetry,
            statuses,
            finalStatus,
            outcomeStatus,
            expectedStatus,
            annotations,
            durationMs: totalDurationMs,
          });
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

  return {
    ok: errors.length === 0,
    tests,
    errors,
    stats: report.stats || null,
  };
}

export function verifyPartitionPlan({
  discoveredTests,
  plan,
  expectedGroupIds = PARTITION_GROUP_IDS,
  excludedDbFiles = [],
}) {
  const errors = [];
  if (!Array.isArray(discoveredTests) || discoveredTests.length === 0) {
    return { ok: false, errors: ['Discovered test set D is empty'] };
  }
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.groups)) {
    return { ok: false, errors: ['Partition plan is missing groups[]'] };
  }

  const discoveredMap = new Map();
  for (const t of discoveredTests) {
    if (!t || typeof t.id !== 'string' || t.id.length === 0) {
      errors.push('Discovered test entry missing canonical id');
      continue;
    }
    if (isDbExcludedFile(t.file, excludedDbFiles)) {
      errors.push(`DB-only file present in discovered set D: "${t.file}"`);
    }
    if (discoveredMap.has(t.id)) {
      errors.push(`Duplicate/ambiguous canonical id in discovered set D: "${t.displayKey || t.id}"`);
      continue;
    }
    discoveredMap.set(t.id, t);
  }

  const planGroupIds = plan.groups.map((g) => g?.id);
  if (new Set(planGroupIds).size !== planGroupIds.length) {
    errors.push('Partition plan contains duplicate group IDs');
  }
  for (const expectedId of expectedGroupIds) {
    if (!planGroupIds.includes(expectedId)) {
      errors.push(`Partition plan is missing required group "${expectedId}"`);
    }
  }
  for (const actualId of planGroupIds) {
    if (!expectedGroupIds.includes(actualId)) {
      errors.push(`Partition plan contains unexpected group "${actualId}"`);
    }
  }

  const seenAssignments = new Map();
  for (const group of plan.groups) {
    if (!group || !Array.isArray(group.testIds) || group.testIds.length === 0) {
      errors.push(`Partition group "${group?.id || 'unknown'}" is empty`);
      continue;
    }
    if (typeof group.count === 'number' && group.count !== group.testIds.length) {
      errors.push(
        `Partition group "${group.id}" count mismatch (count=${group.count}, testIds=${group.testIds.length})`,
      );
    }
    const localSeen = new Set();
    for (const id of group.testIds) {
      if (localSeen.has(id)) {
        errors.push(`Duplicate test assignment inside group "${group.id}": ${id.replace(/\0/g, ' › ')}`);
      }
      localSeen.add(id);

      if (seenAssignments.has(id)) {
        errors.push(
          `Overlapping test assignment across "${seenAssignments.get(id)}" and "${group.id}": ${id.replace(/\0/g, ' › ')}`,
        );
      } else {
        seenAssignments.set(id, group.id);
      }

      if (!discoveredMap.has(id)) {
        errors.push(`Unexpected/fabricated test in group "${group.id}": ${id.replace(/\0/g, ' › ')}`);
      }
    }
  }

  for (const [id, entry] of discoveredMap.entries()) {
    if (!seenAssignments.has(id)) {
      errors.push(`Unassigned test missing from partition plan: "${entry.displayKey || id}"`);
    }
  }

  if (typeof plan.totalDiscovered === 'number' && plan.totalDiscovered !== discoveredMap.size) {
    errors.push(
      `Plan totalDiscovered (${plan.totalDiscovered}) does not match live discovered count (${discoveredMap.size})`,
    );
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Verifies exact discovery-to-execution coverage across all mocked Playwright CI groups.
 * Fails closed on any missing, duplicate, overlapping, unexpected, wrong-group, skipped,
 * interrupted, timed-out, retried/flaky, errored, or incomplete group result.
 */
export function verifyExecutionCoverage({
  discoveredTests,
  plan,
  groupRuns,
  expectedGroupIds = PARTITION_GROUP_IDS,
  excludedDbFiles = [],
}) {
  const errors = [];
  let incompleteCoverage = false;

  const planCheck = verifyPartitionPlan({
    discoveredTests,
    plan,
    expectedGroupIds,
    excludedDbFiles,
  });
  if (!planCheck.ok) {
    errors.push(...planCheck.errors);
    incompleteCoverage = true;
  }

  const groupRunsById = new Map();
  for (const run of groupRuns || []) {
    if (!run || !run.groupId) continue;
    if (groupRunsById.has(run.groupId)) {
      errors.push(`Duplicate group run record for "${run.groupId}"`);
      incompleteCoverage = true;
      continue;
    }
    groupRunsById.set(run.groupId, run);
  }

  const discoveredById = new Map((discoveredTests || []).map((t) => [t.id, t]));
  const executedGlobal = new Map();
  const groupSummaries = [];

  for (const group of plan?.groups || []) {
    const groupId = group.id;
    const assignedSet = new Set(group.testIds || []);
    const run = groupRunsById.get(groupId);
    const groupErrors = [];

    const summary = {
      groupId,
      assigned: assignedSet.size,
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      interrupted: 0,
      timedOut: 0,
      retried: 0,
      missing: 0,
      unexpected: 0,
      wrongGroup: 0,
      durationMs: 0,
      exitCode: null,
      signal: null,
      stepOutcome: null,
      status: 'FAIL',
    };

    if (!run) {
      groupErrors.push(`Missing execution run record for group "${groupId}"`);
      incompleteCoverage = true;
      summary.missing = assignedSet.size;
      summary.status = 'INCOMPLETE';
      errors.push(...groupErrors);
      groupSummaries.push(summary);
      continue;
    }

    summary.exitCode = run.meta?.exitCode ?? null;
    summary.signal = run.meta?.signal ?? null;
    summary.stepOutcome = run.stepOutcome ?? null;
    summary.durationMs =
      typeof run.meta?.durationMs === 'number' && Number.isFinite(run.meta.durationMs)
        ? run.meta.durationMs
        : 0;

    if (run.stepOutcome && run.stepOutcome !== 'success') {
      groupErrors.push(`Group "${groupId}" GitHub Actions step outcome was "${run.stepOutcome}" (expected "success")`);
      incompleteCoverage = true;
    }
    if (!run.meta) {
      groupErrors.push(`Group "${groupId}" is missing execution metadata file`);
      incompleteCoverage = true;
    } else {
      if (run.meta.signal) {
        groupErrors.push(`Group "${groupId}" terminated by signal "${run.meta.signal}"`);
        incompleteCoverage = true;
      }
      if (run.meta.exitCode !== 0) {
        groupErrors.push(`Group "${groupId}" exited with non-zero code ${run.meta.exitCode}`);
      }
      if (
        run.actualTestListSha256 &&
        group.testListSha256 &&
        run.actualTestListSha256 !== group.testListSha256
      ) {
        groupErrors.push(`Group "${groupId}" test-list SHA-256 tampered or stale`);
      }
      if (
        run.meta.testListSha256 &&
        group.testListSha256 &&
        run.meta.testListSha256 !== group.testListSha256
      ) {
        groupErrors.push(`Group "${groupId}" recorded meta test-list SHA-256 mismatch`);
      }
    }

    if (!run.report) {
      groupErrors.push(`Group "${groupId}" is missing JSON execution report`);
      incompleteCoverage = true;
      summary.missing = assignedSet.size;
      summary.status = 'INCOMPLETE';
      errors.push(...groupErrors);
      groupSummaries.push(summary);
      continue;
    }

    const extracted = extractExecutedTestsFromJsonReport(run.report, {
      excludedDbFiles,
      allowDbFiles: false,
    });
    if (!extracted.ok) {
      groupErrors.push(...extracted.errors.map((e) => `[${groupId}] ${e}`));
      incompleteCoverage = true;
    }
    if (extracted.tests.length === 0) {
      groupErrors.push(`Group "${groupId}" executed 0 tests (--pass-with-no-tests or broken selection)`);
      incompleteCoverage = true;
    }

    const groupExecutedIds = new Set();
    for (const t of extracted.tests) {
      summary.executed++;
      groupExecutedIds.add(t.id);

      if (executedGlobal.has(t.id)) {
        groupErrors.push(
          `Duplicate test execution across "${executedGlobal.get(t.id)}" and "${groupId}": "${t.displayKey}"`,
        );
      } else {
        executedGlobal.set(t.id, groupId);
      }

      if (!discoveredById.has(t.id)) {
        summary.unexpected++;
        groupErrors.push(`Unexpected executed test not in canonical discovery D: "${t.displayKey}"`);
      } else if (!assignedSet.has(t.id)) {
        summary.wrongGroup++;
        groupErrors.push(`Test executed in wrong group "${groupId}": "${t.displayKey}"`);
      }

      if (t.attempts === 0) {
        summary.missing++;
        incompleteCoverage = true;
        groupErrors.push(`Test "${t.displayKey}" in "${groupId}" has 0 execution attempts`);
        continue;
      }

      if (t.attempts > 1 || t.maxRetry > 0 || t.outcomeStatus === 'flaky') {
        summary.retried++;
        groupErrors.push(
          `Retried/flaky test forbidden (${t.attempts} attempts, maxRetry=${t.maxRetry}) in "${groupId}": "${t.displayKey}"`,
        );
      }

      const badAnns = t.annotations.filter((a) => a === 'skip' || a === 'fixme' || a === 'only');
      if (badAnns.length > 0) {
        groupErrors.push(`Disallowed annotation [${badAnns.join(', ')}] on executed test "${t.displayKey}"`);
      }

      if (t.finalStatus === 'skipped' || t.expectedStatus === 'skipped' || t.outcomeStatus === 'skipped') {
        summary.skipped++;
        groupErrors.push(`Skipped test forbidden in "${groupId}": "${t.displayKey}"`);
      } else if (t.finalStatus === 'interrupted') {
        summary.interrupted++;
        incompleteCoverage = true;
        groupErrors.push(`Interrupted test in "${groupId}": "${t.displayKey}"`);
      } else if (t.finalStatus === 'timedOut') {
        summary.timedOut++;
        incompleteCoverage = true;
        groupErrors.push(`Timed-out test in "${groupId}": "${t.displayKey}"`);
      } else if (t.finalStatus === 'passed' && t.outcomeStatus !== 'unexpected' && t.attempts === 1 && t.maxRetry === 0) {
        summary.passed++;
      } else {
        summary.failed++;
        groupErrors.push(
          `Non-passing test (${t.finalStatus} / ${t.outcomeStatus}) in "${groupId}": "${t.displayKey}"`,
        );
      }
    }

    for (const id of assignedSet) {
      if (!groupExecutedIds.has(id)) {
        summary.missing++;
        incompleteCoverage = true;
        const label = discoveredById.get(id)?.displayKey || id.replace(/\0/g, ' › ');
        groupErrors.push(`Assigned test NOT executed in group "${groupId}": "${label}"`);
      }
    }

    if (groupErrors.length === 0) {
      summary.status = 'PASS';
    } else if (incompleteCoverage && (summary.missing > 0 || summary.interrupted > 0 || summary.timedOut > 0 || !run.report)) {
      summary.status = 'INCOMPLETE';
    } else {
      summary.status = 'FAIL';
    }
    errors.push(...groupErrors);
    groupSummaries.push(summary);
  }

  // Final global set equality check
  const totals = groupSummaries.reduce(
    (acc, g) => ({
      assigned: acc.assigned + g.assigned,
      executed: acc.executed + g.executed,
      passed: acc.passed + g.passed,
      failed: acc.failed + g.failed,
      skipped: acc.skipped + g.skipped,
      interrupted: acc.interrupted + g.interrupted,
      timedOut: acc.timedOut + g.timedOut,
      retried: acc.retried + g.retried,
      missing: acc.missing + g.missing,
      unexpected: acc.unexpected + g.unexpected,
      wrongGroup: acc.wrongGroup + g.wrongGroup,
      durationMs: acc.durationMs + g.durationMs,
    }),
    {
      assigned: 0,
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      interrupted: 0,
      timedOut: 0,
      retried: 0,
      missing: 0,
      unexpected: 0,
      wrongGroup: 0,
      durationMs: 0,
    },
  );

  if (executedGlobal.size !== discoveredById.size) {
    errors.push(
      `Global executed test count (${executedGlobal.size}) !== discovered count (${discoveredById.size})`,
    );
    incompleteCoverage = true;
  }

  return {
    ok: errors.length === 0,
    status: errors.length === 0 ? 'PASS' : incompleteCoverage ? 'INCOMPLETE_EXECUTION_COVERAGE' : 'FAIL',
    incompleteExecutionCoverage: incompleteCoverage && errors.length > 0,
    totalDiscovered: discoveredById.size,
    totals,
    groups: groupSummaries,
    errors,
  };
}

function sanitizeSummaryText(text) {
  return String(text || '')
    .replace(/(?:AIza[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{10,}|Bearer\s+[0-9A-Za-z._-]+)/gi, '[REDACTED]')
    .replace(/\/(?:Users|home|root)\/[^\s"')]+/g, '[HOST_PATH]');
}

export function formatCoverageSummaryMarkdown(result) {
  const lines = [
    `#### Mocked Playwright Partitioned Coverage — \`${result.status}\``,
    '',
    '| Group | Assigned | Executed | Passed | Failed | Skipped | Interrupted | TimedOut | Retried | Duration | Exit | Status |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  ];
  for (const g of result.groups || []) {
    const secs = (g.durationMs / 1000).toFixed(1) + 's';
    const exit = g.signal ? `sig:${g.signal}` : g.exitCode === null ? 'missing' : String(g.exitCode);
    lines.push(
      `| \`${g.groupId}\` | ${g.assigned} | ${g.executed} | ${g.passed} | ${g.failed} | ${g.skipped} | ${g.interrupted} | ${g.timedOut} | ${g.retried} | ${secs} | ${exit} | \`${g.status}\` |`,
    );
  }
  const t = result.totals || {};
  const totalSecs = ((t.durationMs || 0) / 1000).toFixed(1) + 's';
  lines.push(
    `| **Total** | **${t.assigned || 0}** | **${t.executed || 0}** | **${t.passed || 0}** | **${t.failed || 0}** | **${t.skipped || 0}** | **${t.interrupted || 0}** | **${t.timedOut || 0}** | **${t.retried || 0}** | **${totalSecs}** | — | **\`${result.status}\`** |`,
  );
  lines.push('');
  lines.push(`- Canonical Discovered Tests (\`D\`): \`${result.totalDiscovered}\``);
  if (result.errors && result.errors.length > 0) {
    lines.push(`- Errors (${result.errors.length}):`);
    for (const err of result.errors.slice(0, 20)) {
      lines.push(`  - ${sanitizeSummaryText(err)}`);
    }
    if (result.errors.length > 20) {
      lines.push(`  - ... (${result.errors.length - 20} more error(s))`);
    }
  }
  return lines.join('\n');
}

function makeSyntheticTests(specs) {
  return specs.map(([file, title, line = 1, project = '']) => {
    const titlePath = Array.isArray(title) ? title : [title];
    const entry = {
      id: computeCanonicalTestId({ project, file, titlePath }),
      displayKey: formatDisplayKey({ project, file, titlePath }),
      project,
      file,
      titlePath,
      line,
      column: 1,
      expectedStatus: 'passed',
    };
    entry.testListLine = formatTestListLine(entry);
    return entry;
  });
}

function makeJsonReportFromTests(tests, opts = {}) {
  const {
    resultOverrides = new Map(),
    errors = [],
    configOverrides = {},
  } = opts;
  const byFile = new Map();
  for (const t of tests) {
    if (!byFile.has(t.file)) byFile.set(t.file, []);
    byFile.get(t.file).push(t);
  }
  const suites = [];
  for (const [file, fileTests] of byFile.entries()) {
    const specs = fileTests.map((t) => {
      const ov = resultOverrides.get(t.id) || {};
      const results = ov.results ?? [{ status: ov.status || 'passed', duration: ov.duration ?? 100, retry: ov.retry ?? 0 }];
      return {
        file,
        title: t.titlePath[t.titlePath.length - 1],
        line: t.line,
        column: t.column,
        tests: [
          {
            projectName: t.project,
            expectedStatus: ov.expectedStatus || 'passed',
            status: ov.outcomeStatus || (ov.status === 'skipped' ? 'skipped' : 'expected'),
            annotations: ov.annotations || [],
            retries: ov.testRetries ?? 0,
            results,
          },
        ],
      };
    });
    suites.push({ title: file, file, specs, suites: [] });
  }
  return {
    config: { rootDir: '/synthetic/e2e', workers: 1, retries: 0, projects: [{ name: '', retries: 0 }], ...configOverrides },
    suites,
    errors,
  };
}

function makeGroupRunsFromPlan(plan, tests, opts = {}) {
  const {
    overridesByGroup = {},
    missingReportGroup = null,
    metaOverridesByGroup = {},
    stepOutcomesByGroup = {},
    extraTestByGroup = {},
  } = opts;
  const byId = new Map(tests.map((t) => [t.id, t]));
  return plan.groups.map((g) => {
    const gTests = g.testIds.map((id) => byId.get(id)).filter(Boolean);
    if (extraTestByGroup[g.id]) gTests.push(...extraTestByGroup[g.id]);
    const report =
      missingReportGroup === g.id
        ? null
        : makeJsonReportFromTests(gTests, overridesByGroup[g.id] || {});
    const meta = {
      groupId: g.id,
      expectedCount: g.count,
      testListSha256: g.testListSha256,
      exitCode: 0,
      signal: null,
      durationMs: 500,
      resultsFileExists: Boolean(report),
      ...(metaOverridesByGroup[g.id] || {}),
    };
    return {
      groupId: g.id,
      meta,
      report,
      actualTestListSha256: g.testListSha256,
      stepOutcome: stepOutcomesByGroup[g.id] || 'success',
    };
  });
}

export function runSelfTests() {
  const results = [];
  const check = (id, label, fn) => {
    try {
      fn();
      results.push({ id, label, ok: true });
    } catch (err) {
      results.push({ id, label, ok: false, error: err.message });
    }
  };

  const baseTests = makeSyntheticTests([
    ['a.spec.ts', 'A1: alpha -> beta [F01]', 10],
    ['a.spec.ts', 'A2: gamma', 20],
    ['b.spec.ts', 'B1: delta', 10],
    ['b.spec.ts', 'B2: epsilon', 20],
    ['c.spec.ts', 'C1: zeta', 10],
    ['c.spec.ts', 'C2: eta', 20],
  ]);
  const basePlanRes = buildDeterministicPartitionPlan(baseTests);
  assert.equal(basePlanRes.ok, true);
  const basePlan = basePlanRes.plan;

  check('ENG03-C01', 'Valid complete 3-group plan + execution passes', () => {
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests),
    });
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.equal(res.totals.passed, 6);
    assert.equal(res.status, 'PASS');
  });

  check('ENG03-C02', 'Missing 1 test from partition plan fails closed', () => {
    const badPlan = structuredClone(basePlan);
    badPlan.groups[0].testIds.pop();
    const res = verifyPartitionPlan({ discoveredTests: baseTests, plan: badPlan });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Unassigned test')));
  });

  check('ENG03-C03', 'Duplicate test within same group fails closed', () => {
    const badPlan = structuredClone(basePlan);
    badPlan.groups[0].testIds.push(badPlan.groups[0].testIds[0]);
    const res = verifyPartitionPlan({ discoveredTests: baseTests, plan: badPlan });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Duplicate test assignment')));
  });

  check('ENG03-C04', 'Overlapping test across 2 groups fails closed', () => {
    const badPlan = structuredClone(basePlan);
    badPlan.groups[1].testIds.push(badPlan.groups[0].testIds[0]);
    const res = verifyPartitionPlan({ discoveredTests: baseTests, plan: badPlan });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Overlapping test assignment')));
  });

  check('ENG03-C05', 'Unexpected/fabricated test in partition plan fails closed', () => {
    const badPlan = structuredClone(basePlan);
    badPlan.groups[2].testIds.push(computeCanonicalTestId({ file: 'ghost.spec.ts', titlePath: ['Ghost'] }));
    const res = verifyPartitionPlan({ discoveredTests: baseTests, plan: badPlan });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Unexpected/fabricated')));
  });

  check('ENG03-C06', 'Empty partition group fails closed', () => {
    const badPlan = structuredClone(basePlan);
    const moved = badPlan.groups[2].testIds;
    badPlan.groups[0].testIds.push(...moved);
    badPlan.groups[2].testIds = [];
    const res = verifyPartitionPlan({ discoveredTests: baseTests, plan: badPlan });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('empty')));
  });

  check('ENG03-C07', 'Ambiguous/duplicate canonical identity in discovery fails closed', () => {
    const dupReport = makeJsonReportFromTests([...baseTests, baseTests[0]]);
    const res = extractDiscoveredTestsFromJsonReport(dupReport);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Duplicate/ambiguous')));
  });

  check('ENG03-C08', 'Newly added mocked test automatically assigned with exact coverage', () => {
    const extended = [...baseTests, ...makeSyntheticTests([['c.spec.ts', 'C3: newly added', 30]])];
    const p = buildDeterministicPartitionPlan(extended);
    assert.equal(p.ok, true);
    const v = verifyExecutionCoverage({
      discoveredTests: extended,
      plan: p.plan,
      groupRuns: makeGroupRunsFromPlan(p.plan, extended),
    });
    assert.equal(v.ok, true);
    assert.equal(v.totals.passed, 7);
  });

  check('ENG03-C09', 'Newly added mocked spec file automatically assigned with exact coverage', () => {
    const extended = [...baseTests, ...makeSyntheticTests([['zNew.spec.ts', 'Z1: new spec', 5]])];
    const p = buildDeterministicPartitionPlan(extended);
    assert.equal(p.ok, true);
    const v = verifyExecutionCoverage({
      discoveredTests: extended,
      plan: p.plan,
      groupRuns: makeGroupRunsFromPlan(p.plan, extended),
    });
    assert.equal(v.ok, true);
    assert.equal(v.totals.passed, 7);
  });

  check('ENG03-C10', 'Missing group execution JSON report fails with INCOMPLETE_EXECUTION_COVERAGE', () => {
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, { missingReportGroup: 'group-b' }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'INCOMPLETE_EXECUTION_COVERAGE');
  });

  check('ENG03-C11', 'Non-zero group exit code fails even if JSON reports passed', () => {
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, {
        metaOverridesByGroup: { 'group-a': { exitCode: 1 } },
      }),
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('non-zero code 1')));
  });

  check('ENG03-C12', 'Group killed by SIGTERM fails with INCOMPLETE_EXECUTION_COVERAGE', () => {
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, {
        metaOverridesByGroup: { 'group-c': { exitCode: null, signal: 'SIGTERM' } },
      }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'INCOMPLETE_EXECUTION_COVERAGE');
  });

  check('ENG03-C13', '1 test missing from execution results fails closed', () => {
    const runs = makeGroupRunsFromPlan(basePlan, baseTests);
    runs[0].report.suites[0].specs.pop();
    const res = verifyExecutionCoverage({ discoveredTests: baseTests, plan: basePlan, groupRuns: runs });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'INCOMPLETE_EXECUTION_COVERAGE');
  });

  check('ENG03-C14', '1 test executed twice across groups fails closed', () => {
    const dupTest = baseTests.find((t) => basePlan.groups[0].testIds.includes(t.id));
    const runs = makeGroupRunsFromPlan(basePlan, baseTests, {
      extraTestByGroup: { 'group-b': [dupTest] },
    });
    const res = verifyExecutionCoverage({ discoveredTests: baseTests, plan: basePlan, groupRuns: runs });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Duplicate test execution')));
  });

  check('ENG03-C15', '1 test executed in wrong group fails closed', () => {
    const t0 = baseTests.find((t) => basePlan.groups[0].testIds.includes(t.id));
    const t1 = baseTests.find((t) => basePlan.groups[1].testIds.includes(t.id));
    const swappedPlan = structuredClone(basePlan);
    swappedPlan.groups[0].testIds = swappedPlan.groups[0].testIds.map((id) => (id === t0.id ? t1.id : id));
    swappedPlan.groups[1].testIds = swappedPlan.groups[1].testIds.map((id) => (id === t1.id ? t0.id : id));
    const runs = makeGroupRunsFromPlan(basePlan, baseTests);
    const res = verifyExecutionCoverage({ discoveredTests: baseTests, plan: swappedPlan, groupRuns: runs });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('wrong group')));
  });

  check('ENG03-C16', 'Skipped test in discovery fails closed', () => {
    const ov = new Map([[baseTests[0].id, { expectedStatus: 'skipped', annotations: [{ type: 'skip' }] }]]);
    const res = extractDiscoveredTestsFromJsonReport(makeJsonReportFromTests(baseTests, { resultOverrides: ov }));
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('skip')));
  });

  check('ENG03-C17', 'Skipped test in execution fails closed', () => {
    const tid = basePlan.groups[0].testIds[0];
    const ov = new Map([[tid, { status: 'skipped' }]]);
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, {
        overridesByGroup: { 'group-a': { resultOverrides: ov } },
      }),
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Skipped test forbidden')));
  });

  check('ENG03-C18', 'fixme and only annotations in discovery fail closed', () => {
    const ov = new Map([
      [baseTests[0].id, { annotations: [{ type: 'fixme' }] }],
      [baseTests[1].id, { annotations: [{ type: 'only' }] }],
    ]);
    const res = extractDiscoveredTestsFromJsonReport(makeJsonReportFromTests(baseTests, { resultOverrides: ov }));
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('fixme')));
    assert.ok(res.errors.some((e) => e.includes('only')));
  });

  check('ENG03-C19', 'Interrupted and timedOut tests fail closed as INCOMPLETE_EXECUTION_COVERAGE', () => {
    const tidA = basePlan.groups[0].testIds[0];
    const tidB = basePlan.groups[1].testIds[0];
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, {
        overridesByGroup: {
          'group-a': { resultOverrides: new Map([[tidA, { status: 'interrupted' }]]) },
          'group-b': { resultOverrides: new Map([[tidB, { status: 'timedOut' }]]) },
        },
      }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'INCOMPLETE_EXECUTION_COVERAGE');
  });

  check('ENG03-C20', 'Retried/flaky test (2 attempts or retry>0) fails closed', () => {
    const tid = basePlan.groups[0].testIds[0];
    const ov = new Map([
      [
        tid,
        {
          outcomeStatus: 'flaky',
          results: [
            { status: 'failed', duration: 50, retry: 0 },
            { status: 'passed', duration: 60, retry: 1 },
          ],
        },
      ],
    ]);
    const res = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, {
        overridesByGroup: { 'group-a': { resultOverrides: ov } },
      }),
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('Retried/flaky')));
  });

  check('ENG03-C21', 'DB-contaminated spec file fails closed in mocked discovery', () => {
    const dbTests = [...baseTests, ...makeSyntheticTests([['liveDbPersistence.spec.ts', 'LIVE-DB-PW01', 1]])];
    const res = extractDiscoveredTestsFromJsonReport(makeJsonReportFromTests(dbTests));
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('DB-only spec file contaminated')));
  });

  check('ENG03-C22', 'Top-level report.errors fails closed in both discovery and execution', () => {
    const dRes = extractDiscoveredTestsFromJsonReport(
      makeJsonReportFromTests(baseTests, { errors: [{ message: 'syntax error' }] }),
    );
    assert.equal(dRes.ok, false);
    const eRes = verifyExecutionCoverage({
      discoveredTests: baseTests,
      plan: basePlan,
      groupRuns: makeGroupRunsFromPlan(basePlan, baseTests, {
        overridesByGroup: { 'group-a': { errors: [{ message: 'teardown error' }] } },
      }),
    });
    assert.equal(eRes.ok, false);
    assert.ok(eRes.errors.some((e) => e.includes('top-level error')));
  });

  check('ENG03-C23', 'U+203A delimiter preserves -> titles and rejects literal U+203A in titles', () => {
    assert.equal(
      formatTestListLine(baseTests[0]),
      'a.spec.ts \u203A A1: alpha -> beta [F01]',
    );
    assert.throws(() =>
      formatTestListLine({
        file: 'a.spec.ts',
        project: '',
        titlePath: ['bad \u203A title'],
      }),
    );
  });

  check('ENG03-C24', 'Config guards reject retries>0 and workers>1; indivisible files stay whole', () => {
    const badCfg = extractDiscoveredTestsFromJsonReport(
      makeJsonReportFromTests(baseTests, { configOverrides: { workers: 2, retries: 1 } }),
    );
    assert.equal(badCfg.ok, false);
    assert.ok(badCfg.errors.some((e) => e.includes('workers=2')));
    assert.ok(badCfg.errors.some((e) => e.includes('retries=1')));

    const bigSerialTests = makeSyntheticTests([
      ['serial.spec.ts', 'S1', 1],
      ['serial.spec.ts', 'S2', 2],
      ['serial.spec.ts', 'S3', 3],
      ['serial.spec.ts', 'S4', 4],
      ['serial.spec.ts', 'S5', 5],
      ['otherA.spec.ts', 'OA', 1],
      ['otherB.spec.ts', 'OB', 1],
    ]);
    const p = buildDeterministicPartitionPlan(bigSerialTests, {
      indivisibleFiles: new Set(['serial.spec.ts']),
    });
    assert.equal(p.ok, true);
    const serialGroups = p.plan.groups.filter((g) => g.files.includes('serial.spec.ts'));
    assert.equal(serialGroups.length, 1);
    assert.equal(serialGroups[0].fileCounts['serial.spec.ts'], 5);
  });

  check('ENG03-C25', 'Tampered test-list SHA-256 fails closed', () => {
    const runs = makeGroupRunsFromPlan(basePlan, baseTests);
    runs[0].actualTestListSha256 = sha256Hex('tampered');
    const res = verifyExecutionCoverage({ discoveredTests: baseTests, plan: basePlan, groupRuns: runs });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('SHA-256 tampered')));
  });

  check('ENG03-C26', 'Summary formatter redacts secrets and absolute host home paths', () => {
    const md = formatCoverageSummaryMarkdown({
      status: 'FAIL',
      totalDiscovered: 6,
      totals: { assigned: 6, executed: 5, passed: 5, durationMs: 1200 },
      groups: [],
      errors: ['Leak AIzaSy1234567890abcdef and /home/runner/work/secret.json and Bearer abc.def.ghi'],
    });
    assert.ok(!/AIzaSy|Bearer\s+abc|\/home\/runner/i.test(md));
    assert.ok(md.includes('[REDACTED]'));
    assert.ok(md.includes('[HOST_PATH]'));
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`ENG-03 PARTITION SELF-TEST SUMMARY: ${results.length - failed.length}/${results.length} passed`);
  for (const r of results) {
    console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.id}: ${r.label}${r.ok ? '' : ` — ${r.error}`}`);
  }
  return { ok: failed.length === 0, passed: results.length - failed.length, failed: failed.length, results };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  if (args.includes('--self-test')) return { mode: 'self-test', opts: {} };
  const command = args[0] || 'verify';
  const opts = {};
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '--manifest' && args[i + 1]) opts.manifest = args[++i];
    else if (a === '--summary-out' && args[i + 1]) opts.summaryOut = args[++i];
    else if (a === '--write-step-summary') opts.writeStepSummary = true;
    else throw new Error(`Unknown CLI argument: "${a}"`);
  }
  return { mode: command, opts };
}

function runVerifyCommand(opts) {
  const manifestRel = assertSafeRelativePath(
    opts.manifest || path.posix.join(DEFAULT_PARTITIONS_DIR, 'manifest.json'),
    'manifest path',
  );
  const manifestPath = path.resolve(manifestRel);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Partition manifest missing: "${manifestRel}"`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  const outcomeEnvByGroup = {
    'group-a': process.env.OUTCOME_GROUP_A || '',
    'group-b': process.env.OUTCOME_GROUP_B || '',
    'group-c': process.env.OUTCOME_GROUP_C || '',
  };

  const groupRuns = [];
  for (const group of manifest.groups || []) {
    if (!isValidGroupId(group.id)) {
      throw new Error(`Invalid group ID in manifest: "${group.id}"`);
    }
    const metaPath = path.resolve(assertSafeRelativePath(group.metaFile, 'group meta file'));
    const resultsPath = path.resolve(assertSafeRelativePath(group.resultsFile, 'group results file'));
    const testListPath = path.resolve(assertSafeRelativePath(group.testListFile, 'group test-list file'));

    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : null;
    const report = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath, 'utf8')) : null;
    const actualTestListSha256 = fs.existsSync(testListPath)
      ? sha256Hex(fs.readFileSync(testListPath, 'utf8'))
      : null;

    groupRuns.push({
      groupId: group.id,
      meta,
      report,
      actualTestListSha256,
      stepOutcome: outcomeEnvByGroup[group.id] || null,
    });
  }

  const verification = verifyExecutionCoverage({
    discoveredTests: manifest.discoveredTests || [],
    plan: manifest,
    groupRuns,
    expectedGroupIds: PARTITION_GROUP_IDS,
    excludedDbFiles: manifest.excludedDbFiles || [],
  });

  const markdown = formatCoverageSummaryMarkdown(verification);
  const summaryRel = assertSafeRelativePath(
    opts.summaryOut || path.posix.join(DEFAULT_PARTITIONS_DIR, 'summary.json'),
    'summary output path',
  );
  const summaryPath = path.resolve(summaryRel);
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
  fs.writeFileSync(
    summaryPath,
    `${JSON.stringify(
      {
        status: verification.status,
        ok: verification.ok,
        incompleteExecutionCoverage: verification.incompleteExecutionCoverage,
        totalDiscovered: verification.totalDiscovered,
        totals: verification.totals,
        groups: verification.groups,
        errors: verification.errors.map(sanitizeSummaryText),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  if (opts.writeStepSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${markdown}\n`, 'utf8');
  }

  console.log(markdown);
  if (!verification.ok) {
    console.error(`\nMOCKED PLAYWRIGHT EXACT-COVERAGE VERIFICATION FAILED (${verification.status})`);
    process.exit(1);
  }
  console.log(
    `\nMOCKED PLAYWRIGHT EXACT-COVERAGE VERIFICATION PASSED: ${verification.totals.passed}/${verification.totalDiscovered} executed once across ${verification.groups.length} groups.`,
  );
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  try {
    const { mode, opts } = parseCliArgs(process.argv);
    if (mode === 'self-test') {
      const res = runSelfTests();
      if (!res.ok) process.exit(1);
    } else if (mode === 'verify') {
      runVerifyCommand(opts);
    } else {
      throw new Error(`Unknown mode "${mode}". Expected "verify" or "--self-test".`);
    }
  } catch (err) {
    console.error(`PLAYWRIGHT COVERAGE VERIFIER ERROR: ${err.message}`);
    process.exit(1);
  }
}
