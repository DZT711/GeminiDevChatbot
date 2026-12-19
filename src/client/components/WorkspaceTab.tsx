import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  FolderCode,
  Folder,
  Terminal,
  History,
  RefreshCw,
  Plus,
  Server,
  Layers,
  Maximize2,
  Minimize2,
  ChevronUp,
  ChevronDown,
  Bot,
  GitCommit,
  AlertTriangle
} from 'lucide-react';
import { FileExplorer } from './workspace/FileExplorer.js';
import { CodeEditor } from './workspace/CodeEditor.js';
import { WorkspaceTerminal } from './workspace/WorkspaceTerminal.js';
import { AuditLogViewer } from './workspace/AuditLogViewer.js';
import { ChangeSetReview } from './workspace/ChangeSetReview.js';
import { WorkspaceConnectingScreen } from './workspace/WorkspaceConnectingScreen.js';
import { AgentPanel } from './workspace/AgentPanel.js';
import { workspaceService } from '../services/workspaceService.js';
import { agentSessionService } from '../services/agentSessionService.js';
import { useSandboxCapabilities } from '../hooks/useSandboxCapabilities.js';
import type { ChangeSet } from '../../agent/changes/ChangeSetTypes.js';
import type { 
  WorkspaceSummary, 
  WorkspaceDirectoryEntry, 
  WorkspaceFileMeta, 
  FileProvenanceRecord,
  PlanExecutionProgressEvent,
  CommandExecutionResult
} from '../services/workspaceService.js';
import type { GoalPlanningResult } from '../../server/services/agentIntegration/planning/GoalPlanningTypes.js';
import { diagnoseAgentError } from '../utils/agentErrorDiagnostics.js';

interface WorkspaceTabProps {
  theme?: 'light' | 'dark';
  user?: any;
  currentPlanResult?: GoalPlanningResult | null;
  onClearPlan?: () => void;
  initialHandoff?: any;
  onClearHandoff?: () => void;
  onContinueInChat?: (handoff: any) => void;
}

export const WorkspaceTab: React.FC<WorkspaceTabProps> = ({
  theme = 'dark',
  user,
  currentPlanResult = null,
  onClearPlan,
  initialHandoff,
  onClearHandoff,
  onContinueInChat
}) => {
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [entries, setEntries] = useState<WorkspaceDirectoryEntry[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<WorkspaceFileMeta | null>(null);
  const [openFiles, setOpenFiles] = useState<WorkspaceFileMeta[]>([]);
  const [bottomTab, setBottomTab] = useState<'terminal' | 'audit' | 'changes'>('terminal');
  const [changeSets, setChangeSets] = useState<ChangeSet[]>([]);
  const [planningResult, setPlanningResult] = useState<GoalPlanningResult | null>(currentPlanResult);
  const [executionEvents, setExecutionEvents] = useState<PlanExecutionProgressEvent[]>([]);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [isRunningCode, setIsRunningCode] = useState<boolean>(false);
  const [terminalExternalCmd, setTerminalExternalCmd] = useState<string | null>(null);
  const [agentSessionId, setAgentSessionId] = useState<string | null>(initialHandoff?.sessionId || null);

  const handleSessionResolved = useCallback((session: { sessionId: string }) => {
    setAgentSessionId((prev) => (prev === session.sessionId ? prev : session.sessionId));
  }, []);
  const [auditLogs, setAuditLogs] = useState<FileProvenanceRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isInitialConnecting, setIsInitialConnecting] = useState<boolean>(true);
  const [workspaceError, setWorkspaceError] = useState<{ code?: string; title?: string; message: string } | null>(null);
  const sandboxCaps = useSandboxCapabilities(true);
  const hasLoadedOnceRef = useRef<boolean>(false);

  const activeFilePathRef = useRef<string | null>(null);
  useEffect(() => {
    activeFilePathRef.current = activeFilePath;
  }, [activeFilePath]);

  // Active Plan Context for Interactive Agent Panel (M06-06)
  const activePlanContext = React.useMemo(() => {
    if (!planningResult) return undefined;
    const activePlan = planningResult.repairedPlan || planningResult.plan;
    if (!activePlan) return undefined;
    return {
      goalId: planningResult.goal?.id || 'goal-default',
      planId: activePlan.id || 'plan-default',
      goalSummary: planningResult.goal?.description || (planningResult.goal as any)?.objective,
      workspaceId: workspace?.id,
      sessionId: agentSessionId || undefined,
      completedTasks: executionEvents.filter((e) => e.status === 'COMPLETED' && e.taskId).map((e) => e.taskId as string)
    };
  }, [planningResult, workspace?.id, agentSessionId, executionEvents]);

  // Terminal / Bottom Panel State
  const [isBottomCollapsed, setIsBottomCollapsed] = useState<boolean>(false);
  const [isBottomMaximized, setIsBottomMaximized] = useState<boolean>(false);
  const [isFileExplorerCollapsed, setIsFileExplorerCollapsed] = useState<boolean>(false);
  const [isAgentPanelCollapsed, setIsAgentPanelCollapsed] = useState<boolean>(false);
  const [isAgentPanelMaximized, setIsAgentPanelMaximized] = useState<boolean>(false);
  const [activeTerminalExecutionId, setActiveTerminalExecutionId] = useState<string | null>(null);

  const handleViewInTerminal = (executionId?: string) => {
    setIsBottomCollapsed(false);
    setBottomTab('terminal');
    if (executionId) {
      setActiveTerminalExecutionId(executionId);
    }
  };

  const eventSourceUnsub = useRef<(() => void) | null>(null);

  const handleToggleMaximizeBottom = () => {
    setIsBottomMaximized((prev) => {
      const next = !prev;
      if (next) {
        setIsBottomCollapsed(false);
      }
      return next;
    });
  };

  const handleToggleCollapseBottom = () => {
    setIsBottomCollapsed((prev) => !prev);
    if (!isBottomCollapsed) {
      setIsBottomMaximized(false);
    }
  };

  // Keyboard shortcut: Esc to minimize maximized terminal
  useEffect(() => {
    if (!isBottomMaximized) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsBottomMaximized(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBottomMaximized]);

  // Sync incoming planning result and handoff props
  useEffect(() => {
    setPlanningResult(currentPlanResult || null);
  }, [currentPlanResult]);

  useEffect(() => {
    if (!initialHandoff) {
      setAgentSessionId(null);
    } else if (initialHandoff.sessionId) {
      setAgentSessionId(initialHandoff.sessionId);
    }
  }, [initialHandoff]);

  useEffect(() => {
    const handleResetChatSession = () => {
      setAgentSessionId(null);
    };
    window.addEventListener('chat:new-session', handleResetChatSession);
    return () => window.removeEventListener('chat:new-session', handleResetChatSession);
  }, []);

  const showNotification = (type: 'success' | 'error' | 'info', message: string) => {
    window.dispatchEvent(
      new CustomEvent('app:notify', {
        detail: {
          message,
          type,
          title: type === 'success' ? 'WORKSPACE' : type === 'info' ? 'WORKSPACE NOTICE' : 'WORKSPACE ERROR',
          duration: type === 'success' ? 3500 : 5000,
        },
      })
    );
  };

  const loadWorkspaceData = useCallback(async (forceRecheckCapabilities = false) => {
    try {
      setIsLoading(true);
      if (forceRecheckCapabilities) {
        await sandboxCaps.refreshCapabilities();
        return;
      }

      if (sandboxCaps.state === 'CHECKING') {
        return;
      }

      if (!sandboxCaps.canExecute) {
        const disabledMsg =
          sandboxCaps.reason ||
          (sandboxCaps.state === 'DISABLED'
            ? 'Remote sandbox execution is disabled in this environment.'
            : 'Remote sandbox execution is not configured or currently unavailable.');
        setWorkspace(null);
        setEntries([]);
        setWorkspaceError({
          code: sandboxCaps.code || `SANDBOX_${sandboxCaps.state}`,
          title:
            sandboxCaps.state === 'DISABLED'
              ? 'Sandbox Execution Disabled'
              : sandboxCaps.state === 'UNCONFIGURED'
              ? 'Sandbox Not Configured'
              : 'Sandbox Unavailable',
          message: disabledMsg,
        });
        return;
      }

      setWorkspaceError(null);
      const wsData = await workspaceService.getActiveWorkspace();
      const activeWs = wsData?.workspace || ((wsData as any)?.id ? (wsData as any) : null);
      if (!activeWs || !activeWs.id) {
        setWorkspace(null);
        setWorkspaceError({
          code: 'SANDBOX_UNAVAILABLE',
          title: 'Workspace Unavailable',
          message: 'No active cloud sandbox workspace was returned by the server.'
        });
        return;
      }
      setWorkspace(activeWs);

      const filesData = await workspaceService.listFiles(activeWs.id).catch(() => ({ path: '/', entries: [], total: 0 }));
      const seen = new Set<string>();
      const uniqueEntries: WorkspaceDirectoryEntry[] = [];
      const ignored = ['__pycache__', '.pyc', '.pyo', '.pyd', '.git', '.DS_Store'];

      for (const e of filesData?.entries || []) {
        const norm = (e.path || '').replace(/\/+/g, '/');
        const name = e.name || norm.split('/').pop() || '';
        if (ignored.some((ig) => name.includes(ig) || norm.includes(ig))) {
          continue;
        }
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          uniqueEntries.push({ ...e, path: norm });
        }
      }
      setEntries(uniqueEntries);

      const logs = await workspaceService.getAuditLogs(activeWs.id).catch(() => []);
      setAuditLogs(logs || []);

      // Refresh current active file content if open
      const currPath = activeFilePathRef.current;
      if (currPath) {
        try {
          const fresh = await workspaceService.readFile(currPath, activeWs.id);
          setActiveFile(fresh);
          setOpenFiles((prev) => prev.map((f) => (f.path.replace(/\/+/g, '/') === currPath ? fresh : f)));
        } catch {
          // File may have been deleted or renamed
        }
      }
    } catch (err: any) {
      console.error('Failed to load workspace', err);
      const diag = diagnoseAgentError(err);
      const errorCode = typeof err?.code === 'string' ? err.code : diag.badge;
      setWorkspace(null);
      setEntries([]);
      setWorkspaceError({
        code: errorCode,
        title: diag.title,
        message: err?.message || diag.description || 'Failed to initialize cloud sandbox workspace.'
      });
      // Inline banner already reports workspace load failure; avoid duplicate banner + toast noise.
    } finally {
      if (sandboxCaps.state !== 'CHECKING') {
        hasLoadedOnceRef.current = true;
        setIsLoading(false);
        setTimeout(() => {
          setIsInitialConnecting(false);
        }, 250);
      }
    }
  }, [sandboxCaps.state, sandboxCaps.canExecute, sandboxCaps.code, sandboxCaps.reason, sandboxCaps.refreshCapabilities]);

  useEffect(() => {
    void loadWorkspaceData(false);
  }, [loadWorkspaceData]);

  const loadChangeSets = useCallback(async () => {
    if (!workspace?.id) return;
    try {
      const list = await workspaceService.getChangeSets(agentSessionId || undefined, workspace.id);
      setChangeSets(list);
    } catch (err) {
      console.warn('[WorkspaceTab] Could not load changesets:', err);
    }
  }, [workspace?.id, agentSessionId]);

  useEffect(() => {
    if (!workspace?.id) return;
    loadChangeSets();
  }, [workspace?.id, loadChangeSets]);

  useEffect(() => {
    if (!agentSessionId) return;
    const unsub = agentSessionService.subscribeSessionEvents(agentSessionId, (event) => {
      if (
        event.type.startsWith('change_set_') ||
        event.type === 'tool_activity' ||
        event.type === 'terminal_event' ||
        event.type === 'task_completed' ||
        event.type === 'plan_completed'
      ) {
        loadChangeSets();
        loadWorkspaceData();
      }

      // Sync activeTerminalExecutionId without force-opening or stealing tab focus
      if (event.type === 'terminal_event') {
        const data = event.data as {
          type?: string;
          command?: string;
          executionId?: string;
        } | undefined;

        if (data?.type === 'terminal_started') {
          const isCorrectSession = event.sessionId === agentSessionId;
          const isCorrectWorkspace = !workspace?.id || !event.workspaceId || event.workspaceId === workspace.id;

          if (isCorrectSession && isCorrectWorkspace) {
            const execId = data.executionId || event.executionId;
            if (execId) {
              setActiveTerminalExecutionId(execId);
            }
          }
        }
      }
    });
    return () => {
      unsub();
    };
  }, [agentSessionId, workspace?.id, loadChangeSets, loadWorkspaceData]);

  // Global window event listener to auto refresh workspace whenever any component/agent signals file changes
  useEffect(() => {
    const handleWorkspaceRefresh = () => {
      loadWorkspaceData();
      loadChangeSets();
    };
    window.addEventListener('workspace:refresh', handleWorkspaceRefresh);
    window.addEventListener('workspace-refresh', handleWorkspaceRefresh);
    return () => {
      window.removeEventListener('workspace:refresh', handleWorkspaceRefresh);
      window.removeEventListener('workspace-refresh', handleWorkspaceRefresh);
    };
  }, [loadWorkspaceData, loadChangeSets]);

  const handleApplyChangeSet = async (changeSetId: string) => {
    if (!workspace?.id) return;
    try {
      const updated = await workspaceService.applyChangeSet(changeSetId, agentSessionId || undefined, workspace.id);
      setChangeSets((prev) => prev.map((c) => (c.changeSetId === changeSetId ? updated : c)));
      await loadWorkspaceData();
      showNotification('success', `ChangeSet ${changeSetId} applied successfully.`);
    } catch (err: any) {
      showNotification('error', `Failed to apply ChangeSet: ${err.message}`);
      throw err;
    }
  };

  const handleRejectChangeSet = async (changeSetId: string) => {
    if (!workspace?.id) return;
    try {
      const updated = await workspaceService.rejectChangeSet(changeSetId, agentSessionId || undefined, workspace.id);
      setChangeSets((prev) => prev.map((c) => (c.changeSetId === changeSetId ? updated : c)));
      await loadWorkspaceData();
      showNotification('success', `ChangeSet ${changeSetId} rejected and rolled back.`);
    } catch (err: any) {
      showNotification('error', `Failed to reject ChangeSet: ${err.message}`);
      throw err;
    }
  };

  const handleSelectFile = async (filePath: string) => {
    try {
      const normalizedPath = filePath.replace(/\/+/g, '/');
      setActiveFilePath(normalizedPath);
      const existing = openFiles.find((f) => f.path.replace(/\/+/g, '/') === normalizedPath);
      if (existing) {
        setActiveFile(existing);
      }

      const fileData = await workspaceService.readFile(normalizedPath, workspace?.id);
      setActiveFile(fileData);

      setOpenFiles((prev) => {
        const idx = prev.findIndex((f) => f.path.replace(/\/+/g, '/') === normalizedPath);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = fileData;
          return next;
        }
        return [...prev, fileData];
      });
    } catch (err: any) {
      console.error('Failed to read file', err);
      showNotification('error', `Cannot open file: ${err.message}`);
    }
  };

  const handleCloseFile = (filePath: string) => {
    const nextOpen = openFiles.filter((f) => f.path !== filePath);
    setOpenFiles(nextOpen);
    if (activeFilePath === filePath) {
      if (nextOpen.length > 0) {
        const nextActive = nextOpen[nextOpen.length - 1];
        setActiveFilePath(nextActive.path);
        setActiveFile(nextActive);
      } else {
        setActiveFilePath(null);
        setActiveFile(null);
      }
    }
  };

  const handleSaveFile = async (filePath: string, content: string) => {
    try {
      const saved = await workspaceService.writeFile(filePath, content, workspace?.id, 'USER');
      setActiveFile(saved);
      setOpenFiles((prev) => prev.map((f) => (f.path === filePath ? saved : f)));

      // Refresh file list and logs
      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      const logs = await workspaceService.getAuditLogs(workspace?.id);
      setAuditLogs(logs);

      showNotification('success', `Saved ${saved.name}`);
    } catch (err: any) {
      showNotification('error', `Failed to save: ${err.message}`);
      throw err;
    }
  };

  const handleCreateFile = async (filePath: string) => {
    try {
      const saved = await workspaceService.writeFile(filePath, '', workspace?.id, 'USER');
      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      handleSelectFile(saved.path);
      showNotification('success', `Created file ${filePath}`);
    } catch (err: any) {
      showNotification('error', `Failed to create file: ${err.message}`);
      throw err;
    }
  };

  const handleCreateDirectory = async (dirPath: string) => {
    try {
      await workspaceService.createDirectory(dirPath, workspace?.id);
      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      const logs = await workspaceService.getAuditLogs(workspace?.id);
      setAuditLogs(logs);
      showNotification('success', `Created directory ${dirPath}`);
    } catch (err: any) {
      showNotification('error', `Failed to create directory: ${err.message}`);
      throw err;
    }
  };

  const handleDeleteDirectory = async (dirPath: string) => {
    try {
      await workspaceService.deleteDirectory(dirPath, workspace?.id);
      // Close any open files inside this deleted folder
      const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
      const filesToClose = openFiles.filter((f) => f.path.startsWith(prefix) || f.path === dirPath);
      filesToClose.forEach((f) => handleCloseFile(f.path));

      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      const logs = await workspaceService.getAuditLogs(workspace?.id);
      setAuditLogs(logs);
      showNotification('success', `Deleted directory ${dirPath}`);
    } catch (err: any) {
      showNotification('error', `Failed to delete directory: ${err.message}`);
      throw err;
    }
  };

  const handleDeleteFile = async (filePath: string) => {
    try {
      await workspaceService.deleteFile(filePath, workspace?.id);
      handleCloseFile(filePath);
      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      const logs = await workspaceService.getAuditLogs(workspace?.id);
      setAuditLogs(logs);
      showNotification('success', `Deleted file ${filePath}`);
    } catch (err: any) {
      showNotification('error', `Failed to delete: ${err.message}`);
      throw err;
    }
  };

  const handleRenameFile = async (oldPath: string, newPath: string) => {
    try {
      const res = await workspaceService.renameFile(oldPath, newPath, workspace?.id);
      const renamed = res.file;

      // Update open files
      setOpenFiles((prev) =>
        prev.map((f) => (f.path === oldPath ? { ...renamed, path: newPath } : f))
      );

      // Update active file if it was the one renamed
      if (activeFilePath === oldPath) {
        setActiveFilePath(newPath);
        setActiveFile(renamed);
      }

      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      const logs = await workspaceService.getAuditLogs(workspace?.id);
      setAuditLogs(logs);
      showNotification('success', `Renamed to ${renamed.name}`);
    } catch (err: any) {
      showNotification('error', `Failed to rename: ${err.message}`);
      throw err;
    }
  };

  const handleRunCommand = async (
    command: string,
    options?: {
      input?: string;
      sessionId?: string;
      signal?: AbortSignal;
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    }
  ): Promise<CommandExecutionResult> => {
    try {
      let res: CommandExecutionResult;
      if (options?.onStdout || options?.onStderr || options?.sessionId) {
        try {
          res = await workspaceService.runCommandStream(command, {
            workspaceId: workspace?.id,
            input: options?.input,
            sessionId: options?.sessionId,
            signal: options?.signal,
            onStdout: options?.onStdout,
            onStderr: options?.onStderr
          });
        } catch (streamErr: any) {
          if (options?.signal?.aborted) throw streamErr;
          // Graceful fallback to regular runCommand
          res = await workspaceService.runCommand(command, {
            workspaceId: workspace?.id,
            input: options?.input,
            sessionId: options?.sessionId,
            signal: options?.signal
          });
        }
      } else {
        res = await workspaceService.runCommand(command, {
          workspaceId: workspace?.id,
          input: options?.input,
          sessionId: options?.sessionId,
          signal: options?.signal
        });
      }
      // Refresh files in case command created or modified files
      const filesData = await workspaceService.listFiles(workspace?.id);
      setEntries(filesData.entries);
      if (res.workingDirectory && workspace && res.workingDirectory !== workspace.workingDirectory) {
        setWorkspace((prev) => (prev ? { ...prev, workingDirectory: res.workingDirectory! } : prev));
      }
      return res;
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        showNotification('error', `Command failed: ${err.message}`);
      }
      throw err;
    }
  };

  const handleRunFile = async (file: WorkspaceFileMeta) => {
    if (!file || !file.path || isExecuting || isRunningCode) return;
    setIsRunningCode(true);
    if (isBottomCollapsed) {
      setIsBottomCollapsed(false);
    }

    // Strip leading '/workspace/', 'workspace/', or leading '/' so the command executes with the relative path inside current working directory
    const normalizedFilePath = file.path
      .replace(/^(\/)?workspace\//, '')
      .replace(/^\/+/, '');

    const pathLower = normalizedFilePath.toLowerCase();
    let cmd = `python3 "${normalizedFilePath}"`;
    if (pathLower.endsWith('.js') || pathLower.endsWith('.mjs')) {
      cmd = `node "${normalizedFilePath}"`;
    } else if (pathLower.endsWith('.ts')) {
      cmd = `node -r ts-node/register "${normalizedFilePath}" || node "${normalizedFilePath}"`;
    } else if (pathLower.endsWith('.sh') || pathLower.endsWith('.bash')) {
      cmd = `bash "${normalizedFilePath}"`;
    }
    setBottomTab('terminal');
    setTerminalExternalCmd(cmd);
    setTimeout(() => {
      setIsRunningCode(false);
    }, 300);
  };

  const handleExecutePlan = async (planToExecute: GoalPlanningResult) => {
    if (!planToExecute || !planToExecute.plan || isExecuting) return;
    if (isBottomCollapsed) {
      setIsBottomCollapsed(false);
    }
    setIsExecuting(true);
    setExecutionEvents([]);

    try {
      // Execute plan with approval
      const approval = {
        confirmed: true,
        approvedAt: Date.now(),
        approvedBy: user?.email || 'user',
        maxRiskLevelConfirmed: 'HIGH'
      };

      const result = await workspaceService.executePlan(
        planToExecute,
        approval,
        workspace?.id,
        undefined,
        undefined,
        agentSessionId || undefined
      );

      const isSuccess = Boolean(result.success && result.summary?.success);
      setPlanningResult(null);
      if (onClearPlan) {
        onClearPlan();
      }

      if (isSuccess) {
        showNotification('success', 'Plan execution completed successfully!');
        window.dispatchEvent(new CustomEvent('agent:execution-result', {
          detail: { success: true, planResult: planToExecute, summary: result.summary }
        }));
      } else {
        const errorReason = result.summary?.error || 'Execution halted with incomplete tasks';
        const diag = (result.diagnosis ? diagnoseAgentError(result) : null) || diagnoseAgentError(errorReason);
        showNotification('error', `[${diag.badge}] ${diag.title}: ${diag.description}`);
        window.dispatchEvent(new CustomEvent('agent:execution-result', {
          detail: { success: false, planResult: planToExecute, summary: result.summary, diagnosis: diag }
        }));
      }
      
      // Refresh files and audit logs
      const filesData = await workspaceService.listFiles(workspace?.id);
      const seenPaths = new Set<string>();
      const uniqueEntries: WorkspaceDirectoryEntry[] = [];
      for (const e of filesData.entries || []) {
        const norm = (e.path || '').replace(/\/+/g, '/');
        if (norm && !seenPaths.has(norm)) {
          seenPaths.add(norm);
          uniqueEntries.push({ ...e, path: norm });
        }
      }
      setEntries(uniqueEntries);
      const logs = await workspaceService.getAuditLogs(workspace?.id);
      setAuditLogs(logs);

      // If active file was modified, reload it (skip if active path is a folder)
      if (activeFilePath) {
        const isDir = uniqueEntries.some(e => e.path === activeFilePath && e.isDirectory);
        if (!isDir) {
          try {
            const reloaded = await workspaceService.readFile(activeFilePath, workspace?.id);
            setActiveFile(reloaded);
          } catch {
            // ignore
          }
        }
      }
    } catch (err: unknown) {
      const diag = diagnoseAgentError(err);
      showNotification('error', `[${diag.badge}] ${diag.title}: ${diag.description}`);
      window.dispatchEvent(new CustomEvent('agent:execution-result', {
        detail: { success: false, planResult: planToExecute, diagnosis: diag }
      }));
    } finally {
      setIsExecuting(false);
    }
  };

  const handleStopExecution = async (executionId: string) => {
    try {
      const res = await workspaceService.stopExecution(executionId);
      setIsExecuting(false);
      const hasUnresolvedRemote =
        (res.commandCancellation?.unconfirmed || 0) > 0 ||
        (res.commandCancellation?.unknown || 0) > 0 ||
        (res.commandCancellation?.failed || 0) > 0;
      if (hasUnresolvedRemote || res.remoteTerminated === false && (res.commandCancellation?.attempted || 0) > 0) {
        const level = (res.commandCancellation?.failed || 0) > 0 ? 'error' : 'info';
        showNotification(level, res.message || 'Local execution stopped, but remote command termination is unconfirmed.');
      } else {
        showNotification('success', res.message || 'Execution aborted by user.');
      }
    } catch (err: any) {
      showNotification('error', `Failed to stop: ${err.message}`);
    }
  };

  const isDark = theme === 'dark';

  // Collect all workspace file paths for context picker
  const allWorkspaceFilePaths = React.useMemo(() => {
    return entries
      .filter((item) => !item.isDirectory)
      .map((item) => item.path);
  }, [entries]);

  const isWorkspaceReady = Boolean(
    workspace?.id && sandboxCaps.enabled && sandboxCaps.canExecute && !workspaceError
  );
  const sandboxDisabledReason =
    workspaceError?.message ||
    sandboxCaps.reason ||
    'Remote sandbox workspace is currently disabled or unavailable.';

  if (isInitialConnecting) {
    return (
      <WorkspaceConnectingScreen
        theme={theme}
        isLoaded={!isLoading && sandboxCaps.state !== 'CHECKING'}
        onSkip={() => setIsInitialConnecting(false)}
        provider={sandboxCaps.provider !== 'unknown' ? sandboxCaps.provider : undefined}
        workingDirectory={workspace?.workingDirectory}
        statusLabel={
          sandboxCaps.state === 'CHECKING'
            ? 'Checking server sandbox availability...'
            : sandboxCaps.canExecute
            ? 'Connecting to configured remote workspace...'
            : sandboxDisabledReason
        }
      />
    );
  }

  return (
    <div className={`h-full flex flex-col ${isDark ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-100 text-slate-900'}`}>
      {/* Workspace Top Navigation / Status Header */}
      <div className={`px-4 py-2.5 border-b flex items-center justify-between ${isDark ? 'bg-zinc-900/80 border-zinc-800' : 'bg-white border-slate-200 shadow-xs'}`}>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <FolderCode className="w-5 h-5 text-indigo-400" />
            <span className="font-bold text-sm tracking-tight text-zinc-100">
              {workspace?.name || 'Sandbox Workspace'}
            </span>
          </div>

          {/* Status Badge */}
          <span
            className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider flex items-center gap-1 ${
              isExecuting || workspace?.status === 'RUNNING'
                ? 'bg-amber-950/80 text-amber-300 border border-amber-700/60 animate-pulse'
                : !isWorkspaceReady || workspaceError || workspace?.status === 'ERROR'
                ? 'bg-rose-950/80 text-rose-300 border border-rose-700/60'
                : workspace?.status
                ? 'bg-emerald-950/80 text-emerald-300 border border-emerald-700/60'
                : 'bg-zinc-800 text-zinc-400 border border-zinc-700/60'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
            {isExecuting
              ? 'RUNNING'
              : sandboxCaps.state === 'DISABLED'
              ? 'DISABLED'
              : sandboxCaps.state === 'UNCONFIGURED'
              ? 'UNCONFIGURED'
              : workspaceError
              ? 'UNAVAILABLE'
              : workspace?.status || 'DISCONNECTED'}
          </span>

          {/* Provider pill */}
          <span className="text-[11px] px-2 py-0.5 rounded bg-zinc-800/80 text-zinc-400 font-mono hidden sm:inline-flex items-center gap-1">
            <Server className="w-3 h-3 text-zinc-500" />
            {workspace?.provider || (sandboxCaps.provider !== 'unknown' ? sandboxCaps.provider : 'unconfigured')}
          </span>

          {/* Working directory */}
          {workspace?.workingDirectory && (
            <span className="text-[11px] text-zinc-500 font-mono hidden md:inline">
              {workspace.workingDirectory}
            </span>
          )}
        </div>

        {/* Quick actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsFileExplorerCollapsed((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded border transition-colors flex items-center gap-1.5 text-xs font-semibold ${
              !isFileExplorerCollapsed
                ? 'bg-indigo-600/20 text-indigo-300 border-indigo-500/40'
                : isDark
                ? 'border-zinc-700 hover:bg-zinc-800 text-zinc-400'
                : 'border-slate-300 hover:bg-slate-200 text-slate-600'
            }`}
            title={isFileExplorerCollapsed ? 'Show File Explorer' : 'Hide File Explorer'}
          >
            <Folder className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Files</span>
          </button>

          <button
            type="button"
            onClick={() => setIsAgentPanelCollapsed((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded border transition-colors flex items-center gap-1.5 text-xs font-semibold ${
              !isAgentPanelCollapsed
                ? 'bg-indigo-600/20 text-indigo-300 border-indigo-500/40'
                : isDark
                ? 'border-zinc-700 hover:bg-zinc-800 text-zinc-400'
                : 'border-slate-300 hover:bg-slate-200 text-slate-600'
            }`}
            title={isAgentPanelCollapsed ? 'Show Workspace Agent Panel' : 'Hide Workspace Agent Panel'}
          >
            <Bot className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Agent</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (isAgentPanelCollapsed) setIsAgentPanelCollapsed(false);
              setIsAgentPanelMaximized((prev) => !prev);
            }}
            className={`px-2.5 py-1.5 rounded border transition-colors flex items-center gap-1.5 text-xs font-semibold ${
              isAgentPanelMaximized
                ? 'bg-indigo-600 text-white border-indigo-500 shadow-xs'
                : isDark
                ? 'border-zinc-700 hover:bg-zinc-800 text-zinc-400'
                : 'border-slate-300 hover:bg-slate-200 text-slate-600'
            }`}
            title={isAgentPanelMaximized ? 'Minimize Agent View' : 'Maximize Agent View'}
          >
            {isAgentPanelMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{isAgentPanelMaximized ? 'Minimize' : 'Maximize'}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadWorkspaceData(true)}
            className={`p-1.5 rounded border transition-colors ${
              isDark ? 'border-zinc-700 hover:bg-zinc-800 text-zinc-300' : 'border-slate-300 hover:bg-slate-200 text-slate-700'
            } ${isLoading ? 'animate-spin' : ''}`}
            title="Recheck Sandbox & Refresh Workspace"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Truthful Cloud Sandbox Error Banner */}
      {workspaceError && (
        <div
          role="alert"
          className={`px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-3 text-xs ${
            isDark
              ? 'bg-rose-950/40 border-rose-800/60 text-rose-200'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <span className="font-bold uppercase tracking-wider text-[10px] mr-2 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-mono">
                {workspaceError.code || 'SANDBOX_UNAVAILABLE'}
              </span>
              <span className="font-semibold mr-1.5">{workspaceError.title || 'Cloud Sandbox Unavailable'}:</span>
              <span className="opacity-90 break-words">{workspaceError.message}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadWorkspaceData(true)}
            className="px-2.5 py-1 rounded text-[11px] font-semibold bg-rose-600/80 hover:bg-rose-500 text-white transition-colors shrink-0"
          >
            Recheck Availability
          </button>
        </div>
      )}

      {/* Main Multi-Pane Layout */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden relative">
        {/* Left: File Explorer */}
        <div className={`${isFileExplorerCollapsed ? 'w-10' : 'w-full md:w-60'} shrink-0 h-48 md:h-full transition-all`}>
          <FileExplorer
            entries={entries}
            activeFilePath={activeFilePath}
            onSelectFile={handleSelectFile}
            onCreateFile={handleCreateFile}
            onCreateDirectory={handleCreateDirectory}
            onRenameFile={handleRenameFile}
            onDeleteFile={handleDeleteFile}
            onDeleteDirectory={handleDeleteDirectory}
            onRefresh={() => void loadWorkspaceData(true)}
            isLoading={isLoading}
            theme={theme}
            isCollapsed={isFileExplorerCollapsed}
            onToggleCollapse={() => setIsFileExplorerCollapsed((prev) => !prev)}
            isWorkspaceReady={isWorkspaceReady}
            disabledReason={sandboxDisabledReason}
          />
        </div>

        {/* Right Area: Code Editor (Top) + Bottom Pane (Timeline / Terminal / Audit) */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {/* Top Half: Code Editor */}
          <div className="flex-1 overflow-hidden min-h-[160px]">
            <CodeEditor
              activeFile={activeFile}
              openFiles={openFiles}
              onSelectFile={handleSelectFile}
              onCloseFile={handleCloseFile}
              onSaveFile={handleSaveFile}
              onRunCode={handleRunFile}
              isAgentCoding={isExecuting}
              isRunningCode={isRunningCode}
              theme={theme}
              isWorkspaceReady={isWorkspaceReady}
              disabledReason={sandboxDisabledReason}
            />
          </div>

          {/* Bottom Pane (Terminal / Audit / Diff Review) */}
          <div
            className={`border-t flex flex-col overflow-hidden transition-all duration-200 ${
              isBottomMaximized
                ? 'fixed md:absolute inset-0 z-30 w-full h-full'
                : isBottomCollapsed
                ? 'h-9 shrink-0'
                : 'h-72 shrink-0'
            } ${
              isDark ? 'border-zinc-800 bg-zinc-950 text-zinc-100' : 'border-slate-200 bg-white text-slate-900'
            }`}
          >
            {/* Bottom Tabs Switcher Header */}
            <div className={`flex items-center justify-between border-b px-2 h-9 shrink-0 ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-slate-200 bg-slate-100'}`}>
              <div className="flex items-center h-full">
                <button
                  type="button"
                  onClick={() => {
                    setBottomTab('terminal');
                    if (isBottomCollapsed) setIsBottomCollapsed(false);
                  }}
                  className={`flex items-center gap-1.5 px-3 h-full text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                    bottomTab === 'terminal'
                      ? 'border-indigo-500 text-indigo-400 bg-zinc-950/60'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Terminal className="w-3.5 h-3.5" />
                  Workspace Terminal
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setBottomTab('audit');
                    if (isBottomCollapsed) setIsBottomCollapsed(false);
                  }}
                  className={`flex items-center gap-1.5 px-3 h-full text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                    bottomTab === 'audit'
                      ? 'border-sky-500 text-sky-400 bg-zinc-950/60'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <History className="w-3.5 h-3.5" />
                  File Audit Log
                  {auditLogs.length > 0 && (
                    <span className="text-[10px] px-1 rounded-full bg-zinc-800 text-zinc-400 font-mono">
                      {auditLogs.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setBottomTab('changes');
                    if (isBottomCollapsed) setIsBottomCollapsed(false);
                  }}
                  className={`flex items-center gap-1.5 px-3 h-full text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                    bottomTab === 'changes'
                      ? 'border-indigo-500 text-indigo-400 bg-zinc-950/60'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <GitCommit className="w-3.5 h-3.5" />
                  Diff & Review
                  {changeSets.some((c) => c.status === 'PROPOSED' || c.status === 'CONFLICT') && (
                    <span className="text-[10px] px-1 rounded-full bg-amber-900/80 text-amber-300 font-mono">
                      {changeSets.filter((c) => c.status === 'PROPOSED' || c.status === 'CONFLICT').length}
                    </span>
                  )}
                </button>
              </div>

              {/* Right: Maximize / Minimize & Collapse Controls */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleMaximizeBottom}
                  title={isBottomMaximized ? 'Minimize Terminal (Esc)' : 'Maximize Terminal View'}
                  className={`px-2 py-1 rounded transition-colors flex items-center gap-1 text-xs font-medium ${
                    isBottomMaximized
                      ? 'bg-indigo-600 text-white hover:bg-indigo-500 shadow-xs'
                      : isDark
                      ? 'hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                      : 'hover:bg-slate-200 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {isBottomMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline text-[10px] font-medium">{isBottomMaximized ? 'Minimize' : 'Maximize'}</span>
                </button>

                {!isBottomMaximized && (
                  <button
                    type="button"
                    onClick={handleToggleCollapseBottom}
                    title={isBottomCollapsed ? 'Expand panel' : 'Collapse panel to header'}
                    className={`p-1 rounded transition-colors ${
                      isDark ? 'hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200' : 'hover:bg-slate-200 text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {isBottomCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            </div>

            {/* Bottom Tab Content */}
            <div className={`flex-1 overflow-hidden ${isBottomCollapsed ? 'hidden' : ''}`}>
              <div className={bottomTab === 'terminal' ? 'h-full flex flex-col' : 'hidden'}>
                <WorkspaceTerminal
                  workingDirectory={workspace?.workingDirectory || '/home/user/workspace'}
                  onRunCommand={handleRunCommand}
                  onSendCommandInput={(sessionId, input) => workspaceService.sendCommandInput(sessionId, input)}
                  onAbortCommand={(sessionId) => workspaceService.abortCommandWithOutcome(sessionId)}
                  files={entries}
                  theme={theme}
                  isAgentCoding={isExecuting}
                  onToggleMaximize={handleToggleMaximizeBottom}
                  isMaximized={isBottomMaximized}
                  externalCommand={terminalExternalCmd}
                  onClearExternalCommand={() => setTerminalExternalCmd(null)}
                  sessionId={agentSessionId}
                  workspaceId={workspace?.id}
                  workspaceStatus={!isWorkspaceReady ? 'ERROR' : workspace?.status || null}
                  sandboxUnavailableReason={!isWorkspaceReady ? sandboxDisabledReason : null}
                  isWorkspaceReady={isWorkspaceReady}
                  activeExecutionId={activeTerminalExecutionId}
                  onClearActiveExecutionId={() => setActiveTerminalExecutionId(null)}
                />
              </div>

              {bottomTab === 'audit' && (
                <AuditLogViewer
                  logs={auditLogs}
                  onSelectFileDiff={(filePath) => handleSelectFile(filePath)}
                  theme={theme}
                />
              )}

              {bottomTab === 'changes' && (
                <div className="h-full overflow-y-auto p-4 max-w-4xl mx-auto space-y-4 font-mono text-xs">
                  {changeSets.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center p-8 text-center select-none text-zinc-500">
                      <GitCommit className="w-10 h-10 mb-2 opacity-30 text-indigo-400" />
                      <h4 className="text-xs font-semibold text-zinc-300 mb-1">No Pending Changes</h4>
                      <p className="text-xs max-w-sm text-zinc-500">
                        When the Agent proposes file edits, unified diffs will appear here and in the Agent Panel for your review before workspace application.
                      </p>
                    </div>
                  ) : (
                    changeSets.map((cs) => (
                      <ChangeSetReview
                        key={cs.changeSetId}
                        changeSet={cs}
                        onApply={handleApplyChangeSet}
                        onReject={handleRejectChangeSet}
                        onOpenFileDiff={(file) => handleSelectFile(file.path)}
                        theme={theme}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Area: Workspace Agent Panel */}
        <AgentPanel
          workspaceId={workspace?.id}
          workspaceName={workspace?.name}
          theme={theme}
          isCollapsed={isAgentPanelCollapsed}
          onToggleCollapse={() => setIsAgentPanelCollapsed((prev) => !prev)}
          isMaximized={isAgentPanelMaximized}
          onToggleMaximize={() => {
            if (isAgentPanelCollapsed) setIsAgentPanelCollapsed(false);
            setIsAgentPanelMaximized((prev) => !prev);
          }}
          onOpenFile={handleSelectFile}
          onViewInTerminal={handleViewInTerminal}
          currentFile={activeFilePath || undefined}
          openFiles={openFiles.map((f) => f.path)}
          allWorkspaceFiles={allWorkspaceFilePaths}
          initialSessionId={initialHandoff?.sessionId || agentSessionId || undefined}
          onSessionResolved={handleSessionResolved}
          activePlanContext={activePlanContext}
          initialHandoff={initialHandoff}
          onClearHandoff={onClearHandoff}
          onContinueInChat={onContinueInChat}
          currentPlanResult={planningResult}
          isExecutingPlan={isExecuting}
          onExecutePlan={handleExecutePlan}
          onRejectPlan={() => {
            setPlanningResult(null);
            if (onClearPlan) {
              onClearPlan();
            }
          }}
          onRefreshWorkspace={() => void loadWorkspaceData(false)}
          isWorkspaceReady={isWorkspaceReady}
          sandboxState={sandboxCaps.state}
          sandboxDisabledReason={sandboxDisabledReason}
        />
      </div>
    </div>
  );
};
