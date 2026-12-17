import assert from 'node:assert/strict';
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
  truncateBoundedOutput,
} from '../config/sandboxConfig.js';
import {
  assertValidWorkspaceId,
  redactSandboxSecrets,
  resolveSandboxWorkspacePath,
  sanitizeSandboxEnv,
} from '../workspace/workspacePolicy.js';
import { E2BWorkspace, type E2BSandboxFactory, type E2BSandboxLike } from '../workspace/E2BWorkspace.js';
import { E2BWorkspaceProvider } from '../workspace/E2BWorkspaceProvider.js';
import { WorkspaceService } from '../services/workspace/WorkspaceService.js';
import { ChangeSetService } from '../services/changes/ChangeSetService.js';
import { ToolExecutionAdapter } from '../services/agentIntegration/execution/ToolExecutionAdapter.js';
import { PlanExecutionService } from '../services/agentIntegration/planning/PlanExecutionService.js';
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
          dirs.add(dirPath);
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

  const testSecretRaw = 'p01a02-test-jwt-secret-minimum-32-bytes-012345';
  const testSecret = new TextEncoder().encode(testSecretRaw);
  const signToken = async (payload: Record<string, any>) =>
    await new jose.SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('10m')
      .sign(testSecret);

  const tokenUserA = await signToken({ id: 'user-a', role: 'USER' });
  const tokenUserB = await signToken({ id: 'user-b', role: 'USER' });

  try {
    // =========================================================================
    // Category A: Sandbox config & fail-closed checks
    // =========================================================================
    await runCase('Category A1: USE_EXECUTION_TOOLS=false fails closed with EXECUTION_DISABLED', async () => {
      const cfg = resolveSandboxConfig({
        USE_EXECUTION_TOOLS: 'false',
        SANDBOX_PROVIDER: 'e2b',
        E2B_API_KEY: 'e2b_valid_synthetic_credential_12345',
      });
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.errorCode, 'EXECUTION_DISABLED');

      const provider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'false', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
      });
      await assert.rejects(
        () => provider.createWorkspace({ id: 'ws_disabled_test', ownerUserId: 'user-a' }),
        (err: unknown) => isSandboxExecutionError(err) && err.code === 'EXECUTION_DISABLED' && err.statusCode === 503
      );
    });

    await runCase('Category A2: Missing, empty, or placeholder E2B_API_KEY fails closed with SANDBOX_CONFIGURATION_INVALID', async () => {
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
              E2B_API_KEY: 'e2b_valid_synthetic_credential_12345',
            }),
          (err: unknown) => isSandboxExecutionError(err) && err.code === 'SANDBOX_PROVIDER_UNSUPPORTED'
        );
      }
    });

    await runCase('Category A4: Sandbox creation failure fails closed (503) with zero host fallback', async () => {
      const failingProvider = new E2BWorkspaceProvider({
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
        sandboxFactory: async () => {
          throw new Error('E2B upstream provisioning rejected (e2b_valid_synthetic_credential_12345)');
        },
      });
      const wsService = new WorkspaceService(failingProvider);
      await assert.rejects(
        () => wsService.executeCode('user-a', 'ws_fail_boot', 'print(1)', 'python'),
        (err: unknown) =>
          isSandboxExecutionError(err) &&
          err.code === 'SANDBOX_CREATION_FAILED' &&
          err.statusCode === 503 &&
          !err.message.includes('e2b_valid_synthetic_credential_12345')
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
          env: { USE_EXECUTION_TOOLS: 'false', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
          env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        apiKey: 'e2b_valid_synthetic_credential_12345',
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        env: { USE_EXECUTION_TOOLS: 'false', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        apiKey: 'e2b_valid_synthetic_credential_12345',
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
        env: { USE_EXECUTION_TOOLS: 'true', SANDBOX_PROVIDER: 'e2b', E2B_API_KEY: 'e2b_valid_synthetic_credential_12345' },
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
      const sanitized = sanitizeSandboxEnv({
        JWT_SECRET: 'super-jwt-secret',
        GEMINI_API_KEY: 'AIzaSyTestSecretKey1234567890',
        E2B_API_KEY: 'e2b_secret_abc123456789',
        ENCRYPTION_MASTER_KEY: 'master-key-value',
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

      const raw = 'Error calling E2B with e2b_secret_abc123456789 and Bearer topsecret.jwt.token';
      const cleaned = redactSandboxSecrets(raw, ['e2b_secret_abc123456789']);
      assert.equal(cleaned.includes('e2b_secret_abc123456789'), false);
      assert.equal(cleaned.includes('topsecret.jwt.token'), false);
      assert.ok(cleaned.includes('[REDACTED_SECRET]'));
    });

    // =========================================================================
    // Category I: HTTP endpoint enforcement & client diagnostics / truthfulness
    // =========================================================================
    await runCase('Category I1: HTTP routes enforce Bearer auth, reject query/header spoofing, return 503 EXECUTION_DISABLED & 400/403 codes', async () => {
      process.env.JWT_SECRET = testSecretRaw;
      process.env.USE_EXECUTION_TOOLS = 'false';
      process.env.SANDBOX_PROVIDER = 'e2b';
      process.env.E2B_API_KEY = 'e2b_valid_synthetic_credential_12345';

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
  } finally {
    restoreEnv();
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`\nSEC-02 Sandbox Isolation Summary: total=${results.length}, passed=${passedCount}, failed=${failedCount}`);
  if (failedCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled error in SEC-02 Sandbox Isolation Suite:', err);
  process.exit(1);
});
