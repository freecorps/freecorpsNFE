/**
 * Geração e hash de API keys. Runtime-agnóstico (Web Crypto — roda no isolate
 * do Convex e em Node). Segredos têm 256 bits de entropia, então SHA-256 puro
 * é suficiente como hash de armazenamento (não precisa de KDF lenta).
 */

import { sha256Hex } from "./sha256";

export const API_KEY_PREFIX = "fnfe_";

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export function generateApiKeySecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return API_KEY_PREFIX + b64url(bytes);
}

export function hashApiKey(secret: string): Promise<string> {
  return sha256Hex(secret);
}

export function looksLikeApiKey(secret: string): boolean {
  return secret.startsWith(API_KEY_PREFIX) && secret.length >= API_KEY_PREFIX.length + 40;
}
