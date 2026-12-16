import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function isValidVulnCount(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function evaluateNpmAuditResult({ status = 1, stdout = '', stderr = '', error = undefined } = {}) {
  if (error) {
    const msg = String(error.message || error);
    return {
      statusLabel: 'AUDIT_UNAVAILABLE',
      ok: false,
      vulnerabilities: null,
      reason: `npm audit process error: ${msg}`,
    };
  }

  const rawOut = typeof stdout === 'string' ? stdout.trim() : '';
  const rawErr = typeof stderr === 'string' ? stderr.trim() : '';

  if (!rawOut) {
    const combined = rawErr.toLowerCase();
    const isNetworkOrLock =
      combined.includes('enotfound') ||
      combined.includes('eai_again') ||
      combined.includes('network') ||
      combined.includes('etimedout') ||
      combined.includes('enolock');
    return {
      statusLabel: isNetworkOrLock ? 'AUDIT_UNAVAILABLE' : 'AUDIT_FAILED',
      ok: false,
      vulnerabilities: null,
      reason: rawErr || `npm audit exited with status ${status} and produced no JSON output`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawOut);
  } catch {
    return {
      statusLabel: 'AUDIT_FAILED',
      ok: false,
      vulnerabilities: null,
      reason: `npm audit returned malformed JSON (exit status ${status})`,
    };
  }

  if (parsed?.error) {
    const code = String(parsed.error.code || '');
    const isUnavailable =
      code === 'ENOTFOUND' ||
      code === 'EAI_AGAIN' ||
      code === 'ETIMEDOUT' ||
      code === 'ECONNRESET' ||
      code === 'ENOLOCK';
    return {
      statusLabel: isUnavailable ? 'AUDIT_UNAVAILABLE' : 'AUDIT_FAILED',
      ok: false,
      vulnerabilities: null,
      reason: `${code || 'AUDIT_ERROR'}: ${parsed.error.summary || 'npm audit reported an execution error'}`,
    };
  }

  const vulns = parsed?.metadata?.vulnerabilities;
  if (
    !vulns ||
    typeof vulns !== 'object' ||
    !isValidVulnCount(vulns.info) ||
    !isValidVulnCount(vulns.low) ||
    !isValidVulnCount(vulns.moderate) ||
    !isValidVulnCount(vulns.high) ||
    !isValidVulnCount(vulns.critical) ||
    !isValidVulnCount(vulns.total)
  ) {
    return {
      statusLabel: 'AUDIT_FAILED',
      ok: false,
      vulnerabilities: null,
      reason: 'npm audit JSON missing valid numeric metadata.vulnerabilities fields',
    };
  }

  const normalized = {
    info: vulns.info,
    low: vulns.low,
    moderate: vulns.moderate,
    high: vulns.high,
    critical: vulns.critical,
    total: vulns.total,
  };

  if (status === 0 && normalized.total === 0) {
    return {
      statusLabel: 'AUDIT_COMPLETED',
      ok: true,
      vulnerabilities: normalized,
      reason: 'Zero known vulnerabilities found in package-lock.json',
    };
  }

  return {
    statusLabel: 'AUDIT_FOUND_VULNERABILITIES',
    ok: true,
    vulnerabilities: normalized,
    reason: `npm audit exited with status ${status} reporting ${normalized.total} advisories`,
  };
}

export function formatAuditSummaryMarkdown(result) {
  const lines = [
    '### Dependency Vulnerability Baseline (Informational Historical Lockfile Debt)',
    `- Audit Status: \`${result.statusLabel}\``,
  ];
  if (result.vulnerabilities) {
    const v = result.vulnerabilities;
    lines.push(
      `- Critical: ${v.critical} | High: ${v.high} | Moderate: ${v.moderate} | Low: ${v.low} | Info: ${v.info} | Total: ${v.total}`,
    );
  } else {
    lines.push(`- Details: ${result.reason}`);
  }
  lines.push(
    '- Note: Historical lockfile advisories are tracked under TD-07 dependency governance; `npm audit fix --force` is never run automatically.',
    '',
  );
  return lines.join('\n');
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = cp.spawnSync(npmCmd, ['audit', '--json'], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  const evaluation = evaluateNpmAuditResult(res);
  const summary = formatAuditSummaryMarkdown(evaluation);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary, 'utf8');
  }
}
