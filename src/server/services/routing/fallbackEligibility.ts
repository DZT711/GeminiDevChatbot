import { isSupportedServerProvider } from '../llmService.js';
import {
  classifyVerifiedPricing as classifySharedVerifiedPricing,
  type ModelPricingMetadata,
  type PricingClassification,
  type PricingOperation,
} from '../../../shared/pricingPolicy.js';

export type FallbackPolicyMode = 'strict_free_only' | 'hybrid' | 'allow_paid';

export type CandidatePricingClass = PricingClassification;

export type CandidatePricingMetadata = ModelPricingMetadata;

export interface FallbackCatalogEntry {
  id: string;
  provider?: string;
  pricing?: CandidatePricingMetadata | null;
}

export type KeyModelAuthorizationMode = 'unrestricted' | 'allowlist' | 'unavailable';

export interface KeyModelAuthorization {
  mode: KeyModelAuthorizationMode;
  models?: readonly string[];
}

export type FallbackRejectionCode =
  | 'REJECTED_UNSUPPORTED_PROVIDER'
  | 'REJECTED_PROVIDER_MISMATCH'
  | 'REJECTED_MODEL_DISABLED'
  | 'REJECTED_KEY_SCOPE'
  | 'REJECTED_AUTH_METADATA_UNAVAILABLE'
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
  keyAuthorizationMode: KeyModelAuthorizationMode;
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

/**
 * Re-export shared strict pricing classifier (R47) so server and client share a single policy.
 */
export function classifyVerifiedPricing(
  pricing?: CandidatePricingMetadata | null,
  options?: { operation?: PricingOperation },
): CandidatePricingClass {
  return classifySharedVerifiedPricing(pricing, options);
}

export function isDisabledModelEntry(modelId?: string | null): boolean {
  return typeof modelId === 'string' && /^OFF:/i.test(modelId.trim());
}

export function normalizeModelIdForEligibility(modelId?: string | null): string {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  const withoutOff = clean.replace(/^OFF:/i, '').trim();
  return withoutOff.replace(/^models\//i, '').trim();
}

export function normalizeCanonicalModelKey(modelId?: string | null): string {
  return normalizeModelIdForEligibility(modelId).toLowerCase();
}

/**
 * Maps database key lookup outcomes into an explicit authorization state (R46).
 * Distinguishes:
 * - No key requested -> `'unrestricted'` (system default scope; pricing policy still enforced)
 * - Key requested, DB unavailable / lookup error / key missing or non-owned -> `'unavailable'` (fail closed)
 * - Key owned, `models` is null/undefined -> `'unrestricted'` (no per-key restriction configured)
 * - Key owned, `models` is an array (including `[]` or all `OFF:`) -> `'allowlist'` (strictly enforced)
 */
export function resolveKeyModelAuthorization(params: {
  requestedKeyId?: string | null;
  dbAvailable: boolean;
  dbLookupFailed?: boolean;
  ownedKey?: { userId?: string; models?: unknown } | null;
  callerUserId?: string | null;
}): KeyModelAuthorization {
  const keyId = typeof params.requestedKeyId === 'string' ? params.requestedKeyId.trim() : '';
  if (!keyId) {
    return { mode: 'unrestricted' };
  }
  if (!params.dbAvailable || params.dbLookupFailed) {
    return { mode: 'unavailable' };
  }
  if (!params.ownedKey) {
    return { mode: 'unavailable' };
  }
  if (params.callerUserId && params.ownedKey.userId && params.ownedKey.userId !== params.callerUserId) {
    return { mode: 'unavailable' };
  }
  if (params.ownedKey.models === null || params.ownedKey.models === undefined) {
    return { mode: 'unrestricted' };
  }
  if (Array.isArray(params.ownedKey.models)) {
    return {
      mode: 'allowlist',
      models: params.ownedKey.models.filter((m): m is string => typeof m === 'string'),
    };
  }
  return { mode: 'unavailable' };
}

interface ParsedAllowlist {
  readonly mode: KeyModelAuthorizationMode;
  readonly enabledKeys: Set<string>;
  readonly disabledKeys: Set<string>;
}

function parseKeyAuthorization(
  explicitAuth?: KeyModelAuthorization,
  legacyAllowedKeyModels?: readonly string[],
): ParsedAllowlist {
  let resolved: KeyModelAuthorization;
  if (explicitAuth) {
    resolved = explicitAuth;
  } else if (Array.isArray(legacyAllowedKeyModels)) {
    // CRITICAL (R46): An explicitly provided array (even [] or all OFF:) is ALWAYS an allowlist restriction.
    resolved = { mode: 'allowlist', models: legacyAllowedKeyModels };
  } else {
    resolved = { mode: 'unrestricted' };
  }

  const enabledKeys = new Set<string>();
  const disabledKeys = new Set<string>();

  if (resolved.mode === 'allowlist') {
    for (const raw of resolved.models || []) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      if (isDisabledModelEntry(trimmed)) {
        const key = normalizeCanonicalModelKey(trimmed);
        if (key) disabledKeys.add(key);
      } else {
        const key = normalizeCanonicalModelKey(trimmed);
        if (key) enabledKeys.add(key);
      }
    }
    // Deterministic deny-wins contradiction rule: if both OFF:<id> and <id> exist, disabled ALWAYS wins.
    for (const disabledKey of disabledKeys) {
      enabledKeys.delete(disabledKey);
    }
  }

  return {
    mode: resolved.mode,
    enabledKeys,
    disabledKeys,
  };
}

export function isCandidateCompatibleWithProvider(
  modelId: string,
  provider: string,
  catalogEntry?: FallbackCatalogEntry,
  allowedKeyModels?: Set<string>,
): boolean {
  const clean = modelId.trim();
  const lower = clean.toLowerCase();
  const canonical = normalizeCanonicalModelKey(clean);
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
    return Boolean(allowedKeyModels && (allowedKeyModels.has(clean) || allowedKeyModels.has(canonical)));
  }

  if (catalogEntry?.provider) {
    return catalogEntry.provider.trim().toLowerCase() === normProvider;
  }

  return Boolean(allowedKeyModels && (allowedKeyModels.has(clean) || allowedKeyModels.has(canonical)));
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
  /**
   * Explicit key-level authorization state (preferred, R46).
   * Distinguishes unrestricted vs allowlist (including empty / all-disabled) vs unavailable metadata.
   */
  keyAuthorization?: KeyModelAuthorization;
  /**
   * Legacy shorthand for key allowlist. When passed as ANY array (including `[]` or all `OFF:`),
   * it is treated strictly as an allowlist restriction — NEVER as unrestricted.
   */
  allowedKeyModels?: string[];
  verifiedFreeQuotaModels?: string[];
  costPolicy?: string;
  strictFreeOnly?: boolean;
  operation?: PricingOperation;
}

export function resolveEligibleFallbackCandidates(params: ResolveFallbackParams): FallbackResolutionResult {
  const provider = (params.provider || 'google').trim().toLowerCase() || 'google';
  const requestedModel = (params.requestedModel || '').trim();
  const operation: PricingOperation = params.operation ?? 'text';
  const { policy, strictFreeEnforced } = determineFallbackPolicy({
    requestedModel,
    provider,
    costPolicy: params.costPolicy,
    strictFreeOnly: params.strictFreeOnly,
  });

  const auth = parseKeyAuthorization(params.keyAuthorization, params.allowedKeyModels);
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
      keyAuthorizationMode: auth.mode,
      eligibleCandidates,
      rejectedCandidates,
      hasEligibleFallback: false,
    };
  }

  const triedSet = new Set(
    [requestedModel, ...(params.alreadyTriedModels || [])]
      .map((m) => normalizeCanonicalModelKey(m))
      .filter(Boolean),
  );

  const catalogByKey = new Map<string, FallbackCatalogEntry>();
  for (const entry of params.catalogEntries || []) {
    if (entry && typeof entry.id === 'string' && entry.id.trim()) {
      catalogByKey.set(normalizeCanonicalModelKey(entry.id), entry);
      catalogByKey.set(entry.id.trim(), entry);
    }
  }

  const verifiedFreeQuotaSet = new Set(
    (params.verifiedFreeQuotaModels || [])
      .filter((m) => typeof m === 'string' && m.trim() && !isDisabledModelEntry(m))
      .map((m) => normalizeCanonicalModelKey(m)),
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

    const canonical = normalizeCanonicalModelKey(clean);
    if (seenCandidates.has(canonical)) continue;
    seenCandidates.add(canonical);

    if (triedSet.has(canonical)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_ALREADY_TRIED',
        detail: 'Model was already attempted for this request.',
      });
      continue;
    }

    // 0. Fail closed if key-level authorization metadata could not be verified (R46)
    if (auth.mode === 'unavailable') {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_AUTH_METADATA_UNAVAILABLE',
        detail: 'Key model authorization metadata is unavailable; fallback fails closed.',
      });
      continue;
    }

    // 1. Explicit disabled-model exclusion (OFF:<id>) ALWAYS wins even if reintroduced by defaults (R46)
    if (auth.mode === 'allowlist' && auth.disabledKeys.has(canonical)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_MODEL_DISABLED',
        detail: `Candidate '${clean}' is explicitly disabled (OFF:) in the key configuration.`,
      });
      continue;
    }

    const catalogEntry = catalogByKey.get(canonical) ?? catalogByKey.get(clean);

    // 2. Strict provider scope (never switch providers during fallback)
    if (
      !isCandidateCompatibleWithProvider(
        clean,
        provider,
        catalogEntry,
        auth.mode === 'allowlist' ? auth.enabledKeys : undefined,
      )
    ) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_PROVIDER_MISMATCH',
        detail: `Candidate '${clean}' is not compatible with provider '${provider}'.`,
      });
      continue;
    }

    // 3. Strict key scope — empty or all-disabled allowlist NEVER becomes unrestricted (R46)
    if (auth.mode === 'allowlist' && !auth.enabledKeys.has(canonical)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: 'REJECTED_KEY_SCOPE',
        detail: `Candidate '${clean}' is outside the authorized model allowlist for the selected key.`,
      });
      continue;
    }

    const pricingClass = classifyVerifiedPricing(catalogEntry?.pricing ?? null, { operation });
    const hasVerifiedFreeQuota = verifiedFreeQuotaSet.has(canonical);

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
    keyAuthorizationMode: auth.mode,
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
