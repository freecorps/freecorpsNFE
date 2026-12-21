"use node";
import { createHash } from "node:crypto";

/** Lowercase hex SHA-256 of bytes or UTF-8 text, synchronous, for `"use node"` workers. */
export const sha256HexSync = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
