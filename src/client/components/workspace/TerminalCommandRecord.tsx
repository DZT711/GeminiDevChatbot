import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Copy,
  Check,
  ArrowDown,
  ArrowUp,
  Columns,
  Rows
} from 'lucide-react';

export interface TerminalCommandData {
  id: string;
  command: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  durationMs?: number;
  isRunning?: boolean;
  isTimeout?: boolean;
  isAborted?: boolean;
  executionId?: string;
  cwd?: string;
  timestamp: number;
}

export interface TerminalCommandRecordProps {
  commandData: TerminalCommandData;
  onViewInTerminal?: (executionId?: string) => void;
  theme?: 'light' | 'dark';
  hasAgentResponseBelow?: boolean;
  hasAgentResponseAbove?: boolean;
  onScrollToAgentResponse?: () => void;
  layoutMode?: 'after' | 'beside';
  onToggleLayoutMode?: () => void;
}

function formatDuration(ms?: number): string {
  if (ms === undefined || ms === null || ms <= 0) return '';
  if (ms < 1000) return `${ms}ms`;
  const secs = ms / 1000;
  if (secs < 60) {
    return `${Math.round(secs)}s`;
  }
  const mins = Math.floor(secs / 60);
  const remSecs = Math.round(secs % 60);
  return `${mins}m ${remSecs}s`;
}

export const TerminalCommandRecord: React.FC<TerminalCommandRecordProps> = ({
  commandData,
  onViewInTerminal,
  theme = 'dark',
  hasAgentResponseBelow = false,
  hasAgentResponseAbove = false,
  onScrollToAgentResponse,
  layoutMode,
  onToggleLayoutMode
}) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const [isCopied, setIsCopied] = useState<boolean>(false);
  const [showFollowButton, setShowFollowButton] = useState<boolean>(false);

  const preRef = useRef<HTMLPreElement | null>(null);
  const isUserScrolledUpRef = useRef<boolean>(false);

  const isDark = theme === 'dark';
  const durationLabel = formatDuration(commandData.durationMs);

  const rawOutput = (commandData.stdout || '') + (commandData.stderr ? (commandData.stdout ? '\n' : '') + commandData.stderr : '');
  const hasOutput = rawOutput.trim().length > 0;
  const lineCount = hasOutput ? rawOutput.split('\n').length : 0;

  const exitCode = commandData.exitCode ?? (commandData.isTimeout ? 124 : commandData.isAborted ? 130 : commandData.isRunning ? undefined : 0);

  // Auto-scroll output internally inside the bounded pre element without pushing the outer chat window
  useEffect(() => {
    const el = preRef.current;
    if (el && !isUserScrolledUpRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [rawOutput]);

  const handleOutputScroll = () => {
    const el = preRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 25;
    isUserScrolledUpRef.current = !isNearBottom;
    setShowFollowButton(!isNearBottom && Boolean(commandData.isRunning));
  };

  const handleJumpToLatestOutput = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
      isUserScrolledUpRef.current = false;
      setShowFollowButton(false);
    }
  };

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const text = `$ ${commandData.command}\n${rawOutput}`;
      await navigator.clipboard.writeText(text);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 1800);
    } catch {}
  };

  return (
    <div className="w-full my-1.5 select-text">
      {/* Collapsible Header Row (Matching Codex/Agent style) */}
      <div className="w-full flex items-center justify-between text-left py-1 px-1.5 text-xs text-zinc-400 select-none group">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex items-center gap-2 min-w-0 flex-1 hover:text-zinc-200 transition-colors cursor-pointer text-left"
        >
          <Terminal className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-200 shrink-0" />
          <span className="font-sans text-xs text-zinc-300 group-hover:text-zinc-100 truncate">
            {commandData.isRunning ? (
              <span className="inline-flex items-center gap-1.5 text-cyan-300">
                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                Running script...
              </span>
            ) : durationLabel ? (
              `Ran script in ${durationLabel}`
            ) : (
              'Script execution result'
            )}
          </span>
          {lineCount > 1 && (
            <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400 shrink-0">
              {lineCount} lines
            </span>
          )}
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Layout Mode Switcher (Beside vs After) */}
          {onToggleLayoutMode && (
            <button
              type="button"
              onClick={onToggleLayoutMode}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium transition-colors cursor-pointer border ${
                layoutMode === 'beside'
                  ? 'bg-indigo-950/70 border-indigo-700/60 text-indigo-300 hover:bg-indigo-900/80'
                  : 'bg-zinc-800/80 border-zinc-700/60 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700/80'
              }`}
              title={layoutMode === 'beside' ? 'Layout: Beside response (Click to stack below)' : 'Layout: Below response (Click to view beside)'}
            >
              {layoutMode === 'beside' ? (
                <>
                  <Columns className="w-2.5 h-2.5 text-indigo-400" />
                  <span className="hidden sm:inline">Beside</span>
                </>
              ) : (
                <>
                  <Rows className="w-2.5 h-2.5 text-zinc-400" />
                  <span className="hidden sm:inline">Below</span>
                </>
              )}
            </button>
          )}

          {/* Jump to Agent Response Action Button */}
          {hasAgentResponseBelow && onScrollToAgentResponse && (
            <button
              type="button"
              onClick={onScrollToAgentResponse}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium text-indigo-300 bg-indigo-950/70 border border-indigo-800/60 hover:bg-indigo-900/80 hover:text-indigo-100 transition-colors cursor-pointer shadow-xs"
              title="Jump directly to Agent response below"
            >
              <span>Response</span>
              <ArrowDown className="w-2.5 h-2.5" />
            </button>
          )}

          {hasAgentResponseAbove && onScrollToAgentResponse && (
            <button
              type="button"
              onClick={onScrollToAgentResponse}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium text-indigo-300 bg-indigo-950/70 border border-indigo-800/60 hover:bg-indigo-900/80 hover:text-indigo-100 transition-colors cursor-pointer shadow-xs"
              title="Jump directly to Agent response above"
            >
              <span>Response</span>
              <ArrowUp className="w-2.5 h-2.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="p-0.5 rounded text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
            title={isExpanded ? 'Collapse output' : 'Expand output'}
          >
            {isExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Expanded Terminal Command Box */}
      {isExpanded && (
        <div
          className={`mt-1 rounded-xl border p-3 text-xs font-mono transition-all ${
            isDark
              ? 'bg-zinc-950/80 border-zinc-800/80 text-zinc-200'
              : 'bg-slate-50 border-slate-200 text-slate-800'
          }`}
        >
          {/* Header inside Shell box */}
          <div className="flex items-center justify-between gap-2 mb-2 select-none">
            <div className="flex items-center gap-2">
              <span className="font-sans text-xs text-zinc-400 font-medium">Shell</span>
              {lineCount > 1 && (
                <span className="text-[10px] font-mono text-zinc-500">
                  ({lineCount} lines)
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {/* Layout Switcher inside Shell box */}
              {onToggleLayoutMode && (
                <button
                  type="button"
                  onClick={onToggleLayoutMode}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60 border border-zinc-700/40 transition-colors cursor-pointer"
                  title={layoutMode === 'beside' ? 'Switch to stacked below response' : 'Switch to beside response (split view)'}
                >
                  {layoutMode === 'beside' ? <Rows className="w-2.5 h-2.5" /> : <Columns className="w-2.5 h-2.5" />}
                  <span>{layoutMode === 'beside' ? 'Stack' : 'Beside'}</span>
                </button>
              )}

              {/* Quick Jump to Agent Response from inside card */}
              {hasAgentResponseBelow && onScrollToAgentResponse && (
                <button
                  type="button"
                  onClick={onScrollToAgentResponse}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium text-indigo-300 hover:text-indigo-100 hover:bg-indigo-900/40 border border-indigo-800/40 transition-colors cursor-pointer"
                  title="Jump directly to Agent response below"
                >
                  <span>Response</span>
                  <ArrowDown className="w-2.5 h-2.5" />
                </button>
              )}

              {hasAgentResponseAbove && onScrollToAgentResponse && (
                <button
                  type="button"
                  onClick={onScrollToAgentResponse}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium text-indigo-300 hover:text-indigo-100 hover:bg-indigo-900/40 border border-indigo-800/40 transition-colors cursor-pointer"
                  title="Jump directly to Agent response above"
                >
                  <span>Response</span>
                  <ArrowUp className="w-2.5 h-2.5" />
                </button>
              )}

              <button
                type="button"
                onClick={handleCopy}
                className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60 transition-colors cursor-pointer"
                title="Copy command and output"
              >
                {isCopied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>

              {onViewInTerminal && (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined') {
                      window.dispatchEvent(
                        new CustomEvent('terminal:add-log', {
                          detail: {
                            executionId: commandData.executionId,
                            command: commandData.command,
                            stdout: commandData.stdout || '',
                            stderr: commandData.stderr || '',
                            exitCode: commandData.exitCode,
                            durationMs: commandData.durationMs,
                            timestamp: commandData.timestamp
                          }
                        })
                      );
                    }
                    onViewInTerminal(commandData.executionId);
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium text-indigo-300 hover:text-indigo-100 hover:bg-indigo-600/30 transition-colors cursor-pointer"
                  title="View and focus execution in Workspace Terminal"
                >
                  <ExternalLink className="w-2.5 h-2.5" />
                  <span>View in Terminal</span>
                </button>
              )}
            </div>
          </div>

          {/* Command Prompt Line */}
          <div className="text-zinc-200 font-semibold mb-2 flex items-baseline gap-1.5 select-text">
            <span className="text-zinc-400 select-none">$</span>
            <span className="break-all">{commandData.command}</span>
          </div>

          {/* Bounded, independently scrollable output container */}
          <div className="relative mb-2">
            {hasOutput ? (
              <>
                <pre
                  ref={preRef}
                  onScroll={handleOutputScroll}
                  className="whitespace-pre-wrap break-all text-[11px] leading-relaxed max-h-48 overflow-y-auto overscroll-contain text-zinc-300 bg-black/40 p-2.5 rounded-lg border border-zinc-800/60 font-mono scrollbar-thin select-text"
                >
                  {rawOutput}
                </pre>

                {/* Floating "Jump to latest line" button if user scrolled up during execution */}
                {showFollowButton && (
                  <button
                    type="button"
                    onClick={handleJumpToLatestOutput}
                    className="absolute bottom-2 right-2 px-2 py-0.5 rounded-full bg-cyan-900/90 hover:bg-cyan-800 text-cyan-200 text-[10px] font-sans font-semibold border border-cyan-700/60 shadow-md flex items-center gap-1 transition-all animate-bounce"
                  >
                    <span>Latest</span>
                    <ArrowDown className="w-2.5 h-2.5" />
                  </button>
                )}
              </>
            ) : (
              <div className="text-zinc-500 italic text-xs py-1">No output</div>
            )}
          </div>

          {/* Footer exit code */}
          <div className="flex items-center justify-between pt-1 select-none text-[11px]">
            <span className="text-[10px] text-zinc-500 font-sans">
              Output isolated & scrollable
            </span>

            {commandData.isRunning ? (
              <span className="text-cyan-400 font-mono animate-pulse">
                Executing...
              </span>
            ) : exitCode !== undefined ? (
              <span
                className={`font-mono ${
                  commandData.isTimeout || exitCode === 124
                    ? 'text-zinc-400 font-semibold'
                    : exitCode === 0
                    ? 'text-zinc-400'
                    : 'text-rose-400'
                }`}
              >
                Exit code {exitCode}
              </span>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
};
