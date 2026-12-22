/**
 * Bounded, decoupled API key registration controller (R2-11, R2-12).
 *
 * Design guarantees:
 * 1. Explicit lifecycle state machine — every registration exits `saving`.
 * 2. Unique operationId per attempt — stale responses & finally callbacks never
 *    clobber newer attempts or unmounted UI.
 * 3. Duplicate submission guard — rapid clicks commit only one credential.
 * 4. Strict separation of persistence (`POST /api/user/keys`, 15s) from optional
 *    provider verification (10s) and model-list update (15s).
 * 5. Uncertain outcomes (`save_status_unknown`) reconcile via `GET /api/user/keys`
 *    instead of blindly duplicating rows.
 * 6. Zero plaintext credential persistence in browser storage, responses, or logs.
 */

export type CredentialRegistrationState =
  | 'idle'
  | 'validating'
  | 'saving'
  | 'saved'
  | 'verifying'
  | 'verified'
  | 'verification_pending'
  | 'verification_failed'
  | 'save_failed'
  | 'cancelled'
  | 'save_status_unknown';

export const CREDENTIAL_TIMEOUTS_MS = {
  persist: 15_000,
  verify: 10_000,
  discovery: 15_000,
} as const;

export interface SafeMaskedApiKeyRecord {
  id: string;
  name: string;
  provider: string;
  baseUrl?: string;
  models?: string[];
  key: string;
  maskedKey: string;
  lastFour: string;
  hasKey: boolean;
  createdAt?: number;
}

export interface CredentialVerificationProbeResult {
  valid: boolean;
  status?: 'VALID' | 'INVALID' | 'UNVERIFIED';
  reasonCode?: string;
  error?: string;
  discoveredModels?: Array<{ id: string }>;
  models?: Array<{ id: string }>;
  suggestedModels?: Array<{ id: string }>;
}

export interface CredentialRegistrationTimings {
  submitToDispatchMs: number;
  persistRequestMs: number;
  reconcileMs?: number;
  verifyMs?: number;
  totalMs: number;
}

export interface CredentialRegistrationSnapshot {
  operationId: string | null;
  state: CredentialRegistrationState;
  keyId: string | null;
  savedKey: SafeMaskedApiKeyRecord | null;
  message: string;
  errorCode?: string;
  activationSucceeded?: boolean;
  activationWarning?: string;
  timingsMs?: CredentialRegistrationTimings;
  isBusySaving: boolean;
  canRetry: boolean;
  canReconcile: boolean;
}

export interface RegisterCredentialInput {
  id?: string;
  name: string;
  provider: string;
  key: string;
  baseUrl?: string;
  setActive?: boolean;
}

export interface CredentialRegistrationTransport {
  persistKey: (
    payload: {
      id: string;
      operationId: string;
      name: string;
      provider: string;
      key: string;
      baseUrl?: string;
      setActive: boolean;
    },
    signal: AbortSignal,
  ) => Promise<{
    success: boolean;
    key: SafeMaskedApiKeyRecord;
    alreadyExists?: boolean;
    activationSucceeded?: boolean;
    activationWarning?: string;
  }>;
  listKeys: (signal: AbortSignal) => Promise<{
    keys: SafeMaskedApiKeyRecord[];
  }>;
  verifyKey?: (
    savedKey: SafeMaskedApiKeyRecord,
    signal: AbortSignal,
  ) => Promise<CredentialVerificationProbeResult>;
  updateKeyModels?: (
    keyId: string,
    models: string[],
    signal: AbortSignal,
  ) => Promise<void>;
}

export function generateCredentialOperationId(prefix = 'key'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now()}-${rand}`;
}

export function classifySaveError(err: unknown): {
  state: 'save_failed' | 'save_status_unknown' | 'cancelled';
  code: string;
  message: string;
} {
  const e = err as { name?: string; status?: number; code?: string; message?: string } | null;
  if (e?.name === 'AbortError' || e?.code === 'ABORTED') {
    return {
      state: 'cancelled',
      code: 'CANCELLED',
      message: 'Credential registration cancelled.',
    };
  }
  if (e?.name === 'CredentialTimeoutError' || e?.code === 'TIMEOUT') {
    return {
      state: 'save_status_unknown',
      code: 'TIMEOUT',
      message: 'Unable to confirm whether the key was saved (request timed out). Refresh the key list or retry.',
    };
  }
  if (e?.status === 401 || e?.code === 'INVALID_TOKEN' || e?.code === 'AUTH_REQUIRED' || e?.code === 'ACCOUNT_NOT_FOUND') {
    return {
      state: 'save_failed',
      code: e?.code === 'ACCOUNT_NOT_FOUND' ? 'ACCOUNT_NOT_FOUND' : 'AUTH_EXPIRED',
      message:
        e?.code === 'ACCOUNT_NOT_FOUND'
          ? 'Your session account could not be found. Please sign in again.'
          : 'Your session has expired. Please sign in again.',
    };
  }
  if (e?.code === 'ENCRYPTION_UNAVAILABLE') {
    return {
      state: 'save_failed',
      code: 'ENCRYPTION_UNAVAILABLE',
      message: 'Credential storage encryption is temporarily unavailable.',
    };
  }
  if (e?.code === 'DB_LOCK_TIMEOUT') {
    return {
      state: 'save_failed',
      code: 'DB_LOCK_TIMEOUT',
      message: 'Database lock contention timed out while saving the credential. Please try again.',
    };
  }
  if (e?.code === 'DB_CONNECTION_TIMEOUT') {
    return {
      state: 'save_failed',
      code: 'DB_CONNECTION_TIMEOUT',
      message: 'Timed out connecting to the credential database. Please try again.',
    };
  }
  if (e?.code === 'DB_TIMEOUT') {
    return {
      state: 'save_failed',
      code: 'DB_TIMEOUT',
      message: 'Database timed out while saving the credential. Please try again.',
    };
  }
  if (e?.code === 'DB_UNAVAILABLE') {
    return {
      state: 'save_failed',
      code: 'DB_UNAVAILABLE',
      message: 'Credential database is temporarily unavailable. Please try again.',
    };
  }
  if (e?.status === 409 || e?.code === 'KEY_ID_CONFLICT') {
    return {
      state: 'save_failed',
      code: 'KEY_ID_CONFLICT',
      message: 'This credential identifier is unavailable. Please retry.',
    };
  }
  if (e?.status === 400) {
    return {
      state: 'save_failed',
      code: e?.code || 'INVALID_INPUT',
      message: 'Please check the provider and key value and try again.',
    };
  }
  if (e instanceof TypeError) {
    // Network drop after request dispatch — server may have committed.
    return {
      state: 'save_status_unknown',
      code: 'NETWORK_UNCERTAIN',
      message: 'Unable to confirm whether the key was saved (network connection lost). Refresh the key list or retry.',
    };
  }
  return {
    state: 'save_failed',
    code: e?.code || 'KEY_SAVE_FAILED',
    message: 'Credential storage is temporarily unavailable.',
  };
}

export function classifyVerificationOutcome(result: CredentialVerificationProbeResult): {
  state: 'verified' | 'verification_pending' | 'verification_failed';
  message: string;
} {
  if (result.valid || result.status === 'VALID') {
    const discovered = result.discoveredModels || result.models || [];
    const suggested = result.suggestedModels || [];
    if (discovered.length > 0) {
      return {
        state: 'verified',
        message: `Key saved and verified (${discovered.length} models discovered).`,
      };
    }
    return {
      state: 'verified',
      message:
        suggested.length > 0
          ? `Key saved and verified (${suggested.length} suggested models available).`
          : 'Key saved successfully.',
    };
  }

  const errText = String(result.error || '').toLowerCase();
  const reason = String(result.reasonCode || '').toUpperCase();
  const isTransient =
    result.status === 'UNVERIFIED' ||
    reason === 'RATE_LIMITED' ||
    reason === 'TEMPORARY_UNAVAILABLE' ||
    reason === 'NETWORK_ERROR' ||
    reason === 'TIMEOUT' ||
    reason === 'ABORTED' ||
    errText.includes('429') ||
    errText.includes('503') ||
    errText.includes('502') ||
    errText.includes('504') ||
    errText.includes('rate limit') ||
    errText.includes('temporarily') ||
    errText.includes('timeout') ||
    errText.includes('network');

  if (isTransient) {
    if (errText.includes('429') || reason === 'RATE_LIMITED') {
      return {
        state: 'verification_pending',
        message: 'Key saved. Verification is pending (provider rate limit).',
      };
    }
    return {
      state: 'verification_pending',
      message: 'Key saved, but the provider is temporarily unavailable.',
    };
  }

  return {
    state: 'verification_failed',
    message: 'Key saved, but provider verification rejected this credential.',
  };
}

function runWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      const err = new Error(`Credential operation timed out after ${timeoutMs}ms.`);
      err.name = 'CredentialTimeoutError';
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([fn(controller.signal), timeoutPromise])
    .catch((err) => {
      if (timedOut) {
        const timeoutErr = new Error(`Credential operation timed out after ${timeoutMs}ms.`);
        timeoutErr.name = 'CredentialTimeoutError';
        throw timeoutErr;
      }
      throw err;
    })
    .finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    });
}

export interface CredentialRegistrationControllerOptions {
  transport: CredentialRegistrationTransport;
  timeouts?: Partial<Record<keyof typeof CREDENTIAL_TIMEOUTS_MS, number>>;
  onStateChange?: (snapshot: CredentialRegistrationSnapshot) => void;
  onSaved?: (
    savedKey: SafeMaskedApiKeyRecord,
    alreadyExists: boolean,
    activation?: { succeeded: boolean; warning?: string },
  ) => void;
  onModelsUpdated?: (keyId: string, models: string[]) => void;
}

/**
 * Stateful, identity-safe controller for registering a single API key at a time.
 * Safe across React unmounts, rapid duplicate clicks, hung verification, and lost acks.
 */
export function createCredentialRegistrationController(
  options: CredentialRegistrationControllerOptions,
) {
  const timeouts = {
    persist: options.timeouts?.persist ?? CREDENTIAL_TIMEOUTS_MS.persist,
    verify: options.timeouts?.verify ?? CREDENTIAL_TIMEOUTS_MS.verify,
    discovery: options.timeouts?.discovery ?? CREDENTIAL_TIMEOUTS_MS.discovery,
  };

  let disposed = false;
  let activeOperationId: string | null = null;
  let activeAbortCtrl: AbortController | null = null;
  let snapshot: CredentialRegistrationSnapshot = {
    operationId: null,
    state: 'idle',
    keyId: null,
    savedKey: null,
    message: '',
    isBusySaving: false,
    canRetry: false,
    canReconcile: false,
  };

  const emit = (next: CredentialRegistrationSnapshot, expectedOpId?: string | null) => {
    if (disposed) return;
    if (expectedOpId !== undefined && activeOperationId !== expectedOpId) return;
    snapshot = next;
    options.onStateChange?.(next);
  };

  const reconcileById = async (targetKeyId: string, opId: string): Promise<SafeMaskedApiKeyRecord | null> => {
    try {
      const listed = await runWithTimeout(
        (signal) => options.transport.listKeys(signal),
        Math.min(timeouts.persist, 5_000),
        activeAbortCtrl?.signal,
      );
      if (disposed || activeOperationId !== opId) return null;
      const found = (listed?.keys || []).find((k) => k.id === targetKeyId) || null;
      return found;
    } catch {
      return null;
    }
  };

  return {
    getSnapshot(): CredentialRegistrationSnapshot {
      return snapshot;
    },

    async reconcile(): Promise<{ found: boolean; keys?: SafeMaskedApiKeyRecord[]; error?: string }> {
      if (disposed || snapshot.isBusySaving) {
        return { found: false };
      }
      const targetKeyId = snapshot.keyId;
      try {
        const listed = await runWithTimeout(
          (signal) => options.transport.listKeys(signal),
          Math.min(timeouts.persist, 8_000),
        );
        if (disposed) return { found: false };
        const keys = Array.isArray(listed?.keys) ? listed.keys : [];
        const matched = targetKeyId ? keys.find((k) => k.id === targetKeyId) || null : null;
        if (matched) {
          options.onSaved?.(matched, true);
          snapshot = {
            operationId: snapshot.operationId,
            state: 'saved',
            keyId: matched.id,
            savedKey: matched,
            message: 'Key confirmed on server.',
            isBusySaving: false,
            canRetry: false,
            canReconcile: false,
          };
          options.onStateChange?.(snapshot);
          return { found: true, keys };
        }
        snapshot = {
          ...snapshot,
          state: 'save_failed',
          errorCode: 'NOT_SAVED',
          message: 'Key was not found on the server. Safe to retry saving.',
          canRetry: true,
          canReconcile: false,
        };
        options.onStateChange?.(snapshot);
        return { found: false, keys };
      } catch (err) {
        if (disposed) return { found: false };
        const isTimeout = (err as { name?: string })?.name === 'CredentialTimeoutError';
        const code = isTimeout ? 'TIMEOUT' : (err as { code?: string })?.code || 'REFRESH_FAILED';
        snapshot = {
          ...snapshot,
          errorCode: code,
          message: isTimeout
            ? 'Refresh timed out while checking the server. Please try again.'
            : 'Unable to reach credential storage to confirm key status.',
          canRetry: true,
          canReconcile: true,
        };
        options.onStateChange?.(snapshot);
        return { found: false, error: snapshot.message };
      }
    },

    cancel(): void {
      if (!activeOperationId) return;
      const prevOpId = activeOperationId;
      activeAbortCtrl?.abort();
      activeAbortCtrl = null;
      activeOperationId = null;
      if (!disposed && snapshot.operationId === prevOpId && snapshot.isBusySaving) {
        snapshot = {
          operationId: prevOpId,
          state: 'cancelled',
          keyId: snapshot.keyId,
          savedKey: snapshot.savedKey,
          message: 'Credential registration cancelled.',
          isBusySaving: false,
          canRetry: true,
          canReconcile: Boolean(snapshot.keyId),
        };
        options.onStateChange?.(snapshot);
      }
    },

    dispose(): void {
      disposed = true;
      activeAbortCtrl?.abort();
      activeAbortCtrl = null;
      activeOperationId = null;
    },

    async register(input: RegisterCredentialInput): Promise<CredentialRegistrationSnapshot> {
      // Prevent duplicate concurrent saves while persistence is in flight.
      if (activeOperationId && snapshot.isBusySaving) {
        return snapshot;
      }

      const opId = generateCredentialOperationId('regop');
      const keyId = input.id?.trim() || generateCredentialOperationId('key');
      const abortCtrl = new AbortController();
      activeOperationId = opId;
      activeAbortCtrl = abortCtrl;

      const trimmedKey = input.key.trim();
      if (!trimmedKey) {
        activeOperationId = null;
        activeAbortCtrl = null;
        const invalid: CredentialRegistrationSnapshot = {
          operationId: opId,
          state: 'save_failed',
          keyId,
          savedKey: null,
          message: 'Key cannot be empty.',
          errorCode: 'EMPTY_KEY',
          isBusySaving: false,
          canRetry: true,
          canReconcile: false,
        };
        snapshot = invalid;
        if (!disposed) options.onStateChange?.(invalid);
        return invalid;
      }

      emit(
        {
          operationId: opId,
          state: 'saving',
          keyId,
          savedKey: null,
          message: `Saving ${input.provider.toUpperCase()} credential...`,
          isBusySaving: true,
          canRetry: false,
          canReconcile: false,
        },
        opId,
      );

      const submitStartedAt = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
      const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now());
      const elapsedMs = (start: number) => Math.max(0, Math.round(nowMs() - start));

      let savedKey: SafeMaskedApiKeyRecord | null = null;
      let alreadyExists = false;
      let activationSucceeded = true;
      let activationWarning: string | undefined;
      let persistRequestMs = 0;
      let reconcileMs: number | undefined;
      let verifyMs: number | undefined;
      const dispatchStartedAt = nowMs();
      const submitToDispatchMs = Math.max(0, Math.round(dispatchStartedAt - submitStartedAt));

      try {
        const persisted = await runWithTimeout(
          (signal) =>
            options.transport.persistKey(
              {
                id: keyId,
                operationId: opId,
                name: input.name.trim(),
                provider: input.provider,
                key: trimmedKey,
                baseUrl: input.baseUrl?.trim() || undefined,
                setActive: input.setActive !== false,
              },
              signal,
            ),
          timeouts.persist,
          abortCtrl.signal,
        );
        persistRequestMs = elapsedMs(dispatchStartedAt);

        if (disposed || activeOperationId !== opId) {
          return snapshot;
        }

        if (!persisted?.success || !persisted?.key?.id) {
          throw Object.assign(new Error('Persistence was not acknowledged.'), {
            code: 'ACK_MISSING',
          });
        }

        savedKey = persisted.key;
        alreadyExists = Boolean(persisted.alreadyExists);
        if (persisted.activationSucceeded === false) {
          activationSucceeded = false;
          activationWarning =
            persisted.activationWarning ||
            'Key saved, but activating it timed out. Select it manually or refresh.';
        }
      } catch (err) {
        persistRequestMs = elapsedMs(dispatchStartedAt);
        if (disposed || activeOperationId !== opId) {
          return snapshot;
        }

        const classified = classifySaveError(err);
        if (classified.state === 'save_status_unknown') {
          const recStart = nowMs();
          const reconciled = await reconcileById(keyId, opId);
          reconcileMs = elapsedMs(recStart);
          if (disposed || activeOperationId !== opId) {
            return snapshot;
          }
          if (reconciled) {
            savedKey = reconciled;
            alreadyExists = true;
          } else {
            const unknownSnap: CredentialRegistrationSnapshot = {
              operationId: opId,
              state: 'save_status_unknown',
              keyId,
              savedKey: null,
              message: classified.message,
              errorCode: classified.code,
              timingsMs: {
                submitToDispatchMs,
                persistRequestMs,
                reconcileMs,
                totalMs: elapsedMs(submitStartedAt),
              },
              isBusySaving: false,
              canRetry: true,
              canReconcile: true,
            };
            snapshot = unknownSnap;
            activeOperationId = null;
            activeAbortCtrl = null;
            if (!disposed) options.onStateChange?.(unknownSnap);
            return unknownSnap;
          }
        } else {
          const failSnap: CredentialRegistrationSnapshot = {
            operationId: opId,
            state: classified.state,
            keyId,
            savedKey: null,
            message: classified.message,
            errorCode: classified.code,
            timingsMs: {
              submitToDispatchMs,
              persistRequestMs,
              totalMs: elapsedMs(submitStartedAt),
            },
            isBusySaving: false,
            canRetry: true,
            canReconcile: false,
          };
          snapshot = failSnap;
          activeOperationId = null;
          activeAbortCtrl = null;
          if (!disposed) options.onStateChange?.(failSnap);
          return failSnap;
        }
      }

      const savedBaseMessage = activationSucceeded
        ? 'Key saved successfully.'
        : activationWarning!;

      // Stage 1 complete: persistence committed! Immediately EXIT `saving`.
      if (!disposed && activeOperationId === opId) {
        options.onSaved?.(savedKey, alreadyExists, {
          succeeded: activationSucceeded,
          ...(activationWarning ? { warning: activationWarning } : {}),
        });
        emit(
          {
            operationId: opId,
            state: 'saved',
            keyId: savedKey.id,
            savedKey,
            message: savedBaseMessage,
            activationSucceeded,
            ...(activationWarning ? { activationWarning } : {}),
            timingsMs: {
              submitToDispatchMs,
              persistRequestMs,
              ...(reconcileMs !== undefined ? { reconcileMs } : {}),
              totalMs: elapsedMs(submitStartedAt),
            },
            isBusySaving: false,
            canRetry: false,
            canReconcile: false,
          },
          opId,
        );
      }

      // Stage 2: Optional verification runs independently with bounded timeout.
      // Never reverts `saved` back to `saving` and never removes the persisted key.
      if (!options.transport.verifyKey) {
        if (activeOperationId === opId) {
          activeOperationId = null;
          activeAbortCtrl = null;
        }
        return snapshot;
      }

      emit(
        {
          operationId: opId,
          state: 'verifying',
          keyId: savedKey.id,
          savedKey,
          message: activationSucceeded
            ? 'Key saved. Verifying connection...'
            : `${activationWarning} Verifying connection...`,
          activationSucceeded,
          ...(activationWarning ? { activationWarning } : {}),
          timingsMs: {
            submitToDispatchMs,
            persistRequestMs,
            ...(reconcileMs !== undefined ? { reconcileMs } : {}),
            totalMs: elapsedMs(submitStartedAt),
          },
          isBusySaving: false,
          canRetry: false,
          canReconcile: false,
        },
        opId,
      );

      let probeResult: CredentialVerificationProbeResult;
      const verifyStartedAt = nowMs();
      try {
        probeResult = await runWithTimeout(
          (signal) => options.transport.verifyKey!(savedKey!, signal),
          timeouts.verify,
          abortCtrl.signal,
        );
      } catch (err) {
        const isTimeout = (err as { name?: string })?.name === 'CredentialTimeoutError';
        probeResult = {
          valid: false,
          status: 'UNVERIFIED',
          reasonCode: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
          error: isTimeout ? 'Provider verification timed out.' : 'Provider temporarily unavailable.',
        };
      }
      verifyMs = elapsedMs(verifyStartedAt);

      if (disposed || activeOperationId !== opId) {
        return snapshot;
      }

      const verifiedOutcome = classifyVerificationOutcome(probeResult);
      const discovered = probeResult.discoveredModels || probeResult.models || [];
      const suggested = probeResult.suggestedModels || [];
      const modelIds = (discovered.length > 0 ? discovered : suggested)
        .map((m) => m?.id)
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

      let finalSavedKey = savedKey;
      if (verifiedOutcome.state === 'verified' && modelIds.length > 0) {
        finalSavedKey = { ...savedKey, models: modelIds };
        options.onModelsUpdated?.(savedKey.id, modelIds);
        if (options.transport.updateKeyModels) {
          try {
            await runWithTimeout(
              (signal) => options.transport.updateKeyModels!(savedKey!.id, modelIds, signal),
              timeouts.discovery,
              abortCtrl.signal,
            );
          } catch {
            // Optional model list update failure must never break saved/verified state.
          }
        }
      }

      if (disposed || activeOperationId !== opId) {
        return snapshot;
      }

      const finalMessage = activationSucceeded
        ? verifiedOutcome.message
        : `${verifiedOutcome.message} ${activationWarning}`;

      const finalSnap: CredentialRegistrationSnapshot = {
        operationId: opId,
        state: verifiedOutcome.state,
        keyId: finalSavedKey.id,
        savedKey: finalSavedKey,
        message: finalMessage,
        activationSucceeded,
        ...(activationWarning ? { activationWarning } : {}),
        timingsMs: {
          submitToDispatchMs,
          persistRequestMs,
          ...(reconcileMs !== undefined ? { reconcileMs } : {}),
          verifyMs,
          totalMs: elapsedMs(submitStartedAt),
        },
        isBusySaving: false,
        canRetry: false,
        canReconcile: false,
      };
      snapshot = finalSnap;
      activeOperationId = null;
      activeAbortCtrl = null;
      options.onStateChange?.(finalSnap);
      return finalSnap;
    },
  };
}
