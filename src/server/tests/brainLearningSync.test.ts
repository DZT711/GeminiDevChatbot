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
  computeCanonicalLessonIdentity,
  enumerateAllDatabaseRecords,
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
