import crypto from 'node:crypto';
import { BrainGovernance } from '../../../agent/brain/BrainGovernance.js';
import type { BrainProvider } from '../../../agent/brain/BrainProvider.js';
import type { BrainCandidateLearning } from '../../../agent/brain/BrainTypes.js';
import type { NotionBrainService } from './NotionBrainService.js';

export const MAX_NOTION_TITLE_LENGTH = 120;
export const MAX_NOTION_RICH_TEXT_LENGTH = 1950;
export const DEFAULT_PAGINATION_PAGE_SIZE = 100;
export const DEFAULT_MAX_PAGINATION_PAGES = 100;

const LESSON_IDENTITY_TAG_RE = /\s*\[id:([a-f0-9]{12})\]\s*$/i;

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
  /** Normalized sanitized evidence text (with any trailing identity tag stripped). */
  normalizedEvidence: string;
  /** True when the sanitized title contains redaction markers. */
  hasRedactionInTitle: boolean;
  /**
   * Stable 12-hex-char SHA-256 tag derived strictly from the full sanitized normalized
   * title when truncation would lose distinguishing information (>120 chars, no redaction).
   * Persisted inside the existing Evidence rich-text property so identity survives
   * cross-run serialization without altering short titles or Notion's schema.
   */
  titleTag?: string;
  /** Short deterministic SHA-256 fingerprint derived strictly from sanitized fields. */
  contentFingerprint: string;
}

export interface ExistingLessonRecord {
  id?: string;
  title: string;
  reusableRule?: string;
  evidence?: string;
  identityTag?: string;
}

export type LessonMatchOutcome = 'confirmed_duplicate' | 'ambiguous' | 'distinct';

export interface LessonSyncSummary {
  status:
    | 'OK'
    | 'PARTIAL_FAILURE'
    | 'FAILED'
    | 'DRY_RUN'
    | 'NOTION_SYNC_SKIPPED'
    | 'QUERY_FAILED'
    | 'REVIEW_REQUIRED';
  parsed: number;
  approved: number;
  rejected: number;
  existingCount: number;
  created: number;
  skipped: number;
  ambiguous: number;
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
    action: 'dry_run_new' | 'dry_run_duplicate' | 'dry_run_ambiguous' | 'rejected' | 'skipped' | 'ambiguous' | 'created' | 'failed';
    recordId?: string;
    auditLogId?: string;
  }>;
}

export function extractLessonIdentityTag(evidence: string | undefined | null): string | undefined {
  if (!evidence) return undefined;
  const match = evidence.match(LESSON_IDENTITY_TAG_RE);
  return match ? match[1].toLowerCase() : undefined;
}

export function stripLessonIdentityTag(evidence: string | undefined | null): string {
  if (!evidence) return '';
  return evidence.replace(LESSON_IDENTITY_TAG_RE, '').trim();
}

export function formatEvidenceWithIdentityTag(safeEvidence: string, titleTag?: string): string {
  const cleanBody = stripLessonIdentityTag(safeEvidence);
  if (!titleTag) {
    return cleanBody.length > MAX_NOTION_RICH_TEXT_LENGTH
      ? cleanBody.slice(0, MAX_NOTION_RICH_TEXT_LENGTH)
      : cleanBody;
  }
  const suffix = ` [id:${titleTag}]`;
  const maxBodyLen = Math.max(0, MAX_NOTION_RICH_TEXT_LENGTH - suffix.length);
  const boundedBody = cleanBody.length > maxBodyLen ? cleanBody.slice(0, maxBodyLen).trimEnd() : cleanBody;
  return boundedBody ? `${boundedBody}${suffix}` : `[id:${titleTag}]`;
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
 * Semantics & collision policy (PRC-01.2):
 * - Always sanitizes BEFORE normalization, hashing, or truncation (zero raw secrets).
 * - Normalizes Unicode (NFC), trims, collapses repeated internal whitespace, and lowercases.
 * - Short unambiguous titles (<=120 chars, no redaction) preserve exact legacy matching
 *   with zero suffix appended.
 * - Long unambiguous titles (>120 chars, no redaction) derive a deterministic 12-hex-char
 *   SHA-256 title tag strictly from the full sanitized normalized title and persist it as
 *   `[id:<12hex>]` inside the existing Evidence rich-text field so distinct long titles
 *   remain distinguishable across process restarts even when their first 120 chars,
 *   reusable rule, and evidence body are identical. Because the tag depends only on the
 *   sanitized full title (not mutable evidence), adding extra evidence to the same long
 *   lesson remains idempotent.
 * - Titles containing redaction markers never receive a title-only tag because distinct
 *   secrets can redact to the same placeholder; they require matching rule and evidence,
 *   and are flagged `ambiguous` when evidence differs or is absent.
 * - Legacy truncated records (no `[id:...]` tag) match as `confirmed_duplicate` only when
 *   normalized title, rule, AND evidence all agree; matching truncated title + rule with
 *   missing or differing evidence returns `ambiguous` (`LESSON_IDENTITY_AMBIGUOUS`) instead
 *   of silently merging or rewriting history.
 */
export function computeCanonicalLessonIdentity(input: {
  title: string;
  summary?: string;
  reusableRule?: string;
  evidence?: string;
}): CanonicalLessonIdentity {
  const sanitizedFullTitle = BrainGovernance.sanitizeField(input.title, 2000);
  const storedTitle = BrainGovernance.sanitizeField(input.title, MAX_NOTION_TITLE_LENGTH);
  const fullNormalizedTitle = normalizeLessonIdentityText(sanitizedFullTitle);
  const storedTitleNormalized = normalizeLessonIdentityText(storedTitle);
  const normalizedRule = normalizeLessonIdentityText(input.reusableRule || input.summary || '');
  const strippedEvidence = stripLessonIdentityTag(input.evidence || '');
  const normalizedEvidence = normalizeLessonIdentityText(strippedEvidence);
  const hasRedactionInTitle = /\[redacted/i.test(fullNormalizedTitle);

  const titleTag =
    !hasRedactionInTitle && fullNormalizedTitle.length > MAX_NOTION_TITLE_LENGTH
      ? crypto.createHash('sha256').update(`title:v1:${fullNormalizedTitle}`).digest('hex').slice(0, 12)
      : undefined;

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
    titleTag,
    contentFingerprint,
  };
}

export function classifyLessonAgainstExisting(
  incoming: CanonicalLessonIdentity,
  existing: ExistingLessonRecord,
): LessonMatchOutcome {
  const existingTitleNorm = normalizeLessonIdentityText(existing.title);
  if (!existingTitleNorm) return 'distinct';

  const existingTag = existing.identityTag || extractLessonIdentityTag(existing.evidence);
  const existingRuleNorm = normalizeLessonIdentityText(existing.reusableRule || '');
  const existingEvidenceNorm = normalizeLessonIdentityText(stripLessonIdentityTag(existing.evidence || ''));

  // 1. Durable tag comparison when BOTH incoming and existing carry safe title identity tags.
  if (incoming.titleTag && existingTag) {
    return incoming.titleTag === existingTag ? 'confirmed_duplicate' : 'distinct';
  }

  // 2. If existing record is tagged as a specific long-title lesson and incoming is a different
  //    short/untagged or redacted lesson, never falsely merge across them.
  if (existingTag && !incoming.titleTag) {
    if (existingTitleNorm === incoming.fullNormalizedTitle && incoming.hasRedactionInTitle) {
      return 'ambiguous';
    }
    return 'distinct';
  }

  const isExactTitleMatch = existingTitleNorm === incoming.fullNormalizedTitle;
  const isTruncatedMatch =
    incoming.fullNormalizedTitle.length > MAX_NOTION_TITLE_LENGTH &&
    existingTitleNorm.length > 0 &&
    existingTitleNorm === incoming.storedTitleNormalized;

  if (!isExactTitleMatch && !isTruncatedMatch) {
    return 'distinct';
  }

  // 3. Redaction-induced title collision: never treat redacted title alone as identity.
  if (incoming.hasRedactionInTitle || /\[redacted/i.test(existingTitleNorm)) {
    if (incoming.normalizedRule && existingRuleNorm) {
      if (incoming.normalizedRule !== existingRuleNorm) return 'distinct';
      if (incoming.normalizedEvidence && existingEvidenceNorm) {
        return incoming.normalizedEvidence === existingEvidenceNorm ? 'confirmed_duplicate' : 'ambiguous';
      }
      return 'ambiguous';
    }
    if (incoming.normalizedEvidence && existingEvidenceNorm) {
      return incoming.normalizedEvidence === existingEvidenceNorm ? 'confirmed_duplicate' : 'ambiguous';
    }
    return 'ambiguous';
  }

  // 4. Legacy truncated record (existing has no [id:...] tag): match conservatively.
  if (isTruncatedMatch) {
    if (incoming.normalizedRule && existingRuleNorm) {
      if (incoming.normalizedRule !== existingRuleNorm) {
        return 'distinct';
      }
      if (incoming.normalizedEvidence && existingEvidenceNorm && incoming.normalizedEvidence === existingEvidenceNorm) {
        return 'confirmed_duplicate';
      }
      return 'ambiguous';
    }
    if (!existingRuleNorm && !existingEvidenceNorm) {
      return 'ambiguous';
    }
    return 'distinct';
  }

  // 5. Ordinary unambiguous short exact title match.
  return 'confirmed_duplicate';
}

export function doesLessonMatchExisting(
  incoming: CanonicalLessonIdentity,
  existing: ExistingLessonRecord,
): boolean {
  return classifyLessonAgainstExisting(incoming, existing) === 'confirmed_duplicate';
}

export function classifyLessonInBatch(
  incoming: CanonicalLessonIdentity,
  seen: CanonicalLessonIdentity,
): LessonMatchOutcome {
  if (incoming.titleTag && seen.titleTag) {
    return incoming.titleTag === seen.titleTag ? 'confirmed_duplicate' : 'distinct';
  }
  if (incoming.fullNormalizedTitle !== seen.fullNormalizedTitle) {
    return 'distinct';
  }
  if (incoming.hasRedactionInTitle || seen.hasRedactionInTitle) {
    if (incoming.normalizedRule !== seen.normalizedRule) return 'distinct';
    if (incoming.normalizedEvidence && seen.normalizedEvidence) {
      return incoming.normalizedEvidence === seen.normalizedEvidence ? 'confirmed_duplicate' : 'ambiguous';
    }
    return 'ambiguous';
  }
  return 'confirmed_duplicate';
}

export function doesLessonMatchInBatch(
  incoming: CanonicalLessonIdentity,
  seen: CanonicalLessonIdentity,
): boolean {
  return classifyLessonInBatch(incoming, seen) === 'confirmed_duplicate';
}

export function toSanitizedLessonCandidate(lesson: ParsedLesson): BrainCandidateLearning {
  const safeTitle = BrainGovernance.sanitizeField(lesson.title, MAX_NOTION_TITLE_LENGTH);
  const safeSummary = BrainGovernance.sanitizeField(lesson.summary, 2000);
  const safeRule = BrainGovernance.sanitizeField(lesson.reusableRule, 2000);
  const safeEvidenceRaw = BrainGovernance.sanitizeField(lesson.evidence, 2000);
  const identity = computeCanonicalLessonIdentity(lesson);
  const safeEvidence = formatEvidenceWithIdentityTag(safeEvidenceRaw, identity.titleTag);
  const safeIdSuffix = identity.titleTag || identity.contentFingerprint;

  return BrainGovernance.sanitizeCandidate({
    id: `lesson_${safeIdSuffix}`,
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

function validatePaginationPageResponse(
  res: unknown,
  pageNumber: number,
  seenCursors: Set<string>,
  currentCursor: string | undefined,
): { pageResults: unknown[]; nextCursor?: string } {
  if (res === null || typeof res !== 'object' || Array.isArray(res)) {
    throw new Error(`PAGINATION_INVALID_RESPONSE: page ${pageNumber} returned a non-object response`);
  }

  const obj = res as Record<string, unknown>;

  if (obj.object === 'error' || (typeof obj.status === 'number' && obj.status >= 400 && !Array.isArray(obj.results))) {
    throw new Error(`PAGINATION_INVALID_RESPONSE: page ${pageNumber} returned an upstream error payload`);
  }

  if (!Object.prototype.hasOwnProperty.call(obj, 'results') || !Array.isArray(obj.results)) {
    throw new Error(`PAGINATION_INVALID_RESULTS: page ${pageNumber} missing required results array`);
  }

  if (!Object.prototype.hasOwnProperty.call(obj, 'has_more') || typeof obj.has_more !== 'boolean') {
    throw new Error(`PAGINATION_INVALID_HAS_MORE: page ${pageNumber} missing required boolean has_more`);
  }

  for (let i = 0; i < obj.results.length; i += 1) {
    const row = obj.results[i];
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`PAGINATION_INVALID_RECORD: page ${pageNumber} index ${i} is not a valid record object`);
    }
  }

  if (obj.has_more === false) {
    if (
      Object.prototype.hasOwnProperty.call(obj, 'next_cursor') &&
      obj.next_cursor !== null &&
      obj.next_cursor !== undefined
    ) {
      throw new Error(`PAGINATION_INVALID_CURSOR: page ${pageNumber} returned contradictory next_cursor with has_more=false`);
    }
    return { pageResults: obj.results, nextCursor: undefined };
  }

  const nextCursor = obj.next_cursor;
  if (typeof nextCursor !== 'string' || !nextCursor.trim()) {
    throw new Error(`PAGINATION_MISSING_CURSOR: page ${pageNumber} reported has_more=true without a valid next_cursor`);
  }

  if (seenCursors.has(nextCursor) || nextCursor === currentCursor) {
    throw new Error(`PAGINATION_REPEATED_CURSOR: page ${pageNumber} returned a repeated pagination cursor`);
  }

  return { pageResults: obj.results, nextCursor };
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

    const res = await provider.queryDatabase(databaseId, {
      pageSize,
      ...(cursor ? { startCursor: cursor } : {}),
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.sorts ? { sorts: options.sorts } : {}),
    });

    pagesFetched += 1;
    const { pageResults, nextCursor } = validatePaginationPageResponse(res, pagesFetched, seenCursors, cursor);

    for (const row of pageResults) {
      records.push(row);
    }

    if (!nextCursor) {
      break;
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

  for (let i = 0; i < records.length; i += 1) {
    const item = records[i] as Record<string, unknown>;
    const props = item?.properties;
    if (!props || typeof props !== 'object' || Array.isArray(props)) {
      throw new Error(`PAGINATION_INVALID_RECORD: record index ${i} missing properties object`);
    }
    const titleProp = (props as Record<string, any>).Name?.title;
    if (!Array.isArray(titleProp)) {
      throw new Error(`PAGINATION_INVALID_RECORD: record index ${i} missing Name.title array`);
    }
    const title = extractNotionTitleText(item);
    if (!title.trim()) {
      throw new Error(`PAGINATION_INVALID_RECORD: record index ${i} missing identifiable title`);
    }
    const evidence = extractNotionRichText(item, 'Evidence');
    parsed.push({
      id: typeof item.id === 'string' ? item.id : undefined,
      title,
      reusableRule: extractNotionRichText(item, 'Reusable Rule'),
      evidence,
      identityTag: extractLessonIdentityTag(evidence),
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
    ambiguous: 0,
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
      const batchOutcomes = seenInBatch.map((seen) => classifyLessonInBatch(identity, seen));
      if (batchOutcomes.includes('confirmed_duplicate')) {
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
      if (batchOutcomes.includes('ambiguous')) {
        summary.ambiguous += 1;
        summary.candidates.push({
          title: candidate.title,
          reusableRule: candidate.reusableRule || '',
          evidence: candidate.evidence,
          approved: true,
          reason: 'LESSON_IDENTITY_AMBIGUOUS: collides with another candidate in current batch after redaction',
          action: 'dry_run_ambiguous',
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

    const existingOutcomes = existingRecords.map((rec) => classifyLessonAgainstExisting(identity, rec));
    const batchOutcomes = seenInBatch.map((seen) => classifyLessonInBatch(identity, seen));

    if (existingOutcomes.includes('confirmed_duplicate')) {
      summary.skipped += 1;
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: 'Already in Notion',
        action: 'skipped',
      });
      continue;
    }

    if (batchOutcomes.includes('confirmed_duplicate')) {
      summary.skipped += 1;
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: 'Duplicate within current batch',
        action: 'skipped',
      });
      continue;
    }

    if (existingOutcomes.includes('ambiguous') || batchOutcomes.includes('ambiguous')) {
      summary.ambiguous += 1;
      summary.candidates.push({
        title: candidate.title,
        reusableRule: candidate.reusableRule || '',
        evidence: candidate.evidence,
        approved: true,
        reason: existingOutcomes.includes('ambiguous')
          ? 'LESSON_IDENTITY_AMBIGUOUS: matches existing truncated or redacted record without conclusive equivalence; review required'
          : 'LESSON_IDENTITY_AMBIGUOUS: collides with another candidate in current batch after redaction; review required',
        action: 'ambiguous',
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
        identityTag: identity.titleTag,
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
  } else if (summary.ambiguous > 0) {
    summary.status = 'REVIEW_REQUIRED';
  } else {
    summary.status = 'OK';
  }

  return summary;
}
