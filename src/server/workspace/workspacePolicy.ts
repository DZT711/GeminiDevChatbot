import path from 'path';
import {
  SandboxExecutionError,
  WORKSPACE_ID_REGEX,
} from '../../agent/workspace/SandboxContract.js';
import { WorkspacePathError } from '../../agent/workspace/WorkspaceTypes.js';
import { DEFAULT_SANDBOX_ROOT } from '../config/sandboxConfig.js';

const FORBIDDEN_WORKSPACE_ID_VALUES = new Set(['.', '..', 'default_ws', 'local', 'host']);

/**
 * Validates workspace ID strictly against /^[a-zA-Z0-9_-]{1,64}$/.
 */
export function assertValidWorkspaceId(workspaceId: unknown): string {
  if (typeof workspaceId !== 'string' || !workspaceId) {
    throw new SandboxExecutionError(
      'WORKSPACE_INVALID',
      'Workspace identifier must be a non-empty string.',
      { statusCode: 400 }
    );
  }
  if (!WORKSPACE_ID_REGEX.test(workspaceId) || FORBIDDEN_WORKSPACE_ID_VALUES.has(workspaceId)) {
    throw new SandboxExecutionError(
      'WORKSPACE_INVALID',
      'Invalid workspace identifier format. Allowed characters: letters, digits, underscores, and hyphens (max 64 chars).',
      { statusCode: 400 }
    );
  }
  return workspaceId;
}

const URL_ENCODED_TRAVERSAL_REGEX = /%2e|%2f|%5c|%00/i;
const WINDOWS_DRIVE_OR_UNC_REGEX = /^(?:[a-zA-Z]:|\/\/|\\\\)/;

/**
 * Resolves a caller-supplied path strictly within the sandbox workspace root using POSIX rules.
 * Rejects:
 * - null bytes and ASCII control chars
 * - URL-encoded dot/slash/backslash/null escapes
 * - Windows drive letters or UNC paths
 * - backslashes used as path escapes
 * - '..' traversal escaping workspaceRoot
 * - arbitrary host absolute paths (/etc, /root, /app, /var, /usr, etc.)
 */
export function resolveSandboxWorkspacePath(
  inputPath: string,
  workspaceRoot: string = DEFAULT_SANDBOX_ROOT,
  options?: { allowRoot?: boolean }
): string {
  const root = path.posix.normalize(workspaceRoot).replace(/\/+$/, '') || '/home/user/workspace';

  if (typeof inputPath !== 'string') {
    throw new WorkspacePathError('Path must be a string.', String(inputPath));
  }

  const trimmed = inputPath.trim();
  if (!trimmed || trimmed === '.') {
    if (options?.allowRoot) {
      return root;
    }
    throw new WorkspacePathError('File path must not be empty.', inputPath);
  }

  if (trimmed.includes('\0') || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new WorkspacePathError('Control characters and null bytes are forbidden in paths.', inputPath);
  }

  if (URL_ENCODED_TRAVERSAL_REGEX.test(trimmed)) {
    throw new WorkspacePathError('Encoded path escape sequences are forbidden.', inputPath);
  }

  if (WINDOWS_DRIVE_OR_UNC_REGEX.test(trimmed) || trimmed.includes('\\')) {
    throw new WorkspacePathError('Windows drive letters, UNC paths, and backslashes are forbidden.', inputPath);
  }

  // Normalize POSIX path against workspace root cleanly
  let candidate: string;
  if (trimmed.startsWith('/')) {
    const normalizedAbs = path.posix.normalize(trimmed);
    // Allow explicit paths already anchored inside root, or legacy virtual '/workspace/...' prefix mapped inside root
    if (normalizedAbs === root || normalizedAbs.startsWith(`${root}/`)) {
      candidate = normalizedAbs;
    } else if (
      root !== '/workspace' &&
      (normalizedAbs === '/workspace' || normalizedAbs.startsWith('/workspace/'))
    ) {
      const relFromVirtual = normalizedAbs.slice('/workspace'.length).replace(/^\/+/, '');
      candidate = relFromVirtual ? path.posix.join(root, relFromVirtual) : root;
    } else {
      throw new WorkspacePathError(
        `Absolute path outside sandbox workspace root is blocked: ${inputPath}`,
        inputPath
      );
    }
  } else {
    candidate = path.posix.normalize(path.posix.join(root, trimmed));
  }

  if (candidate !== root && !candidate.startsWith(`${root}/`)) {
    throw new WorkspacePathError(
      `Path escapes sandbox workspace root: ${inputPath}`,
      inputPath
    );
  }

  return candidate;
}

export function toRelativeSandboxPath(
  absoluteSandboxPath: string,
  workspaceRoot: string = DEFAULT_SANDBOX_ROOT
): string {
  const root = path.posix.normalize(workspaceRoot).replace(/\/+$/, '') || '/home/user/workspace';
  if (absoluteSandboxPath === root) return '';
  if (absoluteSandboxPath.startsWith(`${root}/`)) {
    return absoluteSandboxPath.slice(root.length + 1);
  }
  return absoluteSandboxPath.replace(/^\/+/, '');
}

/**
 * Verifies an E2B EntryInfo (or metadata record) is not a symlink escaping or pointing outside workspace.
 * Fail-closed: any symlink entry in user-requested path operations is rejected cleanly.
 */
export function assertNoSymlinkEntry(
  entry: { type?: unknown; symlinkTarget?: unknown } | null | undefined,
  requestedPath: string
): void {
  if (!entry) return;
  const symlinkTarget = typeof entry.symlinkTarget === 'string' ? entry.symlinkTarget.trim() : '';
  const typeStr = typeof entry.type === 'string' ? entry.type.toLowerCase() : '';
  if (symlinkTarget.length > 0 || typeStr === 'symlink') {
    throw new WorkspacePathError(
      `Symbolic links are blocked inside sandbox workspace operations: ${requestedPath}`,
      requestedPath
    );
  }
}

const BLOCKED_SANDBOX_ENV_KEYS = new Set([
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'E2B_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'JWT_SECRET',
  'AUTH_JWT_SECRET',
  'ENCRYPTION_MASTER_KEY',
  'ENCRYPTION_KEY',
  'DATABASE_URL',
  'POSTGRES_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NOTION_PAT',
  'GITHUB_CLIENT_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'VITE_GITHUB_TOKEN',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'NODE_OPTIONS',
]);

const SENSITIVE_ENV_NAME_PATTERN = /(secret|token|password|passwd|private_key|api_key|apikey|credential|auth_key|database_url|master_key)/i;
const SAFE_USER_ENV_KEY_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/;

/**
 * Constructs a strictly isolated environment map for sandbox command execution.
 * Never inherits application process.env secrets.
 */
export function sanitizeSandboxEnv(
  requestedEnv?: Record<string, string>,
  workspaceRoot: string = DEFAULT_SANDBOX_ROOT
): Record<string, string> {
  const safeEnv: Record<string, string> = {
    HOME: '/home/user',
    PWD: workspaceRoot,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TERM: 'xterm-256color',
    CI: 'true',
  };

  if (!requestedEnv || typeof requestedEnv !== 'object') {
    return safeEnv;
  }

  for (const [key, rawVal] of Object.entries(requestedEnv)) {
    if (!SAFE_USER_ENV_KEY_PATTERN.test(key)) continue;
    if (BLOCKED_SANDBOX_ENV_KEYS.has(key.toUpperCase())) continue;
    if (SENSITIVE_ENV_NAME_PATTERN.test(key)) continue;
    if (typeof rawVal !== 'string') continue;
    if (rawVal.includes('\0') || rawVal.length > 4096) continue;
    safeEnv[key] = rawVal;
  }

  return safeEnv;
}

const KNOWN_SECRET_VALUE_REGEXES = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /e2b_[0-9A-Za-z_-]{12,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{16,}/g,
  /ntn_[A-Za-z0-9]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /(postgresql|postgres):\/\/[^\s'"]+/gi,
];

const SERVER_SECRET_ENV_NAMES = [
  'GEMINI_API_KEY',
  'E2B_API_KEY',
  'JWT_SECRET',
  'ENCRYPTION_MASTER_KEY',
  'ENCRYPTION_KEY',
  'DATABASE_URL',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'NOTION_PAT',
  'GITHUB_CLIENT_SECRET',
  'GOOGLE_CLIENT_SECRET',
];

/**
 * Redacts credentials, tokens, DB URLs, and server secrets from sandbox logs and error messages.
 */
export function redactSandboxSecrets(
  text: string,
  extraSecrets: Array<string | undefined> = []
): string {
  if (!text) return text;
  let redacted = text;

  for (const regex of KNOWN_SECRET_VALUE_REGEXES) {
    redacted = redacted.replace(regex, '[REDACTED_SECRET]');
  }

  const secretValues: string[] = [];
  for (const envName of SERVER_SECRET_ENV_NAMES) {
    const val = process.env[envName];
    if (val && val.trim().length >= 8) {
      secretValues.push(val.trim());
    }
  }
  for (const s of extraSecrets) {
    if (s && s.trim().length >= 8) {
      secretValues.push(s.trim());
    }
  }

  for (const secret of secretValues) {
    if (redacted.includes(secret)) {
      redacted = redacted.split(secret).join('[REDACTED_SECRET]');
    }
  }

  return redacted;
}
