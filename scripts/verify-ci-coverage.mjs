import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_REQUIRED_CI_SUITES = [
  {
    id: 'R7.4',
    packageScripts: ['test:r7-4', 'test:batch-a-r7-4'],
    localCiScripts: ['test:r7-4'],
    hostedCiScripts: ['test:batch-a-r7-4'],
  },
  {
    id: 'R7.5',
    packageScripts: ['test:r7-5', 'test:batch-a-r7-5'],
    localCiScripts: ['test:r7-5'],
    hostedCiScripts: ['test:batch-a-r7-5'],
  },
  {
    id: 'PROVIDER_KEY_VALIDATION',
    packageScripts: ['test:provider-key-validation'],
    localCiScripts: ['test:provider-key-validation'],
    hostedCiScripts: ['test:provider-key-validation'],
  },
  {
    id: 'BRAIN_LEARNING_SYNC',
    packageScripts: ['test:brain-learning-sync'],
    localCiScripts: ['test:brain-learning-sync'],
    hostedCiScripts: ['test:brain-learning-sync'],
  },
  {
    id: 'PRC02_RELIABILITY',
    packageScripts: ['test:prc02-reliability'],
    localCiScripts: ['test:prc02-reliability'],
    hostedCiScripts: ['test:prc02-reliability'],
    hostedJobName: 'verify',
  },
  {
    id: 'PRC02_PG',
    packageScripts: ['test:prc02-pg'],
    localCiScripts: [],
    hostedCiScripts: ['test:prc02-pg'],
    hostedJobName: 'persistence-integration',
  },
];

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/**
 * Extracts executable step objects from the specified GitHub Actions job without
 * external YAML dependencies. Explicitly ignores comments, echo commands, and
 * GITHUB_STEP_SUMMARY blocks so summary-only text can NEVER satisfy coverage.
 */
export function extractWorkflowJobSteps(workflowYaml, jobName = 'verify') {
  const lines = workflowYaml.split(/\r?\n/);
  const steps = [];
  let inJobs = false;
  let inTargetJob = false;
  let targetJobIndent = -1;
  let inSteps = false;
  let stepsIndent = -1;
  let currentStep = null;
  let inRunBlock = false;
  let runBlockIndent = -1;

  const flushStep = () => {
    if (currentStep) {
      steps.push(currentStep);
      currentStep = null;
    }
    inRunBlock = false;
    runBlockIndent = -1;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0 && /^jobs:\s*$/.test(trimmed)) {
      inJobs = true;
      continue;
    }
    if (inJobs && indent === 0 && /^[a-zA-Z0-9_-]+:/.test(trimmed)) {
      flushStep();
      inJobs = false;
      inTargetJob = false;
      inSteps = false;
      continue;
    }
    if (!inJobs) continue;

    if (!inTargetJob && indent === 2 && new RegExp(`^${jobName}:\\s*$`).test(trimmed)) {
      inTargetJob = true;
      targetJobIndent = indent;
      continue;
    }
    if (inTargetJob && indent <= targetJobIndent && /^[a-zA-Z0-9_-]+:/.test(trimmed)) {
      flushStep();
      inTargetJob = false;
      inSteps = false;
      continue;
    }
    if (!inTargetJob) continue;

    if (inSteps && inRunBlock) {
      if (indent > runBlockIndent) {
        currentStep.runLines.push(trimmed);
        continue;
      }
      inRunBlock = false;
      runBlockIndent = -1;
    }

    if (indent === targetJobIndent + 2 && /^steps:\s*$/.test(trimmed)) {
      inSteps = true;
      stepsIndent = indent;
      continue;
    }
    if (inSteps && indent <= stepsIndent && /^[a-zA-Z0-9_-]+:/.test(trimmed)) {
      flushStep();
      inSteps = false;
      continue;
    }
    if (!inSteps) continue;

    const isStepStart = indent === stepsIndent + 2 && /^-\s+/.test(trimmed);
    if (isStepStart) {
      flushStep();
      currentStep = {
        id: '',
        name: '',
        timeoutMinutes: null,
        continueOnError: false,
        ifCond: '',
        runLines: [],
      };
      const rest = trimmed.replace(/^-\s+/, '');
      if (rest.startsWith('name:')) {
        currentStep.name = rest.slice('name:'.length).trim();
      } else if (rest.startsWith('id:')) {
        currentStep.id = rest.slice('id:'.length).trim();
      } else if (rest.startsWith('run:')) {
        const runVal = rest.slice('run:'.length).trim();
        if (/^[|>][+-]?$/.test(runVal)) {
          inRunBlock = true;
          runBlockIndent = indent;
        } else if (runVal) {
          currentStep.runLines.push(runVal);
        }
      }
      continue;
    }

    if (!currentStep) continue;

    if (/^id:\s*/.test(trimmed)) {
      currentStep.id = trimmed.replace(/^id:\s*/, '').trim();
    } else if (/^name:\s*/.test(trimmed)) {
      currentStep.name = trimmed.replace(/^name:\s*/, '').trim();
    } else if (/^timeout-minutes:\s*/.test(trimmed)) {
      const parsedTimeout = Number(trimmed.replace(/^timeout-minutes:\s*/, '').trim());
      currentStep.timeoutMinutes = Number.isFinite(parsedTimeout) ? parsedTimeout : null;
    } else if (/^continue-on-error:\s*true\b/i.test(trimmed)) {
      currentStep.continueOnError = true;
    } else if (/^if:\s*/.test(trimmed)) {
      currentStep.ifCond = trimmed.replace(/^if:\s*/, '').trim();
    } else if (/^run:\s*/.test(trimmed)) {
      const runVal = trimmed.slice('run:'.length).trim();
      if (/^[|>][+-]?$/.test(runVal)) {
        inRunBlock = true;
        runBlockIndent = indent;
      } else if (runVal) {
        currentStep.runLines.push(runVal);
      }
    }
  }
  flushStep();
  return steps;
}

function isExecutableNpmRunLine(line, scriptName) {
  const withoutInlineComment = line.replace(/\s+#.*$/, '').trim();
  if (!withoutInlineComment) return false;
  // Never count summary echo / printf / GITHUB_STEP_SUMMARY output lines as execution
  if (/^(echo|printf)\b/.test(withoutInlineComment)) return false;
  if (withoutInlineComment.includes('GITHUB_STEP_SUMMARY')) return false;
  // Reject shell-swallowed executions (`|| true`)
  if (/\|\|\s*true\b/.test(withoutInlineComment)) return false;
  const escaped = scriptName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|&&\\s*|;\\s*)npm\\s+run\\s+${escaped}(\\s|$)`).test(withoutInlineComment);
}

function isBypassIfCondition(ifCond) {
  if (!ifCond) return false;
  const normalized = ifCond.trim().toLowerCase();
  if (normalized === 'false' || normalized === '${{ false }}') return true;
  if (normalized.includes('.git')) return true;
  return false;
}

function isExecutableCommandLine(line, commandPattern) {
  const withoutInlineComment = line.replace(/\s+#.*$/, '').trim();
  if (!withoutInlineComment) return false;
  if (/^(echo|printf)\b/.test(withoutInlineComment)) return false;
  if (withoutInlineComment.includes('GITHUB_STEP_SUMMARY')) return false;
  if (/\|\|\s*true\b/.test(withoutInlineComment)) return false;
  return commandPattern.test(withoutInlineComment);
}

export function verifyMockedPlaywrightPartitioning({
  workflowYaml,
  playwrightConfigSource = '',
  jobName = 'verify',
  maxStepTimeoutMinutes = 5,
}) {
  const errors = [];
  const steps = extractWorkflowJobSteps(workflowYaml || '', jobName);
  const summaryIndex = steps.findIndex((step) =>
    step.runLines.some((line) => line.includes('GITHUB_STEP_SUMMARY')),
  );

  const requiredSpecs = [
    {
      id: 'ENG03_SELF_TEST',
      stepId: null,
      pattern: /(^|&&\s*|;\s*)node\s+scripts\/verify-playwright-ci-partitions\.mjs\s+--self-test(\s|$)/,
      requireTimeout: true,
    },
    {
      id: 'PW_MOCK_PLAN',
      stepId: 'plan_pw_mock',
      pattern: /(^|&&\s*|;\s*)node\s+scripts\/playwright-ci-partitions\.mjs\s+plan(\s|$)/,
      requireTimeout: true,
    },
    {
      id: 'PW_MOCK_GROUP_A',
      stepId: 'test_pw_mock_a',
      pattern: /(^|&&\s*|;\s*)node\s+scripts\/playwright-ci-partitions\.mjs\s+run\s+--group\s+group-a(\s|$)/,
      requireTimeout: true,
    },
    {
      id: 'PW_MOCK_GROUP_B',
      stepId: 'test_pw_mock_b',
      pattern: /(^|&&\s*|;\s*)node\s+scripts\/playwright-ci-partitions\.mjs\s+run\s+--group\s+group-b(\s|$)/,
      requireTimeout: true,
    },
    {
      id: 'PW_MOCK_GROUP_C',
      stepId: 'test_pw_mock_c',
      pattern: /(^|&&\s*|;\s*)node\s+scripts\/playwright-ci-partitions\.mjs\s+run\s+--group\s+group-c(\s|$)/,
      requireTimeout: true,
    },
    {
      id: 'PW_MOCK_VERIFY',
      stepId: 'test_pw_mock',
      pattern: /(^|&&\s*|;\s*)node\s+scripts\/verify-playwright-ci-partitions\.mjs\s+verify(\s|$)/,
      requireTimeout: true,
    },
  ];

  const foundIndices = new Map();
  for (const spec of requiredSpecs) {
    const matchIndex = steps.findIndex((step) => {
      if (step.runLines.some((line) => line.includes('GITHUB_STEP_SUMMARY'))) return false;
      if (spec.stepId && step.id !== spec.stepId) return false;
      return step.runLines.some((line) => isExecutableCommandLine(line, spec.pattern));
    });
    if (matchIndex === -1) {
      errors.push(
        `[${spec.id}] Missing executable step${spec.stepId ? ` (id: ${spec.stepId})` : ''} in job "${jobName}"`,
      );
      continue;
    }
    foundIndices.set(spec.id, matchIndex);
    const step = steps[matchIndex];
    if (step.continueOnError) {
      errors.push(`[${spec.id}] Step "${step.name}" must NOT set continue-on-error: true`);
    }
    if (isBypassIfCondition(step.ifCond)) {
      errors.push(`[${spec.id}] Step "${step.name}" has disallowed bypass condition: "${step.ifCond}"`);
    }
    if (step.runLines.some((line) => /--pass-with-no-tests\b/.test(line))) {
      errors.push(`[${spec.id}] Step "${step.name}" must NOT use --pass-with-no-tests`);
    }
    if (step.runLines.some((line) => /\|\|\s*true\b/.test(line))) {
      errors.push(`[${spec.id}] Step "${step.name}" must NOT swallow errors with || true`);
    }
    if (spec.requireTimeout) {
      if (step.timeoutMinutes === null || step.timeoutMinutes <= 0) {
        errors.push(`[${spec.id}] Step "${step.name}" must declare a bounded timeout-minutes`);
      } else if (step.timeoutMinutes > maxStepTimeoutMinutes) {
        errors.push(
          `[${spec.id}] Step "${step.name}" timeout-minutes=${step.timeoutMinutes} exceeds max ${maxStepTimeoutMinutes}`,
        );
      }
    }
    if (summaryIndex !== -1 && matchIndex > summaryIndex) {
      errors.push(`[${spec.id}] Step "${step.name}" executes AFTER the CI summary step`);
    }
  }

  // Enforce strict execution ordering: plan < group-a < group-b < group-c < verify
  const orderIds = ['PW_MOCK_PLAN', 'PW_MOCK_GROUP_A', 'PW_MOCK_GROUP_B', 'PW_MOCK_GROUP_C', 'PW_MOCK_VERIFY'];
  for (let i = 0; i < orderIds.length - 1; i++) {
    const a = foundIndices.get(orderIds[i]);
    const b = foundIndices.get(orderIds[i + 1]);
    if (typeof a === 'number' && typeof b === 'number' && a >= b) {
      errors.push(`[ENG03_ORDER] Step ${orderIds[i]} must precede ${orderIds[i + 1]}`);
    }
  }

  // Ensure verify job does not still run unpartitioned `npx playwright test`
  for (const step of steps) {
    if (step.runLines.some((line) => line.includes('GITHUB_STEP_SUMMARY'))) continue;
    for (const line of step.runLines) {
      const clean = line.replace(/\s+#.*$/, '').trim();
      if (/^(echo|printf)\b/.test(clean)) continue;
      if (/\b(?:npx\s+)?playwright\s+test\b/.test(clean)) {
        errors.push(
          `[ENG03_UNPARTITIONED] Step "${step.name}" still invokes raw playwright test directly instead of partitioned helper`,
        );
      }
    }
  }

  if (playwrightConfigSource) {
    const strippedCfg = stripJsComments(playwrightConfigSource);
    if (!/\bretries\s*:\s*0\b/.test(strippedCfg)) {
      errors.push('[ENG03_CONFIG] playwright.config.ts must preserve retries: 0');
    }
    if (!/\bworkers\s*:\s*1\b/.test(strippedCfg)) {
      errors.push('[ENG03_CONFIG] playwright.config.ts must preserve workers: 1');
    }
  }

  return { ok: errors.length === 0, errors };
}

export function verifyCiCoverage({
  packageJson,
  ciVerificationSource,
  workflowYaml,
  playwrightConfigSource = '',
  requiredSuites = DEFAULT_REQUIRED_CI_SUITES,
  jobName = 'verify',
}) {
  const errors = [];
  const scripts = packageJson?.scripts || {};
  const strippedLocalCi = stripJsComments(ciVerificationSource || '');
  const stepsByJobCache = new Map();
  const getJobSteps = (targetJob) => {
    if (!stepsByJobCache.has(targetJob)) {
      const steps = extractWorkflowJobSteps(workflowYaml || '', targetJob);
      const summaryIndex = steps.findIndex((step) =>
        step.runLines.some((line) => line.includes('GITHUB_STEP_SUMMARY')),
      );
      stepsByJobCache.set(targetJob, { steps, summaryIndex });
    }
    return stepsByJobCache.get(targetJob);
  };
  const { steps: verifySteps } = getJobSteps(jobName);

  for (const suite of requiredSuites) {
    // 1. Check package.json scripts
    for (const pkgScript of suite.packageScripts) {
      if (typeof scripts[pkgScript] !== 'string' || scripts[pkgScript].trim().length === 0) {
        errors.push(`[${suite.id}] Missing package.json script: "${pkgScript}"`);
      }
    }

    // 2. Check local npm run verify:ci execution
    for (const localScript of suite.localCiScripts) {
      const escaped = localScript.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const localRunRe = new RegExp(`runStep\\s*\\([\\s\\S]{0,240}?['"]run['"]\\s*,\\s*['"]${escaped}['"]`);
      if (!localRunRe.test(strippedLocalCi)) {
        errors.push(`[${suite.id}] Script "${localScript}" is NOT executed by scripts/run-ci-verification.mjs`);
      }
    }

    // 3. Check hosted GitHub Actions execution (before summary, non-bypassed, non-continue-on-error)
    const targetJobName = suite.hostedJobName || jobName;
    const { steps: targetSteps, summaryIndex: targetSummaryIndex } = getJobSteps(targetJobName);
    for (const hostedScript of suite.hostedCiScripts) {
      const matchIndex = targetSteps.findIndex((step) => {
        if (step.runLines.some((line) => line.includes('GITHUB_STEP_SUMMARY'))) return false;
        return step.runLines.some((line) => isExecutableNpmRunLine(line, hostedScript));
      });
      if (matchIndex === -1) {
        errors.push(
          `[${suite.id}] Script "${hostedScript}" has NO executable run step in .github/workflows/ci.yml job "${targetJobName}" (comments/echo/summary text do not count)`,
        );
        continue;
      }
      const step = targetSteps[matchIndex];
      if (step.continueOnError) {
        errors.push(`[${suite.id}] Hosted step "${step.name}" running "${hostedScript}" must NOT set continue-on-error: true`);
      }
      if (isBypassIfCondition(step.ifCond)) {
        errors.push(`[${suite.id}] Hosted step "${step.name}" running "${hostedScript}" has disallowed bypass condition: "${step.ifCond}"`);
      }
      if (targetSummaryIndex !== -1 && matchIndex > targetSummaryIndex) {
        errors.push(`[${suite.id}] Hosted step "${step.name}" running "${hostedScript}" executes AFTER the CI summary step`);
      }
    }
  }

  const partitionCheck = verifyMockedPlaywrightPartitioning({
    workflowYaml,
    playwrightConfigSource,
    jobName,
  });
  if (!partitionCheck.ok) {
    errors.push(...partitionCheck.errors);
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedSuites: requiredSuites.map((s) => s.id),
    verifyStepCount: verifySteps.length,
  };
}

export function verifyRepoCiCoverage(repoRoot = process.cwd()) {
  const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const ciVerificationSource = fs.readFileSync(path.join(repoRoot, 'scripts/run-ci-verification.mjs'), 'utf8');
  const workflowYaml = fs.readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  const playwrightConfigPath = path.join(repoRoot, 'playwright.config.ts');
  const playwrightConfigSource = fs.existsSync(playwrightConfigPath)
    ? fs.readFileSync(playwrightConfigPath, 'utf8')
    : '';
  return verifyCiCoverage({
    packageJson,
    ciVerificationSource,
    workflowYaml,
    playwrightConfigSource,
  });
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const result = verifyRepoCiCoverage();
  if (!result.ok) {
    console.error('CI COVERAGE VERIFICATION FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `CI COVERAGE VERIFICATION PASSED: ${result.checkedSuites.join(', ')} + partitioned mocked Playwright executed in package.json, local verify:ci, and hosted GitHub Actions (${result.verifyStepCount} verify steps inspected).`,
  );
}
