import { useState, useEffect, useCallback, useRef } from 'react';
import { workspaceService } from '../services/workspaceService.js';
import { storageService } from '../services/storageService.js';

export type SandboxCapabilityState =
  | 'CHECKING'
  | 'DISABLED'
  | 'UNCONFIGURED'
  | 'READY'
  | 'UNAVAILABLE'
  | 'ERROR';

export interface SandboxCapabilitiesSnapshot {
  state: SandboxCapabilityState;
  enabled: boolean;
  canExecute: boolean;
  healthy: boolean;
  provider: string;
  code?: string;
  reason?: string;
  checkedAt?: number;
  capabilities: Record<string, unknown> | null;
  refreshCapabilities: () => Promise<void>;
}

interface RawCapabilitiesResponse {
  health?: {
    healthy?: boolean;
    enabled?: boolean;
    provider?: string;
    code?: string;
    message?: string;
    checkedAt?: number;
  };
  capabilities?: Record<string, unknown> | null;
  provider?: string;
  enabled?: boolean;
  healthy?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

function normalizeCapabilitiesResponse(raw: RawCapabilitiesResponse): Omit<SandboxCapabilitiesSnapshot, 'refreshCapabilities'> {
  const health = raw?.health;
  const enabled = typeof health?.enabled === 'boolean' ? health.enabled : Boolean(raw?.enabled);
  const healthy = typeof health?.healthy === 'boolean' ? health.healthy : Boolean(raw?.healthy);
  const provider =
    (typeof health?.provider === 'string' && health.provider.trim()) ||
    (typeof raw?.provider === 'string' && raw.provider.trim()) ||
    'unknown';
  const code =
    (typeof health?.code === 'string' && health.code.trim()) ||
    (typeof raw?.errorCode === 'string' && raw.errorCode.trim()) ||
    undefined;
  const reason =
    (typeof health?.message === 'string' && health.message.trim()) ||
    (typeof raw?.errorMessage === 'string' && raw.errorMessage.trim()) ||
    undefined;
  const checkedAt = typeof health?.checkedAt === 'number' ? health.checkedAt : Date.now();
  const capabilities = raw?.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : null;

  let state: SandboxCapabilityState;
  if (!enabled) {
    if (code === 'SANDBOX_CONFIGURATION_INVALID' || code === 'SANDBOX_PROVIDER_UNSUPPORTED') {
      state = 'UNCONFIGURED';
    } else {
      state = 'DISABLED';
    }
  } else if (healthy) {
    state = 'READY';
  } else if (code === 'SANDBOX_CONFIGURATION_INVALID' || code === 'SANDBOX_PROVIDER_UNSUPPORTED') {
    state = 'UNCONFIGURED';
  } else {
    state = 'UNAVAILABLE';
  }

  return {
    state,
    enabled,
    canExecute: enabled && healthy,
    healthy,
    provider,
    code,
    reason,
    checkedAt,
    capabilities,
  };
}

export function useSandboxCapabilities(autoFetch = true): SandboxCapabilitiesSnapshot {
  const [snapshot, setSnapshot] = useState<Omit<SandboxCapabilitiesSnapshot, 'refreshCapabilities'>>({
    state: 'CHECKING',
    enabled: false,
    canExecute: false,
    healthy: false,
    provider: 'unknown',
    capabilities: null,
  });

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const refreshCapabilities = useCallback(async () => {
    const token = storageService.getSessionToken();
    if (!token) {
      setSnapshot({
        state: 'UNAVAILABLE',
        enabled: false,
        canExecute: false,
        healthy: false,
        provider: 'unknown',
        code: 'UNAUTHENTICATED',
        reason: 'Sign in to check sandbox workspace availability.',
        checkedAt: Date.now(),
        capabilities: null,
      });
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setSnapshot((prev) => ({
      ...prev,
      state: 'CHECKING',
    }));

    try {
      const raw = (await workspaceService.getCapabilities()) as unknown as RawCapabilitiesResponse;
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setSnapshot(normalizeCapabilitiesResponse(raw));
    } catch (err: unknown) {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      const errObj = err as { code?: string; message?: string };
      setSnapshot({
        state: 'ERROR',
        enabled: false,
        canExecute: false,
        healthy: false,
        provider: 'unknown',
        code: typeof errObj?.code === 'string' ? errObj.code : 'CAPABILITIES_FETCH_FAILED',
        reason:
          (typeof errObj?.message === 'string' && errObj.message.trim()) ||
          'Unable to verify sandbox capabilities from server.',
        checkedAt: Date.now(),
        capabilities: null,
      });
    }
  }, []);

  useEffect(() => {
    if (!autoFetch) return;
    void refreshCapabilities();
    return () => {
      abortRef.current?.abort();
    };
  }, [autoFetch, refreshCapabilities]);

  return {
    ...snapshot,
    refreshCapabilities,
  };
}
