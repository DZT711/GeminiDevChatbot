import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  useTransparencyLog,
  useThinkingStore,
  summarizeToolActivity,
  type ModelAction,
} from '../utils/transparencyLogger';
import {
  Brain, ChevronDown, ChevronUp, Loader2, CheckCircle2,
  AlertCircle, Clock, X, Github, Search, Database,
  Image, Film, BookOpen, Cpu
} from 'lucide-react';
import { cn } from '../lib/utils';

interface Props {
  theme?: string;
  thinkingContent?: string;
  thoughtDurationSeconds?: number;
  isStreaming?: boolean;
  defaultOpen?: boolean;
  actions?: ModelAction[];
}

// ─── Tool icon mapper ───────────────────────────────────────────────────────
const getToolIcon = (name: string, size = 10) => {
  if (name.includes('github') || name.includes('repo') || name.includes('file') || name.includes('list'))
    return <Github size={size} />;
  if (name.includes('search') || name.includes('google') || name.includes('knowledge'))
    return <Search size={size} />;
  if (name.includes('database') || name.includes('message') || name.includes('query'))
    return <Database size={size} />;
  if (name.includes('image'))
    return <Image size={size} />;
  if (name.includes('video'))
    return <Film size={size} />;
  if (name.includes('propose'))
    return <BookOpen size={size} />;
  return <Cpu size={size} />;
};

// ─── Tool name prettifier ───────────────────────────────────────────────────
const prettifyTool = (description: string): string => {
  const cleaned = description.replace(/^(invoking neural tool:|tool:|executing tool:)\s*/i, '').trim();
  const map: Record<string, string> = {
    analyze_github_repo:    'Analyzing repo',
    read_github_file:       'Reading file',
    read_file:              'Reading file',
    list_files:             'Listing directory',
    generate_image:         'Generating image',
    generate_video:         'Generating video',
    proposeKnowledgeUpdate: 'Proposing memory update',
    queryKnowledgeBase:     'Searching knowledge base',
    query_database_messages:'Querying message history',
    googleSearch:           'Searching the web',
    proposeKnowledge:       'Indexing knowledge',
  };
  return map[cleaned] ?? cleaned.replace(/_/g, ' ');
};

type Tab = 'thoughts' | 'actions';

/**
 * Pure presentation predicate so trivial FAST/AUTO responses without real
 * thinking output or executed tools never display fabricated drawers (R6-05).
 */
export function shouldRenderThinkingDrawer(params: {
  thinkingText: string;
  thoughtDurationSeconds?: number;
  executedToolCount: number;
  isStoreThinking: boolean;
}): boolean {
  const hasRealThoughts = params.thinkingText.trim().length > 0;
  const hasRecordedThoughtDuration =
    typeof params.thoughtDurationSeconds === 'number' && params.thoughtDurationSeconds > 0;
  return hasRealThoughts || hasRecordedThoughtDuration || params.executedToolCount > 0 || params.isStoreThinking;
}

// ─── Main component ─────────────────────────────────────────────────────────
export const ThinkingProcessDrawer: React.FC<Props> = ({
  theme = 'dark',
  thinkingContent,
  thoughtDurationSeconds,
  isStreaming,
  defaultOpen = false,
  actions: propActions,
}) => {
  const loggedActions = useTransparencyLog();
  const allActions = propActions !== undefined ? propActions : loggedActions;
  const { text: storeThinkingText, isThinking: storeIsThinking } = useThinkingStore();

  // Truthful thinking state: ONLY true when the model actually emitted thinking events
  // or explicit non-empty thinking content is currently streaming.
  const thinkingText = thinkingContent !== undefined ? thinkingContent : storeThinkingText;
  const hasRealThinkingText = thinkingText.trim().length > 0;
  const isThinking = isStreaming === true ? (storeIsThinking || hasRealThinkingText) : storeIsThinking;

  const toolSummary = summarizeToolActivity(allActions);
  const executedTools = toolSummary.toolActions;
  const hasActiveTools = toolSummary.activeToolCount > 0;
  const hasThoughts = hasRealThinkingText || (typeof thoughtDurationSeconds === 'number' && thoughtDurationSeconds > 0);
  const isAnyActive = isThinking || hasActiveTools;

  const [isMinimized, setIsMinimized] = useState(!defaultOpen && !isThinking);
  const [closed, setClosed] = useState(false);
  const [tab, setTab] = useState<Tab>(hasThoughts || isThinking ? 'thoughts' : 'actions');
  const [sessionStartTime, setSessionStartTime] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(thoughtDurationSeconds || 0);
  const thoughtsRef = useRef<HTMLDivElement>(null);
  const prevIsThinking = useRef(false);

  useEffect(() => {
    if (thoughtDurationSeconds) {
      setElapsed(thoughtDurationSeconds);
    }
  }, [thoughtDurationSeconds]);

  // ── Lifecycle: auto-open / auto-collapse ──
  useEffect(() => {
    if (isThinking && !prevIsThinking.current) {
      setClosed(false);
      setIsMinimized(false);
      setTab('thoughts');
      setSessionStartTime(Date.now());
    } else if (!isThinking && prevIsThinking.current && hasRealThinkingText) {
      setIsMinimized(true);
    }
    prevIsThinking.current = isThinking;
  }, [isThinking, hasRealThinkingText]);

  useEffect(() => {
    if (hasActiveTools && !isThinking) {
      setClosed(false);
      setIsMinimized(false);
      setTab('actions');
    }
  }, [hasActiveTools, isThinking]);

  // ── Timer ──
  useEffect(() => {
    if (!isAnyActive && sessionStartTime) {
      const t = setTimeout(() => setSessionStartTime(null), 4000);
      return () => clearTimeout(t);
    }
  }, [isAnyActive, sessionStartTime]);

  useEffect(() => {
    if (isAnyActive && sessionStartTime) {
      const id = setInterval(() =>
        setElapsed(Math.floor((Date.now() - sessionStartTime) / 1000)), 1000);
      return () => clearInterval(id);
    }
  }, [isAnyActive, sessionStartTime]);

  // ── Auto-scroll thoughts ──
  useEffect(() => {
    if (tab === 'thoughts' && thoughtsRef.current && isThinking)
      thoughtsRef.current.scrollTop = thoughtsRef.current.scrollHeight;
  }, [thinkingText, tab, isThinking]);

  const shouldRender = shouldRenderThinkingDrawer({
    thinkingText,
    thoughtDurationSeconds,
    executedToolCount: executedTools.length,
    isStoreThinking: isThinking,
  });

  if (closed || !shouldRender) return null;

  const isLight = theme === 'light';
  const hasModelThinking = hasThoughts || isThinking;

  // When there is NO real thinking content/duration, show ONLY actual executed tools in a compact strip.
  if (!hasModelThinking) {
    return <CompactActivityStrip actions={executedTools} theme={theme} />;
  }

  return (
    <motion.div
      data-testid="thinking-process-drawer"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      className={cn(
        'w-full rounded-xl border overflow-hidden mt-3 mb-3 max-w-3xl mx-auto select-none',
        'shadow-[0_0_0_1px_rgba(255,255,255,0.04),0_4px_24px_rgba(0,0,0,0.4)]',
        isLight
          ? 'bg-slate-50/90 border-slate-200 backdrop-blur-sm'
          : 'bg-[#0a0a0f]/90 border-zinc-800/70 backdrop-blur-sm'
      )}
    >
      {/* Header */}
      <div
        className={cn(
          'px-4 py-2.5 flex items-center justify-between cursor-pointer select-none transition-colors',
          isLight ? 'hover:bg-slate-100/80' : 'hover:bg-white/[0.03]'
        )}
        onClick={() => setIsMinimized((prev) => !prev)}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {isThinking ? (
            <motion.div
              animate={{ scale: [1, 1.18, 1] }}
              transition={{ repeat: Infinity, duration: 1.4, ease: 'easeInOut' }}
            >
              <Brain size={14} className="text-violet-400 shrink-0" />
            </motion.div>
          ) : hasActiveTools ? (
            <Loader2 size={14} className="animate-spin text-amber-400 shrink-0" />
          ) : (
            <Brain size={14} className="text-zinc-500 shrink-0" />
          )}

          <span className={cn(
            'text-[10px] font-mono uppercase tracking-[0.15em] font-bold truncate',
            isLight ? 'text-slate-600' : 'text-zinc-400'
          )}>
            {isThinking
              ? (elapsed > 0 ? `Thinking (${elapsed}s)…` : 'Thinking…')
              : elapsed > 0
              ? `Thought for ${elapsed}s`
              : 'Thought Summary'}
          </span>

          {sessionStartTime && (
            <span className={cn(
              'text-[9px] font-mono flex items-center gap-1 px-1.5 py-0.5 rounded shrink-0',
              isLight ? 'bg-slate-200 text-slate-500' : 'bg-white/[0.05] text-zinc-600'
            )}>
              <Clock size={9} /> {elapsed}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasModelThinking && (
            <TabPill
              active={tab === 'thoughts'}
              onClick={(e) => {
                e.stopPropagation();
                if (isMinimized) {
                  setIsMinimized(false);
                  setTab('thoughts');
                } else if (tab === 'thoughts') {
                  setIsMinimized(true);
                } else {
                  setTab('thoughts');
                }
              }}
              icon={<Brain size={9} />}
              label="Reasoning"
              pulse={isThinking}
              theme={theme}
            />
          )}
          {/* R6-05: Only display Tools (N) when actual tool executions occurred. */}
          {executedTools.length > 0 && (
            <TabPill
              active={tab === 'actions'}
              onClick={(e) => {
                e.stopPropagation();
                if (isMinimized) {
                  setIsMinimized(false);
                  setTab('actions');
                } else if (tab === 'actions') {
                  setIsMinimized(true);
                } else {
                  setTab('actions');
                }
              }}
              icon={<Cpu size={9} />}
              label={`Tools (${executedTools.length})`}
              pulse={hasActiveTools}
              theme={theme}
            />
          )}

          <span className={cn(
            'text-[10px] font-mono select-none px-1 cursor-pointer hidden xs:inline',
            isLight ? 'text-slate-400 hover:text-slate-600' : 'text-zinc-500 hover:text-zinc-300'
          )}>
            {isMinimized ? 'inspect' : 'hide'}
          </span>

          {!isAnyActive && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setClosed(true);
              }}
              className={cn(
                'p-1 rounded transition-colors ml-0.5 cursor-pointer',
                isLight ? 'text-slate-400 hover:text-red-500 hover:bg-red-50'
                         : 'text-zinc-600 hover:text-red-400 hover:bg-red-500/10'
              )}
              title="Dismiss"
            >
              <X size={12} />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsMinimized((prev) => !prev);
            }}
            className={cn(
              'p-1 rounded ml-0.5 transition-colors cursor-pointer',
              isLight ? 'text-slate-400 hover:text-slate-600 hover:bg-slate-200/50' : 'text-zinc-500 hover:text-zinc-300 hover:bg-white/5'
            )}
            title={isMinimized ? 'Expand reasoning' : 'Collapse reasoning'}
          >
            {isMinimized ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        </div>
      </div>

      {/* Body */}
      <AnimatePresence>
        {!isMinimized && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={cn('border-t select-text', isLight ? 'border-slate-200' : 'border-zinc-800/60')}
          >
            {/* Reasoning tab — strictly never fabricates placeholder monologue text */}
            {tab === 'thoughts' && hasModelThinking && (
              <div ref={thoughtsRef} className="p-3 max-h-72 overflow-y-auto custom-scrollbar">
                <div className={cn(
                  'font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words p-3 rounded-lg border',
                  isLight ? 'bg-violet-50/60 border-violet-100 text-violet-900'
                           : 'bg-violet-950/20 border-violet-900/30 text-zinc-300'
                )}>
                  {hasRealThinkingText
                    ? thinkingText
                    : (typeof thoughtDurationSeconds === 'number' && thoughtDurationSeconds > 0
                        ? `Provider reported ${thoughtDurationSeconds}s of reasoning (raw reasoning text is not persisted).`
                        : '')}
                  {isThinking && hasRealThinkingText && (
                    <motion.span className="inline-block w-1.5 h-3 bg-violet-400 ml-0.5 align-middle rounded-sm"
                      animate={{ opacity: [1, 0] }} transition={{ repeat: Infinity, duration: 0.7 }} />
                  )}
                </div>
              </div>
            )}

            {/* Executed tools tab */}
            {tab === 'actions' && executedTools.length > 0 && (
              <div className="p-3 max-h-60 overflow-y-auto custom-scrollbar flex flex-col gap-1.5">
                {executedTools.slice(0, 10).map(action => (
                  <ActionRow key={action.id} action={action} theme={theme} />
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};

/* ══════════════════════════════════════════════════════════════════════════════
   COMPACT ACTIVITY STRIP
   Renders ONLY actual executed tool actions (never routing/init/status logs).
══════════════════════════════════════════════════════════════════════════════ */
const CompactActivityStrip: React.FC<{ actions: ModelAction[]; theme?: string }> = ({
  actions, theme = 'dark'
}) => {
  const isLight = theme === 'light';
  const [visible, setVisible] = useState(true);

  const hasActive = actions.some(a => a.status === 'active' || a.status === 'pending');

  useEffect(() => {
    if (!hasActive && actions.length > 0) {
      const t = setTimeout(() => setVisible(false), 3000);
      return () => clearTimeout(t);
    }
    if (hasActive) setVisible(true);
  }, [hasActive, actions.length]);

  useEffect(() => {
    if (actions.length > 0) setVisible(true);
  }, [actions.length]);

  if (!visible || actions.length === 0) return null;

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          data-testid="compact-tool-activity-strip"
          initial={{ opacity: 0, y: -4, height: 0 }}
          animate={{ opacity: 1, y: 0, height: 'auto' }}
          exit={{ opacity: 0, y: -4, height: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className="mt-2 mb-2 max-w-3xl mx-auto overflow-hidden flex justify-center"
        >
          <div className="flex flex-wrap gap-1.5 max-w-full">
            {actions.slice(0, 5).map((action, i) => {
              const isAct = action.status === 'active' || action.status === 'pending';
              const isFail = action.status === 'failed';
              const label = prettifyTool(action.description);
              const icon = getToolIcon(action.description.toLowerCase());
              const hint = (() => {
                const a = action.metadata?.args;
                if (!a) return '';
                const v = a.path || a.query || a.repoUrl || a.prompt;
                if (!v) return '';
                const s = String(v);
                return ' · ' + (s.length > 30 ? s.slice(0, 30) + '…' : s);
              })();

              return (
                <motion.div
                  key={action.id}
                  initial={{ opacity: 0, scale: 0.92 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.15, delay: i * 0.03 }}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full',
                    'text-[10px] font-mono border select-none max-w-full overflow-hidden',
                    isAct
                      ? isLight
                        ? 'bg-amber-50 border-amber-200 text-amber-700'
                        : 'bg-amber-950/30 border-amber-700/40 text-amber-300'
                      : isFail
                      ? isLight
                        ? 'bg-red-50 border-red-200 text-red-600'
                        : 'bg-red-950/20 border-red-800/40 text-red-400'
                      : isLight
                        ? 'bg-zinc-100 border-zinc-200 text-zinc-500'
                        : 'bg-zinc-900/60 border-zinc-700/50 text-zinc-500'
                  )}
                >
                  {isAct ? (
                    <motion.span
                      className={cn('w-1.5 h-1.5 rounded-full shrink-0',
                        isLight ? 'bg-amber-500' : 'bg-amber-400')}
                      animate={{ opacity: [1, 0.3, 1] }}
                      transition={{ repeat: Infinity, duration: 0.9 }}
                    />
                  ) : isFail ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                  ) : (
                    <span className={cn('w-1.5 h-1.5 rounded-full shrink-0',
                      isLight ? 'bg-zinc-400' : 'bg-zinc-600')} />
                  )}

                  <span className={cn('shrink-0',
                    isAct
                      ? isLight ? 'text-amber-600' : 'text-amber-400'
                      : isLight ? 'text-zinc-400' : 'text-zinc-600'
                  )}>
                    {icon}
                  </span>

                  <span className="truncate">
                    {label}
                    {hint && (
                      <span className={cn('opacity-60', isAct ? '' : 'opacity-40')}>
                        {hint}
                      </span>
                    )}
                  </span>

                  {action.durationMs && !isAct && (
                    <span className={cn('opacity-40 ml-0.5 shrink-0',
                      isLight ? 'text-zinc-400' : 'text-zinc-600')}>
                      {action.durationMs}ms
                    </span>
                  )}
                </motion.div>
              );
            })}

            {actions.length > 5 && (
              <span className={cn(
                'inline-flex items-center px-2 py-1 rounded-full text-[10px] font-mono border',
                isLight ? 'bg-zinc-100 border-zinc-200 text-zinc-400'
                         : 'bg-zinc-900/40 border-zinc-700/40 text-zinc-600'
              )}>
                +{actions.length - 5} more
              </span>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/* ── Shared sub-components ─────────────────────────────────────────────────── */

const ActionRow: React.FC<{ action: ModelAction; theme?: string }> = ({ action, theme = 'dark' }) => {
  const isLight = theme === 'light';
  const isActive = action.status === 'active' || action.status === 'pending';
  const isFailed = action.status === 'failed';

  return (
    <div className={cn(
      'flex flex-col gap-1 p-2 rounded-lg border text-[10px]',
      isLight ? 'bg-white border-slate-200' : 'bg-black/30 border-white/[0.06]'
    )}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <div className="mt-0.5 shrink-0">
            {isActive ? <Loader2 size={11} className="animate-spin text-amber-400" />
             : isFailed ? <AlertCircle size={11} className="text-red-500" />
             : <CheckCircle2 size={11} className="text-emerald-500" />}
          </div>
          <div>
            <p className={cn('font-mono', isLight ? 'text-slate-700' : 'text-zinc-300')}>
              {prettifyTool(action.description)}
            </p>
            <p className={cn('text-[8px] uppercase tracking-widest font-bold mt-0.5',
              isLight ? 'text-slate-400' : 'text-zinc-600')}>
              {action.category}
            </p>
          </div>
        </div>
        {action.durationMs && (
          <span className={cn('text-[9px] font-mono shrink-0', isLight ? 'text-slate-400' : 'text-zinc-600')}>
            {action.durationMs}ms
          </span>
        )}
      </div>

      {action.metadata?.rationale && (
        <p className={cn('ml-5 text-[9px] font-mono italic border-l-2 pl-2 py-0.5 leading-snug',
          isLight ? 'border-slate-300 text-slate-500' : 'border-zinc-700 text-zinc-500')}>
          {action.metadata.rationale.length > 180
            ? action.metadata.rationale.slice(0, 180) + '…'
            : action.metadata.rationale}
        </p>
      )}

      {action.outputPayload && action.status === 'completed' && (
        <div className={cn('ml-5 text-[9px] font-mono truncate',
          isLight ? 'text-emerald-600' : 'text-emerald-500/70')}>
          ➜ {JSON.stringify(
            Object.fromEntries(
              Object.entries(action.outputPayload)
                .filter(([k]) => k !== 'intent' && k !== 'rationale')
            )
          ).slice(0, 120)}
        </div>
      )}
    </div>
  );
};

const TabPill: React.FC<{
  active: boolean;
  onClick: (e: React.MouseEvent) => void;
  icon: React.ReactNode;
  label: string;
  pulse?: boolean;
  theme?: string;
}> = ({ active, onClick, icon, label, pulse = false, theme = 'dark' }) => {
  const isLight = theme === 'light';
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-mono uppercase tracking-widest font-bold transition-all cursor-pointer',
        active
          ? isLight
            ? 'bg-violet-100 text-violet-700 border border-violet-200'
            : 'bg-violet-900/30 text-violet-300 border border-violet-800/50'
          : isLight
            ? 'text-slate-400 hover:text-slate-600 hover:bg-slate-200/50'
            : 'text-zinc-600 hover:text-zinc-400 hover:bg-white/[0.05]'
      )}
    >
      {pulse && active ? (
        <motion.span animate={{ opacity: [1, 0.3, 1] }} transition={{ repeat: Infinity, duration: 1 }}>
          {icon}
        </motion.span>
      ) : icon}
      {label}
    </button>
  );
};

export default ThinkingProcessDrawer;
