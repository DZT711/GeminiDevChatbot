import { isSupportedServerProvider } from '../llmService.js';

export type FallbackPolicyMode = 'strict_free_only' | 'hybrid' | 'allow_paid';

export type CandidatePricingClass = 'free' | 'paid' | 'unknown';

export interface CandidatePricingMetadata {
  prompt?: unknown;
  completion?: unknown;
  request?: unknown;
  image?: unknown;
}

export interface FallbackCatalogEntry {
  id: string;
  provider?: string;
  pricing?: CandidatePricingMetadata | null;
}

export type FallbackRejectionCode =
  | 'REJECTED_UNSUPPORTED_PROVIDER'
  | 'REJECTED_PROVIDER_MISMATCH'
  | 'REJECTED_MODEL_DISABLED'
  | 'REJECTED_KEY_SCOPE'
  | 'REJECTED_UNKNOWN_PRICING'
  | 'REJECTED_PAID_UNDER_FREE_ONLY'
  | 'REJECTED_ALREADY_TRIED'
  | 'REJECTED_EMPTY_MODEL';

export interface EligibleFallbackCandidate {
  modelId: string;
  provider: string;
  pricingClass: CandidatePricingClass;
  authorizationBasis: 'verified_free_quota' | 'verified_zero_cost' | 'hybrid_policy' | 'allow_paid_policy';
}

export interface RejectedFallbackCandidate {
  modelId: string;
  reasonCode: FallbackRejectionCode;
  detail: string;
}

export interface FallbackResolutionResult {
  policy: FallbackPolicyMode;
  provider: string;
  requestedModel: string;
  strictFreeEnforced: boolean;
  eligibleCandidates: EligibleFallbackCandidate[];
  rejectedCandidates: RejectedFallbackCandidate[];
  hasEligibleFallback: boolean;
}

export interface NoEligibleFallbackOutcome {
  code: 'NO_ELIGIBLE_FALLBACK';
  statusCode: 503;
  provider: string;
  requestedModel: string;
  policy: FallbackPolicyMode;
  strictFreeEnforced: boolean;
  reason: string;
  rejectedCount: number;
  rejectedReasons: FallbackRejectionCode[];
}

const NON_GOOGLE_EXPLICIT_IDS = new Set([
  'gpt-4o',
  'gpt-4o-mini',
  'gpt-4-turbo',
  'gpt-3.5-turbo',
  'claude-3-5-sonnet-20241022',
  'claude-3-5-sonnet',
  'claude-3-opus',
  'claude-3-haiku',
]);

function parseFiniteNonNegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  return null;
}

/**
 * Classifies verified pricing metadata strictly.
 * NEVER infers free eligibility from a model name, `:free` suffix, or provider name.
 */
export function classifyVerifiedPricing(pricing?: CandidatePricingMetadata | null): CandidatePricingClass {
  if (!pricing || typeof pricing !== 'object') {
    return 'unknown';
  }
  const prompt = parseFiniteNonNegativeNumber(pricing.prompt);
  const completion = parseFiniteNonNegativeNumber(pricing.completion);
  const request = parseFiniteNonNegativeNumber(pricing.request);

  if (prompt === null && completion === null && request === null) {
    return 'unknown';
  }

  const present = [prompt, completion, request].filter((n): n is number => n !== null);
  if (present.some((n) => n > 0)) {
    return 'paid';
  }

  // Require BOTH prompt and completion rates to be explicitly numeric zero before declaring zero-cost.
  if (prompt === 0 && completion === 0 && (request === null || request === 0)) {
    return 'free';
  }

  return 'unknown';
}

export function normalizeModelIdForEligibility(modelId?: string | null): string {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  return clean.replace(/^models\//i, '').trim();
}

export function isDisabledModelEntry(modelId?: string | null): boolean {
  return typeof modelId === 'string' && modelId.trim().startsWith('OFF:');
}

export function isCandidateCompatibleWithProvider(
  modelId: string,
  provider: string,
  catalogEntry?: FallbackCatalogEntry,
  allowedKeyModels?: Set<string>,
): boolean {
  const clean = modelId.trim();
  const lower = clean.toLowerCase();
  const normProvider = provider.trim().toLowerCase() || 'google';

  if (normProvider === 'google') {
    if (NON_GOOGLE_EXPLICIT_IDS.has(lower)) return false;
    if (catalogEntry?.provider && catalogEntry.provider.trim().toLowerCase() !== 'google') {
      return false;
    }
    if (clean.includes('/')) {
      return lower.startsWith('google/') || lower.startsWith('models/');
    }
    return (
      lower.startsWith('gemini') ||
      lower.startsWith('gemma') ||
      lower.startsWith('veo-') ||
      lower.startsWith('imagen-') ||
      lower.startsWith('models/gemini')
    );
  }

  if (normProvider === 'openrouter') {
    if (catalogEntry?.provider && catalogEntry.provider.trim().toLowerCase() !== 'openrouter') {
      return false;
    }
    if (clean.includes('/')) {
      return true;
    }
    return Boolean(allowedKeyModels && allowedKeyModels.has(clean));
  }

  if (catalogEntry?.provider) {
    return catalogEntry.provider.trim().toLowerCase() === normProvider;
  }

  return Boolean(allowedKeyModels && allowedKeyModels.has(clean));
}

export function determineFallbackPolicy(options: {
  requestedModel?: string;
  provider?: string;
  costPolicy?: string;
  strictFreeOnly?: boolean;
}): { policy: FallbackPolicyMode; strictFreeEnforced: boolean } {
  const rawCostPolicy = typeof options.costPolicy === 'string' ? options.costPolicy.trim().toLowerCase() : '';
  const requestedModelLower = typeof options.requestedModel === 'string' ? options.requestedModel.trim().toLowerCase() : '';
  const isHybrid = requestedModelLower === 'hybrid' || rawCostPolicy === 'hybrid';
  const explicitStrictFree = options.strictFreeOnly === true || rawCostPolicy === 'strict_free_only' || rawCostPolicy === 'free_only';

  if (explicitStrictFree) {
    return {
      policy: isHybrid ? 'hybrid' : 'strict_free_only',
      strictFreeEnforced: true,
    };
  }

  if (isHybrid) {
    return {
      policy: 'hybrid',
      strictFreeEnforced: false,
    };
  }

  if (rawCostPolicy === 'allow_paid') {
    return {
      policy: 'allow_paid',
      strictFreeEnforced: false,
    };
  }

  // Fail closed by default: non-hybrid, non-allow_paid fallback MUST enforce strict free-only eligibility
  // so no silent cascade can ever escalate to a paid or unpriced model.
  return {
    policy: 'strict_free_only',
    strictFreeEnforced: true,
  };
}

export interface ResolveFallbackParams {
  provider: string;
  requestedModel: string;
  candidateModels: string[];
  alreadyTriedModels?: string[];
  catalogEntries?: FallbackCatalogEntry[];
  allowedKeyModels?: string[];
  verifiedFreeQuotaModels?: string[];
  costPolicy?: string;
  strictFreeOnly?: boolean;
}

export function resolveEligibleFallbackCandidates(params: ResolveFallbackParams): FallbackResolutionResult {
  const provider = (params.provider || 'google').trim().toLowerCase() || 'google';
  const requestedModel = (params.requestedModel || '').trim();
  const { policy, strictFreeEnforced } = determineFallbackPolicy({
    requestedModel,
    provider,
    costPolicy: params.costPolicy,
    strictFreeOnly: params.strictFreeOnly,
  });

  const eligibleCandidates: EligibleFallbackCandidate[] = [];
  const rejectedCandidates: RejectedFallbackCandidate[] = [];

  if (!isSupportedServerProvider(provider)) {
    for (const raw of params.candidateModels || []) {
      rejectedCandidates.push({
        modelId: String(raw || ''),
        reasonCode: 'REJECTED_UNSUPPORTED_PROVIDER',
        detail: `Provider '${provider}' is not supported for server fallback.`,
      });
    }
    return {
      policy,
      provider,
      requestedModel,
      strictFreeEnforced,
      eligibleCandidates,
      rejectedCandidates,
      hasEligibleFallback: false,
    };
  }

  const triedSet = new Set(
    [requestedModel, ...(params.alreadyTriedModels || [])]
      .map((m) => normalizeModelIdForEligibility(m))
      .filter(Boolean),
  );

  const catalogById = new Map<string, FallbackCatalogEntry>();
  for (const entry of params.catalogEntries || []) {
    if (entry && typeof entry.id === 'string' && entry.id.trim()) {
      catalogById.set(normalizeModelIdForEligibility(entry.id), entry);
      catalogById.set(entry.id.trim(), entry);
    }
  }

  const allowedKeySet =
    Array.isArray(params.allowedKeyModels) && params.allowedKeyModels.length > 0
      ? new Set(
          params.allowedKeyModels
            .filter((m) => typeof m === 'string' && m.trim() && !isDisabledModelEntry(m))
            .map((m) => normalizeModelIdForEligibility(m)),
        )
      : undefined;

  const verifiedFreeQuotaSet = new Set(
    (params.verifiedFreeQuotaModels || [])
      .filter((m) => typeof m === 'string' && m.trim() && !isDisabledModelEntry(m))
      .map((m) => normalizeModelIdForEligibility(m)),
  );

  const seenCandidates = new Set<string>();

  for (const rawCandidate of params.candidateModels || []) {
    const clean = typeof rawCandidate === 'string' ? rawCandidate.trim() : '';
    if (!clean) {
      rejectedCandidates.push({
        modelId: '',
        reasonCode: 'REJECTED_EMPTY_MODEL',
        detail: 'Empty candidate model identifier.',
      });
      continue;
    }
    if (isDisabledModelEntry(clean)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_MODEL_DISABLED',
        detail: 'Model is explicitly disabled (OFF:).',
      });
      continue;
    }

    const normalized = normalizeModelIdForEligibility(clean);
    if (seenCandidates.has(normalized)) continue;
    seenCandidates.add(normalized);

    if (triedSet.has(normalized)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_ALREADY_TRIED',
        detail: 'Model was already attempted for this request.',
      });
      continue;
    }

    const catalogEntry = catalogById.get(normalized) ?? catalogById.get(clean);

    // 1. Strict provider scope (never switch providers during fallback)
    if (!isCandidateCompatibleWithProvider(clean, provider, catalogEntry, allowedKeySet)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_PROVIDER_MISMATCH',
        detail: `Candidate '${clean}' is not compatible with provider '${provider}'.`,
      });
      continue;
    }

    // 2. Strict key scope (if key configures an allowlist, never escape it)
    if (allowedKeySet && allowedKeySet.size > 0 && !allowedKeySet.has(normalized)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_KEY_SCOPE',
        detail: `Candidate '${clean}' is outside the authorized model allowlist for the selected key.`,
      });
      continue;
    }

    const pricingClass = classifyVerifiedPricing(catalogEntry?.pricing ?? null);
    const hasVerifiedFreeQuota = verifiedFreeQuotaSet.has(normalized);

    if (strictFreeEnforced) {
      if (hasVerifiedFreeQuota) {
        eligibleCandidates.push({
          modelId: clean,
          provider,
          pricingClass,
          authorizationBasis: 'verified_free_quota',
        });
        continue;
      }
      if (pricingClass === 'free') {
        eligibleCandidates.push({
          modelId: clean,
          provider,
          pricingClass,
          authorizationBasis: 'verified_zero_cost',
        });
        continue;
      }
      if (pricingClass === 'paid') {
        rejectedCandidates.push({
          modelId: clean,
          reasonCode: 'REJECTED_PAID_UNDER_FREE_ONLY',
          detail: `Candidate '${clean}' is paid and excluded under strict free-only policy.`,
        });
        continue;
      }
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_UNKNOWN_PRICING',
        detail: `Candidate '${clean}' lacks verified zero-cost or free-quota eligibility.`,
      });
      continue;
    }

    eligibleCandidates.push({
      modelId: clean,
      provider,
      pricingClass,
      authorizationBasis: policy === 'hybrid' ? 'hybrid_policy' : 'allow_paid_policy',
    });
  }

  return {
    policy,
    provider,
    requestedModel,
    strictFreeEnforced,
    eligibleCandidates,
    rejectedCandidates,
    hasEligibleFallback: eligibleCandidates.length > 0,
  };
}

export function buildNoEligibleFallbackOutcome(
  resolution: FallbackResolutionResult,
  failureReason: string,
): NoEligibleFallbackOutcome {
  const uniqueReasons = Array.from(new Set(resolution.rejectedCandidates.map((r) => r.reasonCode)));
  const policyLabel = resolution.strictFreeEnforced
    ? 'strict free-only policy'
    : `policy '${resolution.policy}'`;

  return {
    code: 'NO_ELIGIBLE_FALLBACK',
    statusCode: 503,
    provider: resolution.provider,
    requestedModel: resolution.requestedModel,
    policy: resolution.policy,
    strictFreeEnforced: resolution.strictFreeEnforced,
    reason: `Model '${resolution.requestedModel}' failed (${failureReason}) and no authorized eligible fallback model is available for provider '${resolution.provider}' under ${policyLabel}.`,
    rejectedCount: resolution.rejectedCandidates.length,
    rejectedReasons: uniqueReasons,
  };
}
