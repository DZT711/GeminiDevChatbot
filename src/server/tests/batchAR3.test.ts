/**
 * Batch A Corrections R3 — Deterministic Unit, Contract & Diff Benchmark Suite
 * (R3-01, R3-03, R3-04, R3-05, R3-06, R3-07)
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CredentialDecryptionError,
  decryptKeyStrict,
  encryptKey,
  hasDedicatedEncryptionKey,
  resolveDedicatedEncryptionSecret,
  resolveLegacyDecryptionSecrets,
} from '../lib/encryption.js';
import {
  classifyDbError,
  diffChangedMessageRows,
  extractPgErrorCode,
  USER_SESSIONS_ROUTE,
  type ComparableMessageRow,
} from '../controllers/UserController.js';
import {
  classifySaveError,
  createCredentialRegistrationController,
  type SafeMaskedApiKeyRecord,
} from '../../client/services/credentialRegistration.js';
import { resolveGoogleApiKey } from '../controllers/utils.js';
import { LLMService } from '../services/llmService.js';
import { captureRequestExecutionSnapshot } from '../../client/services/modelSelectionPolicy.js';
import { WorkspaceService } from '../services/workspace/WorkspaceService.js';

let registered = 0;
let passed = 0;

async function run(name: string, fn: () => void | Promise<void>) {
  registered += 1;
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function makeMasked(id: string, name: string, provider: string, raw: string): SafeMaskedApiKeyRecord {
  const lastFour = raw.slice(-4);
  return {
    id,
    name,
    provider,
    key: `••••••••${lastFour}`,
    maskedKey: `••••••••${lastFour}`,
    lastFour,
    hasKey: true,
    models: [],
    createdAt: Date.now(),
  };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const backup: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    backup[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  }
}

async function main() {
  // R3-ENC01: Dedicated encryption config policy
  await run('R3-ENC01: encryptKey uses ENCRYPTION_MASTER_KEY or ENCRYPTION_KEY when present', () => {
    const master = crypto.randomBytes(32).toString('hex');
    const alt = crypto.randomBytes(32).toString('hex');
    const raw = `synth_${crypto.randomBytes(8).toString('hex')}`;

    withEnv({ ENCRYPTION_MASTER_KEY: master, ENCRYPTION_KEY: undefined, JWT_SECRET: undefined }, () => {
      assert.equal(hasDedicatedEncryptionKey(), true);
      assert.equal(resolveDedicatedEncryptionSecret(), master);
      const enc = encryptKey(raw);
      assert.ok(enc.startsWith('enc::'));
      assert.equal(decryptKeyStrict(enc), raw);
    });

    withEnv({ ENCRYPTION_MASTER_KEY: undefined, ENCRYPTION_KEY: alt, JWT_SECRET: undefined }, () => {
      assert.equal(hasDedicatedEncryptionKey(), true);
      assert.equal(resolveDedicatedEncryptionSecret(), alt);
      const enc = encryptKey(raw);
      assert.equal(decryptKeyStrict(enc), raw);
    });
  });

  // R3-ENC02: Missing config fails closed
  await run('R3-ENC02: encryptKey fails closed when all encryption keys are missing', () => {
    withEnv({ ENCRYPTION_MASTER_KEY: undefined, ENCRYPTION_KEY: undefined, JWT_SECRET: undefined }, () => {
      assert.equal(hasDedicatedEncryptionKey(), false);
      assert.equal(resolveDedicatedEncryptionSecret(), null);
      assert.throws(() => encryptKey('synth_missing_cfg_1234'), CredentialDecryptionError);
    });
  });

  // R3-ENC03: JWT_SECRET alone MUST NEVER be accepted for new encryptKey() writes (KEY-DB10)
  await run('R3-ENC03: JWT_SECRET-only env rejects encryptKey() writes (KEY-DB10)', () => {
    const jwtOnly = crypto.randomBytes(32).toString('hex');
    withEnv({ ENCRYPTION_MASTER_KEY: undefined, ENCRYPTION_KEY: undefined, JWT_SECRET: jwtOnly }, () => {
      assert.equal(hasDedicatedEncryptionKey(), false);
      assert.equal(resolveDedicatedEncryptionSecret(), null);
      assert.throws(() => encryptKey('synth_jwt_only_1234'), CredentialDecryptionError);
    });
  });

  // R3-ENC04: Read-only legacy JWT decryption compatibility
  await run('R3-ENC04: legacy JWT-encrypted ciphertext decrypts read-only without enabling JWT writes', () => {
    const legacyJwt = crypto.randomBytes(32).toString('hex');
    const newMaster = crypto.randomBytes(32).toString('hex');
    const raw = `synth_legacy_${crypto.randomBytes(8).toString('hex')}`;
    const legacyCipher = encryptKey(raw, legacyJwt);

    withEnv({ ENCRYPTION_MASTER_KEY: newMaster, ENCRYPTION_KEY: undefined, JWT_SECRET: legacyJwt }, () => {
      assert.deepEqual(resolveLegacyDecryptionSecrets(undefined, true), [newMaster, legacyJwt]);
      assert.equal(decryptKeyStrict(legacyCipher), raw);
      assert.throws(() => decryptKeyStrict(legacyCipher, { allowLegacyJwtFallback: false }), CredentialDecryptionError);
      assert.throws(() => decryptKeyStrict(legacyCipher, { keyMaterial: newMaster }), CredentialDecryptionError);
    });
  });

  // R3-ERR01: Server classifyDbError distinguishes lock, statement, connection timeouts
  await run('R3-ERR01: classifyDbError separates 55P03, 57014, connection timeout, unavailable, and 23503', () => {
    assert.equal(extractPgErrorCode({ cause: { code: '55P03' } }), '55P03');
    assert.equal(classifyDbError({ code: '55P03', message: 'canceling statement due to lock timeout' })?.code, 'DB_LOCK_TIMEOUT');
    assert.equal(classifyDbError({ cause: { code: '55P03' } })?.code, 'DB_LOCK_TIMEOUT');
    assert.equal(classifyDbError({ code: '57014', message: 'canceling statement due to statement timeout' })?.code, 'DB_TIMEOUT');
    assert.equal(classifyDbError({ message: 'timeout exceeded when trying to connect' })?.code, 'DB_CONNECTION_TIMEOUT');
    assert.equal(classifyDbError({ code: 'ETIMEDOUT' })?.code, 'DB_CONNECTION_TIMEOUT');
    assert.equal(classifyDbError({ code: 'ECONNREFUSED' })?.code, 'DB_UNAVAILABLE');
    assert.equal(classifyDbError({ code: '53300' })?.code, 'DB_UNAVAILABLE');
    assert.equal(classifyDbError({ code: '23503' })?.code, 'ACCOUNT_NOT_FOUND');
    assert.equal(classifyDbError({ code: '23503' })?.status, 401);
  });

  // R3-ERR02: Client classifySaveError distinguishes DB_LOCK_TIMEOUT & DB_CONNECTION_TIMEOUT
  await run('R3-ERR02: classifySaveError preserves DB_LOCK_TIMEOUT and DB_CONNECTION_TIMEOUT codes', () => {
    assert.equal(classifySaveError({ status: 503, code: 'DB_LOCK_TIMEOUT' }).code, 'DB_LOCK_TIMEOUT');
    assert.equal(classifySaveError({ status: 503, code: 'DB_CONNECTION_TIMEOUT' }).code, 'DB_CONNECTION_TIMEOUT');
    assert.equal(classifySaveError({ status: 503, code: 'DB_TIMEOUT' }).code, 'DB_TIMEOUT');
    assert.equal(classifySaveError({ status: 503, code: 'ENCRYPTION_UNAVAILABLE' }).code, 'ENCRYPTION_UNAVAILABLE');
    assert.equal(classifySaveError({ status: 401, code: 'ACCOUNT_NOT_FOUND' }).code, 'ACCOUNT_NOT_FOUND');
  });

  // R3-KEY01: activationSucceeded: false preserves saved credential + warning + numeric timings
  await run('R3-KEY01: activation failure after commit stays saved with warning and privacy-safe timingsMs', async () => {
    const raw = `synth_act_${crypto.randomBytes(10).toString('hex')}`;
    let savedActivation: { succeeded: boolean; warning?: string } | undefined;
    const ctrl = createCredentialRegistrationController({
      timeouts: { persist: 500, verify: 500, discovery: 500 },
      transport: {
        persistKey: async (payload) => ({
          success: true,
          key: makeMasked(payload.id, payload.name, payload.provider, raw),
          activationSucceeded: false,
          activationWarning: 'Key was saved, but setting it as active timed out.',
        }),
        listKeys: async () => ({ keys: [] }),
      },
      onSaved: (_k, _exists, activation) => {
        savedActivation = activation;
      },
    });
    const snap = await ctrl.register({ id: 'key-act-warn', name: 'key5', provider: 'google', key: raw });
    assert.equal(snap.state, 'saved');
    assert.equal(snap.activationSucceeded, false);
    assert.ok(snap.activationWarning?.includes('setting it as active timed out'));
    assert.equal(savedActivation?.succeeded, false);
    assert.ok(typeof snap.timingsMs?.persistRequestMs === 'number');
    assert.ok(typeof snap.timingsMs?.totalMs === 'number');
    assert.equal(JSON.stringify(snap).includes(raw), false, 'Plaintext secret must never appear in snapshot');
  });

  // R3-STATE01: UserController source contracts (FOR NO KEY UPDATE, no apiKeys delete, pre-tx encrypt, delete guard)
  await run('R3-STATE01: UserController satisfies R3-01, R3-03, R3-04, R3-06 source contracts', () => {
    assert.equal(USER_SESSIONS_ROUTE, '/api/user/sessions');
    const src = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
    assert.equal(src.includes(".for('update')"), false, 'FOR UPDATE on users must be removed');
    assert.ok(src.includes(".for('no key update')"), 'FOR NO KEY UPDATE lock must be present');
    assert.equal(src.includes('tx.delete(apiKeys)'), false, 'Legacy apiKeys collection delete must be removed');
    assert.ok(src.includes("router.delete('/user/sessions/:id'"), 'Dedicated session delete route must exist');
    assert.ok(src.includes('!isKeepaliveWrite && (!isPartialWrite || authoritativeDelete === true)'));
    assert.ok(src.includes('!isPartialWrite || s.authoritativeMessages === true'));
    const encryptIdx = src.indexOf('encryptedNewSecret = encryptKey(');
    const txIdx = src.indexOf('const txResult = await db.transaction(');
    assert.ok(encryptIdx > 0 && txIdx > encryptIdx, 'encryptKey must execute BEFORE acquiring DB transaction');
  });

  // R3-CLIENT01: useChatSessions.ts sends authoritativeMessages and authoritativeDelete
  await run('R3-CLIENT01: useChatSessions sends authoritativeMessages on edits and authoritativeDelete on delete', () => {
    const src = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
    assert.ok(src.includes('authoritativeMessages: true'));
    assert.ok(src.includes('authoritativeDelete: true'));
  });

  // R3-DIFF01: diffChangedMessageRows skips identical small & 39,516-char rows
  await run('R3-DIFF01: diffChangedMessageRows skips identical small and 39,516-char rows and catches diffs', () => {
    const ts = new Date('2026-12-21T17:00:00.000Z');
    const largeContent = 'A'.repeat(39_516);
    const baseSmall: ComparableMessageRow = {
      id: 'm-small',
      sessionId: 's-1',
      role: 'user',
      content: '2+4',
      modelUsed: null,
      imageUrl: null,
      videoUrl: null,
      attachments: [{ __dgMeta: 1, editHistory: ['2+3'], activeVersionIndex: 1 }],
      rating: 0,
      interactionType: 'CHAT',
      messageRole: 'USER',
      messageKind: 'USER_INPUT',
      responseCode: 'USER_INPUT',
      surface: 'CHAT',
      executionId: null,
      planId: null,
      toolCallId: null,
      parentMessageId: null,
      createdAt: ts,
    };
    const baseLarge: ComparableMessageRow = {
      ...baseSmall,
      id: 'm-large',
      role: 'model',
      content: largeContent,
      messageRole: 'ASSISTANT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
    };
    const existing = new Map<string, ComparableMessageRow>([
      [baseSmall.id, baseSmall],
      [baseLarge.id, baseLarge],
    ]);

    const t0 = performance.now();
    const noDiff = diffChangedMessageRows(existing, [{ ...baseSmall }, { ...baseLarge }]);
    const diffMs = performance.now() - t0;
    assert.equal(noDiff.length, 0);
    console.log(`[R3-BENCH] diffChangedMessageRows (small + 39,516-char unchanged) durationMs=${diffMs.toFixed(3)}`);

    const changedLarge = diffChangedMessageRows(existing, [
      { ...baseSmall },
      { ...baseLarge, content: `${largeContent}!` },
    ]);
    assert.deepEqual(changedLarge.map((m) => m.id), ['m-large']);

    const changedRating = diffChangedMessageRows(existing, [
      { ...baseSmall, rating: 1 },
      { ...baseLarge },
    ]);
    assert.deepEqual(changedRating.map((m) => m.id), ['m-small']);

    const newRow = diffChangedMessageRows(existing, [
      { ...baseSmall },
      { ...baseLarge },
      { ...baseSmall, id: 'm-new' },
    ]);
    assert.deepEqual(newRow.map((m) => m.id), ['m-new']);
  });

  // R3-SEC01: public/ has zero aistudio artifacts (without weakening p01a01SecretIsolation)
  await run('R3-SEC01: public/ contains zero aistudio / Paste_* / .env artifacts', () => {
    const publicDir = path.resolve('public');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else {
          const rel = path.relative(publicDir, full).replace(/\\/g, '/');
          if (/aistudio|Paste_|\.env/i.test(rel)) found.push(rel);
        }
      }
    };
    if (fs.existsSync(publicDir)) walk(publicDir);
    assert.deepEqual(found, [], `Unexpected forbidden artifacts in public/: ${found.join(', ')}`);
  });

  // R3-FIX01: Masked keys never leak through resolveGoogleApiKey, LLMService.getClient, or client snapshot
  await run('R3-FIX01: masked and non-ByteString API keys are ignored/rejected before HTTP client creation', async () => {
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'SYNTHETIC_ENV_KEY_ONLY';
    try {
      const resolved = await resolveGoogleApiKey('00000000-0000-0000-0000-000000000000', '••••••••1234', 'google');
      assert.equal(resolved, 'SYNTHETIC_ENV_KEY_ONLY');

      const resolvedNonGoogle = await resolveGoogleApiKey('00000000-0000-0000-0000-000000000000', '••••••••1234', 'openrouter');
      assert.equal(resolvedNonGoogle, undefined);
    } finally {
      if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGeminiKey;
    }

    const llm = new LLMService();
    assert.throws(
      () => llm.getClient('••••••••1234', undefined, 'google'),
      (err: any) => err?.code === 'INVALID_API_KEY' && err?.statusCode === 400,
    );
    assert.throws(
      () => llm.getClient('key•with•bullet', undefined, 'openrouter'),
      (err: any) => err?.code === 'INVALID_API_KEY' && err?.statusCode === 400,
    );
    assert.throws(
      () => llm.getClient('   ', undefined, 'google'),
      (err: any) => err?.code === 'INVALID_API_KEY' && err?.statusCode === 400,
    );

    const maskedSnap = captureRequestExecutionSnapshot({
      userId: 'u-1',
      activeKey: { id: 'k-masked', provider: 'google', key: '••••••••abcd' },
      model: 'gemini-2.5-flash',
    });
    assert.equal(maskedSnap.keyId, 'k-masked');
    assert.equal(maskedSnap.customKey, '');

    const realSnap = captureRequestExecutionSnapshot({
      userId: 'u-1',
      activeKey: { id: 'k-real', provider: 'openrouter', key: 'synthetic-unmasked-key' },
      model: 'openai/gpt-4o-mini',
    });
    assert.equal(realSnap.customKey, 'synthetic-unmasked-key');
  });

  // R3-FIX02: registerExecutionOwner allows owner subscription while keeping cross-user access fail-closed
  await run('R3-FIX02: WorkspaceService.registerExecutionOwner permits owner and denies cross-user access', () => {
    const ws = new WorkspaceService();
    const execId = 'exec_test_owner_check_1';
    assert.throws(
      () => ws.registerExecutionOwner('default_user', execId),
      (err: any) => err?.code === 'WORKSPACE_ACCESS_DENIED',
    );
    assert.throws(
      () => ws.subscribeExecutionEvents('user-a', execId, () => {}),
      (err: any) => err?.code === 'WORKSPACE_ACCESS_DENIED',
    );

    ws.registerExecutionOwner('user-a', execId);
    const unsub = ws.subscribeExecutionEvents('user-a', execId, () => {});
    unsub();

    assert.throws(
      () => ws.registerExecutionOwner('user-b', execId),
      (err: any) => err?.code === 'WORKSPACE_ACCESS_DENIED',
    );
    assert.throws(
      () => ws.subscribeExecutionEvents('user-b', execId, () => {}),
      (err: any) => err?.code === 'WORKSPACE_ACCESS_DENIED',
    );
  });

  // R3-FIX03: api_keys onConflictDoUpdate uses excluded.api_key_value (never non-existent excluded.key)
  await run('R3-FIX03: UserController api_keys upsert uses excluded.api_key_value and sanitizes preferences', () => {
    const src = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
    assert.ok(src.includes('excluded.api_key_value'), 'Expected excluded.api_key_value in api_keys upsert');
    assert.ok(!src.includes('excluded.key'), 'Found invalid SQL column reference excluded.key');
    assert.ok(src.includes('sanitizePreferencesPatch'), 'Expected preferences allowlist sanitizer');
  });

  // R3-FIX04: extractPgErrorCode & classifyDbError handle AggregateError and nested cause
  await run('R3-FIX04: DB error classifier handles Node AggregateError and nested cause messages', () => {
    const agg = new AggregateError([Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })], 'All promises rejected');
    assert.equal(extractPgErrorCode(agg), 'ECONNREFUSED');
    assert.equal(classifyDbError(agg)?.code, 'DB_UNAVAILABLE');
    assert.equal(classifyDbError({ name: 'DrizzleQueryError', cause: agg })?.code, 'DB_UNAVAILABLE');
    assert.equal(
      classifyDbError({ name: 'Error', cause: { message: 'timeout exceeded when trying to connect' } })?.code,
      'DB_CONNECTION_TIMEOUT',
    );
  });

  console.log(`\n[BATCH-A-R3] ${passed}/${registered} suites passed.`);
}

main().catch((err) => {
  console.error(`[BATCH-A-R3] FAILED (${passed}/${registered} passed):`, err);
  process.exit(1);
});
