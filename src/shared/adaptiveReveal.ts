/**
 * Shared grapheme-safe adaptive text reveal engine and minimal privacy-safe
 * streaming telemetry recorder.
 *
 * Pure module (no React/Node-specific imports) so reveal pacing, Stop freezing,
 * hidden-tab catch-up, and Unicode safety are unit-testable deterministically.
 */

export interface AdaptiveRevealOptions {
  /** Base prose reveal rate in graphemes per second (default: 115, within 80-150 cps). */
  proseCps?: number;
  /** Base code-block reveal rate in graphemes per second (default: 220, within 150-300 cps). */
  codeCps?: number;
  /** Minimum graphemes emitted per active frame step (default: 2). */
  minStepGraphemes?: number;
  /** Maximum graphemes emitted per active frame step when backlog is modest (default: 8). */
  maxStepGraphemes?: number;
  /** Target max post-transport drain duration in ms (default: 700, strictly < 1000ms). */
  maxPostTransportDrainMs?: number;
  /** When true, bypasses pacing and reveals text immediately. */
  reducedMotion?: boolean;
}

export interface AdaptiveRevealSnapshot {
  receivedText: string;
  displayedText: string;
  pendingLength: number;
  isTransportComplete: boolean;
  isStopped: boolean;
  isDrained: boolean;
  inCodeBlock: boolean;
}

export interface AdaptiveRevealController {
  /** Update the full cumulative text received from transport. */
  setReceivedText: (text: string) => void;
  /** Append a delta chunk received from transport. */
  appendReceivedDelta: (delta: string) => void;
  /** Mark transport as finished; triggers backlog catch-up so drain finishes <1s. */
  markTransportComplete: () => void;
  /** Update reduced-motion preference dynamically. */
  setReducedMotion: (reduced: boolean) => void;
  /** Notify whether document/tab is hidden; hidden tabs fast-forward immediately. */
  setHidden: (hidden: boolean) => void;
  /**
   * Advance displayedText based on elapsed frame time in ms.
   * Returns true if displayedText changed.
   */
  step: (elapsedMs: number) => boolean;
  /**
   * Immediately freeze displayedText at its exact visible state without draining
   * any pending buffered tail. Idempotent.
   */
  stop: () => string;
  /** Flush all remaining buffered text immediately (e.g., hidden-tab reconcile). */
  flushAll: () => string;
  /** Inspect current state without mutating it. */
  getSnapshot: () => AdaptiveRevealSnapshot;
}

interface GraphemeSegmenterLike {
  segment: (input: string) => Iterable<{ segment: string }>;
}

let cachedSegmenter: GraphemeSegmenterLike | null | undefined;

function getSegmenter(): GraphemeSegmenterLike | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    const IntlAny = globalThis.Intl as unknown as {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity: 'grapheme' }
      ) => GraphemeSegmenterLike;
    };
    if (typeof IntlAny?.Segmenter === 'function') {
      cachedSegmenter = new IntlAny.Segmenter(undefined, { granularity: 'grapheme' });
    } else {
      cachedSegmenter = null;
    }
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

/**
 * Splits a string into user-perceived grapheme clusters so combining marks
 * (e.g. Vietnamese diacritics), ZWJ sequences, and emoji surrogate pairs are
 * never split mid-character during progressive reveal.
 */
export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  const segmenter = getSegmenter();
  if (segmenter) {
    const result: string[] = [];
    for (const part of segmenter.segment(text)) {
      result.push(part.segment);
    }
    return result;
  }

  // Fallback: keep code points together with following combining marks and ZWJ sequences.
  const codePoints = Array.from(text);
  const clusters: string[] = [];
  const combiningRegex = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f\ufe0e\ufe0f]/;
  const skinToneRegex = /[\u{1f3fb}-\u{1f3ff}]/u;

  for (let i = 0; i < codePoints.length; i++) {
    const cp = codePoints[i];
    if (clusters.length === 0) {
      clusters.push(cp);
      continue;
    }
    const prev = clusters[clusters.length - 1];
    if (
      combiningRegex.test(cp) ||
      skinToneRegex.test(cp) ||
      cp === '\u200d' ||
      prev.endsWith('\u200d')
    ) {
      clusters[clusters.length - 1] = prev + cp;
    } else {
      clusters.push(cp);
    }
  }
  return clusters;
}

/**
 * Determines whether the cursor position at the end of `text` is currently
 * inside an unclosed fenced code block (``` or ~~~).
 */
export function isInsideFencedCodeBlock(text: string): boolean {
  if (!text) return false;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const lines = text.split('\n');
  for (const line of lines) {
    const trimmed = line.trimStart();
    const match = trimmed.match(/^(`{3,}|~{3,})/);
    if (!match) continue;
    const marker = match[1];
    if (!inFence) {
      inFence = true;
      fenceChar = marker[0];
      fenceLen = marker.length;
    } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === '') {
      inFence = false;
      fenceChar = '';
      fenceLen = 0;
    }
  }
  return inFence;
}

export function createAdaptiveRevealController(
  options: AdaptiveRevealOptions = {}
): AdaptiveRevealController {
  const proseCps = Math.max(80, Math.min(150, options.proseCps ?? 115));
  const codeCps = Math.max(150, Math.min(300, options.codeCps ?? 220));
  const minStep = Math.max(1, options.minStepGraphemes ?? 2);
  const maxStep = Math.max(minStep, options.maxStepGraphemes ?? 8);
  const maxDrainMs = Math.max(100, Math.min(950, options.maxPostTransportDrainMs ?? 700));

  let reducedMotion = Boolean(options.reducedMotion);
  let isHidden = false;
  let receivedText = '';
  let receivedGraphemes: string[] = [];
  let displayedCount = 0;
  let displayedText = '';
  let carry = 0;
  let isTransportComplete = false;
  let isStopped = false;
  let hasEmittedFirstChunk = false;
  let elapsedSinceCompleteMs = 0;

  const rebuildGraphemes = (nextText: string) => {
    receivedText = nextText;
    receivedGraphemes = splitGraphemes(nextText);
    if (displayedCount > receivedGraphemes.length) {
      // Upstream replaced/shrank content (e.g. reset or error replacement).
      displayedCount = receivedGraphemes.length;
      displayedText = receivedGraphemes.join('');
    }
  };

  const revealToCount = (nextCount: number): boolean => {
    const clamped = Math.max(displayedCount, Math.min(receivedGraphemes.length, nextCount));
    if (clamped === displayedCount) return false;
    displayedCount = clamped;
    displayedText = receivedGraphemes.slice(0, displayedCount).join('');
    if (displayedCount > 0) {
      hasEmittedFirstChunk = true;
    }
    return true;
  };

  const syncIfImmediate = () => {
    if (isStopped) return;
    if ((reducedMotion || isHidden) && displayedCount < receivedGraphemes.length) {
      revealToCount(receivedGraphemes.length);
    }
  };

  return {
    setReceivedText(text: string) {
      if (isStopped) return;
      if (text === receivedText) return;
      if (text.startsWith(receivedText)) {
        const delta = text.slice(receivedText.length);
        receivedText = text;
        const added = splitGraphemes(delta);
        if (added.length > 0) {
          // If the boundary could merge a combining mark into the previous cluster, re-segment tail safely.
          const last = receivedGraphemes[receivedGraphemes.length - 1];
          if (last && /[\u0300-\u036f\u200d\ufe0f]/.test(added[0])) {
            rebuildGraphemes(text);
          } else {
            receivedGraphemes.push(...added);
          }
        }
      } else {
        rebuildGraphemes(text);
      }

      syncIfImmediate();
    },

    appendReceivedDelta(delta: string) {
      if (isStopped || !delta) return;
      this.setReceivedText(receivedText + delta);
    },

    markTransportComplete() {
      if (isStopped) return;
      isTransportComplete = true;
      elapsedSinceCompleteMs = 0;
      syncIfImmediate();
    },

    setReducedMotion(reduced: boolean) {
      reducedMotion = reduced;
      syncIfImmediate();
    },

    setHidden(hidden: boolean) {
      isHidden = hidden;
      syncIfImmediate();
    },

    step(elapsedMs: number): boolean {
      if (isStopped) return false;
      const pending = receivedGraphemes.length - displayedCount;
      if (pending <= 0) return false;

      if (reducedMotion || isHidden) {
        return revealToCount(receivedGraphemes.length);
      }

      const safeDt = Math.max(0, Math.min(250, Number.isFinite(elapsedMs) ? elapsedMs : 16.67));

      // First non-empty text appears instantaneously without waiting for budget accumulation.
      if (!hasEmittedFirstChunk) {
        const initialBatch = Math.min(pending, Math.max(minStep, 4));
        return revealToCount(displayedCount + initialBatch);
      }

      const inCode = isInsideFencedCodeBlock(displayedText);
      const baseCps = inCode ? codeCps : proseCps;

      let stepCount: number;
      if (isTransportComplete) {
        elapsedSinceCompleteMs += safeDt;
        const remainingDrainMs = Math.max(16, maxDrainMs - elapsedSinceCompleteMs);
        if (elapsedSinceCompleteMs >= maxDrainMs) {
          return revealToCount(receivedGraphemes.length);
        }
        const neededRate = (pending / remainingDrainMs) * 1000;
        const effectiveCps = Math.max(baseCps, neededRate);
        carry += (effectiveCps * safeDt) / 1000;
        stepCount = Math.floor(carry);
        if (stepCount < minStep) stepCount = minStep;
      } else {
        // Backlog catch-up scales smoothly above base cps when upstream bursts ahead.
        const backlogMultiplier = pending > 240 ? 3.5 : pending > 120 ? 2.2 : pending > 60 ? 1.5 : 1;
        const effectiveCps = baseCps * backlogMultiplier;
        carry += (effectiveCps * safeDt) / 1000;
        stepCount = Math.floor(carry);
        if (stepCount <= 0) return false;
        const allowedMax = pending > 120 ? Math.max(maxStep, Math.ceil(pending / 12)) : maxStep;
        stepCount = Math.max(minStep, Math.min(allowedMax, stepCount));
      }

      carry = Math.max(0, carry - stepCount);
      return revealToCount(displayedCount + stepCount);
    },

    stop(): string {
      if (!isStopped) {
        isStopped = true;
      }
      // Strictly return exact currently displayed text; NEVER drain buffered tail.
      return displayedText;
    },

    flushAll(): string {
      if (isStopped) return displayedText;
      revealToCount(receivedGraphemes.length);
      return displayedText;
    },

    getSnapshot(): AdaptiveRevealSnapshot {
      return {
        receivedText,
        displayedText,
        pendingLength: Math.max(0, receivedGraphemes.length - displayedCount),
        isTransportComplete,
        isStopped,
        isDrained: displayedCount >= receivedGraphemes.length,
        inCodeBlock: isInsideFencedCodeBlock(displayedText),
      };
    },
  };
}

/**
 * Minimal, privacy-safe streaming timing telemetry.
 * Strictly numeric counters and durations — NEVER stores prompts, content,
 * API keys, or reasoning traces.
 */
export interface StreamTelemetryMetrics {
  ttfbMs: number | null;
  ttftMs: number | null;
  ttfvtMs: number | null;
  streamDurationMs: number | null;
  presentationOverheadMs: number | null;
  chunksReceived: number;
  bytesReceived: number;
}

export interface StreamTelemetryRecorder {
  markFirstByte: () => void;
  markFirstToken: () => void;
  markFirstVisibleText: () => void;
  recordChunk: (byteLength: number) => void;
  markTransportDone: () => void;
  markPresentationDone: () => void;
  getMetrics: () => StreamTelemetryMetrics;
}

function nowMs(): number {
  if (typeof globalThis.performance?.now === 'function') {
    return globalThis.performance.now();
  }
  return Date.now();
}

export function createStreamTelemetry(startTimeMs: number = nowMs()): StreamTelemetryRecorder {
  let ttfbMs: number | null = null;
  let ttftMs: number | null = null;
  let ttfvtMs: number | null = null;
  let transportDoneMs: number | null = null;
  let presentationDoneMs: number | null = null;
  let chunksReceived = 0;
  let bytesReceived = 0;

  const deltaFromStart = () => Math.max(0, Math.round(nowMs() - startTimeMs));

  return {
    markFirstByte() {
      if (ttfbMs === null) {
        ttfbMs = deltaFromStart();
      }
    },
    markFirstToken() {
      if (ttftMs === null) {
        ttftMs = deltaFromStart();
      }
    },
    markFirstVisibleText() {
      if (ttfvtMs === null) {
        ttfvtMs = deltaFromStart();
      }
    },
    recordChunk(byteLength: number) {
      chunksReceived += 1;
      if (Number.isFinite(byteLength) && byteLength > 0) {
        bytesReceived += Math.floor(byteLength);
      }
    },
    markTransportDone() {
      if (transportDoneMs === null) {
        transportDoneMs = nowMs();
      }
    },
    markPresentationDone() {
      if (presentationDoneMs === null) {
        presentationDoneMs = nowMs();
      }
    },
    getMetrics(): StreamTelemetryMetrics {
      const streamDurationMs =
        transportDoneMs !== null ? Math.max(0, Math.round(transportDoneMs - startTimeMs)) : null;
      const presentationOverheadMs =
        transportDoneMs !== null && presentationDoneMs !== null
          ? Math.max(0, Math.round(presentationDoneMs - transportDoneMs))
          : null;
      return {
        ttfbMs,
        ttftMs,
        ttfvtMs,
        streamDurationMs,
        presentationOverheadMs,
        chunksReceived,
        bytesReceived,
      };
    },
  };
}
