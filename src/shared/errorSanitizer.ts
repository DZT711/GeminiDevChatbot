/**
 * Shared public error sanitization utility (client + server safe).
 * Strips host filesystem paths, node_modules internals, stack traces,
 * SQL/SDK dumps, secrets/tokens, and internal identifiers while keeping
 * machine-readable error codes and safe opaque correlation IDs.
 */

export interface PublicErrorPayload {
  message: string;
  code?: string;
  correlationId: string;
}

const DEFAULT_FALLBACK_MESSAGE = 'An unexpected error occurred. Please try again.';
const MAX_PUBLIC_MESSAGE_LENGTH = 480;

const CREDENTIAL_PATTERNS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]+-----|$)/gi,
  /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{16,}/g,
  /(?<![A-Za-z0-9_.-])AQ\.[0-9A-Za-z._-]{12,}/g,
  /(?<![A-Za-z0-9_-])sk-(?:ant|proj|live|test|or-v1)?-[0-9A-Za-z_-]{12,}/g,
  /(?<![A-Za-z0-9_-])sk-[0-9A-Za-z]{20,}/g,
  /(?<![A-Za-z0-9_-])gh[pousr]_[0-9A-Za-z]{16,}/g,
  /(?<![A-Za-z0-9_-])ntn_[0-9A-Za-z]{16,}/g,
  /(?<![A-Za-z0-9_-])e2b_[0-9A-Za-z_-]{12,}/gi,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
  /\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi,
  /\b(?:x-api-key|authorization|api_key|apiKey|password|secret|token)\s*[:=]\s*(['"]?)[^\s"',;}]{8,}\1/gi,
];

const SERVER_PATH_PATTERNS: RegExp[] = [
  /file:\/\/\/[^\s"'`),]+/gi,
  /(?:[A-Za-z]:)?(?:\/|\\)[^\s"'`),]*(?:\/|\\)node_modules(?:\/|\\)[^\s"'`),]+/gi,
  /(?:^|[\s"'`(])node_modules(?:\/|\\)[^\s"'`),]+/gi,
  /(?:^|[\s"'`(])(?:\/app|\/var\/task|\/Users|\/home\/(?!dev\/workspace)|\/opt|\/usr|\/private|\/tmp|\/root|\/srv)(?:\/[^\s"'`),:]+)+(?::\d+(?::\d+)?)?/g,
  /(?:^|[\s"'`(])[A-Za-z]:\\(?:[^\s"'`),:*?"<>|]+\\)+[^\s"'`),:*?"<>|]*(?::\d+(?::\d+)?)?/g,
  /(?:\/|\\)?src(?:\/|\\)(?:server|client|agent|shared)(?:\/|\\)[^\s"'`),:]+(?::\d+(?::\d+)?)?/g,
];

export function generateSafeCorrelationId(prefix = 'err'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36).slice(-5);
  return `${prefix}_${ts}${rand}`;
}

function stripStackTraces(input: string): string {
  const lines = input.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Drop V8/Node/browser stack frames
    if (/^at\s+(?:async\s+)?(?:[^\s]+\s+\()?.*(?:\(\S+:\d+:\d+\)|:\d+:\d+|node:internal|native code|<anonymous>)/i.test(trimmed)) {
      continue;
    }
    if (/^at\s+/i.test(trimmed) && (trimmed.includes('(') || trimmed.includes(':') || trimmed.includes('/'))) {
      continue;
    }
    if (/^(?:Node\.js\s+v\d+|Caused by:|Suppressed:|\s*params:\s*\[)/i.test(trimmed)) {
      continue;
    }
    if (/^Failed query:\s*(?:select|insert|update|delete)\b/i.test(trimmed)) {
      kept.push('Database operation failed.');
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').trim();
}

function stripRawSdkOrSqlDumps(input: string): string {
  let out = input;

  // Replace raw Drizzle / SQL query dumps and bare ORM error class identifiers
  out = out.replace(/DrizzleQueryError:\s*Failed query:[\s\S]*/i, 'Database operation failed.');
  out = out.replace(/\bDrizzleQueryError\b[\s\S]*/i, 'Database operation failed.');
  out = out.replace(/Failed query:\s*(?:select|insert|update|delete)\s+[\s\S]*?(?:params:\s*\[[^\]]*\])?/gi, 'Database operation failed.');

  // Replace verbose raw JSON / HTTP response object dumps appended to errors
  out = out.replace(/\s*(?:cause|response|headers|request|config|stack)\s*:\s*\{[\s\S]{80,}/i, '');
  out = out.replace(/\{\s*"error"\s*:\s*\{[\s\S]{100,}\}/g, '');

  // Strip internal DB / execution / session UUIDs or internal tracking tokens if leaked in diagnostics
  out = out.replace(/\b(?:user_id|userId|ownerUserId|session_id|execution_id)\s*[:=]\s*(['"]?)[A-Za-z0-9_-]{6,}\1/gi, '$&'.split(/[:=]/)[0] + '=[REDACTED_ID]');

  return out;
}

export function sanitizePublicErrorMessage(
  raw: unknown,
  fallbackMessage: string = DEFAULT_FALLBACK_MESSAGE,
): string {
  let msg = '';
  if (typeof raw === 'string') {
    msg = raw;
  } else if (raw instanceof Error) {
    msg = raw.message || '';
  } else if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.message === 'string') msg = rec.message;
    else if (typeof rec.error === 'string') msg = rec.error;
  }

  if (!msg || !msg.trim()) {
    return fallbackMessage;
  }

  let sanitized = stripStackTraces(msg);
  sanitized = stripRawSdkOrSqlDumps(sanitized);

  for (const pattern of CREDENTIAL_PATTERNS) {
    sanitized = sanitized.replace(pattern, (match) => {
      if (/^(?:x-api-key|authorization|api_key|apiKey|password|secret|token)\s*[:=]/i.test(match)) {
        const keyPart = match.split(/[:=]/)[0];
        return `${keyPart}=[REDACTED_SECRET]`;
      }
      return '[REDACTED_SECRET]';
    });
  }

  for (const pathPattern of SERVER_PATH_PATTERNS) {
    sanitized = sanitized.replace(pathPattern, (match) => {
      const leading = /^\s/.test(match) ? match[0] : '';
      return `${leading}[REDACTED_PATH]`;
    });
  }

  // Collapse repetitive lines & normalize whitespace
  sanitized = sanitized
    .replace(/\r?\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  // If stripping stack/JSON left nothing useful or only punctuation/placeholder
  if (!sanitized || sanitized === '[REDACTED_PATH]' || sanitized === '[REDACTED_SECRET]') {
    return fallbackMessage;
  }

  if (sanitized.length > MAX_PUBLIC_MESSAGE_LENGTH) {
    sanitized = `${sanitized.slice(0, MAX_PUBLIC_MESSAGE_LENGTH - 3).trimEnd()}...`;
  }

  return sanitized;
}

export function sanitizePublicErrorPayload(
  err: unknown,
  opts?: {
    correlationId?: string;
    defaultCode?: string;
    fallbackMessage?: string;
  },
): PublicErrorPayload {
  const correlationId = opts?.correlationId || generateSafeCorrelationId();
  let code = opts?.defaultCode;

  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.code === 'string' && rec.code.trim()) {
      code = rec.code.trim();
    } else if (rec.diagnosis && typeof rec.diagnosis === 'object' && typeof (rec.diagnosis as any).code === 'string') {
      code = (rec.diagnosis as any).code;
    }
  }

  return {
    message: sanitizePublicErrorMessage(err, opts?.fallbackMessage),
    ...(code ? { code } : {}),
    correlationId,
  };
}
