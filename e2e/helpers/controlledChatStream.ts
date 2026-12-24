/**
 * Controlled SSE Chat Stream Test Helper (Test/Dev Only — NEVER imported by src/client/ or src/server/)
 *
 * Mirrors the exact production SSE contract parsed by `src/client/services/geminiService.ts`
 * via `src/shared/streamingProtocol.ts`. Throws explicitly on unsupported event names
 * (such as `'token'`) so browser fixtures can never silently drift from production again.
 */

export const SUPPORTED_CHAT_SSE_EVENT_TYPES = [
  'routing',
  'status',
  'text',
  'thinking',
  'thinking_done',
  'metadata',
  'system_event',
  'model_switch',
  'message_saved',
  'error',
] as const;

export type SupportedChatSseEventType = (typeof SUPPORTED_CHAT_SSE_EVENT_TYPES)[number];

const SUPPORTED_EVENT_SET: ReadonlySet<string> = new Set<string>(SUPPORTED_CHAT_SSE_EVENT_TYPES);

export function assertSupportedChatSseEventType(type: string): asserts type is SupportedChatSseEventType {
  if (!SUPPORTED_EVENT_SET.has(type)) {
    throw new Error(
      `Unsupported chat SSE fixture event type "${type}". ` +
        `Production parser only handles: ${SUPPORTED_CHAT_SSE_EVENT_TYPES.join(', ')}.`,
    );
  }
}

export function formatChatSseHeartbeat(comment = 'sse connected'): string {
  return `: ${comment}\n\n`;
}

export function formatChatSseEvent(type: SupportedChatSseEventType, data: unknown): string {
  assertSupportedChatSseEventType(type);
  if (type === 'text' && typeof data !== 'string') {
    throw new TypeError(`SSE "text" event data must be a string, received ${typeof data}.`);
  }
  return `data: ${JSON.stringify({ type, data })}\n\n`;
}

export function formatChatSseEnd(): string {
  return 'event: end\ndata: {}\n\n';
}

export interface ControlledChatStreamController {
  stream: ReadableStream<Uint8Array>;
  emitText: (text: string) => boolean;
  emitStatus: (status: string | { message: string }) => boolean;
  emitRouting: (routing: Record<string, unknown>) => boolean;
  emitMetadata: (metadata: Record<string, unknown>) => boolean;
  emitThinking: (text: string) => boolean;
  emitThinkingDone: () => boolean;
  emitModelSwitch: (payload: Record<string, unknown>) => boolean;
  emitMessageSaved: (payload: Record<string, unknown>) => boolean;
  emitSystemEvent: (payload: Record<string, unknown>) => boolean;
  emitError: (error: string | { message: string; code?: string; status?: number }) => boolean;
  emitRawEvent: (type: string, data: unknown) => boolean;
  complete: () => boolean;
  abort: () => boolean;
  hold: () => void;
  release: () => void;
  isClosed: () => boolean;
  isAborted: () => boolean;
  isComplete: () => boolean;
  isHeld: () => boolean;
}

export interface ControlledChatStreamOptions {
  signal?: AbortSignal | null;
  initialHeartbeat?: boolean;
}

export function createControlledChatStream(
  options: ControlledChatStreamOptions = {},
): ControlledChatStreamController {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  let aborted = false;
  let completed = false;
  let held = false;
  const queuedFrames: string[] = [];

  const enqueueRaw = (raw: string): boolean => {
    if (closed || aborted || completed) return false;
    if (held) {
      queuedFrames.push(raw);
      return true;
    }
    if (!controllerRef) return false;
    try {
      controllerRef.enqueue(encoder.encode(raw));
      return true;
    } catch {
      closed = true;
      return false;
    }
  };

  const closeStream = () => {
    if (closed) return;
    closed = true;
    queuedFrames.length = 0;
    try {
      controllerRef?.close();
    } catch {
      // Stream may already be closed/cancelled by consumer.
    }
  };

  const flushHeld = () => {
    if (closed || aborted || !controllerRef) return;
    while (queuedFrames.length > 0 && !held && !closed && !aborted) {
      const next = queuedFrames.shift()!;
      try {
        controllerRef.enqueue(encoder.encode(next));
      } catch {
        closed = true;
        return;
      }
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      if (options.initialHeartbeat !== false) {
        enqueueRaw(formatChatSseHeartbeat());
      }
      if (options.signal) {
        if (options.signal.aborted) {
          aborted = true;
          closeStream();
          return;
        }
        options.signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            closeStream();
          },
          { once: true },
        );
      }
    },
    cancel() {
      aborted = true;
      closeStream();
    },
  });

  const emitTyped = (type: SupportedChatSseEventType, data: unknown): boolean => {
    const frame = formatChatSseEvent(type, data);
    return enqueueRaw(frame);
  };

  return {
    stream,
    emitText: (text: string) => emitTyped('text', text),
    emitStatus: (status) =>
      emitTyped('status', typeof status === 'string' ? { message: status } : status),
    emitRouting: (routing) => emitTyped('routing', routing),
    emitMetadata: (metadata) => emitTyped('metadata', metadata),
    emitThinking: (text: string) => emitTyped('thinking', text),
    emitThinkingDone: () => emitTyped('thinking_done', {}),
    emitModelSwitch: (payload) => emitTyped('model_switch', payload),
    emitMessageSaved: (payload) => emitTyped('message_saved', payload),
    emitSystemEvent: (payload) => emitTyped('system_event', payload),
    emitError: (error) =>
      emitTyped('error', typeof error === 'string' ? { message: error } : error),
    emitRawEvent: (type: string, data: unknown) => {
      assertSupportedChatSseEventType(type);
      return emitTyped(type, data);
    },
    complete: () => {
      if (closed || aborted || completed) return false;
      completed = true;
      held = false;
      flushHeld();
      if (closed || aborted || !controllerRef) return false;
      try {
        controllerRef.enqueue(encoder.encode(formatChatSseEnd()));
      } catch {
        closed = true;
        return false;
      }
      closeStream();
      return true;
    },
    abort: () => {
      if (aborted) return false;
      aborted = true;
      closeStream();
      return true;
    },
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      flushHeld();
    },
    isClosed: () => closed,
    isAborted: () => aborted,
    isComplete: () => completed,
    isHeld: () => held,
  };
}

export interface BrowserControlledChatConfig {
  token: string;
  supportedEvents: readonly string[];
  globalPrefix: string;
}

/**
 * Self-contained Playwright `page.addInitScript` installer that intercepts ONLY `/api/chat`
 * and enforces the exact same supported SSE event contract inside the browser context.
 * Unsupported event types (e.g. `'token'`) throw immediately instead of being silently ignored.
 */
export function installControlledChatFetchInBrowser(cfg: BrowserControlledChatConfig): void {
  if (!localStorage.getItem('session')) {
    localStorage.setItem('session', cfg.token);
  }
  const win = window as any;
  const supported = new Set<string>(cfg.supportedEvents);
  const streams: any[] = [];
  const p = cfg.globalPrefix;
  win[`${p}Streams`] = streams;

  const assertType = (type: string) => {
    if (!supported.has(type)) {
      throw new Error(
        `Unsupported chat SSE fixture event type "${type}". Expected one of: ${cfg.supportedEvents.join(', ')}`,
      );
    }
  };

  win[`${p}Emit`] = (idx: number, type: string, data: unknown) => {
    assertType(type);
    if (type === 'text' && typeof data !== 'string') {
      throw new TypeError(`SSE "text" event data must be a string, received ${typeof data}.`);
    }
    const s = streams[idx];
    if (!s || s.closed || s.aborted || s.completed) return false;
    if (type === 'text') s.textEventCount = (s.textEventCount || 0) + 1;
    return s.send(`data: ${JSON.stringify({ type, data })}\n\n`);
  };
  win[`${p}Hold`] = (idx: number) => {
    const s = streams[idx];
    if (!s) return false;
    s.held = true;
    return true;
  };
  win[`${p}Release`] = (idx: number) => {
    const s = streams[idx];
    if (!s) return false;
    s.release();
    return true;
  };
  win[`${p}Abort`] = (idx: number) => {
    const s = streams[idx];
    if (!s || s.aborted) return false;
    s.aborted = true;
    s.close();
    return true;
  };
  win[`${p}Close`] = (idx: number, sendEnd = true) => {
    const s = streams[idx];
    if (!s || s.closed || s.aborted || s.completed) return false;
    s.completed = true;
    s.release();
    if (sendEnd) {
      s.forceSend('event: end\ndata: {}\n\n');
    }
    s.close();
    return true;
  };
  win[`${p}WasAborted`] = (idx: number) => Boolean(streams[idx]?.aborted);
  win[`${p}StreamCount`] = () => streams.length;
  win[`${p}Stats`] = () => ({
    streamCount: streams.length,
    opened: streams.length,
    activeCount: streams.filter((s) => s && !s.closed && !s.aborted && !s.completed).length,
    completedCount: streams.filter((s) => Boolean(s?.completed)).length,
    abortedCount: streams.filter((s) => Boolean(s?.aborted)).length,
    textEventCount: streams.reduce((sum, s) => sum + (Number(s?.textEventCount) || 0), 0),
    completed: streams.some((s) => Boolean(s?.completed)),
    aborted: streams.some((s) => Boolean(s?.aborted)),
    closed: streams.every((s) => Boolean(s?.closed)) && streams.length > 0,
  });
  win[`${p}CleanupAll`] = () => {
    let releasedCount = 0;
    let abortedCount = 0;
    for (const s of streams) {
      if (!s) continue;
      if (s.held) {
        try {
          s.release();
          releasedCount += 1;
        } catch {}
      }
      if (!s.closed && !s.aborted) {
        s.aborted = true;
        try {
          s.close();
        } catch {}
        abortedCount += 1;
      }
    }
    return { releasedCount, abortedCount };
  };

  const origFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.includes('/api/chat')) {
      return origFetch(input, init);
    }
    const encoder = new TextEncoder();
    const queue: string[] = [];
    const entry: any = {
      aborted: false,
      closed: false,
      completed: false,
      held: false,
      send: () => false,
      forceSend: () => false,
      release: () => {},
      close: () => {},
    };
    streams.push(entry);
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        entry.forceSend = (raw: string) => {
          if (entry.closed || entry.aborted) return false;
          try {
            controller.enqueue(encoder.encode(raw));
            return true;
          } catch {
            entry.closed = true;
            return false;
          }
        };
        entry.send = (raw: string) => {
          if (entry.closed || entry.aborted || entry.completed) return false;
          if (entry.held) {
            queue.push(raw);
            return true;
          }
          return entry.forceSend(raw);
        };
        entry.release = () => {
          entry.held = false;
          while (queue.length > 0 && !entry.closed && !entry.aborted) {
            entry.forceSend(queue.shift()!);
          }
        };
        entry.close = () => {
          if (entry.closed) return;
          entry.closed = true;
          queue.length = 0;
          try {
            controller.close();
          } catch {}
        };
        entry.forceSend(': sse connected\n\n');
        init?.signal?.addEventListener('abort', () => {
          entry.aborted = true;
          entry.close();
        });
      },
      cancel() {
        entry.aborted = true;
        entry.close();
      },
    });
    return new Response(readable, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  };
}
