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
  lastEmittedDelta: string;
  deltaSeq: number;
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

interface FenceState {
  inFence: boolean;
  fenceChar: string;
  fenceLen: number;
  currentLine: string;
}

function createFenceState(): FenceState {
  return { inFence: false, fenceChar: '', fenceLen: 0, currentLine: '' };
}

function processFenceLine(state: FenceState, line: string): void {
  const trimmed = line.trimStart();
  const match = trimmed.match(/^(`{3,}|~{3,})/);
  if (!match) return;
  const marker = match[1];
  if (!state.inFence) {
    state.inFence = true;
    state.fenceChar = marker[0];
    state.fenceLen = marker.length;
  } else if (
    marker[0] === state.fenceChar &&
    marker.length >= state.fenceLen &&
    trimmed.slice(marker.length).trim() === ''
  ) {
    state.inFence = false;
    state.fenceChar = '';
    state.fenceLen = 0;
  }
}

/**
 * Incrementally advances fenced code block state over ONLY the newly appended
 * slice so per-frame pacing runs in O(delta) instead of O(totalLength).
 */
function advanceFenceState(state: FenceState, delta: string): void {
  if (!delta) return;
  let start = 0;
  while (start < delta.length) {
    const nlIdx = delta.indexOf('\n', start);
    if (nlIdx === -1) {
      state.currentLine += delta.slice(start);
      break;
    }
    const completedLine = state.currentLine + delta.slice(start, nlIdx);
    processFenceLine(state, completedLine);
    state.currentLine = '';
    start = nlIdx + 1;
  }
}

function isFenceStateInsideCode(state: FenceState): boolean {
  if (!state.currentLine) return state.inFence;
  const copy: FenceState = {
    inFence: state.inFence,
    fenceChar: state.fenceChar,
    fenceLen: state.fenceLen,
    currentLine: '',
  };
  processFenceLine(copy, state.currentLine);
  return copy.inFence;
}

/**
 * Determines whether the cursor position at the end of `text` is currently
 * inside an unclosed fenced code block (``` or ~~~).
 */
export function isInsideFencedCodeBlock(text: string): boolean {
  if (!text) return false;
  const state = createFenceState();
  advanceFenceState(state, text);
  return isFenceStateInsideCode(state);
}

const BOUNDARY_JOINER_REGEX = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f\ufe0e\ufe0f\u200d\u{1f3fb}-\u{1f3ff}]/u;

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
  let lastEmittedDelta = '';
  let deltaSeq = 0;
  let fenceState = createFenceState();
  let carry = 0;
  let isTransportComplete = false;
  let isStopped = false;
  let hasEmittedFirstChunk = false;
  let elapsedSinceCompleteMs = 0;

  const resetDisplayedToCount = (count: number) => {
    displayedCount = Math.max(0, Math.min(receivedGraphemes.length, count));
    displayedText = displayedCount > 0 ? receivedGraphemes.slice(0, displayedCount).join('') : '';
    fenceState = createFenceState();
    advanceFenceState(fenceState, displayedText);
  };

  const rebuildGraphemes = (nextText: string) => {
    receivedText = nextText;
    receivedGraphemes = splitGraphemes(nextText);
    if (displayedCount > receivedGraphemes.length) {
      resetDisplayedToCount(receivedGraphemes.length);
    }
  };

  const revealToCount = (nextCount: number): boolean => {
    const clamped = Math.max(displayedCount, Math.min(receivedGraphemes.length, nextCount));
    if (clamped === displayedCount) return false;
    let delta = '';
    for (let i = displayedCount; i < clamped; i++) {
      delta += receivedGraphemes[i];
    }
    displayedCount = clamped;
    displayedText += delta;
    lastEmittedDelta = delta;
    deltaSeq += 1;
    advanceFenceState(fenceState, delta);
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
        if (delta.length > 0) {
          const last = receivedGraphemes[receivedGraphemes.length - 1];
          const firstCp = Array.from(delta)[0] || '';
          const mayMerge =
            Boolean(last) &&
            (BOUNDARY_JOINER_REGEX.test(firstCp) ||
              last.endsWith('\u200d') ||
              // Split UTF-16 surrogate pair boundary
              (last.length > 0 && last.charCodeAt(last.length - 1) >= 0xd800 && last.charCodeAt(last.length - 1) <= 0xdbff));

          if (mayMerge) {
            // Re-segment only a bounded tail window (last 4 clusters + delta) instead of the entire message.
            const windowStart = Math.max(0, receivedGraphemes.length - 4);
            const prefixTail = receivedGraphemes.slice(windowStart).join('');
            const resegmentedTail = splitGraphemes(prefixTail + delta);
            receivedGraphemes.splice(windowStart, receivedGraphemes.length - windowStart, ...resegmentedTail);
            // If displayedCount fell inside the re-segmented tail, realign displayedText safely.
            if (displayedCount > windowStart) {
              resetDisplayedToCount(Math.min(displayedCount, receivedGraphemes.length));
            }
          } else {
            const added = splitGraphemes(delta);
            if (added.length > 0) {
              receivedGraphemes.push(...added);
            }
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

      const inCode = isFenceStateInsideCode(fenceState);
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
        // Keep final chunking smooth rather than flushing everything on frame 1 when modest backlog exists.
        if (pending > minStep * 2 && remainingDrainMs > 60) {
          const cap = Math.max(minStep, Math.ceil(pending / Math.max(2, remainingDrainMs / 16.67)));
          stepCount = Math.min(stepCount, Math.max(cap, Math.ceil(pending * 0.45)));
        }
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
        lastEmittedDelta,
        deltaSeq,
        pendingLength: Math.max(0, receivedGraphemes.length - displayedCount),
        isTransportComplete,
        isStopped,
        isDrained: displayedCount >= receivedGraphemes.length,
        inCodeBlock: isFenceStateInsideCode(fenceState),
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
