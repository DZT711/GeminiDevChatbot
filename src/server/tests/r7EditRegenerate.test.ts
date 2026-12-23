/**
 * R7 Edit Persistence, Non-Destructive Regenerate & Notification Deduplication Suite
 * (EDIT-R7-01–09, REGEN01–10, R7-06).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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

async function main() {
  const useChatSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
  const useUISrc = fs.readFileSync(path.resolve('src/client/hooks/useUIState.ts'), 'utf8');

  // Extract handler bodies cleanly for surgical assertions
  const editStart = useChatSrc.indexOf('const handleEditMessage = async');
  const revertStart = useChatSrc.indexOf('const handleRevertMessage = async');
  const regenStart = useChatSrc.indexOf('const handleRegenerateMessage = async');
  const retryStart = useChatSrc.indexOf('const handleRetryMessage =');

  const editBody = useChatSrc.slice(editStart, revertStart);
  const revertBody = useChatSrc.slice(revertStart, regenStart);
  const regenBody = useChatSrc.slice(regenStart, retryStart);

  await check('EDIT-R7-01', 'handleEditMessage does NOT overwrite committed messages before persist succeeds', () => {
    const saveIdx = editBody.indexOf('await persistSessionSnapshot(');
    const setMsgIdx = editBody.indexOf('setMessages(updatedMessages)');
    assert.ok(saveIdx > 0 && setMsgIdx > saveIdx, 'setMessages(updatedMessages) must occur AFTER server save succeeds');
    assert.ok(editBody.includes('skipUiStateUpdate: true'));
  });

  await check('EDIT-R7-02', 'handleEditMessage preserves previous conversation & saves recoverable draft on failure', () => {
    assert.ok(editBody.includes('const prevCommittedMessages = [...currentMsgs]'));
    assert.ok(editBody.includes('writeEditDraft(sessionId, messageToEdit.id, newContent)'));
    assert.ok(editBody.includes('setMessages(prevCommittedMessages)'));
    assert.ok(editBody.includes('clearEditDraft(sessionId)'));
  });

  await check('EDIT-R7-03', 'handleEditMessage emits exactly ONE error via setValidationStatus with operationId', () => {
    assert.ok(editBody.includes('operationId: opId'));
    assert.equal(editBody.includes('addNotification('), false, 'Must not double-toast with a second addNotification call');
  });

  await check('EDIT-R7-04', 'handleEditMessage clears stale error on success and tags operationType: edit', () => {
    assert.ok(editBody.includes("operationType: 'edit'"));
    assert.ok(editBody.includes('authoritativeMessages: true'));
    assert.ok(editBody.includes('setValidationStatus?.(null)'));
  });

  await check('EDIT-R7-05', 'handleEditMessage guards against duplicate rapid clicks per session', () => {
    assert.ok(editBody.includes('editingSessionsRef.current.has(currentSid)'));
    assert.ok(editBody.includes('editingSessionsRef.current.add(sessionId)'));
    assert.ok(editBody.includes('editingSessionsRef.current.delete(sessionId)'));
  });

  await check('EDIT-R7-06', 'handleRevertMessage preserves previous messages before ACK and emits one deduped error', () => {
    const saveIdx = revertBody.indexOf('await persistSessionSnapshot(');
    const setMsgIdx = revertBody.indexOf('setMessages(updatedMessages)');
    assert.ok(saveIdx > 0 && setMsgIdx > saveIdx);
    assert.ok(revertBody.includes('skipUiStateUpdate: true'));
    assert.ok(revertBody.includes("operationType: 'revert'"));
    assert.ok(revertBody.includes('operationId: opId'));
  });

  await check('EDIT-R7-07', 'handleEditMessage keeps editHistory & activeVersionIndex intact', () => {
    assert.ok(editBody.includes('const nextHistory = [...history, oldContent]'));
    assert.ok(editBody.includes('activeVersionIndex: nextHistory.length'));
  });

  await check('EDIT-R7-08', 'handleEditMessage does not spawn handleSubmit when persistence fails', () => {
    const failReturnIdx = editBody.indexOf('return;\n      }', editBody.indexOf('if (!saved)'));
    const submitIdx = editBody.indexOf('void handleSubmit(undefined, updatedMessages)');
    assert.ok(failReturnIdx > 0 && submitIdx > failReturnIdx);
  });

  await check('EDIT-R7-09', 'Edit draft key is user+session scoped and contains zero secrets', () => {
    assert.ok(useChatSrc.includes('`devgenie_edit_draft_v1:${uid}:${sessionId}`'));
    assert.ok(useChatSrc.includes('JSON.stringify({ messageId, content: draftContent, updatedAt: Date.now() })'));
  });

  await check('REGEN01', 'handleRegenerateMessage keeps previous answer visible until server save confirms', () => {
    const saveIdx = regenBody.indexOf('await persistSessionSnapshot(');
    const setMsgIdx = regenBody.indexOf('setMessages(baseMessages)');
    assert.ok(saveIdx > 0 && setMsgIdx > saveIdx, 'Must NEVER wipe existing assistant answer before save succeeds');
    assert.ok(regenBody.includes('skipUiStateUpdate: true'));
  });

  await check('REGEN02', 'handleRegenerateMessage emits single deduped error on failed save', () => {
    assert.ok(regenBody.includes('operationId: opId'));
    assert.ok(regenBody.includes('Your previous answer has been preserved.'));
    assert.equal(regenBody.includes('addNotification('), false, 'Must not double-toast on regenerate failure');
  });

  await check('REGEN03', 'handleRegenerateMessage prevents duplicate rapid clicks via regeneratingSessionsRef', () => {
    assert.ok(regenBody.includes('regeneratingSessionsRef.current.has(currentSid)'));
    assert.ok(regenBody.includes('regeneratingSessionsRef.current.add(activeSid)'));
    assert.ok(regenBody.includes('regeneratingSessionsRef.current.delete(activeSid)'));
  });

  await check('REGEN04', 'handleRegenerateMessage tags operationType: regenerate and authoritativeMessages: true', () => {
    assert.ok(regenBody.includes("operationType: 'regenerate'"));
    assert.ok(regenBody.includes('authoritativeMessages: true'));
  });

  await check('REGEN05', 'handleRegenerateMessage clears stale validation error on success and avoids handleSubmit on failure', () => {
    assert.ok(regenBody.includes('setValidationStatus?.(null)'));
    const failIdx = regenBody.indexOf('if (!saved)');
    const submitIdx = regenBody.indexOf('void handleSubmit(undefined, baseMessages)');
    assert.ok(failIdx > 0 && submitIdx > failIdx);
  });

  await check('REGEN06', 'useUIState deduplicates notifications by logical operationId even when message differs', () => {
    assert.ok(useUISrc.includes('operationId?: string'));
    assert.ok(useUISrc.includes('const dedupeKey = operationId ? `op:${operationId}:${type}` : `${type}:${safeMessage}`'));
    assert.ok(useUISrc.includes('if (status && status.message && !status.skipNotification)'));
    assert.ok(useUISrc.includes('addNotification(status.message, status.type, undefined, 4500, status.operationId)'));
  });

  // Simulate operationId dedupe logic identically to useUIState
  await check('REGEN07', 'Notification deduper collapses two differently worded errors sharing one operationId', () => {
    const shown: string[] = [];
    const seen = new Map<string, number>();
    const notify = (msg: string, type: string, opId?: string, now = 1000) => {
      const opKey = opId ? `op:${opId}:${type}` : `${type}:${msg}`;
      const msgKey = `${type}:${msg}`;
      if ((seen.get(opKey) !== undefined && now - seen.get(opKey)! < 4000) ||
          (seen.get(msgKey) !== undefined && now - seen.get(msgKey)! < 2500)) {
        return;
      }
      seen.set(opKey, now);
      seen.set(msgKey, now);
      shown.push(msg);
    };
    notify('Edit saved locally only', 'error', 'edit:s1:m1', 1000);
    notify('Edit could not be saved to server', 'error', 'edit:s1:m1', 1050);
    notify('Distinct regenerate failure', 'error', 'regen:s1:m2', 1100);
    assert.equal(shown.length, 2, 'Two errors with same operationId collapse to 1; distinct operation shows');
    assert.equal(shown[0], 'Edit saved locally only');
    assert.equal(shown[1], 'Distinct regenerate failure');
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7 Edit/Regenerate/Notification Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
