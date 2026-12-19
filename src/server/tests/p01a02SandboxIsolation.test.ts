import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import express from 'express';
import * as jose from 'jose';
import { router as workspaceRouter } from '../controllers/WorkspaceController.js';
import { router as chatRouter } from '../controllers/ChatController.js';
import {
  DEFAULT_SANDBOX_ROOT,
  MAX_COMMAND_TIMEOUT_MS,
  MAX_FILE_BYTES,
  MAX_OUTPUT_BYTES,
  assertSandboxConfigEnabled,
  clampCommandTimeoutMs,
  isPlaceholderCredential,
  resolveSandboxConfig,
  sliceUtf8Safe,
  truncateBoundedOutput,
} from '../config/sandboxConfig.js';
import { di } from '../di.js';
import {
  MAX_CONTIGUOUS_SECRET_LENGTH,
  MAX_TRACKED_SECRET_LENGTH,
  MIN_TRACKED_SECRET_LENGTH,
  assertValidWorkspaceId,
  collectSandboxSecrets,
  redactSandboxSecrets,
  resolveSandboxWorkspacePath,
  sanitizeSandboxEnv,
} from '../workspace/workspacePolicy.js';
import {
  BoundedStreamAccumulator,
  MAX_TAIL_HOLDBACK_CHARS,
} from '../workspace/boundedOutput.js';
import {
  E2BWorkspace,
  classifyProviderKillResult,
  didRemoteProcessActuallyExitOnWaitError,
  type E2BSandboxFactory,
  type E2BSandboxLike,
} from '../workspace/E2BWorkspace.js';
import { E2BWorkspaceProvider } from '../workspace/E2BWorkspaceProvider.js';
import { ActiveCommandRegistry, activeCommandRegistry } from '../workspace/activeCommandRegistry.js';
import { WorkspaceService, globalWorkspaceService } from '../services/workspace/WorkspaceService.js';
import { ChangeSetService } from '../services/changes/ChangeSetService.js';
import { ToolExecutionAdapter } from '../services/agentIntegration/execution/ToolExecutionAdapter.js';
import { AgentIntegrationService } from '../services/agentIntegration/AgentIntegrationService.js';
import { PlanExecutionService } from '../services/agentIntegration/planning/PlanExecutionService.js';
import { AgentRuntime } from '../../agent/runtime/AgentRuntime.js';
import { createInitialContext } from '../../agent/runtime/ExecutionContext.js';
import { SandboxExecutionError, isSandboxExecutionError } from '../../agent/workspace/SandboxContract.js';
import { WorkspacePathError } from '../../agent/workspace/WorkspaceTypes.js';
import { diagnoseAgentError } from '../../client/utils/agentErrorDiagnostics.js';
import { workspaceService as clientWorkspaceService } from '../../client/services/workspaceService.js';

const ROOT_DIR = process.cwd();

interface TestCaseResult {
  name: string;
  passed: boolean;
  error?: unknown;
}

const results: TestCaseResult[] = [];

async function runCase(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS: ${name}`);
  } catch (err) {
    results.push({ name, passed: false, error: err });
    console.error(`  FAIL: ${name}`, err);
  }
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      entries.push(...walkFiles(full));
    } else if (entry.isFile()) {
      entries.push(full);
    }
  }
  return entries;
}

interface MockSandboxController {
  factory: E2BSandboxFactory;
  files: Map<string, string>;
  dirs: Set<string>;
  symlinks: Map<string, string>;
  executedCommands: Array<{ cmd: string; opts?: any }>;
  executedCode: Array<{ code: string; opts?: any }>;
  stdinWrites: Array<{ pid: number; data: string }>;
  killedPids: number[];
  killedSandboxCount: number;
  setAlive: (alive: boolean) => void;
  setNextCommandHang: (hangMs: number) => void;
  setLargeStdoutBytes: (bytes: number) => void;
}

function createMockE2BSandbox(initial?: {
  files?: Record<string, string>;
  symlinks?: Record<string, string>;
}): MockSandboxController {
  const files = new Map<string, string>(Object.entries(initial?.files || {}));
  const dirs = new Set<string>([DEFAULT_SANDBOX_ROOT]);
  const symlinks = new Map<string, string>(Object.entries(initial?.symlinks || {}));
  const executedCommands: Array<{ cmd: string; opts?: any }> = [];
  const executedCode: Array<{ code: string; opts?: any }> = [];
  const stdinWrites: Array<{ pid: number; data: string }> = [];
  const killedPids: number[] = [];
  let alive = true;
  let killedSandboxCount = 0;
  let nextCommandHangMs = 0;
  let nextLargeStdoutBytes = 0;
  let pidCounter = 100;

  const factory: E2BSandboxFactory = async ({ workspaceId }) => {
    const sandbox: E2BSandboxLike = {
      sandboxId: `sbx_mock_${workspaceId}`,
      isRunning: async () => alive,
      kill: async () => {
        alive = false;
        killedSandboxCount += 1;
      },
      files: {
        makeDir: async (dirPath: string) => {
          const normalized = path.posix.normalize(dirPath).replace(/\/+$/, '');
          const parts = normalized.split('/').filter(Boolean);
          let cur = '';
          for (const part of parts) {
            cur += `/${part}`;
            dirs.add(cur);
          }
        },
        exists: async (targetPath: string) => {
          return files.has(targetPath) || dirs.has(targetPath) || symlinks.has(targetPath);
        },
        getInfo: async (targetPath: string) => {
          if (symlinks.has(targetPath)) {
            return {
              name: path.posix.basename(targetPath),
              path: targetPath,
              type: 'symlink',
              symlinkTarget: symlinks.get(targetPath),
            };
          }
          if (dirs.has(targetPath)) {
            return {
              name: path.posix.basename(targetPath),
              path: targetPath,
              type: 'dir',
            };
          }
          if (files.has(targetPath)) {
            const content = files.get(targetPath) || '';
            return {
              name: path.posix.basename(targetPath),
              path: targetPath,
              type: 'file',
              size: Buffer.byteLength(content, 'utf8'),
            };
          }
          throw new Error(`No such file or directory: ${targetPath}`);
        },
        read: async (targetPath: string) => {
          if (!files.has(targetPath)) {
            throw new Error(`No such file or directory: ${targetPath}`);
          }
          return files.get(targetPath)!;
        },
        write: async (targetPath: string, data: string) => {
          files.set(targetPath, data);
        },
        remove: async (targetPath: string) => {
          files.delete(targetPath);
          dirs.delete(targetPath);
        },
        list: async (dirPath: string) => {
          const normalizedDir = dirPath.endsWith('/') && dirPath !== '/' ? dirPath.slice(0, -1) : dirPath;
          const prefix = normalizedDir === '/' ? '/' : `${normalizedDir}/`;
          const entries: Array<{ name: string; path?: string; type?: unknown; size?: number; symlinkTarget?: string }> = [];
          const seen = new Set<string>();

          for (const [fPath, content] of files.entries()) {
            if (!fPath.startsWith(prefix)) continue;
            const rel = fPath.slice(prefix.length);
            if (!rel || rel.includes('/')) continue;
            seen.add(fPath);
            entries.push({
              name: rel,
              path: fPath,
              type: 'file',
              size: Buffer.byteLength(content, 'utf8'),
            });
          }

          for (const dPath of dirs) {
            if (!dPath.startsWith(prefix)) continue;
            const rel = dPath.slice(prefix.length);
            if (!rel || rel.includes('/') || seen.has(dPath)) continue;
            seen.add(dPath);
            entries.push({ name: rel, path: dPath, type: 'dir' });
          }

          for (const [sPath, target] of symlinks.entries()) {
            if (!sPath.startsWith(prefix)) continue;
            const rel = sPath.slice(prefix.length);
            if (!rel || rel.includes('/') || seen.has(sPath)) continue;
            seen.add(sPath);
            entries.push({ name: rel, path: sPath, type: 'symlink', symlinkTarget: target });
          }

          return entries;
        },
      },
      commands: {
        run: async (cmd: string, opts?: any) => {
          executedCommands.push({ cmd, opts });
          const pid = ++pidCounter;

          if (opts?.background) {
            let aborted = false;
            const waitPromise = new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
              if (nextCommandHangMs > 0) {
                const waitMs = nextCommandHangMs;
                nextCommandHangMs = 0;
                const timer = setTimeout(() => {
                  if (!aborted) {
                    reject(new Error('Command timed out waiting for completion'));
                  }
                }, Math.min(waitMs, opts?.timeoutMs ?? 50));
                if (typeof timer.unref === 'function') timer.unref();
              } else {
                const stdout =
                  nextLargeStdoutBytes > 0
                    ? 'A'.repeat(nextLargeStdoutBytes)
                    : `mock-out:${cmd}`;
                nextLargeStdoutBytes = 0;
                setTimeout(() => {
                  if (aborted) {
                    resolve({ exitCode: 137, stdout: '', stderr: 'Process killed' });
                    return;
                  }
                  opts?.onStdout?.(stdout);
                  resolve({ exitCode: 0, stdout, stderr: '' });
                }, 5);
              }
            });

            return {
              pid,
              sendStdin: async (data: string) => {
                stdinWrites.push({ pid, data });
              },
              kill: async () => {
                aborted = true;
                killedPids.push(pid);
                return true;
              },
              wait: async () => waitPromise,
            };
          }

          const stdout =
            nextLargeStdoutBytes > 0 ? 'B'.repeat(nextLargeStdoutBytes) : `mock-sync:${cmd}`;
          nextLargeStdoutBytes = 0;
          opts?.onStdout?.(stdout);
          return { exitCode: 0, stdout, stderr: '' };
        },
        kill: async (pid: number) => {
          killedPids.push(pid);
          return true;
        },
        sendStdin: async (pid: number, data: string) => {
          stdinWrites.push({ pid, data });
        },
      },
      runCode: async (code: string, opts?: any) => {
        executedCode.push({ code, opts });
        const line = `sandbox-eval:${opts?.language || 'python'}:${code.trim().slice(0, 40)}`;
        opts?.onStdout?.({ line });
        return {
          logs: { stdout: [line], stderr: [] },
          text: line,
        };
      },
    };
    return sandbox;
  };

  return {
    factory,
    files,
    dirs,
    symlinks,
    executedCommands,
    executedCode,
    stdinWrites,
    killedPids,
    get killedSandboxCount() {
      return killedSandboxCount;
    },
    setAlive: (v: boolean) => {
      alive = v;
    },
    setNextCommandHang: (ms: number) => {
      nextCommandHangMs = ms;
    },
    setLargeStdoutBytes: (bytes: number) => {
      nextLargeStdoutBytes = bytes;
    },
  };
}

async function withHttpServer(fn: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api', workspaceRouter);
  app.use('/api', chatRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function runTests() {
  console.log('Running P01-A-02 SEC-02 Sandbox Isolation & Security Regression Suite...');

  const originalEnvSnapshot = {
    USE_EXECUTION_TOOLS: process.env.USE_EXECUTION_TOOLS,
    SANDBOX_PROVIDER: process.env.SANDBOX_PROVIDER,
    E2B_API_KEY: process.env.E2B_API_KEY,
    JWT_SECRET: process.env.JWT_SECRET,
  };

  const restoreEnv = () => {
    for (const [k, v] of Object.entries(originalEnvSnapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  const testSecretRaw = crypto.randomBytes(32).toString('hex');
  const syntheticE2BKey = `e2b_test_${crypto.randomBytes(12).toString('hex')}`;
  const testSecret = new TextEncoder().encode(testSecretRaw);
  const signToken = async (payload: Record<string, any>) =>
    await new jose.SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('10m')
      .sign(testSecret);

  const tokenUserA = await signToken({ id: 'user-a', role: 'USER' });
  const tokenUserB = await signToken({ id: 'user-b', role: 'USER' });

  let parameterizedSubcases = 0;

  try {
    // =========================================================================
    // Category A: Sandbox config & fail-closed checks
    // =========================================================================
    await runCase('Category A1: USE_EXECUTION_TOOLS=false fails closed with EXECUTION_DISABLED', async () => {
      const cfg = resolveSandboxConfig({
        USE_EXECUTION_TOOLS: 'false',
        SANDBOX_PROVIDER: 'e2b',
        E2B_API_KEY: syntheticE2BKey,
      });
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.errorCode, 'EXECUTION_DISABLED');

      const provider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'false', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
      });
      await assert.rejects(
        () => provider.createWorkspace({ id: 'ws_disabled_test', ownerUserId: 'user-a' }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'EXECUTION_DISABLED' && err.statusCode === 503
      );
    });

    await runCase('Category A2: Missing, empty, or placeholder E2B_API_KEY fails closed with SANDBOX_CONFIGURATION_INVALID', async () => {
      // Reviewed synthetic placeholder literals kept unobfuscated intentionally so negative config tests verify rejection
      // (GitGuardian Incident 43439385 reviewed false positive for 'your_e2b_api_key_here').
      assert.equal(isPlaceholderCredential(''), true);
      assert.equal(isPlaceholderCredential('your_e2b_api_key_here'), true);
      assert.equal(isPlaceholderCredential('placeholder-key'), true);

      for (const badKey of [undefined, '', '   ', 'your_e2b_api_key_here', 'dummy_key']) {
        assert.throws(
          () =>
            assertSandboxConfigEnabled({
              USE_EXECUTION_TOOLS: 'true',
              SANDBOX_PROVIDER: 'e2b',
              E2B_API_KEY: badKey,
            }),
          (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_CONFIGURATION_INVALID' && err.statusCode === 503
        );
      }
    });

    await runCase('Category A3: Unsupported SANDBOX_PROVIDER (daytona/modal/local) fails closed with SANDBOX_PROVIDER_UNSUPPORTED', () => {
      for (const badProvider of ['daytona', 'modal', 'local', 'host']) {
        assert.throws(
          () =>
            assertSandboxConfigEnabled({
              USE_EXECUTION_TOOLS: 'true',
              SANDBOX_PROVIDER: badProvider,
              E2B_API_KEY: syntheticE2BKey,
            }),
          (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_PROVIDER_UNSUPPORTED'
        );
      }
    });

    await runCase('Category A4: Sandbox creation failure fails closed (503) with zero host fallback', async () => {
      const failingProvider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async () => {
          throw new Error(`E2B upstream provisioning rejected (${syntheticE2BKey})`);
        },
      });
      const wsService = new WorkspaceService(failingProvider);
      await assert.rejects(
        () => wsService.executeCode('user-a', 'ws_fail_boot', 'print(1)', 'python'),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'SANDBOX_CREATION_FAILED' &&
          err.statusCode === 503 &&
          !err.message.includes(syntheticE2BKey)
      );
    });

    // =========================================================================
    // Category B: Zero host execution / host FS / Judge0
    // =========================================================================
    await runCase('Category B1: Static scan proves zero child_process, os.tmpdir, isLocalPath, ce.judge0.com, default_user, or x-workspace-user-id in runtime server modules', () => {
      const serverSrcFiles = walkFiles(path.join(ROOT_DIR, 'src', 'server')).filter(
        (f) => /\.(ts|tsx|js)$/.test(f) && !f.includes(`${path.sep}tests${path.sep}`)
      );
      for (const filePath of serverSrcFiles) {
        const content = fs.readFileSync(filePath, 'utf-8');
        const rel = path.relative(ROOT_DIR, filePath);
        assert.equal(
          /(?:from\s+['"]|require\s*\(\s*['"]|import\s*\(\s*['"])(?:node:)?child_process['"]|\b(?:execSync|spawnSync|execFile|execFileSync)\b/.test(content),
          false,
          `${rel} must not import or invoke child_process`
        );
        assert.equal(/ce\.judge0\.com/.test(content), false, `${rel} must not call Judge0`);
        assert.equal(/\bisLocalPath\b/.test(content), false, `${rel} must not branch on isLocalPath`);
        assert.equal(
          /req\.headers\[['"](?:x-workspace-user-id|x-session-user-id)['"]\]/i.test(content),
          false,
          `${rel} must not trust spoofable workspace header identity`
        );
      }

      for (const criticalRel of [
        'src/server/workspace/E2BWorkspace.ts',
        'src/server/workspace/E2BWorkspaceProvider.ts',
        'src/server/workspace/activeCommandRegistry.ts',
        'src/server/services/changes/ChangeSetService.ts',
        'src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts',
        'src/server/controllers/WorkspaceController.ts',
        'src/server/controllers/ChatController.ts',
      ]) {
        const content = fs.readFileSync(path.join(ROOT_DIR, criticalRel), 'utf-8');
        assert.equal(/from\s+['"](?:node:)?fs['"]/.test(content), false, `${criticalRel} must not import fs`);
        assert.equal(/os\.tmpdir/.test(content), false, `${criticalRel} must not reference os.tmpdir`);
        assert.equal(
          /(?:\|\||\?\?|(?<![=!])=(?!=)|:)\s*['"]default_user['"]/.test(content),
          false,
          `${criticalRel} must not fall back to 'default_user'`
        );
      }

      // Agent core must remain free of vendor SDKs & host FS/exec
      const agentFiles = walkFiles(path.join(ROOT_DIR, 'src', 'agent')).filter((f) => /\.(ts|tsx|js)$/.test(f));
      for (const filePath of agentFiles) {
        const content = fs.readFileSync(filePath, 'utf-8');
        const rel = path.relative(ROOT_DIR, filePath);
        assert.equal(
          /(?:from\s+['"]|require\s*\(\s*['"]|import\s*\(\s*['"])@e2b\//.test(content),
          false,
          `${rel} must stay free of @e2b vendor SDK imports`
        );
        assert.equal(
          /(?:from\s+['"]|require\s*\(\s*['"]|import\s*\(\s*['"])(?:node:)?child_process['"]|\b(?:execSync|spawnSync|execFile|execFileSync)\b/.test(content),
          false,
          `${rel} must not use child_process`
        );
        assert.equal(/from\s+['"](?:node:)?fs['"]/.test(content), false, `${rel} must not import fs`);
      }
    });

    await runCase('Category B2: ToolExecutionAdapter routes execute_code, run_command, view_file, create_file strictly through WorkspaceService with zero fetch/Judge0 calls', async () => {
      const origFetch = globalThis.fetch;
      let externalFetchCount = 0;
      globalThis.fetch = (async () => {
        externalFetchCount++;
        throw new Error('Unexpected outbound fetch in sandbox tool execution');
      }) as any;

      try {
        // When sandbox is disabled, local-looking workspace path still fails closed via sandbox config
        const disabledProvider = new E2BWorkspaceProvider({
          env: { USE_EXECUTION_TOOLS: 'false', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        });
        const disabledWsSvc = new WorkspaceService(disabledProvider);
        const adapterDisabled = new ToolExecutionAdapter({ id: 'user-a', workspaceId: 'ws_b2_disabled' }, () => {}, disabledWsSvc);
        const ctx = createInitialContext('exec-b2-1', undefined, {
          sessionId: 'sess-b2',
          workspaceId: 'ws_b2_disabled',
          workspaceRef: { id: 'ws_b2_disabled', workingDirectory: os.tmpdir(), createdAt: Date.now() } as any,
        });

        const execRes: any = await adapterDisabled.createExecuteCodeTool().execute(ctx, { code: 'print(1)', language: 'python' });
        assert.equal(execRes.status, 'error');
        assert.equal(execRes.code, 'EXECUTION_DISABLED');

        const cmdRes: any = await adapterDisabled.createRunCommandTool().execute(ctx, { command: 'whoami' });
        assert.equal(cmdRes.status, 'error');
        assert.equal(cmdRes.code, 'EXECUTION_DISABLED');

        const readDisabledRes: any = await adapterDisabled.createViewFileTool().execute(ctx, { path: '/etc/passwd' });
        assert.equal(readDisabledRes.status, 'error');
        assert.equal(readDisabledRes.code, 'EXECUTION_DISABLED');

        const mock = createMockE2BSandbox();
        const enabledProvider = new E2BWorkspaceProvider({
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: mock.factory,
        });
        const enabledWsSvc = new WorkspaceService(enabledProvider);
        const adapterEnabled = new ToolExecutionAdapter({ id: 'user-a', workspaceId: 'ws_b2_enabled' }, () => {}, enabledWsSvc);
        const readPathRes: any = await adapterEnabled.createViewFileTool().execute(ctx, { path: '/etc/passwd' });
        assert.equal(readPathRes.status, 'error');
        assert.equal(readPathRes.code, 'WORKSPACE_PATH_INVALID');

        assert.equal(externalFetchCount, 0);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    // =========================================================================
    // Category C: Workspace identity, auth, & ownership
    // =========================================================================
    await runCase('Category C1: Invalid workspaceId values rejected with WORKSPACE_INVALID (400)', () => {
      for (const badId of ['', '   ', '../bad', '/etc', 'ws/bad', 'ws\\bad', '%2ebad', 'a'.repeat(65), 'ws with space']) {
        assert.throws(
          () => assertValidWorkspaceId(badId),
          (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_INVALID' && err.statusCode === 400
        );
      }
      assert.equal(assertValidWorkspaceId('ws_valid-01'), 'ws_valid-01');
    });

    await runCase('Category C2: Cross-user WorkspaceService operations fail closed with WORKSPACE_ACCESS_DENIED (403)', async () => {
      const mock = createMockE2BSandbox({ files: { [`${DEFAULT_SANDBOX_ROOT}/secret.txt`]: 'user-a-only' } });
      const provider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });
      const wsService = new WorkspaceService(provider);

      // User A establishes ownership
      const file = await wsService.readFile('user-a', 'ws_owner_check', 'secret.txt');
      assert.equal(file.content, 'user-a-only');

      // User B tries readFile, writeFile, runCommand, executeCode, audit log -> 403
      await assert.rejects(
        () => wsService.readFile('user-b', 'ws_owner_check', 'secret.txt'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
      await assert.rejects(
        () => wsService.writeFile('user-b', 'ws_owner_check', 'pwn.txt', 'bad'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
      await assert.rejects(
        () => wsService.runCommand('user-b', 'ws_owner_check', 'ls'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
      await assert.rejects(
        () => wsService.executeCode('user-b', 'ws_owner_check', 'print(1)', 'python'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
      assert.throws(
        () => wsService.getFileAuditLog('user-b', 'ws_owner_check'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
    });

    // =========================================================================
    // Category D: Path safety & symlink traversal prevention
    // =========================================================================
    await runCase('Category D1: Host escape paths, percent-encoded traversal, null bytes, and Windows drives rejected', () => {
      const badPaths = [
        '../etc/passwd',
        'sub/../../etc/shadow',
        '..\\..\\Windows\\System32',
        '/etc/passwd',
        '%2e%2e%2fetc/passwd',
        'safe.txt\0.png',
        'C:\\Windows\\System32\\cmd.exe',
      ];
      for (const bad of badPaths) {
        assert.throws(
          () => resolveSandboxWorkspacePath(bad, DEFAULT_SANDBOX_ROOT),
          (err: unknown) => err instanceof WorkspacePathError
        );
      }
      assert.equal(
        resolveSandboxWorkspacePath('src/app.ts', DEFAULT_SANDBOX_ROOT),
        `${DEFAULT_SANDBOX_ROOT}/src/app.ts`
      );
    });

    await runCase('Category D2: Symlink traversal in E2B sandbox fails closed with WorkspacePathError', async () => {
      const mock = createMockE2BSandbox({
        files: {
          [`${DEFAULT_SANDBOX_ROOT}/normal.txt`]: 'ok',
        },
        symlinks: {
          [`${DEFAULT_SANDBOX_ROOT}/evil_link`]: '/etc/passwd',
        },
      });
      const ws = new E2BWorkspace('ws_symlink_test', {
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });

      await assert.rejects(
        () => ws.readFile('evil_link'),
        (err: unknown) => err instanceof WorkspacePathError
      );
      const listing = await ws.listDir('.');
      assert.equal(listing.entries.some((e) => e.name === 'evil_link'), false);
      assert.equal(listing.entries.some((e) => e.name === 'normal.txt'), true);
    });

    // =========================================================================
    // Category E: ChangeSetService sandbox-only isolation
    // =========================================================================
    await runCase('Category E1: ChangeSetService rejects host paths/os.tmpdir, cross-user actions, and missing WorkspaceService cleanly', async () => {
      const csService = new ChangeSetService();

      await assert.rejects(
        () =>
          csService.recordFileMutation({
            userId: 'user-a',
            sessionId: 'sess-e1',
            workspaceId: os.tmpdir(),
            path: 'file.ts',
            operation: 'CREATE',
            afterContent: 'x',
          }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_INVALID'
      );

      await assert.rejects(
        () =>
          csService.recordFileMutation({
            userId: 'user-a',
            sessionId: 'sess-e1',
            workspaceId: 'ws_cs_valid',
            path: '../escape.ts',
            operation: 'CREATE',
            afterContent: 'x',
          }),
        (err: unknown) => err instanceof WorkspacePathError
      );

      const cs = await csService.recordFileMutation({
        userId: 'user-a',
        sessionId: 'sess-e1',
        workspaceId: 'ws_cs_valid',
        path: 'app.ts',
        operation: 'CREATE',
        afterContent: 'export const x = 1;\n',
      });

      await assert.rejects(
        () => csService.applyChangeSet(cs.changeSetId, { userId: 'user-b', workspaceId: 'ws_cs_valid' }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED'
      );

      // Missing sandbox / disabled workspaceService must NOT mark ChangeSet APPLIED
      const disabledProvider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'false', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
      });
      const disabledWsService = new WorkspaceService(disabledProvider);
      await assert.rejects(
        () =>
          csService.applyChangeSet(cs.changeSetId, {
            userId: 'user-a',
            workspaceId: 'ws_cs_valid',
            workspaceService: disabledWsService,
          }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'EXECUTION_DISABLED'
      );
      assert.equal(csService.getChangeSet(cs.changeSetId)?.status, 'PROPOSED');
    });

    await runCase('Category E2: ChangeSetService apply and reject execute exclusively inside mocked cloud sandbox', async () => {
      const mock = createMockE2BSandbox({
        files: {
          [`${DEFAULT_SANDBOX_ROOT}/mod.ts`]: 'export const v = 1;\n',
        },
      });
      const provider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });
      const wsService = new WorkspaceService(provider);
      const csService = new ChangeSetService();

      const csApply = await csService.recordFileMutation({
        userId: 'user-a',
        sessionId: 'sess-e2',
        workspaceId: 'ws_cs_mock',
        path: 'mod.ts',
        operation: 'MODIFY',
        beforeContent: 'export const v = 1;\n',
        afterContent: 'export const v = 2;\n',
      });
      const applied = await csService.applyChangeSet(csApply.changeSetId, {
        userId: 'user-a',
        workspaceId: 'ws_cs_mock',
        workspaceService: wsService,
      });
      assert.equal(applied.status, 'APPLIED');
      assert.equal(mock.files.get(`${DEFAULT_SANDBOX_ROOT}/mod.ts`), 'export const v = 2;\n');

      const csReject = await csService.recordFileMutation({
        userId: 'user-a',
        sessionId: 'sess-e2',
        workspaceId: 'ws_cs_mock',
        path: 'mod.ts',
        operation: 'MODIFY',
        beforeContent: 'export const v = 2;\n',
        afterContent: 'export const v = 999;\n',
      });
      const rejected = await csService.rejectChangeSet(csReject.changeSetId, {
        userId: 'user-a',
        workspaceId: 'ws_cs_mock',
        workspaceService: wsService,
      });
      assert.equal(rejected.status, 'REJECTED');
      assert.equal(mock.files.get(`${DEFAULT_SANDBOX_ROOT}/mod.ts`), 'export const v = 2;\n');
    });

    // =========================================================================
    // Category F: Positive mocked cloud sandbox flow (WorkspaceService + Tools + PlanExecutionService)
    // =========================================================================
    await runCase('Category F1: Full mocked E2B file lifecycle, runCommand, executeCode, ToolExecutionAdapter & PlanExecutionService', async () => {
      const mock = createMockE2BSandbox();
      const provider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });
      const wsService = new WorkspaceService(provider);

      // File lifecycle + audit logs
      await wsService.writeFile('user-a', 'ws_e2e_mock', 'hello.py', 'print("hi sandbox")', 'USER');
      const readRes = await wsService.readFile('user-a', 'ws_e2e_mock', 'hello.py');
      assert.equal(readRes.content, 'print("hi sandbox")');

      const cmdRes = await wsService.runCommand('user-a', 'ws_e2e_mock', 'pytest -q');
      assert.equal(cmdRes.exitCode, 0);
      assert.ok(cmdRes.stdout.includes('pytest -q'));

      const codeRes = await wsService.executeCode('user-a', 'ws_e2e_mock', 'print(2+2)', 'python');
      assert.equal(codeRes.exitCode, 0);
      assert.ok(codeRes.stdout.includes('sandbox-eval:python'));

      // ToolExecutionAdapter through same WorkspaceService
      const toolAdapter = new ToolExecutionAdapter({ id: 'user-a', workspaceId: 'ws_e2e_mock' }, () => {}, wsService);
      const ctx = createInitialContext('exec-f1', undefined, {
        sessionId: 'sess-f1',
        workspaceId: 'ws_e2e_mock',
      });
      const toolWrite: any = await toolAdapter.createCreateFileTool().execute(ctx, {
        path: 'notes.txt',
        content: 'created via tool',
      });
      assert.equal(toolWrite.status, 'success');
      assert.equal(mock.files.get(`${DEFAULT_SANDBOX_ROOT}/notes.txt`), 'created via tool');

      const toolList: any = await toolAdapter.createListDirTool().execute(ctx, { path: '.' });
      assert.equal(toolList.status, 'success');
      assert.ok(toolList.entries.some((e: any) => e.name === 'notes.txt'));

      // PlanExecutionService built-in view_file propagates path traversal instead of returning empty stub
      const planSvc = new PlanExecutionService(provider);
      const planTraversalResult = await (planSvc as any).pipeline.execute(
        'view_file',
        { path: '../etc/passwd' },
        createInitialContext('exec-plan-f1', undefined, {
          sessionId: 'sess-plan-f1',
          workspaceId: 'ws_e2e_mock',
        })
      );
      assert.equal(planTraversalResult.success, false);
      assert.ok(planTraversalResult.error instanceof WorkspacePathError);
    });

    // =========================================================================
    // Category G: Timeouts, cancellation, expiry, & resource bounds
    // =========================================================================
    await runCase('Category G1: Command timeout maps to EXECUTION_TIMEOUT (504), abort forwards kill(), and expired sandbox fails with SANDBOX_EXPIRED', async () => {
      const mock = createMockE2BSandbox();
      const ws = new E2BWorkspace('ws_limits_test', {
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });

      assert.equal(clampCommandTimeoutMs(999_999), MAX_COMMAND_TIMEOUT_MS);

      mock.setNextCommandHang(500);
      await assert.rejects(
        () => ws.runCommand('sleep 60', { timeoutMs: 20 }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'EXECUTION_TIMEOUT' && err.statusCode === 504
      );

      // Abort forwarding through WorkspaceService activeCommandRegistry -> E2B handle kill()
      const abortProvider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });
      const abortWsSvc = new WorkspaceService(abortProvider);
      mock.setNextCommandHang(1500);
      const abortRunPromise = abortWsSvc.runCommand('user-a', 'ws_abort_test', 'sleep 30', {
        sessionId: 'cmd-abort-sess',
        timeoutMs: 2000,
      });
      await new Promise((r) => setTimeout(r, 25));
      const aborted = await abortWsSvc.abortCommand('user-a', 'cmd-abort-sess');
      assert.equal(aborted, true);
      assert.ok(mock.killedPids.length >= 1);
      await abortRunPromise.catch(() => {});

      // Oversized file write rejected before hitting sandbox
      const oversized = 'x'.repeat(MAX_FILE_BYTES + 10);
      await assert.rejects(
        () => ws.writeFile('huge.txt', oversized),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'RESOURCE_LIMIT_EXCEEDED' && err.statusCode === 400
      );

      // Bounded output truncation
      const bounded = truncateBoundedOutput('Z'.repeat(MAX_OUTPUT_BYTES + 500));
      assert.equal(bounded.truncated, true);
      assert.ok(Buffer.byteLength(bounded.text, 'utf8') <= MAX_OUTPUT_BYTES + 128);

      // Expired sandbox fails closed with SANDBOX_EXPIRED and zero fallback
      mock.setAlive(false);
      await assert.rejects(
        () => ws.readFile('any.txt'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_EXPIRED' && err.statusCode === 503
      );
    });

    // =========================================================================
    // Category H: Secret & host env isolation
    // =========================================================================
    await runCase('Category H1: sanitizeSandboxEnv strips host secrets and redactSandboxSecrets scrubs leaked keys', () => {
      const mockGemini = `AIzaSy${crypto.randomBytes(12).toString('hex')}`;
      const mockE2B = `e2b_redact_${crypto.randomBytes(10).toString('hex')}`;
      const mockBearer = `hdr.${crypto.randomBytes(8).toString('hex')}.sig`;
      const mockJwt = crypto.randomBytes(16).toString('hex');
      const mockEnc = crypto.randomBytes(16).toString('hex');

      const sanitized = sanitizeSandboxEnv({
        JWT_SECRET: mockJwt,
        GEMINI_API_KEY: mockGemini,
        E2B_API_KEY: mockE2B,
        ENCRYPTION_MASTER_KEY: mockEnc,
        DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
        LD_PRELOAD: '/tmp/hook.so',
        SAFE_APP_ENV: 'development',
      });

      assert.equal('JWT_SECRET' in sanitized, false);
      assert.equal('GEMINI_API_KEY' in sanitized, false);
      assert.equal('E2B_API_KEY' in sanitized, false);
      assert.equal('ENCRYPTION_MASTER_KEY' in sanitized, false);
      assert.equal('DATABASE_URL' in sanitized, false);
      assert.equal('LD_PRELOAD' in sanitized, false);
      assert.equal(sanitized.SAFE_APP_ENV, 'development');

      const raw = `Error calling E2B with ${mockE2B} and Bearer ${mockBearer}`;
      const cleaned = redactSandboxSecrets(raw, [mockE2B]);
      assert.equal(cleaned.includes(mockE2B), false);
      assert.equal(cleaned.includes(mockBearer), false);
      assert.ok(cleaned.includes('[REDACTED_SECRET]'));
    });

    // =========================================================================
    // Category I: HTTP endpoint enforcement & client diagnostics / truthfulness
    // =========================================================================
    await runCase('Category I1: HTTP routes enforce Bearer auth, reject query/header spoofing, return 503 EXECUTION_DISABLED & 400/403 codes', async () => {
      process.env.JWT_SECRET = testSecretRaw;
      process.env.USE_EXECUTION_TOOLS = 'false';
      process.env.SANDBOX_PROVIDER = 'e2b';
      process.env.E2B_API_KEY = syntheticE2BKey;

      await withHttpServer(async (baseUrl) => {
        // 1. Spoofed x-workspace-user-id without Bearer -> 401
        const spoofRes = await fetch(`${baseUrl}/api/workspace`, {
          headers: { 'x-workspace-user-id': 'admin-victim' },
        });
        assert.equal(spoofRes.status, 401);

        // 2. Query-string token -> 401 rejected explicitly
        const queryTokenRes = await fetch(`${baseUrl}/api/workspace/events/exec-1?token=${encodeURIComponent(tokenUserA)}`);
        assert.equal(queryTokenRes.status, 401);

        // 3. Disabled execution -> GET /api/workspace/capabilities truthfully reports disabled
        const capRes = await fetch(`${baseUrl}/api/workspace/capabilities`, {
          headers: { Authorization: `Bearer ${tokenUserA}` },
        });
        assert.equal(capRes.status, 200);
        const capBody: any = await capRes.json();
        assert.equal(capBody.health?.enabled, false);
        assert.equal(capBody.health?.code, 'EXECUTION_DISABLED');

        // 4. Disabled execution -> POST /api/execute fails closed 503 EXECUTION_DISABLED
        const execRes = await fetch(`${baseUrl}/api/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenUserA}`,
          },
          body: JSON.stringify({ code: 'print(1)', language: 'python' }),
        });
        assert.equal(execRes.status, 503);
        const execBody: any = await execRes.json();
        assert.equal(execBody.code, 'EXECUTION_DISABLED');

        // 5. Invalid workspaceId -> 400 WORKSPACE_INVALID
        process.env.USE_EXECUTION_TOOLS = 'true';
        const badWsRes = await fetch(`${baseUrl}/api/workspace?workspaceId=${encodeURIComponent('../bad')}`, {
          headers: { Authorization: `Bearer ${tokenUserA}` },
        });
        assert.equal(badWsRes.status, 400);
        const badWsBody: any = await badWsRes.json();
        assert.equal(badWsBody.code, 'WORKSPACE_INVALID');

        // 6. Path traversal via HTTP -> 400 WORKSPACE_PATH_INVALID; then cross-user access -> 403 WORKSPACE_ACCESS_DENIED
        const traversalRes = await fetch(
          `${baseUrl}/api/workspace/file?workspaceId=ws_http_isolated_a&path=${encodeURIComponent('../etc/passwd')}`,
          { headers: { Authorization: `Bearer ${tokenUserA}` } }
        );
        assert.equal(traversalRes.status, 400);
        const traversalBody: any = await traversalRes.json();
        assert.equal(traversalBody.code, 'WORKSPACE_PATH_INVALID');

        const crossTenantRes = await fetch(
          `${baseUrl}/api/workspace/file?workspaceId=ws_http_isolated_a&path=hello.txt`,
          { headers: { Authorization: `Bearer ${tokenUserB}` } }
        );
        assert.equal(crossTenantRes.status, 403);
        const crossTenantBody: any = await crossTenantRes.json();
        assert.equal(crossTenantBody.code, 'WORKSPACE_ACCESS_DENIED');
      });
    });

    await runCase('Category I2: Client diagnoseAgentError classifies sandbox/workspace codes and getActiveWorkspace does NOT fake READY fallback on error', async () => {
      const diagDisabled = diagnoseAgentError('EXECUTION_DISABLED: Cloud sandbox execution is disabled.');
      assert.equal(diagDisabled.category, 'EXECUTION_DISABLED');
      assert.equal(diagDisabled.badge, 'SANDBOX DISABLED');

      const diagDenied = diagnoseAgentError('WORKSPACE_ACCESS_DENIED: Access denied');
      assert.equal(diagDenied.category, 'WORKSPACE_ACCESS_DENIED');
      assert.equal(diagDenied.statusCode, 403);

      const diagPath = diagnoseAgentError('WORKSPACE_PATH_INVALID: Path escapes sandbox root');
      assert.equal(diagPath.category, 'WORKSPACE_PATH_INVALID');
      assert.equal(diagPath.statusCode, 400);

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ code: 'EXECUTION_DISABLED', error: 'Cloud sandbox disabled' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })) as any;

      try {
        await assert.rejects(
          () => clientWorkspaceService.getActiveWorkspace(),
          (err: any) => err?.status === 503 && err?.code === 'EXECUTION_DISABLED'
        );
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    // =========================================================================
    // Category J: R01-R04 Independent Review Corrections Regressions
    // =========================================================================
    await runCase('Category J1 (R01): Fail-closed getInfo/metadata, ancestor symlink traversal across all FS ops, initialFiles, & valid nested writes', async () => {
      // 1. Missing files.getInfo() must fail closed (never claim safe)
      const missingGetInfoMock = createMockE2BSandbox();
      const missingGetInfoWs = new E2BWorkspace('ws_r01_no_getinfo', {
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const sbx = await missingGetInfoMock.factory(opts);
          delete (sbx.files as any).getInfo;
          return sbx;
        },
      });
      await assert.rejects(
        () => missingGetInfoWs.readFile('any.txt'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_CAPABILITY_UNSUPPORTED' && err.statusCode === 503
      );

      // 2. Indeterminate metadata (undefined type without symlinkTarget) & non-NotFound RPC errors fail closed
      const indeterminateWs = new E2BWorkspace('ws_r01_indeterminate', {
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const sbx = await createMockE2BSandbox().factory(opts);
          const origGetInfo = sbx.files.getInfo!.bind(sbx.files);
          sbx.files.getInfo = async (p: string) => {
            if (p.endsWith('/opaque')) return { name: 'opaque', path: p };
            if (p.endsWith('/rpc_err')) throw new Error('EACCES: permission denied');
            return origGetInfo(p);
          };
          return sbx;
        },
      });
      await assert.rejects(
        () => indeterminateWs.writeFile('opaque', 'data'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_UNAVAILABLE'
      );
      await assert.rejects(
        () => indeterminateWs.writeFile('rpc_err/child.txt', 'data'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_UNAVAILABLE'
      );

      // 3. Ancestor symlink traversal rejected across readFile, writeFile (even new files), makeDir, deleteFile, deleteDir, listDir
      const symMock = createMockE2BSandbox({
        files: {
          [`${DEFAULT_SANDBOX_ROOT}/regular.txt`]: 'not-a-dir',
        },
        symlinks: {
          [`${DEFAULT_SANDBOX_ROOT}/symdir`]: '/etc',
        },
      });
      const symWs = new E2BWorkspace('ws_r01_ancestor_sym', {
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: symMock.factory,
      });

      await assert.rejects(() => symWs.writeFile('symdir/newfile.txt', 'pwn'), (e) => e instanceof WorkspacePathError);
      assert.equal(symMock.files.has(`${DEFAULT_SANDBOX_ROOT}/symdir/newfile.txt`), false);
      await assert.rejects(() => symWs.makeDir('symdir/sub'), (e) => e instanceof WorkspacePathError);
      await assert.rejects(() => symWs.readFile('symdir/passwd'), (e) => e instanceof WorkspacePathError);
      await assert.rejects(() => symWs.listDir('symdir'), (e) => e instanceof WorkspacePathError);
      await assert.rejects(() => symWs.deleteFile('symdir/passwd'), (e) => e instanceof WorkspacePathError);
      await assert.rejects(() => symWs.deleteDir('symdir/sub'), (e) => e instanceof WorkspacePathError);
      // Regular file as ancestor component rejected cleanly
      await assert.rejects(() => symWs.writeFile('regular.txt/child.txt', 'bad'), (e) => e instanceof WorkspacePathError);
      await assert.rejects(() => symWs.makeDir('regular.txt/sub'), (e) => e instanceof WorkspacePathError);
      // deleteDir cannot delete regular file; deleteFile cannot delete dir
      await symWs.makeDir('realdir');
      await assert.rejects(
        () => symWs.deleteDir('regular.txt'),
        (err: unknown) => isSandboxExecutionError(err) && err.statusCode === 400
      );
      await assert.rejects(
        () => symWs.deleteFile('realdir'),
        (err: unknown) => isSandboxExecutionError(err) && err.statusCode === 400
      );

      // 4. Valid nested new file creation & readback succeed
      await symWs.writeFile('fresh/nested/app.ts', 'export const ok = true;\n');
      const nestedRead = await symWs.readFile('fresh/nested/app.ts');
      assert.equal(nestedRead.content, 'export const ok = true;\n');

      // 5. initialFiles targeting symlink or ancestor symlink fails closed on sandbox provisioning
      const initSymMock = createMockE2BSandbox({
        symlinks: { [`${DEFAULT_SANDBOX_ROOT}/linked_dir`]: '/etc' },
      });
      const initSymWs = new E2BWorkspace('ws_r01_init_sym', {
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        initialFiles: [{ path: 'linked_dir/evil.txt', content: 'boom' }],
        sandboxFactory: initSymMock.factory,
      });
      await assert.rejects(() => initSymWs.listDir('.'), (e) => e instanceof WorkspacePathError);
      assert.equal(initSymMock.files.has(`${DEFAULT_SANDBOX_ROOT}/linked_dir/evil.txt`), false);
    });

    await runCase('Category J2 (R02): Execution ownership fails closed on unknown IDs, pre-registers before events, isolates SSE & /stop across users', async () => {
      process.env.JWT_SECRET = testSecretRaw;
      process.env.USE_EXECUTION_TOOLS = 'true';
      process.env.SANDBOX_PROVIDER = 'e2b';
      process.env.E2B_API_KEY = syntheticE2BKey;

      const mock = createMockE2BSandbox();
      const provider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: mock.factory,
      });
      const wsService = new WorkspaceService(provider);

      // 1. Unknown execution ID fails closed 403 WORKSPACE_ACCESS_DENIED (no cross-tenant leakage)
      const unknownId = 'exec_does_not_exist_12345';
      let unknownErrMsg = '';
      try {
        wsService.getExecutionSummary('user-b', unknownId);
        assert.fail('Expected getExecutionSummary to fail closed for unknown ID');
      } catch (err) {
        assert.ok(isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403);
        unknownErrMsg = err.message;
      }
      assert.throws(
        () => wsService.getExecutionEvents('user-b', unknownId),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
      assert.throws(
        () => wsService.subscribeExecutionEvents('user-b', unknownId, () => {}),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );
      await assert.rejects(
        () => wsService.stopExecution('user-b', unknownId),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED' && err.statusCode === 403
      );

      // 2. Ownership established synchronously via onExecutionCreated BEFORE events become observable
      let reservedExecId = '';
      let ownerVerifiedBeforeFirstProgress = false;
      const execPromise = wsService.executePlan('user-a', {
        workspaceId: 'ws_r02_owner_a',
        planningResult: {
          goal: { id: 'goal_r02', title: 'R02', description: 'R02', rawPrompt: 'R02', createdAt: Date.now() },
          plan: {
            id: 'plan_r02',
            goalId: 'goal_r02',
            steps: [],
            strategy: 'sequential',
            createdAt: Date.now(),
          },
          validation: { valid: true, errors: [], warnings: [] },
        } as any,
        approval: { confirmed: true, approvedAt: Date.now(), approvedBy: 'user-a' },
        onExecutionCreated: (execId) => {
          reservedExecId = execId;
          // Owner already has access synchronously while foreign user receives identical 403 error
          wsService.assertExecutionOwnership('user-a', execId);
          try {
            wsService.getExecutionEvents('user-b', execId);
            assert.fail('Expected foreign user-b to fail closed during pre-event window');
          } catch (foreignErr) {
            assert.ok(isSandboxExecutionError(foreignErr) && foreignErr.code === 'WORKSPACE_ACCESS_DENIED');
            assert.equal(foreignErr.message, unknownErrMsg); // Identical message prevents executionId enumeration
          }
          ownerVerifiedBeforeFirstProgress = true;
        },
      });
      const summary = await execPromise;
      assert.equal(ownerVerifiedBeforeFirstProgress, true);
      assert.equal(summary.executionId, reservedExecId);

      // Authorized owner can inspect & subscribe; foreign user still denied 403
      const ownerEvents = wsService.getExecutionEvents('user-a', reservedExecId);
      assert.ok(Array.isArray(ownerEvents));
      const receivedEvents: any[] = [];
      const unsub = wsService.subscribeExecutionEvents('user-a', reservedExecId, (ev) => receivedEvents.push(ev));
      unsub();

      // 3. HTTP routes: unknown & foreign execution/events/stop fail closed 403; AgentIntegrationService stop enforces userId
      await withHttpServer(async (baseUrl) => {
        const resExecUnknown = await fetch(`${baseUrl}/api/workspace/execution/exec_nonexistent`, {
          headers: { Authorization: `Bearer ${tokenUserB}` },
        });
        assert.equal(resExecUnknown.status, 403);
        const bodyUnknown: any = await resExecUnknown.json();
        assert.equal(bodyUnknown.code, 'WORKSPACE_ACCESS_DENIED');

        const resSseUnknown = await fetch(`${baseUrl}/api/workspace/events/exec_nonexistent`, {
          headers: { Authorization: `Bearer ${tokenUserB}` },
        });
        assert.equal(resSseUnknown.status, 403);

        const resStopUnknown = await fetch(`${baseUrl}/api/workspace/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserB}` },
          body: JSON.stringify({ executionId: 'exec_nonexistent' }),
        });
        assert.equal(resStopUnknown.status, 403);

        // Authorized SSE stream on globalWorkspaceService
        const gWsAny = globalWorkspaceService as any;
        gWsAny.executionOwners.set('exec_r02_http_a', 'user-a');
        gWsAny.executionEvents.set('exec_r02_http_a', [{ type: 'execution_started', executionId: 'exec_r02_http_a', planId: 'p', timestamp: Date.now() }]);
        try {
          // Foreign user-b denied on HTTP GET /execution/:id and GET /events/:id
          const crossExec = await fetch(`${baseUrl}/api/workspace/execution/exec_r02_http_a`, {
            headers: { Authorization: `Bearer ${tokenUserB}` },
          });
          assert.equal(crossExec.status, 403);
          const crossSse = await fetch(`${baseUrl}/api/workspace/events/exec_r02_http_a`, {
            headers: { Authorization: `Bearer ${tokenUserB}` },
          });
          assert.equal(crossSse.status, 403);

          // Owner user-a succeeds on HTTP /events/:id and terminal event closes + cleans listener cleanly
          const ssePromise = fetch(`${baseUrl}/api/workspace/events/exec_r02_http_a`, {
            headers: { Authorization: `Bearer ${tokenUserA}` },
          });
          setTimeout(() => {
            const ev = { type: 'execution_completed', executionId: 'exec_r02_http_a', planId: 'p', timestamp: Date.now() };
            gWsAny.executionEvents.get('exec_r02_http_a').push(ev);
            gWsAny.eventEmitter.emit('exec_event:exec_r02_http_a', ev);
          }, 30);
          const sseRes = await ssePromise;
          assert.equal(sseRes.status, 200);
          const sseText = await sseRes.text();
          assert.ok(sseText.includes('execution_started'));
          assert.ok(sseText.includes('execution_completed'));
          assert.equal(gWsAny.eventEmitter.listenerCount('exec_event:exec_r02_http_a'), 0);
        } finally {
          gWsAny.executionOwners.delete('exec_r02_http_a');
          gWsAny.executionEvents.delete('exec_r02_http_a');
        }

        // Foreign stop against active AgentIntegrationService execution fails closed 403 without stopping owner execution
        const activeRuntime = new AgentRuntime();
        activeRuntime.createExecution('sess_r02_a', 'exec_agent_r02_a');
        const ownerExec: any = {
          executionId: 'exec_agent_r02_a',
          sessionId: 'sess_r02_a',
          workspaceId: 'ws_agent_r02_a',
          userId: 'user-a',
          abortController: new AbortController(),
          cancelled: false,
          runtime: activeRuntime,
        };
        AgentIntegrationService.activeExecutions.set('exec_agent_r02_a', ownerExec);
        try {
          const crossStopRes = await fetch(`${baseUrl}/api/workspace/stop`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserB}` },
            body: JSON.stringify({ executionId: 'exec_agent_r02_a' }),
          });
          assert.equal(crossStopRes.status, 403);
          assert.equal(ownerExec.cancelled, false);
          assert.equal(AgentIntegrationService.activeExecutions.has('exec_agent_r02_a'), true);

          // Owner can stop cleanly
          const ownerStopRes = await fetch(`${baseUrl}/api/workspace/stop`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
            body: JSON.stringify({ executionId: 'exec_agent_r02_a' }),
          });
          assert.equal(ownerStopRes.status, 200);
          assert.equal(ownerExec.cancelled, true);
        } finally {
          AgentIntegrationService.activeExecutions.delete('exec_agent_r02_a');
        }
      });
    });

    await runCase('Category J3 (R03): Scoped ActiveCommandRegistry prevents collisions, duplicate unmanaged spawns, stale finally clobbering, and enforces idempotent abort & ownership', async () => {
      const reg = new ActiveCommandRegistry();
      let abortACount = 0;
      let abortBCount = 0;

      // 1. Two users sharing identical sessionId run concurrently without collision
      const cmdA = reg.register({
        sessionId: 'shared_sess',
        userId: 'user-a',
        workspaceId: 'ws_a',
        command: 'tail -f a',
        startedAt: Date.now(),
        supportsStdin: true,
        sendStdin: async () => {},
        abort: async () => {
          abortACount++;
          return true;
        },
      });
      const cmdB = reg.register({
        sessionId: 'shared_sess',
        userId: 'user-b',
        workspaceId: 'ws_b',
        command: 'tail -f b',
        startedAt: Date.now(),
        supportsStdin: true,
        sendStdin: async () => {},
        abort: async () => {
          abortBCount++;
          return true;
        },
      });
      assert.notEqual(cmdA, cmdB);
      assert.equal(reg.countActive(), 2);

      // Cross-user access by workspaceId or commandId rejected 403
      await assert.rejects(
        () => reg.sendInput('shared_sess', 'x', 'user-b', 'ws_a'),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED'
      );
      await assert.rejects(
        () => reg.abort('shared_sess', 'user-b', 'ws_a', cmdA),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'WORKSPACE_ACCESS_DENIED'
      );

      // 2. Duplicate registration on exact same (userId, workspaceId, sessionId) fails with 409 CONFLICT without overwriting
      assert.throws(
        () =>
          reg.register({
            sessionId: 'shared_sess',
            userId: 'user-a',
            workspaceId: 'ws_a',
            command: 'overwrite attempt',
            startedAt: Date.now(),
            supportsStdin: false,
            abort: async () => true,
          }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'CONFLICT' && err.statusCode === 409
      );

      // 3. Stale finally block cannot remove newer command after replacement
      assert.equal(await reg.abort('shared_sess', 'user-a', 'ws_a'), true);
      assert.equal(abortACount, 1);
      // Repeated abort is idempotent (returns false after already completed/removed)
      assert.equal(await reg.abort('shared_sess', 'user-a', 'ws_a'), false);
      assert.equal(abortACount, 1);

      const cmdA2 = reg.register({
        sessionId: 'shared_sess',
        userId: 'user-a',
        workspaceId: 'ws_a',
        command: 'newer-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => true,
      });
      assert.equal(reg.removeByCommandId(cmdA, 'user-a'), false);
      assert.ok(reg.get('shared_sess', 'user-a', 'ws_a', cmdA2));

      // Cleanup user-a and user-b safely
      assert.equal(reg.removeByCommandId(cmdA2, 'user-a'), true);
      assert.equal(await reg.abort('shared_sess', 'user-b', 'ws_b'), true);
      assert.equal(abortBCount, 1);
      assert.equal(reg.countActive(), 0);

      // 4. End-to-end E2BWorkspace.runCommand duplicate rejection does NOT spawn unmanaged cloud command
      const dupMock = createMockE2BSandbox();
      const dupProvider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: dupMock.factory,
      });
      const dupWsSvc = new WorkspaceService(dupProvider);
      dupMock.setNextCommandHang(1000);
      const firstCmd = dupWsSvc.runCommand('user-a', 'ws_r03_dup', 'sleep 10', {
        sessionId: 'dup-sess',
        timeoutMs: 300,
      });
      await new Promise((r) => setTimeout(r, 15));
      const commandsCountBeforeDup = dupMock.executedCommands.length;
      await assert.rejects(
        () =>
          dupWsSvc.runCommand('user-a', 'ws_r03_dup', 'echo second', {
            sessionId: 'dup-sess',
            timeoutMs: 300,
          }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'CONFLICT' && err.statusCode === 409
      );
      // Duplicate rejected BEFORE spawning sandbox.commands.run
      assert.equal(dupMock.executedCommands.length, commandsCountBeforeDup);
      await firstCmd.catch(() => {});
      assert.equal(activeCommandRegistry.countActive(), 0);
    });

    await runCase('Category J4 (R04): Timeouts and cancellations distinguish confirmed vs unconfirmed vs unknown termination state honestly', async () => {
      // 1. runCommand timeout with handle.kill() returning true -> confirmed
      const confirmedMock = createMockE2BSandbox();
      const confirmedWs = new E2BWorkspace('ws_r04_confirmed', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: confirmedMock.factory,
      });
      confirmedMock.setNextCommandHang(500);
      await assert.rejects(
        () => confirmedWs.runCommand('sleep 5', { timeoutMs: 100 }),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'EXECUTION_TIMEOUT' &&
          err.details?.terminationState === 'confirmed' &&
          err.details?.terminationConfirmed === true
      );

      // 2. runCommand timeout with failing/false handle.kill() -> unconfirmed (never falsely claims killed)
      const unconfirmedWs = new E2BWorkspace('ws_r04_unconfirmed', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const base = await createMockE2BSandbox().factory(opts);
          base.commands.run = async () => ({
            pid: 999,
            kill: async () => false,
            wait: () => new Promise(() => {}),
          });
          return base;
        },
      });
      await assert.rejects(
        () => unconfirmedWs.runCommand('sleep 5', { timeoutMs: 100 }),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'EXECUTION_TIMEOUT' &&
          err.details?.terminationState === 'unconfirmed' &&
          err.details?.terminationConfirmed === false
      );

      // 3. runCommand startup hang + late handle resolution triggers kill() on late handle
      let lateHandleKilled = false;
      const startupHangWs = new E2BWorkspace('ws_r04_startup_hang', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const base = await createMockE2BSandbox().factory(opts);
          base.commands.run = async () => {
            await new Promise((r) => setTimeout(r, 180));
            return {
              pid: 888,
              kill: async () => {
                lateHandleKilled = true;
                return true;
              },
              wait: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
            };
          };
          return base;
        },
      });
      await assert.rejects(
        () => startupHangWs.runCommand('slow-start', { timeoutMs: 100 }),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'EXECUTION_TIMEOUT' &&
          err.details?.terminationState === 'unknown'
      );
      await new Promise((r) => setTimeout(r, 140));
      assert.equal(lateHandleKilled, true);

      // 4. executeCode timeout & AbortSignal report unknown terminationState honestly (no false claim of kill)
      const hangCodeWs = new E2BWorkspace('ws_r04_runcode', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const base = await createMockE2BSandbox().factory(opts);
          base.runCode = async () => await new Promise(() => {});
          return base;
        },
      });

      await assert.rejects(
        () => hangCodeWs.executeCode('while True: pass', 'python', { timeoutMs: 100 }),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'EXECUTION_TIMEOUT' &&
          err.statusCode === 504 &&
          err.details?.terminationState === 'unknown' &&
          err.details?.terminationConfirmed === false &&
          err.details?.providerCancellationSupported === false
      );

      const codeAbort = new AbortController();
      setTimeout(() => codeAbort.abort(), 20);
      await assert.rejects(
        () =>
          hangCodeWs.executeCode('while True: pass', 'python', {
            timeoutMs: 2000,
            signal: codeAbort.signal,
          }),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'EXECUTION_CANCELLED' &&
          err.statusCode === 499 &&
          err.details?.terminationState === 'unknown' &&
          err.details?.terminationConfirmed === false
      );
    });

    // =========================================================================
    // Category K: R05-R08 Second Independent Review Corrections Regressions
    // =========================================================================
    await runCase('Category K1 (R05): CI workflow and verification scripts eliminate hardcoded secrets/sentinels while preserving placeholder rejection', async () => {
      const ciYaml = fs.readFileSync(path.join(ROOT_DIR, '.github/workflows/ci.yml'), 'utf8');
      const verifyScript = fs.readFileSync(path.join(ROOT_DIR, 'scripts/run-ci-verification.mjs'), 'utf8');
      const unitTestSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/server/tests/p01a01Unit.test.ts'), 'utf8');
      const isoTestSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/server/tests/p01a01SecretIsolation.test.ts'), 'utf8');

      for (const content of [ciYaml, verifyScript, unitTestSrc, isoTestSrc]) {
        assert.equal(content.includes('ci-test-only-'), false);
        assert.equal(content.includes('CI_SENTINEL_P01_A_01_'), false);
      }

      assert.ok(ciYaml.includes('::add-mask::'));
      assert.ok(ciYaml.includes('CI_EPHEMERAL_JWT_SECRET'));
      assert.ok(verifyScript.includes('crypto.randomBytes'));

      // Explicit placeholder literals remain unobfuscated and strictly rejected
      assert.equal(isPlaceholderCredential('your_e2b_api_key_here'), true);
      assert.equal(isPlaceholderCredential('dummy_key'), true);
      assert.equal(isPlaceholderCredential('placeholder-key'), true);
      assert.equal(isPlaceholderCredential(syntheticE2BKey), false);
    });

    await runCase('Category K2 (R06): ActiveCommandRegistry reports explicit vs unconfirmed vs unknown vs failed vs already_completed outcomes & bounds unresolved history', async () => {
      const reg = new ActiveCommandRegistry({
        maxUnresolvedEntries: 3,
        unresolvedTtlMs: 50,
      });

      // 1. void / undefined return -> 'unknown' (NOT true / terminated)
      reg.register({
        sessionId: 'sess_void',
        userId: 'user-a',
        workspaceId: 'ws_k2',
        executionId: 'exec_k2',
        command: 'void-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => undefined,
      });
      const voidOutcome = await reg.abortWithOutcome('sess_void', 'user-a', 'ws_k2');
      assert.equal(voidOutcome.found, true);
      assert.equal(voidOutcome.abortRequested, true);
      assert.equal(voidOutcome.localWaitCancelled, true);
      assert.equal(voidOutcome.remoteTerminated, false);
      assert.equal(voidOutcome.terminationState, 'unknown');
      assert.equal(voidOutcome.status, 'unknown');
      assert.equal(voidOutcome.retainedUnresolved, true);

      // 2. false return -> 'unconfirmed'
      reg.register({
        sessionId: 'sess_false',
        userId: 'user-a',
        workspaceId: 'ws_k2',
        executionId: 'exec_k2',
        command: 'false-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => false,
      });
      const falseOutcome = await reg.abortWithOutcome('sess_false', 'user-a', 'ws_k2');
      assert.equal(falseOutcome.remoteTerminated, false);
      assert.equal(falseOutcome.terminationState, 'unconfirmed');
      assert.equal(falseOutcome.status, 'unconfirmed');
      assert.equal(falseOutcome.retainedUnresolved, true);

      // 3. throw -> 'failed'
      reg.register({
        sessionId: 'sess_throw',
        userId: 'user-a',
        workspaceId: 'ws_k2',
        executionId: 'exec_k2',
        command: 'throw-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => {
          throw new Error('RPC timeout during kill');
        },
      });
      const failOutcome = await reg.abortWithOutcome('sess_throw', 'user-a', 'ws_k2');
      assert.equal(failOutcome.remoteTerminated, false);
      assert.equal(failOutcome.terminationState, 'failed');
      assert.equal(failOutcome.status, 'failed');
      assert.equal(failOutcome.retainedUnresolved, true);
      assert.ok((failOutcome.detail || '').includes('RPC timeout during kill'));

      // 4. true return -> 'terminated'
      reg.register({
        sessionId: 'sess_true',
        userId: 'user-a',
        workspaceId: 'ws_k2',
        executionId: 'exec_k2',
        command: 'true-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => true,
      });
      const trueOutcome = await reg.abortWithOutcome('sess_true', 'user-a', 'ws_k2');
      assert.equal(trueOutcome.remoteTerminated, true);
      assert.equal(trueOutcome.terminationState, 'confirmed');
      assert.equal(trueOutcome.status, 'terminated');
      assert.equal(trueOutcome.retainedUnresolved, false);

      // 5. already_completed vs not_found
      const doneCmdId = reg.register({
        sessionId: 'sess_done',
        userId: 'user-a',
        workspaceId: 'ws_k2',
        command: 'done-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => true,
      });
      reg.markCompleted(doneCmdId, 'user-a');
      const alreadyOutcome = await reg.abortWithOutcome('sess_done', 'user-a', 'ws_k2', doneCmdId);
      assert.equal(alreadyOutcome.status, 'already_completed');
      assert.equal(alreadyOutcome.remoteTerminated, false);
      assert.equal(alreadyOutcome.terminationState, 'not_applicable');

      const missingOutcome = await reg.abortWithOutcome('sess_missing', 'user-a', 'ws_k2');
      assert.equal(missingOutcome.status, 'not_found');
      assert.equal(missingOutcome.found, false);
      assert.equal(missingOutcome.remoteTerminated, false);

      // 6. Bulk abortByExecutionOrWorkspace mixed aggregation is truthful
      const bulkReg = new ActiveCommandRegistry();
      bulkReg.register({
        sessionId: 'b1',
        userId: 'user-a',
        workspaceId: 'ws_bulk',
        executionId: 'exec_bulk',
        command: 'c1',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => true,
      });
      bulkReg.register({
        sessionId: 'b2',
        userId: 'user-a',
        workspaceId: 'ws_bulk',
        executionId: 'exec_bulk',
        command: 'c2',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => false,
      });
      bulkReg.register({
        sessionId: 'b3',
        userId: 'user-a',
        workspaceId: 'ws_bulk',
        executionId: 'exec_bulk',
        command: 'c3',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => {
          throw new Error('kill failed');
        },
      });
      const bulkRes = await bulkReg.abortByExecutionOrWorkspace('user-a', { executionId: 'exec_bulk' });
      assert.equal(bulkRes.attempted, 3);
      assert.equal(bulkRes.confirmed, 1);
      assert.equal(bulkRes.unconfirmed, 1);
      assert.equal(bulkRes.failed, 1);
      assert.equal(bulkRes.remoteTerminated, false);
      assert.equal(bulkRes.localStopped, true);

      // 7. Bounded unresolved retention + reconcileSettlement + TTL eviction
      assert.equal(reg.countUnresolved(), 3); // void + false + throw capped at 3
      const extraCmdId = reg.register({
        sessionId: 'sess_cap_overflow',
        userId: 'user-a',
        workspaceId: 'ws_k2',
        command: 'overflow-cmd',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => false,
      });
      await reg.abortWithOutcome('sess_cap_overflow', 'user-a', 'ws_k2', extraCmdId);
      assert.equal(reg.countUnresolved(), 3); // oldest evicted, size remains <= maxUnresolvedEntries
      assert.equal(reg.reconcileSettlement(extraCmdId), true);
      assert.equal(reg.countUnresolved(), 2);
      await new Promise((r) => setTimeout(r, 70));
      assert.equal(reg.countUnresolved(), 0); // expired via TTL
    });

    await runCase('Category K3 (R06): WorkspaceService, AgentIntegrationService, and HTTP abort/stop report truthful remote termination & workspace status', async () => {
      const wsService = new WorkspaceService(
        new E2BWorkspaceProvider({
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: createMockE2BSandbox().factory,
        })
      );
      await wsService.resolveUserWorkspace('user-a', 'ws_k3');
      const gWsAny = globalWorkspaceService as any;
      await globalWorkspaceService.resolveUserWorkspace('user-a', 'ws_k3_http');

      // Register unconfirmed command for WorkspaceService.stopExecutionWithOutcome
      const wsSvcAny = wsService as any;
      wsSvcAny.executionOwners.set('exec_k3_unconf', 'user-a');
      wsSvcAny.executionWorkspaces.set('exec_k3_unconf', 'ws_k3');
      activeCommandRegistry.register({
        sessionId: 'sess_k3_unconf',
        userId: 'user-a',
        workspaceId: 'ws_k3',
        executionId: 'exec_k3_unconf',
        command: 'long-task',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => false,
      });

      const stopUnconf = await wsService.stopExecutionWithOutcome('user-a', 'exec_k3_unconf');
      assert.equal(stopUnconf.localStopped, true);
      assert.equal(stopUnconf.remoteTerminated, false);
      assert.equal(stopUnconf.terminationState, 'unconfirmed');
      assert.equal(stopUnconf.workspaceStatus, 'RUNNING');
      assert.equal((await wsService.getActiveWorkspaceSummary('user-a', 'ws_k3')).status, 'RUNNING');
      assert.equal(await wsService.stopExecution('user-a', 'exec_k3_unconf'), false);
      activeCommandRegistry.clearUnresolvedByWorkspace('user-a', 'ws_k3');

      // AgentIntegrationService.stopExecutionWithOutcome emits truthful terminal_exit metadata
      const session = await di.agentSessionService.getOrCreateSession('sess_k3_agent', 'user-a', { workspaceId: 'ws_k3_agent' });
      const recordedEvents: any[] = [];
      const unsub = di.agentSessionService.subscribeSession(session.sessionId, (ev) => recordedEvents.push(ev));
      const rt = new AgentRuntime();
      rt.createExecution(session.sessionId, 'exec_k3_agent');
      AgentIntegrationService.activeExecutions.set('exec_k3_agent', {
        executionId: 'exec_k3_agent',
        sessionId: session.sessionId,
        workspaceId: 'ws_k3_agent',
        userId: 'user-a',
        abortController: new AbortController(),
        cancelled: false,
        runtime: rt,
      });
      activeCommandRegistry.register({
        sessionId: session.sessionId,
        userId: 'user-a',
        workspaceId: 'ws_k3_agent',
        executionId: 'exec_k3_agent',
        command: 'agent-hang',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => false,
      });
      try {
        const agentStop = await AgentIntegrationService.stopExecutionWithOutcome({
          userId: 'user-a',
          executionId: 'exec_k3_agent',
        });
        assert.equal(agentStop.localStopped, true);
        assert.equal(agentStop.remoteTerminated, false);
        assert.equal(agentStop.terminationState, 'unconfirmed');
        const exitEv = recordedEvents.find((ev) => ev.type === 'terminal_event' && ev.data?.type === 'terminal_exit');
        assert.ok(exitEv);
        assert.equal(exitEv.data.localObservationStopped, true);
        assert.equal(exitEv.data.remoteTerminated, false);
        assert.equal(exitEv.data.terminationState, 'unconfirmed');
      } finally {
        unsub();
        AgentIntegrationService.activeExecutions.delete('exec_k3_agent');
        activeCommandRegistry.clearUnresolvedByWorkspace('user-a', 'ws_k3_agent');
      }

      // HTTP /api/workspace/command/abort and /api/workspace/stop report unconfirmed honestly
      await withHttpServer(async (baseUrl) => {
        activeCommandRegistry.register({
          sessionId: 'sess_http_k3_abort',
          userId: 'user-a',
          workspaceId: 'ws_k3_http',
          command: 'sleep 99',
          startedAt: Date.now(),
          supportsStdin: false,
          abort: async () => false,
        });
        const abortRes = await fetch(`${baseUrl}/api/workspace/command/abort`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
          body: JSON.stringify({ sessionId: 'sess_http_k3_abort', workspaceId: 'ws_k3_http' }),
        });
        assert.equal(abortRes.status, 200);
        const abortBody: any = await abortRes.json();
        assert.equal(abortBody.success, false);
        assert.equal(abortBody.localWaitCancelled, true);
        assert.equal(abortBody.remoteTerminated, false);
        assert.equal(abortBody.terminationState, 'unconfirmed');
        assert.equal(abortBody.retainedUnresolved, true);

        gWsAny.executionOwners.set('exec_http_k3_stop', 'user-a');
        gWsAny.executionWorkspaces.set('exec_http_k3_stop', 'ws_k3_http');
        activeCommandRegistry.register({
          sessionId: 'sess_http_k3_stop',
          userId: 'user-a',
          workspaceId: 'ws_k3_http',
          executionId: 'exec_http_k3_stop',
          command: 'sleep 88',
          startedAt: Date.now(),
          supportsStdin: false,
          abort: async () => false,
        });
        try {
          const stopRes = await fetch(`${baseUrl}/api/workspace/stop`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUserA}` },
            body: JSON.stringify({ executionId: 'exec_http_k3_stop' }),
          });
          assert.equal(stopRes.status, 200);
          const stopBody: any = await stopRes.json();
          assert.equal(stopBody.success, false);
          assert.equal(stopBody.localObservationStopped, true);
          assert.equal(stopBody.remoteTerminated, false);
          assert.equal(stopBody.terminationState, 'unconfirmed');
          assert.equal(stopBody.commandCancellation?.unconfirmed, 1);
        } finally {
          gWsAny.executionOwners.delete('exec_http_k3_stop');
          gWsAny.executionWorkspaces.delete('exec_http_k3_stop');
          activeCommandRegistry.clearUnresolvedByWorkspace('user-a', 'ws_k3_http');
        }
      });
    });

    await runCase('Category K4 (R07): Unified termination coordination executes handle.kill() at most once, breaks hung handle.wait() on registry abort, and handles late startup handles without clobbering', async () => {
      // 1. Concurrent registry abort + AbortSignal + timer execute kill() ONCE and reject hung wait() promptly
      let killCalls = 0;
      let resolveKillDeferred: (val: boolean) => void = () => {};
      let resolveWaitLate: (val: { exitCode: number; stdout: string; stderr: string }) => void = () => {};
      const raceWs = new E2BWorkspace('ws_r07_race', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const base = await createMockE2BSandbox().factory(opts);
          base.commands.run = async () => ({
            pid: 707,
            kill: () => {
              killCalls++;
              return new Promise<boolean>((resolve) => {
                resolveKillDeferred = resolve;
              });
            },
            wait: () =>
              new Promise((resolve) => {
                resolveWaitLate = resolve;
              }),
          });
          return base;
        },
      });

      const raceAbortController = new AbortController();
      const startedAt = Date.now();
      const raceCmdPromise = raceWs.runCommand('hung-command', {
        sessionId: 'sess_r07_race',
        timeoutMs: 30_000, // large timeout proves registry abort wakes hung wait immediately
        signal: raceAbortController.signal,
      });

      await new Promise((r) => setTimeout(r, 20));
      // Trigger registry abort AND AbortSignal simultaneously while kill is async deferred
      const abortReq = activeCommandRegistry.abortWithOutcome('sess_r07_race', 'user-a', 'ws_r07_race');
      raceAbortController.abort();
      // While kill is in flight, even if late handle.wait() resolves 0, cancellation MUST win
      resolveWaitLate({ exitCode: 0, stdout: 'late-ok', stderr: '' });
      await new Promise((r) => setTimeout(r, 15));
      resolveKillDeferred(true);

      const abortOutcome = await abortReq;
      assert.equal(abortOutcome.remoteTerminated, true);
      assert.equal(abortOutcome.terminationState, 'confirmed');

      await assert.rejects(
        () => raceCmdPromise,
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'EXECUTION_CANCELLED' &&
          err.details?.terminationState === 'confirmed'
      );
      assert.equal(killCalls, 1);
      assert.ok(Date.now() - startedAt < 2000);
      assert.equal(activeCommandRegistry.countActive(), 0);

      // 2. Startup abort before commands.run() resolves -> immediate rejection + late handle killed once & reconciled
      let startupKillCalls = 0;
      let resolveStartupHandle: (h: any) => void = () => {};
      const startupWs = new E2BWorkspace('ws_r07_startup_abort', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const base = await createMockE2BSandbox().factory(opts);
          base.commands.run = () =>
            new Promise((resolve) => {
              resolveStartupHandle = resolve;
            });
          return base;
        },
      });

      const startupPromise = startupWs.runCommand('slow-startup', {
        sessionId: 'sess_r07_startup',
        timeoutMs: 30_000,
      });
      await new Promise((r) => setTimeout(r, 20));
      const preAttachAbort = await activeCommandRegistry.abortWithOutcome('sess_r07_startup', 'user-a', 'ws_r07_startup_abort');
      assert.equal(preAttachAbort.remoteTerminated, false);
      assert.equal(preAttachAbort.terminationState, 'unknown');
      assert.equal(activeCommandRegistry.getUnresolvedCommands('user-a', 'ws_r07_startup_abort').length, 1);

      await assert.rejects(
        () => startupPromise,
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'EXECUTION_CANCELLED'
      );

      // Now startup RPC resolves late -> must kill once and reconcile unresolved count down to 0
      resolveStartupHandle({
        pid: 808,
        kill: async () => {
          startupKillCalls++;
          return true;
        },
        wait: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(startupKillCalls, 1);
      assert.equal(activeCommandRegistry.getUnresolvedCommands('user-a', 'ws_r07_startup_abort').length, 0);

      // 3. cleanup() clears any remaining unresolved records after sandbox.kill()
      activeCommandRegistry.register({
        sessionId: 'sess_r07_cleanup',
        userId: 'user-a',
        workspaceId: 'ws_r07_race',
        command: 'leftover',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => false,
      });
      await activeCommandRegistry.abortWithOutcome('sess_r07_cleanup', 'user-a', 'ws_r07_race');
      assert.equal(activeCommandRegistry.getUnresolvedCommands('user-a', 'ws_r07_race').length, 1);
      await raceWs.cleanup();
      assert.equal(activeCommandRegistry.getUnresolvedCommands('user-a', 'ws_r07_race').length, 0);
    });

    await runCase('Category K5 (R08): Independent stream bounds, UTF-8 safe slicing, chunk-split secret redaction, and post-settlement late callback gating', async () => {
      // 1. UTF-8 multi-byte boundary safety in truncateBoundedOutput & sliceUtf8Safe
      const multiByte = '€'.repeat(6) + '🚀'.repeat(4) + '日本語';
      for (let maxB = 1; maxB <= Buffer.byteLength(multiByte, 'utf8'); maxB++) {
        const sliced = sliceUtf8Safe(multiByte, maxB);
        assert.ok(Buffer.byteLength(sliced.text, 'utf8') <= maxB);
        assert.equal(sliced.text.includes('\uFFFD'), false);
      }
      const multiByteOverflow = '🚀'.repeat(Math.ceil((MAX_OUTPUT_BYTES + 1024) / 4));
      const bounded = truncateBoundedOutput(multiByteOverflow, MAX_OUTPUT_BYTES);
      assert.equal(bounded.truncated, true);
      assert.equal(bounded.text.includes('\uFFFD'), false);

      // 2. runCommand independent stdout/stderr budgets, split-secret redaction, and post-settlement late callbacks
      const splitSecret = `e2b_synthetic_${crypto.randomBytes(12).toString('hex')}`;
      const lateStdoutChunks: string[] = [];
      let triggerLateCallbacks: () => void = () => {};
      const floodChunk = 'A'.repeat(64 * 1024);

      const streamWs = new E2BWorkspace('ws_r08_stream', {
        ownerUserId: 'user-a',
        apiKey: syntheticE2BKey,
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
        sandboxFactory: async (opts) => {
          const base = await createMockE2BSandbox().factory(opts);
          base.commands.run = async (_cmd, cmdOpts) => {
            // Normal streaming split secret across 2 chunks
            cmdOpts?.onStdout?.(`tok=${splitSecret.slice(0, 12)}`);
            cmdOpts?.onStdout?.(`${splitSecret.slice(12)}\n`);
            // Overflow stdout beyond MAX_OUTPUT_BYTES via 6 chunks
            for (let i = 0; i < 6; i++) {
              cmdOpts?.onStdout?.(floodChunk);
            }
            // Independent stderr remains untruncated
            cmdOpts?.onStderr?.('stderr-important-line\n');

            triggerLateCallbacks = () => {
              cmdOpts?.onStdout?.('LATE_AFTER_SETTLEMENT_STDOUT');
              cmdOpts?.onStderr?.('LATE_AFTER_SETTLEMENT_STDERR');
            };

            return {
              pid: 909,
              kill: async () => true,
              wait: async () => ({
                exitCode: 0,
                stdout: '',
                stderr: '',
              }),
            };
          };
          base.runCode = async (_code, codeOpts) => {
            for (let i = 0; i < 6; i++) {
              codeOpts?.onStdout?.({ line: '€'.repeat(20_000) });
            }
            setTimeout(() => {
              codeOpts?.onStdout?.({ line: 'LATE_CODE_CALLBACK' });
            }, 10);
            return {
              logs: {
                stdout: ['fallback-giant-' + 'B'.repeat(MAX_OUTPUT_BYTES + 1024)],
                stderr: ['small-err'],
              },
              error: {
                name: 'RuntimeError',
                value: 'boom',
                traceback: Array.from({ length: 400 }, () => 'Z'.repeat(1024)).join('\n'),
              },
            };
          };
          return base;
        },
      });

      const cmdRes = await streamWs.runCommand('split-and-flood', {
        onStdout: (chunk) => lateStdoutChunks.push(chunk),
      });
      // Late callback after completion must have zero effect
      triggerLateCallbacks();

      const combinedStreamed = lateStdoutChunks.join('');
      assert.equal(combinedStreamed.includes(splitSecret), false);
      assert.equal(cmdRes.stdout.includes(splitSecret), false);
      assert.ok(cmdRes.stdout.includes('[REDACTED_SECRET]'));
      assert.equal(cmdRes.stdoutTruncated, true);
      assert.equal(cmdRes.stderrTruncated, false);
      assert.equal(cmdRes.truncated, true);
      assert.ok(Buffer.byteLength(cmdRes.stdout, 'utf8') <= MAX_OUTPUT_BYTES + 256);
      assert.equal(cmdRes.stderr, 'stderr-important-line\n');
      assert.equal(combinedStreamed.includes('LATE_AFTER_SETTLEMENT_STDOUT'), false);
      assert.equal(cmdRes.stdout.includes('LATE_AFTER_SETTLEMENT_STDOUT'), false);

      // 3. executeCode bounded multi-byte stream + bounded error traceback + late callback gate
      const codeStreamed: string[] = [];
      const codeRes = await streamWs.executeCode('print("x")', 'python', {
        onStdout: (c) => codeStreamed.push(c),
      });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(codeRes.truncated, true);
      assert.equal(codeRes.stdout.includes('\uFFFD'), false);
      assert.ok(Buffer.byteLength(codeRes.stdout, 'utf8') <= MAX_OUTPUT_BYTES + 256);
      assert.equal(codeStreamed.join('').includes('LATE_CODE_CALLBACK'), false);
      assert.ok(Buffer.byteLength(codeRes.stderr, 'utf8') <= MAX_OUTPUT_BYTES + 256);
    });

    await runCase('Category L1 (R06.1): Strict termination confirmation, non-optimistic wait reconciliation, cleanup timeout/void contracts, and full-chain unknown propagation', async () => {
      // 1. Parameterized direct classification matrix matching E2B SDK Promise<boolean> vs Promise<void> contracts
      const commandKillMatrix: Array<{
        input: unknown;
        expectedConfirmed: boolean;
        expectedState: string;
        expectedSupported: boolean;
      }> = [
        { input: true, expectedConfirmed: true, expectedState: 'confirmed', expectedSupported: true },
        { input: false, expectedConfirmed: false, expectedState: 'unconfirmed', expectedSupported: true },
        { input: undefined, expectedConfirmed: false, expectedState: 'unknown', expectedSupported: false },
        { input: null, expectedConfirmed: false, expectedState: 'unknown', expectedSupported: false },
        { input: 'killed', expectedConfirmed: false, expectedState: 'unknown', expectedSupported: false },
        { input: 1, expectedConfirmed: false, expectedState: 'unknown', expectedSupported: false },
        { input: 0, expectedConfirmed: false, expectedState: 'unknown', expectedSupported: false },
        { input: {}, expectedConfirmed: false, expectedState: 'unknown', expectedSupported: false },
      ];

      for (const method of ['handle.kill', 'commands.kill'] as const) {
        for (const row of commandKillMatrix) {
          parameterizedSubcases++;
          const rep = classifyProviderKillResult(method, row.input, 'registry_abort');
          assert.equal(rep.confirmed, row.expectedConfirmed, `${method}(${String(row.input)}) confirmed`);
          assert.equal(rep.state, row.expectedState, `${method}(${String(row.input)}) state`);
          assert.equal(rep.providerSupported, row.expectedSupported, `${method}(${String(row.input)}) supported`);
        }
      }

      const sandboxKillMatrix: Array<{
        input: unknown;
        expectedConfirmed: boolean;
        expectedState: string;
      }> = [
        { input: undefined, expectedConfirmed: true, expectedState: 'confirmed' },
        { input: true, expectedConfirmed: true, expectedState: 'confirmed' },
        { input: false, expectedConfirmed: false, expectedState: 'unconfirmed' },
        { input: null, expectedConfirmed: false, expectedState: 'unknown' },
        { input: 'ok', expectedConfirmed: false, expectedState: 'unknown' },
        { input: 200, expectedConfirmed: false, expectedState: 'unknown' },
        { input: {}, expectedConfirmed: false, expectedState: 'unknown' },
      ];
      for (const row of sandboxKillMatrix) {
        parameterizedSubcases++;
        const rep = classifyProviderKillResult('sandbox.kill', row.input, 'workspace_cleanup');
        assert.equal(rep.confirmed, row.expectedConfirmed, `sandbox.kill(${String(row.input)}) confirmed`);
        assert.equal(rep.state, row.expectedState, `sandbox.kill(${String(row.input)}) state`);
      }

      // 2. didRemoteProcessActuallyExitOnWaitError distinguishes CommandExitError from transport failures
      assert.equal(didRemoteProcessActuallyExitOnWaitError({ name: 'CommandExitError', result: { exitCode: 137 } }), true);
      assert.equal(didRemoteProcessActuallyExitOnWaitError({ exitCode: 1 }), true);
      assert.equal(didRemoteProcessActuallyExitOnWaitError(new Error('socket hang up')), false);
      assert.equal(didRemoteProcessActuallyExitOnWaitError(new Error('RPC timeout')), false);
      assert.equal(didRemoteProcessActuallyExitOnWaitError(null), false);
      parameterizedSubcases += 5;

      // 3. Parameterized behavioral execution matrix for BOTH handle.kill() and sandbox.commands.kill(pid)
      const runtimeKillVariants: Array<{
        label: string;
        usePidFallbackOnly: boolean;
        mode: 'true' | 'false' | 'undefined' | 'null' | 'string' | 'throw' | 'timeout';
        expectedRemoteTerminated: boolean;
        expectedStatus: string;
        expectedState: string;
        expectedRetained: boolean;
        waitExitMode: 'transport_reject' | 'exit_error' | 'never';
        expectedRetainedAfterWait: boolean;
      }> = [
        {
          label: 'handle.kill -> true',
          usePidFallbackOnly: false,
          mode: 'true',
          expectedRemoteTerminated: true,
          expectedStatus: 'terminated',
          expectedState: 'confirmed',
          expectedRetained: false,
          waitExitMode: 'never',
          expectedRetainedAfterWait: false,
        },
        {
          label: 'handle.kill -> false',
          usePidFallbackOnly: false,
          mode: 'false',
          expectedRemoteTerminated: false,
          expectedStatus: 'unconfirmed',
          expectedState: 'unconfirmed',
          expectedRetained: true,
          waitExitMode: 'transport_reject',
          expectedRetainedAfterWait: true,
        },
        {
          label: 'handle.kill -> undefined (must NOT confirm)',
          usePidFallbackOnly: false,
          mode: 'undefined',
          expectedRemoteTerminated: false,
          expectedStatus: 'unknown',
          expectedState: 'unknown',
          expectedRetained: true,
          waitExitMode: 'transport_reject',
          expectedRetainedAfterWait: true,
        },
        {
          label: 'handle.kill -> null (must NOT confirm)',
          usePidFallbackOnly: false,
          mode: 'null',
          expectedRemoteTerminated: false,
          expectedStatus: 'unknown',
          expectedState: 'unknown',
          expectedRetained: true,
          waitExitMode: 'exit_error',
          expectedRetainedAfterWait: false,
        },
        {
          label: 'handle.kill -> string (malformed must NOT confirm)',
          usePidFallbackOnly: false,
          mode: 'string',
          expectedRemoteTerminated: false,
          expectedStatus: 'unknown',
          expectedState: 'unknown',
          expectedRetained: true,
          waitExitMode: 'never',
          expectedRetainedAfterWait: true,
        },
        {
          label: 'handle.kill -> throw',
          usePidFallbackOnly: false,
          mode: 'throw',
          expectedRemoteTerminated: false,
          expectedStatus: 'failed',
          expectedState: 'failed',
          expectedRetained: true,
          waitExitMode: 'transport_reject',
          expectedRetainedAfterWait: true,
        },
        {
          label: 'commands.kill(pid) -> undefined (must NOT confirm)',
          usePidFallbackOnly: true,
          mode: 'undefined',
          expectedRemoteTerminated: false,
          expectedStatus: 'unknown',
          expectedState: 'unknown',
          expectedRetained: true,
          waitExitMode: 'transport_reject',
          expectedRetainedAfterWait: true,
        },
        {
          label: 'commands.kill(pid) -> null (must NOT confirm)',
          usePidFallbackOnly: true,
          mode: 'null',
          expectedRemoteTerminated: false,
          expectedStatus: 'unknown',
          expectedState: 'unknown',
          expectedRetained: true,
          waitExitMode: 'never',
          expectedRetainedAfterWait: true,
        },
        {
          label: 'commands.kill(pid) -> true',
          usePidFallbackOnly: true,
          mode: 'true',
          expectedRemoteTerminated: true,
          expectedStatus: 'terminated',
          expectedState: 'confirmed',
          expectedRetained: false,
          waitExitMode: 'never',
          expectedRetainedAfterWait: false,
        },
      ];

      for (let i = 0; i < runtimeKillVariants.length; i++) {
        const v = runtimeKillVariants[i];
        parameterizedSubcases++;
        const wsId = `ws_r061_${i}`;
        const sessId = `sess_r061_${i}`;
        let rejectWait: (err: unknown) => void = () => {};

        const makeKillFn = () => async () => {
          if (v.mode === 'true') return true;
          if (v.mode === 'false') return false;
          if (v.mode === 'undefined') return undefined;
          if (v.mode === 'null') return null;
          if (v.mode === 'string') return 'done';
          if (v.mode === 'throw') throw new Error(`kill_rpc_err with ${syntheticE2BKey}`);
          return new Promise<boolean>(() => {});
        };

        const ws = new E2BWorkspace(wsId, {
          ownerUserId: 'user-a',
          apiKey: syntheticE2BKey,
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: async (opts) => {
            const base = await createMockE2BSandbox().factory(opts);
            if (v.usePidFallbackOnly) {
              base.commands.kill = makeKillFn() as any;
            }
            base.commands.run = async () => {
              const handle: any = {
                pid: 4100 + i,
                wait: () =>
                  new Promise((_, reject) => {
                    rejectWait = reject;
                  }),
              };
              if (!v.usePidFallbackOnly) {
                handle.kill = makeKillFn();
              }
              return handle;
            };
            return base;
          },
        });

        const cmdPromise = ws.runCommand('sleep 120', { sessionId: sessId, timeoutMs: 30_000 });
        await new Promise((r) => setTimeout(r, 15));

        const outcome = await activeCommandRegistry.abortWithOutcome(sessId, 'user-a', wsId);
        assert.equal(outcome.remoteTerminated, v.expectedRemoteTerminated, `${v.label} remoteTerminated`);
        assert.equal(outcome.status, v.expectedStatus, `${v.label} status`);
        assert.equal(outcome.terminationState, v.expectedState, `${v.label} state`);
        assert.equal(outcome.retainedUnresolved, v.expectedRetained, `${v.label} retained`);
        assert.equal(outcome.detail.includes(syntheticE2BKey), false, `${v.label} secret leak in detail`);

        await assert.rejects(
          () => cmdPromise,
          (err: unknown) =>
            isSandboxExecutionError(err) &&
            err.code === 'EXECUTION_CANCELLED' &&
            err.details?.terminationConfirmed === v.expectedRemoteTerminated &&
            err.details?.terminationState === v.expectedState
        );

        // Wait settles with transport drop vs real CommandExitError
        if (v.waitExitMode === 'transport_reject') {
          rejectWait(new Error('socket hang up'));
          await new Promise((r) => setTimeout(r, 15));
        } else if (v.waitExitMode === 'exit_error') {
          rejectWait({ name: 'CommandExitError', result: { exitCode: 137 } });
          await new Promise((r) => setTimeout(r, 15));
        }

        const unresolvedAfterWait = activeCommandRegistry.getUnresolvedCommands('user-a', wsId).length > 0;
        assert.equal(unresolvedAfterWait, v.expectedRetainedAfterWait, `${v.label} unresolved after wait`);
        activeCommandRegistry.clearUnresolvedByWorkspace('user-a', wsId);
      }

      // 4. Provider kill timeout (>2s) returns 'failed' with confirmed=false without hanging
      {
        parameterizedSubcases++;
        const wsTimeout = new E2BWorkspace('ws_r061_kill_timeout', {
          ownerUserId: 'user-a',
          apiKey: syntheticE2BKey,
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: async (opts) => {
            const base = await createMockE2BSandbox().factory(opts);
            base.commands.run = async () => ({
              pid: 4999,
              kill: () => new Promise<boolean>(() => {}),
              wait: () => new Promise(() => {}),
            });
            return base;
          },
        });
        const cmdPromise = wsTimeout.runCommand('hung-kill', { sessionId: 'sess_r061_to', timeoutMs: 30_000 });
        await new Promise((r) => setTimeout(r, 15));
        const res = await activeCommandRegistry.abortWithOutcome('sess_r061_to', 'user-a', 'ws_r061_kill_timeout');
        assert.equal(res.remoteTerminated, false);
        assert.equal(res.terminationState, 'failed');
        assert.equal(res.retainedUnresolved, true);
        await assert.rejects(() => cmdPromise, (err: unknown) => isSandboxExecutionError(err) && err.code === 'EXECUTION_CANCELLED');
        activeCommandRegistry.clearUnresolvedByWorkspace('user-a', 'ws_r061_kill_timeout');
      }

      // 5. cleanup() only clears unresolved commands when sandbox.kill() confirms per documented void/true contract
      const cleanupCases: Array<{ kind: 'void' | 'false' | 'null' | 'throw'; expectCleared: boolean }> = [
        { kind: 'void', expectCleared: true },
        { kind: 'false', expectCleared: false },
        { kind: 'null', expectCleared: false },
        { kind: 'throw', expectCleared: false },
      ];
      for (let i = 0; i < cleanupCases.length; i++) {
        const c = cleanupCases[i];
        parameterizedSubcases++;
        const wsId = `ws_r061_clean_${i}`;
        const wsClean = new E2BWorkspace(wsId, {
          ownerUserId: 'user-a',
          apiKey: syntheticE2BKey,
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: async (opts) => {
            const base = await createMockE2BSandbox().factory(opts);
            base.commands.run = async () => ({
              pid: 5200 + i,
              kill: async () => undefined as any,
              wait: () => new Promise(() => {}),
            });
            base.kill = (async () => {
              if (c.kind === 'void') return undefined;
              if (c.kind === 'false') return false;
              if (c.kind === 'null') return null;
              throw new Error('sandbox kill failed');
            }) as any;
            return base;
          },
        });
        const p = wsClean.runCommand('stay-alive', { sessionId: `sess_clean_${i}`, timeoutMs: 30_000 });
        await new Promise((r) => setTimeout(r, 15));
        const aborted = await activeCommandRegistry.abortWithOutcome(`sess_clean_${i}`, 'user-a', wsId);
        assert.equal(aborted.terminationState, 'unknown');
        await assert.rejects(() => p);
        assert.equal(activeCommandRegistry.getUnresolvedCommands('user-a', wsId).length, 1);

        await wsClean.cleanup();
        const remaining = activeCommandRegistry.getUnresolvedCommands('user-a', wsId).length;
        assert.equal(remaining === 0, c.expectCleared, `cleanup(${c.kind}) cleared=${remaining === 0}`);
        activeCommandRegistry.clearUnresolvedByWorkspace('user-a', wsId);
      }

      // 6. Full-chain propagation of 'unknown' termination state (Registry -> Services -> HTTP -> Client helper)
      parameterizedSubcases++;
      const wsService = new WorkspaceService(
        new E2BWorkspaceProvider({
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: createMockE2BSandbox().factory,
        })
      );
      await wsService.resolveUserWorkspace('user-a', 'ws_r061_chain');
      const wsSvcAny = wsService as any;
      wsSvcAny.executionOwners.set('exec_r061_chain', 'user-a');
      wsSvcAny.executionWorkspaces.set('exec_r061_chain', 'ws_r061_chain');
      activeCommandRegistry.register({
        sessionId: 'sess_r061_chain',
        userId: 'user-a',
        workspaceId: 'ws_r061_chain',
        executionId: 'exec_r061_chain',
        command: 'mystery-kill',
        startedAt: Date.now(),
        supportsStdin: false,
        abort: async () => classifyProviderKillResult('handle.kill', undefined, 'execution_stop'),
      });
      const wsStopOutcome = await wsService.stopExecutionWithOutcome('user-a', 'exec_r061_chain');
      assert.equal(wsStopOutcome.localStopped, true);
      assert.equal(wsStopOutcome.remoteTerminated, false);
      assert.equal(wsStopOutcome.terminationState, 'unknown');
      assert.equal(wsStopOutcome.workspaceStatus, 'RUNNING');
      activeCommandRegistry.clearUnresolvedByWorkspace('user-a', 'ws_r061_chain');

      await withHttpServer(async (baseUrl) => {
        activeCommandRegistry.register({
          sessionId: 'sess_r061_http',
          userId: 'user-a',
          workspaceId: 'ws_r061_http',
          command: 'sleep 42',
          startedAt: Date.now(),
          supportsStdin: false,
          abort: async () => classifyProviderKillResult('handle.kill', null, 'registry_abort'),
        });
        const origFetch = globalThis.fetch;
        (globalThis as any).fetch = async (input: any, init: any) => {
          const url = typeof input === 'string' && input.startsWith('/') ? `${baseUrl}${input}` : input;
          const headers = new Headers(init?.headers || {});
          headers.set('Authorization', `Bearer ${tokenUserA}`);
          return origFetch(url, {
            ...init,
            headers,
          });
        };
        try {
          const clientRes = await clientWorkspaceService.abortCommandWithOutcome('sess_r061_http');
          assert.equal(clientRes.remoteTerminated, false);
          assert.equal(clientRes.terminationState, 'unknown');
          assert.equal(clientRes.status, 'unknown');
          assert.equal(clientRes.retainedUnresolved, true);
        } finally {
          (globalThis as any).fetch = origFetch;
          activeCommandRegistry.clearUnresolvedByWorkspace('user-a', 'ws_r061_http');
        }
      });
    });

    await runCase('Category L2 (R08.1): Complete streaming secret redaction across splits 1..L-1, env secrets, all generic patterns, overlaps, boundaries, and fallback truncation', async () => {
      // 1. Opaque runtime secrets across EVERY split position k = 1 .. L - 1 (both explicit and env-derived)
      const opaqueSecrets = [
        `t_${crypto.randomBytes(3).toString('hex')}`, // exact MIN_TRACKED_SECRET_LENGTH = 8 chars
        `tok_${crypto.randomBytes(12).toString('hex')}`, // 28 chars
        `opaque_${crypto.randomBytes(18).toString('hex')}`, // 43 chars
      ];
      assert.equal(opaqueSecrets[0].length, MIN_TRACKED_SECRET_LENGTH);

      for (const secret of opaqueSecrets) {
        for (let k = 1; k < secret.length; k++) {
          parameterizedSubcases++;
          const emitted: string[] = [];
          const acc = new BoundedStreamAccumulator({
            extraSecrets: [secret],
            onEmit: (c) => emitted.push(c),
          });
          acc.push(`prefix=${secret.slice(0, k)}`);
          acc.push(`${secret.slice(k)} suffix`);
          const finalized = acc.finalize();
          assert.equal(finalized.text.includes(secret), false, `retained text leaked at split ${k}/${secret.length}`);
          assert.equal(emitted.join('').includes(secret), false, `emitted chunks leaked at split ${k}/${secret.length}`);
          assert.ok(finalized.text.includes('[REDACTED_SECRET]'), `missing redaction marker at split ${k}`);
          assert.equal(emitted.join(''), finalized.text);
        }
      }

      // 2. Host env-derived secrets (process.env.JWT_SECRET & GEMINI_API_KEY) split at k=1,2,half,L-1 & 1-char-at-a-time
      const prevJwt = process.env.JWT_SECRET;
      const prevGem = process.env.GEMINI_API_KEY;
      const runtimeJwt = `jwt_host_${crypto.randomBytes(12).toString('hex')}`;
      const runtimeGem = `AIza${crypto.randomBytes(14).toString('hex')}`;
      process.env.JWT_SECRET = runtimeJwt;
      process.env.GEMINI_API_KEY = runtimeGem;
      try {
        const envCollected = collectSandboxSecrets();
        assert.ok(envCollected.includes(runtimeJwt));
        assert.ok(envCollected.includes(runtimeGem));

        for (const splitAt of [1, 2, Math.floor(runtimeJwt.length / 2), runtimeJwt.length - 1]) {
          parameterizedSubcases++;
          const emitted: string[] = [];
          const acc = new BoundedStreamAccumulator({ onEmit: (c) => emitted.push(c) });
          acc.push(`env:${runtimeJwt.slice(0, splitAt)}`);
          acc.push(`${runtimeJwt.slice(splitAt)}!`);
          const fin = acc.finalize();
          assert.equal(fin.text.includes(runtimeJwt), false);
          assert.equal(emitted.join('').includes(runtimeJwt), false);
          assert.equal(fin.text, 'env:[REDACTED_SECRET]!');
          assert.equal(emitted.join(''), fin.text);
        }

        // 1-char-at-a-time E2BWorkspace streaming with host env JWT_SECRET
        parameterizedSubcases++;
        const wsEnvStream = new E2BWorkspace('ws_r081_env', {
          ownerUserId: 'user-a',
          apiKey: syntheticE2BKey,
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: syntheticE2BKey },
          sandboxFactory: async (opts) => {
            const base = await createMockE2BSandbox().factory(opts);
            base.commands.run = async (_cmd, cmdOpts) => {
              const outPayload = `jwt=${runtimeJwt}\n`;
              for (const ch of outPayload) cmdOpts?.onStdout?.(ch);
              const errPayload = `gem=${runtimeGem}\n`;
              for (const ch of errPayload) cmdOpts?.onStderr?.(ch);
              return { pid: 6101, kill: async () => true, wait: async () => ({ exitCode: 0, stdout: '', stderr: '' }) };
            };
            return base;
          },
        });
        const wsOutChunks: string[] = [];
        const wsErrChunks: string[] = [];
        const wsRes = await wsEnvStream.runCommand('print-env-char-by-char', {
          onStdout: (c) => wsOutChunks.push(c),
          onStderr: (c) => wsErrChunks.push(c),
        });
        assert.equal(wsRes.stdout, 'jwt=[REDACTED_SECRET]\n');
        assert.equal(wsRes.stderr, 'gem=[REDACTED_SECRET]\n');
        assert.equal(wsOutChunks.join(''), wsRes.stdout);
        assert.equal(wsErrChunks.join(''), wsRes.stderr);
      } finally {
        if (prevJwt === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = prevJwt;
        if (prevGem === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGem;
      }

      // 3. Every generic credential family split at EVERY position k = 1 .. L - 1 + 1-char-at-a-time
      const genericTokens = [
        `AIza${crypto.randomBytes(14).toString('hex')}`,
        `e2b_${crypto.randomBytes(10).toString('hex')}`,
        `sk-${crypto.randomBytes(12).toString('hex')}`,
        `ghp_${crypto.randomBytes(12).toString('hex')}`,
        `ghs_${crypto.randomBytes(12).toString('hex')}`,
        `ntn_${crypto.randomBytes(12).toString('hex')}`,
        `Bearer ${crypto.randomBytes(12).toString('hex')}`,
        `postgres://usr:${crypto.randomBytes(6).toString('hex')}@host:5432/db`,
        `postgresql://usr:${crypto.randomBytes(6).toString('hex')}@host:5432/db`,
      ];

      for (const tok of genericTokens) {
        // Test critical split positions 1..8 and L-3..L-1 (and full 1..L-1 for first half via step 1)
        const splitsToCheck = new Set<number>();
        for (let k = 1; k < tok.length; k++) splitsToCheck.add(k);
        for (const k of splitsToCheck) {
          parameterizedSubcases++;
          const emitted: string[] = [];
          const acc = new BoundedStreamAccumulator({ onEmit: (c) => emitted.push(c) });
          acc.push(`k=${tok.slice(0, k)}`);
          acc.push(`${tok.slice(k)} ok`);
          const fin = acc.finalize();
          assert.equal(fin.text, 'k=[REDACTED_SECRET] ok', `generic split ${k}/${tok.slice(0, 6)}`);
          assert.equal(emitted.join(''), fin.text);
        }

        // 1-char-at-a-time delivery
        parameterizedSubcases++;
        const emittedChar: string[] = [];
        const accChar = new BoundedStreamAccumulator({ onEmit: (c) => emittedChar.push(c) });
        for (const ch of `v=${tok} ok`) accChar.push(ch);
        const finChar = accChar.finalize();
        assert.equal(finChar.text, 'v=[REDACTED_SECRET] ok');
        assert.equal(emittedChar.join(''), finChar.text);
      }

      // 4. Overlapping secrets & adjacent tokens (trailing 's' inside complete ghp_... must NOT slice ghp_ before redaction)
      {
        parameterizedSubcases += 3;
        const ghTrailingS = `ghp_${'a'.repeat(15)}s`;
        const emittedOverlap: string[] = [];
        const accOverlap = new BoundedStreamAccumulator({ onEmit: (c) => emittedOverlap.push(c) });
        accOverlap.push(`t=${ghTrailingS}`);
        accOverlap.push('!k-after');
        const finOverlap = accOverlap.finalize();
        assert.equal(finOverlap.text.includes('ghp_'), false);
        assert.equal(finOverlap.text, 't=[REDACTED_SECRET]!k-after');
        assert.equal(emittedOverlap.join(''), finOverlap.text);

        // Two explicit secrets overlapping ('alpha_secret_99' and '99_beta_secret_x')
        const secA = 'alpha_secret_99';
        const secB = '99_beta_secret_x';
        const emAB: string[] = [];
        const accAB = new BoundedStreamAccumulator({
          extraSecrets: [secA, secB],
          onEmit: (c) => emAB.push(c),
        });
        accAB.push(`1:${secA}`);
        accAB.push(` 2:${secB.slice(0, 4)}`);
        accAB.push(`${secB.slice(4)}`);
        const finAB = accAB.finalize();
        assert.equal(finAB.text.includes(secA), false);
        assert.equal(finAB.text.includes(secB), false);
        assert.equal(finAB.text, '1:[REDACTED_SECRET] 2:[REDACTED_SECRET]');
        assert.equal(emAB.join(''), finAB.text);
      }

      // 5. Bounded overflow on >MAX_TAIL_HOLDBACK_CHARS generic Bearer token + length boundary checks
      {
        parameterizedSubcases += 3;
        const hugeBearer = `Bearer ${'X'.repeat(MAX_TAIL_HOLDBACK_CHARS + 500)}`;
        const emHuge: string[] = [];
        const accHuge = new BoundedStreamAccumulator({ onEmit: (c) => emHuge.push(c) });
        accHuge.push(`auth=${hugeBearer.slice(0, MAX_TAIL_HOLDBACK_CHARS + 120)}`);
        accHuge.push(`${hugeBearer.slice(MAX_TAIL_HOLDBACK_CHARS + 120)} done`);
        const finHuge = accHuge.finalize();
        assert.equal(finHuge.text.includes('XXXXXX'), false);
        assert.equal(finHuge.text, 'auth=[REDACTED_SECRET] done');
        assert.equal(emHuge.join(''), finHuge.text);

        // Explicit secret > MAX_TRACKED_SECRET_LENGTH is excluded from tail buffering but redacted contiguously up to MAX_CONTIGUOUS_SECRET_LENGTH
        const veryLongExplicit = `long_${'q'.repeat(MAX_TRACKED_SECRET_LENGTH + 50)}`;
        assert.ok(veryLongExplicit.length <= MAX_CONTIGUOUS_SECRET_LENGTH);
        assert.equal(
          collectSandboxSecrets([veryLongExplicit], { maxLength: MAX_TRACKED_SECRET_LENGTH }).includes(veryLongExplicit),
          false
        );
        assert.equal(redactSandboxSecrets(`x=${veryLongExplicit}`, [veryLongExplicit]), 'x=[REDACTED_SECRET]');

        // Too-short (< MIN_TRACKED_SECRET_LENGTH) value does not corrupt ordinary streaming words
        assert.equal(collectSandboxSecrets(['short']).includes('short'), false);
      }

      // 6. Ordinary text continues streaming meaningfully without stalling, plus huge-chunk truncation & pushFallback tail trim
      {
        parameterizedSubcases += 4;
        const secretEnvKeys = [
          'GEMINI_API_KEY',
          'E2B_API_KEY',
          'JWT_SECRET',
          'ENCRYPTION_MASTER_KEY',
          'ENCRYPTION_KEY',
          'DATABASE_URL',
          'OPENROUTER_API_KEY',
          'OPENAI_API_KEY',
          'ANTHROPIC_API_KEY',
          'NOTION_PAT',
          'GITHUB_CLIENT_SECRET',
          'GOOGLE_CLIENT_SECRET',
        ];
        const savedSecretEnv: Record<string, string | undefined> = {};
        for (const key of secretEnvKeys) {
          savedSecretEnv[key] = process.env[key];
          delete process.env[key];
        }
        try {
          // 6a. With no ambient secret matching the trailing char, ordinary text streams immediately before finalize()
          const ordinarySamples = ['sky', 'hello end', 'Bearer the ', 'post ', 'normal progress\n'];
          for (const sample of ordinarySamples) {
            const emOrd: string[] = [];
            const accOrd = new BoundedStreamAccumulator({ onEmit: (c) => emOrd.push(c) });
            accOrd.push(sample);
            assert.equal(emOrd.join(''), sample, `ordinary text stalled: ${JSON.stringify(sample)}`);
            assert.equal(accOrd.finalize().text, sample);
          }

          // 6b. Deterministic matrix across all 16 hex starting characters (0..f):
          // Trailing 1-char prefix of a tracked secret MUST be held back until disambiguated or finalized
          // (preserving 1-char split-boundary redaction), then released intact when not a secret.
          const hexChars = '0123456789abcdef';
          for (const hexCh of hexChars) {
            parameterizedSubcases++;
            const hexSecret = `${hexCh}a1b2c3d4e5f60718293a4b5c6d7e8f90`;
            process.env.JWT_SECRET = hexSecret;

            const emittedPrefix: string[] = [];
            const accHex = new BoundedStreamAccumulator({ onEmit: (c) => emittedPrefix.push(c) });
            accHex.push('hello end');
            if (hexCh === 'd') {
              assert.equal(emittedPrefix.join(''), 'hello en', 'trailing secret start char must be held back');
              accHex.push('!');
              assert.equal(emittedPrefix.join(''), 'hello end!', 'disambiguated char must emit immediately');
              assert.equal(accHex.finalize().text, 'hello end!');
            } else {
              assert.equal(emittedPrefix.join(''), 'hello end', `non-matching prefix ${hexCh} must not stall 'hello end'`);
              assert.equal(accHex.finalize().text, 'hello end');
            }

            // Full 1-char-at-a-time redaction for this exact hex-prefixed secret
            const emittedLeakCheck: string[] = [];
            const accLeak = new BoundedStreamAccumulator({ onEmit: (c) => emittedLeakCheck.push(c) });
            for (const ch of `v=${hexSecret}\n`) accLeak.push(ch);
            const finLeak = accLeak.finalize();
            assert.equal(finLeak.text, 'v=[REDACTED_SECRET]\n', `hex secret ${hexCh} must redact cleanly`);
            assert.equal(emittedLeakCheck.join(''), 'v=[REDACTED_SECRET]\n');
          }
        } finally {
          for (const key of secretEnvKeys) {
            if (savedSecretEnv[key] === undefined) delete process.env[key];
            else process.env[key] = savedSecretEnv[key];
          }
        }

        // Giant chunk with surrogate-pair emojis truncates quickly without U+FFFD
        const giantEmojiChunk = '🚀'.repeat(80_000);
        const accGiant = new BoundedStreamAccumulator({ maxBytes: 4096 });
        accGiant.push(giantEmojiChunk);
        const finGiant = accGiant.finalize();
        assert.equal(finGiant.truncated, true);
        assert.equal(finGiant.text.includes('\uFFFD'), false);
        assert.ok(finGiant.bytesRecorded <= 4096);

        // pushFallback() cutting an e2b_ secret across inspectBudget fails closed (zero partial token leaked)
        const budgetPad = 'P'.repeat(200);
        const tailSecret = `e2b_${crypto.randomBytes(12).toString('hex')}`;
        const accFb = new BoundedStreamAccumulator({ maxBytes: 128 });
        // inspectBudget = 128 + MAX_TAIL_HOLDBACK_CHARS (1024) = 1152; place tailSecret spanning across 1152!
        const splitPos = 1152 - 8;
        const oversizedFallback = 'P'.repeat(splitPos) + tailSecret + 'END';
        accFb.pushFallback(oversizedFallback);
        const finFb = accFb.finalize();
        assert.equal(finFb.truncated, true);
        assert.equal(finFb.text.includes(tailSecret.slice(0, 8)), false);
        assert.ok(budgetPad.length > 0);

        // Close gate drops incomplete pendingTail & ignores late post-close callbacks
        const emClosed: string[] = [];
        const accClose = new BoundedStreamAccumulator({
          extraSecrets: [opaqueSecrets[1]],
          onEmit: (c) => emClosed.push(c),
        });
        accClose.push(`ok=${opaqueSecrets[1].slice(0, 5)}`);
        accClose.close();
        accClose.push(opaqueSecrets[1].slice(5));
        accClose.flush();
        accClose.pushFallback('ignored');
        const finClose = accClose.finalize();
        assert.equal(finClose.text, 'ok=');
        assert.equal(emClosed.join(''), 'ok=');
      }
    });
  } finally {
    restoreEnv();
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`\nSEC-02 Sandbox Isolation Summary: total=${results.length}, passed=${passedCount}, failed=${failedCount}`);
  console.log(`SEC-02 R06.1 & R08.1 Parameterized Regression Matrix Cases Executed: ${parameterizedSubcases}`);
  if (failedCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled error in SEC-02 Sandbox Isolation Suite:', err);
  process.exit(1);
});
