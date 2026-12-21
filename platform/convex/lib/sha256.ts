const encoder = new TextEncoder();

/** Lowercase hex SHA-256 of bytes or UTF-8 text, by WebCrypto: runs in both Convex runtimes. */
export async function sha256Hex(data: Uint8Array | string) {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
