import {
  BrainTaskProfile,
  BrainCandidateLearning,
  BrainPromotionDecision,
  BrainAuditLog,
  BrainContextSummary
} from './BrainTypes';

export class BrainGovernance {
  /**
   * Identifies the task profile based on the user's objective and affected file paths.
   */
  public static detectTaskProfile(prompt: string, activeFiles: string[] = []): BrainTaskProfile {
    const lower = prompt.toLowerCase();
    const filesStr = activeFiles.join(' ').toLowerCase();

    if (
      lower.includes('architecture') ||
      lower.includes('adr') ||
      lower.includes('invariant') ||
      lower.includes('decompose') ||
      lower.includes('boundary') ||
      filesStr.includes('runtime') ||
      filesStr.includes('pipeline')
    ) {
      return 'ARCHITECTURE_CHANGE';
    }

    if (
      lower.includes('bug') ||
      lower.includes('fix') ||
      lower.includes('error') ||
      lower.includes('crash') ||
      lower.includes('fail') ||
      lower.includes('exception')
    ) {
      return 'DEBUGGING';
    }

    if (
      lower.includes('refactor') ||
      lower.includes('cleanup') ||
      lower.includes('rename') ||
      lower.includes('reorganize') ||
      lower.includes('extract')
    ) {
      return 'REFACTORING';
    }

    return 'ROUTINE_CODING';
  }

  /**
   * Sanitizes text BEFORE any truncation so credentials crossing length boundaries
   * can never leak partial secret material. Designed to be idempotent.
   */
  public static sanitizeForBrain(text: string): string {
    if (!text) return '';
    return BrainGovernance.applyRedactionRules(text, 2000);
  }

  private static applyRedactionRules(text: string, maxLength: number): string {
    if (!text) return '';
    let sanitized = String(text);

    // 1. Redact provider API keys, Notion tokens, ciphertext, and auth headers first (idempotent)
    sanitized = sanitized.replace(/\bntn_[a-zA-Z0-9_\-]+/g, '[REDACTED_NOTION_TOKEN]');
    sanitized = sanitized.replace(/\bsecret_[a-zA-Z0-9_\-]+/g, '[REDACTED_SECRET]');
    sanitized = sanitized.replace(/\bAIza[a-zA-Z0-9_\-]{10,}/g, '[REDACTED_API_KEY]');
    sanitized = sanitized.replace(/\bAQ\.[a-zA-Z0-9._\-]{10,}/g, '[REDACTED_API_KEY]');
    sanitized = sanitized.replace(/\bsk-(?:ant-|or-|proj-|live-|test-)?[a-zA-Z0-9_\-]{10,}/g, '[REDACTED_API_KEY]');
    sanitized = sanitized.replace(/\bnvapi-[a-zA-Z0-9_\-]{10,}/g, '[REDACTED_API_KEY]');
    sanitized = sanitized.replace(/\bgh[pousr]_[a-zA-Z0-9_]{16,}/g, '[REDACTED_TOKEN]');
    sanitized = sanitized.replace(/\benc::[a-zA-Z0-9:_\-+=/.]+/g, '[REDACTED_CIPHERTEXT]');
    sanitized = sanitized.replace(/\bBearer\s+(?!\[REDACTED_TOKEN\])[A-Za-z0-9_\-.+/=]+/gi, 'Bearer [REDACTED_TOKEN]');

    // 2. Redact quoted and unquoted credential assignments (idempotent via negative lookahead)
    sanitized = sanitized.replace(
      /\bpassword\s*[:=]\s*(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s,;\n)]+)/gi,
      'password=[REDACTED]',
    );
    sanitized = sanitized.replace(
      /\bapi[_-]?key\s*[:=]\s*(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s,;\n)]+)/gi,
      'api_key=[REDACTED]',
    );
    sanitized = sanitized.replace(
      /\b(access[_-]?token|auth[_-]?token|notion[_-]?pat|client[_-]?secret)\s*[:=]\s*(?!\[REDACTED\])(?:"[^"]*"|'[^']*'|[^\s,;\n)]+)/gi,
      '$1=[REDACTED]',
    );

    // 3. Truncate strictly AFTER redaction
    if (maxLength > 0 && sanitized.length > maxLength) {
      if (maxLength >= 2000) {
        sanitized = sanitized.substring(0, 1950) + '... [truncated for token efficiency]';
      } else {
        sanitized = sanitized.substring(0, maxLength);
      }
    }

    return sanitized;
  }

  /**
   * Sanitizes a field completely before truncating to maxLength.
   */
  public static sanitizeField(text: string | undefined | null, maxLength = 2000): string {
    if (!text) return '';
    return BrainGovernance.applyRedactionRules(text, maxLength);
  }

  /**
   * Returns true if text still contains meaningful non-placeholder technical content
   * after redaction markers and credential labels are stripped.
   */
  public static hasMeaningfulSafeContent(text: string | undefined | null): boolean {
    if (!text) return false;
    const stripped = text
      .replace(/\[REDACTED(?:_[A-Z0-9_]+)?\]/g, ' ')
      .replace(/\b(?:Bearer|password|api_key|access_token|auth_token|notion_pat|client_secret)\s*=?/gi, ' ')
      .replace(/\.{3}\s*\[truncated for token efficiency\]/gi, ' ')
      .replace(/[^a-zA-Z0-9]+/g, ' ')
      .trim();
    return stripped.length >= 3;
  }

  /**
   * Bounds and sanitizes diagnostic/error messages so raw error objects, credentials,
   * or verbose stack dumps never leak to logs, audit records, or CLI output.
   */
  public static sanitizeDiagnostic(err: unknown, fallback = 'Operation failed'): string {
    const raw =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
        ? err
        : fallback;
    const clean = BrainGovernance.sanitizeField((raw || fallback).replace(/\s+/g, ' ').trim(), 240);
    return clean || fallback;
  }

  private static sanitizeMetadataValue(value: unknown, depth = 0): unknown {
    if (depth > 4) return '[TRUNCATED_DEPTH]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return BrainGovernance.sanitizeField(value, 500);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      return value.slice(0, 20).map((item) => BrainGovernance.sanitizeMetadataValue(item, depth + 1));
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 25)) {
        if (typeof v === 'function' || typeof v === 'symbol') continue;
        const safeKey = BrainGovernance.sanitizeField(k, 80);
        out[safeKey] = BrainGovernance.sanitizeMetadataValue(v, depth + 1);
      }
      return out;
    }
    return undefined;
  }

  /**
   * Returns a deep-sanitized copy of a Brain candidate so every externally observable
   * field (title, summary, rule, evidence, moduleName, sourceFiles, metadata, etc.)
   * is redacted before truncation, governance evaluation, logging, or persistence.
   */
  public static sanitizeCandidate(candidate: BrainCandidateLearning): BrainCandidateLearning {
    const safeId = BrainGovernance.sanitizeField(String(candidate.id || 'candidate').replace(/\s+/g, '_'), 120);
    const safeTitle = BrainGovernance.sanitizeField(candidate.title, 120);
    const safeSummary = BrainGovernance.sanitizeField(candidate.summary, 2000);
    const safeEvidence = BrainGovernance.sanitizeField(candidate.evidence, 2000);
    const safeRule =
      candidate.reusableRule !== undefined
        ? BrainGovernance.sanitizeField(candidate.reusableRule, 2000)
        : undefined;
    const safeModule =
      candidate.moduleName !== undefined
        ? BrainGovernance.sanitizeField(candidate.moduleName, 120)
        : undefined;
    const safeSourceFiles = Array.isArray(candidate.sourceFiles)
      ? candidate.sourceFiles.map((f) => BrainGovernance.sanitizeField(f, 240)).filter(Boolean)
      : undefined;
    const safeTestEvidence = Array.isArray(candidate.testEvidence)
      ? candidate.testEvidence.map((e) => BrainGovernance.sanitizeField(e, 240)).filter(Boolean)
      : undefined;
    const safeDecisionDetails = candidate.decisionDetails
      ? {
          decision: BrainGovernance.sanitizeField(candidate.decisionDetails.decision, 1000),
          reason: BrainGovernance.sanitizeField(candidate.decisionDetails.reason, 1000),
          consequences: BrainGovernance.sanitizeField(candidate.decisionDetails.consequences, 1000),
          ...(candidate.decisionDetails.importance ? { importance: candidate.decisionDetails.importance } : {}),
        }
      : undefined;
    const safeMetadata = candidate.metadata
      ? (BrainGovernance.sanitizeMetadataValue(candidate.metadata) as Record<string, unknown>)
      : undefined;

    return {
      ...candidate,
      id: safeId,
      title: safeTitle,
      summary: safeSummary,
      evidence: safeEvidence,
      ...(safeRule !== undefined ? { reusableRule: safeRule } : {}),
      ...(safeModule !== undefined ? { moduleName: safeModule } : {}),
      ...(safeSourceFiles !== undefined ? { sourceFiles: safeSourceFiles } : {}),
      ...(safeTestEvidence !== undefined ? { testEvidence: safeTestEvidence } : {}),
      ...(safeDecisionDetails !== undefined ? { decisionDetails: safeDecisionDetails } : {}),
      ...(safeMetadata !== undefined ? { metadata: safeMetadata } : {}),
    };
  }

  /**
   * Evaluates whether a sanitized candidate learning item meets durability and evidence criteria.
   */
  public static evaluateCandidate(candidate: BrainCandidateLearning): BrainPromotionDecision {
    const safe = BrainGovernance.sanitizeCandidate(candidate);

    // 1. Durability check
    if (!safe.isDurable) {
      return {
        approved: false,
        reason: 'Candidate is marked non-durable (trivial edit or temporary artifact).',
        learningType: 'Rejected Proposal',
        action: 'Audited'
      };
    }

    // 2. Evidence requirement
    if (!safe.evidence || safe.evidence.trim().length < 10 || !BrainGovernance.hasMeaningfulSafeContent(safe.evidence)) {
      return {
        approved: false,
        reason: 'Candidate rejected: Missing concrete source/test/compiler evidence.',
        learningType: 'Rejected Proposal',
        action: 'Audited'
      };
    }

    // 3. Minimum confidence check
    if (safe.confidence !== 'High' && safe.confidence !== 'Medium') {
      return {
        approved: false,
        reason: 'Candidate rejected: Insufficient confidence level.',
        learningType: 'Rejected Proposal',
        action: 'Audited'
      };
    }

    // 4. Title & content sanity (reject empty or placeholder-only candidates)
    if (!safe.title || !BrainGovernance.hasMeaningfulSafeContent(safe.title)) {
      return {
        approved: false,
        reason: 'Candidate rejected: Title is empty or contains only sensitive/redacted content.',
        learningType: 'Rejected Proposal',
        action: 'Audited'
      };
    }

    if (!safe.summary || safe.summary.trim().length < 5 || !BrainGovernance.hasMeaningfulSafeContent(safe.summary)) {
      return {
        approved: false,
        reason: 'Candidate rejected: Summary is empty or contains only sensitive/redacted content.',
        learningType: 'Rejected Proposal',
        action: 'Audited'
      };
    }

    return {
      approved: true,
      reason: 'Candidate meets all governance criteria: durable, verified evidence, and high/medium confidence.',
      learningType: safe.learningType,
      action: safe.learningType === 'Corrected Knowledge' ? 'Updated' : 'Created'
    };
  }

  /**
   * Generates a sanitized candidate learning record from completed task execution metadata.
   */
  public static generateCandidateFromExecution(params: {
    task: string;
    filesModified: string[];
    reusableRule?: string;
    detectedMistakes?: string[];
    potentialImprovements?: string[];
    isRefactoringOrArch?: boolean;
    evidenceText: string;
    moduleName?: string;
  }): BrainCandidateLearning | null {
    const {
      task,
      filesModified,
      reusableRule,
      potentialImprovements,
      isRefactoringOrArch,
      evidenceText,
      moduleName
    } = params;

    // Filter out trivial executions (e.g. 0 files modified and no rule or mistake)
    if (filesModified.length === 0 && !reusableRule && !isRefactoringOrArch) {
      return null;
    }

    const safeTaskShort = BrainGovernance.sanitizeField(task, 50);
    const safeEvidence = BrainGovernance.sanitizeField(evidenceText, 2000);
    const safeModule = moduleName ? BrainGovernance.sanitizeField(moduleName, 120) : undefined;
    const safeFiles = filesModified.map((f) => BrainGovernance.sanitizeField(f, 240));

    // Case A: Bug fix with reusable rule -> Updated Lesson / Bug Memory
    if (reusableRule && reusableRule.trim().length > 10) {
      const safeRule = BrainGovernance.sanitizeField(reusableRule, 2000);
      return BrainGovernance.sanitizeCandidate({
        id: `candidate_lesson_${Date.now()}`,
        title: `Lesson: ${safeTaskShort}`,
        learningType: 'Updated Lesson',
        targetDatabase: 'Lessons & Bug Memory',
        summary: safeRule,
        evidence: safeEvidence,
        confidence: 'High',
        moduleName: safeModule || 'Agent Panel',
        reusableRule: safeRule,
        sourceFiles: safeFiles,
        isDurable: true
      });
    }

    // Case B: Architecture or Contract Invariant -> New Knowledge or Added ADR
    if (isRefactoringOrArch) {
      const firstImprovement = potentialImprovements?.[0]
        ? BrainGovernance.sanitizeField(potentialImprovements[0], 2000)
        : undefined;
      return BrainGovernance.sanitizeCandidate({
        id: `candidate_arch_${Date.now()}`,
        title: `Architecture Invariant: ${safeTaskShort}`,
        learningType: 'New Knowledge',
        targetDatabase: 'Knowledge & Concepts',
        summary: firstImprovement || `Verified architectural boundary in ${safeFiles.join(', ')}`,
        evidence: safeEvidence,
        confidence: 'High',
        moduleName: safeModule,
        sourceFiles: safeFiles,
        isDurable: true
      });
    }

    // Case C: Derived general improvement from execution
    if (potentialImprovements && potentialImprovements.length > 0) {
      const safeImprovement = BrainGovernance.sanitizeField(potentialImprovements[0], 2000);
      const safeImprovementTitle = BrainGovernance.sanitizeField(potentialImprovements[0], 50);
      return BrainGovernance.sanitizeCandidate({
        id: `candidate_improvement_${Date.now()}`,
        title: `Best Practice: ${safeImprovementTitle}`,
        learningType: 'New Knowledge',
        targetDatabase: 'Knowledge & Concepts',
        summary: safeImprovement,
        evidence: safeEvidence,
        confidence: 'Medium',
        sourceFiles: safeFiles,
        isDurable: true
      });
    }

    return null;
  }

  /**
   * Constructs the sanitized audit log entry corresponding to a durable Brain write or audit decision.
   */
  public static createAuditLog(
    candidate: BrainCandidateLearning,
    decision: BrainPromotionDecision,
    targetPage: string
  ): BrainAuditLog {
    const safeCandidate = BrainGovernance.sanitizeCandidate(candidate);
    const safeTargetPage = BrainGovernance.sanitizeField(targetPage, 240);
    const shortTitle = BrainGovernance.sanitizeField(safeCandidate.title, 60);
    const today = new Date().toISOString().split('T')[0];
    return {
      name: BrainGovernance.sanitizeField(`[Audit] ${decision.learningType}: ${shortTitle}`, 120),
      date: today,
      task: safeCandidate.title,
      learningType: decision.learningType,
      action: decision.action,
      targetPage: safeTargetPage,
      summary: safeCandidate.summary,
      evidence: safeCandidate.evidence,
      confidence: safeCandidate.confidence,
      agentIdentity: 'DevGenie Coding Agent'
    };
  }

  /**
   * Formats compact context summary text to inject into the system/context prompt.
   */
  public static formatCompactContext(summary: BrainContextSummary): string {
    const lines: string[] = [];
    lines.push(`### DevGenie Brain Context [Profile: ${summary.taskProfile}]`);
    lines.push(`*Use as contextual guidance, not implementation truth. Source code remains current truth.*`);

    if (summary.relevantModules.length > 0) {
      lines.push('\n**Relevant Architecture & Modules**:');
      for (const m of summary.relevantModules) {
        lines.push(`- **${m.name}** (${m.layer}) - \`${m.path}\`: ${m.summary}`);
      }
    }

    if (summary.relevantDecisions.length > 0) {
      lines.push('\n**Architectural Decisions (ADRs)**:');
      for (const d of summary.relevantDecisions) {
        lines.push(`- [${d.status}] **${d.title}**: ${d.summary}`);
      }
    }

    if (summary.relevantLessons.length > 0) {
      lines.push('\n**Verified Bug Lessons & Rules to Follow**:');
      for (const l of summary.relevantLessons) {
        lines.push(`- **${l.title}**: *${l.rule}*`);
      }
    }

    if (summary.relevantFlows.length > 0) {
      lines.push('\n**Associated Execution Flows**:');
      for (const f of summary.relevantFlows) {
        lines.push(`- **${f.title}**: Triggered by ${f.trigger}`);
      }
    }

    if (summary.invariants.length > 0) {
      lines.push('\n**Core Architecture Invariants**:');
      for (const inv of summary.invariants) {
        lines.push(`- ${inv}`);
      }
    }

    return lines.join('\n');
  }
}
