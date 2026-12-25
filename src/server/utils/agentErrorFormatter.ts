import { generateSafeCorrelationId, sanitizeServerErrorMessage } from './publicError.js';

/**
 * Shared server-side utility to normalize, parse, and format errors
 * from Gemini / LLM calls, tools, and execution strategies.
 */

export interface FormattedAgentError {
  code: string;
  category?: string;
  statusCode?: number;
  title: string;
  message: string;
  suggestion: string;
  isRetryable: boolean;
  invalidatesCredential?: boolean;
  correlationId?: string;
  raw?: string;
}

/**
 * Extracts clean error details from raw Gemini SDK exceptions, JSON strings, or Error objects.
 * All public-facing message and raw fields are sanitized to prevent leaking paths, stack traces,
 * SQL dumps, or credentials.
 */
export function formatAgentError(err: unknown): FormattedAgentError {
  const correlationId =
    err && typeof err === 'object' && typeof (err as Record<string, unknown>).correlationId === 'string'
      ? String((err as Record<string, unknown>).correlationId)
      : generateSafeCorrelationId('agt');

  const rawStr = err instanceof Error ? err.message : String(err || '');
  let parsedObj: Record<string, unknown> | null = null;

  // Attempt to parse JSON error strings often returned by @google/genai SDK
  // e.g. {"error":{"code":503,"message":"This model is currently experiencing high demand...","status":"UNAVAILABLE"}}
  if (rawStr.includes('{') && rawStr.includes('}')) {
    try {
      const jsonStart = rawStr.indexOf('{');
      const jsonEnd = rawStr.lastIndexOf('}');
      if (jsonStart !== -1 && jsonEnd > jsonStart) {
        const potentialJson = rawStr.substring(jsonStart, jsonEnd + 1);
        parsedObj = JSON.parse(potentialJson) as Record<string, unknown>;
      }
    } catch {
      parsedObj = null;
    }
  }

  const errObj = err && typeof err === 'object' ? (err as { code?: unknown; status?: unknown; provider?: unknown }) : undefined;
  const errCodeStr = typeof errObj?.code === 'string' ? errObj.code : undefined;

  const innerError = (parsedObj?.error as Record<string, unknown>) || parsedObj;
  const rawCode = innerError?.code || (err as { status?: number })?.status;
  const rawStatus = innerError?.status as string | undefined;
  const rawMessage = (innerError?.message as string | undefined) || rawStr;

  const cleanMessage = sanitizeServerErrorMessage(rawMessage, 'An unexpected error occurred.');
  const cleanRaw = sanitizeServerErrorMessage(rawStr, cleanMessage);

  const lowerMsg = (rawMessage || '').toLowerCase();
  const lowerStr = rawStr.toLowerCase();

  // 0. Explicit Unsupported Provider (must never masquerade as a Google API key error)
  if (
    errCodeStr === 'UNSUPPORTED_PROVIDER' ||
    lowerStr.includes('unsupported_provider') ||
    lowerMsg.includes('does not have a supported server-side execution adapter')
  ) {
    return {
      code: 'UNSUPPORTED_PROVIDER',
      statusCode: 400,
      title: 'Unsupported Server Provider',
      message: (cleanMessage && cleanMessage.length < 240 && !cleanMessage.includes('{'))
        ? cleanMessage
        : 'The selected provider does not have a supported server-side execution adapter.',
      suggestion: 'Select a supported server provider (Google Gemini, OpenAI, OpenRouter, or NVIDIA NIM) in Settings.',
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 0b. Explicit Credential Decryption Failure
  if (
    errCodeStr === 'CREDENTIAL_DECRYPT_FAILED' ||
    lowerStr.includes('credential_decrypt_failed') ||
    lowerMsg.includes('could not be decrypted')
  ) {
    return {
      code: 'CREDENTIAL_DECRYPT_FAILED',
      statusCode: 422,
      title: 'Stored Credential Unreadable',
      message: 'The stored API credential could not be decrypted with the current server encryption key.',
      suggestion: 'Re-enter your API key in Settings -> API Keys or restore the server encryption key.',
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 0c. Cloud Sandbox & Workspace Security / Availability Failures
  if (
    errCodeStr === 'EXECUTION_DISABLED' ||
    errCodeStr === 'SANDBOX_UNAVAILABLE' ||
    errCodeStr === 'SANDBOX_CONFIGURATION_INVALID' ||
    errCodeStr === 'SANDBOX_PROVIDER_UNSUPPORTED' ||
    errCodeStr === 'SANDBOX_CREATION_FAILED' ||
    errCodeStr === 'SANDBOX_EXPIRED' ||
    errCodeStr === 'SANDBOX_CAPABILITY_UNSUPPORTED' ||
    errCodeStr === 'WORKSPACE_INVALID' ||
    errCodeStr === 'WORKSPACE_ACCESS_DENIED' ||
    errCodeStr === 'WORKSPACE_PATH_INVALID' ||
    errCodeStr === 'EXECUTION_TIMEOUT' ||
    errCodeStr === 'EXECUTION_CANCELLED' ||
    errCodeStr === 'RESOURCE_LIMIT_EXCEEDED' ||
    (err instanceof Error && err.name === 'WorkspacePathError')
  ) {
    const code = errCodeStr || 'WORKSPACE_PATH_INVALID';
    const statusCode =
      typeof (errObj as { statusCode?: unknown })?.statusCode === 'number'
        ? ((errObj as { statusCode: number }).statusCode)
        : code === 'WORKSPACE_ACCESS_DENIED'
          ? 403
          : code === 'EXECUTION_TIMEOUT'
            ? 504
            : code === 'EXECUTION_DISABLED' || (code.startsWith('SANDBOX_') && code !== 'SANDBOX_PROVIDER_UNSUPPORTED' && code !== 'SANDBOX_CAPABILITY_UNSUPPORTED')
              ? 503
              : 400;
    const isDenied = code === 'WORKSPACE_ACCESS_DENIED';
    const isDisabled =
      code === 'EXECUTION_DISABLED' ||
      code === 'SANDBOX_CONFIGURATION_INVALID' ||
      code === 'SANDBOX_PROVIDER_UNSUPPORTED';
    const isRetryable = code === 'SANDBOX_UNAVAILABLE' || code === 'SANDBOX_EXPIRED' || code === 'EXECUTION_TIMEOUT';
    return {
      code,
      statusCode,
      title: isDisabled
        ? 'Cloud Sandbox Disabled or Unconfigured'
        : isDenied
          ? 'Workspace Access Denied'
          : code === 'WORKSPACE_PATH_INVALID' || code === 'WORKSPACE_INVALID'
            ? 'Invalid Workspace Path or Identifier'
            : 'Cloud Sandbox Execution Unavailable',
      message: cleanMessage || 'Cloud sandbox execution could not proceed.',
      suggestion: isDisabled
        ? 'Enable cloud sandbox execution on the server with a valid E2B configuration, or continue without sandbox execution.'
        : isDenied
          ? 'Verify your authenticated session and workspace ownership.'
          : 'Check sandbox availability, workspace identifier, and path constraints.',
      isRetryable,
      correlationId,
      raw: cleanRaw
    };
  }

  // 0d. R4-05 Specific Categories: No eligible fallback, DB failure, Context limit, Unsupported/Unavailable model
  if (errCodeStr === 'NO_ELIGIBLE_FALLBACK' || lowerStr.includes('no eligible fallback')) {
    return {
      code: 'NO_ELIGIBLE_FALLBACK',
      category: 'NO_ELIGIBLE_FALLBACK',
      statusCode: 503,
      title: 'No Eligible Fallback Model',
      message: 'No fallback model is permitted under your current model selection and cost policy.',
      suggestion: 'Retry the selected model or choose a different authorized model.',
      isRetryable: false,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  if (
    /^08|^22|^23|^40|^42|^53|^55|^57/.test(errCodeStr || '') ||
    lowerMsg.includes('lock timeout') ||
    lowerMsg.includes('relation "') ||
    lowerMsg.includes('connection terminated')
  ) {
    return {
      code: 'DATABASE_FAILURE',
      category: 'DATABASE_FAILURE',
      statusCode: 503,
      title: 'Storage Temporarily Unavailable',
      message: 'A temporary database error prevented completing this operation.',
      suggestion: 'Please retry shortly. Your API key and model selection are unaffected.',
      isRetryable: false,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  if (
    lowerMsg.includes('context length') ||
    lowerMsg.includes('maximum context') ||
    lowerMsg.includes('too many tokens') ||
    lowerMsg.includes('token limit')
  ) {
    return {
      code: 'CONTEXT_LIMIT_EXCEEDED',
      category: 'CONTEXT_LIMIT_EXCEEDED',
      statusCode: 400,
      title: 'Context Limit Exceeded',
      message: 'This prompt or conversation exceeds the model context window.',
      suggestion: 'Shorten your prompt or start a new chat session.',
      isRetryable: false,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  if (
    rawCode === 404 ||
    rawStatus === 'NOT_FOUND' ||
    lowerMsg.includes('model not found') ||
    lowerMsg.includes('does not exist')
  ) {
    return {
      code: 'MODEL_UNAVAILABLE',
      category: 'MODEL_UNAVAILABLE',
      statusCode: 404,
      title: 'Model Unavailable (404)',
      message: 'The requested model is currently unavailable or was not found for this provider.',
      suggestion: 'Select a different model supported by your active provider.',
      isRetryable: false,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  if (
    (rawCode === 400 && lowerMsg.includes('model')) ||
    lowerMsg.includes('unsupported model') ||
    lowerMsg.includes('unknown model') ||
    lowerMsg.includes('invalid model')
  ) {
    return {
      code: 'UNSUPPORTED_MODEL',
      category: 'UNSUPPORTED_MODEL',
      statusCode: 400,
      title: 'Unsupported Model',
      message: 'The selected model is not supported for this request.',
      suggestion: 'Select a supported model from the model picker.',
      isRetryable: false,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 1. Situation: 503 / High Demand / Service Unavailable
  if (
    rawCode === 503 ||
    rawStatus === 'UNAVAILABLE' ||
    lowerMsg.includes('high demand') ||
    lowerMsg.includes('spikes in demand') ||
    lowerMsg.includes('unavailable') ||
    lowerStr.includes('503') ||
    lowerStr.includes('temporarily unavailable')
  ) {
    return {
      code: 'MODEL_HIGH_DEMAND_503',
      category: 'PROVIDER_OVERLOADED',
      statusCode: 503,
      title: 'AI Model High Demand (503)',
      message: 'The AI provider is currently experiencing temporary high demand spikes. Please try again shortly or choose another model.',
      suggestion: 'Wait a moment and click Retry, or select a lighter model in Settings.',
      isRetryable: true,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 2. Situation: Quota Exceeded (specifically quota exhaustion)
  if (
    lowerMsg.includes('quota') ||
    lowerStr.includes('quota') ||
    lowerMsg.includes('insufficient_quota') ||
    lowerMsg.includes('billing')
  ) {
    const isGoogleMentioned = lowerStr.includes('google') || lowerStr.includes('gemini');
    return {
      code: 'QUOTA_EXCEEDED_429',
      statusCode: 429,
      title: 'Quota Exceeded',
      message: (cleanMessage && cleanMessage.length < 200 && !cleanMessage.includes('{'))
        ? cleanMessage
        : 'The API request quota for this project or key has been exceeded.',
      suggestion: isGoogleMentioned
        ? 'Check your Google AI Studio quota and billing details, or configure a new API key in Key Settings.'
        : 'Check your active provider billing and quota details, or configure a new API key in Key Settings.',
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 3. Situation: 429 Rate Limit Exceeded
  if (
    rawCode === 429 ||
    rawStatus === 'RESOURCE_EXHAUSTED' ||
    lowerMsg.includes('resource_exhausted') ||
    lowerMsg.includes('rate limit') ||
    lowerMsg.includes('rate_limit') ||
    lowerMsg.includes('too many requests') ||
    lowerStr.includes('429')
  ) {
    return {
      code: 'RATE_LIMIT_EXCEEDED_429',
      category: 'PROVIDER_RATE_LIMITED',
      statusCode: 429,
      title: 'Rate Limited',
      message: (cleanMessage && cleanMessage.length < 200 && !cleanMessage.includes('{'))
        ? cleanMessage
        : 'Too many requests were sent in a short timeframe. Rate limit ceiling reached.',
      suggestion: 'Please wait a moment before retrying, or select another authorized model.',
      isRetryable: false,
      invalidatesCredential: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 4. Situation: Explicit Invalid API Key / Authentication Failure
  const hasExplicitKeyFailure =
    lowerMsg.includes('api key not valid') ||
    lowerMsg.includes('api_key_invalid') ||
    lowerMsg.includes('invalid api key') ||
    lowerMsg.includes('api key invalid') ||
    lowerMsg.includes('api key is not valid') ||
    lowerMsg.includes('key not valid') ||
    lowerMsg.includes('incorrect api key') ||
    lowerMsg.includes('invalid_api_key') ||
    lowerMsg.includes('gemini_api_key is not configured') ||
    lowerMsg.includes('missing authentication') ||
    lowerMsg.includes('unauthenticated') ||
    lowerStr.includes('api_key_invalid') ||
    lowerStr.includes('invalid api key') ||
    lowerStr.includes('api key invalid') ||
    rawCode === 401;

  if (hasExplicitKeyFailure) {
    const isGoogleMentioned = lowerStr.includes('google') || lowerStr.includes('gemini') || lowerStr.includes('generativelanguage');
    return {
      code: 'INVALID_API_KEY_400',
      statusCode: typeof rawCode === 'number' ? rawCode : 400,
      title: 'API Key Invalid',
      message: (cleanMessage && cleanMessage.length < 200 && !cleanMessage.includes('{'))
        ? cleanMessage
        : 'The AI service rejected the request due to an invalid or missing API key configuration.',
      suggestion: isGoogleMentioned
        ? 'Please inspect and update your Gemini API key in Key Settings.'
        : 'Please inspect and update the API key for your active provider in Key Settings.',
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 4b. Situation: Generic HTTP 400 / INVALID_ARGUMENT (non-credential request error)
  if (rawCode === 400 || rawStatus === 'INVALID_ARGUMENT') {
    return {
      code: 'BAD_REQUEST',
      statusCode: 400,
      title: 'Invalid Request Parameters (400)',
      message: (cleanMessage && cleanMessage.length < 240 && !cleanMessage.includes('{'))
        ? cleanMessage
        : 'The AI provider rejected the request parameters (HTTP 400).',
      suggestion: 'Verify your selected provider, model identifier, and request inputs in Settings.',
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 4. Situation: 403 / Permission Denied / Geo Restrictions
  if (
    rawCode === 403 ||
    rawStatus === 'PERMISSION_DENIED' ||
    lowerMsg.includes('permission_denied') ||
    lowerMsg.includes('location not supported') ||
    lowerStr.includes('403')
  ) {
    return {
      code: 'PERMISSION_DENIED_403',
      statusCode: 403,
      title: 'Permission Denied (403)',
      message: 'Access to the requested model or feature is restricted for this credential or region.',
      suggestion: 'Check your active provider account permissions or API key restrictions.',
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }

  // 5. Situation: Connection Timeout / Network Interruption
  if (
    lowerStr.includes('timeout') ||
    lowerStr.includes('etimedout') ||
    lowerStr.includes('econnreset') ||
    lowerStr.includes('fetch failed') ||
    lowerStr.includes('network')
  ) {
    return {
      code: 'NETWORK_TIMEOUT',
      title: 'Connection Timeout',
      message: 'Network connection to the AI reasoning engine timed out or was interrupted.',
      suggestion: 'Check your internet connection and retry the agent execution.',
      isRetryable: true,
      correlationId,
      raw: cleanRaw
    };
  }

  // 6. Situation: Tool or Workspace Defect
  if (
    lowerStr.includes('tool execution') ||
    lowerStr.includes('enoent') ||
    lowerStr.includes('eacces') ||
    lowerStr.includes('no such file')
  ) {
    return {
      code: 'WORKSPACE_TOOL_ERROR',
      title: 'Workspace Tool Defect',
      message: cleanMessage || 'A workspace file operation or command failed during execution.',
      suggestion: 'Check file paths or permissions in the workspace directory.',
      isRetryable: true,
      correlationId,
      raw: cleanRaw
    };
  }

  // 7. Generic Fallback
  return {
    code: 'AGENT_EXECUTION_FAILURE',
    title: 'Agent Reasoning Defect',
    message: cleanMessage || 'An unexpected defect occurred during agent reasoning execution.',
    suggestion: 'Review step details in the execution log or try simplifying the plan step.',
    isRetryable: true,
    correlationId,
    raw: cleanRaw
  };
}

