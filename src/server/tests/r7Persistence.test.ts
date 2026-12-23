/**
 * R7 Persistence Stabilization, Locking Strategy, Message Finality & Diagnostics Suite
 * (DB-independent deterministic checks for R7-01 and R7-09).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateGenerationFinality,
  getLatestPersistenceDiagnostics,
  getRecentPersistenceDiagnostics,
  measureUtf8PayloadBytes,
  normalizeOperationType,
  recordPersistenceDiagnostics,
  resetPersistenceDiagnosticsForTest,
  sanitizePersistenceTimingSummary,
} from '../../shared/persistenceDiagnostics.js';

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
  const userCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
  const msgSvcSrc = fs.readFileSync(
    path.resolve('src/server/services/message/ConversationMessageService.ts'),
    'utf8',
  );
  const agentSvcSrc = fs.readFileSync(
    path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'),
    'utf8',
  );

  await check('R7P01', 'UserController narrows lock scope for session-only partial & preference-only writes', () => {
    assert.ok(userCtrlSrc.includes('isSessionOnlyPartialWrite'), 'Must classify session-only partial writes');
    assert.ok(userCtrlSrc.includes('isPreferenceOnlyPartialWrite'), 'Must classify preference-only partial writes');
    assert.ok(userCtrlSrc.includes('const needsUserRowLock = !isSessionOnlyPartialWrite && !isPreferenceOnlyPartialWrite'));
    assert.ok(userCtrlSrc.includes('if (needsUserRowLock)'), 'Must skip users FOR NO KEY UPDATE when unnecessary');
    assert.ok(userCtrlSrc.includes('.orderBy(sessions.id)'), 'Must lock target session rows in deterministic ID order');
    assert.ok(userCtrlSrc.includes(".for('no key update')"), 'Must preserve FOR NO KEY UPDATE lock contract');
    assert.equal(userCtrlSrc.includes(".for('update')"), false, 'Must never reintroduce FOR UPDATE on users');
  });

  await check('R7P02', 'UserController preserves all R3 security & ownership source contracts', () => {
    assert.equal(userCtrlSrc.includes('tx.delete(apiKeys)'), false);
    assert.ok(userCtrlSrc.includes("router.delete('/user/sessions/:id'"));
    assert.ok(userCtrlSrc.includes('!isKeepaliveWrite && (!isPartialWrite || authoritativeDelete === true)'));
    assert.ok(userCtrlSrc.includes('!isPartialWrite || s.authoritativeMessages === true'));
    const encryptIdx = userCtrlSrc.indexOf('encryptedNewSecret = encryptKey(');
    const txIdx = userCtrlSrc.indexOf('const txResult = await db.transaction(');
    assert.ok(encryptIdx > 0 && txIdx > encryptIdx, 'Crypto work must run BEFORE acquiring DB transaction');
  });

  await check('R7P03', 'UserController batches message reads & skips full user session scan on partial writes', () => {
    assert.ok(
      userCtrlSrc.includes('inArray(messages.sessionId, msgReadSessionIds)'),
      'Must batch existing message reads across target sessions instead of N+1 per-session SELECTs',
    );
    assert.ok(
      userCtrlSrc.includes('if (isExplicitFullSync)'),
      'Must only load all user sessions on explicit fullSync',
    );
    assert.ok(
      userCtrlSrc.includes('const unknownOwnershipIds = incomingMessageIds.filter((id) => !existingMsgById.has(id))'),
      'Must skip redundant ownership lookups for messages already verified in this session',
    );
  });

  await check('R7P04', 'UserController enforces evaluateGenerationFinality before overwriting messages', () => {
    assert.ok(userCtrlSrc.includes('evaluateGenerationFinality('));
    assert.ok(userCtrlSrc.includes('if (!finality.allowOverwrite && existingMsg)'));
  });

  await check('R7P05', 'ConversationMessageService protects stopped rows, __dgMeta, and session ownership on conflict', () => {
    assert.ok(msgSvcSrc.includes('notStoppedGuardSql'), 'Must guard ON CONFLICT against stopped rows');
    assert.ok(msgSvcSrc.includes("elem->>'stopped'"), 'SQL guard must inspect __dgMeta stopped flag');
    assert.ok(msgSvcSrc.includes("elem->>'generationPhase'"), 'SQL guard must inspect generationPhase');
    assert.ok(msgSvcSrc.includes('messages.sessionId} = excluded.session_id'), 'SQL guard must prevent cross-session overwrite');
    assert.ok(msgSvcSrc.includes('jsonb_array_length'), 'Must preserve non-empty attachments metadata on empty [] write');
  });

  await check('R7P06', 'AgentIntegrationService re-checks abort signal before saving or emitting message_saved', () => {
    assert.ok(
      agentSvcSrc.includes('if (request.sessionId && !activeExecution.cancelled && !abortController.signal.aborted)'),
      'Must check abortController.signal.aborted before server-side saveMessage',
    );
  });

  await check('R7P07', 'UserController exposes authenticated privacy-safe GET /user/state/diagnostics', () => {
    assert.ok(userCtrlSrc.includes("router.get('/user/state/diagnostics'"));
    assert.ok(userCtrlSrc.includes('timingsMs: {'));
    assert.ok(userCtrlSrc.includes("timingSource: diagSummary.timingSource"));
  });

  await check('R7P08', 'PersistenceDiagnostics strips sensitive fields, bounds ring buffer, and distinguishes unavailable', () => {
    resetPersistenceDiagnosticsForTest();
    assert.equal(normalizeOperationType('chat_stop'), 'chat_stop');
    assert.equal(normalizeOperationType('bogus_op'), 'unknown');
    assert.equal(measureUtf8PayloadBytes({ a: 'việt' }) > 6, true);

    const poisoned = sanitizePersistenceTimingSummary({
      operationType: 'edit',
      lockScope: 'session_rows',
      syncOutcome: 'committed',
      changedSessionCount: 1,
      submittedMessageCount: 2,
      payloadBytes: 512,
      lockAcquisitionMs: 3.456,
      totalMs: 12.1,
      timingSource: 'measured',
      ...( { prompt: 'TOP SECRET PROMPT', apiKey: 'AIzaSECRET123456', sql: 'SELECT * FROM users' } as any ),
    });
    const serialized = JSON.stringify(poisoned);
    assert.equal(serialized.includes('TOP SECRET PROMPT'), false);
    assert.equal(serialized.includes('AIzaSECRET123456'), false);
    assert.equal(serialized.includes('SELECT * FROM'), false);
    assert.equal(poisoned.lockAcquisitionMs, 3.46);
    assert.equal(poisoned.sessionReadMs, undefined, 'Unmeasured fields must remain undefined/unavailable');

    for (let i = 0; i < 40; i++) {
      recordPersistenceDiagnostics({
        operationType: 'autosave',
        lockScope: 'session_rows',
        syncOutcome: 'committed',
        changedSessionCount: 1,
        submittedMessageCount: i,
        timingSource: 'measured',
      });
    }
    assert.equal(getRecentPersistenceDiagnostics().length, 25, 'Ring buffer must stay bounded at 25');
    assert.equal(getLatestPersistenceDiagnostics()?.submittedMessageCount, 39);
  });

  await check('R7P09', 'evaluateGenerationFinality blocks late completion overwriting stopped rows', () => {
    assert.equal(
      evaluateGenerationFinality(
        { stopped: true, generationId: 'gen-1', generationPhase: 'stopped' },
        { stopped: false, generationId: 'gen-1', generationPhase: 'done' },
      ).allowOverwrite,
      false,
    );
    assert.equal(
      evaluateGenerationFinality(
        { stopped: true, generationId: 'gen-1', generationPhase: 'stopped' },
        { generationPhase: 'done' },
      ).allowOverwrite,
      false,
    );
    assert.equal(
      evaluateGenerationFinality(
        { stopped: true, generationId: 'gen-1', generationPhase: 'stopped' },
        { generationId: 'gen-2-retry', generationPhase: 'done' },
      ).allowOverwrite,
      true,
    );
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7 Persistence Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
