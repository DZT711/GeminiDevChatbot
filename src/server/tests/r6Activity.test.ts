/**
 * R6-05 Truthful Thinking, Tool Activity & Stop Generation Verification Suite (UX01–UX12).
 *
 * Tests classifyActionKind, summarizeToolActivity, and shouldRenderThinkingDrawer directly,
 * plus verifies zero fabricated Internal Monologue / analyzing placeholder copy remains.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyActionKind,
  summarizeToolActivity,
  type ModelAction,
} from '../../client/utils/transparencyLogger.js';
import { shouldRenderThinkingDrawer } from '../../client/components/ThinkingProcessDrawer.js';

let passed = 0;
let failed = 0;

function check(id: string, name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS ${id} — ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL ${id} — ${name}: ${err?.message || err}`);
  }
}

function makeAction(overrides: Partial<ModelAction> & { description: string }): ModelAction {
  return {
    id: Math.random().toString(36).slice(2, 9),
    timestamp: Date.now(),
    category: 'System',
    status: 'completed',
    ...overrides,
  };
}

check('UX01', 'lifecycle Generation started/completed logs classify as lifecycle (NOT tool)', () => {
  const a1 = makeAction({ category: 'Analysis', description: 'Generation started for model: gemini-2.5-flash', kind: 'lifecycle' });
  const a2 = makeAction({ category: 'Analysis', description: 'Initializing neural generation process for model: gemini-2.5-flash' });
  assert.equal(classifyActionKind(a1), 'lifecycle');
  assert.equal(classifyActionKind(a2), 'lifecycle');
});

check('UX02', 'routing logs classify as routing (NOT tool)', () => {
  const r1 = makeAction({ category: 'Network', description: 'Response Routed: DIRECT CHAT', kind: 'routing' });
  const r2 = makeAction({ category: 'Network', description: 'Response Routed: DIRECT CHAT' });
  assert.equal(classifyActionKind(r1), 'routing');
  assert.equal(classifyActionKind(r2), 'routing');
});

check('UX03', 'status logs (search access notice, streaming status) classify as status (NOT tool)', () => {
  const s1 = makeAction({ category: 'Research/Retrieval', description: 'Authorized external Google Search access requested' });
  const s2 = makeAction({ category: 'System', description: 'Connecting to provider...', kind: 'status' });
  assert.equal(classifyActionKind(s1), 'status');
  assert.equal(classifyActionKind(s2), 'status');
});

check('UX04', 'explicit tool executions classify as tool', () => {
  const t1 = makeAction({ category: 'Task Execution', description: 'Invoking neural tool: read_github_file', kind: 'tool' });
  const t2 = makeAction({ category: 'Task Execution', description: 'Tool: web_search' });
  const t3 = makeAction({ category: 'Research/Retrieval', description: 'Fetched doc', metadata: { isToolExecution: true } });
  assert.equal(classifyActionKind(t1), 'tool');
  assert.equal(classifyActionKind(t2), 'tool');
  assert.equal(classifyActionKind(t3), 'tool');
});

check('UX05', 'summarizeToolActivity reports executedToolCount === 0 for trivial FAST chat (init + routing logs)', () => {
  const summary = summarizeToolActivity([
    makeAction({ category: 'Analysis', description: 'Initializing neural generation process for model: gemini-2.5-flash' }),
    makeAction({ category: 'Network', description: 'Response Routed: DIRECT CHAT' }),
    makeAction({ category: 'System', description: 'Preparing stream...' }),
  ]);
  assert.equal(summary.executedToolCount, 0);
  assert.equal(summary.toolActions.length, 0);
  assert.equal(summary.lifecycleActions.length, 1);
  assert.equal(summary.routingActions.length, 1);
  assert.equal(summary.statusActions.length, 1);
});

check('UX06', 'summarizeToolActivity counts ONLY real tool actions and tracks active/failed counts accurately', () => {
  const summary = summarizeToolActivity([
    makeAction({ category: 'Analysis', description: 'Generation started', kind: 'lifecycle' }),
    makeAction({ category: 'Network', description: 'Response Routed: TOOL', kind: 'routing' }),
    makeAction({ category: 'Task Execution', description: 'Tool: read_github_file', status: 'completed', kind: 'tool' }),
    makeAction({ category: 'Task Execution', description: 'Tool: web_search', status: 'active', kind: 'tool' }),
    makeAction({ category: 'Task Execution', description: 'Tool: bad_call', status: 'failed', kind: 'tool' }),
  ]);
  assert.equal(summary.executedToolCount, 3);
  assert.equal(summary.activeToolCount, 1);
  assert.equal(summary.failedToolCount, 1);
});

check('UX07', 'shouldRenderThinkingDrawer returns false for trivial FAST/AUTO chat with no real thoughts or tools', () => {
  assert.equal(
    shouldRenderThinkingDrawer({
      thinkingText: '',
      thoughtDurationSeconds: 0,
      executedToolCount: 0,
      isStoreThinking: false,
    }),
    false,
  );
  assert.equal(
    shouldRenderThinkingDrawer({
      thinkingText: '   \n  ',
      executedToolCount: 0,
      isStoreThinking: false,
    }),
    false,
  );
});

check('UX08', 'shouldRenderThinkingDrawer returns true when real thinking text exists', () => {
  assert.equal(
    shouldRenderThinkingDrawer({
      thinkingText: 'Comparing two algorithms.',
      executedToolCount: 0,
      isStoreThinking: false,
    }),
    true,
  );
});

check('UX09', 'shouldRenderThinkingDrawer returns true when actual executed tool count > 0', () => {
  assert.equal(
    shouldRenderThinkingDrawer({
      thinkingText: '',
      executedToolCount: 1,
      isStoreThinking: false,
    }),
    true,
  );
});

check('UX10', 'shouldRenderThinkingDrawer returns true when recorded thoughtDurationSeconds > 0', () => {
  assert.equal(
    shouldRenderThinkingDrawer({
      thinkingText: '',
      thoughtDurationSeconds: 3,
      executedToolCount: 0,
      isStoreThinking: false,
    }),
    true,
  );
});

check('UX11', 'ThinkingProcessDrawer removes fabricated Internal Monologue and analyzing placeholder copy', () => {
  const drawerPath = path.resolve(process.cwd(), 'src/client/components/ThinkingProcessDrawer.tsx');
  const src = fs.readFileSync(drawerPath, 'utf8');
  assert.equal(src.includes('Internal Monologue'), false);
  assert.equal(src.includes('Analyzing query and planning implementation steps'), false);
  assert.equal(src.includes('Tools (${allActions.length})'), false);
  assert.ok(src.includes('Tools (${executedTools.length})'));
});

check('UX12', 'ChatWindow exposes stable stop-generation-btn and handleStop marks cancel requested before abort', () => {
  const cwPath = path.resolve(process.cwd(), 'src/client/components/ChatWindow.tsx');
  const hookPath = path.resolve(process.cwd(), 'src/client/hooks/useChatSessions.ts');
  const cwSrc = fs.readFileSync(cwPath, 'utf8');
  const hookSrc = fs.readFileSync(hookPath, 'utf8');
  assert.ok(cwSrc.includes('data-testid="stop-generation-btn"'));
  assert.ok(hookSrc.indexOf('markCancelRequested()') !== -1);
  assert.ok(hookSrc.indexOf('cancellationRegistryRef.current.abortRun(sessionId, sessionRunId)') !== -1);
  assert.ok(
    hookSrc.indexOf('markCancelRequested()') <
      hookSrc.indexOf('cancellationRegistryRef.current.abortRun(sessionId, sessionRunId)'),
  );
});

console.log(`\n[R6-ACTIVITY] Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
