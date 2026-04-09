import type { webcrypto } from 'node:crypto';

type JsonWebKeyNode = webcrypto.JsonWebKey;

const ALGORITHM = { name: 'Ed25519' } as const;

// ─── Key Generation ───────────────────────────────────────────────────────────

export async function generateKeyPair(): Promise<{
  publicKeyJwk: JsonWebKeyNode;
  privateKeyJwk: JsonWebKeyNode;
}> {
  const keyPair = await crypto.subtle.generateKey(ALGORITHM, true, [
    'sign',
    'verify',
  ]) as webcrypto.CryptoKeyPair;
  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    crypto.subtle.exportKey('jwk', keyPair.publicKey),
    crypto.subtle.exportKey('jwk', keyPair.privateKey),
  ]);
  return { publicKeyJwk, privateKeyJwk };
}

// ─── Signing ──────────────────────────────────────────────────────────────────

export async function sign(
  payload: Record<string, unknown>,
  privateKeyJwk: JsonWebKeyNode,
): Promise<string> {
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privateKeyJwk,
    ALGORITHM,
    false,
    ['sign'],
  );
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const signature = await crypto.subtle.sign(ALGORITHM, privateKey, data);
  return Buffer.from(signature).toString('base64url');
}

// ─── Verification ─────────────────────────────────────────────────────────────

export async function verify(
  payload: Record<string, unknown>,
  signature: string,
  publicKeyJwk: JsonWebKeyNode,
): Promise<boolean> {
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    publicKeyJwk,
    ALGORITHM,
    false,
    ['verify'],
  );
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const sigBuffer = Buffer.from(signature, 'base64url');
  return crypto.subtle.verify(ALGORITHM, publicKey, sigBuffer, data);
}
