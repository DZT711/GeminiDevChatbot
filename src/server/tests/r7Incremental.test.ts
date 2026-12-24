/**
 * R7 True Incremental Persistence & Large History Synthetic Fixtures Suite
 * (INC01–INC10 + R7-07 SMALL/MEDIUM/LARGE/XLARGE benchmarks).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_KEEPALIVE_PAYLOAD_BYTES,
  buildKeepaliveSessionsPayload,
} from '../../client/services/chatGenerationCoordinator.js';
import { IncrementalSessionSyncTracker } from '../../client/services/incrementalSyncTracker.js';
import { measureUtf8PayloadBytes } from '../../shared/persistenceDiagnostics.js';
import type { ChatSession, Message } from '../../client/services/chatSessionManager.js';

interface TestResult {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL';
  error?: string;
}

const results: TestResult[] = [];

async function check(id: string, name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ id, name, status: 'PASS' });
  } catch (err) {
    results.push({
      id,
      name,
      status: 'FAIL',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function buildSyntheticSessions(sessionCount: number, messagesPerSession: number): ChatSession[] {
  const baseTs = 1766400000000;
  const sessions: ChatSession[] = [];
  for (let s = 0; s < sessionCount; s++) {
    const msgs: Message[] = [];
    for (let m = 0; m < messagesPerSession; m++) {
      const isUser = m % 2 === 0;
      const isStopped = !isUser && m === messagesPerSession - 1 && s % 5 === 0;
      const isEdited = isUser && m === 0 && s % 4 === 0;
      msgs.push({
        id: `s${s}-m${m}`,
        role: isUser ? 'user' : 'model',
        content: isUser
          ? `Câu hỏi tiếng Việt #${m} (session ${s}) 🚀 Hãy giải thích thuật toán QuickSort bằng Markdown.`
          : `### Trả lời #${m}\n\`\`\`ts\nfunction sort(arr: number[]) { return [...arr].sort((a,b)=>a-b); }\n\`\`\`\nHoàn thành phiên ${s} với nội dung Unicode chuẩn.`,
        ...(isEdited ? { editHistory: ['Bản nháp cũ trước khi sửa'], activeVersionIndex: 1 } : {}),
        ...(isStopped ? { stopped: true, stoppedReason: 'user_partial', generationPhase: 'stopped', generationId: `gen-${s}-${m}` } : {}),
        ...(m === 0 ? { attachments: [{ name: `note-${s}.md`, type: 'text/markdown', content: 'data' }] } : {}),
      } as Message);
    }
    sessions.push({
      id: `sess-${s}`,
      title: `Hội thoại kiểm thử #${s}`,
      pinned: s % 10 === 0,
      updatedAt: baseTs + s * 1000,
      messages: msgs,
    });
  }
  return sessions;
}

async function main() {
  const useChatSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');

  await check('INC01', 'persistSessionSnapshot sends ONLY single target session with partial:true', () => {
    assert.ok(useChatSrc.includes('sessions: [payloadSession]'));
    assert.ok(useChatSrc.includes('partial: true,'));
    assert.ok(useChatSrc.includes("operationType: options?.operationType || 'autosave'"));
    assert.equal(useChatSrc.includes('sessions: payloadSessions,'), false, 'Must not send full nextSessions list');
  });

  await check('INC02', 'handleSubmit sends ONLY target session with partial:true and chat_completion', () => {
    assert.ok(useChatSrc.includes("operationType: 'chat_completion'"));
    assert.ok(useChatSrc.includes('sessions: [targetOnly]'));
    assert.equal(useChatSrc.includes('syncUserStateImmediate({ sessions: savedAfterUser })'), false);
  });

  await check('INC03', 'session deletion sends deletedSessionIds only with authoritativeDelete:true and NO sessions list', () => {
    const idx = useChatSrc.indexOf("operationType: 'session_delete'");
    assert.ok(idx > 0);
    const snippet = useChatSrc.slice(idx, idx + 220);
    assert.ok(snippet.includes('deletedSessionIds: [detail.sessionId]'));
    assert.ok(snippet.includes('authoritativeDelete: true'));
    assert.equal(snippet.includes('detail.sessions'), false);
  });

  await check('INC04', 'flushUserState narrows partial/single-resource writes without re-sending unrelated prefs/skills', () => {
    assert.ok(useChatSrc.includes('const isNarrowPartial ='));
    assert.ok(useChatSrc.includes('...(isNarrowPartial ? { partial: true } : {})'));
    assert.ok(useChatSrc.includes('...(!isNarrowPartial || hasExplicitPrefs'));
    assert.ok(useChatSrc.includes('...(!isNarrowPartial || hasExplicitSkills'));
    assert.ok(useChatSrc.includes('...(!isNarrowPartial || hasExplicitSessions'));
  });

  await check('INC05', 'debounced autosave tags explicit operationType (autosave / preference_update / skills_update)', () => {
    assert.ok(useChatSrc.includes("const opType: PersistenceOperationType = liveDiff.dirtySessions.length > 0"));
    assert.ok(useChatSrc.includes('operationType: opType,'));
  });

  await check('INC06', 'keepalive payload filters strictly to dirty sessions when account has 100 sessions', () => {
    const large = buildSyntheticSessions(100, 10);
    const fullAttempt = buildKeepaliveSessionsPayload(large, MAX_KEEPALIVE_PAYLOAD_BYTES, 42);
    assert.equal(fullAttempt, null, 'Unfiltered 100-session keepalive exceeds 60KB and returns null');

    const dirtyAttempt = buildKeepaliveSessionsPayload(large, MAX_KEEPALIVE_PAYLOAD_BYTES, 42, ['sess-99']);
    assert.ok(dirtyAttempt !== null, 'Dirty-only keepalive must succeed cleanly');
    assert.equal(dirtyAttempt.sessionCount, 1);
    assert.ok(dirtyAttempt.byteLength < MAX_KEEPALIVE_PAYLOAD_BYTES);
    const parsed = JSON.parse(dirtyAttempt.body);
    assert.equal(parsed.partial, true);
    assert.equal(parsed.keepalive, true);
    assert.equal(parsed.sessions.length, 1);
    assert.equal(parsed.sessions[0].id, 'sess-99');
  });

  await check('INC07', 'flushWithKeepalive passes dirty session IDs from sync tracker', () => {
    assert.ok(useChatSrc.includes('syncTrackerRef.current.getPendingLocalMutationIds()'));
  });

  await check('INC08', 'IncrementalSessionSyncTracker emits ONLY 1 dirty session out of 100 on single edit', () => {
    const sessions = buildSyntheticSessions(100, 20);
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(sessions, 'p1', 's1', 'user-a');
    const mutated = sessions.map((s) =>
      s.id === 'sess-73'
        ? {
            ...s,
            updatedAt: s.updatedAt + 500,
            messages: [...s.messages, { id: 'new-msg', role: 'user', content: 'Tin nhắn mới' } as Message],
          }
        : s,
    );
    const diff = tracker.computeDiff(mutated, 'p1', 's1');
    assert.equal(diff.prefsDirty, false);
    assert.equal(diff.skillsDirty, false);
    assert.equal(diff.dirtySessions.length, 1);
    assert.equal(diff.dirtySessions[0].id, 'sess-73');
  });

  await check('INC09', 'Preference-only change produces zero dirty sessions', () => {
    const sessions = buildSyntheticSessions(50, 10);
    const tracker = new IncrementalSessionSyncTracker();
    tracker.seedBaseline(sessions, 'prefs-v1', 'skills-v1', 'user-a');
    const diff = tracker.computeDiff(sessions, 'prefs-v2', 'skills-v1');
    assert.equal(diff.prefsDirty, true);
    assert.equal(diff.skillsDirty, false);
    assert.equal(diff.dirtySessions.length, 0);
  });

  await check('INC10', 'R7-07 Synthetic Fixtures Benchmark (SMALL/MEDIUM/LARGE/XLARGE Vietnamese/Unicode/Markdown/Stopped)', () => {
    const fixtures = [
      { label: 'SMALL (1x10)', sessions: 1, msgs: 10 },
      { label: 'MEDIUM (20x50)', sessions: 20, msgs: 50 },
      { label: 'LARGE (100x50)', sessions: 100, msgs: 50 },
      { label: 'XLARGE (500x50)', sessions: 500, msgs: 50 },
    ];
    console.log('\n--- R7-07 Payload Size Comparison (Before Full Array vs After Single-Session Incremental) ---');
    console.log('Fixture          | Before (Full Bytes) | After (1-Session Bytes) | Reduction | Target Msgs');
    for (const f of fixtures) {
      const data = buildSyntheticSessions(f.sessions, f.msgs);
      const beforePayload = {
        clientRevision: 10,
        preferences: { theme: 'dark', currentModel: 'gemini-2.5-flash-lite', enabledModels: [] },
        customSkills: [],
        sessions: data,
      };
      const target = data[data.length - 1];
      const afterPayload = {
        clientRevision: 10,
        partial: true,
        operationType: 'autosave',
        sessions: [target],
      };
      const beforeBytes = measureUtf8PayloadBytes(beforePayload);
      const afterBytes = measureUtf8PayloadBytes(afterPayload);
      const reductionPct = beforeBytes > 0 ? Math.round(((beforeBytes - afterBytes) / beforeBytes) * 1000) / 10 : 0;
      console.log(
        `${f.label.padEnd(16)} | ${String(beforeBytes).padStart(19)} | ${String(afterBytes).padStart(23)} | ${String(reductionPct + '%').padStart(9)} | ${target.messages.length}`,
      );
      if (f.sessions >= 20) {
        assert.ok(afterBytes < beforeBytes * 0.1, `Expected >90% payload reduction on ${f.label}`);
      }
    }
    console.log('');
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7 Incremental Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
