import { storageService } from './storageService';
import {
  classifyVerifiedPricing,
  parseNumericPrice as parseSharedNumericPrice,
  type ModelPricingMetadata,
  type PricingClassification,
} from '../../shared/pricingPolicy';
import { isMaskedApiKey } from '../../shared/streamingProtocol';

export type { PricingClassification };

export type ModelPricingLike = ModelPricingMetadata;

export interface CatalogModelLike {
  id: string;
  name?: string;
  provider?: string;
  contextLength?: string | number;
  description?: string;
  pricing?: ModelPricingLike | null;
}

export interface ActiveKeyLike {
  id?: string;
  provider?: string;
  key?: string;
  baseUrl?: string;
  models?: string[];
  name?: string;
}

export interface RequestExecutionSnapshot {
  readonly userId: string;
  readonly provider: string;
  readonly keyId: string;
  readonly customKey: string;
  readonly customBaseUrl?: string;
  readonly model: string;
  readonly capturedAt: number;
}

const LEGACY_LAST_MODEL_KEY = 'devengine_last_model';
const SCOPED_MODEL_PREFIX = 'devgenie_model_pref';
const LEGACY_MIGRATION_MARKER = 'devgenie_model_pref_migrated_v1';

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

// PRC-02.12-F03: Restrict multi-publisher catalog mismatch exception strictly to
// server-supported providers with independently demonstrated publisher-prefix catalogs.
// Unsupported hosts (together, groq, cerebras, huggingface, github, custom, mistral,
// perplexity) fail closed until server adapters and runtime evidence exist.
const MULTI_PUBLISHER_CATALOG_PROVIDERS = new Set([
  'nvidia',
]);

const NAMESPACE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function isNamespacedThirdPartyModel(cleanId: string): boolean {
  if (!cleanId) return false;
  if (/\s|[\u0000-\u001f\u007f]/.test(cleanId)) return false;
  if (cleanId.includes('://') || cleanId.includes('\\') || /[?#]/.test(cleanId)) return false;
  if (cleanId.startsWith('/') || cleanId.endsWith('/') || cleanId.includes('//')) return false;
  const segments = cleanId.split('/');
  if (segments.length < 2) return false;
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && NAMESPACE_SEGMENT_RE.test(seg));
}

function isProprietaryGoogleModelId(lowerId: string): boolean {
  return (
    lowerId.startsWith('gemini') ||
    lowerId.startsWith('veo-') ||
    lowerId.startsWith('imagen-') ||
    lowerId.startsWith('models/') ||
    lowerId.startsWith('google/gemini') ||
    lowerId.startsWith('google/veo-') ||
    lowerId.startsWith('google/imagen-')
  );
}

export function normalizeProviderName(provider?: string | null): string {
  const clean = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  return clean || 'google';
}

export function isModelDisabledEntry(modelId?: string | null): boolean {
  return typeof modelId === 'string' && /^OFF:/i.test(modelId.trim());
}

export function normalizeModelIdForComparison(modelId?: string | null): string {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  if (!clean) return '';
  return clean.replace(/^OFF:/i, '').trim();
}

export function parseNumericPrice(val: unknown): number | null {
  return parseSharedNumericPrice(val);
}

export function getPricingClassification(pricing?: ModelPricingLike | null): PricingClassification {
  return classifyVerifiedPricing(pricing, { operation: 'text' });
}

export function getPromptCostPerMillion(pricing?: ModelPricingLike | null): number | null {
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) return null;
  const promptPrice = parseNumericPrice(pricing.prompt);
  if (promptPrice === null) return null;
  return promptPrice * 1_000_000;
}

export function isModelCompatibleWithProvider(
  modelId?: string | null,
  provider?: string | null,
  allowedKeyModels?: string[],
  catalog?: CatalogModelLike[],
): boolean {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  if (!clean || isModelDisabledEntry(clean)) {
    return false;
  }

  const normProvider = normalizeProviderName(provider);
  const lower = clean.toLowerCase();
  const canonical = normalizeModelIdForComparison(clean).replace(/^models\//i, '').toLowerCase();
  const disabledSet = new Set<string>();
  const enabledKeyModels: string[] = [];
  if (Array.isArray(allowedKeyModels)) {
    for (const raw of allowedKeyModels) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const key = normalizeModelIdForComparison(trimmed).replace(/^models\//i, '').toLowerCase();
      if (!key) continue;
      if (isModelDisabledEntry(trimmed)) {
        disabledSet.add(key);
      } else {
        enabledKeyModels.push(trimmed);
      }
    }
  }
  let isExplicitlyAuthorizedByActiveKey = false;
  if (Array.isArray(allowedKeyModels)) {
    const enabledCanonicalSet = new Set(
      enabledKeyModels
        .map((m) => normalizeModelIdForComparison(m).replace(/^models\//i, '').toLowerCase())
        .filter((k) => Boolean(k) && !disabledSet.has(k)),
    );
    if (!enabledCanonicalSet.has(canonical)) {
      return false;
    }
    isExplicitlyAuthorizedByActiveKey = true;
  }
  const filteredEnabled = enabledKeyModels.filter(
    (m) => !disabledSet.has(normalizeModelIdForComparison(m).replace(/^models\//i, '').toLowerCase()),
  );

  const catalogMatch = Array.isArray(catalog)
    ? catalog.find((m) => m.id === clean || m.id.toLowerCase() === lower)
    : undefined;

  if (normProvider === 'google') {
    if (NON_GOOGLE_EXPLICIT_IDS.has(lower)) return false;
    if (catalogMatch?.provider && normalizeProviderName(catalogMatch.provider) !== 'google') {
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
    if (catalogMatch?.provider && normalizeProviderName(catalogMatch.provider) === 'openrouter') {
      return true;
    }
    // OpenRouter model identifiers are namespace-qualified (`provider/model`), or suffixed `:free`,
    // or explicitly configured inside the active OpenRouter key. Bare direct Google IDs without `/`
    // should not bleed from Google defaults into OpenRouter.
    if (clean.includes('/')) {
      return true;
    }
    return filteredEnabled.includes(clean);
  }

  if (catalogMatch?.provider) {
    const catalogProvider = normalizeProviderName(catalogMatch.provider);
    if (catalogProvider === normProvider) {
      return true;
    }
    // PRC-02.11-F03 / PRC-02.12-F03: ModelController.ts derives `provider` from the model
    // ID prefix (publisher namespace). Permit publisher-prefix mismatch ONLY when explicitly
    // authorized by the active key allowlist (after deny-wins filtering), strictly validated
    // as a well-formed namespaced ID, non-proprietary-Google, and hosted on a server-supported
    // multi-publisher provider (`nvidia`).
    if (
      isExplicitlyAuthorizedByActiveKey &&
      isNamespacedThirdPartyModel(clean) &&
      !isProprietaryGoogleModelId(lower) &&
      MULTI_PUBLISHER_CATALOG_PROVIDERS.has(normProvider)
    ) {
      return true;
    }
    return false;
  }

  if (normProvider === 'openai') {
    return !lower.startsWith('gemini') && !lower.startsWith('claude') && !lower.startsWith('google/');
  }

  if (normProvider === 'anthropic') {
    return lower.includes('claude') || filteredEnabled.includes(clean);
  }

  if (normProvider === 'deepseek') {
    return lower.includes('deepseek') || filteredEnabled.includes(clean);
  }

  return !lower.startsWith('gemini-') || filteredEnabled.includes(clean);
}

export function buildModelPreferenceStorageKey(
  userId?: string | null,
  provider?: string | null,
  keyId?: string | null,
): string {
  const normUser = (typeof userId === 'string' && userId.trim()) ? userId.trim() : 'anon';
  const normProvider = (typeof provider === 'string' && provider.trim()) ? normalizeProviderName(provider) : 'google';
  const normKey = (typeof keyId === 'string' && keyId.trim()) ? keyId.trim() : 'system';
  return `${SCOPED_MODEL_PREFIX}:${normUser}:${normProvider}:${normKey}`;
}

export function readScopedModelPreference(
  userId?: string | null,
  provider?: string | null,
  keyId?: string | null,
  allowedKeyModels?: string[],
  catalog?: CatalogModelLike[],
): string {
  const scopedKey = buildModelPreferenceStorageKey(userId, provider, keyId);
  const savedScoped = storageService.getItem(scopedKey);
  if (savedScoped && isModelCompatibleWithProvider(savedScoped, provider, allowedKeyModels, catalog)) {
    return savedScoped;
  }

  // Safe one-time legacy migration from global devengine_last_model only if compatible
  const legacyModel = storageService.getItem(LEGACY_LAST_MODEL_KEY);
  if (legacyModel) {
    const alreadyMigrated = storageService.getItem(LEGACY_MIGRATION_MARKER);
    if (!alreadyMigrated && isModelCompatibleWithProvider(legacyModel, provider, allowedKeyModels, catalog)) {
      storageService.setItem(scopedKey, legacyModel);
      storageService.setItem(LEGACY_MIGRATION_MARKER, '1');
      storageService.removeItem(LEGACY_LAST_MODEL_KEY);
      return legacyModel;
    }
    // Clear legacy global key once inspected so it stops poisoning other providers/keys
    storageService.removeItem(LEGACY_LAST_MODEL_KEY);
    storageService.setItem(LEGACY_MIGRATION_MARKER, '1');
  }

  return '';
}

export function writeScopedModelPreference(
  modelId: string,
  userId?: string | null,
  provider?: string | null,
  keyId?: string | null,
): void {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  const scopedKey = buildModelPreferenceStorageKey(userId, provider, keyId);
  if (!clean) {
    storageService.removeItem(scopedKey);
    return;
  }
  storageService.setItem(scopedKey, clean);
  storageService.removeItem(LEGACY_LAST_MODEL_KEY);
}

export function clearLegacyGlobalModelPreference(): void {
  storageService.removeItem(LEGACY_LAST_MODEL_KEY);
}

export function rankModelsFreeFirst<T extends CatalogModelLike>(models: T[]): T[] {
  return [...models].sort((a, b) => {
    const classA = getPricingClassification(a.pricing);
    const classB = getPricingClassification(b.pricing);
    const rank = (c: PricingClassification) => (c === 'free' ? 0 : c === 'unknown' ? 1 : 2);
    const diff = rank(classA) - rank(classB);
    if (diff !== 0) return diff;

    if (classA === 'paid' && classB === 'paid') {
      const costA = parseNumericPrice(a.pricing?.prompt) ?? Number.MAX_SAFE_INTEGER;
      const costB = parseNumericPrice(b.pricing?.prompt) ?? Number.MAX_SAFE_INTEGER;
      if (costA !== costB) return costA - costB;
    }
    return a.id.localeCompare(b.id);
  });
}

export function filterModelsForProviderContext(options: {
  provider?: string | null;
  activeKey?: ActiveKeyLike | null;
  globalEnabledModels?: string[];
  modelCatalog?: CatalogModelLike[];
}): CatalogModelLike[] {
  const { activeKey, globalEnabledModels = [], modelCatalog = [] } = options;
  const provider = activeKey ? normalizeProviderName(activeKey.provider) : normalizeProviderName(options.provider);

  const rawKeyModels = Array.isArray(activeKey?.models) ? activeKey!.models : undefined;
  const disabledKeySet = new Set(
    (rawKeyModels || [])
      .filter((m): m is string => typeof m === 'string' && isModelDisabledEntry(m))
      .map((m) => normalizeModelIdForComparison(m).replace(/^models\//i, '').toLowerCase())
      .filter(Boolean),
  );
  const keyEnabled = (rawKeyModels || [])
    .filter((m): m is string => typeof m === 'string' && Boolean(m.trim()) && !isModelDisabledEntry(m))
    .map((m) => m.trim())
    .filter((m) => !disabledKeySet.has(normalizeModelIdForComparison(m).replace(/^models\//i, '').toLowerCase()));

  if (activeKey) {
    if (keyEnabled.length === 0) {
      return [];
    }
    const seen = new Set<string>();
    const results: CatalogModelLike[] = [];
    for (const id of keyEnabled) {
      if (seen.has(id)) continue;
      if (!isModelCompatibleWithProvider(id, provider, rawKeyModels, modelCatalog)) continue;
      seen.add(id);
      const found = modelCatalog.find((c) => c.id === id);
      results.push(found || { id, name: id, provider });
    }
    return results;
  }

  const candidateIds = globalEnabledModels
    .filter((m) => typeof m === 'string' && m.trim() && !isModelDisabledEntry(m))
    .map((m) => m.trim());

  const seen = new Set<string>();
  const results: CatalogModelLike[] = [];
  for (const id of candidateIds) {
    if (seen.has(id)) continue;
    if (!isModelCompatibleWithProvider(id, provider, undefined, modelCatalog)) continue;
    seen.add(id);
    const found = modelCatalog.find((c) => c.id === id);
    results.push(found || { id, name: id, provider });
  }
  return results;
}

export function pickBestModelForContext(options: {
  preferredModel?: string | null;
  provider?: string | null;
  activeKey?: ActiveKeyLike | null;
  globalEnabledModels?: string[];
  modelCatalog?: CatalogModelLike[];
  defaultGoogleModels?: string[];
}): string {
  const {
    preferredModel,
    activeKey,
    globalEnabledModels = [],
    modelCatalog = [],
    defaultGoogleModels = [],
  } = options;

  const provider = activeKey ? normalizeProviderName(activeKey.provider) : normalizeProviderName(options.provider);
  const rawKeyModels = Array.isArray(activeKey?.models) ? activeKey!.models : undefined;
  const disabledKeySet = new Set(
    (rawKeyModels || [])
      .filter((m): m is string => typeof m === 'string' && isModelDisabledEntry(m))
      .map((m) => normalizeModelIdForComparison(m).replace(/^models\//i, '').toLowerCase())
      .filter(Boolean),
  );
  const keyEnabled = (rawKeyModels || [])
    .filter((m): m is string => typeof m === 'string' && Boolean(m.trim()) && !isModelDisabledEntry(m))
    .map((m) => m.trim())
    .filter((m) => !disabledKeySet.has(normalizeModelIdForComparison(m).replace(/^models\//i, '').toLowerCase()));

  if (
    preferredModel &&
    isModelCompatibleWithProvider(preferredModel, provider, rawKeyModels, modelCatalog)
  ) {
    if (!activeKey || rawKeyModels === undefined || keyEnabled.includes(preferredModel.trim())) {
      return preferredModel.trim();
    }
  }

  const compatibleModels = filterModelsForProviderContext({
    provider,
    activeKey,
    globalEnabledModels,
    modelCatalog,
  });

  if (compatibleModels.length > 0) {
    if (provider === 'openrouter') {
      const ranked = rankModelsFreeFirst(compatibleModels);
      return ranked[0].id;
    }
    return compatibleModels[0].id;
  }

  if (!activeKey && provider === 'google' && defaultGoogleModels.length > 0) {
    const validGoogleDefaults = defaultGoogleModels.filter((m) =>
      isModelCompatibleWithProvider(m, 'google', undefined, modelCatalog),
    );
    if (validGoogleDefaults.length > 0) {
      return validGoogleDefaults[0];
    }
  }

  return '';
}

export function captureRequestExecutionSnapshot(params: {
  userId?: string | null;
  activeKey?: ActiveKeyLike | null;
  model?: string | null;
  defaultModel?: string;
}): RequestExecutionSnapshot {
  const provider = params.activeKey
    ? normalizeProviderName(params.activeKey.provider)
    : 'google';
  const candidateModel = (params.model || '').trim();
  const allowedKeyModels = Array.isArray(params.activeKey?.models)
    ? params.activeKey!.models
    : undefined;

  let resolvedModel = '';
  if (candidateModel && isModelCompatibleWithProvider(candidateModel, provider, allowedKeyModels)) {
    resolvedModel = candidateModel;
  } else if (params.defaultModel && isModelCompatibleWithProvider(params.defaultModel, provider, allowedKeyModels)) {
    resolvedModel = params.defaultModel;
  } else {
    resolvedModel = candidateModel;
  }

  return Object.freeze({
    userId: (params.userId || '').trim(),
    provider,
    keyId: params.activeKey?.id || '',
    customKey:
      params.activeKey?.key && !isMaskedApiKey(params.activeKey.key)
        ? params.activeKey.key
        : '',
    customBaseUrl: params.activeKey?.baseUrl,
    model: resolvedModel,
    capturedAt: Date.now(),
  });
}

export interface ActiveModelDisplayState {
  selectedModelId: string;
  shortLabel: string;
  displayName: string;
  maxContextTokens: number;
  formattedContext: string;
  matchedCatalogEntry: CatalogModelLike | null;
}

export function formatContextCapacity(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '128K';
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : Math.round(millions * 10) / 10}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(Math.round(tokens));
}

/**
 * Single shared source of truth for active model selector label, composer chip label,
 * display name, and context capacity across ModelSelector, ChatWindow, and DevEngine (R7.1-05).
 */
export function deriveActiveModelDisplayState(params: {
  selectedModelId?: string | null;
  modelCatalog?: CatalogModelLike[];
  fallbackLabel?: string;
}): ActiveModelDisplayState {
  const raw = typeof params.selectedModelId === 'string' ? params.selectedModelId.trim() : '';
  const catalog = Array.isArray(params.modelCatalog) ? params.modelCatalog : [];

  if (!raw) {
    return {
      selectedModelId: '',
      shortLabel: params.fallbackLabel || 'SELECT MODEL',
      displayName: params.fallbackLabel || 'Select Model',
      maxContextTokens: 128000,
      formattedContext: '128K',
      matchedCatalogEntry: null,
    };
  }

  if (raw.toLowerCase() === 'hybrid') {
    return {
      selectedModelId: raw,
      shortLabel: 'HYBRID',
      displayName: 'Hybrid Auto',
      maxContextTokens: 1_000_000,
      formattedContext: '1M',
      matchedCatalogEntry: null,
    };
  }

  const baseModelId = raw.split('/').pop() || raw;
  const matchedCatalogEntry =
    catalog.find((mc) => mc && (mc.id === raw || mc.id.toLowerCase() === raw.toLowerCase())) ||
    catalog.find((mc) => mc && baseModelId && mc.id.endsWith(`/${baseModelId}`)) ||
    null;

  let shortLabel = '';
  switch (raw) {
    case 'gemini-3.1-pro-preview':
      shortLabel = 'PRO 3.1';
      break;
    case 'gemini-3.8-flash':
      shortLabel = 'FLASH 3.8';
      break;
    case 'gemini-3.7-flash':
      shortLabel = 'FLASH 3.7';
      break;
    case 'gemini-3.1-flash-lite':
      shortLabel = 'LITE 3.1';
      break;
    default: {
      const cleaned = baseModelId
        .replace(/^models\//i, '')
        .replace(/^gemini-/i, '')
        .replace(/:free$/i, '')
        .replace(/-/g, ' ')
        .trim();
      shortLabel = cleaned ? cleaned.toUpperCase() : (params.fallbackLabel || 'UNKNOWN');
      break;
    }
  }

  const displayName = matchedCatalogEntry?.name?.trim() || shortLabel;
  const parsedContext = Number(matchedCatalogEntry?.contextLength);
  const maxContextTokens = Number.isFinite(parsedContext) && parsedContext > 0 ? parsedContext : 128000;

  return {
    selectedModelId: raw,
    shortLabel,
    displayName,
    maxContextTokens,
    formattedContext: formatContextCapacity(maxContextTokens),
    matchedCatalogEntry,
  };
}
