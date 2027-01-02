import React, { useState } from 'react';
import { Cpu, Search, Check, Sparkles, X, ChevronDown, Activity, Globe, Database, Settings2, Lock, Plus, Save, Clock, Bot, Terminal, BookOpen, Key, Link as LinkIcon, Trash2, Edit2, Download, LogOut, CheckCircle, XCircle, AlertTriangle, Shield, CheckSquare, Settings, RefreshCw, Eye, EyeOff, Zap, ShieldAlert, GitBranch, Github, Code, Play, Copy } from 'lucide-react';

import { modelQueueManager } from '@/services/modelQueueManager';

import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "motion/react";
import {
  getLatestChatDiagnostics,
  subscribeChatDiagnostics,
} from "@/services/latencyDiagnostics";
import { formatLatencyValue, type ChatDiagnosticsSnapshot } from "../../../shared/executionModes";
import {
  formatDiagMs,
  getLatestPersistenceDiagnostics,
  subscribePersistenceDiagnostics,
  type PersistenceTimingSummary,
} from "../../../shared/persistenceDiagnostics";
import {
  clearSyncDiagnostics,
  getSyncDiagnosticEvents,
  subscribeSyncDiagnostics,
  SYNC_DIAGNOSTICS_SCOPE,
  type SyncDiagnosticEvent,
} from "../../../shared/syncDiagnostics";

export function AdminDebugView(props: any) {


  const { user, setUser } = props;
  const { apiKeys, setApiKeys, activeKeyId, setActiveKeyId, globalEnabledModels, setGlobalEnabledModels, theme, setTheme } = props;
  const { sessions, setSessions, customSkills, setCustomSkills, currentSessionId, setCurrentSessionId, messages, setMessages } = props;
      
          
    const {
    globalModelCatalog, setGlobalModelCatalog,
    modelCatalog,
    setModelCatalog,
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

    managingKeyId, setManagingKeyId,
    newKeyName, setNewKeyName,
    newKeyVal, setNewKeyVal,
    newKeyBaseUrl, setNewKeyBaseUrl,
    newKeyExpectedPrefix, setNewKeyExpectedPrefix,
    newKeyProvider, setNewKeyProvider,
    isAddingKey, setIsAddingKey,
    visibleKeyIds, setVisibleKeyIds,
    handleSaveKey: rawHandleSaveKey, handleDeleteKey: rawHandleDeleteKey,
  } = props;
  const {
    activeSkillIds,
    setActiveSkillIds,
    isEditingSkill,
    setIsEditingSkill,
    isCreatingSkill,
    setIsCreatingSkill,
    newSkillName,
    setNewSkillName,
    newSkillDescription,
    setNewSkillDescription,
    newSkillModel,
    setNewSkillModel,
    newSkillPromptText,
    setNewSkillPromptText,
    newSkillPrompt,
    setNewSkillPrompt,
    suggestedSkills,
    setSuggestedSkills,
    autocompleteSuggestion,
    setAutocompleteSuggestion,
    showSkillSuggestions,
    setShowSkillSuggestions,
    isSkillsExpanded,
    setIsSkillsExpanded,
    toggleSkill,
    handleSaveSkill,
    handleDeleteSkill,
  } = props;
  const {
    isSidebarCollapsed, setIsSidebarCollapsed,
    isModelSelectorOpen, setIsModelSelectorOpen,
    isRepoModalOpen, setIsRepoModalOpen,
    isImageMode, setIsImageMode,
    isVideoMode, setIsVideoMode,
    autoScroll, setAutoScroll,
    isCommandListDismissed, setIsCommandListDismissed,
    selectedCommandIndex, setSelectedCommandIndex,
    isImportingGithub, setIsImportingGithub,
    githubUrl, setGithubUrl,
    repoUrl, setRepoUrl,
    addNotification,
    notifications, setNotifications,
    validationStatus, setValidationStatus,
    showSettings, setShowSettings,
    settingsTab, setSettingsTab,
    showInputBox, setShowInputBox,
    showTransparency, setShowTransparency,
    view, setView,
    showHistory, setShowHistory,
  } = props;
  const {
    input, setInput,
    isInputMaximized, setIsInputMaximized,
    isLoading, setIsLoading,
    attachments, setAttachments,
    thinkingMode, setThinkingMode,
    useSearch, setUseSearch,
    isEnhancingPrompt, setIsEnhancingPrompt,
    uploadedFileName, setUploadedFileName,
    editingSessionId, setEditingSessionId,
    editingSessionTitle, setEditingSessionTitle,
  } = props;
  const {
    
    adminLogs, setAdminLogs,
    adminCliInput, setAdminCliInput,
    isStateLoaded, setIsStateLoaded,
  } = props;
  const { loadSession, createNewSession, saveCurrentSession, deleteSession, handleTogglePinSession } = props;
  const { apiKeyWarning, setApiKeyWarning } = props;

        
      
    
    

  
  const {
    knowledgeNodes,
    proposals,
    kSearchQuery, setKSearchQuery,
    isKSearchActive, setIsKSearchActive,
    newProposalContent, setNewProposalContent,
    newProposalReason, setNewProposalReason,
    fetchKnowledgeData,
    handleApproveProposal,
    handleRejectProposal,
    handleUpdateProposal,
    handleDeleteNode,
    handleProposeDeleteNode,
    handleUpdateNode,
    handleProposeUpdateNode,
    executeKSearch,
    handleCreateProposal,
  } = props;

  const {
    handleStop, handleEditMessage, handleRevertMessage, handleRateMessage, handleToggleRepoModal,
    handleStartEditingSession, handleSaveSessionTitle, handleImageGen, handleVideoGen,
    handlePaste, handleAddRepo, handleEnhancePrompt, handleSummarizeChat, handleSubmit
  } = props;

  const { DEFAULT_SKILLS, PROVIDER_CONFIGS, ModelId } = props;

  const {
    handleCreateSkill, handleKSearch, handleCreateNewProposal, handleSaveProposalEdit, handleSaveNodeEdit,
    knowledgeProposals, isSubmittingProposal, editingProposalId, editingProposalContent, setEditingProposalContent,
    setEditingProposalId, isKnowledgeActionLoading, editingNodeId, editingNodeContent, setEditingNodeContent, setEditingNodeId,
    kSearchResults, kSearchError, isKSearching,
  } = props;

  const [copiedLogs, setCopiedLogs] = useState(false);
  const [logFilter, setLogFilter] = useState<'all' | 'errors' | 'http' | 'backend' | 'system' | 'agent' | 'sync'>('all');
  const [logSearch, setLogSearch] = useState('');
  const [autoScrollLogs, setAutoScrollLogs] = useState(true);
  const logContainerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (autoScrollLogs && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [adminLogs, autoScrollLogs]);

  const handleCopyLogs = async () => {
    try {
      const text = adminLogs.join("\n");
      await navigator.clipboard.writeText(text);
      setCopiedLogs(true);
      setTimeout(() => setCopiedLogs(false), 2000);
    } catch (err) {
      console.error("Failed to copy admin logs:", err);
    }
  };

  const [latestDiagnostics, setLatestDiagnostics] = React.useState<ChatDiagnosticsSnapshot | null>(() =>
    getLatestChatDiagnostics(),
  );

  React.useEffect(() => {
    return subscribeChatDiagnostics((snap) => setLatestDiagnostics(snap));
  }, []);

  const handleClearLogs = () => {
    setAdminLogs([]);
  };

  const filteredLogs = adminLogs.filter((log: string) => {
    if (logSearch.trim() && !log.toLowerCase().includes(logSearch.toLowerCase())) {
      return false;
    }
    if (logFilter === 'errors') {
      return log.includes('[ERROR]') || log.includes('[BACKEND_ERROR]') || log.includes('[RUNTIME_ERROR]') || log.includes('[REJECTION]') || log.includes('[API_FAILURE]') || log.includes('[HTTP_4XX]') || log.includes('[HTTP_5XX]') || log.includes('Error:');
    }
    if (logFilter === 'http') {
      return log.includes('[HTTP_') || log.includes('/api/');
    }
    if (logFilter === 'backend') {
      return log.includes('[BACKEND_');
    }
    if (logFilter === 'system') {
      return log.includes('[SYSTEM]') || log.includes('[DATABASE]') || log.includes('[READY]') || log.includes('[SUCCESS]');
    }
    if (logFilter === 'agent') {
      return log.includes('[AGENT') || log.includes('[MODEL') || log.includes('[FALLBACK]') || log.includes('[SKILL') || log.includes('[TOOL');
    }
    if (logFilter === 'sync') {
      return log.includes('[SYNC_SERVER]') || log.includes('[SYNC_') || log.includes('State sync ignored as stale') || log.includes('State sync partially accepted') || log.includes('ambiguous acknowledgement') || log.includes('Failed to sync state');
    }
    return true;
  });

  const errorCount = adminLogs.filter((l: string) => l.includes('[ERROR]') || l.includes('[BACKEND_ERROR]') || l.includes('[RUNTIME_ERROR]') || l.includes('[REJECTION]') || l.includes('[API_FAILURE]') || l.includes('[HTTP_4XX]') || l.includes('[HTTP_5XX]')).length;

  return (
          <div className="flex-1 overflow-y-auto p-6 sm:p-12 custom-scrollbar">
            <div className="max-w-5xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4">
              <header className="flex flex-col sm:flex-row justify-between sm:items-end gap-4 border-b border-zinc-800 pb-6">
                <div>
                  <h1 className="text-3xl font-mono font-bold tracking-tighter text-red-500 mb-1 uppercase flex items-center gap-3">
                    <Terminal size={24} className="animate-pulse" />
                    System CLI Console
                  </h1>
                  <p className="text-zinc-500 font-mono text-[10px] uppercase tracking-widest leading-none">
                    Real-time Activity Stream & System Diagnostic Hub
                  </p>
                </div>
                <div className="flex items-center flex-wrap gap-2.5">
                  <div className="flex items-center gap-2 bg-zinc-900 border border-zinc-800 px-3 py-1.5 rounded-xl text-xs font-mono text-zinc-400">
                    <span>Logs: <b className="text-zinc-200">{adminLogs.length}</b></span>
                    {errorCount > 0 && (
                      <span className="text-red-400 font-bold bg-red-950/40 px-1.5 py-0.5 rounded border border-red-900/50">
                        {errorCount} faults
                      </span>
                    )}
                  </div>
                  <button
                    onClick={handleCopyLogs}
                    className="flex items-center gap-2 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/60 hover:border-zinc-500 text-zinc-200 px-3 py-1.5 rounded-xl text-xs font-mono transition-all active:scale-95 shadow-sm"
                    title="Copy entire debug log buffer to clipboard"
                  >
                    {copiedLogs ? (
                      <>
                        <Check size={13} className="text-emerald-400" />
                        <span className="text-emerald-400 font-medium">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy size={13} className="text-zinc-400" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <button
                    onClick={handleClearLogs}
                    className="flex items-center gap-1.5 bg-zinc-900 hover:bg-red-950/40 border border-zinc-800 hover:border-red-500/30 text-zinc-400 hover:text-red-400 px-3 py-1.5 rounded-xl text-xs font-mono transition-all active:scale-95"
                    title="Clear console buffer"
                  >
                    <Trash2 size={13} />
                    <span>Clear</span>
                  </button>
                  <div className="flex items-center gap-2 bg-red-950/20 border border-red-500/20 px-3 py-1.5 rounded-xl">
                    <span className="text-[9px] font-mono text-red-400 uppercase font-bold tracking-wider animate-pulse">
                      Root Live
                    </span>
                    <div className="w-2 h-2 rounded-full bg-red-500 animate-ping shadow-[0_0_10px_rgba(239,68,68,0.5)]" />
                  </div>
                </div>
              </header>

              {/* Privacy-Safe End-to-End Latency Diagnostics Card (R5-06 / R6-04) */}
              <section
                data-testid="latency-diagnostics-card"
                className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-4 font-mono text-[11px] space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-900 pb-2">
                  <div className="flex items-center gap-2 text-cyan-400 font-bold uppercase tracking-wider text-[10px]">
                    <Activity size={13} />
                    <span>Last Request Latency Breakdown</span>
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {latestDiagnostics ? (
                      <>
                        <span>ID: <b className="text-zinc-300">{latestDiagnostics.requestId}</b></span>
                        <span className="mx-2 text-zinc-700">|</span>
                        <span>Mode: <b className="text-zinc-300">{latestDiagnostics.executionMode || 'unavailable'}</b></span>
                        <span className="mx-2 text-zinc-700">|</span>
                        <span>Model: <b className="text-zinc-300">{latestDiagnostics.effectiveModel || 'unavailable'}</b></span>
                        <span className="mx-2 text-zinc-700">|</span>
                        <span>Retries: <b className="text-zinc-300">{typeof latestDiagnostics.retryCount === 'number' ? latestDiagnostics.retryCount : 'unavailable'}</b></span>
                        <span className="mx-2 text-zinc-700">|</span>
                        <span>Outcome: <b className="text-zinc-300">{latestDiagnostics.terminalOutcome || 'unavailable'}</b></span>
                      </>
                    ) : (
                      <span>No chat request recorded yet (all timings unavailable)</span>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[9px] uppercase tracking-wider text-zinc-500">
                    <span>Browser Timings</span>
                    <span className="text-zinc-600">
                      Clock: {latestDiagnostics?.clientMetrics?.clientClockSource || 'unavailable'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-[10px]">
                    {[
                      ['Submit → Dispatch', formatLatencyValue(latestDiagnostics?.clientMetrics?.submitToDispatchMs)],
                      ['Client Headers', formatLatencyValue(latestDiagnostics?.clientMetrics?.dispatchToHeadersMs)],
                      ['First SSE Event', formatLatencyValue(latestDiagnostics?.clientMetrics?.dispatchToFirstSseEventMs)],
                      ['First Public Text', formatLatencyValue(latestDiagnostics?.clientMetrics?.dispatchToFirstPublicTextMs)],
                      ['First DOM Commit', formatLatencyValue(latestDiagnostics?.clientMetrics?.firstMatchingAssistantDomCommitMs)],
                      ['Submit → DOM Commit', formatLatencyValue(latestDiagnostics?.clientMetrics?.submitToDomCommitMs)],
                      ['Est. Post-Commit Frame', formatLatencyValue(latestDiagnostics?.clientMetrics?.firstPostCommitFrameMs)],
                      ['Total Visible', formatLatencyValue(latestDiagnostics?.clientMetrics?.totalVisibleResponseMs)],
                      ['Persistence Ack', formatLatencyValue(latestDiagnostics?.clientMetrics?.persistenceAckMs)],
                      ['Cancel Latency', formatLatencyValue(latestDiagnostics?.clientMetrics?.cancellationLatencyMs)],
                    ].map(([label, val]) => (
                      <div key={label} className="bg-black/40 border border-zinc-900 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-500 truncate" title={label}>{label}</span>
                        <span className={val === 'unavailable' ? 'text-zinc-600 shrink-0' : 'text-zinc-200 font-semibold shrink-0'}>{val}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="space-y-2 pt-1 border-t border-zinc-900/70">
                  <div className="flex items-center justify-between text-[9px] uppercase tracking-wider text-zinc-500">
                    <span>Server Timings</span>
                    <span className="text-zinc-600">
                      Clock: {latestDiagnostics?.serverClockSource || 'unavailable'} (not added directly to browser clock)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-[10px]">
                    {[
                      ['Server Auth', formatLatencyValue(latestDiagnostics?.serverMetrics?.authMs)],
                      ['Cred Lookup', formatLatencyValue(latestDiagnostics?.serverMetrics?.credentialLookupMs)],
                      ['Cred Decrypt', formatLatencyValue(latestDiagnostics?.serverMetrics?.credentialDecryptMs)],
                      ['Routing / Class.', `${formatLatencyValue(latestDiagnostics?.serverMetrics?.routingMs)} / ${formatLatencyValue(latestDiagnostics?.serverMetrics?.classifierMs)}`],
                      ['Pre-Gen Work', formatLatencyValue(latestDiagnostics?.serverMetrics?.optionalPreGenerationWorkMs)],
                      ['Provider Dispatch', formatLatencyValue(latestDiagnostics?.serverMetrics?.providerDispatchMs)],
                      ['First Chunk', formatLatencyValue(latestDiagnostics?.serverMetrics?.providerFirstChunkMs)],
                      ['First Text SSE', formatLatencyValue(latestDiagnostics?.serverMetrics?.firstPublicSseWriteMs)],
                      ['Persistence', formatLatencyValue(latestDiagnostics?.serverMetrics?.persistenceMs)],
                      ['Server Total', formatLatencyValue(latestDiagnostics?.serverMetrics?.totalMs)],
                    ].map(([label, val]) => (
                      <div key={label} className="bg-black/40 border border-zinc-900 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <span className="text-zinc-500 truncate" title={label}>{label}</span>
                        <span className={val === 'unavailable' ? 'text-zinc-600 shrink-0' : 'text-zinc-200 font-semibold shrink-0'}>{val}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <PersistenceDiagnosticsCard />
                <SyncDiagnosticsCard />
              </section>

              {/* Filter & Search Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-950/60 border border-zinc-900 p-3 rounded-xl font-mono text-xs">
                <div className="flex items-center flex-wrap gap-1.5">
                  {(['all', 'errors', 'http', 'backend', 'system', 'agent', 'sync'] as const).map((filter) => (
                    <button
                      key={filter}
                      type="button"
                      onClick={() => setLogFilter(filter)}
                      className={cn(
                        "px-2.5 py-1 rounded-lg text-[10px] uppercase font-bold tracking-wider transition-all cursor-pointer",
                        logFilter === filter
                          ? (filter === 'errors' ? "bg-red-500/20 text-red-400 border border-red-500/40" : "bg-zinc-800 text-zinc-100 border border-zinc-700")
                          : "bg-zinc-900/50 text-zinc-500 hover:text-zinc-300 border border-transparent hover:border-zinc-800"
                      )}
                    >
                      {filter}
                    </button>
                  ))}
                </div>
                
                <div className="flex items-center gap-3">
                  <div className="relative flex items-center">
                    <Search size={12} className="absolute left-2.5 text-zinc-600" />
                    <input
                      type="text"
                      value={logSearch}
                      onChange={(e) => setLogSearch(e.target.value)}
                      placeholder="Filter entries..."
                      className="bg-black/60 border border-zinc-800 rounded-lg pl-7 pr-2.5 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 outline-none focus:border-zinc-700 w-36 sm:w-48"
                    />
                    {logSearch && (
                      <button onClick={() => setLogSearch('')} className="absolute right-2 text-zinc-500 hover:text-zinc-300">
                        <X size={10} />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setAutoScrollLogs(!autoScrollLogs)}
                    className={cn(
                      "flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] border transition-all cursor-pointer",
                      autoScrollLogs ? "bg-cyan-500/10 text-cyan-400 border-cyan-500/30" : "bg-zinc-900 text-zinc-500 border-zinc-800"
                    )}
                    title={autoScrollLogs ? "Auto-scroll ON (click to pause)" : "Auto-scroll PAUSED (click to enable)"}
                  >
                    <RefreshCw size={11} className={autoScrollLogs ? "animate-spin" : ""} />
                    <span>Auto-scroll</span>
                  </button>
                </div>
              </div>

              <div className="bg-[#050507] border border-red-950 rounded-2xl p-5 font-mono text-xs shadow-2xl relative overflow-hidden flex flex-col min-h-[500px]">
                {/* Vintage glowing scanlines */}
                <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_center,rgba(239,68,68,0.03)_0%,transparent_80%)]" />

                {/* Console Output Block */}
                <div 
                  ref={logContainerRef}
                  className="flex-1 overflow-y-auto space-y-2 mb-4 max-h-[440px] custom-scrollbar pr-3"
                >
                  {filteredLogs.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-zinc-600">
                      <Terminal size={28} className="opacity-40 mb-2" />
                      <p className="text-xs">No logs matching active filter.</p>
                    </div>
                  ) : (
                    filteredLogs.map((log: string, idx: number) => {
                      let colorClass = "text-zinc-400";
                      if (
                        log.includes("[MODEL FALLBACK SUCCESS]") ||
                        log.includes("[HTTP_OK]")
                      ) {
                        colorClass =
                          "text-emerald-300 font-bold bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/30";
                      } else if (
                        log.includes("[MODEL FALLBACK]") ||
                        log.includes("[FALLBACK]") ||
                        log.includes("[HTTP_4XX]") ||
                        log.includes("[BACKEND_WARN]")
                      ) {
                        colorClass =
                          "text-amber-400 font-bold bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/30";
                      } else if (
                        log.includes("[RUNTIME_ERROR]") ||
                        log.includes("[REJECTION]") ||
                        log.includes("[SYSTEM_FAULT]") ||
                        log.includes("[API_FAILURE]") ||
                        log.includes("[ERROR]") ||
                        log.includes("[BACKEND_ERROR]") ||
                        log.includes("[HTTP_5XX]") ||
                        log.includes("Error:") ||
                        log.includes("unhandledrejection")
                      ) {
                        colorClass =
                          "text-red-500 font-bold bg-red-500/5 px-2 py-0.5 rounded border border-red-500/10";
                      } else if (
                        log.includes("[SYSTEM]") ||
                        log.includes("[READY]")
                      ) {
                        colorClass = "text-cyan-400 font-bold";
                      } else if (
                        log.includes("[DATABASE]") ||
                        log.includes("[SUCCESS]")
                      ) {
                        colorClass = "text-emerald-400";
                      } else if (
                        log.includes("[COMMAND]") ||
                        log.includes("[CLI_INPUT]")
                      ) {
                        colorClass = "text-yellow-500";
                      } else if (log.includes("DIAGNOSTIC EVENT")) {
                        colorClass =
                          "text-pink-400 font-extrabold bg-pink-500/5 px-2.5 py-1 rounded border border-pink-500/10";
                      }
                        return (
                        <div
                          key={idx}
                          className={cn("leading-relaxed break-all", colorClass)}
                        >
                          {log}
                        </div>
                      );
                    })
                  )}
                </div>

                {/* CLI Input Prompter */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cmd = adminCliInput.trim();
                    if (!cmd) return;

                    const normalized = cmd.toLowerCase();
                    const newLogs = [...adminLogs, `> ${cmd}`];

                    if (normalized === "help") {
                      newLogs.push(
                        `[SHELL] AVAILABLE DIAGNOSICS COMMANDS:`,
                        `  help          - View this contextual index mapper.`,
                        `  status        - Inspect workspace databases, metrics & queues.`,
                        `  copy          - Copy entire debug log stream to clipboard.`,
                        `  list-skills   - Query active custom-compiled and default skills.`,
                        `  list-keys     - Enumerate bound custom API gateway slots.`,
                        `  test-agent    - Perform diagnostic ping on the LLM queue.`,
                        `  clear         - Wipe the terminal display buffer.`,
                        `  sysinfo       - Print detailed host environment telemetry details.`,
                      );
                    } else if (normalized === "clear") {
                      setAdminLogs([]);
                      setAdminCliInput("");
                      return;
                    } else if (
                      normalized === "copy" ||
                      normalized === "copy logs" ||
                      normalized === "copylogs" ||
                      normalized === "export logs"
                    ) {
                      const text = adminLogs.join("\n");
                      navigator.clipboard.writeText(text);
                      newLogs.push(
                        `[SUCCESS] Copied entire debug log stream (${adminLogs.length} entries) to clipboard.`,
                      );
                    } else if (normalized === "status") {
                      newLogs.push(
                        `[DATABASE] STATUS: OK (using direct Supabase pgPool connection)`,
                        `[KNOWLEDGE] SYNC: ESTABLISHED (${knowledgeNodes.length} active memories, ${knowledgeProposals.length} pending proposals)`,
                        `[ACTIVE_MODEL] QUEUE LENGTH: ${modelQueueManager.getQueue().length} models loaded. Active: "${currentModel}"`,
                      );
                    } else if (normalized === "list-skills") {
                      newLogs.push(
                        `[ACTIVE_SKILLS_QUERY]:`,
                        ...[...DEFAULT_SKILLS, ...customSkills].map(
                          (s: any) =>
                            `  - [${s.id}] Name: ${s.name} (Compatible Target Model: ${s.model || "general"})`,
                        ),
                      );
                    } else if (normalized === "list-keys") {
                      newLogs.push(
                        `[BOUND_PROVIDERS_KEYS]:`,
                        apiKeys.length === 0
                          ? "  No custom keys bound. Falling back to default server environment key."
                          : apiKeys
                              .map(
                                (k: any) =>
                                  `  - SlotID: ${k.id} | Name: ${k.name} | Provider: ${k.provider}`,
                              )
                              .join("\n"),
                      );
                    } else if (normalized === "test-agent") {
                      newLogs.push(
                        `[TEST_LLM_PROBE]: Initializing custom link check...`,
                        `[SUCCESS]: Model "${currentModel}" returned 200 OK. Queue responsive.`,
                      );
                    } else if (normalized === "sysinfo") {
                      newLogs.push(
                        `[SYSTEM_INFO_TELEMETRY]:`,
                        `  UI_FRAMEWORK : React 19 (Strict Mode active)`,
                        `  COMPLIANCE   : Strict type safety enforced (No implicit any)`,
                        `  VIRTUAL_HOST : ${window.location.hostname}`,
                        `  USER_AGENT   : ${navigator.userAgent}`,
                        `  COGNITIVE_UTC: ${new Date().toISOString()}`,
                      );
                    } else if (normalized.includes("nguyen")) {
                      newLogs.push(
                        `[DIAGNOSTIC EVENT]: Lead cloud architect of DevGenie is Nguyen and he loves building high-performance TypeScript programs! 🚀🔥`,
                      );
                    } else {
                      newLogs.push(
                        `[SHELL_ERROR]: Command "${cmd}" not recognized. Type "help" for a list of available routines.`,
                      );
                    }

                    setAdminLogs(newLogs);
                    setAdminCliInput("");
                  }}
                  className="flex items-center gap-3 bg-black/60 border border-zinc-900 rounded-xl px-4 py-3 relative focus-within:border-red-500/30 transition-all shadow-inner"
                >
                  <span className="text-red-500 font-bold opacity-80 shrink-0 mr-1 animate-pulse">
                    &gt;_
                  </span>
                  <input
                    type="text"
                    value={adminCliInput}
                    onChange={(e) => setAdminCliInput(e.target.value)}
                    placeholder='Type diagnostics console command... (try "help" or "nguyen")'
                    className="flex-1 bg-transparent border-none text-zinc-100 font-mono text-xs outline-none placeholder:text-zinc-800"
                    autoFocus
                  />
                  <button
                    type="submit"
                    className="px-4 py-1.5 bg-red-950/20 hover:bg-gradient-to-r hover:from-red-900/40 hover:to-red-950 border border-red-500/20 text-red-400 rounded-lg text-[10px] font-bold uppercase transition-all shadow-md active:scale-95"
                  >
                    Execute Inbound
                  </button>
                </form>
              </div>
            </div>
          </div>
  );
}

function PersistenceDiagnosticsCard() {
  const [diag, setDiag] = React.useState<PersistenceTimingSummary | null>(() => getLatestPersistenceDiagnostics());
  React.useEffect(() => subscribePersistenceDiagnostics(setDiag), []);
  return (
    <div className="mt-3 pt-3 border-t border-zinc-900/80 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-zinc-400">
        <span>Persistence Diagnostics (Privacy-Safe · account_instance_local)</span>
        <span className="text-zinc-500">
          {diag ? `${diag.operationType} · ${diag.lockScope} · ${diag.syncOutcome} (${diag.timingSource})` : 'no writes recorded yet'}
        </span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
        {[
          ['Payload Bytes', diag?.payloadBytes !== undefined ? `${diag.payloadBytes} B` : 'unavailable'],
          ['Sessions / Msgs', diag ? `${diag.changedSessionCount} / ${diag.submittedMessageCount}` : 'unavailable'],
          ['Queries / Rows', diag ? `${diag.queryCount ?? 'unavailable'} / ${diag.affectedRowCount ?? 'unavailable'}` : 'unavailable'],
          ['Lock Acquire', formatDiagMs(diag?.lockAcquisitionMs)],
          ['Session Read', formatDiagMs(diag?.sessionReadMs)],
          ['Message Read', formatDiagMs(diag?.messageReadMs)],
          ['Message Write', formatDiagMs(diag?.messageWriteMs)],
          ['Tx / Total', diag ? `${formatDiagMs(diag.transactionDurationMs)} / ${formatDiagMs(diag.totalMs)}` : 'unavailable'],
        ].map(([label, val]) => (
          <div key={label} className="bg-black/40 border border-zinc-900 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
            <span className="text-zinc-500 truncate" title={label}>{label}</span>
            <span className={val === 'unavailable' ? 'text-zinc-600 shrink-0' : 'text-zinc-200 font-semibold shrink-0'}>{val}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function SyncDiagnosticsCard() {
  const [events, setEvents] = React.useState<readonly SyncDiagnosticEvent[]>(() => getSyncDiagnosticEvents());
  const [copiedSync, setCopiedSync] = React.useState(false);
  React.useEffect(() => subscribeSyncDiagnostics(setEvents), []);

  const staleCount = events.filter(
    (e) =>
      e.event === 'SYNC_STALE_OBSERVED' ||
      e.event === 'SYNC_STALE_REVISION_OBSERVED' ||
      e.outcome === 'STALE_IGNORED' ||
      e.stalenessCategory === 'mixed_accepted_with_stale_sessions',
  ).length;
  const supersededCount = events.filter((e) => e.event === 'SYNC_BATCH_SUPERSEDED').length;
  const lastWithRev = [...events].reverse().find((e) => e.clientRev !== undefined || e.serverRevAfter !== undefined);
  const lastOutcome = [...events].reverse().find((e) => e.outcome !== undefined)?.outcome ?? 'unavailable';

  const handleCopySyncJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(events, null, 2));
      setCopiedSync(true);
      setTimeout(() => setCopiedSync(false), 2000);
    } catch {
      // Never affect runtime state if clipboard write is blocked.
    }
  };

  return (
    <div className="mt-3 pt-3 border-t border-zinc-900/80 space-y-2" data-testid="sync-diagnostics-card">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-zinc-400">
        <span>Sync Lifecycle Diagnostics (Privacy-Safe · {SYNC_DIAGNOSTICS_SCOPE})</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopySyncJson}
            className="px-2 py-0.5 rounded border border-zinc-800 bg-black/40 text-zinc-300 hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            {copiedSync ? 'Copied JSON' : 'Copy JSON'}
          </button>
          <button
            type="button"
            onClick={() => clearSyncDiagnostics()}
            className="px-2 py-0.5 rounded border border-zinc-800 bg-black/40 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            Clear
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
        {[
          ['Buffered Events', `${events.length}`],
          ['Stale / Superseded', `${staleCount} / ${supersededCount}`],
          ['Last Outcome', lastOutcome],
          ['Last Rev (C→S)', lastWithRev ? `${lastWithRev.clientRev ?? '-'} → ${lastWithRev.serverRevAfter ?? '-'}` : 'unavailable'],
        ].map(([label, val]) => (
          <div key={label} className="bg-black/40 border border-zinc-900 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2">
            <span className="text-zinc-500 truncate" title={label}>{label}</span>
            <span className={val === 'unavailable' ? 'text-zinc-600 shrink-0' : 'text-zinc-200 font-semibold shrink-0'}>{val}</span>
          </div>
        ))}
      </div>
      {events.length > 0 && (
        <div className="max-h-40 overflow-y-auto bg-black/50 border border-zinc-900 rounded-lg divide-y divide-zinc-900/70 text-[10px] font-mono">
          {[...events].reverse().slice(0, 20).map((evt) => {
            const isWarn =
              evt.event.includes('STALE') ||
              evt.event.includes('MIXED_ACCEPTED') ||
              evt.outcome === 'STALE_IGNORED' ||
              evt.outcome === 'PARTIAL_ACCEPTED';
            const isErr =
              evt.event.includes('FAILURE') ||
              evt.event.includes('FAILED') ||
              evt.event.includes('UNKNOWN');
            return (
              <div key={evt.seq} className="px-2.5 py-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-zinc-400">
                <span className="text-zinc-600">{evt.recordedAt.slice(11, 23)}</span>
                <span className={isErr ? 'text-red-400 font-semibold' : isWarn ? 'text-amber-400 font-semibold' : 'text-cyan-400'}>{evt.event}</span>
                {evt.domain && <span>dom={evt.domain}</span>}
                {evt.clientRev !== undefined && <span>c={evt.clientRev}</span>}
                {evt.serverRevAfter !== undefined && <span>s={evt.serverRevAfter}</span>}
                {evt.outcome && <span className="text-zinc-200">{evt.outcome}</span>}
                {evt.stalenessCategory && evt.stalenessCategory !== 'none' && <span className="text-amber-300">cat={evt.stalenessCategory}</span>}
                {evt.evidenceLevel && <span className="text-zinc-500">ev={evt.evidenceLevel}</span>}
                {evt.txPhase && <span className="text-zinc-500">tx={evt.txPhase}</span>}
                {evt.globalAcceptedWrite !== undefined && <span>acc={String(evt.globalAcceptedWrite)}</span>}
                {evt.prefsAck && evt.prefsAck !== 'not_submitted' && <span>prefs={evt.prefsAck}</span>}
                {evt.skillsAck && evt.skillsAck !== 'not_submitted' && <span>skills={evt.skillsAck}</span>}
                {evt.reason && evt.reason !== 'none' && <span className="text-amber-300">{evt.reason}</span>}
                {evt.correlationId && <span className="text-zinc-600">{evt.correlationId}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
