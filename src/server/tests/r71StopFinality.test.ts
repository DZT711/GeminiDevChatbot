/**
 * R7.1-02 Stop Finality, Key Alias Preservation & Recovery Ordering Suite (FINAL01–FINAL16)
 *
 * Non-DB deterministic unit + contract suite exercising:
 * - Stop during streaming vs draining/transport_complete (`user_after_provider_complete`)
 * - Meta encode/decode round-trip for `user_after_provider_complete`
 * - Key alias preservation (`mergePreservingModelAlias`)
 * - Recovery snapshot mutation-version guard ordering in useChatSessions.ts
 * - SQL finality guard & NULL-safe COALESCE contracts in UserController.ts
 * - Controlled stream gates (simulated late completion & stale stop)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateGenerationFinality,
  mergePreservingModelAlias,
} from '../../shared/persistenceDiagnostics.js';
import {
  VALID_STOPPED_REASONS,
  decodeMessageMetaFromAttachments,
  encodeMessageMetaIntoAttachments,
  isStoppedReason,
  mergePersistedMessageMeta,
  type StoppedReason,
} from '../../shared/streamingProtocol.js';
import { ChatGenerationCoordinator } from '../../client/services/chatGenerationCoordinator.js';
import { ConversationMessageService } from '../services/message/ConversationMessageService.js';

const userCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
const chatSessSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
const chatMsgSrc = fs.readFileSync(path.resolve('src/client/components/ChatMessage.tsx'), 'utf8');

const results: Array<{ id: string; name: string; status: 'PASS' | 'FAIL'; error?: string }> = [];

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ id, name, status: 'PASS' });
  } catch (err) {
    results.push({ id, name, status: 'FAIL', error: err instanceof Error ? err.message : String(err) });
  }
}

async function main() {
  await check('FINAL01', 'stoppedReason user_after_provider_complete encodes and decodes cleanly', () => {
    const encoded = encodeMessageMetaIntoAttachments([], {
      stopped: true,
      stoppedReason: 'user_after_provider_complete',
      generationId: 'gen-drain-1',
      generationPhase: 'stopped',
    });
    const decoded = decodeMessageMetaFromAttachments(encoded);
    assert.equal(decoded.stopped, true);
    assert.equal(decoded.stoppedReason, 'user_after_provider_complete');
    assert.equal(decoded.generationId, 'gen-drain-1');
  });

  await check('FINAL02', 'Coordinator emits user_after_provider_complete when stopped during draining phase', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-drain',
      baseMessages: [{ id: 'u1', role: 'user', content: 'Long output' }],
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      generationId: 'gen-drain',
    });
    coord.recordChunk(binding.runId, 'Full buffered output from provider', undefined, 'gemini-3.1-flash-lite (Key A)');
    coord.setPhase(binding.runId, 'draining');
    const res = coord.finalize(binding.runId, 'stopped', { displayedContent: 'Visible half' });
    assert.ok(res);
    const asst = res.messages.find((m) => m.id === 'a1');
    assert.equal(asst?.stopped, true);
    assert.equal(asst?.stoppedReason, 'user_after_provider_complete');
    assert.equal(asst?.content, 'Visible half');
    assert.equal(asst?.modelName, 'gemini-3.1-flash-lite (Key A)');
  });

  await check('FINAL03', 'Coordinator emits user_after_provider_complete when afterTransportComplete override is true', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-drain-2',
      baseMessages: [{ id: 'u1', role: 'user', content: 'Test' }],
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      generationId: 'gen-drain-2',
    });
    coord.recordChunk(binding.runId, 'Some output', undefined, 'gemini-3.1-flash-lite');
    const res = coord.finalize(binding.runId, 'stopped', {
      displayedContent: 'Some output',
      afterTransportComplete: true,
    });
    assert.equal(res?.messages.find((m) => m.id === 'a1')?.stoppedReason, 'user_after_provider_complete');
  });

  await check('FINAL04', 'Coordinator keeps user_partial when stopped mid-stream before transport completion', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-mid',
      baseMessages: [{ id: 'u1', role: 'user', content: 'Test' }],
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      generationId: 'gen-mid',
    });
    coord.recordChunk(binding.runId, 'Partial stream text');
    const res = coord.finalize(binding.runId, 'stopped', { displayedContent: 'Partial stream text' });
    assert.equal(res?.messages.find((m) => m.id === 'a1')?.stoppedReason, 'user_partial');
  });

  await check('FINAL05', 'Coordinator keeps user_before_text when stopped with empty visible text even after transport', () => {
    const coord = new ChatGenerationCoordinator();
    const binding = coord.start({
      sessionId: 's-empty',
      baseMessages: [{ id: 'u1', role: 'user', content: 'Test' }],
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      generationId: 'gen-empty',
    });
    const res = coord.finalize(binding.runId, 'stopped', {
      displayedContent: '',
      afterTransportComplete: true,
    });
    assert.equal(res?.messages.find((m) => m.id === 'a1')?.stoppedReason, 'user_before_text');
  });

  await check('FINAL06', 'ChatMessage renders honest copy for user_after_provider_complete without claiming remote cancel', () => {
    assert.ok(chatMsgSrc.includes("stoppedReason === 'user_after_provider_complete'"));
    assert.ok(chatMsgSrc.includes('Display stopped after provider response had already finished.'));
  });

  await check('FINAL07', 'mergePreservingModelAlias retains safe key alias when bare matching base model arrives', () => {
    assert.equal(
      mergePreservingModelAlias('gemini-3.1-flash-lite (Owner Key)', 'gemini-3.1-flash-lite'),
      'gemini-3.1-flash-lite (Owner Key)',
    );
  });

  await check('FINAL08', 'mergePreservingModelAlias switches to incoming when base model genuinely changed', () => {
    assert.equal(
      mergePreservingModelAlias('gemini-3.1-flash-lite (Owner Key)', 'gemini-4-helium'),
      'gemini-4-helium',
    );
  });

  await check('FINAL09', 'mergePreservingModelAlias accepts new alias when incoming also carries alias suffix', () => {
    assert.equal(
      mergePreservingModelAlias('gemini-3.1-flash-lite (Key A)', 'gemini-3.1-flash-lite (Key B)'),
      'gemini-3.1-flash-lite (Key B)',
    );
  });

  await check('FINAL10', 'mergePreservingModelAlias preserves existing when incoming is null or blank', () => {
    assert.equal(mergePreservingModelAlias('gemini-3.1-flash-lite (Owner Key)', null), 'gemini-3.1-flash-lite (Owner Key)');
    assert.equal(mergePreservingModelAlias('gemini-3.1-flash-lite (Owner Key)', '   '), 'gemini-3.1-flash-lite (Owner Key)');
  });

  await check('FINAL11', 'ConversationMessageService preserves modelUsed key alias on in-memory conflict', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now();
    await svc.saveMessage({
      id: 'm-alias',
      sessionId: 's-alias',
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: 'First',
      modelUsed: 'gemini-3.1-flash-lite (My Key)',
    });
    const updated = await svc.saveMessage({
      id: 'm-alias',
      sessionId: 's-alias',
      role: 'model',
      interactionType: 'CHAT',
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      content: 'Final',
      modelUsed: 'gemini-3.1-flash-lite',
    });
    assert.equal(updated.modelUsed, 'gemini-3.1-flash-lite (My Key)');
  });

  await check('FINAL12', 'evaluateGenerationFinality blocks late same-gen and untagged completions over stopped rows', () => {
    assert.equal(
      evaluateGenerationFinality(
        { stopped: true, generationId: 'g1', generationPhase: 'stopped' },
        { stopped: false, generationId: 'g1', generationPhase: 'done' },
      ).allowOverwrite,
      false,
    );
    assert.equal(
      evaluateGenerationFinality(
        { stopped: true, generationId: 'g1', generationPhase: 'stopped' },
        { stopped: false, generationPhase: 'done' },
      ).allowOverwrite,
      false,
    );
  });

  await check('FINAL13', 'evaluateGenerationFinality rejects stale stop with older generationId against newer done row', () => {
    const dec = evaluateGenerationFinality(
      { stopped: false, generationId: 'g2', generationPhase: 'done' },
      { stopped: true, generationId: 'g1', generationPhase: 'stopped' },
    );
    assert.equal(dec.allowOverwrite, false);
    assert.equal(dec.reason, 'stale_stop_rejected');
  });

  await check('FINAL14', 'UserController enforces SQL-level message finality guard with NULL-safe COALESCE', () => {
    assert.ok(userCtrlSrc.includes('const messageFinalityGuardSql ='));
    assert.ok(userCtrlSrc.includes('setWhere: messageFinalityGuardSql'));
    assert.ok(userCtrlSrc.includes('const modelUsedUpdateSql ='));
    assert.ok(userCtrlSrc.includes('NOT COALESCE('));
  });

  await check('FINAL15', 'useChatSessions marks session synced BEFORE guarded clearRecoverySnapshot', () => {
    const markIdx = chatSessSrc.indexOf('const syncedAccepted = tracker.markSessionSynced(');
    const clearIdx = chatSessSrc.indexOf('clearRecoverySnapshot(targetSessionId, expectedMutationVersion)');
    assert.ok(markIdx > -1 && clearIdx > markIdx, 'markSessionSynced must execute before clearRecoverySnapshot');
    const guardSlice = chatSessSrc.slice(markIdx, clearIdx + 80);
    assert.ok(guardSlice.includes('sharedRecoveryVersionBySession.get(targetSessionId) === expectedMutationVersion'));
    assert.ok(guardSlice.includes('expectedEpoch === tracker.getCurrentEpoch()'));
  });

  await check('FINAL16', 'handleStop captures isTransportComplete before stopping reveal controller', () => {
    const capIdx = chatSessSrc.indexOf('const wasTransportComplete = Boolean(revealCtrl?.getSnapshot().isTransportComplete);');
    const stopIdx = chatSessSrc.indexOf('const frozenDisplayed = revealCtrl ? revealCtrl.stop() : undefined;');
    assert.ok(capIdx > -1 && stopIdx > capIdx, 'isTransportComplete must be read before revealCtrl.stop()');
    assert.ok(chatSessSrc.includes('afterTransportComplete: wasTransportComplete'));
  });

  await check('FINAL17', 'Table-driven: all 4 valid stoppedReason values accepted by isStoppedReason, encode, decode, and merge', () => {
    const allValid: StoppedReason[] = [
      'user_before_text',
      'user_partial',
      'interrupted',
      'user_after_provider_complete',
    ];
    assert.equal(VALID_STOPPED_REASONS.size, allValid.length);
    for (const reason of allValid) {
      assert.equal(isStoppedReason(reason), true, `expected ${reason} to be valid`);
      const merged = mergePersistedMessageMeta({}, { stopped: true, stoppedReason: reason }, { preserveOmitted: false });
      assert.equal(merged.stopped, true);
      assert.equal(merged.stoppedReason, reason, `mergePersistedMessageMeta dropped ${reason}`);
      const encoded = encodeMessageMetaIntoAttachments([], merged);
      const decoded = decodeMessageMetaFromAttachments(encoded);
      assert.equal(decoded.stopped, true);
      assert.equal(decoded.stoppedReason, reason, `round-trip dropped ${reason}`);
    }
  });

  await check('FINAL18', 'Table-driven: invalid or malformed stoppedReason values rejected by guard, decoder, encoder, and merge', () => {
    const invalids: unknown[] = [
      'unknown_reason',
      'user_stop',
      'USER_AFTER_PROVIDER_COMPLETE',
      ' user_partial ',
      '__proto__',
      123,
      true,
      false,
      {},
      [],
      undefined,
    ];
    for (const bad of invalids) {
      assert.equal(isStoppedReason(bad), false, `expected ${JSON.stringify(bad)} to be rejected`);
      const encoded = encodeMessageMetaIntoAttachments([], {
        stopped: true,
        stoppedReason: bad as StoppedReason,
      });
      const decoded = decodeMessageMetaFromAttachments(encoded);
      assert.equal(decoded.stoppedReason, undefined);
      const merged = mergePersistedMessageMeta(
        { stopped: true },
        { stoppedReason: bad as StoppedReason },
        { preserveOmitted: true },
      );
      assert.equal(merged.stoppedReason, undefined);
    }
  });

  await check('FINAL19', 'Partial merge preserves existing user_after_provider_complete stoppedReason when omitted', () => {
    const existing = {
      stopped: true,
      stoppedReason: 'user_after_provider_complete' as const,
      generationId: 'gen-r73-1',
      generationPhase: 'stopped' as const,
    };
    const merged = mergePersistedMessageMeta(existing, { error: 'late warning' }, { preserveOmitted: true });
    assert.equal(merged.stopped, true);
    assert.equal(merged.stoppedReason, 'user_after_provider_complete');
    assert.equal(merged.generationId, 'gen-r73-1');
    assert.equal(merged.error, 'late warning');
  });

  await check('FINAL20', 'Explicit clearing semantics (empty string, null, clearMetaFields) remove stoppedReason', () => {
    const base = { stopped: true, stoppedReason: 'user_after_provider_complete' as const };
    assert.equal(mergePersistedMessageMeta(base, { stoppedReason: '' as any }, { preserveOmitted: true }).stoppedReason, undefined);
    assert.equal(mergePersistedMessageMeta(base, { stoppedReason: null as any }, { preserveOmitted: true }).stoppedReason, undefined);
    assert.equal(mergePersistedMessageMeta(base, { clearMetaFields: ['stoppedReason'] }, { preserveOmitted: true }).stoppedReason, undefined);
  });

  await check('FINAL21', 'Existing metadata without stoppedReason remains clean through merge/encode/decode', () => {
    const merged = mergePersistedMessageMeta(
      { thoughtDurationSeconds: 1.5 },
      { isFallback: true },
      { preserveOmitted: true },
    );
    assert.equal(merged.stoppedReason, undefined);
    assert.equal(merged.thoughtDurationSeconds, 1.5);
    assert.equal(merged.isFallback, true);
    const decoded = decodeMessageMetaFromAttachments(encodeMessageMetaIntoAttachments([], merged));
    assert.equal(decoded.stoppedReason, undefined);
    assert.equal(decoded.thoughtDurationSeconds, 1.5);
    assert.equal(decoded.isFallback, true);
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7.1 Stop Finality Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
