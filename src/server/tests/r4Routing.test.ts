/**
 * R4 Routing, Model Fidelity, Error Classification & Header Validation Suite
 * IDs: ROUTE01–ROUTE25
 */

import assert from 'node:assert/strict';
import {
  DEFAULT_CHAT_MODEL,
  normalizeConfigModel,
  resolveExecutionCandidateModels,
  getThinkingConfigForModel,
} from '../../agent/agent.config.js';
import { sanitizeModel, waitWithAbort } from '../services/agentIntegration/AgentIntegrationService.js';
import { routeIntentLocally } from '../services/routing/intentRouter.js';
import {
  classifyProviderError,
  computeBoundedRetryDelayMs,
  parseRetryAfterMs,
  validateApiKeyHeaderValue,
  normalizeExecutionMode,
  type ProviderErrorCategory,
} from '../../shared/executionModes.js';
import { determineRoutingStrategyDetailed } from '../controllers/utils.js';
import { di } from '../di.js';
import { LLMService } from '../services/llmService.js';

interface TestCase {
  id: string;
  name: string;
  run: () => void | Promise<void>;
}

const tests: TestCase[] = [
  {
    id: 'ROUTE01',
    name: 'sanitizeModel preserves explicit gemini-2.5-flash without rewriting to 3.8',
    run: () => {
      assert.equal(sanitizeModel('gemini-2.5-flash', 'google'), 'gemini-2.5-flash');
      assert.equal(sanitizeModel('google/gemini-2.5-flash', 'google'), 'gemini-2.5-flash');
      assert.equal(sanitizeModel('models/gemini-2.5-flash:free', 'google'), 'gemini-2.5-flash');
      assert.equal(sanitizeModel('gemini-2.5-flash (BETA)', 'google'), 'gemini-2.5-flash');
    },
  },
  {
    id: 'ROUTE02',
    name: 'sanitizeModel preserves explicit gemini-2.5-pro and gemini-2.0-flash exactly',
    run: () => {
      assert.equal(sanitizeModel('gemini-2.5-pro', 'google'), 'gemini-2.5-pro');
      assert.equal(sanitizeModel('gemini-2.0-flash', 'google'), 'gemini-2.0-flash');
      assert.equal(sanitizeModel('gemini-2.0-pro', 'google'), 'gemini-2.0-pro');
      assert.equal(sanitizeModel('gemini-2.0-flash-exp', 'google'), 'gemini-2.0-flash-exp');
    },
  },
  {
    id: 'ROUTE03',
    name: 'normalizeConfigModel matches syntactic-only behavior without family substitution',
    run: () => {
      assert.equal(normalizeConfigModel('gemini-2.5-flash'), 'gemini-2.5-flash');
      assert.equal(normalizeConfigModel('gemini-2.5-pro'), 'gemini-2.5-pro');
      assert.equal(normalizeConfigModel('models/gemini-2.0-flash'), 'gemini-2.0-flash');
      assert.equal(normalizeConfigModel(''), DEFAULT_CHAT_MODEL);
    },
  },
  {
    id: 'ROUTE04',
    name: 'resolveExecutionCandidateModels returns only explicit model unless allowFallback=true',
    run: () => {
      assert.deepEqual(resolveExecutionCandidateModels('gemini-2.5-flash'), ['gemini-2.5-flash']);
      assert.deepEqual(resolveExecutionCandidateModels('gemini-2.5-flash', { allowFallback: false }), ['gemini-2.5-flash']);
      const hybridList = resolveExecutionCandidateModels('hybrid');
      assert.ok(hybridList.length > 1, 'hybrid must include fallback candidates');
      const optedInList = resolveExecutionCandidateModels('gemini-2.5-flash', { allowFallback: true });
      assert.equal(optedInList[0], 'gemini-2.5-flash');
      assert.ok(optedInList.length > 1, 'explicit allowFallback must include fallbacks');
    },
  },
  {
    id: 'ROUTE05',
    name: 'Local router handles EN greeting with 0 remote classifier calls',
    run: () => {
      const r = routeIntentLocally('Hello!', { executionMode: 'AUTO' });
      assert.equal(r.strategy, 'DIRECT_CHAT');
      assert.equal(r.reason, 'greeting_or_smalltalk');
      assert.equal(r.needsRemoteClassifier, false);
    },
  },
  {
    id: 'ROUTE06',
    name: 'Local router handles VI greeting with 0 remote classifier calls',
    run: () => {
      const r = routeIntentLocally('Xin chào bạn', { executionMode: 'AUTO' });
      assert.equal(r.strategy, 'DIRECT_CHAT');
      assert.equal(r.reason, 'greeting_or_smalltalk');
      assert.equal(r.needsRemoteClassifier, false);
    },
  },
  {
    id: 'ROUTE07',
    name: 'Local router handles arithmetic in EN and VI locally',
    run: () => {
      assert.equal(routeIntentLocally('What is 25 * 14?', { executionMode: 'AUTO' }).needsRemoteClassifier, false);
      assert.equal(routeIntentLocally('12 + 30 / 2', { executionMode: 'FAST' }).reason, 'simple_arithmetic');
    },
  },
  {
    id: 'ROUTE08',
    name: 'Local router handles translation and summarization locally (EN+VI)',
    run: () => {
      assert.equal(routeIntentLocally('Translate this paragraph into Vietnamese', { executionMode: 'AUTO' }).reason, 'translation_request');
      assert.equal(routeIntentLocally('Dịch đoạn văn này sang tiếng Anh', { executionMode: 'AUTO' }).reason, 'translation_request');
      assert.equal(routeIntentLocally('Summarize the key points above', { executionMode: 'AUTO' }).reason, 'summarization_request');
      assert.equal(routeIntentLocally('Tóm tắt ngắn gọn nội dung này', { executionMode: 'AUTO' }).reason, 'summarization_request');
    },
  },
  {
    id: 'ROUTE09',
    name: 'Local router handles ordinary explanations and code questions locally',
    run: () => {
      assert.equal(routeIntentLocally('Explain closures in JavaScript', { executionMode: 'AUTO' }).needsRemoteClassifier, false);
      assert.equal(routeIntentLocally('Write a TypeScript debounce function', { executionMode: 'AUTO' }).needsRemoteClassifier, false);
      assert.equal(routeIntentLocally('Giải thích async/await là gì', { executionMode: 'AUTO' }).needsRemoteClassifier, false);
    },
  },
  {
    id: 'ROUTE10',
    name: 'Local router honors /rag and /sandbox slash overrides',
    run: () => {
      const rag = routeIntentLocally('/rag check auth policy', { executionMode: 'FAST' });
      assert.equal(rag.strategy, 'RAG_KNOWLEDGE');
      assert.equal(rag.needsRemoteClassifier, false);
      assert.equal(rag.hasExplicitToolCue, true);
      const sb = routeIntentLocally('/sandbox run unit script', { executionMode: 'FAST' });
      assert.equal(sb.strategy, 'CODE_SANDBOX');
      assert.equal(sb.needsRemoteClassifier, false);
      assert.equal(sb.hasExplicitToolCue, true);
    },
  },
  {
    id: 'ROUTE11',
    name: 'Local router detects explicit KB/memory and repo/GitHub cues (EN+VI)',
    run: () => {
      const kb = routeIntentLocally('According to our internal docs, what is the retry rule?', { executionMode: 'FAST' });
      assert.equal(kb.strategy, 'RAG_KNOWLEDGE');
      assert.equal(kb.hasExplicitToolCue, true);
      const repo = routeIntentLocally('Inspect https://github.com/org/repo and read README.md', { executionMode: 'FAST' });
      assert.equal(repo.strategy, 'DIRECT_CHAT');
      assert.equal(repo.hasExplicitToolCue, true);
      const viKb = routeIntentLocally('Tìm trong bộ nhớ nội bộ của tôi', { executionMode: 'FAST' });
      assert.equal(viKb.strategy, 'RAG_KNOWLEDGE');
    },
  },
  {
    id: 'ROUTE12',
    name: 'FAST mode never marks any prompt for remote classification',
    run: () => {
      const r = routeIntentLocally('Please analyze this project architecture document and check API error traces', {
        executionMode: 'FAST',
      });
      assert.equal(r.needsRemoteClassifier, false);
      assert.equal(r.executionMode, 'FAST');
    },
  },
  {
    id: 'ROUTE13',
    name: 'DEEP mode defaults directly to DIRECT_CHAT without wasting a classifier call',
    run: () => {
      const r = routeIntentLocally('Please analyze this project architecture document and check API error traces', {
        executionMode: 'DEEP',
      });
      assert.equal(r.needsRemoteClassifier, false);
      assert.equal(r.executionMode, 'DEEP');
    },
  },
  {
    id: 'ROUTE14',
    name: 'AUTO mode flags genuinely ambiguous project/doc prompts for bounded remote classification',
    run: () => {
      const r = routeIntentLocally('Please analyze this project architecture document and check API error traces', {
        executionMode: 'AUTO',
      });
      assert.equal(r.needsRemoteClassifier, true);
    },
  },
  {
    id: 'ROUTE15',
    name: 'normalizeExecutionMode defaults unknown values to FAST',
    run: () => {
      assert.equal(normalizeExecutionMode(undefined), 'FAST');
      assert.equal(normalizeExecutionMode('fast'), 'FAST');
      assert.equal(normalizeExecutionMode('AUTO'), 'AUTO');
      assert.equal(normalizeExecutionMode('deep'), 'DEEP');
      assert.equal(normalizeExecutionMode('TURBO_UNKNOWN'), 'FAST');
    },
  },
  {
    id: 'ROUTE16',
    name: 'getThinkingConfigForModel minimizes reasoning overhead in FAST mode',
    run: () => {
      const fast38 = getThinkingConfigForModel('gemini-3.8-flash', undefined, 'FAST');
      assert.equal(fast38?.thinkingLevel, 'MINIMAL');
      const fast25 = getThinkingConfigForModel('gemini-2.5-flash', undefined, 'FAST');
      assert.equal(fast25?.thinkingBudget, 0);
      const fastPro = getThinkingConfigForModel('gemini-3.1-pro-preview', undefined, 'FAST');
      assert.equal(fastPro?.thinkingLevel, 'LOW');
      const explicitHigh = getThinkingConfigForModel('gemini-3.8-flash', 'HIGH', 'FAST');
      assert.equal(explicitHigh?.thinkingLevel, 'HIGH');
    },
  },
  {
    id: 'ROUTE17',
    name: 'determineRoutingStrategyDetailed performs 0 LLM calls for ordinary chat',
    run: async () => {
      let llmCalls = 0;
      const origGetClient = di.llmService.getClient;
      di.llmService.getClient = (() => {
        llmCalls++;
        throw new Error('Should not be called');
      }) as any;
      try {
        const res = await determineRoutingStrategyDetailed(
          'Hello, explain what TypeScript generics are',
          'AIzaFakeValidKey1234567890',
          'google',
          undefined,
          undefined,
          { executionMode: 'AUTO' }
        );
        assert.equal(llmCalls, 0);
        assert.equal(res.classifierCalled, false);
        assert.equal(res.strategy, 'DIRECT_CHAT');
      } finally {
        di.llmService.getClient = origGetClient;
      }
    },
  },
  {
    id: 'ROUTE18',
    name: 'Remote classifier timeout is bounded and makes zero fallback calls',
    run: async () => {
      let calls = 0;
      const origGetClient = di.llmService.getClient;
      di.llmService.getClient = (() => ({
        models: {
          generateContent: async () => {
            calls++;
            await new Promise((r) => setTimeout(r, 3000));
            return { text: 'USE_RAG' };
          },
        },
      })) as any;
      try {
        const t0 = Date.now();
        const res = await determineRoutingStrategyDetailed(
          'Please analyze this project architecture document and check API error traces',
          'AIzaFakeValidKey1234567890',
          'google',
          undefined,
          undefined,
          { executionMode: 'AUTO', timeoutMs: 500, allowRemoteClassifier: true }
        );
        const elapsed = Date.now() - t0;
        assert.equal(calls, 1, 'classifier must never chain fallback models');
        assert.equal(res.strategy, 'DIRECT_CHAT');
        assert.equal(res.classifierCalled, true);
        assert.ok(elapsed < 1500, `expected bounded timeout <1500ms, got ${elapsed}ms`);
      } finally {
        di.llmService.getClient = origGetClient;
      }
    },
  },
  {
    id: 'ROUTE19',
    name: 'Remote classifier error returns DIRECT_CHAT without retry or credential invalidation',
    run: async () => {
      let calls = 0;
      const origGetClient = di.llmService.getClient;
      di.llmService.getClient = (() => ({
        models: {
          generateContent: async () => {
            calls++;
            const err: any = new Error('503 UNAVAILABLE');
            err.status = 503;
            throw err;
          },
        },
      })) as any;
      try {
        const res = await determineRoutingStrategyDetailed(
          'Please analyze this project architecture document and check API error traces',
          'AIzaFakeValidKey1234567890',
          'google',
          undefined,
          undefined,
          { executionMode: 'AUTO', allowRemoteClassifier: true }
        );
        assert.equal(calls, 1);
        assert.equal(res.strategy, 'DIRECT_CHAT');
        assert.equal(res.reason, 'remote_classifier_error');
      } finally {
        di.llmService.getClient = origGetClient;
      }
    },
  },
  {
    id: 'ROUTE20',
    name: 'classifyProviderError covers all 17 R4-05 categories accurately',
    run: () => {
      const cases: Array<[any, any, ProviderErrorCategory]> = [
        [{ status: 401, message: 'API key not valid' }, { source: 'chat' }, 'AUTHENTICATION_ERROR'],
        [{ code: 'INVALID_API_KEY', message: 'ByteString char 8226' }, { source: 'chat' }, 'INVALID_KEY_FORMAT'],
        [{ status: 403, message: 'PERMISSION_DENIED' }, { source: 'chat' }, 'AUTHORIZATION_DENIED'],
        [{ status: 429, message: 'exceeded your current quota' }, { source: 'chat' }, 'PROVIDER_QUOTA_EXCEEDED'],
        [{ status: 429, message: 'Too many requests' }, { source: 'chat' }, 'PROVIDER_RATE_LIMITED'],
        [{ status: 503, message: 'Service unavailable' }, { source: 'chat' }, 'PROVIDER_OVERLOADED'],
        [{ code: 'ETIMEDOUT', message: 'Headers timeout' }, { source: 'chat' }, 'PROVIDER_TIMEOUT'],
        [{ status: 404, message: 'model not found' }, { source: 'chat', model: 'gemini-x' }, 'MODEL_UNAVAILABLE'],
        [{ status: 400, message: 'unsupported model' }, { source: 'chat', model: 'gemini-x' }, 'UNSUPPORTED_MODEL'],
        [{ status: 400, message: 'context length exceeded' }, { source: 'chat' }, 'CONTEXT_LIMIT_EXCEEDED'],
        [{ message: 'malformed invalid json response' }, { source: 'chat' }, 'MALFORMED_PROVIDER_RESPONSE'],
        [{ message: 'SandboxExecutionError boom' }, { source: 'tool' }, 'TOOL_FAILURE'],
        [{ code: '55P03', message: 'lock timeout' }, { source: 'database' }, 'DATABASE_FAILURE'],
        [{ code: 'ECONNRESET', message: 'socket hang up' }, { source: 'chat' }, 'NETWORK_INTERRUPTION'],
        [{ name: 'AbortError', message: 'Request aborted' }, { source: 'chat', aborted: true }, 'CLIENT_CANCELLED'],
        [{ code: 'NO_ELIGIBLE_FALLBACK', message: 'No eligible fallback' }, { source: 'chat' }, 'NO_ELIGIBLE_FALLBACK'],
        [{ message: 'completely novel failure' }, { source: 'chat' }, 'UNKNOWN_ERROR'],
      ];
      const seen = new Set<ProviderErrorCategory>();
      for (const [err, opts, expected] of cases) {
        const res = classifyProviderError(err, opts);
        assert.equal(res.category, expected);
        seen.add(res.category);
      }
      assert.equal(seen.size, 17);
    },
  },
  {
    id: 'ROUTE21',
    name: '429, 503, timeout, model, DB, and classifier errors NEVER invalidate credentials',
    run: () => {
      assert.equal(classifyProviderError({ status: 429, message: 'rate limit' }).invalidatesCredential, false);
      assert.equal(classifyProviderError({ status: 503, message: 'overloaded' }).invalidatesCredential, false);
      assert.equal(classifyProviderError({ status: 504, message: 'timeout' }).invalidatesCredential, false);
      assert.equal(classifyProviderError({ status: 404, message: 'model not found' }).invalidatesCredential, false);
      assert.equal(classifyProviderError({ code: '55P03', message: 'lock timeout' }, { source: 'database' }).invalidatesCredential, false);
      assert.equal(classifyProviderError({ status: 401, message: 'unauthorized' }, { source: 'classifier' }).invalidatesCredential, false);
      assert.equal(classifyProviderError({ status: 401, message: 'unauthorized' }, { source: 'chat' }).invalidatesCredential, true);
    },
  },
  {
    id: 'ROUTE22',
    name: 'Retry-After parsing and bounded backoff clamp properly',
    run: () => {
      assert.equal(parseRetryAfterMs('2'), 2000);
      assert.equal(parseRetryAfterMs('999'), 8000);
      assert.equal(parseRetryAfterMs('0'), 250);
      const bounded = computeBoundedRetryDelayMs(0, 50000);
      assert.ok(bounded <= 8000);
      const normal = computeBoundedRetryDelayMs(0, undefined, 0.5);
      assert.ok(normal >= 250 && normal <= 3000);
    },
  },
  {
    id: 'ROUTE23',
    name: 'waitWithAbort resolves false immediately when aborted',
    run: async () => {
      const ctrl = new AbortController();
      const t0 = Date.now();
      setTimeout(() => ctrl.abort(), 30);
      const completed = await waitWithAbort(5000, ctrl.signal);
      const elapsed = Date.now() - t0;
      assert.equal(completed, false);
      assert.ok(elapsed < 500, `expected immediate abort, got ${elapsed}ms`);
    },
  },
  {
    id: 'ROUTE24',
    name: 'validateApiKeyHeaderValue rejects masked, control chars, newlines, and non-Latin1',
    run: () => {
      assert.equal(validateApiKeyHeaderValue('AIzaSyFakeTestKey_12345').valid, true);
      assert.equal(validateApiKeyHeaderValue('').valid, false);
      assert.equal(validateApiKeyHeaderValue('••••••••••••').valid, false);
      assert.equal(validateApiKeyHeaderValue('****').valid, false);
      assert.equal(validateApiKeyHeaderValue('sk-abc\r\nX-Injected: 1').valid, false);
      assert.equal(validateApiKeyHeaderValue('sk-abc\n').valid, false);
      assert.equal(validateApiKeyHeaderValue('sk-abc\x00def').valid, false);
      assert.equal(validateApiKeyHeaderValue('sk-abc\x7fdef').valid, false);
      assert.equal(validateApiKeyHeaderValue('sk-abc•def').valid, false);
    },
  },
  {
    id: 'ROUTE25',
    name: 'LLMService.getClient rejects masked/control-char/non-Latin1 keys with INVALID_API_KEY (400)',
    run: () => {
      const svc = new LLMService();
      for (const badKey of ['••••••••••••', '****', 'AIza\r\nEvil', 'AIza\x00Key', 'AIza•Key']) {
        assert.throws(
          () => svc.getClient(badKey, undefined, 'google'),
          (err: any) => err?.code === 'INVALID_API_KEY' && err?.statusCode === 400
        );
      }
    },
  },
];

async function main() {
  let passed = 0;
  for (const t of tests) {
    await t.run();
    passed++;
    console.log(`PASS ${t.id}: ${t.name}`);
  }
  console.log(`\nR4 ROUTING SUITE PASSED: ${passed}/${tests.length}`);
}

main().catch((err) => {
  console.error('R4 ROUTING SUITE FAILED:', err);
  process.exit(1);
});
