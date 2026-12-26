/**
 * PRC-02 Production Reliability & Targeted Corrections — Deterministic Regression Suite
 *
 * Covers:
 *   PRC02-01A: ChatController disconnect listener uses res.on('close') + req.on('aborted') (not req.on('close'))
 *   PRC02-01B: AgentIntegrationService skips saveMessage / message_saved / IDLE / error persistence when externalSignal aborted or res destroyed/ended
 *   PRC02-01C: ConversationMessageService prevents resurrecting duplicate non-stopped CHAT_FINAL sibling for same (sessionId, parentMessageId)
 *   PRC02-01D: UserController prunes explicitly supersededMessageIds on retry completion without touching unrelated messages
 *   PRC02-01E: useChatSessions tracks supersededAssistantIds across handleRegenerateMessage -> chat_completion
 *   PRC02-02A: KeyAndAiHelperController caps /api/ai/autocomplete timeout independently (default <= 8s) while preserving short upstreamTimeoutMs overrides
 *   PRC02-02B: geminiService.generateAutocomplete forwards AbortSignal and useChatSessions aborts stale requests & skips non-Google active keys
 *   PRC02-03A: LLMService OpenAI-compatible stream yields ephemeral thought parts for delta.reasoning_content / delta.reasoning without polluting text
 *   PRC02-03B: LLMService OpenAI-compatible stream terminates cleanly on abortSignal and tolerates empty/usage-only chunks
 *   PRC02-04A: DevEngine.tsx and Sidebar.tsx enforce flex/scroll containment so header cannot be clipped at 1363x936 (ChatWindow.tsx untouched)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { SignJWT } from 'jose';
import { ConversationMessageService } from '../services/message/ConversationMessageService.js';
import { createKeyAndAiHelperRouter } from '../controllers/KeyAndAiHelperController.js';
import { LLMService } from '../services/llmService.js';
import { AgentIntegrationService } from '../services/agentIntegration/AgentIntegrationService.js';
import { di } from '../di.js';
import { encodeMessageMetaIntoAttachments } from '../../shared/streamingProtocol.js';

let passed = 0;
let failed = 0;

async function check(id: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ [${id}] ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ [${id}] ${name}: ${err?.message || err}`);
    failed++;
  }
}

async function run() {
  console.log('\n=== PRC-02 Reliability Regression Suite ===\n');

  const chatCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/ChatController.ts'), 'utf8');
  const agentSvcSrc = fs.readFileSync(path.resolve('src/server/services/agentIntegration/AgentIntegrationService.ts'), 'utf8');
  const userCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/UserController.ts'), 'utf8');
  const msgSvcSrc = fs.readFileSync(path.resolve('src/server/services/message/ConversationMessageService.ts'), 'utf8');
  const useChatSrc = fs.readFileSync(path.resolve('src/client/hooks/useChatSessions.ts'), 'utf8');
  const geminiSvcSrc = fs.readFileSync(path.resolve('src/client/services/geminiService.ts'), 'utf8');
  const devEngineSrc = fs.readFileSync(path.resolve('src/client/pages/DevEngine.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.resolve('src/client/components/Sidebar.tsx'), 'utf8');
  const keyCtrlSrc = fs.readFileSync(path.resolve('src/server/controllers/KeyAndAiHelperController.ts'), 'utf8');

  // --- PRC-02-01: Stop -> Retry -> Reload Duplicate Integrity ---

  await check('PRC02-01A', 'ChatController uses req.on(aborted) + res.on(close) instead of req.on(close)', () => {
    assert.ok(chatCtrlSrc.includes("req.on('aborted', onClientDisconnect)"), 'Must listen to req.on(aborted)');
    assert.ok(chatCtrlSrc.includes("res.on('close', onClientDisconnect)"), 'Must listen to res.on(close)');
    assert.ok(!chatCtrlSrc.includes("req.on('close', onClientDisconnect)"), 'Must not rely on req.on(close) post-express.json()');
    assert.ok(chatCtrlSrc.includes("req.off('aborted', onClientDisconnect)"), 'Must clean up req.off(aborted)');
  });

  await check('PRC02-01B', 'AgentIntegrationService guards saveMessage/message_saved/IDLE/error against externalSignal & destroyed res', () => {
    assert.ok(
      agentSvcSrc.includes('if (request.sessionId && !activeExecution.cancelled && !abortController.signal.aborted)'),
      'Must preserve R7P06 guard expression',
    );
    assert.ok(
      agentSvcSrc.includes('!externalSignal?.aborted && !res?.destroyed && !res?.writableEnded'),
      'Must guard assistant saveMessage and event emission against aborted externalSignal / destroyed or ended res',
    );
    assert.ok(
      agentSvcSrc.includes('preventDuplicateChatFinalForParent:'),
      'Must pass preventDuplicateChatFinalForParent to ConversationMessageService.saveMessage',
    );
  });

  await check('PRC02-01B-RT', 'AgentIntegrationService skips assistant persistence when externalSignal aborts mid-stream', async () => {
    const origSave = di.conversationMessageService.saveMessage;
    const origGetClient = di.llmService.getClient;
    const origSetStatus = di.agentSessionService.setStatus;
    let assistantSaveCalls = 0;

    (di.conversationMessageService as any).saveMessage = async (msg: any) => {
      if (msg?.role === 'model' || msg?.messageRole === 'ASSISTANT') {
        assistantSaveCalls++;
        throw new Error('assistant saveMessage must NOT be called when externalSignal is aborted');
      }
      return msg;
    };
    (di.agentSessionService as any).setStatus = async () => {};

    const controller = new AbortController();
    (di.llmService as any).getClient = () => ({
      models: {
        generateContentStream: async function* () {
          yield { text: 'late generated answer', candidates: [{ content: { parts: [{ text: 'late generated answer' }] } }] };
          controller.abort();
        },
      },
    });

    const res = {
      writableEnded: false,
      destroyed: false,
      write: () => true,
      flush: () => {},
      end: () => { res.writableEnded = true; },
    };

    try {
      const svc = new AgentIntegrationService();
      await svc.handleRequest(
        {
          sessionId: 'sess-prc02-abort',
          userId: 'user-prc02',
          cleanPrompt: 'hello',
          history: [],
          apiKey: 'AIzaTestKeyForAbortGuard123456',
          provider: 'google',
          model: 'gemini-2.5-flash',
          routingStrategy: 'DIRECT_CHAT',
          interactionType: 'CHAT',
          assistantMessageId: 'asst-1-aborted',
          userMessageId: 'user-1',
        } as any,
        res,
        controller.signal,
      );
      assert.equal(assistantSaveCalls, 0, 'Must never persist assistant message when externalSignal is aborted');
    } finally {
      (di.conversationMessageService as any).saveMessage = origSave;
      (di.llmService as any).getClient = origGetClient;
      (di.agentSessionService as any).setStatus = origSetStatus;
    }
  });

  await check('PRC02-01C', 'ConversationMessageService blocks duplicate non-stopped CHAT_FINAL sibling for same parentMessageId', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now() + 60_000;

    // 1. User message
    await svc.saveMessage({
      id: 'u-1',
      sessionId: 's-1',
      userId: 'usr-1',
      role: 'user',
      messageRole: 'USER',
      interactionType: 'CHAT',
      messageKind: 'USER_INPUT',
      responseCode: 'USER_INPUT',
      content: 'Multi-line prompt',
    });

    // 2. Retry assistant response saved first (asst-2)
    const saved2 = await svc.saveMessage({
      id: 'asst-2',
      sessionId: 's-1',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-1',
      content: 'Retry completed response',
      preventDuplicateChatFinalForParent: true,
    } as any);
    assert.equal(saved2.id, 'asst-2');

    // 3. Late Run 1 assistant response (asst-1) arrives after regeneration deleted it
    const late1 = await svc.saveMessage({
      id: 'asst-1',
      sessionId: 's-1',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-1',
      content: 'Stale Run 1 generated response',
      preventDuplicateChatFinalForParent: true,
    } as any);
    assert.equal(late1.id, 'asst-2', 'Late stale sibling must NOT overwrite or insert beside active asst-2');

    const msgs = await svc.getSessionMessages('s-1', 'usr-1');
    const chatFinals = msgs.filter((m) => m.responseCode === 'CHAT_FINAL');
    assert.equal(chatFinals.length, 1, 'Only one non-stopped CHAT_FINAL response should exist for parent u-1');
    assert.equal(chatFinals[0].id, 'asst-2');
    assert.equal(chatFinals[0].content, 'Retry completed response');
  });

  await check('PRC02-01C-STOPPED', 'ConversationMessageService allows CHAT_FINAL retry sibling when prior sibling is durably stopped', async () => {
    const svc = new ConversationMessageService();
    (svc as any).dbAvailable = false;
    (svc as any).lastDbCheck = Date.now() + 60_000;

    await svc.saveMessage({
      id: 'asst-stopped',
      sessionId: 's-2',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-2',
      content: 'Stopped before text.',
      attachments: encodeMessageMetaIntoAttachments([], { stopped: true, generationPhase: 'stopped' }),
      preventDuplicateChatFinalForParent: true,
    } as any);

    const retrySaved = await svc.saveMessage({
      id: 'asst-retry',
      sessionId: 's-2',
      userId: 'usr-1',
      role: 'model',
      messageRole: 'ASSISTANT',
      interactionType: 'CHAT',
      messageKind: 'CHAT_RESPONSE',
      responseCode: 'CHAT_FINAL',
      parentMessageId: 'u-2',
      content: 'Fresh retry response',
      preventDuplicateChatFinalForParent: true,
    } as any);

    assert.equal(retrySaved.id, 'asst-retry', 'Retry must succeed when only prior sibling is durably stopped');
  });

  await check('PRC02-01C-DB', 'ConversationMessageService DB path uses advisory lock + sibling check when preventDuplicateChatFinalForParent is set', () => {
    assert.ok(msgSvcSrc.includes('preventDuplicateChatFinalForParent?: boolean'), 'CanonicalMessageInput must declare preventDuplicateChatFinalForParent');
    assert.ok(msgSvcSrc.includes('pg_advisory_xact_lock'), 'DB duplicate sibling guard must serialize with advisory lock');
  });

  await check('PRC02-01D', 'UserController handles supersededMessageIds scoped to sessionId without weakening partial-write safety', () => {
    assert.ok(userCtrlSrc.includes('!isPartialWrite || s.authoritativeMessages === true'), 'Must preserve existing authoritativeMessages rule');
    assert.ok(userCtrlSrc.includes('s.supersededMessageIds'), 'Must handle explicit supersededMessageIds');
    assert.ok(userCtrlSrc.includes('!incomingMsgIdSet.has(id)'), 'Must never delete incoming message IDs');
  });

  await check('PRC02-01E', 'useChatSessions tracks supersededAssistantIds across retry -> chat_completion', () => {
    assert.ok(useChatSrc.includes('supersededAssistantIdsBySessionRef'), 'Must track superseded IDs per session');
    assert.ok(useChatSrc.includes('supersededMessageIds'), 'Must send supersededMessageIds on retry completion payload');
  });

  // --- PRC-02-02: Autocomplete HTTP 504 ---

  await check('PRC02-02A', 'KeyAndAiHelperController caps autocomplete timeout independently while honoring short upstreamTimeoutMs', async () => {
    assert.ok(keyCtrlSrc.includes('autocompleteTimeoutMs?: number'), 'Deps interface must expose optional autocompleteTimeoutMs');
    assert.ok(
      keyCtrlSrc.includes('Math.min(partialDeps.upstreamTimeoutMs ?? 30_000, 8_000)'),
      'Default autocompleteTimeoutMs must be capped at 8s',
    );

    const secret = new TextEncoder().encode('prc02-test-jwt-secret-at-least-32-chars!');
    const token = await new SignJWT({ id: 'u-auto', email: 'auto@test.dev', role: 'USER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);

    let observedSignalAborted = false;
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createKeyAndAiHelperRouter({
        getJwtSecret: () => ({ ok: true, secret }),
        resolveCallerRole: async () => 'USER',
        isSharedKeyAuthorized: async () => false,
        resolveCallerGoogleKeyRecord: async () => ({ status: 'not_found' }),
        resolveOwnedKeyRecord: async () => ({ status: 'not_found' }),
        upstreamTimeoutMs: 30_000,
        autocompleteTimeoutMs: 60,
        llmService: {
          getTypeEnum: () => ({}),
          getClient: () => ({
            models: {
              generateContent: ({ config }: any) =>
                new Promise((_resolve, reject) => {
                  config?.abortSignal?.addEventListener('abort', () => {
                    observedSignalAborted = true;
                    reject(new Error('aborted'));
                  });
                }),
            },
          }),
        },
      }),
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as any;
      const start = Date.now();
      const resp = await fetch(`http://127.0.0.1:${addr.port}/api/ai/autocomplete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ prompt: 'write a helper function', customKey: 'AIzaTestAutocompleteKey123456' }),
      });
      const elapsed = Date.now() - start;
      assert.equal(resp.status, 504);
      const body = await resp.json() as any;
      assert.equal(body.code, 'UPSTREAM_TIMEOUT');
      assert.ok(elapsed < 2000, `Expected fast autocomplete timeout, got ${elapsed}ms`);
      assert.equal(observedSignalAborted, true, 'Autocomplete timeout must abort upstream signal');
    } finally {
      server.close();
    }
  });

  await check('PRC02-02B', 'geminiService.generateAutocomplete supports AbortSignal and useChatSessions skips non-Google keys & aborts stale calls', () => {
    assert.ok(
      geminiSvcSrc.includes('async generateAutocomplete(prompt: string, customKey?: string, signal?: AbortSignal)'),
      'generateAutocomplete must accept AbortSignal',
    );
    assert.ok(geminiSvcSrc.includes('{ signal }'), 'generateAutocomplete must forward signal to apiClient.post');
    assert.ok(useChatSrc.includes('abortController.abort()'), 'useChatSessions autocomplete effect must abort superseded requests');
    assert.ok(
      useChatSrc.includes("provider || 'google').toLowerCase() !== 'google'") ||
      useChatSrc.includes("provider !== 'google'"),
      'useChatSessions must skip Google autocomplete calls when active key is non-Google',
    );
  });

  // --- PRC-02-03: Streaming Reliability & Reasoning Chunks ---

  await check('PRC02-03A', 'LLMService OpenAI-compatible stream emits ephemeral thought parts for reasoning_content and reasoning', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const sse = [
        'data: {"choices":[{"delta":{"reasoning_content":"Thinking step 1..."}}]}\n\n',
        'data: {"choices":[]}\n\n',
        'data: {"choices":[{"delta":{"reasoning":" step 2"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }) as any;

    try {
      const llm = new LLMService();
      const client = llm.getClient('nvapi-test-key-1234567890', 'https://integrate.api.nvidia.com/v1', 'nvidia');
      const stream = await client.models.generateContentStream({
        model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      });
      const thoughts: string[] = [];
      const texts: string[] = [];
      for await (const chunk of stream) {
        const parts = chunk.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          if (p.thought === true && p.text) thoughts.push(p.text);
        }
        if (chunk.text) texts.push(chunk.text);
      }
      assert.deepEqual(thoughts, ['Thinking step 1...', ' step 2'], 'Must surface reasoning_content and reasoning as thought parts');
      assert.equal(texts.join(''), 'Hello world!', 'Must stream public content without leaking reasoning into text');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await check('PRC02-03B', 'LLMService OpenAI-compatible stream stops cleanly when abortSignal is aborted mid-stream', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const sse = [
        'data: {"choices":[{"delta":{"content":"chunk1"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"chunk2"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"chunk3"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }) as any;

    try {
      const llm = new LLMService();
      const client = llm.getClient('sk-or-v1-test-key-1234567890', 'https://openrouter.ai/api/v1', 'openrouter');
      const ac = new AbortController();
      const stream = await client.models.generateContentStream({
        model: 'recursive/flint-latest:free',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { abortSignal: ac.signal },
      });
      const received: string[] = [];
      for await (const chunk of stream) {
        if (chunk.text) received.push(chunk.text);
        if (received.length === 1) ac.abort();
      }
      assert.deepEqual(received, ['chunk1'], 'Must stop yielding chunks once abortSignal aborts');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // --- PRC-02-04: Desktop Viewport Header Clipping ---

  await check('PRC02-04A', 'DevEngine.tsx and Sidebar.tsx enforce h-full min-h-0 overflow scroll containment', () => {
    assert.ok(devEngineSrc.includes('flex h-screen min-h-0'), 'DevEngine outer shell must include min-h-0');
    assert.ok(
      devEngineSrc.includes('<main className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden bg-transparent relative">'),
      'DevEngine <main> must constrain height with min-h-0 h-full overflow-hidden',
    );
    assert.ok(
      sidebarSrc.includes('border-r flex flex-col shrink-0 h-full min-h-0 overflow-hidden transition-all duration-300 relative'),
      'Sidebar <aside> must constrain height with h-full min-h-0 overflow-hidden',
    );
    assert.ok(
      sidebarSrc.includes('p-6 flex-1 min-h-0 overflow-y-auto custom-scrollbar'),
      'Sidebar nav pane must scroll internally with flex-1 min-h-0 overflow-y-auto',
    );
    assert.ok(
      sidebarSrc.includes('mt-auto shrink-0 p-4 border-t border-border-dim bg-[#0a0a0c] space-y-4'),
      'Sidebar bottom panel must be shrink-0 inside constrained aside',
    );
  });

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Unhandled error in PRC-02 test suite:', err);
  process.exit(1);
});
