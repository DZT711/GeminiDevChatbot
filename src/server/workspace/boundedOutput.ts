import { MAX_OUTPUT_BYTES, sliceUtf8Safe } from '../config/sandboxConfig.js';
import { redactSandboxSecrets } from './workspacePolicy.js';

const MAX_TAIL_HOLDBACK_CHARS = 512;

function findTrailingSecretPrefixStart(text: string, extraSecrets: string[]): number {
  if (!text) return -1;
  let earliest = -1;

  for (const rawSecret of extraSecrets) {
    if (!rawSecret || rawSecret.length < 4) continue;
    const maxPrefixLen = Math.min(text.length, rawSecret.length - 1);
    for (let len = maxPrefixLen; len >= 3; len--) {
      const candidateTail = text.slice(text.length - len);
      if (rawSecret.startsWith(candidateTail)) {
        const idx = text.length - len;
        if (earliest === -1 || idx < earliest) {
          earliest = idx;
        }
        break;
      }
    }
  }

  // Also guard standard token prefixes or active unterminated tokens split across chunks (without delaying normal text)
  const genericTailMatch = text.match(
    /(?:^|[\s=:,"'\/`])(AIza[0-9A-Za-z_-]*|AIz|e2b_[0-9A-Za-z_-]*|e2b_|e2b|sk-(?:proj-)?[0-9A-Za-z_-]*|Bearer\s+[^\s]*|Bearer\s?)$/i
  );
  if (genericTailMatch && typeof genericTailMatch.index === 'number') {
    const tokenText = genericTailMatch[1];
    const tokenStart = text.length - tokenText.length;
    if (earliest === -1 || tokenStart < earliest) {
      earliest = tokenStart;
    }
  }

  if (earliest !== -1 && text.length - earliest > MAX_TAIL_HOLDBACK_CHARS) {
    return -1;
  }

  return earliest;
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
 * - Bounded cross-chunk trailing secret lookback so split tokens redact without buffering normal output
 */
export class BoundedStreamAccumulator {
  private readonly maxBytes: number;
  private readonly extraSecrets: string[];
  private readonly onEmit?: (chunk: string) => void;
  private closed = false;
  private acceptedBytes = 0;
  private totalInputBytes = 0;
  private truncated = false;
  private emittedTruncationNotice = false;
  private pendingTail = '';
  private parts: string[] = [];

  constructor(options?: {
    maxBytes?: number;
    extraSecrets?: Array<string | undefined>;
    onEmit?: (chunk: string) => void;
  }) {
    this.maxBytes = Math.max(1, options?.maxBytes ?? MAX_OUTPUT_BYTES);
    this.extraSecrets = (options?.extraSecrets ?? []).filter(
      (s): s is string => typeof s === 'string' && s.length > 0
    );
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

  public push(chunk: string): void {
    if (this.closed || !chunk) return;
    if (this.truncated) {
      this.pendingTail = '';
      this.totalInputBytes += Buffer.byteLength(chunk, 'utf8');
      return;
    }

    const combined = this.pendingTail + chunk;
    const holdbackIdx = findTrailingSecretPrefixStart(combined, this.extraSecrets);

    if (holdbackIdx >= 0) {
      const prefixSegment = combined.slice(0, holdbackIdx);
      this.pendingTail = combined.slice(holdbackIdx);
      if (prefixSegment) {
        const redactedPrefix = redactSandboxSecrets(prefixSegment, this.extraSecrets);
        this.appendSafe(redactedPrefix, true);
      }
      return;
    }

    this.pendingTail = '';
    const redacted = redactSandboxSecrets(combined, this.extraSecrets);
    this.appendSafe(redacted, true);
  }

  public pushFallback(text: string): void {
    if (this.closed || !text) return;
    if (this.truncated) {
      this.totalInputBytes += Buffer.byteLength(text, 'utf8');
      return;
    }
    // Bound input window inspected if extremely oversized fallback is supplied
    const inspectBudget = this.maxBytes - this.acceptedBytes + MAX_TAIL_HOLDBACK_CHARS;
    const candidate =
      Buffer.byteLength(text, 'utf8') > inspectBudget
        ? sliceUtf8Safe(text, inspectBudget).text
        : text;
    const redacted = redactSandboxSecrets(candidate, this.extraSecrets);
    this.appendSafe(redacted, false);
    if (candidate.length < text.length) {
      this.truncated = true;
    }
  }

  public flush(): void {
    if (this.closed || !this.pendingTail) return;
    const redactedTail = redactSandboxSecrets(this.pendingTail, this.extraSecrets);
    this.pendingTail = '';
    if (redactedTail) {
      this.appendSafe(redactedTail, true);
    }
  }

  public close(): void {
    this.closed = true;
    this.pendingTail = '';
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
