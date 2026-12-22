/**
 * Unified request-level retry budget governor (R5-02).
 *
 * Ensures that automatic retries across ALL recovery classes (transient errors
 * such as 503/timeout/network AND thought-signature recovery) share a single
 * hard cap per request (default: 1 automatic retry).
 *
 * Distinct concepts tracked explicitly:
 * - initial attempt: does NOT consume retry budget.
 * - automatic retry: consumes 1 unit from `maxAutomaticRetries` BEFORE dispatch
 *   (counts even if retry initialization throws).
 * - fallback transition: policy-gated switch to a different authorized model.
 * - tool continuation: legitimate next turn after tool execution finishes.
 */

export type RetryRecoveryKind = 'transient' | 'thought_signature';

export const MAX_AUTOMATIC_RETRIES_PER_REQUEST = 1;

export const SIDE_EFFECTING_TOOL_NAMES: ReadonlySet<string> = new Set([
  'execute_code',
  'create_file',
  'edit_file',
  'delete_file',
  'run_command',
  'proposeKnowledge',
]);

export function isSideEffectingToolName(toolName: unknown): boolean {
  return typeof toolName === 'string' && SIDE_EFFECTING_TOOL_NAMES.has(toolName.trim());
}

export interface RetryEligibilityInput {
  hasEmittedPublicText: boolean;
  cancelled: boolean;
  sideEffectingToolExecuted?: boolean;
}

export type RetryDenialReason =
  | 'budget_exhausted'
  | 'public_text_emitted'
  | 'cancelled'
  | 'side_effect_executed';

export interface RetryDecision {
  allowed: boolean;
  reason?: RetryDenialReason;
}

export interface RetryAuditEntry {
  attemptNumber: number;
  kind: RetryRecoveryKind;
  model: string;
  reason: string;
}

export class RetryBudgetGovernor {
  public readonly maxAutomaticRetries: number;
  private automaticRetriesUsed = 0;
  private sideEffectExecuted = false;
  private fallbackTransitions = 0;
  private toolContinuations = 0;
  private readonly history: RetryAuditEntry[] = [];

  constructor(maxAutomaticRetries: number = MAX_AUTOMATIC_RETRIES_PER_REQUEST) {
    this.maxAutomaticRetries = Math.max(0, Math.floor(maxAutomaticRetries));
  }

  public get usedRetries(): number {
    return this.automaticRetriesUsed;
  }

  public get remainingRetries(): number {
    return Math.max(0, this.maxAutomaticRetries - this.automaticRetriesUsed);
  }

  public get hasSideEffectingToolExecuted(): boolean {
    return this.sideEffectExecuted;
  }

  public get fallbackCount(): number {
    return this.fallbackTransitions;
  }

  public get toolContinuationCount(): number {
    return this.toolContinuations;
  }

  public get auditHistory(): readonly RetryAuditEntry[] {
    return this.history;
  }

  public recordSideEffectingTool(toolName: string): void {
    if (isSideEffectingToolName(toolName)) {
      this.sideEffectExecuted = true;
    }
  }

  public recordFallbackTransition(): void {
    this.fallbackTransitions++;
  }

  public recordToolContinuation(): void {
    this.toolContinuations++;
  }

  public checkEligibility(input: RetryEligibilityInput): RetryDecision {
    if (input.cancelled) {
      return { allowed: false, reason: 'cancelled' };
    }
    if (input.hasEmittedPublicText) {
      return { allowed: false, reason: 'public_text_emitted' };
    }
    if (this.sideEffectExecuted || input.sideEffectingToolExecuted === true) {
      return { allowed: false, reason: 'side_effect_executed' };
    }
    if (this.automaticRetriesUsed >= this.maxAutomaticRetries) {
      return { allowed: false, reason: 'budget_exhausted' };
    }
    return { allowed: true };
  }

  /**
   * Atomically checks eligibility and consumes 1 retry budget unit BEFORE dispatch.
   * Returns `true` if the retry dispatch is authorized, `false` otherwise.
   * Counting happens before dispatch so even failed retry initialization consumes budget.
   */
  public consumeIfAllowed(
    kind: RetryRecoveryKind,
    model: string,
    reason: string,
    input: RetryEligibilityInput,
  ): { allowed: boolean; denialReason?: RetryDenialReason; retryAttempt: number } {
    const decision = this.checkEligibility(input);
    if (!decision.allowed) {
      return {
        allowed: false,
        denialReason: decision.reason,
        retryAttempt: this.automaticRetriesUsed,
      };
    }
    this.automaticRetriesUsed++;
    this.history.push({
      attemptNumber: this.automaticRetriesUsed,
      kind,
      model,
      reason,
    });
    return {
      allowed: true,
      retryAttempt: this.automaticRetriesUsed,
    };
  }
}
