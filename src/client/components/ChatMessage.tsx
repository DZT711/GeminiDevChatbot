import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { preprocessMath, katexOptions, useMathRendering } from '@/lib/mathUtils';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { motion, AnimatePresence } from 'motion/react';
import { User, Bot, Terminal, Pencil, Check, X, FileText, Link as LinkIcon, Copy, History, RotateCcw, RefreshCw, ChevronDown, ChevronUp, Eye, AlertTriangle, ThumbsUp, ThumbsDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Attachment } from '@/services/chatSessionManager';
import { splitMarkdownBlocks } from '../../shared/progressiveMarkdown';
import {
  INTERRUPTED_BEFORE_TEXT_MESSAGE,
  STOPPED_BEFORE_TEXT_MESSAGE,
  stripInternalMetaAttachments,
  type GenerationPhase,
  type StoppedReason,
} from '../../shared/streamingProtocol';

import { CodePreview } from './CodePreview';
import { ThinkingProcessDrawer } from './ThinkingProcessDrawer';
import { PlanningResultCard } from './planning/PlanningResultCard';
import { AgentChatSkeleton } from './AgentChatSkeleton';
import { reportAssistantDomCommit } from '@/services/latencyDiagnostics';

const FilePreview = ({ attachment }: { attachment: Attachment }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  if (!attachment.content) return null;

  const isText = (attachment.type?.includes('text') || 
                 attachment.type?.includes('javascript') || 
                 attachment.type?.includes('typescript') || 
                 attachment.type?.includes('json') ||
                 attachment.type?.includes('markdown') ||
                 attachment.type === 'code' ||
                 attachment.type === 'repo');

  const isVideo = attachment.type?.includes('video');
  const isImage = attachment.type?.includes('image');

  if (!isText && !isVideo && !isImage) return null;

  return (
    <div className="w-full mt-2 border border-zinc-800/50 rounded-xl overflow-hidden bg-zinc-950/20">
      <button 
        onClick={() => setIsExpanded(!isExpanded)}
        className="w-full flex items-center justify-between px-3 py-2 text-[10px] font-mono text-zinc-500 hover:bg-zinc-800/20 transition-all border-b border-zinc-800/30"
      >
        <div className="flex items-center gap-2">
          {isVideo ? <Bot size={12} className="text-amber-500" /> : 
           isImage ? <Bot size={12} className="text-pink-500" /> : 
           <Eye size={12} className="text-cyan-500" />}
          <span className="uppercase tracking-widest font-bold">{attachment.name}</span>
          <span className="text-[8px] text-zinc-700">({attachment.type})</span>
        </div>
        {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
      </button>
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="p-3 bg-[#0d0d0f]">
              {isVideo ? (
                <video 
                  src={attachment.content} 
                  controls 
                  className="w-full h-auto aspect-video rounded-lg"
                />
              ) : isImage ? (
                <img 
                  src={attachment.content} 
                  alt={attachment.name} 
                  className="w-full h-auto max-h-[500px] object-contain rounded-lg shadow-2xl"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <pre className="text-[11px] font-mono leading-relaxed text-zinc-400 overflow-x-auto custom-scrollbar max-h-64">
                  {attachment.content}
                </pre>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

const PLAIN_PROSE_MARKDOWN_DELIM = /[`*_$\[\]<>|#\\\n]/;

/**
 * Renders plain streaming prose with bounded O(1) DOM nodes:
 * settled text stays static without re-animating, while only the latest
 * appended delta receives a short opacity-only fade-in.
 */
function StreamTailBlock({
  tailBlock,
  remarkPlugins,
  rehypePlugins,
  components,
}: {
  tailBlock: string;
  remarkPlugins: any[];
  rehypePlugins: any[];
  components: any;
}) {
  const prevTailRef = React.useRef('');
  const seqRef = React.useRef(0);
  const deltaRef = React.useRef({ settled: tailBlock, delta: '', seq: 0 });

  const isPlainProse = tailBlock.length > 0 && !PLAIN_PROSE_MARKDOWN_DELIM.test(tailBlock);

  if (isPlainProse && tailBlock !== prevTailRef.current) {
    const prev = prevTailRef.current;
    if (prev.length > 0 && tailBlock.startsWith(prev)) {
      seqRef.current += 1;
      deltaRef.current = {
        settled: prev,
        delta: tailBlock.slice(prev.length),
        seq: seqRef.current,
      };
    } else {
      deltaRef.current = {
        settled: tailBlock,
        delta: '',
        seq: seqRef.current,
      };
    }
    prevTailRef.current = tailBlock;
  } else if (!isPlainProse) {
    prevTailRef.current = tailBlock;
    deltaRef.current = { settled: tailBlock, delta: '', seq: seqRef.current };
  }

  if (isPlainProse) {
    const { settled, delta, seq } = deltaRef.current;
    return (
      <div
        className="mb-4 last:mb-0 leading-relaxed whitespace-pre-wrap"
        data-testid="stream-tail-prose"
      >
        <span>{settled}</span>
        {delta && (
          <span
            key={`delta-${seq}`}
            className="stream-reveal-delta"
            data-testid="stream-reveal-delta"
          >
            {delta}
          </span>
        )}
        <span className="select-none" aria-hidden="true"> ▍</span>
      </div>
    );
  }

  return (
    <div className="stream-reveal-structured" data-testid="stream-tail-structured">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {preprocessMath(tailBlock + ' ▍')}
      </ReactMarkdown>
    </div>
  );
}

const StableMarkdownBlock = React.memo(function StableMarkdownBlock({
  block,
  remarkPlugins,
  rehypePlugins,
  components,
}: {
  block: string;
  remarkPlugins: any[];
  rehypePlugins: any[];
  components: any;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {preprocessMath(block)}
    </ReactMarkdown>
  );
});

interface ChatMessageProps {
  role: 'user' | 'model';
  content: string;
  theme?: string;
  modelName?: string;
  isFallback?: boolean;
  imageUrl?: string;
  videoUrl?: string;
  onEdit?: (newContent: string) => void;
  onRevert?: (version: string) => void;
  onRetry?: () => void;
  onRegenerate?: () => void;
  attachments?: Attachment[];
  history?: string[];
  isLatest?: boolean;
  isLoading?: boolean;
  userName?: string;
  userAvatarUrl?: string;
  id?: string;
  rating?: number;
  onRate?: (rating: number) => void;
  thinkingContent?: string;
  thoughtDurationSeconds?: number;
  stopped?: boolean;
  stoppedReason?: StoppedReason;
  error?: string;
  errorStatus?: number;
  generationPhase?: GenerationPhase;
  sessionId?: string;
  generationId?: string;
}

export const ChatMessage: React.FC<ChatMessageProps> = ({
  role,
  content,
  theme = 'midnight',
  modelName,
  isFallback,
  imageUrl,
  videoUrl,
  onEdit,
  onRevert,
  onRetry,
  onRegenerate,
  attachments,
  history = [],
  isLatest = false,
  isLoading = false,
  userName,
  userAvatarUrl,
  id,
  rating = 0,
  onRate,
  thinkingContent,
  thoughtDurationSeconds,
  stopped = false,
  stoppedReason,
  error,
  errorStatus,
  generationPhase,
  sessionId,
  generationId,
}) => {
  const isUser = role === 'user';
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(content);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [msgCopied, setMsgCopied] = useState(false);
  const [isMathEnabled] = useMathRendering();

  const activeRemarkPlugins = React.useMemo(() => (isMathEnabled ? [remarkGfm, remarkMath] : [remarkGfm]), [isMathEnabled]);
  const activeRehypePlugins = React.useMemo(() => (isMathEnabled ? [[rehypeKatex, katexOptions]] : []), [isMathEnabled]);
  const displayedContent = content;
  const visibleAttachments = React.useMemo(
    () => stripInternalMetaAttachments<Attachment>(attachments),
    [attachments]
  );

  React.useEffect(() => {
    setEditValue(content);
  }, [content]);

  React.useEffect(() => {
    if (isUser || !generationId) return;
    if (!content || content.trim().length === 0) return;
    reportAssistantDomCommit({
      generationId,
      sessionId,
      assistantMessageId: id,
      textLength: content.length,
    });
  }, [isUser, generationId, sessionId, id, content]);

  const splitBlocks = React.useMemo(
    () => splitMarkdownBlocks(displayedContent),
    [displayedContent]
  );

  const handleCopyMessage = () => {
    navigator.clipboard.writeText(content);
    setMsgCopied(true);
    setTimeout(() => setMsgCopied(false), 2000);
  };

  const hasContent = Boolean(content && content.trim());
  const hasMedia = Boolean(imageUrl || videoUrl || visibleAttachments.length > 0);
  const isStoppedOrError = stopped || Boolean(error);

  // Never drop stopped or errored assistant messages even when empty before first visible text
  if (!isUser && !hasContent && !hasMedia && !isStoppedOrError && !(isLoading && isLatest)) {
    return null;
  }

  const effectiveDisplayText = !isUser && stopped && !hasContent
    ? (stoppedReason === 'interrupted' ? INTERRUPTED_BEFORE_TEXT_MESSAGE : STOPPED_BEFORE_TEXT_MESSAGE)
    : displayedContent;

  const phaseLabel =
    generationPhase === 'connecting'
      ? 'Connecting...'
      : generationPhase === 'waiting'
      ? 'Waiting for first token...'
      : generationPhase === 'thinking'
      ? 'Thinking...'
      : generationPhase === 'tool'
      ? 'Running tool...'
      : generationPhase === 'transport_complete' || generationPhase === 'draining'
      ? 'Finishing response...'
      : generationPhase === 'stopping'
      ? 'Stopping...'
      : generationPhase === 'interrupted'
      ? 'Connection interrupted'
      : generationPhase === 'failed'
      ? 'Response failed'
      : 'Generating...';

  const handleSave = () => {
    if (editValue.trim()) {
      onEdit?.(editValue);
    }
    setIsEditing(false);
  };

  const getThemeClasses = () => {
    switch(theme) {
      case 'cyberpunk':
        return {
          card: !isUser ? "bg-[#080808] border-[#00ffcc]/30 shadow-[#00ffcc]/5" : "",
          avatar: isUser ? "border-[#00ffcc]/20 bg-[#00ffcc]/5 text-[#00ffcc]" : "border-[#00ffcc] bg-[#00ffcc]/10 text-[#00ffcc]",
          text: !isUser ? "text-[#00ffcc]/90" : "text-[#00ffcc]/70",
          modelTag: "bg-[#00ffcc]/10 text-[#00ffcc] border-[#00ffcc]/20"
        };
      case 'monochrome':
        return {
          card: !isUser ? "bg-[#181818] border-zinc-700 shadow-none" : "",
          avatar: isUser ? "border-zinc-800 bg-zinc-900 text-zinc-500" : "border-white bg-white text-black",
          text: !isUser ? "text-zinc-200" : "text-zinc-500",
          modelTag: "bg-zinc-800 text-zinc-400 border-zinc-700"
        };
      case 'light':
        return {
          card: !isUser ? "bg-white border-slate-200 shadow-sm" : "",
          avatar: isUser ? "border-slate-200 bg-slate-100 text-slate-500" : "border-cyan-200 bg-cyan-50 text-cyan-600",
          text: !isUser ? "text-slate-700" : "text-slate-500",
          modelTag: "bg-cyan-100 text-cyan-700 border-cyan-200"
        };
      default:
        return {
          card: !isUser ? "bg-surface-card border-border-dim shadow-xl" : "",
          avatar: isUser ? "border-zinc-800 bg-[#0a0a0c] text-zinc-500" : "border-cyan-700/50 bg-cyan-900/30 text-cyan-400 shadow-[0_0_15px_rgba(6,182,212,0.15)]",
          text: !isUser ? "text-zinc-200" : "text-zinc-400",
          modelTag: "bg-cyan-950/30 text-cyan-500/60 border-cyan-900/30"
        };
    }
  };

  const handleEditClick = () => {
    setEditValue(content);
    setIsEditing(true);
  };

  const themeClasses = getThemeClasses();

  const markdownComponents = React.useMemo(() => ({
    p: ({ children }: any) => <div className="mb-4 last:mb-0 leading-relaxed">{children}</div>,
    ul: ({ children }: any) => <ul className="list-disc pl-6 mb-4 space-y-1">{children}</ul>,
    ol: ({ children, start }: any) => (
      <ol
        start={typeof start === 'number' && Number.isFinite(start) ? start : undefined}
        className="list-decimal pl-6 mb-4 space-y-1"
      >
        {children}
      </ol>
    ),
    li: ({ children }: any) => <li className="text-zinc-300 leading-relaxed mb-1">{children}</li>,
    h1: ({ children }: any) => <h1 className="text-2xl font-bold mb-6 mt-8 text-white border-b border-zinc-800 pb-3">{children}</h1>,
    h2: ({ children }: any) => <h2 className="text-xl font-bold mb-4 mt-6 text-zinc-100">{children}</h2>,
    h3: ({ children }: any) => <h3 className="text-lg font-bold mb-3 mt-5 text-zinc-200">{children}</h3>,
    blockquote: ({ children }: any) => <blockquote className="border-l-4 border-cyan-500/50 bg-cyan-500/5 px-5 py-3 italic text-zinc-400 my-6 rounded-r-xl shadow-sm">{children}</blockquote>,
    table: ({ children }: any) => (
      <div className="my-6 overflow-x-auto rounded-xl border border-zinc-800/50">
        <table className="w-full text-sm text-left border-collapse">{children}</table>
      </div>
    ),
    thead: ({ children }: any) => <thead className="bg-zinc-900/80 text-zinc-400 font-mono text-[10px] uppercase tracking-wider border-b border-zinc-800">{children}</thead>,
    th: ({ children }: any) => <th className="px-4 py-3 font-bold">{children}</th>,
    td: ({ children }: any) => <td className="px-4 py-3 border-t border-zinc-800/50 text-zinc-300">{children}</td>,
    a: ({ href, children }: any) => (
      <a 
        href={href} 
        target="_blank" 
        rel="noopener noreferrer" 
        className="text-cyan-400 hover:text-cyan-300 underline underline-offset-4 decoration-cyan-500/30 hover:decoration-cyan-500 transition-all font-medium"
      >
        {children}
      </a>
    ),
    pre: ({ children }: any) => {
      let codeString = '';
      let language = 'text';
      let meta = '';
      let childProps: any = null;

      if (React.isValidElement(children)) {
        childProps = children.props as any;
        if (typeof childProps.children === 'string') {
          codeString = childProps.children;
        } else if (Array.isArray(childProps.children)) {
          codeString = childProps.children.join('');
        }
        
        const className = childProps.className || '';
        const match = /language-(\w+)/.exec(className);
        if (match) {
          language = match[1];
        }

        meta = childProps.node?.data?.meta || typeof childProps.meta === 'string' ? childProps.meta : '';
      }

      codeString = codeString.replace(/\n$/, '');

      const isPlanningBlock =
        language === 'planning-result' ||
        language === 'planning' ||
        meta.includes('planning-result') ||
        (childProps?.className && String(childProps.className).includes('planning-result')) ||
        (codeString.includes('"stagesPassed"') && codeString.includes('"topologicalOrder"')) ||
        (codeString.includes('"goal"') && codeString.includes('"taskCount"') && codeString.includes('"stepCount"'));

      if (isPlanningBlock) {
        try {
          const parsed = JSON.parse(codeString);
          if (parsed && (parsed.goal || parsed.plan || parsed.status === 'success')) {
            return <PlanningResultCard result={parsed} theme={theme} />;
          }
        } catch {
          // fall through if not valid JSON
        }
      }

      if (language === 'ansi') {
        return (
          <div className="my-6 rounded-xl overflow-hidden border border-zinc-800/60 shadow-2xl bg-[#0a0a0c] font-sans">
            <div className="bg-zinc-900/80 px-4 py-2.5 flex items-center justify-between border-b border-zinc-800/50">
               <div className="flex items-center gap-2">
                 <div className="flex gap-1.5">
                   <div className="w-2.5 h-2.5 rounded-full bg-rose-500/80"></div>
                   <div className="w-2.5 h-2.5 rounded-full bg-amber-500/80"></div>
                   <div className="w-2.5 h-2.5 rounded-full bg-emerald-500/80"></div>
                 </div>
                 <div className="h-3 w-px bg-zinc-800 mx-2"></div>
                 <Terminal size={12} className="text-zinc-500" />
                 <span className="text-[10px] font-mono font-bold text-zinc-400 uppercase tracking-widest ml-1">
                   Sandbox Environment
                 </span>
               </div>
               <span className="text-[9px] font-mono text-emerald-500/80 uppercase tracking-widest">
                 Connected
               </span>
            </div>
            <div className="p-5 overflow-x-auto text-[13px] font-mono text-zinc-300 whitespace-pre-wrap max-h-[400px] custom-scrollbar leading-relaxed">
               {codeString || "Process exited with code 0 (success)"}
            </div>
          </div>
        );
      }

      // Use CodePreview for actual code languages, or multi-line text, or long text, or ansi terminal output
      if (codeString && (language !== 'text' || codeString.includes('\n') || codeString.length > 60)) {
        const defaultShowPreview = typeof meta === 'string' && meta.includes('preview');
        return <CodePreview code={codeString} language={language} isLatest={isLatest} defaultShowPreview={defaultShowPreview} />;
      }
      
      // Fallback for short, single-line text blocks that the model mistakenly outputted with triple backticks
      return (
        <div className="px-3 py-2 bg-zinc-900/80 rounded-lg border border-zinc-800/80 my-3 overflow-x-auto text-[13px] text-zinc-300 font-mono inline-flex w-fit max-w-full shadow-sm">
          {codeString || children}
        </div>
      );
    },
    code: ({ node, className, children, ...props }: any) => {
      return (
        <code className={cn(
          "px-1.5 py-0.5 rounded font-mono text-[0.85em] font-medium mx-0.5 shadow-sm", 
          theme === 'light' ? "bg-slate-100 text-slate-800 border border-slate-200" : "bg-[#1e1e24] text-cyan-300 border border-zinc-800/80",
          className
        )} {...props}>
          {children}
        </code>
      );
    }
  }), [theme]);

  return (
    <div className={cn(
      "flex w-full gap-4 p-8 transition-all animate-in fade-in slide-in-from-bottom-2 group",
      isUser ? "bg-transparent" : "bg-transparent"
    )}>
      <div className="flex-shrink-0">
        {isUser && userAvatarUrl ? (
          <img src={userAvatarUrl} alt="Avatar" className="w-8 h-8 rounded shrink-0 object-cover border border-zinc-700 shadow-sm" />
        ) : (
          <div className={cn(
            "w-8 h-8 rounded border flex items-center justify-center transition-all shadow-sm shrink-0",
            themeClasses.avatar
          )}>
            <span className="text-[10px] font-bold uppercase tracking-tighter">
              {isUser ? (userName ? userName.substring(0, 2) : "USR") : "GG"}
            </span>
          </div>
        )}
      </div>
      
      <div className={cn(
        "flex-1 min-w-0 relative",
        themeClasses.card,
        !isUser && "p-5 rounded-2xl"
      )}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            {!isUser && (
              <span className={cn("text-[10px] font-mono font-bold tracking-widest uppercase", theme === 'cyberpunk' ? "text-[#00ffcc]" : "text-cyan-500/80")}>
                DevGenie
              </span>
            )}
            {isUser && (
              <span className="text-[10px] font-mono font-bold tracking-widest uppercase text-zinc-500">
                {userName || "Neural Probe"}
              </span>
            )}
            {modelName && (
              <span className={cn(
                "text-[9px] px-2 py-0.5 rounded border font-mono font-bold tracking-wider flex items-center gap-1.5 transition-colors duration-300", 
                isFallback
                  ? (theme === 'light' ? "bg-amber-100 text-amber-800 border-amber-300 shadow-sm" : "bg-amber-950/50 text-amber-400 border-amber-700/60 shadow-[0_2px_10px_rgba(245,158,11,0.15)]")
                  : theme === 'cyberpunk' ? "bg-[#00ffcc]/20 text-[#00ffcc] border-[#00ffcc]/40 shadow-[0_0_10px_rgba(0,255,204,0.1)]" :
                    theme === 'monochrome' ? "bg-white text-black border-white" :
                    "bg-cyan-950/40 text-cyan-400 border-cyan-800/50 shadow-[0_4px_12px_rgba(6,182,212,0.1)]"
              )}>
                {isFallback && <AlertTriangle size={11} className="animate-pulse text-amber-400 shrink-0" />}
                <span>NODE: {modelName.toUpperCase()}</span>
                {isFallback && (
                  <span className="text-[8px] px-1 py-0.2 rounded bg-amber-500/20 text-amber-300 font-mono font-bold uppercase tracking-normal ml-0.5">
                    FALLBACK
                  </span>
                )}
              </span>
            )}
            {!isUser && stopped && (
              <span
                className={cn(
                  "text-[8px] px-1.5 py-0.5 rounded border font-mono font-bold uppercase tracking-wider",
                  theme === 'light'
                    ? "bg-amber-100 text-amber-800 border-amber-300"
                    : "bg-zinc-900 text-zinc-400 border-zinc-700"
                )}
                data-testid="message-stopped-badge"
              >
                {stoppedReason === 'interrupted' ? 'INTERRUPTED' : 'STOPPED'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 opacity-60 sm:opacity-30 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            {!isEditing && (
              <button 
                type="button"
                onClick={handleCopyMessage}
                className={cn(
                  "p-1.5 rounded-lg transition-all",
                  msgCopied ? "text-green-500 bg-green-500/10" : "text-zinc-500 hover:text-cyan-400 hover:bg-zinc-800"
                )}
                title="Copy Message"
                aria-label="Copy message"
              >
                {msgCopied ? <Check size={12} /> : <Copy size={12} />}
              </button>
            )}

            {!isUser && !isEditing && !isLoading && !error && (stopped ? onRetry : onRegenerate) && (
              <button
                type="button"
                onClick={() => (isStoppedOrError ? onRetry?.() : onRegenerate?.())}
                data-testid={isStoppedOrError ? "message-retry-btn" : "message-regenerate-btn"}
                className={cn(
                  "p-1.5 rounded-lg transition-all flex items-center gap-1 text-[10px] font-mono",
                  isStoppedOrError
                    ? "text-amber-400 hover:bg-amber-500/10"
                    : "text-zinc-500 hover:text-cyan-400 hover:bg-zinc-800"
                )}
                title={isStoppedOrError ? "Retry response" : "Regenerate response"}
                aria-label={isStoppedOrError ? "Retry response" : "Regenerate response"}
              >
                <RefreshCw size={12} />
                <span className="hidden sm:inline">{isStoppedOrError ? "Retry" : "Regenerate"}</span>
              </button>
            )}

            {!isUser && !isEditing && onRate && (
              <>
                <button 
                  type="button"
                  onClick={() => onRate(rating === 1 ? 0 : 1)}
                  className={cn(
                    "p-1.5 rounded-lg transition-all",
                    rating === 1 ? "text-emerald-400 bg-emerald-500/10" : "text-zinc-500 hover:text-emerald-400 hover:bg-zinc-800"
                  )}
                  title="Good Response"
                  aria-label="Good response"
                >
                  <ThumbsUp size={12} className={rating === 1 ? "fill-emerald-400/20" : ""} />
                </button>
                <button 
                  type="button"
                  onClick={() => onRate(rating === -1 ? 0 : -1)}
                  className={cn(
                    "p-1.5 rounded-lg transition-all",
                    rating === -1 ? "text-rose-400 bg-rose-500/10" : "text-zinc-500 hover:text-rose-400 hover:bg-zinc-800"
                  )}
                  title="Bad Response"
                  aria-label="Bad response"
                >
                  <ThumbsDown size={12} className={rating === -1 ? "fill-rose-400/20" : ""} />
                </button>
              </>
            )}

            {isUser && !isEditing && (
              <>
                 {history.length > 0 && (
                  <button 
                    type="button"
                    onClick={() => setShowHistoryModal(!showHistoryModal)}
                    className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-500 hover:text-amber-400 relative"
                    title="View History"
                    aria-label={`View edit history (${history.length} previous versions)`}
                    data-testid="message-history-btn"
                  >
                    <History size={12} />
                    <span className="absolute -top-1 -right-1 bg-amber-500/20 text-amber-500 text-[8px] px-1 rounded-full">{history.length}</span>
                  </button>
                )}
                <button 
                  type="button"
                  onClick={handleEditClick}
                  className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-500 hover:text-cyan-400"
                  title="Edit Message"
                  aria-label="Edit message"
                >
                  <Pencil size={12} />
                </button>
              </>
            )}
          </div>
        </div>
        
        {/* History Quick View */}
        <AnimatePresence>
          {showHistoryModal && history.length > 0 && (
            <motion.div 
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="mb-4 bg-zinc-950 border border-zinc-800 rounded-xl overflow-hidden shadow-inner"
            >
              <div className="p-3 border-b border-zinc-800 bg-zinc-900/50 flex justify-between items-center">
                <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">Edit Archive</span>
                <span className="text-[8px] font-mono text-zinc-700">{history.length} Previous States</span>
              </div>
              <div className="max-h-48 overflow-y-auto custom-scrollbar p-2 space-y-2">
                {history.map((ver, vIdx) => (
                  <div key={vIdx} className="group/ver p-2 bg-[#0d0d0f] rounded border border-zinc-800/50 hover:border-zinc-700 transition-all">
                    <div className="text-[11px] text-zinc-500 line-clamp-2 italic mb-2">"{ver}"</div>
                    <button 
                      type="button"
                      disabled={isLoading}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onRevert?.(ver);
                        setShowHistoryModal(false);
                      }}
                      className="text-[9px] font-bold uppercase text-amber-500/80 hover:text-amber-400 flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed px-2 py-1 rounded bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30"
                      title="Restore message to this state and regenerate response"
                    >
                      <RotateCcw size={10} /> Restore This State
                    </button>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        
        <div className={cn(
          "markdown-body prose max-w-none text-sm leading-relaxed",
          theme === 'light' ? 'prose-slate' : 'prose-invert'
        )}>
          {isEditing ? (
            <div className="space-y-4">
              <textarea
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                className="w-full bg-[#0a0a0c] border border-zinc-800 rounded-xl p-4 text-sm font-mono focus:border-cyan-500 outline-none min-h-[120px] resize-y shadow-inner"
                autoFocus
              />
              <div className="flex gap-2">
                <button 
                  onClick={handleSave}
                  className="flex items-center gap-2 px-6 py-2 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all shadow-lg shadow-cyan-900/20 active:scale-95 group/save"
                >
                  <Bot size={14} className="group-hover/save:animate-bounce" /> Send
                </button>
                <button 
                  onClick={() => { setIsEditing(false); setEditValue(content); }}
                  className="flex items-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-400 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-colors"
                >
                  <X size={14} /> Discard
                </button>
              </div>
            </div>
          ) : content.startsWith('[Progress: ') || content.startsWith('[Neural Probe: ') ? (
            <div className="space-y-4 p-4 bg-zinc-950/30 border border-zinc-800/50 rounded-2xl">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-full bg-cyan-500/10 flex items-center justify-center border border-cyan-500/20">
                  <RotateCcw size={14} className="text-cyan-400 animate-spin" />
                </div>
                <div className="flex-1 space-y-1">
                   <p className="text-[11px] font-bold text-zinc-300 uppercase tracking-widest">
                     {content.split('\n')[0].replace(/\*/g, '')}
                   </p>
                   {content.startsWith('[Progress: ') ? (() => {
                     const match = content.match(/\[Progress: (\d+)%\]/);
                     const percent = match ? parseInt(match[1]) : 0;
                     return (
                       <div className="space-y-2">
                         <div className="w-full h-1.5 bg-zinc-900 rounded-full overflow-hidden">
                           <motion.div 
                             initial={{ width: 0 }}
                             animate={{ width: `${percent}%` }}
                             className="h-full bg-gradient-to-r from-cyan-500 to-blue-500 shadow-[0_0_10px_rgba(6,182,212,0.3)]"
                           />
                         </div>
                         <div className="flex justify-between text-[8px] font-mono font-bold text-zinc-600 uppercase">
                           <span>Neural Synthesis</span>
                           <span>{percent}% Complete</span>
                         </div>
                       </div>
                     );
                   })() : (
                     <div className="flex items-center gap-2">
                       <span className="w-1 h-1 bg-cyan-500 rounded-full animate-pulse" />
                       <span className="text-[9px] font-mono text-cyan-500/60 uppercase tracking-tighter animate-pulse">Establishing data bridge...</span>
                     </div>
                   )}
                </div>
              </div>
            </div>
          ) : !isUser && content.trim() === '' && !isStoppedOrError && isLoading && isLatest ? (
            <div className="p-3 space-y-2">
              <div className="text-[11px] font-mono text-zinc-400" aria-live="polite">
                {phaseLabel}
              </div>
              <AgentChatSkeleton theme={theme} showCodeBlock={true} />
            </div>
          ) : (
            <div className="space-y-4">
              {!isUser && (isLatest || thinkingContent || (typeof thoughtDurationSeconds === 'number' && thoughtDurationSeconds > 0)) && (
                <div className="-mx-2 mb-4">
                  <ThinkingProcessDrawer
                    theme={theme}
                    thinkingContent={thinkingContent}
                    thoughtDurationSeconds={thoughtDurationSeconds}
                    isStreaming={isLatest && isLoading && !stopped}
                  />
                </div>
              )}
              {isUser && /^\/[a-zA-Z0-9_-]+/.test(displayedContent.trim()) ? (() => {
                const match = displayedContent.trim().match(/^(\/[a-zA-Z0-9_-]+)([\s\S]*)$/);
                const cmd = match ? match[1].toLowerCase() : '';
                const rest = match ? match[2].trim() : '';
                const getBadgeStyle = (cmdName: string) => {
                  switch (cmdName) {
                    case '/goal':
                      return theme === 'light'
                        ? "bg-emerald-100 text-emerald-800 border-emerald-300 shadow-xs"
                        : "bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-[0_0_12px_rgba(16,185,129,0.2)]";
                    case '/plan':
                      return theme === 'light'
                        ? "bg-violet-100 text-violet-800 border-violet-300 shadow-xs"
                        : "bg-violet-500/20 text-violet-300 border-violet-500/40 shadow-[0_0_12px_rgba(139,92,246,0.2)]";
                    case '/rag':
                      return theme === 'light'
                        ? "bg-cyan-100 text-cyan-800 border-cyan-300 shadow-xs"
                        : "bg-cyan-500/20 text-cyan-300 border-cyan-500/40 shadow-[0_0_12px_rgba(6,182,212,0.2)]";
                    case '/image':
                      return theme === 'light'
                        ? "bg-pink-100 text-pink-800 border-pink-300 shadow-xs"
                        : "bg-pink-500/20 text-pink-300 border-pink-500/40 shadow-[0_0_12px_rgba(236,72,153,0.2)]";
                    case '/video':
                      return theme === 'light'
                        ? "bg-amber-100 text-amber-800 border-amber-300 shadow-xs"
                        : "bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-[0_0_12px_rgba(245,158,11,0.2)]";
                    case '/math':
                      return theme === 'light'
                        ? "bg-teal-100 text-teal-800 border-teal-300 shadow-xs"
                        : "bg-teal-500/20 text-teal-300 border-teal-500/40 shadow-[0_0_12px_rgba(20,184,166,0.2)]";
                    default:
                      return theme === 'light'
                        ? "bg-cyan-100 text-cyan-800 border-cyan-300 shadow-xs"
                        : "bg-cyan-500/20 text-cyan-300 border-cyan-500/40 shadow-[0_0_10px_rgba(6,182,212,0.2)]";
                  }
                };
                return (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className={cn(
                        "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono font-bold tracking-wider uppercase border",
                        getBadgeStyle(cmd)
                      )}>
                        <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                        <span>{cmd}</span>
                      </span>
                      <span className={cn("text-[10px] font-mono tracking-wider uppercase opacity-70", theme === 'light' ? "text-slate-600" : "text-zinc-400")}>
                        {cmd === '/goal' ? 'Goal Decomposition' : cmd === '/plan' ? 'Architecture Plan' : cmd === '/rag' ? 'Memory Query' : cmd === '/math' ? 'Mathematical Formulation' : 'Slash Command'}
                      </span>
                    </div>
                    {rest && (
                      <div className={cn("text-sm leading-relaxed break-words", theme === 'light' ? "text-slate-800" : "text-zinc-200")}>
                        {cmd === '/math' ? (
                          <ReactMarkdown
                            remarkPlugins={activeRemarkPlugins}
                            rehypePlugins={activeRehypePlugins as any}
                            components={markdownComponents as any}
                          >
                            {preprocessMath(rest)}
                          </ReactMarkdown>
                        ) : (
                          <div className="font-mono whitespace-pre-wrap">{rest}</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })() : !isUser && isLoading && isLatest && !stopped ? (
                <div>
                  {splitBlocks.stableBlocks.map((block, bIdx) => (
                    <StableMarkdownBlock
                      key={`stable-${bIdx}`}
                      block={block}
                      remarkPlugins={activeRemarkPlugins}
                      rehypePlugins={activeRehypePlugins as any}
                      components={markdownComponents as any}
                    />
                  ))}
                  {splitBlocks.tailBlock && (
                    <StreamTailBlock
                      tailBlock={splitBlocks.tailBlock}
                      remarkPlugins={activeRemarkPlugins}
                      rehypePlugins={activeRehypePlugins as any}
                      components={markdownComponents as any}
                    />
                  )}
                </div>
              ) : (
                <ReactMarkdown
                  remarkPlugins={activeRemarkPlugins}
                  rehypePlugins={activeRehypePlugins as any}
                  components={markdownComponents as any}
                >
                  {preprocessMath(effectiveDisplayText)}
                </ReactMarkdown>
              )}

              {!isUser && !isLoading && isStoppedOrError && (onRetry || onRegenerate) && (() => {
                const showFooterNote = Boolean(
                  error ||
                  (hasContent && (stoppedReason === 'interrupted' || stoppedReason === 'user_after_provider_complete'))
                );
                const showFooterRetry = Boolean(error);
                if (!showFooterNote && !showFooterRetry) return null;

                return (
                  <div
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-2 pt-3 mt-2 border-t text-xs",
                      theme === 'light' ? "border-slate-200 text-slate-600" : "border-zinc-800/70 text-zinc-400"
                    )}
                  >
                    <span>
                      {error
                        ? (errorStatus === 503
                            ? 'Service temporarily unavailable (HTTP 503). Retry when ready.'
                            : 'Response did not complete.')
                        : stoppedReason === 'interrupted'
                        ? 'Connection closed before response completed.'
                        : 'Display stopped after provider response had already finished.'}
                    </span>
                    {showFooterRetry && (
                      <button
                        type="button"
                        onClick={() => (onRetry ? onRetry() : onRegenerate?.())}
                        className={cn(
                          "inline-flex items-center gap-1.5 px-3 py-1 rounded-lg font-mono text-[11px] font-semibold border transition-colors cursor-pointer",
                          theme === 'light'
                            ? "bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300"
                            : "bg-zinc-900 hover:bg-zinc-800 text-amber-300 border-zinc-700"
                        )}
                        data-testid="message-inline-retry-btn"
                      >
                        <RefreshCw size={12} /> Retry
                      </button>
                    )}
                  </div>
                );
              })()}

              {visibleAttachments.length > 0 && (
                <div className="flex flex-col gap-2 pt-4 mt-2 border-t border-zinc-800/50">
                  <div className="flex flex-wrap gap-2">
                    {visibleAttachments.map((a, i) => (
                      <div key={i} className="flex items-center gap-2 bg-[#0c0c0e] border border-zinc-800 px-2 py-1 rounded text-[10px] font-mono text-zinc-400">
                        {a.type === 'repo' ? <LinkIcon size={10} className="text-purple-500" /> : <FileText size={10} className="text-cyan-500" />}
                        <span className="truncate max-w-[150px]">{a.name}</span>
                      </div>
                    ))}
                  </div>
                  {visibleAttachments.map((a, i) => (
                    <FilePreview key={i} attachment={a} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {imageUrl && (
          <div className="mt-4 rounded-lg overflow-hidden border border-border-dim shadow-2xl">
            <img 
              src={imageUrl} 
              alt="AI Generated" 
              className="w-full h-auto object-cover"
              referrerPolicy="no-referrer"
            />
          </div>
        )}

        {videoUrl && (
          <div className="mt-4 rounded-lg overflow-hidden border border-border-dim shadow-2xl bg-black">
            <video 
              src={videoUrl} 
              controls 
              className="w-full h-auto aspect-video"
            >
              Your browser does not support the video tag.
            </video>
          </div>
        )}
      </div>
    </div>
  );
};
