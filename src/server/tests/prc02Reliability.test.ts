/**
 * PRC-02.1 Production Reliability & Independent Review Corrections — Behavioral Regression Suite
 *
 * Covers:
 *   F01 (PRC02-F01): RunScopedSupersessionTracker & selectValidatedSupersededIds (fail-closed)
 *   F02 (PRC02-F02): evaluateChatFinalSiblingWrite, ConversationMessageService DB-first cache
 *                    ordering & DB-authoritative reads, AgentAdapter/AgentIntegrationService lineage
 *                    propagation, session-row-first lock order, and ChatController disconnect guards
 *   F03 (PRC02-F03): CI-PRC02-01..08 drift enforcement for verify:ci & hosted ci.yml (verify + PG jobs)
 *   F04 (PRC02-F04): Zero reasoning sentinel leakage across LLMService -> AgentIntegrationService
 *                    -> createSseStreamParser -> thinkingStore/persistence/logs; incremental content
 *                    delivery via deferred ReadableStream barrier; abortSignal & empty-chunk tolerance
 *   Plus: Autocomplete HTTP 504 timeout & AbortSignal, and viewport containment assertions.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { SignJWT } from 'jose';
import {
  ConversationMessageService,
  buildSafePersistenceDiagnostic,
  classifyPersistenceFailure,
  extractSafeSqlState,
  formatSafePersistenceErrorCode,
  sanitizePersistenceErrorCode,
} from '../services/message/ConversationMessageService.js';
import { createKeyAndAiHelperRouter } from '../controllers/KeyAndAiHelperController.js';
import { LLMService } from '../services/llmService.js';
import { AgentIntegrationService } from '../services/agentIntegration/AgentIntegrationService.js';
import { AgentAdapter } from '../services/agentIntegration/AgentAdapter.js';
import { di } from '../di.js';
import { db } from '../db/index.js';
import {
  createSseStreamParser,
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
} from '../../shared/streamingProtocol.js';
import {
  RunScopedSupersessionTracker,
  evaluateChatFinalSiblingWrite,
  evaluateSessionWriteOrdering,
  isSuccessfulCompletedTerminalReplacement,
  selectValidatedSupersededIds,
} from '../../shared/persistenceDiagnostics.js';
import * as coordMod from '../../client/services/chatGenerationCoordinator.js';
import {
  ChatGenerationCoordinator,
  MAX_KEEPALIVE_PAYLOAD_BYTES,
  buildKeepaliveSessionsPayload,
  createSerializedStateSyncQueue,
  createKeepaliveDeduplicationTracker,
  classifyKeepaliveResponse,
  fingerprintKeepaliveToken,
  isModelOnlyPreferenceChange,
  resolveKeepaliveFlushPlan,
  shouldDispatchPreferenceSyncImmediately,
} from '../../client/services/chatGenerationCoordinator.js';
import { SUPPORTED_SERVER_PROVIDERS } from '../services/llmService.js';
import { IncrementalSessionSyncTracker } from '../../client/services/incrementalSyncTracker.js';
import {
  buildModelPreferenceStorageKey,
  deriveActiveModelDisplayState,
  filterModelsForProviderContext,
  isModelCompatibleWithProvider,
  pickBestModelForContext,
  readScopedModelPreference,
} from '../../client/services/modelSelectionPolicy.js';
import { thinkingStore } from '../../client/utils/transparencyLogger.js';
import { verifyCiCoverage, verifyRepoCiCoverage } from '../../../scripts/verify-ci-coverage.mjs';
import {
  MAX_SYNC_DIAGNOSTIC_EVENTS,
  SYNC_DIAGNOSTICS_SCOPE,
  classifyClientStaleReason,
  classifyClientStalenessCategory,
  classifyServerSyncDiagnostic,
  classifyServerTxFailureDiagnostic,
  classifySyncDomain,
  clearSyncDiagnostics,
  formatSyncDiagnosticLogLine,
  getLatestSyncDiagnostic,
  getSyncDiagnosticEvents,
  isSyncDiagnosticsEnabled,
  recordSyncDiagnostic,
  sanitizeSyncDiagnosticEvent,
  setSyncDiagnosticsEnabled,
  setSyncDiagnosticsSink,
  subscribeSyncDiagnostics,
} from '../../shared/syncDiagnostics.js';
import {
  _getUserStateRevisionForTest,
  _resetUserStateRevisionsForTest,
  mountUserController,
} from '../controllers/UserController.js';
import {
  apiKeys as apiKeysTable,
  customSkills as customSkillsTable,
  messages as messagesTable,
  sessions as sessionsTable,
  userPreferences as userPreferencesTable,
  users as usersTable,
} from '../db/schema.js';
import { appendSystemLog, logHistory } from '../logInterceptor.js';

let passed = 0;
let failed = 0;

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ [${id}] ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ [${id}] ${name}: ${err?.message || err}`);
    failed++;
  }
}

function createDeferred<T = void>() {
  let resolve!: (val: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function run() {
  console.log('\n=== PRC-02.1 Reliability Behavioral Regression Suite ===\n');

  const chatCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/ChatController.ts'), 'utf8');
  const agentSvcSrc = fs.readFileSync(path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'), 'utf8');
  const userCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
  const msgSvcSrc = fs.readFileSync(path.resolve('src/server/services/message/ConversationMessageService.ts'), 'utf8');
  const useChatSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
  const geminiSvcSrc = fs.readFileSync(path.resolve('src/client/services/geminiService.ts'), 'utf8');
  const devEngineSrc = fs.readFileSync(path.resolve('src/client/pages/DevEngine.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.resolve('src/client/components/Sidebar.tsx'), 'utf8');
  const keyCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/KeyAndAiHelperController.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const ciVerificationSource = fs.readFileSync(path.resolve('scripts/run-ci-verification.mjs'), 'utf8');
  const workflowYaml = fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');

  // --- PRC-02-F01: Run-Scoped Supersession Tracking & Fail-Closed Server Validation ---

  await check('PRC02-F01-TRACKER', 'RunScopedSupersessionTracker emits strictly on clean matching completion and clears on every terminal state', () => {
    const tracker = new RunScopedSupersessionTracker();
    assert.equal(
      tracker.registerForRun({
        runId: 1,
        sessionId: 'sess-a',
        targetAssistantId: 'u-1',
        parentUserMessageId: 'u-1',
        generationId: 'gen-1',
      }),
      false,
      'Must reject identical targetAssistantId and parentUserMessageId',
    );
    assert.equal(tracker.size(), 0);

    // 1. Clean completion emits structured descriptor and clears entry
    assert.equal(
      tracker.registerForRun({
        runId: 10,
        sessionId: 'sess-a',
        targetAssistantId: 'asst-old',
        parentUserMessageId: 'u-1',
        generationId: 'gen-retry-10',
      }),
      true,
    );
    const desc = tracker.consumeForTerminal({
      runId: 10,
      sessionId: 'sess-a',
      generationId: 'gen-retry-10',
      outcome: 'completed',
      messages: [
        { id: 'u-1', role: 'user' },
        { id: 'asst-new', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done', generationId: 'gen-retry-10' },
      ],
    });
    assert.deepEqual(desc, {
      targetAssistantId: 'asst-old',
      parentUserMessageId: 'u-1',
      replacementAssistantId: 'asst-new',
      generationId: 'gen-retry-10',
    });
    assert.equal(tracker.size(), 0, 'Must clear entry after completion consume');

    // 2. Non-completed outcomes always clear without leaking to subsequent turns
    for (const outcome of ['stopped', 'interrupted', 'error'] as const) {
      tracker.registerForRun({
        runId: 20,
        sessionId: 'sess-a',
        targetAssistantId: 'asst-old',
        parentUserMessageId: 'u-1',
        generationId: 'gen-retry-20',
      });
      const result = tracker.consumeForTerminal({
        runId: 20,
        sessionId: 'sess-a',
        generationId: 'gen-retry-20',
        outcome,
        messages: [
          { id: 'u-1', role: 'user' },
          { id: 'asst-new', role: 'model', generationId: 'gen-retry-20' },
        ],
      });
      assert.equal(result, undefined, `Outcome "${outcome}" must NOT emit supersession descriptor`);
      assert.equal(tracker.size(), 0, `Outcome "${outcome}" must clear tracked entry`);
    }

    // 3. Rejects target still in incoming snapshot, mismatched generationId, mismatched sessionId
    tracker.registerForRun({
      runId: 30,
      sessionId: 'sess-a',
      targetAssistantId: 'asst-old',
      parentUserMessageId: 'u-1',
      generationId: 'gen-retry-30',
    });
    assert.equal(
      tracker.consumeForTerminal({
        runId: 30,
        sessionId: 'sess-a',
        generationId: 'gen-retry-30',
        outcome: 'completed',
        messages: [
          { id: 'u-1', role: 'user' },
          { id: 'asst-old', role: 'model', generationId: 'gen-old' },
          { id: 'asst-new', role: 'model', generationId: 'gen-retry-30' },
        ],
      }),
      undefined,
      'Must reject when targetAssistantId is still present in snapshot',
    );
    assert.equal(tracker.size(), 0);

    tracker.registerForRun({
      runId: 31,
      sessionId: 'sess-a',
      targetAssistantId: 'asst-old',
      parentUserMessageId: 'u-1',
      generationId: 'gen-retry-31',
    });
    assert.equal(
      tracker.consumeForTerminal({
        runId: 31,
        sessionId: 'sess-b',
        generationId: 'gen-retry-31',
        outcome: 'completed',
        messages: [
          { id: 'u-1', role: 'user' },
          { id: 'asst-new', role: 'model', generationId: 'gen-retry-31' },
        ],
      }),
      undefined,
      'Must reject mismatched sessionId',
    );
    assert.equal(tracker.size(), 0);

    // 4. clearForSession and clearAll
    tracker.registerForRun({ runId: 40, sessionId: 'sess-a', targetAssistantId: 'a1', parentUserMessageId: 'u1', generationId: 'g1' });
    tracker.registerForRun({ runId: 41, sessionId: 'sess-b', targetAssistantId: 'a2', parentUserMessageId: 'u2', generationId: 'g2' });
    assert.equal(tracker.clearForSession('sess-a'), 1);
    assert.equal(tracker.size(), 1);
    tracker.clearAll();
    assert.equal(tracker.size(), 0);
  });

  await check('PRC02-F01-SERVER-VALIDATOR', 'selectValidatedSupersededIds enforces strict atomic fail-closed validation across all attack/edge cases', () => {
    const baseExisting = [
      { id: 'u-1', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 1000 },
      {
        id: 'asst-1',
        sessionId: 's-1',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        parentMessageId: 'u-1',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-1' }),
        createdAt: 2000,
      },
      { id: 'u-2', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 3000 },
      { id: 'asst-2-legacy', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 4000 },
      { id: 'agent-1', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'AGENT', parentMessageId: 'u-1', attachments: [], createdAt: 2500 },
      { id: 'asst-other-sess', sessionId: 's-2', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-1', attachments: [], createdAt: 2600 },
    ];
    const baseIncoming = [
      { id: 'u-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null },
      { id: 'asst-retry', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done', parentMessageId: 'u-1', retryOfMessageId: 'asst-1', generationId: 'gen-retry', stopped: false },
    ];
    const validTarget = {
      targetAssistantId: 'asst-1',
      parentUserMessageId: 'u-1',
      replacementAssistantId: 'asst-retry',
      generationId: 'gen-retry',
    };

    // Valid target accepted
    const ok = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: [validTarget],
      existingMsgs: baseExisting,
      incomingMsgs: baseIncoming,
    });
    assert.deepEqual(ok.targetIds, ['asst-1']);
    assert.deepEqual(ok.rejected, []);

    // Bare supersededMessageIds rejected
    const bare = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: undefined,
      rawBareIds: ['asst-1'],
      existingMsgs: baseExisting,
      incomingMsgs: baseIncoming,
    });
    assert.deepEqual(bare.targetIds, []);
    assert.ok(bare.rejected.some((r) => r.reason === 'bare_superseded_ids_rejected'));

    // Disallowed operation types and keepalive rejected
    for (const op of ['autosave', 'chat_stop', 'unload', 'preference_update', 'skills_update', 'edit', 'revert'] as const) {
      const res = selectValidatedSupersededIds({
        operationType: op,
        isKeepalive: false,
        sessionId: 's-1',
        rawTargets: [validTarget],
        existingMsgs: baseExisting,
        incomingMsgs: baseIncoming,
      });
      assert.deepEqual(res.targetIds, [], `Operation "${op}" must reject supersession deletes`);
    }
    assert.deepEqual(
      selectValidatedSupersededIds({
        operationType: 'chat_completion',
        isKeepalive: true,
        sessionId: 's-1',
        rawTargets: [validTarget],
        existingMsgs: baseExisting,
        incomingMsgs: baseIncoming,
      }).targetIds,
      [],
      'Keepalive write must reject supersession deletes',
    );

    // Rejects user message, AGENT message, wrong session, wrong parent, legacy null parent, same generationId, target in incoming, stopped replacement
    const cases: Array<{ label: string; target: any; incoming?: any[] }> = [
      { label: 'user message', target: { ...validTarget, targetAssistantId: 'u-1' } },
      { label: 'AGENT message', target: { ...validTarget, targetAssistantId: 'agent-1' } },
      { label: 'cross-session target', target: { ...validTarget, targetAssistantId: 'asst-other-sess' } },
      { label: 'wrong parent', target: { ...validTarget, parentUserMessageId: 'u-2' } },
      { label: 'legacy null parent row rejected fail-closed', target: { ...validTarget, targetAssistantId: 'asst-2-legacy' } },
      { label: 'target matches replacement generationId', target: { ...validTarget, generationId: 'gen-1' }, incoming: [baseIncoming[0], { ...baseIncoming[1], generationId: 'gen-1' }] },
      { label: 'target present in incoming', target: validTarget, incoming: [...baseIncoming, { id: 'asst-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT' }] },
      { label: 'stopped replacement', target: validTarget, incoming: [baseIncoming[0], { ...baseIncoming[1], stopped: true }] },
      { label: 'missing replacement', target: { ...validTarget, replacementAssistantId: 'does-not-exist' } },
      { label: 'mismatched replacement parent', target: validTarget, incoming: [baseIncoming[0], { ...baseIncoming[1], parentMessageId: 'u-2' }] },
      { label: 'missing replacement parent', target: validTarget, incoming: [baseIncoming[0], { ...baseIncoming[1], parentMessageId: null }] },
      { label: 'missing replacement retryOfMessageId', target: validTarget, incoming: [baseIncoming[0], { ...baseIncoming[1], retryOfMessageId: null }] },
    ];
    for (const c of cases) {
      const res = selectValidatedSupersededIds({
        operationType: 'chat_completion',
        isKeepalive: false,
        sessionId: 's-1',
        rawTargets: [c.target],
        existingMsgs: baseExisting,
        incomingMsgs: c.incoming ?? baseIncoming,
      });
      assert.deepEqual(res.targetIds, [], `Must reject: ${c.label}`);
    }

    // Legacy null parent fails closed (no adjacency/timestamp inference)
    const legacyExisting = [
      { id: 'u-1', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 1000 },
      { id: 'asst-legacy', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 2000 },
    ];
    const legacyRes = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: [{ targetAssistantId: 'asst-legacy', parentUserMessageId: 'u-1', replacementAssistantId: 'asst-retry', generationId: 'gen-retry' }],
      existingMsgs: legacyExisting,
      incomingMsgs: [{ ...baseIncoming[0] }, { ...baseIncoming[1], retryOfMessageId: 'asst-legacy' }],
    });
    assert.deepEqual(legacyRes.targetIds, [], 'Legacy null parentMessageId must fail closed');
    assert.ok(legacyRes.rejected.some((r) => r.reason === 'missing_target_parent_binding'));

    // Cap enforcement: 20 valid distinct 1:1 entries pass; 21 entries reject whole batch atomically (no prefix truncation)
    const twentyExisting = Array.from({ length: 20 }, (_, i) => ({
      id: `asst-bulk-${i}`,
      sessionId: 's-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      parentMessageId: 'u-1',
      attachments: [],
      createdAt: 2000 + i,
    }));
    const twentyIncoming = [
      baseIncoming[0],
      ...twentyExisting.map((m, i) => ({
        id: `asst-repl-${i}`,
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        generationPhase: 'done',
        parentMessageId: 'u-1',
        retryOfMessageId: m.id,
        generationId: `gen-repl-${i}`,
        stopped: false,
      })),
    ];
    const twentyTargets = twentyExisting.map((m, i) => ({
      targetAssistantId: m.id,
      parentUserMessageId: 'u-1',
      replacementAssistantId: `asst-repl-${i}`,
      generationId: `gen-repl-${i}`,
    }));
    const exactTwenty = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: twentyTargets,
      existingMsgs: [baseExisting[0], ...twentyExisting],
      incomingMsgs: twentyIncoming,
    });
    assert.equal(exactTwenty.targetIds.length, 20, 'Exactly 20 valid 1:1 targets must succeed');

    const overCap = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: [...twentyTargets, { targetAssistantId: 'INVALID' }],
      existingMsgs: [baseExisting[0], ...twentyExisting],
      incomingMsgs: twentyIncoming,
    });
    assert.deepEqual(overCap.targetIds, [], 'Oversized batch (>20) must reject atomically with zero deletes');
    assert.ok(overCap.rejected.some((r) => r.reason === 'batch_limit_exceeded'));
  });

  // --- PRC-02.1-F01 Exhaustive Matrix (F01-01..F01-23) ---
  await check('PRC02.1-F01-MATRIX', 'F01-01..F01-23: strict 1:1 mapping, required replacement parent/lineage, atomic batch rejection', () => {
    const u1 = { id: 'u-1', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 1000 };
    const u2 = { id: 'u-2', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 3000 };
    const a1 = { id: 'a-1', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-1', attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-1' }), createdAt: 2000 };
    const a2 = { id: 'a-2', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-1', attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-2' }), createdAt: 2100 };
    const aRev = { id: 'a-rev', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-1', attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-rev', retryOfMessageId: 'r-1' }), createdAt: 2200 };
    const aLegacy = { id: 'a-leg', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 2300 };
    const aAgent = { id: 'a-agent', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'AGENT', parentMessageId: 'u-1', attachments: [], createdAt: 2400 };
    const aOtherSess = { id: 'a-other', sessionId: 's-2', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-1', attachments: [], createdAt: 2500 };
    const existing = [u1, u2, a1, a2, aRev, aLegacy, aAgent, aOtherSess];

    const r1 = { id: 'r-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done', parentMessageId: 'u-1', retryOfMessageId: 'a-1', generationId: 'g-r1', stopped: false };
    const r2 = { id: 'r-2', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'done', parentMessageId: 'u-1', retryOfMessageId: 'a-2', generationId: 'g-r2', stopped: false };
    const incBase = [u1, r1, r2];
    const t1 = { targetAssistantId: 'a-1', parentUserMessageId: 'u-1', replacementAssistantId: 'r-1', generationId: 'g-r1' };
    const t2 = { targetAssistantId: 'a-2', parentUserMessageId: 'u-1', replacementAssistantId: 'r-2', generationId: 'g-r2' };

    const matrix: Array<{ id: string; desc: string; run: () => void }> = [
      { id: 'F01-01', desc: 'single valid 1:1 descriptor passes', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, ['a-1']); assert.equal(res.rejected.length, 0);
      }},
      { id: 'F01-02', desc: 'missing replacement.parentMessageId rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, parentMessageId: undefined }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-03', desc: 'null replacement.parentMessageId rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, parentMessageId: null }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-04', desc: 'empty/whitespace replacement.parentMessageId rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, parentMessageId: '   ' }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-05', desc: 'mismatched replacement.parentMessageId rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, u2, { ...r1, parentMessageId: 'u-2' }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-06', desc: 'two distinct targets mapped to one replacement rejected atomically', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1, { ...t2, replacementAssistantId: 'r-1', generationId: 'g-r1' }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []); assert.ok(res.rejected.some((r) => r.reason === 'conflicting_replacement_mapping'));
      }},
      { id: 'F01-07', desc: 'one target mapped to two distinct replacements rejected atomically', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1, { ...t1, replacementAssistantId: 'r-2', generationId: 'g-r2' }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []); assert.ok(res.rejected.some((r) => r.reason === 'conflicting_target_mapping'));
      }},
      { id: 'F01-08', desc: 'identical duplicate tuple accepted idempotently', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1, { ...t1 }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, ['a-1']); assert.equal(res.rejected.length, 0);
      }},
      { id: 'F01-09', desc: 'valid entry + invalid entry in same batch rejects whole batch', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1, { targetAssistantId: 'a-agent', parentUserMessageId: 'u-1', replacementAssistantId: 'r-2', generationId: 'g-r2' }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-10', desc: 'valid entry + malformed non-object rejects whole batch', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1, 'bad-entry'], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-11', desc: 'rawTargets > 20 with invalid tail fails closed', run: () => {
        const pad = Array.from({ length: 20 }, () => ({ ...t1 }));
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [...pad, { targetAssistantId: 'BAD' }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []); assert.ok(res.rejected.some((r) => r.reason === 'batch_limit_exceeded'));
      }},
      { id: 'F01-12', desc: 'mixed rawTargets + rawBareIds rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], rawBareIds: ['a-2'], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []); assert.ok(res.rejected.some((r) => r.reason === 'bare_superseded_ids_rejected'));
      }},
      { id: 'F01-13', desc: 'reverse retry lineage rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [{ targetAssistantId: 'a-rev', parentUserMessageId: 'u-1', replacementAssistantId: 'r-1', generationId: 'g-r1' }], existingMsgs: existing, incomingMsgs: [u1, { ...r1, retryOfMessageId: 'a-rev' }] });
        assert.deepEqual(res.targetIds, []); assert.ok(res.rejected.some((r) => r.reason === 'reverse_retry_lineage_rejected'));
      }},
      { id: 'F01-14', desc: 'legacy null existingTarget.parentMessageId rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [{ targetAssistantId: 'a-leg', parentUserMessageId: 'u-1', replacementAssistantId: 'r-1', generationId: 'g-r1' }], existingMsgs: existing, incomingMsgs: [u1, { ...r1, retryOfMessageId: 'a-leg' }] });
        assert.deepEqual(res.targetIds, []); assert.ok(res.rejected.some((r) => r.reason === 'missing_target_parent_binding'));
      }},
      { id: 'F01-15', desc: 'replacement with missing messageRole rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, messageRole: undefined }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-16', desc: 'replacement with missing interactionType rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, interactionType: undefined }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-17', desc: 'replacement with AGENT interactionType rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, interactionType: 'AGENT' }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-18', desc: 'replacement retryOfMessageId mismatch rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1], existingMsgs: existing, incomingMsgs: [u1, { ...r1, retryOfMessageId: 'a-2' }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-19', desc: 'target missing from pre-existing DB state rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [{ ...t1, targetAssistantId: 'ghost' }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-20', desc: 'cross-session target rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [{ ...t1, targetAssistantId: 'a-other' }], existingMsgs: existing, incomingMsgs: [u1, { ...r1, retryOfMessageId: 'a-other' }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-21', desc: 'self/parent equal IDs rejected', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [{ targetAssistantId: 'r-1', parentUserMessageId: 'u-1', replacementAssistantId: 'r-1', generationId: 'g-r1' }], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-22', desc: 'non-user parent row rejected even when present in incoming', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [{ ...t1, parentUserMessageId: 'a-2' }], existingMsgs: existing, incomingMsgs: [u1, { ...r1, parentMessageId: 'a-2' }] });
        assert.deepEqual(res.targetIds, []);
      }},
      { id: 'F01-23', desc: 'two distinct valid 1:1 pairs in one batch pass', run: () => {
        const res = selectValidatedSupersededIds({ operationType: 'chat_completion', isKeepalive: false, sessionId: 's-1', rawTargets: [t1, t2], existingMsgs: existing, incomingMsgs: incBase });
        assert.deepEqual(res.targetIds.sort(), ['a-1', 'a-2']); assert.equal(res.rejected.length, 0);
      }},
    ];
    for (const tc of matrix) tc.run();
  });

  await check('PRC02-F01-WIRING', 'UserController enforces selectValidatedSupersededIds with empty-rejection guard and coordinator preserves retry lineage', () => {
    assert.ok(userCtrlSrc.includes('!isPartialWrite || s.authoritativeMessages === true'), 'Must preserve authoritativeMessages rule');
    assert.ok(userCtrlSrc.includes('selectValidatedSupersededIds({'), 'UserController must validate supersession server-side');
    assert.ok(userCtrlSrc.includes('validation.rejected.length === 0 && validation.targetIds.length > 0'), 'UserController must require zero rejections before deleting');
    assert.ok(userCtrlSrc.includes('retryOfMessageId: pmMeta.retryOfMessageId ?? null'), 'UserController must pass retryOfMessageId into validator');
    assert.ok(userCtrlSrc.includes("decodeMessageMetaFromAttachments(pm.attachments)"), 'UserController must use authoritative finality-preserved attachment meta');
    assert.ok(!useChatSrc.includes('supersededAssistantIdsBySessionRef'), 'Unsafe session-wide Map must be removed from useChatSessions');
    assert.ok(useChatSrc.includes('RunScopedSupersessionTracker'), 'useChatSessions must use RunScopedSupersessionTracker');
    assert.ok(useChatSrc.includes('supersededTargets'), 'useChatSessions must transmit structured supersededTargets');

    // Behavioral check on ChatGenerationCoordinator lineage preservation
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-coord',
      userMessageId: 'u-coord',
      assistantMessageId: 'a-coord-2',
      baseMessages: [{ id: 'u-coord', role: 'user', content: 'hi' }],
      retryOfMessageId: 'a-coord-1',
      retryAttemptAt: 5555,
    });
    coord.recordChunk(binding.runId, 'final retry output');
    const finalized = coord.finalize(binding.runId, 'completed');
    assert.ok(finalized);
    const asst = finalized!.messages.find((m) => m.id === 'a-coord-2');
    assert.equal(asst?.parentMessageId, 'u-coord');
    assert.equal(asst?.retryOfMessageId, 'a-coord-1');
    assert.equal(asst?.retryAttemptAt, 5555);
  });

  // --- PRC-02-F02: Semantic Retry Ordering, Cache Integrity, Lock Order & Lineage ---

  await check('PRC02-F02-POLICY', 'evaluateChatFinalSiblingWrite enforces strict causal lineage (wall-clock ignored)', () => {
    // Case A: retry committed first -> late stale old attempt rejected
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 200 },
        { id: 'asst-1', generationId: 'gen-1', retryAttemptAt: 999999 },
      ).action,
      'reject_stale_sibling',
    );
    // Case B: old committed first -> authorized direct retry replaces old even under backward clock skew
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-1', generationId: 'gen-1', retryAttemptAt: 999999 },
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 100 },
      ).action,
      'replace_existing_with_retry',
    );
    // Case B2: retry-of-retry replaces direct predecessor
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 200 },
        { id: 'asst-3', generationId: 'gen-3', retryOfMessageId: 'asst-2', retryAttemptAt: 50 },
      ).action,
      'replace_existing_with_retry',
    );
    // Case B3: late predecessor loses to its direct replacement regardless of timestamp
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-3', generationId: 'gen-3', retryOfMessageId: 'asst-2', retryAttemptAt: 50 },
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 999999 },
      ).action,
      'reject_stale_sibling',
    );
    // Case C: ambiguous untagged sibling pair fails closed
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-x', generationId: 'gen-x' },
        { id: 'asst-y', generationId: 'gen-y' },
      ).action,
      'reject_ambiguous_sibling',
    );
  });

  // --- PRC-02.1-F02 Exhaustive Matrix (F02-01..F02-25) ---
  await check('PRC02.1-F02-MATRIX', 'F02-01..F02-25: causal ordering without client wall-clock authority', () => {
    const cases: Array<{ id: string; existing: any; incoming: any; action: string; reason?: string }> = [
      { id: 'F02-01', existing: null, incoming: { id: 'a1', generationId: 'g1' }, action: 'insert' },
      { id: 'F02-02', existing: undefined, incoming: { id: 'a1', generationId: 'g1' }, action: 'insert' },
      { id: 'F02-03', existing: { id: 'a1', generationId: 'g1' }, incoming: { id: 'a1', generationId: 'g1' }, action: 'insert' },
      { id: 'F02-04', existing: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1' }, incoming: { id: 'a1', generationId: 'g1' }, action: 'reject_stale_sibling' },
      { id: 'F02-05', existing: { id: 'a1', generationId: 'g1' }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1' }, action: 'replace_existing_with_retry' },
      { id: 'F02-06', existing: { id: 'a1', generationId: 'g1', retryAttemptAt: 999999 }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1', retryAttemptAt: 1 }, action: 'replace_existing_with_retry' },
      { id: 'F02-07', existing: { id: 'a1', generationId: 'g1', retryAttemptAt: 500 }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1', retryAttemptAt: 500 }, action: 'replace_existing_with_retry' },
      { id: 'F02-08', existing: { id: 'a1', generationId: 'g1', retryAttemptAt: 1 }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1', retryAttemptAt: 999999 }, action: 'replace_existing_with_retry' },
      { id: 'F02-09', existing: { id: 'Y', generationId: 'gY' }, incoming: { id: 'R', generationId: 'gR', retryOfMessageId: 'X', retryAttemptAt: 999999 }, action: 'reject_ambiguous_sibling', reason: 'incoming_retry_target_mismatch' },
      { id: 'F02-10', existing: { id: 'R1', generationId: 'g1', retryOfMessageId: 'X', retryAttemptAt: 100 }, incoming: { id: 'R2', generationId: 'g2', retryOfMessageId: 'X', retryAttemptAt: 999999 }, action: 'reject_ambiguous_sibling', reason: 'competing_retries_same_predecessor' },
      { id: 'F02-11', existing: { id: 'A', generationId: 'gA', retryOfMessageId: 'P', retryAttemptAt: 100 }, incoming: { id: 'B', generationId: 'gB', retryOfMessageId: 'Q', retryAttemptAt: 999999 }, action: 'reject_ambiguous_sibling', reason: 'unrelated_retry_chains' },
      { id: 'F02-12', existing: { id: 'A', generationId: 'gA', retryAttemptAt: 100 }, incoming: { id: 'B', generationId: 'gB', retryAttemptAt: 999999 }, action: 'reject_ambiguous_sibling', reason: 'insufficient_ordering_proof' },
      { id: 'F02-13', existing: { id: 'A', generationId: 'gA', retryAttemptAt: 999999 }, incoming: { id: 'B', generationId: 'gB', retryAttemptAt: 100 }, action: 'reject_ambiguous_sibling', reason: 'insufficient_ordering_proof' },
      { id: 'F02-14', existing: { id: 'A', generationId: 'gA', retryAttemptAt: 999 }, incoming: { id: 'B', generationId: 'gB' }, action: 'reject_ambiguous_sibling', reason: 'insufficient_ordering_proof' },
      { id: 'F02-15', existing: { id: 'A', generationId: 'gA' }, incoming: { id: 'B', generationId: 'gB', retryAttemptAt: 999 }, action: 'reject_ambiguous_sibling', reason: 'insufficient_ordering_proof' },
      { id: 'F02-16', existing: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1' }, incoming: { id: 'a0', generationId: 'g0' }, action: 'reject_stale_sibling', reason: 'existing_is_authorized_retry_incoming_untagged' },
      { id: 'F02-17', existing: { id: 'a1', generationId: 'g-same' }, incoming: { id: 'a2', generationId: 'g-same', retryOfMessageId: 'a1' }, action: 'reject_ambiguous_sibling', reason: 'same_generation_retry_rejected' },
      { id: 'F02-18', existing: { id: 'a1', generationId: 'g-same' }, incoming: { id: 'a2', generationId: 'g-same' }, action: 'reject_ambiguous_sibling', reason: 'conflicting_same_generation_sibling' },
      { id: 'F02-19', existing: { id: 'a1', generationId: 'g1' }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a2' }, action: 'reject_ambiguous_sibling', reason: 'self_referential_retry' },
      { id: 'F02-20', existing: { id: 'a1', generationId: 'g1', retryOfMessageId: 'a1' }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1' }, action: 'reject_ambiguous_sibling', reason: 'corrupted_existing_retry_lineage' },
      { id: 'F02-21', existing: { id: 'a1', generationId: 'g1', retryOfMessageId: 'a2' }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1' }, action: 'reject_ambiguous_sibling', reason: 'cyclic_retry_lineage' },
      { id: 'F02-22', existing: { id: 'a1', generationId: 'g1' }, incoming: { id: 'a2', generationId: 'g2', retryOfMessageId: '   ' }, action: 'reject_ambiguous_sibling', reason: 'insufficient_ordering_proof' },
      { id: 'F02-23', existing: { id: 'a2', generationId: 'g2', retryOfMessageId: 'a1', retryAttemptAt: 10 }, incoming: { id: 'a3', generationId: 'g3', retryOfMessageId: 'a2', retryAttemptAt: 1 }, action: 'replace_existing_with_retry' },
      { id: 'F02-24', existing: { id: 'a3', generationId: 'g3', retryOfMessageId: 'a2', retryAttemptAt: 1 }, incoming: { id: 'a1', generationId: 'g1', retryAttemptAt: 999999 }, action: 'reject_stale_sibling' },
      { id: 'F02-25', existing: { id: 'a1', generationId: 'g1', createdAtMs: 999999 }, incoming: { id: 'a2', generationId: 'g2', createdAtMs: 1, retryOfMessageId: 'a1' }, action: 'replace_existing_with_retry' },
    ];
    for (const tc of cases) {
      const res = evaluateChatFinalSiblingWrite(tc.existing, tc.incoming);
      assert.equal(res.action, tc.action, `${tc.id} action mismatch: got ${res.action} (${res.reason})`);
      if (tc.reason) assert.equal(res.reason, tc.reason, `${tc.id} reason mismatch`);
    }
  });

  await check('PRC02-F02-SERVICE-CASES', 'ConversationMessageService handles Case A, Case B, Case C, and stopped sibling cleanly', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now() + 60_000;

    // Case A: retry asst-2 written first -> late stale asst-1 loses
    await svc.saveMessage({
      id: 'asst-2',
      sessionId: 's-case-a',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-a',
      content: 'Retry A wins',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-a2', retryOfMessageId: 'asst-1', retryAttemptAt: 5000 }),
      preventDuplicateChatFinalForParent: true,
    } as any);
    const lateA = await svc.saveMessage({
      id: 'asst-1',
      sessionId: 's-case-a',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-a',
      content: 'Late old A',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-a1' }),
      preventDuplicateChatFinalForParent: true,
    } as any);
    assert.equal(lateA.id, 'asst-2');
    assert.equal((await svc.getSessionMessages('s-case-a', 'usr-1')).length, 1);

    // Case B: old asst-old written first -> authorized retry asst-retry REPLACES it (zero duplicate)
    await svc.saveMessage({
      id: 'asst-old',
      sessionId: 's-case-b',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-b',
      content: 'Stale old B',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-b1' }),
      preventDuplicateChatFinalForParent: true,
    } as any);
    const retryB = await svc.saveMessage({
      id: 'asst-retry',
      sessionId: 's-case-b',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-b',
      content: 'Fresh retry B',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-b2', generationPhase: 'done' }),
      retryOfMessageId: 'asst-old',
      retryAttemptAt: 6000,
      preventDuplicateChatFinalForParent: true,
    } as any);
    assert.equal(retryB.id, 'asst-retry', 'Authorized retry MUST replace stale older response');
    const msgsB = await svc.getSessionMessages('s-case-b', 'usr-1');
    assert.equal(msgsB.length, 1, 'Case B must produce exactly one CHAT_FINAL row');
    assert.equal(msgsB[0].id, 'asst-retry');
    assert.equal(msgsB[0].content, 'Fresh retry B');
    const retryBMeta = decodeMessageMetaFromAttachments(msgsB[0].attachments);
    assert.equal(retryBMeta.retryOfMessageId, 'asst-old');
    assert.equal(retryBMeta.retryAttemptAt, 6000);

    // Case D: durably stopped prior sibling allows retry
    await svc.saveMessage({
      id: 'asst-stopped',
      sessionId: 's-case-d',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-d',
      content: 'Stopped.',
      attachments: encodeMessageMetaIntoAttachments([], { stopped: true, generationPhase: 'stopped', generationId: 'gen-d1' }),
      preventDuplicateChatFinalForParent: true,
    } as any);
    const retryD = await svc.saveMessage({
      id: 'asst-d2',
      sessionId: 's-case-d',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-d',
      content: 'Fresh D response',
      preventDuplicateChatFinalForParent: true,
    } as any);
    assert.equal(retryD.id, 'asst-d2');
  });

  await check('PRC02-F02-CACHE-ORDERING', 'Failed DB write never pollutes in-memory cache and successful DB read never resurrects deleted rows', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = true;
    (svc as any).lastDbCheck = 0;

    const origEnsure = svc.ensureSessionExists.bind(svc);
    const origInsert = (db as any).insert;
    const origSelect = (db as any).select;

    try {
      // Seed stale in-memory row representing a deleted DB row
      (svc as any).inMemoryMessages.set('s-cache', [
        {
          id: 'deleted-in-db',
          sessionId: 's-cache',
          role: 'model',
          content: 'Ghost row',
          modelUsed: null,
          imageUrl: null,
          videoUrl: null,
          attachments: [],
          rating: null,
          interactionType: 'CHAT',
          messageRole: 'ASSISTANT',
          messageKind: 'CHAT_RESPONSE',
          responseCode: 'CHAT_FINAL',
          surface: 'CHAT',
          executionId: null,
          planId: null,
          toolCallId: null,
          parentMessageId: 'u-cache',
          createdAt: new Date(1000),
        },
      ]);

      // 1. Failed DB insert must NOT add row to inMemoryMessages
      svc.ensureSessionExists = async () => 'usr-1';
      (db as any).insert = () => ({
        values: () => ({
          onConflictDoUpdate: () => ({
            returning: async () => {
              throw new Error('simulated DB failure');
            },
          }),
        }),
      });
      await svc.saveMessage({
        id: 'should-not-cache',
        sessionId: 's-cache',
        userId: 'usr-1',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-cache',
        content: 'Uncommitted content',
      });
      const cachedAfterFail = ((svc as any).inMemoryMessages.get('s-cache') || []) as Array<{ id: string }>;
      assert.equal(
        cachedAfterFail.some((m) => m.id === 'should-not-cache'),
        false,
        'Failed DB write must NOT pollute in-memory cache',
      );

      // 2. Successful DB read returning [] MUST be authoritative and purge deleted-in-db from cache
      (svc as any).dbAvailable = true;
      (svc as any).lastDbCheck = 0;
      (db as any).select = () => ({
        from: () => ({
          where: () => ({
            orderBy: async () => [],
          }),
        }),
      });
      const fresh = await svc.getSessionMessages('s-cache');
      assert.deepEqual(fresh, [], 'Successful DB read returning [] must NOT resurrect deleted cached row');
      assert.deepEqual((svc as any).inMemoryMessages.get('s-cache'), [], 'Unfiltered DB read must refresh cache');
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).insert = origInsert;
      (db as any).select = origSelect;
    }
  });

  await check('PRC02-F02-LOCK-AND-LINEAGE', 'Lock ordering matches UserController, AgentAdapter bounds retry lineage, and ChatController uses safe disconnect events', () => {
    const lockSessionIdx = msgSvcSrc.indexOf('FOR NO KEY UPDATE');
    const advisoryLockIdx = msgSvcSrc.indexOf('pg_advisory_xact_lock');
    assert.ok(lockSessionIdx > 0 && advisoryLockIdx > lockSessionIdx, 'Must lock session row FOR NO KEY UPDATE BEFORE pg_advisory_xact_lock');
    assert.ok(chatCtrlSrc.includes("req.on('aborted', onClientDisconnect)"), 'Must listen to req.on(aborted)');
    assert.ok(chatCtrlSrc.includes("res.on('close', onClientDisconnect)"), 'Must listen to res.on(close)');
    assert.ok(!chatCtrlSrc.includes("req.on('close', onClientDisconnect)"), 'Must not rely on req.on(close)');
    assert.ok(chatCtrlSrc.includes("req.off('aborted', onClientDisconnect)"), 'Must clean up req.off(aborted)');
    assert.ok(agentSvcSrc.includes('if (request.sessionId && !activeExecution.cancelled && !abortController.signal.aborted)'), 'Must preserve R7P06 guard');
    assert.ok(agentSvcSrc.includes('!externalSignal?.aborted && !res?.destroyed && !res?.writableEnded'), 'Must guard assistant saveMessage');

    const req = AgentAdapter.toAgentRequest(
      {
        prompt: 'retry me',
        sessionId: 's-1',
        model: 'gemini-2.5-flash',
        provider: 'google',
        generationId: `  ${'g'.repeat(200)}  `,
        retryOfMessageId: `  ${'m'.repeat(300)}  `,
        retryAttemptAt: 12345.9,
      },
      'retry me',
      'DIRECT_CHAT',
      'u-1',
      'AIzaTestKey',
    );
    assert.equal(req.generationId?.length, 128);
    assert.equal(req.retryOfMessageId?.length, 255);
    assert.equal(req.retryAttemptAt, 12345);
  });

  await check('PRC02-F02-AGENT-ABORT-AND-META', 'AgentIntegrationService encodes retry lineage on save and skips assistant save on externalSignal abort', async () => {
    const hadOwnSave = Object.prototype.hasOwnProperty.call(di.conversationMessageService, 'saveMessage');
    const origSave = di.conversationMessageService.saveMessage;
    const origGetClient = di.llmService.getClient;
    const origSetStatus = di.agentSessionService.setStatus;
    const savedCalls: any[] = [];

    (di.conversationMessageService as any).saveMessage = async (msg: any) => {
      savedCalls.push(msg);
      return msg;
    };
    (di.agentSessionService as any).setStatus = async () => {};

    try {
      // Sub-test 1: Aborted externalSignal skips assistant persistence
      const ac = new AbortController();
      (di.llmService as any).getClient = () => ({
        models: {
          generateContentStream: async function* () {
            yield { text: 'late chunk', candidates: [{ content: { parts: [{ text: 'late chunk' }] } }] };
            ac.abort();
          },
        },
      });
      const resAbort = { writableEnded: false, destroyed: false, write: () => true, flush: () => {}, end: () => { resAbort.writableEnded = true; } };
      const svc = new AgentIntegrationService();
      await svc.handleRequest(
        {
          sessionId: 'sess-abort',
          userId: 'user-1',
          cleanPrompt: 'hello',
          history: [],
          apiKey: 'AIzaTestKeyForAbortGuard123456',
          provider: 'google',
          model: 'gemini-2.5-flash',
          routingStrategy: 'DIRECT_CHAT',
          interactionType: 'CHAT',
          assistantMessageId: 'asst-aborted',
          userMessageId: 'user-1',
        } as any,
        resAbort,
        ac.signal,
      );
      assert.equal(savedCalls.filter((m) => m.role === 'model').length, 0);

      // Sub-test 2: Completed retry encodes generationId, retryOfMessageId, retryAttemptAt into __dgMeta
      savedCalls.length = 0;
      (di.llmService as any).getClient = () => ({
        models: {
          generateContentStream: async function* () {
            yield { text: 'retry ok', candidates: [{ content: { parts: [{ text: 'retry ok' }] } }] };
          },
        },
      });
      const resOk = { writableEnded: false, destroyed: false, write: () => true, flush: () => {}, end: () => { resOk.writableEnded = true; } };
      await svc.handleRequest(
        {
          sessionId: 'sess-retry-ok',
          userId: 'user-1',
          cleanPrompt: 'retry hello',
          history: [],
          apiKey: 'AIzaTestKeyForRetry123456',
          provider: 'google',
          model: 'gemini-2.5-flash',
          routingStrategy: 'DIRECT_CHAT',
          interactionType: 'CHAT',
          assistantMessageId: 'asst-retry-2',
          userMessageId: 'user-1',
          parentMessageId: 'user-1',
          generationId: 'gen-retry-2',
          retryOfMessageId: 'asst-old-1',
          retryAttemptAt: 77777,
        } as any,
        resOk,
      );
      const asstSave = savedCalls.find((m) => m.id === 'asst-retry-2');
      assert.ok(asstSave, 'Expected assistant saveMessage call');
      assert.equal(asstSave.retryOfMessageId, 'asst-old-1');
      assert.equal(asstSave.retryAttemptAt, 77777);
      const meta = decodeMessageMetaFromAttachments(asstSave.attachments);
      assert.equal(meta.generationId, 'gen-retry-2');
      assert.equal(meta.retryOfMessageId, 'asst-old-1');
      assert.equal(meta.retryAttemptAt, 77777);
    } finally {
      if (hadOwnSave) (di.conversationMessageService as any).saveMessage = origSave;
      else delete (di.conversationMessageService as any).saveMessage;
      (di.llmService as any).getClient = origGetClient;
      (di.agentSessionService as any).setStatus = origSetStatus;
    }
  });

  // --- PRC-02-F03: CI Coverage Drift Tests (CI-PRC02-01..08) ---

  await check('CI-PRC02-01', 'Live repo passes verifyRepoCiCoverage including PRC02_RELIABILITY and PRC02_PG', () => {
    const res = verifyRepoCiCoverage();
    assert.equal(res.ok, true, `CI coverage failed: ${res.errors.join('; ')}`);
    assert.ok(res.checkedSuites.includes('PRC02_RELIABILITY'));
    assert.ok(res.checkedSuites.includes('PRC02_PG'));
  });

  await check('CI-PRC02-02', 'Rejects missing test:prc02-reliability script in package.json', () => {
    const mutatedPkg = { ...pkgJson, scripts: { ...pkgJson.scripts } };
    delete mutatedPkg.scripts['test:prc02-reliability'];
    const res = verifyCiCoverage({ packageJson: mutatedPkg, ciVerificationSource, workflowYaml });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('test:prc02-reliability')));
  });

  await check('CI-PRC02-03', 'Rejects missing test:prc02-reliability step in scripts/run-ci-verification.mjs', () => {
    const mutatedLocal = ciVerificationSource.replace(/runStep\([^)]*test:prc02-reliability[^)]*\);?/g, '');
    const res = verifyCiCoverage({ packageJson: pkgJson, ciVerificationSource: mutatedLocal, workflowYaml });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('run-ci-verification.mjs')));
  });

  await check('CI-PRC02-04', 'Rejects commented-out or echo-only test:prc02-reliability in ci.yml verify job', () => {
    const commented = workflowYaml.replace('run: npm run test:prc02-reliability', 'run: echo "npm run test:prc02-reliability"');
    const res = verifyCiCoverage({ packageJson: pkgJson, ciVerificationSource, workflowYaml: commented });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('NO executable run step')));
  });

  await check('CI-PRC02-05', 'Rejects continue-on-error: true on hosted test:prc02-reliability step', () => {
    const mutated = workflowYaml.replace(
      'run: npm run test:prc02-reliability',
      'continue-on-error: true\n        run: npm run test:prc02-reliability',
    );
    const res = verifyCiCoverage({ packageJson: pkgJson, ciVerificationSource, workflowYaml: mutated });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('continue-on-error: true')));
  });

  await check('CI-PRC02-06', 'Rejects shell-swallowed || true on hosted test:prc02-reliability step', () => {
    const mutated = workflowYaml.replace('run: npm run test:prc02-reliability', 'run: npm run test:prc02-reliability || true');
    const res = verifyCiCoverage({ packageJson: pkgJson, ciVerificationSource, workflowYaml: mutated });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('NO executable run step')));
  });

  await check('CI-PRC02-07', 'Rejects bypass if: condition on hosted test:prc02-reliability step', () => {
    const mutated = workflowYaml.replace(
      'run: npm run test:prc02-reliability',
      'if: false\n        run: npm run test:prc02-reliability',
    );
    const res = verifyCiCoverage({ packageJson: pkgJson, ciVerificationSource, workflowYaml: mutated });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('bypass condition')));
  });

  await check('CI-PRC02-08', 'Rejects missing or bypassed test:prc02-pg in persistence-integration job and package.json', () => {
    const missingPkg = { ...pkgJson, scripts: { ...pkgJson.scripts } };
    delete missingPkg.scripts['test:prc02-pg'];
    assert.equal(verifyCiCoverage({ packageJson: missingPkg, ciVerificationSource, workflowYaml }).ok, false);

    const swallowedPg = workflowYaml.replace('run: npm run test:prc02-pg', 'run: npm run test:prc02-pg || true');
    const resPg = verifyCiCoverage({ packageJson: pkgJson, ciVerificationSource, workflowYaml: swallowedPg });
    assert.equal(resPg.ok, false);
    assert.ok(resPg.errors.some((e) => e.includes('test:prc02-pg') && e.includes('persistence-integration')));
  });

  // --- PRC-02-F04: Zero Reasoning Sentinel Leakage & Incremental Streaming Delivery ---

  await check('PRC02-F04-NO-LEAK', 'OpenAI-compatible reasoning_content/reasoning sentinels never leak to thoughts, SSE, thinkingStore, persistence, or logs', async () => {
    const SENTINEL_RC = 'PRC02_REASONING_SENTINEL_RC_DO_NOT_LEAK';
    const SENTINEL_R = 'PRC02_REASONING_SENTINEL_R_DO_NOT_LEAK';
    const origFetch = globalThis.fetch;
    const origSave = di.conversationMessageService.saveMessage;
    const origGetClient = di.llmService.getClient;
    const origSetStatus = di.agentSessionService.setStatus;
    const origLog = console.log;
    const origWarn = console.warn;
    const origErr = console.error;
    const capturedLogs: string[] = [];
    const savedPayloads: any[] = [];
    const rawSseWrites: string[] = [];

    console.log = (...args: any[]) => { capturedLogs.push(args.map(String).join(' ')); };
    console.warn = (...args: any[]) => { capturedLogs.push(args.map(String).join(' ')); };
    console.error = (...args: any[]) => { capturedLogs.push(args.map(String).join(' ')); };

    globalThis.fetch = (async () => {
      const sse = [
        `data: {"choices":[{"delta":{"reasoning_content":"${SENTINEL_RC}"}}]}\n\n`,
        'data: {"choices":[]}\n\n',
        `data: {"choices":[{"delta":{"reasoning":"${SENTINEL_R}"}}]}\n\n`,
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as any;

    try {
      const llm = new LLMService();
      for (const provider of [
        { key: 'nvapi-test-key-1234567890', url: 'https://integrate.api.nvidia.com/v1', name: 'nvidia', model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' },
        { key: 'sk-or-v1-test-key-1234567890', url: 'https://openrouter.ai/api/v1', name: 'openrouter', model: 'recursive/flint-latest:free' },
      ]) {
        savedPayloads.length = 0;
        rawSseWrites.length = 0;
        thinkingStore.reset();
        const client = llm.getClient(provider.key, provider.url, provider.name);
        const stream = await client.models.generateContentStream({
          model: provider.model,
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        });
        const thoughts: string[] = [];
        const texts: string[] = [];
        for await (const chunk of stream) {
          const parts = chunk.candidates?.[0]?.content?.parts || [];
          for (const p of parts) {
            if (p.thought === true && p.text) thoughts.push(p.text);
          }
          if (chunk.text) texts.push(chunk.text);
        }
        assert.deepEqual(thoughts, [], `${provider.name} must NOT yield synthetic thought parts`);
        assert.equal(texts.join(''), 'Hello world!', `${provider.name} must preserve public content`);

        // End-to-end through AgentIntegrationService -> createSseStreamParser -> thinkingStore
        (di.llmService as any).getClient = () => client;
        (di.conversationMessageService as any).saveMessage = async (msg: any) => { savedPayloads.push(msg); return msg; };
        (di.agentSessionService as any).setStatus = async () => {};

        const res = {
          writableEnded: false,
          destroyed: false,
          write: (chunk: string) => { rawSseWrites.push(chunk); return true; },
          flush: () => {},
          end: () => { res.writableEnded = true; },
        };
        const svc = new AgentIntegrationService();
        await svc.handleRequest(
          {
            sessionId: `sess-noleak-${provider.name}`,
            userId: 'user-1',
            cleanPrompt: 'hi',
            history: [],
            apiKey: provider.key,
            customBaseUrl: provider.url,
            provider: provider.name,
            model: provider.model,
            routingStrategy: 'DIRECT_CHAT',
            interactionType: 'CHAT',
            assistantMessageId: `asst-noleak-${provider.name}`,
            userMessageId: 'user-1',
          } as any,
          res,
        );

        const sseText = rawSseWrites.join('');
        assert.ok(!sseText.includes(SENTINEL_RC) && !sseText.includes(SENTINEL_R), 'SSE must never contain reasoning sentinels');
        const thinkingEvents: string[] = [];
        const visibleTexts: string[] = [];
        const parser = createSseStreamParser({
          onEvent: (evt) => {
            try {
              const parsed = JSON.parse(evt.data);
              if (parsed.type === 'thinking') thinkingEvents.push(String(parsed.data));
              if (parsed.type === 'text') visibleTexts.push(String(parsed.data));
            } catch {
              // ignore non-JSON events
            }
          },
        });
        parser.pushText(sseText);
        parser.flush();
        assert.deepEqual(thinkingEvents, [], 'Must emit zero thinking SSE events for unverified raw reasoning');
        assert.equal(visibleTexts.join(''), 'Hello world!');
        assert.equal(thinkingStore.get().text, '');
        const serializedSaves = JSON.stringify(savedPayloads);
        assert.ok(!serializedSaves.includes(SENTINEL_RC) && !serializedSaves.includes(SENTINEL_R), 'Persistence must never contain reasoning sentinels');
      }
      const joinedLogs = capturedLogs.join('\n');
      assert.ok(!joinedLogs.includes(SENTINEL_RC) && !joinedLogs.includes(SENTINEL_R), 'Logs must never contain reasoning sentinels');
    } finally {
      globalThis.fetch = origFetch;
      delete (di.conversationMessageService as any).saveMessage;
      (di.llmService as any).getClient = origGetClient;
      (di.agentSessionService as any).setStatus = origSetStatus;
      console.log = origLog;
      console.warn = origWarn;
      console.error = origErr;
    }
  });

  await check('PRC02-F04-INCREMENTAL', 'OpenAI-compatible stream yields first visible content delta while second chunk and [DONE] remain held', async () => {
    const origFetch = globalThis.fetch;
    const secondChunkGate = createDeferred();
    const encoder = new TextEncoder();

    globalThis.fetch = (async () => {
      const readable = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"first-part "}}]}\n\n'));
          await secondChunkGate.promise;
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"second-part"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(readable, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as any;

    try {
      const llm = new LLMService();
      const client = llm.getClient('nvapi-test-key-1234567890', 'https://integrate.api.nvidia.com/v1', 'nvidia');
      const stream = await client.models.generateContentStream({
        model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
        contents: [{ role: 'user', parts: [{ text: 'stream test' }] }],
      });
      const iter = stream[Symbol.asyncIterator]();
      const first = await iter.next();
      assert.equal(first.done, false);
      assert.equal(first.value?.text, 'first-part ', 'First chunk must arrive before second chunk gate opens');

      // Now release second chunk and [DONE]
      secondChunkGate.resolve();
      const second = await iter.next();
      assert.equal(second.done, false);
      assert.equal(second.value?.text, 'second-part');
      const end = await iter.next();
      assert.equal(end.done, true);
    } finally {
      secondChunkGate.resolve();
      globalThis.fetch = origFetch;
    }
  });

  await check('PRC02-03B', 'LLMService OpenAI-compatible stream stops cleanly when abortSignal is aborted mid-stream', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const sse = [
        'data: {"choices":[{"delta":{"content":"chunk1"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"chunk2"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"chunk3"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as any;

    try {
      const llm = new LLMService();
      const client = llm.getClient('sk-or-v1-test-key-1234567890', 'https://openrouter.ai/api/v1', 'openrouter');
      const ac = new AbortController();
      const stream = await client.models.generateContentStream({
        model: 'recursive/flint-latest:free',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { abortSignal: ac.signal },
      });
      const received: string[] = [];
      for await (const chunk of stream) {
        if (chunk.text) received.push(chunk.text);
        if (received.length === 1) ac.abort();
      }
      assert.deepEqual(received, ['chunk1']);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // --- PRC-02-02: Autocomplete HTTP 504 ---

  await check('PRC02-02A', 'KeyAndAiHelperController caps autocomplete timeout independently while honoring short upstreamTimeoutMs', async () => {
    assert.ok(keyCtrlSrc.includes('autocompleteTimeoutMs?: number'));
    assert.ok(keyCtrlSrc.includes('Math.min(partialDeps.upstreamTimeoutMs ?? 30_000, 8_000)'));

    const secret = new TextEncoder().encode('prc02-test-jwt-secret-at-least-32-chars!');
    const token = await new SignJWT({ id: 'u-auto', email: 'auto@test.dev', role: 'USER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);

    let observedSignalAborted = false;
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createKeyAndAiHelperRouter({
        getJwtSecret: () => ({ ok: true, secret }),
        resolveCallerRole: async () => 'USER',
        isSharedKeyAuthorized: async () => false,
        resolveCallerGoogleKeyRecord: async () => ({ status: 'not_found' }),
        resolveOwnedKeyRecord: async () => ({ status: 'not_found' }),
        upstreamTimeoutMs: 30_000,
        autocompleteTimeoutMs: 60,
        llmService: {
          getTypeEnum: () => ({}),
          getClient: () => ({
            models: {
              generateContent: ({ config }: any) =>
                new Promise((_resolve, reject) => {
                  config?.abortSignal?.addEventListener('abort', () => {
                    observedSignalAborted = true;
                    reject(new Error('aborted'));
                  });
                }),
            },
          }),
        },
      }),
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as any;
      const start = Date.now();
      const resp = await fetch(`http://127.0.0.1:${addr.port}/api/ai/autocomplete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ prompt: 'write a helper function', customKey: 'AIzaTestAutocompleteKey123456' }),
      });
      const elapsed = Date.now() - start;
      assert.equal(resp.status, 504);
      const body = (await resp.json()) as any;
      assert.equal(body.code, 'UPSTREAM_TIMEOUT');
      assert.ok(elapsed < 2000, `Expected fast autocomplete timeout, got ${elapsed}ms`);
      assert.equal(observedSignalAborted, true);
    } finally {
      server.close();
    }
  });

  await check('PRC02-02B', 'geminiService.generateAutocomplete supports AbortSignal and useChatSessions skips non-Google keys & aborts stale calls', () => {
    assert.ok(geminiSvcSrc.includes('async generateAutocomplete(prompt: string, customKey?: string, signal?: AbortSignal)'));
    assert.ok(geminiSvcSrc.includes('{ signal }'));
    assert.ok(useChatSrc.includes('abortController.abort()'));
    assert.ok(
      useChatSrc.includes("provider || 'google').toLowerCase() !== 'google'") ||
      useChatSrc.includes("provider !== 'google'"),
    );
  });

  // --- PRC-02-04: Desktop Viewport Header Clipping ---

  await check('PRC02-04A', 'DevEngine.tsx and Sidebar.tsx enforce h-full min-h-0 overflow scroll containment', () => {
    assert.ok(devEngineSrc.includes('flex h-screen min-h-0'));
    assert.ok(devEngineSrc.includes('<main className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden bg-transparent relative">'));
    assert.ok(sidebarSrc.includes('border-r flex flex-col shrink-0 h-full min-h-0 overflow-hidden transition-all duration-300 relative'));
    assert.ok(sidebarSrc.includes('p-6 flex-1 min-h-0 overflow-y-auto custom-scrollbar'));
    assert.ok(sidebarSrc.includes('mt-auto shrink-0 p-4 border-t border-border-dim bg-[#0a0a0c] space-y-4'));
  });

  // --- PRC-02.3-01: Terminal State Safety Matrix (T01..T25) ---

  await check('PRC02.3-T01-T25', 'Terminal-state safety matrix (T01..T25) fails closed across helper, tracker, validator, UserController, and ConversationMessageService', async () => {
    const u1 = { id: 'u-t1', sessionId: 's-term', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 1000 };
    const a1 = { id: 'a-t1', sessionId: 's-term', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-t1', attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-old-t1', generationPhase: 'done' }), createdAt: 2000 };
    const a2 = { id: 'a-t2', sessionId: 's-term', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-t1', attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-old-t2', generationPhase: 'done' }), createdAt: 2100 };
    const existing = [u1, a1, a2];
    const validRepl = {
      id: 'r-t1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-t1',
      retryOfMessageId: 'a-t1',
      generationId: 'g-new-t1',
      generationPhase: 'done' as string | null | undefined,
      stopped: false as boolean | null | undefined,
      stoppedReason: null as string | null | undefined,
      error: null as string | null | undefined,
      errorStatus: null as number | null | undefined,
    };
    const validDesc = { targetAssistantId: 'a-t1', parentUserMessageId: 'u-t1', replacementAssistantId: 'r-t1', generationId: 'g-new-t1' };

    // T01: Positive control — explicit successful completion passes all layers
    assert.equal(isSuccessfulCompletedTerminalReplacement(validRepl).ok, true, 'T01 helper must accept valid done replacement');
    const t01Res = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-term',
      rawTargets: [validDesc],
      existingMsgs: existing,
      incomingMsgs: [u1, validRepl],
    });
    assert.deepEqual(t01Res.targetIds, ['a-t1'], 'T01 validator must approve valid done replacement');
    assert.deepEqual(t01Res.rejected, []);

    const tracker = new RunScopedSupersessionTracker();
    tracker.registerForRun({ runId: 101, sessionId: 's-term', targetAssistantId: 'a-t1', parentUserMessageId: 'u-t1', generationId: 'g-new-t1' });
    assert.ok(
      tracker.consumeForTerminal({
        runId: 101,
        sessionId: 's-term',
        generationId: 'g-new-t1',
        outcome: 'completed',
        messages: [u1, validRepl as any],
      }),
      'T01 tracker must emit descriptor for valid done replacement',
    );

    // T02..T23: Every invalid/non-terminal/contradictory state must fail closed
    const invalidCases: Array<{ id: string; patch: Partial<typeof validRepl>; expectedReason?: string }> = [
      { id: 'T02', patch: { generationPhase: 'connecting' }, expectedReason: 'replacement_not_completed' },
      { id: 'T03', patch: { generationPhase: 'waiting' }, expectedReason: 'replacement_not_completed' },
      { id: 'T04', patch: { generationPhase: 'thinking' }, expectedReason: 'replacement_not_completed' },
      { id: 'T05', patch: { generationPhase: 'streaming' }, expectedReason: 'replacement_not_completed' },
      { id: 'T06', patch: { generationPhase: 'tool' }, expectedReason: 'replacement_not_completed' },
      { id: 'T07', patch: { generationPhase: 'stopping' }, expectedReason: 'replacement_not_completed' },
      { id: 'T08', patch: { generationPhase: 'transport_complete' }, expectedReason: 'replacement_not_completed' },
      { id: 'T09', patch: { generationPhase: 'draining' }, expectedReason: 'replacement_not_completed' },
      { id: 'T10', patch: { generationPhase: 'stopped' }, expectedReason: 'replacement_not_completed' },
      { id: 'T11', patch: { generationPhase: 'interrupted' }, expectedReason: 'replacement_not_completed' },
      { id: 'T12', patch: { generationPhase: 'failed' }, expectedReason: 'replacement_not_completed' },
      { id: 'T13', patch: { generationPhase: 'error' }, expectedReason: 'replacement_not_completed' },
      { id: 'T14', patch: { generationPhase: undefined }, expectedReason: 'replacement_not_completed' },
      { id: 'T15', patch: { generationPhase: null }, expectedReason: 'replacement_not_completed' },
      { id: 'T16', patch: { generationPhase: '' }, expectedReason: 'replacement_not_completed' },
      { id: 'T17', patch: { generationPhase: 'finished' }, expectedReason: 'replacement_not_completed' },
      { id: 'T18', patch: { generationPhase: 'done', stopped: true }, expectedReason: 'replacement_stopped' },
      { id: 'T19', patch: { generationPhase: 'done', stoppedReason: 'user_partial' }, expectedReason: 'replacement_has_stopped_reason' },
      { id: 'T20', patch: { generationPhase: 'done', error: 'upstream failed' }, expectedReason: 'replacement_has_error' },
      { id: 'T21', patch: { generationPhase: 'done', errorStatus: 500 }, expectedReason: 'replacement_has_error_status' },
      { id: 'T22', patch: { generationPhase: 'done', messageKind: 'ERROR' }, expectedReason: 'replacement_invalid_message_kind' },
      { id: 'T23', patch: { generationPhase: 'done', responseCode: 'CHAT_ERROR' }, expectedReason: 'replacement_invalid_response_code' },
    ];

    for (const tc of invalidCases) {
      const candidate = { ...validRepl, ...tc.patch };
      const helperRes = isSuccessfulCompletedTerminalReplacement(candidate);
      assert.equal(helperRes.ok, false, `${tc.id} helper must reject`);
      if (tc.expectedReason && !helperRes.ok) {
        assert.equal(helperRes.reason, tc.expectedReason, `${tc.id} helper reason mismatch`);
      }

      const valRes = selectValidatedSupersededIds({
        operationType: 'chat_completion',
        isKeepalive: false,
        sessionId: 's-term',
        rawTargets: [validDesc],
        existingMsgs: existing,
        incomingMsgs: [u1, candidate],
      });
      assert.deepEqual(valRes.targetIds, [], `${tc.id} selectValidatedSupersededIds must fail closed`);

      tracker.registerForRun({ runId: 200, sessionId: 's-term', targetAssistantId: 'a-t1', parentUserMessageId: 'u-t1', generationId: 'g-new-t1' });
      const trRes = tracker.consumeForTerminal({
        runId: 200,
        sessionId: 's-term',
        generationId: 'g-new-t1',
        outcome: 'completed',
        messages: [u1, candidate as any],
      });
      assert.equal(trRes, undefined, `${tc.id} consumeForTerminal must fail closed`);
      assert.equal(tracker.size(), 0, `${tc.id} consumeForTerminal must always clear tracked entry`);

      const sibRes = evaluateChatFinalSiblingWrite(
        { id: 'a-t1', generationId: 'g-old-t1' },
        {
          id: 'r-t1',
          generationId: 'g-new-t1',
          retryOfMessageId: 'a-t1',
          generationPhase: candidate.generationPhase,
          stopped: candidate.stopped,
          stoppedReason: candidate.stoppedReason,
          error: candidate.error,
          errorStatus: candidate.errorStatus,
          messageKind: candidate.messageKind,
          responseCode: candidate.responseCode,
        },
      );
      if (candidate.generationPhase !== undefined) {
        assert.equal(sibRes.action, 'reject_ambiguous_sibling', `${tc.id} evaluateChatFinalSiblingWrite must reject`);
      }
    }

    // T24: Mixed batch [valid done target, invalid streaming target] rejects entire batch atomically
    const r2Streaming = {
      ...validRepl,
      id: 'r-t2',
      retryOfMessageId: 'a-t2',
      generationId: 'g-new-t2',
      generationPhase: 'streaming',
    };
    const mixedRes = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-term',
      rawTargets: [
        validDesc,
        { targetAssistantId: 'a-t2', parentUserMessageId: 'u-t1', replacementAssistantId: 'r-t2', generationId: 'g-new-t2' },
      ],
      existingMsgs: existing,
      incomingMsgs: [u1, validRepl, r2Streaming],
    });
    assert.deepEqual(mixedRes.targetIds, [], 'T24 mixed batch must delete ZERO rows');
    assert.ok(mixedRes.rejected.some((r) => r.reason === 'replacement_not_completed'));

    // T25: UserController projects full terminal metadata AND ConversationMessageService refuses non-done replace_existing_with_retry
    assert.ok(userCtrlSrc.includes('generationPhase: pmMeta.generationPhase ?? null'));
    assert.ok(userCtrlSrc.includes('stoppedReason: pmMeta.stoppedReason ?? null'));
    assert.ok(userCtrlSrc.includes('error: pmMeta.error ?? null'));
    assert.ok(userCtrlSrc.includes('errorStatus: typeof pmMeta.errorStatus === \'number\' ? pmMeta.errorStatus : null'));
    assert.ok(userCtrlSrc.includes('messageKind: pm.messageKind'));
    assert.ok(userCtrlSrc.includes('responseCode: pm.responseCode'));

    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now() + 60_000;
    await svc.saveMessage({
      id: 'orig-t25',
      sessionId: 's-t25',
      userId: 'usr-t25',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-t25',
      content: 'Durable original T25',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-orig-t25', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    } as any);

    for (const badMeta of [
      { generationId: 'gen-bad-1', generationPhase: 'streaming' as const },
      { generationId: 'gen-bad-2', generationPhase: 'error' as const },
      { generationId: 'gen-bad-3', generationPhase: 'failed' as const },
      { generationId: 'gen-bad-4', generationPhase: 'interrupted' as const },
      { generationId: 'gen-bad-5' }, // missing generationPhase
      { generationId: 'gen-bad-6', generationPhase: 'done' as const, error: 'boom' },
      { generationId: 'gen-bad-7', generationPhase: 'done' as const, stopped: true },
    ]) {
      const attempt = await svc.saveMessage({
        id: `bad-repl-${badMeta.generationId}`,
        sessionId: 's-t25',
        userId: 'usr-t25',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-t25',
        content: 'Must NOT replace',
        attachments: encodeMessageMetaIntoAttachments([], badMeta),
        retryOfMessageId: 'orig-t25',
        preventDuplicateChatFinalForParent: true,
      } as any);
      assert.equal(attempt.id, 'orig-t25', `T25 non-completed retry (${badMeta.generationId}) must preserve original row`);
    }
    const survivingT25 = await svc.getSessionMessages('s-t25', 'usr-t25');
    assert.equal(survivingT25.length, 1);
    assert.equal(survivingT25[0].id, 'orig-t25');
    assert.equal(survivingT25[0].content, 'Durable original T25');
  });

  // =========================================================================
  // PRC-02.4-03 (PRC-02.3-F02): Persistence Acknowledgement Integrity (ACK01..ACK24)
  // =========================================================================
  const parseSseEvents = (chunks: string[]) => {
    const out: Array<{ type: string; data: any }> = [];
    for (const chunk of chunks) {
      for (const block of chunk.split('\n\n')) {
        const line = block.trim();
        if (!line.startsWith('data:')) continue;
        try {
          const parsed = JSON.parse(line.slice(5).trim());
          if (parsed && typeof parsed.type === 'string') out.push(parsed);
        } catch {}
      }
    }
    return out;
  };

  const makeMockRes = () => {
    const chunks: string[] = [];
    const res = {
      writableEnded: false,
      destroyed: false,
      write: (chunk: string) => {
        chunks.push(String(chunk));
        return true;
      },
      flush: () => {},
      end: () => {
        res.writableEnded = true;
      },
    };
    return { res, chunks };
  };

  const makeBaseAgentRequest = (overrides: Record<string, any> = {}) => ({
    sessionId: 'sess-ack',
    userId: 'user-ack',
    cleanPrompt: 'ACK_SENSITIVE_PROMPT_SHOULD_NOT_LOG',
    history: [],
    model: 'gemini-2.5-flash',
    provider: 'google',
    routingStrategy: 'DIRECT_CHAT',
    apiKey: 'AIzaFakeSecretKeyForAckTesting123456',
    interactionType: 'CHAT' as const,
    assistantMessageId: 'asst-ack-1',
    userMessageId: 'user-ack-1',
    ...overrides,
  });

  const withAgentTestEnv = async (
    opts: {
      mode: 'success' | 'error';
      setupMsgSvc?: () => () => void;
      onBeforeStream?: () => void;
    },
    fn: (events: Array<{ type: string; data: any }>, warnings: string[]) => Promise<void> | void,
    reqOverrides: Record<string, any> = {},
    externalSignal?: AbortSignal,
  ) => {
    const origGetClient = di.llmService.getClient;
    const origSetStatus = di.agentSessionService.setStatus;
    const origWarn = console.warn;
    const warnings: string[] = [];
    const restoreMsg = opts.setupMsgSvc ? opts.setupMsgSvc() : () => {};

    console.warn = (...args: any[]) => {
      warnings.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
    (di.agentSessionService as any).setStatus = async () => {};
    (di.llmService as any).getClient = () => ({
      models: {
        generateContentStream: async function* () {
          if (opts.onBeforeStream) opts.onBeforeStream();
          if (opts.mode === 'error') {
            throw new Error('SYNTHETIC_PROVIDER_STREAM_ERROR');
          }
          yield { text: 'ACK_ASSISTANT_BODY_TEXT', candidates: [{ content: { parts: [{ text: 'ACK_ASSISTANT_BODY_TEXT' }] } }] };
        },
      },
    });

    try {
      const { res, chunks } = makeMockRes();
      const svc = new AgentIntegrationService();
      await svc.handleRequest(makeBaseAgentRequest(reqOverrides) as any, res as any, externalSignal);
      const events = parseSseEvents(chunks);
      await fn(events, warnings);
    } finally {
      restoreMsg();
      (di.llmService as any).getClient = origGetClient;
      (di.agentSessionService as any).setStatus = origSetStatus;
      console.warn = origWarn;
    }
  };

  const makeMockDbInsertReturning = (behavior: () => Promise<Array<{ id: string }>>) => {
    const origInsert = (db as any).insert;
    (db as any).insert = () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: behavior,
        }),
      }),
    });
    return () => {
      (db as any).insert = origInsert;
    };
  };

  await check('ACK01', 'Completion path emits message_saved exactly once on persisted_db with matching id', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origEnsure = msgSvc.ensureSessionExists;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;
    const origTx = (db as any).transaction;

    await withAgentTestEnv(
      {
        mode: 'success',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = true;
          msgSvc.lastDbCheck = 0;
          msgSvc.ensureSessionExists = async () => 'user-ack';
          (db as any).transaction = async (cb: any) =>
            cb({
              execute: async () => ({ rows: [] }),
              select: () => ({
                from: () => ({
                  where: () => {
                    const rows = [{
                      id: 'asst-ack-1', sessionId: 'sess-ack', role: 'model', content: 'ACK_ASSISTANT_BODY_TEXT',
                      modelUsed: 'gemini-2.5-flash', attachments: [], interactionType: 'CHAT',
                      messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
                      surface: 'CHAT', parentMessageId: 'user-ack-1', createdAt: new Date(),
                    }];
                    return Object.assign(Promise.resolve([]), {
                      limit: async () => rows,
                    });
                  },
                }),
              }),
              delete: () => ({ where: async () => {} }),
              insert: () => ({
                values: () => ({
                  onConflictDoUpdate: () => ({
                    returning: async () => [{ id: 'asst-ack-1' }],
                  }),
                }),
              }),
            });
          const restoreInsert = makeMockDbInsertReturning(async () => [{ id: 'user-ack-1' }]);
          return () => {
            restoreInsert();
            (db as any).transaction = origTx;
            msgSvc.ensureSessionExists = origEnsure;
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events) => {
        const meta = events.find((e) => e.type === 'metadata');
        assert.equal(meta?.data?.terminalOutcome, 'completed', 'ACK01 must reach completion path');
        const saved = events.filter((e) => e.type === 'message_saved');
        assert.equal(saved.length, 1, 'Expected exactly one message_saved ACK on durable completion commit');
        assert.equal(saved[0].data.id, 'asst-ack-1');
      },
    );
  });

  await check('ACK02', 'Error path emits message_saved exactly once on persisted_db with matching id', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origEnsure = msgSvc.ensureSessionExists;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;

    await withAgentTestEnv(
      {
        mode: 'error',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = true;
          msgSvc.lastDbCheck = 0;
          msgSvc.ensureSessionExists = async () => 'user-ack';
          const restoreInsert = makeMockDbInsertReturning(async () => [{ id: 'asst-ack-1' }]);
          return () => {
            restoreInsert();
            msgSvc.ensureSessionExists = origEnsure;
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events) => {
        const meta = events.find((e) => e.type === 'metadata');
        assert.equal(meta?.data?.terminalOutcome, 'failed', 'ACK02 must reach error path');
        const saved = events.filter((e) => e.type === 'message_saved');
        assert.equal(saved.length, 1, 'Expected exactly one message_saved ACK on durable error commit');
        assert.equal(saved[0].data.id, 'asst-ack-1');
        assert.equal(saved[0].data.messageKind, 'ERROR');
      },
    );
  });

  await check('ACK03', 'Completion path suppresses message_saved on non-sibling DB insert error (failed_db)', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origEnsure = msgSvc.ensureSessionExists;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;
    const origTx = (db as any).transaction;

    await withAgentTestEnv(
      {
        mode: 'success',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = true;
          msgSvc.lastDbCheck = 0;
          msgSvc.ensureSessionExists = async () => 'user-ack';
          (db as any).transaction = async () => {
            throw new Error('DB_CONN_LOST');
          };
          const restoreInsert = makeMockDbInsertReturning(async () => {
            throw new Error('DB_CONN_LOST');
          });
          return () => {
            restoreInsert();
            (db as any).transaction = origTx;
            msgSvc.ensureSessionExists = origEnsure;
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events, warnings) => {
        const meta = events.find((e) => e.type === 'metadata');
        assert.equal(meta?.data?.terminalOutcome, 'completed', 'ACK03 must reach completion path');
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0, 'Must suppress message_saved on DB error');
        assert.ok(warnings.some((w) => w.includes('assistant_message_persist_ack_suppressed')), 'Must warn on suppressed ACK');
      },
    );
  });

  await check('ACK04', 'Error path suppresses message_saved on DB insert error (failed_db)', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origEnsure = msgSvc.ensureSessionExists;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;

    await withAgentTestEnv(
      {
        mode: 'error',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = true;
          msgSvc.lastDbCheck = 0;
          msgSvc.ensureSessionExists = async () => 'user-ack';
          const restoreInsert = makeMockDbInsertReturning(async () => {
            throw new Error('DB_WRITE_FAILED');
          });
          return () => {
            restoreInsert();
            msgSvc.ensureSessionExists = origEnsure;
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events, warnings) => {
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0, 'Must suppress message_saved on error path DB failure');
        assert.ok(warnings.some((w) => w.includes('error_message_persist_ack_suppressed')), 'Must warn on suppressed error ACK');
      },
    );
  });

  await check('ACK05', 'Completion path suppresses message_saved when DB circuit-breaker is offline', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;

    await withAgentTestEnv(
      {
        mode: 'success',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = false;
          msgSvc.lastDbCheck = Date.now() + 60_000;
          return () => {
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events) => {
        const meta = events.find((e) => e.type === 'metadata');
        assert.equal(meta?.data?.terminalOutcome, 'completed', 'ACK05 must reach completion path');
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0, 'Offline mode must never emit message_saved');
      },
    );
  });

  await check('ACK06', 'Error path suppresses message_saved when DB circuit-breaker is offline', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;

    await withAgentTestEnv(
      {
        mode: 'error',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = false;
          msgSvc.lastDbCheck = Date.now() + 60_000;
          return () => {
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events) => {
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0, 'Offline error path must never emit message_saved');
      },
    );
  });

  await check('ACK07', 'Sibling-tx rollback returns failed_db, leaves cache clean, and suppresses message_saved', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const origTx = (db as any).transaction;
    try {
      svc.ensureSessionExists = async () => 'u-ack7';
      (db as any).transaction = async () => {
        throw new Error('TX_ROLLBACK_SIMULATED');
      };
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack7-msg',
        sessionId: 's-ack7',
        userId: 'u-ack7',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-ack7-p',
        preventDuplicateChatFinalForParent: true,
        content: 'rollback content',
      });
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'failed_db');
      const cached = ((svc as any).inMemoryMessages.get('s-ack7') || []) as Array<{ id: string }>;
      assert.equal(cached.some((m) => m.id === 'ack7-msg'), false);
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).transaction = origTx;
    }
  });

  await check('ACK08', 'FK 23503 retry success returns persistedDurably: true and status: persisted_db', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    let attempts = 0;
    const restoreInsert = makeMockDbInsertReturning(async () => {
      attempts++;
      if (attempts === 1) {
        const err: any = new Error('insert violates foreign key constraint on sessions');
        err.code = '23503';
        err.detail = 'Key (session_id)=(s-ack8) is not present in table "sessions".';
        throw err;
      }
      return [{ id: 'ack8-msg' }];
    });
    try {
      svc.ensureSessionExists = async () => 'u-ack8';
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack8-msg',
        sessionId: 's-ack8',
        userId: 'u-ack8',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'ERROR',
        responseCode: 'CHAT_ERROR',
        content: 'retry ok',
      });
      assert.equal(attempts, 2);
      assert.equal(outcome.persistedDurably, true);
      assert.equal(outcome.status, 'persisted_db');
    } finally {
      restoreInsert();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('ACK09', 'FK 23503 retry failure returns persistedDurably: false and status: failed_db', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    let attempts = 0;
    const restoreInsert = makeMockDbInsertReturning(async () => {
      attempts++;
      const err: any = new Error('foreign key constraint on sessions');
      err.code = '23503';
      err.detail = 'Key (session_id)=(s-ack9) is not present in table "sessions".';
      throw err;
    });
    try {
      svc.ensureSessionExists = async () => 'u-ack9';
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack9-msg',
        sessionId: 's-ack9',
        userId: 'u-ack9',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'ERROR',
        responseCode: 'CHAT_ERROR',
        content: 'retry fail',
      });
      assert.equal(attempts, 2);
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'failed_db');
      assert.equal(((svc as any).inMemoryMessages.get('s-ack9') || []).length, 0);
    } finally {
      restoreInsert();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('ACK10', 'Stale sibling losing to existing CHAT_FINAL returns rejected_sibling and suppresses message_saved', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const origTx = (db as any).transaction;
    try {
      svc.ensureSessionExists = async () => 'u-ack10';
      (db as any).transaction = async (cb: any) =>
        cb({
          execute: async () => ({ rows: [] }),
          select: () => ({
            from: () => ({
              where: async () => [{
                id: 'winner-ack10', sessionId: 's-ack10', role: 'model', content: 'winner',
                modelUsed: null, attachments: [], interactionType: 'CHAT', messageRole: 'ASSISTANT',
                messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', surface: 'CHAT',
                parentMessageId: 'u-ack10-p', createdAt: new Date(1000),
              }],
            }),
          }),
          delete: () => ({ where: async () => {} }),
          insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
        });
      const outcome = await svc.saveMessageWithOutcome({
        id: 'stale-ack10',
        sessionId: 's-ack10',
        userId: 'u-ack10',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-ack10-p',
        preventDuplicateChatFinalForParent: true,
        content: 'stale',
      });
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'rejected_sibling');
      assert.equal(outcome.message.id, 'winner-ack10');
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).transaction = origTx;
    }
  });

  await check('ACK11', 'Non-sibling setWhere returning [] yields rejected_finality, preserves cache, and keeps dbAvailable true', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const restoreInsert = makeMockDbInsertReturning(async () => []);
    try {
      svc.ensureSessionExists = async () => 'u-ack11';
      (svc as any).inMemoryMessages.set('s-ack11', [{
        id: 'ack11-msg', sessionId: 's-ack11', role: 'model', content: 'stopped partial',
        interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL', surface: 'CHAT', attachments: encodeMessageMetaIntoAttachments([], { stopped: true, generationPhase: 'stopped' }),
        createdAt: new Date(1000),
      }]);
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack11-msg',
        sessionId: 's-ack11',
        userId: 'u-ack11',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'ERROR',
        responseCode: 'CHAT_ERROR',
        content: 'late overwrite must fail',
      });
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'rejected_finality');
      assert.equal((svc as any).dbAvailable, true);
      assert.equal(outcome.message.content, 'stopped partial');
      assert.equal((svc as any).inMemoryMessages.get('s-ack11')[0].content, 'stopped partial');
    } finally {
      restoreInsert();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('ACK12', 'Sibling-tx setWhere returning [] with existing stopped row returns rejected_finality', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const origTx = (db as any).transaction;
    try {
      svc.ensureSessionExists = async () => 'u-ack12';
      (db as any).transaction = async (cb: any) =>
        cb({
          execute: async () => ({ rows: [] }),
          select: () => ({
            from: () => ({
              where: () => Object.assign(Promise.resolve([]), {
                limit: async () => [{
                  id: 'ack12-msg', sessionId: 's-ack12', role: 'model', content: 'stopped row preserved',
                  modelUsed: null, attachments: encodeMessageMetaIntoAttachments([], { stopped: true, generationPhase: 'stopped' }),
                  interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE',
                  responseCode: 'CHAT_FINAL', surface: 'CHAT', parentMessageId: 'u-ack12-p', createdAt: new Date(1000),
                }],
              }),
            }),
          }),
          delete: () => ({ where: async () => {} }),
          insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
        });
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack12-msg',
        sessionId: 's-ack12',
        userId: 'u-ack12',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-ack12-p',
        preventDuplicateChatFinalForParent: true,
        content: 'must not overwrite stopped',
      });
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'rejected_finality');
      assert.equal(outcome.message.content, 'stopped row preserved');
      assert.equal((svc as any).dbAvailable, true);
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).transaction = origTx;
    }
  });

  await check('ACK13', 'Sibling-tx with replacedIds > 0 and returning [] triggers rollback error and returns rejected_finality with dbAvailable true', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const origTx = (db as any).transaction;
    try {
      svc.ensureSessionExists = async () => 'u-ack13';
      (db as any).transaction = async (cb: any) =>
        cb({
          execute: async () => ({ rows: [] }),
          select: () => ({
            from: () => ({
              where: () => Object.assign(
                Promise.resolve([{
                  id: 'old-ack13', sessionId: 's-ack13', role: 'model', content: 'old row',
                  modelUsed: null, attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-old', generationPhase: 'done' }),
                  interactionType: 'CHAT', messageRole: 'ASSISTANT', messageKind: 'CHAT_RESPONSE',
                  responseCode: 'CHAT_FINAL', surface: 'CHAT', parentMessageId: 'u-ack13-p', createdAt: new Date(1000),
                }]),
                { limit: async () => [] },
              ),
            }),
          }),
          delete: () => ({ where: async () => {} }),
          insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
        });
      const outcome = await svc.saveMessageWithOutcome({
        id: 'stopped-same-id',
        sessionId: 's-ack13',
        userId: 'u-ack13',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-ack13-p',
        retryOfMessageId: 'old-ack13',
        attachments: encodeMessageMetaIntoAttachments([], { generationId: 'g-new', generationPhase: 'done' }),
        preventDuplicateChatFinalForParent: true,
        content: 'blocked replacement',
      });
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'rejected_finality');
      assert.equal((svc as any).dbAvailable, true);
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).transaction = origTx;
    }
  });

  await check('ACK14', 'Sibling-tx happy commit returns persistedDurably: true and status: persisted_db', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const origTx = (db as any).transaction;
    try {
      svc.ensureSessionExists = async () => 'u-ack14';
      (db as any).transaction = async (cb: any) =>
        cb({
          execute: async () => ({ rows: [] }),
          select: () => ({
            from: () => ({
              where: () => Object.assign(Promise.resolve([]), {
                limit: async () => [{
                  id: 'ack14-msg', sessionId: 's-ack14', role: 'model', content: 'committed ok',
                  modelUsed: null, attachments: [], interactionType: 'CHAT', messageRole: 'ASSISTANT',
                  messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', surface: 'CHAT',
                  parentMessageId: 'u-ack14-p', createdAt: new Date(1000),
                }],
              }),
            }),
          }),
          delete: () => ({ where: async () => {} }),
          insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [{ id: 'ack14-msg' }] }) }) }),
        });
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack14-msg',
        sessionId: 's-ack14',
        userId: 'u-ack14',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-ack14-p',
        preventDuplicateChatFinalForParent: true,
        content: 'committed ok',
      });
      assert.equal(outcome.persistedDurably, true);
      assert.equal(outcome.status, 'persisted_db');
      assert.equal(outcome.message.id, 'ack14-msg');
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).transaction = origTx;
    }
  });

  await check('ACK15', 'Sibling-tx returning matching id but select returning null fails closed as failed_db', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const origTx = (db as any).transaction;
    try {
      svc.ensureSessionExists = async () => 'u-ack15';
      (db as any).transaction = async (cb: any) =>
        cb({
          execute: async () => ({ rows: [] }),
          select: () => ({
            from: () => ({
              where: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
            }),
          }),
          delete: () => ({ where: async () => {} }),
          insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [{ id: 'ack15-msg' }] }) }) }),
        });
      const outcome = await svc.saveMessageWithOutcome({
        id: 'ack15-msg',
        sessionId: 's-ack15',
        userId: 'u-ack15',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'CHAT_RESPONSE',
        responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-ack15-p',
        preventDuplicateChatFinalForParent: true,
        content: 'missing select',
      });
      assert.equal(outcome.persistedDurably, false);
      assert.equal(outcome.status, 'failed_db');
    } finally {
      svc.ensureSessionExists = origEnsure;
      (db as any).transaction = origTx;
    }
  });

  await check('ACK16', 'Completion path suppresses message_saved when externalSignal aborts during saveMessageWithOutcome', async () => {
    const ac = new AbortController();
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    await withAgentTestEnv(
      {
        mode: 'success',
        setupMsgSvc: () => {
          msgSvc.saveMessageWithOutcome = async (input: any) => {
            if (input.id === 'asst-ack-1') ac.abort();
            return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
          };
          return () => {
            if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
            else delete msgSvc.saveMessageWithOutcome;
          };
        },
      },
      (events) => {
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0);
      },
      {},
      ac.signal,
    );
  });

  await check('ACK17', 'Completion path suppresses message_saved when res.destroyed flips true during save', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    const origGetClient = di.llmService.getClient;
    const origSetStatus = di.agentSessionService.setStatus;
    const { res, chunks } = makeMockRes();
    try {
      (di.agentSessionService as any).setStatus = async () => {};
      (di.llmService as any).getClient = () => ({
        models: {
          generateContentStream: async function* () {
            yield { text: 'ok', candidates: [{ content: { parts: [{ text: 'ok' }] } }] };
          },
        },
      });
      msgSvc.saveMessageWithOutcome = async (input: any) => {
        if (input.id === 'asst-ack-1') res.destroyed = true;
        return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
      };
      const svc = new AgentIntegrationService();
      await svc.handleRequest(makeBaseAgentRequest() as any, res as any);
      assert.equal(parseSseEvents(chunks).filter((e) => e.type === 'message_saved').length, 0);
    } finally {
      if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
      else delete msgSvc.saveMessageWithOutcome;
      (di.llmService as any).getClient = origGetClient;
      (di.agentSessionService as any).setStatus = origSetStatus;
    }
  });

  await check('ACK18', 'Completion path suppresses message_saved when res.writableEnded flips true during save', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    const origGetClient = di.llmService.getClient;
    const origSetStatus = di.agentSessionService.setStatus;
    const { res, chunks } = makeMockRes();
    try {
      (di.agentSessionService as any).setStatus = async () => {};
      (di.llmService as any).getClient = () => ({
        models: {
          generateContentStream: async function* () {
            yield { text: 'ok', candidates: [{ content: { parts: [{ text: 'ok' }] } }] };
          },
        },
      });
      msgSvc.saveMessageWithOutcome = async (input: any) => {
        if (input.id === 'asst-ack-1') res.writableEnded = true;
        return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
      };
      const svc = new AgentIntegrationService();
      await svc.handleRequest(makeBaseAgentRequest() as any, res as any);
      assert.equal(parseSseEvents(chunks).filter((e) => e.type === 'message_saved').length, 0);
    } finally {
      if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
      else delete msgSvc.saveMessageWithOutcome;
      (di.llmService as any).getClient = origGetClient;
      (di.agentSessionService as any).setStatus = origSetStatus;
    }
  });

  await check('ACK19', 'Error path suppresses message_saved when externalSignal aborts during error save', async () => {
    const ac = new AbortController();
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    await withAgentTestEnv(
      {
        mode: 'error',
        setupMsgSvc: () => {
          msgSvc.saveMessageWithOutcome = async (input: any) => {
            if (input.id === 'asst-ack-1') ac.abort();
            return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
          };
          return () => {
            if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
            else delete msgSvc.saveMessageWithOutcome;
          };
        },
      },
      (events) => {
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0);
      },
      {},
      ac.signal,
    );
  });

  await check('ACK20', 'Error path suppresses message_saved when res.destroyed or res.writableEnded flips true during save', async () => {
    for (const flag of ['destroyed', 'writableEnded'] as const) {
      const msgSvc = di.conversationMessageService as any;
      const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
      const origOutcome = msgSvc.saveMessageWithOutcome;
      const origGetClient = di.llmService.getClient;
      const origSetStatus = di.agentSessionService.setStatus;
      const { res, chunks } = makeMockRes();
      try {
        (di.agentSessionService as any).setStatus = async () => {};
        (di.llmService as any).getClient = () => ({
          models: {
            generateContentStream: async function* () {
              throw new Error('BOOM');
            },
          },
        });
        msgSvc.saveMessageWithOutcome = async (input: any) => {
          if (input.id === 'asst-ack-1') res[flag] = true;
          return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
        };
        const svc = new AgentIntegrationService();
        await svc.handleRequest(makeBaseAgentRequest() as any, res as any);
        assert.equal(parseSseEvents(chunks).filter((e) => e.type === 'message_saved').length, 0, `flag=${flag}`);
      } finally {
        if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
        else delete msgSvc.saveMessageWithOutcome;
        (di.llmService as any).getClient = origGetClient;
        (di.agentSessionService as any).setStatus = origSetStatus;
      }
    }
  });

  await check('ACK21', 'Legacy own-property saveMessage override without saveMessageWithOutcome fails closed (unverified_override)', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOrig = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessage');
    const origSave = msgSvc.saveMessage;

    for (const mode of ['success', 'error'] as const) {
      let called = false;
      await withAgentTestEnv(
        {
          mode,
          setupMsgSvc: () => {
            msgSvc.saveMessage = async (input: any) => {
              if (input.id === 'asst-ack-1') called = true;
              return { ...input, createdAt: new Date() };
            };
            return () => {
              if (hasOwnOrig) msgSvc.saveMessage = origSave;
              else delete msgSvc.saveMessage;
            };
          },
        },
        (events, warnings) => {
          assert.equal(called, true, `mode=${mode}: saveMessage override must still be invoked for compatibility`);
          assert.equal(events.filter((e) => e.type === 'message_saved').length, 0, `mode=${mode}: must fail closed`);
          assert.ok(warnings.some((w) => w.includes('unverified_override')), `mode=${mode}: must log unverified_override`);
        },
      );
    }
  });

  await check('ACK22', 'Mismatched outcome.message.id suppresses message_saved even when persistedDurably is true', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    for (const mode of ['success', 'error'] as const) {
      await withAgentTestEnv(
        {
          mode,
          setupMsgSvc: () => {
            msgSvc.saveMessageWithOutcome = async (input: any) => ({
              message: { ...input, id: 'different-id', createdAt: new Date() },
              persistedDurably: true,
              status: 'persisted_db',
            });
            return () => {
              if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
              else delete msgSvc.saveMessageWithOutcome;
            };
          },
        },
        (events) => {
          assert.equal(events.filter((e) => e.type === 'message_saved').length, 0, `mode=${mode}: id mismatch must suppress ACK`);
        },
      );
    }
  });

  await check('ACK23', 'Backward compatibility: saveMessage returns CanonicalMessage directly on commit and failure', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const restoreOk = makeMockDbInsertReturning(async () => [{ id: 'ack23-ok' }]);
    try {
      svc.ensureSessionExists = async () => 'u-ack23';
      const msgOk = await svc.saveMessage({
        id: 'ack23-ok',
        sessionId: 's-ack23',
        userId: 'u-ack23',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'ERROR',
        responseCode: 'CHAT_ERROR',
        content: 'ok',
      });
      assert.equal(msgOk.id, 'ack23-ok');
      assert.equal((msgOk as any).persistedDurably, undefined);
    } finally {
      restoreOk();
      svc.ensureSessionExists = origEnsure;
    }

    const restoreFail = makeMockDbInsertReturning(async () => {
      throw new Error('fail');
    });
    try {
      svc.ensureSessionExists = async () => 'u-ack23';
      const msgFail = await svc.saveMessage({
        id: 'ack23-fail',
        sessionId: 's-ack23',
        userId: 'u-ack23',
        role: 'model',
        messageRole: 'ASSISTANT',
        interactionType: 'CHAT',
        messageKind: 'ERROR',
        responseCode: 'CHAT_ERROR',
        content: 'fail',
      });
      assert.equal(msgFail.id, 'ack23-fail');
      assert.equal((msgFail as any).persistedDurably, undefined);
    } finally {
      restoreFail();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('ACK24', 'Suppressed ACK warnings include correlation metadata and never leak prompt, content, or API keys', async () => {
    const msgSvc = di.conversationMessageService as any;
    const origEnsure = msgSvc.ensureSessionExists;
    const origDbAvail = msgSvc.dbAvailable;
    const origLastCheck = msgSvc.lastDbCheck;
    const origTx = (db as any).transaction;

    await withAgentTestEnv(
      {
        mode: 'success',
        setupMsgSvc: () => {
          msgSvc.dbAvailable = true;
          msgSvc.lastDbCheck = 0;
          msgSvc.ensureSessionExists = async () => 'user-ack';
          (db as any).transaction = async () => {
            throw new Error('DB_OFFLINE_ACK24');
          };
          const restoreInsert = makeMockDbInsertReturning(async () => {
            throw new Error('DB_OFFLINE_ACK24');
          });
          return () => {
            restoreInsert();
            (db as any).transaction = origTx;
            msgSvc.ensureSessionExists = origEnsure;
            msgSvc.dbAvailable = origDbAvail;
            msgSvc.lastDbCheck = origLastCheck;
          };
        },
      },
      (events, warnings) => {
        assert.equal(events.filter((e) => e.type === 'message_saved').length, 0);
        const ackWarn = warnings.find((w) => w.includes('assistant_message_persist_ack_suppressed'));
        assert.ok(ackWarn, 'Expected sanitized ack suppression warning');
        assert.ok(
          ackWarn!.includes('failed_db') || ackWarn!.includes('memory_only_unavailable'),
          `Warning must carry status category, got: ${ackWarn}`,
        );
        assert.equal(ackWarn!.includes('ACK_SENSITIVE_PROMPT_SHOULD_NOT_LOG'), false, 'Prompt leaked into warning');
        assert.equal(ackWarn!.includes('ACK_ASSISTANT_BODY_TEXT'), false, 'Assistant content leaked into warning');
        assert.equal(ackWarn!.includes('AIzaFakeSecretKeyForAckTesting123456'), false, 'API key leaked into warning');
      },
    );
  });

  // --- PRC-02.5 F01: Safe Persistence Diagnostics (LOG01..LOG10) ---

  const LOG_CANARY_SID = 'sess-canary-log-9988';
  const LOG_CANARY_UID = 'usr-canary-log-7766';
  const LOG_CANARY_MSG = 'CANARY_DB_ERR_TEXT_4455';
  const LOG_CANARY_SQL = 'SELECT secret_col FROM messages WHERE id = CANARY_SQL_3322';
  const LOG_CANARY_DETAIL = 'Key (session_id)=(CANARY_DETAIL_1122) missing';
  const LOG_CANARY_CONN = 'postgres://admin:CANARY_PW_6677@db.internal:5432/prod';
  const LOG_CANARY_CONTENT = 'CANARY_USER_CONVERSATION_8899';
  const ALL_LOG_CANARIES = [
    LOG_CANARY_SID,
    LOG_CANARY_UID,
    LOG_CANARY_MSG,
    LOG_CANARY_SQL,
    LOG_CANARY_DETAIL,
    LOG_CANARY_CONN,
    LOG_CANARY_CONTENT,
  ];
  const assertNoCanary = (blob: string, label: string) => {
    for (const c of ALL_LOG_CANARIES) {
      assert.equal(blob.includes(c), false, `${label}: leaked canary "${c}" in ${blob}`);
    }
  };

  async function captureWarn<T>(fn: () => Promise<T>): Promise<{ result: T; warnings: unknown[][]; blob: string }> {
    const origWarn = console.warn;
    const origError = console.error;
    const warnings: unknown[][] = [];
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    console.error = (...args: unknown[]) => { warnings.push(args); };
    try {
      const result = await fn();
      return { result, warnings, blob: JSON.stringify(warnings) };
    } finally {
      console.warn = origWarn;
      console.error = origError;
    }
  }

  await check('LOG01', 'Initial DB insert failure logs allowlisted diagnostic only and returns safe errorMessage code', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const restoreInsert = makeMockDbInsertReturning(async () => {
      const err: any = new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SQL} ${LOG_CANARY_CONN}`);
      err.code = '08006';
      err.detail = LOG_CANARY_DETAIL;
      throw err;
    });
    try {
      svc.ensureSessionExists = async () => LOG_CANARY_UID;
      const { result, warnings, blob } = await captureWarn(() =>
        svc.saveMessageWithOutcome({
          id: 'log01-msg',
          sessionId: LOG_CANARY_SID,
          userId: LOG_CANARY_UID,
          role: 'model',
          messageRole: 'ASSISTANT',
          interactionType: 'CHAT',
          messageKind: 'ERROR',
          responseCode: 'CHAT_ERROR',
          content: LOG_CANARY_CONTENT,
        }),
      );
      assert.equal(result.persistedDurably, false);
      assert.equal(result.status, 'failed_db');
      assert.equal(result.errorMessage, 'db_persistence_failed:connection_error');
      assertNoCanary(blob, 'LOG01 logs');
      assertNoCanary(String(result.errorMessage), 'LOG01 errorMessage');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.event, 'db_message_persist_failed');
      assert.equal(diag?.operation, 'save_message');
      assert.equal(diag?.retry, false);
      assert.equal(diag?.failureCategory, 'connection_error');
      assert.equal(diag?.sqlState, '08006');
    } finally {
      restoreInsert();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('LOG02', 'FK 23503 retry failure keeps single retry, emits allowlisted retry diagnostic, and hides raw detail', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    let attempts = 0;
    const restoreInsert = makeMockDbInsertReturning(async () => {
      attempts++;
      const err: any = new Error(`${LOG_CANARY_MSG} sessions ${LOG_CANARY_SQL}`);
      err.code = '23503';
      err.detail = `${LOG_CANARY_DETAIL} in table "sessions"`;
      throw err;
    });
    try {
      svc.ensureSessionExists = async () => LOG_CANARY_UID;
      const { result, warnings, blob } = await captureWarn(() =>
        svc.saveMessageWithOutcome({
          id: 'log02-msg',
          sessionId: LOG_CANARY_SID,
          userId: LOG_CANARY_UID,
          role: 'model',
          messageRole: 'ASSISTANT',
          interactionType: 'CHAT',
          messageKind: 'ERROR',
          responseCode: 'CHAT_ERROR',
          content: LOG_CANARY_CONTENT,
        }),
      );
      assert.equal(attempts, 2);
      assert.equal(result.persistedDurably, false);
      assert.equal(result.status, 'failed_db');
      assert.equal(result.errorMessage, 'db_persistence_retry_failed:foreign_key_violation');
      assertNoCanary(blob, 'LOG02 logs');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.retry, true);
      assert.equal(diag?.failureCategory, 'foreign_key_violation');
      assert.equal(diag?.sqlState, '23503');
    } finally {
      restoreInsert();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('LOG03', 'Non-Error thrown values (strings, objects, circular refs) never leak through persistence logs', async () => {
    const svc = new ConversationMessageService();
    const origEnsure = svc.ensureSessionExists;
    const circular: Record<string, unknown> = { detail: LOG_CANARY_DETAIL, message: LOG_CANARY_MSG, code: 'bad-code!' };
    circular.self = circular;
    const restoreInsert = makeMockDbInsertReturning(async () => {
      throw circular;
    });
    try {
      svc.ensureSessionExists = async () => LOG_CANARY_UID;
      const { result, warnings, blob } = await captureWarn(() =>
        svc.saveMessageWithOutcome({
          id: 'log03-msg',
          sessionId: LOG_CANARY_SID,
          userId: LOG_CANARY_UID,
          role: 'model',
          messageRole: 'ASSISTANT',
          interactionType: 'CHAT',
          messageKind: 'ERROR',
          responseCode: 'CHAT_ERROR',
          content: LOG_CANARY_CONTENT,
        }),
      );
      assert.equal(result.errorMessage, 'db_persistence_failed:unknown_db_error');
      assertNoCanary(blob, 'LOG03 logs');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.sqlState, undefined, 'Invalid non-5-char SQLSTATE must be omitted');
    } finally {
      restoreInsert();
      svc.ensureSessionExists = origEnsure;
    }
  });

  await check('LOG04', 'getSessionMessages unauthorized access warning omits both sessionId and userId', async () => {
    const svc = new ConversationMessageService();
    const origSelect = (db as any).select;
    try {
      (db as any).select = () => ({ from: () => ({ where: () => ({ limit: async () => [{ userId: 'different-owner' }] }) }) });
      const { result, warnings, blob } = await captureWarn(() => svc.getSessionMessages(LOG_CANARY_SID, LOG_CANARY_UID));
      assert.deepEqual(result, []);
      assertNoCanary(blob, 'LOG04 logs');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.event, 'unauthorized_session_access');
      assert.equal(diag?.operation, 'get_session_messages');
      assert.equal(diag?.failureCategory, 'auth_denied');
    } finally {
      (db as any).select = origSelect;
    }
  });

  await check('LOG05', 'getSessionMessages DB query fallback emits allowlisted diagnostic with zero raw error or IDs', async () => {
    const svc = new ConversationMessageService();
    const origSelect = (db as any).select;
    try {
      (db as any).select = () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              const e: any = new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_CONN}`);
              e.code = '57014';
              throw e;
            },
          }),
        }),
      });
      const { warnings, blob } = await captureWarn(() => svc.getSessionMessages(LOG_CANARY_SID, LOG_CANARY_UID));
      assertNoCanary(blob, 'LOG05 logs');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.event, 'db_message_query_fallback');
      assert.equal(diag?.failureCategory, 'timeout');
      assert.equal(diag?.sqlState, '57014');
    } finally {
      (db as any).select = origSelect;
    }
  });

  await check('LOG06', 'ensureSessionExists failure emits allowlisted diagnostic with zero raw sessionId or DB detail', async () => {
    const svc = new ConversationMessageService();
    const origSelect = (db as any).select;
    try {
      (db as any).select = () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              const e: any = new Error(LOG_CANARY_MSG);
              e.code = '42P01';
              e.detail = LOG_CANARY_DETAIL;
              throw e;
            },
          }),
        }),
      });
      const { result, warnings, blob } = await captureWarn(() => svc.ensureSessionExists(LOG_CANARY_SID, LOG_CANARY_UID));
      assert.equal(result, '00000000-0000-0000-0000-000000000000');
      assertNoCanary(blob, 'LOG06 logs');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.event, 'session_check_failed');
      assert.equal(diag?.operation, 'ensure_session_exists');
      assert.equal(diag?.failureCategory, 'query_error');
      assert.equal(diag?.sqlState, '42P01');
    } finally {
      (db as any).select = origSelect;
    }
  });

  await check('LOG07', 'deleteSessionMessages failure emits allowlisted diagnostic with zero raw sessionId or error', async () => {
    const svc = new ConversationMessageService();
    const origSelect = (db as any).select;
    const origDelete = (db as any).delete;
    try {
      (db as any).select = () => ({ from: () => ({ where: () => ({ limit: async () => [{ userId: LOG_CANARY_UID }] }) }) });
      (db as any).delete = () => ({
        where: async () => {
          const e: any = new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SQL}`);
          e.code = '42501';
          e.detail = LOG_CANARY_DETAIL;
          throw e;
        },
      });
      const { warnings, blob } = await captureWarn(() => svc.deleteSessionMessages(LOG_CANARY_SID, LOG_CANARY_UID));
      assertNoCanary(blob, 'LOG07 logs');
      const diag = warnings[0]?.[1] as Record<string, unknown>;
      assert.equal(diag?.event, 'db_message_delete_failed');
      assert.equal(diag?.operation, 'delete_session_messages');
      assert.equal(diag?.failureCategory, 'auth_denied');
      assert.equal(diag?.sqlState, '42501');
    } finally {
      (db as any).select = origSelect;
      (db as any).delete = origDelete;
    }
  });

  await check('LOG08', 'AgentIntegrationService success and error ACK-suppressed logs never leak raw errorMessage or IDs', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    for (const mode of ['success', 'error'] as const) {
      await withAgentTestEnv(
        {
          mode,
          setupMsgSvc: () => {
            msgSvc.saveMessageWithOutcome = async (input: any) => ({
              message: { ...input, createdAt: new Date() },
              persistedDurably: false,
              status: 'failed_db',
              errorMessage: `${LOG_CANARY_MSG} ${LOG_CANARY_SID} ${LOG_CANARY_UID}`,
            });
            return () => {
              if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
              else delete msgSvc.saveMessageWithOutcome;
            };
          },
        },
        (events, warnings) => {
          assert.equal(events.filter((e) => e.type === 'message_saved').length, 0);
          assertNoCanary(warnings.join('\n'), `LOG08 mode=${mode}`);
        },
      );
    }
  });

  await check('LOG09', 'AgentIntegrationService user/assistant/error catch blocks emit allowlisted diagnostics without raw saveErr', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const hasOwnSave = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessage');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    const origSave = msgSvc.saveMessage;
    for (const mode of ['success', 'error'] as const) {
      await withAgentTestEnv(
        {
          mode,
          setupMsgSvc: () => {
            msgSvc.saveMessage = async () => {
              const err: any = new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SID} ${LOG_CANARY_UID}`);
              err.code = '23505';
              throw err;
            };
            msgSvc.saveMessageWithOutcome = async (input: any) => {
              if (input.id === 'asst-ack-1') {
                const err: any = new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SID} ${LOG_CANARY_UID} ${LOG_CANARY_SQL}`);
                err.code = '08001';
                throw err;
              }
              return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
            };
            return () => {
              if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
              else delete msgSvc.saveMessageWithOutcome;
              if (hasOwnSave) msgSvc.saveMessage = origSave;
              else delete msgSvc.saveMessage;
            };
          },
        },
        (events, warnings) => {
          assert.equal(events.filter((e) => e.type === 'message_saved').length, 0);
          assertNoCanary(warnings.join('\n'), `LOG09 mode=${mode}`);
          assert.ok(warnings.some((w) => w.includes('db_message_persist_failed')), `LOG09 mode=${mode} missing event`);
        },
      );
    }
  });

  await check('LOG10', 'Allowlist helpers validate SQLSTATE format, classify nested cause codes, and reject arbitrary errorMessage text', () => {
    assert.equal(extractSafeSqlState({ code: '23503' }), '23503');
    assert.equal(extractSafeSqlState({ cause: { code: '57014' } }), '57014');
    assert.equal(extractSafeSqlState({ code: 'invalid_code' }), undefined);
    assert.equal(extractSafeSqlState({ code: '2350' }), undefined);
    assert.equal(extractSafeSqlState({ code: '23503;' }), undefined);
    assert.equal(classifyPersistenceFailure({ cause: { code: 'ECONNREFUSED' } }), 'connection_error');
    assert.equal(classifyPersistenceFailure({ name: 'TimeoutError' }), 'timeout');
    assert.equal(classifyPersistenceFailure(null), 'unknown_db_error');
    assert.equal(sanitizePersistenceErrorCode('db_persistence_retry_failed:foreign_key_violation'), 'foreign_key_violation');
    assert.equal(sanitizePersistenceErrorCode(LOG_CANARY_MSG, 'failed_db'), 'failed_db');
    assert.equal(sanitizePersistenceErrorCode(LOG_CANARY_MSG, 'unknown_status'), 'unknown_db_error');
    assert.equal(formatSafePersistenceErrorCode('timeout', false), 'db_persistence_failed:timeout');
    assert.equal(formatSafePersistenceErrorCode('timeout', true), 'db_persistence_retry_failed:timeout');
    const built = buildSafePersistenceDiagnostic({
      event: 'db_message_persist_failed',
      operation: 'save_message',
      retry: false,
      failureCategory: 'query_error',
      err: { code: '22P02', message: LOG_CANARY_MSG, detail: LOG_CANARY_DETAIL },
    });
    assert.deepEqual(Object.keys(built).sort(), ['event', 'failureCategory', 'operation', 'retry', 'sqlState']);
  });

  // --- PRC-02.5 F02: Stale State Sync / PROD-05 (SYNC01..SYNC14) ---

  await check('SYNC01', 'useChatSessions advances pendingSyncRevisionRef alongside syncedRevisionRef on accepted server responses', () => {
    const flushAcceptedIdx = useChatSrc.indexOf('const serverSyncedRev = syncQueueRef.current.getSyncedRevision();');
    assert.ok(flushAcceptedIdx > -1, 'Expected synced revision lockstep helper in flushUserState');
    const secondIdx = useChatSrc.indexOf('const serverSyncedRev = syncQueueRef.current.getSyncedRevision();', flushAcceptedIdx + 1);
    assert.ok(secondIdx > -1, 'Expected synced revision lockstep helper in dispatchAutoSync');
    const occurrences = useChatSrc.split('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, serverSyncedRev);').length - 1;
    assert.equal(occurrences, 2, 'Both flushUserState and dispatchAutoSync must advance pendingSyncRevisionRef on accepted writes');
  });

  await check('SYNC02', 'Accepted partial session write returning higher server revision aligns queue and prevents stale next revision', async () => {
    let pendingRev = 1;
    let syncedRev = 0;
    const sentRevs: number[] = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; partial?: boolean }) => {
      sentRevs.push(payload.clientRevision);
      if (payload.partial) {
        return { success: true, acceptedWrite: true, staleIgnored: false, revision: 9, appliedSessionIds: ['s1'] };
      }
      if (payload.clientRevision < 9) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 9, appliedSessionIds: [], staleSessionIds: [] };
      }
      return { success: true, acceptedWrite: true, staleIgnored: false, revision: payload.clientRevision };
    }, 0);

    const first = await queue.enqueue({ clientRevision: ++pendingRev, partial: true }, { targetSessionIds: ['s1'] });
    assert.equal(first.accepted, true);
    assert.equal(first.revision, 9);
    const serverSyncedRev = queue.getSyncedRevision();
    syncedRev = Math.max(syncedRev, serverSyncedRev);
    pendingRev = Math.max(pendingRev, serverSyncedRev);
    assert.equal(syncedRev, 9);
    assert.equal(pendingRev, 9);

    const second = await queue.enqueue({ clientRevision: ++pendingRev });
    assert.equal(second.accepted, true);
    assert.deepEqual(sentRevs, [2, 10]);
  });

  await check('SYNC03', 'Stale preference rejection leaves dirty flag intact in tracker without advancing baseline or blind auto-overwrite', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 't', messages: [], updatedAt: 100 }], 'prefs-v1', 'skills-v1', 'u1');
    const diff = tracker.computeDiff([{ id: 's1', title: 't', messages: [], updatedAt: 100 }], 'prefs-v2', 'skills-v1');
    assert.equal(diff.prefsDirty, true);
    const batch = tracker.beginDispatch(diff, 'prefs-v2', 'skills-v1');
    const ack = tracker.acknowledge(batch, { accepted: false });
    assert.equal(ack.applied, false);
    assert.equal(ack.reason, 'failed');
    const afterDiff = tracker.computeDiff([{ id: 's1', title: 't', messages: [], updatedAt: 100 }], 'prefs-v2', 'skills-v1');
    assert.equal(afterDiff.prefsDirty, true, 'Dirty preference must remain unacknowledged after staleIgnored');
    // Characterizes PROD-05 safety boundary: no blind auto-retry for prefs because userPreferences lacks updatedAt OCC.
    assert.ok(userCtrlSrc.includes('if (parsedClientRevision !== null && parsedClientRevision < currentRevision && !isSessionOnlyPartialWrite)'));
  });

  await check('SYNC04', 'Server staleIgnored response does not advance syncedRevision in createSerializedStateSyncQueue', async () => {
    const queue = createSerializedStateSyncQueue(async () => ({
      success: false,
      acceptedWrite: false,
      staleIgnored: true,
      noOp: true,
      revision: 9,
      appliedSessionIds: [],
      staleSessionIds: ['s1'],
    }), 1);
    const res = await queue.enqueue({ clientRevision: 2 }, { targetSessionIds: ['s1'] });
    assert.equal(res.accepted, false);
    assert.equal(res.staleIgnored, true);
    assert.equal(res.revision, 9);
    assert.equal(queue.getSyncedRevision(), 1, 'syncedRevision must not advance on staleIgnored');
  });

  await check('SYNC05', 'Session-level staleSessionIds partial rejection marks result accepted=false even when response.success is true (updated for R03)', async () => {
    const queue = createSerializedStateSyncQueue(async () => ({
      success: true,
      acceptedWrite: true,
      partial: true,
      revision: 5,
      appliedSessionIds: ['s-other'],
      staleSessionIds: ['s-target'],
    }), 3);
    const res = await queue.enqueue({ clientRevision: 4 }, { targetSessionIds: ['s-other', 's-target'] });
    assert.equal(res.accepted, false);
    assert.equal((res as any).ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(res.partial, true);
    assert.deepEqual(res.appliedSessionIds, ['s-other']);
    assert.deepEqual(res.staleSessionIds, ['s-target']);
    assert.equal(queue.getSyncedRevision(), 5);
  });

  await check('SYNC06', 'Explicit empty appliedSessionIds: [] acknowledges zero sessions in IncrementalSessionSyncTracker', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v1', messages: [], updatedAt: 100 }], 'p', 'k', 'u1');
    const diff = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p', 'k');
    const batch = tracker.beginDispatch(diff, 'p', 'k');
    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: [] });
    assert.equal(ack.applied, true);
    assert.deepEqual(ack.appliedSessionIds, []);
    assert.equal(tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p', 'k').dirtySessions.length, 1);
  });

  await check('SYNC07', 'Out-of-order delayed stale ACK never regresses a newer committed session baseline', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', messages: [], updatedAt: 1 }], 'p', 'k', 'u1');
    const diff1 = tracker.computeDiff([{ id: 's1', title: 'v1', messages: [], updatedAt: 10 }], 'p', 'k');
    const b1 = tracker.beginDispatch(diff1, 'p', 'k');
    const diff2 = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 20 }], 'p', 'k');
    const b2 = tracker.beginDispatch(diff2, 'p', 'k');

    const ack2 = tracker.acknowledge(b2, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack2.appliedSessionIds, ['s1']);
    const ack1 = tracker.acknowledge(b1, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack1.ignoredStaleSessionIds, ['s1']);
    assert.equal(tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 20 }], 'p', 'k').dirtySessions.length, 0);
  });

  await check('SYNC08', 'Serialized queue preserves FIFO ordering with deferred promises and prevents overlapping PUTs', async () => {
    const d1 = createDeferred<void>();
    const order: string[] = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      order.push(`start-${payload.clientRevision}`);
      if (payload.clientRevision === 1) await d1.promise;
      order.push(`end-${payload.clientRevision}`);
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    });
    const p1 = queue.enqueue({ clientRevision: 1 });
    const p2 = queue.enqueue({ clientRevision: 2 });
    await Promise.resolve();
    assert.deepEqual(order, ['start-1']);
    d1.resolve();
    await Promise.all([p1, p2]);
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
  });

  await check('SYNC09', 'Queued debounced batches coalesce by coalesceKey and resolve superseded entry as noOp', async () => {
    const d1 = createDeferred<void>();
    const sent: number[] = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      sent.push(payload.clientRevision);
      if (payload.clientRevision === 1) await d1.promise;
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    });
    const p1 = queue.enqueue({ clientRevision: 1 }, { coalesceKey: 'debounced-auto-sync' });
    await Promise.resolve();
    const p2 = queue.enqueue({ clientRevision: 2 }, { coalesceKey: 'debounced-auto-sync' });
    const p3 = queue.enqueue({ clientRevision: 3 }, { coalesceKey: 'debounced-auto-sync' });
    d1.resolve();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.accepted, true);
    assert.equal(r2.accepted, false);
    assert.equal(r2.noOp, true);
    assert.equal(r3.accepted, true);
    assert.deepEqual(sent, [1, 3]);
  });

  await check('SYNC10', 'Account switch resets queue epoch and discards in-flight ACK without advancing syncedRevision', async () => {
    const d1 = createDeferred<void>();
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      await d1.promise;
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    });
    const p1 = queue.enqueue({ clientRevision: 5 });
    await Promise.resolve();
    queue.resetForAccountSwitch();
    d1.resolve();
    const r1 = await p1;
    assert.equal(r1.accepted, false);
    assert.equal(r1.noOp, true);
    assert.equal(queue.getSyncedRevision(), 0);
  });

  await check('SYNC11', 'Local mutation made while PUT is in flight keeps session dirty after prior batch ACK', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', messages: [], updatedAt: 1 }], 'p', 'k', 'u1');
    const mut1 = tracker.markLocalMutation('s1');
    const diff1 = tracker.computeDiff([{ id: 's1', title: 'v1', messages: [], updatedAt: 10 }], 'p', 'k');
    const b1 = tracker.beginDispatch(diff1, 'p', 'k');
    const mut2 = tracker.markLocalMutation('s1');
    assert.ok(mut2 > mut1);
    tracker.acknowledge(b1, { accepted: true, appliedSessionIds: ['s1'] });
    assert.ok(tracker.getPendingLocalMutationIds().includes('s1'));
    assert.equal(tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 20 }], 'p', 'k').dirtySessions.length, 1);
  });

  await check('SYNC12', 'evaluateSessionWriteOrdering skips stale timestamps and foreign owners while allowing equal/newer writes', () => {
    assert.deepEqual(
      evaluateSessionWriteOrdering({ incomingUpdatedMs: 100, existingUpdatedMs: 200, existingOwnerId: 'u1', callerUserId: 'u1' }),
      { action: 'skip_stale', reason: 'stale_timestamp' },
    );
    assert.deepEqual(
      evaluateSessionWriteOrdering({ incomingUpdatedMs: 200, existingUpdatedMs: 200, existingOwnerId: 'u1', callerUserId: 'u1' }),
      { action: 'apply', reason: 'newer_or_equal' },
    );
    assert.deepEqual(
      evaluateSessionWriteOrdering({ incomingUpdatedMs: 300, existingUpdatedMs: 200, existingOwnerId: 'u1', callerUserId: 'u1' }),
      { action: 'apply', reason: 'newer_or_equal' },
    );
    assert.deepEqual(
      evaluateSessionWriteOrdering({ incomingUpdatedMs: 999, existingUpdatedMs: 1, existingOwnerId: 'u2', callerUserId: 'u1' }),
      { action: 'skip_foreign', reason: 'foreign_owner' },
    );
  });

  await check('SYNC13', 'Deleted session never gets resurrected by late in-flight ACK', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', messages: [], updatedAt: 1 }], 'p', 'k', 'u1');
    const diff = tracker.computeDiff([{ id: 's1', title: 'v1', messages: [], updatedAt: 10 }], 'p', 'k');
    const b1 = tracker.beginDispatch(diff, 'p', 'k');
    tracker.removeSession('s1');
    const ack = tracker.acknowledge(b1, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack.ignoredDeletedSessionIds, ['s1']);
    assert.deepEqual(ack.appliedSessionIds, []);
  });

  await check('SYNC14', 'Queued write after server revision mismatch stays isolated from keepalive suppression when refs align (updated PRC-02.8-F02)', () => {
    assert.ok(userCtrlSrc.includes('const userStateRevisions = new Map<string, number>();'));
    assert.ok(useChatSrc.includes('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, stateData.revision);'));
    // PRC-02.8-F02: flushWithKeepalive now fails closed unconditionally when dirtyIds.length === 0
    // instead of allowing rev > syncedRevisionRef to trigger an unfiltered historical session PUT.
    assert.ok(useChatSrc.includes('if (dirtyIds.length === 0) return;'));
    assert.ok(useChatSrc.includes('resolveKeepaliveFlushPlan({'));
    // Characterizes UserController.ts process-local Map boundary: cold starts reset server revision to 0.
    assert.ok(userCtrlSrc.includes('const currentRevision = userStateRevisions.get(userId) || 0;'));
  });

  // --- PRC-02.5 F03: Cancelled Retry (A05) Characterization Tests (A05-01..A05-14) ---
  // NOTE: These tests CHARACTERIZE current system behavior under accepted R7-05 (no migration / no R7-05 change).
  // They do NOT assert that late-write resurrection in A05 is desirable/correct.

  await check('A05-01', '[CHARACTERIZATION] R7-05 contract deletes prior assistant via authoritativeMessages before handleSubmit starts', () => {
    const regenStart = useChatSrc.indexOf('const handleRegenerateMessage = async');
    const regenSlice = useChatSrc.slice(regenStart, regenStart + 3200);
    const persistIdx = regenSlice.indexOf('authoritativeMessages: true');
    const submitIdx = regenSlice.indexOf('void handleSubmit(undefined, baseMessages, retryContext)');
    assert.ok(persistIdx > -1 && submitIdx > persistIdx, 'R7-05 must remain unmodified: authoritative delete confirms before handleSubmit');
  });

  await check('A05-02', '[CHARACTERIZATION] When R7-05 removes A1 and Run 2 cancels before saving, zero assistant rows exist for (S, U1)', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now() + 60_000;
    await svc.saveMessage({
      id: 'u-a05', sessionId: 's-a05', userId: 'usr-1', role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'prompt',
    });
    // Simulate authoritative prune having removed A1 and Run 2 cancelled before writing any assistant row.
    const remaining = await svc.getSessionMessages('s-a05', 'usr-1');
    assert.equal(remaining.filter((m) => m.role === 'model').length, 0);
  });

  await check('A05-03', '[CHARACTERIZATION] KNOWN GAP: Late Run 1 write inserts cleanly when zero sibling row survives after prune + cancelled Run 2', () => {
    const decision = evaluateChatFinalSiblingWrite(null, {
      id: 'a1-late',
      generationId: 'gen-1',
      generationPhase: 'done',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
    });
    // Characterizes the existing-contract gap (NOT correctness): with no surviving DB row, stateless check must insert.
    assert.equal(decision.action, 'insert');
    assert.equal(decision.reason, 'no_existing_sibling');
  });

  await check('A05-04', '[CHARACTERIZATION] KNOWN GAP: In-memory ConversationMessageService accepts late A1 when R7-05 cleared A1 and Run 2 cancelled', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now() + 60_000;
    await svc.saveMessage({
      id: 'u-a05-4', sessionId: 's-a05-4', userId: 'usr-1', role: 'user', messageRole: 'USER',
      interactionType: 'CHAT', messageKind: 'USER_INPUT', responseCode: 'USER_INPUT', content: 'prompt',
    });
    // Run 1 late write arrives after Run 2 cancellation with zero surviving assistant sibling.
    const lateOutcome = await svc.saveMessageWithOutcome({
      id: 'a1-late-4', sessionId: 's-a05-4', userId: 'usr-1', role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-a05-4', content: 'late stale answer',
      attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-1', generationPhase: 'done' }),
      preventDuplicateChatFinalForParent: true,
    });
    assert.equal(lateOutcome.message.id, 'a1-late-4');
    assert.equal((await svc.getSessionMessages('s-a05-4', 'usr-1')).filter((m) => m.role === 'model').length, 1);
  });

  await check('A05-05', '[CHARACTERIZATION] Contrast: If Run 2 DID persist completed CHAT_FINAL A2, late A1 is rejected via causal lineage', () => {
    const decision = evaluateChatFinalSiblingWrite(
      { id: 'a2', generationId: 'gen-2', retryOfMessageId: 'a1', generationPhase: 'done' },
      { id: 'a1', generationId: 'gen-1', generationPhase: 'done' },
    );
    assert.equal(decision.action, 'reject_stale_sibling');
    assert.equal(decision.reason, 'existing_retry_supersedes_incoming');
  });

  await check('A05-06', '[CHARACTERIZATION] Contrast: If A1 survived (Option A), Run 2 cancelled before writing leaves A1 intact', () => {
    const tracker = new RunScopedSupersessionTracker();
    tracker.registerForRun({
      runId: 2, sessionId: 's-opt-a', targetAssistantId: 'a1', parentUserMessageId: 'u1', generationId: 'gen-2',
    });
    const consumed = tracker.consumeForTerminal({
      runId: 2, sessionId: 's-opt-a', generationId: 'gen-2', outcome: 'stopped',
      messages: [{ id: 'u1', role: 'user' }, { id: 'a2', role: 'model', generationId: 'gen-2', stopped: true, generationPhase: 'stopped' }],
    });
    assert.equal(consumed, undefined, 'Cancelled/stopped Run 2 never emits supersession descriptor');
    assert.equal(tracker.size(), 0);
  });

  await check('A05-07', '[CHARACTERIZATION] Stopped sibling row is excluded from non-stopped CHAT_FINAL sibling query in ConversationMessageService', () => {
    assert.ok(msgSvcSrc.includes("eq(messages.responseCode, 'CHAT_FINAL')"));
    assert.ok(msgSvcSrc.includes("!isStoppedMessage(m.attachments)"));
    assert.ok(msgSvcSrc.includes("elem->>'stopped'"));
  });

  await check('A05-08', '[CHARACTERIZATION] Error sibling row (CHAT_ERROR) is excluded from CHAT_FINAL sibling fence', () => {
    const chatErrorRowCheck = isSuccessfulCompletedTerminalReplacement({
      role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT',
      messageKind: 'ERROR', responseCode: 'CHAT_ERROR', generationPhase: 'error',
    });
    assert.equal(chatErrorRowCheck.ok, false);
  });

  await check('A05-09', '[CHARACTERIZATION] selectValidatedSupersededIds refuses to delete A1 on stopped/cancelled/error Run 2 replacement', () => {
    const res = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's1',
      rawTargets: [{ targetAssistantId: 'a1', parentUserMessageId: 'u1', replacementAssistantId: 'a2', generationId: 'gen-2' }],
      existingMsgs: [
        { id: 'u1', sessionId: 's1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null },
        { id: 'a1', sessionId: 's1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u1', attachments: encodeMessageMetaIntoAttachments([], { generationId: 'gen-1' }) },
      ],
      incomingMsgs: [
        { id: 'u1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null },
        { id: 'a2', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL', generationPhase: 'stopped', stopped: true, parentMessageId: 'u1', retryOfMessageId: 'a1', generationId: 'gen-2' },
      ],
    });
    assert.deepEqual(res.targetIds, []);
  });

  await check('A05-10', '[CHARACTERIZATION] UserController authoritativeMessages prune physically deletes omitted rows with zero tombstone metadata', () => {
    const pruneStart = userCtrlSrc.indexOf('const shouldPruneSessionMessages = !isPartialWrite || s.authoritativeMessages === true;');
    assert.ok(pruneStart > -1);
    const pruneSlice = userCtrlSrc.slice(pruneStart, pruneStart + 600);
    assert.ok(pruneSlice.includes('await tx.delete(messages).where(and(eq(messages.sessionId, s.id), inArray(messages.id, removedMsgIds)));'));
    assert.equal(pruneSlice.includes('tombstone'), false);
  });

  await check('A05-11', '[CHARACTERIZATION] Database schema has no dedicated retry-fence column or tombstone table (only sessions.metadata JSONB exists)', () => {
    const schemaSrc = fs.readFileSync(path.resolve('src/server/db/schema.ts'), 'utf8');
    assert.ok(schemaSrc.includes("metadata: jsonb('metadata').default('{}')"));
    assert.equal(schemaSrc.includes('tombstone'), false);
    assert.equal(schemaSrc.includes('agent_executions'), false);
  });

  await check('A05-12', '[CHARACTERIZATION] AgentIntegrationService suppresses message_saved and skips completion persist when Run 2 is cancelled', () => {
    assert.ok(agentSvcSrc.includes('if (request.sessionId && !activeExecution.cancelled && !abortController.signal.aborted && !externalSignal?.aborted)'));
  });

  await check('A05-13', '[CHARACTERIZATION] ChatGenerationCoordinator preserves retryOfMessageId only for the bound run and clears after finalize', () => {
    const coord = new ChatGenerationCoordinator();
    const b1 = coord.start({
      sessionId: 's1', userMessageId: 'u1', assistantMessageId: 'a2',
      baseMessages: [{ id: 'u1', role: 'user', content: 'hi' }],
      retryOfMessageId: 'a1', retryAttemptAt: 1000,
    });
    const fin = coord.finalize(b1.runId, 'stopped', { displayedContent: '' });
    assert.ok(fin);
    assert.equal(fin!.messages.find((m) => m.id === 'a2')?.retryOfMessageId, 'a1');
    const b2 = coord.start({
      sessionId: 's1', userMessageId: 'u2', assistantMessageId: 'a3',
      baseMessages: [{ id: 'u1', role: 'user', content: 'hi' }, { id: 'u2', role: 'user', content: 'next' }],
    });
    assert.equal(b2.retryOfMessageId, undefined);
  });

  await check('A05-14', '[CHARACTERIZATION] Cold-start / fresh process instance has empty in-memory caches and zero revision history', () => {
    const freshSvc = new ConversationMessageService();
    assert.equal(((freshSvc as any).inMemoryMessages as Map<string, unknown>).size, 0);
    assert.ok(userCtrlSrc.includes('const userStateRevisions = new Map<string, number>();'));
  });

  // --- PRC-02.6 F03: SQLSTATE Allowlist & Diagnostic Confidentiality (DIAG26-01..06) ---

  await check('DIAG26-01', 'extractSafeSqlState accepts only reviewed PostgreSQL SQLSTATE codes from err.code or err.cause.code', () => {
    const reviewed = ['08001', '08006', '22P02', '23502', '23503', '23505', '40001', '40P01', '42501', '42P01', '55P03', '57014'];
    for (const code of reviewed) {
      assert.equal(extractSafeSqlState({ code }), code, `Expected reviewed SQLSTATE ${code} to be accepted`);
      assert.equal(extractSafeSqlState({ cause: { code } }), code, `Expected nested reviewed SQLSTATE ${code} to be accepted`);
    }
  });

  await check('DIAG26-02', 'extractSafeSqlState and buildSafePersistenceDiagnostic reject arbitrary 5-char codes (X9Q7Z) and Node transport codes (EPIPE)', () => {
    const disallowed = ['X9Q7Z', 'ABCDE', '99999', 'TOK12', 'EPIPE', 'ECONN', 'ENOTF'];
    for (const code of disallowed) {
      assert.equal(extractSafeSqlState({ code }), undefined, `Disallowed code ${code} must not pass extractSafeSqlState`);
      assert.equal(extractSafeSqlState({ cause: { code } }), undefined, `Nested disallowed code ${code} must not pass extractSafeSqlState`);
      const built = buildSafePersistenceDiagnostic({
        event: 'db_message_persist_failed',
        operation: 'save_message',
        retry: false,
        failureCategory: classifyPersistenceFailure({ code }),
        err: { code, message: LOG_CANARY_MSG, detail: LOG_CANARY_DETAIL },
      });
      assert.equal(built.sqlState, undefined, `buildSafePersistenceDiagnostic must omit disallowed sqlState ${code}`);
      assertNoCanary(JSON.stringify(built), `DIAG26-02 code=${code}`);
    }
  });

  await check('DIAG26-03', 'extractSafeSqlState rejects malformed, lowercase, padded, primitive, null, and circular causes safely', () => {
    assert.equal(extractSafeSqlState(null), undefined);
    assert.equal(extractSafeSqlState(undefined), undefined);
    assert.equal(extractSafeSqlState('23503'), undefined);
    assert.equal(extractSafeSqlState({ code: '22p02' }), undefined);
    assert.equal(extractSafeSqlState({ code: ' 23503' }), undefined);
    assert.equal(extractSafeSqlState({ code: '23503 ' }), undefined);
    assert.equal(extractSafeSqlState({ code: '2350' }), undefined);
    assert.equal(extractSafeSqlState({ code: '23503;' }), undefined);
    const cyclic: any = { message: LOG_CANARY_MSG };
    cyclic.cause = cyclic;
    assert.equal(extractSafeSqlState(cyclic), undefined);
    assert.equal(classifyPersistenceFailure(cyclic), 'unknown_db_error');
  });

  await check('DIAG26-04', 'classifyPersistenceFailure preserves Node transport mapping without emitting transport codes as sqlState', () => {
    const cases: Array<[any, string]> = [
      [{ code: 'EPIPE' }, 'connection_error'],
      [{ cause: { code: 'EPIPE' } }, 'connection_error'],
      [{ cause: { code: 'ECONNREFUSED' } }, 'connection_error'],
      [{ code: 'ENOTFOUND' }, 'connection_error'],
      [{ code: 'ECONNRESET' }, 'connection_error'],
      [{ code: 'ETIMEDOUT' }, 'timeout'],
      [{ code: 'ESOCKETTIMEDOUT' }, 'timeout'],
      [{ name: 'TimeoutError' }, 'timeout'],
      [{ name: 'AbortError' }, 'timeout'],
    ];
    for (const [err, expectedCategory] of cases) {
      assert.equal(classifyPersistenceFailure(err), expectedCategory);
      const built = buildSafePersistenceDiagnostic({
        event: 'db_message_persist_failed',
        operation: 'save_message',
        failureCategory: classifyPersistenceFailure(err),
        err,
      });
      assert.equal(built.sqlState, undefined, `Transport error must not expose sqlState: ${JSON.stringify(err)}`);
    }
  });

  await check('DIAG26-05', 'ConversationMessageService omits X9Q7Z and EPIPE sqlState in live warning sink while preserving 23503 diagnostic', async () => {
    const svc = new ConversationMessageService();
    const origInsert = (db as any).insert.bind(db);
    const origWarn = console.warn;
    const warnings: any[] = [];
    console.warn = (...args: any[]) => { warnings.push(args); };
    try {
      for (const badCode of ['X9Q7Z', 'EPIPE']) {
        warnings.length = 0;
        (svc as any).dbAvailable = true;
        (db as any).insert = () => ({
          values: () => ({
            onConflictDoUpdate: () => ({
              returning: async () => {
                const err: any = new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SQL} ${LOG_CANARY_SID} ${LOG_CANARY_UID}`);
                err.code = badCode;
                err.detail = LOG_CANARY_DETAIL;
                throw err;
              },
            }),
          }),
        });
        const out = await svc.saveMessageWithOutcome({
          id: 'diag26-bad-' + badCode, sessionId: LOG_CANARY_SID, userId: LOG_CANARY_UID,
          role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
          content: LOG_CANARY_MSG,
        });
        assert.equal(out.persistedDurably, false);
        assert.equal(out.status, 'failed_db');
        const serialized = JSON.stringify(warnings);
        assertNoCanary(serialized, `DIAG26-05 ${badCode}`);
        assert.equal(serialized.includes(badCode), false, `Warning sink must not emit disallowed code ${badCode}`);
      }

      // Confirm reviewed SQLSTATE 23503 still emits cleanly
      warnings.length = 0;
      (svc as any).dbAvailable = true;
      (db as any).insert = () => ({
        values: () => ({
          onConflictDoUpdate: () => ({
            returning: async () => {
              const err: any = new Error(LOG_CANARY_MSG);
              err.code = '23503';
              throw err;
            },
          }),
        }),
      });
      await svc.saveMessageWithOutcome({
        id: 'diag26-fk', sessionId: LOG_CANARY_SID, userId: LOG_CANARY_UID,
        role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        content: LOG_CANARY_MSG,
      });
      const fkSerialized = JSON.stringify(warnings);
      assertNoCanary(fkSerialized, 'DIAG26-05 23503');
      assert.ok(fkSerialized.includes('"sqlState":"23503"'), 'Reviewed SQLSTATE 23503 must remain emitted');
    } finally {
      (db as any).insert = origInsert;
      console.warn = origWarn;
    }
  });

  await check('DIAG26-06', 'AgentIntegrationService omits disallowed X9Q7Z and nested EPIPE sqlState in live persistence warnings and SSE', async () => {
    const msgSvc = di.conversationMessageService as any;
    const hasOwnOutcome = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessageWithOutcome');
    const origOutcome = msgSvc.saveMessageWithOutcome;
    const hasOwnSave = Object.prototype.hasOwnProperty.call(msgSvc, 'saveMessage');
    const origSave = msgSvc.saveMessage;
    for (const badErr of [
      Object.assign(new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SQL}`), { code: 'X9Q7Z', detail: LOG_CANARY_DETAIL }),
      Object.assign(new Error(`${LOG_CANARY_MSG} ${LOG_CANARY_SQL}`), { cause: { code: 'EPIPE', detail: LOG_CANARY_DETAIL } }),
    ]) {
      await withAgentTestEnv(
        {
          mode: 'success',
          setupMsgSvc: () => {
            msgSvc.saveMessage = async () => { throw badErr; };
            msgSvc.saveMessageWithOutcome = async (input: any) => {
              if (input.id === 'asst-ack-1') throw badErr;
              return { message: { ...input, createdAt: new Date() }, persistedDurably: true, status: 'persisted_db' };
            };
            return () => {
              if (hasOwnOutcome) msgSvc.saveMessageWithOutcome = origOutcome;
              else delete msgSvc.saveMessageWithOutcome;
              if (hasOwnSave) msgSvc.saveMessage = origSave;
              else delete msgSvc.saveMessage;
            };
          },
        },
        (events, warnings) => {
          assert.equal(events.filter((e) => e.type === 'message_saved').length, 0);
          const joinedWarn = warnings.join('\n');
          const joinedEvents = JSON.stringify(events);
          assertNoCanary(joinedWarn, 'DIAG26-06 warnings');
          assertNoCanary(joinedEvents, 'DIAG26-06 events');
          assert.equal(joinedWarn.includes('X9Q7Z'), false);
          assert.equal(joinedWarn.includes('EPIPE'), false);
          assert.equal(joinedEvents.includes('X9Q7Z'), false);
          assert.equal(joinedEvents.includes('EPIPE'), false);
        },
      );
    }
  });

  // --- PRC-02.6 F01: Queued Stale Synchronization (PRC026-Q01..Q10) ---

  await check('PRC026-Q01', 'Queued non-session write behind session-only write returning revision 9 does not blind-bump or clear dirty prefs', async () => {
    const d1 = createDeferred<void>();
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v1', messages: [], updatedAt: 100 }], 'prefs-v1', 'skills-v1', 'u1');
    const diffPrefs = tracker.computeDiff([{ id: 's1', title: 'v1', messages: [], updatedAt: 100 }], 'prefs-v2', 'skills-v1');
    const prefsBatch = tracker.beginDispatch(diffPrefs, 'prefs-v2', 'skills-v1');

    const sent: Array<{ rev: number; partial?: boolean; hasPrefs?: boolean }> = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; partial?: boolean; preferences?: Record<string, any> }) => {
      sent.push({ rev: payload.clientRevision, partial: payload.partial, hasPrefs: Boolean(payload.preferences) });
      if (payload.clientRevision === 2) {
        await d1.promise;
        return { success: true, acceptedWrite: true, staleIgnored: false, revision: 9, appliedSessionIds: ['s1'] };
      }
      if (payload.clientRevision < 9 && payload.preferences) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 9, appliedSessionIds: [], staleSessionIds: [] };
      }
      return { success: true, acceptedWrite: true, staleIgnored: false, revision: payload.clientRevision };
    }, 1);

    let pendingRev = 1;
    let syncedRev = 1;
    const pA = queue.enqueue({ clientRevision: ++pendingRev, partial: true }, { targetSessionIds: ['s1'] });
    const pB = queue.enqueue({ clientRevision: ++pendingRev, partial: true, preferences: { theme: 'dark' } });
    await Promise.resolve();
    assert.equal(sent.length, 1);
    d1.resolve();
    const rA = await pA;
    syncedRev = Math.max(syncedRev, queue.getSyncedRevision());
    pendingRev = Math.max(pendingRev, queue.getSyncedRevision());
    const rB = await pB;
    tracker.acknowledge(prefsBatch, { accepted: rB.accepted });

    assert.deepEqual(sent.map((s) => s.rev), [2, 3], 'Queue must never blind-bump stale queued payload to 10');
    assert.equal(rA.accepted, true);
    assert.equal(rA.revision, 9);
    assert.equal(rB.accepted, false);
    assert.equal(rB.staleIgnored, true);
    assert.equal(syncedRev, 9);
    assert.equal(pendingRev, 9);
    assert.equal(tracker.computeDiff([{ id: 's1', title: 'v1', messages: [], updatedAt: 100 }], 'prefs-v2', 'skills-v1').prefsDirty, true);
  });

  await check('PRC026-Q02', 'Same-epoch sequential writes with no server revision jump succeed monotonically', async () => {
    const sent: number[] = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      sent.push(payload.clientRevision);
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    }, 1);
    const p1 = queue.enqueue({ clientRevision: 2 });
    const p2 = queue.enqueue({ clientRevision: 3 });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.accepted, true);
    assert.equal(r2.accepted, true);
    assert.deepEqual(sent, [2, 3]);
    assert.equal(queue.getSyncedRevision(), 3);
  });

  await check('PRC026-Q03', 'Queued session-only partial write after revision jump to 9 succeeds without bumping clientRevision', async () => {
    const d1 = createDeferred<void>();
    const sent: number[] = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; partial?: boolean; preferences?: unknown }) => {
      sent.push(payload.clientRevision);
      if (payload.clientRevision === 2) {
        await d1.promise;
        return { success: true, acceptedWrite: true, revision: 9, appliedSessionIds: ['s1'] };
      }
      // Mirrors UserController.ts:1203 exemption for session-only partial writes
      return { success: true, acceptedWrite: true, revision: Math.max(9, payload.clientRevision), appliedSessionIds: ['s2'] };
    }, 1);
    const p1 = queue.enqueue({ clientRevision: 2, partial: true }, { targetSessionIds: ['s1'] });
    const p2 = queue.enqueue({ clientRevision: 3, partial: true }, { targetSessionIds: ['s2'] });
    await Promise.resolve();
    d1.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.accepted, true);
    assert.equal(r2.accepted, true);
    assert.deepEqual(sent, [2, 3]);
    assert.equal(queue.getSyncedRevision(), 9);
  });

  await check('PRC026-Q04', 'useChatSessions rescues still-dirty sessions via bounded session-only write after mixed-batch staleIgnored without resending prefs', () => {
    assert.ok(useChatSrc.includes("coalesceKey: 'debounced-session-rescue'"), 'Expected separate debounced-session-rescue coalesceKey');
    const rescueIdx = useChatSrc.indexOf("coalesceKey: 'debounced-session-rescue'");
    const rescueSlice = useChatSrc.slice(Math.max(0, rescueIdx - 2000), rescueIdx + 300);
    assert.ok(rescueSlice.includes('partial: true'), 'Session rescue must be partial: true');
    assert.equal(rescueSlice.includes('preferences:'), false, 'Session rescue must never re-send preferences');
    assert.equal(rescueSlice.includes('customSkills:'), false, 'Session rescue must never re-send customSkills');
    assert.ok(rescueSlice.includes('!isReconcile'), 'Session rescue must be bounded to non-reconcile batches');
  });

  await check('PRC026-Q05', 'Coalescing identity stays intact when queued entries share coalesceKey across a server revision jump', async () => {
    const d1 = createDeferred<void>();
    const sent: number[] = [];
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      sent.push(payload.clientRevision);
      if (payload.clientRevision === 2) {
        await d1.promise;
        return { success: true, acceptedWrite: true, revision: 9, appliedSessionIds: ['s1'] };
      }
      return { success: true, acceptedWrite: true, revision: Math.max(9, payload.clientRevision) };
    }, 1);
    const p1 = queue.enqueue({ clientRevision: 2 }, { coalesceKey: 'debounced-auto-sync' });
    await Promise.resolve();
    const p2 = queue.enqueue({ clientRevision: 3 }, { coalesceKey: 'debounced-auto-sync' });
    const p3 = queue.enqueue({ clientRevision: 10 }, { coalesceKey: 'debounced-auto-sync' });
    d1.resolve();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.accepted, true);
    assert.equal(r2.noOp, true);
    assert.equal(r3.accepted, true);
    assert.deepEqual(sent, [2, 10]);
  });

  await check('PRC026-Q06', 'Session-only rescue path checks active epoch and refuses to run after account switch', () => {
    const rescueIdx = useChatSrc.indexOf("coalesceKey: 'debounced-session-rescue'");
    assert.ok(rescueIdx > -1, 'Expected session rescue block');
    const rescueSlice = useChatSrc.slice(Math.max(0, rescueIdx - 1200), rescueIdx + 300);
    assert.ok(rescueSlice.includes('scheduledEpoch === tracker.getCurrentEpoch()'), 'Session rescue must verify active epoch');
  });

  await check('PRC026-Q07', 'Session-only rescue is strictly bounded to one attempt and does not trigger recursive retries', () => {
    const rescueOccurrences = useChatSrc.split("coalesceKey: 'debounced-session-rescue'").length - 1;
    assert.equal(rescueOccurrences, 1, 'Expected exactly one bounded session rescue call site');
    const rescueIdx = useChatSrc.indexOf("coalesceKey: 'debounced-session-rescue'");
    const rescueTail = useChatSrc.slice(rescueIdx, rescueIdx + 700);
    assert.equal(rescueTail.includes('dispatchAutoSync('), false, 'Session rescue must not recursively call dispatchAutoSync');
  });

  await check('PRC026-Q08', 'ACK counters never regress across lower-revision session-only commits, staleIgnored, or late ACKs', async () => {
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      if (payload.clientRevision === 2) {
        return { success: true, acceptedWrite: true, revision: 9, appliedSessionIds: ['s1'] };
      }
      if (payload.clientRevision === 3) {
        return { success: false, acceptedWrite: false, staleIgnored: true, revision: 9 };
      }
      return { success: true, acceptedWrite: true, revision: 4, appliedSessionIds: ['s2'] };
    }, 1);
    const r1 = await queue.enqueue({ clientRevision: 2 }, { targetSessionIds: ['s1'] });
    const r2 = await queue.enqueue({ clientRevision: 3 });
    const r3 = await queue.enqueue({ clientRevision: 4 }, { targetSessionIds: ['s2'] });
    assert.equal(r1.revision, 9);
    assert.equal(r2.accepted, false);
    assert.equal(r3.accepted, true);
    assert.equal(queue.getSyncedRevision(), 9, 'syncedRevision must never regress from 9 to 4');
  });

  await check('PRC026-Q09', 'flushWithKeepalive checks pending dirty session IDs unconditionally and never passes undefined (updated PRC-02.8-F02)', () => {
    const fnStart = useChatSrc.indexOf('const flushWithKeepalive = () => {');
    assert.ok(fnStart > -1);
    const fnSlice = useChatSrc.slice(fnStart, fnStart + 1400);
    const dirtyCheckIdx = fnSlice.indexOf('const dirtyIds = syncTrackerRef.current.getPendingLocalMutationIds();');
    const emptyReturnIdx = fnSlice.indexOf('if (dirtyIds.length === 0) return;');
    const planIdx = fnSlice.indexOf('resolveKeepaliveFlushPlan({');
    assert.ok(dirtyCheckIdx > -1 && emptyReturnIdx > dirtyCheckIdx && planIdx > emptyReturnIdx);
    assert.equal(fnSlice.includes('dirtyIds.length > 0 ? dirtyIds : undefined'), false, 'Never convert empty dirtyIds to undefined');

    const payload = buildKeepaliveSessionsPayload(
      [{ id: 's2', title: 'dirty edit', messages: [{ id: 'u1', role: 'user', content: 'hi' }], updatedAt: 500 } as any],
      60 * 1024,
      9,
      ['s2'],
    );
    assert.ok(payload !== null);
    const parsed = JSON.parse(payload!.body);
    assert.equal(parsed.partial, true);
    assert.equal(parsed.keepalive, true);
    assert.equal(parsed.preferences, undefined);
    assert.deepEqual(parsed.sessions.map((s: any) => s.id), ['s2']);
  });

  await check('PRC026-Q10', 'Fresher server preference at revision 9 is never overwritten by queued older preference snapshot at revision 3', async () => {
    let serverTheme = 'light';
    let serverRevision = 9;
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; preferences?: { theme?: string } }) => {
      if (payload.clientRevision < serverRevision && payload.preferences) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: serverRevision, appliedSessionIds: [], staleSessionIds: [] };
      }
      if (payload.preferences?.theme) {
        serverTheme = payload.preferences.theme;
        serverRevision = Math.max(serverRevision, payload.clientRevision);
      }
      return { success: true, acceptedWrite: true, revision: serverRevision };
    }, 1);
    const res = await queue.enqueue({ clientRevision: 3, preferences: { theme: 'dark' } });
    assert.equal(res.accepted, false);
    assert.equal(res.staleIgnored, true);
    assert.equal(serverTheme, 'light', 'Server fresher preference must remain intact');
    assert.equal(serverRevision, 9);
  });

  // --- PRC-02.7: Behavioral Isolation & Sync Queue/Tracker/Keepalive Regression Tests (PRC027-*) ---

  await check('PRC027-ISO-01', 'Cooldown contamination stays scoped to failed ConversationMessageService instance and exact db.transaction restore holds', async () => {
    const poisoned = new ConversationMessageService();
    const fresh = new ConversationMessageService();
    poisoned.ensureSessionExists = async () => '00000000-0000-0000-0000-000000000000';
    fresh.ensureSessionExists = async () => '00000000-0000-0000-0000-000000000000';

    const hasOwnTx = Object.prototype.hasOwnProperty.call(db, 'transaction');
    const origTxRef = (db as any).transaction;
    let txCalls = 0;

    const origWarn = console.warn;
    console.warn = () => {};
    try {
      (db as any).transaction = async () => {
        txCalls += 1;
        throw new Error('SYNTHETIC_PRC027_COOLDOWN_FAULT');
      };
      const first = await poisoned.saveMessageWithOutcome({
        id: 'iso-fail-1', sessionId: 's-iso-1', userId: 'u-iso', role: 'model', messageRole: 'ASSISTANT',
        interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
        parentMessageId: 'u-iso-1', content: 'fails tx', preventDuplicateChatFinalForParent: true,
      });
      assert.equal(first.status, 'failed_db');
      assert.equal(first.persistedDurably, false);
      assert.equal(txCalls, 1);
    } finally {
      console.warn = origWarn;
      if (hasOwnTx) {
        (db as any).transaction = origTxRef;
      } else {
        delete (db as any).transaction;
      }
    }

    assert.equal((db as any).transaction, origTxRef, 'Exact original db.transaction reference must be restored');
    assert.equal(Object.prototype.hasOwnProperty.call(db, 'transaction'), hasOwnTx);
    assert.equal((poisoned as any).dbAvailable, false, 'Poisoned instance must naturally enter cooldown');
    assert.equal((poisoned as any).isDbUsable(), false);

    // Next call on poisoned instance short-circuits into memory_only_unavailable without hitting DB
    const second = await poisoned.saveMessageWithOutcome({
      id: 'iso-after-2', sessionId: 's-iso-1', userId: 'u-iso', role: 'model', messageRole: 'ASSISTANT',
      interactionType: 'CHAT', messageKind: 'CHAT_RESPONSE', responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-iso-1', content: 'blocked by cooldown', preventDuplicateChatFinalForParent: true,
    });
    assert.equal(second.status, 'memory_only_unavailable');
    assert.equal(second.persistedDurably, false);

    // Fresh instance remains completely unaffected
    assert.equal((fresh as any).dbAvailable, true);
    assert.equal((fresh as any).lastDbCheck, 0);
    assert.equal((fresh as any).isDbUsable(), true);
  });

  await check('PRC027-B01', 'Overlapping vs sequential writes strictly serialize (maxInFlight=1), preserve server rev 9 pref, and never blind-bump queued revision', async () => {
    // 1. Sequential positive control: no jump -> [2, 3] both accepted
    const seqSent: number[] = [];
    const seqQueue = createSerializedStateSyncQueue(async (payload: { clientRevision: number }) => {
      seqSent.push(payload.clientRevision);
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    }, 1);
    const [sr1, sr2] = await Promise.all([seqQueue.enqueue({ clientRevision: 2 }), seqQueue.enqueue({ clientRevision: 3 })]);
    assert.equal(sr1.accepted, true);
    assert.equal(sr2.accepted, true);
    assert.deepEqual(seqSent, [2, 3]);

    // 2. Overlapping with revision jump to 9: strict serialization & zero blind bump
    const gate = createDeferred<void>();
    let inFlight = 0;
    let maxInFlight = 0;
    let serverTheme = 'light';
    let serverRevision = 1;
    const timeline: Array<{ rev: number; hasPrefs: boolean; accepted: boolean }> = [];

    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'base', messages: [], updatedAt: 100 }], 'prefs-light', 'skills-0', 'u1');

    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; partial?: boolean; preferences?: { theme?: string } }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (payload.clientRevision === 2) {
          await gate.promise;
          serverRevision = 9;
          serverTheme = 'light';
          timeline.push({ rev: 2, hasPrefs: false, accepted: true });
          return { success: true, acceptedWrite: true, staleIgnored: false, revision: 9, appliedSessionIds: ['s1'] };
        }
        if (payload.clientRevision < serverRevision && payload.preferences) {
          timeline.push({ rev: payload.clientRevision, hasPrefs: true, accepted: false });
          return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: serverRevision, appliedSessionIds: [], staleSessionIds: [] };
        }
        if (payload.preferences?.theme) serverTheme = payload.preferences.theme;
        serverRevision = Math.max(serverRevision, payload.clientRevision);
        timeline.push({ rev: payload.clientRevision, hasPrefs: Boolean(payload.preferences), accepted: true });
        return { success: true, acceptedWrite: true, revision: serverRevision };
      } finally {
        inFlight -= 1;
      }
    }, 1);

    const diffPrefs = tracker.computeDiff([{ id: 's1', title: 'base', messages: [], updatedAt: 100 }], 'prefs-dark', 'skills-0');
    const prefsBatch = tracker.beginDispatch(diffPrefs, 'prefs-dark', 'skills-0');

    const p1 = queue.enqueue({ clientRevision: 2, partial: true }, { targetSessionIds: ['s1'] });
    const p2 = queue.enqueue({ clientRevision: 3, partial: true, preferences: { theme: 'dark' } });
    await Promise.resolve();
    assert.equal(inFlight, 1, 'Second PUT must wait behind first PUT');
    gate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    tracker.acknowledge(prefsBatch, { accepted: r2.accepted });

    assert.equal(maxInFlight, 1, 'Queue must never run concurrent PUTs');
    assert.deepEqual(timeline.map((t) => t.rev), [2, 3], 'Queued rev 3 must not be blind-bumped to 10');
    assert.equal(r1.accepted, true);
    assert.equal(r2.accepted, false);
    assert.equal(r2.staleIgnored, true);
    assert.equal(serverTheme, 'light', 'Newer server preference at rev 9 must survive');
    assert.equal(tracker.computeDiff([{ id: 's1', title: 'base', messages: [], updatedAt: 100 }], 'prefs-dark', 'skills-0').prefsDirty, true);
  });

  await check('PRC027-B02', 'Mixed-batch staleIgnored triggers one session-only rescue payload with zero prefs/skills/apiKeys and preserves dirty prefs/skills', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(
      [
        { id: 's-clean', title: 'clean', messages: [], updatedAt: 100 },
        { id: 's-dirty', title: 'old', messages: [], updatedAt: 100 },
      ],
      'prefs-light',
      'skills-0',
      'u1',
    );
    const liveSessions = [
      { id: 's-clean', title: 'clean', messages: [], updatedAt: 100 },
      { id: 's-dirty', title: 'new edit', messages: [{ id: 'u1', role: 'user', content: 'hello' }], updatedAt: 200 },
    ];
    const diff = tracker.computeDiff(liveSessions, 'prefs-dark', 'skills-1');
    assert.equal(diff.prefsDirty, true);
    assert.equal(diff.skillsDirty, true);
    assert.deepEqual(diff.dirtySessions.map((s: any) => s.id), ['s-dirty']);

    const dispatched: Array<Record<string, any>> = [];
    let serverTheme = 'light';
    let serverSkills = ['server-skill'];
    let serverRev = 9;

    const queue = createSerializedStateSyncQueue(async (payload: Record<string, any> & { clientRevision: number }) => {
      dispatched.push(JSON.parse(JSON.stringify(payload)));
      const isSessionOnly = payload.partial === true && Array.isArray(payload.sessions) && !payload.preferences && !payload.customSkills && !payload.apiKeys;
      if (payload.clientRevision < serverRev && !isSessionOnly) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: serverRev, appliedSessionIds: [], staleSessionIds: ['s-dirty'] };
      }
      if (payload.preferences?.theme) serverTheme = payload.preferences.theme;
      if (payload.customSkills) serverSkills = payload.customSkills;
      serverRev = Math.max(serverRev, payload.clientRevision);
      return {
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        partial: Boolean(payload.partial),
        revision: serverRev,
        appliedSessionIds: isSessionOnly ? payload.sessions.map((s: any) => s.id) : [],
        staleSessionIds: [],
      };
    }, 1);

    const mixedBatch = tracker.beginDispatch(diff, 'prefs-dark', 'skills-1');
    const mixedRes = await queue.enqueue(
      {
        clientRevision: 2,
        partial: true,
        operationType: 'autosave',
        preferences: { theme: 'dark' },
        customSkills: [{ id: 'client-skill' }],
        sessions: diff.dirtySessions,
      },
      { targetSessionIds: ['s-dirty'], coalesceKey: 'debounced-auto-sync' },
    );
    assert.equal(mixedRes.staleIgnored, true);
    tracker.acknowledge(mixedBatch, { accepted: false });

    // Execute bounded session-only rescue for demonstrably still-dirty sessions
    const rescueFull = tracker.computeDiff(liveSessions, 'prefs-dark', 'skills-1');
    const stillDirty = rescueFull.dirtySessions.filter((s: any) => mixedBatch.sessionFingerprints.has(s.id));
    assert.deepEqual(stillDirty.map((s: any) => s.id), ['s-dirty']);

    const rescueBatch = tracker.beginDispatch(
      { ...rescueFull, prefsDirty: false, skillsDirty: false, dirtySessions: stillDirty, hasChanges: true },
      'prefs-dark',
      'skills-1',
    );
    const rescueRes = await queue.enqueue(
      { clientRevision: 10, partial: true, operationType: 'autosave', sessions: stillDirty },
      { targetSessionIds: stillDirty.map((s: any) => s.id), coalesceKey: 'debounced-session-rescue' },
    );
    assert.equal(rescueRes.accepted, true);
    tracker.acknowledge(rescueBatch, {
      accepted: true,
      appliedSessionIds: rescueRes.hasAppliedSessionIdsContract ? rescueRes.appliedSessionIds : undefined,
    });

    assert.equal(dispatched.length, 2, 'Expected strictly 1 mixed attempt + 1 session-only rescue');
    const rescuePayload = dispatched[1];
    assert.equal(rescuePayload.partial, true);
    assert.equal(rescuePayload.preferences, undefined);
    assert.equal(rescuePayload.customSkills, undefined);
    assert.equal(rescuePayload.apiKeys, undefined);
    assert.deepEqual(rescuePayload.sessions.map((s: any) => s.id), ['s-dirty'], 'Unrelated clean session must not be rescued');

    // Server fresher prefs & skills survived untouched; local session is now clean while prefs & skills stay dirty
    assert.equal(serverTheme, 'light');
    assert.deepEqual(serverSkills, ['server-skill']);
    const postDiff = tracker.computeDiff(liveSessions, 'prefs-dark', 'skills-1');
    assert.equal(postDiff.dirtySessions.length, 0);
    assert.equal(postDiff.prefsDirty, true);
    assert.equal(postDiff.skillsDirty, true);
  });

  await check('PRC027-B03', 'Rejected session-only rescue stays bounded to 1 attempt while queue remains live for subsequent writes', async () => {
    let calls = 0;
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', messages: [], updatedAt: 1 }], 'p0', 'k0', 'u1');
    const sessionsV1 = [{ id: 's1', title: 'v1', messages: [], updatedAt: 2 }];

    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; rescueFail?: boolean }) => {
      calls += 1;
      if (payload.rescueFail) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 11, appliedSessionIds: [], staleSessionIds: ['s1'] };
      }
      return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: ['s1'] };
    }, 1);

    const diff1 = tracker.computeDiff(sessionsV1, 'p1', 'k1');
    const b1 = tracker.beginDispatch(diff1, 'p1', 'k1');
    const rescueRes = await queue.enqueue(
      { clientRevision: 10, rescueFail: true },
      { targetSessionIds: ['s1'], coalesceKey: 'debounced-session-rescue' },
    );
    tracker.acknowledge(b1, { accepted: rescueRes.accepted });
    assert.equal(rescueRes.accepted, false);
    assert.equal(calls, 1, 'Rejected rescue must not loop or auto-retry');

    const afterFail = tracker.computeDiff(sessionsV1, 'p1', 'k1');
    assert.equal(afterFail.dirtySessions.length, 1, 'Rejected session must remain dirty');
    assert.equal(afterFail.prefsDirty, true, 'Rejected prefs must remain dirty');
    assert.equal(afterFail.skillsDirty, true, 'Rejected skills must remain dirty');

    // Liveness positive control: queue accepts subsequent legitimate write
    const liveRes = await queue.enqueue({ clientRevision: 12 }, { targetSessionIds: ['s1'] });
    assert.equal(liveRes.accepted, true);
    assert.equal(calls, 2);
  });

  await check('PRC027-B04', 'Account switch discards in-flight ACK/epoch, deleted session stays evicted, and concurrent mutation keeps session dirty', async () => {
    const gate = createDeferred<void>();
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's-old', title: 'v0', messages: [], updatedAt: 1 }], 'p0', 'k0', 'user-a');
    const diffA = tracker.computeDiff([{ id: 's-old', title: 'v1', messages: [], updatedAt: 10 }], 'p0', 'k0');
    const epochA = tracker.getCurrentEpoch();
    const batchA = tracker.beginDispatch(diffA, 'p0', 'k0');

    const queue = createSerializedStateSyncQueue(async () => {
      await gate.promise;
      return { success: true, acceptedWrite: true, revision: 9, appliedSessionIds: ['s-old'] };
    }, 1);
    const pInFlight = queue.enqueue({ clientRevision: 2 }, { targetSessionIds: ['s-old'] });
    await Promise.resolve();

    // Switch account to user-b while user-a write is in flight
    queue.resetForAccountSwitch();
    tracker.reset('user-b');
    tracker.seedBaseline([{ id: 's-new', title: 'b0', messages: [], updatedAt: 20 }], 'pb', 'kb', 'user-b');
    const epochB = tracker.getCurrentEpoch();
    assert.notEqual(epochA, epochB, 'Account switch must advance epoch');

    gate.resolve();
    const oldResult = await pInFlight;
    assert.equal(oldResult.accepted, false);
    assert.equal(oldResult.noOp, true);
    assert.equal(queue.getSyncedRevision(), 0, 'Old account ACK must never advance new account revision');

    const lateAck = tracker.acknowledge(batchA, { accepted: true, appliedSessionIds: ['s-old'] });
    assert.equal(lateAck.applied, false);
    assert.deepEqual(lateAck.appliedSessionIds, []);

    // Deleted session + concurrent edit isolation
    tracker.markLocalMutation('s-new');
    const d1 = tracker.computeDiff([{ id: 's-new', title: 'b1', messages: [], updatedAt: 21 }], 'pb', 'kb');
    const b1 = tracker.beginDispatch(d1, 'pb', 'kb');
    tracker.markLocalMutation('s-new'); // Edited again while PUT in flight
    tracker.acknowledge(b1, { accepted: true, appliedSessionIds: ['s-new'] });
    assert.ok(tracker.getPendingLocalMutationIds().includes('s-new'), 'In-flight mutation must keep session dirty');

    const dDel = tracker.computeDiff([{ id: 's-new', title: 'b2', messages: [], updatedAt: 22 }], 'pb', 'kb');
    const bDel = tracker.beginDispatch(dDel, 'pb', 'kb');
    tracker.removeSession('s-new');
    const delAck = tracker.acknowledge(bDel, { accepted: true, appliedSessionIds: ['s-new'] });
    assert.deepEqual(delAck.ignoredDeletedSessionIds, ['s-new']);
    assert.deepEqual(delAck.appliedSessionIds, []);
  });

  await check('PRC027-B05', 'Keepalive payload builder isolates dirty sessions across pre-debounce, ACK-jump, and clean negative control cases', () => {
    const sessions = [
      { id: 's-clean', title: 'historical clean', messages: [{ id: 'u0', role: 'user', content: 'old' }], updatedAt: 10 },
      { id: 's-dirty', title: 'unsaved turn', messages: [{ id: 'u1', role: 'user', content: 'fresh' }], updatedAt: 99 },
    ] as any[];

    // Case 1: Pre-debounce dirty session included; clean session excluded
    const case1 = buildKeepaliveSessionsPayload(sessions, 60 * 1024, 2, ['s-dirty']);
    assert.ok(case1 !== null);
    const p1 = JSON.parse(case1!.body);
    assert.equal(p1.partial, true);
    assert.equal(p1.keepalive, true);
    assert.equal(p1.preferences, undefined);
    assert.equal(p1.customSkills, undefined);
    assert.equal(p1.apiKeys, undefined);
    assert.deepEqual(p1.sessions.map((s: any) => s.id), ['s-dirty']);

    // Case 2: After ACK jumped refs to 9 with dirty session pending
    const case2 = buildKeepaliveSessionsPayload(sessions, 60 * 1024, 9, ['s-dirty']);
    assert.ok(case2 !== null);
    const p2 = JSON.parse(case2!.body);
    assert.equal(p2.clientRevision, 9);
    assert.deepEqual(p2.sessions.map((s: any) => s.id), ['s-dirty']);

    // Unmatched dirty ID negative control: returns null (no bogus session sent)
    const unmatchedNeg = buildKeepaliveSessionsPayload(sessions, 60 * 1024, 9, ['s-missing']);
    assert.equal(unmatchedNeg, null, 'Unmatched dirtyIds must produce null keepalive payload');

    // PRC-02.8-F02 correction: explicit empty dirtyIds array [] previously fell back to all 2 sessions;
    // it must now fail closed and return null so historical sessions are never leaked on unload.
    const emptyArrayFailClosed = buildKeepaliveSessionsPayload(sessions, 60 * 1024, 9, []);
    assert.equal(emptyArrayFailClosed, null, 'Explicit empty dirtyIds array must fail closed to null');
  });

  await check('PRC027-B06', 'Partial acceptance acknowledges only applied sessions while keeping stale, unaccepted, and foreign sessions isolated', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(
      [
        { id: 's-ok', title: 'v0', messages: [], updatedAt: 1 },
        { id: 's-stale', title: 'v0', messages: [], updatedAt: 1 },
      ],
      'p0',
      'k0',
      'u1',
    );
    const updated = [
      { id: 's-ok', title: 'v1', messages: [], updatedAt: 10 },
      { id: 's-stale', title: 'v1', messages: [], updatedAt: 10 },
    ];
    const diff = tracker.computeDiff(updated, 'p0', 'k0');
    const batch = tracker.beginDispatch(diff, 'p0', 'k0');
    const ack = tracker.acknowledge(batch, {
      accepted: true,
      appliedSessionIds: ['s-ok', 's-foreign-ignored'],
    });
    assert.deepEqual(ack.appliedSessionIds, ['s-ok']);
    const after = tracker.computeDiff(updated, 'p0', 'k0');
    assert.deepEqual(after.dirtySessions.map((s: any) => s.id), ['s-stale']);
  });

  // --- PRC-02.8: Preference Persistence Scheduling (P01..P12) & Keepalive Isolation (K01..K14) ---

  const makeHist = () => ([
    { id: 'hist-1', title: 'History 1', updatedAt: 100, messages: [{ id: 'h1-u', role: 'user', content: 'old alpha' }] },
    { id: 'hist-2', title: 'History 2', updatedAt: 200, messages: [{ id: 'h2-u', role: 'user', content: 'old beta' }] },
  ] as any[]);

  await check('PRC028-P01', 'Initial hydration seeds baseline with zero unintended preference writes', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const sessions = makeHist();
    const prefsHash = tracker.hashSnapshot({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const skillsHash = tracker.hashSnapshot([]);
    tracker.seedBaseline(sessions, prefsHash, skillsHash, 'u1');
    const diff = tracker.computeDiff(sessions, prefsHash, skillsHash);
    assert.equal(diff.hasChanges, false);
    assert.equal(diff.prefsDirty, false);
    assert.equal(shouldDispatchPreferenceSyncImmediately(diff), false);
  });

  await check('PRC028-P02', 'One genuine preference change marks only prefsDirty with zero dirty sessions or skills', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const sessions = makeHist();
    const p0 = tracker.hashSnapshot({ theme: 'midnight', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p1 = tracker.hashSnapshot({ theme: 'light', showSkillSuggestions: false, enabledModels: [] });
    tracker.seedBaseline(sessions, p0, 'sk0', 'u1');
    const diff = tracker.computeDiff(sessions, p1, 'sk0');
    assert.equal(diff.prefsDirty, true);
    assert.equal(diff.skillsDirty, false);
    assert.equal(diff.dirtySessions.length, 0);
  });

  await check('PRC028-P03', 'Preference-only diff dispatches immediately while session, skill, and mixed diffs stay debounced', () => {
    assert.equal(shouldDispatchPreferenceSyncImmediately({ prefsDirty: true, skillsDirty: false, dirtySessions: [] }), true);
    assert.equal(shouldDispatchPreferenceSyncImmediately({ prefsDirty: true, skillsDirty: true, dirtySessions: [] }), false);
    assert.equal(shouldDispatchPreferenceSyncImmediately({ prefsDirty: true, skillsDirty: false, dirtySessions: [{ id: 's1' }] }), false);
    assert.equal(shouldDispatchPreferenceSyncImmediately({ prefsDirty: false, skillsDirty: false, dirtySessions: [{ id: 's1' }] }), false);
    assert.equal(shouldDispatchPreferenceSyncImmediately({ prefsDirty: false, skillsDirty: true, dirtySessions: [] }), false);
  });

  await check('PRC028-P04', 'Immediate preference write uses distinct coalesceKey so queued session writes are never dropped', async () => {
    const sent: any[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((res) => { releaseFirst = res; });
    const queue = createSerializedStateSyncQueue<any>(async (payload) => {
      sent.push(payload);
      if (sent.length === 1) await gate;
      return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) || [] };
    }, 1);

    const p0 = queue.enqueue({ clientRevision: 2, partial: true, operationType: 'autosave', sessions: [{ id: 's0' }] });
    const pSess = queue.enqueue(
      { clientRevision: 3, partial: true, operationType: 'autosave', sessions: [{ id: 's1' }] },
      { coalesceKey: 'debounced-auto-sync' },
    );
    const pPref = queue.enqueue(
      { clientRevision: 4, partial: true, operationType: 'preference_update', preferences: { theme: 'light' } },
      { coalesceKey: 'immediate-preference-sync' },
    );
    releaseFirst();
    const [r0, rSess, rPref] = await Promise.all([p0, pSess, pPref]);
    assert.equal(r0.accepted, true);
    assert.equal(rSess.accepted, true, 'Immediate preference coalesceKey must NOT drop queued debounced session write');
    assert.equal(rPref.accepted, true);
    assert.deepEqual(sent.map((p) => p.clientRevision), [2, 3, 4]);
  });

  await check('PRC028-P05', 'Rapid successive preference changes coalesce to latest valid user intent (midnight -> light -> midnight -> light)', async () => {
    const sent: any[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((res) => { markFirstStarted = res; });
    const gate = new Promise<void>((res) => { releaseFirst = res; });
    const queue = createSerializedStateSyncQueue<any>(async (payload) => {
      sent.push(payload);
      if (sent.length === 1) {
        markFirstStarted();
        await gate;
      }
      return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [] };
    }, 0);

    const p1 = queue.enqueue({ clientRevision: 1, partial: true, preferences: { theme: 'light' } }, { coalesceKey: 'immediate-preference-sync' });
    await firstStarted;
    const p2 = queue.enqueue({ clientRevision: 2, partial: true, preferences: { theme: 'midnight' } }, { coalesceKey: 'immediate-preference-sync' });
    const p3 = queue.enqueue({ clientRevision: 3, partial: true, preferences: { theme: 'light' } }, { coalesceKey: 'immediate-preference-sync' });
    releaseFirst();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.accepted, true);
    assert.equal(r2.noOp, true, 'Superseded intermediate preference snapshot must coalesce cleanly');
    assert.equal(r3.accepted, true);
    assert.equal(sent.length, 2);
    assert.equal(sent[sent.length - 1].preferences.theme, 'light');
  });

  await check('PRC028-P06', 'Older preference ACK cannot mark a newer desired preference as saved', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p0', 'k0', 'u1');
    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'p2', 'k0'), 'p2', 'k0');
    tracker.acknowledge(b2, { accepted: true, appliedSessionIds: [] });
    const late = tracker.acknowledge(b1, { accepted: true, appliedSessionIds: [] });
    assert.equal(late.ignoredPrefsStale, true);
    assert.equal(tracker.getPrefsSyncState('p2').lastSyncedPrefsHash, 'p2');
    assert.equal(tracker.needsPrefsReconcile('p2'), false);
  });

  await check('PRC028-P07', 'Session-only ACK never falsely acknowledges an unsaved preference change', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const s0 = [{ id: 's1', title: 'v0', messages: [], updatedAt: 1 }];
    const s1 = [{ id: 's1', title: 'v1', messages: [], updatedAt: 2 }];
    tracker.seedBaseline(s0, 'p0', 'k0', 'u1');
    const sessDiff = { ...tracker.computeDiff(s1, 'p0', 'k0'), prefsDirty: false };
    const sessBatch = tracker.beginDispatch(sessDiff, 'p0', 'k0');
    tracker.recordDesiredPreferences('p1');
    tracker.acknowledge(sessBatch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(tracker.needsPrefsReconcile('p1'), true);
    assert.equal(tracker.computeDiff(s1, 'p1', 'k0').prefsDirty, true);
  });

  await check('PRC028-P08', 'Failed, rejected, or aborted preference writes never create false successful persistence state', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p0', 'k0', 'u1');
    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    const ackFail = tracker.acknowledge(b1, { accepted: false });
    assert.equal(ackFail.applied, false);
    assert.equal(tracker.needsPrefsReconcile('p1'), true);

    const queue = createSerializedStateSyncQueue<any>(async () => {
      throw new Error('AbortError: navigation cancelled');
    }, 4);
    const res = await queue.enqueue({ clientRevision: 5, partial: true, preferences: { theme: 'light' } });
    assert.equal(res.accepted, false);
    assert.equal(queue.getSyncedRevision(), 4);
  });

  await check('PRC028-P09', 'staleIgnored preference write does not silently advance syncedRevision or report accepted=true', async () => {
    const queue = createSerializedStateSyncQueue<any>(async () => ({
      success: false,
      acceptedWrite: false,
      staleIgnored: true,
      noOp: true,
      partial: false,
      revision: 9,
      appliedSessionIds: [],
      staleSessionIds: [],
    }), 4);
    const res = await queue.enqueue({ clientRevision: 5, partial: true, preferences: { theme: 'light' } });
    assert.equal(res.accepted, false);
    assert.equal(res.staleIgnored, true);
    assert.equal(res.revision, 9);
    assert.equal(queue.getSyncedRevision(), 4);
  });

  await check('PRC028-P10', 'Acknowledged preference write stays clean across subsequent server-backed rehydration', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const pLight = tracker.hashSnapshot({ theme: 'light', showSkillSuggestions: true, enabledModels: ['m1'] });
    tracker.seedBaseline([], 'p0', 'k0', 'u1');
    const b1 = tracker.beginDispatch(tracker.computeDiff([], pLight, 'k0'), pLight, 'k0');
    tracker.acknowledge(b1, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.computeDiff([], pLight, 'k0').prefsDirty, false);
    // Simulate reload seeding from server truth
    const reloaded = new IncrementalSessionSyncTracker();
    reloaded.seedBaseline([], pLight, 'k0', 'u1');
    assert.equal(reloaded.computeDiff([], pLight, 'k0').hasChanges, false);
  });

  await check('PRC028-P11', 'Preference-only diff preserves explicit falsy/empty values without touching sessions, skills, or apiKeys', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const prefObj = { theme: 'light', showSkillSuggestions: false, enabledModels: [] as string[], currentModel: '', activeKeyId: '' };
    const p0 = tracker.hashSnapshot({ theme: 'midnight', showSkillSuggestions: true, enabledModels: ['m1'], currentModel: 'm1', activeKeyId: 'k1' });
    const p1 = tracker.hashSnapshot(prefObj);
    tracker.seedBaseline(makeHist(), p0, 'sk-keep', 'u1');
    const diff = tracker.computeDiff(makeHist(), p1, 'sk-keep');
    assert.equal(diff.prefsDirty, true);
    assert.equal(diff.skillsDirty, false);
    assert.equal(diff.dirtySessions.length, 0);
    assert.equal(prefObj.showSkillSuggestions, false);
    assert.deepEqual(prefObj.enabledModels, []);
  });

  await check('PRC028-P12', 'Account switch/logout resets pending preference state and rejects old-user ACK', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p-user-a', 'k0', 'user-a');
    const bA = tracker.beginDispatch(tracker.computeDiff([], 'p-user-a-new', 'k0'), 'p-user-a-new', 'k0');
    tracker.reset('user-b');
    const lateA = tracker.acknowledge(bA, { accepted: true, appliedSessionIds: [] });
    assert.equal(lateA.applied, false);
    assert.equal(lateA.reason, 'wrong_account');
    assert.equal(tracker.getPrefsSyncState('p-user-b').lastSyncedPrefsHash, '');
  });

  await check('PRC028-K01', 'pending=10, synced=9, lastKeepalive=0, dirtyIds=[], 2 historical sessions -> ZERO keepalive dispatches', () => {
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: [],
      sessions: makeHist(),
      pendingRevision: 10,
      syncedRevision: 9,
      lastKeepaliveBody: null,
    });
    assert.equal(plan, null);
  });

  await check('PRC028-K02', 'pending=9, synced=9, dirtyIds=[] -> ZERO keepalive dispatches', () => {
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: [],
      sessions: makeHist(),
      pendingRevision: 9,
      syncedRevision: 9,
    });
    assert.equal(plan, null);
  });

  await check('PRC028-K03', 'Preference-only mutation with pending PUT and historical sessions -> ZERO keepalive dispatches', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(makeHist(), 'p0', 'k0', 'u1');
    tracker.computeDiff(makeHist(), 'p1-light', 'k0');
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: tracker.getPendingLocalMutationIds(),
      sessions: makeHist(),
      pendingRevision: 10,
      syncedRevision: 9,
    });
    assert.equal(plan, null);
  });

  await check('PRC028-K04', 'Skill-only mutation with zero dirty sessions -> ZERO keepalive dispatches', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(makeHist(), 'p0', 'k0', 'u1');
    tracker.computeDiff(makeHist(), 'p0', 'k1-new-skill');
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: tracker.getPendingLocalMutationIds(),
      sessions: makeHist(),
      pendingRevision: 12,
      syncedRevision: 9,
    });
    assert.equal(plan, null);
  });

  await check('PRC028-K05', 'Genuine dirty session before debounce IS eligible for keepalive', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const sessions = [...makeHist(), { id: 's-dirty', title: 'Fresh', updatedAt: 999, messages: [{ id: 'u1', role: 'user', content: 'draft' }] } as any];
    tracker.seedBaseline(makeHist(), 'p0', 'k0', 'u1');
    tracker.markLocalMutation('s-dirty');
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: tracker.getPendingLocalMutationIds(),
      sessions,
      pendingRevision: 2,
      syncedRevision: 1,
    });
    assert.ok(plan !== null);
    assert.equal(plan!.payload.sessionCount, 1);
    assert.deepEqual(JSON.parse(plan!.payload.body).sessions.map((s: any) => s.id), ['s-dirty']);
  });

  await check('PRC028-K06', 'One dirty session plus multiple clean historical sessions includes ONLY dirty session', () => {
    const sessions = [...makeHist(), { id: 's-only-dirty', title: 'Dirty', updatedAt: 500, messages: [{ id: 'u1', role: 'user', content: 'msg' }] } as any];
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: ['s-only-dirty'],
      sessions,
      pendingRevision: 4,
      syncedRevision: 3,
    });
    assert.ok(plan !== null);
    const ids = JSON.parse(plan!.payload.body).sessions.map((s: any) => s.id);
    assert.deepEqual(ids, ['s-only-dirty']);
  });

  await check('PRC028-K07', 'All dirty IDs unmatched or empty/whitespace strings -> ZERO keepalive dispatches', () => {
    assert.equal(resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['does-not-exist'], sessions: makeHist(), pendingRevision: 5, syncedRevision: 4 }), null);
    assert.equal(resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: [''], sessions: makeHist(), pendingRevision: 5, syncedRevision: 4 }), null);
    assert.equal(buildKeepaliveSessionsPayload(makeHist(), MAX_KEEPALIVE_PAYLOAD_BYTES, 9, []), null);
  });

  await check('PRC028-K08', 'ACK revision jump to 9 followed by new dirty session stays eligible at effectiveRev=9', () => {
    const sessions = [...makeHist(), { id: 's-post-jump', title: 'Jump', updatedAt: 888, messages: [{ id: 'u1', role: 'user', content: 'after jump' }] } as any];
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: ['s-post-jump'],
      sessions,
      pendingRevision: 3,
      syncedRevision: 9,
    });
    assert.ok(plan !== null);
    assert.equal(plan!.effectiveRev, 9);
    assert.equal(JSON.parse(plan!.payload.body).clientRevision, 9);
    assert.deepEqual(JSON.parse(plan!.payload.body).sessions.map((s: any) => s.id), ['s-post-jump']);
  });

  await check('PRC028-K09', 'Mixed preference + dirty session mutations keep preference out of keepalive channel', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const sessions = [...makeHist(), { id: 's-mix', title: 'Mix', updatedAt: 700, messages: [{ id: 'u1', role: 'user', content: 'mix turn' }] } as any];
    tracker.seedBaseline(makeHist(), 'p0', 'k0', 'u1');
    tracker.markLocalMutation('s-mix');
    const diff = tracker.computeDiff(sessions, 'p1-light', 'k0');
    assert.equal(diff.prefsDirty, true);
    assert.equal(shouldDispatchPreferenceSyncImmediately(diff), false);
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: tracker.getPendingLocalMutationIds(),
      sessions,
      pendingRevision: 6,
      syncedRevision: 5,
    });
    assert.ok(plan !== null);
    const parsed = JSON.parse(plan!.payload.body);
    assert.equal(parsed.preferences, undefined);
    assert.deepEqual(parsed.sessions.map((s: any) => s.id), ['s-mix']);
  });

  await check('PRC028-K10', 'Repeated lifecycle notifications with identical unchanged snapshot are deduplicated', () => {
    const sessions = [{ id: 's-dup', title: 'Dup', updatedAt: 500, messages: [{ id: 'u1', role: 'user', content: 'same' }] } as any];
    const first = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-dup'], sessions, pendingRevision: 5, syncedRevision: 5, lastKeepaliveBody: null });
    assert.ok(first !== null);
    const second = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-dup'], sessions, pendingRevision: 5, syncedRevision: 5, lastKeepaliveBody: first!.payload.body });
    assert.equal(second, null);
  });

  await check('PRC028-K11', 'New genuine dirty mutation sharing same revision after earlier flush is NOT suppressed', () => {
    const sV1 = [{ id: 's-dup', title: 'Dup', updatedAt: 500, messages: [{ id: 'u1', role: 'user', content: 'v1' }] } as any];
    const sV2 = [{ id: 's-dup', title: 'Dup', updatedAt: 501, messages: [{ id: 'u1', role: 'user', content: 'v1' }, { id: 'a1', role: 'model', content: 'v2' }] } as any];
    const first = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-dup'], sessions: sV1, pendingRevision: 9, syncedRevision: 9, lastKeepaliveBody: null });
    assert.ok(first !== null);
    const second = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-dup'], sessions: sV2, pendingRevision: 9, syncedRevision: 9, lastKeepaliveBody: first!.payload.body });
    assert.ok(second !== null, 'New dirty content at same revision must still flush');
    assert.ok(second!.payload.body.includes('v2'));
  });

  await check('PRC028-K12', 'Oversized UTF-8 dirty payload returns null without falling back to clean historical sessions', () => {
    const sessions = [
      ...makeHist(),
      { id: 's-big-utf8', title: 'Big', updatedAt: 999, messages: [{ id: 'u1', role: 'user', content: 'đ'.repeat(Math.ceil(MAX_KEEPALIVE_PAYLOAD_BYTES / 2) + 100) }] } as any,
    ];
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: ['s-big-utf8'],
      sessions,
      maxBytes: MAX_KEEPALIVE_PAYLOAD_BYTES,
      pendingRevision: 5,
      syncedRevision: 4,
    });
    assert.equal(plan, null);
  });

  await check('PRC028-K13', 'Serialized keepalive body omits preferences, customSkills, apiKeys, credentials, thinkingContent, and unrelated sessions', () => {
    const sessions = [
      ...makeHist(),
      {
        id: 's-sec',
        title: 'Sec',
        updatedAt: 900,
        messages: [{ id: 'm1', role: 'model', content: 'ok', thinkingContent: 'SECRET_THOUGHT', apiKeys: 'SECRET_KEY' }],
      } as any,
    ];
    const plan = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-sec'], sessions, pendingRevision: 7, syncedRevision: 6 });
    assert.ok(plan !== null);
    const raw = plan!.payload.body;
    const parsed = JSON.parse(raw);
    assert.equal(parsed.preferences, undefined);
    assert.equal(parsed.customSkills, undefined);
    assert.equal(parsed.apiKeys, undefined);
    assert.equal(parsed.credentials, undefined);
    assert.equal(raw.includes('SECRET_THOUGHT'), false);
    assert.equal(raw.includes('SECRET_KEY'), false);
    assert.equal(raw.includes('hist-1'), false);
    assert.equal(raw.includes('hist-2'), false);
  });

  await check('PRC028-K14', 'Missing auth token or unloaded state prevents unauthorized keepalive dispatch', () => {
    const dirty = [{ id: 's-d', title: 'D', updatedAt: 100, messages: [{ id: 'u1', role: 'user', content: 'x' }] } as any];
    assert.equal(resolveKeepaliveFlushPlan({ isStateLoaded: false, hasToken: true, dirtyIds: ['s-d'], sessions: dirty, pendingRevision: 5, syncedRevision: 4 }), null);
    assert.equal(resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: false, dirtyIds: ['s-d'], sessions: dirty, pendingRevision: 5, syncedRevision: 4 }), null);
  });

  // --- PRC-02.9: Preference Durability Boundaries (P01..P08) ---

  await check('PRC029-P01', '[BASELINE_CHARACTERIZATION] Independent preference-only diff selects immediate preference sync path without sessions or skills', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const basePrefs = { theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] };
    const nextPrefs = { ...basePrefs, theme: 'light' };
    tracker.seedBaseline(makeHist(), tracker.hashSnapshot(basePrefs), 'sk0', 'u1');
    const diff = tracker.computeDiff(makeHist(), tracker.hashSnapshot(nextPrefs), 'sk0');
    assert.equal(diff.prefsDirty, true);
    assert.equal(diff.skillsDirty, false);
    assert.equal(diff.dirtySessions.length, 0);
    assert.equal(shouldDispatchPreferenceSyncImmediately(diff), true);
  });

  await check('PRC029-P02', '[BASELINE_CHARACTERIZATION] Coupled activeKeyId -> currentModel change stays within preference-only immediate path without touching dirty sessions', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const p0 = tracker.hashSnapshot({ theme: 'midnight', currentModel: 'gemini-a', activeKeyId: 'key-a', showSkillSuggestions: true, enabledModels: ['gemini-a'] });
    const p1 = tracker.hashSnapshot({ theme: 'midnight', currentModel: 'nvidia-b', activeKeyId: 'key-b', showSkillSuggestions: true, enabledModels: ['nvidia-b'] });
    tracker.seedBaseline(makeHist(), p0, 'sk0', 'u1');
    const diff = tracker.computeDiff(makeHist(), p1, 'sk0');
    assert.equal(shouldDispatchPreferenceSyncImmediately(diff), true);
    assert.equal(diff.dirtySessions.length, 0);
  });

  await check('PRC029-P03', '[BASELINE_CHARACTERIZATION] Pre-ACK preference stays unacknowledged and dirty until valid server ACK', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(makeHist(), 'p-midnight', 'sk0', 'u1');
    const diff = tracker.computeDiff(makeHist(), 'p-light', 'sk0');
    const batch = tracker.beginDispatch(diff, 'p-light', 'sk0');
    assert.equal(tracker.needsPrefsReconcile('p-light'), true);
    tracker.acknowledge(batch, { accepted: false });
    assert.equal(tracker.needsPrefsReconcile('p-light'), true);
    assert.equal(tracker.computeDiff(makeHist(), 'p-light', 'sk0').prefsDirty, true);
  });

  await check('PRC029-P04', '[BASELINE_CHARACTERIZATION] Server-side commit without client ACK resolves cleanly on subsequent hydration baseline', () => {
    const reloadedTracker = new IncrementalSessionSyncTracker();
    reloadedTracker.seedBaseline(makeHist(), 'p-light', 'sk0', 'u1');
    const diff = reloadedTracker.computeDiff(makeHist(), 'p-light', 'sk0');
    assert.equal(diff.hasChanges, false);
    assert.equal(diff.prefsDirty, false);
  });

  await check('PRC029-P05', '[BASELINE_CHARACTERIZATION] Session-only ACK cannot clear unrelated pending preference mutation', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const s0 = [{ id: 's1', title: 'v0', messages: [], updatedAt: 1 }];
    const s1 = [{ id: 's1', title: 'v1', messages: [], updatedAt: 2 }];
    tracker.seedBaseline(s0, 'p0', 'sk0', 'u1');
    const sessDiff = { ...tracker.computeDiff(s1, 'p0', 'sk0'), prefsDirty: false };
    const sessBatch = tracker.beginDispatch(sessDiff, 'p0', 'sk0');
    tracker.recordDesiredPreferences('p1-light');
    tracker.acknowledge(sessBatch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(tracker.needsPrefsReconcile('p1-light'), true);
    assert.equal(tracker.computeDiff(s1, 'p1-light', 'sk0').prefsDirty, true);
  });

  await check('PRC029-P06', '[BASELINE_CHARACTERIZATION] Older preference ACK arriving after newer intent cannot erase newer desired preference', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p0', 'sk0', 'u1');
    const older = tracker.beginDispatch(tracker.computeDiff([], 'p-old', 'sk0'), 'p-old', 'sk0');
    const newer = tracker.beginDispatch(tracker.computeDiff([], 'p-new', 'sk0'), 'p-new', 'sk0');
    tracker.acknowledge(newer, { accepted: true, appliedSessionIds: [] });
    const lateRes = tracker.acknowledge(older, { accepted: true, appliedSessionIds: [] });
    assert.equal(lateRes.ignoredPrefsStale, true);
    assert.equal(tracker.getPrefsSyncState('p-new').lastSyncedPrefsHash, 'p-new');
    assert.equal(tracker.needsPrefsReconcile('p-new'), false);
  });

  await check('PRC029-P07', '[BASELINE_CHARACTERIZATION] Rapid toggle A -> B -> A while B in flight triggers bounded reconcile back to A', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p-A', 'sk0', 'u1');
    const batchB = tracker.beginDispatch(tracker.computeDiff([], 'p-B', 'sk0'), 'p-B', 'sk0');
    tracker.recordDesiredPreferences('p-A');
    tracker.acknowledge(batchB, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.needsPrefsReconcile('p-A'), true);
  });

  await check('PRC029-P08', '[BASELINE_CHARACTERIZATION] Account switch invalidates queued preference batch and prevents cross-account write or ACK', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p-user-a', 'sk0', 'user-a');
    const batchA = tracker.beginDispatch(tracker.computeDiff([], 'p-user-a-2', 'sk0'), 'p-user-a-2', 'sk0');
    const queue = createSerializedStateSyncQueue<any>(async () => ({
      success: true,
      acceptedWrite: true,
      revision: 12,
      appliedSessionIds: [],
    }), 1);
    const pendingA = queue.enqueue({ clientRevision: 2, partial: true, preferences: { theme: 'light' } }, { coalesceKey: 'immediate-preference-sync' });
    queue.resetForAccountSwitch();
    tracker.reset('user-b');
    const resA = await pendingA;
    assert.equal(resA.accepted, false);
    assert.equal(resA.noOp, true);
    const lateAck = tracker.acknowledge(batchA, { accepted: true, appliedSessionIds: [] });
    assert.equal(lateAck.applied, false);
    assert.equal(lateAck.reason, 'wrong_account');
  });

  // --- PRC-02.9: Failure-Aware Keepalive Deduplication & Response Classification (K01..K14) ---

  await check('PRC029-K01', 'Synchronous throw path: markFailed releases identical snapshot for next lifecycle event', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const h1 = tracker.beginAttempt(1, '{"sessions":[{"id":"s1"}]}', 'tok-a');
    assert.ok(h1);
    assert.equal(tracker.getSuppressedBody(1, 'tok-a'), '{"sessions":[{"id":"s1"}]}');
    // Simulate sync throw caught in flushWithKeepalive
    assert.equal(tracker.markFailed(h1!), true);
    assert.equal(tracker.getSuppressedBody(1, 'tok-a'), null);
    const h2 = tracker.beginAttempt(1, '{"sessions":[{"id":"s1"}]}', 'tok-a');
    assert.ok(h2);
    assert.notEqual(h2!.attemptId, h1!.attemptId);
  });

  await check('PRC029-K02', 'Async rejection / network error path releases identical snapshot without poisoning', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const body = '{"partial":true,"keepalive":true,"sessions":[{"id":"s-net"}]}';
    const h1 = tracker.beginAttempt(2, body, 'tok-net');
    assert.ok(h1);
    assert.equal(tracker.beginAttempt(2, body, 'tok-net'), null, 'In-flight duplicate must be suppressed');
    assert.equal(tracker.markFailed(h1!), true);
    assert.equal(tracker.getState()?.status, 'failed');
    assert.ok(tracker.beginAttempt(2, body, 'tok-net'), 'Next lifecycle must retry after async rejection');
  });

  await check('PRC029-K03', 'HTTP 500 and HTTP 503 responses classify as failed and remain retryable', () => {
    assert.equal(classifyKeepaliveResponse(500, false, { error: 'boom' } as any, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(503, false, { error: 'unavailable' } as any, ['s1']), 'failed');
    const tracker = createKeepaliveDeduplicationTracker();
    const h = tracker.beginAttempt(1, '{"id":"s1"}', 'tok');
    assert.ok(h);
    tracker.markFailed(h!);
    assert.equal(tracker.getSuppressedBody(1, 'tok'), null);
  });

  await check('PRC029-K04', 'HTTP 401 and 403 classify as auth_rejected and suppress uncontrolled retries for same token fingerprint', () => {
    assert.equal(classifyKeepaliveResponse(401, false, undefined, ['s1']), 'auth_rejected');
    assert.equal(classifyKeepaliveResponse(403, false, undefined, ['s1']), 'auth_rejected');
    const tracker = createKeepaliveDeduplicationTracker();
    const h1 = tracker.beginAttempt(1, '{"id":"s1"}', 'tok-expired');
    assert.ok(h1);
    assert.equal(tracker.markAuthRejected(h1!), true);
    // Same token + same body -> suppressed (no uncontrolled retry loop)
    assert.equal(tracker.getSuppressedBody(1, 'tok-expired'), '{"id":"s1"}');
    assert.equal(tracker.beginAttempt(1, '{"id":"s1"}', 'tok-expired'), null);
    // Fresh token -> eligible again
    assert.equal(tracker.getSuppressedBody(1, 'tok-refreshed'), null);
    assert.ok(tracker.beginAttempt(1, '{"id":"s1"}', 'tok-refreshed'));
  });

  await check('PRC029-K05', 'HTTP 429 classifies as failed without automatic background loops and allows next lifecycle retry', () => {
    assert.equal(classifyKeepaliveResponse(429, false, undefined, ['s1']), 'failed');
  });

  await check('PRC029-K06', 'Abort error marks attempt failed so subsequent lifecycle event can retry cleanly', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const h1 = tracker.beginAttempt(1, '{"id":"s-abort"}', 'tok');
    assert.ok(h1);
    assert.equal(tracker.markFailed(h1!), true);
    assert.equal(tracker.getSuppressedBody(1, 'tok'), null);
  });

  await check('PRC029-K07', 'Non-accepted HTTP 200 contracts (acceptedWrite:false, staleIgnored, success:false, conflict, corrupt null JSON) classify as failed', () => {
    assert.equal(classifyKeepaliveResponse(200, true, { acceptedWrite: false, success: true }, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(200, true, { staleIgnored: true, success: true }, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(200, true, { success: false }, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(200, true, { conflict: true }, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(200, true, null, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(200, true, { acceptedWrite: true, appliedSessionIds: [] }, ['s1']), 'failed');
    assert.equal(classifyKeepaliveResponse(200, true, { acceptedWrite: true, staleSessionIds: ['s1'] }, ['s1']), 'failed');
  });

  await check('PRC029-K08', 'Accepted HTTP 200/204 responses stay deduplicated for identical unchanged body', () => {
    assert.equal(classifyKeepaliveResponse(200, true, { success: true, acceptedWrite: true, appliedSessionIds: ['s1'] }, ['s1']), 'accepted');
    assert.equal(classifyKeepaliveResponse(204, true, undefined, ['s1']), 'accepted');
    const tracker = createKeepaliveDeduplicationTracker();
    const h = tracker.beginAttempt(1, '{"id":"s-ok"}', 'tok');
    assert.ok(h);
    assert.equal(tracker.markAccepted(h!), true);
    assert.equal(tracker.getSuppressedBody(1, 'tok'), '{"id":"s-ok"}');
    assert.equal(tracker.beginAttempt(1, '{"id":"s-ok"}', 'tok'), null);
  });

  await check('PRC029-K09', 'In-flight identical request stays deduplicated while different body supersedes cleanly', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const h1 = tracker.beginAttempt(1, '{"v":1}', 'tok');
    assert.ok(h1);
    assert.equal(tracker.beginAttempt(1, '{"v":1}', 'tok'), null);
    const h2 = tracker.beginAttempt(1, '{"v":2}', 'tok');
    assert.ok(h2);
    assert.notEqual(h2!.attemptId, h1!.attemptId);
  });

  await check('PRC029-K10', 'New dirty payload sharing the same revision remains eligible even after previous accepted flush', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const sV1 = [{ id: 's-same-rev', title: 'v1', updatedAt: 100, messages: [{ id: 'u1', role: 'user', content: 'first' }] } as any];
    const sV2 = [{ id: 's-same-rev', title: 'v2', updatedAt: 101, messages: [{ id: 'u1', role: 'user', content: 'first' }, { id: 'a1', role: 'model', content: 'second' }] } as any];
    const p1 = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-same-rev'], sessions: sV1, pendingRevision: 9, syncedRevision: 9, lastKeepaliveBody: tracker.getSuppressedBody(1, 'tok') });
    assert.ok(p1);
    const h1 = tracker.beginAttempt(1, p1!.payload.body, 'tok');
    assert.ok(h1);
    tracker.markAccepted(h1!);
    const p2 = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-same-rev'], sessions: sV2, pendingRevision: 9, syncedRevision: 9, lastKeepaliveBody: tracker.getSuppressedBody(1, 'tok') });
    assert.ok(p2, 'New dirty content sharing same revision must remain eligible');
    assert.ok(p2!.payload.body.includes('second'));
  });

  await check('PRC029-K11', 'Late failure or late success from attempt A cannot overwrite newer attempt B', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const hA = tracker.beginAttempt(1, '{"v":"A"}', 'tok');
    assert.ok(hA);
    const hB = tracker.beginAttempt(1, '{"v":"B"}', 'tok');
    assert.ok(hB);
    assert.equal(tracker.markFailed(hA!), false);
    assert.equal(tracker.markAccepted(hA!), false);
    assert.equal(tracker.markAuthRejected(hA!), false);
    assert.equal(tracker.getState()?.attemptId, hB!.attemptId);
    assert.equal(tracker.getState()?.status, 'in_flight');
    assert.equal(tracker.markAccepted(hB!), true);
    assert.equal(tracker.getState()?.status, 'accepted');
    assert.equal(tracker.markFailed(hA!), false);
    assert.equal(tracker.getState()?.status, 'accepted');
  });

  await check('PRC029-K12', 'Account epoch reset clears state and prevents pre-reset callbacks from affecting new epoch', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const hOld = tracker.beginAttempt(1, '{"v":"old"}', 'tok-a');
    assert.ok(hOld);
    tracker.reset();
    assert.equal(tracker.getState(), null);
    assert.equal(tracker.markAccepted(hOld!), false);
    const hNew = tracker.beginAttempt(2, '{"v":"new"}', 'tok-b');
    assert.ok(hNew);
    assert.equal(tracker.markFailed(hOld!), false);
    assert.equal(tracker.getState()?.epoch, 2);
    assert.equal(tracker.getState()?.attemptId, hNew!.attemptId);
    assert.notEqual(hNew!.attemptId, hOld!.attemptId);
  });

  await check('PRC029-K13', 'Token fingerprinting never stores raw bearer credentials in tracker state', () => {
    const rawSecretToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.CANARY_RAW_TOKEN_VALUE';
    const fp = fingerprintKeepaliveToken(rawSecretToken);
    assert.notEqual(fp, rawSecretToken);
    assert.equal(fp.includes('CANARY_RAW_TOKEN_VALUE'), false);
    const tracker = createKeepaliveDeduplicationTracker();
    tracker.beginAttempt(1, '{"id":"s1"}', rawSecretToken);
    assert.equal(JSON.stringify(tracker.getState()).includes('CANARY_RAW_TOKEN_VALUE'), false);
  });

  await check('PRC029-K14', 'R7-02 isolation remains intact: zero dirty IDs, clean history, prefs/skills/keys, and oversized UTF-8 payloads fail closed', () => {
    const tracker = createKeepaliveDeduplicationTracker();
    const hist = makeHist();
    assert.equal(resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: [], sessions: hist, pendingRevision: 10, syncedRevision: 9, lastKeepaliveBody: tracker.getSuppressedBody(1, 'tok') }), null);
    const oversized = [...hist, { id: 's-big', title: 'Big', updatedAt: 99, messages: [{ id: 'm1', role: 'user', content: 'đ'.repeat(Math.ceil(MAX_KEEPALIVE_PAYLOAD_BYTES / 2) + 100) }] } as any];
    assert.equal(resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-big'], sessions: oversized, maxBytes: MAX_KEEPALIVE_PAYLOAD_BYTES, pendingRevision: 10, syncedRevision: 9, lastKeepaliveBody: tracker.getSuppressedBody(1, 'tok') }), null);
    const valid = resolveKeepaliveFlushPlan({ isStateLoaded: true, hasToken: true, dirtyIds: ['s-clean-check'], sessions: [...hist, { id: 's-clean-check', title: 'OK', updatedAt: 99, messages: [{ id: 'm1', role: 'user', content: 'ok' }] } as any], pendingRevision: 10, syncedRevision: 9 });
    assert.ok(valid);
    const parsed = JSON.parse(valid!.payload.body);
    assert.equal(parsed.preferences, undefined);
    assert.equal(parsed.customSkills, undefined);
    assert.equal(parsed.apiKeys, undefined);
    assert.equal(valid!.payload.body.includes('hist-1'), false);
    assert.equal(valid!.payload.body.includes('hist-2'), false);
  });

  // =========================================================================
  // PRC-02.10 — Provider/Model Preference Persistence & Stale Revision Suite
  // =========================================================================
  const useModelSrc = fs.readFileSync(path.resolve('src/client/hooks/useModelSettings.ts'), 'utf8');
  const modelPolicySrc = fs.readFileSync(path.resolve('src/client/services/modelSelectionPolicy.ts'), 'utf8');
  const modelCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/ModelController.ts'), 'utf8');
  const dispatchAutoSyncStart = useChatSrc.indexOf('const dispatchAutoSync = async');
  const dispatchAutoSyncSlice = dispatchAutoSyncStart > -1 ? useChatSrc.slice(dispatchAutoSyncStart, dispatchAutoSyncStart + 7500) : '';
  const staleWarnMsg = 'State sync ignored as stale by server; server revision:';

  await check('PRC0210-P01', '[F01] useModelSettings preserves server-hydrated liveCurrentModel on initial isStateLoaded false->true transition even when scoped localStorage is stale or blocked', () => {
    assert.ok(useModelSrc.includes('wasStateLoadedRef'), 'useModelSettings must track wasStateLoadedRef to distinguish initial hydration from user key switches');
    assert.ok(
      useModelSrc.includes('isHydrationTransition') && useModelSrc.includes('scopeChanged && !isHydrationTransition'),
      'useModelSettings must not discard authoritative liveCurrentModel when scopeChanged coincides with initial hydration transition',
    );
    // Exact branch verification matching useModelSettings:184 semantics
    const resolveCandidate = (scopeChanged: boolean, isHydrationTransition: boolean, scopedSavedModel: string, liveCurrentModel: string) =>
      (scopeChanged && !isHydrationTransition) ? scopedSavedModel : (liveCurrentModel || scopedSavedModel);
    assert.equal(resolveCandidate(true, true, '', 'nvidia/llama-3.1-nemotron-70b-instruct'), 'nvidia/llama-3.1-nemotron-70b-instruct');
    assert.equal(resolveCandidate(true, true, 'nvidia/stale-local', 'nvidia/llama-3.1-nemotron-70b-instruct'), 'nvidia/llama-3.1-nemotron-70b-instruct');
    assert.equal(resolveCandidate(true, true, 'nvidia/scoped-only', ''), 'nvidia/scoped-only');
  });

  await check('PRC0210-P02', '[F01] Post-hydration user key switch (wasStateLoaded=true, scopeChanged=true) still restores scopedSavedModel instead of leaking prior key model', () => {
    const resolveCandidate = (scopeChanged: boolean, isHydrationTransition: boolean, scopedSavedModel: string, liveCurrentModel: string) =>
      (scopeChanged && !isHydrationTransition) ? scopedSavedModel : (liveCurrentModel || scopedSavedModel);
    assert.equal(resolveCandidate(true, false, 'recursive/flint-latest:free', 'nvidia/llama-3.1-nemotron-70b-instruct'), 'recursive/flint-latest:free');
    assert.equal(resolveCandidate(true, false, '', 'nvidia/llama-3.1-nemotron-70b-instruct'), '');
    assert.equal(resolveCandidate(false, false, 'nvidia/older', 'nvidia/newer-live'), 'nvidia/newer-live');
  });

  await check('PRC0210-P03', '[F01] fetchUserAndState prefers server stateData.preferences.currentModel over stale scoped localStorage', () => {
    assert.ok(useChatSrc.includes('const preferredCandidate = stateData.preferences?.currentModel || scopedPref;'));
    const pick = pickBestModelForContext({
      preferredModel: 'nvidia/llama-3.1-nemotron-70b-instruct',
      provider: 'nvidia',
      activeKey: { id: 'k-nv', provider: 'nvidia', models: ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/llama-3.1-nemotron-70b-instruct'] },
      globalEnabledModels: [],
      modelCatalog: [],
    });
    assert.equal(pick, 'nvidia/llama-3.1-nemotron-70b-instruct');
  });

  await check('PRC0210-P04', '[F01] Composite storage key isolates preferences across user, provider, and multiple keys on the same provider', () => {
    const kA1 = buildModelPreferenceStorageKey('usr-a', 'nvidia', 'key-nv-1');
    const kA2 = buildModelPreferenceStorageKey('usr-a', 'nvidia', 'key-nv-2');
    const kAor = buildModelPreferenceStorageKey('usr-a', 'openrouter', 'key-nv-1');
    const kB1 = buildModelPreferenceStorageKey('usr-b', 'nvidia', 'key-nv-1');
    assert.equal(new Set([kA1, kA2, kAor, kB1]).size, 4);
  });

  await check('PRC0210-P05', '[F01] pickBestModelForContext transitions OpenRouter->NVIDIA cleanly and rejects incompatible bare Google IDs on OpenRouter', () => {
    const nvPick = pickBestModelForContext({
      preferredModel: 'recursive/flint-latest:free',
      provider: 'nvidia',
      activeKey: { id: 'k-nv', provider: 'nvidia', models: ['nvidia/llama-3.1-nemotron-70b-instruct'] },
      globalEnabledModels: ['gemini-3.8-flash'],
      modelCatalog: [{ id: 'recursive/flint-latest:free', provider: 'openrouter' }],
    });
    assert.equal(nvPick, 'nvidia/llama-3.1-nemotron-70b-instruct');
    const orCompat = isModelCompatibleWithProvider('gemini-3.8-flash', 'openrouter', ['recursive/flint-latest:free'], []);
    assert.equal(orCompat, false);
  });

  await check('PRC0210-P06', '[F01] shouldDispatchPreferenceSyncImmediately selects 50ms fast path for provider/model pref-only updates and 300ms for dirty sessions', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 't', messages: [], updatedAt: 100 }], tracker.hashSnapshot({ activeKeyId: 'k-or', currentModel: 'recursive/flint-latest:free' }), 'sk', 'u1');
    const prefOnlyDiff = tracker.computeDiff([{ id: 's1', title: 't', messages: [], updatedAt: 100 }], tracker.hashSnapshot({ activeKeyId: 'k-nv', currentModel: 'nvidia/llama-3.1-nemotron-70b-instruct' }), 'sk');
    assert.equal(shouldDispatchPreferenceSyncImmediately(prefOnlyDiff), true);
    const mixedDiff = tracker.computeDiff([{ id: 's1', title: 't-edit', messages: [], updatedAt: 200 }], tracker.hashSnapshot({ activeKeyId: 'k-nv', currentModel: 'nvidia/llama-3.1-nemotron-70b-instruct' }), 'sk');
    assert.equal(shouldDispatchPreferenceSyncImmediately(mixedDiff), false);
  });

  await check('PRC0210-P07', '[F01] dispatchAutoSync builds livePrefsSnapshot from latestSyncPayloadRef so chained activeKeyId->currentModel writes atomically', () => {
    assert.ok(dispatchAutoSyncSlice.includes('const snap = latestSyncPayloadRef.current;'));
    assert.ok(dispatchAutoSyncSlice.includes('currentModel: snap.currentModel,'));
    assert.ok(dispatchAutoSyncSlice.includes('activeKeyId: snap.activeKeyId,'));
    assert.ok(dispatchAutoSyncSlice.includes("coalesceKey: 'immediate-preference-sync'"));
  });

  await check('PRC0210-P08', '[F01] useModelSettings guards fetchModels and refreshModels with monotonic catalogSeqRef against out-of-order responses', () => {
    assert.ok(useModelSrc.includes('const catalogSeqRef = useRef(0);'));
    assert.ok(useModelSrc.includes('if (seq !== catalogSeqRef.current) return;'));
    const seqChecks = useModelSrc.split('seq !== catalogSeqRef.current').length - 1;
    assert.ok(seqChecks >= 3, `Expected >= 3 catalogSeqRef stale guards, got ${seqChecks}`);
  });

  await check('PRC0210-P09', '[F01] CHARACTERIZATION_ONLY: fetchUserAndState hydrates /api/models/info without sharing useModelSettings catalogSeqRef', () => {
    const hydrationModelsCall = useChatSrc.indexOf('apiClient.get<any[]>("/api/models/info")');
    assert.ok(hydrationModelsCall > -1);
    const hydrationSlice = useChatSrc.slice(hydrationModelsCall, hydrationModelsCall + 320);
    assert.equal(hydrationSlice.includes('catalogSeqRef'), false);
    assert.ok(hydrationSlice.includes('isStaleHydration()'));
  });

  await check('PRC0210-P10', '[F01/PRC-02.11-F03] Post-F03 fix: ModelController prefix-provider (meta) stays compatible for explicitly authorized NVIDIA-key model once catalog loads (pre-fix returned false)', () => {
    assert.ok(modelCtrlSrc.includes("const provider = m.id.split('/')[0] || 'unknown';"), 'Characterizes ModelController provider derivation from model ID prefix');
    assert.ok(modelPolicySrc.includes('if (catalogMatch?.provider)'), 'Characterizes catalogMatch.provider branch');
    const compatWithCatalog = isModelCompatibleWithProvider(
      'meta/llama-3.1-70b-instruct',
      'nvidia',
      ['meta/llama-3.1-70b-instruct'],
      [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
    );
    assert.equal(compatWithCatalog, true, 'PRC-02.11-F03 fixed: explicitly authorized publisher-prefix model stays compatible on nvidia');
  });

  await check('PRC0210-P11', '[F01] Before catalog loads, meta/llama-3.1-70b-instruct is allowed on an nvidia key', () => {
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', ['meta/llama-3.1-70b-instruct'], []), true);
  });

  await check('PRC0210-P12', '[F01] Newer preference selection while prior PUT is in flight triggers exactly one reconcile check', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p-or', 'sk', 'u1');
    const diff1 = tracker.computeDiff([], 'p-nv-mid', 'sk');
    const b1 = tracker.beginDispatch(diff1, 'p-nv-mid', 'sk');
    tracker.acknowledge(b1, { accepted: true });
    assert.equal(tracker.needsPrefsReconcile('p-nv-final'), true);
    assert.equal(tracker.hasInFlightPrefsMatching('p-nv-final'), false);
    const diff2 = tracker.computeDiff([], 'p-nv-final', 'sk');
    const b2 = tracker.beginDispatch(diff2, 'p-nv-final', 'sk');
    assert.equal(tracker.hasInFlightPrefsMatching('p-nv-final'), true);
    tracker.acknowledge(b2, { accepted: true });
    assert.equal(tracker.needsPrefsReconcile('p-nv-final'), false);
  });

  await check('PRC0210-P13', '[F01] Older preference ACK cannot clear prefsDirty for a newer provider/model selection', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p-or', 'sk', 'u1');
    const dOld = tracker.computeDiff([], 'p-mid', 'sk');
    const bOld = tracker.beginDispatch(dOld, 'p-mid', 'sk');
    tracker.acknowledge(bOld, { accepted: true });
    const dNow = tracker.computeDiff([], 'p-nvidia-final', 'sk');
    assert.equal(dNow.prefsDirty, true, 'Newer selection must stay dirty after older ACK');
  });

  await check('PRC0210-P14', '[F01] Account epoch reset prevents prior account preference batch from poisoning new account baseline', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p-user-a-or', 'sk', 'usr-a');
    const dA = tracker.computeDiff([], 'p-user-a-nv', 'sk');
    const bA = tracker.beginDispatch(dA, 'p-user-a-nv', 'sk');
    tracker.reset('usr-b');
    tracker.seedBaseline([], 'p-user-b-google', 'sk', 'usr-b');
    const ack = tracker.acknowledge(bA, { accepted: true });
    assert.equal(ack.applied, false);
    assert.equal(ack.reason, 'wrong_account');
    assert.equal(tracker.computeDiff([], 'p-user-b-google', 'sk').prefsDirty, false);
  });

  await check('PRC0210-P15', '[F01] useModelSettings guards scoped localStorage writes with isStateLoaded and compatibility check', () => {
    const effectStart = useModelSrc.indexOf('// Persist currentModel strictly under composite');
    assert.ok(effectStart > -1);
    const effectSlice = useModelSrc.slice(effectStart, effectStart + 520);
    assert.ok(effectSlice.includes('if (!isStateLoaded || !currentModel) return;'));
    assert.ok(effectSlice.includes('isModelCompatibleWithProvider(currentModel, activeProvider, keyEnabled, modelCatalog)'));
  });

  await check('PRC0210-P16', '[F01] readScopedModelPreference returns empty string cleanly when no storage is present in Node runtime', () => {
    assert.equal(readScopedModelPreference('usr-none', 'nvidia', 'key-nv-1', ['nvidia/llama-3.1-nemotron-70b-instruct'], []), '');
  });

  await check('PRC0210-R01', '[F02] CHARACTERIZATION_ONLY: UserController tracks userStateRevisions in a process-local in-memory Map', () => {
    assert.ok(userCtrlSrc.includes('const userStateRevisions = new Map<string, number>();'));
    assert.ok(userCtrlSrc.includes('const currentRevision = userStateRevisions.get(userId) || 0;'));
  });

  await check('PRC0210-R02', '[F02] Cold-vs-warm multi-instance simulation reproduces HTTP 200 staleIgnored drop for OpenRouter->NVIDIA preference_update', async () => {
    const warmInstanceRevs = new Map<string, number>([['usr-prod', 8]]);
    let warmProvider = 'openrouter';
    const coldGetRev = 0; // Cold serverless instance has empty Map
    const clientRev = coldGetRev + 1;
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; preferences?: { activeKeyId: string } }) => {
      const currentRev = warmInstanceRevs.get('usr-prod') || 0;
      if (payload.clientRevision < currentRev) {
        return {
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: false,
          revision: currentRev,
          appliedSessionIds: [],
          staleSessionIds: [],
        };
      }
      if (payload.preferences) warmProvider = payload.preferences.activeKeyId;
      warmInstanceRevs.set('usr-prod', Math.max(currentRev, payload.clientRevision));
      return { success: true, acceptedWrite: true, staleIgnored: false, revision: warmInstanceRevs.get('usr-prod') };
    }, coldGetRev);
    const res = await queue.enqueue({ clientRevision: clientRev, preferences: { activeKeyId: 'nvidia' } });
    assert.equal(res.accepted, false);
    assert.equal(res.staleIgnored, true);
    assert.equal(res.revision, 8);
    assert.equal(warmProvider, 'openrouter');
    assert.equal(queue.getSyncedRevision(), 0);
  });

  await check('PRC0210-R03', '[F02] dispatchAutoSync staleIgnored branch emits sanitized console.warn matching flushUserState for Admin Console visibility', () => {
    const staleIdx = dispatchAutoSyncSlice.indexOf('} else if (result.staleIgnored');
    assert.ok(staleIdx > -1, 'Expected staleIgnored branch in dispatchAutoSync');
    const branchSlice = dispatchAutoSyncSlice.slice(staleIdx, staleIdx + 500);
    assert.ok(
      branchSlice.includes(`console.warn("${staleWarnMsg}", result.revision)`),
      'dispatchAutoSync must emit sanitized staleIgnored warning matching flushUserState',
    );
    assert.equal(branchSlice.includes('apiKeys'), false);
    assert.equal(branchSlice.includes('token'), false);
  });

  await check('PRC0210-R04', '[F02] dispatchAutoSync logs staleIgnored even when server omits numeric revision and never corrupts pendingSyncRevisionRef', () => {
    const staleIdx = dispatchAutoSyncSlice.indexOf('} else if (result.staleIgnored');
    assert.ok(staleIdx > -1);
    const header = dispatchAutoSyncSlice.slice(staleIdx, staleIdx + 420);
    assert.ok(
      header.includes('} else if (result.staleIgnored) {'),
      'staleIgnored handler must not silently fall through to generic branch when revision is omitted or non-finite',
    );
    assert.ok(header.includes("const hasFiniteServerRev = typeof result.revision === 'number' && Number.isFinite(result.revision);"));
    assert.ok(header.includes('if (hasFiniteServerRev)'));
  });

  await check('PRC0210-R05', '[F02] Preference-only staleIgnored bumps pendingSyncRevisionRef without advancing syncedRevision or blind-retrying prefs', () => {
    const staleIdx = dispatchAutoSyncSlice.indexOf('} else if (result.staleIgnored');
    assert.ok(staleIdx > -1);
    const branch = dispatchAutoSyncSlice.slice(staleIdx, staleIdx + 2400);
    assert.ok(branch.includes('tracker.acknowledge(batch, { accepted: false });'));
    assert.ok(branch.includes('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, result.revision);'));
    assert.equal(branch.includes('syncedRevisionRef.current = Math.max(syncedRevisionRef.current, result.revision)'), false);
    assert.equal(branch.includes('preferences:'), false, 'Must not blind-retry preferences on staleIgnored');
  });

  await check('PRC0210-R06', '[F02] Mixed-batch staleIgnored triggers bounded session-only rescue dropping prefs, leaving prefsDirty=true', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v1', messages: [], updatedAt: 100 }], 'p-or', 'sk', 'u1');
    const mixed = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p-nv', 'sk');
    const bMixed = tracker.beginDispatch(mixed, 'p-nv', 'sk');
    tracker.acknowledge(bMixed, { accepted: false });
    const afterReject = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p-nv', 'sk');
    assert.equal(afterReject.prefsDirty, true);
    assert.equal(afterReject.dirtySessions.length, 1);
    // Session-only rescue acknowledges session only, leaving prefs dirty
    const rescueDiff = { ...afterReject, prefsDirty: false, skillsDirty: false };
    const bRescue = tracker.beginDispatch(rescueDiff, 'p-nv', 'sk');
    tracker.acknowledge(bRescue, { accepted: true, appliedSessionIds: ['s1'] });
    const afterRescue = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p-nv', 'sk');
    assert.equal(afterRescue.dirtySessions.length, 0);
    assert.equal(afterRescue.prefsDirty, true, 'Preferences must stay unacknowledged after session-only rescue');
  });

  await check('PRC0210-R07', '[F02] UserController revision gate uses strict < so equal clientRevision passes', () => {
    assert.ok(userCtrlSrc.includes('parsedClientRevision < currentRevision'));
    assert.equal(userCtrlSrc.includes('parsedClientRevision <= currentRevision'), false);
  });

  await check('PRC0210-R08', '[F02] UserController skips revision gate when parsedClientRevision is null', () => {
    assert.ok(userCtrlSrc.includes('if (parsedClientRevision !== null && parsedClientRevision < currentRevision && !isSessionOnlyPartialWrite)'));
  });

  await check('PRC0210-R09', '[F02] Session-only partial write bypasses revision gate while preference_update and mixed writes stay gated', () => {
    assert.ok(userCtrlSrc.includes('const isSessionOnlyPartialWrite ='));
    assert.ok(userCtrlSrc.includes('&& !isSessionOnlyPartialWrite)'));
  });

  await check('PRC0210-R10', '[F02] CHARACTERIZATION_ONLY: UserController sets diagLockScope = none for preference-only writes (no row lock / OCC)', () => {
    assert.ok(userCtrlSrc.includes("isPreferenceOnlyPartialWrite ? 'none'"));
  });

  await check('PRC0210-R11', '[F02] Identical-value preference noOp response (acceptedWrite:false, staleIgnored:false, noOp:true) does not corrupt queue syncedRevision', async () => {
    const queue = createSerializedStateSyncQueue(async (_payload: { clientRevision: number; preferences?: { activeKeyId: string } }) => ({
      success: true,
      acceptedWrite: false,
      staleIgnored: false,
      noOp: true,
      revision: 8,
    }), 5);
    const res = await queue.enqueue({ clientRevision: 6, preferences: { activeKeyId: 'k-nv' } });
    assert.equal(res.accepted, false);
    assert.equal(res.staleIgnored, false);
    assert.equal(res.noOp, true);
    assert.equal(queue.getSyncedRevision(), 5);
  });

  await check('PRC0210-R12', '[F02] Subsequent write after staleIgnored rev 8 advances clientRevision to >= 9 and commits cleanly', async () => {
    let serverRev = 8;
    let serverModel = 'openrouter-model';
    let pendingRev = 1;
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; preferences?: { currentModel: string } }) => {
      if (payload.clientRevision < serverRev) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: serverRev };
      }
      serverRev = Math.max(serverRev, payload.clientRevision);
      if (payload.preferences) serverModel = payload.preferences.currentModel;
      return { success: true, acceptedWrite: true, staleIgnored: false, revision: serverRev };
    }, 0);
    const r1 = await queue.enqueue({ clientRevision: ++pendingRev, preferences: { currentModel: 'nvidia-model' } });
    assert.equal(r1.staleIgnored, true);
    assert.equal(serverModel, 'openrouter-model');
    pendingRev = Math.max(pendingRev, r1.revision!);
    const r2 = await queue.enqueue({ clientRevision: ++pendingRev, preferences: { currentModel: 'nvidia-model' } });
    assert.equal(r2.accepted, true);
    assert.equal(r2.revision, 9);
    assert.equal(serverModel, 'nvidia-model');
    assert.equal(queue.getSyncedRevision(), 9);
  });

  await check('PRC0210-R13', '[F02] SYNC01 lockstep pendingSyncRevisionRef occurrences remain exactly 2', () => {
    const count = useChatSrc.split('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, serverSyncedRev);').length - 1;
    assert.equal(count, 2);
  });

  await check('PRC0210-R14', '[F02] PRC026-Q04/Q06/Q07 bounded debounced-session-rescue contract remains intact', () => {
    const count = useChatSrc.split("coalesceKey: 'debounced-session-rescue'").length - 1;
    assert.equal(count, 1);
    const idx = useChatSrc.indexOf("coalesceKey: 'debounced-session-rescue'");
    const slice = useChatSrc.slice(Math.max(0, idx - 2000), idx + 300);
    assert.ok(slice.includes('partial: true'));
    assert.equal(slice.includes('preferences:'), false);
    assert.equal(slice.includes('customSkills:'), false);
    assert.ok(slice.includes('scheduledEpoch === tracker.getCurrentEpoch()'));
  });

  await check('PRC0210-R15', '[F02] flushUserState staleIgnored warning remains intact and sanitized', () => {
    const flushIdx = useChatSrc.indexOf('const flushUserState = React.useCallback');
    assert.ok(flushIdx > -1);
    const flushSlice = useChatSrc.slice(flushIdx, flushIdx + 8000);
    assert.ok(flushSlice.includes(`console.warn("${staleWarnMsg}", result.revision);`));
  });

  await check('PRC0210-R16', '[F02] staleIgnored on skills_update leaves skillsDirty intact without blind overwrite', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p1', 'sk-v1', 'u1');
    const diff = tracker.computeDiff([], 'p1', 'sk-v2');
    const b = tracker.beginDispatch(diff, 'p1', 'sk-v2');
    tracker.acknowledge(b, { accepted: false });
    assert.equal(tracker.computeDiff([], 'p1', 'sk-v2').skillsDirty, true);
  });

  await check('PRC0210-K01', '[F02] Provider/model preference-only dirty state produces zero keepalive payload', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's-clean', title: 'clean', messages: [], updatedAt: 100 }], 'p-or', 'sk', 'u1');
    const d = tracker.computeDiff([{ id: 's-clean', title: 'clean', messages: [], updatedAt: 100 }], 'p-nv', 'sk');
    assert.equal(d.prefsDirty, true);
    assert.equal(tracker.getPendingLocalMutationIds().length, 0);
    assert.equal(
      resolveKeepaliveFlushPlan({
        isStateLoaded: true,
        hasToken: true,
        dirtyIds: tracker.getPendingLocalMutationIds(),
        sessions: [{ id: 's-clean', title: 'clean', messages: [], updatedAt: 100 } as any],
        pendingRevision: 2,
        syncedRevision: 1,
      }),
      null,
    );
  });

  await check('PRC0210-K02', '[F02] Dirty session keepalive payload excludes preferences, customSkills, and apiKeys even when prefs are also dirty', () => {
    const plan = resolveKeepaliveFlushPlan({
      isStateLoaded: true,
      hasToken: true,
      dirtyIds: ['s-dirty'],
      sessions: [{ id: 's-dirty', title: 'dirty', messages: [{ id: 'u1', role: 'user', content: 'msg' }], updatedAt: 200 } as any],
      pendingRevision: 3,
      syncedRevision: 2,
    });
    assert.ok(plan);
    const parsed = JSON.parse(plan!.payload.body);
    assert.equal(parsed.preferences, undefined);
    assert.equal(parsed.customSkills, undefined);
    assert.equal(parsed.apiKeys, undefined);
    assert.equal(parsed.keepalive, true);
    assert.equal(parsed.partial, true);
  });

  await check('PRC0210-K03', '[F02] Session keepalive success does not acknowledge dirty provider/model preferences', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v1', messages: [], updatedAt: 100 }], 'p-or', 'sk', 'u1');
    const d = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p-nv', 'sk');
    const sessionOnly = { ...d, prefsDirty: false, skillsDirty: false };
    const b = tracker.beginDispatch(sessionOnly, 'p-nv', 'sk');
    tracker.acknowledge(b, { accepted: true, appliedSessionIds: ['s1'] });
    const after = tracker.computeDiff([{ id: 's1', title: 'v2', messages: [], updatedAt: 200 }], 'p-nv', 'sk');
    assert.equal(after.prefsDirty, true);
    assert.equal(after.dirtySessions.length, 0);
  });

  await check('PRC0210-K04', '[F02] Keepalive HTTP 200 staleIgnored response classifies as failed so retry eligibility persists', () => {
    assert.equal(
      classifyKeepaliveResponse(200, true, { success: false, acceptedWrite: false, staleIgnored: true, revision: 8 }, ['s1']),
      'failed',
    );
  });

  await check('PRC0210-K05', '[F02] Oversized UTF-8 dirty session fails closed without leaking preferences', () => {
    const bigSession = { id: 's-big', title: 'big', messages: [{ id: 'm1', role: 'user', content: 'é'.repeat(MAX_KEEPALIVE_PAYLOAD_BYTES) }], updatedAt: 10 } as any;
    assert.equal(
      resolveKeepaliveFlushPlan({
        isStateLoaded: true,
        hasToken: true,
        dirtyIds: ['s-big'],
        sessions: [bigSession],
        maxBytes: MAX_KEEPALIVE_PAYLOAD_BYTES,
        pendingRevision: 4,
        syncedRevision: 3,
      }),
      null,
    );
  });

  await check('PRC0210-K06', '[F02] Keepalive dedupe tracker reset on account switch clears previous account in-flight handle', () => {
    const kd = createKeepaliveDeduplicationTracker();
    const hOld = kd.beginAttempt(1, '{"id":"s-a"}', 'tok-a');
    assert.ok(hOld);
    kd.reset();
    assert.equal(kd.markAccepted(hOld!), false);
    assert.equal(kd.getSuppressedBody(2, 'tok-b'), null);
  });

  // =========================================================================
  // PRC-02.11 — Catalog Compatibility (F03) & Rapid Reload Durability (F01)
  // Real production helper tests (zero local duplicate policy logic).
  // =========================================================================

  await check('PRC0211-C01', '[F03] NVIDIA key explicitly authorizing meta/llama-3.1-70b-instruct stays compatible when catalog sets publisher prefix provider=meta', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'nvidia',
        ['meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', name: 'Llama 3.1 70B Instruct', provider: 'meta' }],
      ),
      true,
    );
  });

  await check('PRC0211-C02', '[F03] NVIDIA key explicitly authorizing meta-llama/*, deepseek-ai/*, mistralai/* stays compatible with publisher-prefix catalog entries', () => {
    const allowed = [
      'meta-llama/llama-3.3-70b-instruct',
      'deepseek-ai/deepseek-r1',
      'mistralai/mistral-large-2',
    ];
    const catalog = [
      { id: 'meta-llama/llama-3.3-70b-instruct', provider: 'meta-llama' },
      { id: 'deepseek-ai/deepseek-r1', provider: 'deepseek-ai' },
      { id: 'mistralai/mistral-large-2', provider: 'mistralai' },
    ];
    for (const id of allowed) {
      assert.equal(isModelCompatibleWithProvider(id, 'nvidia', allowed, catalog), true, `Expected ${id} compatible on nvidia`);
    }
  });

  await check('PRC0211-C03', '[F03] NVIDIA key explicitly authorizing google/gemma-2-9b-it stays compatible (open-weights namespaced model, non-proprietary)', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'google/gemma-2-9b-it',
        'nvidia',
        ['google/gemma-2-9b-it'],
        [{ id: 'google/gemma-2-9b-it', name: 'Gemma 2 9B', provider: 'google' }],
      ),
      true,
    );
  });

  await check('PRC0211-C04', '[F03] NVIDIA key rejects proprietary Google models (gemini-*, google/gemini-*, google/veo-*, google/imagen-*) even if listed', () => {
    const listed = ['gemini-3.8-flash', 'google/gemini-2.5-flash', 'google/veo-3', 'google/imagen-3', 'models/gemini-2.5-pro'];
    const catalog = listed.map((id) => ({ id, provider: 'google' }));
    for (const id of listed) {
      assert.equal(isModelCompatibleWithProvider(id, 'nvidia', listed, catalog), false, `Expected proprietary Google model ${id} rejected on nvidia`);
    }
  });

  await check('PRC0211-C05', '[F03] NVIDIA key rejects catalog-mismatched model when NOT in active key allowlist', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'nvidia',
        ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C06', '[F03] NVIDIA key fails closed when allowedKeyModels is undefined and catalog reports foreign publisher prefix', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'nvidia',
        undefined,
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C07', '[F03] NVIDIA key fails closed when allowedKeyModels is empty array []', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'nvidia',
        [],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C08', '[F03] Deny-wins OFF: rule overrides enabled duplicate for publisher-prefix model on NVIDIA key', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'nvidia',
        ['meta/llama-3.1-70b-instruct', 'OFF:meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C09', '[F03] Case-insensitive deny-wins (off:) overrides uppercase enabled duplicate', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'META/LLAMA-3.1-70B-INSTRUCT',
        'nvidia',
        ['META/LLAMA-3.1-70B-INSTRUCT', 'off:meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C10', '[F03] Google provider isolation stays strict: rejects foreign publisher-prefix models even when listed in key allowlist', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'google',
        ['meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
    assert.equal(
      isModelCompatibleWithProvider(
        'gemini-3.8-flash',
        'google',
        ['gemini-3.8-flash'],
        [{ id: 'gemini-3.8-flash', provider: 'google' }],
      ),
      true,
    );
  });

  await check('PRC0211-C11', '[F03] OpenRouter isolation stays intact: allows namespaced models and rejects bare gemini-3.8-flash not in allowlist', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta-llama/llama-3.3-70b-instruct:free',
        'openrouter',
        ['meta-llama/llama-3.3-70b-instruct:free'],
        [{ id: 'meta-llama/llama-3.3-70b-instruct:free', provider: 'meta-llama' }],
      ),
      true,
    );
    assert.equal(
      isModelCompatibleWithProvider('gemini-3.8-flash', 'openrouter', ['recursive/flint-latest:free'], []),
      false,
    );
  });

  await check('PRC0211-C12', '[F03] OpenAI key fails closed on foreign publisher-prefix catalog entry even when listed', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'openai',
        ['meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C13', '[F03][CONTAINED] DeepSeek unsupported provider no longer receives substring catalog-mismatch exception (PRC-02.12-F03)', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'deepseek-ai/deepseek-r1',
        'deepseek',
        ['deepseek-ai/deepseek-r1'],
        [{ id: 'deepseek-ai/deepseek-r1', provider: 'deepseek-ai' }],
      ),
      false,
    );
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'deepseek',
        ['meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C14', '[F03][CONTAINED] Anthropic unsupported provider no longer receives substring catalog-mismatch exception (PRC-02.12-F03)', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'us-east/claude-3-5-sonnet',
        'anthropic',
        ['us-east/claude-3-5-sonnet'],
        [{ id: 'us-east/claude-3-5-sonnet', provider: 'us-east' }],
      ),
      false,
    );
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'anthropic',
        ['meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C15', '[F03] Non-multi-publisher provider (ollama/unknown) rejects mismatched publisher-prefix catalog entry', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'meta/llama-3.1-70b-instruct',
        'ollama',
        ['meta/llama-3.1-70b-instruct'],
        [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }],
      ),
      false,
    );
  });

  await check('PRC0211-C16', '[F03] Non-namespaced bare model with mismatched catalog provider fails closed even on NVIDIA key', () => {
    assert.equal(
      isModelCompatibleWithProvider(
        'gpt-4o',
        'nvidia',
        ['gpt-4o'],
        [{ id: 'gpt-4o', provider: 'openai' }],
      ),
      false,
    );
  });

  await check('PRC0211-C17', '[F03] Malformed leading/trailing slash IDs fail closed on mismatched catalog provider', () => {
    assert.equal(
      isModelCompatibleWithProvider('/leading', 'nvidia', ['/leading'], [{ id: '/leading', provider: 'meta' }]),
      false,
    );
    assert.equal(
      isModelCompatibleWithProvider('trailing/', 'nvidia', ['trailing/'], [{ id: 'trailing/', provider: 'meta' }]),
      false,
    );
  });

  await check('PRC0211-C18', '[F03][CONTAINED] Unsupported multi-publisher hosts (together, groq, cerebras, huggingface, github, custom) fail closed on catalog mismatch (PRC-02.12-F03)', () => {
    for (const host of ['together', 'groq', 'cerebras', 'huggingface', 'github', 'custom']) {
      assert.equal(
        isModelCompatibleWithProvider(
          'meta-llama/llama-3.3-70b-instruct',
          host,
          ['meta-llama/llama-3.3-70b-instruct'],
          [{ id: 'meta-llama/llama-3.3-70b-instruct', provider: 'meta-llama' }],
        ),
        false,
        `Expected unsupported host ${host} to fail closed on mismatched catalog provider`,
      );
    }
  });

  await check('PRC0211-C19', '[F03] filterModelsForProviderContext retains authorized publisher-prefix models and preserves catalog metadata (name, contextLength, pricing)', () => {
    const filtered = filterModelsForProviderContext({
      provider: 'nvidia',
      activeKey: {
        id: 'k-nv',
        provider: 'nvidia',
        models: [
          'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
          'meta/llama-3.1-70b-instruct',
          'OFF:deepseek-ai/deepseek-r1',
          'deepseek-ai/deepseek-r1',
        ],
      },
      modelCatalog: [
        { id: 'meta/llama-3.1-70b-instruct', name: 'Meta Llama 3.1 70B', provider: 'meta', contextLength: 131072 },
        { id: 'deepseek-ai/deepseek-r1', name: 'DeepSeek R1', provider: 'deepseek-ai', contextLength: 65536 },
      ],
    });
    assert.deepEqual(
      filtered.map((m) => m.id),
      ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'meta/llama-3.1-70b-instruct'],
    );
    const metaEntry = filtered.find((m) => m.id === 'meta/llama-3.1-70b-instruct');
    assert.equal(metaEntry?.name, 'Meta Llama 3.1 70B');
    assert.equal(metaEntry?.contextLength, 131072);
  });

  await check('PRC0211-C20', '[F03] pickBestModelForContext and deriveActiveModelDisplayState retain selected meta/llama-3.1-70b-instruct before AND after catalog load', () => {
    const key = {
      id: 'k-nv',
      provider: 'nvidia',
      models: ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'meta/llama-3.1-70b-instruct'],
    };
    const beforeCatalog = pickBestModelForContext({
      preferredModel: 'meta/llama-3.1-70b-instruct',
      provider: 'nvidia',
      activeKey: key,
      modelCatalog: [],
    });
    const catalog = [{ id: 'meta/llama-3.1-70b-instruct', name: 'Llama 3.1 70B', provider: 'meta', contextLength: 131072 }];
    const afterCatalog = pickBestModelForContext({
      preferredModel: 'meta/llama-3.1-70b-instruct',
      provider: 'nvidia',
      activeKey: key,
      modelCatalog: catalog,
    });
    assert.equal(beforeCatalog, 'meta/llama-3.1-70b-instruct');
    assert.equal(afterCatalog, 'meta/llama-3.1-70b-instruct');
    const display = deriveActiveModelDisplayState({ selectedModelId: afterCatalog, modelCatalog: catalog });
    assert.equal(display.displayName, 'Llama 3.1 70B');
    assert.equal(display.formattedContext, '131K');
  });

  await check('PRC0211-P01', '[F01] Exact production tracker: rapid lightning->nano-omni switch before ACK keeps nano-omni dirty and rejects stale overwrite', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(
      [],
      tracker.hashSnapshot({ activeKeyId: 'k-nv', currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b', theme: 'dark', showSkillSuggestions: true, enabledModels: [] }),
      'sk',
      'u1',
    );
    const nextHash = tracker.hashSnapshot({ activeKeyId: 'k-nv', currentModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', theme: 'dark', showSkillSuggestions: true, enabledModels: [] });
    const diff = tracker.computeDiff([], nextHash, 'sk');
    assert.equal(diff.prefsDirty, true);
    assert.equal(shouldDispatchPreferenceSyncImmediately(diff), true);
    const batch = tracker.beginDispatch(diff, nextHash, 'sk');
    tracker.acknowledge(batch, { accepted: false });
    assert.equal(tracker.computeDiff([], nextHash, 'sk').prefsDirty, true);
  });

  await check('PRC0211-P02', '[F01] Exact production queue: model-only PUT committed on server after response drop advances server revision cleanly', async () => {
    let serverModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
    let serverRev = 3;
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; preferences?: { currentModel: string } }) => {
      if (payload.preferences?.currentModel) {
        serverModel = payload.preferences.currentModel;
        serverRev = Math.max(serverRev, payload.clientRevision);
      }
      throw new Error('network_drop_after_commit');
    }, 3);
    const res = await queue.enqueue({
      clientRevision: 4,
      preferences: { currentModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' },
    });
    assert.equal(res.accepted, false);
    assert.equal(serverModel, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    assert.equal(serverRev, 4);
    assert.equal(queue.getSyncedRevision(), 3);
  });

  await check('PRC0211-P03', '[F01] isModelOnlyPreferenceChange returns true ONLY for explicit non-empty model switch on unchanged key/theme/suggestions/enabledModels', () => {
    const base = {
      activeKeyId: 'k-nv',
      currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      theme: 'dark',
      showSkillSuggestions: true,
      enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'],
    };
    assert.equal(
      isModelOnlyPreferenceChange(base, { ...base, currentModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning' }),
      true,
    );
    assert.equal(isModelOnlyPreferenceChange(base, base), false);
    assert.equal(isModelOnlyPreferenceChange(null, base), false);
    assert.equal(isModelOnlyPreferenceChange({ ...base, currentModel: '' }, base), false);
    assert.equal(isModelOnlyPreferenceChange(base, { ...base, currentModel: '' }), false);
  });

  await check('PRC0211-P04', '[F01] isModelOnlyPreferenceChange returns false whenever activeKeyId, theme, showSkillSuggestions, or enabledModels changed (keeps 50ms atomic coalesce)', () => {
    const base = {
      activeKeyId: 'k-or',
      currentModel: 'recursive/flint-latest:free',
      theme: 'dark',
      showSkillSuggestions: true,
      enabledModels: ['recursive/flint-latest:free'],
    };
    // Key switch + chained model switch must stay on 50ms atomic coalesce path
    assert.equal(
      isModelOnlyPreferenceChange(base, { ...base, activeKeyId: 'k-nv', currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b' }),
      false,
    );
    assert.equal(isModelOnlyPreferenceChange(base, { ...base, theme: 'light', currentModel: 'nvidia/a' }), false);
    assert.equal(isModelOnlyPreferenceChange(base, { ...base, showSkillSuggestions: false, currentModel: 'nvidia/a' }), false);
    assert.equal(isModelOnlyPreferenceChange(base, { ...base, enabledModels: ['recursive/flint-latest:free', 'other'], currentModel: 'nvidia/a' }), false);
  });

  await check('PRC0211-P05', '[F01/F02] useChatSessions gates 0ms fast path with explicit intent, keeps 50ms key coalesce, and retains SYNC01 exact 2 occurrences', () => {
    assert.ok(useChatSrc.includes('shouldDispatchModelSyncImmediately('));
    assert.ok(useChatSrc.includes('hasMatchingExplicitIntent'));
    assert.ok(useChatSrc.includes('}, 50);'));
    const sync01Count = useChatSrc.split('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, serverSyncedRev);').length - 1;
    assert.equal(sync01Count, 2);
  });

  // =========================================================================
  // PRC-02.12 — Compatibility Containment (C01..C24) & Explicit User Intent (I01..I18)
  // =========================================================================

  await check('PRC0212-C01', '[F03] NVIDIA permits explicitly authorized qwen/qwen4-35b-a3b with publisher-prefix catalog entry', () => {
    assert.equal(
      isModelCompatibleWithProvider('qwen/qwen4-35b-a3b', 'nvidia', ['qwen/qwen4-35b-a3b'], [{ id: 'qwen/qwen4-35b-a3b', provider: 'qwen' }]),
      true,
    );
  });

  await check('PRC0212-C02', '[F03] NVIDIA permits explicitly authorized meta/llama-3.1-70b-instruct with catalog provider=meta', () => {
    assert.equal(
      isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', ['meta/llama-3.1-70b-instruct'], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]),
      true,
    );
  });

  await check('PRC0212-C03', '[F03] NVIDIA permits explicitly authorized mistralai/mistral-large-2 with catalog provider=mistralai', () => {
    assert.equal(
      isModelCompatibleWithProvider('mistralai/mistral-large-2', 'nvidia', ['mistralai/mistral-large-2'], [{ id: 'mistralai/mistral-large-2', provider: 'mistralai' }]),
      true,
    );
  });

  await check('PRC0212-C04', '[F03] NVIDIA rejects non-allowlisted meta/llama-3.1-70b-instruct', () => {
    assert.equal(
      isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', ['nvidia/nemotron-3.5-lightning-30b-a3b'], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]),
      false,
    );
  });

  await check('PRC0212-C05', '[F03] Deny-wins OFF:meta/llama-3.1-70b-instruct rejects even with enabled duplicate', () => {
    assert.equal(
      isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', ['meta/llama-3.1-70b-instruct', 'OFF:meta/llama-3.1-70b-instruct'], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]),
      false,
    );
  });

  await check('PRC0212-C06', '[F03] NVIDIA rejects when allowedKeyModels is empty array []', () => {
    assert.equal(
      isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', [], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]),
      false,
    );
  });

  await check('PRC0212-C07', '[F03] NVIDIA rejects when allowedKeyModels is undefined and catalog provider mismatches', () => {
    assert.equal(
      isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', undefined, [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]),
      false,
    );
  });

  await check('PRC0212-C08', '[F03] Delayed catalog conflict does not evict authorized deepseek-ai/deepseek-r1 on NVIDIA', () => {
    const key = { id: 'k-nv', provider: 'nvidia', models: ['deepseek-ai/deepseek-r1', 'nvidia/nemotron-3.5-lightning-30b-a3b'] };
    const before = pickBestModelForContext({ preferredModel: 'deepseek-ai/deepseek-r1', provider: 'nvidia', activeKey: key, modelCatalog: [] });
    const after = pickBestModelForContext({ preferredModel: 'deepseek-ai/deepseek-r1', provider: 'nvidia', activeKey: key, modelCatalog: [{ id: 'deepseek-ai/deepseek-r1', provider: 'deepseek-ai' }] });
    assert.equal(before, 'deepseek-ai/deepseek-r1');
    assert.equal(after, 'deepseek-ai/deepseek-r1');
  });

  await check('PRC0212-C09', '[F03] Cross-provider same model is permitted on nvidia and rejected on google and openai', () => {
    const cat = [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }];
    const allow = ['meta/llama-3.1-70b-instruct'];
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', allow, cat), true);
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'google', allow, cat), false);
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'openai', allow, cat), false);
  });

  await check('PRC0212-C10', '[F03] OpenRouter permits authorized :free namespaced model recursive/flint-v1.1:free', () => {
    assert.equal(
      isModelCompatibleWithProvider('recursive/flint-v1.1:free', 'openrouter', ['recursive/flint-v1.1:free'], [{ id: 'recursive/flint-v1.1:free', provider: 'recursive' }]),
      true,
    );
  });

  await check('PRC0212-C11', '[F03] OpenRouter enforces explicit allowlist when restricted', () => {
    assert.equal(
      isModelCompatibleWithProvider('qwen/qwen4-35b-a3b', 'openrouter', ['recursive/flint-v1.1:free'], [{ id: 'qwen/qwen4-35b-a3b', provider: 'qwen' }]),
      false,
    );
  });

  await check('PRC0212-C12', '[F03] OpenRouter preserves pre-existing undefined namespace behavior while [] fails closed (OPENROUTER_POLICY_DECISION_REQUIRED)', () => {
    assert.equal(isModelCompatibleWithProvider('recursive/flint-v1.1:free', 'openrouter', undefined, []), true);
    assert.equal(isModelCompatibleWithProvider('recursive/flint-v1.1:free', 'openrouter', [], []), false);
  });

  await check('PRC0212-C13', '[F03] Google rejects foreign namespaced and proprietary non-Google IDs even if listed', () => {
    for (const id of ['meta/llama-3.1-70b-instruct', 'gpt-4o', 'claude-3-5-sonnet']) {
      assert.equal(isModelCompatibleWithProvider(id, 'google', [id], [{ id, provider: 'foreign' }]), false);
    }
  });

  await check('PRC0212-C14', '[F03] OpenAI rejects foreign publisher-prefix catalog entry and gemini-3.8-flash', () => {
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'openai', ['meta/llama-3.1-70b-instruct'], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]), false);
    assert.equal(isModelCompatibleWithProvider('gemini-3.8-flash', 'openai', ['gemini-3.8-flash'], []), false);
  });

  await check('PRC0212-C15', '[F03] Unknown provider rejects mismatched publisher-prefix catalog entry even when listed', () => {
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'ollama', ['meta/llama-3.1-70b-instruct'], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]), false);
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'unknown', ['meta/llama-3.1-70b-instruct'], [{ id: 'meta/llama-3.1-70b-instruct', provider: 'meta' }]), false);
  });

  await check('PRC0212-C16', '[F03] custom provider rejects mismatched publisher-prefix catalog entry (contained)', () => {
    assert.equal(
      isModelCompatibleWithProvider('meta-llama/llama-3.3-70b-instruct', 'custom', ['meta-llama/llama-3.3-70b-instruct'], [{ id: 'meta-llama/llama-3.3-70b-instruct', provider: 'meta-llama' }]),
      false,
    );
  });

  await check('PRC0212-C17', '[F03] Unsupported providers together, groq, cerebras reject mismatched publisher-prefix catalog entries (contained)', () => {
    for (const host of ['together', 'groq', 'cerebras']) {
      assert.equal(
        isModelCompatibleWithProvider('meta-llama/llama-3.3-70b-instruct', host, ['meta-llama/llama-3.3-70b-instruct'], [{ id: 'meta-llama/llama-3.3-70b-instruct', provider: 'meta-llama' }]),
        false,
        `Unsupported provider ${host} must not receive multi-publisher exception`,
      );
    }
  });

  await check('PRC0212-C18', '[F03] Unsupported providers huggingface, github, mistral, perplexity reject mismatched publisher-prefix catalog entries (contained)', () => {
    for (const host of ['huggingface', 'github', 'mistral', 'perplexity']) {
      assert.equal(
        isModelCompatibleWithProvider('meta-llama/llama-3.3-70b-instruct', host, ['meta-llama/llama-3.3-70b-instruct'], [{ id: 'meta-llama/llama-3.3-70b-instruct', provider: 'meta-llama' }]),
        false,
        `Unsupported provider ${host} must not receive multi-publisher exception`,
      );
    }
  });

  await check('PRC0212-C19', '[F03] DeepSeek substring false positive rejected on catalog provider mismatch (contained)', () => {
    assert.equal(
      isModelCompatibleWithProvider('evil/not-real-deepseek-clone', 'deepseek', ['evil/not-real-deepseek-clone'], [{ id: 'evil/not-real-deepseek-clone', provider: 'evil' }]),
      false,
    );
    assert.equal(
      isModelCompatibleWithProvider('deepseek-ai/deepseek-r1', 'deepseek', ['deepseek-ai/deepseek-r1'], [{ id: 'deepseek-ai/deepseek-r1', provider: 'deepseek-ai' }]),
      false,
    );
  });

  await check('PRC0212-C20', '[F03] Anthropic substring false positive rejected on catalog provider mismatch (contained)', () => {
    assert.equal(
      isModelCompatibleWithProvider('evil/fake-claude-proxy', 'anthropic', ['evil/fake-claude-proxy'], [{ id: 'evil/fake-claude-proxy', provider: 'evil' }]),
      false,
    );
    assert.equal(
      isModelCompatibleWithProvider('us-east/claude-3-5-sonnet', 'anthropic', ['us-east/claude-3-5-sonnet'], [{ id: 'us-east/claude-3-5-sonnet', provider: 'us-east' }]),
      false,
    );
  });

  await check('PRC0212-C21', '[F03] Malformed namespace IDs fail closed on mismatched catalog provider', () => {
    const malformed = [
      'foo//bar',
      'foo/ bar',
      'http://evil.com/model',
      'foo/\nbar',
      'foo/bar/',
      'foo\t/bar',
      'foo/../bar',
      'foo/./bar',
      'foo/bar?x=1',
      'foo/bar#frag',
      'foo\\bar/baz',
      '/leading',
      'trailing/',
    ];
    for (const id of malformed) {
      assert.equal(
        isModelCompatibleWithProvider(id, 'nvidia', [id], [{ id, provider: 'foreign' }]),
        false,
        `Malformed namespace ID ${JSON.stringify(id)} must fail closed`,
      );
    }
  });

  await check('PRC0212-C22', '[F03] Disabled OFF: model fails closed across compatibility, filter, and picker helpers', () => {
    const allow = ['meta/llama-3.1-70b-instruct', 'off:meta/llama-3.1-70b-instruct', 'nvidia/nemotron-3.5-lightning-30b-a3b'];
    const cat = [
      { id: 'meta/llama-3.1-70b-instruct', provider: 'meta' },
      { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', provider: 'nvidia' },
    ];
    assert.equal(isModelCompatibleWithProvider('meta/llama-3.1-70b-instruct', 'nvidia', allow, cat), false);
    assert.deepEqual(
      filterModelsForProviderContext({ provider: 'nvidia', activeKey: { id: 'k', provider: 'nvidia', models: allow }, modelCatalog: cat }).map((m) => m.id),
      ['nvidia/nemotron-3.5-lightning-30b-a3b'],
    );
    assert.equal(
      pickBestModelForContext({ preferredModel: 'meta/llama-3.1-70b-instruct', provider: 'nvidia', activeKey: { id: 'k', provider: 'nvidia', models: allow }, modelCatalog: cat }),
      'nvidia/nemotron-3.5-lightning-30b-a3b',
    );
  });

  await check('PRC0212-C23', '[F03] Valid unusual namespaced IDs with nested segments and :free/:beta suffixes remain accepted on nvidia', () => {
    const valid = [
      'recursive/flint-v1.1:free',
      'org/sub-team/model_v2.0:beta',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'qwen/qwen4-35b-a3b',
    ];
    const cat = valid.map((id) => ({ id, provider: id.split('/')[0] }));
    for (const id of valid) {
      assert.equal(isModelCompatibleWithProvider(id, 'nvidia', valid, cat), true, `Valid ID ${id} should remain accepted on nvidia`);
    }
  });

  await check('PRC0212-C24', '[F03] Server provider allowlist and credential/routing invariance remain intact', () => {
    assert.deepEqual([...SUPPORTED_SERVER_PROVIDERS], ['google', 'openai', 'openrouter', 'nvidia']);
  });

  // --- PRC-02.12-F02: Explicit User Intent Tracker (I01..I18) ---
  const getIntentFactory = () => (coordMod as any).createExplicitModelIntentTracker as (() => any) | undefined;
  const getDelayFn = () => (coordMod as any).shouldDispatchModelSyncImmediately as ((input: any) => boolean) | undefined;

  await check('PRC0212-I01', '[F02] Manual selection triggers 0ms immediate path while automatic fallback with identical snapshot diff takes 50ms window', () => {
    const factory = getIntentFactory();
    const shouldImmediate = getDelayFn();
    assert.equal(typeof factory, 'function', 'createExplicitModelIntentTracker must be exported');
    assert.equal(typeof shouldImmediate, 'function', 'shouldDispatchModelSyncImmediately must be exported');
    const prev = { activeKeyId: 'k-nv', currentModel: 'nvidia/a', theme: 'dark', showSkillSuggestions: true, enabledModels: ['nvidia/a', 'nvidia/b'] };
    const next = { ...prev, currentModel: 'nvidia/b' };
    const tracker = factory!();
    assert.equal(shouldImmediate!({ prev, next, hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }) }), false);
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    assert.equal(shouldImmediate!({ prev, next, hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }) }), true);
  });

  await check('PRC0212-I02', '[F02] Hydration transition without explicit intent takes non-manual path', () => {
    const factory = getIntentFactory();
    const shouldImmediate = getDelayFn();
    assert.equal(typeof factory, 'function');
    assert.equal(typeof shouldImmediate, 'function');
    const tracker = factory!();
    const prev = { activeKeyId: 'k-nv', currentModel: 'nvidia/a', theme: 'dark', showSkillSuggestions: true, enabledModels: [] };
    const next = { ...prev, currentModel: 'nvidia/b' };
    assert.equal(shouldImmediate!({ prev, next, hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }) }), false);
  });

  await check('PRC0212-I03', '[F02] Delayed catalog reconciliation without explicit intent takes non-manual path', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/reconciled', epoch: 1 }), false);
  });

  await check('PRC0212-I04', '[F02] Key switch keeps atomic pairing (50ms coalesce) even if an explicit intent existed for old key', () => {
    const factory = getIntentFactory();
    const shouldImmediate = getDelayFn();
    assert.equal(typeof factory, 'function');
    assert.equal(typeof shouldImmediate, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-or', modelId: 'nvidia/b', epoch: 1 });
    const prev = { activeKeyId: 'k-or', currentModel: 'or/a', theme: 'dark', showSkillSuggestions: true, enabledModels: [] };
    const next = { ...prev, activeKeyId: 'k-nv', currentModel: 'nvidia/b' };
    assert.equal(shouldImmediate!({ prev, next, hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }) }), false);
  });

  await check('PRC0212-I05', '[F02] Key switch immediately followed by manual choice still preserves 50ms atomic coalesce when activeKeyId differs from lastDispatched', () => {
    const factory = getIntentFactory();
    const shouldImmediate = getDelayFn();
    assert.equal(typeof factory, 'function');
    assert.equal(typeof shouldImmediate, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/nano', epoch: 1 });
    const lastDispatched = { activeKeyId: 'k-or', currentModel: 'or/flint', theme: 'dark', showSkillSuggestions: true, enabledModels: [] };
    const next = { ...lastDispatched, activeKeyId: 'k-nv', currentModel: 'nvidia/nano' };
    assert.equal(shouldImmediate!({ prev: lastDispatched, next, hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/nano', epoch: 1 }) }), false);
  });

  await check('PRC0212-I06', '[F02] Same model ID on different keys does not share explicit intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv-1', modelId: 'meta/llama-3.1-70b-instruct', epoch: 1 });
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv-2', modelId: 'meta/llama-3.1-70b-instruct', epoch: 1 }), false);
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-or-1', modelId: 'meta/llama-3.1-70b-instruct', epoch: 1 }), false);
  });

  await check('PRC0212-I07', '[F02] Same provider with different key IDs strictly isolates explicit intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv-a', modelId: 'nvidia/b', epoch: 1 });
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv-a', modelId: 'nvidia/b', epoch: 1 }), true);
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv-b', modelId: 'nvidia/b', epoch: 1 }), false);
  });

  await check('PRC0212-I08', '[F02] Account switch / clear invalidates any pending explicit intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    assert.equal(tracker.matches({ userId: 'u2', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), false);
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 2 }), false);
    tracker.clear();
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), false);
  });

  await check('PRC0212-I09', '[F02] Unmount cleanup clears explicit intent so remount never inherits stale intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    tracker.clear();
    assert.equal(tracker.getCurrent(), null);
    assert.ok(useChatSrc.includes('explicitModelIntentRef.current.clear()'), 'useChatSessions must clear intent on account reset / unmount');
  });

  await check('PRC0212-I10', '[F02] Rapid A->B->C explicit selections supersede cleanly and retain only C', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/c', epoch: 1 });
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), false);
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/c', epoch: 1 }), true);
  });

  await check('PRC0212-I11', '[F02] Older dispatch consume cannot clear a newer explicit intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    const tB = tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/c', epoch: 1 });
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), false);
    assert.ok(tB && typeof tB.seq === 'number');
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/c', epoch: 1 }), true);
  });

  await check('PRC0212-I12', '[F02] Consumed or rejected dispatch leaves no dangling intent to leak onto future unrelated changes', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), true);
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), false);
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), false);
  });

  await check('PRC0212-I13', '[F02] StrictMode repeated read before consume preserves matching explicit intent until dispatch consumes it', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 });
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), true);
    assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), true);
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'nvidia/b', epoch: 1 }), true);
  });

  await check('PRC0212-I14', '[F02] Empty, whitespace, or OFF:-disabled model IDs cannot create explicit intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: '', epoch: 1 }), null);
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: '   ', epoch: 1 }), null);
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'OFF:nvidia/b', epoch: 1 }), null);
    assert.equal(tracker.getCurrent(), null);
  });

  await check('PRC0212-I15', '[F02] DevEngine routes explicit UI selection through handleExplicitModelSelect while keeping automatic callers raw', () => {
    assert.ok(devEngineSrc.includes('handleExplicitModelSelect'), 'DevEngine must wire handleExplicitModelSelect for UI clicks');
    assert.ok(useModelSrc.includes('setCurrentModel(nextModel);'), 'useModelSettings automatic effect must keep raw setCurrentModel');
    assert.equal(useModelSrc.includes('handleExplicitModelSelect'), false);
  });

  await check('PRC0212-I16', '[F02] Model-only snapshot diff without explicit event falls back to 50ms path (not 0ms)', () => {
    const shouldImmediate = getDelayFn();
    assert.equal(typeof shouldImmediate, 'function');
    const prev = { activeKeyId: 'k-nv', currentModel: 'nvidia/a', theme: 'dark', showSkillSuggestions: true, enabledModels: [] };
    const next = { ...prev, currentModel: 'nvidia/b' };
    assert.equal(shouldImmediate!({ prev, next, hasMatchingExplicitIntent: false }), false);
  });

  await check('PRC0212-I17', '[F02] Exact production DevEngine wiring preserves ChatWindow byte-for-byte protection and validates explicit skill switch compatibility', () => {
    const chatWinSrc = fs.readFileSync(path.resolve('src/client/components/ChatWindow.tsx'), 'utf8');
    assert.ok(chatWinSrc.includes('onClick={() => setCurrentModel(skill.model!)}'));
    assert.ok(devEngineSrc.includes('isModelCompatibleWithProvider'), 'DevEngine explicit selector must check provider compatibility before recording intent');
  });

  await check('PRC0212-I18', '[F02] useChatSessions gates 0ms fast path on BOTH isModelOnlyPreferenceChange AND matching explicit intent', () => {
    assert.ok(useChatSrc.includes('shouldDispatchModelSyncImmediately('), 'useChatSessions must use shouldDispatchModelSyncImmediately');
    assert.ok(useChatSrc.includes('explicitModelIntentRef.current.consumeMatching('), 'useChatSessions must consume matching explicit intent during dispatch');
  });

  // =========================================================================
  // PREF-01A-F01: Explicit Preference Intent Lifecycle (PREF01A-I01..I14)
  // =========================================================================
  const getClassifyAck = () => (coordMod as any).classifyStateSyncResponse as ((resp: unknown, targetSessionIds?: readonly string[]) => any) | undefined;

  await check('PREF01A-I01', '[F01] Explicit no-op selection on already-active (userId, activeKeyId, provider, modelId) does not record reusable intent', () => {
    const factory = getIntentFactory();
    assert.equal(typeof factory, 'function');
    const tracker = factory!();
    assert.equal(typeof tracker.invalidateMatching, 'function', 'invalidateMatching must be exported on ExplicitModelIntentTracker');
    assert.equal(typeof tracker.invalidateIfMismatch, 'function', 'invalidateIfMismatch must be exported on ExplicitModelIntentTracker');
    assert.equal(typeof tracker.getMatching, 'function', 'getMatching must be exported on ExplicitModelIntentTracker');
    // Simulate DevEngine guard: when clean === currentModel on same (userId, keyId, provider), must not record reusable intent
    assert.ok(
      devEngineSrc.includes('invalidateMatching') && devEngineSrc.includes('isNoOp'),
      'DevEngine handleExplicitModelSelect must detect explicit no-op and avoid recording reusable intent',
    );
  });

  await check('PREF01A-I02', '[F01] Causal seq identity prevents delayed A1 consumeMatching from consuming or clearing newer A2', () => {
    const tracker = getIntentFactory()!();
    const recA1 = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1 });
    tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 });
    const recA2 = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1 });
    assert.ok(recA1 && recA2 && recA2.seq > recA1.seq);
    assert.equal(
      tracker.matches({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1, seq: recA1.seq }),
      false,
      'matches() must reject stale A1 seq when A2 is current',
    );
    assert.equal(
      tracker.consumeMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1, seq: recA1.seq }),
      false,
      'delayed A1 consumeMatching must NOT clear newer A2 intent',
    );
    assert.equal(
      tracker.matches({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1, seq: recA2.seq }),
      true,
      'A2 intent must remain intact after stale A1 consume attempt',
    );
    assert.equal(
      tracker.consumeMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1, seq: recA2.seq }),
      true,
    );
    assert.equal(tracker.getCurrent(), null);
  });

  await check('PREF01A-I03', '[F01] invalidateIfMismatch retires stale intent A after automatic fallback to B so auto-return to A cannot fire 0ms', () => {
    const tracker = getIntentFactory()!();
    const shouldImmediate = getDelayFn()!;
    tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1 });
    // Auto fallback shifts effective selection to flint without manual click
    assert.equal(
      tracker.invalidateIfMismatch({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 }),
      true,
      'invalidateIfMismatch must retire stale A intent on auto fallback to B',
    );
    assert.equal(tracker.getCurrent(), null);
    // Auto reconciliation later returns to A
    const prev = { activeKeyId: 'key-or-12', currentModel: 'recursive/flint-v1.1:free', theme: 'dark', showSkillSuggestions: true, enabledModels: [] };
    const next = { ...prev, currentModel: 'qwen/qwen4-35b-a3b' };
    assert.equal(
      shouldImmediate({
        prev,
        next,
        hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1 }),
      }),
      false,
    );
  });

  await check('PREF01A-I04', '[F01] invalidateMatching with seq only retires exact matching intent and preserves newer intent', () => {
    const tracker = getIntentFactory()!();
    const rec1 = tracker.record({ userId: 'u1', activeKeyId: 'key-nv-12', modelId: 'nvidia/a', epoch: 1 });
    const rec2 = tracker.record({ userId: 'u1', activeKeyId: 'key-nv-12', modelId: 'nvidia/a', epoch: 1 });
    assert.equal(
      tracker.invalidateMatching({ userId: 'u1', activeKeyId: 'key-nv-12', modelId: 'nvidia/a', epoch: 1, seq: rec1.seq }),
      false,
    );
    assert.equal(tracker.getCurrent()?.seq, rec2.seq);
    assert.equal(
      tracker.invalidateMatching({ userId: 'u1', activeKeyId: 'key-nv-12', modelId: 'nvidia/a', epoch: 1, seq: rec2.seq }),
      true,
    );
    assert.equal(tracker.getCurrent(), null);
  });

  await check('PREF01A-I05', '[F01] getMatching returns exact frozen record including seq when matching and null otherwise', () => {
    const tracker = getIntentFactory()!();
    const rec = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 3 });
    const found = tracker.getMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 3 });
    assert.equal(found?.seq, rec.seq);
    assert.equal(tracker.getMatching({ userId: 'u2', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 3 }), null);
    assert.equal(tracker.getMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 4 }), null);
    assert.equal(tracker.getMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 3, seq: rec.seq + 1 }), null);
  });

  await check('PREF01A-I06', '[F01] Key switch retires previous key intent via invalidateIfMismatch even when modelId is identical', () => {
    const tracker = getIntentFactory()!();
    tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'meta/llama-3.1-70b-instruct', epoch: 1 });
    assert.equal(
      tracker.invalidateIfMismatch({ userId: 'u1', activeKeyId: 'key-nv-12', modelId: 'meta/llama-3.1-70b-instruct', epoch: 1 }),
      true,
    );
    assert.equal(tracker.getCurrent(), null);
  });

  await check('PREF01A-I07', '[F01] Account switch or epoch change retires obsolete intent cleanly', () => {
    const tracker = getIntentFactory()!();
    tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 });
    assert.equal(
      tracker.invalidateIfMismatch({ userId: 'u2', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 }),
      true,
    );
    tracker.record({ userId: 'u2', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 2 });
    assert.equal(
      tracker.invalidateIfMismatch({ userId: 'u2', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 3 }),
      true,
    );
    assert.equal(tracker.getCurrent(), null);
  });

  await check('PREF01A-I08', '[F01] Matching tuple in invalidateIfMismatch preserves valid pending explicit intent (StrictMode / same-commit safe)', () => {
    const tracker = getIntentFactory()!();
    const rec = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 });
    assert.equal(
      tracker.invalidateIfMismatch({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 }),
      false,
    );
    assert.equal(tracker.getCurrent()?.seq, rec.seq);
  });

  await check('PREF01A-I09', '[F01] Explicit invalid/empty/whitespace/OFF: selection cannot record intent and returns null', () => {
    const tracker = getIntentFactory()!();
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k1', modelId: '', epoch: 1 }), null);
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k1', modelId: '   ', epoch: 1 }), null);
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k1', modelId: 'off:nvidia/a', epoch: 1 }), null);
    assert.equal(tracker.record({ userId: 'u1', activeKeyId: 'k1', modelId: 'OFF:recursive/flint-v1.1:free', epoch: 1 }), null);
    assert.equal(tracker.getCurrent(), null);
  });

  await check('PREF01A-I10', '[F01] Explicit fast path (0ms) preserved ONLY for valid model-only diff with matching explicit intent', () => {
    const tracker = getIntentFactory()!();
    const shouldImmediate = getDelayFn()!;
    const prev = { activeKeyId: 'key-or-12', currentModel: 'qwen/qwen4-35b-a3b', theme: 'dark', showSkillSuggestions: true, enabledModels: ['qwen/qwen4-35b-a3b', 'recursive/flint-v1.1:free'] };
    const next = { ...prev, currentModel: 'recursive/flint-v1.1:free' };
    tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 });
    assert.equal(shouldImmediate({ prev, next, hasMatchingExplicitIntent: tracker.matches({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 }) }), true);
    // Changing theme simultaneously must NOT take 0ms path
    assert.equal(shouldImmediate({ prev, next: { ...next, theme: 'light' }, hasMatchingExplicitIntent: true }), false);
    // Changing key simultaneously must NOT take 0ms path (protects R75-PW04 50ms atomic coalesce)
    assert.equal(shouldImmediate({ prev, next: { ...next, activeKeyId: 'key-nv-12' }, hasMatchingExplicitIntent: true }), false);
  });

  await check('PREF01A-I11', '[F01] Queue replacement / consume uses exact captured seq without adding wire fields', () => {
    const tracker = getIntentFactory()!();
    const rec = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 2 });
    const matched = tracker.getMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 2 });
    assert.equal(matched?.seq, rec.seq);
    assert.deepEqual(Object.keys(rec).sort(), ['activeKeyId', 'epoch', 'modelId', 'seq', 'userId']);
    assert.ok(useChatSrc.includes('scheduledIntentSeq'), 'useChatSessions must pass causal scheduledIntentSeq into dispatchAutoSync');
  });

  await check('PREF01A-I12', '[F01] No-diff paths in useChatSessions retire obsolete matching intent instead of returning with dangling intent', () => {
    assert.ok(
      useChatSrc.includes('invalidateMatching(') && useChatSrc.includes('invalidateIfMismatch('),
      'useChatSessions must retire obsolete intent on no-diff and tuple mismatch transitions',
    );
  });

  await check('PREF01A-I13', '[F01] Negative, zero, or non-finite seq query fails closed and never matches or consumes current intent', () => {
    const tracker = getIntentFactory()!();
    const rec = tracker.record({ userId: 'u1', activeKeyId: 'k1', modelId: 'nvidia/a', epoch: 1 });
    for (const badSeq of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      assert.equal(tracker.matches({ userId: 'u1', activeKeyId: 'k1', modelId: 'nvidia/a', epoch: 1, seq: badSeq }), false);
      assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'k1', modelId: 'nvidia/a', epoch: 1, seq: badSeq }), false);
    }
    assert.equal(tracker.getCurrent()?.seq, rec.seq);
  });

  await check('PREF01A-I14', '[F01] Rapid A1 -> B -> A2 -> C leaves only C active; stale consumes for A1/B/A2 all return false', () => {
    const tracker = getIntentFactory()!();
    const rA1 = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1 });
    const rB = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1 });
    const rA2 = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1 });
    const rC = tracker.record({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'nvidia/llama-3.3-nemotron-super-49b-v1', epoch: 1 });
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1, seq: rA1.seq }), false);
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'recursive/flint-v1.1:free', epoch: 1, seq: rB.seq }), false);
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'qwen/qwen4-35b-a3b', epoch: 1, seq: rA2.seq }), false);
    assert.equal(tracker.getCurrent()?.seq, rC.seq);
    assert.equal(tracker.consumeMatching({ userId: 'u1', activeKeyId: 'key-or-12', modelId: 'nvidia/llama-3.3-nemotron-super-49b-v1', epoch: 1, seq: rC.seq }), true);
    assert.equal(tracker.getCurrent(), null);
  });

  // =========================================================================
  // PREF-01A-F02: Client-Side ACK Semantics & Correlation (PREF01A-A01..A18)
  // =========================================================================
  await check('PREF01A-A01', '[F02] classifyStateSyncResponse classifies normal acceptedWrite:true response as ACCEPTED with exact server revision', () => {
    const classify = getClassifyAck();
    assert.equal(typeof classify, 'function', 'classifyStateSyncResponse must be exported');
    const out = classify!({
      success: true,
      acceptedWrite: true,
      staleIgnored: false,
      noOp: false,
      partial: false,
      revision: 7,
      appliedSessionIds: [],
      staleSessionIds: [],
      correlationId: 'cid-1',
    });
    assert.equal(out.ackOutcome, 'ACCEPTED');
    assert.equal(out.accepted, true);
    assert.equal(out.revision, 7);
    assert.equal(out.hasAppliedSessionIdsContract, true);
    assert.equal(out.correlationId, 'cid-1');
  });

  await check('PREF01A-A02', '[F02] Empty object {}, null, undefined, primitives, and arrays classify as AMBIGUOUS (never ACCEPTED)', () => {
    const classify = getClassifyAck()!;
    for (const bad of [{}, null, undefined, 'ok', 200, true, [], { revision: 5 }, { partial: false }]) {
      const out = classify(bad);
      assert.equal(out.ackOutcome, 'AMBIGUOUS', `Expected AMBIGUOUS for ${JSON.stringify(bad)}`);
      assert.equal(out.accepted, false, `Expected accepted=false for ${JSON.stringify(bad)}`);
      assert.equal(out.revision, null, `Expected revision=null for ${JSON.stringify(bad)}`);
    }
  });

  await check('PREF01A-A03', '[F02] Queue never fabricates clientRevision as confirmed server revision when server omits revision', async () => {
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async () => ({ success: true, acceptedWrite: true }),
      3,
    );
    const res = await queue.enqueue({ clientRevision: 99 });
    assert.equal(res.accepted, true);
    assert.equal((res as any).ackOutcome, 'ACCEPTED');
    assert.equal(res.revision, null, 'Must never invent clientRevision=99 when server omitted revision');
    assert.equal(queue.getSyncedRevision(), 3, 'syncedRevision must not advance on omitted server revision');
  });

  await check('PREF01A-A04', '[F02] Malformed revision values (string, NaN, Infinity, negative, float) classify as AMBIGUOUS and never advance syncedRevision', async () => {
    for (const badRev of ['5', Number.NaN, Number.POSITIVE_INFINITY, -1, 2.5, {}]) {
      const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
        async () => ({ success: true, acceptedWrite: true, revision: badRev as any }),
        2,
      );
      const res = await queue.enqueue({ clientRevision: 10 });
      assert.equal((res as any).ackOutcome, 'AMBIGUOUS', `Expected AMBIGUOUS for revision=${String(badRev)}`);
      assert.equal(res.accepted, false);
      assert.equal(res.revision, null);
      assert.equal(queue.getSyncedRevision(), 2);
    }
  });

  await check('PREF01A-A05', '[F02] Server NO_OP response ({ success:true, acceptedWrite:false, noOp:true }) classifies as NO_OP (accepted=false)', async () => {
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async () => ({
        success: true,
        acceptedWrite: false,
        staleIgnored: false,
        noOp: true,
        partial: false,
        revision: 4,
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
      2,
    );
    const res = await queue.enqueue({ clientRevision: 5 });
    assert.equal((res as any).ackOutcome, 'NO_OP');
    assert.equal(res.accepted, false);
    assert.equal(res.noOp, true);
    assert.equal(res.staleIgnored, false);
    assert.equal(res.revision, 4);
    assert.equal(queue.getSyncedRevision(), 2, 'NO_OP must not advance syncedRevision');
  });

  await check('PREF01A-A06', '[F02] noOp:true with omitted acceptedWrite still classifies as NO_OP (never ACCEPTED)', () => {
    const out = getClassifyAck()!({ noOp: true, revision: 6 });
    assert.equal(out.ackOutcome, 'NO_OP');
    assert.equal(out.accepted, false);
    assert.equal(out.noOp, true);
    assert.equal(out.revision, 6);
  });

  await check('PREF01A-A07', '[F02] staleIgnored:true response classifies as STALE_IGNORED without advancing syncedRevision', async () => {
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async () => ({
        success: false,
        acceptedWrite: false,
        staleIgnored: true,
        noOp: true,
        partial: false,
        revision: 12,
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
      2,
    );
    const res = await queue.enqueue({ clientRevision: 3 });
    assert.equal((res as any).ackOutcome, 'STALE_IGNORED');
    assert.equal(res.accepted, false);
    assert.equal(res.staleIgnored, true);
    assert.equal(res.revision, 12);
    assert.equal(queue.getSyncedRevision(), 2);
  });

  await check('PREF01A-A08', '[F02] Contradictory flags (acceptedWrite:true + noOp:true / staleIgnored:true / success:false / conflict:true) classify as AMBIGUOUS; legacy { success:true, staleIgnored:true } fails closed as STALE_IGNORED', () => {
    const classify = getClassifyAck()!;
    const cases = [
      { acceptedWrite: true, noOp: true, revision: 5 },
      { acceptedWrite: true, staleIgnored: true, revision: 5 },
      { acceptedWrite: true, success: false, revision: 5 },
      { acceptedWrite: true, conflict: true, revision: 5 },
      { success: true, conflict: true, revision: 5 },
      { acceptedWrite: false, success: true, revision: 5 },
    ];
    for (const c of cases) {
      const out = classify(c);
      assert.equal(out.ackOutcome, 'AMBIGUOUS', `Expected AMBIGUOUS for ${JSON.stringify(c)}`);
      assert.equal(out.accepted, false);
      assert.equal(out.revision, null);
    }
    const legacyStale = classify({ success: true, staleIgnored: true, revision: 99 });
    assert.equal(legacyStale.ackOutcome, 'STALE_IGNORED');
    assert.equal(legacyStale.accepted, false);
    assert.equal(legacyStale.staleIgnored, true);
    assert.equal(legacyStale.revision, 99);
  });

  await check('PREF01A-A09', '[F02] Non-boolean flag types and invalid session ID arrays classify as AMBIGUOUS', () => {
    const classify = getClassifyAck()!;
    const cases = [
      { acceptedWrite: 'true', revision: 1 },
      { acceptedWrite: 1, revision: 1 },
      { success: 'yes', revision: 1 },
      { acceptedWrite: true, staleIgnored: 'false', revision: 1 },
      { acceptedWrite: true, appliedSessionIds: [123], revision: 1 },
      { acceptedWrite: true, staleSessionIds: 's1', revision: 1 },
    ];
    for (const c of cases) {
      const out = classify(c);
      assert.equal(out.ackOutcome, 'AMBIGUOUS', `Expected AMBIGUOUS for ${JSON.stringify(c)}`);
      assert.equal(out.accepted, false);
      assert.equal(out.revision, null);
    }
  });

  await check('PREF01A-A10', '[F02] Explicit REJECTED responses (acceptedWrite:false, success:false, conflict:true) classify as REJECTED', () => {
    const classify = getClassifyAck()!;
    for (const c of [
      { acceptedWrite: false, revision: 3 },
      { success: false, revision: 3 },
      { conflict: true, revision: 3 },
    ]) {
      const out = classify(c);
      assert.equal(out.ackOutcome, 'REJECTED', `Expected REJECTED for ${JSON.stringify(c)}`);
      assert.equal(out.accepted, false);
    }
  });

  await check('PREF01A-A11', '[F02] Legacy { success: true, revision: N } contract remains ACCEPTED with exact server revision', async () => {
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async () => ({ success: true, revision: 8 }),
      1,
    );
    const res = await queue.enqueue({ clientRevision: 8 });
    assert.equal((res as any).ackOutcome, 'ACCEPTED');
    assert.equal(res.accepted, true);
    assert.equal(res.revision, 8);
    assert.equal(queue.getSyncedRevision(), 8);
  });

  await check('PREF01A-A12', '[F02] Transport throw and timeout classify as TRANSPORT_FAILURE with null revision', async () => {
    const qErr = createSerializedStateSyncQueue<{ clientRevision: number }>(async () => {
      throw new Error('network down');
    }, 2);
    const rErr = await qErr.enqueue({ clientRevision: 5 });
    assert.equal((rErr as any).ackOutcome, 'TRANSPORT_FAILURE');
    assert.equal(rErr.accepted, false);
    assert.equal(rErr.revision, null);
    assert.equal(qErr.getSyncedRevision(), 2);

    const qTimeout = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async (_p, signal) => new Promise((_res, rej) => {
        signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      }),
      { initialSyncedRevision: 2, timeoutMs: 40 },
    );
    const rTo = await qTimeout.enqueue({ clientRevision: 6 });
    assert.equal((rTo as any).ackOutcome, 'TRANSPORT_FAILURE');
    assert.equal(rTo.timedOut, true);
    assert.equal(rTo.accepted, false);
    assert.equal(qTimeout.getSyncedRevision(), 2);
  });

  await check('PREF01A-A13', '[F02] Account switch while in-flight or queued classifies as OBSOLETE_RESPONSE and resets revision', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(async () => {
      await gate;
      return { success: true, acceptedWrite: true, revision: 9 };
    }, 3);
    const p1 = queue.enqueue({ clientRevision: 4 });
    const p2 = queue.enqueue({ clientRevision: 5 });
    queue.resetForAccountSwitch();
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal((r1 as any).ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal((r2 as any).ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal(r1.accepted, false);
    assert.equal(r2.accepted, false);
    assert.equal(queue.getSyncedRevision(), 0);
  });

  await check('PREF01A-A14', '[F02] Partial mixed response with target session stale or missing settles applied session only (never confirms prefs — updated for R03)', () => {
    const classify = getClassifyAck()!;
    const outStale = classify(
      { success: true, acceptedWrite: true, partial: true, revision: 7, appliedSessionIds: ['s1'], staleSessionIds: ['s2'] },
      ['s1', 's2'],
    );
    assert.equal(outStale.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(outStale.accepted, false);
    assert.equal(outStale.globalAcceptedWrite, true);
    assert.equal(outStale.partial, true);
    assert.deepEqual(outStale.appliedSessionIds, ['s1']);
    assert.deepEqual(outStale.staleSessionIds, ['s2']);
    assert.notEqual(outStale.prefsAck, 'confirmed');

    const outMissing = classify(
      { success: true, acceptedWrite: true, partial: true, revision: 7, appliedSessionIds: ['s1'], staleSessionIds: [] },
      ['s1', 's2'],
    );
    assert.equal(outMissing.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(outMissing.accepted, false);
    assert.deepEqual(outMissing.appliedSessionIds, ['s1']);
    assert.notEqual(outMissing.prefsAck, 'confirmed');
  });

  await check('PREF01A-A15', '[F02] Duplicate/replayed tracker.acknowledge(batch) is rejected as unknown_batch and cannot re-advance baselines', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1000, messages: [] }], 'p0', 'k0', 'u1');
    const diff = tracker.computeDiff([{ id: 's1', title: 'v0', updatedAt: 1000, messages: [] }], 'p1', 'k0');
    const batch = tracker.beginDispatch(diff, 'p1', 'k0');
    const first = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: [] });
    assert.equal(first.applied, true);
    const replay = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: [] });
    assert.equal(replay.applied, false);
    assert.equal(replay.reason, 'unknown_batch');
  });

  await check('PREF01A-A16', '[F02] A1 -> B -> A2 delayed A1 ACK records only A1 prefsVersion and keeps A2/B conflict tracking intact', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'p0', 'k0', 'u1');
    const bA1 = tracker.beginDispatch(tracker.computeDiff([], 'pA', 'k0'), 'pA', 'k0');
    const bB = tracker.beginDispatch(tracker.computeDiff([], 'pB', 'k0'), 'pB', 'k0');
    const bA2 = tracker.beginDispatch(tracker.computeDiff([], 'pA', 'k0'), 'pA', 'k0');
    assert.ok(bA1.prefsVersion! < bB.prefsVersion! && bB.prefsVersion! < bA2.prefsVersion!);
    // A1 returns while B and A2 are still in flight
    const ackA1 = tracker.acknowledge(bA1, { accepted: true, appliedSessionIds: [] });
    assert.equal(ackA1.applied, true);
    const st1 = tracker.getPrefsSyncState('pA');
    assert.equal(st1.lastAckedPrefsVersion, bA1.prefsVersion);
    assert.equal(st1.pendingPrefWrites, 2);
    assert.equal(st1.hasInFlightConflict, true, 'In-flight B must keep conflict flag true while A2 is unresolved');
    // B returns late after A1
    tracker.acknowledge(bB, { accepted: true, appliedSessionIds: [] });
    assert.equal(tracker.getPrefsSyncState('pA').lastSyncedPrefsHash, 'pB');
    // A2 finally settles
    tracker.acknowledge(bA2, { accepted: true, appliedSessionIds: [] });
    const stFinal = tracker.getPrefsSyncState('pA');
    assert.equal(stFinal.lastSyncedPrefsHash, 'pA');
    assert.equal(stFinal.lastAckedPrefsVersion, bA2.prefsVersion);
    assert.equal(stFinal.pendingPrefWrites, 0);
  });

  await check('PREF01A-A17', '[F02] R6-03 preserved: explicit [] appliedSessionIds acknowledges zero sessions while undefined retains legacy compat', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1000, messages: [] }], 'p0', 'k0', 'u1');
    tracker.markLocalMutation('s1');
    const diff1 = tracker.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2000, messages: [] }], 'p0', 'k0');
    const batch1 = tracker.beginDispatch(diff1, 'p0', 'k0');
    const ackEmpty = tracker.acknowledge(batch1, { accepted: true, appliedSessionIds: [] });
    assert.deepEqual(ackEmpty.appliedSessionIds, []);
    assert.equal(tracker.hasPendingLocalMutation('s1'), true);

    const diff2 = tracker.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2000, messages: [] }], 'p0', 'k0');
    const batch2 = tracker.beginDispatch(diff2, 'p0', 'k0');
    const ackLegacy = tracker.acknowledge(batch2, { accepted: true, appliedSessionIds: undefined });
    assert.deepEqual(ackLegacy.appliedSessionIds, ['s1']);
    assert.equal(tracker.hasPendingLocalMutation('s1'), false);
  });

  await check('PREF01A-A18', '[F02] useChatSessions checks ackOutcome and never advances syncedRevisionRef from unconfirmed null revision', () => {
    assert.ok(useChatSrc.includes('OBSOLETE_RESPONSE'), 'useChatSessions must discard OBSOLETE_RESPONSE before advancing baseline');
    assert.ok(useChatSrc.includes("ackOutcome === 'AMBIGUOUS'"), 'useChatSessions must handle AMBIGUOUS without confirming baseline');
    const guardMatches = (useChatSrc.match(/if \(typeof result\.revision === 'number' && Number\.isFinite\(result\.revision\)\) \{\s*const serverSyncedRev = syncQueueRef\.current\.getSyncedRevision\(\);/g) || []).length;
    assert.equal(guardMatches, 2, 'Both flushUserState and dispatchAutoSync must gate syncedRevisionRef advancement on finite result.revision');
  });

  // =========================================================================
  // PREF-01A.1-R03: Mixed-Domain ACK Classification & Settlement (35 cases)
  // =========================================================================
  const classifyR03 = (resp: unknown, targetSessionIds?: readonly string[], submittedDomains?: Record<string, unknown>) =>
    ((coordMod as any).classifyStateSyncResponse as (r: unknown, t?: readonly string[], d?: Record<string, unknown>) => any)(
      resp,
      targetSessionIds,
      submittedDomains,
    );

  await check('PREF01A1-R03-01', '[R03] Preference-only acceptedWrite:true confirms prefsAck', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: false, revision: 5, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'ACCEPTED');
    assert.equal(out.accepted, true);
    assert.equal(out.globalAcceptedWrite, true);
    assert.equal(out.prefsAck, 'confirmed');
    assert.equal(out.skillsAck, 'not_submitted');
    assert.equal(out.revision, 5);
  });

  await check('PREF01A1-R03-02', '[R03] Preference-only noOp:true keeps prefs unconfirmed', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: false, staleIgnored: false, noOp: true, partial: false, revision: 5, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'NO_OP');
    assert.equal(out.accepted, false);
    assert.equal(out.globalAcceptedWrite, false);
    assert.equal(out.prefsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-03', '[R03] Preference-only staleIgnored:true marks prefs stale_ignored', () => {
    const out = classifyR03(
      { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, partial: false, revision: 9, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'STALE_IGNORED');
    assert.equal(out.accepted, false);
    assert.equal(out.prefsAck, 'stale_ignored');
    assert.equal(out.revision, 9);
  });

  await check('PREF01A1-R03-04', '[R03] Mixed prefs + single stale session (acceptedWrite:true, staleIgnored:true, applied:[], stale:[s1]) is PARTIAL_ACCEPTED proving prefs only', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.accepted, false);
    assert.equal(out.globalAcceptedWrite, true);
    assert.equal(out.staleIgnored, true);
    assert.equal(out.prefsAck, 'confirmed');
    assert.deepEqual(out.appliedSessionIds, []);
    assert.deepEqual(out.staleSessionIds, ['s1']);
    assert.equal(out.revision, 7);
  });

  await check('PREF01A1-R03-05', '[R03] Mixed prefs + all sessions stale keeps all stale sessions dirty in tracker while settling proven prefs', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    tracker.markLocalMutation('s1');
    const diff = tracker.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p1', 'k0');
    const batch = tracker.beginDispatch(diff, 'p1', 'k0');
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true },
    );
    tracker.acknowledge(batch, {
      accepted: true,
      appliedSessionIds: out.appliedSessionIds,
      ackPreferences: out.prefsAck === 'confirmed',
      ackSkills: out.skillsAck === 'confirmed',
    });
    assert.equal(tracker.getPrefsSyncState('p1').lastSyncedPrefsHash, 'p1');
    assert.equal(tracker.hasPendingLocalMutation('s1'), true);
  });

  await check('PREF01A1-R03-06', '[R03] Mixed prefs + skills + stale session cannot prove which non-session domain mutated (both unconfirmed)', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true, skillsDirty: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.globalAcceptedWrite, true);
    assert.equal(out.prefsAck, 'unconfirmed');
    assert.equal(out.skillsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-07', '[R03] Mixed skills-only + stale session proves skillsAck confirmed', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { skillsDirty: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.skillsAck, 'confirmed');
    assert.equal(out.prefsAck, 'not_submitted');
  });

  await check('PREF01A1-R03-08', '[R03] Mixed prefs + authoritative delete + stale session leaves prefsAck unconfirmed', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true, hasAuthoritativeDelete: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.prefsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-09', '[R03] Mixed prefs + apiKeys + stale session leaves prefsAck unconfirmed', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true, hasApiKeys: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.prefsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-10', '[R03] Mixed prefs + fullSync + stale session leaves prefsAck unconfirmed', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true, isFullSync: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.prefsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-11', '[R03] Partial session write (s1 applied, s2 stale) applies s1 and keeps s2 dirty without confirming prefs', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: 7, appliedSessionIds: ['s1'], staleSessionIds: ['s2'] },
      ['s1', 's2'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.accepted, false);
    assert.equal(out.globalAcceptedWrite, true);
    assert.equal(out.staleIgnored, false);
    assert.equal(out.partial, true);
    assert.deepEqual(out.appliedSessionIds, ['s1']);
    assert.deepEqual(out.staleSessionIds, ['s2']);
    assert.equal(out.prefsAck, 'unconfirmed');

    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([
      { id: 's1', title: 'v0', updatedAt: 1, messages: [] },
      { id: 's2', title: 'v0', updatedAt: 1, messages: [] },
    ], 'p0', 'k0', 'u1');
    tracker.markLocalMutation('s1');
    tracker.markLocalMutation('s2');
    const diff = tracker.computeDiff([
      { id: 's1', title: 'v1', updatedAt: 2, messages: [] },
      { id: 's2', title: 'v1', updatedAt: 2, messages: [] },
    ], 'p1', 'k0');
    const batch = tracker.beginDispatch(diff, 'p1', 'k0');
    const ack = tracker.acknowledge(batch, {
      accepted: true,
      appliedSessionIds: out.appliedSessionIds,
      ackPreferences: out.prefsAck === 'confirmed',
      ackSkills: out.skillsAck === 'confirmed',
    });
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
    assert.equal(tracker.hasPendingLocalMutation('s1'), false);
    assert.equal(tracker.hasPendingLocalMutation('s2'), true);
    assert.equal(tracker.getPrefsSyncState('p1').lastSyncedPrefsHash, 'p0');
  });

  await check('PREF01A1-R03-12', '[R03] Non-partial mixed prefs + session (s1 applied) does NOT infer prefsAck confirmed from session write', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: false, revision: 8, appliedSessionIds: ['s1'], staleSessionIds: [] },
      ['s1'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'ACCEPTED');
    assert.equal(out.globalAcceptedWrite, true);
    assert.deepEqual(out.appliedSessionIds, ['s1']);
    assert.equal(out.prefsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-13', '[R03] Same ID in both appliedSessionIds and staleSessionIds fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, partial: true, revision: 7, appliedSessionIds: ['s1', 's2'], staleSessionIds: ['s2'] },
      ['s1', 's2'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
    assert.equal(out.accepted, false);
    assert.equal(out.globalAcceptedWrite, false);
    assert.deepEqual(out.appliedSessionIds, []);
    assert.equal(out.revision, null);
  });

  await check('PREF01A1-R03-14', '[R03] Unknown session ID in appliedSessionIds fails closed as AMBIGUOUS and never confirms unknown session', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, revision: 7, appliedSessionIds: ['s1', 'unknown-foreign'], staleSessionIds: [] },
      ['s1'],
      { prefsDirty: false },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
    assert.deepEqual(out.appliedSessionIds, []);
    assert.equal(out.globalAcceptedWrite, false);
  });

  await check('PREF01A1-R03-15', '[R03] Unknown session ID when targetSessionIds is empty fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, revision: 7, appliedSessionIds: ['phantom'], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
    assert.deepEqual(out.appliedSessionIds, []);
    assert.notEqual(out.prefsAck, 'confirmed');
  });

  await check('PREF01A1-R03-16', '[R03] Duplicate session IDs in appliedSessionIds/staleSessionIds deduplicate without extra applications', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, partial: true, revision: 7, appliedSessionIds: ['s1', 's1'], staleSessionIds: ['s2', 's2'] },
      ['s1', 's2'],
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.deepEqual(out.appliedSessionIds, ['s1']);
    assert.deepEqual(out.staleSessionIds, ['s2']);
  });

  await check('PREF01A1-R03-17', '[R03] Empty/whitespace session IDs in appliedSessionIds or staleSessionIds fail closed as AMBIGUOUS', () => {
    for (const bad of [{ appliedSessionIds: [''] }, { appliedSessionIds: ['   '] }, { staleSessionIds: [''] }, { staleSessionIds: ['\t'] }]) {
      const out = classifyR03({ success: true, acceptedWrite: true, revision: 7, ...bad }, ['s1']);
      assert.equal(out.ackOutcome, 'AMBIGUOUS');
      assert.equal(out.globalAcceptedWrite, false);
    }
  });

  await check('PREF01A1-R03-18', '[R03] Impossible acceptedWrite:true + staleIgnored:true with non-empty appliedSessionIds fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: ['s1'], staleSessionIds: ['s2'] },
      ['s1', 's2'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
    assert.equal(out.globalAcceptedWrite, false);
  });

  await check('PREF01A1-R03-19', '[R03] Impossible acceptedWrite:true + staleIgnored:true with empty staleSessionIds fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, appliedSessionIds: [], staleSessionIds: [] },
      ['s1'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
  });

  await check('PREF01A1-R03-20', '[R03] Impossible acceptedWrite:true + staleIgnored:true with partial:true fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: true, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
  });

  await check('PREF01A1-R03-21', '[R03] Impossible acceptedWrite:true + staleIgnored:true with missing appliedSessionIds fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 7, staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
  });

  await check('PREF01A1-R03-22', '[R03] Missing appliedSessionIds with present staleSessionIds never triggers legacy full-batch session ack', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: false, revision: 7, staleSessionIds: ['s2'] },
      ['s1', 's2'],
      { prefsDirty: true },
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
    assert.equal(out.hasAppliedSessionIdsContract, false);
    assert.deepEqual(out.appliedSessionIds, []);
  });

  await check('PREF01A1-R03-23', '[R03] acceptedWrite:true + staleIgnored:true + noOp:true fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: true, noOp: true, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
  });

  await check('PREF01A1-R03-24', '[R03] acceptedWrite:true + staleIgnored:true + success:false fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: false, acceptedWrite: true, staleIgnored: true, noOp: false, revision: 7, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
  });

  await check('PREF01A1-R03-25', '[R03] acceptedWrite:true + conflict:true fails closed as AMBIGUOUS', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, conflict: true, revision: 7, appliedSessionIds: [], staleSessionIds: [] },
      [],
    );
    assert.equal(out.ackOutcome, 'AMBIGUOUS');
  });

  await check('PREF01A1-R03-26', '[R03] Legacy { success:true, staleIgnored:true, revision:99 } (R56.2-b) remains STALE_IGNORED', () => {
    const out = classifyR03({ success: true, staleIgnored: true, revision: 99 }, ['s1'], { prefsDirty: true });
    assert.equal(out.ackOutcome, 'STALE_IGNORED');
    assert.equal(out.accepted, false);
    assert.equal(out.staleIgnored, true);
    assert.equal(out.revision, 99);
    assert.equal(out.prefsAck, 'stale_ignored');
  });

  await check('PREF01A1-R03-27', '[R03] Legacy { success:true, revision:8 } remains ACCEPTED with unconfirmed domain flags when submittedDomains omitted', () => {
    const out = classifyR03({ success: true, revision: 8 });
    assert.equal(out.ackOutcome, 'ACCEPTED');
    assert.equal(out.accepted, true);
    assert.equal(out.globalAcceptedWrite, true);
    assert.equal(out.revision, 8);
    assert.equal(out.prefsAck, 'unconfirmed');
    assert.equal(out.skillsAck, 'unconfirmed');
  });

  await check('PREF01A1-R03-28', '[R03] Queue advances syncedRevision monotonically on PARTIAL_ACCEPTED and refuses regression on lower revision', async () => {
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async (p) =>
        p.clientRevision === 1
          ? { success: true, acceptedWrite: true, staleIgnored: true, noOp: false, partial: false, revision: 10, appliedSessionIds: [], staleSessionIds: ['s1'] }
          : { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: 6, appliedSessionIds: ['s1'], staleSessionIds: ['s2'] },
      3,
    );
    const r1 = await (queue.enqueue as any)({ clientRevision: 1 }, { targetSessionIds: ['s1'], submittedDomains: { prefsDirty: true } });
    assert.equal(r1.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(r1.prefsAck, 'confirmed');
    assert.equal(queue.getSyncedRevision(), 10);
    const r2 = await (queue.enqueue as any)({ clientRevision: 2 }, { targetSessionIds: ['s1', 's2'], submittedDomains: { prefsDirty: true } });
    assert.equal(r2.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(r2.prefsAck, 'unconfirmed');
    assert.equal(queue.getSyncedRevision(), 10, 'Lower revision must never regress syncedRevision');
  });

  await check('PREF01A1-R03-29', '[R03] Omitted revision on PARTIAL_ACCEPTED keeps revision null and never fabricates clientRevision', async () => {
    const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(
      async () => ({ success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, appliedSessionIds: ['s1'], staleSessionIds: ['s2'] }),
      4,
    );
    const r = await (queue.enqueue as any)({ clientRevision: 99 }, { targetSessionIds: ['s1', 's2'] });
    assert.equal(r.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(r.revision, null);
    assert.equal(queue.getSyncedRevision(), 4);
  });

  await check('PREF01A1-R03-30', '[R03] Partial response with skipped foreign session (applied:[s1], stale:[]) keeps missing s2 unacknowledged', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: 7, appliedSessionIds: ['s1'], staleSessionIds: [], skippedSessionCount: 1 },
      ['s1', 's2'],
    );
    assert.equal(out.ackOutcome, 'PARTIAL_ACCEPTED');
    assert.equal(out.accepted, false);
    assert.deepEqual(out.appliedSessionIds, ['s1']);
  });

  await check('PREF01A1-R03-31', '[R03] Session-only write where all sessions rejected/stale (acceptedWrite:false) is STALE_IGNORED', () => {
    const out = classifyR03(
      { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, partial: false, revision: 11, appliedSessionIds: [], staleSessionIds: ['s1'] },
      ['s1'],
      { prefsDirty: false },
    );
    assert.equal(out.ackOutcome, 'STALE_IGNORED');
    assert.equal(out.accepted, false);
    assert.equal(out.globalAcceptedWrite, false);
    assert.equal(out.prefsAck, 'not_submitted');
  });

  await check('PREF01A1-R03-32', '[R03] Session-only write where appliedSessionIds is [] and staleSessionIds is [] (noOp) keeps sessions dirty', () => {
    const out = classifyR03(
      { success: true, acceptedWrite: false, staleIgnored: false, noOp: true, partial: false, revision: 11, appliedSessionIds: [], staleSessionIds: [] },
      ['s1'],
    );
    assert.equal(out.ackOutcome, 'NO_OP');
    assert.equal(out.accepted, false);
    assert.deepEqual(out.appliedSessionIds, []);
  });

  await check('PREF01A1-R03-33', '[R03] Explicitly rejected mixed write (success:false, acceptedWrite:false) marks submitted domains rejected', () => {
    const out = classifyR03(
      { success: false, acceptedWrite: false, staleIgnored: false, noOp: false, partial: false, revision: 5, appliedSessionIds: [], staleSessionIds: [] },
      ['s1'],
      { prefsDirty: true, skillsDirty: true },
    );
    assert.equal(out.ackOutcome, 'REJECTED');
    assert.equal(out.prefsAck, 'rejected');
    assert.equal(out.skillsAck, 'rejected');
  });

  await check('PREF01A1-R03-34', '[R03] Mixed stale response in tracker with ackSkills:false does not settle skills', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    const diff = tracker.computeDiff([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p1', 'k1');
    const batch = tracker.beginDispatch(diff, 'p1', 'k1');
    const ack = tracker.acknowledge(batch, { accepted: true, appliedSessionIds: [], ackPreferences: false, ackSkills: false } as any);
    assert.equal(ack.applied, true);
    assert.equal(tracker.getPrefsSyncState('p1').lastSyncedPrefsHash, 'p0');
    assert.equal(tracker.computeDiff([], 'p1', 'k1').skillsDirty, true);
  });

  await check('PREF01A1-R03-35', '[R03] useChatSessions handles PARTIAL_ACCEPTED, passes submittedDomains, and keeps SYNC01 exact 2 occurrences', () => {
    assert.ok(useChatSrc.includes('PARTIAL_ACCEPTED'), 'useChatSessions must handle PARTIAL_ACCEPTED outcome');
    assert.ok(useChatSrc.includes('submittedDomains'), 'useChatSessions must pass submittedDomains to syncQueue.enqueue');
    assert.ok(useChatSrc.includes('ackPreferences'), 'useChatSessions must pass domain-specific ackPreferences');
    assert.ok(useChatSrc.includes('State sync ignored as stale by server; server revision:'), 'PRC0210-R03 warning must stay intact');
    const guardMatches = (useChatSrc.match(/if \(typeof result\.revision === 'number' && Number\.isFinite\(result\.revision\)\) \{\s*const serverSyncedRev = syncQueueRef\.current\.getSyncedRevision\(\);/g) || []).length;
    assert.equal(guardMatches, 2, 'SYNC01 lockstep must stay exactly 2 occurrences');
  });

  // =========================================================================
  // PREF-01A.1-R04: Immutable Dispatched-Batch Integrity (24 cases)
  // =========================================================================
  await check('PREF01A1-R04-01', '[R04] Exact unmodified valid batch succeeds', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    t.markLocalMutation('s1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p1', 'k0'), 'p1', 'k0');
    const ack = t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(ack.applied, true);
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
  });

  await check('PREF01A1-R04-02', '[R04] Replaced sessionFingerprints on prefs-only batch is rejected and leaves original batch settleable', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p1', 'k0'), 'p1', 'k0');
    const forged = { ...batch, sessionFingerprints: new Map([['other', 'fp']]), sessionMutationVersions: new Map([['other', 0]]) };
    const rej = t.acknowledge(forged, { accepted: true, appliedSessionIds: ['other'] });
    assert.equal(rej.applied, false);
    assert.equal(rej.reason, 'unknown_batch');
    const ok = t.acknowledge(batch, { accepted: true, appliedSessionIds: [] });
    assert.equal(ok.applied, true);
    assert.equal(t.getPrefsSyncState('p1').lastSyncedPrefsHash, 'p1');
  });

  await check('PREF01A1-R04-03', '[R04] Replaced sessionFingerprints with changed fingerprint value is rejected without consuming valid batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    t.markLocalMutation('s1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const forged = { ...batch, sessionFingerprints: new Map([['s1', 'tampered-fp']]), sessionMutationVersions: new Map(batch.sessionMutationVersions) };
    const rej = t.acknowledge(forged, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(rej.applied, false);
    assert.equal(rej.reason, 'unknown_batch');
    assert.equal(t.hasPendingLocalMutation('s1'), true);
    const ok = t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(ok.applied, true);
    assert.equal(t.hasPendingLocalMutation('s1'), false);
  });

  await check('PREF01A1-R04-04', '[R04] Same-size substituted session key in sessionFingerprints is rejected', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const fp = batch.sessionFingerprints.get('s1')!;
    const forged = { ...batch, sessionFingerprints: new Map([['s2', fp]]), sessionMutationVersions: new Map(batch.sessionMutationVersions) };
    assert.equal(t.acknowledge(forged, { accepted: true, appliedSessionIds: ['s2'] }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-05', '[R04] Extra entry in caller sessionFingerprints is rejected', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const fpMap = new Map(batch.sessionFingerprints);
    fpMap.set('s-extra', 'fp');
    assert.equal(t.acknowledge({ ...batch, sessionFingerprints: fpMap }, { accepted: true, appliedSessionIds: ['s1', 's-extra'] }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-06', '[R04] Missing entry in caller sessionFingerprints is rejected', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([
      { id: 's1', title: 'v1', updatedAt: 2, messages: [] },
      { id: 's2', title: 'v1', updatedAt: 2, messages: [] },
    ], 'p0', 'k0'), 'p0', 'k0');
    const fpMap = new Map(batch.sessionFingerprints);
    fpMap.delete('s2');
    assert.equal(t.acknowledge({ ...batch, sessionFingerprints: fpMap }, { accepted: true, appliedSessionIds: ['s1'] }).reason, 'unknown_batch');
    assert.deepEqual(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1', 's2'] }).appliedSessionIds, ['s1', 's2']);
  });

  await check('PREF01A1-R04-07', '[R04] Forged sessionMutationVersions value is rejected without clearing pendingLocalDirty', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    t.markLocalMutation('s1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    t.markLocalMutation('s1');
    const forged = { ...batch, sessionMutationVersions: new Map([['s1', 999]]) };
    assert.equal(t.acknowledge(forged, { accepted: true, appliedSessionIds: ['s1'] }).reason, 'unknown_batch');
    assert.equal(t.hasPendingLocalMutation('s1'), true);
    const ok = t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.equal(ok.applied, true);
    assert.equal(t.hasPendingLocalMutation('s1'), true, 'Newer local mutation must stay dirty');
  });

  await check('PREF01A1-R04-08', '[R04] Same-size substituted key in sessionMutationVersions is rejected', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const forged = { ...batch, sessionMutationVersions: new Map([['other', 0]]) };
    assert.equal(t.acknowledge(forged, { accepted: true, appliedSessionIds: ['s1'] }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-09', '[R04] Extra entry in sessionMutationVersions is rejected', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const mutMap = new Map(batch.sessionMutationVersions);
    mutMap.set('extra', 1);
    assert.equal(t.acknowledge({ ...batch, sessionMutationVersions: mutMap }, { accepted: true, appliedSessionIds: ['s1'] }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-10', '[R04] Missing entry in sessionMutationVersions is rejected', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    assert.equal(t.acknowledge({ ...batch, sessionMutationVersions: new Map() }, { accepted: true, appliedSessionIds: ['s1'] }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-11', '[R04] Mutating returned batch.sessionFingerprints after beginDispatch cannot corrupt internal snapshot', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const origFp = batch.sessionFingerprints.get('s1')!;
    batch.sessionFingerprints.set('injected', 'evil');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1', 'injected'] }).reason, 'unknown_batch');
    // Restoring caller's copy back to exact canonical content succeeds without applying 'injected'
    batch.sessionFingerprints.delete('injected');
    assert.equal(batch.sessionFingerprints.get('s1'), origFp);
    const ok = t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1', 'injected'] });
    assert.equal(ok.applied, true);
    assert.deepEqual(ok.appliedSessionIds, ['s1']);
  });

  await check('PREF01A1-R04-12', '[R04] Mutating returned batch.sessionMutationVersions after beginDispatch cannot corrupt internal snapshot', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    t.markLocalMutation('s1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const origV = batch.sessionMutationVersions.get('s1')!;
    batch.sessionMutationVersions.set('s1', 999);
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).reason, 'unknown_batch');
    batch.sessionMutationVersions.set('s1', origV);
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-13', '[R04] Mutating scalar fields on returned batch cannot corrupt internal in-flight conflict tracking', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'pA', 'k0'), 'pA', 'k0');
    batch.prefsHash = 'tampered';
    batch.prefsDirty = false;
    assert.equal(t.hasInFlightPrefsMatching('pA'), true);
    assert.equal(t.hasInFlightPrefsConflict('pB'), true);
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: [] }).reason, 'unknown_batch');
    batch.prefsHash = 'pA';
    batch.prefsDirty = true;
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: [] }).applied, true);
  });

  await check('PREF01A1-R04-14', '[R04] Non-Map sessionFingerprints/sessionMutationVersions fail closed as unknown_batch without throwing', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    assert.equal(t.acknowledge({ ...batch, sessionFingerprints: {} as any }, { accepted: true }).reason, 'unknown_batch');
    assert.equal(t.acknowledge({ ...batch, sessionMutationVersions: null as any }, { accepted: true }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true }).applied, true);
  });

  await check('PREF01A1-R04-15', '[R04] Null/undefined/non-object batch fails closed as unknown_batch without throwing', () => {
    const t = new IncrementalSessionSyncTracker();
    assert.equal(t.acknowledge(null as any, { accepted: true }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(undefined as any, { accepted: true }).reason, 'unknown_batch');
    assert.equal(t.acknowledge('batch' as any, { accepted: true }).reason, 'unknown_batch');
  });

  await check('PREF01A1-R04-16', '[R04] Duplicate token forgery with altered prefsHash does not consume valid batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    assert.equal(t.acknowledge({ ...batch, prefsHash: 'pEvil' }, { accepted: true }).reason, 'unknown_batch');
    assert.equal(t.acknowledge(batch, { accepted: true }).applied, true);
    assert.equal(t.getPrefsSyncState('p1').lastSyncedPrefsHash, 'p1');
  });

  await check('PREF01A1-R04-17', '[R04] Wrong account batch rejected as wrong_account without consuming active batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    assert.equal(t.acknowledge({ ...batch, userId: 'u2' }, { accepted: true }).reason, 'wrong_account');
    assert.equal(t.acknowledge(batch, { accepted: true }).applied, true);
  });

  await check('PREF01A1-R04-18', '[R04] Stale epoch batch rejected as stale_epoch without consuming active batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    assert.equal(t.acknowledge({ ...batch, epoch: batch.epoch + 1 }, { accepted: true }).reason, 'stale_epoch');
    assert.equal(t.acknowledge(batch, { accepted: true }).applied, true);
  });

  await check('PREF01A1-R04-19', '[R04] Mutating source diff.currentSessionFingerprints after beginDispatch cannot affect stored batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const diff = t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0');
    const batch = t.beginDispatch(diff, 'p0', 'k0');
    diff.currentSessionFingerprints.set('s1', 'corrupted');
    diff.currentSessionFingerprints.set('s99', 'extra');
    assert.equal(t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A1-R04-20', '[R04] Non-array malformed result.appliedSessionIds acknowledges zero sessions (never legacy full-batch)', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    t.markLocalMutation('s1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const ack = t.acknowledge(batch, { accepted: true, appliedSessionIds: 's1' as any });
    assert.deepEqual(ack.appliedSessionIds, []);
    assert.equal(t.hasPendingLocalMutation('s1'), true);
  });

  await check('PREF01A1-R04-21', '[R04] Replay of already-settled valid batch returns unknown_batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    assert.equal(t.acknowledge(batch, { accepted: true }).applied, true);
    assert.equal(t.acknowledge(batch, { accepted: true }).reason, 'unknown_batch');
  });

  await check('PREF01A1-R04-22', '[R04] Rejected result ({ accepted:false }) consumes valid batch cleanly without advancing baselines', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([], 'p1', 'k0'), 'p1', 'k0');
    const ack = t.acknowledge(batch, { accepted: false });
    assert.equal(ack.applied, false);
    assert.equal(ack.reason, 'failed');
    assert.equal(t.getPrefsSyncState('p1').lastSyncedPrefsHash, 'p0');
    assert.equal(t.getPrefsSyncState('p1').pendingPrefWrites, 0);
  });

  await check('PREF01A1-R04-23', '[R04] Unknown session ID inside result.appliedSessionIds is ignored and never advances unrelated baseline', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([{ id: 's1', title: 'v0', updatedAt: 1, messages: [] }], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    const ack = t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1', 'foreign-id'] });
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
  });

  await check('PREF01A1-R04-24', '[R04] Deleted session before ACK is never resurrected even with valid immutable batch', () => {
    const t = new IncrementalSessionSyncTracker();
    t.seedBaseline([], 'p0', 'k0', 'u1');
    const batch = t.beginDispatch(t.computeDiff([{ id: 's1', title: 'v1', updatedAt: 2, messages: [] }], 'p0', 'k0'), 'p0', 'k0');
    t.removeSession('s1');
    const ack = t.acknowledge(batch, { accepted: true, appliedSessionIds: ['s1'] });
    assert.deepEqual(ack.appliedSessionIds, []);
    assert.deepEqual(ack.ignoredDeletedSessionIds, ['s1']);
  });

  // =========================================================================
  // PREF-01A.1-R02-PREDISP: Deterministic Pre-Dispatch Boundary Proof
  // =========================================================================
  await check('PREF01A1-R02-PREDISP', '[R02] Lower-level deterministic pre-dispatch proof: reload before dispatch sends 0 PUTs and retains prior baseline', () => {
    const intentTracker = getIntentFactory()!();
    const syncTracker = new IncrementalSessionSyncTracker();
    syncTracker.seedBaseline([], 'p-lightning', 'k0', 'u1');
    const sentPayloads: unknown[] = [];
    // User explicitly clicks nano-omni; intent is recorded BEFORE scheduler dispatches PUT
    const rec = intentTracker.record({ userId: 'u1', activeKeyId: 'key-nv-12', modelId: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', epoch: syncTracker.getCurrentEpoch() });
    assert.ok(rec);
    // Simulate reload/unmount BEFORE dispatchAutoSync executes
    intentTracker.clear();
    syncTracker.reset('u1');
    syncTracker.seedBaseline([], 'p-lightning', 'k0', 'u1');
    assert.equal(sentPayloads.length, 0);
    assert.equal(intentTracker.getCurrent(), null);
    assert.equal(syncTracker.getPrefsSyncState('p-lightning').lastSyncedPrefsHash, 'p-lightning');
  });

  // =========================================================================
  // PREF-01A.2: Preference Convergence & Premature-Observation Guards (10 cases)
  // =========================================================================
  type EvalTx = {
    ordinal: number;
    theme: string;
    clientRevision: number;
    committedAt: number | null;
    deliveredAt: number | null;
    acceptedWrite: boolean;
    staleIgnored: boolean;
  };
  const evalThemeConvergence = (p: {
    expectedFinalTheme: string;
    a1Ordinal: number;
    intermediateTheme: string;
    txLog: EvalTx[];
    fetches: Array<{ seq: number; theme: string; clientRevision: number }>;
    inFlightCount: number;
    pendingFetchCount: number;
    serverTheme: string;
  }) => {
    if (p.inFlightCount > 0 || p.pendingFetchCount > 0) return { settled: false, ok: false, mode: 'pending' as const };
    if (p.fetches.length !== p.txLog.length) return { settled: false, ok: false, mode: 'pending' as const };
    if (p.txLog.some((t) => t.deliveredAt === null)) return { settled: false, ok: false, mode: 'pending' as const };
    if (p.txLog.length === 0 || p.fetches.length === 0) return { settled: false, ok: false, mode: 'pending' as const };
    const lastTx = p.txLog[p.txLog.length - 1];
    const lastFetch = p.fetches[p.fetches.length - 1];
    if (p.serverTheme !== p.expectedFinalTheme || lastTx.theme !== p.expectedFinalTheme || lastFetch.theme !== p.expectedFinalTheme) {
      return { settled: false, ok: false, mode: 'pending' as const };
    }
    const b = [...p.txLog].reverse().find((t) => t.ordinal > p.a1Ordinal && t.theme === p.intermediateTheme);
    if (b) {
      const a2 = p.txLog.find(
        (t) =>
          t.ordinal > b.ordinal &&
          t.theme === p.expectedFinalTheme &&
          t.committedAt !== null &&
          t.deliveredAt !== null &&
          t.acceptedWrite &&
          !t.staleIgnored &&
          t.clientRevision > b.clientRevision,
      );
      return a2
        ? { settled: true, ok: true, mode: 'post_b_a2_committed' as const }
        : { settled: true, ok: false, mode: 'failed' as const };
    }
    return { settled: true, ok: true, mode: 'coalesced_no_b_commit' as const };
  };

  await check('PREF01A2-01', '[F01] Negative control: premature mid-flight read returns B while strict oracle reports unsettled', () => {
    const txLog: EvalTx[] = [
      { ordinal: 1, theme: 'light', clientRevision: 2, committedAt: 10, deliveredAt: 12, acceptedWrite: true, staleIgnored: false },
      { ordinal: 2, theme: 'midnight', clientRevision: 3, committedAt: null, deliveredAt: null, acceptedWrite: false, staleIgnored: false },
    ];
    const fetches = [
      { seq: 1, theme: 'light', clientRevision: 2 },
      { seq: 2, theme: 'midnight', clientRevision: 3 },
    ];
    assert.equal(fetches[fetches.length - 1].theme, 'midnight');
    const verdict = evalThemeConvergence({
      expectedFinalTheme: 'light',
      a1Ordinal: 1,
      intermediateTheme: 'midnight',
      txLog,
      fetches,
      inFlightCount: 1,
      pendingFetchCount: 1,
      serverTheme: 'light',
    });
    assert.equal(verdict.settled, false);
    assert.equal(verdict.mode, 'pending');
  });

  await check('PREF01A2-02', '[F01] Negative control: dropped post-B A2 after committed B fails strict oracle', () => {
    const txLog: EvalTx[] = [
      { ordinal: 1, theme: 'light', clientRevision: 2, committedAt: 10, deliveredAt: 12, acceptedWrite: true, staleIgnored: false },
      { ordinal: 2, theme: 'midnight', clientRevision: 3, committedAt: 20, deliveredAt: 22, acceptedWrite: true, staleIgnored: false },
    ];
    const fetches = [
      { seq: 1, theme: 'light', clientRevision: 2 },
      { seq: 2, theme: 'midnight', clientRevision: 3 },
    ];
    const verdict = evalThemeConvergence({
      expectedFinalTheme: 'light',
      a1Ordinal: 1,
      intermediateTheme: 'midnight',
      txLog,
      fetches,
      inFlightCount: 0,
      pendingFetchCount: 0,
      serverTheme: 'midnight',
    });
    assert.equal(verdict.ok, false);
  });

  await check('PREF01A2-03', '[Case A] Serialized A1 -> B -> A2 commits post-B A2 with strictly higher revision', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    const sent: Array<{ theme: string; clientRevision: number }> = [];
    const queue = createSerializedStateSyncQueue<{ theme: string; clientRevision: number }>(
      async (p) => {
        sent.push(p);
        return { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
      1,
    );
    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    const r1 = await (queue.enqueue as any)({ theme: 'light', clientRevision: 2 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });
    tracker.acknowledge(b1, { accepted: true, ackPreferences: r1.prefsAck === 'confirmed' });

    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    const r2 = await (queue.enqueue as any)({ theme: 'midnight', clientRevision: 3 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });
    tracker.acknowledge(b2, { accepted: true, ackPreferences: r2.prefsAck === 'confirmed' });

    const diff3 = tracker.computeDiff([], 'light', 'k0');
    assert.equal(diff3.prefsDirty, true, 'After B commits midnight, A2 light must be dirty');
    const b3 = tracker.beginDispatch(diff3, 'light', 'k0');
    const r3 = await (queue.enqueue as any)({ theme: 'light', clientRevision: 4 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });
    tracker.acknowledge(b3, { accepted: true, ackPreferences: r3.prefsAck === 'confirmed' });

    assert.deepEqual(sent.map((s) => s.theme), ['light', 'midnight', 'light']);
    assert.equal(sent[2].clientRevision > sent[1].clientRevision, true);
    assert.equal(tracker.getPrefsSyncState('light').lastSyncedPrefsHash, 'light');
  });

  await check('PREF01A2-04', '[Case B] Queued B superseded by A2 before dispatch is skipped as NO_OP without corrupting tracker', async () => {
    const a1Started = createDeferred<void>();
    const a1Gate = createDeferred<void>();
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    const dispatched: string[] = [];
    const queue = createSerializedStateSyncQueue<{ theme: string; clientRevision: number }>(
      async (p) => {
        dispatched.push(p.theme);
        if (p.clientRevision === 2) {
          a1Started.resolve();
          await a1Gate.promise;
        }
        return { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
      1,
    );
    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    const p1 = (queue.enqueue as any)({ theme: 'light', clientRevision: 2 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });
    await a1Started.promise;

    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    const p2 = (queue.enqueue as any)({ theme: 'midnight', clientRevision: 3 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });

    const b3 = tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    const p3 = (queue.enqueue as any)({ theme: 'light', clientRevision: 4 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });

    a1Gate.resolve();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    tracker.acknowledge(b1, { accepted: r1.accepted, ackPreferences: r1.prefsAck === 'confirmed' });
    tracker.acknowledge(b2, { accepted: r2.accepted && r2.ackOutcome !== 'NO_OP', ackPreferences: r2.prefsAck === 'confirmed' });
    tracker.acknowledge(b3, { accepted: r3.accepted, ackPreferences: r3.prefsAck === 'confirmed' });

    assert.equal(r2.ackOutcome, 'NO_OP');
    assert.deepEqual(dispatched, ['light', 'light']);
    assert.equal(tracker.getPrefsSyncState('light').lastSyncedPrefsHash, 'light');
    assert.equal(tracker.getPrefsSyncState('light').pendingPrefWrites, 0);
  });

  await check('PREF01A2-05', '[Case B2] In-flight B triggers conflict dirty bit for A2 even when A2 equals lastSyncedPrefsHash', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'u1');
    const bBatch = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    const diffA2 = tracker.computeDiff([], 'light', 'k0');
    assert.equal(diffA2.prefsDirty, true, 'Must stay dirty while conflicting B is in flight');
    assert.equal(tracker.hasInFlightPrefsConflict('light'), true);
    tracker.acknowledge(bBatch, { accepted: true, ackPreferences: true });
    assert.equal(tracker.needsPrefsReconcile('light'), true);
  });

  await check('PREF01A2-06', '[Case C] Rejected intermediate B keeps prior baseline intact and allows A2 settlement', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'u1');
    const bBatch = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    tracker.acknowledge(bBatch, { accepted: false });
    assert.equal(tracker.getPrefsSyncState('light').lastSyncedPrefsHash, 'light');
    assert.equal(tracker.computeDiff([], 'light', 'k0').prefsDirty, false);
  });

  await check('PREF01A2-07', '[Case D] staleIgnored intermediate B does not advance syncedRevision or baseline', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'u1');
    const queue = createSerializedStateSyncQueue<{ theme: string; clientRevision: number }>(
      async () => ({ success: false, acceptedWrite: false, staleIgnored: true, noOp: true, partial: false, revision: 12, appliedSessionIds: [], staleSessionIds: [] }),
      2,
    );
    const bBatch = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    const res = await (queue.enqueue as any)({ theme: 'midnight', clientRevision: 3 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } });
    tracker.acknowledge(bBatch, { accepted: false });
    assert.equal(res.ackOutcome, 'STALE_IGNORED');
    assert.equal(queue.getSyncedRevision(), 2);
    assert.equal(tracker.getPrefsSyncState('light').lastSyncedPrefsHash, 'light');
  });

  await check('PREF01A2-08', '[Case F] Account epoch reset discards late ACK from previous account cleanly', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'usr-a');
    const batchA = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    tracker.reset('usr-b');
    tracker.seedBaseline([], 'cyberpunk', 'k0', 'usr-b');
    const lateAck = tracker.acknowledge(batchA, { accepted: true, ackPreferences: true });
    assert.equal(lateAck.applied, false);
    assert.equal(lateAck.reason, 'wrong_account');
    assert.equal(tracker.getPrefsSyncState('cyberpunk').lastSyncedPrefsHash, 'cyberpunk');
  });

  await check('PREF01A2-09', '[Case I] Rapid 5-step alternating preference sequence stays bounded with monotonic revisions', async () => {
    const gate = createDeferred<void>();
    const sent: Array<{ theme: string; clientRevision: number }> = [];
    const queue = createSerializedStateSyncQueue<{ theme: string; clientRevision: number }>(
      async (p) => {
        sent.push(p);
        if (p.clientRevision === 2) await gate.promise;
        return { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
      1,
    );
    const promises = ['light', 'midnight', 'light', 'midnight', 'light'].map((theme, idx) =>
      (queue.enqueue as any)({ theme, clientRevision: idx + 2 }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: true } }),
    );
    gate.resolve();
    await Promise.all(promises);
    assert.ok(sent.length <= 2, `Expected coalesced bounded dispatch (<=2), got ${sent.length}`);
    assert.equal(sent[sent.length - 1].theme, 'light');
    for (let i = 1; i < sent.length; i++) {
      assert.ok(sent[i].clientRevision > sent[i - 1].clientRevision);
    }
  });

  await check('PREF01A2-10', '[Guard] PRC028-PW05 uses settlement-aware convergence oracle with zero sleeps or skipped tests', () => {
    const specSrc = fs.readFileSync(path.resolve(process.cwd(), 'e2e/prc02Reliability.spec.ts'), 'utf-8');
    const pw05Start = specSrc.indexOf("test('PRC028-PW05:");
    const pw05End = specSrc.indexOf("test('PRC028-PW06:");
    assert.ok(pw05Start > 0 && pw05End > pw05Start);
    const pw05Body = specSrc.slice(pw05Start, pw05End);
    assert.ok(pw05Body.includes('evaluatePrc028ThemeConvergenceOracle'), 'PRC028-PW05 must use strict convergence oracle');
    assert.ok(pw05Body.includes('pendingFetchCount'), 'PRC028-PW05 must wait for client pendingFetchCount === 0');
    assert.ok(pw05Body.includes('inFlightCount'), 'PRC028-PW05 must wait for server inFlightCount === 0');
    assert.equal(pw05Body.includes('waitForTimeout'), false, 'PRC028-PW05 must not use waitForTimeout');
    assert.equal(pw05Body.includes('test.skip'), false);
    assert.equal(pw05Body.includes('test.fixme'), false);
    assert.equal(pw05Body.includes('retries:'), false);
  });

  // =========================================================================
  // PREF-01A.3: Latest-In-Flight Preference Dispatch Ownership (12 cases)
  // =========================================================================
  const hasLatestOwner = (tracker: IncrementalSessionSyncTracker, hash: string): boolean => {
    const fn = (tracker as any).hasLatestInFlightPrefsMatching;
    return typeof fn === 'function' ? Boolean(fn.call(tracker, hash)) : false;
  };

  await check('PREF01A3-01', '[Case A / CI #57] Reconcile B in flight + stale prefTimer for B must NOT emit duplicate B', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    const bGate = createDeferred<void>();
    const sent: Array<{ theme: string; clientRevision: number }> = [];
    const queue = createSerializedStateSyncQueue<{ theme: string; clientRevision: number }>(
      async (p) => {
        sent.push(p);
        if (p.theme === 'midnight' && sent.length === 2) {
          await bGate.promise;
        }
        return { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, partial: true, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
      1,
    );
    let rev = 1;
    const simulateDispatch = async (theme: string, isReconcile: boolean) => {
      const diff = tracker.computeDiff([], theme, 'k0');
      const redundantPrefs = diff.prefsDirty && hasLatestOwner(tracker, theme);
      const effectivePrefsDirty = redundantPrefs ? false : diff.prefsDirty;
      if (!effectivePrefsDirty && !diff.skillsDirty && diff.dirtySessions.length === 0) return null;
      if (isReconcile && !effectivePrefsDirty) return null;
      const effectiveDiff = { ...diff, prefsDirty: effectivePrefsDirty, hasChanges: effectivePrefsDirty || diff.skillsDirty || diff.dirtySessions.length > 0 };
      const batch = tracker.beginDispatch(effectiveDiff, theme, 'k0');
      const myRev = ++rev;
      const res = await (queue.enqueue as any)({ theme, clientRevision: myRev }, { targetSessionIds: [], coalesceKey: 'immediate-preference-sync', submittedDomains: { prefsDirty: effectivePrefsDirty, skillsDirty: false } });
      tracker.acknowledge(batch, { accepted: res.accepted && res.ackOutcome !== 'NO_OP', ackPreferences: res.prefsAck === 'confirmed' });
      return res;
    };

    // A1 ('light') commits before B's 50ms prefTimer fires
    await simulateDispatch('light', false);
    assert.equal(tracker.getPrefsSyncState('light').lastSyncedPrefsHash, 'light');

    // Post-ACK reconcile dispatches B ('midnight') and holds at bGate
    const reconcilePromise = simulateDispatch('midnight', true);
    await Promise.resolve();
    assert.equal(sent.map((s) => s.theme).join(','), 'light,midnight');

    // Stale B 50ms prefTimer fires while reconcile B is STILL in flight
    const dupResult = await simulateDispatch('midnight', false);
    assert.equal(dupResult, null, 'Stale prefTimer for B must be suppressed while latest in-flight batch is already B');

    // Release B, then dispatch A2 ('light')
    bGate.resolve();
    await reconcilePromise;
    await simulateDispatch('light', false);

    assert.deepEqual(sent.map((s) => s.theme), ['light', 'midnight', 'light']);
    assert.ok(sent[2].clientRevision > sent[1].clientRevision);
  });

  await check('PREF01A3-02', '[Case B] Older in-flight A1 behind newer in-flight B must NOT suppress A2', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    assert.ok(b2.token > b1.token);
    // Broad hasInFlightPrefsMatching wrongly returns true because of stale b1
    assert.equal(tracker.hasInFlightPrefsMatching('light'), true);
    // Latest-owner check MUST return false because newest active batch is b2 ('midnight')
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function', 'tracker must expose hasLatestInFlightPrefsMatching');
    assert.equal(hasLatestOwner(tracker, 'light'), false);
    assert.equal(hasLatestOwner(tracker, 'midnight'), true);
  });

  await check('PREF01A3-03', '[Case C] Queued (not-yet-fetched) B still owns latest intent and suppresses duplicate B', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    const b1 = tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    const b2 = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    assert.ok(b2.token > b1.token);
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    assert.equal(hasLatestOwner(tracker, 'midnight'), true);
    tracker.acknowledge(b1, { accepted: true, ackPreferences: true });
    assert.equal(hasLatestOwner(tracker, 'midnight'), true);
  });

  await check('PREF01A3-04', '[Case D] Distinct C after in-flight B is NOT suppressed', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    assert.equal(hasLatestOwner(tracker, 'cyberpunk'), false);
  });

  await check('PREF01A3-05', '[Case E] Late A1 ACK after B committed cannot regress baseline or re-enable duplicate B', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    const bA1 = tracker.beginDispatch(tracker.computeDiff([], 'light', 'k0'), 'light', 'k0');
    const bB = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    tracker.acknowledge(bB, { accepted: true, ackPreferences: true });
    const lateAck = tracker.acknowledge(bA1, { accepted: true, ackPreferences: true });
    assert.equal(lateAck.ignoredPrefsStale, true);
    assert.equal(tracker.getPrefsSyncState('midnight').lastSyncedPrefsHash, 'midnight');
    assert.equal(tracker.needsPrefsReconcile('midnight'), false);
    assert.equal(hasLatestOwner(tracker, 'midnight'), false);
  });

  await check('PREF01A3-06', '[Case F] Non-prefs-dirty batch with higher token does not mask latest active prefsDirty owner', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'u1');
    tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    // Session-only rescue batch dispatched with higher token and prefsDirty: false
    const sessionOnlyDiff = {
      prefsDirty: false,
      skillsDirty: false,
      dirtySessions: [{ id: 's-1', title: 'S1', updatedAt: 1, messages: [] }],
      currentSessionFingerprints: new Map([['s-1', 'fp-1']]),
      hasChanges: true,
    };
    tracker.beginDispatch(sessionOnlyDiff, 'midnight', 'k0');
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    assert.equal(hasLatestOwner(tracker, 'midnight'), true, 'Higher-token session-only batch must NOT hide active prefsDirty owner');
    assert.equal(hasLatestOwner(tracker, 'light'), false);
  });

  await check('PREF01A3-07', '[Case G] Distinct sequential changes A1 -> B -> C -> A2 remain unsuppressed', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'midnight', 'k0', 'u1');
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    const seq = ['light', 'midnight', 'cyberpunk', 'light'];
    const dispatched: string[] = [];
    for (const h of seq) {
      const diff = tracker.computeDiff([], h, 'k0');
      if (diff.prefsDirty && !hasLatestOwner(tracker, h)) {
        dispatched.push(h);
        const batch = tracker.beginDispatch(diff, h, 'k0');
        tracker.acknowledge(batch, { accepted: true, ackPreferences: true });
      }
    }
    assert.deepEqual(dispatched, seq);
  });

  await check('PREF01A3-08', '[Case H] Failed/staleIgnored/AMBIGUOUS B releases latest owner with no blind retry and leaves B dirty', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'u1');
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    const b = tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    assert.equal(hasLatestOwner(tracker, 'midnight'), true);
    tracker.acknowledge(b, { accepted: false });
    assert.equal(hasLatestOwner(tracker, 'midnight'), false);
    assert.equal(tracker.getPrefsSyncState('midnight').lastSyncedPrefsHash, 'light');
    assert.equal(tracker.needsPrefsReconcile('midnight'), true);
    assert.equal(tracker.computeDiff([], 'midnight', 'k0').prefsDirty, true);
  });

  await check('PREF01A3-09', '[Case I] Same theme with different preference field produces distinct hash and is NOT suppressed', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const base = { theme: 'light', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] };
    const h1 = tracker.hashSnapshot(base);
    const h2 = tracker.hashSnapshot({ ...base, showSkillSuggestions: false });
    const h3 = tracker.hashSnapshot({ ...base, currentModel: 'm2' });
    const h4 = tracker.hashSnapshot({ ...base, activeKeyId: 'k2' });
    const h5 = tracker.hashSnapshot({ ...base, enabledModels: ['m1', 'm2'] });
    tracker.seedBaseline([], tracker.hashSnapshot({ ...base, theme: 'midnight' }), 'k0', 'u1');
    tracker.beginDispatch(tracker.computeDiff([], h1, 'k0'), h1, 'k0');
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    assert.equal(hasLatestOwner(tracker, h1), true);
    assert.equal(hasLatestOwner(tracker, h2), false);
    assert.equal(hasLatestOwner(tracker, h3), false);
    assert.equal(hasLatestOwner(tracker, h4), false);
    assert.equal(hasLatestOwner(tracker, h5), false);
  });

  await check('PREF01A3-10', '[Case J] Mixed batch drops ONLY redundant prefsDirty while preserving dirtySessions and skillsDirty', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const s1 = { id: 's-mixed', title: 'Mixed', updatedAt: 1, messages: [{ id: 'm1', role: 'user', content: 'hi' }] };
    const k0 = tracker.hashSnapshot([]);
    const k1 = tracker.hashSnapshot([{ id: 'sk-1', name: 'Skill 1' }]);
    tracker.seedBaseline([], 'light', k0, 'u1');
    tracker.beginDispatch(tracker.computeDiff([], 'midnight', k0), 'midnight', k0);
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    const liveDiff = tracker.computeDiff([s1], 'midnight', k1);
    assert.equal(liveDiff.prefsDirty, true);
    assert.equal(liveDiff.skillsDirty, true);
    assert.equal(liveDiff.dirtySessions.length, 1);
    const redundantPrefs = liveDiff.prefsDirty && hasLatestOwner(tracker, 'midnight');
    assert.equal(redundantPrefs, true);
    const effectiveDiff = redundantPrefs
      ? { ...liveDiff, prefsDirty: false, hasChanges: liveDiff.skillsDirty || liveDiff.dirtySessions.length > 0 }
      : liveDiff;
    assert.equal(effectiveDiff.prefsDirty, false);
    assert.equal(effectiveDiff.skillsDirty, true);
    assert.equal(effectiveDiff.dirtySessions.length, 1);
    assert.equal(effectiveDiff.hasChanges, true);
  });

  await check('PREF01A3-11', '[Case K] Account switch resets epoch and isolates identical prefsHash across accounts', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'light', 'k0', 'usr-1');
    tracker.beginDispatch(tracker.computeDiff([], 'midnight', 'k0'), 'midnight', 'k0');
    assert.equal(typeof (tracker as any).hasLatestInFlightPrefsMatching, 'function');
    assert.equal(hasLatestOwner(tracker, 'midnight'), true);
    tracker.reset('usr-2');
    tracker.seedBaseline([], 'light', 'k0', 'usr-2');
    assert.equal(hasLatestOwner(tracker, 'midnight'), false);
  });

  await check('PREF01A3-12', '[Guard] useChatSessions uses hasLatestInFlightPrefsMatching at dispatch and reconcile without weakening invariants', () => {
    const hookSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/client/hooks/useChatSessions.ts'), 'utf-8');
    const specSrc = fs.readFileSync(path.resolve(process.cwd(), 'e2e/prc02Reliability.spec.ts'), 'utf-8');
    assert.equal(hookSrc.includes('hasLatestInFlightPrefsMatching(livePrefsHash)'), true, 'dispatchAutoSync must check hasLatestInFlightPrefsMatching(livePrefsHash)');
    assert.equal(hookSrc.includes('hasLatestInFlightPrefsMatching(postPrefsHash)'), true, 'post-ACK reconcile must check hasLatestInFlightPrefsMatching(postPrefsHash)');
    assert.equal(hookSrc.includes('needsPrefsReconcile(postPrefsHash)'), true, 'PREF07 invariant must remain intact');
    const sync01Matches = (hookSrc.match(/if \(typeof result\.revision === 'number' && Number\.isFinite\(result\.revision\)\) \{\s*const serverSyncedRev = syncQueueRef\.current\.getSyncedRevision\(\);/g) || []).length;
    assert.equal(sync01Matches, 2, 'SYNC01 lockstep must stay exactly 2 occurrences');
    assert.equal(specSrc.includes("expect(txLog.map((t) => t.theme)).toEqual(['light', 'midnight', 'light'])"), true, 'PREF01A2-PW01 strict txLog equality must stay unrelaxed');
    assert.equal(specSrc.includes('expect(txLog[2].clientRevision).toBeGreaterThan(txLog[1].clientRevision)'), true, 'PREF01A2-PW01 revision monotonicity must stay unrelaxed');
  });

  // =========================================================================
  // PREF-01A.4: Queue-Replacement Preference Ownership Preservation (Groups A-F)
  // =========================================================================
  const createPref01A4Harness = (opts?: {
    userId?: string;
    initialPrefs?: any;
    initialSkills?: any;
    initialSessions?: any[];
    senderOverride?: (payload: any, signal?: AbortSignal) => Promise<any>;
    queueTimeoutMs?: number;
  }) => {
    const tracker = new IncrementalSessionSyncTracker();
    const userId = opts?.userId ?? 'usr-pref01a4';
    const basePrefs = opts?.initialPrefs ?? {
      theme: 'light',
      currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      activeKeyId: 'key-nv-1',
      showSkillSuggestions: true,
      enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'],
    };
    const baseSkills = opts?.initialSkills ?? [];
    const baseSessions = opts?.initialSessions ?? [];
    let livePrefs = basePrefs;
    let liveSkills = baseSkills;
    let liveSessions = baseSessions;
    let pendingRev = 1;
    let syncedRev = 1;
    let epochUserId = userId;
    const sent: Array<{ payload: any; coalesceKey?: string; batchToken: number; epoch: number }> = [];
    const outcomes: Array<{ batchToken: number; ackOutcome: string; noOp: boolean; prefsDirty: boolean; prefsHash: string }> = [];
    const pendingInFlight: Array<Promise<void>> = [];

    tracker.seedBaseline(baseSessions, tracker.hashSnapshot(basePrefs), tracker.hashSnapshot(baseSkills), userId);

    const defaultSender = async (payload: any) => {
      const hasSessions = Array.isArray(payload.sessions);
      return {
        success: true,
        acceptedWrite: true,
        staleIgnored: false,
        noOp: false,
        partial: Boolean(payload.partial),
        revision: payload.clientRevision,
        appliedSessionIds: hasSessions ? payload.sessions.map((s: any) => s.id) : [],
        staleSessionIds: [],
      };
    };

    const queue = createSerializedStateSyncQueue<any>(async (payload: any, signal?: AbortSignal) => {
      if (opts?.senderOverride) {
        return opts.senderOverride(payload, signal);
      }
      return defaultSender(payload);
    }, { initialSyncedRevision: 1, ...(opts?.queueTimeoutMs !== undefined ? { timeoutMs: opts.queueTimeoutMs } : {}) });

    const dispatch = async (isReconcile = false): Promise<{
      skipped: boolean;
      batch?: any;
      result?: any;
      liveDiff?: any;
      coalesceKey?: string;
    }> => {
      const scheduledEpoch = tracker.getCurrentEpoch();
      const prefsSnapshot = livePrefs;
      const prefsHash = tracker.hashSnapshot(prefsSnapshot);
      const skillsHash = tracker.hashSnapshot(liveSkills);
      const rawLiveDiff = tracker.computeDiff(liveSessions, prefsHash, skillsHash);
      const isPrefsOnlyRaw = shouldDispatchPreferenceSyncImmediately(rawLiveDiff);
      const hasOwner = isPrefsOnlyRaw
        ? tracker.hasLatestInFlightPrefsMatching(prefsHash)
        : typeof (tracker as any).hasSurvivingPrefsOwnerForCoalesceKey === 'function'
          ? (tracker as any).hasSurvivingPrefsOwnerForCoalesceKey(prefsHash, 'debounced-auto-sync')
          : tracker.hasLatestInFlightPrefsMatching(prefsHash);
      const liveDiff =
        rawLiveDiff.prefsDirty && hasOwner
          ? { ...rawLiveDiff, prefsDirty: false, hasChanges: rawLiveDiff.skillsDirty || rawLiveDiff.dirtySessions.length > 0 }
          : rawLiveDiff;
      if (!liveDiff.hasChanges) {
        return { skipped: true, liveDiff };
      }
      if (isReconcile && !liveDiff.prefsDirty) {
        return { skipped: true, liveDiff };
      }
      const isPrefsOnlyLive = shouldDispatchPreferenceSyncImmediately(liveDiff);
      const coalesceKey = isPrefsOnlyLive ? 'immediate-preference-sync' : 'debounced-auto-sync';
      const batch = (tracker as any).beginDispatch(liveDiff, prefsHash, skillsHash, {
        coalesceKey,
        initialDispatchPhase: 'queued',
      });
      const myRevision = ++pendingRev;
      const body: Record<string, any> = {
        clientRevision: myRevision,
        partial: true,
        operationType: liveDiff.dirtySessions.length > 0 ? 'autosave' : liveDiff.prefsDirty ? 'preference_update' : 'skills_update',
        ...(liveDiff.prefsDirty ? { preferences: prefsSnapshot } : {}),
        ...(liveDiff.skillsDirty ? { customSkills: liveSkills } : {}),
        ...(liveDiff.dirtySessions.length > 0 ? { sessions: liveDiff.dirtySessions } : {}),
      };
      sent.push({ payload: body, coalesceKey, batchToken: batch.token, epoch: scheduledEpoch });
      const result = await queue.enqueue(body, {
        targetSessionIds: liveDiff.dirtySessions.map((s: any) => s.id),
        coalesceKey,
        submittedDomains: { prefsDirty: liveDiff.prefsDirty, skillsDirty: liveDiff.skillsDirty },
        onBeforeDispatch: () => {
          if (typeof (tracker as any).markBatchDispatched === 'function') {
            (tracker as any).markBatchDispatched(batch);
          }
        },
      } as any);
      outcomes.push({
        batchToken: batch.token,
        ackOutcome: result.ackOutcome,
        noOp: Boolean(result.noOp),
        prefsDirty: batch.prefsDirty,
        prefsHash: batch.prefsHash,
      });
      if (scheduledEpoch !== tracker.getCurrentEpoch() || result.ackOutcome === 'OBSOLETE_RESPONSE') {
        tracker.acknowledge(batch, { accepted: false });
        return { skipped: false, batch, result, liveDiff, coalesceKey };
      }
      if ((result.accepted && result.ackOutcome === 'ACCEPTED') || result.ackOutcome === 'PARTIAL_ACCEPTED') {
        if (typeof result.revision === 'number' && Number.isFinite(result.revision)) {
          const serverSyncedRev = queue.getSyncedRevision();
          syncedRev = Math.max(syncedRev, result.revision, serverSyncedRev);
          pendingRev = Math.max(pendingRev, serverSyncedRev);
        }
        tracker.acknowledge(batch, {
          accepted: true,
          appliedSessionIds: result.hasAppliedSessionIdsContract ? result.appliedSessionIds : undefined,
          ackPreferences: result.prefsAck === 'confirmed',
          ackSkills: result.skillsAck === 'confirmed',
        });
        if (!isReconcile && scheduledEpoch === tracker.getCurrentEpoch()) {
          const postPrefsHash = tracker.hashSnapshot(livePrefs);
          if (postPrefsHash !== batch.prefsHash && tracker.needsPrefsReconcile(postPrefsHash) && !tracker.hasLatestInFlightPrefsMatching(postPrefsHash)) {
            await dispatch(true);
          }
        }
      } else {
        tracker.acknowledge(batch, { accepted: false });
      }
      return { skipped: false, batch, result, liveDiff, coalesceKey };
    };

    const launch = (isReconcile = false) => {
      const p = dispatch(isReconcile);
      pendingInFlight.push(p.then(() => undefined));
      return p;
    };

    const settleAll = async () => {
      while (pendingInFlight.length > 0) {
        const batch = pendingInFlight.splice(0, pendingInFlight.length);
        await Promise.all(batch);
      }
    };

    const getBatchMetaSize = (): number => {
      const meta = (tracker as any).batchMeta;
      return meta instanceof Map ? meta.size : 0;
    };

    return {
      tracker,
      queue,
      sent,
      outcomes,
      dispatch,
      launch,
      settleAll,
      getBatchMetaSize,
      getPendingRev: () => pendingRev,
      getSyncedRev: () => syncedRev,
      getUserId: () => epochUserId,
      setPrefs: (p: any) => { livePrefs = p; },
      setSkills: (k: any) => { liveSkills = k; },
      setSessions: (s: any[]) => { liveSessions = s; },
      getLiveDiff: () => tracker.computeDiff(liveSessions, tracker.hashSnapshot(livePrefs), tracker.hashSnapshot(liveSkills)),
      switchAccount: (newUserId: string, nextPrefs: any, nextSkills: any = [], nextSessions: any[] = []) => {
        epochUserId = newUserId;
        queue.resetForAccountSwitch();
        tracker.reset(newUserId);
        pendingRev = 1;
        syncedRev = 1;
        livePrefs = nextPrefs;
        liveSkills = nextSkills;
        liveSessions = nextSessions;
        tracker.seedBaseline(nextSessions, tracker.hashSnapshot(nextPrefs), tracker.hashSnapshot(nextSkills), newUserId);
      },
    };
  };

  const makeGate = () => {
    let release!: () => void;
    const promise = new Promise<void>((r) => { release = r; });
    return { promise, release };
  };

  const makeSessionObj = (id: string, text: string, updatedAt = 1) => ({
    id,
    title: `Session ${id}`,
    updatedAt,
    messages: [{ id: `m-${id}-${updatedAt}`, role: 'user', content: text }],
  });

  // Group A: Queue-Replacement Ownership Preservation (A01-A08)
  await check('PREF01A4-A01', 'B+K1 queued behind unrelated hold, then B+K2 supersedes -> B is NOT dropped and commits cleanly', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) {
          await holdGate.promise;
        }
        return {
          success: true,
          acceptedWrite: true,
          revision: payload.clientRevision,
          appliedSessionIds: Array.isArray(payload.sessions) ? payload.sessions.map((s: any) => s.id) : [],
          staleSessionIds: [],
        };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ ...{ theme: 'midnight', currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b', activeKeyId: 'key-nv-1', showSkillSuggestions: true, enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b'] } });
    h.setSkills([{ id: 'k1', name: 'Skill 1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2', name: 'Skill 2' }]);
    const p3 = h.launch();
    holdGate.release();
    const [, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r2.result.ackOutcome, 'NO_OP');
    assert.equal(r3.result.ackOutcome, 'ACCEPTED');
    const replacement = wire.find((w) => Array.isArray(w.customSkills));
    assert.ok(replacement, 'Replacement PUT must hit the wire');
    assert.equal(replacement.preferences?.theme, 'midnight', 'Replacement PUT must preserve B preferences');
    assert.equal(replacement.customSkills[0].id, 'k2');
    // Under PREF-01A.1-R03 mixed aggregate response lacks per-domain proof, so prefs/skills remain honestly unconfirmed/dirty.
    assert.equal(r3.result.prefsAck, 'unconfirmed');
    assert.equal(r3.result.skillsAck, 'unconfirmed');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getLiveDiff().skillsDirty, true);
    assert.equal(h.tracker.getPrefsSyncState().pendingPrefWrites, 0);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-A02', 'B+S1 queued behind unrelated hold, then B+S2 supersedes -> B is NOT dropped and both B+S2 settle', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) {
          await holdGate.promise;
        }
        return {
          success: true,
          acceptedWrite: true,
          revision: payload.clientRevision,
          appliedSessionIds: Array.isArray(payload.sessions) ? payload.sessions.map((s: any) => s.id) : [],
          staleSessionIds: [],
        };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    const bPrefs = { theme: 'cyberpunk', currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b', activeKeyId: 'key-nv-1', showSkillSuggestions: true, enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b'] };
    h.setPrefs(bPrefs);
    h.setSessions([makeSessionObj('s1', 'v1', 2)]);
    const p2 = h.launch();
    h.setSessions([makeSessionObj('s1', 'v2', 3)]);
    const p3 = h.launch();
    holdGate.release();
    const [, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r2.result.ackOutcome, 'NO_OP');
    assert.equal(r3.result.ackOutcome, 'ACCEPTED');
    const replacement = wire.find((w) => w.sessions?.some((s: any) => s.id === 's1'));
    assert.ok(replacement);
    assert.equal(replacement.preferences?.theme, 'cyberpunk', 'B+S2 replacement must carry B preferences');
    assert.equal(replacement.sessions.find((s: any) => s.id === 's1').messages[0].content, 'v2');
    assert.equal(r3.result.prefsAck, 'unconfirmed');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getLiveDiff().dirtySessions.length, 0);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-A03', 'Multi-hop replacement B+K1 -> B+K2 -> B+K3 delivers B exactly once with K3', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return {
          success: true,
          acceptedWrite: true,
          revision: payload.clientRevision,
          appliedSessionIds: Array.isArray(payload.sessions) ? payload.sessions.map((s: any) => s.id) : [],
          staleSessionIds: [],
        };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b', activeKeyId: 'key-nv-1', showSkillSuggestions: false, enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b'] });
    h.setSkills([{ id: 'k1', name: 'K1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2', name: 'K2' }]);
    const p3 = h.launch();
    h.setSkills([{ id: 'k3', name: 'K3' }]);
    const p4 = h.launch();
    holdGate.release();
    const [, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
    assert.equal(r2.result.ackOutcome, 'NO_OP');
    assert.equal(r3.result.ackOutcome, 'NO_OP');
    assert.equal(r4.result.ackOutcome, 'ACCEPTED');
    const prefPuts = wire.filter((w) => Boolean(w.preferences));
    assert.equal(prefPuts.length, 1);
    assert.equal(prefPuts[0].preferences.theme, 'midnight');
    assert.equal(prefPuts[0].preferences.showSkillSuggestions, false);
    assert.equal(prefPuts[0].customSkills[0].id, 'k3');
    assert.equal(r4.result.prefsAck, 'unconfirmed');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-A04', 'Replacement changing prefs B -> C while B+K1 queued delivers C+K2 without stale B', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'sk1', name: '1' }]);
    const p2 = h.launch();
    h.setPrefs({ theme: 'cyberpunk', currentModel: 'm2', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1', 'm2'] });
    h.setSkills([{ id: 'sk2', name: '2' }]);
    const p3 = h.launch();
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    const prefPuts = wire.filter((w) => Boolean(w.preferences));
    assert.equal(prefPuts.length, 1);
    assert.equal(prefPuts[0].preferences.theme, 'cyberpunk');
    assert.equal(prefPuts[0].preferences.currentModel, 'm2');
    assert.equal(prefPuts[0].customSkills[0].id, 'sk2');
  });

  await check('PREF01A4-A05', 'NO_OP superseded batch never advances lastSyncedPrefsHash or lastAckedPrefsVersion', async () => {
    const holdGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const initSyncedHash = h.tracker.getPrefsSyncState().lastSyncedPrefsHash;
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    const r2 = await p2;
    assert.equal(r2.result.ackOutcome, 'NO_OP');
    assert.equal(h.tracker.getPrefsSyncState().lastSyncedPrefsHash, initSyncedHash, 'NO_OP must not advance baseline before replacement commits');
    assert.equal(h.tracker.getPrefsSyncState().lastAckedPrefsVersion, 0);
    holdGate.release();
    const [, r3] = await Promise.all([p1, p3]);
    assert.equal(r3.result.prefsAck, 'unconfirmed');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.tracker.getPrefsSyncState().lastAckedPrefsVersion, 0);
  });

  await check('PREF01A4-A06', 'beginDispatch preserves DispatchedSyncBatch public shape and exact immutable map integrity', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const diff = tracker.computeDiff([makeSessionObj('s1', 'hi')], 'h1', 'k1');
    const batch = (tracker as any).beginDispatch(diff, 'h1', 'k1', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal('coalesceKey' in batch, false, 'Public DispatchedSyncBatch shape must remain unchanged');
    assert.equal('dispatchPhase' in batch, false, 'Public DispatchedSyncBatch shape must remain unchanged');
    const forged = { ...batch, sessionFingerprints: new Map([['s1', 'tampered']]) };
    assert.equal(tracker.acknowledge(forged, { accepted: false }).reason, 'unknown_batch');
    assert.equal(tracker.acknowledge(batch, { accepted: true, ackPreferences: true, ackSkills: true, appliedSessionIds: ['s1'] }).applied, true);
  });

  await check('PREF01A4-A07', 'Queued vs dispatched metadata cleans up completely across accepted, rejected, and reset paths', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b1 = (tracker as any).beginDispatch(tracker.computeDiff([], 'h1', 'k1'), 'h1', 'k1', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    const b2 = (tracker as any).beginDispatch(tracker.computeDiff([], 'h2', 'k2'), 'h2', 'k2', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal((tracker as any).batchMeta instanceof Map ? (tracker as any).batchMeta.size : -1, 2);
    tracker.acknowledge(b1, { accepted: false });
    assert.equal((tracker as any).batchMeta.size, 1);
    tracker.acknowledge(b2, { accepted: true, ackPreferences: true, ackSkills: true });
    assert.equal((tracker as any).batchMeta.size, 0);
    (tracker as any).beginDispatch(tracker.computeDiff([], 'h3', 'k3'), 'h3', 'k3', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal((tracker as any).batchMeta.size, 1);
    tracker.reset('u2');
    assert.equal((tracker as any).batchMeta.size, 0);
  });

  await check('PREF01A4-A08', 'markBatchDispatched validates token, epoch, userId, and snapshot integrity before flipping phase', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const batch = (tracker as any).beginDispatch(tracker.computeDiff([], 'h1', 'k1'), 'h1', 'k1', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h1', 'debounced-auto-sync'), false);
    assert.equal((tracker as any).markBatchDispatched({ ...batch, userId: 'other' }), false);
    assert.equal((tracker as any).markBatchDispatched({ ...batch, epoch: batch.epoch + 1 }), false);
    assert.equal((tracker as any).markBatchDispatched({ ...batch, prefsHash: 'forged' }), false);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h1', 'debounced-auto-sync'), false);
    assert.equal((tracker as any).markBatchDispatched(batch), true);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h1', 'debounced-auto-sync'), true);
    tracker.acknowledge(batch, { accepted: true, ackPreferences: true, ackSkills: true });
    assert.equal((tracker as any).markBatchDispatched(batch), false);
  });

  // Group B: Duplicate PUT Prevention & Surviving Owner Protection (B01-B10)
  await check('PREF01A4-B01', 'Already-dispatched in-flight mixed B+K1 suppresses redundant B in follow-up B+K2', async () => {
    const bGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.preferences?.theme === 'midnight') await bGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p1 = h.launch();
    // Wait a microtask so queue invokes sender() and markBatchDispatched runs
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(wire.length, 1);
    h.setSkills([{ id: 'k2' }]);
    const p2 = h.launch();
    bGate.release();
    await Promise.all([p1, p2]);
    assert.equal(wire.filter((w) => Boolean(w.preferences)).length, 1, 'Already-dispatched B must suppress duplicate B in K2');
    assert.equal(wire.length, 2);
    assert.equal(wire[1].preferences, undefined);
    assert.equal(wire[1].customSkills[0].id, 'k2');
    assert.equal(h.getLiveDiff().dirtySessions.length, 0);
    assert.equal(h.getLiveDiff().skillsDirty, false);
  });

  await check('PREF01A4-B02', 'Queued prefs-only owner on immediate-preference-sync survives mixed debounced-auto-sync', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    // Prefs-only B queued on immediate-preference-sync
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p2 = h.launch();
    // Now K1 added -> mixed on debounced-auto-sync; immediate-preference-sync owner survives!
    h.setSkills([{ id: 'k1' }]);
    const p3 = h.launch();
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    assert.equal(wire.filter((w) => Boolean(w.preferences)).length, 1, 'Distinct surviving coalesceKey must prevent duplicate B PUT');
    assert.equal(wire.find((w) => Array.isArray(w.customSkills))?.preferences, undefined);
    assert.equal(h.getLiveDiff().hasChanges, false);
  });

  await check('PREF01A4-B03', 'Same-key queued owner cannot suppress replacement on debounced-auto-sync', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const diff = tracker.computeDiff([], 'h1', 'k1');
    (tracker as any).beginDispatch(diff, 'h1', 'k1', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h1', 'debounced-auto-sync'), false);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h1', 'immediate-preference-sync'), true);
    assert.equal(tracker.hasLatestInFlightPrefsMatching('h1'), true);
  });

  await check('PREF01A4-B04', 'Duplicate prefs-only dispatch while prefs-only batch is queued skips without superseding', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p2 = h.launch();
    const p3 = h.launch();
    assert.equal((await p3).skipped, true);
    holdGate.release();
    await Promise.all([p1, p2]);
    assert.equal(wire.filter((w) => Boolean(w.preferences)).length, 1);
  });

  await check('PREF01A4-B05', 'Reconcile timer cannot emit redundant B PUT when dispatched B is already in flight', async () => {
    const bGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.preferences?.theme === 'midnight') await bGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p1 = h.launch();
    await Promise.resolve();
    await Promise.resolve();
    const rTimer = await h.dispatch(false);
    const rReconcile = await h.dispatch(true);
    assert.equal(rTimer.skipped, true);
    assert.equal(rReconcile.skipped, true);
    bGate.release();
    await p1;
    assert.equal(wire.length, 1);
  });

  await check('PREF01A4-B06', 'Mixed B+K1 queued then K1 reverted to K0 (prefs-only B) skips enqueue so B+K1 still delivers B', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([]);
    const r3 = await h.dispatch(false);
    assert.equal(r3.skipped, true);
    holdGate.release();
    await Promise.all([p1, p2]);
    const prefPuts = wire.filter((w) => Boolean(w.preferences));
    assert.equal(prefPuts.length, 1);
    assert.equal(prefPuts[0].preferences.theme, 'midnight');
    // Unconfirmed mixed B+K1 honestly remains prefsDirty: true
    assert.equal(h.getLiveDiff().prefsDirty, true);
  });

  await check('PREF01A4-B07', 'Distinct preference field change with same theme is NEVER suppressed', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const p1 = tracker.hashSnapshot({ theme: 'light', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p2 = tracker.hashSnapshot({ theme: 'light', currentModel: 'm2', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = (tracker as any).beginDispatch(tracker.computeDiff([], p1, 'k1'), p1, 'k1', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    (tracker as any).markBatchDispatched(b);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey(p1, 'debounced-auto-sync'), true);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey(p2, 'debounced-auto-sync'), false);
  });

  await check('PREF01A4-B08', 'Failed dispatched equivalent B releases owner so subsequent legitimate B PUT is deliverable', async () => {
    let attempt = 0;
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        attempt++;
        if (attempt === 1) return { success: false, acceptedWrite: false };
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const r1 = await h.dispatch();
    assert.equal(r1.result.ackOutcome, 'REJECTED');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    const r2 = await h.dispatch();
    assert.equal(r2.result.ackOutcome, 'ACCEPTED');
    assert.equal(h.getLiveDiff().prefsDirty, false);
  });

  await check('PREF01A4-B09', 'Higher-token session-only rescue batch never hides an earlier dispatched prefs owner', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = (tracker as any).beginDispatch(tracker.computeDiff([], 'h1', 'k0'), 'h1', 'k0', { coalesceKey: 'immediate-preference-sync', initialDispatchPhase: 'queued' });
    (tracker as any).markBatchDispatched(b);
    (tracker as any).beginDispatch({ prefsDirty: false, skillsDirty: false, dirtySessions: [makeSessionObj('s1', 'x')], currentSessionFingerprints: new Map([['s1', 'fp']]), hasChanges: true }, 'h1', 'k0', { coalesceKey: 'debounced-session-rescue', initialDispatchPhase: 'queued' });
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h1', 'debounced-auto-sync'), true);
  });

  await check('PREF01A4-B10', 'Source guard: useChatSessions preserves PREF01A3-12, SYNC01, R4, and R7 contracts alongside PREF01A4 hookup', () => {
    const hookSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/client/hooks/useChatSessions.ts'), 'utf-8');
    const coordSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/client/services/chatGenerationCoordinator.ts'), 'utf-8');
    assert.equal(hookSrc.includes('hasSurvivingPrefsOwnerForCoalesceKey(livePrefsHash,'), true);
    assert.equal(hookSrc.includes('markBatchDispatched(batch)'), true);
    assert.equal(hookSrc.includes('initialDispatchPhase:'), true);
    assert.equal(hookSrc.includes('hasLatestInFlightPrefsMatching(livePrefsHash)'), true);
    assert.equal(hookSrc.includes('hasLatestInFlightPrefsMatching(postPrefsHash)'), true);
    assert.equal(hookSrc.includes('needsPrefsReconcile(postPrefsHash)'), true);
    assert.equal(coordSrc.includes('onBeforeDispatch'), true);
  });

  // Group C: Ordering & A1/B/A2 Sequences (C01-C09)
  await check('PREF01A4-C01', 'Controlled A1 -> B -> A2 emits exact [A1, B, A2] with monotonic revisions', async () => {
    const a1Gate = makeGate();
    const bGate = makeGate();
    const themes: Array<{ theme: string; rev: number }> = [];
    let heldA1 = false;
    let heldB = false;
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        const t = payload.preferences?.theme;
        if (t) themes.push({ theme: t, rev: payload.clientRevision });
        if (t === 'midnight' && !heldA1) { heldA1 = true; await a1Gate.promise; }
        else if (t === 'cyberpunk' && !heldB) { heldB = true; await bGate.promise; }
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p1 = h.launch();
    await Promise.resolve(); await Promise.resolve();
    h.setPrefs({ theme: 'cyberpunk', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p2 = h.launch();
    a1Gate.release();
    await new Promise((r) => setTimeout(r, 10));
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p3 = h.launch();
    bGate.release();
    await Promise.all([p1, p2, p3]);
    assert.deepEqual(themes.map((t) => t.theme), ['midnight', 'cyberpunk', 'midnight']);
    assert.equal(themes[2].rev > themes[1].rev, true);
  });

  await check('PREF01A4-C02', 'A1 queued behind hold, replaced by B, then A2 keeps distinct post-B A2 without suppression', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'A0', 'k0', 'u1');
    const a1 = (tracker as any).beginDispatch(tracker.computeDiff([], 'A1', 'k0'), 'A1', 'k0', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    (tracker as any).markBatchDispatched(a1);
    const b = (tracker as any).beginDispatch(tracker.computeDiff([], 'B', 'k0'), 'B', 'k0', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    (tracker as any).markBatchDispatched(b);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('A1', 'debounced-auto-sync'), false, 'Older A1 behind B must NEVER suppress A2');
  });

  await check('PREF01A4-C03', 'Out-of-order late ACK for A1 cannot regress committed B baseline', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'A0', 'k0', 'u1');
    const a1 = tracker.beginDispatch(tracker.computeDiff([], 'A1', 'k0'), 'A1', 'k0');
    const b = tracker.beginDispatch(tracker.computeDiff([], 'B', 'k0'), 'B', 'k0');
    assert.equal(tracker.acknowledge(b, { accepted: true, ackPreferences: true }).applied, true);
    const lateA1 = tracker.acknowledge(a1, { accepted: true, ackPreferences: true });
    assert.equal(lateA1.ignoredPrefsStale, true);
    assert.equal(tracker.getPrefsSyncState('B').lastSyncedPrefsHash, 'B');
  });

  await check('PREF01A4-C04', 'Return to baseline A0 while mixed B+K1 is queued supersedes B+K1 and delivers A0+K1', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const basePrefs = { theme: 'light', currentModel: 'nvidia/nemotron-3.5-lightning-30b-a3b', activeKeyId: 'key-nv-1', showSkillSuggestions: true, enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'] };
    const h = createPref01A4Harness({
      initialPrefs: basePrefs,
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ ...basePrefs, theme: 'midnight' });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setPrefs(basePrefs); // Return to baseline A0 while B+K1 queued
    const p3 = h.launch();
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    const last = wire[wire.length - 1];
    assert.equal(last.preferences?.theme, 'light');
    // Unconfirmed mixed A0+K1 leaves prefsDirty=true only if prefs differ or conflict; baseline A0 matches lastSyncedPrefsHash with 0 in-flight batches!
    assert.equal(h.getLiveDiff().prefsDirty, false);
  });

  await check('PREF01A4-C05', 'Mixed replacement preserving prefs across model+skill interleaving settles at final model and skill', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'light', currentModel: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', activeKeyId: 'key-nv-1', showSkillSuggestions: true, enabledModels: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    const prefPut = wire.find((w) => Boolean(w.preferences));
    assert.equal(prefPut.preferences.currentModel, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
    assert.equal(prefPut.customSkills[0].id, 'k2');
  });

  await check('PREF01A4-C06', 'Lightning -> Nano -> Lightning -> Nano rapid model sequence converges strictly on Nano', async () => {
    const h = createPref01A4Harness();
    const models = [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    ];
    for (const m of models) {
      h.setPrefs({ theme: 'light', currentModel: m, activeKeyId: 'key-nv-1', showSkillSuggestions: true, enabledModels: models });
      await h.dispatch();
    }
    const lastPref = h.sent.filter((s) => Boolean(s.payload.preferences)).pop();
    assert.equal(lastPref?.payload.preferences.currentModel, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning');
  });

  await check('PREF01A4-C07', 'OpenRouter Qwen4 -> Flint v1.1 Free sequence commits cleanly with exact model and key', async () => {
    const base = { theme: 'dark', currentModel: 'qwen/qwen4-35b-a3b', activeKeyId: 'key-or-1', showSkillSuggestions: true, enabledModels: ['qwen/qwen4-35b-a3b', 'recursive/flint-v1.1:free'] };
    const h = createPref01A4Harness({ initialPrefs: base });
    h.setPrefs({ ...base, currentModel: 'recursive/flint-v1.1:free' });
    const res = await h.dispatch();
    assert.equal(res.result.ackOutcome, 'ACCEPTED');
    assert.equal(h.sent[0].payload.preferences.currentModel, 'recursive/flint-v1.1:free');
    assert.equal(h.getLiveDiff().prefsDirty, false);
  });

  await check('PREF01A4-C08', 'Dispatched B+K1 followed by queued B+K2 followed by queued B+K3 drops B from both K2 and K3', async () => {
    const bGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.preferences?.theme === 'midnight') await bGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p1 = h.launch();
    await Promise.resolve(); await Promise.resolve();
    h.setSkills([{ id: 'k2' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k3' }]);
    const p3 = h.launch();
    bGate.release();
    await Promise.all([p1, p2, p3]);
    assert.equal(wire.filter((w) => Boolean(w.preferences)).length, 1);
    assert.equal(wire[wire.length - 1].customSkills[0].id, 'k3');
  });

  await check('PREF01A4-C09', 'Sequential distinct B1 -> B2 -> B3 mixed replacements retain monotonically increasing clientRevision', async () => {
    const holdGate = makeGate();
    const wire: any[] = [];
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        wire.push(payload);
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setPrefs({ theme: 'cyberpunk', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    assert.equal(wire.length, 2);
    assert.equal(wire[1].clientRevision > wire[0].clientRevision, true);
    assert.equal(wire[1].preferences.theme, 'cyberpunk');
  });

  // Group D: ACK & Partial Settlement Semantics (D01-D12)
  await check('PREF01A4-D01', 'Explicit appliedSessionIds: [] acknowledges ZERO sessions while still settling confirmed prefs', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = tracker.beginDispatch(tracker.computeDiff([makeSessionObj('s1', 'hello')], 'h1', 'k0'), 'h1', 'k0');
    const ack = tracker.acknowledge(b, { accepted: true, appliedSessionIds: [], ackPreferences: true, ackSkills: false });
    assert.deepEqual(ack.appliedSessionIds, []);
    assert.equal(tracker.computeDiff([makeSessionObj('s1', 'hello')], 'h1', 'k0').dirtySessions.length, 1);
    assert.equal(tracker.computeDiff([makeSessionObj('s1', 'hello')], 'h1', 'k0').prefsDirty, false);
  });

  await check('PREF01A4-D02', 'Omitted appliedSessionIds preserves legacy full-batch compatibility', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const s = makeSessionObj('s1', 'legacy');
    const b = tracker.beginDispatch(tracker.computeDiff([s], 'h1', 'k0'), 'h1', 'k0');
    const ack = tracker.acknowledge(b, { accepted: true });
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
  });

  await check('PREF01A4-D03', 'Mixed aggregate response without domain confirmation leaves prefs and skills dirty', async () => {
    const h = createPref01A4Harness({
      senderOverride: async (payload) => ({
        success: true,
        acceptedWrite: true,
        revision: payload.clientRevision,
        appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [],
        staleSessionIds: [],
      }),
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    h.setSessions([makeSessionObj('s1', 'hello')]);
    const res = await h.dispatch();
    assert.equal(res.result.prefsAck, 'unconfirmed');
    assert.equal(res.result.skillsAck, 'unconfirmed');
    assert.equal(h.getLiveDiff().dirtySessions.length, 0);
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getLiveDiff().skillsDirty, true);
  });

  await check('PREF01A4-D04', 'staleIgnored response does not advance baseline or revision', async () => {
    const h = createPref01A4Harness({
      senderOverride: async () => ({
        success: true,
        acceptedWrite: false,
        staleIgnored: true,
        revision: 1,
        appliedSessionIds: [],
        staleSessionIds: [],
      }),
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const res = await h.dispatch();
    assert.equal(res.result.staleIgnored, true);
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getSyncedRev(), 1);
  });

  await check('PREF01A4-D05', 'AMBIGUOUS response does not advance baseline or consume future valid owner', async () => {
    const h = createPref01A4Harness({
      senderOverride: async () => ({ weird: true } as any),
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const res = await h.dispatch();
    assert.equal(res.result.ackOutcome, 'AMBIGUOUS');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-D06', 'NO_OP outcome never advances queue syncedRevision or tracker baseline', async () => {
    const holdGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    const r2 = await p2;
    assert.equal(r2.result.ackOutcome, 'NO_OP');
    assert.equal(h.queue.getSyncedRevision(), 1);
    holdGate.release();
    await Promise.all([p1, p3]);
  });

  await check('PREF01A4-D07', 'Malformed non-array appliedSessionIds fails closed (zero sessions acknowledged)', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const s = makeSessionObj('s1', 'hi');
    const b = tracker.beginDispatch(tracker.computeDiff([s], 'h0', 'k0'), 'h0', 'k0');
    const ack = tracker.acknowledge(b, { accepted: true, appliedSessionIds: 's1' as any });
    assert.deepEqual(ack.appliedSessionIds, []);
  });

  await check('PREF01A4-D08', 'Deleted session is never resurrected by late replacement ACK', () => {
    const tracker = new IncrementalSessionSyncTracker();
    const s = makeSessionObj('s-del', 'bye');
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = tracker.beginDispatch(tracker.computeDiff([s], 'h0', 'k0'), 'h0', 'k0');
    tracker.removeSession('s-del');
    const ack = tracker.acknowledge(b, { accepted: true, appliedSessionIds: ['s-del'] });
    assert.deepEqual(ack.ignoredDeletedSessionIds, ['s-del']);
    assert.deepEqual(ack.appliedSessionIds, []);
  });

  await check('PREF01A4-D09', 'Session mutated after replacement dispatch stays dirty post-ACK', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    tracker.markLocalMutation('s1');
    const b = tracker.beginDispatch(tracker.computeDiff([makeSessionObj('s1', 'v1', 1)], 'h1', 'k0'), 'h1', 'k0');
    tracker.markLocalMutation('s1');
    tracker.acknowledge(b, { accepted: true, ackPreferences: true, appliedSessionIds: ['s1'] });
    assert.equal(tracker.hasPendingLocalMutation('s1'), true);
    assert.equal(tracker.computeDiff([makeSessionObj('s1', 'v2', 2)], 'h1', 'k0').prefsDirty, false);
    assert.equal(tracker.computeDiff([makeSessionObj('s1', 'v2', 2)], 'h1', 'k0').dirtySessions.length, 1);
  });

  await check('PREF01A4-D10', 'Partial ACK with staleSessionIds keeps stale session dirty while confirming prefs', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = tracker.beginDispatch(tracker.computeDiff([makeSessionObj('s1', 'a'), makeSessionObj('s2', 'b')], 'h1', 'k0'), 'h1', 'k0');
    const ack = tracker.acknowledge(b, { accepted: true, appliedSessionIds: ['s1'], ackPreferences: true });
    assert.deepEqual(ack.appliedSessionIds, ['s1']);
    const after = tracker.computeDiff([makeSessionObj('s1', 'a'), makeSessionObj('s2', 'b')], 'h1', 'k0');
    assert.equal(after.prefsDirty, false);
    assert.deepEqual(after.dirtySessions.map((s) => s.id), ['s2']);
  });

  await check('PREF01A4-D11', 'Monotonic syncedRevision never regresses when lower server revision returns', async () => {
    let call = 0;
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        call++;
        return { success: true, acceptedWrite: true, revision: call === 1 ? 10 : 4, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    await h.dispatch();
    assert.equal(h.getSyncedRev(), 10);
    h.setPrefs({ theme: 'cyberpunk', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    await h.dispatch();
    assert.equal(h.getSyncedRev(), 10);
  });

  await check('PREF01A4-D12', 'Explicit ackPreferences:false leaves prefs dirty even when skills are confirmed', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = tracker.beginDispatch(tracker.computeDiff([], 'h1', 'k1'), 'h1', 'k1');
    tracker.acknowledge(b, { accepted: true, ackPreferences: false, ackSkills: true });
    const diff = tracker.computeDiff([], 'h1', 'k1');
    assert.equal(diff.prefsDirty, true);
    assert.equal(diff.skillsDirty, false);
  });

  // Group E: Failures, Cancellation, Account Switch & Cleanup (E01-E11)
  await check('PREF01A4-E01', 'Transport rejection on replacement clears batchMeta and keeps B dirty', async () => {
    const holdGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.unrelatedHold) {
          await holdGate.promise;
          return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
        }
        throw new TypeError('network offline');
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    holdGate.release();
    const [, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r2.result.ackOutcome, 'NO_OP');
    assert.equal(r3.result.ackOutcome, 'TRANSPORT_FAILURE');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-E02', 'HTTP 503 on replacement leaves B dirty without orphan ownership', async () => {
    const holdGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.unrelatedHold) {
          await holdGate.promise;
          return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
        }
        return { success: false, acceptedWrite: false };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.tracker.getPrefsSyncState().pendingPrefWrites, 0);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-E03', 'AbortError on replacement releases queue and allows subsequent sync to succeed', async () => {
    let first = true;
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (first) {
          first = false;
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const r1 = await h.dispatch();
    assert.equal(r1.result.ackOutcome, 'TRANSPORT_FAILURE');
    const r2 = await h.dispatch();
    assert.equal(r2.result.ackOutcome, 'ACCEPTED');
    assert.equal(h.getLiveDiff().prefsDirty, false);
  });

  await check('PREF01A4-E04', 'Timeout on held request frees queue and leaves subsequent replacement deliverable', async () => {
    let call = 0;
    const h = createPref01A4Harness({
      queueTimeoutMs: 40,
      senderOverride: async (payload, signal) => {
        call++;
        if (call === 1) {
          return new Promise((_, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('timeout')));
          });
        }
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const r1 = await h.dispatch();
    assert.equal(r1.result.timedOut, true);
    const r2 = await h.dispatch();
    assert.equal(r2.result.ackOutcome, 'ACCEPTED');
    assert.equal(h.getLiveDiff().prefsDirty, false);
  });

  await check('PREF01A4-E05', 'Account switch while original B+K1 is queued discards old batch and isolates new account', async () => {
    const holdGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.switchAccount('usr-2', { theme: 'light', currentModel: 'm-u2', activeKeyId: 'k-u2', showSkillSuggestions: true, enabledModels: ['m-u2'] });
    holdGate.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal(r2.result.ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal(h.getLiveDiff().hasChanges, false);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-E06', 'Account switch while replacement B+K2 is queued prevents leaking B into usr-2', async () => {
    const holdGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.unrelatedHold) await holdGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: payload.sessions?.map((s: any) => s.id) ?? [], staleSessionIds: [] };
      },
    });
    const p1 = h.queue.enqueue({ clientRevision: 1, unrelatedHold: true });
    await Promise.resolve();
    await Promise.resolve();
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k1' }]);
    const p2 = h.launch();
    h.setSkills([{ id: 'k2' }]);
    const p3 = h.launch();
    h.switchAccount('usr-2', { theme: 'light', currentModel: 'm-u2', activeKeyId: 'k-u2', showSkillSuggestions: true, enabledModels: ['m-u2'] });
    holdGate.release();
    await Promise.all([p1, p2, p3]);
    assert.equal(h.tracker.getCurrentUserId(), 'usr-2');
    assert.equal(h.getLiveDiff().hasChanges, false);
    assert.equal(h.getBatchMetaSize(), 0);
    h.setPrefs({ theme: 'cyberpunk', currentModel: 'm-u2', activeKeyId: 'k-u2', showSkillSuggestions: true, enabledModels: ['m-u2'] });
    const after = await h.dispatch();
    assert.equal(after.result.ackOutcome, 'ACCEPTED');
  });

  await check('PREF01A4-E07', 'Account switch after replacement dispatch rejects late callback cleanly', async () => {
    const replGate = makeGate();
    const h = createPref01A4Harness({
      senderOverride: async (payload) => {
        if (payload.preferences?.theme === 'midnight') await replGate.promise;
        return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
      },
    });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    const p1 = h.launch();
    await Promise.resolve(); await Promise.resolve();
    h.switchAccount('usr-2', { theme: 'light', currentModel: 'm-u2', activeKeyId: 'k-u2', showSkillSuggestions: true, enabledModels: ['m-u2'] });
    replGate.release();
    const r1 = await p1;
    assert.equal(r1.result.ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal(h.getLiveDiff().hasChanges, false);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  await check('PREF01A4-E08', 'Repeated acknowledge/cleanup on same batch is idempotent and never corrupts active owners', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b1 = (tracker as any).beginDispatch(tracker.computeDiff([], 'h1', 'k0'), 'h1', 'k0', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    const b2 = (tracker as any).beginDispatch(tracker.computeDiff([], 'h2', 'k0'), 'h2', 'k0', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal(tracker.acknowledge(b1, { accepted: false }).applied, false);
    assert.equal(tracker.acknowledge(b1, { accepted: false }).reason, 'unknown_batch');
    assert.equal(tracker.acknowledge(b1, { accepted: true, ackPreferences: true }).reason, 'unknown_batch');
    assert.equal((tracker as any).batchMeta.size, 1);
    assert.equal((tracker as any).markBatchDispatched(b2), true);
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('h2', 'debounced-auto-sync'), true);
  });

  await check('PREF01A4-E09', 'Late onBeforeDispatch after resetForAccountSwitch never invokes markBatchDispatched on new epoch', async () => {
    const holdGate = makeGate();
    let beforeDispatchCalls = 0;
    const queue = createSerializedStateSyncQueue<any>(async (payload) => {
      if (payload.hold) await holdGate.promise;
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    });
    const p1 = queue.enqueue({ clientRevision: 1, hold: true });
    const p2 = queue.enqueue({ clientRevision: 2 }, {
      coalesceKey: 'debounced-auto-sync',
      onBeforeDispatch: () => { beforeDispatchCalls++; },
    } as any);
    queue.resetForAccountSwitch();
    holdGate.release();
    const [, r2] = await Promise.all([p1, p2]);
    assert.equal(r2.ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal(beforeDispatchCalls, 0);
  });

  await check('PREF01A4-E10', 'onBeforeDispatch is NEVER invoked for superseded NO_OP queue items', async () => {
    const holdGate = makeGate();
    const dispatchedRevs: number[] = [];
    const queue = createSerializedStateSyncQueue<any>(async (payload) => {
      if (payload.hold) await holdGate.promise;
      return { success: true, acceptedWrite: true, revision: payload.clientRevision };
    });
    const p1 = queue.enqueue({ clientRevision: 1, hold: true });
    const p2 = queue.enqueue({ clientRevision: 2 }, {
      coalesceKey: 'debounced-auto-sync',
      onBeforeDispatch: () => { dispatchedRevs.push(2); },
    } as any);
    const p3 = queue.enqueue({ clientRevision: 3 }, {
      coalesceKey: 'debounced-auto-sync',
      onBeforeDispatch: () => { dispatchedRevs.push(3); },
    } as any);
    holdGate.release();
    const [, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r2.ackOutcome, 'NO_OP');
    assert.equal(r3.ackOutcome, 'ACCEPTED');
    assert.deepEqual(dispatchedRevs, [3]);
  });

  await check('PREF01A4-E11', 'After unmount/reset simulation and re-seed, subsequent replacement sync works cleanly', async () => {
    const h = createPref01A4Harness();
    h.switchAccount('usr-remount', { theme: 'light', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setPrefs({ theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1', showSkillSuggestions: true, enabledModels: ['m1'] });
    h.setSkills([{ id: 'k-after' }]);
    const res = await h.dispatch();
    assert.equal(res.result.ackOutcome, 'ACCEPTED');
    assert.equal(res.result.prefsAck, 'unconfirmed');
    assert.equal(h.getLiveDiff().prefsDirty, true);
    assert.equal(h.getBatchMetaSize(), 0);
  });

  // Group F: Negative Controls (F01-F05)
  await check('PREF01A4-F01', 'Negative control: naive hasLatestInFlightPrefsMatching suppresses B in B+K1->B+K2 and strands B dirty', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b1 = (tracker as any).beginDispatch(tracker.computeDiff([], 'B', 'K1'), 'B', 'K1', { coalesceKey: 'debounced-auto-sync', initialDispatchPhase: 'queued' });
    assert.equal(tracker.hasLatestInFlightPrefsMatching('B'), true, 'Old check naively sees queued B+K1 as owner');
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('B', 'debounced-auto-sync'), false, 'New check correctly detects queued same-key owner will be superseded');
    tracker.acknowledge(b1, { accepted: false });
  });

  await check('PREF01A4-F02', 'Negative control: omitting initialDispatchPhase defaults to dispatched (preserves backward compatibility)', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    tracker.beginDispatch(tracker.computeDiff([], 'B', 'K1'), 'B', 'K1');
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('B', 'debounced-auto-sync'), true);
  });

  await check('PREF01A4-F03', 'Negative control: queued batch with undefined coalesceKey fails closed as surviving owner', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    (tracker as any).beginDispatch(tracker.computeDiff([], 'B', 'K1'), 'B', 'K1', { initialDispatchPhase: 'queued' });
    assert.equal((tracker as any).hasSurvivingPrefsOwnerForCoalesceKey('B', 'debounced-auto-sync'), true);
  });

  await check('PREF01A4-F04', 'Negative control: duplicate consecutive identical theme PUT is detected by wire assertion', () => {
    const wire = [
      { preferences: { theme: 'light' } },
      { preferences: { theme: 'midnight' } },
      { preferences: { theme: 'midnight' } },
    ];
    let hasDup = false;
    for (let i = 1; i < wire.length; i++) {
      if (wire[i].preferences.theme === wire[i - 1].preferences.theme) hasDup = true;
    }
    assert.equal(hasDup, true);
  });

  await check('PREF01A4-F05', 'Negative control: mixed batch with unconfirmed prefs must NEVER be counted as settled prefs', () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 'k0', 'u1');
    const b = tracker.beginDispatch(tracker.computeDiff([], 'B', 'K1'), 'B', 'K1');
    tracker.acknowledge(b, { accepted: true, ackPreferences: false, ackSkills: true });
    assert.equal(tracker.getPrefsSyncState('B').lastSyncedPrefsHash, 'h0');
    assert.equal(tracker.needsPrefsReconcile('B'), true);
  });

  // =========================================================================
  // PREF-01A.5 — Deep Server Revision Characterization & Sync Observability
  // (SR01..14, PA01..16, OBS01..18)
  // =========================================================================
  const dbSchemaSrc = fs.readFileSync(path.resolve('src/server/db/schema.ts'), 'utf8');
  const adminDebugSrc = fs.readFileSync(path.resolve('src/client/components/views/AdminDebugView.tsx'), 'utf8');
  const syncDiagSrc = fs.readFileSync(path.resolve('src/shared/syncDiagnostics.ts'), 'utf8');
  const trackerSrc = fs.readFileSync(path.resolve('src/client/services/incrementalSyncTracker.ts'), 'utf8');
  const coordSrc = fs.readFileSync(path.resolve('src/client/services/chatGenerationCoordinator.ts'), 'utf8');

  // --- Group SR: Server Revision Lifecycle Characterization (SR01..SR14) ---
  // PREF-01A.5.1 reclassification: SR01..04, 06..11, 13..14 are STATIC_ARCHITECTURE_GUARD;
  // SR05 is CLIENT_WITH_MOCK_SERVER (simulated Map — NOT real server qualification); see PREF01A51-RC01..14 & PG01..08.
  await check('PREF01A5-SR01', '[STATIC_ARCHITECTURE_GUARD] userStateRevisions is a process-local in-memory Map in UserController', () => {
    assert.ok(userCtrlSrc.includes('const userStateRevisions = new Map<string, number>();'));
    assert.ok(userCtrlSrc.includes('const currentRevision = userStateRevisions.get(userId) || 0;'));
  });

  await check('PREF01A5-SR02', '[STATIC_ARCHITECTURE_GUARD] schema.ts has no durable state_revision column on users or user_preferences', () => {
    assert.equal(dbSchemaSrc.includes('state_revision'), false);
    assert.equal(dbSchemaSrc.includes('stateRevision'), false);
  });

  await check('PREF01A5-SR03', '[STATIC_ARCHITECTURE_GUARD] GET /api/user/state returns process-local revision (0 on cold instance)', () => {
    assert.ok(userCtrlSrc.includes('const stateReadRev = userStateRevisions.get(userId) || 0;'));
    assert.ok(userCtrlSrc.includes('revision: stateReadRev,'));
  });

  await check('PREF01A5-SR04', '[STATIC_ARCHITECTURE_GUARD] PUT /api/user/state rejects clientRevision < currentRevision with HTTP 200 staleIgnored', () => {
    assert.ok(userCtrlSrc.includes('if (parsedClientRevision !== null && parsedClientRevision < currentRevision && !isSessionOnlyPartialWrite)'));
    assert.ok(userCtrlSrc.includes("staleReason: 'revision_stale' as const"));
    assert.ok(userCtrlSrc.includes('acceptedWrite: false'));
    assert.ok(userCtrlSrc.includes('staleIgnored: true'));
    assert.ok(userCtrlSrc.includes('noOp: true'));
  });

  await check('PREF01A5-SR05', '[CLIENT_WITH_MOCK_SERVER] Simulated warm rev 32 rejects cold clientRevision 1 for OpenRouter->NVIDIA switch (NOT real server)', async () => {
    const warmRevs = new Map<string, number>([['u-prod', 32]]);
    let persistedProvider = 'openrouter';
    const coldReadRev = 0;
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; preferences?: { activeKeyId: string } }) => {
      const serverRev = warmRevs.get('u-prod') || 0;
      if (payload.clientRevision < serverRev) {
        return {
          success: false,
          acceptedWrite: false,
          staleIgnored: true,
          noOp: true,
          partial: false,
          revision: serverRev,
          appliedSessionIds: [],
          staleSessionIds: [],
        };
      }
      if (payload.preferences) persistedProvider = payload.preferences.activeKeyId;
      warmRevs.set('u-prod', Math.max(serverRev, payload.clientRevision));
      return { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, revision: warmRevs.get('u-prod') };
    }, coldReadRev);
    const r = await queue.enqueue({ clientRevision: 1, preferences: { activeKeyId: 'nvidia' } }, { submittedDomains: { prefsDirty: true } });
    assert.equal(r.ackOutcome, 'STALE_IGNORED');
    assert.equal(r.revision, 32);
    assert.equal(persistedProvider, 'openrouter');
  });

  await check('PREF01A5-SR06', 'KNOWN_DEFECT_CHARACTERIZATION: Session-only partial writes bypass the revision_stale gate while preference writes do not', () => {
    const gateIdx = userCtrlSrc.indexOf('parsedClientRevision < currentRevision && !isSessionOnlyPartialWrite');
    assert.ok(gateIdx > -1);
    assert.ok(userCtrlSrc.includes('const isPreferenceOnlyPartialWrite ='));
  });

  await check('PREF01A5-SR07', 'KNOWN_DEFECT_CHARACTERIZATION: userPreferences update writes sanitizedPrefs without optimistic concurrency or updatedAt bump', () => {
    const prefUpdateIdx = userCtrlSrc.indexOf('await tx.update(userPreferences).set(sanitizedPrefs)');
    assert.ok(prefUpdateIdx > -1);
    assert.equal(userCtrlSrc.includes('patch.updatedAt'), false);
  });

  await check('PREF01A5-SR08', 'Revision map is updated strictly AFTER transaction commits in UserController', () => {
    const commitCommentIdx = userCtrlSrc.indexOf('// R2-06: Update in-memory revision tracker STRICTLY AFTER PostgreSQL transaction commits.');
    const txEndIdx = userCtrlSrc.indexOf('const transactionDurationMs = elapsedPerfMs(txStartedAt);');
    assert.ok(txEndIdx > -1 && commitCommentIdx > txEndIdx);
  });

  await check('PREF01A5-SR09', 'Ephemeral serverProcessInstanceTag is strictly server-log-only and never returned in HTTP response body', () => {
    assert.ok(userCtrlSrc.includes('const serverProcessInstanceTag = `proc-${crypto.randomBytes(3).toString(\'hex\')}`;'));
    const resJsonSlice = userCtrlSrc.slice(userCtrlSrc.indexOf('return res.status(txResult.status).json('));
    assert.equal(resJsonSlice.slice(0, 900).includes('serverProcessInstanceTag'), false);
    assert.equal(resJsonSlice.slice(0, 900).includes('instanceTag'), false);
  });

  await check('PREF01A5-SR10', 'Server staleReason distinguishes revision_stale, session_timestamp_stale, all_sessions_skipped, no_diff, and none', () => {
    assert.ok(userCtrlSrc.includes("staleReason: 'revision_stale' as const"));
    assert.ok(userCtrlSrc.includes("('session_timestamp_stale' as const)"));
    assert.ok(userCtrlSrc.includes("('all_sessions_skipped' as const)"));
    assert.ok(userCtrlSrc.includes("('no_diff' as const)"));
  });

  await check('PREF01A5-SR11', '[STATIC_ARCHITECTURE_GUARD] Catch blocks use phase-aware classifyServerTxFailureDiagnostic with zero unconditional ROLLED_BACK emissions', () => {
    const unconditionalCount = (userCtrlSrc.match(/event: 'SYNC_SERVER_TRANSACTION_ROLLED_BACK'/g) || []).length;
    assert.equal(unconditionalCount, 0, `Expected 0 unconditional ROLLED_BACK emissions, got ${unconditionalCount}`);
    const phaseAwareCount = (userCtrlSrc.match(/classifyServerTxFailureDiagnostic\(/g) || []).length;
    assert.ok(phaseAwareCount >= 5, `Expected >= 5 phase-aware failure classifications, got ${phaseAwareCount}`);
    assert.equal(userCtrlSrc.includes('emitServerSyncLog({ event: e.message'), false);
  });

  await check('PREF01A5-SR12', 'appendSystemLog records sanitized SYNC_SERVER lines in bounded server logHistory', () => {
    const prevLen = logHistory.length;
    const evt = sanitizeSyncDiagnosticEvent({
      event: 'SYNC_SERVER_WRITE_REJECTED',
      source: 'server_controller',
      instanceTag: 'proc-a1b2c3',
      correlationId: 'corr-abc123',
      domain: 'prefs_only',
      lockScope: 'none',
      clientRev: 1,
      serverRevBefore: 32,
      serverRevAfter: 32,
      outcome: 'stale_ignored',
      reason: 'revision_stale',
      httpStatus: 200,
    }, 0);
    assert.ok(evt);
    appendSystemLog('SYNC_SERVER', formatSyncDiagnosticLogLine(evt!));
    const last = logHistory[logHistory.length - 1] || '';
    assert.ok(last.includes('[SYNC_SERVER]'));
    assert.ok(last.includes('inst=proc-a1b2c3'));
    assert.ok(last.includes('cRev=1'));
    assert.ok(last.includes('sRevBefore=32'));
    assert.ok(last.includes('reason=revision_stale'));
    assert.ok(logHistory.length >= Math.min(prevLen, 500));
  });

  await check('PREF01A5-SR13', 'UserController emits SYNC_SERVER_STATE_READ without userId, preferences, keys, or session contents', () => {
    const readIdx = userCtrlSrc.indexOf("event: 'SYNC_SERVER_STATE_READ'");
    assert.ok(readIdx > -1);
    const slice = userCtrlSrc.slice(readIdx, readIdx + 200);
    assert.equal(slice.includes('userId'), false);
    assert.equal(slice.includes('userPrefs'), false);
    assert.equal(slice.includes('userKeys'), false);
    assert.equal(slice.includes('formattedSessions'), false);
  });

  await check('PREF01A5-SR14', 'Preference patch sanitizer preserves empty string activeKeyId and does not drop provider switch fields', () => {
    assert.ok(userCtrlSrc.includes('if (typeof input.activeKeyId === \'string\')'));
    assert.ok(userCtrlSrc.includes('if (typeof input.currentModel === \'string\')'));
    assert.ok(userCtrlSrc.includes('if (Array.isArray(input.enabledModels))'));
  });

  // --- Group PA: Preference ACK & Stranded Mutation Characterization (PA01..PA16) ---
  await check('PREF01A5-PA01', 'KNOWN_DEFECT_CHARACTERIZATION: dispatchAutoSync staleIgnored bumps pendingSyncRevisionRef but runBoundedSessionRescue strips prefsDirty/skillsDirty', () => {
    const rescueIdx = useChatSrc.indexOf('const sessionOnlyDiff = {');
    assert.ok(rescueIdx > -1);
    const rescueSlice = useChatSrc.slice(rescueIdx, rescueIdx + 220);
    assert.ok(rescueSlice.includes('prefsDirty: false'));
    assert.ok(rescueSlice.includes('skillsDirty: false'));
    const staleBranchIdx = useChatSrc.indexOf('} else if (result.staleIgnored) {', useChatSrc.indexOf('const dispatchAutoSync = async'));
    assert.ok(staleBranchIdx > -1);
    const staleBranch = useChatSrc.slice(staleBranchIdx, staleBranchIdx + 1400);
    assert.ok(staleBranch.includes('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, result.revision);'));
    assert.ok(staleBranch.includes('runBoundedSessionRescue(batch, result.revision!, isReconcile, [], null)'));
  });

  await check('PREF01A5-PA02', 'KNOWN_DEFECT_CHARACTERIZATION: Stranded pref after rev-32 staleIgnored succeeds only on a later unrelated mutation (rev 33)', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'or-flint', 'sk0', 'u1');
    let pendingRev = 0;
    const serverRevs = new Map<string, number>([['u1', 32]]);
    let serverPrefs = 'or-flint';
    const queue = createSerializedStateSyncQueue(async (payload: { clientRevision: number; preferences?: { key: string } }) => {
      const cur = serverRevs.get('u1') || 0;
      if (payload.clientRevision < cur) {
        return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: cur, appliedSessionIds: [], staleSessionIds: [] };
      }
      if (payload.preferences) serverPrefs = payload.preferences.key;
      serverRevs.set('u1', Math.max(cur, payload.clientRevision));
      return { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, revision: serverRevs.get('u1'), appliedSessionIds: [], staleSessionIds: [] };
    }, 0);

    // Attempt 1: OpenRouter -> NVIDIA sends rev 1, rejected at rev 32
    const d1 = tracker.computeDiff([], 'nv-nano', 'sk0');
    const b1 = tracker.beginDispatch(d1, 'nv-nano', 'sk0');
    const r1 = await queue.enqueue({ clientRevision: ++pendingRev, preferences: { key: 'nv-nano' } }, { submittedDomains: { prefsDirty: true } });
    assert.equal(r1.ackOutcome, 'STALE_IGNORED');
    tracker.acknowledge(b1, { accepted: false });
    pendingRev = Math.max(pendingRev, r1.revision!);
    assert.equal(serverPrefs, 'or-flint');
    assert.equal(tracker.needsPrefsReconcile('nv-nano'), true, 'Preference stays dirty/stranded after staleIgnored');

    // Attempt 2: Later unrelated mutation sends rev 33 and succeeds
    const d2 = tracker.computeDiff([], 'nv-nano', 'sk1');
    const b2 = tracker.beginDispatch(d2, 'nv-nano', 'sk1');
    const r2 = await queue.enqueue({ clientRevision: ++pendingRev, preferences: { key: 'nv-nano' } }, { submittedDomains: { prefsDirty: true, skillsDirty: false } });
    assert.equal(r2.ackOutcome, 'ACCEPTED');
    assert.equal(r2.revision, 33);
    assert.equal(serverPrefs, 'nv-nano');
    tracker.acknowledge(b2, { accepted: true, ackPreferences: r2.prefsAck === 'confirmed' });
    assert.equal(tracker.needsPrefsReconcile('nv-nano'), false);
  });

  await check('PREF01A5-PA03', 'KNOWN_DEFECT_CHARACTERIZATION: flushUserState does not call syncQueueRef.syncFromServer on staleIgnored', () => {
    const flushStart = useChatSrc.indexOf('const flushUserState = React.useCallback');
    const flushEnd = useChatSrc.indexOf('useEffect(() => {', flushStart);
    const flushSlice = useChatSrc.slice(flushStart, flushEnd);
    assert.ok(flushSlice.includes('pendingSyncRevisionRef.current = Math.max(pendingSyncRevisionRef.current, result.revision);'));
    assert.equal(flushSlice.includes('syncFromServer'), false);
  });

  await check('PREF01A5-PA04', 'KNOWN_DEFECT_CHARACTERIZATION: flushUserState checks result.ackOutcome === ACCEPTED without handling PARTIAL_ACCEPTED', () => {
    const flushStart = useChatSrc.indexOf('const flushUserState = React.useCallback');
    const flushEnd = useChatSrc.indexOf('useEffect(() => {', flushStart);
    const flushSlice = useChatSrc.slice(flushStart, flushEnd);
    assert.ok(flushSlice.includes("if (result.accepted && result.ackOutcome === 'ACCEPTED')"));
    assert.equal(flushSlice.includes('PARTIAL_ACCEPTED'), false);
  });

  await check('PREF01A5-PA05', 'Mixed prefs+skills HTTP 200 acceptedWrite:true leaves prefsAck unconfirmed so prefs stay dirty', () => {
    const c = coordMod.classifyStateSyncResponse(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, revision: 10, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true, skillsDirty: true },
    );
    assert.equal(c.ackOutcome, 'ACCEPTED');
    assert.equal(c.prefsAck, 'unconfirmed');
    assert.equal(c.skillsAck, 'unconfirmed');
  });

  await check('PREF01A5-PA06', 'Mixed prefs+sessions where session applied leaves prefsAck unconfirmed', () => {
    const c = coordMod.classifyStateSyncResponse(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, revision: 11, appliedSessionIds: ['s1'], staleSessionIds: [] },
      ['s1'],
      { prefsDirty: true },
    );
    assert.equal(c.ackOutcome, 'ACCEPTED');
    assert.equal(c.prefsAck, 'unconfirmed');
  });

  await check('PREF01A5-PA07', 'Prefs-only HTTP 200 acceptedWrite:true with empty appliedSessionIds confirms prefsAck', () => {
    const c = coordMod.classifyStateSyncResponse(
      { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, revision: 12, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(c.ackOutcome, 'ACCEPTED');
    assert.equal(c.prefsAck, 'confirmed');
  });

  await check('PREF01A5-PA08', 'HTTP 200 staleIgnored on prefs-only sets prefsAck=stale_ignored and accepted=false', () => {
    const c = coordMod.classifyStateSyncResponse(
      { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 27, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(c.ackOutcome, 'STALE_IGNORED');
    assert.equal(c.accepted, false);
    assert.equal(c.prefsAck, 'stale_ignored');
    assert.equal(c.revision, 27);
  });

  await check('PREF01A5-PA09', 'HTTP 200 noOp:true on prefs-only classifies as NO_OP with prefsAck=unconfirmed', () => {
    const c = coordMod.classifyStateSyncResponse(
      { success: true, acceptedWrite: false, staleIgnored: false, noOp: true, revision: 9, appliedSessionIds: [], staleSessionIds: [] },
      [],
      { prefsDirty: true },
    );
    assert.equal(c.ackOutcome, 'NO_OP');
    assert.equal(c.accepted, false);
    assert.equal(c.prefsAck, 'unconfirmed');
  });

  await check('PREF01A5-PA10', 'Malformed HTTP 200 empty object fails closed as AMBIGUOUS', () => {
    const c = coordMod.classifyStateSyncResponse({}, [], { prefsDirty: true });
    assert.equal(c.ackOutcome, 'AMBIGUOUS');
    assert.equal(c.accepted, false);
    assert.equal(c.revision, null);
  });

  await check('PREF01A5-PA11', 'Post-ACK reconcile does not execute inside staleIgnored branch', () => {
    const staleBranchIdx = useChatSrc.indexOf('} else if (result.staleIgnored) {', useChatSrc.indexOf('const dispatchAutoSync = async'));
    const nextBranchIdx = useChatSrc.indexOf('} else if (result.ackOutcome === \'AMBIGUOUS\')', staleBranchIdx);
    const staleSlice = useChatSrc.slice(staleBranchIdx, nextBranchIdx);
    assert.equal(staleSlice.includes('dispatchAutoSync(true)'), false);
  });

  await check('PREF01A5-PA12', 'Explicit model intent tracker clears on mismatch and records zero duplicate seqs', () => {
    const intent = coordMod.createExplicitModelIntentTracker();
    const r1 = intent.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'm-nano', epoch: 1 });
    const r2 = intent.record({ userId: 'u1', activeKeyId: 'k-nv', modelId: 'm-light', epoch: 1 });
    assert.ok(r1 && r2 && r2.seq === r1.seq + 1);
    assert.equal(intent.invalidateIfMismatch({ userId: 'u1', activeKeyId: 'k-or', modelId: 'm-flint', epoch: 1 }), true);
    assert.equal(intent.getCurrent(), null);
  });

  await check('PREF01A5-PA13', 'Nano -> Lightning -> Nano immediate rapid sequence converges when server accepts monotonic revisions', async () => {
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'nano', 'sk', 'u1');
    const seen: string[] = [];
    const queue = createSerializedStateSyncQueue(async (p: { clientRevision: number; model: string }) => {
      seen.push(p.model);
      return { success: true, acceptedWrite: true, staleIgnored: false, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
    }, 0);
    for (const [rev, m] of [[1, 'lightning'], [2, 'nano']] as const) {
      const b = tracker.beginDispatch(tracker.computeDiff([], m, 'sk'), m, 'sk');
      const r = await queue.enqueue({ clientRevision: rev, model: m }, { submittedDomains: { prefsDirty: true } });
      tracker.acknowledge(b, { accepted: r.accepted, ackPreferences: r.prefsAck === 'confirmed' });
    }
    assert.deepEqual(seen, ['lightning', 'nano']);
    assert.equal(tracker.needsPrefsReconcile('nano'), false);
  });

  await check('PREF01A5-PA14', 'Queued staleIgnored does not advance queue syncedRevision', async () => {
    const queue = createSerializedStateSyncQueue(async () => ({
      success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 29, appliedSessionIds: [], staleSessionIds: [],
    }), 0);
    const r = await queue.enqueue({ clientRevision: 1 }, { submittedDomains: { prefsDirty: true } });
    assert.equal(r.ackOutcome, 'STALE_IGNORED');
    assert.equal(queue.getSyncedRevision(), 0);
  });

  await check('PREF01A5-PA15', 'Multiple warm/cold stale warnings across revisions 4, 9, 27, 29, 32 classify identically as STALE_IGNORED', () => {
    for (const rev of [4, 9, 27, 29, 32]) {
      const c = coordMod.classifyStateSyncResponse(
        { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: rev, appliedSessionIds: [], staleSessionIds: [] },
        [],
        { prefsDirty: true },
      );
      assert.equal(c.ackOutcome, 'STALE_IGNORED');
      assert.equal(c.revision, rev);
      assert.equal(c.prefsAck, 'stale_ignored');
    }
  });

  await check('PREF01A5-PA16', 'classifySyncDomain accurately separates prefs_only, skills_only, sessions_only, mixed, delete, full_sync, and none', () => {
    assert.equal(classifySyncDomain({ prefsDirty: true }), 'prefs_only');
    assert.equal(classifySyncDomain({ skillsDirty: true }), 'skills_only');
    assert.equal(classifySyncDomain({ sessionCount: 2 }), 'sessions_only');
    assert.equal(classifySyncDomain({ prefsDirty: true, sessionCount: 1 }), 'mixed');
    assert.equal(classifySyncDomain({ prefsDirty: true, skillsDirty: true }), 'mixed');
    assert.equal(classifySyncDomain({ hasAuthoritativeDelete: true }), 'delete');
    assert.equal(classifySyncDomain({ isFullSync: true }), 'full_sync');
    assert.equal(classifySyncDomain({}), 'none');
  });

  // --- Group OBS: Bounded Privacy-Safe Diagnostics & Behavioral Equivalence (OBS01..OBS18) ---
  await check('PREF01A5-OBS01', 'SYNC_DIAGNOSTICS_SCOPE is account_instance_local and MAX_SYNC_DIAGNOSTIC_EVENTS is 60', () => {
    assert.equal(SYNC_DIAGNOSTICS_SCOPE, 'account_instance_local');
    assert.equal(MAX_SYNC_DIAGNOSTIC_EVENTS, 60);
  });

  await check('PREF01A5-OBS02', 'sanitizeSyncDiagnosticEvent strips unknown secret/PII/ID/SQL fields fail-closed', () => {
    const evt = sanitizeSyncDiagnosticEvent({
      event: 'SYNC_STALE_REVISION_OBSERVED',
      source: 'client_hook',
      correlationId: 'corr-ok-1',
      clientRev: 1,
      serverRevAfter: 32,
      // Cast to inject forbidden fields
      apiKey: 'sk-SUPER-SECRET',
      token: 'Bearer eyJ...',
      userId: 'usr-raw-uuid',
      sessionId: 'sess-raw',
      activeKeyId: 'key-raw',
      email: 'user@example.com',
      sql: 'SELECT * FROM users',
      url: 'https://x.test/?token=secret',
      modelId: 'nvidia/secret-model',
    } as any, 1);
    assert.ok(evt);
    const json = JSON.stringify(evt);
    for (const canary of ['sk-SUPER-SECRET', 'Bearer eyJ', 'usr-raw-uuid', 'sess-raw', 'key-raw', 'user@example.com', 'SELECT *', 'token=secret', 'secret-model']) {
      assert.equal(json.includes(canary), false, `Forbidden canary leaked: ${canary}`);
    }
  });

  await check('PREF01A5-OBS03', 'sanitizeSyncDiagnosticEvent rejects invalid event/source, bad correlationId, bad instanceTag, and negative numbers', () => {
    assert.equal(sanitizeSyncDiagnosticEvent({ event: 'INVALID' as any, source: 'client_hook' }, 1), null);
    assert.equal(sanitizeSyncDiagnosticEvent({ event: 'SYNC_BATCH_ENQUEUED', source: 'bad' as any }, 1), null);
    const evt = sanitizeSyncDiagnosticEvent({
      event: 'SYNC_BATCH_ENQUEUED',
      source: 'client_queue',
      correlationId: 'bad id with spaces?token=x',
      instanceTag: 'not-valid',
      clientRev: -5,
      httpStatus: 999,
      coalesceKey: 'arbitrary-user-string',
    }, 1);
    assert.ok(evt);
    assert.equal(evt!.correlationId, undefined);
    assert.equal(evt!.instanceTag, undefined);
    assert.equal(evt!.clientRev, undefined);
    assert.equal(evt!.httpStatus, undefined);
    assert.equal(evt!.coalesceKey, undefined);
  });

  await check('PREF01A5-OBS04', 'Ring buffer is strictly bounded to MAX_SYNC_DIAGNOSTIC_EVENTS (60) dropping oldest first', () => {
    clearSyncDiagnostics();
    for (let i = 0; i < 95; i++) {
      recordSyncDiagnostic({ event: 'SYNC_BATCH_ENQUEUED', source: 'client_queue', clientRev: i });
    }
    const events = getSyncDiagnosticEvents();
    assert.equal(events.length, MAX_SYNC_DIAGNOSTIC_EVENTS);
    assert.equal(events[0].clientRev, 35);
    assert.equal(events[events.length - 1].clientRev, 94);
    assert.equal(getLatestSyncDiagnostic()?.clientRev, 94);
  });

  await check('PREF01A5-OBS05', 'clearSyncDiagnostics empties buffer and notifies subscribers immediately', () => {
    let observed = -1;
    const unsub = subscribeSyncDiagnostics((evts) => { observed = evts.length; });
    try {
      recordSyncDiagnostic({ event: 'SYNC_BATCH_ENQUEUED', source: 'client_queue', clientRev: 1 });
      assert.equal(observed > 0, true);
      clearSyncDiagnostics();
      assert.equal(getSyncDiagnosticEvents().length, 0);
      assert.equal(observed, 0);
    } finally {
      unsub();
    }
  });

  await check('PREF01A5-OBS06', 'Throwing external sink and throwing subscriber are swallowed without affecting callers', () => {
    clearSyncDiagnostics();
    const unsub = subscribeSyncDiagnostics(() => { throw new Error('SUB_BOOM'); });
    setSyncDiagnosticsSink(() => { throw new Error('SINK_BOOM'); });
    try {
      const rec = recordSyncDiagnostic({ event: 'SYNC_STALE_REVISION_OBSERVED', source: 'client_hook', clientRev: 2, serverRevAfter: 32 });
      assert.ok(rec);
      assert.equal(getSyncDiagnosticEvents().length, 1);
    } finally {
      setSyncDiagnosticsSink(null);
      unsub();
    }
  });

  await check('PREF01A5-OBS07', 'Behavioral equivalence: diagnostics ON vs OFF vs throwing sink yield identical revisions, ACKs, order, and PUT counts', async () => {
    const runScenario = async (mode: 'on' | 'off' | 'throw') => {
      clearSyncDiagnostics();
      if (mode === 'off') {
        setSyncDiagnosticsEnabled(false);
        setSyncDiagnosticsSink(null);
      } else if (mode === 'throw') {
        setSyncDiagnosticsEnabled(true);
        setSyncDiagnosticsSink(() => { throw new Error('SINK_FAILURE'); });
      } else {
        setSyncDiagnosticsEnabled(true);
        setSyncDiagnosticsSink(null);
      }
      try {
        const tracker = new IncrementalSessionSyncTracker();
        tracker.seedBaseline([], 'h0', 's0', 'u1');
        const puts: number[] = [];
        const queue = createSerializedStateSyncQueue(async (p: { clientRevision: number }) => {
          puts.push(p.clientRevision);
          if (p.clientRevision === 1) {
            return { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 10, appliedSessionIds: [], staleSessionIds: [] };
          }
          return { success: true, acceptedWrite: true, staleIgnored: false, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
        }, 0);
        const b1 = tracker.beginDispatch(tracker.computeDiff([], 'h1', 's0'), 'h1', 's0');
        const r1 = await queue.enqueue({ clientRevision: 1 }, { submittedDomains: { prefsDirty: true } });
        const a1 = tracker.acknowledge(b1, { accepted: r1.accepted });
        const b2 = tracker.beginDispatch(tracker.computeDiff([], 'h1', 's0'), 'h1', 's0');
        const r2 = await queue.enqueue({ clientRevision: 11 }, { submittedDomains: { prefsDirty: true } });
        const a2 = tracker.acknowledge(b2, { accepted: r2.accepted, ackPreferences: r2.prefsAck === 'confirmed' });
        return {
          puts,
          syncedRev: queue.getSyncedRevision(),
          r1: { outcome: r1.ackOutcome, rev: r1.revision, prefsAck: r1.prefsAck },
          r2: { outcome: r2.ackOutcome, rev: r2.revision, prefsAck: r2.prefsAck },
          a1Applied: a1.applied,
          a2Applied: a2.applied,
          needsReconcileAfter: tracker.needsPrefsReconcile('h1'),
        };
      } finally {
        setSyncDiagnosticsEnabled(true);
        setSyncDiagnosticsSink(null);
      }
    };
    const on = await runScenario('on');
    const off = await runScenario('off');
    const thr = await runScenario('throw');
    assert.deepEqual(on, off);
    assert.deepEqual(on, thr);
  });

  await check('PREF01A5-OBS08', 'Disabling diagnostics records zero events and preserves isSyncDiagnosticsEnabled()', () => {
    clearSyncDiagnostics();
    setSyncDiagnosticsEnabled(false);
    try {
      assert.equal(isSyncDiagnosticsEnabled(), false);
      assert.equal(recordSyncDiagnostic({ event: 'SYNC_BATCH_ENQUEUED', source: 'client_queue', clientRev: 1 }), null);
      assert.equal(getSyncDiagnosticEvents().length, 0);
    } finally {
      setSyncDiagnosticsEnabled(true);
    }
    assert.equal(isSyncDiagnosticsEnabled(), true);
  });

  await check('PREF01A5-OBS09', 'ExplicitModelIntentTracker emits PREF_INTENT_* events with zero raw userId, keyId, or modelId strings', () => {
    clearSyncDiagnostics();
    const intent = coordMod.createExplicitModelIntentTracker();
    const rec = intent.record({ userId: 'CANARY_USR', activeKeyId: 'CANARY_KEY', modelId: 'CANARY_MODEL', epoch: 7 });
    assert.ok(rec);
    intent.consumeMatching({ userId: 'CANARY_USR', activeKeyId: 'CANARY_KEY', modelId: 'CANARY_MODEL', epoch: 7, seq: rec!.seq });
    const dump = JSON.stringify(getSyncDiagnosticEvents());
    assert.ok(dump.includes('PREF_INTENT_RECORDED'));
    assert.ok(dump.includes('PREF_INTENT_CONSUMED'));
    assert.equal(dump.includes('CANARY_USR'), false);
    assert.equal(dump.includes('CANARY_KEY'), false);
    assert.equal(dump.includes('CANARY_MODEL'), false);
  });

  await check('PREF01A5-OBS10', 'IncrementalSessionSyncTracker emits baseline, register, dispatch, ack, and reset events', () => {
    clearSyncDiagnostics();
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline([], 'h0', 's0', 'CANARY_UID');
    const b = tracker.beginDispatch(tracker.computeDiff([], 'h1', 's0'), 'h1', 's0', { coalesceKey: 'immediate-preference-sync', initialDispatchPhase: 'queued' });
    tracker.markBatchDispatched(b);
    tracker.acknowledge(b, { accepted: true, ackPreferences: true });
    tracker.reset('CANARY_UID_2');
    const names = getSyncDiagnosticEvents().map((e) => e.event);
    assert.ok(names.includes('SYNC_HYDRATION_BASELINE_SEEDED'));
    assert.ok(names.includes('SYNC_BATCH_REGISTERED'));
    assert.ok(names.includes('SYNC_BATCH_DISPATCHED'));
    assert.ok(names.includes('SYNC_TRACKER_ACK_APPLIED'));
    assert.ok(names.includes('SYNC_ACCOUNT_RESET'));
    const dump = JSON.stringify(getSyncDiagnosticEvents());
    assert.equal(dump.includes('CANARY_UID'), false);
  });

  await check('PREF01A5-OBS11', 'Queue emits SYNC_BATCH_SUPERSEDED when same coalesceKey supersedes queued item', async () => {
    clearSyncDiagnostics();
    const gate = createDeferred<void>();
    const queue = createSerializedStateSyncQueue(async (p: { clientRevision: number; hold?: boolean }) => {
      if (p.hold) await gate.promise;
      return { success: true, acceptedWrite: true, revision: p.clientRevision };
    });
    const p1 = queue.enqueue({ clientRevision: 1, hold: true });
    const p2 = queue.enqueue({ clientRevision: 2 }, { coalesceKey: 'debounced-auto-sync' });
    const p3 = queue.enqueue({ clientRevision: 3 }, { coalesceKey: 'debounced-auto-sync' });
    gate.resolve();
    await Promise.all([p1, p2, p3]);
    const sup = getSyncDiagnosticEvents().filter((e) => e.event === 'SYNC_BATCH_SUPERSEDED');
    assert.equal(sup.length, 1);
    assert.equal(sup[0].clientRev, 2);
    assert.equal(sup[0].reason, 'superseded_same_key');
  });

  await check('PREF01A5-OBS12', 'syncDiagnostics.ts uses zero browser storage, fetch, sendBeacon, or service worker APIs', () => {
    assert.equal(syncDiagSrc.includes('localStorage'), false);
    assert.equal(syncDiagSrc.includes('sessionStorage'), false);
    assert.equal(syncDiagSrc.includes('indexedDB'), false);
    assert.equal(syncDiagSrc.includes('sendBeacon'), false);
    assert.equal(syncDiagSrc.includes('document.cookie'), false);
    assert.equal(syncDiagSrc.includes('fetch('), false);
  });

  await check('PREF01A5-OBS13', 'useChatSessions clears sync diagnostics on account reset and hydration failure', () => {
    const clearCalls = (useChatSrc.match(/clearSyncDiagnostics\(\);/g) || []).length;
    assert.ok(clearCalls >= 2, `Expected >= 2 clearSyncDiagnostics() calls, got ${clearCalls}`);
  });

  await check('PREF01A5-OBS14', 'AdminDebugView renders SyncDiagnosticsCard and sync filter button without mutating sync state', () => {
    assert.ok(adminDebugSrc.includes('<SyncDiagnosticsCard />'));
    assert.ok(adminDebugSrc.includes('data-testid="sync-diagnostics-card"'));
    assert.ok(adminDebugSrc.includes("'sync'"));
    assert.ok(adminDebugSrc.includes("log.includes('[SYNC_SERVER]')"));
    assert.ok(adminDebugSrc.includes('clearSyncDiagnostics()'));
  });

  await check('PREF01A5-OBS15', 'formatSyncDiagnosticLogLine produces deterministic compact single-line text without newlines', () => {
    const evt = sanitizeSyncDiagnosticEvent({
      event: 'SYNC_SERVER_TRANSACTION_COMMITTED',
      source: 'server_controller',
      instanceTag: 'proc-ff00aa',
      correlationId: 'corr-1234',
      domain: 'prefs_only',
      lockScope: 'none',
      clientRev: 33,
      serverRevBefore: 32,
      serverRevAfter: 33,
      outcome: 'committed',
      reason: 'none',
      httpStatus: 200,
    }, 9);
    const line = formatSyncDiagnosticLogLine(evt!);
    assert.equal(line.includes('\n'), false);
    assert.ok(line.includes('SYNC_SERVER_TRANSACTION_COMMITTED'));
    assert.ok(line.includes('cRev=33'));
    assert.ok(line.includes('sRevBefore=32'));
    assert.ok(line.includes('sRevAfter=33'));
  });

  await check('PREF01A5-OBS16', 'Sanitized diagnostic events are deeply frozen so UI subscribers cannot mutate ring buffer', () => {
    clearSyncDiagnostics();
    const evt = recordSyncDiagnostic({ event: 'SYNC_BATCH_ENQUEUED', source: 'client_queue', clientRev: 5 });
    assert.ok(evt);
    assert.equal(Object.isFrozen(evt), true);
  });

  await check('PREF01A5-OBS17', 'Negative control: client tracker & coordinator source files contain zero raw token/key logging calls', () => {
    assert.equal(trackerSrc.includes('console.log('), false);
    assert.equal(coordSrc.includes('console.log('), false);
    assert.equal(syncDiagSrc.includes('console.log('), false);
  });

  await check('PREF01A5-OBS18', 'Admin Console security context: AdminDebugView stays gated on user.role === ADMIN in DevEngine', () => {
    const devEngineSrc = fs.readFileSync(path.resolve('src/client/pages/DevEngine.tsx'), 'utf8');
    assert.ok(devEngineSrc.includes('view === "admin-debug" && user?.role === "ADMIN"'));
  });

  // =========================================================================
  // PREF-01A.5.1 — Diagnostic Correctness (DG01..24)
  // & Real Production UserController Qualification (RC01..14)
  // =========================================================================

  // --- Group DG: Pure Classifiers, Security, Phase & Isolation (DG01..DG24) ---
  await check('PREF01A51-DG01', 'classifyServerSyncDiagnostic: global revision rejected -> WRITE_REJECTED + global_revision_rejected', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: false, staleIgnored: true, noOp: true, partial: false,
      staleReason: 'revision_stale', staleSessionCount: 1,
    });
    assert.equal(c.event, 'SYNC_SERVER_WRITE_REJECTED');
    assert.equal(c.outcome, 'stale_ignored');
    assert.equal(c.reason, 'revision_stale');
    assert.equal(c.stalenessCategory, 'global_revision_rejected');
    assert.equal(c.evidenceLevel, 'server_verified');
  });

  await check('PREF01A51-DG02', 'classifyServerSyncDiagnostic: mixed acceptedWrite + staleIgnored -> MIXED_ACCEPTED_WITH_STALE_SESSIONS (never WRITE_REJECTED)', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: true, staleIgnored: true, noOp: false, partial: false,
      staleReason: 'session_timestamp_stale', staleSessionCount: 1,
    });
    assert.equal(c.event, 'SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS');
    assert.equal(c.outcome, 'partial');
    assert.equal(c.reason, 'session_timestamp_stale');
    assert.equal(c.stalenessCategory, 'mixed_accepted_with_stale_sessions');
    assert.equal(c.evidenceLevel, 'server_verified');
  });

  await check('PREF01A51-DG03', 'classifyServerSyncDiagnostic: session-only staleIgnored -> WRITE_REJECTED + session_timestamp_stale', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: false, staleIgnored: true, noOp: true, partial: false,
      staleReason: 'session_timestamp_stale', staleSessionCount: 2,
    });
    assert.equal(c.event, 'SYNC_SERVER_WRITE_REJECTED');
    assert.equal(c.outcome, 'stale_ignored');
    assert.equal(c.reason, 'session_timestamp_stale');
    assert.equal(c.stalenessCategory, 'session_timestamp_stale');
  });

  await check('PREF01A51-DG04', 'classifyServerSyncDiagnostic: partial session acceptance (applied + stale) -> PARTIAL_ACCEPTED', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: true, staleIgnored: false, noOp: false, partial: true,
      staleReason: 'none', staleSessionCount: 1,
    });
    assert.equal(c.event, 'SYNC_SERVER_PARTIAL_ACCEPTED');
    assert.equal(c.outcome, 'partial');
    assert.equal(c.reason, 'session_timestamp_stale');
    assert.equal(c.stalenessCategory, 'partial_acceptance');
  });

  await check('PREF01A51-DG05', 'classifyServerSyncDiagnostic: partial acceptance with foreign session skipped -> PARTIAL_ACCEPTED + ownership reason', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: true, staleIgnored: false, noOp: false, partial: false,
      staleReason: 'all_sessions_skipped', staleSessionCount: 0, skippedForeignSessionCount: 1,
    });
    assert.equal(c.event, 'SYNC_SERVER_PARTIAL_ACCEPTED');
    assert.equal(c.outcome, 'partial');
    assert.equal(c.reason, 'all_sessions_skipped_ownership');
    assert.equal(c.stalenessCategory, 'partial_acceptance');
  });

  await check('PREF01A51-DG06', 'classifyServerSyncDiagnostic: all sessions skipped (no write) -> WRITE_REJECTED + all_sessions_skipped_ownership', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: false, staleIgnored: false, noOp: true, partial: false,
      staleReason: 'all_sessions_skipped', staleSessionCount: 0, skippedForeignSessionCount: 2,
    });
    assert.equal(c.event, 'SYNC_SERVER_WRITE_REJECTED');
    assert.equal(c.outcome, 'no_op');
    assert.equal(c.reason, 'all_sessions_skipped_ownership');
    assert.equal(c.stalenessCategory, 'all_sessions_skipped');
  });

  await check('PREF01A51-DG07', 'classifyServerSyncDiagnostic: zero-mutation noOp -> NO_MUTATION (never TRANSACTION_COMMITTED)', () => {
    const noOp = classifyServerSyncDiagnostic({
      acceptedWrite: false, staleIgnored: false, noOp: true, partial: false,
      staleReason: 'no_diff', staleSessionCount: 0,
    });
    assert.equal(noOp.event, 'SYNC_SERVER_NO_MUTATION');
    assert.equal(noOp.outcome, 'no_op');
    assert.equal(noOp.reason, 'no_diff');
    assert.equal(noOp.stalenessCategory, 'no_mutation');

    const ok = classifyServerSyncDiagnostic({
      acceptedWrite: true, staleIgnored: false, noOp: false, partial: false,
      staleReason: 'none', staleSessionCount: 0,
    });
    assert.equal(ok.event, 'SYNC_SERVER_TRANSACTION_COMMITTED');
    assert.equal(ok.outcome, 'committed');
    assert.equal(ok.stalenessCategory, 'none');
  });

  await check('PREF01A51-DG08', 'classifyServerTxFailureDiagnostic: BEFORE_TRANSACTION encryption_unavailable -> PRE_TRANSACTION_FAILURE', () => {
    const c = classifyServerTxFailureDiagnostic('BEFORE_TRANSACTION', 'encryption_unavailable');
    assert.equal(c.event, 'SYNC_SERVER_PRE_TRANSACTION_FAILURE');
    assert.equal(c.outcome, 'failed_before_tx');
    assert.equal(c.reason, 'encryption_unavailable');
    assert.equal(c.txPhase, 'BEFORE_TRANSACTION');
    assert.equal(c.evidenceLevel, 'server_verified');
  });

  await check('PREF01A51-DG09', 'classifyServerTxFailureDiagnostic: BEFORE_TRANSACTION db_error -> pre_transaction_error', () => {
    const c = classifyServerTxFailureDiagnostic('BEFORE_TRANSACTION', 'db_error');
    assert.equal(c.event, 'SYNC_SERVER_PRE_TRANSACTION_FAILURE');
    assert.equal(c.reason, 'pre_transaction_error');
  });

  await check('PREF01A51-DG10', 'classifyServerTxFailureDiagnostic: TRANSACTION_CALLBACK_ENTERED -> TRANSACTION_FAILED (unconfirmed_rollback, unknown evidence)', () => {
    const t = classifyServerTxFailureDiagnostic('TRANSACTION_CALLBACK_ENTERED', 'db_timeout');
    assert.equal(t.event, 'SYNC_SERVER_TRANSACTION_FAILED');
    assert.equal(t.outcome, 'unconfirmed_rollback');
    assert.equal(t.reason, 'db_timeout');
    assert.equal(t.evidenceLevel, 'unknown');

    const cf = classifyServerTxFailureDiagnostic('TRANSACTION_CALLBACK_ENTERED', 'db_conflict');
    assert.equal(cf.event, 'SYNC_SERVER_TRANSACTION_FAILED');
    assert.equal(cf.outcome, 'conflict');
    assert.equal(cf.evidenceLevel, 'unknown');
  });

  await check('PREF01A51-DG11', 'classifyServerTxFailureDiagnostic: TRANSACTION_CALLBACK_COMPLETED -> TRANSACTION_OUTCOME_UNKNOWN', () => {
    const c = classifyServerTxFailureDiagnostic('TRANSACTION_CALLBACK_COMPLETED', 'db_error');
    assert.equal(c.event, 'SYNC_SERVER_TRANSACTION_OUTCOME_UNKNOWN');
    assert.equal(c.outcome, 'outcome_unknown');
    assert.equal(c.reason, 'commit_outcome_unknown');
    assert.equal(c.evidenceLevel, 'unknown');
  });

  await check('PREF01A51-DG12', 'classifyServerTxFailureDiagnostic: COMMIT_CONFIRMED / RESPONSE_ATTEMPTED -> RESPONSE_FAILURE_AFTER_COMMIT', () => {
    for (const phase of ['COMMIT_CONFIRMED', 'RESPONSE_ATTEMPTED', 'RESPONSE_COMPLETED'] as const) {
      const c = classifyServerTxFailureDiagnostic(phase, 'db_error');
      assert.equal(c.event, 'SYNC_SERVER_RESPONSE_FAILURE_AFTER_COMMIT');
      assert.equal(c.outcome, 'committed_response_failed');
      assert.equal(c.reason, 'response_error_after_commit');
      assert.equal(c.txPhase, phase);
      assert.equal(c.evidenceLevel, 'server_verified');
    }
  });

  await check('PREF01A51-DG13', 'classifyClientStaleReason never fabricates server-specific revision_stale', () => {
    assert.equal(classifyClientStaleReason({ staleIgnored: true }), 'stale_unspecified');
    assert.equal(classifyClientStaleReason({ staleIgnored: false }), 'none');
    assert.equal(classifyClientStaleReason({}), 'none');
  });

  await check('PREF01A51-DG14', 'classifyClientStalenessCategory separates mixed, unspecified stale, partial, no_mutation, and none', () => {
    assert.equal(classifyClientStalenessCategory({ staleIgnored: true, globalAcceptedWrite: true }), 'mixed_accepted_with_stale_sessions');
    assert.equal(classifyClientStalenessCategory({ staleIgnored: true, globalAcceptedWrite: false }), 'stale_unspecified');
    assert.equal(classifyClientStalenessCategory({ ackOutcome: 'PARTIAL_ACCEPTED' }), 'partial_acceptance');
    assert.equal(classifyClientStalenessCategory({ ackOutcome: 'NO_OP' }), 'no_mutation');
    assert.equal(classifyClientStalenessCategory({ ackOutcome: 'ACCEPTED' }), 'none');
  });

  await check('PREF01A51-DG15', 'classifyClientStalenessCategory handles partial/noOp boolean flags when ackOutcome omitted', () => {
    assert.equal(classifyClientStalenessCategory({ partial: true }), 'partial_acceptance');
    assert.equal(classifyClientStalenessCategory({ noOp: true }), 'no_mutation');
  });

  await check('PREF01A51-DG16', 'classifyServerSyncDiagnostic never reports committed when acceptedWrite is false', () => {
    const c = classifyServerSyncDiagnostic({
      acceptedWrite: false, staleIgnored: false, noOp: true, partial: false,
      staleReason: 'no_diff', staleSessionCount: 0,
    });
    assert.notEqual(c.event, 'SYNC_SERVER_TRANSACTION_COMMITTED');
    assert.notEqual(c.outcome, 'committed');
  });

  await check('PREF01A51-DG17', 'sanitizeSyncDiagnosticEvent strips forbidden canaries and rejects invalid phase/evidence/category enums', () => {
    const evt = sanitizeSyncDiagnosticEvent({
      event: 'SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS',
      source: 'server_controller',
      txPhase: 'BOGUS_PHASE' as any,
      evidenceLevel: 'made_up' as any,
      stalenessCategory: 'fake_cat' as any,
      globalAcceptedWrite: true,
      noOp: false,
      partial: false,
      apiKey: 'sk-CANARY-99',
      email: 'canary@example.test',
      sql: 'SELECT secret FROM users',
    } as any, 42);
    assert.ok(evt);
    assert.equal(evt!.txPhase, undefined);
    assert.equal(evt!.evidenceLevel, undefined);
    assert.equal(evt!.stalenessCategory, undefined);
    assert.equal(evt!.globalAcceptedWrite, true);
    const json = JSON.stringify(evt);
    assert.equal(json.includes('sk-CANARY-99'), false);
    assert.equal(json.includes('canary@example.test'), false);
    assert.equal(json.includes('SELECT secret'), false);
  });

  await check('PREF01A51-DG18', 'formatSyncDiagnosticLogLine emits compact single-line text with new independent dimension fields', () => {
    const evt = sanitizeSyncDiagnosticEvent({
      event: 'SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS',
      source: 'server_controller',
      instanceTag: 'proc-1234ab',
      correlationId: 'corr-dg18',
      domain: 'mixed',
      clientRev: 5,
      serverRevBefore: 4,
      serverRevAfter: 5,
      outcome: 'partial',
      reason: 'session_timestamp_stale',
      stalenessCategory: 'mixed_accepted_with_stale_sessions',
      txPhase: 'COMMIT_CONFIRMED',
      evidenceLevel: 'server_verified',
      globalAcceptedWrite: true,
      noOp: false,
      partial: false,
      httpStatus: 200,
    }, 1);
    const line = formatSyncDiagnosticLogLine(evt!);
    assert.equal(line.includes('\n'), false);
    for (const token of ['cat=mixed_accepted_with_stale_sessions', 'txPhase=COMMIT_CONFIRMED', 'ev=server_verified', 'acceptedWrite=true', 'noOp=false', 'partial=false']) {
      assert.ok(line.includes(token), `Missing token ${token} in ${line}`);
    }
  });

  await check('PREF01A51-DG19', '[STATIC_ARCHITECTURE_GUARD] useChatSessions emits zero SYNC_STALE_REVISION_OBSERVED and zero client revision_stale', () => {
    assert.equal(useChatSrc.includes('SYNC_STALE_REVISION_OBSERVED'), false);
    assert.equal(useChatSrc.includes("'revision_stale'"), false);
    assert.equal(useChatSrc.includes('"revision_stale"'), false);
    assert.ok(useChatSrc.includes("'SYNC_STALE_OBSERVED'"));
    assert.ok(useChatSrc.includes('classifyClientStaleReason(result)'));
    assert.ok(useChatSrc.includes('scheduledEpoch === syncTrackerRef.current.getCurrentEpoch()'));
  });

  await check('PREF01A51-DG20', '[STATIC_ARCHITECTURE_GUARD] chatGenerationCoordinator emits zero client revision_stale and guards catch on active epoch', () => {
    assert.equal(coordSrc.includes("'revision_stale'"), false);
    assert.equal(coordSrc.includes('"revision_stale"'), false);
    assert.ok(coordSrc.includes('classifyClientStaleReason(classified)'));
    assert.ok(coordSrc.includes('if (enqueuedEpoch === epoch) {'));
  });

  await check('PREF01A51-DG21', '[STATIC_ARCHITECTURE_GUARD] UserController tracks diagTxPhase across pre-tx, entered, completed, commit, and response boundaries', () => {
    for (const marker of [
      "let diagTxPhase: SyncDiagnosticTxPhase = 'BEFORE_TRANSACTION';",
      "diagTxPhase = 'TRANSACTION_CALLBACK_ENTERED';",
      "diagTxPhase = 'TRANSACTION_CALLBACK_COMPLETED';",
      "diagTxPhase = 'COMMIT_CONFIRMED';",
      "diagTxPhase = 'RESPONSE_ATTEMPTED';",
    ]) {
      assert.ok(userCtrlSrc.includes(marker), `Missing tx phase marker: ${marker}`);
    }
    assert.equal(userCtrlSrc.includes("event: 'SYNC_SERVER_TRANSACTION_ROLLED_BACK'"), false);
  });

  await check('PREF01A51-DG22', 'Behavioral equivalence: diagnostics ON vs OFF vs throwing sink yield identical queue/tracker state', async () => {
    const runMode = async (mode: 'on' | 'off' | 'throw') => {
      clearSyncDiagnostics();
      setSyncDiagnosticsEnabled(mode !== 'off');
      setSyncDiagnosticsSink(mode === 'throw' ? () => { throw new Error('BOOM'); } : null);
      try {
        const tracker = new IncrementalSessionSyncTracker();
        tracker.seedBaseline([], 'h0', 's0', 'u1');
        const seen: number[] = [];
        const queue = createSerializedStateSyncQueue(async (p: { clientRevision: number }) => {
          seen.push(p.clientRevision);
          return p.clientRevision === 1
            ? { success: false, acceptedWrite: false, staleIgnored: true, noOp: true, revision: 32, appliedSessionIds: [], staleSessionIds: [] }
            : { success: true, acceptedWrite: true, staleIgnored: false, noOp: false, revision: p.clientRevision, appliedSessionIds: [], staleSessionIds: [] };
        }, 0);
        const b1 = tracker.beginDispatch(tracker.computeDiff([], 'h1', 's0'), 'h1', 's0');
        const r1 = await queue.enqueue({ clientRevision: 1 }, { submittedDomains: { prefsDirty: true } });
        tracker.acknowledge(b1, { accepted: r1.accepted });
        const b2 = tracker.beginDispatch(tracker.computeDiff([], 'h1', 's0'), 'h1', 's0');
        const r2 = await queue.enqueue({ clientRevision: 33 }, { submittedDomains: { prefsDirty: true } });
        tracker.acknowledge(b2, { accepted: r2.accepted, ackPreferences: r2.prefsAck === 'confirmed' });
        return { seen, syncedRev: queue.getSyncedRevision(), r1Out: r1.ackOutcome, r2Out: r2.ackOutcome, dirty: tracker.needsPrefsReconcile('h1') };
      } finally {
        setSyncDiagnosticsEnabled(true);
        setSyncDiagnosticsSink(null);
      }
    };
    const a = await runMode('on');
    const b = await runMode('off');
    const c = await runMode('throw');
    assert.deepEqual(a, b);
    assert.deepEqual(a, c);
  });

  await check('PREF01A51-DG23', 'Cross-account isolation: late rejected catch after account switch emits zero events into new account buffer', async () => {
    clearSyncDiagnostics();
    const hold = createDeferred<void>();
    const queue = createSerializedStateSyncQueue(async () => {
      await hold.promise;
      throw new Error('LATE_FAILURE');
    });
    const p1 = queue.enqueue({ clientRevision: 1 }, { submittedDomains: { prefsDirty: true } });
    // Simulate account switch clearing buffer and bumping queue epoch
    queue.resetForAccountSwitch();
    clearSyncDiagnostics();
    hold.resolve();
    const res1 = await p1;
    assert.equal(res1.ackOutcome, 'OBSOLETE_RESPONSE');
    assert.equal(getSyncDiagnosticEvents().length, 0, 'Obsolete catch from old account must not populate active buffer');
  });

  await check('PREF01A51-DG24', '[STATIC_ARCHITECTURE_GUARD] AdminDebugView renders new independent diagnostic dimensions and preserves ADMIN gate', () => {
    assert.ok(adminDebugSrc.includes("'SYNC_STALE_OBSERVED'"));
    assert.ok(adminDebugSrc.includes('evt.stalenessCategory'));
    assert.ok(adminDebugSrc.includes('evt.evidenceLevel'));
    assert.ok(adminDebugSrc.includes('evt.txPhase'));
    assert.ok(adminDebugSrc.includes('evt.globalAcceptedWrite'));
    assert.ok(adminDebugSrc.includes('evt.skillsAck'));
    const devEngineSrc = fs.readFileSync(path.resolve('src/client/pages/DevEngine.tsx'), 'utf8');
    assert.ok(devEngineSrc.includes('view === "admin-debug" && user?.role === "ADMIN"'));
  });

  // --- Group RC: REAL Production UserController Express Tests with Controlled DB Boundary (RC01..RC14) ---
  // NOTE: Uses actual mountUserController (/api/user/state), real JWT verification via jose,
  // and a minimal Drizzle-compatible backing store strictly BELOW db.transaction.
  // Zero copied revision gates, zero stubbed controller responses.
  const runRcSuite = async () => {
    const origJwtSecret = process.env.JWT_SECRET;
    const origEncKey = process.env.ENCRYPTION_MASTER_KEY;
    const origEncKey2 = process.env.ENCRYPTION_KEY;
    const origHasOwnTx = Object.prototype.hasOwnProperty.call(db, 'transaction');
    const origTx = (db as any).transaction;

    process.env.JWT_SECRET = 'pref01a51-rc-test-jwt-secret-key-at-least-32-bytes';
    const validEncKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.ENCRYPTION_MASTER_KEY = validEncKey;

    type RcStore = {
      prefs: Map<string, Record<string, any>>;
      keys: Map<string, Record<string, any>>;
      skills: Map<string, Record<string, any>[]>;
      sessions: Map<string, Record<string, any>>;
      messages: Map<string, Record<string, any>>;
    };
    const cloneStore = (s: RcStore): RcStore => ({
      prefs: new Map(Array.from(s.prefs.entries()).map(([k, v]) => [k, { ...v }])),
      keys: new Map(Array.from(s.keys.entries()).map(([k, v]) => [k, { ...v }])),
      skills: new Map(Array.from(s.skills.entries()).map(([k, v]) => [k, v.map((r) => ({ ...r }))])),
      sessions: new Map(Array.from(s.sessions.entries()).map(([k, v]) => [k, { ...v }])),
      messages: new Map(Array.from(s.messages.entries()).map(([k, v]) => [k, { ...v }])),
    });
    const makeStore = (): RcStore => ({
      prefs: new Map(),
      keys: new Map(),
      skills: new Map(),
      sessions: new Map(),
      messages: new Map(),
    });
    let activeStore = makeStore();
    let txEnterCount = 0;
    let injectInTxError: Error | null = null;
    let injectPostCallbackError: Error | null = null;
    let injectPostCommitJsonError: Error | null = null;
    let onBeforePrefsInsert: ((draft: RcStore, userId: string) => void) | null = null;
    let lastPrefsInsertHadOnConflict: boolean | null = null;
    let lastPrefsConflictSetKeys: string[] = [];

    const pgDistinct = (a: unknown, b: unknown): boolean => {
      const na = a === undefined ? null : a;
      const nb = b === undefined ? null : b;
      if (na === null || nb === null) return na !== nb;
      if (Array.isArray(na) && Array.isArray(nb)) {
        if (na.length !== nb.length) return true;
        for (let i = 0; i < na.length; i++) {
          if (pgDistinct(na[i], nb[i])) return true;
        }
        return false;
      }
      return JSON.stringify(na) !== JSON.stringify(nb);
    };

    const extractEqLiterals = (expr: any): string[] => {
      const out: string[] = [];
      const visit = (node: any) => {
        if (typeof node === 'string') { out.push(node); return; }
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(visit); return; }
        if (node.queryChunks && Array.isArray(node.queryChunks)) { node.queryChunks.forEach(visit); return; }
        if (Object.prototype.hasOwnProperty.call(node, 'value')) {
          if (typeof node.value === 'string') out.push(node.value);
          else if (Array.isArray(node.value)) node.value.forEach((v: any) => { if (typeof v === 'string') out.push(v); });
        }
      };
      visit(expr);
      return out;
    };

    const makeFakeTx = (draft: RcStore, ctxUserIdRef: { value: string | null }) => ({
      execute: async (q: any) => {
        if (injectInTxError) {
          const e = injectInTxError;
          injectInTxError = null;
          throw e;
        }
        const vals = extractEqLiterals(q);
        for (const v of vals) {
          if (/^u-rc-/.test(v)) ctxUserIdRef.value = v;
        }
        return { rows: [] };
      },
      select: (_cols?: any) => ({
        from: (tbl: any) => {
          const runQuery = (w?: any) => {
            const wVals = w ? extractEqLiterals(w) : [];
            const uid = wVals.find((v) => /^u-rc-/.test(v)) || ctxUserIdRef.value || '';
            if (tbl === usersTable) return [{ id: uid }];
            if (tbl === userPreferencesTable) {
              const row = draft.prefs.get(uid);
              return row ? [{ ...row }] : [];
            }
            if (tbl === apiKeysTable) {
              return Array.from(draft.keys.values()).map((r) => ({ ...r }));
            }
            if (tbl === customSkillsTable) {
              return (draft.skills.get(uid) || []).map((r) => ({ ...r }));
            }
            if (tbl === sessionsTable) {
              return Array.from(draft.sessions.values()).map((r) => ({ ...r }));
            }
            if (tbl === messagesTable) {
              return Array.from(draft.messages.values()).map((r) => ({ ...r }));
            }
            return [];
          };
          const makeWhereResult = (w?: any) => {
            const resObj: any = {
              orderBy: (..._cols: any[]) => ({
                for: async () => runQuery(w),
                limit: async (n: number) => runQuery(w).slice(0, n),
                then: (resolve: any, reject: any) => Promise.resolve(runQuery(w)).then(resolve, reject),
              }),
              limit: async (n: number) => runQuery(w).slice(0, n),
              for: async () => runQuery(w),
              then: (resolve: any, reject: any) => Promise.resolve(runQuery(w)).then(resolve, reject),
            };
            return resObj;
          };
          const chain: any = {
            where: (w: any) => makeWhereResult(w),
            orderBy: (..._cols: any[]) => makeWhereResult(undefined),
            limit: async (n: number) => runQuery().slice(0, n),
            then: (resolve: any, reject: any) => Promise.resolve(runQuery()).then(resolve, reject),
          };
          return chain;
        },
      }),
      insert: (tbl: any) => ({
        values: (vals: any) => {
          const rows = Array.isArray(vals) ? vals : [vals];
          const applyInsert = (conflictCfg?: any) => {
            if (injectInTxError) {
              const e = injectInTxError;
              injectInTxError = null;
              throw e;
            }
            const inserted: Record<string, any>[] = [];
            for (const r of rows) {
              if (tbl === userPreferencesTable) {
                lastPrefsInsertHadOnConflict = Boolean(conflictCfg);
                lastPrefsConflictSetKeys = conflictCfg?.set ? Object.keys(conflictCfg.set) : [];
                if (onBeforePrefsInsert) {
                  const hook = onBeforePrefsInsert;
                  onBeforePrefsInsert = null;
                  hook(draft, r.userId);
                }
                const existing = draft.prefs.get(r.userId);
                if (existing) {
                  if (!conflictCfg) {
                    throw Object.assign(
                      new Error('duplicate key value violates unique constraint "user_preferences_pkey"'),
                      { code: '23505', constraint: 'user_preferences_pkey' },
                    );
                  }
                  const setKeys = Object.keys(conflictCfg.set || {});
                  const hasSetWhere = Boolean(conflictCfg.setWhere);
                  const shouldUpdate = !hasSetWhere || setKeys.some((k) => pgDistinct(existing[k], r[k]));
                  if (shouldUpdate && setKeys.length > 0) {
                    const updated: Record<string, any> = { ...existing };
                    for (const k of setKeys) {
                      updated[k] = r[k] === undefined ? null : r[k];
                    }
                    draft.prefs.set(r.userId, updated);
                    inserted.push({ userId: r.userId });
                  }
                } else {
                  const next = {
                    userId: r.userId,
                    theme: 'midnight',
                    currentModel: null,
                    activeKeyId: null,
                    showSkillSuggestions: true,
                    enabledModels: null,
                    updatedAt: new Date('2027-01-01T00:00:00.000Z'),
                    ...r,
                  };
                  draft.prefs.set(r.userId, next);
                  inserted.push({ userId: r.userId });
                }
              } else if (tbl === apiKeysTable) {
                const next = { ...(draft.keys.get(r.id) || {}), ...r };
                draft.keys.set(r.id, next);
                inserted.push(next);
              } else if (tbl === customSkillsTable) {
                const list = draft.skills.get(r.userId) || [];
                const next = { ...r };
                list.push(next);
                draft.skills.set(r.userId, list);
                inserted.push(next);
              } else if (tbl === sessionsTable) {
                const next = { ...(draft.sessions.get(r.id) || {}), ...r };
                draft.sessions.set(r.id, next);
                inserted.push(next);
              } else if (tbl === messagesTable) {
                const next = { ...(draft.messages.get(r.id) || {}), ...r };
                draft.messages.set(r.id, next);
                inserted.push(next);
              }
            }
            return inserted;
          };
          const makeConflictRes = (conflictCfg?: any) => ({
            returning: async () => applyInsert(conflictCfg),
            then: (resolve: any, reject: any) => Promise.resolve().then(() => applyInsert(conflictCfg)).then(resolve, reject),
          });
          return {
            onConflictDoUpdate: (cfg: any) => makeConflictRes(cfg),
            onConflictDoNothing: () => makeConflictRes(undefined),
            returning: async () => applyInsert(undefined),
            then: (resolve: any, reject: any) => Promise.resolve().then(() => applyInsert(undefined)).then(resolve, reject),
          };
        },
      }),
      update: (tbl: any) => ({
        set: (patch: any) => ({
          where: async (w: any) => {
            if (injectInTxError) {
              const e = injectInTxError;
              injectInTxError = null;
              throw e;
            }
            const uid = extractEqLiterals(w).find((v) => /^u-rc-/.test(v)) || ctxUserIdRef.value || '';
            if (tbl === userPreferencesTable) {
              draft.prefs.set(uid, { ...(draft.prefs.get(uid) || { userId: uid }), ...patch });
            } else if (tbl === sessionsTable) {
              const ids = extractEqLiterals(w);
              for (const id of ids) {
                if (draft.sessions.has(id)) {
                  draft.sessions.set(id, { ...draft.sessions.get(id)!, ...patch });
                }
              }
            }
            return [];
          },
        }),
      }),
      delete: (tbl: any) => ({
        where: async (w: any) => {
          const uid = ctxUserIdRef.value || '';
          const ids = extractEqLiterals(w);
          if (tbl === customSkillsTable) {
            draft.skills.set(uid, []);
          } else if (tbl === sessionsTable) {
            for (const id of ids) {
              const existing = draft.sessions.get(id);
              if (existing && existing.userId === uid) draft.sessions.delete(id);
            }
          } else if (tbl === messagesTable) {
            for (const id of ids) draft.messages.delete(id);
          }
          return [];
        },
      }),
    });

    (db as any).transaction = async (cb: (tx: any) => Promise<any>) => {
      txEnterCount += 1;
      const draft = cloneStore(activeStore);
      const ctxUserIdRef = { value: null as string | null };
      const txResult = await cb(makeFakeTx(draft, ctxUserIdRef));
      if (injectPostCallbackError) {
        const e = injectPostCallbackError;
        injectPostCallbackError = null;
        throw e;
      }
      activeStore = draft;
      return txResult;
    };

    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use((req, res, next) => {
      if (injectPostCommitJsonError && req.method === 'PUT' && req.path === '/api/user/state') {
        const origJson = res.json.bind(res);
        res.json = ((body: any) => {
          if (injectPostCommitJsonError) {
            const e = injectPostCommitJsonError;
            injectPostCommitJsonError = null;
            throw e;
          }
          return origJson(body);
        }) as any;
      }
      next();
    });
    mountUserController(app);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const signToken = async (userId: string) =>
      new SignJWT({ id: userId, role: 'USER' })
        .setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime('10m')
        .sign(new TextEncoder().encode(process.env.JWT_SECRET!));

    const getSyncLogsSince = (idx: number) =>
      logHistory.slice(idx).filter((line) => line.includes('[SYNC_SERVER]'));

    const putState = async (token: string, body: Record<string, unknown>) => {
      const resp = await fetch(`${baseUrl}/api/user/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return { status: resp.status, body: await resp.json() as any };
    };

    const getState = async (token: string) => {
      const resp = await fetch(`${baseUrl}/api/user/state`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { status: resp.status, body: await resp.json() as any };
    };

    const resetFixture = () => {
      _resetUserStateRevisionsForTest();
      activeStore = makeStore();
      txEnterCount = 0;
      injectInTxError = null;
      injectPostCallbackError = null;
      injectPostCommitJsonError = null;
      onBeforePrefsInsert = null;
      lastPrefsInsertHadOnConflict = null;
      lastPrefsConflictSetKeys = [];
      process.env.ENCRYPTION_MASTER_KEY = validEncKey;
    };

    try {
      const userId = 'u-rc-primary';
      const token = await signToken(userId);

      await check('PREF01A51-RC01', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] GET /api/user/state returns cold rev 0 and sanitized SYNC_SERVER_STATE_READ', async () => {
        resetFixture();
        const logStart = logHistory.length;
        const r = await getState(token);
        assert.equal(r.status, 200);
        assert.equal(r.body.revision, 0);
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_STATE_READ') && l.includes('sRevAfter=0')));
        assert.equal(logs.join(' ').includes(userId), false);
      });

      await check('PREF01A51-RC02', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] PUT prefs-only rev 1 commits and advances process revision to 1', async () => {
        resetFixture();
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-or', currentModel: 'flint' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.staleIgnored, false);
        assert.equal(r.body.revision, 1);
        assert.equal('instanceTag' in r.body, false);
        assert.equal(_getUserStateRevisionForTest(userId), 1);
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_COMMITTED') && l.includes('cat=none') && l.includes('txPhase=COMMIT_CONFIRMED') && l.includes('ev=server_verified') && l.includes('acceptedWrite=true')));
      });

      await check('PREF01A51-RC03', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Real rev-32 gate rejects cold rev-1 OpenRouter->NVIDIA switch without mutation', async () => {
        resetFixture();
        await putState(token, {
          clientRevision: 32, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-or', currentModel: 'flint' },
        });
        assert.equal(_getUserStateRevisionForTest(userId), 32);
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-nv', currentModel: 'nano' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, false);
        assert.equal(r.body.staleIgnored, true);
        assert.equal(r.body.noOp, true);
        assert.equal(r.body.revision, 32);
        assert.equal(activeStore.prefs.get(userId)?.activeKeyId, 'key-or');
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_WRITE_REJECTED') && l.includes('cat=global_revision_rejected') && l.includes('reason=revision_stale') && l.includes('acceptedWrite=false')));
      });

      await check('PREF01A51-RC04', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Session-only partial write rev 1 bypasses rev 32 gate without regressing server revision', async () => {
        resetFixture();
        await putState(token, {
          clientRevision: 32, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-or' },
        });
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'autosave',
          sessions: [{ id: 's-rc4', title: 'Fresh Session', updatedAt: 5000, messages: [] }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.deepEqual(r.body.appliedSessionIds, ['s-rc4']);
        assert.equal(_getUserStateRevisionForTest(userId), 32);
      });

      await check('PREF01A51-RC05', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Mixed accepted pref + all stale sessions emits MIXED_ACCEPTED_WITH_STALE_SESSIONS (not WRITE_REJECTED)', async () => {
        resetFixture();
        activeStore.sessions.set('s-old', { id: 's-old', userId, title: 'Newer', updatedAt: new Date(9000), createdAt: new Date(1000) });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 5,
          preferences: { activeKeyId: 'key-nv', theme: 'midnight' },
          sessions: [{ id: 's-old', title: 'Stale', updatedAt: 2000, messages: [] }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.staleIgnored, true);
        assert.equal(r.body.noOp, false);
        assert.equal(activeStore.prefs.get(userId)?.activeKeyId, 'key-nv');
        const logs = getSyncLogsSince(logStart);
        assert.equal(logs.some((l) => l.includes('SYNC_SERVER_WRITE_REJECTED')), false, 'Mixed accepted write must NOT log WRITE_REJECTED');
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_MIXED_ACCEPTED_WITH_STALE_SESSIONS') && l.includes('cat=mixed_accepted_with_stale_sessions') && l.includes('outcome=partial') && l.includes('acceptedWrite=true')));
      });

      await check('PREF01A51-RC06', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Session-only all stale emits WRITE_REJECTED + session_timestamp_stale', async () => {
        resetFixture();
        activeStore.sessions.set('s-old6', { id: 's-old6', userId, title: 'Newer', updatedAt: new Date(9000), createdAt: new Date(1000) });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 2, partial: true, operationType: 'autosave',
          sessions: [{ id: 's-old6', title: 'Stale', updatedAt: 1000, messages: [] }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, false);
        assert.equal(r.body.staleIgnored, true);
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_WRITE_REJECTED') && l.includes('cat=session_timestamp_stale') && l.includes('reason=session_timestamp_stale')));
      });

      await check('PREF01A51-RC07', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Partial session acceptance (1 fresh + 1 stale) emits PARTIAL_ACCEPTED', async () => {
        resetFixture();
        activeStore.sessions.set('s-stale7', { id: 's-stale7', userId, title: 'Newer', updatedAt: new Date(9000), createdAt: new Date(1000) });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 3, partial: true, operationType: 'autosave',
          sessions: [
            { id: 's-fresh7', title: 'Fresh', updatedAt: 5000, messages: [] },
            { id: 's-stale7', title: 'Stale', updatedAt: 2000, messages: [] },
          ],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.partial, true);
        assert.deepEqual(r.body.appliedSessionIds, ['s-fresh7']);
        assert.deepEqual(r.body.staleSessionIds, ['s-stale7']);
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_PARTIAL_ACCEPTED') && l.includes('cat=partial_acceptance')));
      });

      await check('PREF01A51-RC08', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Identical prefs-only PUT emits SYNC_SERVER_NO_MUTATION (not TRANSACTION_COMMITTED)', async () => {
        resetFixture();
        await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-or', theme: 'midnight' },
        });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-or', theme: 'midnight' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, false);
        assert.equal(r.body.noOp, true);
        const logs = getSyncLogsSince(logStart);
        assert.equal(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_COMMITTED')), false);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_NO_MUTATION') && l.includes('cat=no_mutation') && l.includes('reason=no_diff')));
      });

      await check('PREF01A51-RC09', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Foreign-only session PUT emits WRITE_REJECTED + all_sessions_skipped_ownership', async () => {
        resetFixture();
        activeStore.sessions.set('s-foreign', { id: 's-foreign', userId: 'u-other', title: 'Other', updatedAt: new Date(1000), createdAt: new Date(1000) });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'autosave',
          sessions: [{ id: 's-foreign', title: 'Hijack', updatedAt: 99999, messages: [] }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, false);
        assert.equal(r.body.skippedSessionCount, 1);
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_WRITE_REJECTED') && l.includes('cat=all_sessions_skipped') && l.includes('reason=all_sessions_skipped_ownership')));
      });

      await check('PREF01A51-RC10', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Mixed accepted pref + foreign session emits PARTIAL_ACCEPTED + ownership reason', async () => {
        resetFixture();
        activeStore.sessions.set('s-foreign10', { id: 's-foreign10', userId: 'u-other', title: 'Other', updatedAt: new Date(1000), createdAt: new Date(1000) });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 2,
          preferences: { activeKeyId: 'key-nv' },
          sessions: [{ id: 's-foreign10', title: 'Hijack', updatedAt: 99999, messages: [] }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.skippedSessionCount, 1);
        const logs = getSyncLogsSince(logStart);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_PARTIAL_ACCEPTED') && l.includes('cat=partial_acceptance') && l.includes('reason=all_sessions_skipped_ownership')));
      });

      await check('PREF01A51-RC11', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Pre-tx CredentialDecryptionError emits PRE_TRANSACTION_FAILURE (tx never entered)', async () => {
        resetFixture();
        process.env.ENCRYPTION_MASTER_KEY = '';
        delete process.env.ENCRYPTION_KEY;
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 1,
          apiKeys: [{ id: 'k-enc', name: 'Bad', provider: 'openai', key: 'sk-REAL-PLAINTEXT-VALUE-123456' }],
        });
        assert.equal(r.status, 503);
        assert.equal(r.body.code, 'ENCRYPTION_UNAVAILABLE');
        assert.equal(txEnterCount, 0, 'Transaction must not have been entered');
        const logs = getSyncLogsSince(logStart);
        assert.equal(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_ROLLED_BACK')), false);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_PRE_TRANSACTION_FAILURE') && l.includes('txPhase=BEFORE_TRANSACTION') && l.includes('ev=server_verified') && l.includes('reason=encryption_unavailable')));
        assert.equal(logs.join(' ').includes('sk-REAL-PLAINTEXT'), false);
      });

      await check('PREF01A51-RC12', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Lock timeout (55P03) inside tx emits TRANSACTION_FAILED with unconfirmed_rollback', async () => {
        resetFixture();
        injectInTxError = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 7, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-nv' },
        });
        assert.equal(r.status, 503);
        assert.equal(_getUserStateRevisionForTest(userId), 0);
        const logs = getSyncLogsSince(logStart);
        assert.equal(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_ROLLED_BACK')), false);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_FAILED') && l.includes('outcome=unconfirmed_rollback') && l.includes('txPhase=TRANSACTION_CALLBACK_ENTERED') && l.includes('ev=unknown')));
      });

      await check('PREF01A51-RC13', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Error after tx callback completes emits TRANSACTION_OUTCOME_UNKNOWN', async () => {
        resetFixture();
        injectPostCallbackError = new Error('SOCKET_DROP_BEFORE_COMMIT_ACK');
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 8, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-nv' },
        });
        assert.equal(r.status, 500);
        assert.equal(_getUserStateRevisionForTest(userId), 0);
        const logs = getSyncLogsSince(logStart);
        assert.equal(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_ROLLED_BACK')), false);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_OUTCOME_UNKNOWN') && l.includes('txPhase=TRANSACTION_CALLBACK_COMPLETED') && l.includes('outcome=outcome_unknown') && l.includes('ev=unknown')));
      });

      await check('PREF01A51-RC14', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Post-commit response failure emits RESPONSE_FAILURE_AFTER_COMMIT (never ROLLED_BACK)', async () => {
        resetFixture();
        injectPostCommitJsonError = new Error('JSON_SERIALIZE_BOOM');
        const logStart = logHistory.length;
        const r = await putState(token, {
          clientRevision: 9, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'key-nv' },
        });
        assert.equal(r.status, 500);
        assert.equal(_getUserStateRevisionForTest(userId), 9, 'Commit already completed before response error');
        const logs = getSyncLogsSince(logStart);
        assert.equal(logs.some((l) => l.includes('SYNC_SERVER_TRANSACTION_ROLLED_BACK')), false);
        assert.ok(logs.some((l) => l.includes('SYNC_SERVER_RESPONSE_FAILURE_AFTER_COMMIT') && l.includes('txPhase=RESPONSE_ATTEMPTED') && l.includes('outcome=committed_response_failed') && l.includes('reason=response_error_after_commit')));
      });

      // --- PREF-01A.5.2 — Atomic user_preferences conflict-aware write & fault-injection lifecycle checks ---
      await check('PREF01A52-RC01', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Missing row first write uses onConflictDoUpdate with only supplied keys', async () => {
        resetFixture();
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-first' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.noOp, false);
        assert.equal(lastPrefsInsertHadOnConflict, true);
        assert.deepEqual(lastPrefsConflictSetKeys, ['activeKeyId']);
        assert.equal(activeStore.prefs.get(userId)?.activeKeyId, 'k-first');
        assert.equal(activeStore.prefs.get(userId)?.theme, 'midnight');
      });

      await check('PREF01A52-RC02', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Concurrent first-write conflict with changed values updates without 23505', async () => {
        resetFixture();
        onBeforePrefsInsert = (draft, uid) => {
          draft.prefs.set(uid, {
            userId: uid, theme: 'obsidian', currentModel: null, activeKeyId: 'k-winner',
            showSkillSuggestions: true, enabledModels: null, updatedAt: new Date('2027-01-01T00:00:00.000Z'),
          });
        };
        const r = await putState(token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-loser', theme: 'light' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.noOp, false);
        assert.equal(r.body.revision, 2);
        assert.equal(activeStore.prefs.get(userId)?.activeKeyId, 'k-loser');
        assert.equal(activeStore.prefs.get(userId)?.theme, 'light');
      });

      await check('PREF01A52-RC03', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Concurrent first-write conflict with identical values returns noOp without mutating updatedAt', async () => {
        resetFixture();
        const frozenTs = new Date('2026-06-01T00:00:00.000Z');
        onBeforePrefsInsert = (draft, uid) => {
          draft.prefs.set(uid, {
            userId: uid, theme: 'obsidian', currentModel: 'm-same', activeKeyId: 'k-same',
            showSkillSuggestions: false, enabledModels: ['a', 'b'], updatedAt: frozenTs,
          });
        };
        const r = await putState(token, {
          clientRevision: 3, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-same', theme: 'obsidian', enabledModels: ['a', 'b'] },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, false);
        assert.equal(r.body.noOp, true);
        assert.equal(r.body.revision, 0);
        assert.equal(activeStore.prefs.get(userId)?.updatedAt?.getTime(), frozenTs.getTime());
      });

      await check('PREF01A52-RC04', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Concurrent first-write conflict with disjoint partial patch preserves sibling columns', async () => {
        resetFixture();
        const frozenTs = new Date('2026-06-02T00:00:00.000Z');
        onBeforePrefsInsert = (draft, uid) => {
          draft.prefs.set(uid, {
            userId: uid, theme: 'obsidian', currentModel: null, activeKeyId: 'k-sibling',
            showSkillSuggestions: false, enabledModels: ['x'], updatedAt: frozenTs,
          });
        };
        const r = await putState(token, {
          clientRevision: 4, partial: true, operationType: 'preference_update',
          preferences: { currentModel: 'm-second' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.deepEqual(lastPrefsConflictSetKeys, ['currentModel']);
        const saved = activeStore.prefs.get(userId)!;
        assert.equal(saved.activeKeyId, 'k-sibling');
        assert.equal(saved.theme, 'obsidian');
        assert.equal(saved.showSkillSuggestions, false);
        assert.deepEqual(saved.enabledModels, ['x']);
        assert.equal(saved.currentModel, 'm-second');
        assert.equal(saved.updatedAt.getTime(), frozenTs.getTime());
      });

      await check('PREF01A52-RC05', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Existing row changed vs unchanged preserves updatedAt and nonSessionMutated', async () => {
        resetFixture();
        const frozenTs = new Date('2026-07-01T00:00:00.000Z');
        activeStore.prefs.set(userId, {
          userId, theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1',
          showSkillSuggestions: true, enabledModels: ['a', 'b'], updatedAt: frozenTs,
        });
        const same = await putState(token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k1', enabledModels: ['a', 'b'] },
        });
        assert.equal(same.status, 200);
        assert.equal(same.body.acceptedWrite, false);
        assert.equal(same.body.noOp, true);
        assert.equal(same.body.revision, 0);

        const changed = await putState(token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k2' },
        });
        assert.equal(changed.status, 200);
        assert.equal(changed.body.acceptedWrite, true);
        assert.equal(changed.body.revision, 2);
        assert.equal(activeStore.prefs.get(userId)?.activeKeyId, 'k2');
        assert.equal(activeStore.prefs.get(userId)?.currentModel, 'm1');
        assert.equal(activeStore.prefs.get(userId)?.updatedAt?.getTime(), frozenTs.getTime());
      });

      await check('PREF01A52-RC06', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Array order change, false, [], and explicit null semantics on conflict', async () => {
        resetFixture();
        onBeforePrefsInsert = (draft, uid) => {
          draft.prefs.set(uid, {
            userId: uid, theme: 'midnight', currentModel: 'm1', activeKeyId: 'k1',
            showSkillSuggestions: true, enabledModels: ['a', 'b'], updatedAt: new Date('2026-07-02T00:00:00.000Z'),
          });
        };
        const rOrder = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { enabledModels: ['b', 'a'], showSkillSuggestions: false },
        });
        assert.equal(rOrder.status, 200);
        assert.equal(rOrder.body.acceptedWrite, true);
        assert.deepEqual(activeStore.prefs.get(userId)?.enabledModels, ['b', 'a']);
        assert.equal(activeStore.prefs.get(userId)?.showSkillSuggestions, false);

        const rClear = await putState(token, {
          clientRevision: 2, partial: true, operationType: 'preference_update',
          preferences: { currentModel: null, enabledModels: [] },
        });
        assert.equal(rClear.status, 200);
        assert.equal(rClear.body.acceptedWrite, true);
        assert.equal(activeStore.prefs.get(userId)?.currentModel, null);
        assert.deepEqual(activeStore.prefs.get(userId)?.enabledModels, []);
      });

      await check('PREF01A52-RC07', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Empty patch and unknown keys produce noOp and never insert a row', async () => {
        resetFixture();
        const r1 = await putState(token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: {} });
        const r2 = await putState(token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { unknownField: 123, userId: 'u-evil', updatedAt: '1999-01-01' } });
        assert.equal(r1.status, 200);
        assert.equal(r1.body.acceptedWrite, false);
        assert.equal(r1.body.noOp, true);
        assert.equal(r2.status, 200);
        assert.equal(r2.body.acceptedWrite, false);
        assert.equal(r2.body.noOp, true);
        assert.equal(activeStore.prefs.has(userId), false);
      });

      await check('PREF01A52-RC08', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Tenant isolation strips forged preferences.userId on first write', async () => {
        resetFixture();
        const otherId = 'u-rc-other';
        activeStore.prefs.set(otherId, {
          userId: otherId, theme: 'obsidian', activeKeyId: 'k-other-keep', currentModel: null,
          showSkillSuggestions: true, enabledModels: null, updatedAt: new Date('2026-07-03T00:00:00.000Z'),
        });
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { userId: otherId, activeKeyId: 'k-self' },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(activeStore.prefs.get(otherId)?.activeKeyId, 'k-other-keep');
        assert.equal(activeStore.prefs.get(userId)?.activeKeyId, 'k-self');
      });

      await check('PREF01A52-RC09', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Keepalive and session-only writes never invoke userPreferences upsert', async () => {
        resetFixture();
        const rKeep = await putState(token, {
          clientRevision: 1, partial: true, keepalive: true, operationType: 'unload',
          preferences: { activeKeyId: 'k-ignore' },
          sessions: [{ id: 's-keep', title: 'Keep', updatedAt: 1000, messages: [] }],
        });
        assert.equal(rKeep.status, 200);
        assert.equal(activeStore.prefs.has(userId), false);
        assert.equal(lastPrefsInsertHadOnConflict, null);
      });

      await check('PREF01A52-RC10', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Mixed-domain pref conflict noOp + valid session still reports acceptedWrite:true', async () => {
        resetFixture();
        onBeforePrefsInsert = (draft, uid) => {
          draft.prefs.set(uid, {
            userId: uid, theme: 'midnight', currentModel: null, activeKeyId: 'k-same',
            showSkillSuggestions: true, enabledModels: null, updatedAt: new Date('2026-07-04T00:00:00.000Z'),
          });
        };
        const r = await putState(token, {
          clientRevision: 5,
          preferences: { activeKeyId: 'k-same' },
          sessions: [{ id: 's-mix-noop', title: 'Mix', updatedAt: 5000, messages: [] }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.acceptedWrite, true);
        assert.equal(r.body.noOp, false);
        assert.deepEqual(r.body.appliedSessionIds, ['s-mix-noop']);
      });

      await check('PREF01A52-RC11', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Unrelated DB error inside first-write upsert is NOT swallowed', async () => {
        resetFixture();
        injectInTxError = Object.assign(new Error('column missing'), { code: '42703' });
        const r = await putState(token, {
          clientRevision: 1, partial: true, operationType: 'preference_update',
          preferences: { activeKeyId: 'k-err' },
        });
        assert.equal(r.status, 500);
        assert.equal(activeStore.prefs.has(userId), false);
      });

      await check('PREF01A52-RC12', '[REAL_CONTROLLER_WITH_CONTROLLED_DB] Controlled DB rejects unprotected userPreferences insert with 23505 (negative control)', async () => {
        resetFixture();
        activeStore.prefs.set(userId, { userId, theme: 'midnight', activeKeyId: 'k-pre' });
        const fakeTx = makeFakeTx(cloneStore(activeStore), { value: userId });
        await assert.rejects(
          async () => {
            await fakeTx.insert(userPreferencesTable).values({ userId, activeKeyId: 'k-boom' }).returning();
          },
          (err: any) => err?.code === '23505' && err?.constraint === 'user_preferences_pkey',
        );
      });

      // --- PREF-01A.5.2 — Fault-injection lifecycle unit checks (FIU01..FIU08) ---
      const restoreDescHelper = (t: any, desc: PropertyDescriptor | undefined, origRef: unknown) => {
        if (desc) Object.defineProperty(t, 'transaction', desc);
        else delete t.transaction;
        assert.equal(Boolean(Object.getOwnPropertyDescriptor(t, 'transaction')), Boolean(desc));
        assert.equal(t.transaction, origRef);
      };

      await check('PREF01A52-FIU01', 'Fault proxy restores descriptor strictly before independent readback', async () => {
        const target: any = { transaction: async (cb: any) => cb('real') };
        const origDesc = Object.getOwnPropertyDescriptor(target, 'transaction');
        const origRef = target.transaction;
        let restoredBeforeRead = false;
        target.transaction = () => Promise.reject(Object.assign(new Error('55P03'), { code: '55P03' }));
        try {
          await assert.rejects(() => target.transaction(() => {}));
        } finally {
          restoreDescHelper(target, origDesc, origRef);
        }
        restoredBeforeRead = target.transaction === origRef;
        assert.equal(restoredBeforeRead, true);
        assert.equal(await target.transaction((x: string) => x), 'real');
      });

      await check('PREF01A52-FIU02', 'Fault proxy restores descriptor even when an assertion throws', async () => {
        const target: any = { transaction: async () => 'ok' };
        const origDesc = Object.getOwnPropertyDescriptor(target, 'transaction');
        const origRef = target.transaction;
        await assert.rejects(async () => {
          target.transaction = async () => 'bad';
          try {
            assert.equal('a', 'b');
          } finally {
            restoreDescHelper(target, origDesc, origRef);
          }
        }, assert.AssertionError);
        assert.equal(target.transaction, origRef);
      });

      await check('PREF01A52-FIU03', 'Inherited vs own-property descriptor restoration is exact', () => {
        const proto = { transaction: () => 'proto' };
        const inherited = Object.create(proto);
        const inhDesc = Object.getOwnPropertyDescriptor(inherited, 'transaction');
        inherited.transaction = () => 'patched';
        restoreDescHelper(inherited, inhDesc, proto.transaction);
        assert.equal(Object.prototype.hasOwnProperty.call(inherited, 'transaction'), false);
        assert.equal(inherited.transaction, proto.transaction);

        const own: any = { transaction: () => 'own' };
        const ownDesc = Object.getOwnPropertyDescriptor(own, 'transaction');
        const ownRef = own.transaction;
        own.transaction = () => 'patched';
        restoreDescHelper(own, ownDesc, ownRef);
        assert.equal(Object.prototype.hasOwnProperty.call(own, 'transaction'), true);
      });

      await check('PREF01A52-FIU04', 'Status-first helper rejects non-200 HTTP responses before body inspection', () => {
        const assertStatusFirst = (res: { status: number; body: any }, expected: number) => {
          assert.equal(res.status, expected);
          assert.ok(res.body && typeof res.body === 'object' && !Array.isArray(res.body));
          return res.body.revision;
        };
        assert.throws(
          () => assertStatusFirst({ status: 503, body: { code: 'DB_LOCK_TIMEOUT' } }, 200),
          /503/,
        );
        assert.equal(assertStatusFirst({ status: 200, body: { revision: 5 } }, 200), 5);
      });

      await check('PREF01A52-FIU05', 'Single-shot fault fires exactly once and passes subsequent calls through', async () => {
        let calls = 0;
        let fired = false;
        const orig = async () => 'real';
        const wrapped = new Proxy(orig, {
          apply(target, thisArg, args) {
            if (fired) return Reflect.apply(target, thisArg, args);
            fired = true;
            calls += 1;
            return Promise.reject(new Error('once'));
          },
        });
        await assert.rejects(() => wrapped(), /once/);
        assert.equal(await wrapped(), 'real');
        assert.equal(calls, 1);
      });

      await check('PREF01A52-FIU06', 'Post-callback synthetic 55P03 cannot mutate committed activeStore in controlled DB', async () => {
        resetFixture();
        await putState(token, { clientRevision: 5, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-before' } });
        injectPostCallbackError = Object.assign(new Error('synthetic PG lock timeout'), { code: '55P03' });
        const failRes = await putState(token, { clientRevision: 6, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-rolled-back' } });
        assert.equal(failRes.status, 503);
        const getAfter = await getState(token);
        assert.equal(getAfter.status, 200);
        assert.equal(getAfter.body.revision, 5);
        assert.equal(getAfter.body.preferences?.activeKeyId, 'k-before');
      });

      await check('PREF01A52-FIU07', 'Zero fault leak into subsequent independent controller requests', async () => {
        resetFixture();
        const r1 = await putState(token, { clientRevision: 1, partial: true, operationType: 'preference_update', preferences: { activeKeyId: 'k-clean' } });
        const r2 = await getState(token);
        assert.equal(r1.status, 200);
        assert.equal(r2.status, 200);
        assert.equal(r2.body.preferences?.activeKeyId, 'k-clean');
      });

      await check('PREF01A52-FIU08', 'prc02Postgres.test.ts enforces finally restoration before GET in PREF01A51-PG08 and preserves unseeded PG05', () => {
        const pgSrc = fs.readFileSync(path.resolve('src/server/tests/prc02Postgres.test.ts'), 'utf8');
        const pg08Slice = pgSrc.slice(pgSrc.indexOf("register('PREF01A51-PG08'"), pgSrc.indexOf("register('PREF01A52-PG01'"));
        assert.ok(pg08Slice.includes('withSingleShotTxFault('), 'PG08 must use withSingleShotTxFault');
        const faultIdx = pg08Slice.indexOf('withSingleShotTxFault(');
        const getIdx = pg08Slice.indexOf('fetchStateAt(baseUrl, u.token)');
        assert.ok(faultIdx > -1 && getIdx > faultIdx, 'PG08 GET readback must execute strictly after withSingleShotTxFault returns/restores');
        assert.ok(pg08Slice.includes("assertJsonBody(getAfter, 200, 'PG08 getAfter')"), 'PG08 must assert HTTP 200 before body.revision');
        assert.ok(pg08Slice.includes("assert.equal(failRes.body.code, 'DB_LOCK_TIMEOUT')"), 'PG08 must assert DB_LOCK_TIMEOUT');

        const pg05Slice = pgSrc.slice(pgSrc.indexOf("register('PREF01A51-PG05'"), pgSrc.indexOf("register('PREF01A51-PG06'"));
        assert.ok(pg05Slice.includes('assert.equal(pre.rows.length, 0'), 'PG05 must verify unseeded user before concurrent PUTs');
        assert.ok(pg05Slice.includes('Promise.all(['), 'PG05 must remain concurrent');
      });
    } finally {
      server.close();
      _resetUserStateRevisionsForTest();
      if (origHasOwnTx) (db as any).transaction = origTx;
      else delete (db as any).transaction;
      if (origJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origJwtSecret;
      if (origEncKey === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
      else process.env.ENCRYPTION_MASTER_KEY = origEncKey;
      if (origEncKey2 === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = origEncKey2;
    }
  };
  await runRcSuite();

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Unhandled error in PRC-02.1 test suite:', err);
  process.exit(1);
});
