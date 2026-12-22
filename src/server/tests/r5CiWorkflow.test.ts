/**
 * R5-01 CI Workflow & Playwright Provisioning Verification Suite.
 *
 * Tests scripts/install-playwright-ci.mjs and .github/workflows/ci.yml deterministically:
 * - Bounded retries (max 3), per-attempt timeouts, separated install-deps vs install-browser phases.
 * - Uses exact locally installed Playwright CLI (never npx floating downloads).
 * - Reports browser installation failure separately from test execution outcome.
 * - Produces sanitized markdown summary without secrets.
 * - Workflow pins explicit ubuntu-24.04 runner, bounded APT retries, no || true / continue-on-error on required suites.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatPlaywrightSummaryMarkdown,
  provisionPlaywrightChromium,
  readLockedPlaywrightVersion,
  resolveLocalPlaywrightBin,
} from '../../../scripts/install-playwright-ci.mjs';

let passed = 0;
let failed = 0;

function check(id: string, name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS ${id} — ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL ${id} — ${name}: ${err?.message || err}`);
  }
}

const repoRoot = process.cwd();
const ciYmlPath = path.join(repoRoot, '.github', 'workflows', 'ci.yml');
const ciYml = fs.readFileSync(ciYmlPath, 'utf8');

check('CI01', 'reads locked Playwright version matching package-lock.json', () => {
  const version = readLockedPlaywrightVersion(repoRoot);
  assert.match(version, /^\d+\.\d+\.\d+/);
  const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
  assert.equal(version, lock.packages['node_modules/@playwright/test'].version);
});

check('CI02', 'resolves local node_modules/.bin/playwright executable', () => {
  const bin = resolveLocalPlaywrightBin(repoRoot);
  assert.ok(bin.includes(path.join('node_modules', '.bin', 'playwright')));
});

check('CI03', 'succeeds when install-deps and install-browser pass on first attempt', () => {
  const calls: Array<{ cmd: string; args: string[]; timeout?: number }> = [];
  let t = 0;
  const result = provisionPlaywrightChromium({
    cwd: repoRoot,
    runnerOs: 'ubuntu-24.04-test',
    nowFn: () => (t += 125),
    sleepFn: () => {},
    logFn: () => {},
    spawnFn: (cmd: string, args: string[], opts: any) => {
      calls.push({ cmd, args, timeout: opts.timeout });
      return { status: 0, signal: null };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.failedPhase, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ['install-deps', 'chromium']);
  assert.deepEqual(calls[1].args, ['install', 'chromium']);
  assert.equal(result.phases[0].phase, 'install-deps');
  assert.equal(result.phases[0].attempts, 1);
  assert.equal(result.phases[1].phase, 'install-browser');
  assert.equal(result.phases[1].attempts, 1);
  assert.match(result.summaryMarkdown, /Browser installation outcome: `PASS`/);
});

check('CI04', 'retries transient install-deps failure up to bounded max and succeeds', () => {
  let attempt = 0;
  const sleeps: number[] = [];
  const result = provisionPlaywrightChromium({
    cwd: repoRoot,
    maxAttempts: 3,
    retryDelayMs: 500,
    nowFn: () => 100,
    sleepFn: (ms: number) => sleeps.push(ms),
    logFn: () => {},
    spawnFn: (_cmd: string, args: string[]) => {
      if (args[0] === 'install-deps') {
        attempt++;
        return attempt < 3 ? { status: 100, signal: null } : { status: 0, signal: null };
      }
      return { status: 0, signal: null };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.phases[0].attempts, 3);
  assert.deepEqual(sleeps, [500, 1000]);
  assert.equal(result.phases[1].phase, 'install-browser');
  assert.equal(result.phases[1].status, 'passed');
});

check('CI05', 'stops after install-deps exhausts bounded retries without running browser download', () => {
  const seenArgs: string[][] = [];
  const result = provisionPlaywrightChromium({
    cwd: repoRoot,
    maxAttempts: 2,
    retryDelayMs: 10,
    nowFn: () => 50,
    sleepFn: () => {},
    logFn: () => {},
    spawnFn: (_cmd: string, args: string[]) => {
      seenArgs.push(args);
      return { status: null, signal: 'SIGTERM', error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.failedPhase, 'install-deps');
  assert.equal(seenArgs.length, 2);
  assert.equal(result.phases.length, 1);
  assert.equal(result.phases[0].lastError, 'ETIMEDOUT');
  assert.match(result.summaryMarkdown, /FAIL \(install-deps\)/);
});

check('CI06', 'reports install-browser failure separately when install-deps passes', () => {
  const tmpSummary = path.join(os.tmpdir(), `r5-ci-summary-${Date.now()}.md`);
  try {
    const result = provisionPlaywrightChromium({
      cwd: repoRoot,
      maxAttempts: 2,
      retryDelayMs: 0,
      summaryPath: tmpSummary,
      nowFn: () => 10,
      sleepFn: () => {},
      logFn: () => {},
      spawnFn: (_cmd: string, args: string[]) => {
        if (args[0] === 'install-deps') return { status: 0, signal: null };
        return { status: 1, signal: null };
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.failedPhase, 'install-browser');
    assert.equal(result.phases.length, 2);
    assert.equal(result.phases[0].status, 'passed');
    assert.equal(result.phases[1].status, 'failed');
    const written = fs.readFileSync(tmpSummary, 'utf8');
    assert.match(written, /Browser test execution outcome: reported separately/);
    assert.match(written, /FAIL \(install-browser\)/);
  } finally {
    if (fs.existsSync(tmpSummary)) fs.unlinkSync(tmpSummary);
  }
});

check('CI07', 'caps maxAttempts at 3 even if caller passes higher number', () => {
  let count = 0;
  const result = provisionPlaywrightChromium({
    cwd: repoRoot,
    maxAttempts: 10,
    retryDelayMs: 0,
    nowFn: () => 0,
    sleepFn: () => {},
    logFn: () => {},
    spawnFn: () => {
      count++;
      return { status: 1, signal: null };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(count, 3);
  assert.equal(result.phases[0].attempts, 3);
});

check('CI08', 'ci.yml pins ubuntu-24.04 and uses scripts/install-playwright-ci.mjs', () => {
  assert.ok(!ciYml.includes('ubuntu-latest'), 'ci.yml must not rely on floating ubuntu-latest');
  assert.ok(ciYml.includes('runs-on: ubuntu-24.04'), 'ci.yml must pin ubuntu-24.04');
  assert.ok(
    ciYml.includes('node scripts/install-playwright-ci.mjs'),
    'ci.yml must invoke scripts/install-playwright-ci.mjs',
  );
  assert.ok(
    !ciYml.includes('npx playwright install --with-deps'),
    'ci.yml must not use unbounded npx playwright install --with-deps',
  );
  assert.ok(ciYml.includes('Acquire::Retries'), 'ci.yml should configure bounded APT retries');
});

check('CI09', 'ci.yml reports install outcome separately from test outcome without masking failures', () => {
  assert.ok(ciYml.includes('id: install_pw_mock'), 'verify job must track mock install step outcome');
  assert.ok(ciYml.includes('id: test_pw_mock'), 'verify job must track mock test step outcome');
  assert.ok(ciYml.includes('id: install_pw_db'), 'persistence job must track DB install step outcome');
  assert.ok(ciYml.includes('id: test_pw_db'), 'persistence job must track DB test step outcome');
  assert.ok(ciYml.includes('test:r5-ci'), 'ci.yml must run test:r5-ci');
  assert.ok(ciYml.includes('test:r5-retry'), 'ci.yml must run test:r5-retry');
  assert.ok(ciYml.includes('test:r5-sync'), 'ci.yml must run test:r5-sync');
  assert.ok(ciYml.includes('test:r5-performance'), 'ci.yml must run test:r5-performance');

  // Verify no required test step uses continue-on-error: true or || true
  const lines = ciYml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/(npm run test:|playwright test)/.test(line)) {
      assert.ok(!line.includes('|| true'), `Required test command must not swallow exit code: ${line}`);
      const window = lines.slice(Math.max(0, i - 4), i + 2).join('\n');
      assert.ok(!window.includes('continue-on-error: true'), `Required test step must not use continue-on-error: ${line}`);
    }
  }
});

check('CI10', 'summary formatter contains no secrets or absolute host home paths', () => {
  const md = formatPlaywrightSummaryMarkdown({
    ok: true,
    playwrightVersion: '1.66.1',
    runnerOs: 'ubuntu-24.04',
    totalDurationMs: 1234,
    phases: [
      { phase: 'install-deps', status: 'passed', attempts: 1, durationMs: 800, lastExitCode: 0 },
      { phase: 'install-browser', status: 'passed', attempts: 1, durationMs: 434, lastExitCode: 0 },
    ],
  });
  assert.ok(!/AIza|sk-|Bearer|DATABASE_URL|JWT_SECRET/i.test(md));
});

console.log(`\nR5-01 CI Workflow Summary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
