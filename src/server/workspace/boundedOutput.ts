import { MAX_OUTPUT_BYTES, sliceUtf8Safe } from '../config/sandboxConfig.js';
import {
  KNOWN_SECRET_VALUE_REGEXES,
  MAX_TRACKED_SECRET_LENGTH,
  collectSandboxSecrets,
  redactSandboxSecrets,
} from './workspacePolicy.js';

export const MAX_TAIL_HOLDBACK_CHARS = MAX_TRACKED_SECRET_LENGTH;
const PUSH_SUBCHUNK_CHARS = 32_768;

interface GenericTailRule {
  tailRegex: RegExp;
  continuationRegex: RegExp;
}

const GENERIC_TAIL_RULES: GenericTailRule[] = [
  {
    tailRegex: /(?:AIza[0-9A-Za-z_-]*|AIz|AI|A)$/,
    continuationRegex: /^[0-9A-Za-z_-]+/,
  },
  {
    tailRegex: /(?:e2b_[0-9A-Za-z_-]*|e2b|e2|e)$/,
    continuationRegex: /^[0-9A-Za-z_-]+/,
  },
  {
    tailRegex: /(?:sk-[A-Za-z0-9_-]*|sk|s)$/,
    continuationRegex: /^[A-Za-z0-9_-]+/,
  },
  {
    tailRegex: /(?:gh[pousr]_[A-Za-z0-9]*|gh[pousr]|gh|g)$/,
    continuationRegex: /^[A-Za-z0-9]+/,
  },
  {
    tailRegex: /(?:ntn_[A-Za-z0-9]*|ntn|nt|n)$/,
    continuationRegex: /^[A-Za-z0-9]+/,
  },
  {
    tailRegex: /(?:Bearer(?:\s+[A-Za-z0-9._-]*)?|Beare|Bear|Bea|Be|B)$/i,
    continuationRegex: /^[A-Za-z0-9._-]+/,
  },
  {
    tailRegex:
      /(?:postgres(?:ql)?:(?:\/\/[^\s'"]*|\/)?|postgresql|postgresq|postgres|postgre|postgr|postg|post|pos|po|p)$/i,
    continuationRegex: /^[^\s'"]+/,
  },
];

interface TailPrefixMatch {
  index: number;
  continuationRegex: RegExp | null;
}

function findTrailingSecretPrefixStart(
  text: string,
  trackedSecrets: string[]
): TailPrefixMatch {
  if (!text) {
    return { index: -1, continuationRegex: null };
  }

  let earliest = -1;
  let earliestContinuation: RegExp | null = null;

  // Check every strict prefix length 1 .. min(text.length, secret.length - 1) for explicit & env secrets.
  for (const secret of trackedSecrets) {
    const maxPrefixLen = Math.min(text.length, secret.length - 1);
    for (let len = maxPrefixLen; len >= 1; len--) {
      const candidateTail = text.slice(text.length - len);
      if (secret.startsWith(candidateTail)) {
        const idx = text.length - len;
        if (earliest === -1 || idx < earliest) {
          earliest = idx;
          earliestContinuation = null;
        }
        break;
      }
    }
  }

  // Only examine the trailing bounded window for generic credential prefixes so scanning stays O(1) per chunk.
  const windowStart = Math.max(0, text.length - (MAX_TAIL_HOLDBACK_CHARS * 2));
  const tailWindow = windowStart > 0 ? text.slice(windowStart) : text;

  for (const rule of GENERIC_TAIL_RULES) {
    const match = tailWindow.match(rule.tailRegex);
    if (match && typeof match.index === 'number') {
      const tokenStart = windowStart + match.index;
      if (earliest === -1 || tokenStart < earliest) {
        earliest = tokenStart;
        earliestContinuation = rule.continuationRegex;
      }
    }
  }

  return { index: earliest, continuationRegex: earliestContinuation };
}

/**
 * Resolves the safe holdback cut index, expanding left if a complete secret or generic
 * credential in `text` spans across `holdbackIdx` (preventing partial slicing before redaction).
 */
function findProtectedHoldbackIndex(
  text: string,
  trackedSecrets: string[]
): TailPrefixMatch {
  const initial = findTrailingSecretPrefixStart(text, trackedSecrets);
  if (initial.index < 0) {
    return initial;
  }

  let cut = initial.index;
  let continuationRegex = initial.continuationRegex;
  let changed = true;

  // Iterate until stable in case pulling `cut` back exposes another overlapping secret edge.
  while (changed && cut > 0) {
    changed = false;

    for (const secret of trackedSecrets) {
      const lastStart = text.lastIndexOf(secret, cut - 1);
      if (lastStart !== -1 && lastStart + secret.length > cut) {
        cut = lastStart;
        continuationRegex = null;
        changed = true;
      }
    }

    const searchFrom = Math.max(0, cut - MAX_TAIL_HOLDBACK_CHARS);
    const segment = searchFrom > 0 ? text.slice(searchFrom) : text;
    for (const regex of KNOWN_SECRET_VALUE_REGEXES) {
      const localRe = new RegExp(regex.source, regex.flags);
      let m: RegExpExecArray | null;
      while ((m = localRe.exec(segment)) !== null) {
        const absStart = searchFrom + m.index;
        const absEnd = absStart + m[0].length;
        if (absStart < cut && absEnd > cut) {
          cut = absStart;
          continuationRegex = null;
          changed = true;
        }
        if (m[0].length === 0) {
          localRe.lastIndex++;
        }
      }
    }
  }

  return { index: cut, continuationRegex };
}

function sliceChunkEndSafely(text: string, start: number, maxChars: number): number {
  let end = Math.min(text.length, start + maxChars);
  if (end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end = end > start + 1 ? end - 1 : Math.min(text.length, end + 1);
    }
  }
  return end;
}

export interface BoundedStreamFinalized {
  text: string;
  truncated: boolean;
  bytesRecorded: number;
  totalInputBytes: number;
}

/**
 * Incremental UTF-8 safe bounded stream accumulator with:
 * - Hard per-stream byte ceiling (`MAX_OUTPUT_BYTES` default) preventing memory spikes
 * - Post-settlement / cancellation `close()` gate ignoring late callbacks cleanly
 * - Multi-byte UTF-8 boundary slicing (zero U+FFFD replacement corruption)
 * - Bounded cross-chunk trailing secret lookback covering env secrets, explicit secrets,
 *   and generic token formats from split length 1..L-1 without holding normal text hostage.
 */
export class BoundedStreamAccumulator {
  private readonly maxBytes: number;
  private readonly rawExtraSecrets: Array<string | undefined>;
  private readonly trackedSecrets: string[];
  private readonly onEmit?: (chunk: string) => void;
  private closed = false;
  private acceptedBytes = 0;
  private totalInputBytes = 0;
  private truncated = false;
  private emittedTruncationNotice = false;
  private pendingTail = '';
  private activeContinuationPattern: RegExp | null = null;
  private parts: string[] = [];

  constructor(options?: {
    maxBytes?: number;
    extraSecrets?: Array<string | undefined>;
    onEmit?: (chunk: string) => void;
  }) {
    this.maxBytes = Math.max(1, options?.maxBytes ?? MAX_OUTPUT_BYTES);
    this.rawExtraSecrets = options?.extraSecrets ?? [];
    this.trackedSecrets = collectSandboxSecrets(this.rawExtraSecrets, {
      maxLength: MAX_TRACKED_SECRET_LENGTH,
    });
    this.onEmit = options?.onEmit;
  }

  public isClosed(): boolean {
    return this.closed;
  }

  public hasContent(): boolean {
    return this.parts.length > 0 || this.pendingTail.length > 0 || this.truncated;
  }

  public isTruncated(): boolean {
    return this.truncated;
  }

  private appendSafe(safeText: string, emitToCallback: boolean): void {
    if (this.closed || !safeText) return;
    const textBytes = Buffer.byteLength(safeText, 'utf8');
    this.totalInputBytes += textBytes;

    if (this.acceptedBytes >= this.maxBytes) {
      this.truncated = true;
      if (emitToCallback && !this.emittedTruncationNotice) {
        this.emittedTruncationNotice = true;
        this.onEmit?.(`\n...[output truncated at ${this.maxBytes} bytes]`);
      }
      return;
    }

    const remaining = this.maxBytes - this.acceptedBytes;
    if (textBytes <= remaining) {
      this.parts.push(safeText);
      this.acceptedBytes += textBytes;
      if (emitToCallback) {
        this.onEmit?.(safeText);
      }
      return;
    }

    const { text: piece, bytes } = sliceUtf8Safe(safeText, remaining);
    if (piece.length > 0 && bytes > 0) {
      this.parts.push(piece);
      this.acceptedBytes += bytes;
      if (emitToCallback) {
        this.onEmit?.(piece);
      }
    }
    this.truncated = true;
    if (emitToCallback && !this.emittedTruncationNotice) {
      this.emittedTruncationNotice = true;
      this.onEmit?.(`\n...[output truncated at ${this.maxBytes} bytes]`);
    }
  }

  private processSubChunk(subChunk: string): void {
    if (this.closed || !subChunk) return;

    let remainingInput = subChunk;

    // If an oversized generic secret (> MAX_TAIL_HOLDBACK_CHARS) already triggered early redaction,
    // absorb trailing characters belonging to that exact token until a delimiter ends it.
    if (this.activeContinuationPattern) {
      const contMatch = remainingInput.match(this.activeContinuationPattern);
      if (contMatch) {
        const consumed = contMatch[0];
        this.totalInputBytes += Buffer.byteLength(consumed, 'utf8');
        remainingInput = remainingInput.slice(consumed.length);
        if (!remainingInput) {
          return;
        }
      }
      this.activeContinuationPattern = null;
    }

    const combined = this.pendingTail + remainingInput;
    const { index: holdbackIdx, continuationRegex } = findProtectedHoldbackIndex(
      combined,
      this.trackedSecrets
    );

    if (holdbackIdx >= 0) {
      const tailLen = combined.length - holdbackIdx;
      if (tailLen <= MAX_TAIL_HOLDBACK_CHARS) {
        const prefixSegment = combined.slice(0, holdbackIdx);
        this.pendingTail = combined.slice(holdbackIdx);
        if (prefixSegment) {
          const redactedPrefix = redactSandboxSecrets(prefixSegment, this.rawExtraSecrets);
          this.appendSafe(redactedPrefix, true);
        }
        return;
      }

      // Tail exceeded MAX_TAIL_HOLDBACK_CHARS (e.g., >1024-char Bearer token or URL, or adjacent secrets):
      // redact immediately so buffer memory stays bounded <= MAX_TAIL_HOLDBACK_CHARS.
      const prefixSegment = combined.slice(0, holdbackIdx);
      const longTail = combined.slice(holdbackIdx);
      this.pendingTail = '';
      if (prefixSegment) {
        this.appendSafe(redactSandboxSecrets(prefixSegment, this.rawExtraSecrets), true);
      }
      const redactedTail = redactSandboxSecrets(longTail, this.rawExtraSecrets);
      const residual = findProtectedHoldbackIndex(redactedTail, this.trackedSecrets);
      if (residual.index >= 0 && redactedTail.length - residual.index <= MAX_TAIL_HOLDBACK_CHARS) {
        const beforeResidual = redactedTail.slice(0, residual.index);
        this.pendingTail = redactedTail.slice(residual.index);
        if (beforeResidual) {
          this.appendSafe(beforeResidual, true);
        }
      } else {
        this.appendSafe(redactedTail, true);
        if (continuationRegex) {
          this.activeContinuationPattern = continuationRegex;
        }
      }
      return;
    }

    this.pendingTail = '';
    const redacted = redactSandboxSecrets(combined, this.rawExtraSecrets);
    this.appendSafe(redacted, true);
  }

  public push(chunk: string): void {
    if (this.closed || !chunk) return;
    if (this.truncated) {
      this.pendingTail = '';
      this.activeContinuationPattern = null;
      this.totalInputBytes += Buffer.byteLength(chunk, 'utf8');
      return;
    }

    if (chunk.length <= PUSH_SUBCHUNK_CHARS) {
      this.processSubChunk(chunk);
      return;
    }

    let offset = 0;
    while (offset < chunk.length) {
      if (this.truncated) {
        this.pendingTail = '';
        this.activeContinuationPattern = null;
        this.totalInputBytes += Buffer.byteLength(chunk.slice(offset), 'utf8');
        break;
      }
      const end = sliceChunkEndSafely(chunk, offset, PUSH_SUBCHUNK_CHARS);
      this.processSubChunk(chunk.slice(offset, end));
      offset = end;
    }
  }

  public pushFallback(text: string): void {
    if (this.closed || !text) return;
    if (this.truncated) {
      this.totalInputBytes += Buffer.byteLength(text, 'utf8');
      return;
    }
    // Bound input window inspected if extremely oversized fallback is supplied
    const inspectBudget = Math.max(1, this.maxBytes - this.acceptedBytes + MAX_TAIL_HOLDBACK_CHARS);
    const isOversized = Buffer.byteLength(text, 'utf8') > inspectBudget;
    let candidate = isOversized ? sliceUtf8Safe(text, inspectBudget).text : text;

    if (isOversized && candidate) {
      const { index: trailingSecretStart } = findProtectedHoldbackIndex(
        candidate,
        this.trackedSecrets
      );
      if (trailingSecretStart > 0) {
        candidate = candidate.slice(0, trailingSecretStart);
      } else if (trailingSecretStart === 0) {
        candidate = '[REDACTED_SECRET]';
      }
    }

    const redacted = redactSandboxSecrets(candidate, this.rawExtraSecrets);
    this.appendSafe(redacted, false);
    if (isOversized || candidate.length < text.length) {
      this.truncated = true;
    }
  }

  public flush(): void {
    if (this.closed || !this.pendingTail) return;
    const redactedTail = redactSandboxSecrets(this.pendingTail, this.rawExtraSecrets);
    this.pendingTail = '';
    if (redactedTail) {
      this.appendSafe(redactedTail, true);
    }
  }

  public close(): void {
    this.closed = true;
    this.pendingTail = '';
    this.activeContinuationPattern = null;
  }

  public finalize(): BoundedStreamFinalized {
    if (!this.closed && this.pendingTail) {
      this.flush();
    }
    const baseText = this.parts.join('');
    const text = this.truncated
      ? `${baseText}\n...[output truncated at ${this.maxBytes} bytes]`
      : baseText;
    return {
      text,
      truncated: this.truncated,
      bytesRecorded: this.acceptedBytes,
      totalInputBytes: this.totalInputBytes,
    };
  }
}
