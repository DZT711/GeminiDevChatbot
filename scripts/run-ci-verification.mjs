import cp from 'node:child_process';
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

  const syntheticJwtSecret = 'ci-test-only-jwt-secret-minimum-32-bytes-0123456789';
  const syntheticEncryptionKey = 'ci-test-only-encryption-master-key-minimum-32-bytes-0123';
  const syntheticGeminiSentinel = 'CI_SENTINEL_P01_A_01_DO_NOT_BUNDLE_9f8e7d6c';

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

  console.log('\n[CI-VERIFY] ALL LOCAL & SENTINEL CI CHECKS PASSED.');
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  runCiVerification();
}
