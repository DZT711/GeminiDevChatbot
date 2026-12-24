/**
 * R4 Sync Queue, EventSource Leak & Diagnostic Truthfulness Suite
 * IDs: SYNC01–SYNC10
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSerializedStateSyncQueue } from '../../client/services/chatGenerationCoordinator.js';
import { transparencyLogger } from '../../client/utils/transparencyLogger.js';

interface TestCase {
  id: string;
  name: string;
  run: () => void | Promise<void>;
}

const tests: TestCase[] = [
  {
    id: 'SYNC01',
    name: 'EventSource cleanup in useChatSessions.ts closes evtSource on unmount/user change',
    run: () => {
      const src = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
      assert.ok(src.includes('if (evtSource) {'));
      assert.ok(src.includes('evtSource.close();'));
    },
  },
  {
    id: 'SYNC02',
    name: 'Debounced auto-sync useEffect does NOT include apiKeys in dependency array',
    run: () => {
      const src = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
      const idx = src.indexOf("coalesceKey: 'debounced-auto-sync'");
      assert.ok(idx !== -1, 'expected coalesced debounced auto-sync');
      const tail = src.slice(idx, idx + 800);
      assert.equal(/\bapiKeys\b/.test(tail.slice(tail.indexOf('}, ['))), false, 'apiKeys must not trigger debounced sync');
    },
  },
  {
    id: 'SYNC03',
    name: 'Debounced auto-sync sends partial:true with dirty-only payloads',
    run: () => {
      const src = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
      assert.ok(src.includes('if (!liveDiff.hasChanges)'));
      assert.ok(src.includes('...(liveDiff.prefsDirty ? { preferences: livePrefsSnapshot } : {})'));
      assert.ok(src.includes('...(liveDiff.skillsDirty ? { customSkills: snap.customSkills } : {})'));
      assert.ok(src.includes('...(liveDiff.dirtySessions.length > 0 ? { sessions: liveDiff.dirtySessions } : {})'));
    },
  },
  {
    id: 'SYNC04',
    name: 'UserController keeps apiKeys and destructive deletes strictly guarded on partial writes',
    run: () => {
      const src = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
      assert.ok(src.includes('if (preparedKeys.length > 0 && !isPartialWrite)'));
      assert.ok(src.includes('!isKeepaliveWrite && (!isPartialWrite || authoritativeDelete === true)'));
      assert.ok(src.includes('!isKeepaliveWrite'));
    },
  },
  {
    id: 'SYNC05',
    name: 'Sync queue coalesces superseded queued dirty snapshots with same coalesceKey',
    run: async () => {
      const sent: number[] = [];
      let releaseFirst!: () => void;
      let markFirstStarted!: () => void;
      const firstStarted = new Promise<void>((r) => { markFirstStarted = r; });

      const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(async (payload) => {
        sent.push(payload.clientRevision);
        if (payload.clientRevision === 1) {
          markFirstStarted();
          await new Promise<void>((r) => { releaseFirst = r; });
        }
        return { success: true, revision: payload.clientRevision };
      });

      const p1 = queue.enqueue({ clientRevision: 1 }, { coalesceKey: 'auto' });
      await firstStarted;
      const p2 = queue.enqueue({ clientRevision: 2 }, { coalesceKey: 'auto' });
      const p3 = queue.enqueue({ clientRevision: 3 }, { coalesceKey: 'auto' });
      const p4 = queue.enqueue({ clientRevision: 4 }, { coalesceKey: 'auto' });

      assert.equal(queue.getInFlightCount(), 1);
      assert.equal(queue.getPendingCount(), 3);
      releaseFirst();

      const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
      assert.equal(r1.accepted, true);
      assert.equal(r2.noOp, true);
      assert.equal(r3.noOp, true);
      assert.equal(r4.accepted, true);
      assert.deepEqual(sent, [1, 4]);
      assert.equal(queue.getInFlightCount(), 0);
      assert.equal(queue.getPendingCount(), 0);
    },
  },
  {
    id: 'SYNC06',
    name: 'Sync queue aborts active request on resetForAccountSwitch',
    run: async () => {
      let aborted = false;
      let markStarted!: () => void;
      const started = new Promise<void>((r) => { markStarted = r; });
      const queue = createSerializedStateSyncQueue<{ clientRevision: number }>(async (_payload, signal) => {
        markStarted();
        return await new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('Aborted'));
          });
          setTimeout(() => resolve({ success: true, revision: 1 }), 5000);
        });
      });

      const p = queue.enqueue({ clientRevision: 1 });
      await started;
      queue.resetForAccountSwitch();
      const res = await p;
      assert.equal(aborted, true);
      assert.equal(res.accepted, false);
    },
  },
  {
    id: 'SYNC07',
    name: 'TransparencyLogger terminal states are idempotent and cannot flip failed -> completed',
    run: () => {
      transparencyLogger.clear();
      const id = transparencyLogger.log('Analysis', 'Test generation', {}, 'active');
      transparencyLogger.updateAction(id, { status: 'failed' });
      transparencyLogger.updateAction(id, { status: 'completed' });
      const action = transparencyLogger.getActions().find((a) => a.id === id);
      assert.equal(action?.status, 'failed');
    },
  },
  {
    id: 'SYNC08',
    name: 'TransparencyLogger cannot flip completed -> failed either',
    run: () => {
      transparencyLogger.clear();
      const id = transparencyLogger.log('Analysis', 'Completed generation', {}, 'active');
      transparencyLogger.updateAction(id, { status: 'completed' });
      transparencyLogger.updateAction(id, { status: 'failed' });
      const action = transparencyLogger.getActions().find((a) => a.id === id);
      assert.equal(action?.status, 'completed');
    },
  },
  {
    id: 'SYNC09',
    name: 'useChatSessions finally blocks only mark completed when terminal outcome is completed',
    run: () => {
      const src = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
      assert.ok(src.includes("if (mainActionId && mainTerminalOutcome === 'completed')"));
      assert.ok(src.includes("if (mainRetryActionId && retryTerminalOutcome === 'completed')"));
    },
  },
  {
    id: 'SYNC10',
    name: 'AgentIntegrationService calls runtime.failExecution on error and skips completeExecution',
    run: () => {
      const src = fs.readFileSync(
        path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf8'
      );
      assert.ok(src.includes('runtime.failExecution(executionId, errObj)'));
      assert.ok(src.includes('if (!activeExecution.cancelled && !executionFailed)'));
    },
  },
];

async function main() {
  let passed = 0;
  for (const t of tests) {
    await t.run();
    passed++;
    console.log(`PASS ${t.id}: ${t.name}`);
  }
  console.log(`\nR4 SYNC & DIAGNOSTICS SUITE PASSED: ${passed}/${tests.length}`);
}

main().catch((err) => {
  console.error('R4 SYNC & DIAGNOSTICS SUITE FAILED:', err);
  process.exit(1);
});
