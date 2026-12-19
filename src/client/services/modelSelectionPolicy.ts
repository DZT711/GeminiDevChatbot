import { storageService } from './storageService';

export type PricingClassification = 'free' | 'paid' | 'unknown';

export interface ModelPricingLike {
  prompt?: unknown;
  completion?: unknown;
  request?: unknown;
  image?: unknown;
}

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

export function normalizeProviderName(provider?: string | null): string {
  const clean = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  return clean || 'google';
}

export function normalizeModelIdForComparison(modelId?: string | null): string {
  const clean = typeof modelId === 'string' ? modelId.trim() : '';
  if (!clean) return '';
  return clean.startsWith('OFF:') ? clean.slice(4).trim() : clean;
}

export function isModelDisabledEntry(modelId?: string | null): boolean {
  return typeof modelId === 'string' && modelId.trim().startsWith('OFF:');
}

export function parseNumericPrice(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  return null;
}

export function getPricingClassification(pricing?: ModelPricingLike | null): PricingClassification {
  if (!pricing || typeof pricing !== 'object') {
    return 'unknown';
  }
  const promptPrice = parseNumericPrice(pricing.prompt);
  const completionPrice = parseNumericPrice(pricing.completion);
  const requestPrice = parseNumericPrice(pricing.request);

  if (promptPrice === null && completionPrice === null && requestPrice === null) {
    return 'unknown';
  }

  const values = [promptPrice, completionPrice, requestPrice].filter((v): v is number => v !== null);
  if (values.length === 0) {
    return 'unknown';
  }
  if (values.some((v) => v > 0)) {
    return 'paid';
  }
  // Explicitly numeric zero across all provided rate fields
  if (promptPrice !== null && completionPrice !== null) {
    return 'free';
  }
  if (promptPrice === 0 || completionPrice === 0) {
    return 'free';
  }
  return 'unknown';
}

export function getPromptCostPerMillion(pricing?: ModelPricingLike | null): number | null {
  if (!pricing || typeof pricing !== 'object') return null;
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
  const enabledKeyModels = Array.isArray(allowedKeyModels)
    ? allowedKeyModels.filter((m) => typeof m === 'string' && m.trim() && !isModelDisabledEntry(m)).map((m) => m.trim())
    : [];

  if (enabledKeyModels.length > 0 && enabledKeyModels.includes(clean)) {
    return true;
  }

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
    return enabledKeyModels.includes(clean);
  }

  if (catalogMatch?.provider) {
    return normalizeProviderName(catalogMatch.provider) === normProvider;
  }

  if (normProvider === 'openai') {
    return !lower.startsWith('gemini') && !lower.startsWith('claude') && !lower.startsWith('google/');
  }

  if (normProvider === 'anthropic') {
    return lower.includes('claude') || enabledKeyModels.includes(clean);
  }

  if (normProvider === 'deepseek') {
    return lower.includes('deepseek') || enabledKeyModels.includes(clean);
  }

  return !lower.startsWith('gemini-') || enabledKeyModels.includes(clean);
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

  const keyEnabled = Array.isArray(activeKey?.models)
    ? activeKey!.models.filter((m) => typeof m === 'string' && m.trim() && !isModelDisabledEntry(m)).map((m) => m.trim())
    : [];

  if (activeKey) {
    if (keyEnabled.length === 0) {
      return [];
    }
    const seen = new Set<string>();
    const results: CatalogModelLike[] = [];
    for (const id of keyEnabled) {
      if (seen.has(id)) continue;
      if (!isModelCompatibleWithProvider(id, provider, keyEnabled, modelCatalog)) continue;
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
  const keyEnabled = Array.isArray(activeKey?.models)
    ? activeKey!.models.filter((m) => typeof m === 'string' && m.trim() && !isModelDisabledEntry(m)).map((m) => m.trim())
    : [];

  if (
    preferredModel &&
    isModelCompatibleWithProvider(preferredModel, provider, keyEnabled, modelCatalog)
  ) {
    if (!activeKey || keyEnabled.includes(preferredModel.trim())) {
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
    customKey: params.activeKey?.key || '',
    customBaseUrl: params.activeKey?.baseUrl,
    model: resolvedModel,
    capturedAt: Date.now(),
  });
}
