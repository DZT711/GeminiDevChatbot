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
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  /\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi,
  /\b(?:x-api-key|x-goog-api-key|proxy-authorization|authorization|set-cookie|cookie|api_key|apiKey|client_secret|access_token|refresh_token|password|secret|token|signature)\s*[:=]\s*(['"]?)[^\s"',;}&]{4,}\1/gi,
];

const SENSITIVE_QUERY_PARAMS = new Set([
  'key',
  'api_key',
  'apikey',
  'x-goog-api-key',
  'x-api-key',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'auth',
  'authorization',
  'signature',
  'sig',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'cookie',
]);

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'cookie',
  'set-cookie',
  'x-auth-token',
]);

function redactSensitiveUrls(input: string): string {
  return input.replace(/https?:\/\/[^\s"'`<>)]+/gi, (rawUrl) => {
    try {
      const parsed = new URL(rawUrl);
      let changed = false;
      if (parsed.username || parsed.password) {
        parsed.username = parsed.username ? '[REDACTED]' : '';
        parsed.password = parsed.password ? '[REDACTED]' : '';
        changed = true;
      }
      const keys = Array.from(parsed.searchParams.keys());
      for (const k of keys) {
        if (SENSITIVE_QUERY_PARAMS.has(k.toLowerCase())) {
          parsed.searchParams.set(k, '[REDACTED_SECRET]');
          changed = true;
        }
      }
      return changed
        ? parsed
            .toString()
            .replace(/%5BREDACTED%5D/gi, '[REDACTED]')
            .replace(/%5BREDACTED_SECRET%5D/gi, '[REDACTED_SECRET]')
        : rawUrl;
    } catch {
      // Fallback regex for malformed URLs containing userinfo or query secrets
      return rawUrl
        .replace(/(\/\/)[^/@\s]+:[^/@\s]+@/g, '$1[REDACTED]:[REDACTED]@')
        .replace(
          /([?&](?:key|api_key|apikey|token|access_token|refresh_token|signature|sig|secret|client_secret|password|auth)=)[^&#\s"'`]+/gi,
          '$1[REDACTED_SECRET]',
        );
    }
  });
}

function redactInlineHeaderObjects(input: string): string {
  let out = input;
  for (const headerName of SENSITIVE_HEADER_NAMES) {
    const quotedRe = new RegExp(`(["']?${headerName}["']?\\s*[:=]\\s*)(["']?)[^"',}\\n\\r]+\\2`, 'gi');
    out = out.replace(quotedRe, '$1[REDACTED_SECRET]');
  }
  return out;
}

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
  out = out.replace(/\b(?:user_id|userId|ownerUserId|session_id|execution_id)\s*[:=]\s*(['"]?)[A-Za-z0-9_-]{6,}\1/gi, (m) => m.split(/[:=]/)[0] + '=[REDACTED_ID]');

  return out;
}

function extractSafeRawText(raw: unknown, seen: WeakSet<object>, depth: number): string {
  if (depth > 4) return '';
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (typeof raw !== 'object') return '';

  const obj = raw as object;
  if (seen.has(obj)) return '[circular]';
  seen.add(obj);

  const rec = raw as Record<string, unknown>;
  const parts: string[] = [];

  if (typeof rec.message === 'string' && rec.message.trim()) {
    parts.push(rec.message);
  } else if (typeof rec.error === 'string' && rec.error.trim()) {
    parts.push(rec.error);
  } else if (rec.error && typeof rec.error === 'object') {
    const inner = extractSafeRawText(rec.error, seen, depth + 1);
    if (inner) parts.push(inner);
  }

  // Handle AggregateError / nested errors arrays without leaking circular structures
  if (Array.isArray(rec.errors) && rec.errors.length > 0) {
    const subParts: string[] = [];
    for (const item of rec.errors.slice(0, 3)) {
      const text = extractSafeRawText(item, seen, depth + 1);
      if (text) subParts.push(text);
    }
    if (subParts.length > 0) {
      parts.push(subParts.join('; '));
    }
  }

  if (rec.cause !== undefined && rec.cause !== null && parts.length === 0) {
    const causeText = extractSafeRawText(rec.cause, seen, depth + 1);
    if (causeText) parts.push(causeText);
  }

  return parts.join(' ').trim();
}

export function sanitizePublicErrorMessage(
  raw: unknown,
  fallbackMessage: string = DEFAULT_FALLBACK_MESSAGE,
): string {
  const seen = new WeakSet<object>();
  const msg = extractSafeRawText(raw, seen, 0);

  if (!msg || !msg.trim()) {
    return fallbackMessage;
  }

  let sanitized = stripStackTraces(msg);
  sanitized = stripRawSdkOrSqlDumps(sanitized);
  sanitized = redactSensitiveUrls(sanitized);
  sanitized = redactInlineHeaderObjects(sanitized);

  for (const pattern of CREDENTIAL_PATTERNS) {
    sanitized = sanitized.replace(pattern, (match) => {
      if (/^(?:x-api-key|x-goog-api-key|proxy-authorization|authorization|set-cookie|cookie|api_key|apiKey|client_secret|access_token|refresh_token|password|secret|token|signature)\s*[:=]/i.test(match)) {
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

export interface SafeLogErrorContext {
  correlationId?: string;
  category?: string;
  provider?: string;
  model?: string;
  httpStatus?: number;
  retryAttempt?: number;
  elapsedMs?: number;
  cancelled?: boolean;
  terminalOutcome?: string;
  stage?: string;
}

export interface SafeLogErrorEntry {
  correlationId: string;
  category: string;
  message: string;
  stage?: string;
  provider?: string;
  model?: string;
  httpStatus?: number;
  retryAttempt?: number;
  elapsedMs?: number;
  cancelled?: boolean;
  terminalOutcome?: string;
  causeSummary?: string;
  aggregateCount?: number;
}

function sanitizeSafeIdentifier(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 96) return undefined;
  if (/^[A-Za-z0-9._:/-]+$/.test(trimmed)) return trimmed;
  return undefined;
}

function extractHttpStatusFromUnknown(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const rec = err as Record<string, unknown>;
  const candidates = [
    rec.httpStatus,
    rec.statusCode,
    rec.status,
    (rec.response as Record<string, unknown> | undefined)?.status,
    (rec.cause as Record<string, unknown> | undefined)?.status,
    (rec.cause as Record<string, unknown> | undefined)?.statusCode,
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isInteger(c) && c >= 100 && c <= 599) {
      return c;
    }
  }
  return undefined;
}

/**
 * Formats an error into a flat, secret-free, circular-safe structured log object (R5-03).
 * Never emits raw Error objects, headers, request bodies, prompts, stack traces,
 * SQL params, URL userinfo/query secrets, or cyclic references.
 */
export function formatSafeLogError(
  err: unknown,
  context: SafeLogErrorContext = {},
  extraRedactor?: (text: string) => string,
): SafeLogErrorEntry {
  const applyExtra = (text: string) => (extraRedactor ? extraRedactor(text) : text);
  const correlationId = sanitizeSafeIdentifier(context.correlationId) || generateSafeCorrelationId('log');

  let message = sanitizePublicErrorMessage(err, 'Unexpected error.');
  message = sanitizePublicErrorMessage(applyExtra(message), 'Unexpected error.');

  let causeSummary: string | undefined;
  let aggregateCount: number | undefined;
  const seen = new WeakSet<object>();

  if (err && typeof err === 'object') {
    seen.add(err as object);
    const rec = err as Record<string, unknown>;
    if (Array.isArray(rec.errors)) {
      aggregateCount = rec.errors.length;
    }
    if (rec.cause !== undefined && rec.cause !== null) {
      const rawCause = extractSafeRawText(rec.cause, seen, 1);
      if (rawCause) {
        const cleanCause = sanitizePublicErrorMessage(applyExtra(rawCause), '');
        if (cleanCause && cleanCause !== message) {
          causeSummary = cleanCause.slice(0, 180);
        }
      }
    }
  }

  const detectedStatus = context.httpStatus ?? extractHttpStatusFromUnknown(err);
  const entry: SafeLogErrorEntry = {
    correlationId,
    category: sanitizeSafeIdentifier(context.category) || 'UNKNOWN_ERROR',
    message,
  };

  if (context.stage) entry.stage = sanitizeSafeIdentifier(context.stage);
  if (context.provider) entry.provider = sanitizeSafeIdentifier(context.provider);
  if (context.model) entry.model = sanitizeSafeIdentifier(context.model);
  if (typeof detectedStatus === 'number') entry.httpStatus = detectedStatus;
  if (typeof context.retryAttempt === 'number' && Number.isFinite(context.retryAttempt)) {
    entry.retryAttempt = Math.max(0, Math.floor(context.retryAttempt));
  }
  if (typeof context.elapsedMs === 'number' && Number.isFinite(context.elapsedMs)) {
    entry.elapsedMs = Math.max(0, Math.round(context.elapsedMs * 100) / 100);
  }
  if (typeof context.cancelled === 'boolean') entry.cancelled = context.cancelled;
  if (context.terminalOutcome) entry.terminalOutcome = sanitizeSafeIdentifier(context.terminalOutcome);
  if (causeSummary) entry.causeSummary = causeSummary;
  if (typeof aggregateCount === 'number' && aggregateCount > 0) entry.aggregateCount = aggregateCount;

  return entry;
}
