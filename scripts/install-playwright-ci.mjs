/**
 * R5-01: Reliable, lockfile-controlled Playwright Chromium CI installer.
 *
 * - Uses ONLY the locally installed ./node_modules/.bin/playwright CLI (never downloads arbitrary versions).
 * - Separates OS dependency provisioning (`install-deps chromium`) from browser download (`install chromium`).
 * - Applies bounded retries (max 3 attempts) with per-attempt timeouts for transient network/APT mirror failures.
 * - Never masks failures (no `|| true`, no `continue-on-error`, no skipped suites).
 * - Writes sanitized timing/attempt telemetry to $GITHUB_STEP_SUMMARY when running in GitHub Actions.
 */

import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function readLockedPlaywrightVersion(cwd = process.cwd()) {
  const lockPath = path.join(cwd, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const version =
      lock?.packages?.['node_modules/@playwright/test']?.version ||
      lock?.packages?.['node_modules/playwright']?.version;
    if (typeof version === 'string' && version.trim()) {
      return version.trim();
    }
  }
  const pkgPath = path.join(cwd, 'node_modules', '@playwright', 'test', 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  }
  return 'unknown';
}

export function resolveLocalPlaywrightBin(cwd = process.cwd()) {
  const binName = process.platform === 'win32' ? 'playwright.cmd' : 'playwright';
  return path.join(cwd, 'node_modules', '.bin', binName);
}

function defaultSleepSync(ms) {
  if (ms <= 0) return;
  const end = Date.now() + ms;
  const buf = new SharedArrayBuffer(4);
  const view = new Int32Array(buf);
  while (Date.now() < end) {
    Atomics.wait(view, 0, 0, Math.min(250, Math.max(1, end - Date.now())));
  }
}

export function formatPlaywrightSummaryMarkdown(result) {
  const lines = [
    '### Playwright Browser Provisioning Summary (R5-01)',
    `- Playwright version (locked): \`${result.playwrightVersion}\``,
    `- Runner OS: \`${result.runnerOs}\``,
    `- Total install duration: \`${result.totalDurationMs} ms\``,
    `- Browser installation outcome: \`${result.ok ? 'PASS' : `FAIL (${result.failedPhase || 'unknown'})`}\``,
  ];
  for (const phase of result.phases) {
    lines.push(
      `- Phase \`${phase.phase}\`: status=\`${phase.status}\`, attempts=\`${phase.attempts}\`, duration=\`${phase.durationMs} ms\`, lastExitCode=\`${phase.lastExitCode ?? 'null'}\`${phase.lastError ? `, lastError=\`${phase.lastError}\`` : ''}`
    );
  }
  lines.push('- Browser test execution outcome: reported separately by the test step.');
  return `${lines.join('\n')}\n`;
}

function runBoundedPhase(phase, bin, args, opts) {
  const phaseStart = opts.nowFn();
  let attempts = 0;
  let lastExitCode = null;
  let lastError;

  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    attempts = attempt;
    opts.logFn(
      `[PLAYWRIGHT-CI] Phase=${phase} attempt ${attempt}/${opts.maxAttempts} (timeout=${opts.timeoutMs}ms)...`
    );
    const outcome = opts.spawnFn(bin, args, {
      cwd: opts.cwd,
      env: opts.env,
      timeout: opts.timeoutMs,
      stdio: 'inherit',
    });

    if (!outcome.error && outcome.status === 0) {
      return {
        phase,
        status: 'passed',
        attempts,
        durationMs: Math.max(0, Math.round(opts.nowFn() - phaseStart)),
        lastExitCode: 0,
      };
    }

    lastExitCode = outcome.status ?? null;
    if (outcome.error) {
      const code = outcome.error.code;
      lastError = code ? String(code) : outcome.error.name || 'SPAWN_ERROR';
    } else if (outcome.signal) {
      lastError = `TERMINATED_BY_${outcome.signal}`;
    } else {
      lastError = `EXIT_${outcome.status ?? 'UNKNOWN'}`;
    }
    opts.logFn(
      `[PLAYWRIGHT-CI] Phase=${phase} attempt ${attempt}/${opts.maxAttempts} failed (${lastError}).`
    );

    if (attempt < opts.maxAttempts) {
      const backoffMs = opts.retryDelayMs * attempt;
      opts.logFn(`[PLAYWRIGHT-CI] Waiting ${backoffMs}ms before retry...`);
      opts.sleepFn(backoffMs);
    }
  }

  return {
    phase,
    status: 'failed',
    attempts,
    durationMs: Math.max(0, Math.round(opts.nowFn() - phaseStart)),
    lastExitCode,
    lastError,
  };
}

function appendSummary(summaryPath, markdown) {
  const target = summaryPath || process.env.GITHUB_STEP_SUMMARY;
  if (!target) return;
  try {
    fs.appendFileSync(target, markdown, 'utf8');
  } catch {
    // Do not mask provisioning outcome if summary file is unavailable
  }
}

export function provisionPlaywrightChromium(options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxAttempts = Math.min(3, Math.max(1, options.maxAttempts ?? 3));
  const depsAttemptTimeoutMs = options.depsAttemptTimeoutMs ?? 180_000;
  const browserAttemptTimeoutMs = options.browserAttemptTimeoutMs ?? 180_000;
  const retryDelayMs = options.retryDelayMs ?? 10_000;
  const nowFn = options.nowFn || (() => Date.now());
  const sleepFn = options.sleepFn || defaultSleepSync;
  const logFn = options.logFn || ((line) => console.log(line));
  const spawnFn =
    options.spawnFn ||
    ((cmd, args, spawnOpts) => {
      const r = cp.spawnSync(cmd, args, {
        cwd: spawnOpts.cwd,
        env: spawnOpts.env,
        timeout: spawnOpts.timeout,
        stdio: spawnOpts.stdio,
        shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
      });
      return { status: r.status, signal: r.signal, error: r.error };
    });

  const playwrightVersion = readLockedPlaywrightVersion(cwd);
  const runnerOs =
    options.runnerOs ||
    options.runnerLabel ||
    `${process.platform} ${os.release()} (${process.arch})`;
  const playwrightBin = resolveLocalPlaywrightBin(cwd);
  const startedAt = nowFn();
  const phases = [];

  if (!fs.existsSync(playwrightBin) && !options.spawnFn) {
    phases.push({
      phase: 'install-deps',
      status: 'failed',
      attempts: 0,
      durationMs: 0,
      lastExitCode: 127,
      lastError: 'LOCAL_PLAYWRIGHT_CLI_MISSING',
    });
    const partial = {
      ok: false,
      playwrightVersion,
      runnerOs,
      totalDurationMs: Math.max(0, Math.round(nowFn() - startedAt)),
      phases,
      failedPhase: 'install-deps',
    };
    const summaryMarkdown = formatPlaywrightSummaryMarkdown(partial);
    appendSummary(options.summaryPath, summaryMarkdown);
    return { ...partial, summaryMarkdown };
  }

  const baseEnv = {
    ...process.env,
    DEBIAN_FRONTEND: 'noninteractive',
    PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: '60000',
  };

  // Phase 1: OS dependencies (separate from browser binary so APT stalls are isolated and retried)
  const depsResult = runBoundedPhase(
    'install-deps',
    playwrightBin,
    ['install-deps', 'chromium'],
    {
      cwd,
      env: baseEnv,
      maxAttempts,
      timeoutMs: depsAttemptTimeoutMs,
      retryDelayMs,
      spawnFn,
      sleepFn,
      nowFn,
      logFn,
    }
  );
  phases.push(depsResult);

  if (depsResult.status === 'passed') {
    // Phase 2: Chromium binary only (uses exact locked version from package-lock.json)
    const browserResult = runBoundedPhase(
      'install-browser',
      playwrightBin,
      ['install', 'chromium'],
      {
        cwd,
        env: baseEnv,
        maxAttempts,
        timeoutMs: browserAttemptTimeoutMs,
        retryDelayMs,
        spawnFn,
        sleepFn,
        nowFn,
        logFn,
      }
    );
    phases.push(browserResult);
  }

  const failedPhase = phases.find((p) => p.status === 'failed')?.phase;
  const partial = {
    ok: !failedPhase,
    playwrightVersion,
    runnerOs,
    totalDurationMs: Math.max(0, Math.round(nowFn() - startedAt)),
    phases,
    ...(failedPhase ? { failedPhase } : {}),
  };
  const summaryMarkdown = formatPlaywrightSummaryMarkdown(partial);
  appendSummary(options.summaryPath, summaryMarkdown);

  return { ...partial, summaryMarkdown };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const result = provisionPlaywrightChromium({
    runnerLabel: process.env.RUNNER_OS
      ? `${process.env.RUNNER_OS} / ${process.env.RUNNER_IMAGE_OS || os.release()} (${process.arch})`
      : undefined,
  });
  console.log(result.summaryMarkdown);
  if (!result.ok) {
    console.error(
      `[PLAYWRIGHT-CI] INSTALLATION FAILED in phase "${result.failedPhase}" (separate from application test regressions).`
    );
    process.exit(1);
  }
}
