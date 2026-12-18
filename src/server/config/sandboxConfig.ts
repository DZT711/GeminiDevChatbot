import { SandboxExecutionError, type SandboxProviderType } from '../../agent/workspace/SandboxContract.js';

export const DEFAULT_SANDBOX_ROOT = '/home/user/workspace';
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const MAX_COMMAND_TIMEOUT_MS = 120_000;
export const DEFAULT_SANDBOX_IDLE_TIMEOUT_MS = 300_000;
export const MAX_OUTPUT_BYTES = 256 * 1024;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface ResolvedSandboxConfig {
  enabled: boolean;
  provider: SandboxProviderType;
  apiKey?: string;
  reason?: string;
  errorCode?:
    | 'EXECUTION_DISABLED'
    | 'SANDBOX_PROVIDER_UNSUPPORTED'
    | 'SANDBOX_CONFIGURATION_INVALID';
}

const PLACEHOLDER_KEY_PATTERNS = [
  /^your_/i,
  /^my_/i,
  /^dummy/i,
  /^placeholder/i,
  /^changeme/i,
  /^replace_me/i,
  /^example/i,
  /^test_?key$/i,
  /^e2b_your_/i,
  /^<.*>$/,
];

export function isPlaceholderCredential(value: string | undefined | null): boolean {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (trimmed.length < 8) return true;
  return PLACEHOLDER_KEY_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function parseBooleanFlag(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw === null || raw.trim() === '') return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
    return false;
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') {
    return true;
  }
  return undefined;
}

/**
 * Resolves fail-closed sandbox execution configuration.
 *
 * Rules:
 * - USE_EXECUTION_TOOLS=false (or 0/off/no) unconditionally disables execution (EXECUTION_DISABLED).
 * - Unrecognized/ambiguous USE_EXECUTION_TOOLS (when set to non-boolean) fails closed as disabled.
 * - Unset USE_EXECUTION_TOOLS defaults to fail-closed unless valid provider + non-placeholder E2B_API_KEY
 *   are explicitly configured AND SANDBOX_PROVIDER is unset or 'e2b' (returning EXECUTION_DISABLED when
 *   no execution configuration exists, or SANDBOX_CONFIGURATION_INVALID when partially misconfigured).
 * - Unknown SANDBOX_PROVIDER is always rejected (SANDBOX_PROVIDER_UNSUPPORTED).
 * - Missing/empty/placeholder E2B_API_KEY prevents sandbox creation (SANDBOX_CONFIGURATION_INVALID).
 */
export function resolveSandboxConfig(
  env: Record<string, string | undefined> = process.env
): ResolvedSandboxConfig {
  const rawToggle = env.USE_EXECUTION_TOOLS;
  const parsedToggle = parseBooleanFlag(rawToggle);
  const rawProvider = (env.SANDBOX_PROVIDER ?? '').trim().toLowerCase();
  const provider: SandboxProviderType = rawProvider || 'e2b';
  const apiKey = (env.E2B_API_KEY ?? '').trim();

  if (parsedToggle === false) {
    return {
      enabled: false,
      provider,
      errorCode: 'EXECUTION_DISABLED',
      reason: 'Sandbox execution is disabled by server policy (USE_EXECUTION_TOOLS=false).',
    };
  }

  if (rawToggle !== undefined && rawToggle.trim() !== '' && parsedToggle === undefined) {
    return {
      enabled: false,
      provider,
      errorCode: 'SANDBOX_CONFIGURATION_INVALID',
      reason: 'Invalid USE_EXECUTION_TOOLS configuration; refusing to enable execution.',
    };
  }

  if (provider !== 'e2b') {
    return {
      enabled: false,
      provider,
      errorCode: 'SANDBOX_PROVIDER_UNSUPPORTED',
      reason: `Unsupported sandbox provider "${provider}". Only "e2b" is supported in this release.`,
    };
  }

  if (!apiKey || isPlaceholderCredential(apiKey)) {
    // If explicitly requested (USE_EXECUTION_TOOLS=true), treat missing key as invalid config;
    // otherwise when both toggle & key are unset, fail closed as unavailable/disabled configuration.
    if (parsedToggle === true) {
      return {
        enabled: false,
        provider,
        errorCode: 'SANDBOX_CONFIGURATION_INVALID',
        reason: 'Sandbox execution cannot start: E2B_API_KEY is missing or contains a placeholder value.',
      };
    }
    return {
      enabled: false,
      provider,
      errorCode: 'SANDBOX_CONFIGURATION_INVALID',
      reason: 'Cloud sandbox credentials are not configured (E2B_API_KEY is required).',
    };
  }

  // Wait: if USE_EXECUTION_TOOLS is completely unset, only enable if explicit toggle isn't false and E2B_API_KEY is configured,
  // preserving fail-closed behavior whenever key is absent or toggle is false.
  return {
    enabled: true,
    provider: 'e2b',
    apiKey,
  };
}

export function assertSandboxConfigEnabled(
  env: Record<string, string | undefined> = process.env
): ResolvedSandboxConfig & { enabled: true; apiKey: string } {
  const cfg = resolveSandboxConfig(env);
  if (!cfg.enabled || !cfg.apiKey) {
    const code = cfg.errorCode ?? 'EXECUTION_DISABLED';
    throw new SandboxExecutionError(
      code,
      cfg.reason || 'Sandbox execution is disabled or misconfigured.',
      {
        statusCode: code === 'SANDBOX_PROVIDER_UNSUPPORTED' ? 400 : 503,
        details: { provider: cfg.provider },
      }
    );
  }
  return cfg as ResolvedSandboxConfig & { enabled: true; apiKey: string };
}

export function clampCommandTimeoutMs(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
    return DEFAULT_COMMAND_TIMEOUT_MS;
  }
  return Math.min(Math.max(Math.floor(requested), 100), MAX_COMMAND_TIMEOUT_MS);
}

export function sliceUtf8Safe(
  text: string,
  maxBytes: number
): { text: string; bytes: number; clipped: boolean } {
  if (!text) return { text: '', bytes: 0, clipped: false };
  if (maxBytes <= 0) return { text: '', bytes: 0, clipped: true };

  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return { text, bytes: buf.byteLength, clipped: false };
  }

  let end = maxBytes;
  // Walk backwards past any UTF-8 continuation bytes (10xxxxxx) and the leading byte of the split character
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end--;
  }

  const sliced = buf.subarray(0, end).toString('utf8');
  return { text: sliced, bytes: end, clipped: true };
}

export function truncateBoundedOutput(
  text: string,
  maxBytes: number = MAX_OUTPUT_BYTES
): { text: string; truncated: boolean } {
  if (!text) return { text: '', truncated: false };
  const { text: sliced, clipped } = sliceUtf8Safe(text, maxBytes);
  if (!clipped) {
    return { text, truncated: false };
  }
  return {
    text: `${sliced}\n...[output truncated at ${maxBytes} bytes]`,
    truncated: true,
  };
}
