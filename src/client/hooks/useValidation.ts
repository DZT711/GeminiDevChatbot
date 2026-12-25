import { useState, useEffect, useRef, useCallback } from "react";
import { geminiService } from "@/services/geminiService";
import { storageService } from "@/services/storageService";
import { Provider } from "@/services/types";
import { isMaskedApiKey } from "../../shared/streamingProtocol";

export type KeyLifecycleStatus =
  | "CREATING"
  | "SAVING"
  | "SAVED"
  | "VERIFYING"
  | "VALID"
  | "INVALID"
  | "UNVERIFIED"
  | "ERROR";

export interface KeyLifecycleEntry {
  status: KeyLifecycleStatus;
  lastVerifiedAt?: number;
  error?: string;
  reasonCode?: string;
  discoveredModels?: any[];
  suggestedModels?: any[];
}

export const validateKeyPrefix = (provider: Provider, key: string, expectedPrefix?: string): { valid: boolean; message?: string } => {
  const strictPrefixes: Partial<Record<Provider, string[]>> = {
    [Provider.GOOGLE]: ["AIza", "AQ."],
    [Provider.ANTHROPIC]: ["sk-ant-"],
    [Provider.OPENAI]: ["sk-"],
    [Provider.XAI]: ["xai-"],
  };

  let allowed = strictPrefixes[provider] || [];
  
  if (expectedPrefix) {
    allowed = [...allowed, expectedPrefix];
  }

  if (provider === Provider.CUSTOM) {
    if (expectedPrefix && !key.startsWith(expectedPrefix)) {
      return { valid: false, message: `Custom provider key must start with '${expectedPrefix}'` };
    }
    return { valid: true };
  }

  if (allowed.length > 0 && !allowed.some((prefix) => key.startsWith(prefix))) {
    return {
      valid: false,
      message: `Invalid prefix for ${provider}. Expected one of: ${allowed.join(", ")}`,
    };
  }

  return { valid: true };
};

function isTransientProbeFailure(res: { status?: string; reasonCode?: string; error?: string }): boolean {
  if (res.reasonCode === "NETWORK_ERROR" || res.reasonCode === "TEMPORARY_UNAVAILABLE") return true;
  const err = (res.error || "").toLowerCase();
  return (
    err.includes("503") ||
    err.includes("502") ||
    err.includes("504") ||
    err.includes("timeout") ||
    err.includes("network") ||
    err.includes("failed to fetch") ||
    err.includes("temporarily")
  );
}

function isConclusiveInvalidResult(res: { valid?: boolean; status?: string; error?: string }): boolean {
  if (res.valid || res.status === "VALID") return false;
  if (res.status === "UNVERIFIED") return false;
  const err = (res.error || "").toLowerCase();
  if (err.includes("rate limit") || err.includes("429")) return false;
  if (err.includes("500") || err.includes("503") || err.includes("internal error") || err.includes("temporary")) return false;
  return true;
}

export function useValidation(apiKeys: any[], activeKeyId?: string) {
  const [apiKeyWarning, setApiKeyWarning] = useState<string | null>(null);
  const [keyLifecycleById, setKeyLifecycleById] = useState<Record<string, KeyLifecycleEntry>>({});
  const [isVerifyingKeyId, setIsVerifyingKeyId] = useState<string | null>(null);

  const probeSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const perKeySeqRef = useRef<Record<string, number>>({});

  const markKeyLifecycle = useCallback((keyId: string, entry: KeyLifecycleEntry) => {
    if (!keyId) return;
    setKeyLifecycleById((prev) => ({
      ...prev,
      [keyId]: {
        ...prev[keyId],
        ...entry,
      },
    }));
  }, []);

  const verifyKeyById = useCallback(
    async (
      keyObj: { id: string; name?: string; key?: string; provider?: Provider | string; baseUrl?: string },
      options?: { signal?: AbortSignal },
    ) => {
      const targetId = keyObj.id;
      const mySeq = (perKeySeqRef.current[targetId] || 0) + 1;
      perKeySeqRef.current[targetId] = mySeq;
      setIsVerifyingKeyId(targetId);
      markKeyLifecycle(targetId, { status: "VERIFYING", error: undefined, reasonCode: undefined });

      const normalizedProvider = String(keyObj.provider || "google").trim().toLowerCase();
      const isServerValidated =
        normalizedProvider === "google" ||
        normalizedProvider === "openrouter" ||
        normalizedProvider === "openai" ||
        normalizedProvider === "nvidia";
      const safeKeyForCheck =
        isServerValidated || isMaskedApiKey(keyObj.key) ? "" : (keyObj.key || "");

      let lastRes: Awaited<ReturnType<typeof geminiService.checkKey>> = {
        valid: false,
        status: "UNVERIFIED",
        reasonCode: "NETWORK_ERROR",
        error: "Verification probe did not run.",
      };

      const maxAttempts = 2; // 1 initial attempt + 1 bounded retry on transient failure
      const perAttemptTimeoutMs = 10_000;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (options?.signal?.aborted) {
          if (perKeySeqRef.current[targetId] === mySeq) {
            setIsVerifyingKeyId((curr) => (curr === targetId ? null : curr));
          }
          return {
            valid: false,
            status: "UNVERIFIED" as const,
            reasonCode: "ABORTED",
            error: "Verification cancelled.",
          };
        }
        const attemptAbort = new AbortController();
        let attemptTimedOut = false;
        const onParentAbort = () => attemptAbort.abort();
        if (options?.signal) {
          options.signal.addEventListener("abort", onParentAbort, { once: true });
        }
        const attemptTimer = setTimeout(() => {
          attemptTimedOut = true;
          attemptAbort.abort();
        }, perAttemptTimeoutMs);

        try {
          lastRes = await geminiService.checkKey(
            safeKeyForCheck,
            (keyObj.provider as Provider) || Provider.GOOGLE,
            keyObj.baseUrl,
            targetId,
            attemptAbort.signal,
          );
        } catch (err: any) {
          if (attemptTimedOut) {
            lastRes = {
              valid: false,
              status: "UNVERIFIED",
              reasonCode: "TIMEOUT",
              error: "Provider verification timed out.",
            };
          } else if (err?.name === "AbortError" || options?.signal?.aborted) {
            if (perKeySeqRef.current[targetId] === mySeq) {
              setIsVerifyingKeyId((curr) => (curr === targetId ? null : curr));
            }
            return {
              valid: false,
              status: "UNVERIFIED" as const,
              reasonCode: "ABORTED",
              error: "Verification cancelled.",
            };
          } else {
            lastRes = {
              valid: false,
              status: "UNVERIFIED",
              reasonCode: "NETWORK_ERROR",
              error: err?.message || "Connection probe failed.",
            };
          }
        } finally {
          clearTimeout(attemptTimer);
          if (options?.signal) {
            options.signal.removeEventListener("abort", onParentAbort);
          }
        }

        if (lastRes.valid || lastRes.status === "VALID" || isConclusiveInvalidResult(lastRes)) {
          break;
        }
        if (attempt < maxAttempts - 1 && isTransientProbeFailure(lastRes)) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        break;
      }

      if (perKeySeqRef.current[targetId] !== mySeq) {
        return lastRes;
      }

      setIsVerifyingKeyId((curr) => (curr === targetId ? null : curr));

      if (lastRes.valid || lastRes.status === "VALID") {
        markKeyLifecycle(targetId, {
          status: "VALID",
          lastVerifiedAt: Date.now(),
          error: undefined,
          reasonCode: lastRes.reasonCode,
          discoveredModels: lastRes.discoveredModels || lastRes.models,
          suggestedModels: lastRes.suggestedModels,
        });
        if (activeKeyId === targetId) {
          setApiKeyWarning(null);
        }
      } else if (lastRes.status === "UNVERIFIED") {
        markKeyLifecycle(targetId, {
          status: "UNVERIFIED",
          lastVerifiedAt: Date.now(),
          error: lastRes.error,
          reasonCode: lastRes.reasonCode,
        });
        if (activeKeyId === targetId) {
          setApiKeyWarning(null);
        }
      } else if (isConclusiveInvalidResult(lastRes)) {
        markKeyLifecycle(targetId, {
          status: "INVALID",
          lastVerifiedAt: Date.now(),
          error: lastRes.error,
          reasonCode: lastRes.reasonCode,
        });
        if (activeKeyId === targetId) {
          setApiKeyWarning(
            `CAUTION: API Key "${keyObj.name || targetId}" failed verification probe (${lastRes.error || "Invalid"}). Update it in configurations.`,
          );
        }
      } else {
        markKeyLifecycle(targetId, {
          status: "ERROR",
          lastVerifiedAt: Date.now(),
          error: lastRes.error,
          reasonCode: lastRes.reasonCode,
        });
      }

      return lastRes;
    },
    [activeKeyId, markKeyLifecycle],
  );

  // Immediately scope warning banner to the activeKeyId when selection changes
  useEffect(() => {
    if (!activeKeyId) {
      setApiKeyWarning(null);
      return;
    }
    const activeKeyObj = (apiKeys || []).find((k) => k?.id === activeKeyId);
    if (!activeKeyObj) {
      setApiKeyWarning(null);
      return;
    }
    const entry = keyLifecycleById[activeKeyId];
    if (entry?.status === "INVALID") {
      setApiKeyWarning(
        `CAUTION: API Key "${activeKeyObj.name || activeKeyId}" failed verification probe (${entry.error || "Invalid"}). Update it in configurations.`,
      );
    } else {
      setApiKeyWarning(null);
    }
  }, [activeKeyId, apiKeys, keyLifecycleById]);

  const keysSignature = JSON.stringify(
    (apiKeys || []).map((k) => ({ id: k?.id, provider: k?.provider, hasKey: Boolean(k?.hasKey || (k?.key && String(k.key).trim().length > 5)) })),
  );

  useEffect(() => {
    // Cancel any previous in-flight probe cycle
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
    }

    if (!activeKeyId || !storageService.getSessionToken()) {
      setApiKeyWarning(null);
      return;
    }

    const activeKeyObj = (apiKeys || []).find((k) => k?.id === activeKeyId);
    const hasUsableCredential = Boolean(
      activeKeyObj &&
        (activeKeyObj.hasKey === true ||
          (typeof activeKeyObj.key === "string" &&
            activeKeyObj.key.trim().length > 5 &&
            !activeKeyObj.key.startsWith("dummy") &&
            !activeKeyObj.key.startsWith("your_"))),
    );
    if (!hasUsableCredential) {
      setApiKeyWarning(null);
      return;
    }

    const existingLifecycle = keyLifecycleById[activeKeyId];
    if (existingLifecycle && (existingLifecycle.status === "SAVING" || existingLifecycle.status === "CREATING")) {
      return;
    }

    const seq = ++probeSeqRef.current;
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const timer = setTimeout(async () => {
      if (seq !== probeSeqRef.current || controller.signal.aborted) return;
      await verifyKeyById(activeKeyObj, { signal: controller.signal });
    }, 800);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
    };
  }, [activeKeyId, keysSignature]);

  return {
    apiKeyWarning,
    setApiKeyWarning,
    keyLifecycleById,
    isVerifyingKeyId,
    verifyKeyById,
    markKeyLifecycle,
  };
}
