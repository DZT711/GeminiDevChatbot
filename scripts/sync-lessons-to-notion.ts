import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { BrainGovernance } from '../src/agent/brain/BrainGovernance.js';
import type { BrainCandidateLearning } from '../src/agent/brain/BrainTypes.js';
import { NotionBrainService } from '../src/server/services/brain/NotionBrainService.js';

interface ParsedLesson {
  title: string;
  summary: string;
  reusableRule: string;
  evidence: string;
}

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function parseLessonsMarkdown(markdown: string): ParsedLesson[] {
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

async function fetchExistingLessonTitles(brainService: NotionBrainService): Promise<Set<string>> {
  const titles = new Set<string>();
  const lessonsDbId = brainService.dbMap?.lessonsDbId;
  if (!lessonsDbId || !brainService.isConfigured()) {
    return titles;
  }

  const provider = brainService.getBrainProvider();
  const res = (await provider.queryDatabase(lessonsDbId, {
    pageSize: 100,
  })) as any;

  for (const item of res?.results || []) {
    const text = item?.properties?.Name?.title?.[0]?.plain_text;
    if (typeof text === 'string' && text.trim()) {
      titles.add(text.trim().toLowerCase());
    }
  }
  return titles;
}

function toCandidate(lesson: ParsedLesson): BrainCandidateLearning {
  const sanitizedSummary = BrainGovernance.sanitizeForBrain(lesson.summary);
  const sanitizedRule = BrainGovernance.sanitizeForBrain(lesson.reusableRule);
  const sanitizedEvidence = BrainGovernance.sanitizeForBrain(lesson.evidence);
  return {
    id: `lesson_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title: lesson.title.slice(0, 120),
    learningType: 'Updated Lesson',
    targetDatabase: 'Lessons & Bug Memory',
    summary: sanitizedSummary,
    evidence: sanitizedEvidence,
    confidence: 'High',
    isDurable: true,
    reusableRule: sanitizedRule,
    moduleName: 'DevGenie Self-Learning',
  };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const fromLessons = args.includes('--from-lessons');
  const singleTitle = getArgValue(args, '--title');

  let lessons: ParsedLesson[] = [];
  if (fromLessons) {
    const lessonsPath = path.resolve(process.cwd(), 'docs/brain/pages/Lessons.md');
    if (!fs.existsSync(lessonsPath)) {
      console.error('Missing docs/brain/pages/Lessons.md');
      process.exit(1);
    }
    lessons = parseLessonsMarkdown(fs.readFileSync(lessonsPath, 'utf-8'));
  } else if (singleTitle) {
    const summary = getArgValue(args, '--summary') || '';
    const reusableRule = getArgValue(args, '--rule') || '';
    const evidence = getArgValue(args, '--evidence') || '';
    if (!reusableRule || !evidence) {
      console.error('Usage: npx tsx scripts/sync-lessons-to-notion.ts --title "..." --summary "..." --rule "..." --evidence "..." [--dry-run]');
      process.exit(1);
    }
    lessons = [{ title: singleTitle, summary: summary || reusableRule, reusableRule, evidence }];
  } else {
    console.error('Specify --from-lessons or --title "..." --rule "..." --evidence "..." [--dry-run]');
    process.exit(1);
  }

  if (lessons.length === 0) {
    console.log('No structured lessons found to sync.');
    return;
  }

  if (dryRun) {
    console.log(`[DRY RUN] Prepared ${lessons.length} sanitized lesson candidate(s) for Notion "Lessons & Bug Memory":`);
    for (const l of lessons) {
      const candidate = toCandidate(l);
      const decision = BrainGovernance.evaluateCandidate(candidate);
      console.log(`  - ${candidate.title} | approved=${decision.approved}`);
      console.log(`    Rule: ${candidate.reusableRule}`);
      console.log(`    Evidence: ${candidate.evidence}`);
    }
    return;
  }

  const brainService = NotionBrainService.getInstance();
  if (!brainService.isConfigured() || !brainService.dbMap?.lessonsDbId) {
    console.log('NOTION_SYNC_SKIPPED: NOTION_PAT or database map (db_map.json / test_db_map.json) is not configured.');
    return;
  }

  const existingTitles = await fetchExistingLessonTitles(brainService);
  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const lesson of lessons) {
    if (existingTitles.has(lesson.title.trim().toLowerCase())) {
      console.log(`SKIP (already in Notion): ${lesson.title}`);
      skipped++;
      continue;
    }

    const candidate = toCandidate(lesson);
    const result = await brainService.writeCandidateLearning(candidate);
    if (result.success) {
      console.log(`SYNCED: ${candidate.title} (record=${result.recordId || 'ok'}, audit=${result.auditLogId || 'none'})`);
      existingTitles.add(lesson.title.trim().toLowerCase());
      created++;
    } else {
      console.error(`FAILED: ${candidate.title} (${result.error || 'unknown error'})`);
      failed++;
    }
  }

  console.log(`Notion Lessons Sync Summary: created=${created}, skipped=${skipped}, failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Notion lessons sync error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
