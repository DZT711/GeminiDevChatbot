import express from 'express';
import * as jose from 'jose';
import { db } from '../db/index.js';
import { eq, sql } from 'drizzle-orm';
import { decryptKeyStrict, CredentialDecryptionError } from '../lib/encryption.js';
import { di } from '../di.js';
import { CLASSIFICATION_MODEL, DEFAULT_CHAT_MODEL } from '../agent/agent.config.js';
import { isSupportedServerProvider } from '../services/llmService.js';
import {
  AuthConfigUnavailableError,
  resolveStrictJwtSecret,
  type JwtSecretResolution,
} from '../lib/jwtConfig.js';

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

export async function resolveGoogleApiKey(userId: string, customKey?: string, provider?: string, keyId?: string): Promise<string | undefined> {
  if (customKey) return customKey;

  const normalizedProvider = typeof provider === 'string' && provider.trim() ? provider.trim().toLowerCase() : undefined;
  const normalizedKeyId = typeof keyId === 'string' && keyId.trim() ? keyId.trim() : undefined;
  const isGoogleTarget = !normalizedProvider || normalizedProvider === 'google';

  // Query database first for configured user-specific keys matching the requested provider
  try {
    const dbKey = await txWithUser(userId, async (tx) => {
      const { userPreferences, apiKeys } = await import('../db/schema.js');
      const userKeys = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));

      if (normalizedKeyId) {
        const explicitKey = userKeys.find((k) => k.id === normalizedKeyId);
        if (explicitKey && explicitKey.key && matchesRequestedProvider(explicitKey.provider, normalizedProvider)) {
          return decryptKeyStrict(explicitKey.key);
        }
        return undefined;
      }

      const [prefs] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
      if (prefs?.activeKeyId) {
        const userKey = userKeys.find((k) => k.id === prefs.activeKeyId);
        if (userKey && userKey.key && matchesRequestedProvider(userKey.provider, normalizedProvider)) {
          return decryptKeyStrict(userKey.key);
        }
      }

      if (normalizedProvider) {
        const matchingKey = userKeys.find((k) => matchesRequestedProvider(k.provider, normalizedProvider));
        if (matchingKey && matchingKey.key) {
          return decryptKeyStrict(matchingKey.key);
        }
        return undefined;
      }

      const anyGoogleKey = userKeys.find((k) => !k.provider || k.provider.toLowerCase() === 'google') ?? userKeys[0];
      if (anyGoogleKey && anyGoogleKey.key) {
        return decryptKeyStrict(anyGoogleKey.key);
      }
      return undefined;
    });

    if (dbKey) {
      return dbKey;
    }
  } catch (err) {
    if (err instanceof CredentialDecryptionError) {
      throw err;
    }
    // If user tx failed or RLS blocked, continue only when resolving Google system keys
  }

  // Never hand out Google/Admin/env GEMINI_API_KEY credentials for non-Google providers
  if (!isGoogleTarget) {
    return undefined;
  }

  // Query database for any active/admin configured Google key (fallback for Google paths)
  try {
    const { apiKeys: apiKeysTable, users: usersTable, userPreferences: prefsTable } = await import('../db/schema.js');
    const adminUsers = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.role, 'ADMIN'));
    for (const admin of adminUsers) {
      const [adminPref] = await db.select().from(prefsTable).where(eq(prefsTable.userId, admin.id));
      if (adminPref?.activeKeyId) {
        const [k] = await db.select().from(apiKeysTable).where(eq(apiKeysTable.id, adminPref.activeKeyId));
        if (k?.key && matchesRequestedProvider(k.provider, 'google')) {
          try {
            const dec = decryptKeyStrict(k.key);
            if (dec && dec.trim() !== '') return dec;
          } catch {
            // Skip unreadable admin key
          }
        }
      }
      const adminKeys = await db.select().from(apiKeysTable).where(eq(apiKeysTable.userId, admin.id));
      const match = adminKeys.find((k) => matchesRequestedProvider(k.provider, 'google'));
      if (match?.key) {
        try {
          const dec = decryptKeyStrict(match.key);
          if (dec && dec.trim() !== '') return dec;
        } catch {
          // Skip unreadable key
        }
      }
    }

    const allKeys = await db.select().from(apiKeysTable);
    const candidate = allKeys.find((k) => matchesRequestedProvider(k.provider, 'google'));
    if (candidate?.key) {
      try {
        const dec = decryptKeyStrict(candidate.key);
        if (dec && dec.trim() !== '') return dec;
      } catch {
        // Skip unreadable key
      }
    }
  } catch {
    // Continue to env fallback
  }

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

export async function determineRoutingStrategy(userQuery: string, apiKey: string, provider?: string, customBaseUrl?: string, userId?: string): Promise<'USE_RAG' | 'DIRECT_CHAT'> {
  try {
    if (provider && !isSupportedServerProvider(provider)) {
      return 'DIRECT_CHAT';
    }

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
        return 'DIRECT_CHAT';
      }
    }

    const aiInstance = di.llmService.getClient(routeApiKey, routeBaseUrl, routeProvider);
    const systemPrompt = `You are an elite AI Router designed to analyze developer queries and routing them accurately to either RAG or DIRECT chat paths.
Determine whether the user query is specific to this codebase/repository context, or if it is a general coding question/normal conversation.
- Classify as 'USE_RAG' if the query explicitly or implicitly mentions project source code, file paths, structural logic, database schemas, or verified solutions previously stored in the database. E.g., queries asking about "how is the login structured", "where are user accounts stored", "show me schema.ts implementation", "how to build/start the app", "db connections", "RAG function logic".
- Classify as 'DIRECT_CHAT' if it's a generic coding question (e.g., "how to write a for-loop in typescript", "explain closure in javascript"), general greeting, conversational filler, or a generic logical puzzle.
You MUST follow these rules strictly:
1. Return ONLY the string literal 'USE_RAG' or 'DIRECT_CHAT' in plain text.
2. Absolutely NO markdown block (such as \`\`\`), no punctuation, and no conversational padding.
3. Be highly decisive and favor 'USE_RAG' if there is any doubt or context clues pointing to the local repository files/structure.`;
    let responseText: string | undefined;
    const modelsToTry: string[] = Array.from(new Set([CLASSIFICATION_MODEL, DEFAULT_CHAT_MODEL]));
    for (let i = 0; i < modelsToTry.length; i++) {
      const modelCandidate = modelsToTry[i];
      try {
        const response = await aiInstance.models.generateContent({
          model: modelCandidate,
          contents: userQuery,
          config: {
            systemInstruction: systemPrompt,
            temperature: 0.0,
          }
        });
        if (response?.text) {
          responseText = response.text;
          break;
        }
      } catch (classifyErr: unknown) {
        if (i < modelsToTry.length - 1) {
          console.warn(`[AI Query Router] Classifier model '${modelCandidate}' hit limits, trying fallback '${modelsToTry[i + 1]}'`);
          continue;
        }
        throw classifyErr;
      }
    }

    const result = responseText?.trim() || 'DIRECT_CHAT';
    console.log(`[AI Query Router] Query classified as: "${result}" for query: "${userQuery}"`);
    if (result.includes('USE_RAG')) {
      return 'USE_RAG';
    }
    return 'DIRECT_CHAT';
  } catch (e: unknown) {
    const errorMsg = (e as Error)?.message || String(e);
    const isRateLimitOrQuota = errorMsg.includes('429') || errorMsg.includes('RESOURCE_EXHAUSTED') || errorMsg.toLowerCase().includes('quota');
    const is503 = errorMsg.includes('503') || errorMsg.includes('UNAVAILABLE');
    if (is503 || isRateLimitOrQuota) {
      console.info(`[AI Query Router] Classifier temporarily rate-limited or congested, clean fallback to DIRECT_CHAT`);
    } else {
      console.warn('[AI Query Router] Classifier fallback to DIRECT_CHAT:', errorMsg.slice(0, 120));
    }
    return 'DIRECT_CHAT';
  }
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

