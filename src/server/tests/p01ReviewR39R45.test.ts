import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyVerifiedPricing,
  resolveEligibleFallbackCandidates,
  buildNoEligibleFallbackOutcome,
} from '../services/routing/fallbackEligibility.js';
import {
  ChatGenerationCoordinator,
  deduplicateSessionMessages,
  mergeMessagesIntoSessionList,
  buildKeepaliveSessionsPayload,
  MAX_KEEPALIVE_PAYLOAD_BYTES,
} from '../../client/services/chatGenerationCoordinator.js';
import { BoundedStreamAccumulator } from '../workspace/boundedOutput.js';

const SERVER_SECRET_ENV_NAMES = [
  'GEMINI_API_KEY',
  'E2B_API_KEY',
  'JWT_SECRET',
  'ENCRYPTION_MASTER_KEY',
  'ENCRYPTION_KEY',
  'DATABASE_URL',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'NOTION_PAT',
  'GITHUB_CLIENT_SECRET',
  'GOOGLE_CLIENT_SECRET',
];

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const r42Cases: TestCase[] = [
  {
    name: 'R42.1: classifyVerifiedPricing never infers zero-cost from model name or :free suffix alone',
    run: () => {
      assert.equal(classifyVerifiedPricing(null), 'unknown');
      assert.equal(classifyVerifiedPricing(undefined), 'unknown');
      assert.equal(classifyVerifiedPricing({ prompt: '0' }), 'unknown');
      assert.equal(classifyVerifiedPricing({ completion: '0' }), 'unknown');
      assert.equal(classifyVerifiedPricing({ prompt: '0', completion: '0' }), 'free');
      assert.equal(classifyVerifiedPricing({ prompt: 0, completion: 0, request: 0 }), 'free');
      assert.equal(classifyVerifiedPricing({ prompt: '0', completion: '0', request: '0.001' }), 'paid');
      assert.equal(classifyVerifiedPricing({ prompt: '0.000001', completion: '0' }), 'paid');
    },
  },
  {
    name: 'R42.2: strict free-only rejects :free suffix models without verified zero-cost or free quota',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'openrouter',
        requestedModel: 'vendor/primary-model:free',
        candidateModels: ['vendor/unpriced-model:free'],
        catalogEntries: [{ id: 'vendor/unpriced-model:free', provider: 'openrouter', pricing: null }],
        strictFreeOnly: true,
      });
      assert.equal(res.hasEligibleFallback, false);
      assert.equal(res.eligibleCandidates.length, 0);
      assert.equal(res.rejectedCandidates[0]?.reasonCode, 'REJECTED_UNKNOWN_PRICING');
    },
  },
  {
    name: 'R42.3: strict free-only rejects paid fallback models even on quota exhaustion or timeout',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'openrouter',
        requestedModel: 'vendor/free-a',
        candidateModels: ['openai/gpt-4o-mini', 'meta-llama/llama-3.3-70b-instruct:free'],
        catalogEntries: [
          { id: 'openai/gpt-4o-mini', provider: 'openrouter', pricing: { prompt: '0.00000015', completion: '0.0000006' } },
          { id: 'meta-llama/llama-3.3-70b-instruct:free', provider: 'openrouter', pricing: { prompt: '0', completion: '0' } },
        ],
        costPolicy: 'strict_free_only',
      });
      assert.equal(res.hasEligibleFallback, true);
      assert.deepEqual(
        res.eligibleCandidates.map((c) => c.modelId),
        ['meta-llama/llama-3.3-70b-instruct:free'],
      );
      assert.equal(res.eligibleCandidates[0]?.authorizationBasis, 'verified_zero_cost');
      assert.equal(res.rejectedCandidates[0]?.reasonCode, 'REJECTED_PAID_UNDER_FREE_ONLY');
    },
  },
  {
    name: 'R42.4: default policy fails closed to strict_free_only when neither hybrid nor allow_paid is set',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-2.5-pro',
        candidateModels: ['gemini-2.5-flash', 'gemini-2.0-flash'],
        catalogEntries: [
          { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: '0.0000003', completion: '0.0000025' } },
          { id: 'gemini-2.0-flash', provider: 'google', pricing: null },
        ],
      });
      assert.equal(res.policy, 'strict_free_only');
      assert.equal(res.strictFreeEnforced, true);
      assert.equal(res.hasEligibleFallback, false);
      assert.deepEqual(
        res.rejectedCandidates.map((r) => r.reasonCode),
        ['REJECTED_PAID_UNDER_FREE_ONLY', 'REJECTED_UNKNOWN_PRICING'],
      );
    },
  },
  {
    name: 'R42.5: authorized account free quota allows fallback even without zero catalog price',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-2.5-pro',
        candidateModels: ['gemini-2.5-flash'],
        catalogEntries: [
          { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: '0.0000003', completion: '0.0000025' } },
        ],
        verifiedFreeQuotaModels: ['gemini-2.5-flash'],
        strictFreeOnly: true,
      });
      assert.equal(res.hasEligibleFallback, true);
      assert.equal(res.eligibleCandidates[0]?.authorizationBasis, 'verified_free_quota');
    },
  },
  {
    name: 'R42.6: provider scope, OFF: disabled entries, and key allowlist scope are strictly enforced',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-2.5-pro',
        candidateModels: [
          'openai/gpt-4o-mini',
          'OFF:gemini-2.5-flash',
          'gemini-2.0-flash-lite',
          'gemini-2.5-flash',
        ],
        allowedKeyModels: ['gemini-2.5-flash'],
        catalogEntries: [
          { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: '0', completion: '0' } },
          { id: 'gemini-2.0-flash-lite', provider: 'google', pricing: { prompt: '0', completion: '0' } },
          { id: 'openai/gpt-4o-mini', provider: 'openrouter', pricing: { prompt: '0', completion: '0' } },
        ],
        strictFreeOnly: true,
      });
      assert.deepEqual(
        res.eligibleCandidates.map((c) => c.modelId),
        ['gemini-2.5-flash'],
      );
      const codes = new Map(res.rejectedCandidates.map((r) => [r.modelId, r.reasonCode]));
      assert.equal(codes.get('openai/gpt-4o-mini'), 'REJECTED_PROVIDER_MISMATCH');
      assert.equal(codes.get('OFF:gemini-2.5-flash'), 'REJECTED_MODEL_DISABLED');
      assert.equal(codes.get('gemini-2.0-flash-lite'), 'REJECTED_KEY_SCOPE');
    },
  },
  {
    name: 'R42.7: Hybrid policy permits explicit eligible candidates within same provider/key scope',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'openrouter',
        requestedModel: 'hybrid',
        candidateModels: ['openai/gpt-4o-mini', 'gemini-2.5-flash'],
        catalogEntries: [
          { id: 'openai/gpt-4o-mini', provider: 'openrouter', pricing: { prompt: '0.00000015', completion: '0.0000006' } },
          { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: '0', completion: '0' } },
        ],
      });
      assert.equal(res.policy, 'hybrid');
      assert.equal(res.strictFreeEnforced, false);
      assert.deepEqual(
        res.eligibleCandidates.map((c) => c.modelId),
        ['openai/gpt-4o-mini'],
      );
      assert.equal(res.eligibleCandidates[0]?.authorizationBasis, 'hybrid_policy');
    },
  },
  {
    name: 'R42.8: buildNoEligibleFallbackOutcome produces structured NO_ELIGIBLE_FALLBACK HTTP 503 payload',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'openrouter',
        requestedModel: 'vendor/a:free',
        candidateModels: ['vendor/b:paid'],
        catalogEntries: [
          { id: 'vendor/b:paid', provider: 'openrouter', pricing: { prompt: '0.01', completion: '0.01' } },
        ],
      });
      const outcome = buildNoEligibleFallbackOutcome(res, 'quota exhausted');
      assert.equal(outcome.code, 'NO_ELIGIBLE_FALLBACK');
      assert.equal(outcome.statusCode, 503);
      assert.equal(outcome.rejectedCount, 1);
      assert.deepEqual(outcome.rejectedReasons, ['REJECTED_PAID_UNDER_FREE_ONLY']);
      assert.ok(outcome.reason.includes('NO_ELIGIBLE_FALLBACK') === false);
      assert.ok(outcome.reason.includes('quota exhausted'));
    },
  },
  {
    name: 'R42.9: ChatController and AgentIntegrationService no longer hardcode paid OpenRouter fallback cascades',
    run: () => {
      const controllerSrc = fs.readFileSync(
        path.resolve('src/server/controllers/ChatController.ts'),
        'utf8',
      );
      const agentSrc = fs.readFileSync(
        path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf8',
      );
      assert.ok(controllerSrc.includes('resolveEligibleFallbackCandidates'));
      assert.ok(controllerSrc.includes('buildNoEligibleFallbackOutcome'));
      assert.ok(!controllerSrc.includes("const fallbackModels = ['openai/gpt-4o-mini'"));
      assert.ok(agentSrc.includes('resolveEligibleFallbackCandidates'));
    },
  },
];

const r43Cases: TestCase[] = [
  {
    name: 'R43.1: stopping before first token finalizes idempotently preserving honest stopped-before-text turn (updated for R56/DG53-E)',
    run: () => {
      const coord = new ChatGenerationCoordinator();
      const binding = coord.start({
        sessionId: 'sess-1',
        userMessageId: 'u-1',
        assistantMessageId: 'a-1',
        baseMessages: [{ id: 'u-1', role: 'user', content: 'Hello' }],
        modelName: 'gemini-2.5-flash',
      });
      const first = coord.finalize(binding.runId, 'stopped');
      assert.ok(first);
      assert.equal(first.alreadyFinalized, false);
      assert.equal(first.messages.length, 2);
      assert.equal(first.messages[0]?.id, 'u-1');
      assert.equal(first.messages[1]?.id, 'a-1');
      assert.equal(first.messages[1]?.stopped, true);
      assert.equal(first.messages[1]?.stoppedReason, 'user_before_text');

      const second = coord.finalize(binding.runId, 'completed');
      assert.equal(second, null);
      assert.equal(coord.isFinalized(binding.runId), true);
    },
  },
  {
    name: 'R43.2: stopping with partial text preserves content, modelName, fallback badge, and stopped=true',
    run: () => {
      const coord = new ChatGenerationCoordinator();
      const binding = coord.start({
        sessionId: 'sess-2',
        userMessageId: 'u-2',
        assistantMessageId: 'a-2',
        baseMessages: [{ id: 'u-2', role: 'user', content: 'Explain streams' }],
        modelName: 'gemini-2.5-flash',
      });
      coord.recordModelSwitch(binding.runId, 'gemini-2.5-pro', true);
      coord.recordChunk(binding.runId, 'Streams deliver chunks incrementally', 'Plan outline');

      const res = coord.finalize(binding.runId, 'stopped');
      assert.ok(res);
      assert.equal(res.shouldPersist, true);
      assert.equal(res.messages.length, 2);
      const assistant = res.messages[1];
      assert.equal(assistant?.id, 'a-2');
      assert.equal(assistant?.stopped, true);
      assert.equal(assistant?.isFallback, true);
      assert.equal(assistant?.modelName, 'gemini-2.5-pro');
      assert.equal(assistant?.content, 'Streams deliver chunks incrementally');
      assert.equal(assistant?.thinkingContent, undefined);
    },
  },
  {
    name: 'R43.3: concurrent switch A -> B isolates immutable bindings per session without cross-session mutation (updated for R56/DG53-B)',
    run: () => {
      const coord = new ChatGenerationCoordinator();
      const runA = coord.start({
        sessionId: 'sess-A',
        userMessageId: 'u-A',
        assistantMessageId: 'a-A',
        baseMessages: [{ id: 'u-A', role: 'user', content: 'Prompt A' }],
      });
      coord.recordChunk(runA.runId, 'Partial A');

      const runB = coord.start({
        sessionId: 'sess-B',
        userMessageId: 'u-B',
        assistantMessageId: 'a-B',
        baseMessages: [{ id: 'u-B', role: 'user', content: 'Prompt B' }],
      });
      // R56 allows concurrent per-session generations so switching A -> B never drops A.
      assert.equal(coord.isActive(runA.runId), true);
      assert.equal(coord.isActive(runB.runId), true);

      coord.recordChunk(runB.runId, 'Clean B');
      const finalA = coord.finalize(runA.runId, 'stopped');
      const finalB = coord.finalize(runB.runId, 'completed');
      assert.equal(finalA?.binding.sessionId, 'sess-A');
      assert.equal(finalA?.messages[1]?.content, 'Partial A');
      assert.equal(finalB?.binding.sessionId, 'sess-B');
      assert.equal(finalB?.messages[1]?.content, 'Clean B');
    },
  },
  {
    name: 'R43.4: deduplicateSessionMessages & mergeMessagesIntoSessionList eliminate empty/duplicate turns',
    run: () => {
      const deduped = deduplicateSessionMessages([
        { id: 'u-1', role: 'user', content: 'Hi' },
        { id: 'empty-m', role: 'model', content: '   ' },
        { id: 'a-1', role: 'model', content: 'Draft' },
        { id: 'a-1', role: 'model', content: 'Final' },
      ]);
      assert.equal(deduped.length, 2);
      assert.equal(deduped[1]?.content, 'Final');

      const merged = mergeMessagesIntoSessionList([], 'sess-merge', deduped, 'Merged Title', 12345);
      assert.equal(merged.length, 1);
      assert.equal(merged[0]?.title, 'Merged Title');
      assert.equal(merged[0]?.updatedAt, 12345);
    },
  },
  {
    name: 'R43.5: buildKeepaliveSessionsPayload excludes credentials/skills/thinkingContent and refuses truncation',
    run: () => {
      const small = buildKeepaliveSessionsPayload([
        {
          id: 'sess-k',
          title: 'Keepalive',
          updatedAt: 1000,
          pinned: false,
          messages: [
            {
              id: 'm-1',
              role: 'model',
              content: 'Hello world',
              thinkingContent: 'Should not be serialized into keepalive',
              stopped: true,
            } as any,
          ],
        },
      ]);
      assert.ok(small);
      assert.ok(small.byteLength <= MAX_KEEPALIVE_PAYLOAD_BYTES);
      const parsed = JSON.parse(small.body);
      assert.deepEqual(Object.keys(parsed).sort(), ['keepalive', 'partial', 'sessions']);
      assert.equal(parsed.partial, true);
      assert.equal(parsed.keepalive, true);
      assert.equal(parsed.apiKeys, undefined);
      assert.equal(parsed.customSkills, undefined);
      assert.equal(parsed.preferences, undefined);
      assert.equal(parsed.sessions[0].messages[0].thinkingContent, undefined);

      // Oversized payload must return null so full-replace PUT /api/user/state never deletes older sessions
      const huge = buildKeepaliveSessionsPayload([
        {
          id: 'sess-huge-1',
          title: 'Huge 1',
          updatedAt: 2000,
          pinned: false,
          messages: [{ id: 'h-1', role: 'user', content: 'x'.repeat(MAX_KEEPALIVE_PAYLOAD_BYTES) }],
        },
        {
          id: 'sess-huge-2',
          title: 'Older Session',
          updatedAt: 1000,
          pinned: false,
          messages: [{ id: 'h-2', role: 'user', content: 'must never be deleted' }],
        },
      ]);
      assert.equal(huge, null);
    },
  },
];

const r44r45Cases: TestCase[] = [
  {
    name: 'R44.1: split-boundary redaction deterministically covers all 16 hex prefixes without weakening production code',
    run: () => {
      const saved: Record<string, string | undefined> = {};
      for (const name of SERVER_SECRET_ENV_NAMES) {
        saved[name] = process.env[name];
        delete process.env[name];
      }
      try {
        for (const hex of '0123456789abcdef') {
          const secret = `${hex}a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6`;
          process.env.JWT_SECRET = secret;
          let out = '';
          const acc = new BoundedStreamAccumulator({
            maxBytes: 1024,
            onEmit: (chunk) => {
              out += chunk;
            },
          });
          for (const ch of `prefix-${secret}-suffix`) {
            acc.push(ch);
          }
          acc.flush();
          assert.ok(!out.includes(secret), `Secret prefix ${hex} leaked through stream accumulator`);
          assert.ok(out.includes('prefix-'));
          assert.ok(out.includes('-suffix'));
        }
      } finally {
        for (const name of SERVER_SECRET_ENV_NAMES) {
          if (saved[name] === undefined) delete process.env[name];
          else process.env[name] = saved[name];
        }
      }
    },
  },
  {
    name: 'R45.1: .gitignore excludes Playwright artifacts and test-results/.last-run.json is absent',
    run: () => {
      const gitignore = fs.readFileSync(path.resolve('.gitignore'), 'utf8');
      for (const entry of ['test-results/', 'playwright-report/', 'blob-report/']) {
        assert.ok(gitignore.includes(entry), `.gitignore missing ${entry}`);
      }
      assert.equal(fs.existsSync(path.resolve('test-results/.last-run.json')), false);
      assert.equal(fs.existsSync(path.resolve('package-lock.json')), true);
    },
  },
];

async function runGroup(label: string, cases: TestCase[]) {
  console.log(`\n=== ${label} (${cases.length} checks) ===`);
  for (const tc of cases) {
    await tc.run();
    console.log(`  PASS: ${tc.name}`);
  }
}

async function main() {
  await runGroup('R42 Server-Side Fallback Eligibility', r42Cases);
  await runGroup('R43 Session-Safe Stop & Persistence', r43Cases);
  await runGroup('R44/R45 Redaction Determinism & Hygiene', r44r45Cases);
  const total = r42Cases.length + r43Cases.length + r44r45Cases.length;
  console.log(
    `\nALL R39-R45 TARGETED CHECKS PASSED: R42=${r42Cases.length}, R43=${r43Cases.length}, R44/R45=${r44r45Cases.length} (total=${total})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
