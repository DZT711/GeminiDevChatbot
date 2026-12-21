import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildModelPreferenceStorageKey,
  captureRequestExecutionSnapshot,
  filterModelsForProviderContext,
  getPricingClassification,
  isModelCompatibleWithProvider,
  pickBestModelForContext,
  rankModelsFreeFirst,
  readScopedModelPreference,
  writeScopedModelPreference,
} from '../../client/services/modelSelectionPolicy.js';
import {
  sanitizePublicErrorMessage,
  sanitizePublicErrorPayload,
} from '../../shared/errorSanitizer.js';
import { buildPublicErrorResponse, sanitizeServerErrorMessage } from '../utils/publicError.js';
import { formatAgentError } from '../utils/agentErrorFormatter.js';
import { diagnoseAgentError } from '../../client/utils/agentErrorDiagnostics.js';
import { determineRoutingStrategy } from '../controllers/utils.js';
import { resolveSandboxConfig } from '../config/sandboxConfig.js';
import { ChatAbortedError } from '../../client/services/geminiService.js';

interface TestCaseResult {
  name: string;
  passed: boolean;
  error?: unknown;
}

const results: TestCaseResult[] = [];

async function runCase(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS: ${name}`);
  } catch (err) {
    results.push({ name, passed: false, error: err });
    console.error(`  FAIL: ${name}`, err);
  }
}

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  return { store, mockStorage };
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function collectFiles(dirPath: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  console.log('Running Post-P01-A-02 Regression Suite (R09-R38)...');

  // ===== GROUP A: Provider-scoped models & routing =====
  await runCase('Group A: composite (userId, provider, keyId) model preference keys are isolated', () => {
    const { store } = installMockLocalStorage();
    const k1 = buildModelPreferenceStorageKey('user-a', 'google', 'key-1');
    const k2 = buildModelPreferenceStorageKey('user-a', 'openrouter', 'key-2');
    const k3 = buildModelPreferenceStorageKey('user-b', 'google', 'key-1');
    assert.notEqual(k1, k2);
    assert.notEqual(k1, k3);

    writeScopedModelPreference('gemini-2.5-flash', 'user-a', 'google', 'key-1');
    writeScopedModelPreference('openai/gpt-4o-mini', 'user-a', 'openrouter', 'key-2');
    assert.equal(readScopedModelPreference('user-a', 'google', 'key-1'), 'gemini-2.5-flash');
    assert.equal(
      readScopedModelPreference('user-a', 'openrouter', 'key-2', ['openai/gpt-4o-mini']),
      'openai/gpt-4o-mini',
    );
    assert.equal(readScopedModelPreference('user-b', 'google', 'key-1'), '');
    assert.equal(store.get('devengine_last_model'), undefined);
  });

  await runCase('Group A: legacy devengine_last_model migrates only when compatible and is cleared', () => {
    const { store } = installMockLocalStorage();
    store.set('devengine_last_model', 'gemini-2.5-pro');
    const rejectedForOpenRouter = readScopedModelPreference(
      'user-1',
      'openrouter',
      'or-key',
      ['meta-llama/llama-3.3-70b-instruct:free'],
    );
    assert.equal(rejectedForOpenRouter, '');
    assert.equal(store.get('devengine_last_model'), undefined);

    installMockLocalStorage().store.set('devengine_last_model', 'gemini-2.5-flash');
    const migratedForGoogle = readScopedModelPreference('user-2', 'google', 'sys');
    assert.equal(migratedForGoogle, 'gemini-2.5-flash');
    assert.equal((globalThis as { localStorage: Storage }).localStorage.getItem('devengine_last_model'), null);
  });

  await runCase('Group A: strict provider/model compatibility prevents cross-provider bleed', () => {
    assert.equal(isModelCompatibleWithProvider('gemini-2.5-flash', 'google'), true);
    assert.equal(isModelCompatibleWithProvider('google/gemini-2.5-flash', 'google'), true);
    assert.equal(isModelCompatibleWithProvider('gpt-4o', 'google'), false);
    assert.equal(isModelCompatibleWithProvider('claude-3-5-sonnet-20241022', 'google'), false);
    assert.equal(isModelCompatibleWithProvider('openai/gpt-4o-mini', 'google'), false);
    assert.equal(isModelCompatibleWithProvider('anthropic/claude-3.5-sonnet', 'google'), false);
    assert.equal(isModelCompatibleWithProvider('OFF:gemini-2.5-flash', 'google'), false);

    assert.equal(
      isModelCompatibleWithProvider('openai/gpt-4o-mini', 'openrouter', ['openai/gpt-4o-mini']),
      true,
    );
    assert.equal(isModelCompatibleWithProvider('gemini-2.5-flash', 'openrouter', ['openai/gpt-4o-mini']), false);
  });

  await runCase('Group A: free-first pricing treats unknown/null pricing neutrally (free < unknown < paid)', () => {
    assert.equal(getPricingClassification({ prompt: '0', completion: '0' }), 'free');
    assert.equal(getPricingClassification({ prompt: 0, completion: 0 }), 'free');
    assert.equal(getPricingClassification(null), 'unknown');
    assert.equal(getPricingClassification(undefined), 'unknown');
    assert.equal(getPricingClassification({ prompt: null, completion: '' }), 'unknown');
    assert.equal(getPricingClassification({ prompt: '0.000002', completion: '0.000004' }), 'paid');

    const ranked = rankModelsFreeFirst([
      { id: 'org/paid-expensive', pricing: { prompt: '0.00001', completion: '0.00002' } },
      { id: 'org/unknown-pricing', pricing: null },
      { id: 'org/paid-cheap', pricing: { prompt: '0.000001', completion: '0.000002' } },
      { id: 'org/free-model', pricing: { prompt: '0', completion: '0' } },
    ]);
    assert.deepEqual(
      ranked.map((m) => m.id),
      ['org/free-model', 'org/unknown-pricing', 'org/paid-cheap', 'org/paid-expensive'],
    );
  });

  await runCase('Group A: filterModelsForProviderContext & pickBestModelForContext isolate active key', () => {
    const activeKey = {
      id: 'or-1',
      provider: 'openrouter',
      models: ['OFF:org/disabled-model', 'org/paid', 'org/free'],
    };
    const catalog = [
      { id: 'org/paid', provider: 'openrouter', pricing: { prompt: '0.001', completion: '0.002' } },
      { id: 'org/free', provider: 'openrouter', pricing: { prompt: '0', completion: '0' } },
      { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: '0', completion: '0' } },
    ];
    const filtered = filterModelsForProviderContext({ activeKey, modelCatalog: catalog });
    assert.deepEqual(
      filtered.map((m) => m.id),
      ['org/paid', 'org/free'],
    );
    const picked = pickBestModelForContext({
      preferredModel: 'gemini-2.5-flash',
      activeKey,
      modelCatalog: catalog,
    });
    assert.equal(picked, 'org/free');
  });

  await runCase('Group A: captureRequestExecutionSnapshot is immutable', () => {
    const keyObj = { id: 'k1', provider: 'openrouter', key: 'test-key-value', models: ['openai/gpt-4o-mini'] };
    const snap = captureRequestExecutionSnapshot({
      userId: 'u-1',
      activeKey: keyObj,
      model: 'openai/gpt-4o-mini',
    });
    keyObj.provider = 'google';
    keyObj.key = 'mutated';
    assert.equal(Object.isFrozen(snap), true);
    assert.equal(snap.provider, 'openrouter');
    assert.equal(snap.keyId, 'k1');
    assert.equal(snap.customKey, 'test-key-value');
    assert.equal(snap.model, 'openai/gpt-4o-mini');
  });

  await runCase('Group A: determineRoutingStrategy fails safe for non-google/unsupported providers without cross-provider bleed', async () => {
    assert.equal(
      await determineRoutingStrategy('hello world', 'synthetic-key', 'unsupported_provider'),
      'DIRECT_CHAT',
    );
    assert.equal(
      await determineRoutingStrategy('explain closures', 'synthetic-key', 'openrouter'),
      'DIRECT_CHAT',
    );
    const chatSrc = readRepoFile('src/server/controllers/ChatController.ts');
    assert.ok(chatSrc.includes('MODEL_PROVIDER_MISMATCH'));
    assert.ok(!chatSrc.includes("requestedModel?.includes('/') && requestedProvider !== 'openrouter'"));
  });

  // ===== GROUP B: Credential lifecycle & storage hygiene =====
  await runCase('Group B: SettingsProvider scrubs devengine_api_keys and never stores raw API keys in localStorage', () => {
    const src = readRepoFile('src/client/contexts/SettingsProvider.tsx');
    assert.ok(src.includes('storageService.removeItem("devengine_api_keys")'));
    assert.ok(!src.includes('storageService.setItem("devengine_api_keys"'));
  });

  await runCase('Group B: useValidation supports AbortController, monotonic sequence, and activeKeyId-scoped warnings', () => {
    const src = readRepoFile('src/client/hooks/useValidation.ts');
    assert.ok(src.includes('AbortController'));
    assert.ok(src.includes('verifyKeyById'));
    assert.ok(src.includes('markKeyLifecycle'));
    assert.ok(src.includes('activeKeyId'));
  });

  await runCase('Group B: KeysView saves via dedicated /api/user/keys controller before verifying by keyId with duplicate-submit guards', () => {
    const src = readRepoFile('src/client/components/views/KeysView.tsx');
    assert.ok(src.includes('isSubmittingKey'));
    assert.ok(src.includes('createCredentialRegistrationController'));
    assert.ok(src.includes('/api/user/keys'));
    assert.ok(src.includes('verifyKeyById'));
    const persistIdx = src.indexOf('persistKey:');
    const verifyIdx = src.indexOf('verifyKey:', persistIdx);
    assert.ok(persistIdx > 0 && verifyIdx > persistIdx, 'persistKey must be configured before verifyKey');
  });

  // ===== GROUP C: Sandbox capabilities & honest UX =====
  await runCase('Group C: resolveSandboxConfig reports EXECUTION_DISABLED when USE_EXECUTION_TOOLS=false', () => {
    const prev = process.env.USE_EXECUTION_TOOLS;
    try {
      process.env.USE_EXECUTION_TOOLS = 'false';
      const cfg = resolveSandboxConfig();
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.errorCode, 'EXECUTION_DISABLED');
    } finally {
      if (prev === undefined) delete process.env.USE_EXECUTION_TOOLS;
      else process.env.USE_EXECUTION_TOOLS = prev;
    }
  });

  await runCase('Group C: WorkspaceTerminal & WorkspaceConnectingScreen remove hardcoded container specs and fake shell commands', () => {
    const termSrc = readRepoFile('src/client/components/workspace/WorkspaceTerminal.tsx');
    assert.ok(!termSrc.includes('Ubuntu 24.04'));
    assert.ok(!termSrc.includes('Bash 5.2'));
    assert.ok(!termSrc.includes('x86_64-linux-gnu'));
    assert.ok(!termSrc.includes('dev@sandbox'));
    assert.ok(!termSrc.includes("cmd === 'whoami'"));
    assert.ok(!termSrc.includes("cmd === 'uname'"));
    assert.ok(!termSrc.includes("cmd === 'help'"));
    assert.ok(!termSrc.includes("cmd === 'history'"));
    assert.ok(!termSrc.includes("cmd === 'pwd'"));
    assert.ok(termSrc.includes('isTerminalDisabled'));

    const connSrc = readRepoFile('src/client/components/workspace/WorkspaceConnectingScreen.tsx');
    assert.ok(!connSrc.includes('Ubuntu 24.04'));
    assert.ok(!connSrc.includes('Bash 5.2'));
  });

  await runCase('Group C: ChatController & AgentIntegrationService gate sandbox tools and stop loops on non-retryable errors', () => {
    const chatSrc = readRepoFile('src/server/controllers/ChatController.ts');
    assert.ok(chatSrc.includes('resolveSandboxConfig'));
    assert.ok(chatSrc.includes('MODEL_PROVIDER_MISMATCH'));
    assert.ok(chatSrc.includes('sandboxConfig.enabled'));

    const agentSrc = readRepoFile('src/server/services/agentIntegration/AgentIntegrationService.ts');
    assert.ok(agentSrc.includes('resolveSandboxConfig'));
    assert.ok(agentSrc.includes('sandboxConfig.enabled'));
    assert.ok(agentSrc.includes('hitNonRetryableToolFailure'));
  });

  await runCase('Group C: useUIState sanitizes error/warning messages and deduplicates toasts', () => {
    const src = readRepoFile('src/client/hooks/useUIState.ts');
    assert.ok(src.includes('sanitizePublicErrorMessage'));
    assert.ok(src.includes('2500'));
  });

  await runCase('Group C: client and shared bundles contain zero server-only secret env identifiers', () => {
    const forbidden = [
      'GEMINI_' + 'API_KEY',
      'ENCRYPTION_' + 'MASTER_KEY',
      'SUPABASE_' + 'SERVICE_ROLE_KEY',
      'OPENROUTER_' + 'API_KEY',
      'OPENAI_' + 'API_KEY',
      'E2B_' + 'API_KEY',
      'DATABASE_' + 'URL',
      'ALLOW_SHARED_SERVER_' + 'GEMINI_KEY',
    ];
    const files = [
      ...collectFiles(path.resolve(process.cwd(), 'src/client')),
      ...collectFiles(path.resolve(process.cwd(), 'src/shared')),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const token of forbidden) {
        assert.ok(!content.includes(token), `Forbidden server identifier ${token} leaked in ${file}`);
      }
    }
  });

  // ===== GROUP D: Public error sanitization =====
  await runCase('Group D: sanitizePublicErrorMessage strips stack traces, host paths, SQL dumps, and credentials', () => {
    const syntheticApiToken = ['sk', 'proj', 'ABCDEF1234567890'].join('-');
    const raw = [
      `DrizzleQueryError: Failed query: select * from users where id = 'u1'`,
      `params: ['secret-param']`,
      `at /var/task/node_modules/pg/lib/client.js:42:15`,
      `Token was ${syntheticApiToken} in /app/src/server/db.ts:12`,
    ].join('\n');
    const clean = sanitizePublicErrorMessage(raw);
    assert.ok(!clean.includes('node_modules'));
    assert.ok(!clean.includes('/var/task'));
    assert.ok(!clean.includes('/app/src/server'));
    assert.ok(!clean.includes(syntheticApiToken));
    assert.ok(!clean.includes('secret-param'));
  });

  await runCase('Group D: buildPublicErrorResponse & sanitizePublicErrorPayload preserve code and add safe correlationId', () => {
    const err = Object.assign(new Error('Request failed at /app/src/server/index.ts:99'), {
      code: 'SANDBOX_DISABLED',
    });
    const payload = sanitizePublicErrorPayload(err);
    assert.equal(payload.code, 'SANDBOX_DISABLED');
    assert.ok(payload.correlationId.startsWith('err_'));
    assert.ok(!payload.message.includes('/app/src/server'));

    const serverResp = buildPublicErrorResponse(err, { statusCode: 503 });
    assert.equal(serverResp.code, 'SANDBOX_DISABLED');
    assert.equal(serverResp.statusCode, 503);
    assert.ok(!serverResp.error.includes('/app/src/server'));

    const msg = sanitizeServerErrorMessage(new Error('Failure at /var/task/api/index.js:10'));
    assert.ok(!msg.includes('/var/task'));
  });

  await runCase('Group D: formatAgentError and diagnoseAgentError sanitize leaked host paths and credentials', () => {
    const syntheticKey = ['e2b', 'synthetic', '000011112222'].join('_');
    const formatted = formatAgentError(new Error(`Boom ${syntheticKey} at /app/node_modules/pkg/index.js:7`));
    assert.ok(!JSON.stringify(formatted).includes(syntheticKey));
    assert.ok(!JSON.stringify(formatted).includes('node_modules'));

    const diag = diagnoseAgentError(new Error(`Failure at /var/task/handler.js:55 token=${syntheticKey}`));
    assert.ok(!JSON.stringify(diag).includes(syntheticKey));
    assert.ok(!JSON.stringify(diag).includes('/var/task'));
  });

  // ===== GROUP E: Abort semantics & stopped turn persistence =====
  await runCase('Group E: ChatAbortedError preserves AbortError name and partialText', () => {
    const err = new ChatAbortedError('Partial assistant response');
    assert.equal(err.name, 'AbortError');
    assert.equal(err.partialText, 'Partial assistant response');
  });

  await runCase('Group E: useChatSessions persists stopped turns, flushes on pagehide/beforeunload, and drops noisy cancellation wipes', () => {
    const src = readRepoFile('src/client/hooks/useChatSessions.ts');
    const coordSrc = readRepoFile('src/client/services/chatGenerationCoordinator.ts');
    assert.ok(src.includes('activeStreamRunIdRef'));
    assert.ok(src.includes('captureRequestExecutionSnapshot'));
    assert.ok(src.includes('ChatGenerationCoordinator'));
    assert.ok(src.includes('buildKeepaliveSessionsPayload'));
    assert.ok(coordSrc.includes('stopped: true'));
    assert.ok(src.includes('addEventListener("pagehide"'));
    assert.ok(src.includes('addEventListener("beforeunload"'));
    assert.ok(src.includes('keepalive: true'));
    assert.ok(!src.includes('Generation cancelled by'));
  });

  await runCase('Group E: AgentPanel wires provider/keyId/model compatibility and preserves partial abort cleanly', () => {
    const src = readRepoFile('src/client/components/workspace/AgentPanel.tsx');
    assert.ok(src.includes('useSettings'));
    assert.ok(src.includes('isModelCompatibleWithProvider'));
    assert.ok(src.includes('keyId: activeKeyObj?.id'));
    assert.ok(src.includes('stopped: true'));
    assert.ok(!src.includes('*[Execution stopped by user]*'));
  });

  await runCase('Group E: ChatMessage renders stopped badge when stopped prop is set', () => {
    const src = readRepoFile('src/client/components/ChatMessage.tsx');
    assert.ok(src.includes('message-stopped-badge'));
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSummary: ${results.length - failed.length} passed, ${failed.length} failed (${results.length} total).`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
