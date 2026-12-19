import React from "react";
import { Cpu, Search, Check, Sparkles, X, ChevronDown } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";
import {
  isModelCompatibleWithProvider,
  isModelDisabledEntry,
  normalizeProviderName,
} from "@/services/modelSelectionPolicy";

export function ModelSelector({
  isModelSelectorOpen,
  setIsModelSelectorOpen,
  currentModel,
  setCurrentModel,
  ModelId,
  modelSearch,
  setModelSearch,
  modelCatalog = [],
  apiKeys = [],
  activeKeyId,
  globalEnabledModels = [],
  modelQueueManager,
  isLoadingModels = false,
  theme
}: any) {
  const activeKey = apiKeys.find((k: any) => k.id === activeKeyId);
  const activeProvider = activeKey ? normalizeProviderName(activeKey.provider) : "google";
  const enabledKeyModels = Array.isArray(activeKey?.models)
    ? activeKey.models.filter((m: string) => typeof m === "string" && m.trim() && !isModelDisabledEntry(m))
    : [];

  // Build candidate entries from modelCatalog + any key-enabled custom IDs missing from catalog
  const catalogList = Array.isArray(modelCatalog) ? modelCatalog : [];
  const catalogIdSet = new Set(catalogList.map((m: any) => m.id));
  const extraKeyEntries = enabledKeyModels
    .filter((id: string) => !catalogIdSet.has(id))
    .map((id: string) => ({ id, name: id, provider: activeProvider }));

  const providerFilteredModels = [...catalogList, ...extraKeyEntries].filter((modelInfo: any) => {
    if (!modelInfo?.id) return false;
    if (activeKey) {
      const inKeyPool =
        enabledKeyModels.includes(modelInfo.id) ||
        (enabledKeyModels.length === 0 && (activeProvider === "openrouter" || activeProvider === "custom"));
      if (!inKeyPool) return false;
      return isModelCompatibleWithProvider(
        modelInfo.id,
        activeProvider,
        Array.isArray(activeKey.models) ? activeKey.models : undefined,
        catalogList,
      );
    }
    const inGlobalPool = globalEnabledModels.includes(modelInfo.id);
    if (!inGlobalPool) return false;
    return isModelCompatibleWithProvider(modelInfo.id, "google", undefined, catalogList);
  });

  const searchLower = (modelSearch || "").toLowerCase().trim();
  const visibleModels = providerFilteredModels.filter((m: any) => {
    if (!searchLower) return true;
    return (
      String(m.name || "").toLowerCase().includes(searchLower) ||
      String(m.id || "").toLowerCase().includes(searchLower)
    );
  });

  return (
    <div className="relative">
      <button
        id="model-selector-container"
        onClick={() => setIsModelSelectorOpen(!isModelSelectorOpen)}
        className={cn(
          "flex items-center gap-2 px-2.5 sm:px-3 py-1.5 bg-[#0a0a0c] border rounded-xl text-[10px] font-mono transition-all active:scale-95 shadow-inner",
          isModelSelectorOpen
            ? "border-cyan-500 shadow-[0_0_10px_rgba(6,182,212,0.1)]"
            : "border-zinc-800 hover:border-zinc-700",
        )}
      >
        <Cpu
          size={12}
          className={cn(
            "shrink-0 transition-colors",
            isModelSelectorOpen ? "text-cyan-400" : "text-cyan-600",
          )}
        />
        <span className="text-zinc-300 font-bold uppercase tracking-tight hidden xs:inline">
          {currentModel === ModelId.HYBRID
            ? "HYBRID AUTO"
            : [ModelId.PRO, ModelId.FLASH_3_8, ModelId.FLASH, ModelId.LITE].includes(
                  currentModel as any,
                )
              ? currentModel === ModelId.PRO
                ? "PRO 3.1"
                : currentModel === ModelId.FLASH_3_8
                  ? "FLASH 3.8"
                  : currentModel === ModelId.LITE
                    ? "LITE 3.1"
                    : "FLASH 3.7"
              : (currentModel || "")
                  .split("/")
                  .pop()
                  ?.replace("gemini-", "")
                  .toUpperCase() || "SELECT MODEL"}
        </span>
        <ChevronDown
          size={10}
          className={cn(
            "text-zinc-600 transition-transform duration-300",
            isModelSelectorOpen && "rotate-180 text-cyan-400",
          )}
        />
      </button>

      {/* Dropdown Menu */}
      <AnimatePresence>
        {isModelSelectorOpen && (
          <>
            <div
              className="fixed inset-0 z-40 bg-transparent"
              onClick={() => setIsModelSelectorOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              className="absolute top-full right-0 mt-3 w-56 sm:w-72 bg-[#0d0d0f] border border-zinc-800 rounded-2xl shadow-[0_20px_50px_-12px_rgba(0,0,0,0.8)] z-50 overflow-hidden"
            >
              <div className="p-3 border-b border-zinc-800 bg-zinc-900/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                    {activeKey ? `${activeProvider.toUpperCase()} Models` : "Google System Models"}
                  </span>
                  <button
                    onClick={() => setIsModelSelectorOpen(false)}
                    className="text-zinc-700 hover:text-zinc-400"
                  >
                    <X size={10} />
                  </button>
                </div>
                <div className="relative">
                  <Search
                    size={10}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-600"
                  />
                  <input
                    type="text"
                    placeholder="Filter neural nodes..."
                    value={modelSearch}
                    onChange={(e) => setModelSearch(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="w-full bg-black/40 border border-zinc-800 rounded-lg pl-7 pr-3 py-1.5 text-[9px] font-mono outline-none focus:border-cyan-500/30 transition-all text-zinc-300"
                    autoFocus
                  />
                </div>
              </div>

              <div className="max-h-64 overflow-y-auto custom-scrollbar p-2 space-y-1">
                {isLoadingModels && catalogList.length === 0 ? (
                  <div className="space-y-1.5 p-1">
                    {[1, 2, 3, 4].map((i) => (
                      <div
                        key={i}
                        className="px-3 py-2 rounded-xl bg-zinc-900/40 border border-zinc-800/60 flex flex-col gap-1.5 animate-pulse"
                      >
                        <div className="h-3 w-28 bg-zinc-800 rounded" />
                        <div className="h-2 w-16 bg-zinc-850 rounded" />
                      </div>
                    ))}
                    <div className="text-center py-2 text-[9px] font-mono text-zinc-500">
                      Loading neural models...
                    </div>
                  </div>
                ) : visibleModels.length === 0 ? (
                  <div className="text-center py-4 px-2 space-y-1">
                    <div className="text-[10px] font-mono font-bold text-zinc-400">
                      {searchLower
                        ? "No matching models"
                        : activeKey
                        ? `No models enabled for ${activeProvider.toUpperCase()}`
                        : "No models enabled"}
                    </div>
                    <div className="text-[9px] font-mono text-zinc-600">
                      {searchLower
                        ? "Try clearing your search filter."
                        : "Enable compatible models in Model Catalog or Manage API Keys."}
                    </div>
                  </div>
                ) : (
                  visibleModels.map((modelInfo: any) => (
                    <button
                      key={modelInfo.id}
                      onClick={() => {
                        setCurrentModel(modelInfo.id);
                        modelQueueManager.promoteToCurrent(modelInfo.id);
                        setIsModelSelectorOpen(false);
                      }}
                      className={cn(
                        "w-full text-left px-3 py-2 rounded-xl text-[11px] font-mono transition-all flex items-center justify-between group",
                        currentModel === modelInfo.id
                          ? "bg-cyan-500/10 text-cyan-400 border border-cyan-500/20"
                          : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200 border border-transparent",
                      )}
                    >
                      <div className="flex flex-col gap-0.5">
                        <span className="font-bold flex items-center gap-1.5">
                          {modelInfo.name || modelInfo.id}
                          {currentModel === modelInfo.id && (
                            <Sparkles
                              size={10}
                              className="text-cyan-500 animate-pulse"
                            />
                          )}
                        </span>
                        <span className="text-[9px] text-zinc-600 truncate max-w-[175px]">
                          {modelInfo.id}
                        </span>
                      </div>
                      {currentModel === modelInfo.id && (
                        <Check size={14} className="text-cyan-500" />
                      )}
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
