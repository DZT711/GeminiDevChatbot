import { redactSandboxSecrets } from '../workspace/workspacePolicy.js';
import {
  formatSafeLogError,
  generateSafeCorrelationId,
  sanitizePublicErrorMessage,
  sanitizePublicErrorPayload,
  type PublicErrorPayload,
  type SafeLogErrorContext,
  type SafeLogErrorEntry,
} from '../../shared/errorSanitizer.js';

export type { PublicErrorPayload, SafeLogErrorContext, SafeLogErrorEntry };
export { generateSafeCorrelationId };

/**
 * Formats an error into a flat, secret-free, circular-safe structured log entry (R5-03).
 */
export function sanitizeServerLogEntry(
  err: unknown,
  context: SafeLogErrorContext = {},
): SafeLogErrorEntry {
  return formatSafeLogError(err, context, (text) => redactSandboxSecrets(text));
}

/**
 * Server-side public error sanitizer:
 * 1. Redacts runtime server env secrets via redactSandboxSecrets()
 * 2. Strips filesystem paths, node_modules internals, stack traces, SQL/SDK dumps, and credential patterns
 * 3. Preserves machine-readable error codes and generates a safe opaque correlationId
 */
export function sanitizeServerErrorMessage(
  err: unknown,
  fallbackMessage = 'An unexpected server error occurred. Please try again.',
): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : err && typeof err === 'object' && typeof (err as Record<string, unknown>).error === 'string'
          ? String((err as Record<string, unknown>).error)
          : '';
  const secretRedacted = redactSandboxSecrets(raw);
  return sanitizePublicErrorMessage(secretRedacted, fallbackMessage);
}

export function buildPublicErrorResponse(
  err: unknown,
  opts?: {
    correlationId?: string;
    defaultCode?: string;
    fallbackMessage?: string;
    statusCode?: number;
  },
): PublicErrorPayload & { error: string; statusCode?: number } {
  const rawMessage =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : err && typeof err === 'object' && typeof (err as Record<string, unknown>).message === 'string'
          ? String((err as Record<string, unknown>).message)
          : '';

  const secretRedacted = redactSandboxSecrets(rawMessage);
  const basePayload = sanitizePublicErrorPayload(err, {
    correlationId: opts?.correlationId,
    defaultCode: opts?.defaultCode,
    fallbackMessage: opts?.fallbackMessage,
  });

  const cleanMessage = sanitizePublicErrorMessage(
    secretRedacted || basePayload.message,
    opts?.fallbackMessage || basePayload.message,
  );

  return {
    ...basePayload,
    message: cleanMessage,
    error: cleanMessage,
    ...(opts?.statusCode !== undefined ? { statusCode: opts.statusCode } : {}),
  };
}
