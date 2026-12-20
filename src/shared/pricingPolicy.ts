/**
 * Shared pure pricing validation and classification policy (client + server safe).
 * Zero Node/browser/SDK imports. Server-side routing remains the authoritative enforcement layer.
 */

export type PricingClassification = 'free' | 'paid' | 'unknown';

export type PricingOperation = 'text' | 'image' | 'video' | 'audio';

export interface ModelPricingMetadata {
  prompt?: unknown;
  completion?: unknown;
  request?: unknown;
  image?: unknown;
  audio?: unknown;
  video?: unknown;
  internal_reasoning?: unknown;
  input_cache_read?: unknown;
  input_cache_write?: unknown;
  web_search?: unknown;
}

export type ParsedPriceField =
  | { readonly state: 'absent' }
  | { readonly state: 'valid'; readonly value: number }
  | { readonly state: 'invalid' };

const STRICT_NON_NEGATIVE_DECIMAL_RE = /^[+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

interface OperationDimensions {
  readonly required: readonly (keyof ModelPricingMetadata)[];
  readonly optional: readonly (keyof ModelPricingMetadata)[];
}

const OPERATION_DIMENSIONS: Record<PricingOperation, OperationDimensions> = {
  text: {
    required: ['prompt', 'completion'],
    optional: ['request', 'internal_reasoning', 'input_cache_read', 'input_cache_write', 'web_search'],
  },
  image: {
    required: ['image'],
    optional: ['request', 'prompt', 'completion'],
  },
  video: {
    required: ['video'],
    optional: ['request', 'prompt', 'completion'],
  },
  audio: {
    required: ['audio'],
    optional: ['request', 'prompt', 'completion'],
  },
};

/**
 * Parses a single pricing field value distinguishing:
 * - `absent`: omitted property or `undefined`
 * - `valid`: finite numeric value >= 0 (including strict decimal/scientific string representations)
 * - `invalid`: null, boolean, empty/whitespace string, negative, NaN, Infinity, malformed string, or object/array
 */
export function parsePricingField(
  pricing: Record<string, unknown>,
  key: keyof ModelPricingMetadata,
): ParsedPriceField {
  if (!Object.prototype.hasOwnProperty.call(pricing, key) || pricing[key] === undefined) {
    return { state: 'absent' };
  }
  const value = pricing[key];
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      return { state: 'invalid' };
    }
    return { state: 'valid', value: value === 0 ? 0 : value };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || !STRICT_NON_NEGATIVE_DECIMAL_RE.test(trimmed)) {
      return { state: 'invalid' };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { state: 'invalid' };
    }
    if (parsed === 0) {
      // Prevent positive underflow (e.g. "1e-400", "1e-9999", 400-digit nonzero decimals)
      // from silently becoming verified zero ('free'), while preserving genuine zero mantissas
      // ("0", "0.0", "0e-400", "0.000e+10").
      const mantissa = trimmed.split(/[eE]/)[0];
      if (!/^[+]?0*(?:\.0*)?$/.test(mantissa)) {
        return { state: 'invalid' };
      }
      return { state: 'valid', value: 0 };
    }
    return { state: 'valid', value: parsed };
  }
  // null, boolean, object, array, symbol, function, bigint are all invalid present values
  return { state: 'invalid' };
}

/**
 * Helper returning a valid non-negative numeric price, or null when absent/invalid.
 */
export function parseNumericPrice(val: unknown): number | null {
  if (val === undefined) return null;
  const parsed = parsePricingField({ v: val }, 'v' as keyof ModelPricingMetadata);
  return parsed.state === 'valid' ? parsed.value : null;
}

/**
 * Classifies verified pricing metadata strictly for the given operation.
 *
 * Rules (R42 / R47):
 * - NEVER infers zero-cost from model name, `:free` suffix, or provider name.
 * - Rejects malformed, negative, boolean, null, NaN, Infinity, empty/whitespace, or object values as `'unknown'`.
 * - Evaluates only pricing dimensions relevant to the requested operation (defaults to `'text'`).
 * - Any invalid applicable dimension forces `'unknown'` (never coerced to zero / `'free'`).
 * - Returns `'paid'` only when no applicable dimension is invalid and at least one valid applicable dimension is > 0.
 * - Returns `'free'` only when all required dimensions are valid `0` and every present optional applicable dimension is valid `0`.
 */
export function classifyVerifiedPricing(
  pricing?: ModelPricingMetadata | null,
  options?: { operation?: PricingOperation },
): PricingClassification {
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) {
    return 'unknown';
  }

  const operation: PricingOperation = options?.operation ?? 'text';
  const dims = OPERATION_DIMENSIONS[operation] ?? OPERATION_DIMENSIONS.text;
  const record = pricing as Record<string, unknown>;

  let hasPositive = false;
  let allRequiredZero = true;

  for (const key of dims.required) {
    const parsed = parsePricingField(record, key);
    if (parsed.state === 'invalid') {
      return 'unknown';
    }
    if (parsed.state === 'absent') {
      allRequiredZero = false;
      continue;
    }
    if (parsed.value > 0) {
      hasPositive = true;
      allRequiredZero = false;
    }
  }

  for (const key of dims.optional) {
    const parsed = parsePricingField(record, key);
    if (parsed.state === 'invalid') {
      return 'unknown';
    }
    if (parsed.state === 'valid' && parsed.value > 0) {
      hasPositive = true;
    }
  }

  if (hasPositive) {
    return 'paid';
  }
  if (allRequiredZero) {
    return 'free';
  }
  return 'unknown';
}
