import { SandboxExecutionError, isSandboxExecutionError } from '../../../../agent/workspace/SandboxContract.js';
import { Tool } from '../../../../agent/tools/Tool.js';
import { ToolDescriptor } from '../../../../agent/tools/ToolDescriptor.js';
import { ToolLifecycleState } from '../../../../agent/tools/ToolLifecycle.js';
import { ExecutionContext } from '../../../../agent/runtime/ExecutionContext.js';
import { WorkspacePathError } from '../../../../agent/workspace/WorkspaceTypes.js';
import { TerminalEventData } from '../../../../agent/session/AgentSessionEvents.js';
import { txWithUser } from '../../../controllers/utils.js';
import { di } from '../../../di.js';
import { redactSandboxSecrets } from '../../../workspace/workspacePolicy.js';
import { generateSafeCorrelationId, sanitizeServerErrorMessage } from '../../../utils/publicError.js';
import { WorkspaceService, globalWorkspaceService } from '../../workspace/WorkspaceService.js';

export class BaseToolAdapter implements Tool {
  constructor(
    private descriptor: ToolDescriptor,
    private executor: (input: any, context: ExecutionContext) => Promise<any>
  ) {}
  getDescriptor(): ToolDescriptor {
    return this.descriptor;
  }
  getState(): ToolLifecycleState {
    return ToolLifecycleState.READY;
  }
  async initialize(): Promise<void> {}
  async execute(context: ExecutionContext, input: unknown): Promise<unknown> {
    return this.executor(input, context);
  }
  async cleanup(): Promise<void> {}
}

function buildToolErrorResponse(err: unknown, extra: Record<string, unknown> = {}) {
  const correlationId = generateSafeCorrelationId('tool');
  const safeMsg = sanitizeServerErrorMessage(err, 'Workspace tool execution failed');
  if (isSandboxExecutionError(err)) {
    return {
      status: 'error',
      code: err.code,
      category: err.category,
      statusCode: err.statusCode,
      error: safeMsg,
      correlationId,
      ...extra,
    };
  }
  if (err instanceof WorkspacePathError || (err as { name?: string })?.name === 'WorkspacePathError') {
    return {
      status: 'error',
      code: 'WORKSPACE_PATH_INVALID',
      category: 'WORKSPACE',
      statusCode: 400,
      error: safeMsg,
      correlationId,
      ...extra,
    };
  }
  return {
    status: 'error',
    code: 'EXECUTION_FAILED',
    error: safeMsg,
    correlationId,
    ...extra,
  };
}

export class ToolExecutionAdapter {
  private workspaceService: WorkspaceService;

  constructor(
    private payload: any = {},
    private sendEvent: (type: string, data: any) => void = () => {},
    workspaceService?: WorkspaceService
  ) {
    this.workspaceService = workspaceService || globalWorkspaceService;
  }

  private resolveAuthenticatedUserId(context?: ExecutionContext): string {
    const candidate =
      (this.payload && typeof this.payload === 'object' ? this.payload.id || this.payload.userId : undefined) ||
      (context as (ExecutionContext & { userId?: string }) | undefined)?.userId;

    if (!candidate || typeof candidate !== 'string' || candidate === 'default_user') {
      throw new SandboxExecutionError(
        'WORKSPACE_ACCESS_DENIED',
        'Authenticated user identity is required for sandboxed workspace tool execution.',
        { statusCode: 403 }
      );
    }
    return candidate;
  }

  private resolveWorkspaceId(explicitWorkspaceId: string | undefined, context?: ExecutionContext): string | undefined {
    const candidate =
      explicitWorkspaceId ||
      context?.workspaceId ||
      context?.workspaceRef?.id ||
      (this.payload && typeof this.payload === 'object' ? this.payload.workspaceId : undefined);
    return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
  }

  createProposeKnowledgeTool(): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'proposeKnowledge', version: '1.0.0', description: 'Propose a new knowledge memory node.' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: { content: { type: 'string' }, reason: { type: 'string' } },
          required: ['content', 'reason'],
        },
      },
      permissions: [],
      capabilities: [],
    };

    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const userId = this.resolveAuthenticatedUserId(context);
      const { content, reason } = args || {};
      const { knowledgeProposals } = await import('../../../db/schema.js');
      await txWithUser(userId, async (tx: any) => {
        await tx.insert(knowledgeProposals).values({
          userId,
          actionType: 'INSERT',
          proposedContent: content,
          reason: reason || 'AI Auto-Proposed',
          status: 'PENDING',
        });
      });
      this.sendEvent('status', {
        message: `💡 AI auto-proposed a new knowledge memory! (Content length: ${content?.length || 0})`,
      });
      this.sendEvent('system_event', { type: 'knowledge_proposal_created' });
      return { status: 'success' };
    });
  }

  createExecuteCodeTool(): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'execute_code', version: '1.0.0', description: 'Execute code inside isolated cloud sandbox.' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: { code: { type: 'string' }, language: { type: 'string' } },
          required: ['code', 'language'],
        },
      },
      permissions: [],
      capabilities: [],
    };

    return new BaseToolAdapter(descriptor, async (args: any, context?: ExecutionContext) => {
      const { code, language } = args || {};
      const langDisp = language || 'javascript';
      const targetLang = String(langDisp).toLowerCase();

      const executionId = context?.executionId || this.payload?.executionId || `cmd_${Date.now()}`;
      const sessionId = (context as (ExecutionContext & { sessionId?: string }) | undefined)?.sessionId || this.payload?.sessionId;
      const wsId = this.resolveWorkspaceId(undefined, context);
      const cmdDisplay =
        targetLang === 'bash' || targetLang === 'sh'
          ? String(code || '')
          : `${targetLang === 'python' || targetLang === 'py' ? 'python3' : targetLang} (${String(code || '')
              .slice(0, 40)
              .replace(/\n/g, ' ')})`;

      const emitTerminal = (data: TerminalEventData): void => {
        const termPayload = {
          ...data,
          command: cmdDisplay,
          executionId,
        };
        try {
          this.sendEvent('terminal_event', termPayload);
        } catch {
          // Non-blocking
        }
        if (sessionId) {
          try {
            di.agentSessionService.emitSessionEvent({
              type: 'terminal_event',
              sessionId,
              executionId,
              workspaceId: wsId,
              timestamp: Date.now(),
              data: termPayload,
            });
          } catch {
            // Non-blocking
          }
        }
      };

      emitTerminal({
        type: 'terminal_started',
        command: cmdDisplay,
        executionId,
      });

      this.sendEvent('status', { message: `🚀 Sandbox Executing ${langDisp}...` });
      this.sendEvent('text', `\n\n\`\`\`${langDisp}\n${code}\n\`\`\`\n\n\`\`\`ansi\n`);

      const startTime = Date.now();

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        const res = await this.workspaceService.executeCode(userId, wsId, String(code ?? ''), targetLang, {
          userId,
          sessionId,
          executionId,
          onStdout: (chunk: string) => {
            emitTerminal({
              type: 'terminal_output',
              stream: 'stdout',
              chunk,
              line: chunk,
            });
          },
          onStderr: (chunk: string) => {
            emitTerminal({
              type: 'terminal_output',
              stream: 'stderr',
              chunk,
              line: chunk,
            });
          },
        });

        let fullOutput = res.stdout || '';
        if (res.stderr) {
          fullOutput += (fullOutput ? '\n' : '') + res.stderr;
        }
        if (!fullOutput.trim()) {
          fullOutput = 'Code executed successfully with no output.';
        }

        const durationMs = res.durationMs ?? Date.now() - startTime;
        const isSuccess = res.exitCode === 0;

        emitTerminal({
          type: isSuccess ? 'terminal_exit' : 'terminal_error',
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          durationMs,
          error: isSuccess ? undefined : res.stderr || `Command exited with code ${res.exitCode}`,
        });

        if (sessionId && executionId) {
          di.agentSessionService
            .recordExecution(
              sessionId,
              {
                executionId,
                command: cmdDisplay,
                cwd: wsId,
                workspaceId: wsId,
                stdout: res.stdout,
                stderr: res.stderr,
                exitCode: res.exitCode,
                status: isSuccess ? 'success' : 'error',
                durationMs,
                startedAt: startTime,
                completedAt: Date.now(),
                timestamp: Date.now(),
              },
              userId
            )
            .catch(() => {});
        }

        this.sendEvent('text', fullOutput);
        this.sendEvent('text', `\n\`\`\`\n\n`);
        return {
          status: isSuccess ? 'success' : 'error',
          output: fullOutput,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode,
          error: isSuccess ? undefined : res.stderr || `Execution failed with exit code ${res.exitCode}`,
        };
      } catch (err) {
        const failure = buildToolErrorResponse(err, { exitCode: 1 });
        emitTerminal({
          type: 'terminal_error',
          exitCode: 1,
          error: failure.error,
          stderr: failure.error,
          durationMs: Date.now() - startTime,
        });
        this.sendEvent('text', `\nExecution error [${failure.code}]: ${failure.error}\n\`\`\`\n\n`);
        return failure;
      }
    });
  }

  createReadGithubRepoTool(): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'read_github_repo', version: '1.0.0', description: 'Read a GitHub repo.' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: {
            repoUrl: { type: 'string' },
            filesToRead: { type: 'array', items: { type: 'string' } },
          },
          required: ['repoUrl'],
        },
      },
      permissions: [],
      capabilities: [],
    };

    return new BaseToolAdapter(descriptor, async (args: any) => {
      const { repoUrl, filesToRead } = args || {};
      if (!repoUrl || typeof repoUrl !== 'string') {
        const err = 'Please provide a valid GitHub repository URL (e.g., https://github.com/owner/repo).';
        this.sendEvent('text', `\n*GitHub operation notice: ${err}*\n`);
        return { status: 'error', error: err };
      }
      this.sendEvent('status', { message: `🔍 Reading GitHub Repository: ${repoUrl}` });
      const match = repoUrl.match(/github\.com\/([^/]+)\/([^/\s]+)/i);
      if (!match) {
        const err = `Invalid GitHub URL format: "${repoUrl}". Expected format: https://github.com/owner/repo`;
        this.sendEvent('text', `\n*GitHub operation notice: ${err}*\n`);
        return { status: 'error', error: err };
      }
      const owner = match[1];
      const repo = match[2].replace(/\.git$/, '');

      try {
        const defaultBranchUrl = `https://api.github.com/repos/${owner}/${repo}`;
        const repoInfoRes = await fetch(defaultBranchUrl, { headers: { 'User-Agent': 'DevGenie-AI' } });
        if (!repoInfoRes.ok) {
          const err = `Could not access GitHub repository ${owner}/${repo} (${repoInfoRes.status}). Please check that the repository is public and spelled correctly.`;
          this.sendEvent('text', `\n*GitHub operation notice: ${err}*\n`);
          return { status: 'error', error: err };
        }
        const repoInfo = await repoInfoRes.json().catch(() => ({}));
        const defaultBranch = repoInfo.default_branch || 'main';

        const result: any = { status: 'success', owner, repo, defaultBranch };
        if (!filesToRead || filesToRead.length === 0) {
          const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`;
          const treeRes = await fetch(treeUrl, { headers: { 'User-Agent': 'DevGenie-AI' } });
          if (!treeRes.ok) {
            const err = `Could not fetch repository file tree (${treeRes.status}).`;
            this.sendEvent('text', `\n*GitHub operation notice: ${err}*\n`);
            return { status: 'error', error: err };
          }
          const treeData = await treeRes.json().catch(() => ({ tree: [] }));
          result.fileTree = (treeData.tree || [])
            .map((node: any) => node.path)
            .filter((p: string) => !p.startsWith('.git/'));
        } else {
          result.fileContents = {};
          for (const file of filesToRead) {
            const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${file}`;
            const rawRes = await fetch(rawUrl, { headers: { 'User-Agent': 'DevGenie-AI' } });
            if (rawRes.ok) {
              result.fileContents[file] = await rawRes.text();
            } else {
              result.fileContents[file] = `Error: File '${file}' does not exist in repository ${owner}/${repo} (HTTP ${rawRes.status}).`;
            }
          }
        }
        this.sendEvent('text', `\n*Successfully processed GitHub operation for ${repoUrl}*\n`);
        return result;
      } catch (err: any) {
        const errorMsg = `GitHub operation failed: ${err.message}`;
        this.sendEvent('text', `\n*GitHub operation notice: ${errorMsg}*\n`);
        return { status: 'error', error: errorMsg };
      }
    });
  }

  createViewFileTool(workspaceId?: string): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'view_file', version: '1.0.0', description: 'Read a file from sandbox workspace' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: {
            filePath: { type: 'string' },
            TargetFile: { type: 'string' },
            AbsolutePath: { type: 'string' },
            StartLine: { type: 'number' },
            EndLine: { type: 'number' },
          },
        },
      },
      permissions: [],
      capabilities: [],
    };
    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const targetPath = args?.filePath || args?.TargetFile || args?.AbsolutePath || args?.path;
      if (!targetPath) {
        return { status: 'error', code: 'WORKSPACE_PATH_INVALID', error: 'Missing filePath or TargetFile parameter' };
      }
      const wsId = this.resolveWorkspaceId(workspaceId, context);
      this.sendEvent('status', { message: `📖 Reading file: ${targetPath}` });

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        const file = await this.workspaceService.readFile(userId, wsId, targetPath);
        let content = file.content;
        if (args?.StartLine !== undefined || args?.EndLine !== undefined) {
          const lines = content.split('\n');
          const start = Math.max(1, args.StartLine ?? 1);
          const end = args.EndLine ? Math.min(lines.length, args.EndLine) : lines.length;
          content = lines.slice(start - 1, end).join('\n');
        }
        return {
          status: 'success',
          path: file.path,
          name: file.name,
          content,
          size: file.size,
          language: file.language,
          exists: true,
        };
      } catch (err) {
        return buildToolErrorResponse(err, { exists: false, content: '' });
      }
    });
  }

  createCreateFileTool(workspaceId?: string): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'create_file', version: '1.0.0', description: 'Create a new file in sandbox workspace' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: {
            TargetFile: { type: 'string' },
            filePath: { type: 'string' },
            Content: { type: 'string' },
            content: { type: 'string' },
          },
        },
      },
      permissions: [],
      capabilities: [],
    };
    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const targetPath = args?.TargetFile || args?.filePath || args?.path;
      if (!targetPath) {
        return { status: 'error', code: 'WORKSPACE_PATH_INVALID', error: 'Missing TargetFile or filePath parameter' };
      }
      const content = args?.Content ?? args?.content ?? '';
      const wsId = this.resolveWorkspaceId(workspaceId, context);
      this.sendEvent('status', { message: `📝 Creating file: ${targetPath}` });

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        const saved = await this.workspaceService.writeFile(
          userId,
          wsId,
          targetPath,
          String(content),
          'AGENT',
          { taskId: context.taskId, executionId: context.executionId }
        );

        const effSessionId = this.payload?.sessionId || (context as any)?.sessionId;
        const effExecutionId = this.payload?.executionId || context?.executionId;
        if (effSessionId && wsId) {
          try {
            await di.changeSetService.recordFileMutation({
              userId,
              sessionId: effSessionId,
              workspaceId: wsId,
              executionId: effExecutionId,
              path: targetPath,
              operation: 'CREATE',
              beforeContent: '',
              afterContent: String(content),
            });
          } catch (e) {
            console.warn('[ToolExecutionAdapter] Failed to record changeSet for create_file:', e);
          }
        }

        return {
          status: 'success',
          path: saved.path,
          size: saved.size,
          created: true,
        };
      } catch (err) {
        return buildToolErrorResponse(err);
      }
    });
  }

  createEditFileTool(workspaceId?: string): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'edit_file', version: '1.0.0', description: 'Edit or modify a file in sandbox workspace' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: {
            TargetFile: { type: 'string' },
            filePath: { type: 'string' },
            TargetContent: { type: 'string' },
            ReplacementContent: { type: 'string' },
            Content: { type: 'string' },
            instruction: { type: 'string' },
          },
        },
      },
      permissions: [],
      capabilities: [],
    };
    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const targetPath = args?.TargetFile || args?.filePath || args?.path;
      if (!targetPath) {
        return { status: 'error', code: 'WORKSPACE_PATH_INVALID', error: 'Missing TargetFile or filePath parameter' };
      }
      const wsId = this.resolveWorkspaceId(workspaceId, context);
      this.sendEvent('status', { message: `✏️ Editing file: ${targetPath}` });

      const targetContent = args?.TargetContent ?? args?.targetContent;
      const replacementContent = args?.ReplacementContent ?? args?.replacementContent;

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        const existing = await this.workspaceService.readFile(userId, wsId, targetPath);
        const beforeContent = existing.content;
        let newContent = existing.content;

        if (targetContent !== undefined && replacementContent !== undefined) {
          if (!newContent.includes(targetContent)) {
            return { status: 'error', code: 'EXECUTION_FAILED', error: `TargetContent not found in file: ${targetPath}` };
          }
          newContent = newContent.replace(targetContent, replacementContent);
        } else if (args?.Content !== undefined || args?.content !== undefined) {
          newContent = String(args?.Content ?? args?.content);
        }

        const saved = await this.workspaceService.writeFile(
          userId,
          wsId,
          targetPath,
          newContent,
          'AGENT',
          { taskId: context.taskId, executionId: context.executionId }
        );

        const effSessionId = this.payload?.sessionId || (context as any)?.sessionId;
        const effExecutionId = this.payload?.executionId || context?.executionId;
        if (effSessionId && wsId) {
          try {
            await di.changeSetService.recordFileMutation({
              userId,
              sessionId: effSessionId,
              workspaceId: wsId,
              executionId: effExecutionId,
              path: targetPath,
              operation: 'MODIFY',
              beforeContent,
              afterContent: newContent,
              metadata: { instruction: args?.instruction },
            });
          } catch (e) {
            console.warn('[ToolExecutionAdapter] Failed to record changeSet for edit_file:', e);
          }
        }

        return {
          status: 'success',
          path: saved.path,
          modified: true,
          size: saved.size,
        };
      } catch (err) {
        return buildToolErrorResponse(err);
      }
    });
  }

  createDeleteFileTool(workspaceId?: string): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'delete_file', version: '1.0.0', description: 'Delete a file in sandbox workspace' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: { TargetFile: { type: 'string' }, filePath: { type: 'string' } },
        },
      },
      permissions: [],
      capabilities: [],
    };
    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const targetPath = args?.TargetFile || args?.filePath || args?.path;
      if (!targetPath) {
        return { status: 'error', code: 'WORKSPACE_PATH_INVALID', error: 'Missing TargetFile or filePath parameter' };
      }
      const wsId = this.resolveWorkspaceId(workspaceId, context);
      this.sendEvent('status', { message: `🗑️ Deleting file: ${targetPath}` });

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        let beforeContent = '';
        try {
          const ex = await this.workspaceService.readFile(userId, wsId, targetPath);
          beforeContent = ex.content;
        } catch (readErr) {
          if (readErr instanceof WorkspacePathError || (isSandboxExecutionError(readErr) && readErr.statusCode !== 404)) {
            throw readErr;
          }
        }

        const res = await this.workspaceService.deleteFile(userId, wsId, targetPath, 'AGENT');

        const effSessionId = this.payload?.sessionId || (context as any)?.sessionId;
        const effExecutionId = this.payload?.executionId || context?.executionId;
        if (effSessionId && wsId) {
          try {
            await di.changeSetService.recordFileMutation({
              userId,
              sessionId: effSessionId,
              workspaceId: wsId,
              executionId: effExecutionId,
              path: targetPath,
              operation: 'DELETE',
              beforeContent,
              afterContent: '',
            });
          } catch (e) {
            console.warn('[ToolExecutionAdapter] Failed to record changeSet for delete_file:', e);
          }
        }

        return {
          status: 'success',
          path: res.path,
          deleted: true,
        };
      } catch (err) {
        return buildToolErrorResponse(err);
      }
    });
  }

  createListDirTool(workspaceId?: string): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'list_dir', version: '1.0.0', description: 'List files in sandbox workspace directory' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: {
            DirectoryPath: { type: 'string' },
            dirPath: { type: 'string' },
            path: { type: 'string' },
          },
        },
      },
      permissions: [],
      capabilities: [],
    };
    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const dirPath = args?.DirectoryPath || args?.dirPath || args?.path || '.';
      const wsId = this.resolveWorkspaceId(workspaceId, context);
      this.sendEvent('status', { message: `📁 Listing directory: ${dirPath || '/'}` });

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        const listing = await this.workspaceService.listFiles(userId, wsId, dirPath);
        return {
          status: 'success',
          path: listing.path,
          entries: listing.entries,
          total: listing.total,
        };
      } catch (err) {
        return buildToolErrorResponse(err);
      }
    });
  }

  createRunCommandTool(workspaceId?: string): Tool {
    const descriptor: ToolDescriptor = {
      metadata: { name: 'run_command', version: '1.0.0', description: 'Execute a terminal command in cloud sandbox' },
      schema: {
        inputSchema: {
          type: 'object',
          properties: {
            CommandLine: { type: 'string' },
            command: { type: 'string' },
            Cwd: { type: 'string' },
            cwd: { type: 'string' },
          },
        },
      },
      permissions: [],
      capabilities: [],
    };
    return new BaseToolAdapter(descriptor, async (args: any, context: ExecutionContext) => {
      const command = args?.CommandLine || args?.command;
      if (!command) {
        return { status: 'error', code: 'EXECUTION_FAILED', error: 'Missing CommandLine or command parameter' };
      }
      const wsId = this.resolveWorkspaceId(workspaceId, context);
      const cwd = args?.Cwd || args?.cwd;
      const timeoutMs = args?.WaitMsBeforeAsync || args?.timeoutMs || 30000;
      const executionId =
        context.executionId ||
        (context as any)?.id ||
        this.payload?.executionId ||
        `cmd_${Date.now()}`;
      const sessionId = (context as any)?.sessionId || this.payload?.sessionId;

      this.sendEvent('status', { message: `💻 Running command: ${command}` });

      const emitTerminal = (data: TerminalEventData): void => {
        const termPayload = {
          ...data,
          command,
          executionId,
        };
        try {
          this.sendEvent('terminal_event', termPayload);
        } catch {
          // ignore
        }
        if (sessionId) {
          try {
            di.agentSessionService.emitSessionEvent({
              type: 'terminal_event',
              sessionId,
              executionId,
              workspaceId: wsId,
              timestamp: Date.now(),
              data: termPayload,
            });
          } catch {
            // Ignore event emission failures
          }
        }
      };

      emitTerminal({
        type: 'terminal_started',
        command,
        cwd: cwd || wsId,
        executionId,
      });

      const startTime = Date.now();

      try {
        const userId = this.resolveAuthenticatedUserId(context);
        const res = await this.workspaceService.runCommand(userId, wsId, command, {
          cwd,
          timeoutMs,
          sessionId: executionId || sessionId,
          executionId,
          onStdout: (chunk: string) => {
            emitTerminal({
              type: 'terminal_output',
              stream: 'stdout',
              chunk,
              line: chunk,
            });
          },
          onStderr: (chunk: string) => {
            emitTerminal({
              type: 'terminal_output',
              stream: 'stderr',
              chunk,
              line: chunk,
            });
          },
        });

        const durationMs = Date.now() - startTime;
        const isSuccess = res.exitCode === 0;
        const isAborted = res.exitCode === 130 || (res as any).isAborted;
        const isTimeout = res.exitCode === 124 || (res as any).isTimeout;

        emitTerminal({
          type: isSuccess ? 'terminal_exit' : 'terminal_error',
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          durationMs,
          isAborted,
          isTimeout,
          error: isSuccess ? undefined : res.stderr || `Command exited with code ${res.exitCode}`,
        });

        if (sessionId && executionId) {
          di.agentSessionService
            .recordExecution(
              sessionId,
              {
                executionId,
                command,
                cwd: cwd || wsId,
                workspaceId: wsId,
                stdout: res.stdout,
                stderr: res.stderr,
                exitCode: res.exitCode,
                status: isTimeout ? 'timeout' : isAborted ? 'aborted' : isSuccess ? 'success' : 'error',
                durationMs,
                startedAt: startTime,
                completedAt: Date.now(),
                timestamp: Date.now(),
              },
              userId
            )
            .catch(() => {});
        }

        return {
          status: isSuccess ? 'success' : 'error',
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          isAborted,
          isTimeout,
          error: isSuccess ? undefined : res.stderr || `Command exited with code ${res.exitCode}`,
        };
      } catch (err) {
        const failure = buildToolErrorResponse(err, { exitCode: 1, stdout: '', stderr: '' });
        emitTerminal({
          type: 'terminal_error',
          exitCode: 1,
          error: failure.error,
          stderr: failure.error,
        });
        return { ...failure, stderr: failure.error };
      }
    });
  }

  public async executeTool(
    name: string,
    args: any,
    workspaceDirOrId?: string,
    context?: any
  ): Promise<{ success: boolean; output?: any; error?: string; code?: string }> {
    const wsId =
      workspaceDirOrId ||
      (typeof this.payload === 'string' ? this.payload : this.payload?.workspaceId);
    const dummyContext: ExecutionContext = context || {
      executionId: this.payload?.executionId || `exec_${Date.now()}`,
      sessionId: this.payload?.sessionId,
      userId: this.payload?.id,
      taskId: `task_${Date.now()}`,
      workspaceId: wsId,
      scope: { permissions: [], allowedTools: ['*'] },
    };
    if (!dummyContext.workspaceId) {
      dummyContext.workspaceId = wsId;
    }
    if (!(dummyContext as any).sessionId && this.payload?.sessionId) {
      (dummyContext as any).sessionId = this.payload.sessionId;
    }
    if (!(dummyContext as any).userId && this.payload?.id) {
      (dummyContext as any).userId = this.payload.id;
    }

    this.sendEvent('tool_activity', {
      phase: 'call',
      tool: name,
      args,
    });
    if (this.payload && typeof this.payload.emitSessionEvent === 'function') {
      this.payload.emitSessionEvent({
        type: 'tool_activity',
        sessionId: this.payload.sessionId || 'active_session',
        workspaceId: wsId,
        timestamp: Date.now(),
        data: {
          phase: 'call',
          tool: name,
          args,
        },
      });
    }

    let tool: Tool;
    switch (name) {
      case 'view_file':
      case 'read_file':
        tool = this.createViewFileTool(wsId);
        break;
      case 'create_file':
        tool = this.createCreateFileTool(wsId);
        break;
      case 'edit_file':
        tool = this.createEditFileTool(wsId);
        break;
      case 'delete_file':
        tool = this.createDeleteFileTool(wsId);
        break;
      case 'list_dir':
        tool = this.createListDirTool(wsId);
        break;
      case 'run_command':
        tool = this.createRunCommandTool(wsId);
        break;
      case 'execute_code':
        tool = this.createExecuteCodeTool();
        break;
      case 'proposeKnowledge':
        tool = this.createProposeKnowledgeTool();
        break;
      case 'read_github_repo':
        tool = this.createReadGithubRepoTool();
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    const rawResult: any = await tool.execute(dummyContext, args);
    const hasExitError = rawResult?.exitCode !== undefined && rawResult.exitCode !== 0;
    const isSuccess = rawResult?.status !== 'error' && !rawResult?.error && !hasExitError;
    let output: any = rawResult;
    if (name === 'view_file' || name === 'read_file') {
      output = rawResult?.content !== undefined ? rawResult.content : rawResult;
    } else if (name === 'list_dir') {
      output = rawResult?.entries !== undefined ? rawResult.entries : rawResult;
    } else if (name === 'run_command') {
      output = rawResult?.stdout || rawResult?.stderr || rawResult;
    }

    const failureError = isSuccess
      ? undefined
      : rawResult?.error ||
        rawResult?.stderr ||
        (hasExitError ? `Command failed with exit code ${rawResult.exitCode}` : undefined);

    this.sendEvent('tool_activity', {
      phase: 'result',
      tool: name,
      success: isSuccess,
      result: output,
      error: failureError,
      code: rawResult?.code,
    });
    if (this.payload && typeof this.payload.emitSessionEvent === 'function') {
      this.payload.emitSessionEvent({
        type: 'tool_activity',
        sessionId: this.payload.sessionId || 'active_session',
        workspaceId: wsId,
        timestamp: Date.now(),
        data: {
          phase: 'result',
          tool: name,
          success: isSuccess,
          result: output,
          error: failureError,
          code: rawResult?.code,
        },
      });
    }

    return {
      success: isSuccess,
      output,
      error: failureError,
      code: rawResult?.code,
    };
  }
}
