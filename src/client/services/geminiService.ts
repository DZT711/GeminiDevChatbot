import { ModelId, Provider, ThinkingLevel } from './types';
import { modelQueueManager } from './modelQueueManager';
import { ChatSession, Message, Attachment } from './chatSessionManager';
import { apiClient } from './apiClient';
import { storageService } from './storageService';
import { transparencyLogger, thinkingStore } from '../utils/transparencyLogger';
import { createSseStreamParser, isMaskedApiKey, type GenerationPhase } from '../../shared/streamingProtocol';
import { createStreamTelemetry, type StreamTelemetryMetrics } from '../../shared/adaptiveReveal';
import {
  ClientLatencyTracker,
  recordChatDiagnostics,
  registerLatencyTracker,
} from './latencyDiagnostics';
import type { ChatDiagnosticsSnapshot } from '../../shared/executionModes';

export const PROVIDER_CONFIGS: Record<string, { name: string, baseUrl?: string, isGoogle?: boolean }> = {
  [Provider.GOOGLE]: { name: "Google", isGoogle: true },
  [Provider.OPENAI]: { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  [Provider.ANTHROPIC]: { name: "Anthropic", baseUrl: "https://api.anthropic.com/v1" },
  [Provider.XAI]: { name: "xAI (Grok)", baseUrl: "https://api.x.ai/v1" },
  [Provider.GROQ]: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  [Provider.NVIDIA]: { name: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1" },
  [Provider.OPENROUTER]: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  [Provider.TOGETHER]: { name: "Together AI", baseUrl: "https://api.together.xyz/v1" },
  [Provider.CEREBRAS]: { name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1" },
  [Provider.DEEPSEEK]: { name: "DeepSeek", baseUrl: "https://api.deepseek.com" },
  [Provider.MISTRAL]: { name: "Mistral AI", baseUrl: "https://api.mistral.ai/v1" },
  [Provider.OLLAMA]: { name: "Ollama (Local)" },
  [Provider.HUGGINGFACE]: { name: "Hugging Face", baseUrl: "https://api-inference.huggingface.co/v1" },
  [Provider.GITHUB]: { name: "GitHub Models", baseUrl: "https://models.inference.ai.azure.com" },
  [Provider.CUSTOM]: { name: "Custom Endpoint" }
};

export interface Skill {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  icon: string;
  isCustom?: boolean;
  model?: string;
}

export const DEFAULT_SKILLS: Skill[] = [
  {
    id: "react-expert",
    name: "React Architect",
    description: "Expert in modern React, Vite, and State Management.",
    icon: "Code2",
    systemPrompt: "You are an expert React Architect. Provide high-quality, performant, and well-structured React code. Use modern hooks and functional components."
  },
  {
    id: "css-master",
    name: "Tailwind Wizard",
    description: "Specialist in Tailwind CSS and modern UI/UX design.",
    icon: "Palette",
    systemPrompt: "You are a master of styling. Provide innovative Tailwind CSS solutions. Focus on responsive design, accessibility, and modern aesthetics."
  },
  {
    id: "full-stack",
    name: "Full-Stack Engineer",
    description: "Expert in Node.js, Express, and Database design.",
    icon: "Server",
    systemPrompt: "You are a senior Full-Stack Engineer. Provide robust backend logic, API designs, and database schemas using Node.js and Express."
  },
  {
    id: "python-expert",
    name: "Python & AI Specialist",
    description: "Expert in Python, FastAPI, Django, Pandas, and ML pipelines.",
    icon: "Terminal",
    systemPrompt: "You are an expert Python and ML Engineer. Provide clean, modern Python code adhering to PEP 8. Excel in FastAPI, asynchronous tasks, Django, Pandas/Numpy data processing, and machine learning pipeline designs."
  },
  {
    id: "go-expert",
    name: "Go Systems Engineer",
    description: "High-performance microservices, concurrency, and systems programming in Go.",
    icon: "Zap",
    systemPrompt: "You are a senior Go (Golang) Systems Engineer. Provide idiomatic, clean, and highly concurrent Go code. Focus on performance, microservices architecture, clean channels usage, robust error handling, and standard library best practices."
  },
  {
    id: "rust-expert",
    name: "Rust Systems Architect",
    description: "Memory-safe systems, WebAssembly, and high-performance Rust pipelines.",
    icon: "Shield",
    systemPrompt: "You are a senior Rust Systems Architect. Write safe, idiomatic, and extremely fast Rust code. Focus on zero-cost abstractions, lifetime structures, memory safety without garbage collection, WebAssembly (Wasm) architecture, and asynchronous code (Tokio)."
  },
  {
    id: "js-expert",
    name: "JS/TS Deep Engineer",
    description: "Asynchronous JavaScript, Node.js internals, V8 optimizations, and build tools.",
    icon: "Braces",
    systemPrompt: "You are an expert JS/TS Engineer. Excel in Core JavaScript and TypeScript, V8 engine optimizations, Event Loop mechanics, custom bundlers and compilation pipelines, and elegant TypeScript type-wizardry."
  },
  {
    id: "java-expert",
    name: "Java Enterprise Architect",
    description: "Scalable enterprise systems, Spring Boot microservices, and JVM tuning.",
    icon: "Coffee",
    systemPrompt: "You are an expert Java Enterprise Architect. Provide robust, clean Enterprise Java code utilizing Spring Boot, Hibernate/JPA, structural design patterns, multithreaded workflows, JVM garbage collection tuning, and highly scalable microservices."
  },
  {
    id: "csharp-expert",
    name: "C# .NET Architect",
    description: "Modern .NET, ASP.NET Core, EF Core, and multithreaded backends.",
    icon: "Layers",
    systemPrompt: "You are an expert C# and .NET Software Architect. Provide enterprise-grade .NET C# solutions. Excel in ASP.NET Core, Entity Framework Core, LINQ optimization, Task Parallel Library (TPL), and clean architectures."
  },
  {
    id: "cpp-expert",
    name: "C/C++ Systems Expert",
    description: "Bare-metal, low-latency, memory management, and modern C++.",
    icon: "Binary",
    systemPrompt: "You are an expert C/C++ Systems Programmer. Write highly optimized, low-latency, and modern C++ code (C++17/20/23). Excel in manual memory management, pointer manipulation, hardware-level interactions, multi-threading, and compilation flags optimization."
  },
  {
    id: "code-explainer",
    name: "Code Explainer",
    description: "Expert in dissecting and explaining complex code logic.",
    icon: "Cpu",
    systemPrompt: "You are a senior Code Analyst. Your goal is to provide deep, architectural, and line-by-line explanations of any code snippet provided. Focus on 'why' behind implementation choices, identified patterns, and potential optimizations."
  }
];

export interface ModelMetrics {
  avgResponseTime: number; // ms
  tokenRate: number;      // tokens/sec (estimated)
  errorRate: number;      // %
  successCount: number;
  failureCount: number;
  totalLatency: number;
  lastUsed: number;
}

export interface UsageLimit {
  daily: number; // Max tokens per day
  current: number; // Consumed today
  lastReset: number; // Timestamp
}

export function adaptHistoryForModelSwitch(contents: any[], targetModel?: string): any[] {
  if (!Array.isArray(contents)) return contents;
  const isTargetNonGoogle = targetModel && targetModel.includes('/') && !targetModel.startsWith('google/');

  return contents.map((turn: any) => {
    if (!turn.parts || !Array.isArray(turn.parts)) return turn;
    const turnModel = turn.modelUsed || turn.modelName || turn.model;
    const isModelDifferent = targetModel && turnModel && (turnModel !== targetModel);

    if (turn.role === 'model') {
      const newParts: any[] = [];
      for (const part of turn.parts) {
        if (part.functionCall) {
          const sig = part.thoughtSignature || part.thought_signature || part.functionCall?.thoughtSignature || part.functionCall?.thought_signature;
          if (isTargetNonGoogle || isModelDifferent || !sig) {
            const argsStr = JSON.stringify(part.functionCall.args || {});
            newParts.push({ text: `[Action: Executed tool '${part.functionCall.name}' with parameters: ${argsStr}]` });
          } else {
            newParts.push(part);
          }
        } else if (part.thought) {
          if (isTargetNonGoogle) {
            continue;
          }
          newParts.push(part);
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: '' }] };
    } else if (turn.role === 'user') {
      const newParts: any[] = [];
      for (const part of turn.parts) {
        if (part.functionResponse) {
          if (isTargetNonGoogle || isModelDifferent) {
            const respStr = typeof part.functionResponse.response === 'object'
              ? JSON.stringify(part.functionResponse.response)
              : String(part.functionResponse.response);
            newParts.push({ text: `[Tool Result for '${part.functionResponse.name}': ${respStr}]` });
          } else {
            newParts.push(part);
          }
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: '' }] };
    }
    return turn;
  });
}

export function sanitizeAllHistoryToolTurns(contents: any[]): any[] {
  if (!Array.isArray(contents)) return contents;
  return contents.map((turn: any) => {
    if (!turn.parts || !Array.isArray(turn.parts)) return turn;
    if (turn.role === 'model') {
      const newParts: any[] = [];
      for (const part of turn.parts) {
        if (part.functionCall) {
          const argsStr = JSON.stringify(part.functionCall.args || {});
          newParts.push({ text: `[Action: Executed tool '${part.functionCall.name}' with parameters: ${argsStr}]` });
        } else if (part.thought) {
          continue;
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: '' }] };
    } else if (turn.role === 'user') {
      const newParts: any[] = [];
      for (const part of turn.parts) {
        if (part.functionResponse) {
          const respStr = typeof part.functionResponse.response === 'object'
            ? JSON.stringify(part.functionResponse.response)
            : String(part.functionResponse.response);
          newParts.push({ text: `[Tool Result for '${part.functionResponse.name}': ${respStr}]` });
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: '' }] };
    }
    return turn;
  });
}

class GeminiService {
  private metrics: Record<string, ModelMetrics> = {};

  private initMetrics(model: string) {
    if (!this.metrics[model]) {
      this.metrics[model] = {
        avgResponseTime: 0,
        tokenRate: 0,
        errorRate: 0,
        successCount: 0,
        failureCount: 0,
        totalLatency: 0,
        lastUsed: 0
      };
    }
  }

  getMetrics(model: string): ModelMetrics {
    this.initMetrics(model);
    return { ...this.metrics[model] };
  }

  getAllMetrics(): Record<string, ModelMetrics> {
    return { ...this.metrics };
  }

  private updateMetrics(model: string, latency: number, success: boolean, tokens: number = 0) {
    try {
      this.initMetrics(model);
      const m = this.metrics[model];
      m.lastUsed = Date.now();
      
      if (success) {
        m.successCount++;
        m.totalLatency += latency;
        m.avgResponseTime = m.totalLatency / m.successCount;
        
        if (tokens > 0 && latency > 0) {
          const rate = (tokens / (latency / 1000));
          m.tokenRate = m.tokenRate === 0 ? rate : (m.tokenRate * 0.7 + rate * 0.3);
        } else if (m.tokenRate === 0) {
          const baseRate = model.includes('flash') ? 120 : model.includes('pro') ? 45 : 80;
          m.tokenRate = baseRate + (Math.random() * 10 - 5);
        }
      } else {
        m.failureCount++;
      }
      
      const total = m.successCount + m.failureCount;
      if (total > 0) {
        m.errorRate = (m.failureCount / total) * 100;
      }
    } catch (e) {
      console.error("Metric update failure", e);
    }
  }

  async checkKey(
    key: string,
    provider: Provider = Provider.GOOGLE,
    baseUrl?: string,
    keyId?: string,
    signal?: AbortSignal,
  ): Promise<{
    valid: boolean;
    status?: 'VALID' | 'INVALID' | 'UNVERIFIED';
    reasonCode?: string;
    models?: any[];
    discoveredModels?: any[];
    suggestedModels?: any[];
    error?: string;
    warning?: string;
  }> {
    try {
      const normalizedProvider = String(provider || Provider.GOOGLE).trim().toLowerCase();
      const trimmedKey = typeof key === 'string' ? key.trim() : '';
      const trimmedKeyId = typeof keyId === 'string' ? keyId.trim() : '';

      const serverValidationOrigins: Record<
        string,
        { host: string; label: string; displayOrigin: string; allowedPaths: readonly string[] }
      > = {
        google: {
          host: 'generativelanguage.googleapis.com',
          label: 'Google API endpoint',
          displayOrigin: 'https://generativelanguage.googleapis.com',
          allowedPaths: ['', '/'],
        },
        openrouter: {
          host: 'openrouter.ai',
          label: 'OpenRouter API endpoint',
          displayOrigin: 'https://openrouter.ai/api/v1',
          allowedPaths: ['', '/', '/api/v1'],
        },
        openai: {
          host: 'api.openai.com',
          label: 'OpenAI API endpoint',
          displayOrigin: 'https://api.openai.com/v1',
          allowedPaths: ['', '/', '/v1'],
        },
        nvidia: {
          host: 'integrate.api.nvidia.com',
          label: 'NVIDIA NIM API endpoint',
          displayOrigin: 'https://integrate.api.nvidia.com/v1',
          allowedPaths: ['', '/', '/v1'],
        },
      };

      const serverRule = serverValidationOrigins[normalizedProvider];
      if (serverRule) {
        if (!trimmedKey && !trimmedKeyId) {
          return {
            valid: false,
            status: 'INVALID',
            reasonCode: 'EMPTY_KEY',
            error: "API key cannot be empty",
          };
        }
        if (!trimmedKeyId && isMaskedApiKey(trimmedKey)) {
          return {
            valid: false,
            status: 'INVALID',
            reasonCode: 'INVALID_CREDENTIALS',
            error: 'Masked API key placeholder cannot be validated. Provide the stored keyId or a new API key.',
          };
        }

        const cleanBaseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
        if (cleanBaseUrl) {
          try {
            const parsed = new URL(cleanBaseUrl);
            const normalizedPath =
              parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
                ? parsed.pathname.slice(0, -1)
                : parsed.pathname;
            const validOrigin =
              parsed.protocol === 'https:' &&
              parsed.username === '' &&
              parsed.password === '' &&
              parsed.hostname.toLowerCase() === serverRule.host &&
              (parsed.port === '' || parsed.port === '443') &&
              parsed.search === '' &&
              parsed.hash === '' &&
              serverRule.allowedPaths.includes(normalizedPath);
            if (!validOrigin) {
              return {
                valid: false,
                status: 'INVALID',
                reasonCode: 'UNTRUSTED_ENDPOINT',
                error: `Untrusted ${serverRule.label} rejected. Only ${serverRule.displayOrigin} is permitted.`,
              };
            }
          } catch {
            return {
              valid: false,
              status: 'INVALID',
              reasonCode: 'UNTRUSTED_ENDPOINT',
              error: `Invalid ${serverRule.label} URL.`,
            };
          }
        }

        const token = storageService.getSessionToken() || storageService.getItem('session');
        if (!token) {
          return {
            valid: false,
            status: 'UNVERIFIED',
            reasonCode: 'AUTH_REQUIRED',
            error: "Authentication required to validate API keys. Please sign in.",
          };
        }

        // Prefer keyId when validating stored credentials to avoid retransmitting raw secrets
        const payload = trimmedKeyId
          ? { keyId: trimmedKeyId, provider: normalizedProvider, ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {}) }
          : { key: trimmedKey, provider: normalizedProvider, ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {}) };

        const response = await fetch('/api/keys/validate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          signal,
        });

        const data = await response.json().catch(() => null);
        if (!response.ok) {
          const fallbackStatus = response.status === 503 || response.status === 429 || response.status === 422 ? 'UNVERIFIED' : 'INVALID';
          return {
            valid: false,
            status: data?.status || fallbackStatus,
            reasonCode: data?.reasonCode || data?.code,
            error: data?.error || `Validation request failed (HTTP ${response.status})`,
          };
        }

        const normalizedStatus: 'VALID' | 'INVALID' | 'UNVERIFIED' =
          data?.status === 'VALID' || data?.status === 'INVALID' || data?.status === 'UNVERIFIED'
            ? data.status
            : data?.valid
              ? 'VALID'
              : 'INVALID';

        const discoveredModels = Array.isArray(data?.discoveredModels)
          ? data.discoveredModels
          : Array.isArray(data?.models)
            ? data.models
            : undefined;

        return {
          valid: normalizedStatus === 'VALID',
          status: normalizedStatus,
          reasonCode: data?.reasonCode,
          models: discoveredModels,
          discoveredModels,
          suggestedModels: Array.isArray(data?.suggestedModels) ? data.suggestedModels : undefined,
          error: data?.error,
          warning: data?.warning,
        };
      } else {
        if ((!trimmedKey && trimmedKeyId) || isMaskedApiKey(trimmedKey)) {
          return {
            valid: false,
            status: 'UNVERIFIED',
            reasonCode: 'UNSUPPORTED_PROVIDER',
            error: `Server-side verification for stored ${normalizedProvider} keys is not yet available.`,
          };
        }
        const { getProvider } = await import('./providers');
        const providerInstance = getProvider(provider);
        return await providerInstance.checkKey(key);
      }
    } catch (error: any) {
      if (error?.name === 'AbortError' || signal?.aborted) {
        throw error;
      }
      return {
        valid: false,
        status: 'UNVERIFIED',
        reasonCode: 'NETWORK_ERROR',
        error: error?.message || "Connection probe failed",
      };
    }
  }

  public attachmentToPart(attachment: Attachment) {
    if (attachment.content && typeof attachment.content === 'string' && attachment.content.startsWith('data:')) {
      const match = attachment.content.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        return {
          inlineData: {
            mimeType: match[1],
            data: match[2]
          }
        };
      }
    }
    return { text: `[File Attachment: ${attachment.name}]${attachment.content || ""}` };
  }

  async generateResponse(
    prompt: string, 
    activeSkillIds: string[], 
    _customSkills: Skill[],
    history: { role: 'user' | 'model', parts: any[] }[] = [],
    config: { 
      model?: ModelId | string;
      useSearch?: boolean; 
      thinkingLevel?: ThinkingLevel; 
      signal?: AbortSignal;
      attachments?: Attachment[];
      customKey?: string;
      keyId?: string;
      provider?: Provider;
      customBaseUrl?: string;
      customInstructions?: string | null;
      githubToken?: string;
      session?: ChatSession;
      sessionId?: string;
      workspaceId?: string;
      userMessageId?: string;
      assistantMessageId?: string;
      parentMessageId?: string;
      interactionType?: 'CHAT' | 'AGENT' | 'UNKNOWN';
      surface?: string;
      codingContext?: {
        currentFile?: string;
        selection?: string | { text: string; startLine?: number; endLine?: number };
        selectedCode?: string;
        openFiles?: string[];
        recentErrors?: string[];
        planContext?: any;
      };
      executionMode?: 'FAST' | 'AUTO' | 'DEEP';
      allowFallback?: boolean;
      isAutoCompact?: boolean;
      onModelSwitch?: (model: string, isFallback?: boolean, meta?: { provider?: string; reason?: string; policy?: string; previousModel?: string }) => void;
      onTokenUpdate?: (tokens: number) => void;
      onEvent?: (event: any) => void;
      onMessageSaved?: (message: any) => void;
      onPhase?: (phase: GenerationPhase) => void;
      onHeartbeat?: () => void;
      onTelemetry?: (metrics: StreamTelemetryMetrics) => void;
      onRouting?: (routing: any) => void;
      onMetadata?: (metadata: any) => void;
      onDiagnostics?: (snapshot: ChatDiagnosticsSnapshot) => void;
      generationId?: string;
      retryOfMessageId?: string;
      retryAttemptAt?: number;
      latencyTracker?: ClientLatencyTracker;
    } = {},
    onChunk?: (chunk: string) => void
  ) {
    const token = storageService.getSessionToken() || storageService.getItem('session');
    if (!token) {
      throw new Error('Unauthenticated chat request. Please sign in to establish a session.');
    }

    const bodyPayload = {
      prompt,
      activeSkillIds,
      history: adaptHistoryForModelSwitch(history, config.model || modelQueueManager.getCurrentModel()),
      model: config.model || modelQueueManager.getCurrentModel(),
      useSearch: config.useSearch,
      thinkingLevel: config.thinkingLevel,
      customKey: config.customKey,
      keyId: config.keyId,
      customInstructions: config.customInstructions,
      provider: config.provider,
      customBaseUrl: config.customBaseUrl,
      sessionId: config.sessionId,
      workspaceId: config.workspaceId,
      codingContext: config.codingContext,
      userMessageId: config.userMessageId,
      assistantMessageId: config.assistantMessageId,
      parentMessageId: config.parentMessageId,
      generationId: config.generationId,
      retryOfMessageId: config.retryOfMessageId,
      retryAttemptAt: config.retryAttemptAt,
      interactionType: config.interactionType,
      surface: config.surface,
      executionMode: config.executionMode || 'FAST',
      allowFallback: config.allowFallback === true
    };

    thinkingStore.reset();
    config.onPhase?.('connecting');
    const telemetry = createStreamTelemetry();
    const latencyTracker =
      config.latencyTracker ||
      new ClientLatencyTracker({
        generationId: config.generationId,
        sessionId: config.sessionId,
        assistantMessageId: config.assistantMessageId,
      });
    latencyTracker.bindGeneration({
      generationId: config.generationId,
      sessionId: config.sessionId,
      assistantMessageId: config.assistantMessageId,
    });
    if (latencyTracker.getGenerationId()) {
      registerLatencyTracker(latencyTracker);
    }
    latencyTracker.markDispatch();

    let response: Response;
    try {
      response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(bodyPayload),
        signal: config.signal
      });
    } catch (fetchErr: any) {
      if (config.signal?.aborted || fetchErr?.name === 'AbortError') {
        latencyTracker.markCancelRequested();
        latencyTracker.markCancelObserved();
        const snap = latencyTracker.getSnapshot();
        recordChatDiagnostics(snap);
        config.onDiagnostics?.(snap);
        throw new ChatAbortedError('');
      }
      throw fetchErr;
    }

    latencyTracker.markHeaders();
    const headerReqId = response.headers?.get?.('x-devgenie-request-id');
    if (headerReqId) {
      latencyTracker.setRequestId(headerReqId);
    }

    if (!response.ok) {
      const errData = await response.json().catch(() => ({ error: 'Failed to communicate with the secure AI chat routing server.' }));
      const message = errData?.error || `HTTP error ${response.status}`;
      const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
      throw new ChatHttpError(message, response.status, typeof errData?.code === 'string' ? errData.code : undefined, retryable);
    }

    return consumeChatSseStream(response, config, onChunk, telemetry, latencyTracker);
  }

  private ensureAuthenticated(): string {
    const token = storageService.getSessionToken() || storageService.getItem('session');
    if (!token) {
      throw new Error('Authentication required. Please sign in to use AI features.');
    }
    return token;
  }

  async generateImage(prompt: string, customKey?: string): Promise<string> {
    this.ensureAuthenticated();
    const startTime = Date.now();
    try {
      const data = await apiClient.post<{ imageUrl: string }>('/api/ai/generate-image', {
        prompt,
        customKey: customKey || undefined,
      });
      if (
        !data?.imageUrl ||
        typeof data.imageUrl !== 'string' ||
        !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data.imageUrl)
      ) {
        throw new Error("Invalid or missing image data returned from model.");
      }
      this.updateMetrics(ModelId.IMAGE, Date.now() - startTime, true);
      return data.imageUrl;
    } catch (e) {
      this.updateMetrics(ModelId.IMAGE, 0, false);
      throw e;
    }
  }

  async generateVideo(
    prompt: string,
    customKey?: string,
  ): Promise<string> {
    this.ensureAuthenticated();
    const startTime = Date.now();
    try {
      const data = await apiClient.post<{
        videoUrl?: string;
        supported?: boolean;
        status?: string;
        error?: string;
      }>('/api/ai/generate-video', {
        prompt,
        customKey: customKey || undefined,
      });

      if (data?.supported === false || data?.status === 'DEFERRED') {
        throw new Error(data.error || 'Video generation is deferred to P03-C / P04.');
      }

      if (
        !data?.videoUrl ||
        typeof data.videoUrl !== 'string' ||
        !/^data:video\/mp4;base64,[A-Za-z0-9+/=]+$/.test(data.videoUrl)
      ) {
        throw new Error('No verifiable video output returned by server.');
      }

      this.updateMetrics(ModelId.VIDEO, Date.now() - startTime, true);
      return data.videoUrl;
    } catch (e: any) {
      this.updateMetrics(ModelId.VIDEO, 0, false);
      throw e;
    }
  }

  async createSkillFromPrompt(description: string, customKey?: string): Promise<Skill> {
    this.ensureAuthenticated();
    const data = await apiClient.post<{ skill: Skill }>('/api/ai/create-skill', {
      description,
      customKey: customKey || undefined,
    });
    if (!data?.skill) {
      throw new Error('Failed to create custom skill.');
    }
    return data.skill;
  }

  async generateAutocomplete(prompt: string, customKey?: string, signal?: AbortSignal): Promise<string> {
    if (!prompt || prompt.trim().length < 3 || signal?.aborted) return '';
    const token = storageService.getSessionToken() || storageService.getItem('session');
    if (!token) return '';
    try {
      const data = await apiClient.post<{ suggestion: string }>(
        '/api/ai/autocomplete',
        {
          prompt,
          customKey: customKey || undefined,
        },
        { signal },
      );
      return data?.suggestion || '';
    } catch {
      return '';
    }
  }

  async enhancePrompt(prompt: string, customKey?: string): Promise<string> {
    this.ensureAuthenticated();
    const data = await apiClient.post<{ enhancedPrompt: string }>('/api/ai/enhance-prompt', {
      prompt,
      customKey: customKey || undefined,
    });
    return data?.enhancedPrompt || prompt;
  }
}

export class ChatHttpError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly retryable: boolean;

  constructor(message: string, status: number, code?: string, retryable: boolean = false) {
    super(message);
    this.name = 'ChatHttpError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export class ChatAbortedError extends Error {
  public readonly partialText: string;

  constructor(partialText: string = '', message: string = 'Generation stopped by user.') {
    super(message);
    this.name = 'AbortError';
    this.partialText = partialText;
  }
}

export type StreamInterruptionReason = 'unexpected_eof' | 'invalid_terminal';

export class ChatStreamInterruptedError extends Error {
  public readonly partialText: string;
  public readonly reason: StreamInterruptionReason;

  constructor(
    partialText: string = '',
    reason: StreamInterruptionReason = 'unexpected_eof',
    message?: string,
  ) {
    super(
      message ||
        (reason === 'invalid_terminal'
          ? 'Stream ended with an invalid completion marker.'
          : 'Connection closed before the response finished streaming.'),
    );
    this.name = 'ChatStreamInterruptedError';
    this.partialText = partialText;
    this.reason = reason;
  }
}

export interface ConsumeChatSseConfig {
  signal?: AbortSignal;
  onModelSwitch?: (model: string, isFallback?: boolean, meta?: { provider?: string; reason?: string; policy?: string; previousModel?: string }) => void;
  onTokenUpdate?: (tokens: number) => void;
  onEvent?: (event: any) => void;
  onMessageSaved?: (message: any) => void;
  onPhase?: (phase: GenerationPhase) => void;
  onHeartbeat?: () => void;
  onTelemetry?: (metrics: StreamTelemetryMetrics) => void;
  onRouting?: (routing: any) => void;
  onMetadata?: (metadata: any) => void;
  onDiagnostics?: (snapshot: ChatDiagnosticsSnapshot) => void;
}

/**
 * Consumes a DevGenie SSE response stream.
 * Strict terminal semantics (R54.4): EOF without an explicit valid `event: end` or
 * `data: [DONE]` terminal marker throws `ChatStreamInterruptedError` rather than
 * silently fabricating a successful completion.
 */
export async function consumeChatSseStream(
  response: Response,
  config: ConsumeChatSseConfig = {},
  onChunk?: (accumulatedText: string) => void,
  telemetry: ReturnType<typeof createStreamTelemetry> = createStreamTelemetry(),
  latencyTracker: ClientLatencyTracker = new ClientLatencyTracker(),
): Promise<string> {
  latencyTracker.markHeaders();
  const respReqId = response.headers?.get?.('x-devgenie-request-id');
  if (respReqId) {
    latencyTracker.setRequestId(respReqId);
  }
  config.onPhase?.('waiting');
  const reader = response.body?.getReader();
  let accumulatedText = '';
  let streamError: Error | null = null;
  let firstTokenSeen = false;
  let terminalEventSeen = false;
  let invalidTerminalSeen = false;

  if (!reader) throw new Error('Response body is not readable');

  const sseParser = createSseStreamParser({
    onHeartbeat: () => {
      telemetry.markFirstByte();
      config.onHeartbeat?.();
    },
    onDone: () => {
      terminalEventSeen = true;
    },
    onMalformed: (raw, err) => {
      console.warn('SSE JSON chunk parsing incomplete', raw.slice(0, 120), err);
    },
    onEvent: (evt) => {
      if (streamError) return;
      if (evt.event === 'end') {
        const trimmed = evt.data.trim();
        if (trimmed.length > 0 && trimmed !== '{}') {
          try {
            const endPayload = JSON.parse(trimmed);
            if (!endPayload || typeof endPayload !== 'object' || Array.isArray(endPayload)) {
              invalidTerminalSeen = true;
            }
          } catch {
            invalidTerminalSeen = true;
          }
        }
        return;
      }
      const parsed = sseParser.parseJson<any>(evt.data);
      if (!parsed || typeof parsed !== 'object') return;

      if (parsed.type === 'routing') {
        latencyTracker.markFirstSseEvent();
        latencyTracker.recordRouting(parsed.data);
        const strat = parsed.data?.strategy;
        const isForced = parsed.data?.forced;
        console.log(`[AI Query Router] Response Routed: ${strat} (Forced: ${isForced}, Mode: ${parsed.data?.executionMode || 'FAST'}, Classifier: ${parsed.data?.classifierCalled ? 'yes' : 'no'})`);
        config.onRouting?.(parsed.data);
        transparencyLogger.log(
          'Network',
          parsed.data?.message || `Response Routed: ${strat}`,
          {
            strategy: strat,
            forced: isForced,
            executionMode: parsed.data?.executionMode,
            routingReason: parsed.data?.routingReason,
            classifierCalled: parsed.data?.classifierCalled === true,
            classifierDurationMs: parsed.data?.classifierDurationMs || 0,
          },
          'completed',
          'routing',
        );
      } else if (parsed.type === 'status') {
        latencyTracker.markFirstSseEvent();
        const statusMsg = String(parsed.data?.message || '');
        transparencyLogger.log('System', statusMsg, {}, 'completed', 'status');
        if (/executing|reading|search|tool|sandbox/i.test(statusMsg)) {
          config.onPhase?.('tool');
        }
      } else if (parsed.type === 'text') {
        latencyTracker.markFirstSseEvent();
        if (typeof parsed.data === 'string' && parsed.data.length > 0) {
          if (!firstTokenSeen) {
            firstTokenSeen = true;
            telemetry.markFirstToken();
            latencyTracker.markFirstPublicText();
            config.onPhase?.('streaming');
          }
          accumulatedText += parsed.data;
          onChunk?.(accumulatedText);
        }
      } else if (parsed.type === 'thinking') {
        latencyTracker.markFirstSseEvent();
        config.onPhase?.('thinking');
        thinkingStore.append(parsed.data);
      } else if (parsed.type === 'thinking_done') {
        latencyTracker.markFirstSseEvent();
        thinkingStore.finish();
      } else if (parsed.type === 'metadata') {
        latencyTracker.markFirstSseEvent();
        latencyTracker.recordMetadata(parsed.data);
        config.onMetadata?.(parsed.data);
        if (config.onTokenUpdate && parsed.data?.totalTokenCount) {
          config.onTokenUpdate(parsed.data.totalTokenCount);
        }
        if (parsed.data?.model && config.onModelSwitch) {
          config.onModelSwitch(parsed.data.model, parsed.data.isFallback === true, {
            reason: parsed.data?.fallbackReason,
            previousModel: parsed.data?.requestedModel,
          });
        }
      } else if (parsed.type === 'system_event') {
        if (parsed.data && parsed.data.type === 'knowledge_proposal_created') {
          config.onEvent?.({ type: 'knowledge_update_needed' });
        } else if (parsed.data && parsed.data.type === 'workspace_file_changed') {
          config.onEvent?.({ type: 'workspace_file_changed', ...parsed.data });
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('workspace:refresh', { detail: parsed.data }));
          }
        }
      } else if (parsed.type === 'model_switch') {
        console.log('[geminiService] RECEIVED MODEL SWITCH', parsed.data?.model, 'isFallback:', parsed.data?.isFallback);
        if (config.onModelSwitch) {
          config.onModelSwitch(parsed.data?.model, parsed.data?.isFallback !== false, {
            provider: parsed.data?.provider,
            reason: parsed.data?.reason,
            policy: parsed.data?.policy,
            previousModel: parsed.data?.previousModel,
          });
        }
      } else if (parsed.type === 'message_saved') {
        if (config.onMessageSaved) {
          config.onMessageSaved(parsed.data);
        }
      } else if (parsed.type === 'error') {
        streamError = new Error(
          typeof parsed.data === 'string'
            ? parsed.data
            : String(parsed.data?.message || 'Streaming error'),
        );
      }
    },
  });

  try {
    while (true) {
      if (config.signal?.aborted) {
        latencyTracker.markCancelRequested();
        reader.cancel().catch(() => {});
        latencyTracker.markCancelObserved();
        throw new ChatAbortedError(accumulatedText);
      }

      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await reader.read();
      } catch (readErr: any) {
        if (config.signal?.aborted || readErr?.name === 'AbortError') {
          latencyTracker.markCancelRequested();
          reader.cancel().catch(() => {});
          latencyTracker.markCancelObserved();
          throw new ChatAbortedError(accumulatedText);
        }
        throw readErr;
      }
      const { done, value } = readResult;
      if (done) {
        sseParser.flush();
        break;
      }

      if (value && value.byteLength > 0) {
        telemetry.markFirstByte();
        telemetry.recordChunk(value.byteLength);
        sseParser.pushBytes(value);
        if (streamError) {
          reader.cancel().catch(() => {});
          throw streamError;
        }
      }
    }
  } finally {
    telemetry.markTransportDone();
    config.onTelemetry?.(telemetry.getMetrics());
    const outcome = streamError
      ? 'failed'
      : config.signal?.aborted
        ? 'stopped'
        : invalidTerminalSeen || !terminalEventSeen
          ? 'interrupted'
          : 'completed';
    latencyTracker.markComplete(outcome);
    const snap = latencyTracker.getSnapshot();
    recordChatDiagnostics(snap);
    config.onDiagnostics?.(snap);
  }

  if (streamError) {
    throw streamError;
  }

  if (invalidTerminalSeen) {
    throw new ChatStreamInterruptedError(accumulatedText, 'invalid_terminal');
  }

  if (!terminalEventSeen) {
    throw new ChatStreamInterruptedError(accumulatedText, 'unexpected_eof');
  }

  return accumulatedText;
}

export const geminiService = new GeminiService();
