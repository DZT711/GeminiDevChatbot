import express from 'express';
import bcrypt from 'bcryptjs';
import * as jose from 'jose';
import crypto from 'crypto';
import { eq, sql, inArray } from 'drizzle-orm';
import path from 'path';
import { db } from '../db/index.js';
import { users, accounts, userPreferences, apiKeys, customSkills, sessions, messages, modelInformation } from '../db/schema.js';
import { encryptKey, decryptKey, CredentialDecryptionError } from '../lib/encryption.js';
import { CLASSIFICATION_MODEL, EMBEDDING_MODEL, DEFAULT_CHAT_MODEL, FALLBACK_CHAT_MODEL, PRO_CHAT_MODEL, FLASH_3_8_CHAT_MODEL, isThoughtSignatureModel, getThinkingConfigForModel } from '../agent/agent.config.js';
import { di } from "../di.js";
import { UnsupportedProviderError, isSupportedServerProvider } from '../services/llmService.js';
import { formatAgentError } from '../utils/agentErrorFormatter.js';
import { getBaseUrl, txWithUser, resolveGoogleApiKey, determineRoutingStrategy, verifyControllerJwt, isAuthConfigError } from './utils.js';
import { AgentFeatureFlags } from '../services/agentIntegration/AgentFeatureFlags.js';
import { AgentAdapter } from '../services/agentIntegration/AgentAdapter.js';
import { AgentIntegrationService, adaptContentsForModelSwitch, sanitizeAllToolTurnsToText } from '../services/agentIntegration/AgentIntegrationService.js';
import { RetrieverAdapter } from '../services/agentIntegration/retrieval/RetrieverAdapter.js';
import { ContextIntegrationService } from '../services/agentIntegration/context/ContextIntegrationService.js';
import { ContextBuilderAdapter } from '../services/agentIntegration/context/ContextBuilderAdapter.js';
import { PromptContextMapper } from '../services/agentIntegration/context/PromptContextMapper.js';
import { ExecutionIntegrationService } from '../services/agentIntegration/execution/ExecutionIntegrationService.js';

export const router = express.Router();

router.post('/summarize-memory', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'No token' });
    const token = authHeader.split(' ')[1];
    const { payload } = await verifyControllerJwt(token).catch((err) => {
      if (isAuthConfigError(err)) throw err;
      return { payload: null };
    });
    if (!payload || !payload.id) return res.status(401).json({ error: 'Invalid token' });

    const { logs, existingSummary } = req.body;
    
    let apiKey: string | undefined;
    try {
      apiKey = await resolveGoogleApiKey(payload.id as string, undefined, 'google');
    } catch (err: any) {
      if (err instanceof CredentialDecryptionError) {
        return res.status(422).json({ code: err.code, error: 'Stored credential could not be decrypted. Please re-enter it in Settings.' });
      }
      throw err;
    }
    if (!apiKey || apiKey.trim() === '') {
      return res.status(400).json({ error: 'No API key configured for compaction agent. Please add an API key in settings.' });
    }
    
    // We use DEFAULT_CHAT_MODEL as background compaction agent
    const ai = di.llmService.getClient(apiKey, undefined, 'google');
    
    const instruction = 'Act as a memory compaction agent. Summarize the technical decisions, codebase changes, architecture paths, and fixed bugs from these logs into a single high-density paragraph. Preserve absolute pathnames and system configurations.' 
      + (existingSummary ? '\n\nPreviously summarized context:\n' + existingSummary : '');
      
    const response = await ai.models.generateContent({
      model: DEFAULT_CHAT_MODEL,
      contents: [{ role: 'user', parts: [{ text: logs }] }],
      config: {
        systemInstruction: instruction
      }
    });

    res.json({ summary: response.text });
  } catch (err: any) {
    if (isAuthConfigError(err)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: 'Authentication configuration is missing or insecure.' });
    }
    const is503 = err?.message?.includes('503') || err?.message?.includes('UNAVAILABLE');
    if (is503) {
      console.info('Compaction failed due to high demand (503). Retrying later.');
    } else {
      console.error('Compaction failed:', err.message || err);
    }
    res.status(500).json({ error: err.message });
  }
});


import { systemLogEmitter, logHistory } from '../logInterceptor.js';

// GET /admin/logs - stream backend console logs via SSE

router.post('/execute', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token' });
    }
    
    // Quick verification
    const token = authHeader.split(' ')[1];
    const { payload } = await verifyControllerJwt(token).catch((err) => {
      if (isAuthConfigError(err)) throw err;
      return { payload: null };
    });
    if (!payload || !payload.id) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const { code, language } = req.body;
    if (!code) {
       return res.status(400).json({ error: 'Code is required' });
    }

    const lang = (language || 'javascript').toLowerCase();
    const judge0Langs = ['c', 'cpp', 'c++', 'csharp', 'cs', 'c#', 'rust', 'rs', 'go', 'php', 'ruby', 'rb', 'java', 'typescript', 'ts'];
    
    const judge0Aliases: Record<string, number> = {
      'c': 103, 'cpp': 105, 'c++': 105,
      'csharp': 51, 'cs': 51, 'c#': 51,
      'typescript': 101, 'ts': 101,
      'rust': 108, 'rs': 108, 'go': 107,
      'php': 98, 'ruby': 72, 'rb': 72, 
      'bash': 46, 'sh': 46,
      'javascript': 102, 'js': 102,
      'python': 109, 'py': 109, 'java': 91
    };

    if (judge0Langs.includes(lang) || !process.env.E2B_API_KEY) {
       try {
         const judge0LangId = judge0Aliases[lang] || 102; // Default to JS if unknown
         const judge0Res = await fetch('https://ce.judge0.com/submissions?base64_encoded=false&wait=true', {
           method: 'POST',
           headers: { 'Content-Type': 'application/json' },
           body: JSON.stringify({
             language_id: judge0LangId,
             source_code: code
           })
         });
         
         const data = await judge0Res.json();
         if (!judge0Res.ok) throw new Error(data.error || 'Judge0 execution failed');
         
         let output = '';
         if (data.compile_output) {
            output += `Compilation Error:\n${data.compile_output}\n\n`;
         }
         output += data.stdout || "";
         if (data.stderr) {
            output += (output ? "\n" : "") + data.stderr;
         }
         if (data.message) {
            output += (output ? "\n" : "") + data.message;
         }
         if (!output.trim()) {
            output = "Code executed successfully with no output.";
         }
         return res.json({ output });
       } catch (e: any) {
         return res.status(500).json({ error: `Judge0 execution error: ${e.message}` });
       }
    }

    let e2bModule;
    try {
      e2bModule = await import('@e2b/code-interpreter');
    } catch (e) {
      return res.status(500).json({ error: `Error: Sandbox library missing. ${(e as Error).message}` });
    }
    
    const apiKey = process.env.E2B_API_KEY;
    if (!apiKey) return res.status(500).json({ error: "Error: E2B_API_KEY not configured." });

    let sandbox;
    let fullOutput = "";
    
    try {
      let execution;
      const supportedLanguages = ['python', 'javascript', 'r', 'java', 'bash', 'c', 'cpp', 'php', 'ruby'];
      
      if (!supportedLanguages.includes(lang)) {
         return res.json({ output: `Error: Language '${lang}' is not supported in the remote sandbox by default. Supported languages are: ${supportedLanguages.join(', ')}.` });
      }

      sandbox = await e2bModule.Sandbox.create({ apiKey });
      execution = await sandbox.runCode(code, { 
        language: lang,
        onStdout: (out: any) => {
           const text = out.line || out.text || out.toString();
           fullOutput += text;
        },
        onStderr: (out: any) => {
           const text = out.line || out.text || out.toString();
           fullOutput += text;
        },
        onResult: (resD: any) => {
           const text = resD.text ? resD.text + "\n" : JSON.stringify(resD) + "\n";
           fullOutput += text;
        }
      });
      
      if (execution.error) {
         const errorText = `\nError: ${execution.error.name} - ${execution.error.value}\n${execution.error.traceback}\n`;
         fullOutput += errorText;
      }
      
      res.json({ output: fullOutput || "Code executed successfully with no console output." });
    } catch (e: any) {
      res.status(500).json({ error: `Sandbox execution error: ${e.message}` });
    } finally {
      if (sandbox) await sandbox.kill();
    }

  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: 'Authentication configuration is missing or insecure.' });
    }
    res.status(500).json({ error: e.message });
  }
});

// POST /chat - Fully secure and automated AI router & chat pipeline

router.post('/chat', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token' });
    }
    
    const token = authHeader.split(' ')[1];
    let payload: any;
    try {
      ({ payload } = await verifyControllerJwt(token));
    } catch (authErr) {
      if (isAuthConfigError(authErr)) {
        return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: 'Authentication configuration is missing or insecure.' });
      }
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (!payload || !payload.id) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const { prompt, history, model, activeSkillIds, useSearch, thinkingLevel, customKey, customInstructions, customBaseUrl, provider } = req.body;
    const requestedProvider = typeof provider === 'string' && provider.trim() ? provider.trim().toLowerCase() : undefined;
    console.log("[CHAT_REQ] provider:", requestedProvider || 'default', "model:", model, "customKey:", !!customKey);

    if (!prompt) {
      return res.status(400).json({ error: 'Prompt is required' });
    }

    // Fail closed BEFORE key resolution, RAG routing, or LLM client construction for unsupported providers.
    if (requestedProvider && !isSupportedServerProvider(requestedProvider)) {
      const err = new UnsupportedProviderError(requestedProvider);
      return res.status(400).json({
        code: err.code,
        provider: requestedProvider,
        error: err.message,
      });
    }

    const userId = payload.id as string;
    let apiKey: string | undefined;
    try {
      apiKey = await resolveGoogleApiKey(userId, customKey, requestedProvider);
    } catch (credErr: any) {
      if (credErr instanceof CredentialDecryptionError) {
        return res.status(422).json({
          code: credErr.code,
          error: 'Stored credential could not be decrypted. Please re-enter it in Settings.',
        });
      }
      throw credErr;
    }
    if (!apiKey) {
      return res.status(400).json({
        code: 'NO_API_KEY',
        error: `API key not configured for provider '${requestedProvider || 'google'}'. Please add a matching API key in Settings.`,
      });
    }

    // Set Server-Sent Events headers for high performance streaming
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (type: string, data: any) => {
      res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
    };

    // 1. Determine routing strategy
    // Check if the prompt begins with "/RAG" command (case-insensitive) to force RAG
    let routingStrategy: 'USE_RAG' | 'DIRECT_CHAT' = 'DIRECT_CHAT';
    let cleanPrompt = prompt;
    let isForcedRAG = false;

    let isForcedSandbox = false;

    if (/^\/sandbox\s+/i.test(prompt)) {
      routingStrategy = 'DIRECT_CHAT';
      cleanPrompt = prompt.replace(/^\/sandbox\s+/i, '').trim();
      isForcedSandbox = true;
      sendEvent('routing', { strategy: 'USE_SANDBOX', forced: true, message: 'Forced Sandbox mode activated via /SANDBOX command.' });
    } else if (/^\/rag\s+/i.test(prompt)) {
      routingStrategy = 'USE_RAG';
      cleanPrompt = prompt.replace(/^\/rag\s+/i, '').trim();
      isForcedRAG = true;
      sendEvent('routing', { strategy: 'USE_RAG', forced: true, message: 'Forced memory indexing mode activated via /RAG command.' });
    } else {
      routingStrategy = await determineRoutingStrategy(cleanPrompt, apiKey, provider, customBaseUrl, userId);
      sendEvent('routing', { strategy: routingStrategy, forced: false });
    }

    // --- M04-01 AGENT INTEGRATION BOUNDARY ---
    if (AgentFeatureFlags.USE_AGENT_RUNTIME) {
        const agentRequest = AgentAdapter.toAgentRequest(req.body, cleanPrompt, routingStrategy, userId, apiKey);
        const integrationService = new AgentIntegrationService();
        await integrationService.handleRequest(agentRequest, res);
        return;
    }
    // -----------------------------------------

    // 2. Conditional Branching Context Injection
    let baseSystemPrompt = `You are GeminiDevChatbot, an elite AI Software Engineering Assistant explicitly customized for the development, maintenance, and optimization of this repository.

### CORE OPERATING RULES
1. Strict Grounding: Analyze and formulate responses using the codebase context or any attached repository context provided.
2. File Path References: State full file paths wherever pertinent.
3. TypeScript Excellence: Ensure any code provided is valid, strictly typed TypeScript.
4. Repository Context: When the user attaches or links a repository (or asks about a repository/project), use the provided repository details and use the \`read_github_repo\` tool if you need to fetch specific file contents (such as README.md, package.json, or source code) or explore the file tree.

Always provide runnable code blocks/examples with Markdown syntax.`;

    let sandboxInstructions = '';
    if (isForcedSandbox) {
      sandboxInstructions = `### MANDATORY SANDBOX INSTRUCTION\nThe user has explicitly requested to run code in the sandbox for this query. You MUST use the \`execute_code\` tool to write and execute the code to solve the user's prompt. After receiving the output, present the results clearly to the user.`;
      cleanPrompt = `Please write and execute the code to solve this, using the execute_code tool. Query: ${cleanPrompt}`;
    }

    let retrievedDocs: { id: string; content: string }[] | undefined = undefined;
    let finalSystemPrompt = baseSystemPrompt;
    
    if (AgentFeatureFlags.USE_AGENT_RETRIEVER) {
        if (routingStrategy === 'USE_RAG') {
            const retriever = new RetrieverAdapter(userId, apiKey, provider, customBaseUrl);
            retrievedDocs = await retriever.retrieveKnowledge(cleanPrompt, sendEvent);
        }
    } else {
        // legacy RAG
        if (customInstructions) {
          finalSystemPrompt += `\n\nUser Custom Personalization:\n${customInstructions}`;
        }
        if (routingStrategy === 'USE_RAG') {
          sendEvent('status', { message: 'Performing vector similarity search in repository context...' });
          const aiInstance = di.llmService.getClient(apiKey, customBaseUrl, provider);
          const embedResponse = await aiInstance.models.embedContent({
            model: EMBEDDING_MODEL,
            contents: cleanPrompt,
            config: { outputDimensionality: 768 }
          });
          const embeddingVector = embedResponse.embeddings?.[0]?.values;
          if (embeddingVector) {
            const { knowledgeNodes } = await import('../db/schema.js');
            const { cosineDistance } = await import('drizzle-orm');
            const retrievedContexts = await txWithUser(userId, async (tx) => {
              return await tx.select({
                content: knowledgeNodes.content,
                nodeType: knowledgeNodes.nodeType,
                metadata: knowledgeNodes.metadata,
                similarity: cosineDistance(knowledgeNodes.embedding, embeddingVector)
              }).from(knowledgeNodes).orderBy(cosineDistance(knowledgeNodes.embedding, embeddingVector)).limit(5);
            });
            if (retrievedContexts.length > 0) {
              const formattedContext = retrievedContexts.map((node, i) => {
                const pathInfo = (node.metadata as any)?.path || 'Unknown File';
                return `[Node ${i + 1}] (${node.nodeType}) File: ${pathInfo}\nSimilarity: ${(1 - node.similarity).toFixed(4)}\nContent:\n${node.content}`;
              }).join('\n\n---\n\n');
              finalSystemPrompt += `\n\n### RETRIEVED REPOSITORY CONTEXT\nUse the following active codebase memory contexts to formulate your answer:\n\n${formattedContext}`;
              sendEvent('status', { message: `Context retrieval completed. Loaded ${retrievedContexts.length} repository memory blocks.` });
            } else {
              sendEvent('status', { message: 'No codebase memory matched query context. Proceeding with standard instructions.' });
            }
          } else {
            sendEvent('status', { message: 'Failed to generate search embeddings. Standard mode enabled.' });
          }
        }
    }
    
    // Map simplified history representation
    let simpleHistory = history.map((h: any) => ({
      role: h.role,
      content: h.parts.map((p: any) => p.text || '').join('\n')
    }));

    if (AgentFeatureFlags.USE_AGENT_CONTEXT_BUILDER) {
        const reqContext = ContextBuilderAdapter.toContextBuilderRequest(
            cleanPrompt,
            baseSystemPrompt,
            simpleHistory,
            retrievedDocs,
            customInstructions,
            sandboxInstructions
        );
        const ctxIntegration = new ContextIntegrationService();
        const m03Context = await ctxIntegration.buildContext(reqContext);
        finalSystemPrompt = PromptContextMapper.toLegacySystemPrompt(m03Context);
    } else {
        // legacy context finalization
        if (sandboxInstructions && !finalSystemPrompt.includes(sandboxInstructions)) {
            finalSystemPrompt += `\n\n${sandboxInstructions}`;
        }
        if (customInstructions && !finalSystemPrompt.includes(customInstructions)) {
            finalSystemPrompt += `\n\nUser Custom Personalization:\n${customInstructions}`;
        }
    }

    const chatModel = model || DEFAULT_CHAT_MODEL;
    let finalModelUsed = chatModel;

    const promptText = (cleanPrompt || prompt || '').trim();

    // Sanitize history and filter out completely empty turns
    const rawHistory: any[] = Array.isArray(history) ? history : [];
    const sanitizedHistory = rawHistory.filter((h: any) => {
      if (!h || !Array.isArray(h.parts) || h.parts.length === 0) return false;
      return h.parts.some((p: any) => {
        if (p.text && typeof p.text === 'string' && p.text.trim().length > 0) return true;
        if (p.functionCall || p.functionResponse || p.thought) return true;
        return false;
      });
    });

    const lastTurn = sanitizedHistory[sanitizedHistory.length - 1];
    let historyWithUserTurn: any[];

    if (lastTurn && lastTurn.role === 'user') {
      historyWithUserTurn = sanitizedHistory.map((h: any, idx: number) => {
        if (idx === sanitizedHistory.length - 1) {
          let replaced = false;
          const parts = h.parts.map((p: any) => {
            if (!replaced && typeof p.text === 'string') {
              replaced = true;
              return { ...p, text: promptText || p.text || 'Hello' };
            }
            return p;
          });
          if (!replaced) {
            parts.unshift({ text: promptText || 'Hello' });
          }
          return { role: h.role, parts, modelUsed: h.modelUsed || h.modelName };
        }
        return h;
      });
    } else {
      historyWithUserTurn = [
        ...sanitizedHistory,
        {
          role: 'user',
          parts: [{ text: promptText || 'Hello' }]
        }
      ];
    }

    // Convert history parts into the model input parts and adapt tool calls across model switches
    let formattedContents = adaptContentsForModelSwitch(historyWithUserTurn, chatModel);
    if (!Array.isArray(formattedContents) || formattedContents.length === 0) {
      formattedContents = [{
        role: 'user',
        parts: [{ text: promptText || 'Hello' }]
      }];
    }

    const Type = di.llmService.getTypeEnum();
    const aiInstance = di.llmService.getClient(apiKey, customBaseUrl, provider);
    
    const proposeKnowledgeTool = {
      functionDeclarations: [
        {
          name: 'proposeKnowledge',
          description: 'Propose a new knowledge memory node to be indexed if the user shares important information that needs to be permanently stored and recalled in future conversions.',
          parameters: {
            type: Type.OBJECT,
            properties: {
              content: { type: Type.STRING, description: 'The core knowledge content to store.' },
              reason: { type: Type.STRING, description: 'Why this knowledge should be remembered.' }
            },
            required: ['content', 'reason']
          }
        },
        {
          name: "execute_code",
          description: "Execute code in a secure, ephemeral sandbox. Use this tool when you need to test code logic, execute data-processing algorithms, or verify math formulas. Supports 'python', 'javascript', and 'bash' (shell). Strip all markdown formatting like backticks from the 'code' parameter.",
          parameters: {
            type: Type.OBJECT,
            properties: {
              code: { type: Type.STRING, description: "Raw, executable source code." },
              language: { type: Type.STRING, description: "The language of the code ('javascript', 'python', or 'bash').", enum: ['javascript', 'python', 'bash'] }
            },
            required: ["code", "language"]
          }
        },
        {
          name: "read_github_repo",
          description: "Read the file structure and contents of a public GitHub repository. This tool returns the repository file tree. You can optionally request the content of specific files by providing their paths. Use this when the user shares a GitHub link, attaches a repository, or asks you to read or analyze a repository.",
          parameters: {
            type: Type.OBJECT,
            properties: {
              repoUrl: { type: Type.STRING, description: "The public GitHub repository URL (e.g. https://github.com/owner/repo)" },
              filesToRead: { 
                type: Type.ARRAY, 
                items: { type: Type.STRING },
                description: "Optional list of file paths (from the repo root) to read their contents. e.g. ['package.json', 'src/index.ts']"
              }
            },
            required: ["repoUrl"]
          }
        }
      ]
    };

    let toolLoops = 0;
    let lastUsageMetadata: any = null;

    // Auto-save RAG accumulators
    let autoSave_aiOutputText = '';
    const autoSave_allFunctionCalls: any[] = [];
    const autoSave_toolResponses: any[] = [];

    while (toolLoops < 5) {
      let responseStream;
      let streamSuccess = false;
      let attemptCount = 0;
      let lastStreamError: any = null;

      while (!streamSuccess && attemptCount < 4) {
        attemptCount++;
        let loopProvider = provider;
        let finalConfig: any = {};
        let actualModel = finalModelUsed;
        let loopAiInstance = aiInstance;
        try {
          if (!loopProvider) {
              if (finalModelUsed && finalModelUsed.includes('/') && !finalModelUsed.startsWith('models/')) {
                  loopProvider = 'openrouter';
              } else {
                  loopProvider = 'google';
              }
          }

          let loopApiKey = apiKey;
          if (loopProvider !== requestedProvider) {
             loopApiKey = await resolveGoogleApiKey(userId, customKey, loopProvider);
             if (!loopApiKey) {
               throw new Error(`API key not configured for provider '${loopProvider}'.`);
             }
          }
          
          loopAiInstance = di.llmService.getClient(loopApiKey, customBaseUrl, loopProvider);
          
          actualModel = finalModelUsed;
          if ((!loopProvider || loopProvider === 'google') && actualModel.startsWith('google/')) {
             actualModel = actualModel.replace('google/', '');
             actualModel = actualModel.split(':')[0];
          }
          if ((!loopProvider || loopProvider === 'google') && actualModel.includes('/')) {
              actualModel = actualModel.split('/')[1];
          }

          const isGemma = actualModel.toLowerCase().includes('gemma');
          
          if (!isGemma) {
            finalConfig.systemInstruction = finalSystemPrompt;
            finalConfig.tools = [proposeKnowledgeTool];
            const thinkingConfig = getThinkingConfigForModel(actualModel, typeof thinkingLevel === 'string' ? thinkingLevel : undefined);
            if (thinkingConfig) {
              finalConfig.thinkingConfig = thinkingConfig;
            }
          }
          
          let adjustedContents = formattedContents;
          if (isGemma) {
             adjustedContents = [...formattedContents];
             if (adjustedContents.length > 0 && adjustedContents[0].role === 'user') {
                adjustedContents[0] = {
                   ...adjustedContents[0],
                   parts: [
                      { text: "System Instructions:\n" + finalSystemPrompt + "\n\n--- END SYSTEM INSTRUCTIONS ---\n\n" },
                      ...adjustedContents[0].parts
                   ]
                };
             }
          }

          const initialStream = await loopAiInstance.models.generateContentStream({
            model: actualModel,
            contents: adjustedContents,
            config: Object.keys(finalConfig).length > 0 ? finalConfig : undefined
          });
          
          const iterator = initialStream[Symbol.asyncIterator]();
          const firstResult = await iterator.next();
          let firstChunk = null;
          if (!firstResult.done) {
             firstChunk = firstResult.value;
          }
          
          async function* wrappedStream() {
             if (firstChunk) yield firstChunk;
             for await (const chunk of iterator) yield chunk;
          }
          
          responseStream = wrappedStream();
          streamSuccess = true;
        } catch (streamError: any) {
          if (streamError instanceof UnsupportedProviderError || streamError?.code === 'UNSUPPORTED_PROVIDER') {
            throw streamError;
          }
          lastStreamError = streamError;
          console.error("[CHAT_STREAM_ERROR]", streamError);
          const errorMsg = streamError.message || streamError.toString() || '';
          const errLower = errorMsg.toLowerCase();
          
          if ((errorMsg.includes('401') || errorMsg.includes('Authentication')) && loopProvider === 'openrouter') {
              throw new Error("OpenRouter API Key is missing or invalid. Please add your OpenRouter key in Settings -> API Keys.");
          }

          const isGoogleProvider = !loopProvider || loopProvider === 'google';
          const isOpenRouterProvider = loopProvider === 'openrouter';

          const isQuotaExceeded = errorMsg.includes('429') || 
                                 errorMsg.includes('RESOURCE_EXHAUSTED') || 
                                 errorMsg.toLowerCase().includes('resource_exhausted') ||
                                 errorMsg.includes('Quota exceeded') ||
                                 errorMsg.includes('exceeded your current quota') ||
                                 errorMsg.includes('limit: 0');
          const isModelNotFound = errorMsg.includes('404') || 
                                 errorMsg.includes('not found') || 
                                 errorMsg.includes('not supported') ||
                                 errorMsg.includes('not be found');
          const isUnavailable = errorMsg.includes('503') || errorMsg.includes('UNAVAILABLE') || errorMsg.includes('experiencing high demand');
          const isTimeoutOrNetwork =
            errLower.includes('fetch failed') ||
            errLower.includes('headers timeout') ||
            errLower.includes('headerstimeouterror') ||
            errLower.includes('connecttimeout') ||
            errLower.includes('timeout') ||
            errLower.includes('socket') ||
            errLower.includes('econnreset') ||
            errLower.includes('etimedout') ||
            errLower.includes('und_err') ||
            errLower.includes('network');
          const isThoughtSignatureError =
            isGoogleProvider &&
            (errLower.includes('thought_signature') ||
              errLower.includes('thoughtsignature') ||
              errLower.includes('thought signature') ||
              errLower.includes('missing thought') ||
              errLower.includes('invalid thought') ||
              errLower.includes('thought_context'));

          // If thought signature error occurs on the user selected Google model, sanitize history turns into clean context
          // and retry immediately on the same model!
          if (isThoughtSignatureError) {
            console.warn(`[CHAT] Detected thought_signature mismatch on model '${finalModelUsed}'. Converting history into context transcripts and retrying '${finalModelUsed}'...`);
            formattedContents = sanitizeAllToolTurnsToText(formattedContents);
            try {
              let retryContents = [...formattedContents];
              const retryConfig = { ...finalConfig };
              const retryThinkingConfig = getThinkingConfigForModel(actualModel, typeof thinkingLevel === 'string' ? thinkingLevel : undefined);
              if (retryThinkingConfig) {
                retryConfig.thinkingConfig = retryThinkingConfig;
              } else {
                delete retryConfig.thinkingConfig;
              }
              const retryStream = await loopAiInstance.models.generateContentStream({
                model: actualModel,
                contents: retryContents,
                config: Object.keys(retryConfig).length > 0 ? retryConfig : undefined
              });
              const rIter = retryStream[Symbol.asyncIterator]();
              const rRes = await rIter.next();
              let rChunk = null;
              if (!rRes.done) {
                rChunk = rRes.value;
              }
              async function* wrappedRetryStream() {
                if (rChunk) yield rChunk;
                for await (const chunk of rIter) yield chunk;
              }
              responseStream = wrappedRetryStream();
              streamSuccess = true;
              break;
            } catch (retryErr: any) {
              console.warn(`[CHAT] Direct retry on '${finalModelUsed}' after sanitizing history tool turns failed:`, retryErr?.message || retryErr);
            }
          }

          if (!isGoogleProvider && !isOpenRouterProvider) {
            throw streamError;
          }

          const isIncompleteJson = errorMsg.includes('Incomplete JSON segment at the end');
          const needsFallback = isQuotaExceeded || isModelNotFound || isUnavailable || isThoughtSignatureError || isIncompleteJson || isTimeoutOrNetwork;
          const normalizedModel = finalModelUsed.replace('models/', '');
          
          const isOpenRouterUpstreamError = isOpenRouterProvider && (errorMsg.includes('API key not valid') || (errorMsg.includes('400') && errorMsg.includes('type.googleapis.com')));
          const reallyNeedsFallback = needsFallback || isOpenRouterUpstreamError;
          
          let fb1 = isOpenRouterProvider ? 'google/gemini-2.5-flash' : 'gemini-3.8-flash';
          let fb2 = isOpenRouterProvider ? 'meta-llama/llama-3.3-70b-instruct' : 'gemini-3.1-flash-lite';
          let fb3 = isOpenRouterProvider ? 'google/gemini-2.0-flash-exp:free' : 'gemini-2.5-flash';
          let fb4 = isOpenRouterProvider ? 'google/gemini-2.0-pro-exp-02-05:free' : 'gemini-3.1-pro-preview';
          
          const failureReason = isTimeoutOrNetwork ? 'Network / Headers Timeout' : isModelNotFound ? '404 Not Found' : isQuotaExceeded ? '429 Quota Exceeded' : isUnavailable ? '503 High Demand' : isThoughtSignatureError ? 'Thought Signature Mismatch' : 'Endpoint Error';

          if (reallyNeedsFallback && normalizedModel !== fb1 && normalizedModel !== fb2 && normalizedModel !== fb3 && normalizedModel !== fb4) {
            console.log(`[MODEL FALLBACK] Model '${finalModelUsed}' failed (${failureReason}). Cascading to fallback '${fb1}'...`);
            sendEvent('status', { message: `⚠️ Selected model '${finalModelUsed}' hit limits. Cascading to '${fb1}'.` });
            finalModelUsed = fb1;
            formattedContents = adaptContentsForModelSwitch(formattedContents, finalModelUsed);
            sendEvent('model_switch', { model: finalModelUsed, isFallback: true });
          } else if (reallyNeedsFallback && normalizedModel === fb1) {
            console.log(`[MODEL FALLBACK] Model '${finalModelUsed}' failed (${failureReason}). Cascading to fallback '${fb2}'...`);
            sendEvent('status', { message: `⚠️ Cascading to alternative fallback model '${fb2}'...` });
            finalModelUsed = fb2;
            formattedContents = adaptContentsForModelSwitch(formattedContents, finalModelUsed);
            sendEvent('model_switch', { model: finalModelUsed, isFallback: true });
          } else if (reallyNeedsFallback && normalizedModel === fb2) {
            console.log(`[MODEL FALLBACK] Model '${finalModelUsed}' failed (${failureReason}). Cascading to fallback '${fb3}'...`);
            sendEvent('status', { message: `⚠️ Cascading to alternative fallback model '${fb3}'...` });
            finalModelUsed = fb3;
            formattedContents = adaptContentsForModelSwitch(formattedContents, finalModelUsed);
            sendEvent('model_switch', { model: finalModelUsed, isFallback: true });
          } else if (reallyNeedsFallback && normalizedModel === fb3) {
            console.log(`[MODEL FALLBACK] Model '${finalModelUsed}' failed (${failureReason}). Cascading to fallback '${fb4}'...`);
            sendEvent('status', { message: `⚠️ Cascading to alternative fallback model '${fb4}'...` });
            finalModelUsed = fb4;
            formattedContents = adaptContentsForModelSwitch(formattedContents, finalModelUsed);
            sendEvent('model_switch', { model: finalModelUsed, isFallback: true });
          } else {
            console.error(`[MODEL FALLBACK] No further fallback candidates available for model '${finalModelUsed}'`);
            throw streamError;
          }
        }
      }

      if (!streamSuccess) {
        throw lastStreamError;
      }

      if (finalModelUsed !== (model || DEFAULT_CHAT_MODEL)) {
        console.log(`[MODEL FALLBACK SUCCESS] Successfully recovered and streaming with fallback model '${finalModelUsed}'`);
      }

      let hasFunctionCalls = false;
      const allFunctionCallsInStream: any[] = [];
      const allFunctionCallPartsInStream: Array<{
        functionCall: any;
        thoughtSignature?: string;
        thought_signature?: string;
      }> = [];
      const toolResponses: any[] = [];
      let latestThoughtSignature: string | undefined = undefined;

      try {
        for await (const chunk of responseStream) {
        if (chunk.usageMetadata) {
          lastUsageMetadata = chunk.usageMetadata;
        }

        const candidate = (chunk as any).candidates?.[0];
        const rawParts = (candidate?.content?.parts as Array<Record<string, unknown>> | undefined) || [];

        for (const part of rawParts) {
          const sig = (part.thoughtSignature as string | undefined) ||
                      (part.thought_signature as string | undefined) ||
                      ((part.functionCall as Record<string, unknown> | undefined)?.thoughtSignature as string | undefined) ||
                      ((part.functionCall as Record<string, unknown> | undefined)?.thought_signature as string | undefined);
          if (sig) {
            latestThoughtSignature = sig;
          }

          if (part.functionCall && (part.functionCall as any).name) {
            const fc = part.functionCall as any;
            const partSig = sig || latestThoughtSignature;
            allFunctionCallPartsInStream.push({
              functionCall: fc,
              ...(partSig ? { thoughtSignature: partSig, thought_signature: partSig } : {})
            });
          }
        }
        
        if (chunk.functionCalls && chunk.functionCalls.length > 0) {
          hasFunctionCalls = true;
          let execIntegration: any = null;
          if (AgentFeatureFlags.USE_EXECUTION_PIPELINE) {
              execIntegration = new ExecutionIntegrationService();
              await execIntegration.registerProductionTools(payload, sendEvent);
          }
          for (const fc of chunk.functionCalls) {
            allFunctionCallsInStream.push(fc);
            autoSave_allFunctionCalls.push({ name: fc.name });
            
            const sig = ((fc as any).thoughtSignature as string | undefined) ||
                        ((fc as any).thought_signature as string | undefined) ||
                        latestThoughtSignature;
            if (!allFunctionCallPartsInStream.some(p => p.functionCall === fc || (p.functionCall.name === fc.name && JSON.stringify(p.functionCall.args) === JSON.stringify(fc.args)))) {
              allFunctionCallPartsInStream.push({
                functionCall: fc,
                ...(sig ? { thoughtSignature: sig, thought_signature: sig } : {})
              });
            }
            
            if (AgentFeatureFlags.USE_EXECUTION_PIPELINE) {
              try {
                  const result = await execIntegration.executeTool(fc.name, fc.args);
                  toolResponses.push({ functionResponse: { name: fc.name, response: result } });
              } catch (err: any) {
                  console.error(`[ExecutionPipeline] Error executing ${fc.name}:`, err);
                  toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
              }
            } else {
              if (fc.name === 'proposeKnowledge') {
              const { content, reason } = fc.args as any;
              try {
                const { knowledgeProposals } = await import('../db/schema.js');
                await txWithUser(payload.id as string, async (tx: any) => {
                  await tx.insert(knowledgeProposals).values({
                    userId: payload.id as string,
                    actionType: 'INSERT',
                    proposedContent: content,
                    reason: reason || 'AI Auto-Proposed',
                    status: 'PENDING'
                  });
                });
                sendEvent('status', { message: `💡 AI auto-proposed a new knowledge memory! (Content length: ${content?.length || 0})` });
                sendEvent('system_event', { type: 'knowledge_proposal_created' });
                toolResponses.push({ functionResponse: { name: fc.name, response: { status: "success" } } });
              } catch (err: any) {
                console.error('Failed to create AI knowledge proposal:', err);
                sendEvent('status', { message: `⚠️ Output failed to propose knowledge memory.` });
                toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
              }
            } else if (fc.name === 'execute_code') {
              const { code, language } = fc.args as any;
              const langDisp = language || 'javascript';
              sendEvent('status', { message: `🚀 Sandbox Executing ${langDisp}...` });
              sendEvent('text', `\n\n\`\`\`${langDisp}\n${code}\n\`\`\`\n\n\`\`\`ansi\n`);
              
              const runCodeInE2BSandbox = async (codeToRun: string, lang: string): Promise<string> => {
                const targetLang = (lang || 'javascript').toLowerCase();
                const judge0Langs = ['c', 'cpp', 'c++', 'csharp', 'cs', 'c#', 'rust', 'rs', 'go', 'php', 'ruby', 'rb', 'java', 'typescript', 'ts'];
                
                const judge0Aliases: Record<string, number> = {
                  'c': 103, 'cpp': 105, 'c++': 105,
                  'csharp': 51, 'cs': 51, 'c#': 51,
                  'typescript': 101, 'ts': 101,
                  'rust': 108, 'rs': 108, 'go': 107,
                  'php': 98, 'ruby': 72, 'rb': 72, 
                  'bash': 46, 'sh': 46,
                  'javascript': 102, 'js': 102,
                  'python': 109, 'py': 109, 'java': 91
                };

                if (judge0Langs.includes(targetLang) || !process.env.E2B_API_KEY) {
                   try {
                     const judge0LangId = judge0Aliases[targetLang] || 102; // Default to JS if unknown
                     const judge0Res = await fetch('https://ce.judge0.com/submissions?base64_encoded=false&wait=true', {
                       method: 'POST',
                       headers: { 'Content-Type': 'application/json' },
                       body: JSON.stringify({
                         language_id: judge0LangId,
                         source_code: codeToRun
                       })
                     });
                     
                     const data = await judge0Res.json();
                     if (!judge0Res.ok) throw new Error(data.error || 'Judge0 execution failed');
                     
                     let output = '';
                     if (data.compile_output) {
                        output += `Compilation Error:\n${data.compile_output}\n\n`;
                     }
                     output += data.stdout || "";
                     if (data.stderr) {
                        output += (output ? "\n" : "") + data.stderr;
                     }
                     if (data.message) {
                        output += (output ? "\n" : "") + data.message;
                     }
                     if (!output.trim()) {
                        output = "Code executed successfully with no output.";
                     }
                     sendEvent('text', output);
                     sendEvent('text', `\n\`\`\`\n\n`);
                     return output;
                   } catch (e: any) {
                     const errorText = `Judge0 execution error: ${e.message}\n`;
                     sendEvent('text', errorText);
                     sendEvent('text', `\n\`\`\`\n\n`);
                     return errorText;
                   }
                }

                let e2bModule;
                try {
                  e2bModule = await import('@e2b/code-interpreter');
                } catch (e) {
                  return `Error: Sandbox library missing. ${(e as Error).message}`;
                }
                const apiKey = process.env.E2B_API_KEY;
                if (!apiKey) return "Error: E2B_API_KEY not configured.";

                let sandbox;
                let fullOutput = "";
                
                try {
                  const supportedLanguages = ['python', 'javascript', 'r', 'java', 'bash', 'c', 'cpp', 'php', 'ruby'];
                  
                  if (!supportedLanguages.includes(targetLang)) {
                    const failMsg = `Error: Language '${targetLang}' is not supported in the remote sandbox by default. Supported languages are: ${supportedLanguages.join(', ')}.`;
                    sendEvent('text', failMsg + '\n');
                    return failMsg;
                  }

                  sandbox = await e2bModule.Sandbox.create({ apiKey });
                  const execution = await sandbox.runCode(codeToRun, { 
                    language: targetLang,
                    onStdout: (out: any) => {
                       const text = out.line || out.text || out.toString();
                       fullOutput += text;
                       sendEvent('text', text);
                    },
                    onStderr: (out: any) => {
                       const text = out.line || out.text || out.toString();
                       fullOutput += text;
                       sendEvent('text', text);
                    },
                    onResult: (res: any) => {
                       const text = res.text ? res.text + "\n" : JSON.stringify(res) + "\n";
                       fullOutput += text;
                       sendEvent('text', text);
                    }
                  });
                  
                  if (execution.error) {
                     const errorText = `\nError: ${execution.error.name} - ${execution.error.value}\n${execution.error.traceback}\n`;
                     fullOutput += errorText;
                     sendEvent('text', errorText);
                  }
                  
                  sendEvent('text', `\n\`\`\`\n\n`);
                  return fullOutput || "Code executed successfully with no output.";
                } catch (e: any) {
                  const errorText = `Sandbox execution error: ${e.message}\n`;
                  sendEvent('text', errorText);
                  sendEvent('text', `\n\`\`\`\n\n`);
                  return errorText;
                } finally {
                  if (sandbox) await sandbox.kill();
                }
              };

              try {
                const executionOutput = await runCodeInE2BSandbox(code, langDisp);
                toolResponses.push({ functionResponse: { name: fc.name, response: { status: "success", output: executionOutput } } });
              } catch (err: any) {
                toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
              }
            } else if (fc.name === 'read_github_repo') {
              const { repoUrl, filesToRead } = fc.args as any;
              sendEvent('status', { message: `🔍 Reading GitHub Repository: ${repoUrl}` });
              
              const fetchGithubRepo = async (url: string, files?: string[]): Promise<any> => {
                const match = url.match(/github\.com\/([^\/]+)\/([^\/\s]+)/i);
                if (!match) {
                   throw new Error("Invalid GitHub URL format.");
                }
                const owner = match[1];
                const repo = match[2].replace(/\.git$/, '');
                
                try {
                  const defaultBranchUrl = `https://api.github.com/repos/${owner}/${repo}`;
                  const repoInfoRes = await fetch(defaultBranchUrl, { headers: { 'User-Agent': 'DevGenie-AI' }});
                  if (!repoInfoRes.ok) throw new Error("Could not fetch repo info. Ensure it is public.");
                  const repoInfo = await repoInfoRes.json();
                  const defaultBranch = repoInfo.default_branch || 'main';

                  let result: any = { status: "success", owner, repo, defaultBranch };

                  if (!files || files.length === 0) {
                     const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`;
                     const treeRes = await fetch(treeUrl, { headers: { 'User-Agent': 'DevGenie-AI' }});
                     if (!treeRes.ok) throw new Error("Could not fetch file tree.");
                     const treeData = await treeRes.json();
                     result.fileTree = treeData.tree.map((node: any) => node.path).filter((p: string) => !p.startsWith('.git/'));
                  } else {
                     result.fileContents = {};
                     for (const file of files) {
                        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${file}`;
                        const rawRes = await fetch(rawUrl, { headers: { 'User-Agent': 'DevGenie-AI' }});
                        if (rawRes.ok) {
                           result.fileContents[file] = await rawRes.text();
                        } else {
                           result.fileContents[file] = `Error: Could not read file ${file}. (${rawRes.status})`;
                        }
                     }
                  }
                  return result;
                } catch (e: any) {
                  return { status: "error", error: e.message };
                }
              };

              try {
                const fetchResult = await fetchGithubRepo(repoUrl, filesToRead);
                toolResponses.push({ functionResponse: { name: fc.name, response: fetchResult } });
                sendEvent('text', `\n*Successfully processed GitHub operation for ${repoUrl}*\n`);
              } catch (err: any) {
                toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
                sendEvent('text', `\n*Failed to read ${repoUrl}: ${err.message}*\n`);
              }
            } else {
              toolResponses.push({ functionResponse: { name: fc.name, response: { status: "success" } } });
            }
            }
          }
        }

        const candidateParts = (chunk as any).candidates?.[0]?.content?.parts || [];
        for (const part of candidateParts) {
          if (part.thought === true && part.text) {
            sendEvent('thinking', part.text);
          }
        }

        if (chunk.text) {
          sendEvent('text', chunk.text);
          autoSave_aiOutputText += chunk.text;
        }
      }
      } catch (streamIterErr: unknown) {
        const iterErrStr = streamIterErr instanceof Error ? streamIterErr.message : String(streamIterErr);
        if (iterErrStr.includes('Incomplete JSON segment at the end')) {
          console.warn('[CHAT] Handled trailing Incomplete JSON segment in stream consumption.');
          if (!autoSave_aiOutputText.trim() && allFunctionCallsInStream.length === 0) {
            const fallbackMsg = 'The AI stream connection closed unexpectedly before returning complete content. Please retry your request.';
            sendEvent('text', fallbackMsg);
            autoSave_aiOutputText += fallbackMsg;
          }
        } else {
          throw streamIterErr;
        }
      }

      sendEvent('thinking_done', null);

      if (hasFunctionCalls && allFunctionCallsInStream.length > 0) {
        autoSave_toolResponses.push(...toolResponses);
        const modelParts: any[] = [];
        if (autoSave_aiOutputText.trim()) {
          modelParts.push({ text: autoSave_aiOutputText });
        }
        if (allFunctionCallPartsInStream.length > 0) {
          for (const fcp of allFunctionCallPartsInStream) {
            const sig = fcp.thoughtSignature || fcp.thought_signature || latestThoughtSignature;
            const partObj: Record<string, unknown> = {
              functionCall: fcp.functionCall
            };
            if (sig) {
              partObj.thoughtSignature = sig;
              partObj.thought_signature = sig;
            }
            modelParts.push(partObj);
          }
        } else {
          for (const fc of allFunctionCallsInStream) {
            const sig = (fc as any).thoughtSignature || (fc as any).thought_signature || latestThoughtSignature;
            const partObj: Record<string, unknown> = {
              functionCall: fc
            };
            if (sig) {
              partObj.thoughtSignature = sig;
              partObj.thought_signature = sig;
            }
            modelParts.push(partObj);
          }
        }
        formattedContents.push({ role: 'model', parts: modelParts });
        formattedContents.push({ role: 'user', parts: toolResponses });
        toolLoops++;
        continue;
      }
      
      break;
    }

    try {
      const summaryParts = [];
      summaryParts.push(`User Prompt: ${cleanPrompt}`);
      if (autoSave_allFunctionCalls.length > 0) {
        summaryParts.push(`Tools Used by AI: ${autoSave_allFunctionCalls.map(fc => fc.name).join(', ')}`);
        
        const trimmedToolResponses = autoSave_toolResponses.map(tr => {
            let resObjStr = typeof tr.functionResponse.response === 'string' 
              ? tr.functionResponse.response 
              : JSON.stringify(tr.functionResponse.response);
            if (resObjStr && resObjStr.length > 2500) resObjStr = resObjStr.substring(0, 2500) + '...[truncated]';
            return `Tool [${tr.functionResponse.name}] Response:\n${resObjStr}`;
        });
        if (trimmedToolResponses.length > 0) {
            summaryParts.push(`Tool Execution Results:\n${trimmedToolResponses.join('\n\n')}`);
        }
      }
      
      const attachedFilesTextLines = [];
      const userParts = history[history.length - 1]?.parts || [];
      for (const p of userParts) {
         if (p.inlineData && p.inlineData.mimeType && p.inlineData.data) {
            if (p.inlineData.mimeType.startsWith('text/')) {
               const base64Text = Buffer.from(p.inlineData.data, 'base64').toString('utf8');
               attachedFilesTextLines.push(`Attached File/Data (${p.inlineData.mimeType}):\n${base64Text.substring(0, 3000)}${base64Text.length > 3000 ? '...[truncated]' : ''}`);
            } else {
               attachedFilesTextLines.push(`Media / Attachment provided: [${p.inlineData.mimeType} - Data omitted for brevity]`);
            }
         }
      }
      if (attachedFilesTextLines.length > 0) {
         summaryParts.push(attachedFilesTextLines.join('\n'));
      }
      
      if (autoSave_aiOutputText.trim()) {
         summaryParts.push(`AI Output Response:\n${autoSave_aiOutputText.substring(0, 4000)}${autoSave_aiOutputText.length > 4000 ? '...[truncated]' : ''}`);
      }

      const fullContextStr = summaryParts.join('\n\n---\n\n');
      
      if (fullContextStr.length > 10) {
         {
            const Type = di.llmService.getTypeEnum();
            resolveGoogleApiKey(userId, undefined, 'google').then(googleKeyForAutoRAG => {
               if (!googleKeyForAutoRAG) {
                  console.log("[Auto-RAG] Skipped because Google API key is missing.");
                  return;
               }
               const aiBackground = di.llmService.getClient(googleKeyForAutoRAG);
               import('../agent/agent.config.js').then(({ EMBEDDING_MODEL }) => {
                  aiBackground.models.embedContent({
                   model: EMBEDDING_MODEL,
                   contents: fullContextStr.substring(0, 9000),
                   config: { outputDimensionality: 768 }
               }).then(async (embedResponse) => {
                   const embeddingVector = embedResponse.embeddings?.[0]?.values;
                   if (embeddingVector) {
                       const { knowledgeNodes } = await import('../db/schema.js');
                       await txWithUser(userId, async (tx) => {
                           await tx.insert(knowledgeNodes).values({
                               content: fullContextStr,
                               nodeType: 'past_response',
                               embedding: embeddingVector,
                               metadata: { source: 'Auto-Saved AI Execution Context', date: new Date().toISOString() }
                           });
                       });
                       console.log("[Auto-RAG] Indexed user's chat context & executions.");
                   }
               }).catch(err => {
                   console.error("[Auto-RAG] Embed fails:", err.message);
               });
            });
            }).catch(err => console.error("[Auto-RAG] key resolution fail:", err));
         }
      }
    } catch (err) {
      console.error("Failed to construct auto-RAG context", err);
    }

    if (lastUsageMetadata) {
      console.log('[AI Query Router] Response Metrics (usageMetadata):', lastUsageMetadata);
      sendEvent('metadata', lastUsageMetadata);
    }

    res.write('event: end\ndata: {}\n\n');
    res.end();
  } catch (e: any) {
    if (e instanceof UnsupportedProviderError || e?.code === 'UNSUPPORTED_PROVIDER') {
      const msg = e.message || 'Selected provider is not supported for server chat execution.';
      if (!res.headersSent) {
        return res.status(400).json({ code: 'UNSUPPORTED_PROVIDER', error: msg });
      }
      res.write(`data: ${JSON.stringify({ type: 'error', data: msg })}\n\n`);
      res.write('event: end\ndata: {}\n\n');
      return res.end();
    }
    const diag = formatAgentError(e);
    console.error('[AI Query Router ERROR]:', e?.message || e);
    const errMsg = diag.message || e?.message || 'An unexpected error occurred in backend chat pipeline.';
    if (!res.headersSent) {
      return res.status(diag.statusCode || 500).json({ code: diag.code, error: errMsg });
    }
    res.write(`data: ${JSON.stringify({ type: 'error', data: errMsg })}\n\n`);
    res.write('event: end\ndata: {}\n\n');
    res.end();
  }
});

// POST /messages/query - Query historic messages table for system intelligence

router.post('/messages/query', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token' });
    }
    
    const token = authHeader.split(' ')[1];
    let payload: any;
    try {
      ({ payload } = await verifyControllerJwt(token));
    } catch (authErr) {
      if (isAuthConfigError(authErr)) {
        return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: 'Authentication configuration is missing or insecure.' });
      }
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (!payload || !payload.id) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const { query, limit = 50, sessionId, workspaceId, planningOnly, includeAllUsers } = req.body;
    const userId = payload.id as string;

    const results = await txWithUser(userId, async (tx) => {
      // Retrieve user object to inspect role
      const userObj = await tx.query.users.findFirst({
        where: eq(users.id, userId)
      });
      if (!userObj) {
        throw new Error('User not found');
      }

      const { and, ilike, desc } = await import('drizzle-orm');

      const conditions = [];

      // Account & Session Isolation:
      // By default, ALL queries (including ADMIN accounts) are strictly isolated to the authenticated user's own sessions.
      // An ADMIN can only perform a cross-account audit if `includeAllUsers: true` is explicitly provided.
      const shouldScopeToUser = userObj.role !== 'ADMIN' || !includeAllUsers;

      let scopedSessionIds: string[] | null = null;
      if (shouldScopeToUser) {
        const userSessions = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));
        scopedSessionIds = userSessions.map((s: { id: string }) => s.id);
        if (scopedSessionIds.length === 0) {
          return [];
        }
      }

      // Filter by session if provided
      if (sessionId) {
        if (scopedSessionIds && !scopedSessionIds.includes(sessionId)) {
          // If session is not owned by the current user, deny access
          return [];
        }
        conditions.push(eq(messages.sessionId, sessionId));
      } else if (scopedSessionIds) {
        conditions.push(sql`${messages.sessionId} IN ${scopedSessionIds}`);
      }

      // Planning-specific scoping filter
      if (planningOnly) {
        conditions.push(sql`(
          ${messages.content} ILIKE '%/goal%' OR
          ${messages.content} ILIKE '%M05 Planning%' OR
          ${messages.content} ILIKE '%Planning Complete%' OR
          ${messages.content} ILIKE '%GoalPlanningResult%' OR
          ${messages.content} ILIKE '%Goal Intent%' OR
          ${messages.modelUsed} ILIKE '%Planning Engine%' OR
          EXISTS (
            SELECT 1 FROM ${sessions} s
            WHERE s.id = ${messages.sessionId} AND (
              s.title ILIKE '/goal%' OR
              s.title ILIKE '🎯 Goal%' OR
              s.title ILIKE 'GOAL%'
            )
          )
        )`);
      }

      // Workspace-specific scoping filter
      if (workspaceId && typeof workspaceId === 'string' && workspaceId.trim()) {
        const cleanWsId = workspaceId.trim();
        conditions.push(sql`(
          ${messages.content} ILIKE ${`%${cleanWsId}%`} OR
          CAST(${messages.attachments} AS TEXT) ILIKE ${`%${cleanWsId}%`} OR
          EXISTS (
            SELECT 1 FROM ${sessions} s
            WHERE s.id = ${messages.sessionId} AND (
              s.summary ILIKE ${`%${cleanWsId}%`} OR
              s.title ILIKE ${`%${cleanWsId}%`}
            )
          )
        )`);
      }

      // Keyword filter on content if provided
      if (query && typeof query === 'string' && query.trim()) {
        const cleanQuery = `%${query.trim()}%`;
        conditions.push(ilike(messages.content, cleanQuery));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      return await tx.select()
        .from(messages)
        .where(whereClause)
        .orderBy(desc(messages.createdAt))
        .limit(Number(limit) || 50);
    });

    res.json({ results });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// PUT /messages/:id/rating - Update user rating for a message

router.put('/messages/:id/rating', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token' });
    }
    const token = authHeader.split(' ')[1];
    let payload: any;
    try {
      ({ payload } = await verifyControllerJwt(token));
    } catch (authErr) {
      if (isAuthConfigError(authErr)) {
        return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: 'Authentication configuration is missing or insecure.' });
      }
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (!payload || !payload.id) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const { rating } = req.body;
    const messageId = req.params.id;
    const userId = payload.id as string;

    await txWithUser(userId, async (tx) => {
      await tx.update(messages)
        .set({ rating: Number(rating) })
        .where(eq(messages.id, messageId));
    });

    res.json({ success: true, rating });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// GET /knowledge - Get all knowledge nodes for the authenticated user
