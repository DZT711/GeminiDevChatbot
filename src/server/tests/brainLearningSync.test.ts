/**
 * DevGenie — PRC-01.1 Brain Sanitization, Pagination & Deduplication Suite
 *
 * Covers:
 * - PRC-F02 (SAN01–SAN14): Centralized sanitization-before-truncation, direct
 *   NotionBrainService boundary protection, audit/diagnostic redaction,
 *   idempotence, empty-after-redaction rejection, and legitimate text preservation.
 * - PRC-F03 (N01–N20): Full Notion cursor pagination, fail-closed error handling,
 *   canonical identity, multi-fragment titles, truncation collision safety,
 *   same-run dedup, retryability, dry-run zero-write guarantee, and partial/audit
 *   failure reporting.
 * - ISO01–ISO02: Developer Brain runtime isolation checks (ADR-P00-002).
 *
 * Strictly uses synthetic in-memory fixtures; zero network or Notion credentials required.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BrainGovernance } from '../../agent/brain/BrainGovernance.js';
import type { BrainProvider, BrainQueryOptions } from '../../agent/brain/BrainProvider.js';
import type { BrainCandidateLearning } from '../../agent/brain/BrainTypes.js';
import { NotionBrainService } from '../services/brain/NotionBrainService.js';
import {
  MAX_NOTION_TITLE_LENGTH,
  classifyLessonAgainstExisting,
  computeCanonicalLessonIdentity,
  enumerateAllDatabaseRecords,
  extractLessonIdentityTag,
  extractNotionRichText,
  extractNotionTitleText,
  parseLessonsMarkdown,
  syncLessonsWithService,
  toSanitizedLessonCandidate,
  type ParsedLesson,
} from '../services/brain/lessonSyncHelper.js';

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

async function runCase(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ id, name, passed: true });
    console.log(`  PASS: ${id} — ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ id, name, passed: false, error: msg });
    console.error(`  FAIL: ${id} — ${name}: ${msg}`);
  }
}

// Build obviously synthetic markers dynamically so static scanners do not flag fake fixtures.
const SYNTHETIC_MARKERS = {
  google: 'AIza' + 'SySYNTHETIC' + 'TESTKEY123456',
  openai: 'sk-proj-' + 'SYNTHETIC' + 'OPENAI123456',
  openrouter: 'sk-or-v1-' + 'SYNTHETIC' + 'OR123456789',
  nvidia: 'nvapi-' + 'SYNTHETIC' + 'NVIDIA123456',
  notion: 'ntn_' + 'SYNTHETIC' + 'NOTIONTOKEN123456',
  secretPrefix: 'secret_' + 'SYNTHETIC' + 'VALUE123456',
  github: 'ghp_' + 'SYNTHETIC' + 'GITHUBTOKEN12345678',
  bearer: 'SYNTHETIC_BEARER_' + 'TOKEN_XYZ123',
  cipher: 'enc::' + 'v1:synthiv:synthdata+abc/def=',
  passwordVal: 'SynthPass!' + '987654',
  apiKeyVal: 'SynthApiKey_' + '123456',
  notionPatVal: 'SynthPat_' + '654321',
};

const ALL_RAW_SECRETS = Object.values(SYNTHETIC_MARKERS);

function assertContainsNoSyntheticSecrets(payload: unknown, label: string) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const raw of ALL_RAW_SECRETS) {
    assert.equal(
      serialized.includes(raw),
      false,
      `${label} must not contain synthetic secret value`,
    );
  }
}

function captureConsole() {
  const logs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  const push = (...args: unknown[]) => {
    logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  console.log = push;
  console.warn = push;
  console.error = push;
  return {
    getOutput: () => logs.join('\n'),
    restore: () => {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origErr;
    },
  };
}

function makeNotionLessonRecord(id: string, title: string | string[], rule = '', evidence = '') {
  const titleFragments = Array.isArray(title) ? title : [title];
  return {
    id,
    properties: {
      Name: {
        title: titleFragments.map((text) => ({ plain_text: text, text: { content: text } })),
      },
      'Reusable Rule': {
        rich_text: rule ? [{ plain_text: rule, text: { content: rule } }] : [],
      },
      Evidence: {
        rich_text: evidence ? [{ plain_text: evidence, text: { content: evidence } }] : [],
      },
    },
  };
}

interface MockPage {
  results: unknown[];
  has_more: boolean;
  next_cursor: string | null;
  throwError?: Error;
}

function createMockBrainService(options: {
  pages?: MockPage[];
  recordsDb?: unknown[];
  pageSizeOverride?: number;
  failCreateOnTitleIncludes?: string;
  failAudit?: boolean;
  available?: boolean;
}) {
  const queryCalls: Array<{ databaseId: string; options?: BrainQueryOptions }> = [];
  const createdRecords: Array<{ databaseId: string; properties: Record<string, unknown>; children?: unknown[] }> = [];
  let seq = 0;

  const provider: BrainProvider = {
    isAvailable: () => options.available !== false,
    search: async () => ({ results: [] }),
    fetchRecord: async () => ({}),
    queryDatabase: async (databaseId, queryOpts) => {
      queryCalls.push({ databaseId, options: queryOpts });
      if (options.pages) {
        let pageIdx = 0;
        if (queryOpts?.startCursor) {
          const match = options.pages.findIndex((_p, i) => i > 0 && options.pages![i - 1].next_cursor === queryOpts.startCursor);
          pageIdx = match === -1 ? options.pages.length : match;
        }
        const page = options.pages[pageIdx];
        if (!page) return { results: [], has_more: false, next_cursor: null };
        if (page.throwError) throw page.throwError;
        return {
          results: page.results,
          has_more: page.has_more,
          next_cursor: page.next_cursor,
        };
      }
      const all = options.recordsDb || [];
      const size = options.pageSizeOverride || queryOpts?.pageSize || 100;
      const offset = queryOpts?.startCursor ? Number(queryOpts.startCursor) : 0;
      const slice = all.slice(offset, offset + size);
      const nextOffset = offset + size;
      return {
        results: slice,
        has_more: nextOffset < all.length,
        next_cursor: nextOffset < all.length ? String(nextOffset) : null,
      };
    },
    createRecord: async (databaseId, properties, children) => {
      const titleText = extractNotionTitleText({ properties });
      if (databaseId === 'db-log' && options.failAudit) {
        throw new Error(`Audit write failed with ${SYNTHETIC_MARKERS.notion}`);
      }
      if (
        databaseId === 'db-lessons' &&
        options.failCreateOnTitleIncludes &&
        titleText.includes(options.failCreateOnTitleIncludes)
      ) {
        throw new Error(`Create failed with Bearer ${SYNTHETIC_MARKERS.bearer}`);
      }
      createdRecords.push({ databaseId, properties, children });
      seq += 1;
      return { id: `${databaseId}-rec-${seq}` };
    },
    updateRecord: async () => ({}),
    appendContent: async () => ({}),
  };

  const service = new NotionBrainService(provider);
  service.dbMap = {
    archDbId: 'db-arch',
    decisionsDbId: 'db-decisions',
    knowledgeDbId: 'db-knowledge',
    lessonsDbId: 'db-lessons',
    flowsDbId: 'db-flows',
    learningLogDbId: 'db-log',
    tasksDbId: 'db-tasks',
    experimentsDbId: 'db-exp',
  };

  return { service, provider, queryCalls, createdRecords };
}

async function run() {
  console.log('Running PRC-01.1 Brain Sanitization, Pagination & Deduplication Suite...');

  // ── PRC-F02: Sanitization Regression Matrix (SAN01–SAN14) ──────────────────

  await runCase('SAN01', 'Redacts Google, OpenAI, OpenRouter, NVIDIA, Notion, secret_, GitHub, Bearer, enc:: markers', () => {
    const input = [
      `g=${SYNTHETIC_MARKERS.google}`,
      `oa=${SYNTHETIC_MARKERS.openai}`,
      `or=${SYNTHETIC_MARKERS.openrouter}`,
      `nv=${SYNTHETIC_MARKERS.nvidia}`,
      `nt=${SYNTHETIC_MARKERS.notion}`,
      `sc=${SYNTHETIC_MARKERS.secretPrefix}`,
      `gh=${SYNTHETIC_MARKERS.github}`,
      `Bearer ${SYNTHETIC_MARKERS.bearer}`,
      `ct=${SYNTHETIC_MARKERS.cipher}`,
      `password="${SYNTHETIC_MARKERS.passwordVal}"`,
      `api_key=${SYNTHETIC_MARKERS.apiKeyVal}`,
      `notion_pat: ${SYNTHETIC_MARKERS.notionPatVal}`,
    ].join('\n');

    const out = BrainGovernance.sanitizeForBrain(input);
    assertContainsNoSyntheticSecrets(out, 'sanitizeForBrain output');
    assert.ok(out.includes('[REDACTED_API_KEY]'));
    assert.ok(out.includes('[REDACTED_NOTION_TOKEN]'));
    assert.ok(out.includes('[REDACTED_SECRET]'));
    assert.ok(out.includes('[REDACTED_CIPHERTEXT]'));
    assert.ok(out.includes('Bearer [REDACTED_TOKEN]'));
    assert.ok(out.includes('password=[REDACTED]'));
    assert.ok(out.includes('api_key=[REDACTED]'));
    assert.ok(out.includes('notion_pat=[REDACTED]'));
  });

  await runCase('SAN02', 'Sanitization is idempotent on already-redacted content', () => {
    const raw = `Auth Bearer ${SYNTHETIC_MARKERS.bearer} password="${SYNTHETIC_MARKERS.passwordVal}" api_key=${SYNTHETIC_MARKERS.apiKeyVal} ${SYNTHETIC_MARKERS.openai}`;
    const once = BrainGovernance.sanitizeForBrain(raw);
    const twice = BrainGovernance.sanitizeForBrain(once);
    assert.equal(twice, once);
  });

  await runCase('SAN03', 'Sanitizes title BEFORE 120-char truncation including boundary-crossing markers', () => {
    const prefix = 'A'.repeat(110);
    const crossing = `${prefix} ${SYNTHETIC_MARKERS.openai} trailing context`;
    const candidate = toSanitizedLessonCandidate({
      title: crossing,
      summary: 'Boundary crossing regression test summary',
      reusableRule: 'Always redact before slicing titles.',
      evidence: 'src/agent/brain/BrainGovernance.ts',
    });
    assert.ok(candidate.title.length <= MAX_NOTION_TITLE_LENGTH);
    assertContainsNoSyntheticSecrets(candidate, 'boundary candidate');
    assert.equal(candidate.title.includes('SYNTHETIC'), false);
    assert.equal(candidate.title.includes('sk-proj'), false);
  });

  await runCase('SAN04', 'Multiple markers inside one multiline lesson are completely redacted', () => {
    const lesson: ParsedLesson = {
      title: `Multi ${SYNTHETIC_MARKERS.nvidia} and ${SYNTHETIC_MARKERS.notion}`,
      summary: `Line 1 ${SYNTHETIC_MARKERS.google}\nLine 2 password='${SYNTHETIC_MARKERS.passwordVal}'`,
      reusableRule: `Rule Bearer ${SYNTHETIC_MARKERS.bearer} and ${SYNTHETIC_MARKERS.cipher}`,
      evidence: `Evidence ${SYNTHETIC_MARKERS.openrouter} in test_suite`,
    };
    const candidate = toSanitizedLessonCandidate(lesson);
    assertContainsNoSyntheticSecrets(candidate, 'multiline candidate');
  });

  await runCase('SAN05', 'Rejects candidates containing only sensitive/redacted placeholder content', () => {
    const onlySecretTitle: BrainCandidateLearning = {
      id: 'c-secret-title',
      title: SYNTHETIC_MARKERS.openai,
      learningType: 'Updated Lesson',
      targetDatabase: 'Lessons & Bug Memory',
      summary: 'Meaningful technical summary for test',
      evidence: 'src/agent/brain/BrainGovernance.ts:55',
      confidence: 'High',
      isDurable: true,
    };
    assert.equal(BrainGovernance.evaluateCandidate(onlySecretTitle).approved, false);

    const onlySecretSummary: BrainCandidateLearning = {
      id: 'c-secret-summary',
      title: 'Valid technical title',
      learningType: 'Updated Lesson',
      targetDatabase: 'Lessons & Bug Memory',
      summary: SYNTHETIC_MARKERS.notion,
      evidence: 'src/agent/brain/BrainGovernance.ts:55',
      confidence: 'High',
      isDurable: true,
    };
    assert.equal(BrainGovernance.evaluateCandidate(onlySecretSummary).approved, false);

    const onlySecretEvidence: BrainCandidateLearning = {
      id: 'c-secret-evidence',
      title: 'Valid technical title',
      learningType: 'Updated Lesson',
      targetDatabase: 'Lessons & Bug Memory',
      summary: 'Valid technical summary about retry logic.',
      evidence: SYNTHETIC_MARKERS.nvidia,
      confidence: 'High',
      isDurable: true,
    };
    assert.equal(BrainGovernance.evaluateCandidate(onlySecretEvidence).approved, false);
  });

  await runCase('SAN06', 'Direct NotionBrainService.writeCandidateLearning independently protects Notion payloads, audit payloads, and console logs', async () => {
    const mock = createMockBrainService({});
    const cap = captureConsole();
    try {
      const unsafeCandidate: BrainCandidateLearning = {
        id: `raw_${SYNTHETIC_MARKERS.google}`,
        title: `Fix leak ${SYNTHETIC_MARKERS.openai}`,
        learningType: 'Updated Lesson',
        targetDatabase: 'Lessons & Bug Memory',
        summary: `Summary with ${SYNTHETIC_MARKERS.openrouter}`,
        reusableRule: `Rule with ${SYNTHETIC_MARKERS.nvidia}`,
        evidence: `Verified in src/server/services/brain/NotionBrainService.ts with ${SYNTHETIC_MARKERS.cipher}`,
        moduleName: `Mod ${SYNTHETIC_MARKERS.notion}`,
        sourceFiles: [`src/file_${SYNTHETIC_MARKERS.github}.ts`],
        confidence: 'High',
        isDurable: true,
        metadata: { nested: { auth: `Bearer ${SYNTHETIC_MARKERS.bearer}` } },
      };
      const res = await mock.service.writeCandidateLearning(unsafeCandidate);
      assert.equal(res.success, true);
      assert.equal(mock.createdRecords.length, 2); // record + audit
      assertContainsNoSyntheticSecrets(mock.createdRecords, 'Notion payloads & audit');
      assertContainsNoSyntheticSecrets(res, 'writeCandidateLearning return');
      assertContainsNoSyntheticSecrets(cap.getOutput(), 'console output');
    } finally {
      cap.restore();
    }
  });

  await runCase('SAN07', 'Generated candidates and audit log titles sanitize BEFORE substring truncation', () => {
    const cand = BrainGovernance.generateCandidateFromExecution({
      task: `Fix auth header ${SYNTHETIC_MARKERS.openai} handling`,
      filesModified: ['src/server/controllers/ChatController.ts'],
      reusableRule: `Never log Bearer ${SYNTHETIC_MARKERS.bearer} values.`,
      evidenceText: `Verified with ${SYNTHETIC_MARKERS.nvidia} synthetic fixture.`,
      moduleName: `Module ${SYNTHETIC_MARKERS.notion}`,
    });
    assert.ok(cand);
    assertContainsNoSyntheticSecrets(cand, 'generated candidate');
    const dec = BrainGovernance.evaluateCandidate(cand);
    assert.equal(dec.approved, true);
    const audit = BrainGovernance.createAuditLog(cand, dec, `Lessons & Bug Memory (${SYNTHETIC_MARKERS.google})`);
    assertContainsNoSyntheticSecrets(audit, 'generated audit log');
  });

  await runCase('SAN08', 'Failure and skip diagnostics redact upstream error messages', async () => {
    const mock = createMockBrainService({ failCreateOnTitleIncludes: 'TriggerFail' });
    const cap = captureConsole();
    try {
      const summary = await syncLessonsWithService(
        [
          {
            title: 'TriggerFail diagnostic safety',
            summary: 'Check failure path redaction',
            reusableRule: 'Keep failure diagnostics clean.',
            evidence: 'src/server/services/brain/lessonSyncHelper.ts',
          },
        ],
        mock.service,
      );
      assert.equal(summary.status, 'FAILED');
      assertContainsNoSyntheticSecrets(summary, 'failure summary');
      assertContainsNoSyntheticSecrets(cap.getOutput(), 'failure console output');
    } finally {
      cap.restore();
    }
  });

  await runCase('SAN09', 'Legitimate technical documentation remains readable and intact after sanitization', () => {
    const doc =
      'Use POST /api/keys/validate with keyId, enforce redirect: "manual", verify token efficiency, and keep SSE event: end terminal checks strict.';
    const out = BrainGovernance.sanitizeForBrain(doc);
    assert.equal(out, doc);
    assert.equal(BrainGovernance.hasMeaningfulSafeContent(out), true);
  });

  // ── PRC-F03: Pagination & Deduplication Matrix (N01–N20) ──────────────────

  const sampleLesson = (n: number): ParsedLesson => ({
    title: `Lesson ${n}`,
    summary: `Summary for lesson ${n}`,
    reusableRule: `Prevention rule number ${n} stays deterministic.`,
    evidence: `src/server/tests/brainLearningSync.test.ts:case-${n}`,
  });

  await runCase('N01', 'Empty database returns 0 records in 1 query', async () => {
    const mock = createMockBrainService({ recordsDb: [] });
    const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
    assert.equal(res.records.length, 0);
    assert.equal(res.pagesFetched, 1);
    assert.equal(mock.queryCalls.length, 1);
  });

  await runCase('N02', 'One page with fewer than 100 records completes in 1 query', async () => {
    const records = Array.from({ length: 12 }, (_, i) => makeNotionLessonRecord(`r-${i}`, `Existing ${i}`));
    const mock = createMockBrainService({ recordsDb: records });
    const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
    assert.equal(res.records.length, 12);
    assert.equal(res.pagesFetched, 1);
  });

  await runCase('N03', 'Exactly 100 records with has_more=false completes in 1 query', async () => {
    const records = Array.from({ length: 100 }, (_, i) => makeNotionLessonRecord(`r-${i}`, `Existing ${i}`));
    const mock = createMockBrainService({ recordsDb: records });
    const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
    assert.equal(res.records.length, 100);
    assert.equal(res.pagesFetched, 1);
  });

  await runCase('N04', '101 records across 2 pages retrieves all records', async () => {
    const records = Array.from({ length: 101 }, (_, i) => makeNotionLessonRecord(`r-${i}`, `Existing ${i}`));
    const mock = createMockBrainService({ recordsDb: records });
    const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
    assert.equal(res.records.length, 101);
    assert.equal(res.pagesFetched, 2);
    assert.equal(mock.queryCalls[1].options?.startCursor, '100');
  });

  await runCase('N05', 'Multiple pages exceeding 200 records (245 across 3 pages)', async () => {
    const records = Array.from({ length: 245 }, (_, i) => makeNotionLessonRecord(`r-${i}`, `Existing ${i}`));
    const mock = createMockBrainService({ recordsDb: records });
    const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
    assert.equal(res.records.length, 245);
    assert.equal(res.pagesFetched, 3);
  });

  await runCase('N06', 'Duplicate existing only on final page is skipped without creating duplicate', async () => {
    const records = Array.from({ length: 205 }, (_, i) =>
      makeNotionLessonRecord(`r-${i}`, i === 204 ? 'Lesson Final Page' : `Other ${i}`),
    );
    const mock = createMockBrainService({ recordsDb: records });
    const summary = await syncLessonsWithService(
      [{ title: 'Lesson Final Page', summary: 'Summary for final page duplicate check', reusableRule: 'Rule exists on final page.', evidence: 'test-n06-evidence' }],
      mock.service,
    );
    assert.equal(summary.status, 'OK');
    assert.equal(summary.pagesFetched, 3);
    assert.equal(summary.skipped, 1);
    assert.equal(summary.created, 0);
    assert.equal(mock.createdRecords.length, 0);
  });

  await runCase('N07', 'Empty intermediate page with valid next_cursor continues pagination', async () => {
    const mock = createMockBrainService({
      pages: [
        { results: [makeNotionLessonRecord('a', 'Alpha')], has_more: true, next_cursor: 'c1' },
        { results: [], has_more: true, next_cursor: 'c2' },
        { results: [makeNotionLessonRecord('b', 'Beta')], has_more: false, next_cursor: null },
      ],
    });
    const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
    assert.equal(res.records.length, 2);
    assert.equal(res.pagesFetched, 3);
  });

  await runCase('N08', 'Repeated cursor fails closed with PAGINATION_REPEATED_CURSOR and zero writes', async () => {
    const mock = createMockBrainService({
      pages: [
        { results: [makeNotionLessonRecord('a', 'Alpha')], has_more: true, next_cursor: 'loop' },
        { results: [makeNotionLessonRecord('b', 'Beta')], has_more: true, next_cursor: 'loop' },
      ],
    });
    const summary = await syncLessonsWithService([sampleLesson(8)], mock.service);
    assert.equal(summary.status, 'QUERY_FAILED');
    assert.match(summary.error || '', /PAGINATION_REPEATED_CURSOR/);
    assert.equal(mock.createdRecords.length, 0);
  });

  await runCase('N09', 'Missing cursor when has_more=true fails closed with PAGINATION_MISSING_CURSOR', async () => {
    const mock = createMockBrainService({
      pages: [{ results: [makeNotionLessonRecord('a', 'Alpha')], has_more: true, next_cursor: null }],
    });
    const summary = await syncLessonsWithService([sampleLesson(9)], mock.service);
    assert.equal(summary.status, 'QUERY_FAILED');
    assert.match(summary.error || '', /PAGINATION_MISSING_CURSOR/);
    assert.equal(mock.createdRecords.length, 0);
  });

  await runCase('N10', 'Query failure on second page prevents blind duplicate writes', async () => {
    const mock = createMockBrainService({
      pages: [
        { results: [makeNotionLessonRecord('a', 'Alpha')], has_more: true, next_cursor: 'c2' },
        { results: [], has_more: false, next_cursor: null, throwError: new Error(`Boom ${SYNTHETIC_MARKERS.notion}`) },
      ],
    });
    const summary = await syncLessonsWithService([sampleLesson(10)], mock.service);
    assert.equal(summary.status, 'QUERY_FAILED');
    assert.equal(summary.created, 0);
    assert.equal(mock.createdRecords.length, 0);
    assertContainsNoSyntheticSecrets(summary, 'N10 query failure');
  });

  await runCase('N11', 'Duplicate entries inside one input batch are created only once', async () => {
    const mock = createMockBrainService({ recordsDb: [] });
    const l = sampleLesson(11);
    const summary = await syncLessonsWithService([l, l], mock.service);
    assert.equal(summary.created, 1);
    assert.equal(summary.skipped, 1);
    assert.equal(mock.createdRecords.length, 2); // 1 lesson + 1 audit
  });

  await runCase('N12', 'Repeated sync with unchanged input is idempotent', async () => {
    const store: unknown[] = [];
    const mock = createMockBrainService({ recordsDb: store });
    const baseCreate = mock.provider.createRecord.bind(mock.provider);
    mock.provider.createRecord = async (dbId, props, children) => {
      const res = await baseCreate(dbId, props, children);
      if (dbId === 'db-lessons') {
        store.push({ id: (res as any).id, properties: props });
      }
      return res;
    };
    const l = sampleLesson(12);
    const run1 = await syncLessonsWithService([l], mock.service);
    const run2 = await syncLessonsWithService([l], mock.service);
    assert.equal(run1.created, 1);
    assert.equal(run2.created, 0);
    assert.equal(run2.skipped, 1);
  });

  await runCase('N13', 'Case, NFC Unicode, and repeated whitespace normalize identically', async () => {
    const mock = createMockBrainService({
      recordsDb: [makeNotionLessonRecord('r-1', '  Café   Retry   Rule  ')],
    });
    const summary = await syncLessonsWithService(
      [{ title: 'cafe\u0301 retry rule'.toUpperCase(), summary: 'Summary for unicode normalization check', reusableRule: 'Normalize unicode.', evidence: 'test-n13-evidence' }],
      mock.service,
    );
    assert.equal(summary.skipped, 1);
    assert.equal(summary.created, 0);
  });

  await runCase('N14', 'Long title (>120 chars) re-syncs without creating duplicate when stored title & rule match', async () => {
    const store: unknown[] = [];
    const mock = createMockBrainService({ recordsDb: store });
    const baseCreate = mock.provider.createRecord.bind(mock.provider);
    mock.provider.createRecord = async (dbId, props, children) => {
      const res = await baseCreate(dbId, props, children);
      if (dbId === 'db-lessons') {
        store.push({
          id: (res as any).id,
          properties: {
            Name: { title: [{ plain_text: (props as any).Name.title[0].text.content }] },
            'Reusable Rule': { rich_text: [{ plain_text: (props as any)['Reusable Rule'].rich_text[0].text.content }] },
            Evidence: { rich_text: [{ plain_text: (props as any).Evidence.rich_text[0].text.content }] },
          },
        });
      }
      return res;
    };
    const longLesson: ParsedLesson = {
      title: `${'Long Prefix '.repeat(12)}Exact Unique Ending A`,
      summary: 'Long title test',
      reusableRule: 'Keep long titles deduplicated safely via rule comparison.',
      evidence: 'test-n14-evidence',
    };
    assert.ok(longLesson.title.length > MAX_NOTION_TITLE_LENGTH);
    const run1 = await syncLessonsWithService([longLesson], mock.service);
    const run2 = await syncLessonsWithService([longLesson], mock.service);
    assert.equal(run1.created, 1);
    assert.equal(run2.created, 0);
    assert.equal(run2.skipped, 1);
  });

  await runCase('N15', 'Distinct lessons sharing identical 120-char truncated prefix are NOT falsely merged', async () => {
    const sharedPrefix = 'S'.repeat(125);
    const lessonA: ParsedLesson = {
      title: `${sharedPrefix} Alpha Ending`,
      summary: 'Alpha summary',
      reusableRule: 'Rule for Alpha branch only.',
      evidence: 'test-n15-alpha',
    };
    const lessonB: ParsedLesson = {
      title: `${sharedPrefix} Beta Ending`,
      summary: 'Beta summary',
      reusableRule: 'Rule for Beta branch only.',
      evidence: 'test-n15-beta',
    };
    const mock = createMockBrainService({
      recordsDb: [makeNotionLessonRecord('existing-a', lessonA.title.slice(0, 120), lessonA.reusableRule, lessonA.evidence)],
    });
    const summary = await syncLessonsWithService([lessonA, lessonB], mock.service);
    assert.equal(summary.skipped, 1);
    assert.equal(summary.created, 1);
    const createdTitle = extractNotionTitleText({ properties: mock.createdRecords[0].properties });
    assert.equal(createdTitle, lessonB.title.slice(0, 120));
  });

  await runCase('N16', 'Existing Notion title split across multiple rich-text fragments matches accurately', async () => {
    const mock = createMockBrainService({
      recordsDb: [makeNotionLessonRecord('r-frag', ['Multi ', 'Fragment ', 'Title'], 'Rule text')],
    });
    const summary = await syncLessonsWithService(
      [{ title: 'Multi Fragment Title', summary: 'Summary for multi-fragment title check', reusableRule: 'Rule text', evidence: 'test-n16-evidence' }],
      mock.service,
    );
    assert.equal(summary.skipped, 1);
    assert.equal(summary.created, 0);
  });

  await runCase('N17', 'Failed creation leaves lesson retryable on subsequent run', async () => {
    let shouldFail = true;
    const mock = createMockBrainService({ recordsDb: [] });
    const baseCreate = mock.provider.createRecord.bind(mock.provider);
    mock.provider.createRecord = async (dbId, props, children) => {
      if (dbId === 'db-lessons' && shouldFail) {
        shouldFail = false;
        throw new Error('Transient Notion 503');
      }
      return baseCreate(dbId, props, children);
    };
    const l = sampleLesson(17);
    const run1 = await syncLessonsWithService([l], mock.service);
    assert.equal(run1.failed, 1);
    assert.equal(run1.created, 0);
    const run2 = await syncLessonsWithService([l], mock.service);
    assert.equal(run2.created, 1);
    assert.equal(run2.failed, 0);
  });

  await runCase('N18', 'Dry-run performs zero external queries or writes', async () => {
    const mock = createMockBrainService({ recordsDb: [] });
    const summary = await syncLessonsWithService([sampleLesson(18)], mock.service, { dryRun: true });
    assert.equal(summary.status, 'DRY_RUN');
    assert.equal(mock.queryCalls.length, 0);
    assert.equal(mock.createdRecords.length, 0);
  });

  await runCase('N19', 'Sensitive titles are sanitized before comparison and distinct rules do not collide after redaction', async () => {
    const l1: ParsedLesson = {
      title: `Key leak ${SYNTHETIC_MARKERS.openai}`,
      summary: 'First leak lesson',
      reusableRule: 'Rule one prevents OpenAI leaks.',
      evidence: 'test-n19-evidence-1',
    };
    const l2: ParsedLesson = {
      title: `Key leak ${SYNTHETIC_MARKERS.openrouter}`,
      summary: 'Second distinct leak lesson',
      reusableRule: 'Rule two prevents OpenRouter leaks.',
      evidence: 'test-n19-evidence-2',
    };
    const id1 = computeCanonicalLessonIdentity(l1);
    const id2 = computeCanonicalLessonIdentity(l2);
    assertContainsNoSyntheticSecrets(id1, 'identity 1');
    assertContainsNoSyntheticSecrets(id2, 'identity 2');
    assert.notEqual(id1.contentFingerprint, id2.contentFingerprint);

    const mock = createMockBrainService({ recordsDb: [] });
    const summary = await syncLessonsWithService([l1, l2], mock.service);
    assert.equal(summary.created, 2);
    assert.equal(summary.skipped, 0);
    assertContainsNoSyntheticSecrets(mock.createdRecords, 'N19 created records');
  });

  await runCase('N20', 'Partial success and audit write failure are reported as PARTIAL_FAILURE', async () => {
    const mock = createMockBrainService({ recordsDb: [], failAudit: true });
    const summary = await syncLessonsWithService([sampleLesson(20)], mock.service);
    assert.equal(summary.created, 1);
    assert.equal(summary.auditFailures, 1);
    assert.equal(summary.status, 'PARTIAL_FAILURE');
  });

  // ── PRC-01.2: Durable Lesson Identity & Fail-Closed Pagination (N21–N25) ───

  await runCase('N21', 'Shared >120-char prefix with identical reusable rule creates both distinct lessons in either order', async () => {
    const sharedPrefix = 'S'.repeat(125);
    const lessonA: ParsedLesson = {
      title: `${sharedPrefix} Alpha`,
      summary: 'Test lesson summary',
      reusableRule: 'Use the same guard for both branches.',
      evidence: 'alpha fixture',
    };
    const lessonB: ParsedLesson = {
      ...lessonA,
      title: `${sharedPrefix} Beta`,
      evidence: 'beta fixture',
    };

    const runForward = createMockBrainService({ recordsDb: [] });
    const summaryFwd = await syncLessonsWithService([lessonA, lessonB], runForward.service);
    assert.equal(summaryFwd.status, 'OK');
    assert.equal(summaryFwd.created, 2);
    assert.equal(summaryFwd.skipped, 0);
    assert.equal(summaryFwd.ambiguous, 0);
    assert.equal(summaryFwd.failed, 0);
    const fwdLessons = runForward.createdRecords.filter((r) => r.databaseId === 'db-lessons');
    const fwdAudits = runForward.createdRecords.filter((r) => r.databaseId === 'db-log');
    assert.equal(fwdLessons.length, 2);
    assert.equal(fwdAudits.length, 2);

    const tagA = extractLessonIdentityTag(extractNotionRichText({ properties: fwdLessons[0].properties }, 'Evidence'));
    const tagB = extractLessonIdentityTag(extractNotionRichText({ properties: fwdLessons[1].properties }, 'Evidence'));
    assert.ok(tagA && /^[a-f0-9]{12}$/.test(tagA), 'Lesson A must persist a safe 12-hex title identity tag');
    assert.ok(tagB && /^[a-f0-9]{12}$/.test(tagB), 'Lesson B must persist a safe 12-hex title identity tag');
    assert.notEqual(tagA, tagB);

    const runReversed = createMockBrainService({ recordsDb: [] });
    const summaryRev = await syncLessonsWithService([lessonB, lessonA], runReversed.service);
    assert.equal(summaryRev.status, 'OK');
    assert.equal(summaryRev.created, 2);
    assert.equal(summaryRev.skipped, 0);
    assert.equal(summaryRev.ambiguous, 0);
    assert.equal(summaryRev.failed, 0);
    const revLessons = runReversed.createdRecords.filter((r) => r.databaseId === 'db-lessons');
    const revTagB = extractLessonIdentityTag(extractNotionRichText({ properties: revLessons[0].properties }, 'Evidence'));
    const revTagA = extractLessonIdentityTag(extractNotionRichText({ properties: revLessons[1].properties }, 'Evidence'));
    assert.equal(revTagA, tagA);
    assert.equal(revTagB, tagB);
  });

  await runCase('N22', 'Cross-run serialized identity persistence, idempotency, identical rule+evidence, and legacy ambiguity handling', async () => {
    const sharedPrefix = 'L'.repeat(126);
    const lessonA: ParsedLesson = {
      title: `${sharedPrefix} Alpha`,
      summary: 'Persistent long title A',
      reusableRule: 'Shared guard rule for distinct lessons.',
      evidence: 'shared-evidence-ref',
    };
    const lessonB: ParsedLesson = {
      title: `${sharedPrefix} Beta`,
      summary: 'Persistent long title B',
      reusableRule: 'Shared guard rule for distinct lessons.',
      evidence: 'shared-evidence-ref',
    };

    const serializeCreated = (id: string, props: Record<string, unknown>) => ({
      id,
      properties: {
        Name: { title: [{ plain_text: extractNotionTitleText({ properties: props }) }] },
        'Reusable Rule': { rich_text: [{ plain_text: extractNotionRichText({ properties: props }, 'Reusable Rule') }] },
        Evidence: { rich_text: [{ plain_text: extractNotionRichText({ properties: props }, 'Evidence') }] },
      },
    });

    // Run 1: persist serialized Notion rows (identical rule AND identical evidence!)
    const persistedStore: unknown[] = [];
    const makeFreshInstance = () => {
      const mock = createMockBrainService({ recordsDb: persistedStore });
      const baseCreate = mock.provider.createRecord.bind(mock.provider);
      mock.provider.createRecord = async (dbId, props, children) => {
        const res = await baseCreate(dbId, props, children);
        if (dbId === 'db-lessons') {
          persistedStore.push(serializeCreated((res as any).id, props));
        }
        return res;
      };
      return mock;
    };

    const m1 = makeFreshInstance();
    const run1 = await syncLessonsWithService([lessonA, lessonB], m1.service);
    assert.equal(run1.status, 'OK');
    assert.equal(run1.created, 2);
    assert.equal(persistedStore.length, 2);

    // Run 2: brand-new service instance reading ONLY serialized Notion rows
    const m2 = makeFreshInstance();
    const run2 = await syncLessonsWithService([lessonA, lessonB], m2.service);
    assert.equal(run2.status, 'OK');
    assert.equal(run2.created, 0);
    assert.equal(run2.skipped, 2);
    assert.equal(run2.ambiguous, 0);
    assert.equal(m2.createdRecords.length, 0); // zero lesson writes & zero audit writes

    // Run 3: reversed order on another fresh instance
    const m3 = makeFreshInstance();
    const run3 = await syncLessonsWithService([lessonB, lessonA], m3.service);
    assert.equal(run3.status, 'OK');
    assert.equal(run3.created, 0);
    assert.equal(run3.skipped, 2);
    assert.equal(m3.createdRecords.length, 0);

    // Adding extra evidence to the SAME long safe title stays idempotent (no duplicate spam)
    const m4 = makeFreshInstance();
    const run4 = await syncLessonsWithService(
      [{ ...lessonA, evidence: 'shared-evidence-ref; second-observation-ref' }],
      m4.service,
    );
    assert.equal(run4.created, 0);
    assert.equal(run4.skipped, 1);
    assert.equal(run4.ambiguous, 0);
    assert.equal(m4.createdRecords.length, 0);

    // Unicode + whitespace normalization + multi-fragment persisted title match
    const unicodeTitle = `  ${'U'.repeat(122)}   Café   Alpha  `;
    const m5Store: unknown[] = [];
    const m5a = createMockBrainService({ recordsDb: m5Store });
    const m5BaseCreate = m5a.provider.createRecord.bind(m5a.provider);
    m5a.provider.createRecord = async (dbId, props, children) => {
      const res = await m5BaseCreate(dbId, props, children);
      if (dbId === 'db-lessons') {
        const titleStr = extractNotionTitleText({ properties: props });
        m5Store.push({
          id: (res as any).id,
          properties: {
            Name: { title: [{ plain_text: titleStr.slice(0, 50) }, { plain_text: titleStr.slice(50) }] },
            'Reusable Rule': { rich_text: [{ plain_text: extractNotionRichText({ properties: props }, 'Reusable Rule') }] },
            Evidence: { rich_text: [{ plain_text: extractNotionRichText({ properties: props }, 'Evidence') }] },
          },
        });
      }
      return res;
    };
    const uRun1 = await syncLessonsWithService(
      [{ title: unicodeTitle, summary: 'Unicode long test', reusableRule: 'Normalize consistently.', evidence: 'unicode-ev' }],
      m5a.service,
    );
    assert.equal(uRun1.created, 1);
    const m5b = createMockBrainService({ recordsDb: m5Store });
    const uRun2 = await syncLessonsWithService(
      [{ title: `${'u'.repeat(122)} cafe\u0301 alpha`, summary: 'Unicode long test', reusableRule: 'Normalize consistently.', evidence: 'unicode-ev' }],
      m5b.service,
    );
    assert.equal(uRun2.created, 0);
    assert.equal(uRun2.skipped, 1);

    // Legacy truncated record with matching rule AND matching evidence -> confirmed_duplicate
    const legacyMatch = classifyLessonAgainstExisting(computeCanonicalLessonIdentity(lessonA), {
      id: 'legacy-1',
      title: lessonA.title.slice(0, 120),
      reusableRule: lessonA.reusableRule,
      evidence: lessonA.evidence,
    });
    assert.equal(legacyMatch, 'confirmed_duplicate');

    // Legacy truncated record with matching rule AND DIFFERENT evidence -> ambiguous (REVIEW_REQUIRED, 0 writes)
    const mLegacyAmb = createMockBrainService({
      recordsDb: [makeNotionLessonRecord('legacy-amb', lessonA.title.slice(0, 120), lessonA.reusableRule, 'different-legacy-evidence')],
    });
    const ambSummary = await syncLessonsWithService([lessonA], mLegacyAmb.service);
    assert.equal(ambSummary.status, 'REVIEW_REQUIRED');
    assert.equal(ambSummary.ambiguous, 1);
    assert.equal(ambSummary.skipped, 0);
    assert.equal(ambSummary.created, 0);
    assert.equal(mLegacyAmb.createdRecords.length, 0);
    assert.match(ambSummary.candidates[0].reason, /LESSON_IDENTITY_AMBIGUOUS/);

    // Short unambiguous title preserves compatible existing matching
    const mShort = createMockBrainService({
      recordsDb: [makeNotionLessonRecord('short-1', 'Short Classic Title', 'Short rule.', 'old-short-ev')],
    });
    const shortRes = await syncLessonsWithService(
      [{ title: 'Short Classic Title', summary: 'Updated short summary', reusableRule: 'Short rule.', evidence: 'new-short-ev' }],
      mShort.service,
    );
    assert.equal(shortRes.status, 'OK');
    assert.equal(shortRes.skipped, 1);
    assert.equal(shortRes.created, 0);
    assert.equal(mShort.createdRecords.length, 0);
  });

  await runCase('N23', 'Malformed initial pagination responses fail closed with zero writes (19 invalid + 4 valid controls)', async () => {
    const invalidFixtures: Array<{ label: string; response: unknown; code: RegExp }> = [
      { label: 'undefined', response: undefined, code: /PAGINATION_INVALID_RESPONSE/ },
      { label: 'null', response: null, code: /PAGINATION_INVALID_RESPONSE/ },
      { label: 'empty_object', response: {}, code: /PAGINATION_INVALID_RESULTS/ },
      { label: 'array', response: [], code: /PAGINATION_INVALID_RESPONSE/ },
      { label: 'string', response: 'invalid', code: /PAGINATION_INVALID_RESPONSE/ },
      { label: 'number', response: 42, code: /PAGINATION_INVALID_RESPONSE/ },
      { label: 'results_null', response: { results: null, has_more: false }, code: /PAGINATION_INVALID_RESULTS/ },
      { label: 'results_object', response: { results: {}, has_more: false }, code: /PAGINATION_INVALID_RESULTS/ },
      { label: 'results_string', response: { results: 'invalid', has_more: false }, code: /PAGINATION_INVALID_RESULTS/ },
      { label: 'missing_has_more', response: { results: [] }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'has_more_null', response: { results: [], has_more: null }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'has_more_string', response: { results: [], has_more: 'false' }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'has_more_zero', response: { results: [], has_more: 0 }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'has_more_one', response: { results: [], has_more: 1 }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'has_more_true_no_cursor', response: { results: [], has_more: true }, code: /PAGINATION_MISSING_CURSOR/ },
      { label: 'has_more_true_empty_cursor', response: { results: [], has_more: true, next_cursor: '' }, code: /PAGINATION_MISSING_CURSOR/ },
      { label: 'has_more_true_ws_cursor', response: { results: [], has_more: true, next_cursor: '   ' }, code: /PAGINATION_MISSING_CURSOR/ },
      { label: 'contradictory_terminal_cursor', response: { results: [], has_more: false, next_cursor: 'unexpected' }, code: /PAGINATION_INVALID_CURSOR/ },
      { label: 'error_payload', response: { object: 'error', status: 500, code: 'internal_server_error', message: `fail ${SYNTHETIC_MARKERS.notion}` }, code: /PAGINATION_INVALID_RESPONSE/ },
    ];

    for (const fx of invalidFixtures) {
      const mock = createMockBrainService({});
      mock.provider.queryDatabase = async () => fx.response;
      const summary = await syncLessonsWithService([sampleLesson(23)], mock.service);
      assert.equal(summary.status, 'QUERY_FAILED', `${fx.label} must return QUERY_FAILED`);
      assert.match(summary.error || '', fx.code, `${fx.label} error code mismatch`);
      assert.equal(summary.created, 0, `${fx.label} must create 0 lessons`);
      assert.equal(mock.createdRecords.length, 0, `${fx.label} must make 0 lesson/audit writes`);
      assertContainsNoSyntheticSecrets(summary, `N23-${fx.label}`);
    }

    // Valid negative controls (4 cases)
    const validControls: Array<{ label: string; pages: unknown[]; expectedCount: number; expectedPages: number }> = [
      { label: 'empty_terminal', pages: [{ results: [], has_more: false, next_cursor: null }], expectedCount: 0, expectedPages: 1 },
      { label: 'empty_terminal_absent_cursor', pages: [{ results: [], has_more: false }], expectedCount: 0, expectedPages: 1 },
      { label: 'non_empty_terminal', pages: [{ results: [makeNotionLessonRecord('ok-1', 'Valid One')], has_more: false, next_cursor: null }], expectedCount: 1, expectedPages: 1 },
      {
        label: 'empty_intermediate_multipage',
        pages: [
          { results: [makeNotionLessonRecord('ok-a', 'Page A')], has_more: true, next_cursor: 'cur-2' },
          { results: [], has_more: true, next_cursor: 'cur-3' },
          { results: [makeNotionLessonRecord('ok-b', 'Page B')], has_more: false, next_cursor: null },
        ],
        expectedCount: 2,
        expectedPages: 3,
      },
    ];
    for (const vc of validControls) {
      const mock = createMockBrainService({});
      let idx = 0;
      mock.provider.queryDatabase = async () => vc.pages[idx++];
      const res = await enumerateAllDatabaseRecords(mock.provider, 'db-lessons');
      assert.equal(res.records.length, vc.expectedCount, `${vc.label} record count`);
      assert.equal(res.pagesFetched, vc.expectedPages, `${vc.label} pagesFetched`);
    }
  });

  await runCase('N24', 'Malformed second or third page aborts enumeration atomically with zero writes (8 failure modes + positive control)', async () => {
    const laterFailures: Array<{ label: string; failAtPage: 2 | 3; pageOrThrow: unknown | Error; code: RegExp }> = [
      { label: 'p2_missing_results', failAtPage: 2, pageOrThrow: { has_more: false }, code: /PAGINATION_INVALID_RESULTS/ },
      { label: 'p2_null_results', failAtPage: 2, pageOrThrow: { results: null, has_more: false }, code: /PAGINATION_INVALID_RESULTS/ },
      { label: 'p2_missing_has_more', failAtPage: 2, pageOrThrow: { results: [] }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'p2_invalid_has_more', failAtPage: 2, pageOrThrow: { results: [], has_more: 'no' }, code: /PAGINATION_INVALID_HAS_MORE/ },
      { label: 'p2_missing_cursor', failAtPage: 2, pageOrThrow: { results: [], has_more: true, next_cursor: '' }, code: /PAGINATION_MISSING_CURSOR/ },
      { label: 'p2_repeated_cursor', failAtPage: 2, pageOrThrow: { results: [], has_more: true, next_cursor: 'cur-2' }, code: /PAGINATION_REPEATED_CURSOR/ },
      { label: 'p3_provider_throw', failAtPage: 3, pageOrThrow: new Error(`Boom ${SYNTHETIC_MARKERS.openai}`), code: /\[REDACTED_API_KEY\]/ },
      { label: 'p3_unidentifiable_record', failAtPage: 3, pageOrThrow: { results: [{ id: 'broken-row', properties: {} }], has_more: false, next_cursor: null }, code: /PAGINATION_INVALID_RECORD/ },
    ];

    for (const lf of laterFailures) {
      const mock = createMockBrainService({});
      let calls = 0;
      mock.provider.queryDatabase = async () => {
        calls += 1;
        if (calls === 1) return { results: [makeNotionLessonRecord('p1', 'Page One')], has_more: true, next_cursor: 'cur-2' };
        if (lf.failAtPage === 3 && calls === 2) return { results: [makeNotionLessonRecord('p2', 'Page Two')], has_more: true, next_cursor: 'cur-3' };
        if (lf.pageOrThrow instanceof Error) throw lf.pageOrThrow;
        return lf.pageOrThrow;
      };
      const summary = await syncLessonsWithService([sampleLesson(24)], mock.service);
      assert.equal(calls, lf.failAtPage, `${lf.label} query count`);
      assert.equal(summary.status, 'QUERY_FAILED', `${lf.label} status`);
      assert.match(summary.error || '', lf.code, `${lf.label} error diagnostic`);
      assert.equal(summary.created, 0, `${lf.label} created count`);
      assert.equal(mock.createdRecords.length, 0, `${lf.label} must produce 0 lesson/audit writes`);
      assertContainsNoSyntheticSecrets(summary, `N24-${lf.label}`);
    }

    // Positive control: valid 3-page enumeration succeeds and creates lesson
    const okMock = createMockBrainService({});
    let okCalls = 0;
    okMock.provider.queryDatabase = async () => {
      okCalls += 1;
      if (okCalls === 1) return { results: [makeNotionLessonRecord('p1', 'Page One')], has_more: true, next_cursor: 'cur-2' };
      if (okCalls === 2) return { results: [makeNotionLessonRecord('p2', 'Page Two')], has_more: true, next_cursor: 'cur-3' };
      return { results: [makeNotionLessonRecord('p3', 'Page Three')], has_more: false, next_cursor: null };
    };
    const okRes = await syncLessonsWithService([sampleLesson(24)], okMock.service);
    assert.equal(okCalls, 3);
    assert.equal(okRes.status, 'OK');
    assert.equal(okRes.pagesFetched, 3);
    assert.equal(okRes.existingCount, 3);
    assert.equal(okRes.created, 1);
  });

  await runCase('N25', 'Combined sanitization, durable identity, redaction collision safety, dry-run & query safety', async () => {
    const beyondPrefix = 'B'.repeat(130);
    const crossingPrefix = 'C'.repeat(115);

    const beyondSecretA: ParsedLesson = {
      title: `${beyondPrefix} ${SYNTHETIC_MARKERS.openai}`,
      summary: 'Secret beyond 120 chars A',
      reusableRule: 'Shared rule for redacted collision check.',
      evidence: 'redacted-ev-a',
    };
    const beyondSecretB: ParsedLesson = {
      title: `${beyondPrefix} ${SYNTHETIC_MARKERS.openrouter}`,
      summary: 'Secret beyond 120 chars B',
      reusableRule: 'Shared rule for redacted collision check.',
      evidence: 'redacted-ev-b',
    };
    const crossingLesson: ParsedLesson = {
      title: `${crossingPrefix} ${SYNTHETIC_MARKERS.nvidia} tail`,
      summary: 'Boundary crossing lesson',
      reusableRule: 'Redact before hashing or slicing.',
      evidence: `Evidence referencing ${SYNTHETIC_MARKERS.notion}`,
    };

    // Dry-run makes zero queries and zero writes, flags redacted collision honestly as ambiguous
    const dryMock = createMockBrainService({});
    const dry = await syncLessonsWithService([beyondSecretA, beyondSecretB, crossingLesson], dryMock.service, { dryRun: true });
    assert.equal(dry.status, 'DRY_RUN');
    assert.equal(dryMock.queryCalls.length, 0);
    assert.equal(dryMock.createdRecords.length, 0);
    assert.equal(dry.ambiguous, 1);
    assertContainsNoSyntheticSecrets(dry, 'N25 dry-run');

    // Sync persists crossing lesson safely, flags redacted collision as REVIEW_REQUIRED without merging
    const cap = captureConsole();
    try {
      const store: unknown[] = [];
      const mock = createMockBrainService({ recordsDb: store });
      const baseCreate = mock.provider.createRecord.bind(mock.provider);
      mock.provider.createRecord = async (dbId, props, children) => {
        const res = await baseCreate(dbId, props, children);
        if (dbId === 'db-lessons') {
          store.push({
            id: (res as any).id,
            properties: {
              Name: { title: [{ plain_text: extractNotionTitleText({ properties: props }) }] },
              'Reusable Rule': { rich_text: [{ plain_text: extractNotionRichText({ properties: props }, 'Reusable Rule') }] },
              Evidence: { rich_text: [{ plain_text: extractNotionRichText({ properties: props }, 'Evidence') }] },
            },
          });
        }
        return res;
      };

      const res = await syncLessonsWithService([beyondSecretA, beyondSecretB, crossingLesson], mock.service);
      assert.equal(res.status, 'REVIEW_REQUIRED');
      assert.equal(res.created, 2); // beyondSecretA + crossingLesson
      assert.equal(res.ambiguous, 1); // beyondSecretB flagged ambiguous (no silent merge!)
      assertContainsNoSyntheticSecrets(mock.createdRecords, 'N25 persisted payloads');
      assertContainsNoSyntheticSecrets(res, 'N25 summary');
      assertContainsNoSyntheticSecrets(cap.getOutput(), 'N25 console output');

      // Malformed pagination carrying sensitive synthetic cursor/payload leaks zero secrets & performs zero writes
      const badMock = createMockBrainService({});
      badMock.provider.queryDatabase = async () => ({
        results: [{ id: 'bad', properties: { Name: { title: [{ plain_text: SYNTHETIC_MARKERS.github }] } } }],
        has_more: false,
        next_cursor: `SECRET_CURSOR_${SYNTHETIC_MARKERS.notion}`,
      });
      const badRes = await syncLessonsWithService([crossingLesson], badMock.service);
      assert.equal(badRes.status, 'QUERY_FAILED');
      assert.equal(badMock.createdRecords.length, 0);
      assertContainsNoSyntheticSecrets(badRes, 'N25 bad pagination');
      assert.equal(String(badRes.error || '').includes('SECRET_CURSOR_'), false, 'raw cursor must never leak in diagnostic');
    } finally {
      cap.restore();
    }
  });

  // ── Developer Brain Parser & Isolation Checks ──────────────────────────────

  await runCase('ISO01', 'parseLessonsMarkdown parses current docs/brain/pages/Lessons.md cleanly', () => {
    const md = fs.readFileSync(path.resolve('docs/brain/pages/Lessons.md'), 'utf8');
    const parsed = parseLessonsMarkdown(md);
    assert.ok(parsed.length >= 3, `Expected >=3 structured lessons, got ${parsed.length}`);
    for (const p of parsed) {
      assert.ok(p.title.length > 0);
      assert.ok(p.reusableRule.length > 0);
      assert.ok(p.evidence.length > 0);
    }
  });

  await runCase('ISO02', 'Developer Brain governance stays pure and never leaks into client code', () => {
    const govSrc = fs.readFileSync(path.resolve('src/agent/brain/BrainGovernance.ts'), 'utf8');
    assert.equal(govSrc.includes('node:'), false);
    assert.equal(govSrc.includes('fetch('), false);
    assert.equal(typeof (BrainGovernance as any).executeTool, 'undefined');
    assert.equal(typeof (NotionBrainService.getInstance() as any).executeTool, 'undefined');
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\nBrain Learning Sync Suite Summary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error('Fatal error in brainLearningSync suite:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
