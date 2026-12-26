import express from 'express';
import { and, eq } from 'drizzle-orm';
import {
  extractBearerToken,
  resolveStrictJwtSecret,
  verifyStrictBearerToken,
  type JwtSecretResolution,
  type VerifiedCallerIdentity,
} from '../lib/jwtConfig.js';
import { CredentialDecryptionError, decryptKeyStrict } from '../lib/encryption.js';
import {
  OFFICIAL_NVIDIA_API_BASE,
  OFFICIAL_OPENAI_API_BASE,
  OFFICIAL_OPENROUTER_API_BASE,
  validateTrustedGoogleEndpoint,
  validateTrustedNvidiaEndpoint,
  validateTrustedOpenAiEndpoint,
  validateTrustedOpenRouterEndpoint,
  type EndpointValidationResult,
} from '../lib/googleEndpointGuard.js';
import { LLMService } from '../services/llmService.js';
import { generateSafeCorrelationId, sanitizePublicErrorMessage } from '../../shared/errorSanitizer.js';
import { isMaskedApiKey } from '../../shared/streamingProtocol.js';

export type ValidationStatus = 'VALID' | 'INVALID' | 'UNVERIFIED';

export type ValidationReasonCode =
  | 'MODELS_DISCOVERED'
  | 'PROBE_VERIFIED'
  | 'INVALID_CREDENTIALS'
  | 'RATE_LIMITED'
  | 'PERMISSION_DENIED'
  | 'PROVIDER_ERROR'
  | 'BAD_REQUEST'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'EMPTY_MODEL_RESPONSE'
  | 'UNSUPPORTED_PROBE'
  | 'UNSUPPORTED_PROVIDER'
  | 'UNTRUSTED_ENDPOINT'
  | 'UNTRUSTED_STORED_ENDPOINT'
  | 'PROVIDER_MISMATCH'
  | 'AMBIGUOUS_CREDENTIAL_INPUT'
  | 'EMPTY_KEY'
  | 'KEY_NOT_FOUND'
  | 'CREDENTIAL_DECRYPT_FAILED'
  | 'CREDENTIAL_STORE_UNAVAILABLE'
  | 'UNKNOWN_ERROR';

export interface ValidatedModelSummary {
  id: string;
  displayName: string;
  description: string;
  supportedGenerationMethods: string[];
}

export type OwnedKeyLookupResult = {
  status: 'found' | 'not_found' | 'decrypt_error' | 'db_error';
  key?: string;
  provider?: string;
  baseUrl?: string | null;
  error?: string;
};

export type CallerGoogleKeyLookupResult = {
  status: 'found' | 'not_found' | 'decrypt_error' | 'db_error';
  key?: string;
  error?: string;
};

export interface KeyAndAiHelperDeps {
  getJwtSecret: () => JwtSecretResolution;
  jwtSecret?: Uint8Array;
  llmService: {
    getClient: (apiKey: string, baseUrl?: string, provider?: string) => any;
    getTypeEnum: () => any;
  };
  getEnvGeminiKey: () => string | undefined;
  isSharedKeyEnabled: () => boolean;
  resolveCallerRole: (userId: string) => Promise<string | null>;
  isSharedKeyAuthorized: (caller: VerifiedCallerIdentity) => boolean | Promise<boolean>;
  resolveOwnedKeyRecord: (userId: string, keyId: string) => Promise<OwnedKeyLookupResult>;
  resolveCallerGoogleKeyRecord: (userId: string) => Promise<CallerGoogleKeyLookupResult>;
  upstreamTimeoutMs: number;
  autocompleteTimeoutMs?: number;
  maxConcurrentPerUser: number;
  fetchFn?: typeof fetch;
}

export const SUGGESTED_GOOGLE_MODELS: ValidatedModelSummary[] = [
  {
    id: 'gemini-3.8-flash',
    displayName: 'Gemini 3.8 Flash',
    description: 'Suggested model — high-speed reasoning capability',
    supportedGenerationMethods: ['generateContent'],
  },
  {
    id: 'gemini-3.1-pro-preview',
    displayName: 'Gemini 3.1 Pro',
    description: 'Suggested model — deeper complex reasoning capability',
    supportedGenerationMethods: ['generateContent'],
  },
  {
    id: 'gemini-3.1-flash-lite',
    displayName: 'Gemini 3.1 Flash Lite',
    description: 'Suggested model — low-latency lightweight capability',
    supportedGenerationMethods: ['generateContent'],
  },
];

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_MESSAGE_CHARS = 320;

export function redactSecretFromText(message: string, secret?: string): string {
  let sanitized = typeof message === 'string' ? message : String(message || '');
  if (secret && secret.trim().length >= 6) {
    sanitized = sanitized.split(secret.trim()).join('[REDACTED]');
  }
  sanitized = sanitized.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]');
  sanitized = sanitized.replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1[REDACTED]');
  sanitized = sanitized.replace(/AIza[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]');
  sanitized = sanitized.replace(/AQ\.[A-Za-z0-9._-]{10,}/g, '[REDACTED_KEY]');
  sanitized = sanitized.replace(/sk-(?:ant-|or-)?[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]');
  sanitized = sanitized.replace(/nvapi-[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]');
  sanitized = sanitized.replace(/enc::[A-Za-z0-9:]+/g, '[REDACTED_CIPHERTEXT]');
  sanitized = sanitizePublicErrorMessage(sanitized, 'Upstream operation failed.');
  if (sanitized.length > MAX_ERROR_MESSAGE_CHARS) {
    sanitized = `${sanitized.slice(0, MAX_ERROR_MESSAGE_CHARS)}...`;
  }
  return sanitized;
}

async function defaultResolveCallerRole(userId: string): Promise<string | null> {
  if (!process.env.DATABASE_URL) {
    return null;
  }
  try {
    const [{ db }, { users }] = await Promise.all([
      import('../db/index.js'),
      import('../db/schema.js'),
    ]);
    const [row] = await db
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, userId));
    return typeof row?.role === 'string' ? row.role.trim().toUpperCase() : null;
  } catch {
    return null;
  }
}

async function defaultResolveOwnedKeyRecord(userId: string, keyId: string): Promise<OwnedKeyLookupResult> {
  try {
    const [{ txWithUser }, { apiKeys }] = await Promise.all([
      import('./utils.js'),
      import('../db/schema.js'),
    ]);

    const row = await txWithUser(userId, async (tx) => {
      const [found] = await tx
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, userId)));
      return found ?? null;
    });

    if (!row || !row.key) {
      return { status: 'not_found' };
    }

    try {
      const decrypted = decryptKeyStrict(row.key);
      if (!decrypted || decrypted.trim() === '') {
        return { status: 'decrypt_error', error: 'Stored credential decrypted to empty value' };
      }
      return {
        status: 'found',
        key: decrypted.trim(),
        provider: row.provider || 'google',
        baseUrl: row.baseUrl ?? undefined,
      };
    } catch (err) {
      if (err instanceof CredentialDecryptionError) {
        return { status: 'decrypt_error', error: 'Stored credential could not be decrypted' };
      }
      return { status: 'decrypt_error', error: 'Stored credential could not be decrypted' };
    }
  } catch {
    return { status: 'db_error', error: 'Credential store lookup failed' };
  }
}

async function defaultResolveCallerGoogleKeyRecord(userId: string): Promise<CallerGoogleKeyLookupResult> {
  try {
    const [{ txWithUser }, { apiKeys, userPreferences }] = await Promise.all([
      import('./utils.js'),
      import('../db/schema.js'),
    ]);

    const selectedEncrypted = await txWithUser(userId, async (tx) => {
      const [prefs] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
      if (prefs?.activeKeyId) {
        const [activeRow] = await tx
          .select()
          .from(apiKeys)
          .where(and(eq(apiKeys.id, prefs.activeKeyId), eq(apiKeys.userId, userId)));
        if (activeRow?.key && (!activeRow.provider || activeRow.provider.toLowerCase() === 'google')) {
          return activeRow.key;
        }
      }

      const callerKeys = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));
      const googleKey = callerKeys.find(
        (k: any) => k?.key && (!k.provider || String(k.provider).toLowerCase() === 'google'),
      );
      return googleKey?.key ?? null;
    });

    if (!selectedEncrypted) {
      return { status: 'not_found' };
    }

    try {
      const decrypted = decryptKeyStrict(selectedEncrypted);
      if (!decrypted || decrypted.trim() === '') {
        return { status: 'decrypt_error', error: 'Stored credential decrypted to empty value' };
      }
      return { status: 'found', key: decrypted.trim() };
    } catch {
      return { status: 'decrypt_error', error: 'Stored credential could not be decrypted' };
    }
  } catch {
    return { status: 'db_error', error: 'Credential store lookup failed' };
  }
}

function extractStatusCode(err: any): number | undefined {
  const candidates = [err?.status, err?.statusCode, err?.code, err?.response?.status];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c) && c >= 100 && c < 600) {
      return c;
    }
  }
  return undefined;
}

class RequestCancelledError extends Error {
  public readonly code = 'REQUEST_CANCELLED';
  public readonly status = 499;

  constructor(message = 'Request cancelled by client disconnect') {
    super(message);
    this.name = 'RequestCancelledError';
  }
}

function isCancelledError(err: any): boolean {
  return (
    err instanceof RequestCancelledError ||
    err?.code === 'REQUEST_CANCELLED' ||
    err?.status === 499
  );
}

function isTimeoutError(err: any): boolean {
  if (isCancelledError(err)) return false;
  const status = extractStatusCode(err);
  const name = String(err?.name || '');
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 408 ||
    status === 504 ||
    code === 'UPSTREAM_TIMEOUT' ||
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    msg.includes('timed out') ||
    msg.includes('timeout')
  );
}

function isNetworkError(err: any): boolean {
  const code = String(err?.code || err?.cause?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EAI_AGAIN' ||
    msg.includes('fetch failed') ||
    msg.includes('network error') ||
    msg.includes('socket hang up')
  );
}

function isUnsupportedListProbeError(err: any): boolean {
  const status = extractStatusCode(err);
  const rawMsg = String(err?.message || '');
  const lower = rawMsg.toLowerCase();
  if (typeof err === 'object' && err !== null && err?.code === 'ERR_UNSUPPORTED_PROBE') {
    return true;
  }
  return (
    status === 404 ||
    status === 405 ||
    status === 501 ||
    lower.includes('list is not supported') ||
    lower.includes('models.list is not a function') ||
    lower.includes('method not found') ||
    rawMsg.includes('UNIMPLEMENTED')
  );
}

interface ClassifiedValidationFailure {
  status: 'INVALID' | 'UNVERIFIED';
  reasonCode: ValidationReasonCode;
  message: string;
}

type SupportedValidationProvider = 'google' | 'openai' | 'openrouter' | 'nvidia';

const PROVIDER_DISPLAY_META: Record<
  SupportedValidationProvider,
  { label: string; apiLabel: string; keyLabel: string }
> = {
  google: { label: 'Google', apiLabel: 'Google API', keyLabel: 'Google API key' },
  openai: { label: 'OpenAI', apiLabel: 'OpenAI API', keyLabel: 'OpenAI API key' },
  openrouter: { label: 'OpenRouter', apiLabel: 'OpenRouter API', keyLabel: 'OpenRouter API key' },
  nvidia: { label: 'NVIDIA NIM', apiLabel: 'NVIDIA NIM API', keyLabel: 'NVIDIA NIM API key' },
};

function isSupportedValidationProvider(value: string): value is SupportedValidationProvider {
  return value === 'google' || value === 'openai' || value === 'openrouter' || value === 'nvidia';
}

function validateProviderEndpoint(
  provider: SupportedValidationProvider,
  baseUrl: unknown,
): EndpointValidationResult {
  if (provider === 'openrouter') return validateTrustedOpenRouterEndpoint(baseUrl);
  if (provider === 'openai') return validateTrustedOpenAiEndpoint(baseUrl);
  if (provider === 'nvidia') return validateTrustedNvidiaEndpoint(baseUrl);
  return validateTrustedGoogleEndpoint(baseUrl);
}

function mapOpenAiCompatibleModels(payload: any, providerLabel: string): ValidatedModelSummary[] {
  if (!Array.isArray(payload?.data)) return [];
  const models: ValidatedModelSummary[] = [];
  for (const m of payload.data) {
    const id = typeof m?.id === 'string' ? m.id.trim() : '';
    if (!id) continue;
    const displayName =
      typeof m?.name === 'string' && m.name.trim() ? m.name.trim() : id;
    const description =
      typeof m?.description === 'string' && m.description.trim()
        ? m.description.trim()
        : `Node from ${providerLabel}`;
    models.push({
      id,
      displayName,
      description,
      supportedGenerationMethods: ['generateContent'],
    });
  }
  return models;
}

async function readUpstreamErrorDetails(res: Response): Promise<string> {
  const rawText = await res.text().catch(() => '');
  if (!rawText) return `HTTP ${res.status}`;
  try {
    const parsed = JSON.parse(rawText);
    const msg = parsed?.error?.message || parsed?.error || parsed?.message;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  } catch {
    // Non-JSON upstream error body; fall through to HTTP status summary to avoid leaking body contents.
  }
  return `HTTP ${res.status}`;
}

function classifyValidationError(
  err: any,
  provider: SupportedValidationProvider = 'google',
): ClassifiedValidationFailure {
  const meta = PROVIDER_DISPLAY_META[provider];

  if (isTimeoutError(err)) {
    return {
      status: 'UNVERIFIED',
      reasonCode: 'TIMEOUT',
      message: `${meta.apiLabel} validation probe timed out. Credential status is temporarily unverified.`,
    };
  }

  if (isNetworkError(err)) {
    return {
      status: 'UNVERIFIED',
      reasonCode: 'NETWORK_ERROR',
      message: `Network connectivity to ${meta.apiLabel} failed. Credential status is temporarily unverified.`,
    };
  }

  const statusCode = extractStatusCode(err);
  const rawMsg = typeof err === 'string' ? err : err?.message || JSON.stringify(err || '');
  const lower = rawMsg.toLowerCase();

  if (
    statusCode === 429 ||
    rawMsg.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('rate limit') ||
    lower.includes('quota exceeded')
  ) {
    return {
      status: 'UNVERIFIED',
      reasonCode: 'RATE_LIMITED',
      message: `${meta.apiLabel} rate limit or quota reached during probe. Credential status is unverified; retry later.`,
    };
  }

  if (
    rawMsg.includes('API_KEY_INVALID') ||
    rawMsg.includes('API key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('api key expired') ||
    statusCode === 401 ||
    rawMsg.includes('UNAUTHENTICATED')
  ) {
    return {
      status: 'INVALID',
      reasonCode: 'INVALID_CREDENTIALS',
      message: `Invalid ${meta.keyLabel}. Please check your credentials.`,
    };
  }

  if (statusCode === 403 || rawMsg.includes('PERMISSION_DENIED')) {
    return {
      status: 'UNVERIFIED',
      reasonCode: 'PERMISSION_DENIED',
      message: `${meta.apiLabel} denied permission for this probe or model. Check key restrictions or API enablement.`,
    };
  }

  if (
    (typeof statusCode === 'number' && statusCode >= 500) ||
    rawMsg.includes('"code":500') ||
    rawMsg.includes('INTERNAL') ||
    rawMsg.includes('UNAVAILABLE') ||
    lower.includes('internal error')
  ) {
    return {
      status: 'UNVERIFIED',
      reasonCode: 'PROVIDER_ERROR',
      message: `${meta.apiLabel} returned a temporary upstream error${statusCode ? ` (HTTP ${statusCode})` : ''}. Credential status is unverified.`,
    };
  }

  if (statusCode === 400) {
    return {
      status: 'UNVERIFIED',
      reasonCode: 'BAD_REQUEST',
      message: `${meta.apiLabel} rejected the probe request shape (HTTP 400) without confirming an invalid key.`,
    };
  }

  return {
    status: 'UNVERIFIED',
    reasonCode: 'UNKNOWN_ERROR',
    message: `${meta.apiLabel} verification probe could not complete. Please retry.`,
  };
}

interface TrackedUpstreamCall<T> {
  promise: Promise<T>;
  settledPromise: Promise<void>;
}

function startUpstreamOperation<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  clientSignal?: AbortSignal,
): TrackedUpstreamCall<T> {
  const abortController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onClientAbort: (() => void) | undefined;

  let opPromise: Promise<T>;
  if (clientSignal?.aborted) {
    const cancelErr = new RequestCancelledError();
    abortController.abort(cancelErr);
    opPromise = Promise.reject(cancelErr);
  } else {
    opPromise = Promise.resolve().then(() => operation(abortController.signal));
  }

  // Always attach settlement observation so orphaned slow operations never leak
  // unhandled rejections and release their concurrency slot only upon settlement.
  const settledPromise = opPromise.then(
    () => undefined,
    () => undefined,
  );

  const racePromises: Array<Promise<T>> = [opPromise];

  if (clientSignal && !clientSignal.aborted) {
    racePromises.push(
      new Promise<T>((_, reject) => {
        onClientAbort = () => {
          const cancelErr = new RequestCancelledError();
          abortController.abort(cancelErr);
          reject(cancelErr);
        };
        clientSignal.addEventListener('abort', onClientAbort, { once: true });
      }),
    );
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    racePromises.push(
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr: any = new Error('Upstream provider request timed out');
          timeoutErr.status = 504;
          timeoutErr.code = 'UPSTREAM_TIMEOUT';
          timeoutErr.name = 'TimeoutError';
          abortController.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      }),
    );
  }

  const promise = Promise.race<T>(racePromises).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (clientSignal && onClientAbort) {
      clientSignal.removeEventListener('abort', onClientAbort);
    }
  });

  return { promise, settledPromise };
}

function attachClientDisconnectSignal(req: express.Request, res: express.Response): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const handleDisconnect = () => {
    if (!res.writableEnded) {
      controller.abort(new RequestCancelledError());
    }
  };
  const handleAborted = () => {
    controller.abort(new RequestCancelledError());
  };
  res.on('close', handleDisconnect);
  req.on('aborted', handleAborted);
  return {
    signal: controller.signal,
    cleanup: () => {
      res.off('close', handleDisconnect);
      req.off('aborted', handleAborted);
    },
  };
}

export function createKeyAndAiHelperRouter(partialDeps: Partial<KeyAndAiHelperDeps> = {}): express.Router {
  const defaultLlmService = partialDeps.llmService ? undefined : new LLMService();
  const resolveCallerRole = partialDeps.resolveCallerRole ?? defaultResolveCallerRole;
  const hasCustomRoleResolver = typeof partialDeps.resolveCallerRole === 'function';
  const deps: KeyAndAiHelperDeps = {
    getJwtSecret:
      partialDeps.getJwtSecret ??
      (partialDeps.jwtSecret
        ? () => ({ ok: true, secret: partialDeps.jwtSecret! })
        : () => resolveStrictJwtSecret()),
    llmService: partialDeps.llmService ?? defaultLlmService!,
    getEnvGeminiKey: partialDeps.getEnvGeminiKey ?? (() => process.env.GEMINI_API_KEY),
    isSharedKeyEnabled:
      partialDeps.isSharedKeyEnabled ?? (() => process.env.ALLOW_SHARED_SERVER_GEMINI_KEY === 'true'),
    resolveCallerRole,
    isSharedKeyAuthorized:
      partialDeps.isSharedKeyAuthorized ??
      (async (caller) => {
        if (caller.isGuest) return false;
        if (!caller.hasRoleClaim || hasCustomRoleResolver) {
          const authoritativeRole = await resolveCallerRole(caller.id);
          return authoritativeRole?.trim().toUpperCase() === 'ADMIN';
        }
        return caller.role === 'ADMIN';
      }),
    resolveOwnedKeyRecord: partialDeps.resolveOwnedKeyRecord ?? defaultResolveOwnedKeyRecord,
    resolveCallerGoogleKeyRecord: partialDeps.resolveCallerGoogleKeyRecord ?? defaultResolveCallerGoogleKeyRecord,
    upstreamTimeoutMs: partialDeps.upstreamTimeoutMs ?? 30_000,
    autocompleteTimeoutMs: partialDeps.autocompleteTimeoutMs ?? Math.min(partialDeps.upstreamTimeoutMs ?? 30_000, 8_000),
    maxConcurrentPerUser: partialDeps.maxConcurrentPerUser ?? 6,
    fetchFn: partialDeps.fetchFn ?? ((input, init) => globalThis.fetch(input, init)),
  };

  const activeRequestsByUser = new Map<string, number>();
  const router = express.Router();

  const authenticateCaller = async (
    req: express.Request,
  ): Promise<{
    ok: boolean;
    caller?: VerifiedCallerIdentity;
    status?: 401 | 403 | 503;
    code?: string;
    error?: string;
  }> => {
    const secretResolution = deps.getJwtSecret();
    if (!secretResolution.ok || !secretResolution.secret) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_CONFIG_UNAVAILABLE',
        error: 'Authentication configuration is missing or insecure.',
      };
    }

    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        error: 'Authentication required',
      };
    }

    const verified = await verifyStrictBearerToken(token, secretResolution.secret);
    if (!verified.ok || !verified.caller) {
      return {
        ok: false,
        status: verified.status ?? 401,
        code: 'INVALID_TOKEN',
        error: verified.error ?? 'Invalid or expired authentication token',
      };
    }

    if (verified.caller.isGuest) {
      return {
        ok: false,
        status: 403,
        code: 'GUEST_FORBIDDEN',
        error: 'Guest sessions cannot access key validation or AI helper endpoints. Please sign in.',
      };
    }

    return { ok: true, caller: verified.caller };
  };

  const resolveKeyForAiRequest = async (
    caller: VerifiedCallerIdentity,
    customKey?: unknown,
  ): Promise<{
    ok: boolean;
    apiKey?: string;
    source?: 'caller_supplied' | 'caller_owned_db' | 'shared_server';
    status?: 400 | 403 | 422 | 503;
    code?: string;
    error?: string;
  }> => {
    const trimmedCustomKey = typeof customKey === 'string' ? customKey.trim() : '';
    const explicitKey = trimmedCustomKey && !isMaskedApiKey(trimmedCustomKey) ? trimmedCustomKey : undefined;
    if (explicitKey) {
      return { ok: true, apiKey: explicitKey, source: 'caller_supplied' };
    }

    const callerLookup = await deps.resolveCallerGoogleKeyRecord(caller.id);
    if (callerLookup.status === 'found' && callerLookup.key) {
      return { ok: true, apiKey: callerLookup.key, source: 'caller_owned_db' };
    }
    if (callerLookup.status === 'decrypt_error') {
      return {
        ok: false,
        status: 422,
        code: 'CREDENTIAL_DECRYPT_FAILED',
        error: 'Stored Google API credential could not be decrypted. Please re-enter it in Settings.',
      };
    }
    if (callerLookup.status === 'db_error') {
      return {
        ok: false,
        status: 503,
        code: 'CREDENTIAL_STORE_UNAVAILABLE',
        error: 'Credential store is temporarily unavailable. Shared fallback is disabled on lookup failure.',
      };
    }

    if (!deps.isSharedKeyEnabled()) {
      return {
        ok: false,
        status: 400,
        code: 'NO_PERSONAL_KEY',
        error: 'No personal Google API key configured. Please add your own key in Settings.',
      };
    }

    const authorizedForShared = await deps.isSharedKeyAuthorized(caller);
    if (!authorizedForShared) {
      return {
        ok: false,
        status: 403,
        code: 'SHARED_KEY_FORBIDDEN',
        error: 'Shared server API key access is restricted to authorized accounts.',
      };
    }

    const envKey = deps.getEnvGeminiKey();
    if (!envKey || !envKey.trim()) {
      return {
        ok: false,
        status: 503,
        code: 'SHARED_KEY_UNCONFIGURED',
        error: 'Shared server API key is not configured.',
      };
    }

    return { ok: true, apiKey: envKey.trim(), source: 'shared_server' };
  };

  const acquireUserSlot = (userId: string): boolean => {
    const active = activeRequestsByUser.get(userId) || 0;
    if (active >= deps.maxConcurrentPerUser) {
      return false;
    }
    activeRequestsByUser.set(userId, active + 1);
    return true;
  };

  const releaseUserSlot = (userId: string): void => {
    const active = activeRequestsByUser.get(userId) || 0;
    if (active <= 1) {
      activeRequestsByUser.delete(userId);
    } else {
      activeRequestsByUser.set(userId, active - 1);
    }
  };

  router.post('/keys/validate', async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({
        valid: false,
        status: 'INVALID',
        code: auth.code,
        error: auth.error,
      });
    }

    const { key, keyId, provider = 'google', baseUrl } = req.body || {};
    const normalizedProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : 'google';
    if (!isSupportedValidationProvider(normalizedProvider)) {
      return res.status(400).json({
        valid: false,
        status: 'INVALID',
        reasonCode: 'UNSUPPORTED_PROVIDER',
        error: `Unsupported provider for /api/keys/validate: ${normalizedProvider}`,
      });
    }

    const endpointCheck = validateProviderEndpoint(normalizedProvider, baseUrl);
    if (!endpointCheck.ok) {
      return res.status(400).json({
        valid: false,
        status: 'INVALID',
        reasonCode: 'UNTRUSTED_ENDPOINT',
        error: endpointCheck.error,
      });
    }

    const trimmedKey = typeof key === 'string' ? key.trim() : '';
    const trimmedKeyId = typeof keyId === 'string' ? keyId.trim() : '';
    if (trimmedKey && trimmedKeyId) {
      return res.status(400).json({
        valid: false,
        status: 'INVALID',
        reasonCode: 'AMBIGUOUS_CREDENTIAL_INPUT',
        error: 'Provide either a new API key or a stored keyId, not both.',
      });
    }
    if (!trimmedKey && !trimmedKeyId) {
      return res.status(400).json({
        valid: false,
        status: 'INVALID',
        reasonCode: 'EMPTY_KEY',
        error: 'API key cannot be empty',
      });
    }
    if (trimmedKey && isMaskedApiKey(trimmedKey)) {
      return res.status(400).json({
        valid: false,
        status: 'INVALID',
        reasonCode: 'INVALID_CREDENTIALS',
        error: 'Masked API key placeholder cannot be validated. Provide the stored keyId or a new API key.',
      });
    }

    let candidateKey: string;
    let trustedBaseUrl: string | undefined = endpointCheck.normalizedBaseUrl;

    if (trimmedKey) {
      candidateKey = trimmedKey;
    } else {
      const lookup = await deps.resolveOwnedKeyRecord(auth.caller.id, trimmedKeyId);
      if (lookup.status === 'not_found') {
        return res.status(404).json({
          valid: false,
          status: 'INVALID',
          reasonCode: 'KEY_NOT_FOUND',
          error: 'API key not found or access denied',
        });
      }
      if (lookup.status === 'decrypt_error') {
        return res.status(422).json({
          valid: false,
          status: 'UNVERIFIED',
          reasonCode: 'CREDENTIAL_DECRYPT_FAILED',
          error: 'Stored credential could not be decrypted. Please re-enter your API key.',
        });
      }
      if (lookup.status === 'db_error') {
        return res.status(503).json({
          valid: false,
          status: 'UNVERIFIED',
          reasonCode: 'CREDENTIAL_STORE_UNAVAILABLE',
          error: 'Credential store temporarily unavailable.',
        });
      }

      const storedProvider = (lookup.provider || 'google').trim().toLowerCase();
      if (storedProvider !== normalizedProvider) {
        return res.status(400).json({
          valid: false,
          status: 'INVALID',
          reasonCode: 'PROVIDER_MISMATCH',
          error: `Stored credential is not compatible with the ${PROVIDER_DISPLAY_META[normalizedProvider].label} provider.`,
        });
      }

      const storedEndpointCheck = validateProviderEndpoint(normalizedProvider, lookup.baseUrl);
      if (!storedEndpointCheck.ok) {
        return res.status(400).json({
          valid: false,
          status: 'INVALID',
          reasonCode: 'UNTRUSTED_STORED_ENDPOINT',
          error: storedEndpointCheck.error,
        });
      }

      candidateKey = lookup.key || '';
      trustedBaseUrl = storedEndpointCheck.normalizedBaseUrl ?? trustedBaseUrl;
    }

    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        valid: false,
        status: 'UNVERIFIED',
        reasonCode: 'RATE_LIMITED',
        error: 'Too many concurrent validation requests. Please try again shortly.',
      });
    }

    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement: Promise<void> = Promise.resolve();
    const runUpstream = <T>(op: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      const tracked = startUpstreamOperation(op, deps.upstreamTimeoutMs, disconnect.signal);
      pendingUpstreamSettlement = pendingUpstreamSettlement.then(
        () => tracked.settledPromise,
        () => tracked.settledPromise,
      );
      return tracked.promise;
    };

    try {
      const providerFetch = deps.fetchFn!;

      if (normalizedProvider === 'openrouter') {
        const apiBase = trustedBaseUrl || OFFICIAL_OPENROUTER_API_BASE;
        const headers = {
          Authorization: `Bearer ${candidateKey}`,
          Accept: 'application/json',
          'X-Title': 'DevGenie',
        };

        try {
          await runUpstream(async (signal) => {
            const keyRes = await providerFetch(`${apiBase}/key`, {
              method: 'GET',
              headers,
              redirect: 'manual',
              signal,
            });
            if (!keyRes.ok) {
              const message = await readUpstreamErrorDetails(keyRes);
              const err: any = new Error(message);
              err.status = keyRes.status;
              throw err;
            }
          });
        } catch (keyErr: any) {
          if (isCancelledError(keyErr)) {
            if (!res.writableEnded) {
              return res.status(499).json({
                valid: false,
                status: 'UNVERIFIED',
                reasonCode: 'UNKNOWN_ERROR',
                code: 'REQUEST_CANCELLED',
                error: 'Validation request was cancelled.',
              });
            }
            return;
          }
          const classified = classifyValidationError(keyErr, 'openrouter');
          console.warn(
            '[KeyValidation] OpenRouter probe failed:',
            classified.reasonCode,
            redactSecretFromText(keyErr?.message || 'Unknown error', candidateKey),
          );
          return res.json({
            valid: false,
            status: classified.status,
            reasonCode: classified.reasonCode,
            error: classified.message,
          });
        }

        try {
          const models = await runUpstream(async (signal) => {
            const modelsRes = await providerFetch(`${apiBase}/models`, {
              method: 'GET',
              headers,
              redirect: 'manual',
              signal,
            });
            if (!modelsRes.ok) {
              const message = await readUpstreamErrorDetails(modelsRes);
              const err: any = new Error(message);
              err.status = modelsRes.status;
              throw err;
            }
            const json = await modelsRes.json().catch(() => null);
            return mapOpenAiCompatibleModels(json, 'OpenRouter');
          });

          if (models.length > 0) {
            return res.json({
              valid: true,
              status: 'VALID' satisfies ValidationStatus,
              reasonCode: 'MODELS_DISCOVERED' satisfies ValidationReasonCode,
              models,
              discoveredModels: models,
            });
          }

          return res.json({
            valid: true,
            status: 'VALID' satisfies ValidationStatus,
            reasonCode: 'PROBE_VERIFIED' satisfies ValidationReasonCode,
            discoveredModels: [],
            warning:
              'Credential verified with OpenRouter; live model discovery returned an empty list.',
          });
        } catch (modelsErr: any) {
          if (isCancelledError(modelsErr)) {
            if (!res.writableEnded) {
              return res.status(499).json({
                valid: false,
                status: 'UNVERIFIED',
                reasonCode: 'UNKNOWN_ERROR',
                code: 'REQUEST_CANCELLED',
                error: 'Validation request was cancelled.',
              });
            }
            return;
          }
          console.warn(
            '[KeyValidation] OpenRouter model discovery unavailable after key verification:',
            redactSecretFromText(modelsErr?.message || 'Unknown error', candidateKey),
          );
          return res.json({
            valid: true,
            status: 'VALID' satisfies ValidationStatus,
            reasonCode: 'PROBE_VERIFIED' satisfies ValidationReasonCode,
            discoveredModels: [],
            warning:
              'Credential verified with OpenRouter; live model discovery is temporarily unavailable.',
          });
        }
      }

      if (normalizedProvider === 'openai' || normalizedProvider === 'nvidia') {
        const meta = PROVIDER_DISPLAY_META[normalizedProvider];
        const apiBase =
          trustedBaseUrl ||
          (normalizedProvider === 'nvidia' ? OFFICIAL_NVIDIA_API_BASE : OFFICIAL_OPENAI_API_BASE);
        try {
          const models = await runUpstream(async (signal) => {
            const modelsRes = await providerFetch(`${apiBase}/models`, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${candidateKey}`,
                Accept: 'application/json',
              },
              redirect: 'manual',
              signal,
            });
            if (!modelsRes.ok) {
              const message = await readUpstreamErrorDetails(modelsRes);
              const err: any = new Error(message);
              err.status = modelsRes.status;
              throw err;
            }
            const json = await modelsRes.json().catch(() => null);
            return mapOpenAiCompatibleModels(json, meta.label);
          });

          const nvidiaNote =
            normalizedProvider === 'nvidia'
              ? ' Note: NVIDIA NIM /v1/models does not always confirm chat inference entitlements.'
              : undefined;

          if (models.length > 0) {
            return res.json({
              valid: true,
              status: 'VALID' satisfies ValidationStatus,
              reasonCode: 'MODELS_DISCOVERED' satisfies ValidationReasonCode,
              models,
              discoveredModels: models,
              ...(nvidiaNote ? { warning: nvidiaNote.trim() } : {}),
            });
          }

          return res.json({
            valid: true,
            status: 'VALID' satisfies ValidationStatus,
            reasonCode: 'PROBE_VERIFIED' satisfies ValidationReasonCode,
            discoveredModels: [],
            warning: `Credential verified with ${meta.label}; live model discovery returned an empty list.${nvidiaNote ?? ''}`,
          });
        } catch (providerErr: any) {
          if (isCancelledError(providerErr)) {
            if (!res.writableEnded) {
              return res.status(499).json({
                valid: false,
                status: 'UNVERIFIED',
                reasonCode: 'UNKNOWN_ERROR',
                code: 'REQUEST_CANCELLED',
                error: 'Validation request was cancelled.',
              });
            }
            return;
          }
          const classified = classifyValidationError(providerErr, normalizedProvider);
          console.warn(
            `[KeyValidation] ${meta.label} probe failed:`,
            classified.reasonCode,
            redactSecretFromText(providerErr?.message || 'Unknown error', candidateKey),
          );
          return res.json({
            valid: false,
            status: classified.status,
            reasonCode: classified.reasonCode,
            error: classified.message,
          });
        }
      }

      const ai = deps.llmService.getClient(candidateKey, trustedBaseUrl, 'google');

      try {
        const models: ValidatedModelSummary[] = await runUpstream(async (signal) => {
          const pager = await ai.models.list({ config: { abortSignal: signal } });
          const collected: ValidatedModelSummary[] = [];

          if (pager && typeof pager[Symbol.asyncIterator] === 'function') {
            for await (const m of pager as AsyncIterable<any>) {
              if (signal.aborted) {
                throw signal.reason instanceof Error ? signal.reason : new RequestCancelledError();
              }
              collected.push({
                id: m.name?.replace(/^models\//, '') || m.name,
                displayName: m.displayName || m.name,
                description: m.description || '',
                supportedGenerationMethods: m.supportedGenerationMethods || [],
              });
            }
          } else if (Array.isArray(pager?.models)) {
            for (const m of pager.models) {
              collected.push({
                id: m.name?.replace(/^models\//, '') || m.name,
                displayName: m.displayName || m.name,
                description: m.description || '',
                supportedGenerationMethods: m.supportedGenerationMethods || [],
              });
            }
          }
          return collected;
        });

        if (models.length > 0) {
          return res.json({
            valid: true,
            status: 'VALID' satisfies ValidationStatus,
            reasonCode: 'MODELS_DISCOVERED' satisfies ValidationReasonCode,
            models,
            discoveredModels: models,
          });
        }

        return res.json({
          valid: false,
          status: 'UNVERIFIED' satisfies ValidationStatus,
          reasonCode: 'EMPTY_MODEL_RESPONSE' satisfies ValidationReasonCode,
          discoveredModels: [],
          suggestedModels: SUGGESTED_GOOGLE_MODELS,
          error: 'Google API returned an empty model list without verifiable model availability.',
        });
      } catch (listError: any) {
        if (isCancelledError(listError)) {
          if (!res.writableEnded) {
            return res.status(499).json({
              valid: false,
              status: 'UNVERIFIED',
              reasonCode: 'UNKNOWN_ERROR',
              code: 'REQUEST_CANCELLED',
              error: 'Validation request was cancelled.',
            });
          }
          return;
        }
        if (!isUnsupportedListProbeError(listError)) {
          const classified = classifyValidationError(listError, 'google');
          console.warn(
            '[KeyValidation] Probe failed:',
            classified.reasonCode,
            redactSecretFromText(listError?.message || 'Unknown error', candidateKey),
          );
          return res.json({
            valid: false,
            status: classified.status,
            reasonCode: classified.reasonCode,
            error: classified.message,
          });
        }

        try {
          await runUpstream((signal) =>
            ai.models.countTokens({
              model: 'gemini-2.5-flash',
              contents: 'test',
              config: { abortSignal: signal },
            }),
          );
          return res.json({
            valid: true,
            status: 'VALID' satisfies ValidationStatus,
            reasonCode: 'PROBE_VERIFIED' satisfies ValidationReasonCode,
            discoveredModels: [],
            suggestedModels: SUGGESTED_GOOGLE_MODELS,
            warning:
              'Credential verified via token-count probe; live model discovery is unavailable. Suggested models are not discovered capabilities.',
          });
        } catch (probeError: any) {
          if (isCancelledError(probeError)) {
            if (!res.writableEnded) {
              return res.status(499).json({
                valid: false,
                status: 'UNVERIFIED',
                reasonCode: 'UNKNOWN_ERROR',
                code: 'REQUEST_CANCELLED',
                error: 'Validation request was cancelled.',
              });
            }
            return;
          }
          const classified = classifyValidationError(probeError, 'google');
          console.warn(
            '[KeyValidation] Fallback probe failed:',
            classified.reasonCode,
            redactSecretFromText(probeError?.message || 'Unknown error', candidateKey),
          );
          return res.json({
            valid: false,
            status: classified.status,
            reasonCode: classified.reasonCode,
            error: classified.message,
          });
        }
      }
    } catch (err: any) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({
            valid: false,
            status: 'UNVERIFIED',
            code: 'REQUEST_CANCELLED',
            error: 'Validation request was cancelled.',
          });
        }
        return;
      }
      const classified = classifyValidationError(err, normalizedProvider);
      const correlationId = generateSafeCorrelationId('key');
      console.error(
        '[KeyValidation] Unexpected error:',
        classified.reasonCode,
        correlationId,
        redactSecretFromText(err?.message || 'Authentication probe failed', candidateKey),
      );
      return res.status(502).json({
        valid: false,
        status: classified.status,
        reasonCode: classified.reasonCode,
        correlationId,
        error: classified.message,
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller!.id);
      });
    }
  });

  router.post('/ai/enhance-prompt', async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({ code: 'INVALID_INPUT', error: 'Prompt is required' });
    }
    if (prompt.length > 100_000) {
      return res.status(400).json({ code: 'INPUT_TOO_LARGE', error: 'Prompt exceeds maximum allowed length' });
    }

    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }

    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: 'TOO_MANY_CONCURRENT_REQUESTS',
        error: 'Too many concurrent AI requests. Please wait for an active request to finish.',
      });
    }

    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement: Promise<void> = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, undefined, 'google');
      const tracked = startUpstreamOperation<any>(
        (signal) =>
          ai.models.generateContent({
            model: 'gemini-3.1-flash-lite',
            contents: `You are a prompt engineering expert. Rewrite the user's prompt to be more descriptive, detailed, and structured for an LLM to follow perfectly. Do not change the intent, just improve clarity and depth. Output ONLY the improved prompt text. User prompt: "${prompt}"`,
            config: { abortSignal: signal },
          }),
        deps.upstreamTimeoutMs,
        disconnect.signal,
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;
      return res.json({ enhancedPrompt: (response?.text || '').trim() });
    } catch (err: any) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: 'REQUEST_CANCELLED', error: 'Request cancelled.' });
        }
        return;
      }
      const status = isTimeoutError(err) ? 504 : 502;
      return res.status(status).json({
        code: status === 504 ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
        correlationId: generateSafeCorrelationId('ai'),
        error: redactSecretFromText(err?.message || 'Failed to enhance prompt', cred.apiKey),
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller!.id);
      });
    }
  });

  router.post('/ai/autocomplete', async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string') {
      return res.status(400).json({ code: 'INVALID_INPUT', error: 'Prompt must be a string' });
    }
    if (prompt.length < 3) {
      return res.json({ suggestion: '' });
    }
    if (prompt.length > 50_000) {
      return res.status(400).json({ code: 'INPUT_TOO_LARGE', error: 'Prompt exceeds maximum allowed length' });
    }

    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }

    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: 'TOO_MANY_CONCURRENT_REQUESTS',
        error: 'Too many concurrent AI requests.',
      });
    }

    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement: Promise<void> = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, undefined, 'google');
      const tracked = startUpstreamOperation<any>(
        (signal) =>
          ai.models.generateContent({
            model: 'gemini-3.8-flash',
            contents: `You are an AI autocomplete engine for an AI coding assistant.
The user is currently typing a message: "${prompt}"
Complete their current thought/sentence contextually. 
Output ONLY the remaining words to complete their thought, without repeating what they already typed.
If you think the sentence is already complete or no completion makes sense, output exactly nothing (an empty string).
Do not include quotes or intro phrases.
`,
            config: { abortSignal: signal },
          }),
        deps.autocompleteTimeoutMs ?? deps.upstreamTimeoutMs,
        disconnect.signal,
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;
      let text = response?.text?.trim() || '';
      if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
        text = text.slice(1, -1);
      }
      return res.json({ suggestion: text });
    } catch (err: any) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: 'REQUEST_CANCELLED', error: 'Request cancelled.' });
        }
        return;
      }
      if (isTimeoutError(err)) {
        return res.status(504).json({ code: 'UPSTREAM_TIMEOUT', error: 'Upstream autocomplete request timed out.' });
      }
      return res.json({ suggestion: '' });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller!.id);
      });
    }
  });

  router.post('/ai/create-skill', async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }

    const { description, customKey } = req.body || {};
    if (typeof description !== 'string' || description.trim().length === 0) {
      return res.status(400).json({ code: 'INVALID_INPUT', error: 'Description is required' });
    }
    if (description.length > 20_000) {
      return res.status(400).json({ code: 'INPUT_TOO_LARGE', error: 'Description exceeds maximum allowed length' });
    }

    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }

    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: 'TOO_MANY_CONCURRENT_REQUESTS',
        error: 'Too many concurrent AI requests.',
      });
    }

    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement: Promise<void> = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, undefined, 'google');
      const Type = deps.llmService.getTypeEnum();
      const tracked = startUpstreamOperation<any>(
        (signal) =>
          ai.models.generateContent({
            model: 'gemini-3.8-flash',
            config: {
              abortSignal: signal,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  description: { type: Type.STRING },
                  systemPrompt: { type: Type.STRING },
                  icon: {
                    type: Type.STRING,
                    description: 'One of: Code2, Palette, Server, Cpu, Database, Cloud, Shield',
                  },
                },
                required: ['name', 'description', 'systemPrompt', 'icon'],
              },
            },
            contents: `Generate a new AI developer skill profile based on this request: "${description}".`,
          }),
        deps.upstreamTimeoutMs,
        disconnect.signal,
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;

      const data = JSON.parse(response?.text || '{}');
      return res.json({
        skill: {
          name: String(data.name || 'Custom Skill'),
          description: String(data.description || description.slice(0, 120)),
          systemPrompt: String(data.systemPrompt || ''),
          icon: String(data.icon || 'Cpu'),
          id: `custom-${Date.now()}`,
          isCustom: true,
        },
      });
    } catch (err: any) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: 'REQUEST_CANCELLED', error: 'Request cancelled.' });
        }
        return;
      }
      const status = isTimeoutError(err) ? 504 : 502;
      return res.status(status).json({
        code: status === 504 ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
        correlationId: generateSafeCorrelationId('ai'),
        error: redactSecretFromText(err?.message || 'Failed to create skill', cred.apiKey),
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller!.id);
      });
    }
  });

  router.post('/ai/generate-image', async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({ code: 'INVALID_INPUT', error: 'Prompt is required' });
    }
    if (prompt.length > 20_000) {
      return res.status(400).json({ code: 'INPUT_TOO_LARGE', error: 'Prompt exceeds maximum allowed length' });
    }

    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }

    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: 'TOO_MANY_CONCURRENT_REQUESTS',
        error: 'Too many concurrent AI requests.',
      });
    }

    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement: Promise<void> = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, undefined, 'google');
      const tracked = startUpstreamOperation<any>(
        (signal) =>
          ai.models.generateContent({
            model: 'gemini-3.1-flash-image',
            contents: { parts: [{ text: prompt }] },
            config: {
              abortSignal: signal,
              imageConfig: { aspectRatio: '1:1' },
            },
          }),
        deps.upstreamTimeoutMs,
        disconnect.signal,
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;

      for (const part of response?.candidates?.[0]?.content?.parts || []) {
        const inlineData = part?.inlineData;
        if (!inlineData || typeof inlineData.data !== 'string') {
          continue;
        }
        const mimeType = typeof inlineData.mimeType === 'string' ? inlineData.mimeType.trim().toLowerCase() : '';
        if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
          continue;
        }
        const cleanBase64 = inlineData.data.replace(/[\r\n\s]/g, '');
        if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
          continue;
        }
        const decodedBytes = Buffer.from(cleanBase64, 'base64').byteLength;
        if (decodedBytes <= 0 || decodedBytes > MAX_IMAGE_BYTES) {
          return res.status(502).json({
            code: 'MEDIA_SIZE_OUT_OF_BOUNDS',
            error: 'Generated image size exceeded permitted bounds.',
          });
        }
        return res.json({
          imageUrl: `data:${mimeType};base64,${cleanBase64}`,
        });
      }

      return res.status(502).json({
        code: 'INVALID_MEDIA_RESPONSE',
        error: 'No valid image data returned from model.',
      });
    } catch (err: any) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: 'REQUEST_CANCELLED', error: 'Request cancelled.' });
        }
        return;
      }
      const status = isTimeoutError(err) ? 504 : 502;
      return res.status(status).json({
        code: status === 504 ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
        correlationId: generateSafeCorrelationId('ai'),
        error: redactSecretFromText(err?.message || 'Image generation failed', cred.apiKey),
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller!.id);
      });
    }
  });

  router.post('/ai/generate-video', async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }

    const { prompt } = req.body || {};
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({ code: 'INVALID_INPUT', error: 'Prompt is required' });
    }
    if (prompt.length > 20_000) {
      return res.status(400).json({ code: 'INPUT_TOO_LARGE', error: 'Prompt exceeds maximum allowed length' });
    }

    // Video generation (Veo) requires async operations (generateVideos / getVideosOperation),
    // polling, durable jobs, and artifact storage assigned to P03-C / P04. Fail honestly without
    // invoking generateContent or returning sample-video fallbacks.
    return res.status(501).json({
      status: 'DEFERRED',
      supported: false,
      milestone: 'P03-C / P04',
      code: 'VIDEO_GENERATION_DEFERRED',
      error:
        'Video generation is currently deferred (P03-C / P04) because Veo requires asynchronous operation polling and durable artifact storage.',
    });
  });

  return router;
}

export const router = createKeyAndAiHelperRouter();
