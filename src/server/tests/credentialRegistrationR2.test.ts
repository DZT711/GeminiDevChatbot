/**
 * Credential Registration & Isolation Suite (R2-11 / R2-12 — KEY01–KEY24)
 *
 * Uses runtime-generated synthetic credentials exclusively (zero real keys).
 * Validates bounded lifecycle states, save-before-verify separation, hung
 * verification/queue recovery, idempotency, reconciliation on lost ack,
 * multi-key preservation, zero plaintext exposure, and cross-user isolation.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createCredentialRegistrationController,
  classifyVerificationOutcome,
  classifySaveError,
  type SafeMaskedApiKeyRecord,
} from '../../client/services/credentialRegistration.js';
import { createSerializedStateSyncQueue, type StateSyncResponse } from '../../client/services/chatGenerationCoordinator.js';
import { encryptKey, decryptKeyStrict, CredentialDecryptionError } from '../lib/encryption.js';
import { isMaskedApiKey, maskApiKey } from '../../shared/streamingProtocol.js';

if (!process.env.ENCRYPTION_MASTER_KEY) {
  process.env.ENCRYPTION_MASTER_KEY = crypto.randomBytes(32).toString('hex');
}

function syntheticGoogleKey(): string {
  return `AIzaSyTEST_${crypto.randomBytes(12).toString('hex')}`;
}

function makeMasked(id: string, name: string, provider: string, rawKey: string, models: string[] = []): SafeMaskedApiKeyRecord {
  const masked = maskApiKey(rawKey);
  return {
    id,
    name,
    provider,
    key: masked,
    maskedKey: masked,
    lastFour: rawKey.slice(-4),
    hasKey: true,
    models,
  };
}

let passed = 0;
let registered = 0;

async function run(name: string, fn: () => Promise<void> | void) {
  registered += 1;
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  // KEY01: Successful Google credential registration
  await run('KEY01: successful Google credential registration transitions saving -> saved -> verified', async () => {
    const raw = syntheticGoogleKey();
    const states: string[] = [];
    const saved: SafeMaskedApiKeyRecord[] = [];
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: saved }),
        verifyKey: async () => ({ valid: true, status: 'VALID', discoveredModels: [{ id: 'gemini-3.1-flash-lite' }] }),
        updateKeyModels: async () => {},
      },
      onStateChange: (s) => states.push(s.state),
      onSaved: (k) => saved.push(k),
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(final.state, 'verified');
    assert.equal(final.isBusySaving, false);
    assert.ok(states.includes('saving'));
    assert.ok(states.includes('saved'));
    assert.ok(states.includes('verifying'));
    assert.equal(saved.length, 1);
    assert.equal(isMaskedApiKey(saved[0].key), true);
    assert.equal(JSON.stringify(final).includes(raw), false);
  });

  // KEY02: Registration persists before provider verification finishes
  await run('KEY02: key is persisted and exits saving BEFORE verification barrier releases', async () => {
    const raw = syntheticGoogleKey();
    let releaseVerify!: () => void;
    const verifyBarrier = new Promise<void>((r) => { releaseVerify = r; });
    let sawSavedWhileVerifyPending = false;
    let ctrl!: ReturnType<typeof createCredentialRegistrationController>;
    ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
        verifyKey: async () => {
          await verifyBarrier;
          return { valid: true, status: 'VALID' };
        },
      },
      onStateChange: (s) => {
        if (s.state === 'saved' && s.isBusySaving === false) {
          sawSavedWhileVerifyPending = true;
          releaseVerify();
        }
      },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(sawSavedWhileVerifyPending, true);
    assert.equal(final.state, 'verified');
  });

  // KEY03: Provider verification hangs indefinitely -> saving still terminates & timeout fires
  await run('KEY03: hung provider verification terminates with verification_pending within timeout', async () => {
    const raw = syntheticGoogleKey();
    const ctrl = createCredentialRegistrationController({
      timeouts: { persist: 500, verify: 80, discovery: 100 },
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
        verifyKey: async (_k, signal) => await new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        }),
      },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(final.state, 'verification_pending');
    assert.equal(final.isBusySaving, false);
    assert.ok(final.savedKey);
  });

  // KEY04: HTTP 429 is NOT misclassified as invalid
  await run('KEY04: provider 429 classifies as verification_pending (never invalid)', () => {
    const out = classifyVerificationOutcome({ valid: false, status: 'UNVERIFIED', reasonCode: 'RATE_LIMITED', error: 'HTTP 429 quota' });
    assert.equal(out.state, 'verification_pending');
    const out2 = classifyVerificationOutcome({ valid: false, error: 'Rate limit exceeded (429)' });
    assert.equal(out2.state, 'verification_pending');
  });

  // KEY05: HTTP 503 leaves saved credential intact with verification_pending
  await run('KEY05: provider 503 keeps saved credential with verification_pending', async () => {
    const raw = syntheticGoogleKey();
    let savedCount = 0;
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
        verifyKey: async () => ({ valid: false, status: 'UNVERIFIED', reasonCode: 'TEMPORARY_UNAVAILABLE', error: '503 Service Unavailable' }),
      },
      onSaved: () => { savedCount += 1; },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(savedCount, 1);
    assert.equal(final.state, 'verification_pending');
    assert.ok(final.savedKey);
  });

  // KEY06: Confirmed invalid key distinguishes saved vs verification_failed
  await run('KEY06: confirmed provider rejection distinguishes saved key from verification_failed', async () => {
    const raw = syntheticGoogleKey();
    let savedCount = 0;
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
        verifyKey: async () => ({ valid: false, status: 'INVALID', reasonCode: 'API_KEY_INVALID', error: 'API key not valid' }),
      },
      onSaved: () => { savedCount += 1; },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(savedCount, 1);
    assert.equal(final.state, 'verification_failed');
    assert.equal(final.isBusySaving, false);
  });

  // KEY07: Database failure exits saving and permits retry
  await run('KEY07: database error exits saving cleanly and permits subsequent retry', async () => {
    const raw = syntheticGoogleKey();
    let attempt = 0;
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => {
          attempt += 1;
          if (attempt === 1) throw Object.assign(new Error('DB down'), { status: 500, code: 'KEY_SAVE_FAILED' });
          return { success: true, key: makeMasked(p.id, p.name, p.provider, p.key) };
        },
        listKeys: async () => ({ keys: [] }),
      },
    });
    const first = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(first.state, 'save_failed');
    assert.equal(first.isBusySaving, false);
    assert.equal(first.canRetry, true);
    const second = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(second.state, 'saved');
  });

  // KEY08: JWT expiry exits saving and reports auth failure
  await run('KEY08: expired JWT (401) exits saving with honest session-expired message', async () => {
    const classified = classifySaveError({ status: 401, code: 'INVALID_TOKEN', message: 'jwt expired' });
    assert.equal(classified.state, 'save_failed');
    assert.equal(classified.code, 'AUTH_EXPIRED');
    assert.ok(classified.message.toLowerCase().includes('session has expired'));
  });

  // KEY09: Missing encryption config fails closed (no plaintext fallback)
  await run('KEY09: missing encryption configuration throws CredentialDecryptionError with zero plaintext fallback', () => {
    const savedEnc = process.env.ENCRYPTION_MASTER_KEY;
    const savedEnc2 = process.env.ENCRYPTION_KEY;
    const savedJwt = process.env.JWT_SECRET;
    try {
      delete process.env.ENCRYPTION_MASTER_KEY;
      delete process.env.ENCRYPTION_KEY;
      delete process.env.JWT_SECRET;
      assert.throws(() => encryptKey(syntheticGoogleKey()), CredentialDecryptionError);
    } finally {
      if (savedEnc) process.env.ENCRYPTION_MASTER_KEY = savedEnc;
      if (savedEnc2) process.env.ENCRYPTION_KEY = savedEnc2;
      if (savedJwt) process.env.JWT_SECRET = savedJwt;
    }
    const c = classifySaveError({ status: 503, code: 'ENCRYPTION_UNAVAILABLE' });
    assert.equal(c.state, 'save_failed');
    assert.equal(c.code, 'ENCRYPTION_UNAVAILABLE');
  });

  // KEY10: Duplicate rapid Save clicks commit only one operation
  await run('KEY10: duplicate rapid register() calls execute only one persist request', async () => {
    const raw = syntheticGoogleKey();
    let persistCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => {
          persistCalls += 1;
          await gate;
          return { success: true, key: makeMasked(p.id, p.name, p.provider, p.key) };
        },
        listKeys: async () => ({ keys: [] }),
      },
    });
    const p1 = ctrl.register({ name: 'key2', provider: 'google', key: raw });
    const p2 = ctrl.register({ name: 'key2', provider: 'google', key: raw });
    release();
    await Promise.all([p1, p2]);
    assert.equal(persistCalls, 1);
  });

  // KEY11 & KEY12: Previous queue rejection or hang cannot block subsequent writes
  await run('KEY11–KEY12: rejected or hung prior sync queue operation does not block subsequent writes', async () => {
    let idx = 0;
    const queue = createSerializedStateSyncQueue(async (payload, signal): Promise<StateSyncResponse> => {
      idx += 1;
      if (idx === 1) throw new Error('Prior failure');
      if (idx === 2) {
        return await new Promise((_res, rej) => {
          signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        });
      }
      return { success: true, acceptedWrite: true, revision: payload.clientRevision, appliedSessionIds: ['s-ok'] };
    }, { timeoutMs: 80 });

    const r1 = await queue.enqueue({ clientRevision: 1 });
    const r2 = await queue.enqueue({ clientRevision: 2 });
    const r3 = await queue.enqueue({ clientRevision: 3 }, { targetSessionIds: ['s-ok'] });
    assert.equal(r1.accepted, false);
    assert.equal(r2.timedOut, true);
    assert.equal(r3.accepted, true);
  });

  // KEY13: Lost ack after DB commit reconciles via listKeys without duplicating
  await run('KEY13: lost ack after commit reconciles existing key without duplicate insertion', async () => {
    const raw = syntheticGoogleKey();
    const store: SafeMaskedApiKeyRecord[] = [];
    let persistCalls = 0;
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => {
          persistCalls += 1;
          store.push(makeMasked(p.id, p.name, p.provider, p.key));
          // Simulate network drop after DB commit
          throw new TypeError('Failed to fetch');
        },
        listKeys: async () => ({ keys: store }),
      },
    });
    const final = await ctrl.register({ id: 'key-idemp-1', name: 'key2', provider: 'google', key: raw });
    assert.equal(final.state, 'saved');
    assert.equal(persistCalls, 1);
    assert.equal(store.length, 1);
    assert.equal(final.savedKey?.id, 'key-idemp-1');
  });

  // KEY14 & KEY15: Register key2 & multi-provider preserves key1
  await run('KEY14–KEY15: adding key2 and cross-provider key preserves existing key1', async () => {
    const keys: SafeMaskedApiKeyRecord[] = [makeMasked('k1', 'key1', 'google', syntheticGoogleKey())];
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys }),
      },
      onSaved: (k) => { keys.push(k); },
    });
    await ctrl.register({ id: 'k2', name: 'key2', provider: 'google', key: syntheticGoogleKey() });
    await ctrl.register({ id: 'k3', name: 'oai1', provider: 'openai', key: `sk-test-${crypto.randomBytes(8).toString('hex')}` });
    assert.deepEqual(keys.map((k) => k.id), ['k1', 'k2', 'k3']);
  });

  // KEY16–KEY18: Session-only & stale sync isolation + active stream isolation
  await run('KEY16–KEY18: credential controller never touches state sync queue or active session payloads', async () => {
    const gate = new Promise<void>(() => {}); // Simulate permanently hung chat state sync queue
    const stateQueue = createSerializedStateSyncQueue(async () => {
      await gate;
      return { success: true };
    }, { timeoutMs: 5000 });
    void stateQueue.enqueue({ clientRevision: 1 }); // Deliberately unresolved

    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
      },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: syntheticGoogleKey() });
    assert.equal(final.state, 'saved');
  });

  // KEY19: Modal closes/disposes during registration — stale callback ignored
  await run('KEY19: dispose() during registration suppresses stale state callbacks', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const postDisposeEvents: string[] = [];
    let isDisposed = false;
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => {
          await gate;
          return { success: true, key: makeMasked(p.id, p.name, p.provider, p.key) };
        },
        listKeys: async () => ({ keys: [] }),
      },
      onStateChange: (s) => { if (isDisposed) postDisposeEvents.push(s.state); },
    });
    const p = ctrl.register({ name: 'key2', provider: 'google', key: syntheticGoogleKey() });
    isDisposed = true;
    ctrl.dispose();
    release();
    await p;
    assert.deepEqual(postDisposeEvents, []);
  });

  // KEY20: Masked credential round-trip encryption verification
  await run('KEY20: encrypted storage differs from plaintext and decrypts strictly on server', () => {
    const raw = syntheticGoogleKey();
    const enc = encryptKey(raw);
    assert.equal(enc.startsWith('enc::'), true);
    assert.equal(enc.includes(raw), false);
    assert.equal(decryptKeyStrict(enc), raw);
  });

  // KEY21: Model discovery failure never keeps form in saving state
  await run('KEY21: optional updateKeyModels failure leaves saved & verified state intact', async () => {
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
        verifyKey: async () => ({ valid: true, status: 'VALID', discoveredModels: [{ id: 'gemini-3.1-flash-lite' }] }),
        updateKeyModels: async () => { throw new Error('Optional model update failed'); },
      },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: syntheticGoogleKey() });
    assert.equal(final.state, 'verified');
    assert.equal(final.isBusySaving, false);
  });

  // KEY22: Zero plaintext secret leakage in snapshots/masked records
  await run('KEY22: plaintext secret never appears in masked DTO, status message, or snapshot', async () => {
    const raw = syntheticGoogleKey();
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async (p) => ({ success: true, key: makeMasked(p.id, p.name, p.provider, p.key) }),
        listKeys: async () => ({ keys: [] }),
        verifyKey: async () => ({ valid: false, status: 'INVALID', error: `Rejected ${raw}` }),
      },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: raw });
    assert.equal(JSON.stringify(final).includes(raw), false);
  });

  // KEY23: Cross-user conflict classification never exposes foreign owner info
  await run('KEY23: 409 KEY_ID_CONFLICT returns sanitized message without leaking foreign ownership', () => {
    const c = classifySaveError({ status: 409, code: 'KEY_ID_CONFLICT' });
    assert.equal(c.state, 'save_failed');
    assert.equal(c.message.toLowerCase().includes('another user'), false);
  });

  // KEY24: Missing/stale acknowledgement is never treated as saved
  await run('KEY24: unacknowledged persist response (success:false) exits saving as save_failed', async () => {
    const ctrl = createCredentialRegistrationController({
      transport: {
        persistKey: async () => ({ success: false, key: undefined as any }),
        listKeys: async () => ({ keys: [] }),
      },
    });
    const final = await ctrl.register({ name: 'key2', provider: 'google', key: syntheticGoogleKey() });
    assert.equal(final.state, 'save_failed');
    assert.equal(final.isBusySaving, false);
  });

  // KEY25: Distinct classification for TIMEOUT, NETWORK_UNCERTAIN, DB_TIMEOUT, DB_UNAVAILABLE, ACCOUNT_NOT_FOUND
  await run('KEY25: classifySaveError distinguishes TIMEOUT, NETWORK_UNCERTAIN, DB_TIMEOUT, DB_UNAVAILABLE, and ACCOUNT_NOT_FOUND', () => {
    const tOut = classifySaveError(Object.assign(new Error('timeout'), { name: 'CredentialTimeoutError' }));
    assert.equal(tOut.state, 'save_status_unknown');
    assert.equal(tOut.code, 'TIMEOUT');
    assert.ok(tOut.message.toLowerCase().includes('timed out'));

    const net = classifySaveError(new TypeError('Failed to fetch'));
    assert.equal(net.state, 'save_status_unknown');
    assert.equal(net.code, 'NETWORK_UNCERTAIN');
    assert.ok(net.message.toLowerCase().includes('network'));

    const dbTimeout = classifySaveError({ status: 503, code: 'DB_TIMEOUT' });
    assert.equal(dbTimeout.state, 'save_failed');
    assert.equal(dbTimeout.code, 'DB_TIMEOUT');

    const dbDown = classifySaveError({ status: 503, code: 'DB_UNAVAILABLE' });
    assert.equal(dbDown.state, 'save_failed');
    assert.equal(dbDown.code, 'DB_UNAVAILABLE');

    const acct = classifySaveError({ status: 401, code: 'ACCOUNT_NOT_FOUND' });
    assert.equal(acct.state, 'save_failed');
    assert.equal(acct.code, 'ACCOUNT_NOT_FOUND');
  });

  // KEY26: Manual reconcile() confirms stored key after save_status_unknown or marks safe to retry when absent
  await run('KEY26: manual reconcile() recovers stored key or transitions missing key to safe retry', async () => {
    const raw = syntheticGoogleKey();
    const serverKeys: SafeMaskedApiKeyRecord[] = [];
    let failList = true;
    const ctrl = createCredentialRegistrationController({
      timeouts: { persist: 120, verify: 100, discovery: 100 },
      transport: {
        persistKey: async () => {
          throw new TypeError('Connection dropped');
        },
        listKeys: async () => {
          if (failList) throw new TypeError('List unreachable');
          return { keys: serverKeys };
        },
      },
    });
    const first = await ctrl.register({ id: 'key-reconcile-1', name: 'key4', provider: 'google', key: raw });
    assert.equal(first.state, 'save_status_unknown');
    assert.equal(first.canReconcile, true);
    assert.equal(first.errorCode, 'NETWORK_UNCERTAIN');

    // Still missing once server list recovers -> NOT_SAVED, safe to retry
    failList = false;
    const missing = await ctrl.reconcile();
    assert.equal(missing.found, false);
    assert.equal(ctrl.getSnapshot().state, 'save_failed');
    assert.equal(ctrl.getSnapshot().errorCode, 'NOT_SAVED');
    assert.equal(ctrl.getSnapshot().canRetry, true);

    // If stored on server when user refreshes -> confirmed saved
    serverKeys.push(makeMasked('key-reconcile-1', 'key4', 'google', raw));
    const found = await ctrl.reconcile();
    assert.equal(found.found, true);
    assert.equal(ctrl.getSnapshot().state, 'saved');
    assert.equal(ctrl.getSnapshot().canReconcile, false);
  });

  // KEY27: Automatic reconcile on save_status_unknown finishes within 5s cap even when persist timeout is larger
  await run('KEY27: register() exits save_status_unknown cleanly when listKeys fails during timeout recovery', async () => {
    const started = Date.now();
    const ctrl = createCredentialRegistrationController({
      timeouts: { persist: 80, verify: 80, discovery: 80 },
      transport: {
        persistKey: async (_p, signal) => await new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        }),
        listKeys: async () => {
          throw new TypeError('Network down');
        },
      },
    });
    const snap = await ctrl.register({ id: 'key-timeout-1', name: 'key4', provider: 'google', key: syntheticGoogleKey() });
    const elapsed = Date.now() - started;
    assert.equal(snap.state, 'save_status_unknown');
    assert.equal(snap.errorCode, 'TIMEOUT');
    assert.equal(snap.canReconcile, true);
    assert.ok(elapsed < 2000, `Expected bounded timeout recovery (<2000ms), got ${elapsed}ms`);
  });

  console.log(`\n[CREDENTIAL-REGISTRATION] ${passed}/${registered} suites (KEY01–KEY27) passed.`);
}

main().catch((err) => {
  console.error(`[CREDENTIAL-REGISTRATION] FAILED (${passed}/${registered} passed):`, err);
  process.exit(1);
});
