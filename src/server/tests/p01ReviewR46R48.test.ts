import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  classifyVerifiedPricing as sharedClassifyPricing,
  parseNumericPrice as sharedParseNumericPrice,
  parsePricingField,
  type ModelPricingMetadata,
  type PricingClassification,
  type PricingOperation,
} from '../../shared/pricingPolicy.js';
import {
  buildNoEligibleFallbackOutcome,
  classifyVerifiedPricing as serverClassifyPricing,
  normalizeCanonicalModelKey,
  resolveEligibleFallbackCandidates,
  resolveKeyModelAuthorization,
} from '../services/routing/fallbackEligibility.js';
import {
  getPricingClassification as clientClassifyPricing,
  isModelCompatibleWithProvider as clientIsModelCompatible,
  parseNumericPrice as clientParseNumericPrice,
} from '../../client/services/modelSelectionPolicy.js';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const FREE_PRICING: ModelPricingMetadata = { prompt: '0', completion: '0', request: '0' };
const PAID_PRICING: ModelPricingMetadata = { prompt: '0.001', completion: '0.002', request: '0' };

const verifySkillRegistryModPath = pathToFileURL(
  path.resolve(process.cwd(), 'scripts/verify-skill-registry.mjs'),
).href;

const verifyBuildSecurityModPath = pathToFileURL(
  path.resolve(process.cwd(), 'scripts/verify-build-security.mjs'),
).href;

function createTempWorkspace(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileRel(root: string, rel: string, content: string): string {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf-8');
  return full;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(Buffer.from(content, 'utf-8')).digest('hex');
}

function createValidRegistryFixture(root: string) {
  const skillBody = '---\nname: sample-skill\ndescription: test fixture\n---\n# Sample\n';
  writeFileRel(root, 'agents/skills/sample-skill/SKILL.md', skillBody);
  writeFileRel(root, 'agents/skills/sample-skill/LICENSE', 'MIT License\n');
  const routing = [
    '# Routing',
    '| Task Category | Primary Skill IDs | Supporting Files | Routing Rule |',
    '|---|---|---|---|',
    '| **1. Test** | `sample-skill` | `SKILL.md` | Use it. |',
  ].join('\n');
  writeFileRel(root, 'docs/engineering/skills/skill-routing.md', routing);
  const registry = {
    schemaVersion: '1.0.0',
    project: 'TestProject',
    skills: [
      {
        id: 'sample-skill',
        name: 'Sample Skill',
        status: 'vendored-reviewed',
        sourceRepository: 'https://github.com/example/skills',
        sourcePath: 'skills/sample-skill/SKILL.md',
        pinnedCommit: '0'.repeat(40),
        license: 'MIT',
        licensePath: 'agents/skills/sample-skill/LICENSE',
        localPath: 'agents/skills/sample-skill/SKILL.md',
        sha256: sha256Hex(skillBody),
        reviewedAt: '2026-12-18',
        triggers: ['unit test'],
        safetyNotes: 'fixture',
      },
    ],
  };
  writeFileRel(root, 'docs/engineering/skills/skill-registry.json', JSON.stringify(registry, null, 2));
  return { registry, skillBody, routing };
}

const tests: TestCase[] = [
  // ================= R46: Disabled-Model Fallback & Auth Scope =================
  {
    name: 'R46.1: All-disabled allowlist fails closed (never becomes unrestricted)',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-3.8-pro',
        candidateModels: ['gemini-3.8-flash'],
        allowedKeyModels: ['OFF:gemini-3.8-flash'],
        catalogEntries: [{ id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING }],
      });
      assert.equal(res.keyAuthorizationMode, 'allowlist');
      assert.equal(res.hasEligibleFallback, false);
      assert.deepEqual(res.eligibleCandidates, []);
      assert.equal(res.rejectedCandidates[0]?.reasonCode, 'REJECTED_MODEL_DISABLED');
      const outcome = buildNoEligibleFallbackOutcome(res, 'rate limit');
      assert.equal(outcome.code, 'NO_ELIGIBLE_FALLBACK');
      assert.equal(outcome.statusCode, 503);
      assert.ok(outcome.rejectedReasons.includes('REJECTED_MODEL_DISABLED'));
    },
  },
  {
    name: 'R46.2: Case-insensitive OFF: prefix and mixed enabled/disabled allowlist',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-3.5-flash',
        candidateModels: ['gemini-3.8-flash', 'gemini-3.8-pro', 'gemini-2.5-flash'],
        allowedKeyModels: ['off:gemini-3.8-flash', 'Off:gemini-2.5-flash', 'gemini-3.8-pro'],
        catalogEntries: [
          { id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING },
          { id: 'gemini-3.8-pro', provider: 'google', pricing: FREE_PRICING },
          { id: 'gemini-2.5-flash', provider: 'google', pricing: FREE_PRICING },
        ],
      });
      assert.deepEqual(
        res.eligibleCandidates.map((c) => c.modelId),
        ['gemini-3.8-pro'],
      );
      const disabledIds = res.rejectedCandidates
        .filter((r) => r.reasonCode === 'REJECTED_MODEL_DISABLED')
        .map((r) => r.modelId)
        .sort();
      assert.deepEqual(disabledIds, ['gemini-2.5-flash', 'gemini-3.8-flash']);
    },
  },
  {
    name: 'R46.3: Deny-wins on contradictory and normalized duplicate allowlist entries',
    run: () => {
      const orders: string[][] = [
        ['gemini-3.8-flash', 'OFF:gemini-3.8-flash'],
        ['OFF:gemini-3.8-flash', 'gemini-3.8-flash'],
        ['models/GEMINI-3.8-FLASH', 'off:gemini-3.8-flash'],
        ['gemini-3.8-flash', 'OFF:models/gemini-3.8-flash'],
      ];
      for (const allowed of orders) {
        const res = resolveEligibleFallbackCandidates({
          provider: 'google',
          requestedModel: 'gemini-3.8-pro',
          candidateModels: ['gemini-3.8-flash', 'models/gemini-3.8-flash'],
          allowedKeyModels: allowed,
          catalogEntries: [{ id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING }],
        });
        assert.equal(normalizeCanonicalModelKey('models/GEMINI-3.8-FLASH'), 'gemini-3.8-flash');
        assert.equal(res.hasEligibleFallback, false, `Expected deny-wins for ${JSON.stringify(allowed)}`);
        assert.equal(res.rejectedCandidates[0]?.reasonCode, 'REJECTED_MODEL_DISABLED');
      }
    },
  },
  {
    name: 'R46.4: Explicitly empty array [] is an allowlist blocking all candidates (not unrestricted)',
    run: () => {
      const viaLegacy = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-3.8-pro',
        candidateModels: ['gemini-3.8-flash'],
        allowedKeyModels: [],
        catalogEntries: [{ id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING }],
      });
      assert.equal(viaLegacy.keyAuthorizationMode, 'allowlist');
      assert.equal(viaLegacy.hasEligibleFallback, false);
      assert.equal(viaLegacy.rejectedCandidates[0]?.reasonCode, 'REJECTED_KEY_SCOPE');

      const viaExplicit = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-3.8-pro',
        candidateModels: ['gemini-3.8-flash'],
        keyAuthorization: { mode: 'allowlist', models: [] },
        catalogEntries: [{ id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING }],
      });
      assert.equal(viaExplicit.keyAuthorizationMode, 'allowlist');
      assert.equal(viaExplicit.hasEligibleFallback, false);
      assert.equal(viaExplicit.rejectedCandidates[0]?.reasonCode, 'REJECTED_KEY_SCOPE');
    },
  },
  {
    name: 'R46.5: resolveKeyModelAuthorization distinguishes unrestricted, allowlist, and unavailable metadata',
    run: () => {
      assert.deepEqual(
        resolveKeyModelAuthorization({ requestedKeyId: undefined, dbAvailable: false }),
        { mode: 'unrestricted' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({ requestedKeyId: 'k1', dbAvailable: false }),
        { mode: 'unavailable' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({ requestedKeyId: 'k1', dbAvailable: true, dbLookupFailed: true }),
        { mode: 'unavailable' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({ requestedKeyId: 'k1', dbAvailable: true, ownedKey: null }),
        { mode: 'unavailable' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({
          requestedKeyId: 'k1',
          dbAvailable: true,
          callerUserId: 'u1',
          ownedKey: { userId: 'u2', models: ['gemini-3.8-flash'] },
        }),
        { mode: 'unavailable' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({
          requestedKeyId: 'k1',
          dbAvailable: true,
          callerUserId: 'u1',
          ownedKey: { userId: 'u1', models: null },
        }),
        { mode: 'unrestricted' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({
          requestedKeyId: 'k1',
          dbAvailable: true,
          callerUserId: 'u1',
          ownedKey: { userId: 'u1', models: [] },
        }),
        { mode: 'allowlist', models: [] },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({
          requestedKeyId: 'k1',
          dbAvailable: true,
          callerUserId: 'u1',
          ownedKey: { userId: 'u1', models: ['OFF:gemini-3.8-flash'] },
        }),
        { mode: 'allowlist', models: ['OFF:gemini-3.8-flash'] },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({
          requestedKeyId: 'k1',
          dbAvailable: true,
          callerUserId: 'u1',
          ownedKey: { userId: 'u1', models: 'corrupted' },
        }),
        { mode: 'unavailable' },
      );
    },
  },
  {
    name: 'R46.6: Unavailable key metadata fails closed even under hybrid and allow_paid policies',
    run: () => {
      for (const costPolicy of ['strict_free_only', 'hybrid', 'allow_paid']) {
        const res = resolveEligibleFallbackCandidates({
          provider: 'google',
          requestedModel: 'gemini-3.8-pro',
          candidateModels: ['gemini-3.8-flash'],
          costPolicy,
          keyAuthorization: { mode: 'unavailable' },
          catalogEntries: [{ id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING }],
          verifiedFreeQuotaModels: ['gemini-3.8-flash'],
        });
        assert.equal(res.keyAuthorizationMode, 'unavailable');
        assert.equal(res.hasEligibleFallback, false);
        assert.equal(res.rejectedCandidates[0]?.reasonCode, 'REJECTED_AUTH_METADATA_UNAVAILABLE');
      }
    },
  },
  {
    name: 'R46.7: Hybrid and strict_free_only preserve allowlist and provider boundaries',
    run: () => {
      const hybridRes = resolveEligibleFallbackCandidates({
        provider: 'openrouter',
        requestedModel: 'hybrid',
        candidateModels: ['google/gemini-2.0-flash', 'openai/gpt-4o-mini', 'gemini-3.8-flash'],
        keyAuthorization: {
          mode: 'allowlist',
          models: ['google/gemini-2.0-flash', 'OFF:openai/gpt-4o-mini'],
        },
        catalogEntries: [
          { id: 'google/gemini-2.0-flash', provider: 'openrouter', pricing: PAID_PRICING },
          { id: 'openai/gpt-4o-mini', provider: 'openrouter', pricing: FREE_PRICING },
          { id: 'gemini-3.8-flash', provider: 'google', pricing: FREE_PRICING },
        ],
      });
      assert.deepEqual(
        hybridRes.eligibleCandidates.map((c) => c.modelId),
        ['google/gemini-2.0-flash'],
      );
      const strictRes = resolveEligibleFallbackCandidates({
        provider: 'openrouter',
        requestedModel: 'google/gemini-2.0-flash-exp:free',
        candidateModels: ['google/gemini-2.0-flash', 'openai/gpt-4o-mini'],
        keyAuthorization: {
          mode: 'allowlist',
          models: ['google/gemini-2.0-flash', 'openai/gpt-4o-mini'],
        },
        catalogEntries: [
          { id: 'google/gemini-2.0-flash', provider: 'openrouter', pricing: PAID_PRICING },
          { id: 'openai/gpt-4o-mini', provider: 'openrouter', pricing: FREE_PRICING },
        ],
      });
      assert.deepEqual(
        strictRes.eligibleCandidates.map((c) => c.modelId),
        ['openai/gpt-4o-mini'],
      );
      assert.equal(strictRes.rejectedCandidates[0]?.reasonCode, 'REJECTED_PAID_UNDER_FREE_ONLY');
    },
  },
  {
    name: 'R46.8: Callers (ChatController, AgentIntegrationService, client policy) enforce explicit authorization',
    run: () => {
      const chatCtrl = fs.readFileSync(
        path.resolve(process.cwd(), 'src/server/controllers/ChatController.ts'),
        'utf-8',
      );
      assert.match(chatCtrl, /resolveKeyModelAuthorization\(/);
      assert.match(chatCtrl, /keyAuthorization\s*(?:,|:\s*keyAuthorization)/);
      assert.doesNotMatch(chatCtrl, /authorizedKeyModels\.length\s*>\s*0\s*\?\s*authorizedKeyModels\s*:\s*undefined/);

      const agentSvc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf-8',
      );
      assert.match(agentSvc, /resolveKeyModelAuthorization\(/);
      assert.match(agentSvc, /keyAuthorization/);

      // Client modelSelectionPolicy parity: OFF: deny-wins & empty allowlist
      assert.equal(
        clientIsModelCompatible('gemini-3.8-flash', 'google', ['OFF:gemini-3.8-flash']),
        false,
      );
      assert.equal(
        clientIsModelCompatible('gemini-3.8-flash', 'google', ['gemini-3.8-flash', 'off:gemini-3.8-flash']),
        false,
      );
      assert.equal(
        clientIsModelCompatible('gemini-3.8-flash', 'google', ['models/gemini-3.8-flash', 'OFF:GEMINI-3.8-FLASH']),
        false,
      );
      assert.equal(clientIsModelCompatible('gemini-3.8-flash', 'google', []), false);
      assert.equal(clientIsModelCompatible('gemini-3.8-flash', 'google', ['gemini-3.8-flash']), true);
      assert.equal(clientIsModelCompatible('gemini-3.8-flash', 'google', undefined), true);
    },
  },

  // ================= R47: Strict Pricing Validation (Shared + Server + Client Parity) =================
  {
    name: 'R47.1: Table-driven pricing matrix matches across shared, server, and client classifiers',
    run: () => {
      const cases: Array<{ label: string; pricing: ModelPricingMetadata | null | undefined; expected: PricingClassification }> = [
        { label: 'numeric zero', pricing: { prompt: 0, completion: 0, request: 0 }, expected: 'free' },
        { label: 'string zero', pricing: { prompt: '0', completion: '0.0', request: '0e0' }, expected: 'free' },
        { label: 'request omitted', pricing: { prompt: 0, completion: 0 }, expected: 'free' },
        { label: 'request undefined', pricing: { prompt: 0, completion: 0, request: undefined }, expected: 'free' },
        { label: 'whitespace padded zero', pricing: { prompt: ' 0 ', completion: ' 0.00 ' }, expected: 'free' },
        { label: 'positive prompt', pricing: { prompt: 0.001, completion: 0 }, expected: 'paid' },
        { label: 'positive request', pricing: { prompt: '0', completion: '0', request: '0.001' }, expected: 'paid' },
        { label: 'positive scientific', pricing: { prompt: '1e-6', completion: 0 }, expected: 'paid' },
        { label: 'positive optional web_search', pricing: { prompt: 0, completion: 0, web_search: '0.01' }, expected: 'paid' },
        { label: 'invalid request string', pricing: { prompt: 0, completion: 0, request: 'invalid' }, expected: 'unknown' },
        { label: 'negative request number', pricing: { prompt: 0, completion: 0, request: -1 }, expected: 'unknown' },
        { label: 'negative request string', pricing: { prompt: 0, completion: 0, request: '-0.001' }, expected: 'unknown' },
        { label: 'empty request string', pricing: { prompt: 0, completion: 0, request: '' }, expected: 'unknown' },
        { label: 'whitespace request string', pricing: { prompt: 0, completion: 0, request: '   ' }, expected: 'unknown' },
        { label: 'null request', pricing: { prompt: 0, completion: 0, request: null }, expected: 'unknown' },
        { label: 'boolean true request', pricing: { prompt: 0, completion: 0, request: true }, expected: 'unknown' },
        { label: 'boolean false request', pricing: { prompt: 0, completion: 0, request: false }, expected: 'unknown' },
        { label: 'NaN request', pricing: { prompt: 0, completion: 0, request: Number.NaN }, expected: 'unknown' },
        { label: 'Infinity request', pricing: { prompt: 0, completion: 0, request: Number.POSITIVE_INFINITY }, expected: 'unknown' },
        { label: '-Infinity request', pricing: { prompt: 0, completion: 0, request: Number.NEGATIVE_INFINITY }, expected: 'unknown' },
        { label: 'object request', pricing: { prompt: 0, completion: 0, request: {} }, expected: 'unknown' },
        { label: 'array request', pricing: { prompt: 0, completion: 0, request: [0] }, expected: 'unknown' },
        { label: 'hex string request', pricing: { prompt: 0, completion: 0, request: '0x10' }, expected: 'unknown' },
        { label: 'unit suffix request', pricing: { prompt: 0, completion: 0, request: '0usd' }, expected: 'unknown' },
        { label: 'double dot request', pricing: { prompt: 0, completion: 0, request: '1..0' }, expected: 'unknown' },
        { label: 'negative prompt', pricing: { prompt: -0.01, completion: 0 }, expected: 'unknown' },
        { label: 'malformed completion', pricing: { prompt: 0, completion: 'free' }, expected: 'unknown' },
        { label: 'missing completion', pricing: { prompt: 0 }, expected: 'unknown' },
        { label: 'missing prompt', pricing: { completion: 0 }, expected: 'unknown' },
        { label: 'empty object', pricing: {}, expected: 'unknown' },
        { label: 'null pricing', pricing: null, expected: 'unknown' },
        { label: 'undefined pricing', pricing: undefined, expected: 'unknown' },
        { label: 'mixed positive + malformed', pricing: { prompt: 0.01, completion: 'bad' }, expected: 'unknown' },
        { label: 'non-applicable image/audio ignored for text', pricing: { prompt: 0, completion: 0, image: 'invalid', audio: -5 }, expected: 'free' },
      ];

      for (const tc of cases) {
        const shared = sharedClassifyPricing(tc.pricing);
        const server = serverClassifyPricing(tc.pricing);
        const client = clientClassifyPricing(tc.pricing);
        assert.equal(shared, tc.expected, `shared mismatch for [${tc.label}]`);
        assert.equal(server, tc.expected, `server mismatch for [${tc.label}]`);
        assert.equal(client, tc.expected, `client mismatch for [${tc.label}]`);
      }

      assert.equal(sharedParseNumericPrice('0'), 0);
      assert.equal(clientParseNumericPrice('0'), 0);
      assert.equal(sharedParseNumericPrice(-1), null);
      assert.equal(clientParseNumericPrice('invalid'), null);
      assert.equal(parsePricingField({}, 'request').state, 'absent');
      assert.equal(parsePricingField({ request: null }, 'request').state, 'invalid');
      assert.equal(parsePricingField({ request: 0 }, 'request').state, 'valid');
    },
  },
  {
    name: 'R47.2: Operation-specific dimensions evaluated strictly (image / video / audio)',
    run: () => {
      const opCases: Array<{ op: PricingOperation; pricing: ModelPricingMetadata; expected: PricingClassification }> = [
        { op: 'image', pricing: { image: 0 }, expected: 'free' },
        { op: 'image', pricing: { image: '0.04' }, expected: 'paid' },
        { op: 'image', pricing: { image: 'invalid' }, expected: 'unknown' },
        { op: 'image', pricing: { image: 0, request: -1 }, expected: 'unknown' },
        { op: 'image', pricing: { prompt: 0, completion: 0 }, expected: 'unknown' },
        { op: 'video', pricing: { video: 0, audio: 'bad' }, expected: 'free' },
        { op: 'audio', pricing: { audio: '0.002' }, expected: 'paid' },
      ];
      for (const oc of opCases) {
        assert.equal(
          serverClassifyPricing(oc.pricing, { operation: oc.op }),
          oc.expected,
          `op=${oc.op} pricing=${JSON.stringify(oc.pricing)}`,
        );
      }
    },
  },
  {
    name: 'R47.3: Strict free-only fallback rejects malformed pricing unless verified free quota exists',
    run: () => {
      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-3.8-pro',
        candidateModels: ['gemini-3.8-flash', 'gemini-2.5-flash'],
        catalogEntries: [
          { id: 'gemini-3.8-flash', provider: 'google', pricing: { prompt: 0, completion: 0, request: 'invalid' } },
          { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: 0, completion: 0, request: -1 } },
        ],
        verifiedFreeQuotaModels: ['gemini-2.5-flash'],
      });
      assert.deepEqual(
        res.eligibleCandidates.map((c) => ({ id: c.modelId, basis: c.authorizationBasis, pricing: c.pricingClass })),
        [{ id: 'gemini-2.5-flash', basis: 'verified_free_quota', pricing: 'unknown' }],
      );
      assert.equal(res.rejectedCandidates[0]?.modelId, 'gemini-3.8-flash');
      assert.equal(res.rejectedCandidates[0]?.reasonCode, 'REJECTED_UNKNOWN_PRICING');
    },
  },

  // ================= R48: Skill Registry & Build Exclusion Verification =================
  {
    name: 'R48.1: Workspace skill registry passes verification and covers all 9 reviewed skills',
    run: async () => {
      const { verifySkillRegistry } = await import(verifySkillRegistryModPath);
      const res = verifySkillRegistry({ rootDir: process.cwd() });
      assert.equal(res.ok, true, `Expected valid registry, got errors: ${res.errors.join('; ')}`);
      assert.equal(res.skillCount, 9);
    },
  },
  {
    name: 'R48.2: Skill registry verifier passes valid fixture and rejects invalid/malicious fixtures',
    run: async () => {
      const { verifySkillRegistry } = await import(verifySkillRegistryModPath);
      const tmpRoot = createTempWorkspace('devgenie-r48-');
      try {
        // Valid fixture
        const { registry } = createValidRegistryFixture(tmpRoot);
        assert.equal(verifySkillRegistry({ rootDir: tmpRoot }).ok, true);

        // Invalid JSON
        writeFileRel(tmpRoot, 'docs/engineering/skills/skill-registry.json', '{bad json');
        assert.equal(verifySkillRegistry({ rootDir: tmpRoot }).ok, false);

        // Duplicate ID
        const dup = structuredClone(registry);
        dup.skills.push({ ...dup.skills[0] });
        writeFileRel(tmpRoot, 'docs/engineering/skills/skill-registry.json', JSON.stringify(dup));
        assert.ok(verifySkillRegistry({ rootDir: tmpRoot }).errors.some((e: string) => /Duplicate skill id/.test(e)));

        // Path traversal
        const trav = structuredClone(registry);
        trav.skills[0].localPath = '../escape/SKILL.md';
        writeFileRel(tmpRoot, 'docs/engineering/skills/skill-registry.json', JSON.stringify(trav));
        assert.ok(verifySkillRegistry({ rootDir: tmpRoot }).errors.some((e: string) => /unsafe or invalid localPath/.test(e)));

        // Bad commit SHA
        const badCommit = structuredClone(registry);
        badCommit.skills[0].pinnedCommit = 'main';
        writeFileRel(tmpRoot, 'docs/engineering/skills/skill-registry.json', JSON.stringify(badCommit));
        assert.ok(verifySkillRegistry({ rootDir: tmpRoot }).errors.some((e: string) => /40-char lowercase pinnedCommit/.test(e)));

        // Checksum mismatch
        const badHash = structuredClone(registry);
        badHash.skills[0].sha256 = 'a'.repeat(64);
        writeFileRel(tmpRoot, 'docs/engineering/skills/skill-registry.json', JSON.stringify(badHash));
        assert.ok(verifySkillRegistry({ rootDir: tmpRoot }).errors.some((e: string) => /sha256 mismatch/.test(e)));

        // Missing frontmatter
        const noFm = '# No frontmatter\n';
        writeFileRel(tmpRoot, 'agents/skills/sample-skill/SKILL.md', noFm);
        const noFmReg = structuredClone(registry);
        noFmReg.skills[0].sha256 = sha256Hex(noFm);
        writeFileRel(tmpRoot, 'docs/engineering/skills/skill-registry.json', JSON.stringify(noFmReg));
        assert.ok(verifySkillRegistry({ rootDir: tmpRoot }).errors.some((e: string) => /YAML frontmatter/.test(e)));

        // Restore valid skill & break routing ref
        createValidRegistryFixture(tmpRoot);
        writeFileRel(
          tmpRoot,
          'docs/engineering/skills/skill-routing.md',
          '| Task | Primary | Files | Rule |\n|---|---|---|---|\n| **1. Test** | `ghost-skill` | `SKILL.md` | Nope. |\n',
        );
        assert.ok(verifySkillRegistry({ rootDir: tmpRoot }).errors.some((e: string) => /unknown skill id "ghost-skill"/.test(e)));
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R48.3: Build security scanner rejects agents/, AGENTS.md, and docs/brain/ inside dist/',
    run: async () => {
      const { runBuildSecurityScan } = await import(verifyBuildSecurityModPath);
      const tmpRoot = createTempWorkspace('devgenie-r48-dist-');
      try {
        writeFileRel(tmpRoot, 'dist/index.html', '<html></html>');
        writeFileRel(tmpRoot, 'dist/assets/app.js', 'console.log("ok");');
        writeFileRel(tmpRoot, 'dist/.agents/skill-registry.json', '{}');
        writeFileRel(tmpRoot, 'dist/agents/skill-registry.json', '{}');
        writeFileRel(tmpRoot, 'dist/docs/engineering/skills/skill-registry.json', '{}');
        writeFileRel(tmpRoot, 'dist/AGENTS.md', '# instructions');
        writeFileRel(tmpRoot, 'dist/docs/brain/pages/Tasks.md', '# brain');
        writeFileRel(tmpRoot, 'server-build/server.cjs', 'module.exports = {};');
        writeFileRel(tmpRoot, 'server-build/server.cjs.map', '{}');
        writeFileRel(tmpRoot, 'api/index.js', 'export default {};');

        const scan = runBuildSecurityScan({ rootDir: tmpRoot, requireSentinels: false });
        assert.equal(scan.ok, false);
        const flagged = scan.findings.map((f: { path: string }) => f.path.replace(/\\/g, '/'));
        assert.ok(flagged.includes('dist/.agents/skill-registry.json'));
        assert.ok(flagged.includes('dist/agents/skill-registry.json'));
        assert.ok(flagged.includes('dist/docs/engineering/skills/skill-registry.json'));
        assert.ok(flagged.includes('dist/AGENTS.md'));
        assert.ok(flagged.includes('dist/docs/brain/pages/Tasks.md'));
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  },
];

async function main() {
  let passed = 0;
  for (const t of tests) {
    await t.run();
    passed++;
    console.log(`  PASS: ${t.name}`);
  }
  console.log(`\nR46–R48 TARGETED CORRECTIONS & WORKFLOW SUITE PASSED: ${passed}/${tests.length}`);
}

main().catch((err) => {
  console.error('\nR46–R48 SUITE FAILED:', err);
  process.exit(1);
});
