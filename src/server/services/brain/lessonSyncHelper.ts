import crypto from 'node:crypto';
import { BrainGovernance } from '../../../agent/brain/BrainGovernance.js';
import type { BrainProvider } from '../../../agent/brain/BrainProvider.js';
import type { BrainCandidateLearning } from '../../../agent/brain/BrainTypes.js';
import type { NotionBrainService } from './NotionBrainService.js';

export const MAX_NOTION_TITLE_LENGTH = 120;
export const DEFAULT_PAGINATION_PAGE_SIZE = 100;
export const DEFAULT_MAX_PAGINATION_PAGES = 100;

export interface ParsedLesson {
  title: string;
  summary: string;
  reusableRule: string;
  evidence: string;
}

export interface CanonicalLessonIdentity {
  /** Safe title truncated to Notion's title field length (sanitized BEFORE truncation). */
  storedTitle: string;
  /** Normalized full sanitized title (NFC, collapsed whitespace, trimmed, lowercase). */
  fullNormalizedTitle: string;
  /** Normalized sanitized truncated title for compatibility with stored 120-char records. */
  storedTitleNormalized: string;
  /** Normalized sanitized reusable rule text. */
  normalizedRule: string;
  /** Normalized sanitized evidence text. */
  normalizedEvidence: string;
  /** True when the sanitized title contains redaction markers. */
  hasRedactionInTitle: boolean;
  /** Short deterministic SHA-256 fingerprint derived strictly from sanitized fields. */
  contentFingerprint: string;
}

export interface ExistingLessonRecord {
  id?: string;
  title: string;
  reusableRule?: string;
  evidence?: string;
}

export interface LessonSyncSummary {
  status: 'OK' | 'PARTIAL_FAILURE' | 'FAILED' | 'DRY_RUN' | 'NOTION_SYNC_SKIPPED' | 'QUERY_FAILED';
  parsed: number;
  approved: number;
  rejected: number;
  existingCount: number;
  created: number;
  skipped: number;
  failed: number;
  auditFailures: number;
  pagesFetched: number;
  error?: string;
  candidates: Array<{
    title: string;
    reusableRule: string;
    evidence: string;
    approved: boolean;
    reason: string;
    action: 'dry_run_new' | 'dry_run_duplicate' | 'rejected' | 'skipped' | 'created' | 'failed';
    recordId?: string;
    auditLogId?: string;
  }>;
}

export function parseLessonsMarkdown(markdown: string): ParsedLesson[] {
  const lines = markdown.split(/\r?\n/);
  const lessons: ParsedLesson[] = [];
  let current: Partial<ParsedLesson> | null = null;

  const flush = () => {
    if (current?.title && current.reusableRule && current.evidence) {
      lessons.push({
        title: current.title,
        summary: current.summary || current.reusableRule,
        reusableRule: current.reusableRule,
        evidence: current.evidence,
      });
    }
    current = null;
  };

  for (const line of lines) {
    const titleMatch = line.match(/^\s*-\s+\*\*([^*]+)\*\*\s*\(/);
    if (titleMatch) {
      flush();
      current = { title: titleMatch[1].trim() };
      continue;
    }
    if (!current) continue;

    const mistakeMatch = line.match(/^\s*-\s+\*\*Mistake\*\*:\s*(.+)$/);
    if (mistakeMatch) {
      current.summary = mistakeMatch[1].trim();
      continue;
    }
    const ruleMatch = line.match(/^\s*-\s+\*\*Prevention Rule\*\*:\s*(.+)$/);
    if (ruleMatch) {
      current.reusableRule = ruleMatch[1].trim();
      continue;
    }
    const guardMatch = line.match(/^\s*-\s+\*\*Guard\*\*:\s*(.+)$/);
    if (guardMatch) {
      current.evidence = guardMatch[1].trim();
      continue;
    }
    if (/^\s*-\s+##/.test(line)) {
      flush();
    }
  }
  flush();
  return lessons;
}

export function extractNotionPlainText(fragments: unknown): string {
  if (!Array.isArray(fragments)) return '';
  return fragments
    .map((frag: any) => {
      if (typeof frag?.plain_text === 'string') return frag.plain_text;
      if (typeof frag?.text?.content === 'string') return frag.text.content;
      return '';
    })
    .join('');
}

export function extractNotionTitleText(item: unknown): string {
  const rec = item as any;
  return extractNotionPlainText(rec?.properties?.Name?.title);
}

export function extractNotionRichText(item: unknown, propertyName: string): string {
  const rec = item as any;
  return extractNotionPlainText(rec?.properties?.[propertyName]?.rich_text);
}

export function normalizeLessonIdentityText(value: string | undefined | null): string {
  if (!value) return '';
  return BrainGovernance.sanitizeField(value, 2000)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Deterministic safe canonical identity shared across parsing, single-lesson CLI input,
 * existing Notion records, candidate construction, same-run deduplication, repeated sync,
 * and dry-run reporting.
 *
 * Semantics & collision policy:
 * - Always sanitizes BEFORE normalization or truncation (zero raw secrets in identities).
 * - Normalizes Unicode (NFC), trims, collapses repeated internal whitespace, and lowercases.
 * - Full sanitized titles are preserved for comparison so distinct titles sharing a
 *   120-character prefix are NEVER falsely merged.
 * - Titles containing redaction markers additionally require matching normalized reusable
 *   rule (or evidence if rule absent) so two distinct sensitive titles that redact to the
 *   same placeholder are NOT silently merged.
 * - When an existing Notion record title is truncated to 120 characters, it matches an
 *   incoming >120-character lesson ONLY when the normalized sanitized reusable rule also
 *   matches (preserving N14 re-sync idempotence without N15 false merging).
 */
export function computeCanonicalLessonIdentity(input: {
  title: string;
  summary?: string;
  reusableRule?: string;
  evidence?: string;
}): CanonicalLessonIdentity {
  const storedTitle = BrainGovernance.sanitizeField(input.title, MAX_NOTION_TITLE_LENGTH);
  const fullNormalizedTitle = normalizeLessonIdentityText(input.title);
  const storedTitleNormalized = normalizeLessonIdentityText(storedTitle);
  const normalizedRule = normalizeLessonIdentityText(input.reusableRule || input.summary || '');
  const normalizedEvidence = normalizeLessonIdentityText(input.evidence || '');
  const hasRedactionInTitle = /\[redacted/i.test(fullNormalizedTitle);
  const contentFingerprint = crypto
    .createHash('sha256')
    .update(`${fullNormalizedTitle}\n${normalizedRule}\n${normalizedEvidence}`)
    .digest('hex')
    .slice(0, 16);

  return {
    storedTitle,
    fullNormalizedTitle,
    storedTitleNormalized,
    normalizedRule,
    normalizedEvidence,
    hasRedactionInTitle,
    contentFingerprint,
  };
}

export function doesLessonMatchExisting(
  incoming: CanonicalLessonIdentity,
  existing: ExistingLessonRecord,
): boolean {
  const existingTitleNorm = normalizeLessonIdentityText(existing.title);
  if (!existingTitleNorm) return false;

  const existingRuleNorm = normalizeLessonIdentityText(existing.reusableRule || '');
  const existingEvidenceNorm = normalizeLessonIdentityText(existing.evidence || '');
  const isTruncatedMatch =
    incoming.fullNormalizedTitle.length > MAX_NOTION_TITLE_LENGTH &&
    existingTitleNorm.length > 0 &&
    existingTitleNorm === incoming.storedTitleNormalized;
  const isExactTitleMatch = existingTitleNorm === incoming.fullNormalizedTitle;

  if (!isExactTitleMatch && !isTruncatedMatch) {
    return false;
  }

  // Redacted titles can collapse distinct lessons into the same placeholder; require rule/evidence agreement.
  if (incoming.hasRedactionInTitle || /\[redacted/i.test(existingTitleNorm)) {
    if (incoming.normalizedRule && existingRuleNorm) {
      return incoming.normalizedRule === existingRuleNorm;
    }
    if (incoming.normalizedEvidence && existingEvidenceNorm) {
      return incoming.normalizedEvidence === existingEvidenceNorm;
    }
    return false;
  }

  // Truncated stored title matches ONLY if the normalized rule also matches (avoids N15 false merge).
  if (isTruncatedMatch) {
    return Boolean(incoming.normalizedRule && existingRuleNorm && incoming.normalizedRule === existingRuleNorm);
  }

  return true;
}

export function doesLessonMatchInBatch(
  incoming: CanonicalLessonIdentity,
  seen: CanonicalLessonIdentity,
): boolean {
  if (incoming.fullNormalizedTitle !== seen.fullNormalizedTitle) {
    return false;
  }
  if (incoming.hasRedactionInTitle || seen.hasRedactionInTitle) {
    if (incoming.normalizedRule !== seen.normalizedRule) return false;
    return incoming.normalizedEvidence === seen.normalizedEvidence;
  }
  return true;
}

export function toSanitizedLessonCandidate(lesson: ParsedLesson): BrainCandidateLearning {
  const safeTitle = BrainGovernance.sanitizeField(lesson.title, MAX_NOTION_TITLE_LENGTH);
  const safeSummary = BrainGovernance.sanitizeField(lesson.summary, 2000);
  const safeRule = BrainGovernance.sanitizeField(lesson.reusableRule, 2000);
  const safeEvidence = BrainGovernance.sanitizeField(lesson.evidence, 2000);
  const identity = computeCanonicalLessonIdentity(lesson);

  return BrainGovernance.sanitizeCandidate({
    id: `lesson_${identity.contentFingerprint}`,
    title: safeTitle,
    learningType: 'Updated Lesson',
    targetDatabase: 'Lessons & Bug Memory',
    summary: safeSummary,
    evidence: safeEvidence,
    confidence: 'High',
    isDurable: true,
    reusableRule: safeRule,
    moduleName: 'DevGenie Self-Learning',
  });
}

export async function enumerateAllDatabaseRecords(
  provider: BrainProvider,
  databaseId: string,
  options?: {
    pageSize?: number;
    maxPages?: number;
    filter?: Record<string, unknown>;
    sorts?: unknown[];
  },
): Promise<{ records: unknown[]; pagesFetched: number }> {
  const pageSize = options?.pageSize ?? DEFAULT_PAGINATION_PAGE_SIZE;
  const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGINATION_PAGES;
  const records: unknown[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let pagesFetched = 0;

  while (true) {
    if (pagesFetched >= maxPages) {
      throw new Error(`PAGINATION_PAGE_LIMIT_EXCEEDED: exceeded ${maxPages} pages while querying database`);
    }

    const res = (await provider.queryDatabase(databaseId, {
      pageSize,
      ...(cursor ? { startCursor: cursor } : {}),
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.sorts ? { sorts: options.sorts } : {}),
    })) as any;

    pagesFetched += 1;
    const pageResults = Array.isArray(res?.results) ? res.results : [];
    for (const row of pageResults) {
      records.push(row);
    }

    if (res?.has_more !== true) {
      break;
    }

    const nextCursor = res?.next_cursor;
    if (typeof nextCursor !== 'string' || !nextCursor.trim()) {
      throw new Error('PAGINATION_MISSING_CURSOR: database reported has_more=true without a valid next_cursor');
    }

    if (seenCursors.has(nextCursor) || nextCursor === cursor) {
      throw new Error('PAGINATION_REPEATED_CURSOR: database returned a repeated pagination cursor');
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return { records, pagesFetched };
}

export async function fetchExistingLessonRecords(
  brainService: NotionBrainService,
  options?: { pageSize?: number; maxPages?: number },
): Promise<{ records: ExistingLessonRecord[]; pagesFetched: number }> {
  const lessonsDbId = brainService.dbMap?.lessonsDbId;
  if (!lessonsDbId || !brainService.isConfigured()) {
    return { records: [], pagesFetched: 0 };
  }

  const provider = brainService.getBrainProvider();
  const { records, pagesFetched } = await enumerateAllDatabaseRecords(provider, lessonsDbId, options);
  const parsed: ExistingLessonRecord[] = [];

  for (const item of records) {
    const title = extractNotionTitleText(item);
    if (!title.trim()) continue;
    parsed.push({
      id: typeof (item as any)?.id === 'string' ? (item as any).id : undefined,
      title,
      reusableRule: extractNotionRichText(item, 'Reusable Rule'),
      evidence: extractNotionRichText(item, 'Evidence'),
    });
  }

  return { records: parsed, pagesFetched };
}

export async function syncLessonsWithService(
  lessons: ParsedLesson[],
  brainService: NotionBrainService | null,
  options?: { dryRun?: boolean; pageSize?: number; maxPages?: number },
): Promise<LessonSyncSummary> {
  const dryRun = Boolean(options?.dryRun);
  const summary: LessonSyncSummary = {
    status: dryRun ? 'DRY_RUN' : 'OK',
    parsed: lessons.length,
    approved: 0,
    rejected: 0,
    existingCount: 0,
    created: 0,
    skipped: 0,
    failed: 0,
    auditFailures: 0,
    pagesFetched: 0,
    candidates: [],
  };

  if (dryRun) {
    const seenInBatch: CanonicalLessonIdentity[] = [];
    for (const lesson of lessons) {
      const identity = computeCanonicalLessonIdentity(lesson);
      const candidate = toSanitizedLessonCandidate(lesson);
      const decision = BrainGovernance.evaluateCandidate(candidate);

      if (!decision.approved) {
        summary.rejected += 1;
        summary.candidates.push({
          title: candidate.title,
          reusableRule: candidate.reusableRule || '',
          evidence: candidate.evidence,
          approved: false,
          reason: BrainGovernance.sanitizeDiagnostic(decision.reason),
          action: 'rejected',
        });
        continue;
      }

      summary.approved += 1;
      const isBatchDup = seenInBatch.some((seen) => doesLessonMatchInBatch(identity, seen));
      if (isBatchDup) {
        summary.skipped += 1;
        summary.candidates.push({
          title: candidate.title,
          reusableRule: candidate.reusableRule || '',
          evidence: candidate.evidence,
          approved: true,
          reason: 'Duplicate within current batch',
          action: 'dry_run_duplicate',
        });
        continue;
      }

      seenInBatch.push(identity);
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: BrainGovernance.sanitizeDiagnostic(decision.reason),
        action: 'dry_run_new',
      });
    }
    return summary;
  }

  if (!brainService || !brainService.isConfigured() || !brainService.dbMap?.lessonsDbId) {
    summary.status = 'NOTION_SYNC_SKIPPED';
    summary.error = 'NOTION_PAT or database map (db_map.json / test_db_map.json) is not configured.';
    return summary;
  }

  let existingRecords: ExistingLessonRecord[] = [];
  try {
    const fetched = await fetchExistingLessonRecords(brainService, {
      pageSize: options?.pageSize,
      maxPages: options?.maxPages,
    });
    existingRecords = fetched.records;
    summary.existingCount = existingRecords.length;
    summary.pagesFetched = fetched.pagesFetched;
  } catch (err) {
    summary.status = 'QUERY_FAILED';
    summary.error = BrainGovernance.sanitizeDiagnostic(err, 'Failed to enumerate existing Notion lessons');
    return summary;
  }

  const seenInBatch: CanonicalLessonIdentity[] = [];

  for (const lesson of lessons) {
    const identity = computeCanonicalLessonIdentity(lesson);
    const candidate = toSanitizedLessonCandidate(lesson);
    const decision = BrainGovernance.evaluateCandidate(candidate);

    if (!decision.approved) {
      summary.rejected += 1;
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: false,
        reason: BrainGovernance.sanitizeDiagnostic(decision.reason),
        action: 'rejected',
      });
      continue;
    }

    summary.approved += 1;

    const alreadyPersisted = existingRecords.some((rec) => doesLessonMatchExisting(identity, rec));
    const alreadySeenInBatch = seenInBatch.some((seen) => doesLessonMatchInBatch(identity, seen));
    if (alreadyPersisted || alreadySeenInBatch) {
      summary.skipped += 1;
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: alreadyPersisted ? 'Already in Notion' : 'Duplicate within current batch',
        action: 'skipped',
      });
      continue;
    }

    const result = await brainService.writeCandidateLearning(candidate);
    if (result.success) {
      summary.created += 1;
      if (!result.auditLogId) {
        summary.auditFailures += 1;
      }
      // Record persisted identity ONLY after confirmed write success so failed items stay retryable.
      existingRecords.push({
        id: result.recordId,
        title: candidate.title,
        reusableRule: candidate.reusableRule,
        evidence: candidate.evidence,
      });
      seenInBatch.push(identity);
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: result.auditLogId ? 'Created with audit log' : 'Created without audit log (audit write failed)',
        action: 'created',
        recordId: result.recordId,
        auditLogId: result.auditLogId,
      });
    } else {
      summary.failed += 1;
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: BrainGovernance.sanitizeDiagnostic(result.error, 'Write failed'),
        action: 'failed',
      });
    }
  }

  if (summary.failed > 0 && summary.created === 0) {
    summary.status = 'FAILED';
  } else if (summary.failed > 0 || summary.auditFailures > 0) {
    summary.status = 'PARTIAL_FAILURE';
  } else {
    summary.status = 'OK';
  }

  return summary;
}
