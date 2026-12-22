/**
 * Pure incremental session synchronization tracker (R5-04).
 *
 * Guarantees:
 * - Detects edits to ANY message (earlier or latest), same-length edits anywhere
 *   in content (full content hash), attachment-only edits, persisted metadata edits,
 *   stopped/interrupted/error changes, authoritative edit/truncate/revert flags,
 *   and title/pin changes.
 * - Uses per-message WeakMap digest caching so unchanged messages are O(1) without
 *   re-serializing full conversation history on every streaming token.
 * - Strictly tracks account epoch (`userId` + monotonic `epoch`): account switches
 *   reset baselines and cause late/wrong-account acks to be ignored.
 * - Tracks exact dispatched fingerprints per batch so concurrent mutations made
 *   while a PUT is in flight stay dirty after the older PUT is acknowledged.
 * - Preserves local edits made before hydration baseline seeding completes.
 * - Never loses dirty state on failed PUTs.
 * - Allows immediate terminal saves (`persistSessionSnapshot`) to advance a single
 *   session baseline so debounced auto-sync skips redundant follow-up PUTs.
 */

export function fnv1aHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function stableHashValue(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undef';
  const t = typeof value;
  if (typeof value === 'string') return `s:${value.length}:${fnv1aHash(value)}`;
  if (t === 'number') return Number.isFinite(value as number) ? `n:${value}` : 'n:nan';
  if (t === 'boolean') return value ? 'b:1' : 'b:0';
  if (t !== 'object') return `o:${t}`;

  const obj = value as object;
  if (seen.has(obj)) return '[circ]';
  seen.add(obj);

  if (Array.isArray(obj)) {
    const parts = obj.map((item) => stableHashValue(item, seen));
    return `arr:${parts.length}:${fnv1aHash(parts.join(','))}`;
  }

  const rec = obj as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    pairs.push(`${k}=${stableHashValue(rec[k], seen)}`);
  }
  return `obj:${fnv1aHash(pairs.join('|'))}`;
}

export interface SyncSessionLike {
  id?: string;
  title?: string;
  updatedAt?: number | string;
  isPinned?: boolean;
  authoritativeMessages?: boolean;
  messages?: unknown[];
}

export interface DispatchedSyncBatch {
  token: number;
  epoch: number;
  userId: string | null;
  prefsDirty: boolean;
  prefsHash: string;
  skillsDirty: boolean;
  skillsHash: string;
  sessionFingerprints: Map<string, string>;
}

export interface SyncDiffResult<TSession extends SyncSessionLike = SyncSessionLike> {
  prefsDirty: boolean;
  skillsDirty: boolean;
  dirtySessions: TSession[];
  currentSessionFingerprints: Map<string, string>;
  hasChanges: boolean;
}

export interface AckResult {
  applied: boolean;
  reason?: 'wrong_account' | 'stale_epoch' | 'unknown_batch' | 'failed';
  appliedSessionIds: string[];
}

export class IncrementalSessionSyncTracker {
  private readonly messageDigestCache = new WeakMap<object, string>();
  private userId: string | null = null;
  private epoch = 0;
  private seeded = false;
  private nextToken = 1;

  private lastSyncedPrefsHash = '';
  private lastSyncedSkillsHash = '';
  private lastSyncedSessionFingerprints = new Map<string, string>();
  private pendingLocalDirtySessionIds = new Set<string>();
  private inFlightBatches = new Map<number, DispatchedSyncBatch>();

  public getCurrentEpoch(): number {
    return this.epoch;
  }

  public getCurrentUserId(): string | null {
    return this.userId;
  }

  public isSeeded(): boolean {
    return this.seeded;
  }

  public reset(newUserId: string | null): void {
    this.epoch++;
    this.userId = newUserId;
    this.seeded = false;
    this.lastSyncedPrefsHash = '';
    this.lastSyncedSkillsHash = '';
    this.lastSyncedSessionFingerprints = new Map();
    this.pendingLocalDirtySessionIds.clear();
    this.inFlightBatches.clear();
  }

  public ensureUser(userId: string | null): boolean {
    if (this.userId !== userId) {
      this.reset(userId);
      return true;
    }
    return false;
  }

  public markLocalMutation(sessionId: string): void {
    if (sessionId) {
      this.pendingLocalDirtySessionIds.add(sessionId);
    }
  }

  /**
   * Computes a deterministic digest for a single message object.
   * Uses WeakMap caching keyed by object reference (React immutable state),
   * while hashing full content, attachments, and all persisted metadata fields.
   * Excludes transient display-only streaming buffers (`thinkingContent`).
   */
  public fingerprintMessage(msg: unknown): string {
    if (!msg || typeof msg !== 'object') {
      return stableHashValue(msg);
    }
    const cached = this.messageDigestCache.get(msg as object);
    if (cached !== undefined) {
      return cached;
    }

    const m = msg as Record<string, unknown>;
    const content = typeof m.content === 'string' ? m.content : '';
    const displayed = typeof m.displayedContent === 'string' ? m.displayedContent : '';
    const parts = [
      String(m.id ?? ''),
      String(m.role ?? ''),
      `c:${content.length}:${fnv1aHash(content)}`,
      displayed && displayed !== content ? `d:${displayed.length}:${fnv1aHash(displayed)}` : '',
      m.error ? 'err:1' : 'err:0',
      typeof m.errorStatus === 'string' || typeof m.errorStatus === 'number' ? `es:${m.errorStatus}` : '',
      m.stopped ? 'st:1' : 'st:0',
      typeof m.stoppedReason === 'string' ? `sr:${fnv1aHash(m.stoppedReason)}` : '',
      m.interrupted ? 'in:1' : 'in:0',
      typeof m.modelName === 'string' ? `mn:${fnv1aHash(m.modelName)}` : '',
      m.isFallback ? 'fb:1' : 'fb:0',
      typeof m.rating === 'number' ? `rt:${m.rating}` : '',
      typeof m.thoughtDurationSeconds === 'number' ? `td:${m.thoughtDurationSeconds}` : '',
      typeof m.activeVersionIndex === 'number' ? `av:${m.activeVersionIndex}` : '',
      typeof m.generationPhase === 'string' ? `gp:${m.generationPhase}` : '',
      Array.isArray(m.attachments) ? `att:${stableHashValue(m.attachments)}` : 'att:0',
      Array.isArray(m.editHistory) ? `eh:${stableHashValue(m.editHistory)}` : 'eh:0',
      m.metadata && typeof m.metadata === 'object' ? `md:${stableHashValue(m.metadata)}` : '',
      m.routingMetadata && typeof m.routingMetadata === 'object' ? `rm:${stableHashValue(m.routingMetadata)}` : '',
      typeof m.parentMessageId === 'string' ? `pm:${m.parentMessageId}` : '',
    ];

    const digest = fnv1aHash(parts.join('|'));
    this.messageDigestCache.set(msg as object, digest);
    return digest;
  }

  public fingerprintSession(session: SyncSessionLike): string {
    const msgs = Array.isArray(session?.messages) ? session.messages : [];
    const msgDigests = new Array<string>(msgs.length);
    for (let i = 0; i < msgs.length; i++) {
      msgDigests[i] = this.fingerprintMessage(msgs[i]);
    }
    const header = [
      String(session?.id ?? ''),
      String(session?.title ?? ''),
      String(session?.updatedAt ?? ''),
      session?.isPinned ? 'pin:1' : 'pin:0',
      session?.authoritativeMessages ? 'auth:1' : 'auth:0',
      `len:${msgs.length}`,
      fnv1aHash(msgDigests.join(',')),
    ];
    return header.join('|');
  }

  public hashSnapshot(snapshot: unknown): string {
    return stableHashValue(snapshot);
  }

  /**
   * Seeds the baseline on initial hydration without emitting a redundant PUT.
   * Sessions marked locally dirty prior to seeding remain dirty so edits made
   * during hydration are never lost.
   */
  public seedBaseline<TSession extends SyncSessionLike>(
    sessions: TSession[],
    prefsHash: string,
    skillsHash: string,
    userId: string | null = this.userId,
  ): void {
    if (this.userId !== userId) {
      if (this.userId === null && !this.seeded) {
        this.userId = userId;
      } else {
        this.reset(userId);
      }
    }
    this.seeded = true;
    this.lastSyncedPrefsHash = prefsHash;
    this.lastSyncedSkillsHash = skillsHash;
    const nextMap = new Map<string, string>();
    for (const s of sessions || []) {
      if (!s?.id) continue;
      if (this.pendingLocalDirtySessionIds.has(s.id)) {
        // Keep unseeded so next diff detects and syncs the local mutation made during hydration.
        continue;
      }
      nextMap.set(s.id, this.fingerprintSession(s));
    }
    this.lastSyncedSessionFingerprints = nextMap;
  }

  public computeDiff<TSession extends SyncSessionLike>(
    sessions: TSession[],
    prefsHash: string,
    skillsHash: string,
  ): SyncDiffResult<TSession> {
    const currentSessionFingerprints = new Map<string, string>();
    const dirtySessions: TSession[] = [];

    for (const s of sessions || []) {
      if (!s?.id) continue;
      const fp = this.fingerprintSession(s);
      currentSessionFingerprints.set(s.id, fp);
      const isLocallyDirty = this.pendingLocalDirtySessionIds.has(s.id);
      if (isLocallyDirty || this.lastSyncedSessionFingerprints.get(s.id) !== fp) {
        dirtySessions.push(s);
      }
    }

    const prefsDirty = prefsHash !== this.lastSyncedPrefsHash;
    const skillsDirty = skillsHash !== this.lastSyncedSkillsHash;

    return {
      prefsDirty,
      skillsDirty,
      dirtySessions,
      currentSessionFingerprints,
      hasChanges: prefsDirty || skillsDirty || dirtySessions.length > 0,
    };
  }

  public beginDispatch<TSession extends SyncSessionLike>(
    diff: SyncDiffResult<TSession>,
    prefsHash: string,
    skillsHash: string,
  ): DispatchedSyncBatch {
    const sessionFingerprints = new Map<string, string>();
    for (const s of diff.dirtySessions) {
      if (!s?.id) continue;
      const fp = diff.currentSessionFingerprints.get(s.id) ?? this.fingerprintSession(s);
      sessionFingerprints.set(s.id, fp);
    }

    const batch: DispatchedSyncBatch = {
      token: this.nextToken++,
      epoch: this.epoch,
      userId: this.userId,
      prefsDirty: diff.prefsDirty,
      prefsHash,
      skillsDirty: diff.skillsDirty,
      skillsHash,
      sessionFingerprints,
    };
    this.inFlightBatches.set(batch.token, batch);
    return batch;
  }

  /**
   * Applies an async PUT acknowledgment strictly when:
   * - `accepted === true`
   * - `epoch` and `userId` match the active account session
   * - If `appliedSessionIds` is provided by the server, only those sessions advance baseline.
   *
   * Because baselines are set to the EXACT dispatched fingerprint (not the latest live
   * session fingerprint), any edit that occurred while the PUT was in flight stays dirty.
   */
  public acknowledge(
    batch: DispatchedSyncBatch,
    result: { accepted: boolean; appliedSessionIds?: string[] },
  ): AckResult {
    this.inFlightBatches.delete(batch.token);

    if (batch.userId !== this.userId) {
      return { applied: false, reason: 'wrong_account', appliedSessionIds: [] };
    }
    if (batch.epoch !== this.epoch) {
      return { applied: false, reason: 'stale_epoch', appliedSessionIds: [] };
    }
    if (!result.accepted) {
      return { applied: false, reason: 'failed', appliedSessionIds: [] };
    }

    if (batch.prefsDirty) {
      this.lastSyncedPrefsHash = batch.prefsHash;
    }
    if (batch.skillsDirty) {
      this.lastSyncedSkillsHash = batch.skillsHash;
    }

    const allowedSet =
      Array.isArray(result.appliedSessionIds) && result.appliedSessionIds.length > 0
        ? new Set(result.appliedSessionIds)
        : null;

    const appliedSessionIds: string[] = [];
    for (const [sessionId, dispatchedFp] of batch.sessionFingerprints.entries()) {
      if (allowedSet && !allowedSet.has(sessionId)) {
        continue;
      }
      this.lastSyncedSessionFingerprints.set(sessionId, dispatchedFp);
      this.pendingLocalDirtySessionIds.delete(sessionId);
      appliedSessionIds.push(sessionId);
    }

    return { applied: true, appliedSessionIds };
  }

  /**
   * Marks a single session baseline as synced right after an immediate terminal save
   * (`persistSessionSnapshot`) succeeds so the debounced auto-sync skips a duplicate PUT.
   */
  public markSessionSynced(session: SyncSessionLike, expectedUserId?: string | null): boolean {
    if (!session?.id) return false;
    if (expectedUserId !== undefined && expectedUserId !== this.userId) {
      return false;
    }
    const fp = this.fingerprintSession(session);
    this.lastSyncedSessionFingerprints.set(session.id, fp);
    this.pendingLocalDirtySessionIds.delete(session.id);
    return true;
  }

  public removeSession(sessionId: string): void {
    this.lastSyncedSessionFingerprints.delete(sessionId);
    this.pendingLocalDirtySessionIds.delete(sessionId);
  }
}

let sharedTrackerInstance: IncrementalSessionSyncTracker | null = null;

export function getSharedSessionSyncTracker(): IncrementalSessionSyncTracker {
  if (!sharedTrackerInstance) {
    sharedTrackerInstance = new IncrementalSessionSyncTracker();
  }
  return sharedTrackerInstance;
}
