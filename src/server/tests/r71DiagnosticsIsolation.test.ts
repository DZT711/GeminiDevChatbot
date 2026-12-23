/**
 * R7.1-03 Per-Account Diagnostics Isolation Suite (DIAG01–DIAG10)
 *
 * Verifies opaque per-account buckets, LRU/FIFO bounds, non-leakage across accounts,
 * local vs server bucket separation, client-supplied userId ignoring, error-path recording,
 * and client diagnostics clearing on logout/account switch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DIAGNOSTICS_SCOPE,
  MAX_DIAGNOSTIC_ACCOUNTS,
  MAX_RECENT_DIAGNOSTICS,
  clearPersistenceDiagnostics,
  getDiagnosticsBucketCountForTest,
  getLatestPersistenceDiagnostics,
  getRecentPersistenceDiagnostics,
  recordPersistenceDiagnostics,
  resetPersistenceDiagnosticsForTest,
} from '../../shared/persistenceDiagnostics.js';

const userCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
const chatSessSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
const logoutSrc = fs.readFileSync(path.resolve('src/client/components/LogoutTransitionModal.tsx'), 'utf8');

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
  await check('DIAG01', 'Diagnostics written to acct_a are completely invisible to acct_b', () => {
    resetPersistenceDiagnosticsForTest();
    recordPersistenceDiagnostics({ operationType: 'chat_stop', lockScope: 'session_rows', syncOutcome: 'committed', timingSource: 'measured' }, 'acct_aaa');
    assert.equal(getLatestPersistenceDiagnostics('acct_aaa')?.operationType, 'chat_stop');
    assert.equal(getLatestPersistenceDiagnostics('acct_bbb'), null);
    assert.deepEqual(getRecentPersistenceDiagnostics('acct_bbb'), []);
  });

  await check('DIAG02', 'Server account buckets never leak into default client __local__ bucket', () => {
    resetPersistenceDiagnosticsForTest();
    recordPersistenceDiagnostics({ operationType: 'edit', lockScope: 'session_rows', syncOutcome: 'committed', timingSource: 'measured' }, 'acct_server_1');
    assert.equal(getLatestPersistenceDiagnostics(), null);
    assert.deepEqual(getRecentPersistenceDiagnostics(), []);
  });

  await check('DIAG03', 'Per-account recent ring buffer is capped at MAX_RECENT_DIAGNOSTICS (25)', () => {
    resetPersistenceDiagnosticsForTest();
    for (let i = 0; i < MAX_RECENT_DIAGNOSTICS + 12; i++) {
      recordPersistenceDiagnostics(
        { correlationId: `c-${i}`, operationType: 'autosave', lockScope: 'session_rows', syncOutcome: 'committed', timingSource: 'measured' },
        'acct_cap',
      );
    }
    const recent = getRecentPersistenceDiagnostics('acct_cap');
    assert.equal(recent.length, MAX_RECENT_DIAGNOSTICS);
    assert.equal(recent[0].correlationId, 'c-12');
    assert.equal(recent[recent.length - 1].correlationId, `c-${MAX_RECENT_DIAGNOSTICS + 11}`);
  });

  await check('DIAG04', 'Account bucket map is capped at MAX_DIAGNOSTIC_ACCOUNTS (100) with LRU/FIFO eviction', () => {
    resetPersistenceDiagnosticsForTest();
    for (let i = 0; i < MAX_DIAGNOSTIC_ACCOUNTS + 15; i++) {
      recordPersistenceDiagnostics(
        { operationType: 'autosave', lockScope: 'session_rows', syncOutcome: 'committed', timingSource: 'measured' },
        `acct_${i}`,
      );
    }
    assert.equal(getDiagnosticsBucketCountForTest(), MAX_DIAGNOSTIC_ACCOUNTS);
    assert.equal(getLatestPersistenceDiagnostics('acct_0'), null, 'Oldest evicted bucket must be gone');
    assert.ok(getLatestPersistenceDiagnostics(`acct_${MAX_DIAGNOSTIC_ACCOUNTS + 14}`), 'Newest bucket must remain');
  });

  await check('DIAG05', 'clearPersistenceDiagnostics(scope) clears only target bucket without affecting others', () => {
    resetPersistenceDiagnosticsForTest();
    recordPersistenceDiagnostics({ operationType: 'chat_stop', lockScope: 'session_rows', syncOutcome: 'committed', timingSource: 'measured' }, 'acct_1');
    recordPersistenceDiagnostics({ operationType: 'edit', lockScope: 'session_rows', syncOutcome: 'committed', timingSource: 'measured' }, 'acct_2');
    clearPersistenceDiagnostics('acct_1');
    assert.equal(getLatestPersistenceDiagnostics('acct_1'), null);
    assert.equal(getLatestPersistenceDiagnostics('acct_2')?.operationType, 'edit');
  });

  await check('DIAG06', 'DIAGNOSTICS_SCOPE constant is account_instance_local', () => {
    assert.equal(DIAGNOSTICS_SCOPE, 'account_instance_local');
  });

  await check('DIAG07', 'UserController derives opaque HMAC scope strictly from verified JWT userId', () => {
    assert.ok(userCtrlSrc.includes('const diagHmacSalt = crypto.randomBytes(32);'));
    assert.ok(userCtrlSrc.includes("crypto.createHmac('sha256', diagHmacSalt).update(userId).digest('hex')"));
    assert.ok(userCtrlSrc.includes('scope: DIAGNOSTICS_SCOPE'));
    assert.ok(userCtrlSrc.includes('getLatestPersistenceDiagnostics(diagScope)'));
    assert.ok(userCtrlSrc.includes('getRecentPersistenceDiagnostics(diagScope)'));
  });

  await check('DIAG08', 'UserController /user/state/diagnostics never reads client-supplied userId params', () => {
    const start = userCtrlSrc.indexOf("router.get('/user/state/diagnostics'");
    const end = userCtrlSrc.indexOf("router.put('/user/state'");
    const handler = userCtrlSrc.slice(start, end);
    assert.equal(handler.includes('req.query'), false);
    assert.equal(handler.includes('req.body'), false);
    assert.equal(handler.includes('x-user-id'), false);
  });

  await check('DIAG09', 'UserController records diagnostics for success, conflict, timeout, and failure paths under diagScope', () => {
    assert.ok(userCtrlSrc.includes("syncOutcome: 'conflict'"));
    assert.ok(userCtrlSrc.includes("syncOutcome: 'persistence_failed'"));
    assert.ok(userCtrlSrc.includes("dbErr.code === 'DB_LOCK_TIMEOUT' ? 'lock_timeout'"));
    // Verify no unscoped server-side recordPersistenceDiagnostics(...) call remains in UserController.
    const calls = userCtrlSrc.match(/recordPersistenceDiagnostics\([\s\S]*?\);/g) || [];
    assert.ok(calls.length >= 6, `Expected >= 6 scoped recordPersistenceDiagnostics calls, got ${calls.length}`);
    for (const c of calls) {
      assert.ok(c.includes(', diagScope);'), `Unscoped diagnostics call detected: ${c}`);
    }
  });

  await check('DIAG10', 'Client clears chat & persistence diagnostics on account switch, auth error, and logout', () => {
    assert.ok(chatSessSrc.includes('clearChatDiagnostics();'));
    assert.ok(chatSessSrc.includes('clearPersistenceDiagnostics();'));
    assert.ok(logoutSrc.includes('clearChatDiagnostics();'));
    assert.ok(logoutSrc.includes('clearPersistenceDiagnostics();'));
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7.1 Diagnostics Isolation Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
