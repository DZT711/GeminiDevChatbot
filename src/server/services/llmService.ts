import { GoogleGenAI, Type } from '@google/genai';
import OpenAI from 'openai';
import { ensureGenAiStreamPatched } from '../utils/genAiStreamPatch.js';
import {
  isExactOpenRouterBaseUrl,
  validateTrustedGoogleEndpoint,
} from '../lib/googleEndpointGuard.js';

export class LLMService {
  public getTypeEnum() {
    return Type;
  }

  public getClient(apiKey: string, baseUrl?: string, provider?: string): any {
    ensureGenAiStreamPatched();
    const normalizedProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
    const isExplicitOpenAiOrOpenRouter =
      normalizedProvider === 'openrouter' ||
      normalizedProvider === 'openai' ||
      (!normalizedProvider && isExactOpenRouterBaseUrl(baseUrl));

    if (isExplicitOpenAiOrOpenRouter) {
      const useOpenRouterHeaders =
        normalizedProvider === 'openrouter' || isExactOpenRouterBaseUrl(baseUrl);
      const openai = new OpenAI({
        apiKey,
        baseURL: baseUrl || (normalizedProvider === 'openrouter' ? 'https://openrouter.ai/api/v1' : undefined),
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
            const res = await openai.chat.completions.create({
              model: params.model,
              messages: messages as any,
              stream: false
            });
            const text = res.choices[0]?.message?.content || '';
            return {
              text,
              candidates: [{ content: { parts: [{ text }] } }]
            };
          },
          generateContentStream: async function* (params: any) {
            let messages = [];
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
            
            const stream = await openai.chat.completions.create({
               model: params.model,
               messages,
               stream: true,
            });
            
            for await (const chunk of stream) {
               const text = chunk.choices[0]?.delta?.content || '';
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
    };
    return new GoogleGenAI({
      apiKey,
      httpOptions
    });
  }
}
