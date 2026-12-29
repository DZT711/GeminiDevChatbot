import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const bootstrapModPath = pathToFileURL(
  path.resolve(process.cwd(), 'scripts/bootstrap-skills.mjs'),
).href;
const verifySkillsModPath = pathToFileURL(
  path.resolve(process.cwd(), 'scripts/verify-skill-registry.mjs'),
).href;
const portabilityModPath = pathToFileURL(
  path.resolve(process.cwd(), 'scripts/verify-portability.mjs'),
).href;

const REVIEWED_R53_COMMIT = 'f4e76c79a32565451096a65d788d79a6bdc42a2e';

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeRel(root: string, rel: string, content: string): string {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf-8');
  return full;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(Buffer.from(content, 'utf-8')).digest('hex');
}

function seedSimulatedCheckoutFromRealRegistry(root: string) {
  const srcRoot = process.cwd();
  const realRegistry = JSON.parse(
    fs.readFileSync(path.join(srcRoot, 'docs/engineering/skills/skill-registry.json'), 'utf-8'),
  );

  // Copy tracked source files (matching GitHub tree f4e76c79: NO SKILL.md, NO LICENSE*)
  const trackedCopies = [
    'AGENTS.md',
    '.gitignore',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'vercel.json',
    'index.html',
    '.github/workflows/ci.yml',
    'playwright.config.ts',
    'e2e/postA02Regressions.spec.ts',
    'src/server/tests/agentActivityPersistence.test.ts',
    'src/shared/pricingPolicy.ts',
    'src/server/services/routing/fallbackEligibility.ts',
    'src/client/services/modelSelectionPolicy.ts',
    'scripts/bootstrap-skills.mjs',
    'scripts/verify-skill-registry.mjs',
    'scripts/verify-portability.mjs',
    'docs/engineering/skills/skill-registry.json',
    'docs/engineering/skills/skill-routing.md',
  ];

  // Include referenced scripts/tests from package.json and ci.yml so portability reflects full repo layout
  for (const rel of trackedCopies) {
    const abs = path.join(srcRoot, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const dst = path.join(root, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst);
    }
  }

  for (const skill of realRegistry.skills) {
    if (skill.notesPath) {
      const abs = path.join(srcRoot, skill.notesPath);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        const dst = path.join(root, skill.notesPath);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(abs, dst);
      }
    }
    // Intentionally ensure SKILL.md and LICENSE* are ABSENT in simulated checkout
    assert.equal(fs.existsSync(path.join(root, skill.localPath)), false);
    assert.equal(fs.existsSync(path.join(root, skill.licensePath)), false);
  }

  return realRegistry;
}

function seedMinimalBootstrapFixture(root: string, overrides: Record<string, unknown> = {}) {
  const skillBody = '---\nname: sample-skill\ndescription: deterministic test fixture\n---\n# Sample\n';
  const licBody = 'MIT License\n\nCopyright (c) 2026 Fixture Author\nPermission is hereby granted.\n';
  const commit = '1'.repeat(40);
  const skillEntry = {
    id: 'sample-skill',
    name: 'Sample Skill',
    status: 'vendored-reviewed',
    sourceRepository: 'https://github.com/obra/superpowers',
    sourcePath: 'skills/sample-skill/SKILL.md',
    pinnedCommit: commit,
    license: 'MIT',
    licenseSourcePath: 'LICENSE',
    licensePath: 'agents/skills/sample-skill/LICENSE',
    licenseSha256: sha256Hex(licBody),
    localPath: 'agents/skills/sample-skill/SKILL.md',
    sha256: sha256Hex(skillBody),
    reviewedAt: '2026-12-20',
    triggers: ['test'],
    safetyNotes: 'fixture only',
    ...overrides,
  };
  const registry = {
    schemaVersion: '1.0.0',
    project: 'Fixture',
    approvedSourceRepositories: ['https://github.com/obra/superpowers'],
    skills: [skillEntry],
  };
  writeRel(root, 'docs/engineering/skills/skill-registry.json', JSON.stringify(registry, null, 2));
  writeRel(
    root,
    'docs/engineering/skills/skill-routing.md',
    '| Task | Primary | Files | Rule |\n|---|---|---|---|\n| **1. Test** | `sample-skill` | `SKILL.md` | Use it. |\n',
  );
  const urlMap = new Map<string, string>([
    [`https://raw.githubusercontent.com/obra/superpowers/${commit}/skills/sample-skill/SKILL.md`, skillBody],
    [`https://raw.githubusercontent.com/obra/superpowers/${commit}/LICENSE`, licBody],
  ]);
  return { registry, skillBody, licBody, commit, urlMap };
}

function makeMockFetch(urlMap: Map<string, string>, calls: string[], customHandler?: (url: string, idx: number) => Response | Promise<Response>) {
  return async (url: string) => {
    calls.push(url);
    if (customHandler) {
      return customHandler(url, calls.length);
    }
    const body = urlMap.get(url);
    if (body === undefined) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(Buffer.byteLength(body, 'utf-8')) },
    });
  };
}

const tests: TestCase[] = [
  {
    name: 'ENG-02B: losing the cache is recoverable, losing any tracked skill source blocks preflight',
    run: async () => {
      const { verifyPortability } = await import(portabilityModPath);
      const tmp = makeTmpDir('devgenie-eng02b-');
      try {
        seedSimulatedCheckoutFromRealRegistry(tmp);
        const inspect = () => verifyPortability({ rootDir: tmp, forceNoGit: true,
          allowMissingReproducibleAssets: true, requireLicenseIntegrity: false });
        const before = inspect();
        assert.equal(before.missingReproducibleAssets.length, 18);
        assert.equal(before.errors.some((e: string) => e.includes('docs/engineering/skills/')), false);
        const sources = before.requiredExportFiles.filter((p: string) => p.startsWith('docs/engineering/skills/'));
        assert.equal(sources.length, 6);
        for (const rel of sources) {
          const file = path.join(tmp, rel);
          const original = fs.readFileSync(file);
          fs.unlinkSync(file);
          const result = inspect();
          assert.equal(result.ok, false);
          assert.ok(result.errors.some((e: string) => e.includes('Missing mandatory file') && e.endsWith(rel)), rel);
          fs.writeFileSync(file, original);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.1: Simulated GitHub checkout (missing all 9 SKILL.md + 9 LICENSE*) fails verify:skills & passes portability --pre-bootstrap',
    run: async () => {
      const { verifySkillRegistry } = await import(verifySkillsModPath);
      const { verifyPortability } = await import(portabilityModPath);
      const tmp = makeTmpDir('devgenie-r53-sim-');
      try {
        seedSimulatedCheckoutFromRealRegistry(tmp);
        const skillsBefore = verifySkillRegistry({ rootDir: tmp, requireLicenseIntegrity: true });
        assert.equal(skillsBefore.ok, false);
        assert.equal(
          skillsBefore.errors.filter((e: string) => /localPath does not exist:/.test(e)).length,
          9,
        );
        assert.equal(
          skillsBefore.errors.filter((e: string) => /licensePath is missing or empty:/.test(e)).length,
          9,
        );

        // Full portability fails without reproducible assets
        const portFull = verifyPortability({ rootDir: tmp, forceNoGit: true, requireLicenseIntegrity: true });
        assert.equal(portFull.ok, false);
        assert.equal(portFull.missingReproducibleAssets.length, 0);
        assert.ok(portFull.errors.some((e: string) => /reproducible-reviewed-asset/.test(e)));

        // Pre-bootstrap portability distinguishes tracked source vs reproducible assets
        // (Copy remaining scripts/tests referenced by package.json & ci.yml so only the 18 assets are absent)
        const portPre = verifyPortability({
          rootDir: tmp,
          forceNoGit: true,
          allowMissingReproducibleAssets: true,
          requireLicenseIntegrity: false,
        });
        assert.equal(portPre.reproducibleAssets.length, 18);
        assert.equal(portPre.missingReproducibleAssets.length, 18);
        assert.equal(
          portPre.errors.some((e: string) => /reproducible-reviewed-asset/.test(e)),
          false,
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.2: Bootstrap restores all 18 missing assets, second run does 0 downloads, offline passes on valid cache',
    run: async () => {
      const { bootstrapSkills } = await import(bootstrapModPath);
      const { verifySkillRegistry } = await import(verifySkillsModPath);
      const tmp = makeTmpDir('devgenie-r53-restore-');
      try {
        const reg = seedSimulatedCheckoutFromRealRegistry(tmp);
        const urlMap = new Map<string, string>();
        for (const s of reg.skills) {
          const base = s.sourceRepository.replace('https://github.com/', 'https://raw.githubusercontent.com/');
          urlMap.set(`${base}/${s.pinnedCommit}/${s.sourcePath}`, fs.readFileSync(path.join(process.cwd(), s.localPath), 'utf-8'));
          urlMap.set(`${base}/${s.pinnedCommit}/${s.licenseSourcePath}`, fs.readFileSync(path.join(process.cwd(), s.licensePath), 'utf-8'));
        }
        const calls: string[] = [];
        const mockFetch = makeMockFetch(urlMap, calls);

        const first = await bootstrapSkills({ rootDir: tmp, fetchImpl: mockFetch, retryDelayMs: 0 });
        assert.equal(first.ok, true, `Expected restore success, got: ${first.errors.join('; ')}`);
        assert.equal(first.skillCount, 9);
        assert.equal(first.totalAssets, 18);
        assert.equal(first.downloadedCount, 18);
        assert.equal(first.preservedCount, 0);
        assert.equal(calls.length, 18);

        const afterVerify = verifySkillRegistry({ rootDir: tmp, requireLicenseIntegrity: true });
        assert.equal(afterVerify.ok, true, `Expected verify:skills PASS, got: ${afterVerify.errors.join('; ')}`);
        assert.equal(afterVerify.skillCount, 9);

        // Record content & mtime for every restored file
        const beforeSnap = new Map<string, { mtimeMs: number; content: string }>();
        for (const s of reg.skills) {
          for (const rel of [s.localPath, s.licensePath]) {
            const full = path.join(tmp, rel);
            beforeSnap.set(rel, {
              mtimeMs: fs.statSync(full).mtimeMs,
              content: fs.readFileSync(full, 'utf-8'),
            });
          }
        }

        // Second run: zero downloads, zero mutations
        const secondCalls: string[] = [];
        const second = await bootstrapSkills({
          rootDir: tmp,
          fetchImpl: makeMockFetch(urlMap, secondCalls),
          retryDelayMs: 0,
        });
        assert.equal(second.ok, true);
        assert.equal(second.downloadedCount, 0);
        assert.equal(second.preservedCount, 18);
        assert.equal(secondCalls.length, 0);

        for (const [rel, snap] of beforeSnap.entries()) {
          const full = path.join(tmp, rel);
          assert.equal(fs.statSync(full).mtimeMs, snap.mtimeMs, `mtime changed for ${rel}`);
          assert.equal(fs.readFileSync(full, 'utf-8'), snap.content, `content changed for ${rel}`);
        }

        // Offline mode succeeds with valid cache and zero network calls
        const offlineCalls: string[] = [];
        const offlineRes = await bootstrapSkills({
          rootDir: tmp,
          offline: true,
          fetchImpl: makeMockFetch(urlMap, offlineCalls),
        });
        assert.equal(offlineRes.ok, true);
        assert.equal(offlineRes.preservedCount, 18);
        assert.equal(offlineCalls.length, 0);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.3: Offline mode with missing assets fails closed with actionable diagnostic',
    run: async () => {
      const { bootstrapSkills } = await import(bootstrapModPath);
      const tmp = makeTmpDir('devgenie-r53-offline-');
      try {
        seedMinimalBootstrapFixture(tmp);
        const calls: string[] = [];
        const res = await bootstrapSkills({
          rootDir: tmp,
          offline: true,
          fetchImpl: async (url: string) => {
            calls.push(url);
            throw new Error('should never touch network');
          },
        });
        assert.equal(res.ok, false);
        assert.equal(calls.length, 0);
        assert.equal(res.missingOffline.length, 2);
        assert.ok(res.errors.some((e: string) => /npm run bootstrap:skills/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.4: Invalid checksums, missing license content, and corrupted existing files fail closed without temp leftovers',
    run: async () => {
      const { bootstrapSkills } = await import(bootstrapModPath);
      const tmp = makeTmpDir('devgenie-r53-hash-');
      try {
        // Case A: corrupted SKILL.md downloaded
        const { urlMap, skillBody, licBody } = seedMinimalBootstrapFixture(tmp);
        const badCalls: string[] = [];
        const resBadSkill = await bootstrapSkills({
          rootDir: tmp,
          retryDelayMs: 0,
          fetchImpl: makeMockFetch(urlMap, badCalls, (url) =>
            new Response(url.endsWith('SKILL.md') ? '---\nname: sample-skill\n---\nTAMPERED\n' : licBody, { status: 200 }),
          ),
        });
        assert.equal(resBadSkill.ok, false);
        assert.ok(resBadSkill.errors.some((e: string) => /SHA-256 mismatch.*SKILL\.md/.test(e)));
        assert.equal(fs.existsSync(path.join(tmp, 'agents/skills/sample-skill/SKILL.md')), false);

        // Case B: missing/empty license downloaded
        const tmpLic = makeTmpDir('devgenie-r53-lic-');
        try {
          const fx = seedMinimalBootstrapFixture(tmpLic);
          const licCalls: string[] = [];
          const resEmptyLic = await bootstrapSkills({
            rootDir: tmpLic,
            retryDelayMs: 0,
            fetchImpl: makeMockFetch(fx.urlMap, licCalls, (url) =>
              new Response(url.endsWith('LICENSE') ? '' : fx.skillBody, { status: 200 }),
            ),
          });
          assert.equal(resEmptyLic.ok, false);
          assert.ok(resEmptyLic.errors.some((e: string) => /Empty content.*LICENSE/.test(e)));
          assert.equal(fs.existsSync(path.join(tmpLic, 'agents/skills/sample-skill/LICENSE')), false);
        } finally {
          fs.rmSync(tmpLic, { recursive: true, force: true });
        }

        // Case C: existing corrupted file rejected unless --repair
        const tmpCorrupt = makeTmpDir('devgenie-r53-corrupt-');
        try {
          const fx = seedMinimalBootstrapFixture(tmpCorrupt);
          writeRel(tmpCorrupt, 'agents/skills/sample-skill/SKILL.md', 'corrupted content');
          writeRel(tmpCorrupt, 'agents/skills/sample-skill/LICENSE', fx.licBody);
          const noRepairCalls: string[] = [];
          const resNoRepair = await bootstrapSkills({
            rootDir: tmpCorrupt,
            fetchImpl: makeMockFetch(fx.urlMap, noRepairCalls),
          });
          assert.equal(resNoRepair.ok, false);
          assert.equal(noRepairCalls.length, 0);
          assert.ok(resNoRepair.errors.some((e: string) => /--repair/.test(e)));
          assert.equal(
            fs.readFileSync(path.join(tmpCorrupt, 'agents/skills/sample-skill/SKILL.md'), 'utf-8'),
            'corrupted content',
          );

          // Explicit --repair succeeds and replaces atomically with verified content
          const repairCalls: string[] = [];
          const resRepair = await bootstrapSkills({
            rootDir: tmpCorrupt,
            repair: true,
            fetchImpl: makeMockFetch(fx.urlMap, repairCalls),
          });
          assert.equal(resRepair.ok, true);
          assert.equal(resRepair.repairedCount, 1);
          assert.equal(resRepair.preservedCount, 1);
          assert.equal(repairCalls.length, 1);
          assert.equal(
            fs.readFileSync(path.join(tmpCorrupt, 'agents/skills/sample-skill/SKILL.md'), 'utf-8'),
            skillBody,
          );
          const leftovers = fs
            .readdirSync(path.join(tmpCorrupt, 'agents/skills/sample-skill'))
            .filter((f) => f.includes('.tmp-'));
          assert.equal(leftovers.length, 0);
        } finally {
          fs.rmSync(tmpCorrupt, { recursive: true, force: true });
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.5: Unapproved repos, bad SHAs, redirects, oversized payloads, path traversal, and symlinks fail closed',
    run: async () => {
      const { bootstrapSkills } = await import(bootstrapModPath);

      // Unapproved repository (before any network call)
      let tmp = makeTmpDir('devgenie-r53-repo-');
      try {
        seedMinimalBootstrapFixture(tmp, { sourceRepository: 'https://github.com/evil/unapproved' });
        const calls: string[] = [];
        const res = await bootstrapSkills({ rootDir: tmp, fetchImpl: async (u: string) => { calls.push(u); return new Response('x'); } });
        assert.equal(res.ok, false);
        assert.equal(calls.length, 0);
        assert.ok(res.errors.some((e: string) => /Unapproved sourceRepository/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Mutable branch ref instead of 40-char commit SHA
      tmp = makeTmpDir('devgenie-r53-sha-');
      try {
        seedMinimalBootstrapFixture(tmp, { pinnedCommit: 'main' });
        const calls: string[] = [];
        const res = await bootstrapSkills({ rootDir: tmp, fetchImpl: async (u: string) => { calls.push(u); return new Response('x'); } });
        assert.equal(res.ok, false);
        assert.equal(calls.length, 0);
        assert.ok(res.errors.some((e: string) => /pinnedCommit/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Path traversal in sourcePath & localPath
      tmp = makeTmpDir('devgenie-r53-trav-');
      try {
        seedMinimalBootstrapFixture(tmp, { sourcePath: '../secret', localPath: 'agents/skills/sample-skill/../../evil.md' });
        const calls: string[] = [];
        const res = await bootstrapSkills({ rootDir: tmp, fetchImpl: async (u: string) => { calls.push(u); return new Response('x'); } });
        assert.equal(res.ok, false);
        assert.equal(calls.length, 0);
        assert.ok(res.errors.length >= 2);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Redirect response rejected without retry
      tmp = makeTmpDir('devgenie-r53-redir-');
      try {
        const fx = seedMinimalBootstrapFixture(tmp);
        const calls: string[] = [];
        const res = await bootstrapSkills({
          rootDir: tmp,
          maxRetries: 2,
          retryDelayMs: 0,
          fetchImpl: makeMockFetch(fx.urlMap, calls, () => new Response('', { status: 302, headers: { location: 'https://evil.example/payload' } })),
        });
        assert.equal(res.ok, false);
        assert.equal(calls.length, 2); // 1 attempt per asset, NO retries on redirect
        assert.ok(res.errors.some((e: string) => /redirect/i.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Oversized payload rejected
      tmp = makeTmpDir('devgenie-r53-size-');
      try {
        const fx = seedMinimalBootstrapFixture(tmp);
        const calls: string[] = [];
        const res = await bootstrapSkills({
          rootDir: tmp,
          maxBytes: 64,
          retryDelayMs: 0,
          fetchImpl: makeMockFetch(fx.urlMap, calls),
        });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /max size/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Symlink destination rejected
      tmp = makeTmpDir('devgenie-r53-sym-');
      try {
        const fx = seedMinimalBootstrapFixture(tmp);
        const outside = path.join(tmp, 'outside.md');
        fs.writeFileSync(outside, fx.skillBody, 'utf-8');
        const linkPath = path.join(tmp, 'agents/skills/sample-skill/SKILL.md');
        fs.mkdirSync(path.dirname(linkPath), { recursive: true });
        fs.symlinkSync(outside, linkPath);
        const calls: string[] = [];
        const res = await bootstrapSkills({ rootDir: tmp, fetchImpl: makeMockFetch(fx.urlMap, calls) });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e: string) => /symlink/i.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }

      // Missing licenseSha256 rejected before network access
      tmp = makeTmpDir('devgenie-r53-nolicsha-');
      try {
        seedMinimalBootstrapFixture(tmp, { licenseSha256: undefined });
        const calls: string[] = [];
        const res = await bootstrapSkills({ rootDir: tmp, fetchImpl: async (u: string) => { calls.push(u); return new Response('x'); } });
        assert.equal(res.ok, false);
        assert.equal(calls.length, 0);
        assert.ok(res.errors.some((e: string) => /licenseSha256/.test(e)));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.6: Transient HTTP 503 retries and succeeds; non-retryable 404 fails immediately',
    run: async () => {
      const { bootstrapSkills } = await import(bootstrapModPath);
      const tmp = makeTmpDir('devgenie-r53-retry-');
      try {
        const fx = seedMinimalBootstrapFixture(tmp);
        const perUrl = new Map<string, number>();
        const calls: string[] = [];
        const res = await bootstrapSkills({
          rootDir: tmp,
          maxRetries: 2,
          retryDelayMs: 0,
          fetchImpl: makeMockFetch(fx.urlMap, calls, (url) => {
            const count = (perUrl.get(url) || 0) + 1;
            perUrl.set(url, count);
            if (url.endsWith('SKILL.md') && count === 1) {
              return new Response('temporary failure', { status: 503 });
            }
            return new Response(fx.urlMap.get(url) || '', { status: 200 });
          }),
        });
        assert.equal(res.ok, true);
        assert.equal(res.downloadedCount, 2);
        assert.equal(calls.length, 3); // SKILL.md retried once + LICENSE once

        const tmp404 = makeTmpDir('devgenie-r53-404-');
        try {
          const fx2 = seedMinimalBootstrapFixture(tmp404);
          const calls404: string[] = [];
          const res404 = await bootstrapSkills({
            rootDir: tmp404,
            maxRetries: 2,
            retryDelayMs: 0,
            fetchImpl: makeMockFetch(fx2.urlMap, calls404, () => new Response('missing', { status: 404 })),
          });
          assert.equal(res404.ok, false);
          assert.equal(calls404.length, 2); // No retries on 404
        } finally {
          fs.rmSync(tmp404, { recursive: true, force: true });
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.7: Workspace registry, CI workflow ordering, and docs accurately record R53 & run 50620144525',
    run: () => {
      const reg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'docs/engineering/skills/skill-registry.json'), 'utf-8'));
      assert.equal(reg.skills.length, 9);
      assert.ok(Array.isArray(reg.approvedSourceRepositories) && reg.approvedSourceRepositories.length === 4);
      for (const s of reg.skills) {
        assert.match(s.pinnedCommit, /^[0-9a-f]{40}$/);
        assert.match(s.sha256, /^[0-9a-f]{64}$/);
        assert.match(s.licenseSha256, /^[0-9a-f]{64}$/);
        assert.ok(typeof s.licenseSourcePath === 'string' && s.licenseSourcePath.length > 0);
      }

      const ciYml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf-8');
      const idxCi = ciYml.indexOf('run: npm ci');
      const idxBoot = ciYml.indexOf('run: npm run bootstrap:skills');
      const idxVerify = ciYml.indexOf('run: npm run verify:skills');
      const idxPort = ciYml.indexOf('run: npm run verify:portability');
      const idxR53 = ciYml.indexOf('run: npm run test:review-r53');
      assert.ok(idxCi > 0 && idxBoot > idxCi && idxVerify > idxBoot && idxPort > idxVerify && idxR53 > idxPort);
      assert.doesNotMatch(ciYml, /if\s+\[\s+-f\s+(?:\.?agents|docs\/engineering\/skills)\/skill-registry\.json\s+\]/);

      for (const doc of [
        'AGENTS.md',
        'docs/engineering/AI_STUDIO_WORKFLOW.md',
        'IMPLEMENTATION_PLAN.md',
        'docs/TECHNICAL_DEBT.md',
        'docs/brain/pages/Project State.md',
        'docs/brain/pages/Tasks.md',
        'docs/brain/pages/Decisions.md',
      ]) {
        const text = fs.readFileSync(path.resolve(process.cwd(), doc), 'utf-8');
        assert.ok(text.includes('50620144525'), `Missing CI run 50620144525 in ${doc}`);
      }
      const plan = fs.readFileSync(path.resolve(process.cwd(), 'IMPLEMENTATION_PLAN.md'), 'utf-8');
      assert.ok(plan.includes(REVIEWED_R53_COMMIT));
    },
  },
  {
    name: 'R53.8 (LFR-R1-02): Export hygiene check catches forbidden public/dist artifacts, Paste_*, private .env*, and transient outputs without deleting files',
    run: async () => {
      const { scanExportHygiene } = await import(portabilityModPath);
      const { matchForbiddenPublicArtifact } = await import(
        pathToFileURL(path.resolve(process.cwd(), 'scripts/verify-build-security.mjs')).href
      );

      // Shared rule check between verify-build-security.mjs and verify-portability.mjs
      assert.ok(matchForbiddenPublicArtifact('public/assets/aistudio/image_9c563855.png'));
      assert.ok(matchForbiddenPublicArtifact('dist/assets/aistudio/image_9c563855.png'));
      assert.equal(matchForbiddenPublicArtifact('public/favicon.svg'), null);

      const cleanDir = makeTmpDir('devgenie-lfr-r1-clean-');
      try {
        writeRel(cleanDir, '.gitignore', '.env*\n!.env.example\ntest-results/\n');
        writeRel(cleanDir, '.env.example', 'EXAMPLE_VAR=1\n');
        writeRel(cleanDir, 'public/favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');
        writeRel(cleanDir, 'docs/archive/aistudio/Paste_legacy.txt', 'archived\n');
        writeRel(cleanDir, 'src/index.ts', 'export const ok = true;\n');
        writeRel(cleanDir, 'dist/index.html', '<html></html>\n');

        const clean = scanExportHygiene({ rootDir: cleanDir, hasGit: false });
        assert.equal(clean.ok, true, `Expected clean fixture to pass: ${JSON.stringify(clean.errors)}`);
        assert.equal(clean.errors.length, 0);
        assert.equal(clean.warnings.length, 0);
      } finally {
        fs.rmSync(cleanDir, { recursive: true, force: true });
      }

      const dirtyDir = makeTmpDir('devgenie-lfr-r1-dirty-');
      const fakeSecret = 'SENTINEL_DO_NOT_PRINT_998877';
      try {
        writeRel(dirtyDir, '.gitignore', '.env*\n!.env.example\n');
        writeRel(dirtyDir, '.env', `SECRET=${fakeSecret}\n`);
        writeRel(dirtyDir, 'public/assets/aistudio/image_deadbeef.png', 'png');
        writeRel(dirtyDir, 'public/Paste_accidental.txt', 'dump');
        writeRel(dirtyDir, 'public/.env', `SECRET=${fakeSecret}\n`);
        writeRel(dirtyDir, 'dist/assets/aistudio/image_deadbeef.png', 'png');
        writeRel(dirtyDir, 'Paste_root.txt', 'dump');
        writeRel(dirtyDir, 'docs/archive/aistudio/Paste_allowed.txt', 'archived');
        writeRel(dirtyDir, 'test-results/last.json', '{}');
        writeRel(dirtyDir, 'playwright-report/index.html', '<html></html>');
        writeRel(dirtyDir, 'blob-report/data.zip', 'zip');
        writeRel(dirtyDir, 'playwright/.auth/user.json', '{}');
        writeRel(dirtyDir, 'storageState.json', '{}');
        writeRel(dirtyDir, 'playwright-state-dev.json', '{}');
        writeRel(dirtyDir, 'debug.trace.zip', 'zip');
        writeRel(dirtyDir, 'capture.tmp.png', 'png');

        const res = scanExportHygiene({ rootDir: dirtyDir, hasGit: false, strictPrivateEnv: false });
        assert.equal(res.ok, false);

        const errorPaths = new Set(res.errors.map((e: { path: string }) => e.path));
        const expectedErrorPaths = [
          'public/assets/aistudio/',
          'public/assets/aistudio/image_deadbeef.png',
          'public/Paste_accidental.txt',
          'public/.env',
          'dist/assets/aistudio/',
          'dist/assets/aistudio/image_deadbeef.png',
          'Paste_root.txt',
          'test-results/',
          'playwright-report/',
          'blob-report/',
          'playwright/.auth/',
          'storageState.json',
          'playwright-state-dev.json',
          'debug.trace.zip',
          'capture.tmp.png',
        ];
        for (const p of expectedErrorPaths) {
          assert.ok(errorPaths.has(p), `Missing expected hygiene error for ${p}; got ${JSON.stringify([...errorPaths])}`);
        }
        assert.ok(!errorPaths.has('docs/archive/aistudio/Paste_allowed.txt'), 'Intentional archive must stay allowed');
        assert.ok(
          res.warnings.some((w: { path: string; category: string }) => w.path === '.env' && w.category === 'private-env-root-local'),
          'Ignored root .env should emit warning in non-strict sandbox mode',
        );
        // Never leak secret file contents in diagnostics
        const serialized = JSON.stringify(res);
        assert.ok(!serialized.includes(fakeSecret), 'Diagnostics must never read or expose .env contents');
        // Never silently delete contaminated files
        assert.ok(fs.existsSync(path.join(dirtyDir, 'public/assets/aistudio/image_deadbeef.png')));
        assert.ok(fs.existsSync(path.join(dirtyDir, 'test-results/last.json')));

        // Strict export mode promotes root .env to error
        const strictRes = scanExportHygiene({ rootDir: dirtyDir, hasGit: false, strictPrivateEnv: true });
        assert.ok(strictRes.errors.some((e: { path: string }) => e.path === '.env'));
      } finally {
        fs.rmSync(dirtyDir, { recursive: true, force: true });
      }

      // Empty public/assets/aistudio/ directory alone must fail
      const emptyDirCase = makeTmpDir('devgenie-lfr-r1-emptydir-');
      try {
        writeRel(emptyDirCase, '.gitignore', '.env*\n');
        fs.mkdirSync(path.join(emptyDirCase, 'public/assets/aistudio'), { recursive: true });
        const emptyRes = scanExportHygiene({ rootDir: emptyDirCase, hasGit: false });
        assert.equal(emptyRes.ok, false);
        assert.ok(
          emptyRes.errors.some((e: { category: string; path: string }) => e.category === 'forbidden-public-dir' && e.path === 'public/assets/aistudio/'),
        );
      } finally {
        fs.rmSync(emptyDirCase, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.9 (LFR-R1.1): Unified export hygiene catches previously missed public/dist/bare trace cases, nested report/auth dirs, and case variants while preserving negative controls',
    run: async () => {
      const { scanExportHygiene, isTransientReportDir, isTransientArtifactFile } = await import(portabilityModPath);

      // Direct shared helper assertions
      assert.equal(isTransientArtifactFile('trace.zip'), true);
      assert.equal(isTransientArtifactFile('TRACE.ZIP'), true);
      assert.equal(isTransientArtifactFile('example.trace.zip'), true);
      assert.equal(isTransientArtifactFile('Example.TRACE.ZIP'), true);
      assert.equal(isTransientArtifactFile('storageState.json'), true);
      assert.equal(isTransientArtifactFile('StorageState.json'), true);
      assert.equal(isTransientArtifactFile('storageState-user.json'), true);
      assert.equal(isTransientArtifactFile('playwright-state.json'), true);
      assert.equal(isTransientArtifactFile('playwright-state-user.json'), true);
      assert.equal(isTransientArtifactFile('example.tmp.png'), true);
      assert.equal(isTransientArtifactFile('archive.zip'), false);
      assert.equal(isTransientArtifactFile('mytrace.zip'), false);
      assert.equal(isTransientArtifactFile('traceability.zip'), false);
      assert.equal(isTransientArtifactFile('state.json'), false);
      assert.equal(isTransientArtifactFile('application-state.json'), false);
      assert.equal(isTransientArtifactFile('trace.json'), false);
      assert.equal(isTransientArtifactFile('screenshot.png'), false);

      assert.equal(isTransientReportDir('test-results'), true);
      assert.equal(isTransientReportDir('public/test-results'), true);
      assert.equal(isTransientReportDir('dist/playwright-report'), true);
      assert.equal(isTransientReportDir('public/nested/blob-report'), true);
      assert.equal(isTransientReportDir('dist/playwright/.auth'), true);
      assert.equal(isTransientReportDir('public/PLAYWRIGHT-REPORT'), true);
      assert.equal(isTransientReportDir('src/nested/playwright/.auth'), true);
      assert.equal(isTransientReportDir('src/my-test-results'), false);
      assert.equal(isTransientReportDir('public/assets/aistudio'), false);

      const dir = makeTmpDir('devgenie-lfr-r11-matrix-');
      const fakeSecret = 'SENTINEL_R11_NEVER_OPEN_445566';
      try {
        writeRel(dir, '.gitignore', '.env*\n!.env.example\n!.env.sample\n!.env.template\n');

        // A. Previously missed findings
        writeRel(dir, 'public/storageState.json', '{}');
        writeRel(dir, 'dist/playwright-state.json', '{}');
        writeRel(dir, 'src/trace.zip', 'zip');

        // B. Public and dist transient artifact coverage
        writeRel(dir, 'public/nested/storageState-user.json', '{}');
        writeRel(dir, 'public/playwright-state.json', '{}');
        writeRel(dir, 'public/trace.zip', 'zip');
        writeRel(dir, 'public/assets/example.trace.zip', 'zip');
        writeRel(dir, 'public/example.tmp.png', 'png');
        writeRel(dir, 'dist/storageState.json', '{}');
        writeRel(dir, 'dist/nested/playwright-state-user.json', '{}');
        writeRel(dir, 'dist/trace.zip', 'zip');
        writeRel(dir, 'dist/assets/example.trace.zip', 'zip');
        writeRel(dir, 'dist/example.tmp.png', 'png');

        // C. Nested report / auth directories (public, dist, workspace)
        writeRel(dir, 'public/test-results/last.json', '{}');
        writeRel(dir, 'dist/playwright-report/index.html', '<html></html>');
        writeRel(dir, 'public/nested/blob-report/data.zip', 'zip');
        writeRel(dir, 'dist/playwright/.auth/user.json', '{}');
        writeRel(dir, 'src/test-results/out.json', '{}');
        writeRel(dir, 'src/nested/playwright-report/index.html', '<html></html>');
        writeRel(dir, 'src/deep/blob-report/data.zip', 'zip');
        writeRel(dir, 'src/nested/playwright/.auth/user.json', '{}');

        // D. Case-insensitivity
        writeRel(dir, 'public/StorageState.json', '{}');
        writeRel(dir, 'dist/TRACE.ZIP', 'zip');
        writeRel(dir, 'src/Example.TRACE.ZIP', 'zip');
        writeRel(dir, 'public/PLAYWRIGHT-REPORT/index.html', '<html></html>');
        writeRel(dir, 'dist/PLAYWRIGHT-STATE-DEV.JSON', '{}');

        // E. Existing guarantees preserved
        writeRel(dir, '.env', `SECRET=${fakeSecret}\n`);
        writeRel(dir, 'public/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(dir, 'dist/.env.production', `SECRET=${fakeSecret}\n`);
        writeRel(dir, 'src/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(dir, 'public/Paste_example.txt', 'dump');
        writeRel(dir, 'Paste_root.txt', 'dump');
        writeRel(dir, 'docs/archive/aistudio/Paste_example.txt', 'archived');
        fs.mkdirSync(path.join(dir, 'public/assets/aistudio'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'dist/assets/aistudio'), { recursive: true });
        writeRel(dir, 'public/server.cjs', 'module.exports = {};');
        writeRel(dir, 'dist/app.js.map', '{}');
        writeRel(dir, 'public/AGENTS.md', '# internal');
        writeRel(dir, 'public/.agents/skill.md', '# internal');
        writeRel(dir, 'public/agents/skill.md', '# internal');
        writeRel(dir, 'public/docs/brain/note.md', '# internal');

        // F. Negative controls (must NOT be flagged)
        writeRel(dir, '.env.example', 'PUBLIC_TEMPLATE=1\n');
        writeRel(dir, '.env.sample', 'PUBLIC_TEMPLATE=1\n');
        writeRel(dir, '.env.template', 'PUBLIC_TEMPLATE=1\n');
        writeRel(dir, 'public/favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        writeRel(dir, 'public/screenshot.png', 'png');
        writeRel(dir, 'src/state.json', '{}');
        writeRel(dir, 'src/application-state.json', '{}');
        writeRel(dir, 'src/trace.json', '{}');
        writeRel(dir, 'src/archive.zip', 'zip');
        writeRel(dir, 'src/mytrace.zip', 'zip');
        writeRel(dir, 'src/traceability.zip', 'zip');
        writeRel(dir, 'src/screenshot.png', 'png');

        // Skipped directories must not trigger noise
        writeRel(dir, 'node_modules/some-pkg/storageState.json', '{}');
        writeRel(dir, 'node_modules/some-pkg/trace.zip', 'zip');
        writeRel(dir, '.git/trace.zip', 'zip');

        const res = scanExportHygiene({ rootDir: dir, hasGit: false, strictPrivateEnv: false });
        assert.equal(res.ok, false);

        const errorPairs = new Map<string, string>();
        for (const e of res.errors) {
          assert.ok(e.category && e.path && e.reason && e.remediation, `Missing diagnostic field in ${JSON.stringify(e)}`);
          assert.ok(!e.path.includes('\\'), `Expected POSIX path separator, got ${e.path}`);
          const pairKey = `${e.category}\0${e.path}`;
          assert.equal(errorPairs.has(pairKey), false, `Duplicate finding detected: ${e.category} ${e.path}`);
          errorPairs.set(pairKey, e.path);
        }

        const expectedCategoryAndPath: Array<[string, string]> = [
          // A
          ['transient-artifact-file', 'public/storageState.json'],
          ['transient-artifact-file', 'dist/playwright-state.json'],
          ['transient-artifact-file', 'src/trace.zip'],
          // B
          ['transient-artifact-file', 'public/nested/storageState-user.json'],
          ['transient-artifact-file', 'public/playwright-state.json'],
          ['transient-artifact-file', 'public/trace.zip'],
          ['transient-artifact-file', 'public/assets/example.trace.zip'],
          ['transient-artifact-file', 'public/example.tmp.png'],
          ['transient-artifact-file', 'dist/storageState.json'],
          ['transient-artifact-file', 'dist/nested/playwright-state-user.json'],
          ['transient-artifact-file', 'dist/trace.zip'],
          ['transient-artifact-file', 'dist/assets/example.trace.zip'],
          ['transient-artifact-file', 'dist/example.tmp.png'],
          // C
          ['transient-report-dir', 'public/test-results/'],
          ['transient-report-dir', 'dist/playwright-report/'],
          ['transient-report-dir', 'public/nested/blob-report/'],
          ['transient-report-dir', 'dist/playwright/.auth/'],
          ['transient-report-dir', 'src/test-results/'],
          ['transient-report-dir', 'src/nested/playwright-report/'],
          ['transient-report-dir', 'src/deep/blob-report/'],
          ['transient-report-dir', 'src/nested/playwright/.auth/'],
          // D
          ['transient-artifact-file', 'public/StorageState.json'],
          ['transient-artifact-file', 'dist/TRACE.ZIP'],
          ['transient-artifact-file', 'src/Example.TRACE.ZIP'],
          ['transient-report-dir', 'public/PLAYWRIGHT-REPORT/'],
          ['transient-artifact-file', 'dist/PLAYWRIGHT-STATE-DEV.JSON'],
          // E
          ['forbidden-public-file', 'public/.env.local'],
          ['forbidden-dist-file', 'dist/.env.production'],
          ['private-env-file', 'src/.env.local'],
          ['forbidden-public-file', 'public/Paste_example.txt'],
          ['accidental-paste-artifact', 'Paste_root.txt'],
          ['forbidden-public-dir', 'public/assets/aistudio/'],
          ['forbidden-dist-dir', 'dist/assets/aistudio/'],
          ['forbidden-public-file', 'public/server.cjs'],
          ['forbidden-dist-file', 'dist/app.js.map'],
          ['forbidden-public-file', 'public/AGENTS.md'],
          ['forbidden-public-file', 'public/.agents/skill.md'],
          ['forbidden-public-file', 'public/agents/skill.md'],
          ['forbidden-public-file', 'public/docs/brain/note.md'],
        ];

        for (const [cat, p] of expectedCategoryAndPath) {
          assert.ok(
            errorPairs.has(`${cat}\0${p}`),
            `Missing expected [${cat}] for ${p}; got ${JSON.stringify(res.errors.map((e: { category: string; path: string }) => [e.category, e.path]))}`,
          );
        }

        const flaggedPaths = new Set(res.errors.map((e: { path: string }) => e.path));
        const mustAllowPaths = [
          'docs/archive/aistudio/Paste_example.txt',
          '.env.example',
          '.env.sample',
          '.env.template',
          'public/favicon.svg',
          'public/screenshot.png',
          'src/state.json',
          'src/application-state.json',
          'src/trace.json',
          'src/archive.zip',
          'src/mytrace.zip',
          'src/traceability.zip',
          'src/screenshot.png',
          'node_modules/some-pkg/storageState.json',
          'node_modules/some-pkg/trace.zip',
          '.git/trace.zip',
        ];
        for (const p of mustAllowPaths) {
          assert.equal(flaggedPaths.has(p), false, `False positive flagged for ${p}`);
        }

        // Ignored root .env warns in non-strict mode, errors in strict mode
        assert.ok(
          res.warnings.some((w: { category: string; path: string }) => w.category === 'private-env-root-local' && w.path === '.env'),
        );
        assert.equal(flaggedPaths.has('.env'), false);

        const strictRes = scanExportHygiene({ rootDir: dir, hasGit: false, strictPrivateEnv: true });
        assert.ok(
          strictRes.errors.some((e: { category: string; path: string }) => e.category === 'private-env-file' && e.path === '.env'),
        );

        // No secret content leaked anywhere
        assert.equal(JSON.stringify(res).includes(fakeSecret), false);
        assert.equal(JSON.stringify(strictRes).includes(fakeSecret), false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.10 (LFR-R1.1): Scanner is idempotent, read-only, symlink-safe, Git-independent, and never opens private .env* contents',
    run: async () => {
      const { scanExportHygiene } = await import(portabilityModPath);
      const rootDir = makeTmpDir('devgenie-lfr-r11-integrity-');
      const outsideDir = makeTmpDir('devgenie-lfr-r11-outside-');
      const fakeSecret = 'SENTINEL_NEVER_READ_FD_112233';
      try {
        writeRel(rootDir, '.gitignore', '.env*\n!.env.example\n');
        writeRel(rootDir, '.env', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'public/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'dist/.env.production', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'src/.env.secret', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'public/storageState.json', '{}');
        writeRel(rootDir, 'src/trace.zip', 'zip');
        writeRel(outsideDir, 'storageState.json', '{}');
        writeRel(outsideDir, '.env.outside', `SECRET=${fakeSecret}\n`);

        // Symlinks pointing outside rootDir and creating a self-loop
        fs.symlinkSync(outsideDir, path.join(rootDir, 'public/linked-outside'), 'dir');
        fs.symlinkSync(rootDir, path.join(rootDir, 'src/self-loop'), 'dir');
        fs.symlinkSync(path.join(outsideDir, 'storageState.json'), path.join(rootDir, 'public/linked-state.json'), 'file');

        // Spy on fs content-reading APIs to prove private .env* files are never opened
        const openedPaths: string[] = [];
        const origReadFileSync = fs.readFileSync;
        const origOpenSync = fs.openSync;
        const origCreateReadStream = fs.createReadStream;
        const recordIfPath = (p: unknown) => {
          if (typeof p === 'string' || p instanceof URL) {
            openedPaths.push(String(p));
          }
        };
        (fs as unknown as Record<string, unknown>).readFileSync = function (p: unknown, ...rest: unknown[]) {
          recordIfPath(p);
          return (origReadFileSync as (...args: unknown[]) => unknown).call(fs, p, ...rest);
        };
        (fs as unknown as Record<string, unknown>).openSync = function (p: unknown, ...rest: unknown[]) {
          recordIfPath(p);
          return (origOpenSync as (...args: unknown[]) => unknown).call(fs, p, ...rest);
        };
        (fs as unknown as Record<string, unknown>).createReadStream = function (p: unknown, ...rest: unknown[]) {
          recordIfPath(p);
          return (origCreateReadStream as (...args: unknown[]) => unknown).call(fs, p, ...rest);
        };

        let first;
        let second;
        try {
          first = scanExportHygiene({ rootDir, hasGit: false, strictPrivateEnv: false });
          second = scanExportHygiene({ rootDir, hasGit: false, strictPrivateEnv: false });
        } finally {
          fs.readFileSync = origReadFileSync;
          fs.openSync = origOpenSync;
          fs.createReadStream = origCreateReadStream;
        }

        // Never opened any private .env* file (only .gitignore may be read)
        const envReads = openedPaths.filter((p) => /(?:^|[\\/])\.env(?:\.|$)/i.test(p) && !/\.env\.(?:example|sample|template)$/i.test(p));
        assert.deepEqual(envReads, [], `Scanner must never open private .env* files; opened: ${JSON.stringify(envReads)}`);

        // Idempotent deterministic output
        assert.deepEqual(first, second);

        // Symlinked outside target & self-loop were never traversed
        const allPaths = new Set([
          ...first.errors.map((e: { path: string }) => e.path),
          ...first.warnings.map((w: { path: string }) => w.path),
        ]);
        assert.equal(allPaths.has('public/linked-outside/storageState.json'), false);
        assert.equal(allPaths.has('public/linked-outside/.env.outside'), false);
        assert.equal(allPaths.has('public/linked-state.json'), false);
        assert.equal(allPaths.has('src/self-loop/src/trace.zip'), false);

        // Read-only: all fixture files remain intact
        assert.equal(fs.existsSync(path.join(rootDir, 'public/storageState.json')), true);
        assert.equal(fs.existsSync(path.join(rootDir, 'src/trace.zip')), true);
        assert.equal(fs.existsSync(path.join(rootDir, '.env')), true);
        assert.equal(fs.existsSync(path.join(rootDir, 'public/.env.local')), true);

        // Never leaks secret content
        assert.equal(JSON.stringify(first).includes(fakeSecret), false);
      } finally {
        fs.rmSync(rootDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'R53.11 (LFR-R1.2): workspace exclusions must not suppress public or distribution boundary artifact detection',
    run: async () => {
      const { scanExportHygiene } = await import(portabilityModPath);
      const rootDir = makeTmpDir('devgenie-lfr-r12-matrix-');
      const outsideDir = makeTmpDir('devgenie-lfr-r12-outside-');
      const fakeSecret = 'SENTINEL_R12_NEVER_READ_778899';
      try {
        writeRel(rootDir, '.gitignore', '.env*\n!.env.example\n');

        // Matrix A — Directly reproduced findings
        writeRel(rootDir, 'public/node_modules/demo/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'dist/node_modules/demo/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'public/node_modules/demo/storageState.json', '{}');

        // Matrix B — Symmetric public and dist coverage
        writeRel(rootDir, 'public/node_modules/demo/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'public/node_modules/demo/source.map', '{}');
        writeRel(rootDir, 'public/node_modules/demo/playwright-state.json', '{}');
        writeRel(rootDir, 'public/node_modules/demo/trace.zip', 'zip');
        writeRel(rootDir, 'public/node_modules/demo/example.trace.zip', 'zip');
        writeRel(rootDir, 'public/node_modules/demo/example.tmp.png', 'png');
        writeRel(rootDir, 'public/node_modules/demo/Paste_example.txt', 'dump');

        writeRel(rootDir, 'dist/node_modules/demo/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'dist/node_modules/demo/storageState.json', '{}');
        writeRel(rootDir, 'dist/node_modules/demo/playwright-state.json', '{}');
        writeRel(rootDir, 'dist/node_modules/demo/trace.zip', 'zip');
        writeRel(rootDir, 'dist/node_modules/demo/example.trace.zip', 'zip');
        writeRel(rootDir, 'dist/node_modules/demo/example.tmp.png', 'png');
        writeRel(rootDir, 'dist/node_modules/demo/Paste_example.txt', 'dump');

        // Matrix C — Nested directory and report directory coverage
        writeRel(rootDir, 'public/assets/node_modules/pkg/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'public/assets/node_modules/pkg/.env.production', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'public/assets/node_modules/pkg/storageState.json', '{}');
        writeRel(rootDir, 'public/assets/node_modules/pkg/trace.zip', 'zip');

        writeRel(rootDir, 'dist/assets/node_modules/pkg/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'dist/assets/node_modules/pkg/.env.production', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'dist/assets/node_modules/pkg/storageState.json', '{}');
        writeRel(rootDir, 'dist/assets/node_modules/pkg/trace.zip', 'zip');

        writeRel(rootDir, 'public/node_modules/demo/test-results/out.json', '{}');
        writeRel(rootDir, 'public/node_modules/demo/playwright-report/index.html', '<html></html>');
        writeRel(rootDir, 'dist/node_modules/demo/blob-report/data.zip', 'zip');
        writeRel(rootDir, 'dist/node_modules/demo/playwright/.auth/user.json', '{}');

        // Matrix D — Synthetic .git directories inside public/ and dist/
        writeRel(rootDir, 'public/.git/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'public/.git/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'public/.git/storageState.json', '{}');
        writeRel(rootDir, 'public/assets/.git/trace.zip', 'zip');

        writeRel(rootDir, 'dist/.git/.env.local', `SECRET=${fakeSecret}\n`);
        writeRel(rootDir, 'dist/.git/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'dist/.git/storageState.json', '{}');
        writeRel(rootDir, 'dist/assets/.git/trace.zip', 'zip');

        // Matrix E — Normal workspace negative controls (root + nested workspace exclusions)
        writeRel(rootDir, 'node_modules/demo/storageState.json', '{}');
        writeRel(rootDir, 'node_modules/demo/trace.zip', 'zip');
        writeRel(rootDir, 'node_modules/demo/server.cjs', 'module.exports = {};');
        writeRel(rootDir, 'packages/app/node_modules/demo/storageState.json', '{}');
        writeRel(rootDir, 'packages/app/node_modules/demo/trace.zip', 'zip');
        writeRel(rootDir, '.git/example/storageState.json', '{}');
        writeRel(rootDir, '.git/example/trace.zip', 'zip');
        writeRel(rootDir, 'packages/app/.git/example/storageState.json', '{}');

        // Matrix F — Ordinary allowed files
        writeRel(rootDir, 'public/favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        writeRel(rootDir, 'public/assets/logo.png', 'png');
        writeRel(rootDir, 'public/assets/application.js', 'export const app = 1;');
        writeRel(rootDir, 'dist/assets/application.js', 'export const app = 1;');
        writeRel(rootDir, 'dist/assets/application.css', 'body{}');
        writeRel(rootDir, 'src/state.json', '{}');
        writeRel(rootDir, 'src/application-state.json', '{}');
        writeRel(rootDir, 'src/trace.json', '{}');
        writeRel(rootDir, 'src/archive.zip', 'zip');
        writeRel(rootDir, 'src/mytrace.zip', 'zip');
        writeRel(rootDir, 'src/traceability.zip', 'zip');

        // Symlink inside public/node_modules/ pointing outside rootDir & self-loop (must not escape or hang)
        writeRel(outsideDir, 'storageState.json', '{}');
        writeRel(outsideDir, '.env.outside', `SECRET=${fakeSecret}\n`);
        fs.symlinkSync(outsideDir, path.join(rootDir, 'public/node_modules/linked-outside'), 'dir');
        fs.symlinkSync(rootDir, path.join(rootDir, 'dist/.git/self-loop'), 'dir');

        // Spy to confirm private .env* files inside public/dist node_modules/.git are never opened
        const openedPaths: string[] = [];
        const origReadFileSync = fs.readFileSync;
        const origOpenSync = fs.openSync;
        const origCreateReadStream = fs.createReadStream;
        const recordIfPath = (p: unknown) => {
          if (typeof p === 'string' || p instanceof URL) {
            openedPaths.push(String(p));
          }
        };
        (fs as unknown as Record<string, unknown>).readFileSync = function (p: unknown, ...rest: unknown[]) {
          recordIfPath(p);
          return (origReadFileSync as (...args: unknown[]) => unknown).call(fs, p, ...rest);
        };
        (fs as unknown as Record<string, unknown>).openSync = function (p: unknown, ...rest: unknown[]) {
          recordIfPath(p);
          return (origOpenSync as (...args: unknown[]) => unknown).call(fs, p, ...rest);
        };
        (fs as unknown as Record<string, unknown>).createReadStream = function (p: unknown, ...rest: unknown[]) {
          recordIfPath(p);
          return (origCreateReadStream as (...args: unknown[]) => unknown).call(fs, p, ...rest);
        };

        let first;
        let second;
        try {
          first = scanExportHygiene({ rootDir, hasGit: false, strictPrivateEnv: false });
          second = scanExportHygiene({ rootDir, hasGit: false, strictPrivateEnv: false });
        } finally {
          fs.readFileSync = origReadFileSync;
          fs.openSync = origOpenSync;
          fs.createReadStream = origCreateReadStream;
        }

        // Matrix G — Integrity checks
        assert.equal(first.ok, false);
        assert.deepEqual(first, second, 'Repeated scans must produce deterministic equivalent results');
        const envReads = openedPaths.filter((p) => /(?:^|[\\/])\.env(?:\.|$)/i.test(p) && !/\.env\.(?:example|sample|template)$/i.test(p));
        assert.deepEqual(envReads, [], `Scanner must never open private .env* files; opened: ${JSON.stringify(envReads)}`);
        assert.equal(JSON.stringify(first).includes(fakeSecret), false);

        const seenPairs = new Set<string>();
        for (const e of first.errors) {
          assert.ok(e.category && e.path && e.reason && e.remediation, `Missing actionable field in ${JSON.stringify(e)}`);
          assert.ok(!e.path.includes('\\'), `Expected portable POSIX path, got ${e.path}`);
          const pairKey = `${e.category}\0${e.path}`;
          assert.equal(seenPairs.has(pairKey), false, `Duplicate finding detected: ${e.category} ${e.path}`);
          seenPairs.add(pairKey);
        }

        const expectedCategoryAndPath: Array<[string, string]> = [
          // Matrix A
          ['forbidden-public-file', 'public/node_modules/demo/.env.local'],
          ['forbidden-dist-file', 'dist/node_modules/demo/server.cjs'],
          ['transient-artifact-file', 'public/node_modules/demo/storageState.json'],
          // Matrix B
          ['forbidden-public-file', 'public/node_modules/demo/server.cjs'],
          ['forbidden-public-file', 'public/node_modules/demo/source.map'],
          ['transient-artifact-file', 'public/node_modules/demo/playwright-state.json'],
          ['transient-artifact-file', 'public/node_modules/demo/trace.zip'],
          ['transient-artifact-file', 'public/node_modules/demo/example.trace.zip'],
          ['transient-artifact-file', 'public/node_modules/demo/example.tmp.png'],
          ['forbidden-public-file', 'public/node_modules/demo/Paste_example.txt'],
          ['forbidden-dist-file', 'dist/node_modules/demo/.env.local'],
          ['transient-artifact-file', 'dist/node_modules/demo/storageState.json'],
          ['transient-artifact-file', 'dist/node_modules/demo/playwright-state.json'],
          ['transient-artifact-file', 'dist/node_modules/demo/trace.zip'],
          ['transient-artifact-file', 'dist/node_modules/demo/example.trace.zip'],
          ['transient-artifact-file', 'dist/node_modules/demo/example.tmp.png'],
          ['forbidden-dist-file', 'dist/node_modules/demo/Paste_example.txt'],
          // Matrix C
          ['forbidden-public-file', 'public/assets/node_modules/pkg/server.cjs'],
          ['forbidden-public-file', 'public/assets/node_modules/pkg/.env.production'],
          ['transient-artifact-file', 'public/assets/node_modules/pkg/storageState.json'],
          ['transient-artifact-file', 'public/assets/node_modules/pkg/trace.zip'],
          ['forbidden-dist-file', 'dist/assets/node_modules/pkg/server.cjs'],
          ['forbidden-dist-file', 'dist/assets/node_modules/pkg/.env.production'],
          ['transient-artifact-file', 'dist/assets/node_modules/pkg/storageState.json'],
          ['transient-artifact-file', 'dist/assets/node_modules/pkg/trace.zip'],
          ['transient-report-dir', 'public/node_modules/demo/test-results/'],
          ['transient-report-dir', 'public/node_modules/demo/playwright-report/'],
          ['transient-report-dir', 'dist/node_modules/demo/blob-report/'],
          ['transient-report-dir', 'dist/node_modules/demo/playwright/.auth/'],
          // Matrix D
          ['forbidden-public-file', 'public/.git/.env.local'],
          ['forbidden-public-file', 'public/.git/server.cjs'],
          ['transient-artifact-file', 'public/.git/storageState.json'],
          ['transient-artifact-file', 'public/assets/.git/trace.zip'],
          ['forbidden-dist-file', 'dist/.git/.env.local'],
          ['forbidden-dist-file', 'dist/.git/server.cjs'],
          ['transient-artifact-file', 'dist/.git/storageState.json'],
          ['transient-artifact-file', 'dist/assets/.git/trace.zip'],
        ];

        for (const [cat, p] of expectedCategoryAndPath) {
          assert.ok(
            seenPairs.has(`${cat}\0${p}`),
            `Missing expected [${cat}] for ${p}; got ${JSON.stringify(first.errors.map((e: { category: string; path: string }) => [e.category, e.path]))}`,
          );
        }

        const flaggedPaths = new Set(first.errors.map((e: { path: string }) => e.path));
        const mustAllowPaths = [
          // Matrix E (workspace exclusions preserved)
          'node_modules/demo/storageState.json',
          'node_modules/demo/trace.zip',
          'node_modules/demo/server.cjs',
          'packages/app/node_modules/demo/storageState.json',
          'packages/app/node_modules/demo/trace.zip',
          '.git/example/storageState.json',
          '.git/example/trace.zip',
          'packages/app/.git/example/storageState.json',
          // Matrix F (ordinary allowed files)
          'public/favicon.svg',
          'public/assets/logo.png',
          'public/assets/application.js',
          'dist/assets/application.js',
          'dist/assets/application.css',
          'src/state.json',
          'src/application-state.json',
          'src/trace.json',
          'src/archive.zip',
          'src/mytrace.zip',
          'src/traceability.zip',
          // Symlink targets must not be traversed
          'public/node_modules/linked-outside/storageState.json',
          'public/node_modules/linked-outside/.env.outside',
          'dist/.git/self-loop/public/node_modules/demo/.env.local',
        ];
        for (const p of mustAllowPaths) {
          assert.equal(flaggedPaths.has(p), false, `Unexpected finding flagged for ${p}`);
        }

        // Read-only: fixtures remain present with unmodified contents
        assert.equal(fs.readFileSync(path.join(rootDir, 'dist/node_modules/demo/server.cjs'), 'utf-8'), 'module.exports = {};');
        assert.equal(fs.readFileSync(path.join(rootDir, 'public/node_modules/demo/storageState.json'), 'utf-8'), '{}');
        assert.equal(fs.existsSync(path.join(rootDir, 'public/node_modules/demo/.env.local')), true);
      } finally {
        fs.rmSync(rootDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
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
  console.log(`\nR53 DETERMINISTIC SKILL BOOTSTRAP & PORTABILITY SUITE PASSED: ${passed}/${tests.length}`);
}

main().catch((err) => {
  console.error('\nR53 SUITE FAILED:', err);
  process.exit(1);
});
