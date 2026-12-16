import * as jose from 'jose';

export const KNOWN_INSECURE_JWT_SECRETS = new Set<string>([
  'fallback-secret-for-dev-123456',
  'fallback-secret-for-development-do-not-use-in-prod',
  'fallback-encryption-key-for-dev-123456',
  'secret',
  'changeme',
  'dev-secret',
  'your_jwt_secret',
  'my_jwt_secret',
  'password',
  '123456',
  'test',
]);

export const MIN_JWT_SECRET_LENGTH = 32;

export type JwtSecretResolution = {
  ok: boolean;
  secret?: Uint8Array;
  reason?: string;
};

export function validateJwtSecretValue(rawSecret: unknown): JwtSecretResolution {
  if (typeof rawSecret !== 'string') {
    return { ok: false, reason: 'JWT_SECRET is not configured' };
  }

  const trimmed = rawSecret.trim();
  if (!trimmed) {
    return { ok: false, reason: 'JWT_SECRET is empty' };
  }

  const normalized = trimmed.toLowerCase();
  if (
    KNOWN_INSECURE_JWT_SECRETS.has(normalized) ||
    normalized.startsWith('fallback-secret') ||
    normalized.startsWith('your_') ||
    normalized.startsWith('my_')
  ) {
    return { ok: false, reason: 'JWT_SECRET matches a known insecure fallback value' };
  }

  const byteLength = Buffer.byteLength(trimmed, 'utf8');
  if (byteLength < MIN_JWT_SECRET_LENGTH) {
    return {
      ok: false,
      reason: `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} bytes for HS256`,
    };
  }

  return { ok: true, secret: new TextEncoder().encode(trimmed) };
}

export function resolveStrictJwtSecret(
  ...args: [string | undefined] | []
): JwtSecretResolution {
  const raw = args.length > 0 ? args[0] : process.env.JWT_SECRET;
  return validateJwtSecretValue(raw);
}

export function extractBearerToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token.split('.').length !== 3) {
    return null;
  }
  return token;
}

export class AuthConfigUnavailableError extends Error {
  public readonly code = 'AUTH_CONFIG_UNAVAILABLE';
  public readonly status = 503;

  constructor(message = 'Authentication configuration is missing or insecure.') {
    super(message);
    this.name = 'AuthConfigUnavailableError';
  }
}

export interface VerifiedCallerIdentity {
  id: string;
  email?: string;
  role: string;
  hasRoleClaim: boolean;
  isGuest: boolean;
}

export function isGuestIdentityClaims(payload: jose.JWTPayload): boolean {
  if (payload.isGuest === true) return true;
  if (typeof payload.role === 'string' && payload.role.trim().toUpperCase() === 'GUEST') return true;
  if (typeof payload.id === 'string' && payload.id.trim() === '00000000-0000-0000-0000-000000000000') return true;
  if (typeof payload.email === 'string') {
    const email = payload.email.trim().toLowerCase();
    if (email.endsWith('@guest.local') || email === 'system_guest@devgenie.local') {
      return true;
    }
  }
  return false;
}

export async function verifyStrictBearerToken(
  token: string,
  secret: Uint8Array,
): Promise<{
  ok: boolean;
  caller?: VerifiedCallerIdentity;
  status?: 401 | 403;
  error?: string;
}> {
  let payload: jose.JWTPayload;
  try {
    const verified = await jose.jwtVerify(token, secret, {
      algorithms: ['HS256'],
    });
    payload = verified.payload;
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired authentication token' };
  }

  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  if (!id) {
    return { ok: false, status: 401, error: 'Authentication token missing required identity claim' };
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return { ok: false, status: 401, error: 'Authentication token missing required expiration claim' };
  }

  const isGuest = isGuestIdentityClaims(payload);
  const hasRoleClaim = typeof payload.role === 'string' && payload.role.trim().length > 0;
  const role = hasRoleClaim ? (payload.role as string).trim().toUpperCase() : 'USER';

  return {
    ok: true,
    caller: {
      id,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      role,
      hasRoleClaim,
      isGuest,
    },
  };
}

