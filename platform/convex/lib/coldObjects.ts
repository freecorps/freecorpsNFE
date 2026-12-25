import { ConvexError } from "convex/values";
import { deploymentSwitches } from "../environment";
import { readLimitedBody } from "./limitedBody";
import { sha256Hex } from "./sha256";

/**
 * The cold tier of ADR 0010, phase C: a dedicated R2 bucket, reached through its S3 API with a
 * token restricted to that bucket. Runs in both runtimes (`fetch` and `crypto.subtle`), so the
 * readers of phase B, Node or not, read a cold version through the same codec. There is no
 * application cipher: R2 encrypts at rest, and every read is checked by the content hash.
 *
 * Configuration, all four or none:
 * - `FNFE_COLD_R2_ENDPOINT`: `https://<account>.r2.cloudflarestorage.com`;
 * - `FNFE_COLD_R2_BUCKET`;
 * - `FNFE_COLD_R2_ACCESS_KEY_ID` and `FNFE_COLD_R2_SECRET_ACCESS_KEY`.
 */
export type ColdConfig = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

const NAMES = {
  endpoint: "FNFE_COLD_R2_ENDPOINT",
  bucket: "FNFE_COLD_R2_BUCKET",
  accessKeyId: "FNFE_COLD_R2_ACCESS_KEY_ID",
  secretAccessKey: "FNFE_COLD_R2_SECRET_ACCESS_KEY",
} as const;

/** The bucket configuration, or `null` when none of it is set. A partial one is an error. */
export function coldConfig(): ColdConfig | null {
  const values = Object.fromEntries(
    Object.entries(NAMES).map(([field, name]) => [
      field,
      // oxlint-disable-next-line freecorps/no-process-env -- credenciais do R2, segredo lido na chamada, também nas prévias sem perfil
      process.env[name]?.trim() || undefined,
    ]),
  ) as Partial<ColdConfig>;
  const present = Object.values(values).filter((value) => value !== undefined).length;
  if (present === 0) return null;
  if (present !== 4) throw new Error("COLD_TIER_CONFIG_PARTIAL");
  const endpoint = new URL(values.endpoint!);
  if (endpoint.protocol !== "https:" && endpoint.hostname !== "127.0.0.1")
    throw new Error("COLD_TIER_CONFIG_INVALID");
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(values.bucket!))
    throw new Error("COLD_TIER_CONFIG_INVALID");
  return { ...(values as ColdConfig), endpoint: endpoint.origin };
}

/** The gate of the passage (`coldTier.ts`): `FNFE_COLD_TIER=enabled` and the bucket configured. */
export function coldTierEnabled() {
  return deploymentSwitches().coldTier && coldConfig() !== null;
}
/** The same gate for who must answer when the bucket's configuration is invalid, never throwing. */
export function coldTierGate() {
  try {
    return coldTierEnabled() ? ("on" as const) : ("off" as const);
  } catch {
    return "misconfigured" as const;
  }
}

/** Object keys stay in a closed alphabet, so the canonical path needs no percent-encoding. */
const KEY = /^[A-Za-z0-9][A-Za-z0-9/._-]{0,511}$/;
export function assertColdKey(key: string) {
  if (!KEY.test(key) || key.includes("//") || key.includes(".."))
    throw new Error("COLD_KEY_INVALID");
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
async function hmac(key: Uint8Array | string, value: string) {
  const imported = await crypto.subtle.importKey(
    "raw",
    (typeof key === "string" ? encoder.encode(key) : key) as Uint8Array<ArrayBuffer>,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, encoder.encode(value)));
}

/** SigV4 of an S3 request, region `auto`, path-style, payload hash signed. */
export async function signColdRequest(
  config: ColdConfig,
  method: string,
  key: string,
  payloadHash: string,
  headers: Record<string, string>,
  now: Date,
) {
  assertColdKey(key);
  const url = new URL(`${config.endpoint}/${config.bucket}/${key}`);
  const date = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = date.slice(0, 8);
  const all: Record<string, string> = {
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": date,
  };
  const names = Object.keys(all).sort();
  const canonical = [
    method,
    url.pathname,
    "",
    names.map((name) => `${name}:${all[name]}\n`).join(""),
    names.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${day}/auto/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, await sha256Hex(canonical)].join("\n");
  let signing = await hmac(`AWS4${config.secretAccessKey}`, day);
  for (const part of ["auto", "s3", "aws4_request"]) signing = await hmac(signing, part);
  const signature = hex((await hmac(signing, toSign)).buffer as ArrayBuffer);
  const { host: _host, ...sent } = all;
  return {
    url: url.toString(),
    headers: {
      ...sent,
      authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
    },
  };
}

const unavailable = (reason: string): never => {
  throw new ConvexError({ code: "UNAVAILABLE", reason });
};

/**
 * Whether a read ended as `UNAVAILABLE`, which a retry may solve: the bucket did not serve it, or a
 * cold original did not check. A missing or damaged version content has its own codes.
 */
export const bucketUnavailable = (error: unknown) =>
  error instanceof ConvexError && (error.data as { code?: unknown } | null)?.code === "UNAVAILABLE";

/**
 * How long the bucket has to answer one call, body included. One silent call ends a REST read well
 * before the 100 s the Worker waits (`apps/console/api-proxy.ts`); several slow ones may still add
 * up to more. A whole round of the collection (64 deletions, `coldTierWorker.collect`) fits in the
 * 10 minutes of an action.
 */
export const COLD_DEADLINE_MS = { GET: 20_000, PUT: 30_000, DELETE: 8_000 } as const;

/**
 * Runs `call` for at most `ms`. The race ends the wait even where the runtime does not carry the
 * signal to a body already being read; the signal lets go of the connection. A timer and not
 * `AbortSignal.timeout`, so an answered call leaves nothing pending.
 */
async function withDeadline<T>(ms: number, call: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ConvexError({ code: "UNAVAILABLE", reason: "cold tier timeout" }));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([call(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The bucket client. Every failure that is not a clean answer is `UNAVAILABLE`, never empty. A
 * write or a deletion that fails without an answer may still have happened: the caller reads the
 * key, or repeats the call, before it takes anything for granted.
 */
export function coldObjects(config: ColdConfig | null = coldConfig()) {
  /** One call under its deadline; `read` takes what it needs of the answer before it ends. */
  const send = async <T>(
    method: keyof typeof COLD_DEADLINE_MS,
    key: string,
    read: (response: Response) => Promise<T> | T,
    body?: Uint8Array,
    contentType?: string,
  ): Promise<T> => {
    if (!config) return unavailable("cold tier not configured");
    const payloadHash = await sha256Hex(body ?? new Uint8Array());
    const signed = await signColdRequest(
      config,
      method,
      key,
      payloadHash,
      contentType ? { "content-type": contentType } : {},
      new Date(),
    );
    try {
      return await withDeadline(COLD_DEADLINE_MS[method], async (signal) =>
        read(
          await fetch(signed.url, {
            method,
            headers: signed.headers,
            signal,
            ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}),
          }),
        ),
      );
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      return unavailable("cold tier unreachable");
    }
  };
  /** The object, `"missing"` on a 404, or `"larger"` when it passes `size` bytes. */
  const fetchObject = (key: string, size: number) =>
    send("GET", key, async (response) => {
      if (response.status === 404) return "missing";
      if (!response.ok) return unavailable(`cold tier get ${response.status}`);
      return (await readLimitedBody(response.body, size)) ?? "larger";
    });
  return {
    /** Writes the bytes under `key`. R2 checks the signed payload hash before storing. */
    async put(key: string, bytes: Uint8Array, contentType: string) {
      const { ok, status } = await send("PUT", key, (response) => response, bytes, contentType);
      if (!ok) unavailable(`cold tier put ${status}`);
    },
    /**
     * The object, or `null` when R2 answers that it does not exist. `size` is that of the object's
     * own bytes (the gzip), as its row records it: a larger object is refused without being read
     * whole. The caller checks the hash.
     */
    async get(key: string, size: number): Promise<Uint8Array | null> {
      const object = await fetchObject(key, size);
      if (object === "larger") return unavailable("cold object larger than its row");
      return object === "missing" ? null : object;
    },
    /** Whether the object under `key` is there with exactly this size and hash. */
    async holds(key: string, size: number, sha256: string) {
      const object = await fetchObject(key, size);
      return (
        typeof object !== "string" && object.length === size && (await sha256Hex(object)) === sha256
      );
    },
    /**
     * Deletes `key`; a missing object is already deleted. `"unanswered"` (the deadline, the
     * network, a 5xx) proves nothing: the object may be gone, or go after this returns.
     */
    async delete(key: string): Promise<"deleted" | "refused" | "unanswered"> {
      try {
        const { ok, status } = await send("DELETE", key, (response) => response);
        if (ok || status === 404) return "deleted";
        return status >= 500 ? "unanswered" : "refused";
      } catch {
        return "unanswered";
      }
    },
  };
}

/**
 * Key of a version's content in the bucket, named by its hash. The prefix carries what the lock
 * rules of the bucket need (`scripts/cold-tier/cold-tier-locks.mjs`): Production notes go under the year
 * their fiscal guard ends, which a Date rule locks until 01/01 of the next year; Sandbox notes
 * have no lock, so the early purge of an organization without Production is never blocked.
 */
export function contentObjectKey(place: {
  environment: "sandbox" | "production";
  guardYear: number | null;
  organizationId: string;
  versionId: string;
  contentSha256: string;
}) {
  return objectKey(place, `${place.versionId}/content-${place.contentSha256}.gz`);
}

/**
 * Key of an XML original in the bucket (ADR 0010, decision 8): the gzip of the raw XML, named by
 * the artifact and the SHA-256 of the raw bytes (`documentArtifacts.sha256`), under the same
 * lock prefix as the note's versions. The backup and the ADR 0009 package read this shape.
 */
export function originalObjectKey(place: {
  environment: "sandbox" | "production";
  guardYear: number | null;
  organizationId: string;
  artifactId: string;
  sha256: string;
}) {
  return objectKey(place, `${place.artifactId}/original-${place.sha256}.gz`);
}

function objectKey(
  place: {
    environment: "sandbox" | "production";
    guardYear: number | null;
    organizationId: string;
  },
  name: string,
) {
  const scope = place.environment === "sandbox" ? "sandbox" : `production/guard-${place.guardYear}`;
  if (place.environment === "production" && !Number.isSafeInteger(place.guardYear))
    throw new Error("COLD_KEY_INVALID");
  const key = `documents/${scope}/${place.organizationId}/${name}`;
  assertColdKey(key);
  return key;
}
