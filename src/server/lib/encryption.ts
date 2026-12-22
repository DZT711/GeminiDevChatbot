import crypto from 'crypto';

const ALGORITHM = 'aes-256-cbc';
const IV_LENGTH = 16;

export class CredentialDecryptionError extends Error {
  public readonly code = 'CREDENTIAL_DECRYPT_FAILED';

  constructor(message = 'Stored credential could not be decrypted.') {
    super(message);
    this.name = 'CredentialDecryptionError';
  }
}

const KNOWN_INSECURE_ENCRYPTION_VALUES = new Set([
  'fallback-encryption-key-for-dev-123456',
  'fallback-secret-for-dev-123456',
  'fallback-secret-for-development-do-not-use-in-prod',
]);

function isValidEncryptionSecret(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  return trimmed.length > 0 && !KNOWN_INSECURE_ENCRYPTION_VALUES.has(trimmed.toLowerCase());
}

/**
 * Resolves the dedicated encryption key used for ALL new credential writes.
 * Fails closed: NEVER falls back to JWT_SECRET.
 */
export function resolveDedicatedEncryptionSecret(explicitSecret?: string): string | null {
  if (typeof explicitSecret === 'string') {
    const trimmed = explicitSecret.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  const candidates = [
    process.env.ENCRYPTION_MASTER_KEY,
    process.env.ENCRYPTION_KEY,
  ];
  for (const candidate of candidates) {
    if (isValidEncryptionSecret(candidate)) {
      return candidate.trim();
    }
  }
  return null;
}

/**
 * Resolves ordered decryption secrets: dedicated encryption keys first,
 * followed by optional read-only legacy JWT_SECRET fallback for pre-R3 ciphertexts.
 * When explicit keyMaterial is passed, ONLY that key is used (no env fallback).
 */
export function resolveLegacyDecryptionSecrets(
  explicitSecret?: string,
  allowLegacyJwtFallback = true,
): string[] {
  if (typeof explicitSecret === 'string') {
    const trimmed = explicitSecret.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }

  const secrets: string[] = [];
  const pushUnique = (value: unknown) => {
    if (!isValidEncryptionSecret(value)) return;
    const trimmed = value.trim();
    if (!secrets.includes(trimmed)) {
      secrets.push(trimmed);
    }
  };

  pushUnique(process.env.ENCRYPTION_MASTER_KEY);
  pushUnique(process.env.ENCRYPTION_KEY);
  if (allowLegacyJwtFallback) {
    pushUnique(process.env.JWT_SECRET);
  }
  return secrets;
}

export function hasDedicatedEncryptionKey(): boolean {
  return resolveDedicatedEncryptionSecret() !== null;
}

function deriveAes256Key(rawSecret: string): Buffer {
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
}

function containsInvalidCredentialChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      code === 0xfffd ||
      code === 0x00 ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

export interface DecryptKeyOptions {
  keyMaterial?: string;
  allowLegacyPlaintext?: boolean;
  /**
   * Read-only compatibility fallback allowing pre-R3 ciphertexts encrypted under
   * legacy JWT_SECRET fallback to still decrypt during migration. Ignored when
   * `keyMaterial` is explicitly supplied. Never used for new writes.
   */
  allowLegacyJwtFallback?: boolean;
}

/**
 * Encrypts a plain-text API key using AES-256-CBC with a dedicated encryption key.
 * Fails closed when ENCRYPTION_MASTER_KEY / ENCRYPTION_KEY is missing or insecure.
 */
export function encryptKey(text: string, keyMaterial?: string): string {
  if (!text) return '';
  if (text.startsWith('enc::')) return text;

  const secret = resolveDedicatedEncryptionSecret(keyMaterial);
  if (!secret) {
    throw new CredentialDecryptionError(
      'Dedicated encryption key configuration is missing or insecure (ENCRYPTION_MASTER_KEY / ENCRYPTION_KEY).',
    );
  }

  const key = deriveAes256Key(secret);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  return `enc::${iv.toString('hex')}:${encrypted}`;
}

/**
 * Strictly decrypts a stored credential record.
 * Never returns malformed ciphertext as a usable key and never falls back to shared keys.
 */
export function decryptKeyStrict(encryptedText: string, options: DecryptKeyOptions = {}): string {
  if (typeof encryptedText !== 'string' || encryptedText.trim().length === 0) {
    throw new CredentialDecryptionError('Stored credential record is empty.');
  }

  const trimmedInput = encryptedText.trim();
  const allowLegacyPlaintext = options.allowLegacyPlaintext !== false;
  const allowLegacyJwtFallback = options.allowLegacyJwtFallback !== false;

  // Guard against malformed/truncated prefixes such as "enc:" or "enc::"
  if (!trimmedInput.startsWith('enc::')) {
    if (trimmedInput.startsWith('enc:') || !allowLegacyPlaintext) {
      throw new CredentialDecryptionError('Malformed encrypted credential prefix.');
    }
    return trimmedInput;
  }

  const payload = trimmedInput.slice(5);
  const parts = payload.split(':');
  if (parts.length !== 2) {
    throw new CredentialDecryptionError('Malformed encrypted credential payload.');
  }

  const [ivHex, cipherHex] = parts;
  if (
    !/^[0-9a-fA-F]{32}$/.test(ivHex) ||
    !cipherHex ||
    cipherHex.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(cipherHex)
  ) {
    throw new CredentialDecryptionError('Malformed encrypted credential encoding.');
  }

  const secrets = resolveLegacyDecryptionSecrets(options.keyMaterial, allowLegacyJwtFallback);
  if (secrets.length === 0) {
    throw new CredentialDecryptionError('Encryption key configuration is missing or insecure.');
  }

  const iv = Buffer.from(ivHex, 'hex');
  for (const secret of secrets) {
    let decrypted: string;
    try {
      const key = deriveAes256Key(secret);
      const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
      decrypted = decipher.update(cipherHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
    } catch {
      continue;
    }

    if (!decrypted || decrypted.trim().length === 0 || containsInvalidCredentialChars(decrypted)) {
      continue;
    }
    return decrypted;
  }

  throw new CredentialDecryptionError('Stored credential could not be decrypted.');
}

/**
 * Legacy-compatible helper that never returns malformed enc:: ciphertext as a plaintext secret.
 */
export function decryptKey(encryptedText: string): string {
  if (!encryptedText) return '';
  try {
    return decryptKeyStrict(encryptedText, { allowLegacyPlaintext: true });
  } catch {
    return '';
  }
}

