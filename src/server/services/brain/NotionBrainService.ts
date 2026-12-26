import fs from 'fs';
import path from 'path';
import {
  BrainTaskProfile,
  BrainCandidateLearning,
  BrainPromotionDecision,
  BrainAuditLog,
  BrainContextSummary,
  BrainContextModuleSummary,
  BrainContextLessonSummary,
  BrainContextDecisionSummary,
  BrainContextFlowSummary,
  BrainWriteResult
} from '../../../agent/brain/BrainTypes.js';
import { BrainGovernance } from '../../../agent/brain/BrainGovernance.js';
import { BrainProvider } from '../../../agent/brain/BrainProvider.js';
import { NotionBrainProvider } from './NotionBrainProvider.js';

interface NotionDatabaseMap {
  archDbId: string;
  decisionsDbId: string;
  knowledgeDbId: string;
  lessonsDbId: string;
  flowsDbId: string;
  learningLogDbId: string;
  tasksDbId: string;
  experimentsDbId: string;
  dashboardPageId?: string;
  projectStatePageId?: string;
  activityLogPageId?: string;
  activityLogUrl?: string;
}

export class NotionBrainService {
  private static instance: NotionBrainService | null = null;
  public dbMap: NotionDatabaseMap | null = null;

  // Session-local memory cache to avoid redundant queries and excessive token consumption
  private cache = new Map<string, { data: unknown; timestamp: number }>();
  private readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  constructor(private brainProvider: BrainProvider = new NotionBrainProvider()) {
    this.loadDatabaseMap();
  }

  public static getInstance(brainProvider?: BrainProvider): NotionBrainService {
    if (!NotionBrainService.instance) {
      NotionBrainService.instance = new NotionBrainService(brainProvider);
    }
    return NotionBrainService.instance;
  }

  public getBrainProvider(): BrainProvider {
    return this.brainProvider;
  }

  private loadDatabaseMap(): void {
    try {
      const candidates = [
        path.join(process.cwd(), 'test_db_map.json'),
        path.join(process.cwd(), 'db_map.json')
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          this.dbMap = JSON.parse(fs.readFileSync(p, 'utf8'));
          return;
        }
      }
    } catch (e) {
      console.warn('[NotionBrainService] Could not load database map file:', BrainGovernance.sanitizeDiagnostic(e));
    }
  }

  public isConfigured(): boolean {
    return Boolean(this.brainProvider.isAvailable() && this.dbMap && this.dbMap.archDbId);
  }

  /**
   * Reads compact, targeted Brain context before non-trivial tasks via BrainProvider.
   */
  public async readContextForTask(
    prompt: string,
    activeFiles: string[] = []
  ): Promise<BrainContextSummary | null> {
    if (!this.isConfigured()) {
      return null;
    }

    try {
      const taskProfile = BrainGovernance.detectTaskProfile(prompt, activeFiles);
      const cacheKey = `read_${taskProfile}_${prompt.substring(0, 30)}_${activeFiles.join(',')}`;

      const cached = this.cache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < this.CACHE_TTL_MS) {
        return cached.data as BrainContextSummary;
      }

      const relevantModules: BrainContextModuleSummary[] = [];
      const relevantLessons: BrainContextLessonSummary[] = [];
      const relevantDecisions: BrainContextDecisionSummary[] = [];
      const relevantFlows: BrainContextFlowSummary[] = [];
      const invariants: string[] = [
        'src/agent/ core must remain provider-agnostic with zero vendor SDK imports.',
        'AgentRuntime is the sole execution authority for lifecycle transitions.',
        'All tool calls must pass through ExecutionPipeline; planners never execute tools.',
        'Canonical AgentSession is shared across all surfaces without split-brain sessions.'
      ];

      // 1. Query relevant architecture modules (max 3) via BrainProvider
      if (this.dbMap?.archDbId) {
        try {
          const archData = (await this.brainProvider.queryDatabase(this.dbMap.archDbId, {
            pageSize: 10
          })) as any;
          const results = archData?.results || [];
          for (const item of results) {
            const name = item.properties?.Name?.title?.[0]?.plain_text || '';
            const layer = item.properties?.Layer?.select?.name || '';
            const pathVal = item.properties?.['Source Path']?.rich_text?.[0]?.plain_text || '';

            const matches =
              prompt.toLowerCase().includes(name.toLowerCase()) ||
              activeFiles.some(f => f.includes(pathVal) || pathVal.includes(f));

            if (matches || relevantModules.length < 2) {
              relevantModules.push({
                name,
                layer,
                path: pathVal,
                summary: `Layer: ${layer}, Path: ${pathVal}`
              });
              if (relevantModules.length >= 3) break;
            }
          }
        } catch (e) {
          console.warn('[NotionBrainService] Non-fatal error reading Architecture DB:', BrainGovernance.sanitizeDiagnostic(e));
        }
      }

      // 2. Query relevant Lessons & Bug Memory (max 2) via BrainProvider
      if (this.dbMap?.lessonsDbId && (taskProfile === 'DEBUGGING' || taskProfile === 'ROUTINE_CODING' || taskProfile === 'ARCHITECTURE_CHANGE')) {
        try {
          const lessonsData = (await this.brainProvider.queryDatabase(this.dbMap.lessonsDbId, {
            pageSize: 5
          })) as any;
          for (const item of lessonsData?.results || []) {
            const title = item.properties?.Name?.title?.[0]?.plain_text || '';
            const rule = item.properties?.['Reusable Rule']?.rich_text?.[0]?.plain_text || '';
            if (rule) {
              relevantLessons.push({ title, rule });
              if (relevantLessons.length >= 2) break;
            }
          }
        } catch (e) {
          console.warn('[NotionBrainService] Non-fatal error reading Lessons DB:', BrainGovernance.sanitizeDiagnostic(e));
        }
      }

      // 3. Query relevant Decisions / ADRs (max 2) via BrainProvider
      if (this.dbMap?.decisionsDbId && (taskProfile === 'REFACTORING' || taskProfile === 'ARCHITECTURE_CHANGE')) {
        try {
          const adrData = (await this.brainProvider.queryDatabase(this.dbMap.decisionsDbId, {
            pageSize: 5
          })) as any;
          for (const item of adrData?.results || []) {
            const title = item.properties?.Name?.title?.[0]?.plain_text || '';
            const status = item.properties?.Status?.select?.name || '';
            const evidence = item.properties?.Evidence?.rich_text?.[0]?.plain_text || '';
            if (title) {
              relevantDecisions.push({ title, status, summary: evidence || 'Accepted architectural decision.' });
              if (relevantDecisions.length >= 2) break;
            }
          }
        } catch (e) {
          console.warn('[NotionBrainService] Non-fatal error reading Decisions DB:', BrainGovernance.sanitizeDiagnostic(e));
        }
      }

      // 4. Query relevant Flows (max 2) via BrainProvider
      if (this.dbMap?.flowsDbId && (taskProfile === 'DEBUGGING' || taskProfile === 'REFACTORING')) {
        try {
          const flowsData = (await this.brainProvider.queryDatabase(this.dbMap.flowsDbId, {
            pageSize: 5
          })) as any;
          for (const item of flowsData?.results || []) {
            const title = item.properties?.Name?.title?.[0]?.plain_text || '';
            const trigger = item.properties?.Trigger?.rich_text?.[0]?.plain_text || '';
            if (title) {
              relevantFlows.push({ title, trigger });
              if (relevantFlows.length >= 2) break;
            }
          }
        } catch (e) {
          console.warn('[NotionBrainService] Non-fatal error reading Flows DB:', BrainGovernance.sanitizeDiagnostic(e));
        }
      }

      // If all database queries failed or returned 0 records, return null to avoid injecting empty context
      if (
        relevantModules.length === 0 &&
        relevantLessons.length === 0 &&
        relevantDecisions.length === 0 &&
        relevantFlows.length === 0
      ) {
        return null;
      }

      const summary: BrainContextSummary = {
        taskProfile,
        relevantModules,
        relevantLessons,
        relevantDecisions,
        relevantFlows,
        invariants,
        formattedContext: '',
        tokenEstimate: 0
      };

      summary.formattedContext = BrainGovernance.formatCompactContext(summary);
      summary.tokenEstimate = Math.ceil(summary.formattedContext.length / 4);

      this.cache.set(cacheKey, { data: summary, timestamp: Date.now() });
      return summary;
    } catch (error) {
      console.warn('[NotionBrainService] Non-fatal error reading Brain context:', BrainGovernance.sanitizeDiagnostic(error));
      return null;
    }
  }

  /**
   * Promotes and persists a candidate learning item to the appropriate Notion database via BrainProvider,
   * then appends the mandatory audit record into Agent Learning Log.
   */
  public async writeCandidateLearning(
    candidate: BrainCandidateLearning
  ): Promise<BrainWriteResult> {
    const safeCandidate = BrainGovernance.sanitizeCandidate(candidate);

    if (!this.isConfigured()) {
      return {
        success: false,
        targetDatabase: safeCandidate.targetDatabase,
        error: 'Notion Brain is not configured.'
      };
    }

    try {
      // 1. Evaluate sanitized candidate through governance policy
      const decision = BrainGovernance.evaluateCandidate(safeCandidate);

      // If rejected, audit the rejection and exit safely
      if (!decision.approved) {
        console.log(`[NotionBrainService] Candidate learning rejected: ${BrainGovernance.sanitizeDiagnostic(decision.reason)}`);
        const auditLog = BrainGovernance.createAuditLog(safeCandidate, decision, safeCandidate.targetDatabase);
        const auditId = await this.recordAuditLog(auditLog);
        return {
          success: false,
          targetDatabase: safeCandidate.targetDatabase,
          auditLogId: auditId || undefined,
          error: decision.reason
        };
      }

      // 2. Resolve target database ID
      const targetDbId = this.resolveDatabaseId(safeCandidate.targetDatabase);
      if (!targetDbId) {
        throw new Error(`Target database "${safeCandidate.targetDatabase}" not found in database map.`);
      }

      // 3. Build Notion payload strictly from sanitized fields
      const safeTitle = safeCandidate.title;
      const safeSummary = safeCandidate.summary;
      const safeEvidence = safeCandidate.evidence;
      const safeRule = safeCandidate.reusableRule || safeSummary;
      const safeSources = safeCandidate.sourceFiles?.join(', ') || 'Source verification';
      let pageProperties: Record<string, unknown> = {};

      if (safeCandidate.targetDatabase === 'Lessons & Bug Memory') {
        pageProperties = {
          Name: { title: [{ text: { content: safeTitle } }] },
          Status: { select: { name: 'Resolved' } },
          Date: { date: { start: new Date().toISOString().split('T')[0] } },
          'Reusable Rule': { rich_text: [{ text: { content: safeRule } }] },
          Evidence: { rich_text: [{ text: { content: safeEvidence } }] }
        };
      } else if (safeCandidate.targetDatabase === 'Knowledge & Concepts') {
        pageProperties = {
          Name: { title: [{ text: { content: safeTitle } }] },
          Type: { select: { name: 'Invariant' } },
          Confidence: { select: { name: safeCandidate.confidence } },
          Source: { rich_text: [{ text: { content: safeSources } }] },
          'Last Verified': { date: { start: new Date().toISOString().split('T')[0] } }
        };
      } else if (safeCandidate.targetDatabase === 'Decisions') {
        pageProperties = {
          Name: { title: [{ text: { content: safeTitle } }] },
          Status: { select: { name: 'Accepted' } },
          Importance: { select: { name: safeCandidate.decisionDetails?.importance || 'High' } },
          Date: { date: { start: new Date().toISOString().split('T')[0] } },
          Evidence: { rich_text: [{ text: { content: safeEvidence } }] }
        };
      } else {
        pageProperties = {
          Name: { title: [{ text: { content: safeTitle } }] }
        };
      }

      // 4. Create record in target database via BrainProvider
      const createdRecord = (await this.brainProvider.createRecord(
        targetDbId,
        pageProperties,
        [
          {
            object: 'block',
            type: 'paragraph',
            paragraph: {
              rich_text: [{ text: { content: safeSummary } }]
            }
          }
        ]
      )) as any;

      const recordId = typeof createdRecord?.id === 'string' ? createdRecord.id : 'unknown';
      console.log(`[NotionBrainService] Persisted durable learning item "${safeTitle}" (ID: ${recordId}) in ${safeCandidate.targetDatabase}`);

      // 5. Append mandatory audit record into Agent Learning Log via BrainProvider
      const auditLog = BrainGovernance.createAuditLog(safeCandidate, decision, `${safeCandidate.targetDatabase} (${recordId})`);
      const auditId = await this.recordAuditLog(auditLog);

      // Invalidate relevant cache entries
      this.cache.clear();

      return {
        success: true,
        targetDatabase: safeCandidate.targetDatabase,
        recordId: createdRecord?.id,
        auditLogId: auditId || undefined
      };
    } catch (error) {
      const safeErr = BrainGovernance.sanitizeDiagnostic(error, 'Failed to persist durable learning');
      console.warn('[NotionBrainService] Non-fatal error persisting durable learning:', safeErr);
      return {
        success: false,
        targetDatabase: safeCandidate.targetDatabase,
        error: safeErr
      };
    }
  }

  /**
   * Appends an audit entry into Agent Learning Log database via BrainProvider.
   */
  public async recordAuditLog(audit: BrainAuditLog): Promise<string | null> {
    if (!this.dbMap?.learningLogDbId) {
      return null;
    }

    try {
      const safeName = BrainGovernance.sanitizeField(audit.name, 120);
      const safeTask = BrainGovernance.sanitizeField(audit.task, 240);
      const safeTargetPage = BrainGovernance.sanitizeField(audit.targetPage, 240);
      const safeSummary = BrainGovernance.sanitizeField(audit.summary, 2000);
      const safeEvidence = BrainGovernance.sanitizeField(audit.evidence, 2000);

      const logRecord = (await this.brainProvider.createRecord(
        this.dbMap.learningLogDbId,
        {
          Name: { title: [{ text: { content: safeName } }] },
          Date: { date: { start: audit.date } },
          Task: { rich_text: [{ text: { content: safeTask } }] },
          'Learning Type': { select: { name: audit.learningType } },
          Action: { select: { name: audit.action } },
          'Target Page': { rich_text: [{ text: { content: safeTargetPage } }] },
          Summary: { rich_text: [{ text: { content: safeSummary } }] },
          Evidence: { rich_text: [{ text: { content: safeEvidence } }] },
          Confidence: { select: { name: audit.confidence } },
          'Agent Identity': { select: { name: audit.agentIdentity } }
        }
      )) as any;

      console.log(`[NotionBrainService] Recorded Agent Learning Log audit entry (ID: ${logRecord?.id || 'unknown'}): ${safeName}`);
      return logRecord?.id || null;
    } catch (e) {
      console.warn('[NotionBrainService] Non-fatal error recording Agent Learning Log:', BrainGovernance.sanitizeDiagnostic(e));
      return null;
    }
  }

  public resolveDatabaseId(target: string): string | null {
    if (!this.dbMap) return null;
    switch (target) {
      case 'Architecture & Modules': return this.dbMap.archDbId;
      case 'Decisions': return this.dbMap.decisionsDbId;
      case 'Knowledge & Concepts': return this.dbMap.knowledgeDbId;
      case 'Lessons & Bug Memory': return this.dbMap.lessonsDbId;
      case 'Execution Flows': return this.dbMap.flowsDbId;
      case 'Agent Learning Log': return this.dbMap.learningLogDbId;
      case 'Tasks': return this.dbMap.tasksDbId;
      case 'Experiments': return this.dbMap.experimentsDbId;
      default: return null;
    }
  }

  public getActivityLogPageInfo(): { pageId: string | null; url: string | null; isConfigured: boolean } {
    const pageId = this.dbMap?.activityLogPageId || null;
    const url = this.dbMap?.activityLogUrl || (pageId ? `https://app.notion.com/p/${pageId.replace(/-/g, '')}` : null);
    return {
      pageId,
      url,
      isConfigured: Boolean(this.isConfigured() && pageId)
    };
  }

  public async appendActivityLogBlock(title: string, details: string[] = []): Promise<boolean> {
    const pageId = this.dbMap?.activityLogPageId;
    if (!pageId || !this.isConfigured()) {
      return false;
    }

    try {
      const sanitizedTitle = BrainGovernance.sanitizeForBrain(title);
      const childParagraphs = details.map((d) => ({
        object: 'block',
        type: 'paragraph',
        paragraph: {
          rich_text: [{ text: { content: BrainGovernance.sanitizeForBrain(d) } }]
        }
      }));

      await this.brainProvider.appendContent(pageId, [
        {
          object: 'block',
          type: 'toggle',
          toggle: {
            rich_text: [{ text: { content: sanitizedTitle } }],
            ...(childParagraphs.length > 0 ? { children: childParagraphs } : {})
          }
        }
      ]);
      return true;
    } catch (err) {
      console.warn('[NotionBrainService] Non-fatal error appending activity log block:', BrainGovernance.sanitizeDiagnostic(err));
      return false;
    }
  }
}
