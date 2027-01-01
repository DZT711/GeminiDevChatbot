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

import { classifySyncDomain, recordSyncDiagnostic } from '../../shared/syncDiagnostics';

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
  prefsVersion?: number;
  skillsDirty: boolean;
  skillsHash: string;
  sessionFingerprints: Map<string, string>;
  sessionMutationVersions: Map<string, number>;
}

export interface PrefsSyncStateSnapshot {
  latestDesiredPrefsHash: string;
  lastSyncedPrefsHash: string;
  latestPrefsMutationVersion: number;
  lastAckedPrefsVersion: number;
  pendingPrefWrites: number;
  hasInFlightConflict: boolean;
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
  ignoredStaleSessionIds: string[];
  ignoredDeletedSessionIds: string[];
  ignoredPrefsStale: boolean;
  ignoredSkillsStale: boolean;
}

function mapsExactlyEqual<K, V>(a: Map<K, V>, b: Map<K, V>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, val] of a.entries()) {
    if (!b.has(key) || !Object.is(b.get(key), val)) {
      return false;
    }
  }
  return true;
}

export class IncrementalSessionSyncTracker {
  private readonly messageDigestCache = new WeakMap<object, string>();
  private userId: string | null = null;
  private epoch = 0;
  private seeded = false;
  private nextToken = 1;

  private lastSyncedPrefsHash = '';
  private latestDesiredPrefsHash = '';
  private latestPrefsMutationVersion = 0;
  private lastAckedPrefsVersion = 0;
  private lastSyncedSkillsHash = '';
  private lastCommittedPrefsToken = 0;
  private lastCommittedSkillsToken = 0;
  private lastSyncedSessionFingerprints = new Map<string, string>();
  private lastCommittedSessionTokens = new Map<string, number>();
  private deletedSessionTokens = new Map<string, number>();
  private sessionMutationVersions = new Map<string, number>();
  private pendingLocalDirtySessionIds = new Set<string>();
  private inFlightBatches = new Map<number, DispatchedSyncBatch>();
  private batchMeta = new Map<number, { coalesceKey?: string; dispatchPhase: 'queued' | 'dispatched' }>();

  public getCurrentEpoch(): number {
    return this.epoch;
  }

  public getCurrentUserId(): string | null {
    return this.userId;
  }

  public isSeeded(): boolean {
    return this.seeded;
  }

  public hasPendingLocalMutation(sessionId: string): boolean {
    return Boolean(sessionId && this.pendingLocalDirtySessionIds.has(sessionId));
  }

  public hasAnyPendingLocalMutations(): boolean {
    return this.pendingLocalDirtySessionIds.size > 0;
  }

  public getPendingLocalMutationIds(): string[] {
    return Array.from(this.pendingLocalDirtySessionIds);
  }

  public allocateToken(): number {
    return this.nextToken++;
  }

  public reset(newUserId: string | null): void {
    this.epoch++;
    this.userId = newUserId;
    this.seeded = false;
    this.lastSyncedPrefsHash = '';
    this.latestDesiredPrefsHash = '';
    this.latestPrefsMutationVersion = 0;
    this.lastAckedPrefsVersion = 0;
    this.lastSyncedSkillsHash = '';
    this.lastCommittedPrefsToken = 0;
    this.lastCommittedSkillsToken = 0;
    this.lastSyncedSessionFingerprints = new Map();
    this.lastCommittedSessionTokens = new Map();
    this.deletedSessionTokens = new Map();
    this.sessionMutationVersions = new Map();
    this.pendingLocalDirtySessionIds.clear();
    this.inFlightBatches.clear();
    this.batchMeta.clear();
    recordSyncDiagnostic({ event: 'SYNC_ACCOUNT_RESET', source: 'client_tracker', epoch: this.epoch, reason: 'account_switch' });
  }

  public ensureUser(userId: string | null): boolean {
    if (this.userId !== userId) {
      this.reset(userId);
      return true;
    }
    return false;
  }

  public markLocalMutation(sessionId: string): number {
    if (!sessionId) return 0;
    const nextVersion = (this.sessionMutationVersions.get(sessionId) ?? 0) + 1;
    this.sessionMutationVersions.set(sessionId, nextVersion);
    this.pendingLocalDirtySessionIds.add(sessionId);
    // An explicit local re-creation/edit after an older delete clears that older tombstone
    // so new writes for this session ID can synchronize cleanly.
    this.deletedSessionTokens.delete(sessionId);
    return nextVersion;
  }

  public getSessionMutationVersion(sessionId: string): number {
    return this.sessionMutationVersions.get(sessionId) ?? 0;
  }

  public recordDesiredPreferences(prefsHash: string): number {
    if (!this.seeded) {
      this.latestDesiredPrefsHash = prefsHash;
      return this.latestPrefsMutationVersion;
    }
    if (prefsHash !== this.latestDesiredPrefsHash) {
      this.latestDesiredPrefsHash = prefsHash;
      this.latestPrefsMutationVersion += 1;
    }
    return this.latestPrefsMutationVersion;
  }

  public hasInFlightPrefsConflict(prefsHash: string): boolean {
    for (const batch of this.inFlightBatches.values()) {
      if (batch.epoch === this.epoch && batch.prefsDirty && batch.prefsHash !== prefsHash) {
        return true;
      }
    }
    return false;
  }

  public hasInFlightPrefsMatching(prefsHash: string): boolean {
    for (const batch of this.inFlightBatches.values()) {
      if (batch.epoch === this.epoch && batch.prefsDirty && batch.prefsHash === prefsHash) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true strictly when the highest-token active `prefsDirty` batch in the
   * current epoch already carries `prefsHash`. Prevents stale timers from dispatching
   * duplicate identical preference PUTs behind an in-flight reconcile/queued batch
   * without letting an older superseded batch (e.g. A1 behind B) suppress A2.
   */
  public hasLatestInFlightPrefsMatching(prefsHash: string): boolean {
    let latest: DispatchedSyncBatch | null = null;
    for (const batch of this.inFlightBatches.values()) {
      if (batch.epoch !== this.epoch || !batch.prefsDirty) continue;
      if (!latest || batch.token > latest.token) {
        latest = batch;
      }
    }
    return latest !== null && latest.prefsHash === prefsHash;
  }

  /**
   * Like `hasLatestInFlightPrefsMatching`, except returns false when the latest active
   * `prefsDirty` batch is still `queued` under the exact same `coalesceKey` as the
   * incoming dispatch — because enqueueing the incoming batch will supersede that
   * queued owner into `NO_OP` before `sender()` ever executes (`PREF-01A.3-R01`).
   */
  public hasSurvivingPrefsOwnerForCoalesceKey(
    prefsHash: string,
    incomingCoalesceKey?: string,
  ): boolean {
    let latest: DispatchedSyncBatch | null = null;
    for (const batch of this.inFlightBatches.values()) {
      if (batch.epoch !== this.epoch || !batch.prefsDirty) continue;
      if (!latest || batch.token > latest.token) {
        latest = batch;
      }
    }
    if (latest === null || latest.prefsHash !== prefsHash) {
      return false;
    }
    const meta = this.batchMeta.get(latest.token);
    if (
      meta &&
      meta.dispatchPhase === 'queued' &&
      meta.coalesceKey !== undefined &&
      incomingCoalesceKey !== undefined &&
      meta.coalesceKey === incomingCoalesceKey
    ) {
      return false;
    }
    return true;
  }

  private matchesTrackedBatch(tracked: DispatchedSyncBatch, batch: DispatchedSyncBatch): boolean {
    return (
      tracked.epoch === batch.epoch &&
      tracked.userId === batch.userId &&
      tracked.prefsDirty === batch.prefsDirty &&
      tracked.prefsHash === batch.prefsHash &&
      Object.is(tracked.prefsVersion, batch.prefsVersion) &&
      tracked.skillsDirty === batch.skillsDirty &&
      tracked.skillsHash === batch.skillsHash &&
      batch.sessionFingerprints instanceof Map &&
      batch.sessionMutationVersions instanceof Map &&
      mapsExactlyEqual(tracked.sessionFingerprints, batch.sessionFingerprints) &&
      mapsExactlyEqual(tracked.sessionMutationVersions, batch.sessionMutationVersions)
    );
  }

  /**
   * Transitions an active tracked batch from `'queued'` to `'dispatched'` right before
   * the serialized queue invokes `sender()`. Validated by account, epoch, and exact
   * immutable snapshot equality so stale/forged callbacks cannot mutate active state.
   */
  public markBatchDispatched(batch: DispatchedSyncBatch): boolean {
    if (!batch || typeof batch !== 'object' || typeof batch.token !== 'number' || !Number.isFinite(batch.token)) {
      return false;
    }
    if (batch.userId !== this.userId || batch.epoch !== this.epoch) {
      return false;
    }
    const tracked = this.inFlightBatches.get(batch.token);
    if (!tracked || !this.matchesTrackedBatch(tracked, batch)) {
      return false;
    }
    const existing = this.batchMeta.get(tracked.token);
    this.batchMeta.set(tracked.token, {
      coalesceKey: existing?.coalesceKey,
      dispatchPhase: 'dispatched',
    });
    recordSyncDiagnostic({
      event: 'SYNC_BATCH_DISPATCHED',
      source: 'client_tracker',
      epoch: this.epoch,
      batchToken: tracked.token,
      coalesceKey: existing?.coalesceKey ?? 'none',
      phase: 'dispatched',
    });
    return true;
  }

  public getPrefsSyncState(currentPrefsHash?: string): PrefsSyncStateSnapshot {
    const targetHash = currentPrefsHash !== undefined ? currentPrefsHash : this.latestDesiredPrefsHash;
    let pendingPrefWrites = 0;
    let hasInFlightConflict = false;
    for (const batch of this.inFlightBatches.values()) {
      if (batch.epoch === this.epoch && batch.prefsDirty) {
        pendingPrefWrites += 1;
        if (batch.prefsHash !== targetHash) {
          hasInFlightConflict = true;
        }
      }
    }
    return {
      latestDesiredPrefsHash: targetHash,
      lastSyncedPrefsHash: this.lastSyncedPrefsHash,
      latestPrefsMutationVersion: this.latestPrefsMutationVersion,
      lastAckedPrefsVersion: this.lastAckedPrefsVersion,
      pendingPrefWrites,
      hasInFlightConflict,
    };
  }

  public needsPrefsReconcile(currentPrefsHash?: string): boolean {
    if (!this.seeded) return false;
    const targetHash = currentPrefsHash !== undefined ? currentPrefsHash : this.latestDesiredPrefsHash;
    if (targetHash !== this.lastSyncedPrefsHash) return true;
    return this.hasInFlightPrefsConflict(targetHash);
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
      session?.isPinned || (session as any)?.pinned ? 'pin:1' : 'pin:0',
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
    this.latestDesiredPrefsHash = prefsHash;
    this.latestPrefsMutationVersion = 0;
    this.lastAckedPrefsVersion = 0;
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
    recordSyncDiagnostic({
      event: 'SYNC_HYDRATION_BASELINE_SEEDED',
      source: 'client_tracker',
      epoch: this.epoch,
      sessionCount: nextMap.size,
    });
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

    this.recordDesiredPreferences(prefsHash);
    const prefsDirty =
      prefsHash !== this.lastSyncedPrefsHash || this.hasInFlightPrefsConflict(prefsHash);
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
    options?: {
      coalesceKey?: string;
      initialDispatchPhase?: 'queued' | 'dispatched';
    },
  ): DispatchedSyncBatch {
    const internalFingerprints = new Map<string, string>();
    const internalMutationVersions = new Map<string, number>();
    for (const s of diff.dirtySessions) {
      if (!s?.id) continue;
      const fp = diff.currentSessionFingerprints.get(s.id) ?? this.fingerprintSession(s);
      internalFingerprints.set(s.id, fp);
      internalMutationVersions.set(s.id, this.sessionMutationVersions.get(s.id) ?? 0);
    }

    if (diff.prefsDirty) {
      this.recordDesiredPreferences(prefsHash);
    }
    const token = this.nextToken++;
    const prefsVersion = diff.prefsDirty ? this.latestPrefsMutationVersion : undefined;
    const internalBatch: DispatchedSyncBatch = {
      token,
      epoch: this.epoch,
      userId: this.userId,
      prefsDirty: diff.prefsDirty,
      prefsHash,
      prefsVersion,
      skillsDirty: diff.skillsDirty,
      skillsHash,
      sessionFingerprints: internalFingerprints,
      sessionMutationVersions: internalMutationVersions,
    };
    this.inFlightBatches.set(token, internalBatch);
    const initialPhase = options?.initialDispatchPhase ?? 'dispatched';
    this.batchMeta.set(token, {
      coalesceKey: options?.coalesceKey,
      dispatchPhase: initialPhase,
    });
    recordSyncDiagnostic({
      event: 'SYNC_BATCH_REGISTERED',
      source: 'client_tracker',
      epoch: this.epoch,
      batchToken: token,
      domain: classifySyncDomain({
        prefsDirty: diff.prefsDirty,
        skillsDirty: diff.skillsDirty,
        sessionCount: internalFingerprints.size,
      }),
      coalesceKey: options?.coalesceKey ?? 'none',
      phase: initialPhase,
      prefsDirty: diff.prefsDirty,
      skillsDirty: diff.skillsDirty,
      sessionCount: internalFingerprints.size,
    });
    return {
      token,
      epoch: internalBatch.epoch,
      userId: internalBatch.userId,
      prefsDirty: internalBatch.prefsDirty,
      prefsHash: internalBatch.prefsHash,
      prefsVersion: internalBatch.prefsVersion,
      skillsDirty: internalBatch.skillsDirty,
      skillsHash: internalBatch.skillsHash,
      sessionFingerprints: new Map(internalFingerprints),
      sessionMutationVersions: new Map(internalMutationVersions),
    };
  }

  /**
   * Applies an async PUT acknowledgment strictly when:
   * - `accepted === true`
   * - `epoch` and `userId` match the active account session
   * - Exact immutable snapshot equality matches the internal `inFlightBatches` record
   *   including both `sessionFingerprints` and `sessionMutationVersions` Maps (R04).
   *   Forged/mutated rejections NEVER consume the valid pending batch.
   * - Per-resource ordering is monotonic (`tracked.token >= lastCommittedToken`)
   *   so out-of-order late ACKs from older batches NEVER regress newer baselines.
   * - If `result.appliedSessionIds` is an Array (INCLUDING explicit `[]`), ONLY those
   *   IDs are acknowledged (`[]` acknowledges ZERO sessions!). Only `undefined` is
   *   treated as legacy full-batch compatibility; non-array defined values fail closed.
   * - Optional `ackPreferences`/`ackSkills` allow mixed-domain callers to leave
   *   unconfirmed domains dirty (defaulting to `true` for legacy callers).
   * - Deleted sessions (recorded via `removeSession`) are NEVER resurrected by late ACKs.
   * - Sessions mutated locally AFTER this batch was dispatched stay marked dirty.
   */
  public acknowledge(
    batch: DispatchedSyncBatch,
    result: {
      accepted: boolean;
      appliedSessionIds?: string[];
      ackPreferences?: boolean;
      ackSkills?: boolean;
    },
  ): AckResult {
    const emptyMeta = {
      ignoredStaleSessionIds: [] as string[],
      ignoredDeletedSessionIds: [] as string[],
      ignoredPrefsStale: false,
      ignoredSkillsStale: false,
    };

    if (!batch || typeof batch !== 'object' || typeof batch.token !== 'number' || !Number.isFinite(batch.token)) {
      return { applied: false, reason: 'unknown_batch', appliedSessionIds: [], ...emptyMeta };
    }
    if (batch.userId !== this.userId) {
      return { applied: false, reason: 'wrong_account', appliedSessionIds: [], ...emptyMeta };
    }
    if (batch.epoch !== this.epoch) {
      return { applied: false, reason: 'stale_epoch', appliedSessionIds: [], ...emptyMeta };
    }
    const tracked = this.inFlightBatches.get(batch.token);
    if (!tracked || !this.matchesTrackedBatch(tracked, batch)) {
      return { applied: false, reason: 'unknown_batch', appliedSessionIds: [], ...emptyMeta };
    }
    this.inFlightBatches.delete(tracked.token);
    this.batchMeta.delete(tracked.token);
    if (!result || typeof result !== 'object' || !result.accepted) {
      return { applied: false, reason: 'failed', appliedSessionIds: [], ...emptyMeta };
    }

    const shouldAckPrefs = result.ackPreferences !== false;
    let ignoredPrefsStale = false;
    if (tracked.prefsDirty && shouldAckPrefs) {
      if (tracked.token >= this.lastCommittedPrefsToken) {
        this.lastSyncedPrefsHash = tracked.prefsHash;
        this.lastCommittedPrefsToken = tracked.token;
        if (typeof tracked.prefsVersion === 'number' && tracked.prefsVersion >= this.lastAckedPrefsVersion) {
          this.lastAckedPrefsVersion = tracked.prefsVersion;
        }
      } else {
        ignoredPrefsStale = true;
      }
    }

    const shouldAckSkills = result.ackSkills !== false;
    let ignoredSkillsStale = false;
    if (tracked.skillsDirty && shouldAckSkills) {
      if (tracked.token >= this.lastCommittedSkillsToken) {
        this.lastSyncedSkillsHash = tracked.skillsHash;
        this.lastCommittedSkillsToken = tracked.token;
      } else {
        ignoredSkillsStale = true;
      }
    }

    // CRITICAL (R6-03 / R04): Explicit empty array `[]` MUST acknowledge ZERO sessions.
    // Malformed non-array defined values fail closed (acknowledge ZERO sessions).
    // Only `undefined` falls back to legacy full-batch compatibility.
    let allowedSet: Set<string> | null = null;
    if (result.appliedSessionIds !== undefined) {
      allowedSet = Array.isArray(result.appliedSessionIds)
        ? new Set(result.appliedSessionIds.filter((id): id is string => typeof id === 'string'))
        : new Set<string>();
    }

    const appliedSessionIds: string[] = [];
    const ignoredStaleSessionIds: string[] = [];
    const ignoredDeletedSessionIds: string[] = [];

    for (const [sessionId, dispatchedFp] of tracked.sessionFingerprints.entries()) {
      if (allowedSet !== null && !allowedSet.has(sessionId)) {
        continue;
      }

      const deletedAtToken = this.deletedSessionTokens.get(sessionId);
      if (deletedAtToken !== undefined && tracked.token <= deletedAtToken) {
        ignoredDeletedSessionIds.push(sessionId);
        continue;
      }

      const lastCommittedToken = this.lastCommittedSessionTokens.get(sessionId) ?? 0;
      if (tracked.token < lastCommittedToken) {
        ignoredStaleSessionIds.push(sessionId);
        continue;
      }

      this.lastSyncedSessionFingerprints.set(sessionId, dispatchedFp);
      this.lastCommittedSessionTokens.set(sessionId, tracked.token);

      const currentMutVersion = this.sessionMutationVersions.get(sessionId) ?? 0;
      const dispatchedMutVersion = tracked.sessionMutationVersions.get(sessionId) ?? 0;
      if (currentMutVersion === dispatchedMutVersion) {
        this.pendingLocalDirtySessionIds.delete(sessionId);
      }

      appliedSessionIds.push(sessionId);
    }

    recordSyncDiagnostic({
      event: 'SYNC_TRACKER_ACK_APPLIED',
      source: 'client_tracker',
      epoch: this.epoch,
      batchToken: tracked.token,
      domain: classifySyncDomain({
        prefsDirty: tracked.prefsDirty,
        skillsDirty: tracked.skillsDirty,
        sessionCount: tracked.sessionFingerprints.size,
      }),
      prefsDirty: tracked.prefsDirty,
      skillsDirty: tracked.skillsDirty,
      appliedSessionCount: appliedSessionIds.length,
      ignoredStaleCount: ignoredStaleSessionIds.length,
      ignoredDeletedCount: ignoredDeletedSessionIds.length,
      ignoredPrefsStale,
      ignoredSkillsStale,
      phase: 'settled',
    });
    return {
      applied: true,
      appliedSessionIds,
      ignoredStaleSessionIds,
      ignoredDeletedSessionIds,
      ignoredPrefsStale,
      ignoredSkillsStale,
    };
  }

  /**
   * Marks a single session baseline as synced right after an immediate terminal save
   * (`persistSessionSnapshot`) succeeds so the debounced auto-sync skips a duplicate PUT.
   * Participates in the same monotonic token & mutation-version ordering as `acknowledge`.
   */
  public markSessionSynced(
    session: SyncSessionLike,
    expectedUserId?: string | null,
    options?: {
      expectedEpoch?: number;
      dispatchToken?: number;
      expectedMutationVersion?: number;
    },
  ): boolean {
    if (!session?.id) return false;
    if (expectedUserId !== undefined && expectedUserId !== this.userId) {
      return false;
    }
    if (options?.expectedEpoch !== undefined && options.expectedEpoch !== this.epoch) {
      return false;
    }
    const token = options?.dispatchToken ?? this.nextToken++;
    const deletedAtToken = this.deletedSessionTokens.get(session.id);
    if (deletedAtToken !== undefined && token <= deletedAtToken) {
      return false;
    }
    const lastCommitted = this.lastCommittedSessionTokens.get(session.id) ?? 0;
    if (token < lastCommitted) {
      return false;
    }
    const fp = this.fingerprintSession(session);
    this.lastSyncedSessionFingerprints.set(session.id, fp);
    this.lastCommittedSessionTokens.set(session.id, token);

    const currentMutVersion = this.sessionMutationVersions.get(session.id) ?? 0;
    if (
      options?.expectedMutationVersion === undefined ||
      currentMutVersion === options.expectedMutationVersion
    ) {
      this.pendingLocalDirtySessionIds.delete(session.id);
    }
    return true;
  }

  public removeSession(sessionId: string): void {
    if (!sessionId) return;
    this.deletedSessionTokens.set(sessionId, this.nextToken++);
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
