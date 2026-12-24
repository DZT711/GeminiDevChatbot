/**
 * DevGenie — Post-P01-A-02 R7.5 Targeted Regression Suite
 *
 * Covers:
 * - CANCEL01–CANCEL10: Session+run+controller cancellation ownership & isolation (R7.5-01)
 * - CI-DRIFT01–CI-DRIFT06: Deterministic CI execution coverage drift guard (R7.5-02)
 * - RACE01–RACE08: Behavioral preference synchronization races with deferred-promise barriers (R7.5-03)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ChatGenerationCoordinator,
  GenerationCancellationRegistry,
  createSerializedStateSyncQueue,
  resolveStopSessionId,
} from '../../client/services/chatGenerationCoordinator.js';
import { IncrementalSessionSyncTracker } from '../../client/services/incrementalSyncTracker.js';
import { createAdaptiveRevealController } from '../../shared/adaptiveReveal.js';
import { verifyCiCoverage, verifyRepoCiCoverage } from '../../../scripts/verify-ci-coverage.mjs';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function prefsHash(tracker: IncrementalSessionSyncTracker, activeKeyId: string): string {
  return tracker.hashSnapshot({
    theme: 'dark',
    currentModel: activeKeyId.includes('or')
      ? 'meta-llama/llama-3.3-70b-instruct:free'
      : 'gemini-2.5-flash',
    activeKeyId,
    showSkillSuggestions: true,
    enabledModels: [],
  });
}

let passed = 0;
let failed = 0;

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`[PASS] ${id}: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`[FAIL] ${id}: ${name} — ${err?.stack || err?.message || err}`);
  }
}

/**
 * Mirrors the exact handleStop ownership flow in src/client/hooks/useChatSessions.ts
 * using the real production coordinator, cancellation registry, and reveal controller.
 */
function createCancellationHarness() {
  const coordinator = new ChatGenerationCoordinator();
  const registry = new GenerationCancellationRegistry();
  const reveals = new Map<number, ReturnType<typeof createAdaptiveRevealController>>();
  const abortCounts = new Map<number, number>();
  const finalizeEvents: Array<{ runId: number; sessionId: string; outcome: string; stoppedReason?: string }> = [];
  const loadingByView = { isLoading: false, currentSessionId: null as string | null };
  let legacyGlobalAbortRef: AbortController | null = null;
  let legacyActiveRunId = 0;

  function startRun(sessionId: string, prompt: string) {
    const binding = coordinator.start({
      sessionId,
      userMessageId: `u-${sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      assistantMessageId: `a-${sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      baseMessages: [{ id: `u-${sessionId}`, role: 'user', content: prompt }],
      modelName: 'gemini-2.5-flash',
      userId: 'u1',
    });
    const controller = new AbortController();
    abortCounts.set(binding.runId, 0);
    controller.signal.addEventListener('abort', () => {
      abortCounts.set(binding.runId, (abortCounts.get(binding.runId) ?? 0) + 1);
    });
    const reveal = createAdaptiveRevealController({ reducedMotion: false });
    reveals.set(binding.runId, reveal);
    registry.register(sessionId, binding.runId, controller);
    legacyGlobalAbortRef = controller;
    legacyActiveRunId = binding.runId;
    loadingByView.currentSessionId = sessionId;
    loadingByView.isLoading = true;
    return { binding, controller, reveal };
  }

  function finalize(runId: number, outcome: 'completed' | 'stopped', afterTransportComplete = false) {
    const reveal = reveals.get(runId);
    const frozenDisplayed =
      outcome === 'stopped' && reveal ? reveal.stop() : reveal?.getSnapshot().displayedText;
    reveals.delete(runId);
    const res = coordinator.finalize(runId, outcome, {
      displayedContent: frozenDisplayed,
      afterTransportComplete,
    });
    if (!res || res.alreadyFinalized) return res;
    registry.release(res.binding.sessionId, runId);
    const lastMsg = res.messages[res.messages.length - 1];
    finalizeEvents.push({
      runId,
      sessionId: res.binding.sessionId,
      outcome,
      stoppedReason: lastMsg?.stoppedReason,
    });
    if (loadingByView.currentSessionId === res.binding.sessionId) {
      loadingByView.isLoading = coordinator.getRunForSession(res.binding.sessionId) !== undefined;
    }
    return res;
  }

  function stop(targetSessionId?: unknown) {
    const sessionId = resolveStopSessionId(targetSessionId, loadingByView.currentSessionId);
    if (!sessionId) return { stopped: false };
    const sessionRunId = coordinator.getRunForSession(sessionId);
    if (sessionRunId === undefined) return { stopped: false };
    const reveal = reveals.get(sessionRunId);
    const wasTransportComplete = Boolean(reveal?.getSnapshot().isTransportComplete);
    const frozenDisplayed = reveal ? reveal.stop() : undefined;
    const abortResult = registry.abortRun(sessionId, sessionRunId);
    if (abortResult.target && legacyGlobalAbortRef === abortResult.target.controller) {
      legacyGlobalAbortRef = null;
    }
    if (sessionId === loadingByView.currentSessionId) {
      loadingByView.isLoading = false;
    }
    const res = coordinator.finalize(sessionRunId, 'stopped', {
      displayedContent: frozenDisplayed,
      afterTransportComplete: wasTransportComplete,
    });
    reveals.delete(sessionRunId);
    if (res && !res.alreadyFinalized) {
      registry.release(sessionId, sessionRunId);
      const lastMsg = res.messages[res.messages.length - 1];
      finalizeEvents.push({
        runId: sessionRunId,
        sessionId,
        outcome: 'stopped',
        stoppedReason: lastMsg?.stoppedReason,
      });
    }
    return { stopped: true, runId: sessionRunId, res };
  }

  function selectSession(sessionId: string) {
    loadingByView.currentSessionId = sessionId;
    loadingByView.isLoading = coordinator.getRunForSession(sessionId) !== undefined;
  }

  return {
    coordinator,
    registry,
    reveals,
    abortCounts,
    finalizeEvents,
    loadingByView,
    getLegacyGlobalAbortRef: () => legacyGlobalAbortRef,
    getLegacyActiveRunId: () => legacyActiveRunId,
    startRun,
    finalize,
    stop,
    selectSession,
  };
}

async function main() {
  // ── R7.5-01: Cancellation Isolation (CANCEL01–CANCEL10) ──────────────────

  await check('CANCEL01', 'No-arg Stop on session A aborts A exactly once while leaving later-started B active', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'Prompt A');
    const runB = h.startRun('sess-B', 'Prompt B');
    assert.equal(h.getLegacyGlobalAbortRef(), runB.controller);

    h.selectSession('sess-A');
    const res = h.stop(); // no-argument UI handler path

    assert.equal(res.stopped, true);
    assert.equal(runA.controller.signal.aborted, true);
    assert.equal(h.abortCounts.get(runA.binding.runId), 1);
    assert.equal(runB.controller.signal.aborted, false);
    assert.equal(h.abortCounts.get(runB.binding.runId), 0);
    assert.equal(h.coordinator.isActive(runB.binding.runId), true);
    assert.equal(h.getLegacyGlobalAbortRef(), runB.controller);
  });

  await check('CANCEL02', 'Explicit Stop on B leaves A active and untouched', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'Prompt A');
    const runB = h.startRun('sess-B', 'Prompt B');

    const res = h.stop('sess-B');

    assert.equal(res.stopped, true);
    assert.equal(runB.controller.signal.aborted, true);
    assert.equal(runA.controller.signal.aborted, false);
    assert.equal(h.coordinator.isActive(runA.binding.runId), true);
    assert.equal(h.registry.getForRun('sess-A', runA.binding.runId)?.controller, runA.controller);
  });

  await check('CANCEL03', 'Stopping A allows B to continue receiving chunks and finalize cleanly', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'Prompt A');
    const runB = h.startRun('sess-B', 'Prompt B');

    h.coordinator.recordChunk(runA.binding.runId, 'Partial A');
    h.coordinator.recordChunk(runB.binding.runId, 'Chunk 1 B ');
    h.selectSession('sess-A');
    h.stop();

    assert.equal(h.coordinator.isFinalized(runA.binding.runId), true);
    assert.equal(h.coordinator.recordChunk(runB.binding.runId, 'Chunk 1 B Chunk 2 B'), true);
    const doneB = h.finalize(runB.binding.runId, 'completed');
    assert.equal(doneB?.outcome, 'completed');
    assert.equal(doneB?.messages[doneB.messages.length - 1].content, 'Chunk 1 B Chunk 2 B');
    assert.equal(runB.controller.signal.aborted, false);
  });

  await check('CANCEL04', 'Stopping idle session C while B is generating leaves B completely unaffected', () => {
    const h = createCancellationHarness();
    const runB = h.startRun('sess-B', 'Prompt B');
    h.selectSession('sess-C'); // idle session

    const res = h.stop();

    assert.equal(res.stopped, false);
    assert.equal(runB.controller.signal.aborted, false);
    assert.equal(h.coordinator.isActive(runB.binding.runId), true);
    assert.equal(h.finalizeEvents.length, 0);
    h.selectSession('sess-B');
    assert.equal(h.loadingByView.isLoading, true);
  });

  await check('CANCEL05', 'Repeated Stop on A is idempotent with zero duplicate aborts or terminal events', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'Prompt A');
    h.selectSession('sess-A');

    const first = h.stop('sess-A');
    const second = h.stop('sess-A');

    assert.equal(first.stopped, true);
    assert.equal(second.stopped, false);
    assert.equal(h.abortCounts.get(runA.binding.runId), 1);
    assert.equal(h.finalizeEvents.length, 1);
  });

  await check('CANCEL06', 'Stale cancellation callback for A1 cannot cancel newer run A2 in the same session', () => {
    const h = createCancellationHarness();
    const runA1 = h.startRun('sess-A', 'First');
    h.finalize(runA1.binding.runId, 'completed');
    const runA2 = h.startRun('sess-A', 'Second');

    const staleAbort = h.registry.abortRun('sess-A', runA1.binding.runId);
    const staleRelease = h.registry.release('sess-A', runA1.binding.runId, runA1.controller);

    assert.equal(staleAbort.didAbort, false);
    assert.equal(staleRelease, false);
    assert.equal(runA2.controller.signal.aborted, false);
    assert.equal(h.coordinator.isActive(runA2.binding.runId), true);
    assert.equal(h.registry.getActiveForSession('sess-A')?.controller, runA2.controller);
  });

  await check('CANCEL07', 'React MouseEvent-like object is never interpreted as a session ID', () => {
    const fakeMouseEvent = { type: 'click', target: { id: 'btn' }, nativeEvent: {}, preventDefault() {} };
    assert.equal(resolveStopSessionId(fakeMouseEvent, 'sess-real'), 'sess-real');
    assert.equal(resolveStopSessionId('   ', 'sess-real'), 'sess-real');
    assert.equal(resolveStopSessionId(fakeMouseEvent, undefined), undefined);
    assert.equal(resolveStopSessionId('  sess-explicit  ', 'sess-real'), 'sess-explicit');
  });

  await check('CANCEL08', 'Stopping after transport completion while revealing preserves user_after_provider_complete', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'Explain concurrency');
    runA.reveal.appendReceivedDelta('Hello world from completed upstream stream awaiting smooth reveal drain.');
    runA.reveal.step(16);
    runA.reveal.markTransportComplete();
    assert.equal(runA.reveal.getSnapshot().isTransportComplete, true);
    assert.equal(runA.reveal.getSnapshot().isDrained, false);

    const stopRes = h.stop('sess-A');
    const lastMsg = stopRes.res?.messages[stopRes.res.messages.length - 1];
    assert.equal(lastMsg?.stopped, true);
    assert.equal(lastMsg?.stoppedReason, 'user_after_provider_complete');
  });

  await check('CANCEL09', 'Stopping A preserves B loading state, controller, reveal state, and content', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'A');
    const runB = h.startRun('sess-B', 'B');
    runB.reveal.appendReceivedDelta('Streaming output for B');
    runB.reveal.step(16);
    h.coordinator.recordChunk(runB.binding.runId, 'Streaming output for B');
    h.coordinator.recordChunk(runA.binding.runId, 'Partial A');

    h.selectSession('sess-A');
    h.stop();
    assert.equal(h.loadingByView.isLoading, false);

    h.selectSession('sess-B');
    assert.equal(h.loadingByView.isLoading, true);
    assert.equal(runB.controller.signal.aborted, false);
    assert.equal(h.registry.getForRun('sess-B', runB.binding.runId)?.controller, runB.controller);
    assert.equal(h.coordinator.getProgress(runB.binding.runId)?.content, 'Streaming output for B');
  });

  await check('CANCEL10', 'Account-reset cleanup aborts active runs cleanly while normal completion never deletes another run controller', () => {
    const h = createCancellationHarness();
    const runA = h.startRun('sess-A', 'A');
    const runB = h.startRun('sess-B', 'B');
    // Normal completion of A must not remove B's controller
    h.finalize(runA.binding.runId, 'completed');
    assert.equal(h.registry.getForRun('sess-B', runB.binding.runId)?.controller, runB.controller);

    // Production source check: handleStop contains zero legacy activeStreamRunIdRef fallback
    const hookSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
    assert.ok(!hookSrc.includes('sessionRunId ?? activeStreamRunIdRef.current'));
    assert.ok(hookSrc.includes('cancellationRegistryRef.current.abortRun(sessionId, sessionRunId)'));
    assert.ok(hookSrc.includes('cancellationRegistryRef.current.abortAllForAccountReset()'));
    const chatWindowSrc = fs.readFileSync(path.resolve('src/client/components/ChatWindow.tsx'), 'utf8');
    assert.ok(chatWindowSrc.includes('onClick={() => handleStop(currentSessionId)}'));

    // Genuine account reset aborts remaining B controller
    const aborted = h.registry.abortAllForAccountReset();
    assert.equal(aborted, 1);
    assert.equal(runB.controller.signal.aborted, true);
    assert.equal(h.registry.getRegisteredCount(), 0);
  });

  // ── R7.5-02: CI Coverage Drift Guard (CI-DRIFT01–CI-DRIFT06) ─────────────

  const repoPkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const repoLocalCi = fs.readFileSync(path.resolve('scripts/run-ci-verification.mjs'), 'utf8');
  const repoWorkflow = fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');

  await check('CI-DRIFT01', 'Live repository passes CI coverage verification for R7.4 and R7.5', () => {
    const result = verifyRepoCiCoverage(process.cwd());
    assert.equal(result.ok, true, `Expected OK, got errors: ${result.errors.join('; ')}`);
  });

  await check('CI-DRIFT02', 'Summary-only occurrence in ci.yml fails CI coverage guard', () => {
    const summaryOnlyWorkflow = repoWorkflow
      .replace('run: npm run test:batch-a-r7-4', 'run: npm run test:unit')
      .replace('run: npm run test:batch-a-r7-5', 'run: npm run test:unit');
    const result = verifyCiCoverage({
      packageJson: repoPkg,
      ciVerificationSource: repoLocalCi,
      workflowYaml: summaryOnlyWorkflow,
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e: string) => e.includes('test:batch-a-r7-4')));
    assert.ok(result.errors.some((e: string) => e.includes('test:batch-a-r7-5')));
  });

  await check('CI-DRIFT03', 'Commented-out run command in ci.yml fails CI coverage guard', () => {
    const commentedWorkflow = repoWorkflow.replace(
      'run: npm run test:batch-a-r7-4',
      '# run: npm run test:batch-a-r7-4',
    );
    const result = verifyCiCoverage({
      packageJson: repoPkg,
      ciVerificationSource: repoLocalCi,
      workflowYaml: commentedWorkflow,
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e: string) => e.includes('test:batch-a-r7-4')));
  });

  await check('CI-DRIFT04', 'Echo-only line inside run step fails CI coverage guard', () => {
    const echoWorkflow = repoWorkflow.replace(
      'run: npm run test:batch-a-r7-5',
      'run: echo "npm run test:batch-a-r7-5"',
    );
    const result = verifyCiCoverage({
      packageJson: repoPkg,
      ciVerificationSource: repoLocalCi,
      workflowYaml: echoWorkflow,
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e: string) => e.includes('test:batch-a-r7-5')));
  });

  await check('CI-DRIFT05', 'continue-on-error: true or || true bypass fails CI coverage guard', () => {
    const swallowedWorkflow = repoWorkflow.replace(
      'run: npm run test:batch-a-r7-4',
      'continue-on-error: true\n        run: npm run test:batch-a-r7-4',
    );
    const r1 = verifyCiCoverage({
      packageJson: repoPkg,
      ciVerificationSource: repoLocalCi,
      workflowYaml: swallowedWorkflow,
    });
    assert.equal(r1.ok, false);
    assert.ok(r1.errors.some((e: string) => e.includes('continue-on-error')));

    const orTrueWorkflow = repoWorkflow.replace(
      'run: npm run test:batch-a-r7-5',
      'run: npm run test:batch-a-r7-5 || true',
    );
    const r2 = verifyCiCoverage({
      packageJson: repoPkg,
      ciVerificationSource: repoLocalCi,
      workflowYaml: orTrueWorkflow,
    });
    assert.equal(r2.ok, false);
    assert.ok(r2.errors.some((e: string) => e.includes('test:batch-a-r7-5')));
  });

  await check('CI-DRIFT06', 'Missing package.json script or local run-ci-verification step fails CI coverage guard', () => {
    const badPkg = { scripts: { ...repoPkg.scripts } };
    delete badPkg.scripts['test:batch-a-r7-5'];
    const r1 = verifyCiCoverage({
      packageJson: badPkg,
      ciVerificationSource: repoLocalCi,
      workflowYaml: repoWorkflow,
    });
    assert.equal(r1.ok, false);
    assert.ok(r1.errors.some((e: string) => e.includes('Missing package.json script')));

    const badLocal = repoLocalCi.replace("['run', 'test:r7-4']", "['run', 'test:removed']");
    const r2 = verifyCiCoverage({
      packageJson: repoPkg,
      ciVerificationSource: badLocal,
      workflowYaml: repoWorkflow,
    });
    assert.equal(r2.ok, false);
    assert.ok(r2.errors.some((e: string) => e.includes('scripts/run-ci-verification.mjs')));
  });

  // ── R7.5-03: Behavioral Preference Race Suite (RACE01–RACE08) ────────────

  interface FakePutEntry {
    activeKeyId: string;
    revision: number;
    deferred: Deferred<{ success: boolean; revision: number; appliedSessionIds: string[] }>;
    appliedOnBackend: boolean;
  }

  function createControlledSyncHarness(initialUserId: string, initialKeyId: string) {
    const tracker = new IncrementalSessionSyncTracker();
    const hSkills = tracker.hashSnapshot([]);
    let desiredKeyId = initialKeyId;
    let backendKeyId = initialKeyId;
    let revision = 0;
    const putLog: FakePutEntry[] = [];
    const dispatchedCallbacks: Array<() => void> = [];

    tracker.seedBaseline([], prefsHash(tracker, initialKeyId), hSkills, initialUserId);

    const queue = createSerializedStateSyncQueue<{
      clientRevision: number;
      preferences?: { activeKeyId: string };
      sessions?: any[];
    }>(async (payload) => {
      const key = payload.preferences?.activeKeyId ?? backendKeyId;
      const deferred = createDeferred<{ success: boolean; revision: number; appliedSessionIds: string[] }>();
      const entry: FakePutEntry = {
        activeKeyId: key,
        revision: payload.clientRevision,
        deferred,
        appliedOnBackend: false,
      };
      putLog.push(entry);
      const notify = dispatchedCallbacks.shift();
      if (notify) notify();
      return deferred.promise;
    });

    function waitForDispatchCount(count: number): Promise<void> {
      if (putLog.length >= count) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const waiter = () => {
          if (putLog.length >= count) resolve();
          else dispatchedCallbacks.push(waiter);
        };
        dispatchedCallbacks.push(waiter);
      });
    }

    async function dispatchCurrent(isReconcile = false, extraSessions: any[] = []): Promise<void> {
      const snapEpoch = tracker.getCurrentEpoch();
      const hPrefs = prefsHash(tracker, desiredKeyId);
      const diff = tracker.computeDiff(extraSessions, hPrefs, hSkills);
      if (!diff.hasChanges) return;
      if (isReconcile && !diff.prefsDirty) return;
      const batch = tracker.beginDispatch(diff, hPrefs, hSkills);
      const myRev = ++revision;
      const result = await queue.enqueue(
        {
          clientRevision: myRev,
          ...(diff.prefsDirty ? { preferences: { activeKeyId: desiredKeyId } } : {}),
          ...(diff.dirtySessions.length > 0 ? { sessions: diff.dirtySessions } : {}),
        },
        { coalesceKey: 'debounced-auto-sync' },
      );
      if (result.accepted) {
        tracker.acknowledge(batch, {
          accepted: true,
          appliedSessionIds: result.appliedSessionIds ?? [],
        });
        if (!isReconcile && snapEpoch === tracker.getCurrentEpoch()) {
          const postHash = prefsHash(tracker, desiredKeyId);
          if (tracker.needsPrefsReconcile(postHash) && !tracker.hasInFlightPrefsMatching(postHash)) {
            await dispatchCurrent(true, extraSessions);
          }
        }
      } else {
        tracker.acknowledge(batch, { accepted: false });
      }
    }

    function applyAndRelease(idx: number) {
      const entry = putLog[idx];
      assert.ok(entry, `Missing PUT entry ${idx}`);
      backendKeyId = entry.activeKeyId;
      entry.appliedOnBackend = true;
      entry.deferred.resolve({ success: true, revision: entry.revision, appliedSessionIds: [] });
    }

    function failRequest(idx: number) {
      const entry = putLog[idx];
      assert.ok(entry, `Missing PUT entry ${idx}`);
      entry.deferred.reject(new Error('HTTP 503 Service Unavailable'));
    }

    return {
      tracker,
      queue,
      putLog,
      setDesiredKey: (k: string) => {
        desiredKeyId = k;
        tracker.recordDesiredPreferences(prefsHash(tracker, k));
      },
      getDesiredKey: () => desiredKeyId,
      getBackendKey: () => backendKeyId,
      bumpRevision: () => {
        revision += 5;
      },
      waitForDispatchCount,
      dispatchCurrent,
      applyAndRelease,
      failRequest,
      hSkills,
    };
  }

  await check('RACE01', 'A -> B -> A before debounce dispatch emits zero redundant PUTs', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    h.setDesiredKey('key-a');
    await h.dispatchCurrent();
    assert.equal(h.putLog.length, 0);
    assert.equal(h.getBackendKey(), 'key-a');
    assert.equal(h.tracker.needsPrefsReconcile(prefsHash(h.tracker, 'key-a')), false);
  });

  await check('RACE02', 'A -> B (in-flight held) -> A -> release B converges backend and tracker to A', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    const pB = h.dispatchCurrent();
    await h.waitForDispatchCount(1);
    assert.equal(h.putLog[0].activeKeyId, 'key-b');

    // Switch back to A while B ACK is deliberately held
    h.setDesiredKey('key-a');
    assert.equal(h.tracker.computeDiff([], prefsHash(h.tracker, 'key-a'), h.hSkills).prefsDirty, true);

    h.applyAndRelease(0);
    await h.waitForDispatchCount(2);
    assert.equal(h.putLog[1].activeKeyId, 'key-a');
    h.applyAndRelease(1);
    await pB;

    assert.equal(h.getBackendKey(), 'key-a');
    assert.equal(h.getDesiredKey(), 'key-a');
    assert.equal(h.tracker.needsPrefsReconcile(prefsHash(h.tracker, 'key-a')), false);
  });

  await check('RACE03', 'B committed on backend while ACK delayed -> switching to A reconciles cleanly without stale B overwrite', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    const pB = h.dispatchCurrent();
    await h.waitForDispatchCount(1);

    // Backend commits B before HTTP response returns
    h.putLog[0].appliedOnBackend = true;
    h.setDesiredKey('key-a');

    // Release delayed B response
    h.applyAndRelease(0);
    await h.waitForDispatchCount(2);
    assert.equal(h.putLog[1].activeKeyId, 'key-a');
    h.applyAndRelease(1);
    await pB;

    assert.equal(h.putLog.length, 2);
    assert.equal(h.getBackendKey(), 'key-a');
  });

  await check('RACE04', 'Unrelated session revision bump before debounce does not drop pending preference B', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    // Advance revision as if unrelated session persistence fired
    h.bumpRevision();
    const pB = h.dispatchCurrent();
    await h.waitForDispatchCount(1);
    assert.equal(h.putLog[0].activeKeyId, 'key-b');
    h.applyAndRelease(0);
    await pB;
    assert.equal(h.getBackendKey(), 'key-b');
  });

  await check('RACE05', 'Rapid A -> B -> C -> A with held ACKs converges strictly to A with zero infinite loop', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    const pB = h.dispatchCurrent();
    await h.waitForDispatchCount(1);

    h.setDesiredKey('key-c');
    const pC = h.dispatchCurrent();
    h.setDesiredKey('key-a');
    const pA = h.dispatchCurrent();

    h.applyAndRelease(0); // B settles -> coalesced queue executes A directly (C was superseded!)
    await h.waitForDispatchCount(2);
    assert.equal(h.putLog[1].activeKeyId, 'key-a');
    h.applyAndRelease(1);
    await Promise.all([pB, pC, pA]);

    assert.equal(h.putLog.length, 2);
    assert.equal(h.getBackendKey(), 'key-a');
    assert.equal(h.tracker.needsPrefsReconcile(prefsHash(h.tracker, 'key-a')), false);
  });

  await check('RACE06', 'Failed intermediate preference PUT leaves preference dirty and recoverable without retry storm', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    const pFail = h.dispatchCurrent();
    await h.waitForDispatchCount(1);
    h.failRequest(0);
    await pFail;

    // Must remain dirty and emit ZERO unbounded automatic retries
    assert.equal(h.putLog.length, 1);
    assert.equal(h.tracker.needsPrefsReconcile(prefsHash(h.tracker, 'key-b')), true);
    assert.equal(h.tracker.computeDiff([], prefsHash(h.tracker, 'key-b'), h.hSkills).prefsDirty, true);

    // Explicit recovery save converges cleanly
    const pRecover = h.dispatchCurrent();
    await h.waitForDispatchCount(2);
    h.applyAndRelease(1);
    await pRecover;
    assert.equal(h.getBackendKey(), 'key-b');
    assert.equal(h.tracker.needsPrefsReconcile(prefsHash(h.tracker, 'key-b')), false);
  });

  await check('RACE07', 'Account switch while preference PUT is in-flight prevents late ACK from polluting new account', async () => {
    const h = createControlledSyncHarness('account-1', 'key-a1');
    h.setDesiredKey('key-b1');
    const pOld = h.dispatchCurrent();
    await h.waitForDispatchCount(1);

    // Switch account before old ACK resolves
    h.tracker.ensureUser('account-2');
    const hAcc2 = prefsHash(h.tracker, 'key-a2');
    h.tracker.seedBaseline([], hAcc2, h.hSkills, 'account-2');
    h.queue.resetForAccountSwitch();

    h.applyAndRelease(0);
    await pOld;

    const state = h.tracker.getPrefsSyncState(hAcc2);
    assert.equal(state.lastSyncedPrefsHash, hAcc2);
    assert.equal(state.latestDesiredPrefsHash, hAcc2);
    assert.equal(state.pendingPrefWrites, 0);
  });

  await check('RACE08', 'Fresh tracker seeded from settled backend state converges cleanly with zero redundant PUT', async () => {
    const h = createControlledSyncHarness('u1', 'key-a');
    h.setDesiredKey('key-b');
    const pB = h.dispatchCurrent();
    await h.waitForDispatchCount(1);
    h.setDesiredKey('key-a');
    h.applyAndRelease(0);
    await h.waitForDispatchCount(2);
    h.applyAndRelease(1);
    await pB;

    // Simulate reload into fresh tracker hydrated from backend
    const reloaded = new IncrementalSessionSyncTracker();
    const reloadedHash = prefsHash(reloaded, h.getBackendKey());
    const skillsHash = reloaded.hashSnapshot([]);
    reloaded.seedBaseline([], reloadedHash, skillsHash, 'u1');
    const diff = reloaded.computeDiff([], reloadedHash, skillsHash);
    assert.equal(diff.prefsDirty, false);
    assert.equal(diff.hasChanges, false);
    assert.equal(h.getBackendKey(), 'key-a');
  });

  console.log(`\nR7.5 Corrections Suite: ${passed}/${passed + failed} passed`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error in R7.5 suite:', err);
  process.exit(1);
});
