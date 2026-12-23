/**
 * R7 Authoritative Stop & Generation Finality Suite (STOP01–STOP12).
 * Deterministic verification of Incident D: stopped ~140-sentence response must NEVER
 * be overwritten by a late 300-sentence completion flush or lose its stopped metadata.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ChatGenerationCoordinator } from '../../client/services/chatGenerationCoordinator.js';
import {
  STOPPED_BEFORE_TEXT_MESSAGE,
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
} from '../../shared/streamingProtocol.js';
import { evaluateGenerationFinality } from '../../shared/persistenceDiagnostics.js';
import { ConversationMessageService } from '../services/message/ConversationMessageService.js';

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

function makeSentences(count: number): string {
  return Array.from({ length: count }, (_, i) => `Sentence ${i + 1} provides verified detail.`).join(' ');
}

async function main() {
  const full300 = makeSentences(300);
  const partial140 = makeSentences(140);

  await check('STOP01', 'Coordinator freezes exact displayed 140 sentences on Stop (never drains 300)', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-stop',
      userMessageId: 'u-1',
      assistantMessageId: 'a-1',
      baseMessages: [{ id: 'u-1', role: 'user', content: 'Write 300 sentences' }],
      modelName: 'gemini-2.5-flash-lite',
      generationId: 'gen-stop-140',
    });
    coord.recordChunk(binding.runId, full300);
    coord.recordDisplayedText(binding.runId, partial140);
    const fin = coord.finalize(binding.runId, 'stopped', { displayedContent: partial140 });
    assert.ok(fin);
    assert.equal(fin.outcome, 'stopped');
    const asst = fin.messages.find((m) => m.id === 'a-1');
    assert.ok(asst);
    assert.equal(asst.content, partial140);
    assert.equal(asst.stopped, true);
    assert.equal(asst.stoppedReason, 'user_partial');
    assert.equal(asst.generationId, 'gen-stop-140');
    assert.equal(asst.generationPhase, 'stopped');
  });

  await check('STOP02', 'Late recordChunk / finalize(completed) after Stop is strictly ignored', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-stop-2',
      userMessageId: 'u-1',
      assistantMessageId: 'a-1',
      baseMessages: [{ id: 'u-1', role: 'user', content: 'Hi' }],
      generationId: 'gen-late-1',
    });
    coord.recordChunk(binding.runId, partial140);
    coord.finalize(binding.runId, 'stopped', { displayedContent: partial140 });
    assert.equal(coord.recordChunk(binding.runId, full300), false);
    assert.equal(coord.recordDisplayedText(binding.runId, full300), false);
    const late = coord.finalize(binding.runId, 'completed', { content: full300 });
    assert.equal(late, null, 'Late finalize after Stop must be strictly ignored (binding pruned)');
  });

  await check('STOP03', 'Stopped metadata round-trips through attachments JSONB envelope', () => {
    const encoded = encodeMessageMetaIntoAttachments([{ name: 'doc.txt' }], {
      stopped: true,
      stoppedReason: 'user_partial',
      generationId: 'gen-rt-1',
      generationPhase: 'stopped',
      thoughtDurationSeconds: 2,
    });
    const decoded = decodeMessageMetaFromAttachments(encoded);
    assert.equal(decoded.stopped, true);
    assert.equal(decoded.stoppedReason, 'user_partial');
    assert.equal(decoded.generationId, 'gen-rt-1');
    assert.equal(decoded.generationPhase, 'stopped');
    assert.equal(decoded.thoughtDurationSeconds, 2);
  });

  await check('STOP04', 'evaluateGenerationFinality blocks same-generation completion over stopped', () => {
    const decision = evaluateGenerationFinality(
      { stopped: true, generationId: 'gen-x', generationPhase: 'stopped' },
      { stopped: false, generationId: 'gen-x', generationPhase: 'done' },
    );
    assert.equal(decision.allowOverwrite, false);
    assert.equal(decision.reason, 'stopped_finality_protected');
  });

  await check('STOP05', 'evaluateGenerationFinality blocks untagged completion over stopped (server flush race)', () => {
    const decision = evaluateGenerationFinality(
      { stopped: true, generationId: 'gen-x', generationPhase: 'stopped' },
      { stopped: undefined, generationId: undefined, generationPhase: undefined },
    );
    assert.equal(decision.allowOverwrite, false);
    assert.equal(decision.reason, 'stopped_finality_protected');
  });

  await check('STOP06', 'evaluateGenerationFinality rejects stale stop from older generation overwriting newer completed answer', () => {
    const decision = evaluateGenerationFinality(
      { stopped: false, generationId: 'gen-new', generationPhase: 'done' },
      { stopped: true, generationId: 'gen-old', generationPhase: 'stopped' },
    );
    assert.equal(decision.allowOverwrite, false);
    assert.equal(decision.reason, 'stale_stop_rejected');
  });

  await check('STOP07', 'evaluateGenerationFinality allows explicit new generationId retry over prior stopped row', () => {
    const decision = evaluateGenerationFinality(
      { stopped: true, generationId: 'gen-1', generationPhase: 'stopped' },
      { stopped: false, generationId: 'gen-2', generationPhase: 'done' },
    );
    assert.equal(decision.allowOverwrite, true);
  });

  await check('STOP08', 'evaluateGenerationFinality allows authoritative user edit', () => {
    const decision = evaluateGenerationFinality(
      { stopped: true, generationId: 'gen-1', generationPhase: 'stopped' },
      { stopped: false, generationId: undefined, generationPhase: undefined },
      { isAuthoritativeEdit: true },
    );
    assert.equal(decision.allowOverwrite, true);
  });

  await check('STOP09', 'ConversationMessageService preserves stopped 140-sentence message against late 300-sentence flush', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now();

    const stoppedAttachments = encodeMessageMetaIntoAttachments([], {
      stopped: true,
      stoppedReason: 'user_partial',
      generationId: 'gen-race-1',
      generationPhase: 'stopped',
    });

    await svc.saveMessage({
      id: 'asst-race',
      sessionId: 'sess-race',
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: partial140,
      attachments: stoppedAttachments,
    });

    // Simulate late server completion flush with full 300 sentences and empty attachments []
    const afterRace = await svc.saveMessage({
      id: 'asst-race',
      sessionId: 'sess-race',
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: full300,
      attachments: [],
    });

    assert.equal(afterRace.content, partial140, 'Must keep exact 140 stopped sentences');
    const decoded = decodeMessageMetaFromAttachments(afterRace.attachments);
    assert.equal(decoded.stopped, true);
    assert.equal(decoded.generationPhase, 'stopped');
    assert.equal(decoded.generationId, 'gen-race-1');
  });

  await check('STOP10', 'ConversationMessageService preserves existing editHistory meta when empty attachments passed', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now();

    const withHistory = encodeMessageMetaIntoAttachments([], {
      editHistory: ['old prompt'],
      activeVersionIndex: 1,
    });
    await svc.saveMessage({
      id: 'u-hist',
      sessionId: 'sess-hist',
      role: 'user',
      interactionType: 'CHAT',
      messageRole: 'USER',
      messageKind: 'USER_INPUT',
      content: 'new prompt',
      attachments: withHistory,
    });

    const updated = await svc.saveMessage({
      id: 'u-hist',
      sessionId: 'sess-hist',
      role: 'user',
      interactionType: 'CHAT',
      messageRole: 'USER',
      messageKind: 'USER_INPUT',
      content: 'new prompt',
      attachments: [],
    });

    const decoded = decodeMessageMetaFromAttachments(updated.attachments);
    assert.deepEqual(decoded.editHistory, ['old prompt']);
    assert.equal(decoded.activeVersionIndex, 1);
  });

  await check('STOP11', 'Stop before any visible text produces honest placeholder with stopped:true', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-empty',
      userMessageId: 'u-1',
      assistantMessageId: 'a-1',
      baseMessages: [{ id: 'u-1', role: 'user', content: 'Test' }],
    });
    const fin = coord.finalize(binding.runId, 'stopped', { displayedContent: '' });
    const asst = fin?.messages.find((m) => m.id === 'a-1');
    assert.equal(asst?.content, STOPPED_BEFORE_TEXT_MESSAGE);
    assert.equal(asst?.stopped, true);
    assert.equal(asst?.stoppedReason, 'user_before_text');
  });

  await check('STOP12', 'useChatSessions tags stop persistence as chat_stop and warns when stop save fails', () => {
    const src = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
    assert.ok(src.includes("const opType: PersistenceOperationType = outcome === 'stopped' ? 'chat_stop' : 'chat_completion'"));
    assert.ok(src.includes("if (!persistedOk && outcome === 'stopped')"));
    assert.ok(src.includes("operationId: `stop-save:${binding.generationId}`"));
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7 Stop & Finality Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
