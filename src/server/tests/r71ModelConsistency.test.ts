/**
 * R7.1-05 Model Selection UI Consistency Suite (MODEL-R7-01–MODEL-R7-08)
 *
 * Verifies single-source-of-truth derivation across ModelSelector, ChatWindow,
 * and DevEngine, unrestricted-key explicit model preservation, and stale-closure
 * protection in useModelSettings.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  captureRequestExecutionSnapshot,
  deriveActiveModelDisplayState,
  formatContextCapacity,
  pickBestModelForContext,
} from '../../client/services/modelSelectionPolicy.js';

const modelSelectorSrc = fs.readFileSync(path.resolve('src/client/components/ModelSelector.tsx'), 'utf8');
const chatWindowSrc = fs.readFileSync(path.resolve('src/client/components/ChatWindow.tsx'), 'utf8');
const devEngineSrc = fs.readFileSync(path.resolve('src/client/pages/DevEngine.tsx'), 'utf8');
const useModelSettingsSrc = fs.readFileSync(path.resolve('src/client/hooks/useModelSettings.ts'), 'utf8');

const results: Array<{ id: string; name: string; status: 'PASS' | 'FAIL'; error?: string }> = [];

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ id, name, status: 'PASS' });
  } catch (err) {
    results.push({ id, name, status: 'FAIL', error: err instanceof Error ? err.message : String(err) });
  }
}

async function main() {
  await check('MODEL-R7-01', 'Helium model derives consistent 4 HELIUM label and 128K context (never stale LITE)', () => {
    const state = deriveActiveModelDisplayState({
      selectedModelId: 'gemini-4-helium',
      modelCatalog: [{ id: 'gemini-4-helium', name: 'Gemini 4 Helium', provider: 'google', contextLength: 128000 }],
    });
    assert.equal(state.shortLabel, '4 HELIUM');
    assert.equal(state.shortLabel.includes('LITE'), false);
    assert.equal(state.displayName, 'Gemini 4 Helium');
    assert.equal(state.maxContextTokens, 128000);
    assert.equal(state.formattedContext, '128K');
  });

  await check('MODEL-R7-02', 'Known enum models derive canonical labels and catalog context capacities', () => {
    const lite = deriveActiveModelDisplayState({
      selectedModelId: 'gemini-3.1-flash-lite',
      modelCatalog: [{ id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', provider: 'google', contextLength: 1000000 }],
    });
    assert.equal(lite.shortLabel, 'LITE 3.1');
    assert.equal(lite.maxContextTokens, 1000000);
    assert.equal(lite.formattedContext, '1M');

    const pro = deriveActiveModelDisplayState({ selectedModelId: 'gemini-3.1-pro-preview' });
    assert.equal(pro.shortLabel, 'PRO 3.1');
  });

  await check('MODEL-R7-03', 'Hybrid and empty model IDs derive safe deterministic defaults', () => {
    const hybrid = deriveActiveModelDisplayState({ selectedModelId: 'hybrid' });
    assert.equal(hybrid.shortLabel, 'HYBRID');
    assert.equal(hybrid.maxContextTokens, 1_000_000);
    assert.equal(hybrid.formattedContext, '1M');

    const empty = deriveActiveModelDisplayState({ selectedModelId: '', fallbackLabel: 'SELECT MODEL' });
    assert.equal(empty.shortLabel, 'SELECT MODEL');
    assert.equal(empty.formattedContext, '128K');
  });

  await check('MODEL-R7-04', 'Custom namespaced OpenRouter/OpenAI model IDs format cleanly without LITE bleed', () => {
    const state = deriveActiveModelDisplayState({
      selectedModelId: 'openai/gpt-5-mini:free',
      modelCatalog: [{ id: 'openai/gpt-5-mini:free', name: 'GPT-5 Mini', provider: 'openrouter', contextLength: 256000 }],
    });
    assert.equal(state.shortLabel, 'GPT 5 MINI');
    assert.equal(state.displayName, 'GPT-5 Mini');
    assert.equal(state.formattedContext, '256K');
  });

  await check('MODEL-R7-05', 'formatContextCapacity handles K, M, fractional M, and invalid values safely', () => {
    assert.equal(formatContextCapacity(128000), '128K');
    assert.equal(formatContextCapacity(1000000), '1M');
    assert.equal(formatContextCapacity(2500000), '2.5M');
    assert.equal(formatContextCapacity(0), '128K');
    assert.equal(formatContextCapacity(NaN), '128K');
  });

  await check('MODEL-R7-06', 'ModelSelector, ChatWindow, and DevEngine all consume deriveActiveModelDisplayState', () => {
    assert.ok(modelSelectorSrc.includes('deriveActiveModelDisplayState('));
    assert.ok(chatWindowSrc.includes('deriveActiveModelDisplayState('));
    assert.ok(devEngineSrc.includes('deriveActiveModelDisplayState('));
    assert.equal(modelSelectorSrc.includes('LITE 3.1'), false, 'No duplicate inline label ternary in ModelSelector');
    assert.equal(chatWindowSrc.includes('"Flash 3.8"'), false, 'No duplicate inline label ternary in ChatWindow');
  });

  await check('MODEL-R7-07', 'pickBestModelForContext preserves compatible selection on unrestricted key while denying allowlist misses', () => {
    const unrestricted = pickBestModelForContext({
      preferredModel: 'gemini-4-helium',
      provider: 'google',
      activeKey: { id: 'k-unr', provider: 'google' },
      modelCatalog: [{ id: 'gemini-4-helium', provider: 'google' }],
    });
    assert.equal(unrestricted, 'gemini-4-helium');

    const restricted = pickBestModelForContext({
      preferredModel: 'gemini-4-helium',
      provider: 'google',
      activeKey: { id: 'k-res', provider: 'google', models: ['gemini-3.1-flash-lite'] },
      modelCatalog: [
        { id: 'gemini-4-helium', provider: 'google' },
        { id: 'gemini-3.1-flash-lite', provider: 'google' },
      ],
    });
    assert.equal(restricted, 'gemini-3.1-flash-lite');

    const emptyAllowlist = pickBestModelForContext({
      preferredModel: 'gemini-4-helium',
      provider: 'google',
      activeKey: { id: 'k-empty', provider: 'google', models: [] },
      modelCatalog: [{ id: 'gemini-4-helium', provider: 'google' }],
    });
    assert.equal(emptyAllowlist, '');
  });

  await check('MODEL-R7-08', 'useModelSettings guards late catalog refreshes with live currentModelRef and keeps request snapshots frozen', () => {
    assert.ok(useModelSettingsSrc.includes('const currentModelRef = useRef<string>(currentModel);'));
    assert.ok(useModelSettingsSrc.includes('const liveCurrentModel = currentModelRef.current;'));
    const snap = captureRequestExecutionSnapshot({
      userId: 'u1',
      activeKey: { id: 'k1', provider: 'google', key: 'synth-key', models: ['gemini-4-helium'] },
      model: 'gemini-4-helium',
    });
    assert.equal(Object.isFrozen(snap), true);
    assert.equal(snap.model, 'gemini-4-helium');
  });

  const failed = results.filter((r) => r.status === 'FAIL');
  for (const r of results) {
    console.log(`[${r.status}] ${r.id}: ${r.name}${r.error ? ` — ${r.error}` : ''}`);
  }
  console.log(`\nR7.1 Model Consistency Suite: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
