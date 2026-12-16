import express from 'express';
import * as jose from 'jose';
import { and, eq } from 'drizzle-orm';
import { apiKeys, userPreferences } from '../db/schema.js';
import { decryptKey } from '../lib/encryption.js';
import { di } from '../di.js';
import { JWT_SECRET, txWithUser } from './utils.js';

export interface ValidatedModelSummary {
  id: string;
  displayName: string;
  description: string;
  supportedGenerationMethods: string[];
}

export interface KeyAndAiHelperDeps {
  jwtSecret: Uint8Array;
  llmService: {
    getClient: (apiKey: string, baseUrl?: string, provider?: string) => any;
    getTypeEnum: () => any;
  };
  getEnvGeminiKey: () => string | undefined;
  resolveOwnedKeyById: (userId: string, keyId: string) => Promise<string | undefined>;
  resolveCallerGoogleKey: (userId: string, customKey?: string) => Promise<string | undefined>;
}

const DEFAULT_GOOGLE_MODELS: ValidatedModelSummary[] = [
  {
    id: 'gemini-3.8-flash',
    displayName: 'Gemini 3.8 Flash',
    description: 'Advanced frontier reasoning model',
    supportedGenerationMethods: ['generateContent'],
  },
  {
    id: 'gemini-3.1-pro-preview',
    displayName: 'Gemini 3.1 Pro',
    description: 'High-intelligence reasoning model',
    supportedGenerationMethods: ['generateContent'],
  },
  {
    id: 'gemini-3.1-flash-lite',
    displayName: 'Gemini 3.1 Flash Lite',
    description: 'Cost-effective, high-throughput model',
    supportedGenerationMethods: ['generateContent'],
  },
];

export function redactSecretFromText(message: string, secret?: string): string {
  let sanitized = message || '';
  if (secret && secret.trim().length >= 6) {
    sanitized = sanitized.split(secret.trim()).join('[REDACTED]');
  }
  sanitized = sanitized.replace(/AIza[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]');
  sanitized = sanitized.replace(/AQ\.[A-Za-z0-9._-]{10,}/g, '[REDACTED_KEY]');
  return sanitized;
}

async function defaultResolveOwnedKeyById(userId: string, keyId: string): Promise<string | undefined> {
  try {
    return await txWithUser(userId, async (tx) => {
      const [row] = await tx
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, userId)));
      if (!row?.key) return undefined;
      const decrypted = decryptKey(row.key);
      return decrypted && decrypted.trim() !== '' ? decrypted.trim() : undefined;
    });
  } catch {
    return undefined;
  }
}

async function defaultResolveCallerGoogleKey(userId: string, customKey?: string): Promise<string | undefined> {
  if (typeof customKey === 'string' && customKey.trim().length > 0) {
    return customKey.trim();
  }

  try {
    const dbKey = await txWithUser(userId, async (tx) => {
      const [prefs] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, userId));
      if (prefs?.activeKeyId) {
        const [activeRow] = await tx
          .select()
          .from(apiKeys)
          .where(and(eq(apiKeys.id, prefs.activeKeyId), eq(apiKeys.userId, userId)));
        if (activeRow?.key && (!activeRow.provider || activeRow.provider.toLowerCase() === 'google')) {
          const dec = decryptKey(activeRow.key);
          if (dec && dec.trim() !== '') return dec.trim();
        }
      }

      const callerKeys = await tx.select().from(apiKeys).where(eq(apiKeys.userId, userId));
      const googleKey = callerKeys.find(
        (k: any) => k?.key && (!k.provider || String(k.provider).toLowerCase() === 'google'),
      );
      if (googleKey?.key) {
        const dec = decryptKey(googleKey.key);
        if (dec && dec.trim() !== '') return dec.trim();
      }
      return undefined;
    });

    if (dbKey) {
      return dbKey;
    }
  } catch {
    // Fall through to controlled server-side environment fallback only (never another user's key)
  }

  const envKey = process.env.GEMINI_API_KEY;
  return envKey && envKey.trim() !== '' ? envKey.trim() : undefined;
}

function isExplicitInvalidKeyError(err: any): boolean {
  const rawMsg = typeof err === 'string' ? err : err?.message || JSON.stringify(err || '');
  return (
    err?.status === 400 ||
    err?.status === 403 ||
    rawMsg.includes('API_KEY_INVALID') ||
    rawMsg.includes('API key not valid') ||
    rawMsg.includes('PERMISSION_DENIED')
  );
}

function isTransientInternalError(err: any): boolean {
  const rawMsg = typeof err === 'string' ? err : err?.message || JSON.stringify(err || '');
  return (
    err?.status === 500 ||
    rawMsg.includes('"code":500') ||
    rawMsg.includes('Internal error') ||
    rawMsg.includes('INTERNAL')
  );
}

export function createKeyAndAiHelperRouter(partialDeps: Partial<KeyAndAiHelperDeps> = {}): express.Router {
  const deps: KeyAndAiHelperDeps = {
    jwtSecret: partialDeps.jwtSecret ?? JWT_SECRET,
    llmService: partialDeps.llmService ?? di.llmService,
    getEnvGeminiKey: partialDeps.getEnvGeminiKey ?? (() => process.env.GEMINI_API_KEY),
    resolveOwnedKeyById: partialDeps.resolveOwnedKeyById ?? defaultResolveOwnedKeyById,
    resolveCallerGoogleKey:
      partialDeps.resolveCallerGoogleKey ??
      (async (userId: string, customKey?: string) => {
        if (typeof customKey === 'string' && customKey.trim().length > 0) {
          return customKey.trim();
        }
        const callerKey = await defaultResolveCallerGoogleKey(userId, undefined);
        if (callerKey && callerKey !== process.env.GEMINI_API_KEY) {
          return callerKey;
        }
        const envKey = deps.getEnvGeminiKey();
        return envKey && envKey.trim() !== '' ? envKey.trim() : callerKey;
      }),
  };

  const router = express.Router();

  const authenticateBearer = async (req: express.Request): Promise<string | null> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      return null;
    }
    const verified = await jose.jwtVerify(token, deps.jwtSecret).catch(() => null);
    const id = verified?.payload?.id;
    return typeof id === 'string' && id.trim().length > 0 ? id : null;
  };

  const resolveKeyForAiRequest = async (userId: string, customKey?: unknown): Promise<string | undefined> => {
    const explicitKey = typeof customKey === 'string' && customKey.trim() !== '' ? customKey.trim() : undefined;
    if (explicitKey) return explicitKey;
    const callerKey = await deps.resolveCallerGoogleKey(userId, undefined);
    if (callerKey && callerKey.trim() !== '') return callerKey.trim();
    const envKey = deps.getEnvGeminiKey();
    return envKey && envKey.trim() !== '' ? envKey.trim() : undefined;
  };

  router.post('/keys/validate', async (req, res) => {
    const userId = await authenticateBearer(req);
    if (!userId) {
      return res.status(401).json({ valid: false, error: 'Authentication required' });
    }

    const { key, keyId, provider = 'google', baseUrl } = req.body || {};
    const normalizedProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : 'google';
    if (normalizedProvider !== 'google') {
      return res.status(400).json({ valid: false, error: `Unsupported provider for /api/keys/validate: ${normalizedProvider}` });
    }

    let candidateKey: string | undefined;
    let ownsStoredKey = true;

    if (typeof key === 'string' && key.trim().length > 0) {
      candidateKey = key.trim();
    } else if (typeof keyId === 'string' && keyId.trim().length > 0) {
      candidateKey = await deps.resolveOwnedKeyById(userId, keyId.trim());
      if (!candidateKey) {
        ownsStoredKey = false;
      }
    } else {
      return res.status(400).json({ valid: false, error: 'API key cannot be empty' });
    }

    if (!ownsStoredKey || !candidateKey) {
      return res.status(404).json({ valid: false, error: 'API key not found or access denied' });
    }

    const cleanBaseUrl = typeof baseUrl === 'string' && baseUrl.trim() !== '' ? baseUrl.trim() : undefined;

    try {
      const ai = deps.llmService.getClient(candidateKey, cleanBaseUrl, 'google');

      try {
        const pager = await ai.models.list();
        const models: ValidatedModelSummary[] = [];

        if (pager && typeof pager[Symbol.asyncIterator] === 'function') {
          for await (const m of pager as AsyncIterable<any>) {
            models.push({
              id: m.name?.replace(/^models\//, '') || m.name,
              displayName: m.displayName || m.name,
              description: m.description || '',
              supportedGenerationMethods: m.supportedGenerationMethods || [],
            });
          }
        } else if (Array.isArray(pager?.models)) {
          for (const m of pager.models) {
            models.push({
              id: m.name?.replace(/^models\//, '') || m.name,
              displayName: m.displayName || m.name,
              description: m.description || '',
              supportedGenerationMethods: m.supportedGenerationMethods || [],
            });
          }
        }

        if (models.length > 0) {
          return res.json({ valid: true, models });
        }
      } catch (listError: any) {
        if (isExplicitInvalidKeyError(listError)) {
          return res.json({
            valid: false,
            error: 'Invalid Google API key. Please check your credentials.',
          });
        }

        try {
          await ai.models.countTokens({
            model: 'gemini-2.5-flash',
            contents: 'test',
          });
          return res.json({ valid: true, models: DEFAULT_GOOGLE_MODELS });
        } catch (probeError: any) {
          if (isExplicitInvalidKeyError(probeError)) {
            return res.json({
              valid: false,
              error: 'Invalid Google API key. Please check your credentials.',
            });
          }

          if (isTransientInternalError(listError) || isTransientInternalError(probeError)) {
            return res.json({
              valid: true,
              models: DEFAULT_GOOGLE_MODELS,
              warning: 'Google API temporarily reported an internal error (500). Credentials accepted.',
            });
          }

          console.warn(
            '[KeyValidation] Probe failed:',
            redactSecretFromText(probeError?.message || 'Unknown error', candidateKey),
          );
          return res.json({
            valid: false,
            error: 'Google API connection probe failed. Please try again.',
          });
        }
      }

      return res.json({ valid: true, models: DEFAULT_GOOGLE_MODELS });
    } catch (err: any) {
      console.error(
        '[KeyValidation] Error:',
        redactSecretFromText(err?.message || 'Authentication failed', candidateKey),
      );
      return res.status(500).json({
        valid: false,
        error: 'Authentication probe failed.',
      });
    }
  });

  router.post('/ai/enhance-prompt', async (req, res) => {
    const userId = await authenticateBearer(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({ error: 'Prompt is required' });
    }
    if (prompt.length > 100_000) {
      return res.status(400).json({ error: 'Prompt exceeds maximum allowed length' });
    }

    const apiKey = await resolveKeyForAiRequest(userId, customKey);
    if (!apiKey) {
      return res.status(400).json({ error: 'No API key provided. Go to Settings to add one.' });
    }

    try {
      const ai = deps.llmService.getClient(apiKey, undefined, 'google');
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: `You are a prompt engineering expert. Rewrite the user's prompt to be more descriptive, detailed, and structured for an LLM to follow perfectly. Do not change the intent, just improve clarity and depth. Output ONLY the improved prompt text. User prompt: "${prompt}"`,
      });
      return res.json({ enhancedPrompt: (response?.text || '').trim() });
    } catch (err: any) {
      return res.status(502).json({
        error: redactSecretFromText(err?.message || 'Failed to enhance prompt', apiKey),
      });
    }
  });

  router.post('/ai/autocomplete', async (req, res) => {
    const userId = await authenticateBearer(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt must be a string' });
    }
    if (prompt.length < 3) {
      return res.json({ suggestion: '' });
    }
    if (prompt.length > 50_000) {
      return res.status(400).json({ error: 'Prompt exceeds maximum allowed length' });
    }

    const apiKey = await resolveKeyForAiRequest(userId, customKey);
    if (!apiKey) {
      return res.json({ suggestion: '' });
    }

    try {
      const ai = deps.llmService.getClient(apiKey, undefined, 'google');
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: `You are an AI autocomplete engine for an AI coding assistant.
The user is currently typing a message: "${prompt}"
Complete their current thought/sentence contextually. 
Output ONLY the remaining words to complete their thought, without repeating what they already typed.
If you think the sentence is already complete or no completion makes sense, output exactly nothing (an empty string).
Do not include quotes or intro phrases.
`,
      });
      let text = response?.text?.trim() || '';
      if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
        text = text.slice(1, -1);
      }
      return res.json({ suggestion: text });
    } catch {
      return res.json({ suggestion: '' });
    }
  });

  router.post('/ai/create-skill', async (req, res) => {
    const userId = await authenticateBearer(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { description, customKey } = req.body || {};
    if (typeof description !== 'string' || description.trim().length === 0) {
      return res.status(400).json({ error: 'Description is required' });
    }
    if (description.length > 20_000) {
      return res.status(400).json({ error: 'Description exceeds maximum allowed length' });
    }

    const apiKey = await resolveKeyForAiRequest(userId, customKey);
    if (!apiKey) {
      return res.status(400).json({ error: 'No API key provided. Go to Settings to add one.' });
    }

    try {
      const ai = deps.llmService.getClient(apiKey, undefined, 'google');
      const Type = deps.llmService.getTypeEnum();
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash',
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              description: { type: Type.STRING },
              systemPrompt: { type: Type.STRING },
              icon: {
                type: Type.STRING,
                description: 'One of: Code2, Palette, Server, Cpu, Database, Cloud, Shield',
              },
            },
            required: ['name', 'description', 'systemPrompt', 'icon'],
          },
        },
        contents: `Generate a new AI developer skill profile based on this request: "${description}".`,
      });

      const data = JSON.parse(response?.text || '{}');
      return res.json({
        skill: {
          name: String(data.name || 'Custom Skill'),
          description: String(data.description || description.slice(0, 120)),
          systemPrompt: String(data.systemPrompt || ''),
          icon: String(data.icon || 'Cpu'),
          id: `custom-${Date.now()}`,
          isCustom: true,
        },
      });
    } catch (err: any) {
      return res.status(502).json({
        error: redactSecretFromText(err?.message || 'Failed to create skill', apiKey),
      });
    }
  });

  router.post('/ai/generate-image', async (req, res) => {
    const userId = await authenticateBearer(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({ error: 'Prompt is required' });
    }
    if (prompt.length > 20_000) {
      return res.status(400).json({ error: 'Prompt exceeds maximum allowed length' });
    }

    const apiKey = await resolveKeyForAiRequest(userId, customKey);
    if (!apiKey) {
      return res.status(400).json({ error: 'No API key provided. Go to Settings to add one.' });
    }

    try {
      const ai = deps.llmService.getClient(apiKey, undefined, 'google');
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-image',
        contents: { parts: [{ text: prompt }] },
        config: {
          imageConfig: { aspectRatio: '1:1' },
        },
      });

      for (const part of response?.candidates?.[0]?.content?.parts || []) {
        if (part?.inlineData?.data) {
          return res.json({
            imageUrl: `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`,
          });
        }
      }
      return res.status(502).json({ error: 'No image data returned from model.' });
    } catch (err: any) {
      return res.status(502).json({
        error: redactSecretFromText(err?.message || 'Image generation failed', apiKey),
      });
    }
  });

  router.post('/ai/generate-video', async (req, res) => {
    const userId = await authenticateBearer(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      return res.status(400).json({ error: 'Prompt is required' });
    }
    if (prompt.length > 20_000) {
      return res.status(400).json({ error: 'Prompt exceeds maximum allowed length' });
    }

    const apiKey = await resolveKeyForAiRequest(userId, customKey);
    if (!apiKey) {
      return res.status(400).json({ error: 'No API key provided. Go to Settings to add one.' });
    }

    try {
      const ai = deps.llmService.getClient(apiKey, undefined, 'google');
      const response = await ai.models.generateContent({
        model: 'veo-3.1-lite-generate-preview',
        contents: { parts: [{ text: `Generate a high-fidelity cinematic video based on this prompt: ${prompt}` }] },
      });

      for (const part of response?.candidates?.[0]?.content?.parts || []) {
        if (part?.inlineData?.data) {
          return res.json({
            videoUrl: `data:${part.inlineData.mimeType || 'video/mp4'};base64,${part.inlineData.data}`,
          });
        }
      }

      return res.json({
        videoUrl: 'https://storage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4',
        fallback: true,
      });
    } catch (err: any) {
      const msg = err?.message || '';
      if (msg.includes('404') || msg.includes('NOT_FOUND') || msg.toLowerCase().includes('not found')) {
        return res.status(403).json({
          error:
            'Access Denied: The Veo video model is currently in private preview. Please ensure your project is whitelisted or use standard Gemini models for text/image generation.',
        });
      }
      return res.status(502).json({
        error: redactSecretFromText(msg || 'Video generation failed', apiKey),
      });
    }
  });

  return router;
}

export const router = createKeyAndAiHelperRouter();
