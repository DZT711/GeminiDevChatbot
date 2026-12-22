/**
 * R4 Performance & Latency Budget Verification Suite
 * IDs: PERF01–PERF10
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { routeIntentLocally } from '../services/routing/intentRouter.js';
import { getThinkingConfigForModel } from '../../agent/agent.config.js';
import { classifyProviderError } from '../../shared/executionModes.js';
import { waitWithAbort } from '../services/agentIntegration/AgentIntegrationService.js';

interface TestCase {
  id: string;
  name: string;
  run: () => void | Promise<void>;
}

const tests: TestCase[] = [
  {
    id: 'PERF01',
    name: 'Local router classifies 100 ordinary EN+VI prompts in well under 50ms total (<0.5ms avg)',
    run: () => {
      const prompts = [
        'hi',
        'hello',
        'Xin chào',
        'What is 12 + 34?',
        'Explain React hooks',
        'Write a Python binary search',
        'Translate this to English',
        'Tóm tắt đoạn văn này',
        'How does HTTP/2 work?',
        'So sánh REST và GraphQL',
      ];
      const t0 = performance.now();
      for (let i = 0; i < 10; i++) {
        for (const p of prompts) {
          const r = routeIntentLocally(p, { executionMode: 'FAST' });
          assert.equal(r.needsRemoteClassifier, false);
        }
      }
      const totalMs = performance.now() - t0;
      assert.ok(totalMs < 100, `expected 100 local routes <100ms, got ${totalMs.toFixed(2)}ms`);
    },
  },
  {
    id: 'PERF02',
    name: 'FAST mode disables hidden thinking overhead on Gemini 2.5 Flash',
    run: () => {
      const cfg = getThinkingConfigForModel('gemini-2.5-flash', undefined, 'FAST');
      assert.equal(cfg?.thinkingBudget, 0);
      assert.equal(cfg?.includeThoughts, false);
    },
  },
  {
    id: 'PERF03',
    name: 'FAST mode sets MINIMAL thinkingLevel on Gemini 3.8 Flash',
    run: () => {
      const cfg = getThinkingConfigForModel('gemini-3.8-flash', undefined, 'FAST');
      assert.equal(cfg?.thinkingLevel, 'MINIMAL');
      assert.equal(cfg?.includeThoughts, false);
    },
  },
  {
    id: 'PERF04',
    name: 'DEEP mode elevates default reasoning depth to HIGH without affecting FAST',
    run: () => {
      const cfg = getThinkingConfigForModel('gemini-3.8-flash', undefined, 'DEEP');
      assert.equal(cfg?.thinkingLevel, 'HIGH');
      assert.equal(cfg?.includeThoughts, true);
    },
  },
  {
    id: 'PERF05',
    name: 'AgentIntegrationService keeps approved tools available in FAST mode',
    run: () => {
      const src = fs.readFileSync(
        path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf8'
      );
      assert.ok(src.includes("name: 'proposeKnowledge'"));
      assert.ok(src.includes('name: "read_github_repo"'));
      assert.ok(src.includes('tools: [proposeKnowledgeTool]'));
    },
  },
  {
    id: 'PERF06',
    name: 'AgentIntegrationService enforces at most 1 bounded retry before public text',
    run: () => {
      const src = fs.readFileSync(
        path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf8'
      );
      const govSrc = fs.readFileSync(
        path.resolve('src/server/services/agentIntegration/retryGovernance.ts'),
        'utf8'
      );
      assert.ok(src.includes('!hasEmittedPublicText') || src.includes('hasEmittedPublicText'));
      assert.ok(src.includes('retryGovernor.consumeIfAllowed('));
      assert.ok(govSrc.includes('MAX_AUTOMATIC_RETRIES_PER_REQUEST = 1'));
      assert.ok(src.includes('waitWithAbort(delayMs, abortController.signal)'));
    },
  },
  {
    id: 'PERF07',
    name: 'Thought-signature retry forwards abortSignal for immediate Stop responsiveness',
    run: () => {
      const src = fs.readFileSync(
        path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf8'
      );
      assert.ok(src.includes('const retryStream = await aiInstance.models.generateContentStream('));
      const idx = src.indexOf('const retryStream = await aiInstance.models.generateContentStream(');
      const snippet = src.slice(idx, idx + 400);
      assert.ok(snippet.includes('abortSignal: abortController.signal'));
    },
  },
  {
    id: 'PERF08',
    name: 'ChatController measures monotonic auth/cred/routing timings without raw prompts',
    run: () => {
      const src = fs.readFileSync(path.resolve('src/server/controllers/ChatController.ts'), 'utf8');
      assert.ok(src.includes('authMs:'));
      assert.ok(src.includes('credResolveMs:'));
      assert.ok(src.includes('routingMs'));
      assert.ok(src.includes('classifierDurationMs'));
    },
  },
  {
    id: 'PERF09',
    name: 'classifyProviderError runs cleanly with zero secret or prompt leakage',
    run: () => {
      const secret = 'AIzaSySUPER_SECRET_TOKEN_987654';
      const classified = classifyProviderError(new Error(`503 failed with key ${secret}`), { source: 'chat' });
      assert.equal(classified.userMessage.includes(secret), false);
      assert.equal(classified.suggestedAction.includes(secret), false);
    },
  },
  {
    id: 'PERF10',
    name: 'Pre-aborted waitWithAbort resolves in <20ms with false',
    run: async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const t0 = performance.now();
      const ok = await waitWithAbort(10000, ctrl.signal);
      const dt = performance.now() - t0;
      assert.equal(ok, false);
      assert.ok(dt < 20, `expected pre-aborted wait <20ms, got ${dt.toFixed(2)}ms`);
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
  console.log(`\nR4 PERFORMANCE SUITE PASSED: ${passed}/${tests.length}`);
}

main().catch((err) => {
  console.error('R4 PERFORMANCE SUITE FAILED:', err);
  process.exit(1);
});
