import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  classifyVerifiedPricing as sharedClassify,
  parsePricingField,
  type ModelPricingMetadata,
  type PricingClassification,
  type PricingOperation,
} from '../../shared/pricingPolicy.js';
import {
  classifyVerifiedPricing as serverClassify,
  resolveEligibleFallbackCandidates,
  resolveKeyModelAuthorization,
} from '../services/routing/fallbackEligibility.js';
import { getPricingClassification as clientClassify } from '../../client/services/modelSelectionPolicy.js';
import { AgentAdapter } from '../services/agentIntegration/AgentAdapter.js';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const portabilityModPath = pathToFileURL(
  path.resolve(process.cwd(), 'scripts/verify-portability.mjs'),
).href;

const ERRONEOUS_SHA = '5dc9d15f74542ff0b8e456e3a01104a8ef40e2d8';
const VERIFIED_R39_R45_SHA = '5dc9d15f74542ff0b8e456e5b75c9405526e36d0';
const REVIEWED_R46_R48_SHA = '7d462d105a7530e3eb97aeb76e5e198a9dfbaef2';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeRel(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf-8');
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(Buffer.from(content, 'utf-8')).digest('hex');
}

function seedMinimalPortableFixture(root: string) {
  const skillBody = '---\nname: sample-skill\ndescription: fixture\n---\n# Sample\n';
  writeRel(root, 'agents/skills/sample-skill/SKILL.md', skillBody);
  writeRel(root, 'agents/skills/sample-skill/LICENSE', 'MIT License\n');
  writeRel(
    root,
    'docs/engineering/skills/skill-routing.md',
    '| Task | Primary | Files | Rule |\n|---|---|---|---|\n| **1. Test** | `sample-skill` | `SKILL.md` | Use it. |\n',
  );
  writeRel(
    root,
    'docs/engineering/skills/skill-registry.json',
    JSON.stringify(
      {
        schemaVersion: '1.0.0',
        project: 'Fixture',
        skills: [
          {
            id: 'sample-skill',
            name: 'Sample',
            status: 'vendored-reviewed',
            sourceRepository: 'https://github.com/example/skills',
            sourcePath: 'skills/sample-skill/SKILL.md',
            pinnedCommit: '0'.repeat(40),
            license: 'MIT',
            licensePath: 'agents/skills/sample-skill/LICENSE',
            localPath: 'agents/skills/sample-skill/SKILL.md',
            sha256: sha256Hex(skillBody),
            reviewedAt: '2026-12-20',
            triggers: ['test'],
            safetyNotes: 'fixture',
          },
        ],
      },
      null,
      2,
    ),
  );
  writeRel(
    root,
    '.gitignore',
    [
      'node_modules/',
      '.env*',
      '!.env.example',
      '/agents/',
      '/.claude/',
      '.gemini/',
      'test-results/',
      'playwright-report/',
      'blob-report/',
    ].join('\n') + '\n',
  );
  writeRel(root, '.github/workflows/ci.yml', 'steps:\n  - run: npm run verify:skills\n');
  writeRel(root, 'package.json', JSON.stringify({ name: 'fixture', scripts: { 'verify:skills': 'node scripts/verify-skill-registry.mjs' } }));
  writeRel(root, 'scripts/bootstrap-skills.mjs', '// stub\n');
  writeRel(root, 'scripts/verify-skill-registry.mjs', '// stub\n');
  writeRel(root, 'scripts/verify-portability.mjs', '// stub\n');
  for (const core of [
    'AGENTS.md',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'vercel.json',
    'index.html',
    'playwright.config.ts',
    'e2e/postA02Regressions.spec.ts',
    'src/server/tests/agentActivityPersistence.test.ts',
    'src/shared/pricingPolicy.ts',
    'src/server/services/routing/fallbackEligibility.ts',
    'src/client/services/modelSelectionPolicy.ts',
  ]) {
    writeRel(root, core, '// fixture\n');
  }
}

const tests: TestCase[] = [
  // ================= R49: Portable Skill Registry & Unconditional CI =================
  {
    name: 'R49.1: Real workspace .gitignore tracks skill sources and ignores the cache and excludes private files',
    run: async () => {
      const { verifyPortability } = await import(portabilityModPath);
      const res = verifyPortability({ rootDir: process.cwd() });
      assert.equal(res.ok, true, `Expected portability PASS, got: ${res.errors.join('; ')}`);
      assert.equal(res.skillRegistryOk, true);
      assert.equal(res.skillCount, 9);
      const sources = res.requiredExportFiles.filter((p: string) => p.startsWith('docs/engineering/skills/'));
      assert.equal(sources.length, 6);
      assert.equal(res.reproducibleAssets.length, 18);
      for (const asset of res.files) {
        if (asset.category !== 'reproducible-reviewed-asset') continue;
        assert.equal(asset.gitignoreExcluded, true);
        assert.equal(res.requiredExportFiles.includes(asset.path), false);
      }
      for (const priv of res.privateExclusions) {
        assert.equal(priv.ok, true, `Expected private path to remain ignored: ${priv.path}`);
      }
      const ciYml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf-8');
      assert.match(ciYml, /run:\s*npm run verify:skills/);
      assert.match(ciYml, /run:\s*npm run verify:portability/);
      assert.match(ciYml, /run:\s*npm run test:review-r49-r52/);
      assert.doesNotMatch(ciYml, /if\s+\[\s+-f\s+(?:\.?agents|docs\/engineering\/skills)\/skill-registry\.json\s+\]/);
    },
  },
  // ================= R50: Pre-Handoff Portability Verifier =================
  {
    name: 'R50.1: Portability verifier passes valid fixture and honestly discloses snapshot mode',
    run: async () => {
      const { verifyPortability } = await import(portabilityModPath);
      const tmp = makeTmpDir('devgenie-r50-ok-');
      try {
        seedMinimalPortableFixture(tmp);
        const res = verifyPortability({ rootDir: tmp, forceNoGit: true });
        assert.equal(res.ok, true, `Expected ok, got: ${res.errors.join('; ')}`);
        assert.equal(res.mode, 'snapshot-gitignore-fallback');
        assert.equal(res.gitTrackingVerified, false);
        assert.ok(res.files.every((f: { gitTracked: unknown }) => f.gitTracked === 'unverified-no-git-metadata'));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R50.2: Portability verifier fails closed on ignored skill sources, ignored AGENTS.md, missing skill files, leaked .gemini/, and conditional CI skip',
    run: async () => {
      const { verifyPortability } = await import(portabilityModPath);

      // Case A: ignored skill sources
      let tmp = makeTmpDir('devgenie-r50-a-');
      try {
        seedMinimalPortableFixture(tmp);
        writeRel(tmp, '.gitignore', 'node_modules/\n.env*\nagents/\ndocs/engineering/skills/\n/.claude/\n.gemini/\ntest-results/\nplaywright-report/\nblob-report/\n');
        const res = verifyPortability({ rootDir: tmp, forceNoGit: true });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /excluded by \.gitignore.*\bdocs\/engineering\/skills\/skill-registry\.json/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Case B: AGENTS.md ignored
      tmp = makeTmpDir('devgenie-r50-b-');
      try {
        seedMinimalPortableFixture(tmp);
        const gi = fs.readFileSync(path.join(tmp, '.gitignore'), 'utf-8') + '\nAGENTS.md\n';
        writeRel(tmp, '.gitignore', gi);
        const res = verifyPortability({ rootDir: tmp, forceNoGit: true });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /excluded by \.gitignore.*AGENTS\.md/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Case C: missing SKILL.md
      tmp = makeTmpDir('devgenie-r50-c-');
      try {
        seedMinimalPortableFixture(tmp);
        fs.unlinkSync(path.join(tmp, 'agents/skills/sample-skill/SKILL.md'));
        const res = verifyPortability({ rootDir: tmp, forceNoGit: true });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /Missing mandatory file.*\bagents\/skills\/sample-skill\/SKILL\.md/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Case D: .gemini/ no longer ignored
      tmp = makeTmpDir('devgenie-r50-d-');
      try {
        seedMinimalPortableFixture(tmp);
        const gi = fs.readFileSync(path.join(tmp, '.gitignore'), 'utf-8').replace('.gemini/', '# removed');
        writeRel(tmp, '.gitignore', gi);
        const res = verifyPortability({ rootDir: tmp, forceNoGit: true });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /Private\/sensitive path is NOT ignored.*\.gemini\/settings\.json/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Case E: CI conditional skip of verify:skills
      tmp = makeTmpDir('devgenie-r50-e-');
      try {
        seedMinimalPortableFixture(tmp);
        writeRel(tmp, '.github/workflows/ci.yml', 'steps:\n  - run: if [ -f docs/engineering/skills/skill-registry.json ]; then npm run verify:skills; fi\n');
        const res = verifyPortability({ rootDir: tmp, forceNoGit: true });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /conditionally skips verify:skills/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },

  // ================= R51: Strict Pricing Underflow & Caller Provenance =================
  {
    name: 'R51.1: Underflowed positive decimal/scientific prices NEVER classify as free (shared/server/client parity)',
    run: () => {
      const tinyLongDecimal = `0.${'0'.repeat(400)}1`;
      const cases: Array<{ label: string; pricing: ModelPricingMetadata; expected: PricingClassification }> = [
        // Underflow traps (must be 'unknown', NEVER 'free')
        { label: 'request 1e-400', pricing: { prompt: 0, completion: 0, request: '1e-400' }, expected: 'unknown' },
        { label: 'request 1e-9999', pricing: { prompt: 0, completion: 0, request: '1e-9999' }, expected: 'unknown' },
        { label: 'request 1e-324 (below MIN_VALUE)', pricing: { prompt: 0, completion: 0, request: '1e-324' }, expected: 'unknown' },
        { label: 'request 401-digit nonzero decimal', pricing: { prompt: 0, completion: 0, request: tinyLongDecimal }, expected: 'unknown' },
        { label: 'prompt 1e-400', pricing: { prompt: '1e-400', completion: 0 }, expected: 'unknown' },
        { label: 'completion 1e-500', pricing: { prompt: 0, completion: '1e-500' }, expected: 'unknown' },
        { label: 'optional web_search 1e-400', pricing: { prompt: 0, completion: 0, web_search: '1e-400' }, expected: 'unknown' },
        { label: 'positive prompt + underflowed request', pricing: { prompt: 0.01, completion: 0, request: '1e-400' }, expected: 'unknown' },
        { label: 'overflow 1e+400', pricing: { prompt: 0, completion: 0, request: '1e+400' }, expected: 'unknown' },
        // Representable tiny positive (must be 'paid')
        { label: 'request 5e-324 (Number.MIN_VALUE)', pricing: { prompt: 0, completion: 0, request: '5e-324' }, expected: 'paid' },
        { label: 'prompt 1e-12', pricing: { prompt: '1e-12', completion: 0 }, expected: 'paid' },
        // Genuine zero representations (must be 'free')
        { label: 'numeric zero', pricing: { prompt: 0, completion: 0, request: 0 }, expected: 'free' },
        { label: 'string zero', pricing: { prompt: '0', completion: '0.0', request: '0' }, expected: 'free' },
        { label: 'dot zero', pricing: { prompt: '.0', completion: '+0.0', request: '0.000' }, expected: 'free' },
        { label: 'zero mantissa negative exp 0e-400', pricing: { prompt: 0, completion: 0, request: '0e-400' }, expected: 'free' },
        { label: 'zero mantissa positive exp 0.000e+10', pricing: { prompt: 0, completion: 0, request: '0.000e+10' }, expected: 'free' },
        { label: 'zero mantissa huge exp 0e9999', pricing: { prompt: 0, completion: 0, request: '0e9999' }, expected: 'free' },
        // Negative / malformed / non-finite
        { label: 'negative zero string -0', pricing: { prompt: 0, completion: 0, request: '-0' }, expected: 'unknown' },
        { label: 'negative 1e-400', pricing: { prompt: 0, completion: 0, request: '-1e-400' }, expected: 'unknown' },
        { label: 'malformed string', pricing: { prompt: 0, completion: 0, request: '1e-' }, expected: 'unknown' },
        { label: 'NaN', pricing: { prompt: 0, completion: 0, request: Number.NaN }, expected: 'unknown' },
        { label: 'Infinity', pricing: { prompt: 0, completion: 0, request: Number.POSITIVE_INFINITY }, expected: 'unknown' },
      ];

      for (const tc of cases) {
        assert.equal(sharedClassify(tc.pricing), tc.expected, `shared mismatch [${tc.label}]`);
        assert.equal(serverClassify(tc.pricing), tc.expected, `server mismatch [${tc.label}]`);
        assert.equal(clientClassify(tc.pricing), tc.expected, `client mismatch [${tc.label}]`);
      }

      assert.deepEqual(parsePricingField({ request: '1e-400' }, 'request'), { state: 'invalid' });
      assert.deepEqual(parsePricingField({ request: '0e-400' }, 'request'), { state: 'valid', value: 0 });
      assert.deepEqual(parsePricingField({ request: '0.000e+10' }, 'request'), { state: 'valid', value: 0 });
    },
  },
  {
    name: 'R51.2: Underflow rejected across image, audio, video operations and strict-free-only fallback',
    run: () => {
      const opCases: Array<{ op: PricingOperation; pricing: ModelPricingMetadata; expected: PricingClassification }> = [
        { op: 'image', pricing: { image: '1e-400' }, expected: 'unknown' },
        { op: 'image', pricing: { image: '0e-400' }, expected: 'free' },
        { op: 'image', pricing: { image: '5e-324' }, expected: 'paid' },
        { op: 'audio', pricing: { audio: '1e-9999' }, expected: 'unknown' },
        { op: 'audio', pricing: { audio: '0.000e+10' }, expected: 'free' },
        { op: 'video', pricing: { video: `0.${'0'.repeat(400)}9` }, expected: 'unknown' },
        { op: 'video', pricing: { video: '0', audio: '1e-400' }, expected: 'free' }, // audio non-applicable for video
      ];
      for (const oc of opCases) {
        assert.equal(serverClassify(oc.pricing, { operation: oc.op }), oc.expected);
      }

      const res = resolveEligibleFallbackCandidates({
        provider: 'google',
        requestedModel: 'gemini-3.8-pro',
        candidateModels: ['gemini-3.8-flash', 'gemini-2.5-flash'],
        catalogEntries: [
          { id: 'gemini-3.8-flash', provider: 'google', pricing: { prompt: 0, completion: 0, request: '1e-400' } },
          { id: 'gemini-2.5-flash', provider: 'google', pricing: { prompt: 0, completion: 0, request: '1e-9999' } },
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
  {
    name: 'R51.3: Caller-supplied allowedKeyModels cannot expand permissions via AgentAdapter or AgentIntegrationService',
    run: () => {
      const req = AgentAdapter.toAgentRequest(
        { prompt: 'hi', model: 'gemini-2.5-flash', keyId: 'k1', allowedKeyModels: ['gemini-3.8-pro'] },
        'hi',
        'DIRECT_CHAT',
        'u1',
        'fake-key',
      );
      assert.equal('allowedKeyModels' in req, false);

      const agentSvc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/server/services/agentIntegration/AgentIntegrationService.ts'),
        'utf-8',
      );
      assert.doesNotMatch(agentSvc, /providedAllowedModels/);
      assert.doesNotMatch(agentSvc, /\(request as any\)\.allowedKeyModels/);
      assert.match(agentSvc, /resolveKeyModelAuthorization\(/);

      // R46 authorization invariants remain intact
      assert.deepEqual(
        resolveKeyModelAuthorization({ requestedKeyId: 'k1', dbAvailable: false }),
        { mode: 'unavailable' },
      );
      assert.deepEqual(
        resolveKeyModelAuthorization({ requestedKeyId: 'k1', dbAvailable: true, callerUserId: 'u1', ownedKey: { userId: 'u1', models: [] } }),
        { mode: 'allowlist', models: [] },
      );
    },
  },

  // ================= R52: Documentation Provenance & SHA Accuracy =================
  {
    name: 'R52.1: Erroneous SHA removed and verified SHAs/CI runs recorded accurately across docs',
    run: () => {
      const docsToCheck = [
        'IMPLEMENTATION_PLAN.md',
        'docs/TECHNICAL_DEBT.md',
        'docs/brain/pages/Project State.md',
        'docs/brain/pages/Tasks.md',
        'docs/brain/pages/Decisions.md',
        'docs/engineering/AI_STUDIO_WORKFLOW.md',
        'AGENTS.md',
      ];
      for (const rel of docsToCheck) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf-8');
        assert.equal(content.includes(ERRONEOUS_SHA), false, `Erroneous SHA found in ${rel}`);
      }
      const plan = fs.readFileSync(path.resolve(process.cwd(), 'IMPLEMENTATION_PLAN.md'), 'utf-8');
      assert.ok(plan.includes(VERIFIED_R39_R45_SHA));
      assert.ok(plan.includes(REVIEWED_R46_R48_SHA));
      assert.ok(plan.includes('50457053497'));
      assert.ok(plan.includes('50460252496'));
      assert.ok(plan.includes('50461842616'));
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
  console.log(`\nR49–R52 INDEPENDENT REVIEW CORRECTIONS SUITE PASSED: ${passed}/${tests.length}`);
}

main().catch((err) => {
  console.error('\nR49–R52 SUITE FAILED:', err);
  process.exit(1);
});
