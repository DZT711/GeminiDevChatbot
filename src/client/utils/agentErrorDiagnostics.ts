import { generateSafeCorrelationId, sanitizePublicErrorMessage } from '../../shared/errorSanitizer.ts';

/**
 * Client-side Agent & LLM Error Diagnostic Engine
 * Analyzes execution errors, HTTP responses, and raw LLM error strings to produce
 * situation-specific user notifications with actionable guidance.
 */

export type AgentErrorCategory =
  | 'UNSUPPORTED_PROVIDER'
  | 'BAD_REQUEST'
  | 'MODEL_HIGH_DEMAND_503'
  | 'QUOTA_EXCEEDED_429'
  | 'RATE_LIMIT_429'
  | 'INVALID_API_KEY_400'
  | 'PERMISSION_DENIED_403'
  | 'NETWORK_TIMEOUT'
  | 'WORKSPACE_TOOL_ERROR'
  | 'EXECUTION_DISABLED'
  | 'SANDBOX_CONFIGURATION_INVALID'
  | 'SANDBOX_PROVIDER_UNSUPPORTED'
  | 'SANDBOX_UNAVAILABLE'
  | 'WORKSPACE_ACCESS_DENIED'
  | 'WORKSPACE_PATH_INVALID'
  | 'MODEL_UNAVAILABLE'
  | 'UNSUPPORTED_MODEL'
  | 'CONTEXT_LIMIT_EXCEEDED'
  | 'DATABASE_FAILURE'
  | 'NO_ELIGIBLE_FALLBACK'
  | 'INVALID_KEY_FORMAT'
  | 'CODE_SYNTAX_PARSE'
  | 'ABORTED_BY_USER'
  | 'GENERAL_AGENT_ERROR';

export interface AgentErrorDiagnosis {
  category: AgentErrorCategory;
  statusCode?: number;
  badge: string;
  title: string;
  description: string;
  suggestion: string;
  isRetryable: boolean;
  correlationId?: string;
  rawMessage: string;
}

const NON_RETRYABLE_CATEGORIES = new Set<string>([
  'UNSUPPORTED_PROVIDER',
  'EXECUTION_DISABLED',
  'SANDBOX_CONFIGURATION_INVALID',
  'SANDBOX_PROVIDER_UNSUPPORTED',
  'WORKSPACE_ACCESS_DENIED',
  'WORKSPACE_PATH_INVALID',
  'WORKSPACE_INVALID',
  'SANDBOX_CAPABILITY_UNSUPPORTED',
  'INVALID_API_KEY_400',
  'QUOTA_EXCEEDED_429',
  'BAD_REQUEST',
  'PERMISSION_DENIED_403',
  'CREDENTIAL_DECRYPT_FAILED',
  'MODEL_UNAVAILABLE',
  'UNSUPPORTED_MODEL',
  'CONTEXT_LIMIT_EXCEEDED',
  'DATABASE_FAILURE',
  'NO_ELIGIBLE_FALLBACK',
  'INVALID_KEY_FORMAT',
]);

export function formatDiagnosticReport(diag: AgentErrorDiagnosis): string {
  const safeDescription = sanitizePublicErrorMessage(diag.description || diag.rawMessage, diag.title);
  const safeSuggestion = sanitizePublicErrorMessage(diag.suggestion, '');
  const parts = [
    `[${diag.badge || diag.category}] ${diag.title}`,
    `Code: ${diag.category}`,
    ...(diag.correlationId ? [`Correlation ID: ${diag.correlationId}`] : []),
    ...(diag.statusCode ? [`Status: ${diag.statusCode}`] : []),
    `Retryable: ${diag.isRetryable ? 'Yes' : 'No'}`,
    `Details: ${safeDescription}`,
    ...(safeSuggestion ? [`Guidance: ${safeSuggestion}`] : []),
  ];
  return parts.join('\n');
}

/**
 * Parses and categorizes any agent error into a structured diagnosis for user notification.
 */
export function diagnoseAgentError(err: unknown): AgentErrorDiagnosis {
  let rawStr = '';
  let incomingCorrelationId: string | undefined;

  if (typeof err === 'string') {
    rawStr = err;
  } else if (err && typeof err === 'object') {
    const errObj = err as Record<string, unknown>;
    if (typeof errObj.correlationId === 'string' && errObj.correlationId.trim()) {
      incomingCorrelationId = errObj.correlationId.trim();
    }
    // Check if a diagnosis object was already attached by server
    if (errObj.diagnosis && typeof errObj.diagnosis === 'object') {
      const d = errObj.diagnosis as Record<string, unknown>;
      const codeStr = typeof d.code === 'string' ? d.code : 'GENERAL_AGENT_ERROR';
      const corrId =
        typeof d.correlationId === 'string' && d.correlationId.trim()
          ? d.correlationId.trim()
          : incomingCorrelationId || generateSafeCorrelationId('diag');
      const safeMsg = sanitizePublicErrorMessage(
        (d.message as string) || (errObj.error as string) || (errObj.message as string),
        'Agent execution encountered an issue.',
      );
      const safeRaw = sanitizePublicErrorMessage(
        (d.raw as string) || (errObj.error as string) || (errObj.message as string),
        safeMsg,
      );
      const isNonRetryable = NON_RETRYABLE_CATEGORIES.has(codeStr) || d.isRetryable === false;
      return {
        category: (codeStr as AgentErrorCategory) || 'GENERAL_AGENT_ERROR',
        statusCode: typeof d.statusCode === 'number' ? d.statusCode : undefined,
        badge: codeStr === 'UNSUPPORTED_PROVIDER' ? 'UNSUPPORTED PROVIDER' :
               codeStr === 'BAD_REQUEST' ? '400 BAD REQUEST' :
               codeStr === 'MODEL_HIGH_DEMAND_503' ? '503 HIGH DEMAND' :
               codeStr === 'QUOTA_EXCEEDED_429' ? 'QUOTA EXCEEDED' :
               codeStr === 'RATE_LIMIT_EXCEEDED_429' ? 'RATE LIMITED' :
               codeStr === 'INVALID_API_KEY_400' ? 'API KEY INVALID' :
               codeStr === 'PERMISSION_DENIED_403' ? '403 FORBIDDEN' :
               codeStr === 'EXECUTION_DISABLED' ? 'SANDBOX DISABLED' :
               codeStr === 'SANDBOX_CONFIGURATION_INVALID' ? 'SANDBOX MISCONFIGURED' :
               codeStr === 'SANDBOX_PROVIDER_UNSUPPORTED' ? 'SANDBOX UNSUPPORTED' :
               codeStr === 'SANDBOX_UNAVAILABLE' ? 'SANDBOX UNAVAILABLE' :
               codeStr === 'WORKSPACE_ACCESS_DENIED' ? '403 WORKSPACE DENIED' :
               codeStr === 'MODEL_UNAVAILABLE' ? 'MODEL UNAVAILABLE' :
               codeStr === 'UNSUPPORTED_MODEL' ? 'UNSUPPORTED MODEL' :
               codeStr === 'CONTEXT_LIMIT_EXCEEDED' ? 'CONTEXT LIMIT' :
               codeStr === 'DATABASE_FAILURE' ? 'STORAGE ERROR' :
               codeStr === 'NO_ELIGIBLE_FALLBACK' ? 'NO FALLBACK' :
               codeStr === 'INVALID_KEY_FORMAT' ? 'KEY FORMAT' :
               codeStr === 'WORKSPACE_PATH_INVALID' || codeStr === 'WORKSPACE_INVALID' ? 'INVALID PATH' : 'DEFECT',
        title: (d.title as string) || 'Execution Error',
        description: safeMsg,
        suggestion: sanitizePublicErrorMessage(
          (d.suggestion as string) || 'Please try again or inspect diagnostics.',
          'Please try again or inspect diagnostics.',
        ),
        isRetryable: !isNonRetryable,
        correlationId: corrId,
        rawMessage: safeRaw,
      };
    }
    rawStr = (errObj.error as string) || (errObj.message as string) || JSON.stringify(err);
  } else {
    rawStr = String(err || 'Unknown execution error');
  }

  const correlationId = incomingCorrelationId || generateSafeCorrelationId('diag');

  // Check if string contains embedded JSON (e.g. from provider SDKs)
  let parsedCode: number | undefined;
  let parsedStatus: string | undefined;
  if (rawStr.includes('{') && rawStr.includes('}')) {
    try {
      const start = rawStr.indexOf('{');
      const end = rawStr.lastIndexOf('}');
      if (start !== -1 && end > start) {
        const parsed = JSON.parse(rawStr.substring(start, end + 1));
        const inner = parsed.error || parsed;
        if (typeof inner?.code === 'number') parsedCode = inner.code;
        if (typeof inner?.status === 'string') parsedStatus = inner.status;
        if (inner && inner.message) {
          rawStr = `[${inner.code || 500} ${inner.status || 'ERROR'}] ${inner.message}`;
        }
      }
    } catch {
      // keep rawStr as is
    }
  }

  const sanitizedRaw = sanitizePublicErrorMessage(rawStr, 'Unknown execution error');
  const lower = rawStr.toLowerCase();
  const isGoogleMentioned = lower.includes('google') || lower.includes('gemini') || lower.includes('generativelanguage');

  // 0. Unsupported Provider
  if (
    lower.includes('unsupported_provider') ||
    lower.includes('does not have a supported server-side execution adapter') ||
    lower.includes('unsupported provider')
  ) {
    return {
      category: 'UNSUPPORTED_PROVIDER',
      statusCode: 400,
      badge: 'UNSUPPORTED PROVIDER',
      title: 'Unsupported Server Provider',
      description: sanitizedRaw || 'The selected provider does not have a supported server-side execution adapter.',
      suggestion: 'Select a supported server provider (Google Gemini, OpenAI, OpenRouter, or NVIDIA NIM) in Settings.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 0b. Sandbox Disabled / Misconfigured / Provider Unsupported (all non-retryable)
  if (
    lower.includes('execution_disabled') ||
    lower.includes('cloud sandbox execution is disabled')
  ) {
    return {
      category: 'EXECUTION_DISABLED',
      statusCode: 503,
      badge: 'SANDBOX DISABLED',
      title: 'Cloud Sandbox Execution Disabled',
      description: sanitizedRaw || 'Cloud sandbox execution is currently disabled on the server.',
      suggestion: 'Continue using chat and code review without live sandbox execution, or enable cloud sandbox tools on the server.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  if (lower.includes('sandbox_configuration_invalid')) {
    return {
      category: 'SANDBOX_CONFIGURATION_INVALID',
      statusCode: 503,
      badge: 'SANDBOX MISCONFIGURED',
      title: 'Cloud Sandbox Misconfigured',
      description: sanitizedRaw || 'Cloud sandbox configuration on the server is invalid or incomplete.',
      suggestion: 'Check server sandbox configuration before enabling workspace execution.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  if (lower.includes('sandbox_provider_unsupported')) {
    return {
      category: 'SANDBOX_PROVIDER_UNSUPPORTED',
      statusCode: 400,
      badge: 'SANDBOX UNSUPPORTED',
      title: 'Unsupported Sandbox Provider',
      description: sanitizedRaw || 'The configured cloud sandbox provider is not supported.',
      suggestion: 'Configure a supported cloud sandbox provider on the server.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  if (
    lower.includes('sandbox_unavailable') ||
    lower.includes('sandbox_creation_failed') ||
    lower.includes('sandbox_expired')
  ) {
    return {
      category: 'SANDBOX_UNAVAILABLE',
      statusCode: 503,
      badge: 'SANDBOX UNAVAILABLE',
      title: 'Cloud Sandbox Unavailable',
      description: sanitizedRaw || 'The isolated cloud sandbox environment is currently unavailable.',
      suggestion: 'Retry once the sandbox runtime is reachable.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  if (
    lower.includes('workspace_access_denied') ||
    lower.includes('workspace ownership mismatch')
  ) {
    return {
      category: 'WORKSPACE_ACCESS_DENIED',
      statusCode: 403,
      badge: '403 WORKSPACE DENIED',
      title: 'Workspace Access Denied',
      description: sanitizedRaw || 'You do not have permission to access this workspace or execution.',
      suggestion: 'Switch to a workspace owned by your authenticated account.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  if (
    lower.includes('workspace_path_invalid') ||
    lower.includes('workspace_invalid') ||
    lower.includes('escapes sandbox root') ||
    lower.includes('symlink traversal')
  ) {
    return {
      category: 'WORKSPACE_PATH_INVALID',
      statusCode: 400,
      badge: 'INVALID PATH',
      title: 'Invalid Workspace Path or ID',
      description: sanitizedRaw || 'The requested path or workspace identifier failed sandbox validation.',
      suggestion: 'Use a valid workspace ID and relative paths inside the sandbox workspace root.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 1. Situation: 503 Service Unavailable / High Demand
  if (
    parsedCode === 503 ||
    parsedStatus === 'UNAVAILABLE' ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('spikes in demand') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('overloaded')
  ) {
    return {
      category: 'MODEL_HIGH_DEMAND_503',
      statusCode: 503,
      badge: '503 HIGH DEMAND',
      title: 'AI Model High Demand',
      description: 'The AI provider is currently experiencing high demand spikes. Please try again in a moment or switch to a lighter model.',
      suggestion: 'Spikes in demand are temporary. Please click Retry in a moment, or switch to a lighter model in Settings.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 2. Situation: Quota Exceeded
  if (
    lower.includes('quota exceeded') ||
    lower.includes('quota') ||
    lower.includes('insufficient_quota') ||
    lower.includes('billing')
  ) {
    return {
      category: 'QUOTA_EXCEEDED_429',
      statusCode: 429,
      badge: 'QUOTA EXCEEDED',
      title: 'Quota Exceeded',
      description: 'The API quota limit for this project or key has been exhausted.',
      suggestion: isGoogleMentioned
        ? 'Check your Google AI Studio billing and quota details, or configure a new API key in Key Settings.'
        : 'Check your active provider billing and quota details, or configure a new API key in Key Settings.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 3. Situation: 429 Rate Limit Exceeded
  if (
    parsedCode === 429 ||
    parsedStatus === 'RESOURCE_EXHAUSTED' ||
    lower.includes('rate limit') ||
    lower.includes('rate_limit') ||
    lower.includes('rate-limit') ||
    lower.includes('too many requests') ||
    lower.includes('resource_exhausted') ||
    lower.includes('429')
  ) {
    return {
      category: 'RATE_LIMIT_429',
      statusCode: 429,
      badge: 'RATE LIMITED',
      title: 'Rate Limited',
      description: 'The request frequency or token rate limit for this model has been reached.',
      suggestion: 'Wait 60 seconds before retrying, or switch to a higher throughput model.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 4. Situation: Explicit Invalid API Key / Authentication Failure
  if (
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('api key invalid') ||
    lower.includes('api key is not valid') ||
    lower.includes('key not valid') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid_api_key') ||
    lower.includes('not configured') ||
    lower.includes('missing authentication') ||
    lower.includes('unauthenticated') ||
    parsedCode === 401 ||
    (lower.includes('401') && (lower.includes('key') || lower.includes('auth') || lower.includes('unauthorized')))
  ) {
    return {
      category: 'INVALID_API_KEY_400',
      statusCode: parsedCode || 400,
      badge: 'API KEY INVALID',
      title: 'API Key Invalid',
      description: isGoogleMentioned
        ? 'Google AI rejected the request due to an invalid or unconfigured API key.'
        : 'The AI provider rejected the request due to an invalid or unconfigured API key.',
      suggestion: isGoogleMentioned
        ? 'Open Key Settings from the sidebar, verify your Gemini API key, and test connectivity.'
        : 'Open Key Settings from the sidebar, verify the API key for your active provider, and test connectivity.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 4b. Situation: Generic HTTP 400 / Bad Request (not a credential failure)
  if (
    parsedCode === 400 ||
    parsedStatus === 'INVALID_ARGUMENT' ||
    /\b400\b/.test(lower) ||
    lower.includes('bad request') ||
    lower.includes('invalid_argument')
  ) {
    return {
      category: 'BAD_REQUEST',
      statusCode: 400,
      badge: '400 BAD REQUEST',
      title: 'Invalid Request Parameters (400)',
      description: sanitizedRaw || 'The AI provider rejected the request parameters (HTTP 400).',
      suggestion: 'Verify your selected provider, model ID, and request parameters in Settings.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 4c. Situation: 403 Forbidden / Location or Permissions
  if (
    parsedCode === 403 ||
    parsedStatus === 'PERMISSION_DENIED' ||
    lower.includes('403') ||
    lower.includes('permission_denied') ||
    lower.includes('permission denied') ||
    lower.includes('location not supported')
  ) {
    return {
      category: 'PERMISSION_DENIED_403',
      statusCode: 403,
      badge: '403 FORBIDDEN',
      title: 'Permission Denied',
      description: 'Access to this model or service region is restricted for your current account credentials.',
      suggestion: 'Verify your active provider account permissions or API key access controls.',
      isRetryable: false,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 5. Situation: Network Timeout
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('failed to fetch')
  ) {
    return {
      category: 'NETWORK_TIMEOUT',
      badge: 'NETWORK TIMEOUT',
      title: 'Connection Timed Out',
      description: 'The connection between the client and AI execution server was interrupted.',
      suggestion: 'Check your network connection and click Retry to resume execution.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 6. Situation: User Aborted
  if (
    lower.includes('aborted by user') ||
    lower.includes('stopped by user') ||
    lower.includes('cancelled by')
  ) {
    return {
      category: 'ABORTED_BY_USER',
      badge: 'ABORTED',
      title: 'Execution Aborted',
      description: 'Plan execution was manually halted by the user.',
      suggestion: 'You can re-run the plan or select a specific step from the timeline.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 7. Situation: Workspace Tool Failure
  if (
    lower.includes('enoent') ||
    lower.includes('eacces') ||
    lower.includes('tool execution') ||
    lower.includes('no such file') ||
    lower.includes('cannot find file')
  ) {
    return {
      category: 'WORKSPACE_TOOL_ERROR',
      badge: 'TOOL DEFECT',
      title: 'Workspace Tool Error',
      description: sanitizedRaw || 'A file modification or system command failed during execution.',
      suggestion: 'Check file tree permissions or verify that required paths exist in the workspace.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 8. Situation: Syntax / Code Generation Parse
  if (
    lower.includes('syntax') ||
    lower.includes('parse error') ||
    lower.includes('valid tool calls')
  ) {
    return {
      category: 'CODE_SYNTAX_PARSE',
      badge: 'SYNTAX ISSUE',
      title: 'Code Generation Syntax Issue',
      description: 'The agent generated an invalid code payload or tool call syntax.',
      suggestion: 'Consider refining the task goal with more explicit instructions or smaller steps.',
      isRetryable: true,
      correlationId,
      rawMessage: sanitizedRaw
    };
  }

  // 9. Generic Fallback
  return {
    category: 'GENERAL_AGENT_ERROR',
    badge: 'EXECUTION FAILED',
    title: 'Agent Execution Failed',
    description: sanitizedRaw || 'An unexpected defect halted execution.',
    suggestion: 'Review the diagnostics or retry the request.',
    isRetryable: true,
    correlationId,
    rawMessage: sanitizedRaw
  };
}

