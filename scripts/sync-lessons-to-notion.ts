import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { BrainGovernance } from '../src/agent/brain/BrainGovernance.js';
import { NotionBrainService } from '../src/server/services/brain/NotionBrainService.js';
import {
  parseLessonsMarkdown,
  syncLessonsWithService,
  type ParsedLesson,
} from '../src/server/services/brain/lessonSyncHelper.js';

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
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
    const summary = await syncLessonsWithService(lessons, null, { dryRun: true });
    console.log(
      `[DRY RUN] Parsed ${summary.parsed} lesson(s): approved=${summary.approved}, rejected=${summary.rejected}, duplicates=${summary.skipped}, ambiguous=${summary.ambiguous}`,
    );
    for (const c of summary.candidates) {
      console.log(`  - ${c.title} | approved=${c.approved} | action=${c.action}`);
      console.log(`    Rule: ${c.reusableRule}`);
      console.log(`    Evidence: ${c.evidence}`);
      if (!c.approved || c.action === 'dry_run_duplicate' || c.action === 'dry_run_ambiguous') {
        console.log(`    Reason: ${c.reason}`);
      }
    }
    return;
  }

  const brainService = NotionBrainService.getInstance();
  const summary = await syncLessonsWithService(lessons, brainService, { dryRun: false });

  if (summary.status === 'NOTION_SYNC_SKIPPED') {
    console.log(`NOTION_SYNC_SKIPPED: ${summary.error}`);
    return;
  }

  if (summary.status === 'QUERY_FAILED') {
    console.error(`NOTION_QUERY_FAILED: ${summary.error}`);
    process.exit(1);
  }

  for (const c of summary.candidates) {
    if (c.action === 'skipped') {
      console.log(`SKIP (${c.reason}): ${c.title}`);
    } else if (c.action === 'ambiguous') {
      console.warn(`AMBIGUOUS (${c.reason}): ${c.title}`);
    } else if (c.action === 'rejected') {
      console.log(`REJECTED (${c.reason}): ${c.title}`);
    } else if (c.action === 'created') {
      console.log(`SYNCED: ${c.title} (record=${c.recordId || 'ok'}, audit=${c.auditLogId || 'MISSING'})`);
    } else if (c.action === 'failed') {
      console.error(`FAILED: ${c.title} (${c.reason})`);
    }
  }

  console.log(
    `Notion Lessons Sync Summary: status=${summary.status}, parsed=${summary.parsed}, approved=${summary.approved}, rejected=${summary.rejected}, existing=${summary.existingCount}, pages=${summary.pagesFetched}, created=${summary.created}, skipped=${summary.skipped}, ambiguous=${summary.ambiguous}, failed=${summary.failed}, auditFailures=${summary.auditFailures}`,
  );
  if (summary.failed > 0 || summary.auditFailures > 0 || summary.ambiguous > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Notion lessons sync error:', BrainGovernance.sanitizeDiagnostic(err));
  process.exit(1);
});
