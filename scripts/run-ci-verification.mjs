import cp from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function runStep(label, cmd, args, extraEnv = {}) {
  console.log(`\n==> [CI-VERIFY] ${label}`);
  const mergedEnv = {
    ...process.env,
    ...extraEnv,
  };
  const result = cp.spawnSync(cmd, args, {
    stdio: 'inherit',
    env: mergedEnv,
    shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
  });
  if (result.status !== 0) {
    console.error(`\n[CI-VERIFY] FAILED at step "${label}" (exit code ${result.status ?? 1})`);
    process.exit(result.status ?? 1);
  }
}

export function runCiVerification() {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const nodeCmd = process.execPath;

  const syntheticJwtSecret = crypto.randomBytes(32).toString('hex');
  const syntheticEncryptionKey = crypto.randomBytes(32).toString('hex');
  const syntheticGeminiSentinel = `CI_SENTINEL_${crypto.randomBytes(16).toString('hex')}`;

  runStep('Deterministic engineering skill bootstrap (R53)', npmCmd, ['run', 'bootstrap:skills']);

  runStep('Skill registry and routing verification (R48/R49/R53)', npmCmd, ['run', 'verify:skills']);

  runStep('Portability and CI input eligibility check (R50/R53)', npmCmd, ['run', 'verify:portability']);

  runStep('TypeScript typecheck', npmCmd, ['run', 'typecheck']);

  runStep('Unit verification suite', npmCmd, ['run', 'test:unit'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
  });

  runStep('Security isolation regression suite', npmCmd, ['run', 'test:security'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
  });

  runStep('Sandbox execution isolation suite (SEC-02)', npmCmd, ['run', 'test:sandbox-security'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Post-P01-A-02 regression suite (R09-R38)', npmCmd, ['run', 'test:regressions'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Review corrections suite (R39-R45)', npmCmd, ['run', 'test:review-r39-r45'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Targeted corrections & workflow suite (R46-R48)', npmCmd, ['run', 'test:review-r46-r48'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Independent review correction suite (R49-R52)', npmCmd, ['run', 'test:review-r49-r52'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Deterministic skill bootstrap & portability suite (R53)', npmCmd, ['run', 'test:review-r53'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Batch A streaming & conversation reliability suite (R54/R55/R56/R58)', npmCmd, ['run', 'test:review-r54-batch-a'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Batch A independent review corrections R1 suite (R54.1–R58.2)', npmCmd, ['run', 'test:batch-a-corrections'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Batch A Round 2 route, meta, ack, edit, and stop suite (R2-01–R2-09)', npmCmd, ['run', 'test:batch-a-r2'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Batch A Round 3 lock, encryption, diff, and contract suite (R3-01–R3-07)', npmCmd, ['run', 'test:batch-a-r3'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Credential registration lifecycle & masking suite (R2-11/R2-12)', npmCmd, ['run', 'test:credential-registration'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Real ChatController SSE streaming integration suite (R54.3)', npmCmd, ['run', 'test:streaming-integration'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R4 routing, model fidelity & header safety suite (ROUTE01–ROUTE25)', npmCmd, ['run', 'test:r4-routing'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R4 performance & latency budget suite (PERF01–PERF10)', npmCmd, ['run', 'test:r4-performance'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R4 sync queue, EventSource leak & diagnostic truthfulness suite (SYNC01–SYNC10)', npmCmd, ['run', 'test:r4-sync'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R5 CI workflow & Playwright provisioning suite (CI01–CI10)', npmCmd, ['run', 'test:r5-ci'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R5 unified retry governance & sanitized logging suite (RETRY01–RETRY12, LOG01–LOG06)', npmCmd, ['run', 'test:r5-retry'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R5 incremental session sync suite (SYNC01–SYNC12)', npmCmd, ['run', 'test:r5-sync'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R5 behavioral performance & latency observability suite (PERF01–PERF12)', npmCmd, ['run', 'test:r5-performance'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R6 hydration safety & pre-hydration mutation suite (HYD01–HYD08)', npmCmd, ['run', 'test:r6-hydration'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R6 monotonic ACK ordering & empty appliedSessionIds suite (ACK01–ACK12)', npmCmd, ['run', 'test:r6-sync'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R6 accurate latency diagnostics & DOM commit suite (LAT01–LAT10)', npmCmd, ['run', 'test:r6-performance'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R6 truthful thinking, tool activity & Stop suite (UX01–UX12)', npmCmd, ['run', 'test:r6-activity'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7 persistence stabilization, locking scope & privacy-safe diagnostics (R7-01/R7-09)', npmCmd, ['run', 'test:r7-persistence'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7 true incremental persistence & synthetic fixtures benchmark (INC01–INC10, R7-07)', npmCmd, ['run', 'test:r7-incremental'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7 authoritative Stop & generation finality suite (STOP01–STOP12)', npmCmd, ['run', 'test:r7-stop'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7 edit persistence, non-destructive regenerate & notification dedupe (EDIT-R7, REGEN, R7-06)', npmCmd, ['run', 'test:r7-edit-regenerate'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.1 atomic session write ordering suite (ATOM01–ATOM10)', npmCmd, ['run', 'test:r7-1-ordering'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.1 stop finality, key alias preservation & recovery ordering suite (FINAL01–FINAL16)', npmCmd, ['run', 'test:r7-1-finality'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.1 per-account diagnostics isolation suite (DIAG01–DIAG10)', npmCmd, ['run', 'test:r7-1-diagnostics'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.1 model selection UI consistency suite (MODEL-R7-01–MODEL-R7-08)', npmCmd, ['run', 'test:r7-1-model'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.2 controlled SSE protocol contract suite (PROTO01–PROTO10)', npmCmd, ['run', 'test:r7-2-protocol'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.2 Markdown ordered-list consistency suite (MD-R72-01–MD-R72-08)', npmCmd, ['run', 'test:r7-2-markdown'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.4 worker pool lifecycle, preference sync & concurrency suite (POOL01–06, PREF01–10, CONC01–04)', npmCmd, ['run', 'test:r7-4'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('R7.5 cancellation isolation, CI coverage drift guard & preference race suite (CANCEL01–10, CI-DRIFT01–06, RACE01–08)', npmCmd, ['run', 'test:r7-5'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Provider key validation & endpoint guard suite (OpenRouter / OpenAI / NVIDIA NIM)', npmCmd, ['run', 'test:provider-key-validation'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Brain sanitization, Notion pagination & deduplication suite (PRC-01.1)', npmCmd, ['run', 'test:brain-learning-sync'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('PRC-02.1 reliability, supersession, finality & streaming safety suite', npmCmd, ['run', 'test:prc02-reliability'], {
    NODE_ENV: 'test',
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    ALLOW_SHARED_SERVER_GEMINI_KEY: 'false',
    USE_EXECUTION_TOOLS: 'false',
  });

  runStep('Clean build artifacts', nodeCmd, ['scripts/clean.mjs']);

  runStep('Production build with synthetic secret sentinels', npmCmd, ['run', 'build'], {
    NODE_ENV: 'production',
    GEMINI_API_KEY: syntheticGeminiSentinel,
    JWT_SECRET: syntheticJwtSecret,
    ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    CI_SENTINEL_SECRET: syntheticGeminiSentinel,
  });

  runStep(
    'Public/server artifact separation and secret isolation scan',
    nodeCmd,
    ['scripts/verify-build-security.mjs', '--require-sentinels'],
    {
      CI_REQUIRE_SENTINELS: 'true',
      CI_SENTINEL_SECRET: syntheticGeminiSentinel,
      GEMINI_API_KEY: syntheticGeminiSentinel,
      JWT_SECRET: syntheticJwtSecret,
      ENCRYPTION_MASTER_KEY: syntheticEncryptionKey,
    },
  );

  runStep('Bundle size budget report', nodeCmd, ['scripts/verify-bundle-size.mjs']);

  runStep('Offline serverless artifact & E2B module smoke check', nodeCmd, ['scripts/verify-serverless-smoke.mjs']);

  console.log('\n[CI-VERIFY] ALL LOCAL & SENTINEL CI CHECKS PASSED.');
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  runCiVerification();
}
