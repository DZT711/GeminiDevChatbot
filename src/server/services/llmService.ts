import { GoogleGenAI, Type } from '@google/genai';
import OpenAI from 'openai';
import { ensureGenAiStreamPatched } from '../utils/genAiStreamPatch.js';
import {
  OFFICIAL_NVIDIA_API_BASE,
  OFFICIAL_OPENAI_API_BASE,
  OFFICIAL_OPENROUTER_API_BASE,
  isExactOpenRouterBaseUrl,
  validateTrustedGoogleEndpoint,
  validateTrustedNvidiaEndpoint,
  validateTrustedOpenAiEndpoint,
  validateTrustedOpenRouterEndpoint,
} from '../lib/googleEndpointGuard.js';
import { isMaskedApiKey } from '../../shared/streamingProtocol.js';
import { validateApiKeyHeaderValue } from '../../shared/executionModes.js';

export const SUPPORTED_SERVER_PROVIDERS = ['google', 'openai', 'openrouter', 'nvidia'] as const;
export type SupportedServerProvider = (typeof SUPPORTED_SERVER_PROVIDERS)[number];

export class UnsupportedProviderError extends Error {
  public readonly code = 'UNSUPPORTED_PROVIDER';
  public readonly status = 400;
  public readonly provider: string;

  constructor(provider: string, message?: string) {
    super(
      message ||
        `Provider '${provider}' does not have a supported server-side execution adapter (UNSUPPORTED_PROVIDER). Supported server providers: ${SUPPORTED_SERVER_PROVIDERS.join(', ')}.`,
    );
    this.name = 'UnsupportedProviderError';
    this.provider = provider;
  }
}

export function isSupportedServerProvider(provider?: string): boolean {
  if (!provider || !provider.trim()) return true;
  return (SUPPORTED_SERVER_PROVIDERS as readonly string[]).includes(provider.trim().toLowerCase());
}

export class LLMService {
  public getTypeEnum() {
    return Type;
  }

  public getClient(apiKey: string, baseUrl?: string, provider?: string): any {
    ensureGenAiStreamPatched();
    const keyValidation = validateApiKeyHeaderValue(apiKey);
    const normalizedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!keyValidation.valid || isMaskedApiKey(normalizedApiKey)) {
      const err: any = new Error(
        `Invalid API key format (${keyValidation.reason || 'masked_placeholder'}). Please re-select or re-enter your API key in Settings.`,
      );
      err.code = 'INVALID_API_KEY';
      err.statusCode = 400;
      throw err;
    }
    const normalizedProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : '';

    // Reject explicit unsupported providers (e.g. ollama, anthropic, unknown)
    // immediately before any endpoint validation or client initialization.
    if (
      normalizedProvider &&
      !(SUPPORTED_SERVER_PROVIDERS as readonly string[]).includes(normalizedProvider)
    ) {
      throw new UnsupportedProviderError(normalizedProvider);
    }

    const isExplicitOpenAiCompatible =
      normalizedProvider === 'openrouter' ||
      normalizedProvider === 'openai' ||
      normalizedProvider === 'nvidia' ||
      (!normalizedProvider && isExactOpenRouterBaseUrl(baseUrl));

    if (isExplicitOpenAiCompatible) {
      const effectiveProvider =
        normalizedProvider || (isExactOpenRouterBaseUrl(baseUrl) ? 'openrouter' : 'openai');
      const endpointCheck =
        effectiveProvider === 'nvidia'
          ? validateTrustedNvidiaEndpoint(baseUrl)
          : effectiveProvider === 'openrouter'
            ? validateTrustedOpenRouterEndpoint(baseUrl)
            : validateTrustedOpenAiEndpoint(baseUrl);
      if (!endpointCheck.ok) {
        const err: any = new Error(endpointCheck.error);
        err.code = 'UNTRUSTED_ENDPOINT';
        err.statusCode = 400;
        throw err;
      }

      const defaultBaseUrl =
        effectiveProvider === 'nvidia'
          ? OFFICIAL_NVIDIA_API_BASE
          : effectiveProvider === 'openrouter'
            ? OFFICIAL_OPENROUTER_API_BASE
            : OFFICIAL_OPENAI_API_BASE;
      const useOpenRouterHeaders = effectiveProvider === 'openrouter';
      const openai = new OpenAI({
        apiKey: normalizedApiKey,
        baseURL: endpointCheck.normalizedBaseUrl || defaultBaseUrl,
        maxRetries: 0,
        defaultHeaders: useOpenRouterHeaders ? {
          'HTTP-Referer': 'https://aistudio.google.com',
          'X-Title': 'DevGenie',
        } : undefined
      });
      return {
        models: {
          generateContent: async function (params: any) {
            const messages = [];
            if (params.config?.systemInstruction) {
              messages.push({ role: 'system', content: params.config.systemInstruction });
            }
            if (params.contents) {
              for (const part of params.contents) {
                const role = part.role === 'model' ? 'assistant' : 'user';
                let content = '';
                if (part.parts && Array.isArray(part.parts)) {
                  content = part.parts.map((p: any) => p.text || '').join('');
                } else {
                  content = part.text || '';
                }
                messages.push({ role, content });
              }
            }
            const requestOptions = params.config?.abortSignal
              ? { signal: params.config.abortSignal as AbortSignal }
              : undefined;
            const res = await openai.chat.completions.create(
              {
                model: params.model,
                messages: messages as any,
                stream: false,
              },
              requestOptions,
            );
            const text = res.choices[0]?.message?.content || '';
            return {
              text,
              candidates: [{ content: { parts: [{ text }] } }]
            };
          },
          generateContentStream: async function* (params: any) {
            const messages = [];
            if (params.config?.systemInstruction) {
              messages.push({ role: 'system', content: params.config.systemInstruction });
            }
            if (params.contents) {
              for (const part of params.contents) {
                const role = part.role === 'model' ? 'assistant' : 'user';
                let content = '';
                if (part.parts && Array.isArray(part.parts)) {
                  content = part.parts.map((p: any) => p.text || '').join('');
                } else {
                  content = part.text || '';
                }
                messages.push({ role, content });
              }
            }

            const requestOptions = params.config?.abortSignal
              ? { signal: params.config.abortSignal as AbortSignal }
              : undefined;
            const stream = await openai.chat.completions.create(
              {
                model: params.model,
                messages,
                stream: true,
              },
              requestOptions,
            );

            for await (const chunk of stream) {
              if (params.config?.abortSignal?.aborted) {
                break;
              }
              const delta = chunk.choices?.[0]?.delta as
                | { content?: string | null; reasoning_content?: string | null; reasoning?: string | null }
                | undefined;
              const reasoning =
                (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) ||
                (typeof delta?.reasoning === 'string' && delta.reasoning) ||
                '';
              if (reasoning) {
                yield {
                  text: '',
                  candidates: [{ content: { parts: [{ thought: true, text: reasoning }] } }],
                };
              }
              const text = typeof delta?.content === 'string' ? delta.content : '';
              if (text) {
                yield {
                  text,
                  candidates: [{ content: { parts: [{ text }] } }]
                };
              }
            }
          }
        }
      };
    }

    const endpointCheck = validateTrustedGoogleEndpoint(baseUrl);
    if (!endpointCheck.ok) {
      throw new Error(endpointCheck.error);
    }

    const httpOptions: any = {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: 300000,
      retryOptions: {
        attempts: 1,
      },
    };
    return new GoogleGenAI({
      apiKey: normalizedApiKey,
      httpOptions
    });
  }
}

