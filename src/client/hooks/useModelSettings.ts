import { useState, useEffect, useCallback, useRef } from "react";
import { apiClient } from "@/services/apiClient";
import { ModelMetrics } from "@/services/geminiService";
import { modelQueueManager } from "@/services/modelQueueManager";
import { Provider } from "@/services/types";
import {
  buildModelPreferenceStorageKey,
  filterModelsForProviderContext,
  isModelCompatibleWithProvider,
  normalizeProviderName,
  pickBestModelForContext,
  readScopedModelPreference,
  writeScopedModelPreference,
} from "@/services/modelSelectionPolicy";

export interface ModelInformation {
  id: string;
  name: string;
  description: string;
  version: string;
  capabilities: {
    vision: boolean;
    tools: boolean;
    systemInstructions: boolean;
  };
  contextWindow: number;
  provider: string;
  architecture?: string;
  contextLength?: number;
  pricing?: any;
}

const DEFAULT_GOOGLE_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.1-flash-lite",
  "gemini-3.1-pro-preview",
];

export function useModelSettings(
  apiKeys: any[],
  activeKeyId: string,
  globalEnabledModels: string[],
  userId?: string | null,
  isStateLoaded: boolean = true,
) {
  const [globalModelCatalog, setGlobalModelCatalog] = useState<any[]>([]);
  const [modelCatalog, setModelCatalog] = useState<ModelInformation[]>([]);
  
  const [newModelName, setNewModelName] = useState("");
  const [newModelId, setNewModelId] = useState("");
  const [newModelContext, setNewModelContext] = useState("");
  const [newModelTools, setNewModelTools] = useState(false);
  
  const [modelSearch, setModelSearch] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogFilter, setCatalogFilter] = useState("");
  const [catalogPage, setCatalogPage] = useState(1);

  const initialKey = Array.isArray(apiKeys) ? apiKeys.find((k) => k.id === activeKeyId) : undefined;
  const initialProvider = initialKey ? normalizeProviderName(initialKey.provider) : "google";

  const [currentModel, setCurrentModel] = useState<string>(() => {
    try {
      return readScopedModelPreference(userId, initialProvider, activeKeyId || "system", initialKey?.models);
    } catch {
      return "";
    }
  });
  const [metrics, setMetrics] = useState<Record<string, ModelMetrics>>({});
  const [isLoadingModels, setIsLoadingModels] = useState(false);

  const catalogSeqRef = useRef(0);
  const lastScopeRef = useRef<string>("");
  const wasStateLoadedRef = useRef<boolean>(false);
  const currentModelRef = useRef<string>(currentModel);
  currentModelRef.current = currentModel;

  const fetchModels = useCallback(async () => {
    const seq = ++catalogSeqRef.current;
    setIsLoadingModels(true);
    try {
      const data = await apiClient.get<any[]>('/api/models/info');
      if (seq !== catalogSeqRef.current) return;
      if (Array.isArray(data)) {
        setGlobalModelCatalog(data);
        setModelCatalog(data);
      }
    } catch (err) {
      if (seq === catalogSeqRef.current) {
        console.warn("Failed to fetch model catalog", err);
      }
    } finally {
      if (seq === catalogSeqRef.current) {
        setIsLoadingModels(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchModels();
  }, [fetchModels]);

  const refreshModels = useCallback(async () => {
    const seq = ++catalogSeqRef.current;
    setIsLoadingModels(true);
    try {
      const refreshed = await apiClient.post<any[]>('/api/models/refresh', {});
      if (seq !== catalogSeqRef.current) return;
      if (Array.isArray(refreshed) && refreshed.length > 0) {
        setGlobalModelCatalog(refreshed);
        setModelCatalog(refreshed);
      } else {
        await fetchModels();
      }
    } catch (err) {
      if (seq !== catalogSeqRef.current) return;
      console.warn("Failed to refresh models, fallback to fetchModels", err);
      await fetchModels();
    } finally {
      if (seq === catalogSeqRef.current) {
        setIsLoadingModels(false);
      }
    }
  }, [fetchModels]);

  // Persist currentModel strictly under composite (userId, provider, keyId)
  useEffect(() => {
    if (!isStateLoaded || !currentModel) return;
    const activeKey = apiKeys.find((k) => k.id === activeKeyId);
    const activeProvider = activeKey ? normalizeProviderName(activeKey.provider) : "google";
    const keyEnabled = Array.isArray(activeKey?.models) ? activeKey.models : undefined;
    if (!isModelCompatibleWithProvider(currentModel, activeProvider, keyEnabled, modelCatalog)) {
      return;
    }
    try {
      writeScopedModelPreference(currentModel, userId, activeProvider, activeKeyId || "system");
    } catch (_) {}
  }, [currentModel, activeKeyId, apiKeys, userId, isStateLoaded, modelCatalog]);

  // Synchronize queue and active model when active key, provider, user, or enabled pool changes
  useEffect(() => {
    const activeKey = apiKeys.find((k) => k.id === activeKeyId);
    const activeProvider = activeKey ? normalizeProviderName(activeKey.provider) : "google";
    const scopeKey = buildModelPreferenceStorageKey(userId, activeProvider, activeKeyId || "system");
    const scopeChanged = lastScopeRef.current !== scopeKey;
    const isHydrationTransition = isStateLoaded && !wasStateLoadedRef.current;
    lastScopeRef.current = scopeKey;
    wasStateLoadedRef.current = isStateLoaded;

    if (activeKey) {
      const compatibleKeyModels = filterModelsForProviderContext({
        provider: activeProvider,
        activeKey,
        modelCatalog,
      }).map((m) => m.id);

      if (compatibleKeyModels.length > 0) {
        modelQueueManager.setQueue(compatibleKeyModels);
      } else if (activeProvider === "google") {
        modelQueueManager.setQueue(DEFAULT_GOOGLE_MODELS);
      } else {
        modelQueueManager.setQueue([]);
      }
    } else {
      const compatibleGoogleModels = filterModelsForProviderContext({
        provider: "google",
        globalEnabledModels,
        modelCatalog,
      }).map((m) => m.id);

      if (compatibleGoogleModels.length > 0) {
        modelQueueManager.setQueue(compatibleGoogleModels);
      } else {
        modelQueueManager.resetQueue(DEFAULT_GOOGLE_MODELS);
      }
    }

    const scopedSavedModel = readScopedModelPreference(
      userId,
      activeProvider,
      activeKeyId || "system",
      activeKey?.models,
      modelCatalog,
    );

    const liveCurrentModel = currentModelRef.current;
    const candidateCurrent = (scopeChanged && !isHydrationTransition)
      ? scopedSavedModel
      : (liveCurrentModel || scopedSavedModel);
    const nextModel = pickBestModelForContext({
      preferredModel: candidateCurrent,
      provider: activeProvider,
      activeKey,
      globalEnabledModels,
      modelCatalog,
      defaultGoogleModels: DEFAULT_GOOGLE_MODELS,
    });

    if (nextModel !== liveCurrentModel) {
      currentModelRef.current = nextModel;
      setCurrentModel(nextModel);
    }
    if (nextModel) {
      modelQueueManager.promoteToCurrent(nextModel);
      if (isStateLoaded) {
        writeScopedModelPreference(nextModel, userId, activeProvider, activeKeyId || "system");
      }
    }
  }, [activeKeyId, apiKeys, globalEnabledModels, userId, isStateLoaded, modelCatalog]);


  const [managingKeyId, setManagingKeyId] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyVal, setNewKeyVal] = useState("");
  const [newKeyBaseUrl, setNewKeyBaseUrl] = useState("");
  const [newKeyExpectedPrefix, setNewKeyExpectedPrefix] = useState("");
  const [newKeyProvider, setNewKeyProvider] = useState<Provider>(Provider.GOOGLE);
  const [isAddingKey, setIsAddingKey] = useState(false);
  const [visibleKeyIds, setVisibleKeyIds] = useState<string[]>([]);

  const handleSaveKey = async (setApiKeys: any, setValidationStatus: any, setActiveKeyId: any) => {
    if (isAddingKey) {
      if (!newKeyName || !newKeyVal || !newKeyProvider) {
        setValidationStatus({ type: "error", message: "Missing required fields" });
        return;
      }
      const newKey = {
        id: Math.random().toString(36).substr(2, 9),
        name: newKeyName,
        key: newKeyVal,
        provider: newKeyProvider as any,
        baseUrl: newKeyBaseUrl,
        expectedPrefix: newKeyExpectedPrefix,
        models: []
      };
      setApiKeys((prev: any) => [...prev, newKey]);
      setIsAddingKey(false);
      setNewKeyName("");
      setNewKeyVal("");
      setNewKeyProvider(Provider.OPENAI);
      setNewKeyBaseUrl("");
      setNewKeyExpectedPrefix("");
    } else if (managingKeyId) {
      setApiKeys((prev: any) => prev.map((k: any) => k.id === managingKeyId ? {
        ...k,
        name: newKeyName || k.name,
        key: newKeyVal || k.key,
        baseUrl: newKeyBaseUrl || k.baseUrl,
        expectedPrefix: newKeyExpectedPrefix || k.expectedPrefix
      } : k));
      setManagingKeyId(null);
    }
  };

  const handleDeleteKey = (id: string, setApiKeys: any, activeKeyId: string | null, setActiveKeyId: any) => {
    setApiKeys((prev: any) => prev.filter((k: any) => k.id !== id));
    if (activeKeyId === id) setActiveKeyId(null);
    if (managingKeyId === id) setManagingKeyId(null);
  };
  return {
    managingKeyId, setManagingKeyId,
    newKeyName, setNewKeyName,
    newKeyVal, setNewKeyVal,
    newKeyBaseUrl, setNewKeyBaseUrl,
    newKeyExpectedPrefix, setNewKeyExpectedPrefix,
    newKeyProvider, setNewKeyProvider,
    isAddingKey, setIsAddingKey,
    visibleKeyIds, setVisibleKeyIds,
    handleSaveKey, handleDeleteKey,
    globalModelCatalog, setGlobalModelCatalog,
    modelCatalog,
    setModelCatalog,
    isLoadingModels, setIsLoadingModels,
    refreshModels,
    newModelName, setNewModelName,
    newModelId, setNewModelId,
    newModelContext, setNewModelContext,
    newModelTools, setNewModelTools,
    modelSearch, setModelSearch,
    catalogSearch, setCatalogSearch,
    catalogFilter, setCatalogFilter,
    catalogPage, setCatalogPage,
    currentModel, setCurrentModel,
    metrics, setMetrics,
  };
}
