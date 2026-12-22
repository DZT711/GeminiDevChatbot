import express from 'express';
import * as jose from 'jose';
import { db } from '../db/index.js';
import { eq, sql } from 'drizzle-orm';
import { decryptKeyStrict, CredentialDecryptionError } from '../lib/encryption.js';
import { di } from '../di.js';
import { CLASSIFICATION_MODEL } from '../agent/agent.config.js';
import { isSupportedServerProvider } from '../services/llmService.js';
import {
  AuthConfigUnavailableError,
  resolveStrictJwtSecret,
  type JwtSecretResolution,
} from '../lib/jwtConfig.js';
import { isMaskedApiKey } from '../../shared/streamingProtocol.js';
import {
  type ExecutionMode,
  normalizeExecutionMode,
  classifyProviderError,
} from '../../shared/executionModes.js';
import {
  routeIntentLocally,
  type LocalRouteReason,
} from '../services/routing/intentRouter.js';

export { AuthConfigUnavailableError };

export function isAuthConfigError(err: unknown): err is AuthConfigUnavailableError {
  return (
    err instanceof AuthConfigUnavailableError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { code?: string }).code === 'AUTH_CONFIG_UNAVAILABLE')
  );
}

export async function txWithUser<T>(userId: string, callback: (tx: any) => Promise<T>): Promise<T> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
    return await callback(tx);
  });
}

function matchesRequestedProvider(storedProvider: string | null | undefined, requestedProvider?: string): boolean {
  const normalizedReq = typeof requestedProvider === 'string' ? requestedProvider.trim().toLowerCase() : '';
  const normalizedStored = typeof storedProvider === 'string' ? storedProvider.trim().toLowerCase() : 'google';
  if (!normalizedReq) return true;
  return normalizedStored === normalizedReq;
}

export interface CredentialTimingBreakdown {
  credentialLookupMs?: number;
  credentialDecryptMs?: number;
}

export async function resolveGoogleApiKey(
  userId: string,
  customKey?: string,
  provider?: string,
  keyId?: string,
  timingsOut?: CredentialTimingBreakdown,
): Promise<string | undefined> {
  const normalizedCustomKey = typeof customKey === 'string' ? customKey.trim() : '';
  if (normalizedCustomKey && !isMaskedApiKey(normalizedCustomKey)) {
    if (timingsOut) {
      timingsOut.credentialLookupMs = 0;
      timingsOut.credentialDecryptMs = 0;
    }
    return normalizedCustomKey;
  }

  const normalizedProvider = typeof provider === 'string' && provider.trim() ? provider.trim().toLowerCase() : undefined;
  const normalizedKeyId = typeof keyId === 'string' && keyId.trim() ? keyId.trim() : undefined;
  const isGoogleTarget = !normalizedProvider || normalizedProvider === 'google';

  let lookupMs = 0;
  let decryptMs = 0;
  const measureDecrypt = (ciphertext: string): string => {
    const d0 = getMonotonicMs();
    try {
      return decryptKeyStrict(ciphertext);
    } finally {
      decryptMs += Math.max(0, getMonotonicMs() - d0);
    }
  };
  const flushTimings = () => {
    if (timingsOut) {
      timingsOut.credentialLookupMs = Math.round(lookupMs * 100) / 100;
      timingsOut.credentialDecryptMs = Math.round(decryptMs * 100) / 100;
    }
  };

  // Query database first for configured user-specific keys matching the requested provider
  const dbStart = getMonotonicMs();
  try {
    const dbKey = await txWithUser(userId, async (tx) => {
      const { userPreferences, apiKeys } = await import('../db/schema.js');
      const userKeys = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));

      if (normalizedKeyId) {
        const explicitKey = userKeys.find((k) => k.id === normalizedKeyId);
        if (explicitKey && explicitKey.key && matchesRequestedProvider(explicitKey.provider, normalizedProvider)) {
          return measureDecrypt(explicitKey.key);
        }
        return undefined;
      }

      const [prefs] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
      if (prefs?.activeKeyId) {
        const userKey = userKeys.find((k) => k.id === prefs.activeKeyId);
        if (userKey && userKey.key && matchesRequestedProvider(userKey.provider, normalizedProvider)) {
          return measureDecrypt(userKey.key);
        }
      }

      if (normalizedProvider) {
        const matchingKey = userKeys.find((k) => matchesRequestedProvider(k.provider, normalizedProvider));
        if (matchingKey && matchingKey.key) {
          return measureDecrypt(matchingKey.key);
        }
        return undefined;
      }

      const anyGoogleKey = userKeys.find((k) => !k.provider || k.provider.toLowerCase() === 'google') ?? userKeys[0];
      if (anyGoogleKey && anyGoogleKey.key) {
        return measureDecrypt(anyGoogleKey.key);
      }
      return undefined;
    });

    lookupMs += Math.max(0, getMonotonicMs() - dbStart - decryptMs);
    if (dbKey) {
      flushTimings();
      return dbKey;
    }
  } catch (err) {
    lookupMs += Math.max(0, getMonotonicMs() - dbStart - decryptMs);
    if (err instanceof CredentialDecryptionError) {
      flushTimings();
      throw err;
    }
    // If user tx failed or RLS blocked, continue only when resolving Google system keys
  }

  // Never hand out Google/Admin/env GEMINI_API_KEY credentials for non-Google providers
  if (!isGoogleTarget) {
    flushTimings();
    return undefined;
  }

  // Query database for any active/admin configured Google key (fallback for Google paths)
  const adminStart = getMonotonicMs();
  const prevDecryptMs = decryptMs;
  try {
    const { apiKeys: apiKeysTable, users: usersTable, userPreferences: prefsTable } = await import('../db/schema.js');
    const adminUsers = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.role, 'ADMIN'));
    for (const admin of adminUsers) {
      const [adminPref] = await db.select().from(prefsTable).where(eq(prefsTable.userId, admin.id));
      if (adminPref?.activeKeyId) {
        const [k] = await db.select().from(apiKeysTable).where(eq(apiKeysTable.id, adminPref.activeKeyId));
        if (k?.key && matchesRequestedProvider(k.provider, 'google')) {
          try {
            const dec = measureDecrypt(k.key);
            if (dec && dec.trim() !== '') {
              lookupMs += Math.max(0, getMonotonicMs() - adminStart - (decryptMs - prevDecryptMs));
              flushTimings();
              return dec;
            }
          } catch {
            // Skip unreadable admin key
          }
        }
      }
      const adminKeys = await db.select().from(apiKeysTable).where(eq(apiKeysTable.userId, admin.id));
      const match = adminKeys.find((k) => matchesRequestedProvider(k.provider, 'google'));
      if (match?.key) {
        try {
          const dec = measureDecrypt(match.key);
          if (dec && dec.trim() !== '') {
            lookupMs += Math.max(0, getMonotonicMs() - adminStart - (decryptMs - prevDecryptMs));
            flushTimings();
            return dec;
          }
        } catch {
          // Skip unreadable key
        }
      }
    }

    const allKeys = await db.select().from(apiKeysTable);
    const candidate = allKeys.find((k) => matchesRequestedProvider(k.provider, 'google'));
    if (candidate?.key) {
      try {
        const dec = measureDecrypt(candidate.key);
        if (dec && dec.trim() !== '') {
          lookupMs += Math.max(0, getMonotonicMs() - adminStart - (decryptMs - prevDecryptMs));
          flushTimings();
          return dec;
        }
      } catch {
        // Skip unreadable key
      }
    }
    lookupMs += Math.max(0, getMonotonicMs() - adminStart - (decryptMs - prevDecryptMs));
  } catch {
    lookupMs += Math.max(0, getMonotonicMs() - adminStart - (decryptMs - prevDecryptMs));
    // Continue to env fallback
  }

  flushTimings();
  return process.env.GEMINI_API_KEY;
}

export async function resolveFallbackGoogleApiKey(failedKey?: string): Promise<string | undefined> {
  try {
    const { apiKeys: apiKeysTable } = await import('../db/schema.js');
    const allKeys = await db.select().from(apiKeysTable);
    for (const k of allKeys) {
      if ((!k.provider || k.provider.toLowerCase() === 'google') && k.key) {
        try {
          const dec = decryptKeyStrict(k.key);
          if (dec && dec !== failedKey && dec.length > 10 && !dec.startsWith('dummy') && !dec.startsWith('your_')) {
            return dec;
          }
        } catch {
          // Never treat failed decryption ciphertext as a fallback key
        }
      }
    }
  } catch {
    // Ignore
  }
  return undefined;
}

export interface RoutingStrategyOptions {
  executionMode?: ExecutionMode | string;
  timeoutMs?: number;
  allowRemoteClassifier?: boolean;
}

export interface DetailedRoutingResult {
  strategy: 'USE_RAG' | 'DIRECT_CHAT' | 'USE_SANDBOX';
  reason: LocalRouteReason | 'remote_classifier_rag' | 'remote_classifier_direct' | 'remote_classifier_timeout' | 'remote_classifier_error' | 'unsupported_provider';
  classifierCalled: boolean;
  classifierDurationMs: number;
  routingDurationMs: number;
  hasExplicitToolCue: boolean;
  executionMode: ExecutionMode;
}

const DEFAULT_CLASSIFIER_TIMEOUT_MS = 1200;

function getMonotonicMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export async function determineRoutingStrategyDetailed(
  userQuery: string,
  apiKey: string,
  provider?: string,
  customBaseUrl?: string,
  userId?: string,
  options: RoutingStrategyOptions = {}
): Promise<DetailedRoutingResult> {
  const routingStarted = getMonotonicMs();
  const executionMode = normalizeExecutionMode(options.executionMode);
  const local = routeIntentLocally(userQuery, { executionMode });

  if (provider && !isSupportedServerProvider(provider)) {
    return {
      strategy: 'DIRECT_CHAT',
      reason: 'unsupported_provider',
      classifierCalled: false,
      classifierDurationMs: 0,
      routingDurationMs: Math.max(0, Math.round((getMonotonicMs() - routingStarted) * 100) / 100),
      hasExplicitToolCue: false,
      executionMode,
    };
  }

  // Deterministic local decision: ZERO remote LLM calls!
  if (!local.needsRemoteClassifier || options.allowRemoteClassifier === false) {
    const mapped: 'USE_RAG' | 'DIRECT_CHAT' | 'USE_SANDBOX' =
      local.strategy === 'RAG_KNOWLEDGE'
        ? 'USE_RAG'
        : local.strategy === 'CODE_SANDBOX'
          ? 'USE_SANDBOX'
          : 'DIRECT_CHAT';
    return {
      strategy: mapped,
      reason: local.reason,
      classifierCalled: false,
      classifierDurationMs: 0,
      routingDurationMs: Math.max(0, Math.round((getMonotonicMs() - routingStarted) * 100) / 100),
      hasExplicitToolCue: local.hasExplicitToolCue,
      executionMode,
    };
  }

  // Only reached for genuinely ambiguous AUTO-mode prompts when remote classification is permitted.
  const rawTimeout = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
    ? options.timeoutMs
    : Number(process.env.CLASSIFIER_TIMEOUT_MS || DEFAULT_CLASSIFIER_TIMEOUT_MS);
  const timeoutMs = Math.min(2500, Math.max(500, Math.round(rawTimeout || DEFAULT_CLASSIFIER_TIMEOUT_MS)));

  let routeApiKey = apiKey;
  let routeProvider = provider;
  let routeBaseUrl = customBaseUrl;

  if (provider && provider.trim().toLowerCase() !== 'google') {
    const googleKey = userId ? await resolveGoogleApiKey(userId, undefined, 'google').catch(() => undefined) : undefined;
    if (googleKey) {
      routeApiKey = googleKey;
      routeProvider = 'google';
      routeBaseUrl = undefined;
    } else {
      return {
        strategy: 'DIRECT_CHAT',
        reason: local.reason,
        classifierCalled: false,
        classifierDurationMs: 0,
        routingDurationMs: Math.max(0, Math.round((getMonotonicMs() - routingStarted) * 100) / 100),
        hasExplicitToolCue: local.hasExplicitToolCue,
        executionMode,
      };
    }
  }

  const classifierStarted = getMonotonicMs();
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  try {
    const aiInstance = di.llmService.getClient(routeApiKey, routeBaseUrl, routeProvider);
    const systemPrompt = `Classify whether the query requires repository/knowledge-base retrieval (USE_RAG) or general direct chat (DIRECT_CHAT). Reply ONLY with USE_RAG or DIRECT_CHAT.`;

    const classifyPromise = aiInstance.models.generateContent({
      model: CLASSIFICATION_MODEL,
      contents: userQuery,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.0,
        abortSignal: controller.signal,
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        const err: any = new Error(`Classifier timed out after ${timeoutMs}ms`);
        err.code = 'ETIMEDOUT';
        reject(err);
      }, timeoutMs);
    });

    // Single bounded classifier call — NEVER chain fallback models during classification (R4-03).
    const response = await Promise.race([classifyPromise, timeoutPromise]);
    const classifierDurationMs = Math.max(0, Math.round((getMonotonicMs() - classifierStarted) * 100) / 100);
    const result = response?.text?.trim() || 'DIRECT_CHAT';
    const isRag = result.includes('USE_RAG');

    return {
      strategy: isRag ? 'USE_RAG' : 'DIRECT_CHAT',
      reason: isRag ? 'remote_classifier_rag' : 'remote_classifier_direct',
      classifierCalled: true,
      classifierDurationMs,
      routingDurationMs: Math.max(0, Math.round((getMonotonicMs() - routingStarted) * 100) / 100),
      hasExplicitToolCue: isRag || local.hasExplicitToolCue,
      executionMode,
    };
  } catch (e: unknown) {
    const classifierDurationMs = Math.max(0, Math.round((getMonotonicMs() - classifierStarted) * 100) / 100);
    const classified = classifyProviderError(e, { source: 'classifier', model: CLASSIFICATION_MODEL });
    const isTimeout = classified.category === 'PROVIDER_TIMEOUT' || classified.category === 'CLIENT_CANCELLED';
    // Never log prompts/secrets and never invalidate user credentials on classifier failure.
    console.info(`[AI Query Router] Classifier skipped (${classified.category}, ${classifierDurationMs}ms); continuing with DIRECT_CHAT.`);
    return {
      strategy: 'DIRECT_CHAT',
      reason: isTimeout ? 'remote_classifier_timeout' : 'remote_classifier_error',
      classifierCalled: true,
      classifierDurationMs,
      routingDurationMs: Math.max(0, Math.round((getMonotonicMs() - routingStarted) * 100) / 100),
      hasExplicitToolCue: local.hasExplicitToolCue,
      executionMode,
    };
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

export async function determineRoutingStrategy(
  userQuery: string,
  apiKey: string,
  provider?: string,
  customBaseUrl?: string,
  userId?: string,
  options: RoutingStrategyOptions = {}
): Promise<'USE_RAG' | 'DIRECT_CHAT'> {
  const detailed = await determineRoutingStrategyDetailed(
    userQuery,
    apiKey,
    provider,
    customBaseUrl,
    userId,
    options
  );
  return detailed.strategy === 'USE_RAG' ? 'USE_RAG' : 'DIRECT_CHAT';
}

export function getControllerJwtSecret(): JwtSecretResolution {
  return resolveStrictJwtSecret();
}

export function requireControllerJwtSecret(): Uint8Array {
  const strict = resolveStrictJwtSecret();
  if (!strict.ok || !strict.secret) {
    throw new AuthConfigUnavailableError(strict.reason);
  }
  return strict.secret;
}

export async function signControllerJwt(
  payload: jose.JWTPayload,
  expiresIn: string = '7d',
): Promise<string> {
  const secret = requireControllerJwtSecret();
  return await new jose.SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secret);
}

export async function verifyControllerJwt(token: string) {
  const secret = requireControllerJwtSecret();
  return await jose.jwtVerify(token, secret, { algorithms: ['HS256'] });
}

export const getBaseUrl = (req: express.Request): string => {
  if (process.env.APP_URL) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = typeof forwardedProto === 'string'
    ? forwardedProto.split(',')[0].trim()
    : (req.secure ? 'https' : req.protocol);
  const host = req.get('x-forwarded-host') || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
};

