/**
 * Shared SSE streaming protocol parser and backward-compatible message metadata
 * envelope helpers used across server relay, client streaming, and persistence.
 *
 * Pure module (zero Node/DOM-only APIs) so it runs identically in Node tests,
 * Express/serverless routes, and browser bundles.
 */

export const STOPPED_BEFORE_TEXT_MESSAGE = 'Stopped before a response was generated.';
export const INTERRUPTED_BEFORE_TEXT_MESSAGE = 'Connection closed before a response was generated.';
export const INTERNAL_MESSAGE_META_MARKER = '__dgMeta';
export const INTERNAL_MESSAGE_META_VERSION = 1;

export const MAX_EDIT_HISTORY_ENTRIES = 50;
export const MAX_ERROR_LENGTH = 2000;
export const MAX_GENERATION_ID_LENGTH = 128;
export const MAX_META_ENVELOPE_BYTES = 64_000;

export type GenerationPhase =
  | 'connecting'
  | 'waiting'
  | 'thinking'
  | 'streaming'
  | 'tool'
  | 'stopping'
  | 'transport_complete'
  | 'draining'
  | 'done'
  | 'stopped'
  | 'interrupted'
  | 'failed'
  | 'error';

const VALID_GENERATION_PHASES = new Set<string>([
  'connecting',
  'waiting',
  'thinking',
  'streaming',
  'tool',
  'stopping',
  'transport_complete',
  'draining',
  'done',
  'stopped',
  'interrupted',
  'failed',
  'error',
]);

export function isValidGenerationPhase(value: unknown): value is GenerationPhase {
  return typeof value === 'string' && VALID_GENERATION_PHASES.has(value);
}

export type StoppedReason = 'user_before_text' | 'user_partial' | 'interrupted' | 'user_after_provider_complete';

export const VALID_STOPPED_REASONS: ReadonlySet<string> = new Set<StoppedReason>([
  'user_before_text',
  'user_partial',
  'interrupted',
  'user_after_provider_complete',
]);

export function isStoppedReason(value: unknown): value is StoppedReason {
  return typeof value === 'string' && VALID_STOPPED_REASONS.has(value);
}

export interface MessageEditVersion {
  content: string;
  timestamp: number;
  attachments?: unknown[];
}

export type MessageEditEntry = string | MessageEditVersion;

/**
 * Validated metadata persisted in the internal message envelope.
 * SECURITY / PRIVACY (R56.3): Raw provider `thinkingContent` is NEVER persisted,
 * decoded, or re-exported here — only numeric `thoughtDurationSeconds`.
 */
export interface PersistedMessageMeta {
  editHistory?: MessageEditEntry[];
  activeVersionIndex?: number;
  stopped?: boolean;
  stoppedReason?: StoppedReason;
  error?: string;
  errorStatus?: number;
  thoughtDurationSeconds?: number;
  isFallback?: boolean;
  generationId?: string;
  generationPhase?: GenerationPhase;
  retryOfMessageId?: string;
  retryAttemptAt?: number;
}

interface InternalMetaEnvelope extends PersistedMessageMeta {
  [INTERNAL_MESSAGE_META_MARKER]: number;
}

export function isInternalMetaAttachment(item: unknown): item is InternalMetaEnvelope {
  return (
    typeof item === 'object' &&
    item !== null &&
    (item as Record<string, unknown>)[INTERNAL_MESSAGE_META_MARKER] === INTERNAL_MESSAGE_META_VERSION
  );
}

/**
 * Removes internal DevGenie persistence metadata envelopes from an attachments array
 * so they are never rendered as user files or forwarded to LLM providers.
 */
export function stripInternalMetaAttachments<T = unknown>(attachments: unknown): T[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.filter((item) => !isInternalMetaAttachment(item)) as T[];
}

function sanitizeEditHistory(rawHistory: unknown): MessageEditEntry[] | undefined {
  if (!Array.isArray(rawHistory)) return undefined;
  const validVersions: MessageEditEntry[] = [];
  for (const v of rawHistory) {
    if (typeof v === 'string') {
      validVersions.push(v);
    } else if (
      v &&
      typeof v === 'object' &&
      typeof (v as Record<string, unknown>).content === 'string' &&
      typeof (v as Record<string, unknown>).timestamp === 'number' &&
      Number.isFinite((v as Record<string, unknown>).timestamp)
    ) {
      const entry: MessageEditVersion = {
        content: (v as Record<string, unknown>).content as string,
        timestamp: (v as Record<string, unknown>).timestamp as number,
      };
      if (Array.isArray((v as Record<string, unknown>).attachments)) {
        entry.attachments = stripInternalMetaAttachments((v as Record<string, unknown>).attachments);
      }
      validVersions.push(entry);
    }
  }
  if (validVersions.length === 0) return undefined;
  // Preserve the most recent entries when capping history length.
  return validVersions.length > MAX_EDIT_HISTORY_ENTRIES
    ? validVersions.slice(validVersions.length - MAX_EDIT_HISTORY_ENTRIES)
    : validVersions;
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

/**
 * Extracts validated, allowlisted internal persistence metadata from an attachments array.
 * Legacy raw `thinkingContent` and any unknown fields are unconditionally dropped (R56.3).
 */
export function decodeMessageMetaFromAttachments(attachments: unknown): PersistedMessageMeta {
  if (!Array.isArray(attachments)) return {};
  const found = attachments.find((item) => isInternalMetaAttachment(item));
  if (!found || typeof found !== 'object') return {};

  const raw = found as unknown as Record<string, unknown>;
  const meta: PersistedMessageMeta = {};

  const editHistory = sanitizeEditHistory(raw.editHistory);
  if (editHistory) {
    meta.editHistory = editHistory;
  }

  if (
    typeof raw.activeVersionIndex === 'number' &&
    Number.isInteger(raw.activeVersionIndex) &&
    raw.activeVersionIndex >= 0
  ) {
    meta.activeVersionIndex = raw.activeVersionIndex;
  }

  if (typeof raw.stopped === 'boolean') {
    meta.stopped = raw.stopped;
  }

  if (isStoppedReason(raw.stoppedReason)) {
    meta.stoppedReason = raw.stoppedReason;
  }

  if (typeof raw.error === 'string' && raw.error.length > 0) {
    meta.error = raw.error.slice(0, MAX_ERROR_LENGTH);
  }

  if (
    typeof raw.errorStatus === 'number' &&
    Number.isInteger(raw.errorStatus) &&
    raw.errorStatus >= 100 &&
    raw.errorStatus <= 599
  ) {
    meta.errorStatus = raw.errorStatus;
  }

  // NOTE (R56.3): raw `thinkingContent` is intentionally NOT decoded or exposed.
  if (
    typeof raw.thoughtDurationSeconds === 'number' &&
    Number.isFinite(raw.thoughtDurationSeconds) &&
    raw.thoughtDurationSeconds >= 0
  ) {
    meta.thoughtDurationSeconds = raw.thoughtDurationSeconds;
  }

  if (typeof raw.isFallback === 'boolean') {
    meta.isFallback = raw.isFallback;
  }

  if (typeof raw.generationId === 'string' && raw.generationId.length > 0) {
    meta.generationId = raw.generationId.slice(0, MAX_GENERATION_ID_LENGTH);
  }

  if (isValidGenerationPhase(raw.generationPhase)) {
    meta.generationPhase = raw.generationPhase;
  }

  if (typeof raw.retryOfMessageId === 'string' && raw.retryOfMessageId.trim().length > 0) {
    meta.retryOfMessageId = raw.retryOfMessageId.trim().slice(0, 255);
  }

  if (
    typeof raw.retryAttemptAt === 'number' &&
    Number.isFinite(raw.retryAttemptAt) &&
    raw.retryAttemptAt > 0
  ) {
    meta.retryAttemptAt = Math.floor(raw.retryAttemptAt);
  }

  return meta;
}

/**
 * Encodes allowlisted, bounded message persistence fields into a single internal
 * metadata envelope appended to the message's `attachments` array, preserving all
 * user attachments. Raw `thinkingContent` and unknown keys are unconditionally stripped (R56.3).
 */
export function encodeMessageMetaIntoAttachments(
  attachments: unknown,
  meta: PersistedMessageMeta & { thinkingContent?: unknown }
): unknown[] {
  const userAttachments = stripInternalMetaAttachments(attachments);
  const envelope: InternalMetaEnvelope = {
    [INTERNAL_MESSAGE_META_MARKER]: INTERNAL_MESSAGE_META_VERSION,
  };
  let hasMeta = false;

  const editHistory = sanitizeEditHistory(meta.editHistory);
  if (editHistory) {
    envelope.editHistory = editHistory;
    hasMeta = true;
  }

  if (
    typeof meta.activeVersionIndex === 'number' &&
    Number.isInteger(meta.activeVersionIndex) &&
    meta.activeVersionIndex >= 0
  ) {
    envelope.activeVersionIndex = meta.activeVersionIndex;
    hasMeta = true;
  }

  if (meta.stopped === true) {
    envelope.stopped = true;
    hasMeta = true;
  }

  if (isStoppedReason(meta.stoppedReason)) {
    envelope.stoppedReason = meta.stoppedReason;
    hasMeta = true;
  }

  if (typeof meta.error === 'string' && meta.error.length > 0) {
    envelope.error = meta.error.slice(0, MAX_ERROR_LENGTH);
    hasMeta = true;
  }

  if (
    typeof meta.errorStatus === 'number' &&
    Number.isInteger(meta.errorStatus) &&
    meta.errorStatus >= 100 &&
    meta.errorStatus <= 599
  ) {
    envelope.errorStatus = meta.errorStatus;
    hasMeta = true;
  }

  // NOTE (R56.3): raw `thinkingContent` is NEVER encoded into persisted metadata.
  if (
    typeof meta.thoughtDurationSeconds === 'number' &&
    Number.isFinite(meta.thoughtDurationSeconds) &&
    meta.thoughtDurationSeconds >= 0
  ) {
    envelope.thoughtDurationSeconds = meta.thoughtDurationSeconds;
    hasMeta = true;
  }

  if (meta.isFallback === true) {
    envelope.isFallback = true;
    hasMeta = true;
  }

  if (typeof meta.generationId === 'string' && meta.generationId.length > 0) {
    envelope.generationId = meta.generationId.slice(0, MAX_GENERATION_ID_LENGTH);
    hasMeta = true;
  }

  if (isValidGenerationPhase(meta.generationPhase)) {
    envelope.generationPhase = meta.generationPhase;
    hasMeta = true;
  }

  if (typeof meta.retryOfMessageId === 'string' && meta.retryOfMessageId.trim().length > 0) {
    envelope.retryOfMessageId = meta.retryOfMessageId.trim().slice(0, 255);
    hasMeta = true;
  }

  if (
    typeof meta.retryAttemptAt === 'number' &&
    Number.isFinite(meta.retryAttemptAt) &&
    meta.retryAttemptAt > 0
  ) {
    envelope.retryAttemptAt = Math.floor(meta.retryAttemptAt);
    hasMeta = true;
  }

  if (!hasMeta) {
    return userAttachments;
  }

  // Enforce total envelope size ceiling by trimming oldest editHistory entries if needed.
  if (Array.isArray(envelope.editHistory)) {
    while (
      envelope.editHistory.length > 1 &&
      measureUtf8Bytes(JSON.stringify(envelope)) > MAX_META_ENVELOPE_BYTES
    ) {
      envelope.editHistory = envelope.editHistory.slice(1);
    }
    if (typeof envelope.activeVersionIndex === 'number' && envelope.activeVersionIndex > envelope.editHistory.length) {
      envelope.activeVersionIndex = envelope.editHistory.length;
    }
  }

  return [...userAttachments, envelope];
}

export type PersistedMessageMetaKey = keyof PersistedMessageMeta;

const PERSISTED_META_KEYS: readonly PersistedMessageMetaKey[] = [
  'editHistory',
  'activeVersionIndex',
  'stopped',
  'stoppedReason',
  'error',
  'errorStatus',
  'thoughtDurationSeconds',
  'isFallback',
  'generationId',
  'generationPhase',
  'retryOfMessageId',
  'retryAttemptAt',
];

export interface MergeMessageMetaOptions {
  /** Explicitly present keys on the incoming payload (never inferred by truthiness). */
  presentKeys?: ReadonlySet<string>;
  /** Keys explicitly cleared via null or clearMetaFields. */
  clearKeys?: ReadonlySet<string>;
  /** True for partial/keepalive updates where omitted fields must retain existing values. */
  preserveOmitted: boolean;
}

/**
 * Merges incoming message metadata with existing decoded metadata using explicit
 * field presence checks (never truthiness). Handles `false`, `0`, `[]`, and explicit
 * `null` clearing safely while unconditionally dropping prohibited `thinkingContent`
 * and unknown fields (R2-07, R56.3).
 */
export function mergePersistedMessageMeta(
  existingMeta: PersistedMessageMeta | undefined,
  incomingRaw: Record<string, unknown> | undefined | null,
  options: MergeMessageMetaOptions,
): PersistedMessageMeta {
  const base: PersistedMessageMeta = options.preserveOmitted && existingMeta
    ? { ...existingMeta }
    : {};

  if (!incomingRaw || typeof incomingRaw !== 'object') {
    return base;
  }

  const rawClearList = Array.isArray((incomingRaw as Record<string, unknown>).clearMetaFields)
    ? ((incomingRaw as Record<string, unknown>).clearMetaFields as unknown[]).filter(
        (k): k is string => typeof k === 'string',
      )
    : [];
  const clearSet = new Set<string>(rawClearList);
  if (options.clearKeys) {
    for (const k of options.clearKeys) clearSet.add(k);
  }

  for (const key of PERSISTED_META_KEYS) {
    if (clearSet.has(key)) {
      delete base[key];
      continue;
    }

    const isPresent = options.presentKeys
      ? options.presentKeys.has(key)
      : Object.prototype.hasOwnProperty.call(incomingRaw, key);
    if (!isPresent) {
      continue;
    }

    const value = incomingRaw[key];
    // Explicit null clears a previously stored metadata field.
    if (value === null) {
      delete base[key];
      continue;
    }
    // Undefined means omitted (do not clobber existing on partial writes).
    if (value === undefined) {
      continue;
    }

    switch (key) {
      case 'editHistory': {
        const sanitized = sanitizeEditHistory(value);
        if (sanitized) {
          base.editHistory = sanitized;
        } else if (Array.isArray(value) && value.length === 0) {
          delete base.editHistory;
        }
        break;
      }
      case 'activeVersionIndex':
        if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
          base.activeVersionIndex = value;
        }
        break;
      case 'stopped':
        if (value === true) {
          base.stopped = true;
        } else if (value === false) {
          delete base.stopped;
        }
        break;
      case 'stoppedReason':
        if (isStoppedReason(value)) {
          base.stoppedReason = value;
        } else if (value === '') {
          delete base.stoppedReason;
        }
        break;
      case 'error':
        if (typeof value === 'string' && value.length > 0) {
          base.error = value.slice(0, MAX_ERROR_LENGTH);
        } else if (value === '') {
          delete base.error;
        }
        break;
      case 'errorStatus':
        if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
          base.errorStatus = value;
        }
        break;
      case 'thoughtDurationSeconds':
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          base.thoughtDurationSeconds = value;
        }
        break;
      case 'isFallback':
        if (value === true) {
          base.isFallback = true;
        } else if (value === false) {
          delete base.isFallback;
        }
        break;
      case 'generationId':
        if (typeof value === 'string' && value.length > 0) {
          base.generationId = value.slice(0, MAX_GENERATION_ID_LENGTH);
        } else if (value === '') {
          delete base.generationId;
        }
        break;
      case 'generationPhase':
        if (isValidGenerationPhase(value)) {
          base.generationPhase = value;
        }
        break;
      case 'retryOfMessageId':
        if (typeof value === 'string' && value.trim().length > 0) {
          base.retryOfMessageId = value.trim().slice(0, 255);
        } else if (value === '') {
          delete base.retryOfMessageId;
        }
        break;
      case 'retryAttemptAt':
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          base.retryAttemptAt = Math.floor(value);
        }
        break;
    }
  }

  return base;
}

const ROLE_SORT_ORDER: Record<string, number> = {
  user: 0,
  system: 1,
  tool: 2,
  model: 3,
};

/**
 * Deterministic conversation message ordering (R2-02, R2-08).
 * Primary: createdAt timestamp ascending.
 * Tie-break when timestamps match: user before system/tool/model, then lexical id.
 */
export function sortMessagesDeterministically<T extends { id?: string; role?: string; createdAt?: number | string | Date }>(
  items: T[],
): T[] {
  return [...items].sort((a, b) => {
    const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    const safeA = Number.isFinite(tA) ? tA : 0;
    const safeB = Number.isFinite(tB) ? tB : 0;
    if (safeA !== safeB) return safeA - safeB;

    const rA = ROLE_SORT_ORDER[String(a.role || '').toLowerCase()] ?? 9;
    const rB = ROLE_SORT_ORDER[String(b.role || '').toLowerCase()] ?? 9;
    if (rA !== rB) return rA - rB;

    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

const MASK_PREFIX = '••••••••';

export function isMaskedApiKey(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.startsWith(MASK_PREFIX) || trimmed.startsWith('****');
}

/**
 * Formats an API key into a safe masked display token (`••••••••abcd`).
 * Never exposes the full secret.
 */
export function maskApiKey(value: unknown): string {
  if (typeof value !== 'string') return `${MASK_PREFIX}••••`;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (isMaskedApiKey(trimmed)) {
    const tail = trimmed.replace(/^[•*]+/, '').slice(-4);
    return `${MASK_PREFIX}${tail || '••••'}`;
  }
  const tail = trimmed.length >= 4 ? trimmed.slice(-4) : trimmed.slice(-2);
  return `${MASK_PREFIX}${tail || '••••'}`;
}

export function extractKeyLastFour(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (isMaskedApiKey(trimmed)) {
    return trimmed.replace(/^[•*]+/, '').slice(-4);
  }
  return trimmed.length >= 4 ? trimmed.slice(-4) : trimmed.slice(-2);
}

/**
 * Ensures stopping freezes the exact currently displayed visible text
 * (never draining buffered tail content) and falls back to an honest
 * placeholder when stopped before any visible text appeared.
 */
export function extractVisibleTextForStop(
  displayedText: string
): { content: string; stoppedReason: StoppedReason } {
  if (displayedText.trim().length > 0) {
    return {
      content: displayedText,
      stoppedReason: 'user_partial',
    };
  }
  return {
    content: STOPPED_BEFORE_TEXT_MESSAGE,
    stoppedReason: 'user_before_text',
  };
}

export interface ParsedSseEvent {
  event: string;
  data: string;
  isDone: boolean;
}

export interface SseParserHandlers {
  onEvent?: (event: ParsedSseEvent) => void;
  onHeartbeat?: (comment: string) => void;
  onDone?: () => void;
  onMalformed?: (rawData: string, error: unknown) => void;
}

export interface SseStreamParser {
  /** Feed a raw byte chunk (handles split UTF-8 multi-byte sequences safely). */
  pushBytes: (chunk: Uint8Array) => void;
  /** Feed a decoded string chunk (handles split SSE frames, CRLF, comments, [DONE]). */
  pushText: (chunk: string) => void;
  /** Flush decoder trailing bytes and any final unflushed SSE frame on EOF. */
  flush: () => void;
  /** Parse a JSON payload safely, calling onMalformed without breaking the stream. */
  parseJson: <T = unknown>(raw: string) => T | null;
}

/**
 * Incremental SSE parser that correctly handles:
 * - Multi-byte UTF-8 sequences split across TCP/fetch chunks
 * - CRLF (`\r\n\r\n`), LF (`\n\n`), and CR line endings
 * - Multi-line `data:` fields joined with `\n` per the SSE spec
 * - Comment/heartbeat lines starting with `:`
 * - `[DONE]` markers even when split across chunks
 * - Trailing final event without a terminating blank line on EOF
 * - Optional spaces after `data:` / `event:` colons
 */
export function createSseStreamParser(handlers: SseParserHandlers = {}): SseStreamParser {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let buffer = '';
  let doneEmitted = false;

  const dispatchFrame = (rawFrame: string) => {
    const trimmedFrame = rawFrame.replace(/\r$/, '');
    if (!trimmedFrame) return;

    const lines = trimmedFrame.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, '');
      if (!line) continue;

      if (line.startsWith(':')) {
        handlers.onHeartbeat?.(line.slice(1).trim());
        continue;
      }

      const colonIndex = line.indexOf(':');
      const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
      let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
      if (value.startsWith(' ')) {
        value = value.slice(1);
      }

      if (field === 'event') {
        eventName = value || 'message';
      } else if (field === 'data') {
        dataLines.push(value);
      }
      // `id` and `retry` are intentionally ignored for this chat protocol.
    }

    if (dataLines.length === 0) {
      if (eventName === 'end') {
        if (!doneEmitted) {
          doneEmitted = true;
          handlers.onDone?.();
        }
        handlers.onEvent?.({ event: 'end', data: '', isDone: true });
      }
      return;
    }

    const data = dataLines.join('\n');
    const trimmedData = data.trim();
    const isDone = trimmedData === '[DONE]' || eventName === 'end';

    if (isDone) {
      if (!doneEmitted) {
        doneEmitted = true;
        handlers.onDone?.();
      }
      if (trimmedData === '[DONE]') {
        return;
      }
    }

    handlers.onEvent?.({ event: eventName, data, isDone });
  };

  const drainBuffer = (forceFlushRemainder: boolean) => {
    // Normalize CRLF -> LF and stray CR -> LF, EXCEPT leave a trailing standalone `\r`
    // buffered in case the next chunk starts with `\n`.
    if (!forceFlushRemainder && buffer.endsWith('\r')) {
      const prefix = buffer.slice(0, -1).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      buffer = `${prefix}\r`;
    } else {
      buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    }

    let separatorIndex = buffer.indexOf('\n\n');
    while (separatorIndex !== -1) {
      const frame = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      dispatchFrame(frame);
      separatorIndex = buffer.indexOf('\n\n');
    }

    if (forceFlushRemainder && buffer.length > 0) {
      const trailing = buffer;
      buffer = '';
      dispatchFrame(trailing);
    }
  };

  return {
    pushBytes(chunk: Uint8Array) {
      if (chunk.byteLength === 0) return;
      const decoded = decoder.decode(chunk, { stream: true });
      if (!decoded) return;
      buffer += decoded;
      drainBuffer(false);
    },
    pushText(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      drainBuffer(false);
    },
    flush() {
      const trailingDecoded = decoder.decode();
      if (trailingDecoded) {
        buffer += trailingDecoded;
      }
      drainBuffer(true);
    },
    parseJson<T = unknown>(raw: string): T | null {
      try {
        return JSON.parse(raw) as T;
      } catch (err) {
        handlers.onMalformed?.(raw, err);
        return null;
      }
    },
  };
}
