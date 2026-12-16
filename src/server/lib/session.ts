import { SignJWT, jwtVerify } from 'jose';
import { AuthConfigUnavailableError, resolveStrictJwtSecret } from './jwtConfig.js';

function getSecret(): Uint8Array {
  const res = resolveStrictJwtSecret();
  if (!res.ok || !res.secret) {
    throw new AuthConfigUnavailableError(res.reason || 'JWT_SECRET is missing or insecure');
  }
  return res.secret;
}

/**
 * Sign a JWT that expires in 7 days.
 * @param payload
 * @returns signed JWT string
 */
export async function createSession(payload: any) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getSecret());
}

/**
 * Verify a JWT and return its payload, or null if invalid/expired.
 * Fails closed if JWT configuration is unavailable.
 */
export async function verifySession(token: string) {
  const secret = getSecret();
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    return payload;
  } catch {
    return null;
  }
}

