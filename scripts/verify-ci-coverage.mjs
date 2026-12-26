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
        name: '',
        continueOnError: false,
        ifCond: '',
        runLines: [],
      };
      const rest = trimmed.replace(/^-\s+/, '');
      if (rest.startsWith('name:')) {
        currentStep.name = rest.slice('name:'.length).trim();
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

    if (/^name:\s*/.test(trimmed)) {
      currentStep.name = trimmed.replace(/^name:\s*/, '').trim();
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

export function verifyCiCoverage({
  packageJson,
  ciVerificationSource,
  workflowYaml,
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
  return verifyCiCoverage({ packageJson, ciVerificationSource, workflowYaml });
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
    `CI COVERAGE VERIFICATION PASSED: ${result.checkedSuites.join(', ')} executed in package.json, local verify:ci, and hosted GitHub Actions (${result.verifyStepCount} verify steps inspected).`,
  );
}
