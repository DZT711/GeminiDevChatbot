/**
 * Shared execution mode definitions, terminal generation outcomes,
 * provider error classification (R4-05), bounded retry backoff (R4-06),
 * and privacy-safe monotonic latency / routing metadata types (R4-09, R4-10).
 *
 * Pure module safe for both server and client bundles.
 */

export type ExecutionMode = 'FAST' | 'AUTO' | 'DEEP';

export const DEFAULT_EXECUTION_MODE: ExecutionMode = 'FAST';

export const VALID_EXECUTION_MODES: readonly ExecutionMode[] = ['FAST', 'AUTO', 'DEEP'] as const;

export function isValidExecutionMode(value: unknown): value is ExecutionMode {
  return value === 'FAST' || value === 'AUTO' || value === 'DEEP';
}

export function normalizeExecutionMode(value: unknown): ExecutionMode {
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (isValidExecutionMode(upper)) {
      return upper;
    }
  }
  return DEFAULT_EXECUTION_MODE;
}

export type TerminalGenerationOutcome =
  | 'completed'
  | 'stopped'
  | 'interrupted'
  | 'failed'
  | 'timed_out';

export const TERMINAL_GENERATION_OUTCOMES: ReadonlySet<TerminalGenerationOutcome> = new Set([
  'completed',
  'stopped',
  'interrupted',
  'failed',
  'timed_out',
]);

export function isTerminalGenerationOutcome(value: unknown): value is TerminalGenerationOutcome {
  return typeof value === 'string' && TERMINAL_GENERATION_OUTCOMES.has(value as TerminalGenerationOutcome);
}

/**
 * Complete R4-05 provider/runtime error category taxonomy (17 categories).
 */
export type ProviderErrorCategory =
  | 'AUTHENTICATION_ERROR'
  | 'INVALID_KEY_FORMAT'
  | 'AUTHORIZATION_DENIED'
  | 'PROVIDER_QUOTA_EXCEEDED'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_OVERLOADED'
  | 'PROVIDER_TIMEOUT'
  | 'MODEL_UNAVAILABLE'
  | 'UNSUPPORTED_MODEL'
  | 'CONTEXT_LIMIT_EXCEEDED'
  | 'MALFORMED_PROVIDER_RESPONSE'
  | 'TOOL_FAILURE'
  | 'DATABASE_FAILURE'
  | 'NETWORK_INTERRUPTION'
  | 'CLIENT_CANCELLED'
  | 'NO_ELIGIBLE_FALLBACK'
  | 'UNKNOWN_ERROR';

export interface ClassifiedProviderError {
  category: ProviderErrorCategory;
  httpStatus: number;
  retryable: boolean;
  /**
   * CRITICAL (R4-05): Rate limits (429), overload (503), timeouts, model unavailability,
   * classifier errors, and DB errors MUST NEVER invalidate stored credentials.
   */
  invalidatesCredential: boolean;
  fallbackEligible: boolean;
  retryAfterMs?: number;
  userMessage: string;
  suggestedAction: string;
  source?: 'chat' | 'classifier' | 'tool' | 'database';
}

export interface ClassifyProviderErrorOptions {
  source?: 'chat' | 'classifier' | 'tool' | 'database';
  model?: string;
  provider?: string;
  aborted?: boolean;
  retryAfterHeader?: string | number | null;
}

const MIN_RETRY_AFTER_MS = 250;
const MAX_RETRY_AFTER_MS = 8000;
const DEFAULT_TRANSIENT_RETRY_DELAY_MS = 650;
const MAX_TRANSIENT_RETRY_DELAY_MS = 3000;

/**
 * Parses an HTTP Retry-After header (seconds or HTTP date string) and clamps it
 * to a bounded window so retries never stall indefinitely.
 */
export function parseRetryAfterMs(headerValue: unknown): number | undefined {
  if (headerValue === null || headerValue === undefined) return undefined;

  if (typeof headerValue === 'number' && Number.isFinite(headerValue) && headerValue >= 0) {
    // Values under 120 are treated as seconds if small integer/float; larger values could be ms.
    const ms = headerValue <= 120 ? headerValue * 1000 : headerValue;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(ms)));
  }

  if (typeof headerValue === 'string') {
    const trimmed = headerValue.trim();
    if (!trimmed) return undefined;

    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(seconds * 1000)));
      }
    }

    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const deltaMs = parsedDate - Date.now();
      if (deltaMs > 0) {
        return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(deltaMs)));
      }
    }
  }

  return undefined;
}

/**
 * Computes a bounded retry delay with deterministic-friendly jitter ceiling.
 * Respects a clamped Retry-After value when provided by the provider.
 */
export function computeBoundedRetryDelayMs(
  attempt: number,
  retryAfterMs?: number,
  randomFactor: number = Math.random()
): number {
  const safeRandom = Math.min(1, Math.max(0, Number.isFinite(randomFactor) ? randomFactor : 0.5));
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(retryAfterMs)));
  }
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.min(MAX_TRANSIENT_RETRY_DELAY_MS, DEFAULT_TRANSIENT_RETRY_DELAY_MS * Math.pow(2, safeAttempt));
  const jitter = Math.round(base * 0.2 * safeRandom);
  return Math.min(MAX_TRANSIENT_RETRY_DELAY_MS, Math.max(MIN_RETRY_AFTER_MS, base + jitter));
}

/**
 * Validates that a credential string is strictly safe for HTTP Authorization/header transport.
 * Rejects masked placeholders (bullets/asterisks), empty/whitespace, control characters,
 * newlines, and non-Latin1 characters (charCode > 255) that throw ByteString TypeErrors.
 */
export function validateApiKeyHeaderValue(rawKey: unknown): { valid: boolean; reason?: string } {
  if (typeof rawKey !== 'string') {
    return { valid: false, reason: 'missing_or_non_string' };
  }

  for (let i = 0; i < rawKey.length; i++) {
    const code = rawKey.charCodeAt(i);
    if (code === 10 || code === 13) {
      return { valid: false, reason: 'contains_newline' };
    }
    if (code < 32 || code === 127) {
      return { valid: false, reason: 'contains_control_char' };
    }
    if (code > 255) {
      return { valid: false, reason: 'non_latin1_bytestring' };
    }
  }

  const trimmed = rawKey.trim();
  if (!trimmed) {
    return { valid: false, reason: 'empty' };
  }

  // Reject masked placeholders such as "****", "••••", "sk-...****"
  if (/^[•*]+$/.test(trimmed) || trimmed.includes('••') || trimmed.includes('****')) {
    return { valid: false, reason: 'masked_placeholder' };
  }

  return { valid: true };
}

function extractStatusCode(error: any): number | undefined {
  const candidates = [
    error?.status,
    error?.statusCode,
    error?.httpStatus,
    error?.code,
    error?.error?.code,
    error?.response?.status,
    error?.cause?.status,
    error?.cause?.statusCode,
  ];
  for (const c of candidates) {
    const num = typeof c === 'number' ? c : typeof c === 'string' && /^\d{3}$/.test(c.trim()) ? Number(c) : NaN;
    if (Number.isInteger(num) && num >= 100 && num <= 599) {
      return num;
    }
  }
  return undefined;
}

function extractRetryAfterHeader(error: any, explicit?: string | number | null): unknown {
  if (explicit !== undefined && explicit !== null) return explicit;
  const headers = error?.headers || error?.response?.headers;
  if (headers) {
    if (typeof headers.get === 'function') {
      return headers.get('retry-after') ?? headers.get('Retry-After');
    }
    return headers['retry-after'] ?? headers['Retry-After'];
  }
  return error?.retryAfter ?? error?.retryAfterMs;
}

function extractErrorMessage(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const e = error as any;
    const parts: string[] = [];
    if (typeof e.message === 'string') parts.push(e.message);
    if (typeof e.error?.message === 'string') parts.push(e.error.message);
    if (typeof e.cause?.message === 'string') parts.push(e.cause.message);
    if (typeof e.code === 'string') parts.push(e.code);
    if (typeof e.name === 'string') parts.push(e.name);
    return parts.join(' ');
  }
  return String(error);
}

/**
 * Classifies provider, routing, tool, and runtime errors into the R4-05 taxonomy.
 * Never leaks raw upstream error payloads, secrets, SQL fragments, or stack traces.
 */
export function classifyProviderError(
  error: unknown,
  options: ClassifyProviderErrorOptions = {}
): ClassifiedProviderError {
  const source = options.source || 'chat';
  const rawMessage = extractErrorMessage(error);
  const msg = rawMessage.toLowerCase();
  const status = extractStatusCode(error);
  const errCode = typeof (error as any)?.code === 'string' ? String((error as any).code).toUpperCase() : '';
  const errName = typeof (error as any)?.name === 'string' ? String((error as any).name) : '';
  const retryAfterMs = parseRetryAfterMs(extractRetryAfterHeader(error, options.retryAfterHeader));

  // 1. Client cancellation
  if (
    options.aborted === true ||
    errName === 'AbortError' ||
    errCode === 'ABORT_ERR' ||
    msg.includes('client cancelled') ||
    msg.includes('request aborted') ||
    msg.includes('user cancelled') ||
    msg.includes('generation stopped')
  ) {
    return {
      category: 'CLIENT_CANCELLED',
      httpStatus: 499,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'Generation was stopped before completion.',
      suggestedAction: 'Send another prompt whenever you are ready.',
      source,
    };
  }

  // 2. Database errors
  if (
    source === 'database' ||
    /^08|^22|^23|^40|^42|^53|^55|^57/.test(errCode) ||
    msg.includes('database') ||
    msg.includes('postgres') ||
    msg.includes('lock timeout') ||
    msg.includes('connection terminated') ||
    msg.includes('relation "')
  ) {
    return {
      category: 'DATABASE_FAILURE',
      httpStatus: 503,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'A temporary storage error prevented saving or loading this data.',
      suggestedAction: 'Please retry in a moment. Your selected model and API key are unaffected.',
      source,
    };
  }

  // 3. Invalid key format (masked / non-Latin1 / control chars / ByteString)
  if (
    errCode === 'INVALID_API_KEY' ||
    msg.includes('bytestring') ||
    msg.includes('value of 8226') ||
    msg.includes('masked_placeholder') ||
    msg.includes('non_latin1') ||
    msg.includes('contains_control_char') ||
    msg.includes('contains_newline') ||
    msg.includes('invalid api key format')
  ) {
    return {
      category: 'INVALID_KEY_FORMAT',
      httpStatus: 400,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'The supplied API key format is invalid or contains unsupported characters.',
      suggestedAction: 'Re-enter your API key in Settings or select an already saved key.',
      source,
    };
  }

  // 4. No eligible fallback
  if (errCode === 'NO_ELIGIBLE_FALLBACK' || msg.includes('no eligible fallback')) {
    return {
      category: 'NO_ELIGIBLE_FALLBACK',
      httpStatus: 503,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'No eligible fallback model is permitted under your current model and cost policy.',
      suggestedAction: 'Retry the selected model or choose a different authorized model.',
      source,
    };
  }

  // 5. Tool failure
  if (source === 'tool' || msg.includes('sandboxexecutionerror') || msg.includes('tool execution failed')) {
    return {
      category: 'TOOL_FAILURE',
      httpStatus: 502,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'A workspace or repository tool encountered an error while executing.',
      suggestedAction: 'Retry without the tool or check workspace permissions.',
      source,
    };
  }

  // 6. Authorization denied (403)
  if (
    status === 403 ||
    msg.includes('permission_denied') ||
    msg.includes('permission denied') ||
    msg.includes('access denied') ||
    msg.includes('forbidden') ||
    msg.includes('not allowed for this key')
  ) {
    return {
      category: 'AUTHORIZATION_DENIED',
      httpStatus: 403,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'Access was denied by the provider or key policy for this request.',
      suggestedAction: 'Verify the API key permissions and model allowlist.',
      source,
    };
  }

  // 7. Authentication error (401)
  if (
    status === 401 ||
    msg.includes('unauthenticated') ||
    msg.includes('unauthorized') ||
    msg.includes('api_key_invalid') ||
    msg.includes('api key not valid') ||
    msg.includes('invalid api key') ||
    msg.includes('invalid_api_key') ||
    msg.includes('incorrect api key')
  ) {
    return {
      category: 'AUTHENTICATION_ERROR',
      httpStatus: 401,
      retryable: false,
      // Classifier failures must never invalidate user credentials
      invalidatesCredential: source === 'chat',
      fallbackEligible: false,
      userMessage: 'The provider rejected the API key credentials.',
      suggestedAction: 'Update or replace the selected API key in Settings.',
      source,
    };
  }

  // 8. Quota exceeded (check before generic 429)
  if (
    msg.includes('quota') ||
    msg.includes('insufficient_quota') ||
    msg.includes('billing') ||
    msg.includes('credit') ||
    msg.includes('exceeded your current quota')
  ) {
    return {
      category: 'PROVIDER_QUOTA_EXCEEDED',
      httpStatus: 429,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: true,
      retryAfterMs,
      userMessage: 'The provider quota for this API key has been exceeded.',
      suggestedAction: 'Wait for quota reset, switch to another authorized key, or pick a lighter model.',
      source,
    };
  }

  // 9. Rate limited (429) — NEVER invalidates credentials
  if (
    status === 429 ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('too many requests') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource exhausted')
  ) {
    return {
      category: 'PROVIDER_RATE_LIMITED',
      httpStatus: 429,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: true,
      retryAfterMs,
      userMessage: 'The provider is rate-limiting requests right now.',
      suggestedAction: retryAfterMs
        ? `Please wait about ${Math.ceil(retryAfterMs / 1000)}s and retry.`
        : 'Please wait a moment and retry your message.',
      source,
    };
  }

  // 10. Context limit exceeded
  if (
    msg.includes('context length') ||
    msg.includes('context_length') ||
    msg.includes('token limit') ||
    msg.includes('maximum context') ||
    msg.includes('input is too long') ||
    msg.includes('too many tokens')
  ) {
    return {
      category: 'CONTEXT_LIMIT_EXCEEDED',
      httpStatus: 400,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'This prompt or conversation exceeds the model context limit.',
      suggestedAction: 'Shorten your message or start a new conversation.',
      source,
    };
  }

  // 11. Provider timeout
  if (
    status === 408 ||
    status === 504 ||
    errCode === 'ETIMEDOUT' ||
    errCode === 'UND_ERR_HEADERS_TIMEOUT' ||
    errCode === 'UND_ERR_BODY_TIMEOUT' ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('deadline exceeded') ||
    msg.includes('deadline_exceeded')
  ) {
    return {
      category: 'PROVIDER_TIMEOUT',
      httpStatus: 504,
      retryable: source === 'chat',
      invalidatesCredential: false,
      fallbackEligible: true,
      retryAfterMs,
      userMessage: 'The provider took too long to respond.',
      suggestedAction: 'Retry the request or switch to FAST mode.',
      source,
    };
  }

  // 12. Provider overloaded (503 / 502 / 500 temporary demand spike) — NEVER invalidates credentials
  if (
    status === 503 ||
    status === 502 ||
    status === 529 ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('high demand') ||
    msg.includes('temporarily') ||
    msg.includes('service_unavailable') ||
    msg.includes('service unavailable') ||
    msg.includes('capacity')
  ) {
    return {
      category: 'PROVIDER_OVERLOADED',
      httpStatus: 503,
      retryable: source === 'chat',
      invalidatesCredential: false,
      fallbackEligible: true,
      retryAfterMs,
      userMessage: 'The selected model is experiencing temporary high demand.',
      suggestedAction: 'Retry in a few seconds or choose another authorized model.',
      source,
    };
  }

  // 13. Unsupported model (400 invalid model / deprecated)
  if (
    (status === 400 && msg.includes('model')) ||
    msg.includes('unsupported model') ||
    msg.includes('unknown model') ||
    msg.includes('model is not supported') ||
    msg.includes('invalid model') ||
    msg.includes('deprecated')
  ) {
    return {
      category: 'UNSUPPORTED_MODEL',
      httpStatus: 400,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: options.model
        ? `The model "${options.model}" is not supported for this request.`
        : 'The selected model is not supported for this request.',
      suggestedAction: 'Select a different model supported by your provider.',
      source,
    };
  }

  // 14. Model unavailable (404 not found)
  if (
    status === 404 ||
    msg.includes('not_found') ||
    msg.includes('model not found') ||
    msg.includes('does not exist')
  ) {
    return {
      category: 'MODEL_UNAVAILABLE',
      httpStatus: 404,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: true,
      userMessage: options.model
        ? `The model "${options.model}" is currently unavailable or was not found.`
        : 'The selected model is currently unavailable.',
      suggestedAction: 'Choose another available model in the model selector.',
      source,
    };
  }

  // 15. Malformed provider response
  if (
    msg.includes('unexpected token') ||
    msg.includes('invalid json') ||
    msg.includes('malformed') ||
    msg.includes('empty stream') ||
    msg.includes('missing candidates')
  ) {
    return {
      category: 'MALFORMED_PROVIDER_RESPONSE',
      httpStatus: 502,
      retryable: false,
      invalidatesCredential: false,
      fallbackEligible: true,
      userMessage: 'The provider returned an incomplete or unreadable response.',
      suggestedAction: 'Please retry your message.',
      source,
    };
  }

  // 16. Network interruption
  if (
    errCode === 'ECONNRESET' ||
    errCode === 'ECONNREFUSED' ||
    errCode === 'ENOTFOUND' ||
    errCode === 'EPIPE' ||
    msg.includes('network') ||
    msg.includes('fetch failed') ||
    msg.includes('socket hang up') ||
    msg.includes('econnreset')
  ) {
    return {
      category: 'NETWORK_INTERRUPTION',
      httpStatus: 502,
      retryable: source === 'chat',
      invalidatesCredential: false,
      fallbackEligible: false,
      userMessage: 'The connection to the provider was interrupted.',
      suggestedAction: 'Check your connection and retry your message.',
      source,
    };
  }

  // 17. Unknown fallback
  return {
    category: 'UNKNOWN_ERROR',
    httpStatus: status && status >= 400 && status <= 599 ? status : 500,
    retryable: false,
    invalidatesCredential: false,
    fallbackEligible: false,
    userMessage: 'The request could not be completed due to an unexpected error.',
    suggestedAction: 'Retry your message or try selecting another model.',
    source,
  };
}

export interface RoutingDecisionMetadata {
  requestedProvider: string;
  requestedModel: string;
  effectiveProvider: string;
  effectiveModel: string;
  executionMode: ExecutionMode;
  routingMode: string;
  routingReason: string;
  fallbackOccurred: boolean;
  fallbackReason?: string;
  retryCount: number;
  classifierCalled: boolean;
  classifierDurationMs: number;
  toolInvocationStatus: 'none' | 'available' | 'invoked' | 'failed';
}

export interface ServerLatencyMetrics {
  authMs?: number;
  credentialLookupMs?: number;
  credentialDecryptMs?: number;
  modelAuthorizationMs?: number;
  routingMs?: number;
  classifierMs?: number;
  contextAssemblyMs?: number;
  optionalPreGenerationWorkMs?: number;
  providerDispatchMs?: number;
  providerFirstChunkMs?: number;
  providerFirstPublicTextMs?: number;
  firstPublicSseWriteMs?: number;
  toolExecutionMs?: number;
  retryBackoffMs?: number;
  persistenceMs?: number;
  totalMs?: number;
}

export interface ClientLatencyMetrics {
  submitToDispatchMs?: number;
  dispatchToHeadersMs?: number;
  dispatchToFirstSseEventMs?: number;
  dispatchToFirstPublicTextMs?: number;
  firstMatchingAssistantDomCommitMs?: number;
  submitToDomCommitMs?: number;
  firstPostCommitFrameMs?: number;
  firstPublicTextToPaintMs?: number;
  totalVisibleResponseMs?: number;
  persistenceAckMs?: number;
  cancellationLatencyMs?: number;
  clientClockSource?: 'browser_performance_now' | 'date_now_fallback';
}

export interface ChatDiagnosticsSnapshot {
  requestId: string;
  generationId?: string;
  sessionId?: string;
  assistantMessageId?: string;
  startedSeq?: number;
  requestedProvider?: string;
  requestedModel?: string;
  effectiveProvider?: string;
  effectiveModel?: string;
  executionMode?: ExecutionMode;
  routingReason?: string;
  retryCount?: number;
  fallbackOccurred?: boolean;
  fallbackReason?: string;
  terminalOutcome?: TerminalGenerationOutcome;
  errorCategory?: ProviderErrorCategory;
  serverClockSource?: 'server_hrtime_ms';
  serverMetrics?: ServerLatencyMetrics;
  clientMetrics?: ClientLatencyMetrics;
  recordedAtMs: number;
}

export interface GenerationTimingReport {
  authMs?: number;
  credResolveMs?: number;
  credentialLookupMs?: number;
  credentialDecryptMs?: number;
  modelAuthorizationMs?: number;
  routingMs?: number;
  classifierDurationMs?: number;
  classifierMs?: number;
  contextAssemblyMs?: number;
  optionalPreGenerationWorkMs?: number;
  providerConnectMs?: number;
  providerDispatchMs?: number;
  providerFirstChunkMs?: number;
  providerFirstPublicTextMs?: number;
  firstPublicSseWriteMs?: number;
  firstTokenMs?: number;
  toolExecutionMs?: number;
  retryBackoffMs?: number;
  persistenceMs?: number;
  totalDurationMs?: number;
  totalMs?: number;
  syncMs?: number;
}

export function formatLatencyValue(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return 'unavailable';
  }
  return `${Math.round(ms)} ms`;
}
