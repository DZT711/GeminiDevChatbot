export const OFFICIAL_GOOGLE_API_HOST = 'generativelanguage.googleapis.com';
export const OFFICIAL_GOOGLE_API_ORIGIN = `https://${OFFICIAL_GOOGLE_API_HOST}`;
export const OFFICIAL_OPENROUTER_HOST = 'openrouter.ai';

export type GoogleEndpointValidationResult = {
  ok: boolean;
  normalizedBaseUrl?: string;
  error?: string;
};

/**
 * Strictly validates that any caller- or DB-supplied Google endpoint resolves
 * exclusively to the official Google Generative Language HTTPS origin.
 * Rejects arbitrary hosts, loopback/private/metadata IPs, non-HTTPS schemes,
 * userinfo, query strings, fragments, and misleading path/subdomain lookalikes.
 */
export function validateTrustedGoogleEndpoint(baseUrl: unknown): GoogleEndpointValidationResult {
  if (baseUrl === undefined || baseUrl === null) {
    return { ok: true, normalizedBaseUrl: undefined };
  }

  if (typeof baseUrl !== 'string') {
    return { ok: false, error: 'Google API endpoint must be a string.' };
  }

  const trimmed = baseUrl.trim();
  if (trimmed === '') {
    return { ok: true, normalizedBaseUrl: undefined };
  }

  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: 'Google API endpoint contains invalid characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid Google API endpoint URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Google API endpoint must use HTTPS.' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'Google API endpoint must not contain embedded credentials.' };
  }

  if (parsed.hostname.toLowerCase() !== OFFICIAL_GOOGLE_API_HOST) {
    return {
      ok: false,
      error: `Untrusted Google API endpoint rejected. Only ${OFFICIAL_GOOGLE_API_ORIGIN} is permitted.`,
    };
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    return { ok: false, error: 'Google API endpoint must use default HTTPS port 443.' };
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, error: 'Google API endpoint must not contain query parameters or fragments.' };
  }

  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    return { ok: false, error: 'Google API endpoint must not include custom path prefixes.' };
  }

  return { ok: true, normalizedBaseUrl: OFFICIAL_GOOGLE_API_ORIGIN };
}

export function isExactOpenRouterBaseUrl(baseUrl: unknown): boolean {
  if (typeof baseUrl !== 'string') return false;
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.hostname.toLowerCase() === OFFICIAL_OPENROUTER_HOST
    );
  } catch {
    return false;
  }
}
