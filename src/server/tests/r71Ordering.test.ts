/**
 * R7.1-01 Deterministic Atomic Session Write Ordering Suite (ATOM01–ATOM10)
 * Non-DB unit and static contract checks verifying conditional ON CONFLICT ordering,
 * returning-row classification, foreign-owner isolation, and lockScope preservation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateSessionWriteOrdering } from '../../shared/persistenceDiagnostics.js';

const userControllerSrc = fs.readFileSync(
  path.resolve('src/server/controllers/UserController.ts'),
  'utf8',
);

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
  await check('ATOM01', 'New session (no existing row) is always applied', () => {
    const res = evaluateSessionWriteOrdering({
      incomingUpdatedMs: 20001,
      existingUpdatedMs: undefined,
      callerUserId: 'user-a',
    });
    assert.deepEqual(res, { action: 'apply', reason: 'new_session' });
  });

  await check('ATOM02', 'Newer timestamp (20002 over 20001) is applied', () => {
    const res = evaluateSessionWriteOrdering({
      incomingUpdatedMs: 20002,
      existingUpdatedMs: 20001,
      existingOwnerId: 'user-a',
      callerUserId: 'user-a',
    });
    assert.deepEqual(res, { action: 'apply', reason: 'newer_or_equal' });
  });

  await check('ATOM03', 'Older timestamp (20001 over 20002) is strictly rejected as stale', () => {
    const res = evaluateSessionWriteOrdering({
      incomingUpdatedMs: 20001,
      existingUpdatedMs: 20002,
      existingOwnerId: 'user-a',
      callerUserId: 'user-a',
    });
    assert.deepEqual(res, { action: 'skip_stale', reason: 'stale_timestamp' });
  });

  await check('ATOM04', 'Equal timestamp (20002 over 20002) applies idempotently per >= policy', () => {
    const res = evaluateSessionWriteOrdering({
      incomingUpdatedMs: 20002,
      existingUpdatedMs: 20002,
      existingOwnerId: 'user-a',
      callerUserId: 'user-a',
    });
    assert.deepEqual(res, { action: 'apply', reason: 'newer_or_equal' });
  });

  await check('ATOM05', 'Foreign owner always wins over incoming caller regardless of timestamp', () => {
    const res = evaluateSessionWriteOrdering({
      incomingUpdatedMs: 999999999,
      existingUpdatedMs: 1000,
      existingOwnerId: 'user-b',
      callerUserId: 'user-a',
    });
    assert.deepEqual(res, { action: 'skip_foreign', reason: 'foreign_owner' });
  });

  await check('ATOM06', 'UserController sessions ON CONFLICT uses atomic updated_at >= comparison', () => {
    assert.ok(
      userControllerSrc.includes(
        '${sessions.userId} = excluded.user_id AND (${sessions.updatedAt} IS NULL OR excluded.updated_at >= ${sessions.updatedAt})',
      ),
      'sessions ON CONFLICT must enforce atomic user_id + updated_at >= predicate',
    );
  });

  await check('ATOM07', 'UserController sessions upsert calls .returning({ id: sessions.id }) and checks empty return', () => {
    assert.ok(userControllerSrc.includes('.returning({ id: sessions.id })'));
    assert.ok(userControllerSrc.includes('if (upsertedSessions.length === 0)'));
  });

  await check('ATOM08', 'Empty returning row classifies foreign owner vs stale same-owner and continues loop', () => {
    const idx = userControllerSrc.indexOf('if (upsertedSessions.length === 0)');
    assert.ok(idx > -1);
    const block = userControllerSrc.slice(idx, idx + 650);
    assert.ok(block.includes('existingOwner.userId !== userId'));
    assert.ok(block.includes('skippedForeignSessionCount += 1'));
    assert.ok(block.includes('staleSessionIds.push(s.id)'));
    assert.ok(block.includes('continue;'));
  });

  await check('ATOM09', 'Session-only partial writes retain lockScope: session_rows (no user-row lock regression)', () => {
    assert.ok(userControllerSrc.includes("isSessionOnlyPartialWrite ? 'session_rows' : 'user_row'"));
    assert.ok(userControllerSrc.includes("const needsUserRowLock = !isSessionOnlyPartialWrite && !isPreferenceOnlyPartialWrite;"));
    assert.ok(userControllerSrc.includes(".for('no key update')"));
  });

  await check('ATOM10', 'Stale/skipped sessions never enter appliedSessionIds or trigger message pruning', () => {
    const contIdx = userControllerSrc.indexOf('staleSessionIds.push(s.id);');
    const msgIdx = userControllerSrc.indexOf('if (s.messages && Array.isArray(s.messages))');
    const applyIdx = userControllerSrc.indexOf('appliedSessionIds.push(s.id);');
    assert.ok(contIdx > -1 && contIdx < msgIdx && msgIdx < applyIdx);
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7.1 Ordering Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
