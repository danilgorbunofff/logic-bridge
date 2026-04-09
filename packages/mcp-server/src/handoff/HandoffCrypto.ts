const AES_ALGORITHM = 'AES-GCM' as const;
const KEY_LENGTH = 256;
const IV_LENGTH = 12; // 96-bit IV recommended for GCM
const SALT = new TextEncoder().encode('logicbridge-handoff-v1');

/**
 * Derive an AES-256-GCM key from an Ed25519 private key JWK via HKDF-SHA-256.
 * The `d` field of the JWK is used as the raw input keying material.
 */
export async function deriveEncryptionKey(privateKeyJwk: JsonWebKey): Promise<CryptoKey> {
  const rawKey = Buffer.from(privateKeyJwk.d ?? '', 'base64url');
  const baseKey = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: new Uint8Array(0) },
    baseKey,
    { name: AES_ALGORITHM, length: KEY_LENGTH },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encrypt(
  plaintext: string,
  key: CryptoKey,
): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt({ name: AES_ALGORITHM, iv }, key, encoded);
  return {
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(cipherBuffer).toString('base64'),
  };
}

export async function decrypt(
  iv: string,
  ciphertext: string,
  key: CryptoKey,
): Promise<string> {
  const ivBuffer = Buffer.from(iv, 'base64');
  const cipherBuffer = Buffer.from(ciphertext, 'base64');
  const plainBuffer = await crypto.subtle.decrypt(
    { name: AES_ALGORITHM, iv: ivBuffer },
    key,
    cipherBuffer,
  );
  return new TextDecoder().decode(plainBuffer);
}
