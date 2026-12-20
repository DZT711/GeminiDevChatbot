/**
 * Shared SSE streaming protocol parser and backward-compatible message metadata
 * envelope helpers used across server relay, client streaming, and persistence.
 *
 * Pure module (zero Node/DOM-only APIs) so it runs identically in Node tests,
 * Express/serverless routes, and browser bundles.
 */

export const STOPPED_BEFORE_TEXT_MESSAGE = 'Stopped before a response was generated.';
export const INTERNAL_MESSAGE_META_MARKER = '__dgMeta';
export const INTERNAL_MESSAGE_META_VERSION = 1;

export type GenerationPhase =
  | 'connecting'
  | 'waiting'
  | 'thinking'
  | 'streaming'
  | 'tool'
  | 'stopping'
  | 'done'
  | 'stopped'
  | 'error';

export type StoppedReason = 'user_before_text' | 'user_partial' | 'interrupted';

export interface MessageEditVersion {
  content: string;
  timestamp: number;
  attachments?: unknown[];
}

export type MessageEditEntry = string | MessageEditVersion;

export interface PersistedMessageMeta {
  editHistory?: MessageEditEntry[];
  activeVersionIndex?: number;
  stopped?: boolean;
  stoppedReason?: StoppedReason;
  error?: string;
  errorStatus?: number;
  thinkingContent?: string;
  thoughtDurationSeconds?: number;
  isFallback?: boolean;
  generationId?: string;
  generationPhase?: GenerationPhase;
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

/**
 * Extracts validated internal persistence metadata from an attachments array.
 */
export function decodeMessageMetaFromAttachments(attachments: unknown): PersistedMessageMeta {
  if (!Array.isArray(attachments)) return {};
  const found = attachments.find((item) => isInternalMetaAttachment(item));
  if (!found || typeof found !== 'object') return {};

  const raw = found as unknown as Record<string, unknown>;
  const meta: PersistedMessageMeta = {};

  if (Array.isArray(raw.editHistory)) {
    const validVersions: MessageEditEntry[] = [];
    for (const v of raw.editHistory) {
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
    if (validVersions.length > 0) {
      meta.editHistory = validVersions;
    }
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

  if (
    raw.stoppedReason === 'user_before_text' ||
    raw.stoppedReason === 'user_partial' ||
    raw.stoppedReason === 'interrupted'
  ) {
    meta.stoppedReason = raw.stoppedReason;
  }

  if (typeof raw.error === 'string' && raw.error.length > 0) {
    meta.error = raw.error;
  }

  if (
    typeof raw.errorStatus === 'number' &&
    Number.isInteger(raw.errorStatus) &&
    raw.errorStatus >= 100 &&
    raw.errorStatus <= 599
  ) {
    meta.errorStatus = raw.errorStatus;
  }

  if (typeof raw.thinkingContent === 'string' && raw.thinkingContent.length > 0) {
    meta.thinkingContent = raw.thinkingContent;
  }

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
    meta.generationId = raw.generationId;
  }

  if (
    raw.generationPhase === 'connecting' ||
    raw.generationPhase === 'waiting' ||
    raw.generationPhase === 'thinking' ||
    raw.generationPhase === 'streaming' ||
    raw.generationPhase === 'tool' ||
    raw.generationPhase === 'stopping' ||
    raw.generationPhase === 'done' ||
    raw.generationPhase === 'stopped' ||
    raw.generationPhase === 'error'
  ) {
    meta.generationPhase = raw.generationPhase;
  }

  return meta;
}

/**
 * Encodes extra message persistence fields into a single internal metadata envelope
 * appended to the message's `attachments` array, preserving all user attachments.
 * Returns the cleaned user attachments if no extra metadata is present.
 */
export function encodeMessageMetaIntoAttachments(
  attachments: unknown,
  meta: PersistedMessageMeta
): unknown[] {
  const userAttachments = stripInternalMetaAttachments(attachments);
  const envelope: InternalMetaEnvelope = {
    [INTERNAL_MESSAGE_META_MARKER]: INTERNAL_MESSAGE_META_VERSION,
  };
  let hasMeta = false;

  if (Array.isArray(meta.editHistory) && meta.editHistory.length > 0) {
    const encodedVersions: MessageEditEntry[] = [];
    for (const v of meta.editHistory) {
      if (typeof v === 'string') {
        encodedVersions.push(v);
      } else if (
        v &&
        typeof v === 'object' &&
        typeof v.content === 'string' &&
        typeof v.timestamp === 'number' &&
        Number.isFinite(v.timestamp)
      ) {
        encodedVersions.push({
          content: v.content,
          timestamp: v.timestamp,
          ...(Array.isArray(v.attachments)
            ? { attachments: stripInternalMetaAttachments(v.attachments) }
            : {}),
        });
      }
    }
    if (encodedVersions.length > 0) {
      envelope.editHistory = encodedVersions;
      hasMeta = true;
    }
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

  if (
    meta.stoppedReason === 'user_before_text' ||
    meta.stoppedReason === 'user_partial' ||
    meta.stoppedReason === 'interrupted'
  ) {
    envelope.stoppedReason = meta.stoppedReason;
    hasMeta = true;
  }

  if (typeof meta.error === 'string' && meta.error.length > 0) {
    envelope.error = meta.error;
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

  if (typeof meta.thinkingContent === 'string' && meta.thinkingContent.length > 0) {
    envelope.thinkingContent = meta.thinkingContent;
    hasMeta = true;
  }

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
    envelope.generationId = meta.generationId;
    hasMeta = true;
  }

  if (
    meta.generationPhase === 'connecting' ||
    meta.generationPhase === 'waiting' ||
    meta.generationPhase === 'thinking' ||
    meta.generationPhase === 'streaming' ||
    meta.generationPhase === 'tool' ||
    meta.generationPhase === 'stopping' ||
    meta.generationPhase === 'done' ||
    meta.generationPhase === 'stopped' ||
    meta.generationPhase === 'error'
  ) {
    envelope.generationPhase = meta.generationPhase;
    hasMeta = true;
  }

  return hasMeta ? [...userAttachments, envelope] : userAttachments;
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
