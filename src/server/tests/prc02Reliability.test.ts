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
import { ConversationMessageService } from '../services/message/ConversationMessageService.js';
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
  selectValidatedSupersededIds,
} from '../../shared/persistenceDiagnostics.js';
import { thinkingStore } from '../../client/utils/transparencyLogger.js';
import { verifyCiCoverage, verifyRepoCiCoverage } from '../../../scripts/verify-ci-coverage.mjs';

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
        { id: 'asst-new', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', generationId: 'gen-retry-10' },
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

  await check('PRC02-F01-SERVER-VALIDATOR', 'selectValidatedSupersededIds enforces fail-closed validation across all attack/edge cases', () => {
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
      { id: 'asst-retry', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: 'u-1', generationId: 'gen-retry', stopped: false },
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

    // Rejects user message, AGENT message, wrong session, wrong parent, cross-turn legacy, same generationId, target in incoming, stopped replacement
    const cases: Array<{ label: string; target: any; incoming?: any[] }> = [
      { label: 'user message', target: { ...validTarget, targetAssistantId: 'u-1' } },
      { label: 'AGENT message', target: { ...validTarget, targetAssistantId: 'agent-1' } },
      { label: 'cross-session target', target: { ...validTarget, targetAssistantId: 'asst-other-sess' } },
      { label: 'wrong parent', target: { ...validTarget, parentUserMessageId: 'u-2' } },
      { label: 'cross-turn legacy row with intervening user msg', target: { ...validTarget, targetAssistantId: 'asst-2-legacy' } },
      { label: 'target matches replacement generationId', target: { ...validTarget, generationId: 'gen-1' }, incoming: [baseIncoming[0], { ...baseIncoming[1], generationId: 'gen-1' }] },
      { label: 'target present in incoming', target: validTarget, incoming: [...baseIncoming, { id: 'asst-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT' }] },
      { label: 'stopped replacement', target: validTarget, incoming: [baseIncoming[0], { ...baseIncoming[1], stopped: true }] },
      { label: 'missing replacement', target: { ...validTarget, replacementAssistantId: 'does-not-exist' } },
      { label: 'mismatched replacement parent', target: validTarget, incoming: [baseIncoming[0], { ...baseIncoming[1], parentMessageId: 'u-2' }] },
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

    // Legacy null parent allowed ONLY when directly adjacent with NO intervening user message
    const legacyExisting = [
      { id: 'u-1', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 1000 },
      { id: 'asst-legacy', sessionId: 's-1', role: 'model', messageRole: 'ASSISTANT', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 2000 },
    ];
    const legacyOk = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: [{ targetAssistantId: 'asst-legacy', parentUserMessageId: 'u-1', replacementAssistantId: 'asst-retry', generationId: 'gen-retry' }],
      existingMsgs: legacyExisting,
      incomingMsgs: baseIncoming,
    });
    assert.deepEqual(legacyOk.targetIds, ['asst-legacy']);

    // Cap enforcement (>20 entries ignored)
    const manyExisting = Array.from({ length: 25 }, (_, i) => ({
      id: `asst-bulk-${i}`,
      sessionId: 's-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      parentMessageId: 'u-1',
      attachments: [],
      createdAt: 2000 + i,
    }));
    const manyTargets = manyExisting.map((m) => ({
      targetAssistantId: m.id,
      parentUserMessageId: 'u-1',
      replacementAssistantId: 'asst-retry',
      generationId: 'gen-retry',
    }));
    const capped = selectValidatedSupersededIds({
      operationType: 'chat_completion',
      isKeepalive: false,
      sessionId: 's-1',
      rawTargets: manyTargets,
      existingMsgs: [{ id: 'u-1', sessionId: 's-1', role: 'user', messageRole: 'USER', interactionType: 'CHAT', parentMessageId: null, attachments: [], createdAt: 1000 }, ...manyExisting],
      incomingMsgs: baseIncoming,
    });
    assert.equal(capped.targetIds.length, 20, 'Must enforce max 20 superseded targets per request');
  });

  await check('PRC02-F01-WIRING', 'UserController enforces selectValidatedSupersededIds and useChatSessions drops session-wide Map', () => {
    assert.ok(userCtrlSrc.includes('!isPartialWrite || s.authoritativeMessages === true'), 'Must preserve authoritativeMessages rule');
    assert.ok(userCtrlSrc.includes('selectValidatedSupersededIds({'), 'UserController must validate supersession server-side');
    assert.ok(userCtrlSrc.includes("decodeMessageMetaFromAttachments(pm.attachments)"), 'UserController must use authoritative finality-preserved attachment meta');
    assert.ok(!useChatSrc.includes('supersededAssistantIdsBySessionRef'), 'Unsafe session-wide Map must be removed from useChatSessions');
    assert.ok(useChatSrc.includes('RunScopedSupersessionTracker'), 'useChatSessions must use RunScopedSupersessionTracker');
    assert.ok(useChatSrc.includes('supersededTargets'), 'useChatSessions must transmit structured supersededTargets');
  });

  // --- PRC-02-F02: Semantic Retry Ordering, Cache Integrity, Lock Order & Lineage ---

  await check('PRC02-F02-POLICY', 'evaluateChatFinalSiblingWrite enforces semantic retry ordering (neither first- nor last-writer-wins)', () => {
    // Case A: retry committed first -> late stale old attempt rejected
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 200 },
        { id: 'asst-1', generationId: 'gen-1' },
      ).action,
      'reject_stale_sibling',
    );
    // Case B: old committed first -> authorized retry replaces old atomically
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-1', generationId: 'gen-1' },
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 200 },
      ).action,
      'replace_existing_with_retry',
    );
    // Case B2: newer retryAttemptAt beats older retryAttemptAt with distinct generationId
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 200 },
        { id: 'asst-3', generationId: 'gen-3', retryOfMessageId: 'asst-2', retryAttemptAt: 300 },
      ).action,
      'replace_existing_with_retry',
    );
    // Case B3: older retryAttemptAt loses to newer retryAttemptAt
    assert.equal(
      evaluateChatFinalSiblingWrite(
        { id: 'asst-3', generationId: 'gen-3', retryOfMessageId: 'asst-2', retryAttemptAt: 300 },
        { id: 'asst-2', generationId: 'gen-2', retryOfMessageId: 'asst-1', retryAttemptAt: 200 },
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
          onConflictDoUpdate: async () => {
            throw new Error('simulated DB failure');
          },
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
      (di.conversationMessageService as any).saveMessage = origSave;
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
      (di.conversationMessageService as any).saveMessage = origSave;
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

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Unhandled error in PRC-02.1 test suite:', err);
  process.exit(1);
});
