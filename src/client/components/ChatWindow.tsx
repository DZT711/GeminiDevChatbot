import React from 'react';
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "motion/react";
import { ModelSelector } from "./ModelSelector";
import { 
  AlertCircle, ArrowDown, AtSign, Check, ChevronDown, Circle, Code, Cpu, 
  FileIcon, FileText, Image as ImageIcon, Maximize2, Mic, Minimize2, 
  Paperclip, Play, Plus, Search, Send, Settings, Settings as SettingsIcon, Sparkles, Terminal, 
  Trash2, Video, X, Github, AlertTriangle, Shield, Brain, Video as VideoIcon, Code2, Database, LogOut, ArrowUpRight, Bot
} from "lucide-react";
import { ChatMessage } from "./ChatMessage";
import { AiSparkIcon } from "./AiSparkIcon";
import type { Message } from '../services/chatSessionManager';
import { storageService } from '../services/storageService';
import { agentSessionService } from '../services/agentSessionService';
import { useNavigate } from 'react-router-dom';
import { LogoutTransitionModal } from './LogoutTransitionModal';
import { isGeminiThinkingConfigSupported, getSupportedThinkingLevelsForModel } from '../../agent/agent.config';
import { getSharedSessionSyncTracker } from '../services/incrementalSyncTracker';

export function ChatWindow(props: any) {
  const navigate = useNavigate();
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);
  const {
    theme, currentSessionId, setCurrentSessionId, editingSessionId, setEditingSessionId,
    editingSessionTitle, setEditingSessionTitle, saveCurrentSession,
    sessions, messages, setMessages, isLoading, user, handleEditMessage,
    handleRevertMessage, messagesEndRef, useSearch, setUseSearch,
    thinkingMode, setThinkingMode, executionMode = 'FAST', setExecutionMode, isEnhancingPrompt, isInputMaximized,
    setIsInputMaximized, onDrop, getRootProps, getInputProps, isDragActive,
    attachments, setAttachments, input, setInput, handleKeyDown,
    handleSend, isCommandListDismissed, setIsCommandListDismissed,
    autocompleteSuggestion, showSkillSuggestions, suggestedSkills, setSuggestedSkills,
    selectedCommandIndex, setSelectedCommandIndex, handleCommandSelect, uploadedFileName,
    handleStopGeneration, autoScroll, setAutoScroll, isAutoCompact, setIsAutoCompact,
    isSidebarCollapsed, createNewSession, activeKey, activeApiKey,
    isModelSelectorOpen, setIsModelSelectorOpen, currentModel, setCurrentModel, ModelId,
    modelSearch, setModelSearch, activeKeyId, apiKeys, globalEnabledModels, modelQueueManager, modelCatalog,
    setSettingsTab, setShowSettings, removeAttachment, handlePaste, showCommands,
    filteredCommands, executeCommand, handleEnhancePrompt,
    isImageMode, setIsImageMode, isVideoMode, setIsVideoMode,
    activeSkillIds, setActiveSkillIds, DEFAULT_SKILLS, customSkills,
    handleToggleRepoModal, isRepoModalOpen, setIsRepoModalOpen, setValidationStatus,
    setIsSkillsExpanded, isSkillsExpanded, toggleSkill, toggleSkillSuggestions,
    currentContextTokens, currentModelMaxContext,
    repoUrl, setRepoUrl, handleAddRepo, handleStop, apiKeyWarning, setApiKeyWarning, handleRateMessage,
    handleRetryMessage, handleRegenerateMessage,
    setView, ICON_MAP, scrollRef, showInputBox, handleSubmit, setAutocompleteSuggestion
  } = props;
  const [previewImage, setPreviewImage] = React.useState<string | null>(null);
  const [isDeepMenuOpen, setIsDeepMenuOpen] = React.useState(false);
  const [showJumpToLatest, setShowJumpToLatest] = React.useState(false);
  const deepMenuRef = React.useRef<HTMLDivElement | null>(null);

  const handleChatScroll = React.useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNearBottom = distanceFromBottom <= 80;
    setShowJumpToLatest(!isNearBottom);
    if (typeof setAutoScroll === 'function') {
      setAutoScroll(isNearBottom);
    }
  }, [setAutoScroll]);

  const handleJumpToLatest = React.useCallback(() => {
    if (scrollRef?.current) {
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
    setShowJumpToLatest(false);
    if (typeof setAutoScroll === 'function') {
      setAutoScroll(true);
    }
  }, [scrollRef, setAutoScroll]);

  const supportsThinking = React.useMemo(() => {
    return isGeminiThinkingConfigSupported(currentModel);
  }, [currentModel]);

  const supportedThinkingLevels = React.useMemo(() => {
    return getSupportedThinkingLevelsForModel(currentModel);
  }, [currentModel]);

  const currentThinkingLabel = React.useMemo(() => {
    if (!supportsThinking || thinkingMode === "none") return "Off";
    const matched = supportedThinkingLevels.find(l => l.id === thinkingMode);
    if (matched) return matched.label;
    if (thinkingMode === "medium" || thinkingMode === "normal") return "Normal";
    if (thinkingMode === "extra_high" || thinkingMode === "xhigh") return "XHigh";
    if (thinkingMode === "minimal") return "Minimal";
    if (thinkingMode === "low") return "Low";
    if (thinkingMode === "high") return "High";
    return String(thinkingMode).toUpperCase();
  }, [supportsThinking, thinkingMode, supportedThinkingLevels]);
  const selectedCommandRef = React.useRef<HTMLDivElement | null>(null);

  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const backdropRef = React.useRef<HTMLDivElement | null>(null);

  const [agentHandoffBanner, setAgentHandoffBanner] = React.useState<{
    sessionId: string;
    summary?: string;
  } | null>(props.activeHandoff || null);

  React.useEffect(() => {
    const handleContinueInChat = (e: any) => {
      const handoff = e?.detail?.handoff;
      if (handoff) {
        setAgentHandoffBanner({
          sessionId: handoff.sessionId,
          summary: handoff.summary
        });
        if (handoff.recentMessages && handoff.recentMessages.length > 0) {
          const chatMessages: Message[] = handoff.recentMessages
            .filter((m: any) => m && typeof m.content === 'string' && m.content.trim().length > 0)
            .map((m: any) => ({
              id: m.id || `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
              role: (m.role === 'model' || m.role === 'assistant') ? ('model' as const) : ('user' as const),
              content: m.content
            }));
          if (chatMessages.length > 0) {
            setMessages(chatMessages);
            saveCurrentSession?.(chatMessages, handoff.sessionId);
          }
        }
      }
    };
    window.addEventListener('continue-in-chat', handleContinueInChat);
    return () => window.removeEventListener('continue-in-chat', handleContinueInChat);
  }, [setMessages, saveCurrentSession]);

  const handleOpenInAgent = async () => {
    try {
      const targetSessionId = currentSessionId || `session_chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      if (!currentSessionId) {
        setCurrentSessionId(targetSessionId);
      }
      const handoff = await agentSessionService.createContextHandoff({
        sessionId: targetSessionId,
        sourceSurface: 'chat',
        targetSurface: 'agent',
        includeConversation: true,
        includeWorkspace: true,
        includeCurrentFile: true,
        includeSelection: true,
        includePlan: false,
        messages: (messages || []).map((m: any) => ({
          id: m.id || String(Math.random()),
          role: m.role || 'user',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
          timestamp: m.timestamp
        }))
      });

      window.dispatchEvent(new CustomEvent('open-agent', {
        detail: {
          sessionId: targetSessionId,
          handoff
        }
      }));
    } catch (err) {
      console.warn('[ChatWindow] Handoff request error, proceeding with fallback:', err);
      const fallbackSessionId = currentSessionId || `session_chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      if (!currentSessionId) {
        setCurrentSessionId(fallbackSessionId);
      }
      window.dispatchEvent(new CustomEvent('open-agent', {
        detail: {
          sessionId: fallbackSessionId,
          handoff: {
            sessionId: fallbackSessionId,
            sourceSurface: 'chat' as const,
            targetSurface: 'agent' as const,
            timestamp: Date.now(),
            recentMessages: (messages || []).map((m: any) => ({
              id: m.id || String(Math.random()),
              role: m.role || 'user',
              content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
              timestamp: m.timestamp || Date.now()
            }))
          }
        }
      }));
    }
  };

  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (deepMenuRef.current && !deepMenuRef.current.contains(event.target as Node)) {
        setIsDeepMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const getSlashCommandHighlightClass = (cmd: string): string => {
    switch (cmd.toLowerCase()) {
      case '/goal':
        return theme === 'light'
          ? "text-emerald-700 font-bold bg-emerald-100/90 rounded-xs"
          : "text-emerald-400 font-bold bg-emerald-500/20 rounded-xs";
      case '/plan':
        return theme === 'light'
          ? "text-violet-700 font-bold bg-violet-100/90 rounded-xs"
          : "text-violet-400 font-bold bg-violet-500/20 rounded-xs";
      case '/rag':
        return theme === 'light'
          ? "text-cyan-700 font-bold bg-cyan-100/90 rounded-xs"
          : "text-cyan-400 font-bold bg-cyan-500/20 rounded-xs";
      case '/image':
        return theme === 'light'
          ? "text-pink-700 font-bold bg-pink-100/90 rounded-xs"
          : "text-pink-400 font-bold bg-pink-500/20 rounded-xs";
      case '/video':
        return theme === 'light'
          ? "text-amber-700 font-bold bg-amber-100/90 rounded-xs"
          : "text-amber-400 font-bold bg-amber-500/20 rounded-xs";
      case '/skills':
      case '/skill':
      case '/search':
      case '/deep':
      case '/compact':
      case '/clear':
      case '/help':
      default:
        return theme === 'light'
          ? "text-cyan-700 font-bold bg-cyan-100/90 rounded-xs"
          : "text-cyan-400 font-bold bg-cyan-500/20 rounded-xs";
    }
  };

  const renderHighlightedContent = (text: string) => {
    if (!text) return null;
    const tokens = text.split(/(\/[a-zA-Z0-9_-]+)/g);
    return tokens.map((part, index) => {
      if (part.startsWith('/') && part.length > 1) {
        return (
          <span key={index} className={getSlashCommandHighlightClass(part)}>
            {part}
          </span>
        );
      }
      return (
        <span key={index} className={theme === 'light' ? "text-slate-800" : "text-zinc-200"}>
          {part}
        </span>
      );
    });
  };

  React.useEffect(() => {
    if (showCommands && selectedCommandRef.current) {
      selectedCommandRef.current.scrollIntoView({
        block: "nearest",
        behavior: "smooth"
      });
    }
  }, [selectedCommandIndex, showCommands]);

  return (
    <>
          <>
            <AnimatePresence>
              {previewImage && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 sm:p-8"
                  onClick={() => setPreviewImage(null)}
                >
                  <motion.div
                    initial={{ scale: 0.95, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.95, opacity: 0 }}
                    className="relative max-w-5xl max-h-full"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => setPreviewImage(null)}
                      className="absolute -top-12 right-0 p-2 text-white/70 hover:text-white transition-colors bg-black/50 rounded-full hover:bg-black/80"
                    >
                      <X size={20} />
                    </button>
                    <img
                      src={previewImage}
                      alt="Preview"
                      className="max-w-full max-h-[85vh] object-contain rounded-lg shadow-2xl border border-white/10"
                    />
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
            <header
              className={cn(
                "h-16 border-b flex items-center justify-between px-4 sm:px-8 backdrop-blur-md z-10 shrink-0 transition-all",
                theme === "midnight" && "bg-surface-dark/80 border-white/5",
                theme === "cyberpunk" && "bg-[#050505]/80 border-[#00ffcc]/20",
                theme === "monochrome" && "bg-white/80 border-black/10",
                theme === "light" && "bg-white/80 border-slate-200",
              )}
            >
              <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                <span
                  className={cn(
                    "text-[9px] sm:text-[10px] font-mono tracking-widest uppercase truncate",
                    theme === "light" ? "text-slate-400" : "text-[#555]",
                  )}
                >
                  {currentSessionId
                    ? `ID: ${currentSessionId.slice(-8)}`
                    : "NEW_SESSION"}
                </span>
                {isSidebarCollapsed && (
                  <button
                    onClick={createNewSession}
                    className="text-cyan-500 hover:text-cyan-400 transition-colors p-1 shrink-0"
                    title="New Session"
                  >
                    <Plus size={14} />
                  </button>
                )}
                <div className="h-3 w-px bg-border-dim hidden sm:block" />
                <div className="hidden min-[450px]:flex items-center gap-1.5 whitespace-nowrap">
                  <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                  <span
                    className={cn(
                      "text-[9px] sm:text-[10px] font-mono uppercase tracking-tighter transition-all",
                      theme === "light"
                        ? "text-green-600"
                        : "text-green-500/80",
                    )}
                  >
                    NEURAL LINK:{" "}
                    {activeKey
                      ? `${String(activeKey.provider || "custom").toUpperCase()}`
                      : "GOOGLE_SYSTEM"}
                  </span>
                  {activeApiKey && (
                    <Shield size={10} className="text-cyan-500 animate-pulse" />
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                {/* Custom Styled Model Selector */}
                <ModelSelector
                  isModelSelectorOpen={isModelSelectorOpen}
                  setIsModelSelectorOpen={setIsModelSelectorOpen}
                  currentModel={currentModel}
                  setCurrentModel={setCurrentModel}
                  ModelId={ModelId}
                  modelSearch={modelSearch}
                  setModelSearch={setModelSearch}
                  modelCatalog={modelCatalog}
                  apiKeys={apiKeys}
                  activeKeyId={activeKeyId}
                  globalEnabledModels={globalEnabledModels}
                  modelQueueManager={modelQueueManager}
                  isLoadingModels={props.isLoadingModels}
                  theme={theme}
                />

                <div className="h-4 w-px bg-zinc-800 hidden xs:block" />

                <button
                  type="button"
                  onClick={handleOpenInAgent}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 hover:text-cyan-300 border border-cyan-500/30 rounded-xl text-xs font-mono transition-all active:scale-95"
                  title="Open this conversation in Workspace Agent"
                >
                  <Bot size={14} />
                  <span className="hidden sm:inline">Open in Agent</span>
                </button>

                <button
                  onClick={() => {
                    setSettingsTab("general");
                    setShowSettings(true);
                  }}
                  className="p-2 hover:bg-zinc-800 rounded-xl text-zinc-500 hover:text-white transition-all border border-transparent hover:border-zinc-800 active:scale-90"
                  title="System Settings"
                >
                  <SettingsIcon size={16} />
                </button>

                <div className="h-4 w-px bg-zinc-800 hidden xs:block" />

                <div className="flex items-center gap-3">
                  <div
                    className="flex flex-col items-end hidden sm:flex cursor-pointer"
                    onClick={() => {
                      setSettingsTab("profile");
                      setShowSettings(true);
                    }}
                  >
                    <span
                      className={cn(
                        "text-xs font-bold leading-tight",
                        theme === "light" ? "text-slate-900" : "text-white",
                      )}
                    >
                      {user?.name || user?.email?.split("@")[0] || "User"}
                    </span>
                    <span
                      className={cn(
                        "text-[9px] font-mono",
                        theme === "light" ? "text-slate-500" : "text-zinc-500",
                      )}
                    >
                      {user?.isGuest ? "Guest Session" : "Verified"}
                    </span>
                  </div>
                  <button
                    onClick={() => setIsLoggingOut(true)}
                    className="px-2 py-1 bg-zinc-800/60 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 border border-zinc-700/60 hover:border-zinc-600 rounded-lg text-xs font-mono transition-colors flex items-center gap-1.5 cursor-pointer active:scale-95"
                    title="Sign out"
                  >
                    <LogOut size={12} />
                    <span>Logout</span>
                  </button>
                </div>
              </div>
            </header>

            {/* Terminal Logout Transition Overlay */}
            <LogoutTransitionModal
              isOpen={isLoggingOut}
              userEmail={user?.email}
              isGuest={user?.isGuest}
              onComplete={() => {
                storageService.clearUserSessionData();
                getSharedSessionSyncTracker().reset(null);
                if (typeof props.setUser === "function") props.setUser(null);
                if (typeof props.setApiKeys === "function") props.setApiKeys([]);
                if (typeof props.setActiveKeyId === "function") props.setActiveKeyId("");
                if (typeof props.setSessions === "function") props.setSessions([]);
                if (typeof props.setMessages === "function") props.setMessages([]);
                navigate('/login', { replace: true });
              }}
            />

            <div
              ref={scrollRef}
              onScroll={handleChatScroll}
              className="flex-1 overflow-y-auto custom-scrollbar px-4 pt-4"
            >
              <div className="max-w-4xl mx-auto pb-[50vh]">
                {agentHandoffBanner && (
                  <div className="mb-4 p-3 rounded-xl border border-cyan-500/30 bg-cyan-950/20 text-cyan-300 text-xs flex items-center justify-between shadow-sm">
                    <div className="flex items-center gap-2 min-w-0">
                      <Bot size={16} className="shrink-0 text-cyan-400" />
                      <div className="flex flex-col min-w-0">
                        <span className="font-semibold text-cyan-200">Context Linked from Workspace Agent</span>
                        <span className="text-[11px] text-cyan-300/80 truncate">
                          {agentHandoffBanner.summary || `Session ID: ${agentHandoffBanner.sessionId}`}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAgentHandoffBanner(null)}
                      className="text-cyan-400/60 hover:text-cyan-200 p-1 transition-colors shrink-0 ml-2"
                      title="Dismiss notice"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
                {messages.length === 0 ? (
                  <div className="h-full min-h-[60vh] flex flex-col items-center justify-center text-center opacity-40">
                    <div className="w-16 h-16 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center mb-6">
                      <Terminal size={32} className="text-zinc-600" />
                    </div>
                    <h2 className="text-xl font-mono text-zinc-400 uppercase tracking-widest mb-2">
                      Terminal Initialization...
                    </h2>
                    <p className="text-xs font-mono text-zinc-600">
                      Awaiting user input sequence
                    </p>
                  </div>
                ) : (
                  messages
                    .filter((m, idx, all) => {
                      if (!m) return false;
                      if (m.role === "user") return true;
                      if (m.stopped === true || Boolean(m.error)) return true;
                      const hasContent = Boolean(m.content && m.content.trim());
                      const hasMedia = Boolean(
                        m.imageUrl ||
                          m.videoUrl ||
                          (m.attachments && m.attachments.length > 0),
                      );
                      if (hasContent || hasMedia) return true;
                      // Keep empty model message ONLY if it is actively streaming/loading as the latest message
                      return isLoading && idx === all.length - 1;
                    })
                    .map((m, i, arr) => (
                      <ChatMessage
                        key={m.id || i}
                        id={m.id}
                        role={m.role}
                        content={m.content}
                        theme={theme}
                        modelName={m.modelName}
                        isFallback={m.isFallback}
                        imageUrl={m.imageUrl}
                        videoUrl={m.videoUrl}
                        onEdit={(content) => handleEditMessage(m.id || i, content)}
                        onRevert={(content) => handleRevertMessage(m.id || i, content)}
                        onRetry={() => (handleRetryMessage || handleRegenerateMessage)?.(m.id || i)}
                        onRegenerate={() => handleRegenerateMessage?.(m.id || i)}
                        attachments={m.attachments}
                        history={m.editHistory}
                        isLatest={i === arr.length - 1}
                        isLoading={isLoading}
                        userName={user?.name}
                        userAvatarUrl={user?.avatarUrl}
                        rating={m.rating || 0}
                        onRate={(rating) => handleRateMessage(m.id, rating)}
                        thinkingContent={m.thinkingContent}
                        thoughtDurationSeconds={m.thoughtDurationSeconds}
                        stopped={m.stopped}
                        stoppedReason={m.stoppedReason}
                        error={m.error}
                        errorStatus={m.errorStatus}
                        generationPhase={m.generationPhase}
                        sessionId={currentSessionId || undefined}
                        generationId={m.generationId}
                      />
                    ))
                )}
              </div>
            </div>

            {/* Float Input Bar */}
            <div className="absolute bottom-0 left-0 right-0 p-8 pt-0 pointer-events-none z-30">
              <div className="max-w-4xl mx-auto pointer-events-auto relative">
                {showJumpToLatest && messages.length > 0 && (
                  <div className="flex justify-center mb-3">
                    <button
                      type="button"
                      onClick={handleJumpToLatest}
                      data-testid="jump-to-latest-btn"
                      aria-label="Jump to latest messages"
                      className={cn(
                        "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-mono border shadow-lg backdrop-blur-md transition-colors cursor-pointer",
                        theme === 'light'
                          ? "bg-white/95 text-slate-700 border-slate-300 hover:bg-slate-50"
                          : "bg-zinc-900/95 text-zinc-200 border-zinc-700 hover:bg-zinc-800"
                      )}
                    >
                      <ArrowDown size={13} /> Jump to latest
                    </button>
                  </div>
                )}
                {showSkillSuggestions && suggestedSkills.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    className={cn(
                      "absolute bottom-full left-0 mb-3 w-full z-50 rounded-xl border shadow-2xl backdrop-blur-xl overflow-hidden",
                      theme === 'light' ? "bg-white/98 border-slate-200" : "bg-[#0b0b0e]/98 border-zinc-800/80"
                    )}
                  >
                    <div className={cn("flex items-center justify-between px-3 py-2 border-b", theme === 'light' ? "border-slate-100" : "border-white/[0.04]")}>
                      <span className={cn("text-[9px] font-mono font-bold uppercase tracking-[0.15em]", theme === 'light' ? "text-slate-400" : "text-zinc-600")}>
                        Skills for this prompt
                      </span>
                      <button onClick={() => toggleSkillSuggestions()} className={cn("transition-colors", theme === 'light' ? "text-slate-300 hover:text-slate-600" : "text-zinc-700 hover:text-zinc-400")}>
                        <X size={12} />
                      </button>
                    </div>
                    <div className="py-1">
                      {suggestedSkills.map(skill => {
                        const Icon = ICON_MAP[skill.icon] || Code2;
                        return (
                          <button
                            key={skill.id}
                            type="button"
                            onClick={() => { toggleSkill(skill.id); setSuggestedSkills([]); }}
                            className={cn(
                              "w-full flex items-center justify-between px-3 py-2 transition-all group/ss",
                              theme === 'light' ? "hover:bg-slate-50" : "hover:bg-white/[0.03]"
                            )}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className={cn(
                                "w-1.5 h-1.5 rounded-full shrink-0 transition-colors",
                                theme === 'light' ? "bg-slate-200 group-hover/ss:bg-cyan-500" : "bg-zinc-800 group-hover/ss:bg-cyan-500"
                              )} />
                              <div className="min-w-0 text-left">
                                <div className={cn("text-[11px] font-mono font-bold transition-colors", theme === 'light' ? "text-slate-500 group-hover/ss:text-slate-800" : "text-zinc-600 group-hover/ss:text-zinc-300")}>
                                  {skill.name}
                                </div>
                                <div className={cn("text-[9px] font-mono truncate mt-0.5", theme === 'light' ? "text-slate-300" : "text-zinc-700")}>
                                  {skill.description}
                                </div>
                              </div>
                            </div>
                            <span className={cn(
                              "text-[9px] font-mono px-1.5 py-0.5 rounded border shrink-0 transition-all",
                              theme === 'light' ? "border-slate-200 text-slate-400 group-hover/ss:border-cyan-300 group-hover/ss:text-cyan-600" : "border-zinc-800 text-zinc-700 group-hover/ss:border-cyan-900/50 group-hover/ss:text-cyan-500"
                            )}>
                              + Add
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
                <AnimatePresence>
                  {isLoading && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 10 }}
                      className="flex justify-center mb-4"
                    >
                      <button
                        type="button"
                        data-testid="stop-generation-btn"
                        onClick={() => handleStop()}
                        className="flex items-center gap-2 px-4 py-2 bg-red-950/30 border border-red-900/50 text-red-500 rounded-full text-[10px] font-bold uppercase tracking-widest hover:bg-red-900/50 transition-all shadow-xl backdrop-blur-sm active:scale-95"
                      >
                        <X size={12} />
                        Stop Generation
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
                <div
                  className={cn(
                    "backdrop-blur-xl border rounded-[28px] p-2 relative transition-all duration-500 group/input shadow-2xl flex flex-col",
                    theme === "light"
                      ? "bg-white/95 border-slate-200 shadow-slate-200/50 hover:shadow-slate-300/50 focus-within:shadow-[0_8px_30px_rgba(0,0,0,0.06)] focus-within:border-slate-300"
                      : "bg-[#111113]/95 border-white/[0.08] focus-within:border-white/[0.15] shadow-black focus-within:shadow-[0_8px_30px_rgba(0,0,0,0.4)]",
                    theme === "cyberpunk" &&
                      "border-[#00ffcc]/20 focus-within:border-[#00ffcc]/40",
                  )}
                >
                  {/* Elegant Focus Gradient Border for dark mode */}
                  {theme !== 'light' && (
                    <div className="absolute -inset-[1px] rounded-[28px] pointer-events-none opacity-0 group-focus-within/input:opacity-100 transition-opacity duration-700 bg-gradient-to-r from-white/10 via-white/5 to-transparent" style={{ WebkitMask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)", WebkitMaskComposite: "xor", padding: "1px" }} />
                  )}
                  
                  {/* Background containment */}
                  <div className="absolute inset-0 rounded-[28px] overflow-hidden pointer-events-none">
                    {theme !== "light" && (
                      <>
                        <div className="absolute inset-0 bg-gradient-to-br from-white/[0.02] to-transparent pointer-events-none" />
                        <div className="absolute -inset-10 bg-gradient-to-r from-cyan-500/10 via-transparent to-purple-500/10 opacity-0 group-focus-within/input:opacity-100 blur-3xl transition-opacity duration-1000 pointer-events-none" />
                      </>
                    )}
                  </div>

                  <div className="relative z-10 w-full flex flex-col">
                    {/* Warnings Header */}
                    {apiKeyWarning && (
                      <div className={cn("mx-3 mt-2 mb-1 p-2.5 rounded-xl border flex items-center gap-3 text-xs font-mono shadow-sm", theme === "light" ? "bg-amber-100 border-amber-300 text-amber-900" : "bg-amber-950/20 border-amber-500/30 text-amber-400")}>
                        <AlertTriangle className={cn("shrink-0", theme === "light" ? "text-amber-600" : "text-amber-500")} size={14} />
                        <div className="flex-1"><span>{apiKeyWarning}</span></div>
                        <button onClick={() => { setView("keys"); setShowSettings(false); }} className={cn("px-3 py-1 rounded-lg text-[9px] font-bold uppercase tracking-wider transition-all border", theme === "light" ? "bg-amber-600 border-amber-700 text-white hover:bg-amber-700" : "bg-amber-500/10 border-amber-500/20 text-amber-300 hover:bg-amber-500/25")}>Configure</button>
                        <button onClick={() => setApiKeyWarning(null)} className={cn("p-1 rounded-lg transition-colors cursor-pointer", theme === "light" ? "hover:bg-amber-200 text-amber-700" : "hover:bg-amber-500/20 text-amber-400")}><X size={14} /></button>
                      </div>
                    )}
                    {activeSkillIds.some((id) => {
                      const skill = [...DEFAULT_SKILLS, ...customSkills].find((s) => s.id === id);
                      return !!skill && !!skill.model && skill.model !== currentModel;
                    }) && (
                      <div className={cn("mx-3 mt-2 mb-1 p-2.5 rounded-xl border flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs font-mono", theme === "light" ? "bg-amber-50 border-amber-200 text-amber-800" : "bg-amber-950/20 border-amber-800/30 text-amber-400")}>
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle className={cn("shrink-0 mt-0.5", theme === "light" ? "text-amber-600" : "text-amber-500")} size={14} />
                          <div>
                            <span className="font-bold uppercase tracking-wider block mb-0.5">Neural Incompatibility Detected</span>
                            <span>Some active skills are model-specific and not optimized for <b>{modelCatalog.find((m) => m.id === currentModel)?.name || currentModel.split("/").pop()}</b>.</span>
                          </div>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          {activeSkillIds.map((id) => [...DEFAULT_SKILLS, ...customSkills].find((s) => s.id === id)).filter((s: any) => !!s && !!s.model && s.model !== currentModel).map((skill) => {
                            const targetModelName = modelCatalog.find((m) => m.id === skill.model)?.name || skill.model?.split("/").pop();
                            return (
                              <button key={skill.id} type="button" onClick={() => setCurrentModel(skill.model!)} className={cn("px-3 py-1.5 rounded-lg text-[9px] font-bold uppercase tracking-wider border transition-all cursor-pointer", theme === "light" ? "bg-amber-600 text-white border-amber-500 hover:bg-amber-750" : "bg-amber-500/10 text-amber-300 border-amber-500/20 hover:bg-amber-500/20")}>Switch to {targetModelName}</button>
                            );
                          })}
                          <button type="button" onClick={() => {
                            const incompatibleIds = activeSkillIds.filter((id) => {
                              const skill = [...DEFAULT_SKILLS, ...customSkills].find((s) => s.id === id);
                              return !!skill && !!skill.model && skill.model !== currentModel;
                            });
                            setActiveSkillIds((prev) => prev.filter((id) => !incompatibleIds.includes(id)));
                          }} className={cn("px-3 py-1.5 rounded-lg text-[9px] font-bold uppercase tracking-wider border cursor-pointer", theme === "light" ? "bg-slate-100 text-slate-700 border-slate-250 hover:bg-slate-200" : "bg-zinc-900 text-zinc-400 border-zinc-800 hover:bg-zinc-850")}>Disable Skills</button>
                        </div>
                      </div>
                    )}

                    <AnimatePresence>
                      {showInputBox && (
                        <motion.form
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: 20 }}
                          onSubmit={handleSubmit}
                          className="flex flex-col relative w-full"
                        >
                          {/* Attachments Section */}
                          {attachments.length > 0 && (
                            <div className="flex flex-wrap gap-2 px-3 pt-2 pb-1">
                              {attachments.map((a, i) => {
                                if (a.type?.startsWith('image/')) {
                                  return (
                                    <div key={i} className={cn("flex items-center gap-2 p-1 rounded-lg border animate-in zoom-in-95 duration-200 group/att", theme === 'light' ? "bg-slate-50 border-slate-200 hover:border-cyan-200" : "bg-white/[0.04] border-white/[0.07] hover:border-cyan-900/40")}>
                                      <img 
                                        src={a.content} 
                                        alt={a.name} 
                                        className="h-8 w-8 object-cover rounded-md cursor-pointer hover:opacity-80 transition-opacity" 
                                        onClick={() => setPreviewImage(a.content)}
                                      />
                                      <button type="button" onClick={() => removeAttachment(i)} className={cn("transition-colors shrink-0 mr-1", theme === 'light' ? "text-slate-300 hover:text-red-500" : "text-zinc-700 hover:text-red-400")}><X size={11} /></button>
                                    </div>
                                  );
                                }
                                if (a.type === 'repo') {
                                  const repoPath = a.name.replace(/^Repo:s*/, '');
                                  const [owner, repo] = repoPath.split('/');
                                  return (
                                    <div key={i} className={cn("flex items-start gap-2.5 p-2 rounded-xl border animate-in zoom-in-95 duration-200 group/att", theme === 'light' ? "bg-slate-50 border-slate-200 hover:border-purple-200" : "bg-[#0d0d14]/80 border-[#1a1a2e] hover:border-purple-900/50")}>
                                      <div className={cn("w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border", theme === 'light' ? "bg-white border-slate-200" : "bg-[#111120] border-[#1f1f35]")}><Github size={13} className="text-purple-500" /></div>
                                      <div className="min-w-0">
                                        <div className={cn("text-[11px] font-mono font-bold leading-tight", theme === 'light' ? "text-slate-600" : "text-[#6060a0]")}><span className="opacity-60">{owner}</span><span className="opacity-40 mx-0.5">/</span><span>{repo}</span></div>
                                      </div>
                                      <button type="button" onClick={() => removeAttachment(i)} className={cn("ml-auto transition-colors shrink-0 mt-0.5", theme === 'light' ? "text-slate-300 hover:text-red-500" : "text-[#1f1f35] hover:text-red-500/70")}><X size={11} /></button>
                                    </div>
                                  );
                                }
                                return (
                                  <div key={i} className={cn("flex items-center gap-2 px-2 py-1.5 rounded-lg border animate-in zoom-in-95 duration-200 group/att", theme === 'light' ? "bg-slate-50 border-slate-200 hover:border-cyan-200" : "bg-white/[0.04] border-white/[0.07] hover:border-cyan-900/40")}>
                                    <FileText size={11} className="text-cyan-400/70 shrink-0" />
                                    <span className={cn("text-[10px] font-mono truncate max-w-[110px]", theme === 'light' ? "text-slate-600" : "text-zinc-400")}>{a.name}</span>
                                    <button type="button" onClick={() => removeAttachment(i)} className={cn("transition-colors shrink-0", theme === 'light' ? "text-slate-300 hover:text-red-500" : "text-zinc-700 hover:text-red-400")}><X size={11} /></button>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Skill Suggestions Bar */}
                          {showSkillSuggestions && suggestedSkills && suggestedSkills.length > 0 && !showCommands && (
                            <motion.div
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: 6 }}
                              className={cn(
                                "flex items-center gap-2 px-3 py-2 mx-2 mb-1 rounded-xl border text-xs font-mono backdrop-blur-md transition-all shadow-sm",
                                theme === "light"
                                  ? "bg-cyan-50/90 border-cyan-200/80 text-cyan-900"
                                  : "bg-cyan-950/25 border-cyan-500/20 text-cyan-300 shadow-cyan-950/20"
                              )}
                            >
                              <div className="flex items-center gap-1.5 shrink-0">
                                <AiSparkIcon size={13} variant="pulse" className="text-cyan-500" />
                                <span className={cn("text-[10px] font-bold uppercase tracking-wider", theme === "light" ? "text-cyan-800" : "text-cyan-400")}>
                                  Suggested Skills:
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 overflow-x-auto custom-scrollbar no-scrollbar flex-1 py-0.5">
                                {suggestedSkills.map((skill: any) => (
                                  <button
                                    key={skill.id}
                                    type="button"
                                    onClick={() => toggleSkill(skill.id)}
                                    className={cn(
                                      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-medium border transition-all cursor-pointer group active:scale-95 shrink-0",
                                      theme === "light"
                                        ? "bg-white/95 border-cyan-200 text-slate-700 hover:bg-cyan-100 hover:border-cyan-300 hover:text-cyan-900 shadow-2xs"
                                        : "bg-black/40 border-cyan-500/30 text-zinc-300 hover:bg-cyan-500/20 hover:border-cyan-400/50 hover:text-cyan-200"
                                    )}
                                    title={skill.description}
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 group-hover:scale-125 transition-transform shrink-0" />
                                    <span className="font-semibold">{skill.name}</span>
                                    <span className={cn(
                                      "text-[9px] px-1 py-0.2 rounded font-mono uppercase tracking-tighter",
                                      theme === "light" ? "bg-cyan-100 text-cyan-800" : "bg-cyan-900/60 text-cyan-300"
                                    )}>
                                      + Add
                                    </span>
                                  </button>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => setSuggestedSkills([])}
                                className={cn(
                                  "p-1 rounded-md transition-colors shrink-0 cursor-pointer",
                                  theme === "light" ? "hover:bg-cyan-100 text-cyan-700" : "hover:bg-cyan-500/20 text-cyan-400"
                                )}
                                title="Dismiss Suggestions"
                              >
                                <X size={12} />
                              </button>
                            </motion.div>
                          )}

                          {/* Clean Input Area */}
                          <div className={cn(
                            "flex flex-col mx-2 mt-1 rounded-2xl relative transition-all",
                            theme === "light"
                              ? "bg-slate-50/50"
                              : "bg-black/20"
                          )}>
                            <div className="relative w-full">
                              {/* Syntax Highlighting Backdrop Layer */}
                              <div
                                ref={backdropRef}
                                aria-hidden="true"
                                className={cn(
                                  "w-full bg-transparent resize-none font-mono text-sm leading-relaxed px-4 py-3 absolute inset-0 pointer-events-none select-none overflow-hidden whitespace-pre-wrap break-words transition-all z-0",
                                  isInputMaximized
                                    ? "min-h-[50vh] max-h-[80vh]"
                                    : "min-h-[140px] max-h-64"
                                )}
                              >
                                {renderHighlightedContent(input)}
                                {input.endsWith('\n') && <br />}
                              </div>

                              <textarea
                                ref={textareaRef}
                                value={input}
                                spellCheck={false}
                                autoCorrect="off"
                                autoCapitalize="off"
                                onChange={(e) => {
                                  setInput(e.target.value);
                                  if (e.target.value.startsWith("/")) {
                                    setIsCommandListDismissed(false);
                                  }
                                }}
                                onScroll={(e) => {
                                  if (backdropRef.current) {
                                    backdropRef.current.scrollTop = e.currentTarget.scrollTop;
                                    backdropRef.current.scrollLeft = e.currentTarget.scrollLeft;
                                  }
                                }}
                                onPaste={handlePaste}
                                placeholder={isImageMode ? "Describe the image you want to generate..." : isVideoMode ? "Describe the video you want to generate..." : "Type a prompt or '/' for commands..."}
                                className={cn(
                                  "w-full bg-transparent resize-none font-mono text-sm leading-relaxed outline-none custom-scrollbar px-4 py-3 relative z-10 transition-all",
                                  input
                                    ? cn(
                                        "text-transparent selection:bg-cyan-500/30 selection:text-transparent",
                                        theme === "light" ? "caret-slate-900" : "caret-zinc-100"
                                      )
                                    : (theme === "light"
                                        ? "placeholder:text-slate-400 text-slate-800 caret-slate-900"
                                        : "placeholder:text-zinc-600 text-zinc-200 caret-zinc-100"),
                                  isInputMaximized
                                    ? "min-h-[50vh] max-h-[80vh]"
                                    : "min-h-[140px] max-h-64"
                                )}
                                onKeyDown={(e) => {
                                  if (showCommands && filteredCommands.length > 0) {
                                    if (e.key === "ArrowDown") {
                                      e.preventDefault();
                                      setSelectedCommandIndex((prev: number) => (prev + 1) % filteredCommands.length);
                                      return;
                                    }
                                    if (e.key === "ArrowUp") {
                                      e.preventDefault();
                                      setSelectedCommandIndex((prev: number) => (prev - 1 + filteredCommands.length) % filteredCommands.length);
                                      return;
                                    }
                                    if (e.key === "Enter" || e.key === "Tab") {
                                      e.preventDefault();
                                      const cmdItem = filteredCommands[selectedCommandIndex];
                                      if (cmdItem) {
                                        executeCommand(cmdItem.cmd);
                                        setIsCommandListDismissed(true);
                                      }
                                      return;
                                    }
                                    if (e.key === "Escape") {
                                      e.preventDefault();
                                      setIsCommandListDismissed(true);
                                      return;
                                    }
                                  }
                                  if (e.key === "Escape") {
                                    if (isSkillsExpanded) {
                                      e.preventDefault();
                                      setIsSkillsExpanded(false);
                                      return;
                                    }
                                  }
                                  if (e.key === "Tab" && autocompleteSuggestion) {
                                    e.preventDefault();
                                    setInput(input + autocompleteSuggestion);
                                    setAutocompleteSuggestion("");
                                  } else if (e.key === "Enter" && !e.shiftKey) {
                                    const trimmed = input.trim();
                                    if (trimmed === "/skills" || trimmed === "/skill") {
                                      e.preventDefault();
                                      setIsSkillsExpanded((prev: boolean) => !prev);
                                      setInput("");
                                      return;
                                    }
                                    if (trimmed === "/search") {
                                      e.preventDefault();
                                      setUseSearch((prev: boolean) => !prev);
                                      setInput("");
                                      return;
                                    }
                                    if (trimmed === "/deep") {
                                      e.preventDefault();
                                      setThinkingMode((prev: any) => (prev === "none" ? "low" : "none"));
                                      setInput("");
                                      return;
                                    }
                                    if (trimmed === "/clear") {
                                      e.preventDefault();
                                      createNewSession();
                                      setInput("");
                                      return;
                                    }
                                    if (trimmed === "/help") {
                                      e.preventDefault();
                                      executeCommand("/help");
                                      return;
                                    }
                                    e.preventDefault();
                                    handleSubmit();
                                  }
                                }}
                              />

                              {/* Autocomplete Ghost - positioned strictly over textarea */}
                              {autocompleteSuggestion && !showCommands && (
                                <div className="absolute left-4 top-3 flex items-baseline gap-0 pointer-events-none overflow-hidden z-20">
                                  <span className="font-mono text-sm leading-relaxed opacity-0 whitespace-pre select-none">{input}</span>
                                  <span className={cn("font-mono text-sm leading-relaxed truncate", theme === 'light' ? "text-slate-400 font-medium" : "text-zinc-600 font-medium")}>{autocompleteSuggestion}</span>
                                  <kbd className={cn("text-[8px] font-mono px-1.5 py-0.5 rounded border ml-1.5 shrink-0 self-center", theme === 'light' ? "bg-slate-100 border-slate-200 text-slate-500" : "bg-zinc-900 border-zinc-800 text-zinc-500")}>Tab</kbd>
                                </div>
                              )}
                            </div>

                            {/* Slash command picker */}
                            <AnimatePresence>
                              {showCommands && (
                                <motion.div
                                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                                  transition={{ duration: 0.12 }}
                                  className={cn(
                                    "absolute bottom-full left-0 mb-2 w-full rounded-2xl border shadow-2xl z-50 backdrop-blur-xl overflow-hidden",
                                    theme === 'light'
                                      ? "bg-white/95 border-slate-200/90 shadow-slate-200/60"
                                      : "bg-[#0c0d12]/95 border-zinc-800/90 shadow-black/80"
                                  )}
                                >
                                  <div className={cn(
                                    "flex items-center justify-between px-3.5 py-2.5 border-b select-none",
                                    theme === 'light' ? "border-slate-100 bg-slate-50/50" : "border-white/[0.04] bg-white/[0.02]"
                                  )}>
                                    <div className="flex items-center gap-2">
                                      <div className="w-5 h-5 rounded-md flex items-center justify-center bg-cyan-500/10 border border-cyan-500/20 text-cyan-500 font-mono font-black text-xs">
                                        /
                                      </div>
                                      <span className={cn(
                                        "text-[10px] font-mono font-bold uppercase tracking-[0.15em]",
                                        theme === 'light' ? "text-slate-500" : "text-zinc-400"
                                      )}>
                                        Command Palette
                                      </span>
                                      <span className={cn(
                                        "text-[9px] font-mono px-1.5 py-0.2 rounded-full border",
                                        theme === 'light' ? "bg-slate-100 border-slate-200 text-slate-400" : "bg-zinc-900 border-zinc-800 text-zinc-500"
                                      )}>
                                        {filteredCommands.length} available
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1 text-[9px] font-mono text-zinc-500">
                                      <kbd className={cn("px-1.5 py-0.5 rounded border text-[8px]", theme === 'light' ? "bg-white border-slate-200 text-slate-500" : "bg-zinc-900 border-zinc-800 text-zinc-400")}>↑↓</kbd>
                                      <span>navigate</span>
                                      <span className="mx-0.5 opacity-40">·</span>
                                      <kbd className={cn("px-1.5 py-0.5 rounded border text-[8px]", theme === 'light' ? "bg-white border-slate-200 text-slate-500" : "bg-zinc-900 border-zinc-800 text-zinc-400")}>↵ / Tab</kbd>
                                      <span>select</span>
                                      <span className="mx-0.5 opacity-40">·</span>
                                      <kbd className={cn("px-1.5 py-0.5 rounded border text-[8px]", theme === 'light' ? "bg-white border-slate-200 text-slate-500" : "bg-zinc-900 border-zinc-800 text-zinc-400")}>Esc</kbd>
                                      <span>dismiss</span>
                                    </div>
                                  </div>
                                  <div className="p-1.5 max-h-60 overflow-y-auto custom-scrollbar flex flex-col gap-0.5">
                                    {filteredCommands.map((cmdItem: any, idx: number) => {
                                      const isSelected = idx === selectedCommandIndex;
                                      return (
                                        <div
                                          key={cmdItem.cmd}
                                          ref={isSelected ? selectedCommandRef : null}
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            executeCommand(cmdItem.cmd);
                                            setIsCommandListDismissed(true);
                                          }}
                                          onMouseEnter={() => setSelectedCommandIndex(idx)}
                                          className={cn(
                                            "flex items-center gap-2.5 px-3 py-2 rounded-xl cursor-pointer transition-all duration-100",
                                            isSelected
                                              ? (theme === 'light' ? "bg-cyan-50/80 border border-cyan-200/80 text-slate-900" : "bg-cyan-500/10 border border-cyan-500/25 text-white")
                                              : (theme === 'light' ? "hover:bg-slate-50 border border-transparent" : "hover:bg-white/[0.03] border border-transparent")
                                          )}
                                        >
                                          <div className={cn(
                                            "w-6 h-6 rounded-lg flex items-center justify-center shrink-0 transition-colors",
                                            isSelected
                                              ? (theme === 'light' ? "bg-white text-cyan-600 shadow-sm" : "bg-cyan-500/20 text-cyan-300")
                                              : (theme === 'light' ? "bg-slate-100 text-slate-400" : "bg-white/[0.04] text-zinc-500")
                                          )}>
                                            {cmdItem.icon || <Sparkles size={13} />}
                                          </div>
                                          <span className={cn(
                                            "text-[11px] font-mono font-bold shrink-0 transition-colors",
                                            isSelected
                                              ? (theme === 'light' ? "text-cyan-700" : "text-cyan-400")
                                              : (theme === 'light' ? "text-slate-700" : "text-zinc-300")
                                          )}>
                                            {cmdItem.syntax || cmdItem.cmd}
                                          </span>
                                          <span className={cn(
                                            "flex-1 text-[11px] font-mono truncate transition-colors",
                                            isSelected
                                              ? (theme === 'light' ? "text-slate-600" : "text-zinc-300")
                                              : (theme === 'light' ? "text-slate-400" : "text-zinc-500")
                                          )}>
                                            {cmdItem.description}
                                          </span>
                                          {isSelected && (
                                            <span className={cn(
                                              "text-[9px] font-mono font-bold px-2 py-0.5 rounded-md border shrink-0 flex items-center gap-1 shadow-sm",
                                              theme === 'light'
                                                ? "bg-white border-cyan-200 text-cyan-700"
                                                : "bg-cyan-950/80 border-cyan-500/30 text-cyan-300"
                                            )}>
                                              Apply ↵
                                            </span>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                </motion.div>
                              )}
                             </AnimatePresence>

                            {/* Neural Skills Quick Console */}
                            <AnimatePresence>
                              {isSkillsExpanded && (
                                <motion.div
                                  initial={{ opacity: 0, y: 8, scale: 0.98 }}
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  exit={{ opacity: 0, y: 8, scale: 0.98 }}
                                  transition={{ duration: 0.15 }}
                                  className={cn(
                                    "absolute bottom-full left-0 mb-2 w-full rounded-2xl border shadow-2xl z-50 backdrop-blur-xl overflow-hidden",
                                    theme === 'light'
                                      ? "bg-white/95 border-slate-200/90 shadow-slate-200/60"
                                      : "bg-[#0c0d12]/95 border-zinc-800/90 shadow-black/80"
                                  )}
                                >
                                  <div className={cn(
                                    "flex items-center justify-between px-3.5 py-2.5 border-b select-none",
                                    theme === 'light' ? "border-slate-100 bg-slate-50/50" : "border-white/[0.04] bg-white/[0.02]"
                                  )}>
                                    <div className="flex items-center gap-2">
                                      <div className="w-5 h-5 rounded-md flex items-center justify-center bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
                                        <Sparkles size={12} />
                                      </div>
                                      <span className={cn(
                                        "text-[10px] font-mono font-bold uppercase tracking-[0.15em]",
                                        theme === 'light' ? "text-slate-700" : "text-zinc-200"
                                      )}>
                                        Neural Skills Console
                                      </span>
                                      <span className={cn(
                                        "text-[9px] font-mono px-2 py-0.5 rounded-full border font-bold",
                                        activeSkillIds.length > 0
                                          ? (theme === 'light' ? "bg-cyan-50 border-cyan-200 text-cyan-700" : "bg-cyan-950/40 border-cyan-500/30 text-cyan-400")
                                          : (theme === 'light' ? "bg-slate-100 border-slate-200 text-slate-400" : "bg-zinc-900 border-zinc-800 text-zinc-500")
                                      )}>
                                        {activeSkillIds.length} Active
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setView("skills");
                                          setIsSkillsExpanded(false);
                                        }}
                                        className={cn(
                                          "flex items-center gap-1 px-2.5 py-1 rounded-lg text-[9.5px] font-mono font-bold uppercase tracking-wider transition-all border cursor-pointer",
                                          theme === 'light'
                                            ? "bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-cyan-700"
                                            : "bg-white/5 border-white/10 text-zinc-400 hover:bg-white/10 hover:text-cyan-400"
                                        )}
                                        title="Open Full Skills Studio"
                                      >
                                        <span>Full Studio</span>
                                        <ArrowUpRight size={11} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setIsSkillsExpanded(false)}
                                        className={cn(
                                          "p-1 rounded-lg transition-colors cursor-pointer",
                                          theme === 'light' ? "text-slate-400 hover:text-slate-700 hover:bg-slate-100" : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                                        )}
                                        title="Close Skills Drawer"
                                      >
                                        <X size={14} />
                                      </button>
                                    </div>
                                  </div>

                                  {/* Skills Grid */}
                                  <div className="p-3 max-h-72 overflow-y-auto custom-scrollbar grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    {[...DEFAULT_SKILLS, ...customSkills].map((skill: any) => {
                                      const Icon = (ICON_MAP && ICON_MAP[skill.icon]) || Code2;
                                      const isActive = activeSkillIds.includes(skill.id);
                                      return (
                                        <div
                                          key={skill.id}
                                          onClick={() => toggleSkill(skill.id)}
                                          className={cn(
                                            "flex items-start gap-2.5 p-2.5 rounded-xl border transition-all cursor-pointer select-none group",
                                            isActive
                                              ? (theme === 'light'
                                                  ? "bg-cyan-50/90 border-cyan-300 text-cyan-950 shadow-xs"
                                                  : "bg-cyan-950/30 border-cyan-500/40 text-cyan-200 shadow-[0_0_15px_rgba(6,182,212,0.1)]")
                                              : (theme === 'light'
                                                  ? "bg-slate-50/60 border-slate-200/80 hover:border-slate-300 hover:bg-slate-100/50 text-slate-700"
                                                  : "bg-white/[0.02] border-white/5 hover:border-white/10 hover:bg-white/[0.04] text-zinc-400")
                                          )}
                                        >
                                          <div className={cn(
                                            "p-1.5 rounded-lg border shrink-0 transition-colors mt-0.5",
                                            isActive
                                              ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-400"
                                              : (theme === 'light' ? "bg-white border-slate-200 text-slate-500 group-hover:text-slate-700" : "bg-zinc-900 border-zinc-800 text-zinc-500 group-hover:text-zinc-300")
                                          )}>
                                            <Icon size={14} />
                                          </div>

                                          <div className="flex-1 min-w-0">
                                            <div className="flex items-center justify-between gap-1 mb-0.5">
                                              <span className={cn(
                                                "text-[11px] font-bold truncate",
                                                isActive
                                                  ? (theme === 'light' ? "text-cyan-900" : "text-cyan-300")
                                                  : (theme === 'light' ? "text-slate-800" : "text-zinc-200")
                                              )}>
                                                {skill.name}
                                              </span>
                                              <span className={cn(
                                                "text-[8.5px] font-mono px-1.5 py-0.5 rounded-md uppercase font-bold shrink-0",
                                                isActive
                                                  ? "bg-cyan-500 text-black font-black"
                                                  : (theme === 'light' ? "bg-slate-200/60 text-slate-500" : "bg-zinc-800 text-zinc-500")
                                              )}>
                                                {isActive ? "ON" : "OFF"}
                                              </span>
                                            </div>
                                            <p className={cn(
                                              "text-[10px] line-clamp-1 leading-relaxed",
                                              theme === 'light' ? "text-slate-500" : "text-zinc-500"
                                            )}>
                                              {skill.description}
                                            </p>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>

                                  <div className={cn(
                                    "px-3.5 py-2 border-t flex items-center justify-between text-[9px] font-mono",
                                    theme === 'light' ? "border-slate-100 bg-slate-50/40 text-slate-400" : "border-white/[0.03] bg-white/[0.01] text-zinc-600"
                                  )}>
                                    <span>Click any skill to toggle on/off</span>
                                    <span>Press Esc to close</span>
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>

                            <div className="flex items-center justify-between px-2 pt-1 pb-2">
                               <div className="flex items-center gap-1">
                                  <button type="button" onClick={handleEnhancePrompt} disabled={!input.trim() || isEnhancingPrompt} className={cn("p-1.5 rounded-lg transition-all active:scale-95 text-[10px] font-bold uppercase tracking-widest flex items-center gap-1.5", isEnhancingPrompt ? "text-amber-400" : theme === 'light' ? "text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-50" : "text-zinc-500 hover:text-zinc-300 hover:bg-white/5 disabled:opacity-50")} title="Neural Refinement">
                                    <AiSparkIcon size={11} variant={isEnhancingPrompt ? "thinking" : "idle"} />
                                    Refine
                                  </button>
                                  <button type="button" onClick={() => setIsInputMaximized(!isInputMaximized)} className={cn("p-1.5 rounded-lg transition-all active:scale-95 text-[10px] font-bold uppercase tracking-widest flex items-center gap-1.5", theme === 'light' ? "text-slate-400 hover:text-slate-700 hover:bg-slate-100" : "text-zinc-500 hover:text-zinc-300 hover:bg-white/5")} title={isInputMaximized ? "Minimize Text Area" : "Maximize Text Area"}>
                                    {isInputMaximized ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
                                    {isInputMaximized ? "Min" : "Max"}
                                  </button>
                               </div>
                               <div className="flex gap-2 items-center min-h-[16px] px-2">
                                 {isImageMode ? (
                                   <span className="inline-flex items-center gap-1.5 text-[9px] font-mono font-bold uppercase tracking-[0.15em] text-pink-500/70">
                                     <motion.span className="w-1 h-1 rounded-full bg-pink-500" animate={{ opacity: [1, 0.3, 1] }} transition={{ repeat: Infinity, duration: 0.9 }} />
                                     Image
                                   </span>
                                 ) : isVideoMode ? (
                                   <span className="inline-flex items-center gap-1.5 text-[9px] font-mono font-bold uppercase tracking-[0.15em] text-amber-500/80">
                                     <motion.span className="w-1 h-1 rounded-full bg-amber-500" animate={{ opacity: [1, 0.3, 1] }} transition={{ repeat: Infinity, duration: 0.9 }} />
                                     Video (Deferred P03/P04)
                                   </span>
                                 ) : activeSkillIds.length > 0 ? (
                                   activeSkillIds.slice(0, 3).map(id => {
                                     const skill = [...DEFAULT_SKILLS, ...customSkills].find(s => s.id === id);
                                     return (
                                       <button
                                         key={id}
                                         type="button"
                                         onClick={() => setIsSkillsExpanded((prev: boolean) => !prev)}
                                         className="inline-flex items-center gap-1 text-[9px] font-mono font-bold text-cyan-500/70 hover:text-cyan-400 uppercase tracking-[0.15em] cursor-pointer transition-colors"
                                         title={`Active: ${skill?.name || id}. Click to manage skills`}
                                       >
                                         <span className="w-1 h-1 rounded-full bg-cyan-500/40" />
                                         {skill ? skill.name.split(' ')[0] : id.split('-')[0]}
                                       </button>
                                     );
                                   })
                                 ) : null}
                               </div>
                            </div>
                          </div>

                          {/* Toolbar Bottom */}
                          <div className={cn(
                            "flex items-center justify-between px-2 pt-2 mt-2 border-t",
                            theme === 'light' ? "border-slate-100" : "border-white/[0.04]"
                          )}>
                            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar scroll-smooth flex-1 mr-2 pb-1">
                              <button type="button" onClick={() => { const input = document.createElement("input"); input.type = "file"; input.multiple = true; input.onchange = (e) => { const files = (e.target as HTMLInputElement).files; if (files) onDrop(Array.from(files)); }; input.click(); }} className={cn("p-2 rounded-xl transition-colors shrink-0", theme === 'light' ? "text-slate-400 hover:text-slate-700 hover:bg-slate-100" : "text-zinc-500 hover:text-zinc-300 hover:bg-white/5")} title="Attach Files">
                                <Paperclip size={16} />
                              </button>
                              <button type="button" onClick={handleToggleRepoModal} className={cn("p-2 transition-all rounded-xl shrink-0", isRepoModalOpen ? (theme === 'light' ? "text-purple-600 bg-purple-50" : "text-purple-400 bg-purple-500/10") : (theme === 'light' ? "text-slate-400 hover:text-purple-600 hover:bg-slate-100" : "text-zinc-500 hover:text-purple-400 hover:bg-white/5"))} title="Link Repository">
                                <Github size={16} />
                              </button>
                              <button type="button" onClick={() => { if (isImageMode) { setIsImageMode(false); } else { setIsImageMode(true); setIsVideoMode(false); setValidationStatus({ type: "success", message: "VISION MODE ACTIVE" }); setTimeout(() => setValidationStatus(null), 2000); } }} className={cn("p-2 transition-all rounded-xl shrink-0", isImageMode ? (theme === 'light' ? "text-pink-600 bg-pink-50" : "text-pink-400 bg-pink-500/10") : (theme === 'light' ? "text-slate-400 hover:text-pink-600 hover:bg-slate-100" : "text-zinc-500 hover:text-pink-400 hover:bg-white/5"))} title={isImageMode ? "Cancel Image" : "Enable Image"}>
                                <ImageIcon size={16} />
                              </button>
                              <button type="button" onClick={() => { if (isVideoMode) { setIsVideoMode(false); } else { setIsVideoMode(true); setIsImageMode(false); setValidationStatus({ type: "info", message: "VIDEO GENERATION DEFERRED (P03-C / P04)" }); setTimeout(() => setValidationStatus(null), 2500); } }} className={cn("p-2 transition-all rounded-xl shrink-0", isVideoMode ? (theme === 'light' ? "text-amber-600 bg-amber-50" : "text-amber-400 bg-amber-500/10") : (theme === 'light' ? "text-slate-400 hover:text-amber-600 hover:bg-slate-100" : "text-zinc-500 hover:text-amber-400 hover:bg-white/5"))} title={isVideoMode ? "Cancel Video" : "Video Generation (Deferred P03-C / P04)"}>
                                <VideoIcon size={16} />
                              </button>

                              <div className={cn("w-px h-5 mx-1 shrink-0", theme === "light" ? "bg-slate-200" : "bg-white/[0.08]")} />

                              <div className="relative shrink-0">
                                <button type="button" onClick={() => setIsModelSelectorOpen(!isModelSelectorOpen)} className={cn("flex items-center gap-1.5 px-3 py-2 rounded-xl transition-all text-[10px] font-bold uppercase tracking-widest", isModelSelectorOpen ? (theme === 'light' ? "bg-slate-100 text-slate-800 shadow-sm border border-slate-200/50" : "bg-zinc-800/80 text-white shadow-md border border-white/5") : (theme === 'light' ? "text-slate-500 hover:text-slate-800 hover:bg-slate-50" : "text-zinc-500 hover:text-white hover:bg-white/5"))}>
                                  <Cpu size={12} className={isModelSelectorOpen ? (theme === 'light' ? "text-slate-800" : "text-zinc-300") : "opacity-70"} />
                                  {currentModel === ModelId.HYBRID ? "Hybrid" : [ModelId.PRO, ModelId.FLASH_3_8, ModelId.FLASH_3_5, ModelId.FLASH, ModelId.LITE].includes(currentModel as any) ? currentModel === ModelId.PRO ? "Pro" : currentModel === ModelId.FLASH_3_8 ? "Flash 3.8" : currentModel === ModelId.FLASH_3_5 ? "Flash 3.5" : currentModel === ModelId.FLASH ? "Flash" : "Lite" : (currentModel || "").split("/").pop()?.replace("gemini-", "").toUpperCase() || "UNKNOWN"}
                                </button>
                              </div>
                            </div>

                            {/* Right: Controls with popups, meters & send button (outside horizontal overflow) */}
                            <div className="flex items-center gap-1 shrink-0 pb-1">
                              {/* R4-04 Execution Mode Selector (FAST default / AUTO / DEEP) */}
                              {setExecutionMode && (
                                <div
                                  role="group"
                                  aria-label="Execution mode"
                                  className={cn(
                                    "flex items-center rounded-xl border p-0.5 shrink-0 select-none text-[10px] font-bold uppercase tracking-wider",
                                    theme === "light"
                                      ? "bg-slate-100/80 border-slate-200"
                                      : "bg-zinc-900/70 border-white/10"
                                  )}
                                >
                                  {(['FAST', 'AUTO', 'DEEP'] as const).map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      data-testid={`execution-mode-${m.toLowerCase()}`}
                                      aria-pressed={executionMode === m}
                                      onClick={() => setExecutionMode(m)}
                                      title={
                                        m === 'FAST'
                                          ? 'Fast mode: immediate local routing with tools available'
                                          : m === 'AUTO'
                                            ? 'Auto mode: balanced routing for ambiguous queries'
                                            : 'Deep mode: deeper reasoning effort'
                                      }
                                      className={cn(
                                        "px-2 py-1 rounded-lg transition-colors cursor-pointer",
                                        executionMode === m
                                          ? (theme === "light"
                                              ? "bg-white text-slate-900 shadow-xs"
                                              : "bg-zinc-800 text-cyan-300")
                                          : (theme === "light"
                                              ? "text-slate-500 hover:text-slate-800"
                                              : "text-zinc-500 hover:text-zinc-200")
                                      )}
                                    >
                                      {m}
                                    </button>
                                  ))}
                                </div>
                              )}
                              {/* Deep Thinking Popover */}
                              <div
                                ref={deepMenuRef}
                                id="chat-deep-thinking-toggle"
                                className={cn(
                                  "flex items-center rounded-xl transition-all border relative shrink-0 select-none",
                                  !supportsThinking
                                    ? (theme === "light"
                                        ? "opacity-50 bg-slate-100/70 border-slate-200/60 cursor-not-allowed"
                                        : "opacity-40 bg-zinc-900/40 border-white/5 cursor-not-allowed")
                                    : (thinkingMode !== "none"
                                        ? (theme === "light" ? "bg-amber-50 border-amber-200 shadow-sm" : "bg-[#1f1911] border-amber-900/40 shadow-md")
                                        : (theme === "light" ? "bg-transparent border-transparent hover:border-slate-200" : "bg-transparent border-transparent hover:border-white/10")
                                      )
                                )}
                                title={!supportsThinking ? "Reasoning is not supported for this model (cannot be changed)" : undefined}
                              >
                                <button
                                  type="button"
                                  disabled={!supportsThinking}
                                  onClick={() => {
                                    if (!supportsThinking) return;
                                    setThinkingMode(thinkingMode === "none" ? "medium" : "none");
                                    setIsDeepMenuOpen(false);
                                  }}
                                  className={cn(
                                    "flex items-center gap-1.5 px-2.5 py-1.5 transition-all text-[10px] font-bold uppercase tracking-widest",
                                    !supportsThinking
                                      ? "cursor-not-allowed pointer-events-none text-zinc-500 rounded-l-xl rounded-r-none"
                                      : "cursor-pointer",
                                    !supportsThinking
                                      ? ""
                                      : thinkingMode !== "none"
                                        ? cn("rounded-l-xl rounded-r-none", theme === 'light' ? "text-amber-700 hover:text-amber-800 hover:bg-amber-100/50" : "text-amber-400 hover:text-amber-300 hover:bg-amber-500/10")
                                        : cn("rounded-l-xl rounded-r-none", theme === 'light' ? "text-slate-500 hover:text-slate-800 hover:bg-slate-50" : "text-zinc-500 hover:text-white hover:bg-white/5")
                                  )}
                                  title={!supportsThinking ? "Thinking disabled (unsupported by model)" : thinkingMode !== "none" ? "Deep Thinking is active (Click to disable)" : "Click to enable Deep Thinking (Normal)"}
                                >
                                  <Brain size={12} className={thinkingMode !== "none" && supportsThinking ? "text-amber-500" : "opacity-70"} />
                                  <span>Deep</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={!supportsThinking}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!supportsThinking) return;
                                    setIsDeepMenuOpen((prev) => !prev);
                                  }}
                                  className={cn(
                                    "flex items-center border-l px-1.5 py-1.5 transition-colors rounded-r-xl outline-none gap-0.5",
                                    !supportsThinking
                                      ? "cursor-not-allowed pointer-events-none text-zinc-500 border-transparent"
                                      : "cursor-pointer",
                                    !supportsThinking
                                      ? ""
                                      : thinkingMode !== "none"
                                        ? theme === "light"
                                          ? "border-amber-200 hover:bg-amber-100/60 text-amber-700"
                                          : "border-amber-900/50 hover:bg-amber-500/10 text-amber-400/90"
                                        : theme === "light"
                                          ? "border-slate-200 hover:bg-slate-100 text-slate-500"
                                          : "border-white/10 hover:bg-white/5 text-zinc-400"
                                  )}
                                  title={!supportsThinking ? "Reasoning level cannot be changed for this model" : "Choose reasoning level"}
                                >
                                  <span className="text-[9px] font-bold uppercase tracking-widest px-0.5">
                                    {currentThinkingLabel}
                                  </span>
                                  <ChevronDown
                                    size={10}
                                    className={cn(
                                      "transition-transform",
                                      isDeepMenuOpen && "rotate-180",
                                      thinkingMode !== "none" && supportsThinking
                                        ? theme === "light" ? "text-amber-600" : "text-amber-500"
                                        : "opacity-60"
                                    )}
                                  />
                                </button>

                                {isDeepMenuOpen && supportsThinking && (
                                  <div
                                    className={cn(
                                      "absolute right-0 bottom-full mb-2 w-52 rounded-xl shadow-2xl transition-all z-50 overflow-hidden flex flex-col border animate-in fade-in-50 zoom-in-95 duration-150",
                                      theme === "light"
                                        ? "bg-white border-slate-200 shadow-slate-300/50 text-slate-700"
                                        : "bg-[#141417] border-zinc-700 shadow-black/80 text-zinc-300"
                                    )}
                                  >
                                    <div className={cn("px-3 py-2 text-[9px] font-mono uppercase tracking-wider border-b flex items-center justify-between", theme === "light" ? "border-slate-100 text-slate-400 bg-slate-50/60" : "border-white/5 text-zinc-500 bg-white/[0.02]")}>
                                      <span>Reasoning Level</span>
                                      <Brain size={10} className="text-amber-500" />
                                    </div>

                                    {supportedThinkingLevels.map((option) => {
                                      const isSelected =
                                        thinkingMode === option.id ||
                                        (option.id === "medium" && thinkingMode === "normal") ||
                                        (option.id === "extra_high" && (thinkingMode === "xhigh" || thinkingMode === "extra_high"));
                                      return (
                                        <button
                                          key={option.id}
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setThinkingMode(option.id);
                                            setIsDeepMenuOpen(false);
                                          }}
                                          className={cn(
                                            "px-3 py-2 text-left transition-colors flex items-center justify-between cursor-pointer border-b last:border-b-0",
                                            theme === "light" ? "border-slate-100/60 hover:bg-slate-50" : "border-white/[0.03] hover:bg-white/[0.04]",
                                            isSelected
                                              ? (theme === "light" ? "text-amber-800 bg-amber-50/70 font-bold" : "text-amber-400 bg-amber-500/10 font-bold")
                                              : (theme === "light" ? "text-slate-700" : "text-zinc-300")
                                          )}
                                        >
                                          <div className="flex flex-col">
                                            <span className="text-[10.5px] font-bold uppercase tracking-wider">{option.label}</span>
                                            <span className={cn("text-[8.5px] font-normal", theme === "light" ? "text-slate-400" : "text-zinc-500")}>
                                              {option.hint}
                                            </span>
                                          </div>
                                          {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0 ml-2" />}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                              
                              <div className={cn("w-px h-5 mx-0.5 shrink-0", theme === "light" ? "bg-slate-200" : "bg-white/[0.08]")} />
                              <button
                                type="button"
                                onClick={() => setIsAutoCompact?.(!isAutoCompact)}
                                className={cn(
                                  "flex items-center gap-1.5 px-2 h-7 rounded-lg text-[10px] font-bold tracking-wider uppercase transition-colors shrink-0",
                                  isAutoCompact 
                                    ? "bg-purple-500/20 text-purple-400 border border-purple-500/30" 
                                    : (theme === "light" ? "bg-slate-100 text-slate-500 hover:bg-slate-200" : "bg-white/5 text-zinc-400 hover:bg-white/10")
                                )}
                                title="Auto Compact Context"
                              >
                                <Database size={12} className={isAutoCompact ? "text-purple-400" : ""} />
                                <span>Auto Compact</span>
                              </button>
                              
                              <div className={cn("w-px h-5 mx-0.5 shrink-0", theme === "light" ? "bg-slate-200" : "bg-white/[0.08]")} />

                              <div className={cn("flex flex-col justify-center px-1 shrink-0 cursor-help min-w-[70px]", theme === 'light' ? "text-slate-500" : "text-zinc-400")} title="Estimated Context Usage">
                                <div className="flex items-center gap-1 text-[9px] font-mono uppercase tracking-wider font-bold whitespace-nowrap">
                                  <span>{currentContextTokens > 1000 ? (currentContextTokens/1000).toFixed(1) + 'k' : currentContextTokens}</span>
                                  <span className="opacity-50 text-[8px] mt-px">/</span>
                                  <span>{currentModelMaxContext >= 1000000 ? (currentModelMaxContext/1000000).toFixed(1) + 'M' : currentModelMaxContext >= 1000 ? (currentModelMaxContext/1000).toFixed(0) + 'K' : currentModelMaxContext}</span>
                                  <span className="opacity-50 ml-0.5">Ctx</span>
                                </div>
                                <div className={cn("w-full h-1 rounded-full overflow-hidden mt-1 shadow-inner", theme === 'light' ? "bg-slate-200/80" : "bg-black/40")}>
                                  <div 
                                    className={cn("h-full transition-all duration-500", (currentContextTokens / currentModelMaxContext) > 0.8 ? "bg-red-500/80" : (currentContextTokens / currentModelMaxContext) > 0.5 ? "bg-amber-500/80" : "bg-emerald-500/80")} 
                                    style={{ width: `${Math.min(100, Math.max(0, (currentContextTokens / currentModelMaxContext) * 100))}%` }} 
                                  />
                                </div>
                              </div>
                            </div>

                            <button type="submit" disabled={isLoading || !input.trim()} className={cn("w-[44px] h-[44px] rounded-2xl flex items-center justify-center transition-all duration-300 shrink-0 group/send ml-2", theme === 'light' ? "bg-slate-900 border border-slate-800 text-white enabled:hover:bg-slate-800 shadow-[0_4px_12px_rgba(0,0,0,0.1)] disabled:opacity-30 disabled:bg-slate-200 disabled:text-slate-400 disabled:border-transparent" : "bg-white text-black enabled:hover:bg-zinc-200 enabled:hover:shadow-[0_0_20px_rgba(255,255,255,0.2)] disabled:opacity-10 disabled:bg-white/10 disabled:text-white/40", "enabled:active:scale-95")}>
                              <Terminal size={18} strokeWidth={2.5} className="group-hover/send:-translate-y-0.5 transition-transform" />
                            </button>
                          </div>
                        </motion.form>
                      )}
                    </AnimatePresence>
                  </div>

                  <AnimatePresence>
                    {isRepoModalOpen && (
                      <motion.div initial={{ opacity: 0, y: 10, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10, scale: 0.95 }} className="absolute bottom-full right-0 mb-4 w-80 bg-[#0f0f12]/95 backdrop-blur-2xl border border-white/10 rounded-2xl shadow-[0_30px_60px_rgba(0,0,0,0.8)] p-5 z-50 overflow-hidden">
                        <div className="absolute inset-0 bg-gradient-to-br from-purple-500/10 to-transparent pointer-events-none" />
                        <div className="flex items-center justify-between mb-4 border-b border-white/5 pb-3">
                          <div className="flex items-center gap-2"><Github size={16} className="text-purple-400" /><span className="text-xs font-bold uppercase tracking-widest text-zinc-300">Repository Sync</span></div>
                          <button onClick={() => setIsRepoModalOpen(false)} className="text-zinc-600 hover:text-zinc-400 transition-colors"><X size={14} /></button>
                        </div>
                        <div className="space-y-4 relative z-10">
                          <div className="bg-black/60 rounded-xl border border-white/5 p-1 focus-within:border-purple-500/30 transition-all">
                            <input type="text" placeholder="https://github.com/owner/repo" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} className="w-full bg-transparent px-4 py-3 text-xs font-mono outline-none text-purple-300 placeholder:text-zinc-700" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddRepo(); } }} autoFocus />
                          </div>
                          <button onClick={handleAddRepo} disabled={isLoading || !repoUrl.trim()} className="w-full py-3 bg-gradient-to-r from-purple-600 to-indigo-700 hover:from-purple-500 hover:to-indigo-600 disabled:opacity-20 text-white rounded-xl text-[10px] font-bold uppercase tracking-widest transition-all shadow-[0_10px_20px_rgba(0,0,0,0.3)] shadow-purple-900/10">{isLoading ? "Establishing Link..." : "Link Repository"}</button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>
          </>
    </>
  );
}
