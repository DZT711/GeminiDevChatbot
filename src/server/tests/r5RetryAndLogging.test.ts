/**
 * R5-02 Unified Retry Governance & R5-03 Sanitized Error Logging Verification Suite.
 *
 * RETRY01–RETRY12: Real invocation-count assertions against AgentIntegrationService and
 * RetryBudgetGovernor + SDK retry disabling (Google retryOptions.attempts === 1, OpenAI maxRetries === 0).
 * LOG01–LOG06: Runtime synthetic sentinel redaction across nested .cause, AggregateError,
 * URL userinfo/query secrets, HTTP header objects, and circular/malformed values.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RetryBudgetGovernor,
  isSideEffectingToolName,
} from '../services/agentIntegration/retryGovernance.js';
import { AgentIntegrationService } from '../services/agentIntegration/AgentIntegrationService.js';
import { AgentExecutionMode } from '../services/agentIntegration/types.js';
import { di } from '../di.js';
import { formatSafeLogError, sanitizePublicErrorMessage } from '../../shared/errorSanitizer.js';
import { sanitizeServerLogEntry } from '../utils/publicError.js';

let passed = 0;
let failed = 0;

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${id} — ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL ${id} — ${name}: ${err?.message || err}`);
  }
}

function createMockRes() {
  const events: Array<{ type: string; data: any }> = [];
  const rawChunks: string[] = [];
  const res: any = {
    writableEnded: false,
    destroyed: false,
    write(chunk: string) {
      rawChunks.push(chunk);
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data: ')) {
          try {
            events.push(JSON.parse(line.slice(6)));
          } catch {
            // ignore non-json
          }
        }
      }
    },
    flush() {},
    end() {
      res.writableEnded = true;
    },
  };
  return { res, events, rawChunks };
}

function makeTextStream(text: string) {
  return (async function* () {
    yield {
      text,
      candidates: [{ content: { parts: [{ text }] } }],
    };
  })();
}

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    prompt: 'Hello R5',
    cleanPrompt: 'Hello R5',
    history: [{ role: 'user', parts: [{ text: 'Hello R5' }] }],
    model: 'gemini-2.5-flash',
    rawModel: 'gemini-2.5-flash',
    activeSkillIds: [],
    useSearch: false,
    thinkingLevel: 0,
    provider: 'google',
    userId: 'user-r5-test',
    apiKey: 'AIzaSyR5SyntheticTestKey0000000000',
    routingStrategy: AgentExecutionMode.DIRECT_CHAT,
    executionMode: 'FAST' as const,
    allowFallback: false,
    requestId: 'req_r5_retry_test',
    ...overrides,
  };
}

async function runWithMockLlm(
  generateStreamImpl: (params: any) => Promise<any>,
  fn: () => Promise<void>,
) {
  const origGetClient = di.llmService.getClient;
  const origGetTypeEnum = di.llmService.getTypeEnum;
  di.llmService.getTypeEnum = () => ({ OBJECT: 'OBJECT', STRING: 'STRING', ARRAY: 'ARRAY' }) as any;
  di.llmService.getClient = () =>
    ({
      models: {
        generateContentStream: generateStreamImpl,
        generateContent: async () => ({ text: '' }),
      },
    }) as any;
  try {
    await fn();
  } finally {
    di.llmService.getClient = origGetClient;
    di.llmService.getTypeEnum = origGetTypeEnum;
  }
}

async function run() {
  // === R5-02: RETRY01–RETRY12 ===
  await check('RETRY01', 'initial attempt succeeds with 1 invocation and 0 retries consumed', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      return makeTextStream('OK');
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 1);
    const meta = events.find((e) => e.type === 'metadata')?.data;
    assert.equal(meta?.retryCount, 0);
    assert.equal(meta?.terminalOutcome, 'completed');
  });

  await check('RETRY02', 'transient 503 retries at most once (2 total invocations) and succeeds', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('503 Service Unavailable');
        err.status = 503;
        throw err;
      }
      return makeTextStream('Recovered after 1 retry');
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 2);
    const meta = events.find((e) => e.type === 'metadata')?.data;
    assert.equal(meta?.retryCount, 1);
    assert.equal(meta?.terminalOutcome, 'completed');
  });

  await check('RETRY03', 'thought_signature error retries once (2 total invocations) and succeeds', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('Invalid thought_signature in history');
        err.status = 400;
        throw err;
      }
      return makeTextStream('Recovered thought signature');
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 2);
    const meta = events.find((e) => e.type === 'metadata')?.data;
    assert.equal(meta?.retryCount, 1);
  });

  await check('RETRY04', '503 retry followed by thought_signature error does NOT trigger a 2nd retry (max 2 total calls)', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('503 overloaded');
        err.status = 503;
        throw err;
      }
      const err: any = new Error('missing thought_signature');
      err.status = 400;
      throw err;
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 2, `Expected exactly 2 provider calls (1 initial + 1 retry), got ${calls}`);
    const meta = events.find((e) => e.type === 'metadata')?.data;
    assert.equal(meta?.retryCount, 1);
    assert.equal(meta?.terminalOutcome, 'failed');
  });

  await check('RETRY05', 'thought_signature retry followed by 503 error does NOT trigger a 2nd retry (max 2 total calls)', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('invalid thought_signature');
        err.status = 400;
        throw err;
      }
      const err: any = new Error('503 service unavailable');
      err.status = 503;
      throw err;
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 2, `Expected exactly 2 provider calls (1 initial + 1 thought-sig retry), got ${calls}`);
    const meta = events.find((e) => e.type === 'metadata')?.data;
    assert.equal(meta?.retryCount, 1);
    assert.equal(meta?.terminalOutcome, 'failed');
  });

  await check('RETRY06', '401 auth error triggers ZERO automatic retries', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      const err: any = new Error('401 API_KEY_INVALID');
      err.status = 401;
      throw err;
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 1);
    assert.equal(events.find((e) => e.type === 'metadata')?.data?.retryCount, 0);
  });

  await check('RETRY07', '429 rate limit error triggers ZERO automatic retries', async () => {
    let calls = 0;
    const { res, events } = createMockRes();
    await runWithMockLlm(async () => {
      calls++;
      const err: any = new Error('429 RESOURCE_EXHAUSTED');
      err.status = 429;
      throw err;
    }, async () => {
      await new AgentIntegrationService().handleRequest(makeRequest(), res);
    });
    assert.equal(calls, 1);
    assert.equal(events.find((e) => e.type === 'metadata')?.data?.retryCount, 0);
  });

  await check('RETRY08', 'retry blocked after public text has been emitted', () => {
    const gov = new RetryBudgetGovernor(1);
    const decision = gov.consumeIfAllowed('transient', 'gemini-2.5-flash', '503', {
      hasEmittedPublicText: true,
      cancelled: false,
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.denialReason, 'public_text_emitted');
    assert.equal(gov.usedRetries, 0);
  });

  await check('RETRY09', 'retry blocked after request cancellation or supersession', () => {
    const gov = new RetryBudgetGovernor(1);
    const decision = gov.consumeIfAllowed('thought_signature', 'gemini-2.5-flash', 'mismatch', {
      hasEmittedPublicText: false,
      cancelled: true,
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.denialReason, 'cancelled');
    assert.equal(gov.usedRetries, 0);
  });

  await check('RETRY10', 'retry blocked after side-effecting tool execution, read-only tools remain allowed', () => {
    assert.equal(isSideEffectingToolName('execute_code'), true);
    assert.equal(isSideEffectingToolName('create_file'), true);
    assert.equal(isSideEffectingToolName('edit_file'), true);
    assert.equal(isSideEffectingToolName('delete_file'), true);
    assert.equal(isSideEffectingToolName('run_command'), true);
    assert.equal(isSideEffectingToolName('proposeKnowledge'), true);
    assert.equal(isSideEffectingToolName('view_file'), false);
    assert.equal(isSideEffectingToolName('list_dir'), false);

    const gov = new RetryBudgetGovernor(1);
    gov.recordSideEffectingTool('view_file');
    assert.equal(gov.hasSideEffectingToolExecuted, false);
    gov.recordSideEffectingTool('edit_file');
    assert.equal(gov.hasSideEffectingToolExecuted, true);
    const blocked = gov.consumeIfAllowed('transient', 'gemini-2.5-flash', '503', {
      hasEmittedPublicText: false,
      cancelled: false,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.denialReason, 'side_effect_executed');
  });

  await check('RETRY11', 'failed retry initialization still consumes the single budget unit', () => {
    const gov = new RetryBudgetGovernor(1);
    const first = gov.consumeIfAllowed('transient', 'gemini-2.5-flash', '503', {
      hasEmittedPublicText: false,
      cancelled: false,
    });
    assert.equal(first.allowed, true);
    assert.equal(gov.usedRetries, 1);
    assert.equal(gov.remainingRetries, 0);
    // Simulate caller throwing during retry setup — second retry must be denied!
    const second = gov.consumeIfAllowed('thought_signature', 'gemini-2.5-flash', 'thought_sig', {
      hasEmittedPublicText: false,
      cancelled: false,
    });
    assert.equal(second.allowed, false);
    assert.equal(second.denialReason, 'budget_exhausted');
  });

  await check('RETRY12', 'provider SDK silent automatic retries are explicitly disabled in llmService.ts', () => {
    const llmSrc = fs.readFileSync(path.join(process.cwd(), 'src/server/services/llmService.ts'), 'utf8');
    assert.match(llmSrc, /maxRetries:\s*0/, 'OpenAI client must set maxRetries: 0');
    assert.match(llmSrc, /retryOptions:\s*\{\s*attempts:\s*1\s*,?\s*\}/, 'GoogleGenAI httpOptions must set retryOptions: { attempts: 1 }');
  });

  // === R5-03: LOG01–LOG06 ===
  await check('LOG01', 'redacts synthetic API keys and Bearer/Basic tokens inside Error messages', () => {
    const sentinelGoogle = 'AIzaSyLOG01SyntheticGoogleSentinel999999';
    const sentinelOpenAi = 'sk-proj-LOG01SyntheticOpenAiSentinel999999';
    const sentinelJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig123456';
    const err = new Error(`Failed with ${sentinelGoogle} and ${sentinelOpenAi} Bearer ${sentinelJwt}`);
    const entry = sanitizeServerLogEntry(err, {
      correlationId: 'req_log01',
      category: 'AUTHENTICATION_ERROR',
      provider: 'google',
      model: 'gemini-2.5-flash',
      httpStatus: 401,
      retryAttempt: 0,
      elapsedMs: 42.5,
      cancelled: false,
      terminalOutcome: 'failed',
    });
    const serialized = JSON.stringify(entry);
    assert.ok(!serialized.includes(sentinelGoogle));
    assert.ok(!serialized.includes(sentinelOpenAi));
    assert.ok(!serialized.includes(sentinelJwt));
    assert.equal(entry.correlationId, 'req_log01');
    assert.equal(entry.category, 'AUTHENTICATION_ERROR');
    assert.equal(entry.httpStatus, 401);
  });

  await check('LOG02', 'redacts URL userinfo and sensitive query params', () => {
    const urlSecret = 'ULTRA_SECRET_QUERY_VALUE_12345';
    const err = new Error(
      `Fetch failed: https://admin:superpass99@api.example.com/v1/stream?key=${urlSecret}&token=tok_secret_999&signature=sig_abc_888&safe=ok`,
    );
    const clean = sanitizePublicErrorMessage(err);
    assert.ok(!clean.includes('superpass99'));
    assert.ok(!clean.includes(urlSecret));
    assert.ok(!clean.includes('tok_secret_999'));
    assert.ok(!clean.includes('sig_abc_888'));
    assert.ok(clean.includes('safe=ok'));
  });

  await check('LOG03', 'redacts nested .cause chains and preserves safe summary', () => {
    const rootSecret = 'sk-LOG03NestedCauseSecretValue1234567890';
    const cause = new Error(`Upstream denied x-goog-api-key=${rootSecret}`);
    const top = new Error('Provider stream failed', { cause });
    const entry = formatSafeLogError(top, { category: 'NETWORK_INTERRUPTION', correlationId: 'req_log03' });
    const serialized = JSON.stringify(entry);
    assert.ok(!serialized.includes(rootSecret));
    assert.ok(entry.causeSummary && entry.causeSummary.includes('[REDACTED_SECRET]'));
  });

  await check('LOG04', 'redacts AggregateError child entries without throwing', () => {
    const secretA = 'AIzaSyAggErrSecretA1234567890123';
    const secretB = 'ntn_AggErrSecretB1234567890123456';
    const agg = new AggregateError(
      [new Error(`fail A ${secretA}`), new Error(`fail B ${secretB}`)],
      'Multiple provider failures',
    );
    const entry = formatSafeLogError(agg, { category: 'UNKNOWN_ERROR' });
    const serialized = JSON.stringify(entry);
    assert.ok(!serialized.includes(secretA));
    assert.ok(!serialized.includes(secretB));
    assert.equal(entry.aggregateCount, 2);
  });

  await check('LOG05', 'redacts inline HTTP header secrets (authorization, cookie, set-cookie, x-api-key)', () => {
    const raw =
      'HTTP error {"authorization":"Bearer secret_header_token_123","x-api-key":"my_secret_key_xyz","cookie":"sid=supersecretcookie"}';
    const clean = sanitizePublicErrorMessage(raw);
    assert.ok(!clean.includes('secret_header_token_123'));
    assert.ok(!clean.includes('my_secret_key_xyz'));
    assert.ok(!clean.includes('supersecretcookie'));
  });

  await check('LOG06', 'handles circular objects and malformed non-Error values safely', () => {
    const circ: any = { message: 'Circular failure with password=my_secret_pass' };
    circ.self = circ;
    circ.cause = circ;
    const entry = formatSafeLogError(circ, { category: 'UNKNOWN_ERROR' });
    const serialized = JSON.stringify(entry);
    assert.ok(!serialized.includes('my_secret_pass'));
    assert.ok(entry.message.includes('Circular failure'));

    const nullEntry = formatSafeLogError(null, { category: 'UNKNOWN_ERROR' });
    assert.equal(nullEntry.message, 'Unexpected error.');
    const numEntry = formatSafeLogError(503, { category: 'PROVIDER_OVERLOADED' });
    assert.equal(numEntry.message, '503');
  });

  console.log(`\nR5-02/R5-03 Retry & Logging Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
