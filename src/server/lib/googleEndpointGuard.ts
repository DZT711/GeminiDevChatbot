export const OFFICIAL_GOOGLE_API_HOST = 'generativelanguage.googleapis.com';
export const OFFICIAL_GOOGLE_API_ORIGIN = `https://${OFFICIAL_GOOGLE_API_HOST}`;
export const OFFICIAL_OPENROUTER_HOST = 'openrouter.ai';
export const OFFICIAL_OPENROUTER_ORIGIN = `https://${OFFICIAL_OPENROUTER_HOST}`;
export const OFFICIAL_OPENROUTER_API_BASE = `${OFFICIAL_OPENROUTER_ORIGIN}/api/v1`;
export const OFFICIAL_OPENAI_HOST = 'api.openai.com';
export const OFFICIAL_OPENAI_ORIGIN = `https://${OFFICIAL_OPENAI_HOST}`;
export const OFFICIAL_OPENAI_API_BASE = `${OFFICIAL_OPENAI_ORIGIN}/v1`;
export const OFFICIAL_NVIDIA_HOST = 'integrate.api.nvidia.com';
export const OFFICIAL_NVIDIA_ORIGIN = `https://${OFFICIAL_NVIDIA_HOST}`;
export const OFFICIAL_NVIDIA_API_BASE = `${OFFICIAL_NVIDIA_ORIGIN}/v1`;

export type GoogleEndpointValidationResult = {
  ok: boolean;
  normalizedBaseUrl?: string;
  error?: string;
};

export type EndpointValidationResult = GoogleEndpointValidationResult;

function validateTrustedHttpsEndpoint(
  baseUrl: unknown,
  options: {
    label: string;
    host: string;
    originLabel: string;
    normalizedBaseUrl: string;
    allowedPathnames: readonly string[];
    customPathError: string;
  },
): EndpointValidationResult {
  if (baseUrl === undefined || baseUrl === null) {
    return { ok: true, normalizedBaseUrl: undefined };
  }

  if (typeof baseUrl !== 'string') {
    return { ok: false, error: `${options.label} must be a string.` };
  }

  const trimmed = baseUrl.trim();
  if (trimmed === '') {
    return { ok: true, normalizedBaseUrl: undefined };
  }

  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: `${options.label} contains invalid characters.` };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `Invalid ${options.label} URL.` };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `${options.label} must use HTTPS.` };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: `${options.label} must not contain embedded credentials.` };
  }

  if (parsed.hostname.toLowerCase() !== options.host) {
    return {
      ok: false,
      error: `Untrusted ${options.label} rejected. Only ${options.originLabel} is permitted.`,
    };
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    return { ok: false, error: `${options.label} must use default HTTPS port 443.` };
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, error: `${options.label} must not contain query parameters or fragments.` };
  }

  const normalizedPath =
    parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
      ? parsed.pathname.slice(0, -1)
      : parsed.pathname;

  if (!options.allowedPathnames.includes(normalizedPath)) {
    return { ok: false, error: options.customPathError };
  }

  return { ok: true, normalizedBaseUrl: options.normalizedBaseUrl };
}

/**
 * Strictly validates that any caller- or DB-supplied Google endpoint resolves
 * exclusively to the official Google Generative Language HTTPS origin.
 * Rejects arbitrary hosts, loopback/private/metadata IPs, non-HTTPS schemes,
 * userinfo, query strings, fragments, and misleading path/subdomain lookalikes.
 */
export function validateTrustedGoogleEndpoint(baseUrl: unknown): GoogleEndpointValidationResult {
  return validateTrustedHttpsEndpoint(baseUrl, {
    label: 'Google API endpoint',
    host: OFFICIAL_GOOGLE_API_HOST,
    originLabel: OFFICIAL_GOOGLE_API_ORIGIN,
    normalizedBaseUrl: OFFICIAL_GOOGLE_API_ORIGIN,
    allowedPathnames: ['', '/'],
    customPathError: 'Google API endpoint must not include custom path prefixes.',
  });
}

export function validateTrustedOpenRouterEndpoint(baseUrl: unknown): EndpointValidationResult {
  return validateTrustedHttpsEndpoint(baseUrl, {
    label: 'OpenRouter API endpoint',
    host: OFFICIAL_OPENROUTER_HOST,
    originLabel: OFFICIAL_OPENROUTER_API_BASE,
    normalizedBaseUrl: OFFICIAL_OPENROUTER_API_BASE,
    allowedPathnames: ['', '/', '/api/v1'],
    customPathError: `OpenRouter API endpoint must use ${OFFICIAL_OPENROUTER_API_BASE}.`,
  });
}

export function validateTrustedOpenAiEndpoint(baseUrl: unknown): EndpointValidationResult {
  return validateTrustedHttpsEndpoint(baseUrl, {
    label: 'OpenAI API endpoint',
    host: OFFICIAL_OPENAI_HOST,
    originLabel: OFFICIAL_OPENAI_API_BASE,
    normalizedBaseUrl: OFFICIAL_OPENAI_API_BASE,
    allowedPathnames: ['', '/', '/v1'],
    customPathError: `OpenAI API endpoint must use ${OFFICIAL_OPENAI_API_BASE}.`,
  });
}

export function validateTrustedNvidiaEndpoint(baseUrl: unknown): EndpointValidationResult {
  return validateTrustedHttpsEndpoint(baseUrl, {
    label: 'NVIDIA NIM API endpoint',
    host: OFFICIAL_NVIDIA_HOST,
    originLabel: OFFICIAL_NVIDIA_API_BASE,
    normalizedBaseUrl: OFFICIAL_NVIDIA_API_BASE,
    allowedPathnames: ['', '/', '/v1'],
    customPathError: `NVIDIA NIM API endpoint must use ${OFFICIAL_NVIDIA_API_BASE}.`,
  });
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
