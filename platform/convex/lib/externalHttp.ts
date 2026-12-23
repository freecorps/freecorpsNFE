import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { hashApiKey } from "./apiKeyCrypto";
import { httpAction, type ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import {
  DuplicateParameterError,
  matchRoute,
  parseRequest,
  type PublicErrorReason,
} from "@freecorps/contracts/external";

/** The contract route of a request, or `null` when it matches none or cannot be parsed. */
function routeName(request: Request) {
  try {
    return matchRoute(request.method, new URL(request.url).pathname)?.name ?? null;
  } catch {
    return null;
  }
}
import { admitRestRequest, countMiss, missWait, type MissBudget } from "./restLimits";
import { apiProxyHeaders, verifyApiRequest } from "../../auth-transport";
import { requirePlatformEnvironment } from "../environment";
import { deny } from "./organizationAccess";
import { errorJson, publicError, publicField, refusal } from "./publicErrors";
import { recordPlatformError } from "./platformErrorReport";
import { buildSha } from "../buildInfo";

const apiKey = /^Bearer fnfe_[A-Za-z0-9_-]{43}$/;
/** Largest JSON body of any public route; a larger one is not a valid request. */
const MAX_JSON_BYTES = 16_384;

/**
 * Reads the whole body once, refusing it with `code` (and `reason`, when given) as soon as it
 * passes `limit` bytes.
 */
export async function readLimited(
  request: Request,
  limit: number,
  code = "FILE_TOO_LARGE",
  reason?: PublicErrorReason,
) {
  const reader = request.body?.getReader();
  if (!reader) return deny("INVALID_REQUEST", { reason: "BODY_REQUIRED" });
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        return deny(code, reason ? { reason } : {});
      }
      parts.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

/**
 * The body as UTF-8 text, read under the same cap as `readLimited`, or `null` once it passes
 * `limit` bytes. For webhooks signed over the raw body, where the declared length may be absent
 * (chunked) and only the bytes actually read count. A request without a body reads as "".
 */
export async function readLimitedText(request: Request, limit: number) {
  if (!request.body) return "";
  try {
    return new TextDecoder().decode(await readLimited(request, limit, "BODY_TOO_LARGE"));
  } catch (error) {
    if (error instanceof ConvexError && error.data?.code === "BODY_TOO_LARGE") return null;
    throw error;
  }
}

/** Correlation references a successful answer hands to the request telemetry. */
type References = { operationId?: string; eventId?: string };
/** A transport answer, optionally with the references read from its structured result. */
export type Observed = Response | ({ response: Response } & References);

export type ParsedRoute = NonNullable<ReturnType<typeof parseRequest>>;

/** What the transport hands a JSON route: everything is read, parsed and checked once. */
export type JsonInput = {
  ctx: ActionCtx;
  /** Headers and URL only: the body was already consumed into `body`. */
  request: Request;
  url: URL;
  requestId: string;
  /** The contract route and its validated input; `null` for paths outside the contract. */
  route: ParsedRoute | null;
  /** The JSON body as received (`{}` for GET or an empty body), already checked by `route`. */
  body: unknown;
  keyHash: string;
  environment: string;
  idempotencyKey: string;
};
/** A successful structured answer; the transport validates it before serializing. */
export type JsonResult = {
  data: unknown;
  status?: number;
  headers?: Record<string, string>;
  /** Top-level cursor of `GET /v1/companies`, the only route that pages outside `data`. */
  nextCursor?: string | null;
};

function references(data: unknown): References {
  if (!data || typeof data !== "object") return {};
  const value = data as Record<string, unknown>;
  return {
    ...(typeof value.eventId === "string" ? { eventId: value.eventId } : {}),
    ...(typeof value.operationId === "string"
      ? { operationId: value.operationId }
      : "generation" in value && typeof value.id === "string"
        ? { operationId: value.id }
        : {}),
  };
}

/**
 * Serializes a structured result once, after checking it against the contract's output and
 * status: the public wire schema holds independently of the domain's own checks.
 */
export function jsonAnswer(
  route: ParsedRoute | null,
  result: JsonResult,
  requestId: string,
): Observed {
  const status = result.status ?? 200;
  const payload = {
    data: result.data,
    ...(result.nextCursor !== undefined ? { nextCursor: result.nextCursor } : {}),
    requestId,
  };
  if (!route || status !== route.entry.status || !route.entry.output.safeParse(payload).success)
    return errorJson(requestId, refusal("UNAVAILABLE"));
  return {
    response: Response.json(payload, {
      status,
      headers: { ...result.headers, "X-Request-Id": requestId, "Cache-Control": "no-store" },
    }),
    ...references(result.data),
  };
}

type Cause = { reason: PublicErrorReason; field?: string };
type Issue = { code: string; path: PropertyKey[]; keys?: string[] };

/** The dotted path of a contract issue inside its part (`files.0.sha256`), when it is printable. */
function issueField(path: readonly PropertyKey[]) {
  const field = path.slice(1).map(String).join(".");
  return publicField(field) ? field : undefined;
}
/** The value the caller sent at `path`, to tell a missing field from a wrong one. */
function sent(input: unknown, path: readonly PropertyKey[]) {
  let value = input;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}
const issueReasons: Record<string, PublicErrorReason> = {
  invalid_type: "INVALID_TYPE",
  invalid_format: "INVALID_FORMAT",
  too_small: "BELOW_MINIMUM",
  too_big: "ABOVE_MAXIMUM",
};
/**
 * The cause of a request the transport could not read or that the contract refused (#660). An
 * unknown name comes first: a misspelled field also reads as a missing one, and naming the
 * misspelling is what fixes the request.
 */
function requestCause(
  error: unknown,
  input: unknown,
  request: Request,
  { hadBody, malformed }: { hadBody: boolean; malformed: boolean },
): Cause | null {
  if (error instanceof DuplicateParameterError) {
    const field = publicField(error.parameter) ? error.parameter : undefined;
    return { reason: "DUPLICATE_PARAMETER", ...(field ? { field } : {}) };
  }
  const issues: Issue[] =
    error instanceof Error && "issues" in error && Array.isArray(error.issues)
      ? (error.issues as Issue[])
      : [];
  const issue = issues.find((item) => item.code === "unrecognized_keys") ?? issues[0];
  // A path segment with a broken percent escape.
  if (error instanceof URIError) return { reason: "INVALID_FORMAT" };
  if (!issue) {
    // The body is not JSON in UTF-8; a declared type other than JSON is the likely cause.
    if (!malformed) return null;
    const type = request.headers.get("Content-Type");
    return {
      reason:
        type && !/^application\/([\w.+-]+\+)?json\s*(;|$)/i.test(type)
          ? "UNSUPPORTED_MEDIA_TYPE"
          : "MALFORMED_JSON",
    };
  }
  const part = issue.path[0];
  if (part === "body" && !hadBody) return { reason: "BODY_REQUIRED" };
  if (issue.code === "unrecognized_keys") {
    const field = issueField([...issue.path, issue.keys?.[0] ?? ""]);
    return {
      reason: part === "query" ? "UNKNOWN_PARAMETER" : "UNKNOWN_FIELD",
      ...(field ? { field } : {}),
    };
  }
  const field = issueField(issue.path);
  const reason =
    issue.code === "invalid_type" && sent(input, issue.path) === undefined
      ? "REQUIRED"
      : (issueReasons[issue.code] ?? "INVALID_VALUE");
  return { reason, ...(field ? { field } : {}) };
}
/** The environment header, when it is not one the contract knows (#660). */
function environmentCause(header: string | null): PublicErrorReason | null {
  if (!header) return "ENVIRONMENT_REQUIRED";
  return header === "sandbox" || header === "production" ? null : "ENVIRONMENT_UNKNOWN";
}

/**
 * A JSON route of the public API. The transport authenticates the key's shape, reads and parses
 * the body once within its limit, validates the input against the contract and hands the domain
 * the parsed request. The domain still validates authorization, scope and state in its own
 * transaction. Its structured result is checked against the contract's output and status before
 * it is serialized, and errors become the public vocabulary with the route's `notFound` wording.
 * A route may answer a raw `Response` only outside the contract (binary downloads).
 */
export function jsonRoute(
  options: { notFound: string; maxBody?: number },
  handler: (input: JsonInput) => Promise<JsonResult | Response>,
) {
  const maxBody = options.maxBody ?? MAX_JSON_BYTES;
  return observedAction(async (ctx, request): Promise<Observed> => {
    const requestId = request.headers.get("X-Request-Id")!;
    const bearer = request.headers.get("Authorization") ?? "";
    if (!apiKey.test(bearer)) return errorJson(requestId, refusal("INVALID_API_KEY"));
    const url = new URL(request.url);
    let route: ParsedRoute | null = null;
    let body: unknown = {};
    let hadBody = false;
    let malformed = false;
    let pathParams: Record<string, string> = {};
    try {
      const match = matchRoute(request.method, url.pathname);
      pathParams = match?.path ?? {};
      // Paths outside the contract (binary downloads, unknown routes) are the domain's to refuse.
      if (match) {
        if (request.method !== "GET" && request.body) {
          // A route with a tighter limit answers 413; past the 16 KiB of any route, 400.
          const bytes =
            maxBody < MAX_JSON_BYTES
              ? await readLimited(request, maxBody)
              : await readLimited(request, maxBody, "INVALID_REQUEST", "BODY_TOO_LARGE");
          hadBody = bytes.byteLength > 0;
          try {
            body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes) || "{}");
          } catch (error) {
            malformed = true;
            throw error;
          }
        }
        route = parseRequest(request.method, url, body);
      }
    } catch (error) {
      if (error instanceof ConvexError) return errorJson(requestId, publicError(error));
      const input = { path: pathParams, query: Object.fromEntries(url.searchParams), body };
      return errorJson(
        requestId,
        refusal(
          "INVALID_REQUEST",
          requestCause(error, input, request, { hadBody, malformed }) ?? {},
        ),
      );
    }
    const idempotencyKey = request.headers.get("Idempotency-Key");
    const environment = request.headers.get("X-Environment");
    let result: JsonResult | Response;
    try {
      result = await handler({
        ctx,
        request,
        url,
        requestId,
        route,
        body,
        keyHash: await hashApiKey(bearer.slice(7)),
        environment: environment ?? "",
        idempotencyKey: idempotencyKey ?? "",
      });
    } catch (error) {
      const refused = publicError(error, options.notFound);
      // The domain compares the header with the key; an absent or unknown value says why (#660).
      const reason = refused.error.code === "ENVIRONMENT_DENIED" && environmentCause(environment);
      return errorJson(requestId, reason ? refusal("ENVIRONMENT_DENIED", { reason }) : refused);
    }
    if (result instanceof Response)
      return route ? errorJson(requestId, refusal("UNAVAILABLE")) : result;
    return jsonAnswer(route, result, requestId);
  });
}

/**
 * Only an unknown or expired ticket counts as a miss. Other refusals (capacity, file checks,
 * revoked access) come from someone who held a real ticket and are not counted.
 */
async function ticketMissed(response: Response) {
  if (response.status === 404) return true;
  if (response.status !== 409) return false;
  try {
    const body: unknown = await response.clone().json();
    const error = body && typeof body === "object" && "error" in body ? body.error : null;
    return (
      !!error && typeof error === "object" && "code" in error && error.code === "UPLOAD_EXPIRED"
    );
  } catch {
    return false;
  }
}

/** A counter that is down must not change the answer of the call. */
async function noteMiss(
  ctx: ActionCtx,
  { budget, ip }: { budget: MissBudget; ip: string },
  requestId: string,
) {
  try {
    await countMiss(ctx, budget, ip);
  } catch {
    console.warn(JSON.stringify({ type: "miss_limit_unavailable", budget, requestId }));
  }
}

const ticketTransport = (transport: string | undefined) =>
  transport === "documentDownload" ||
  transport === "exportDownload" ||
  transport === "importUpload";

/** Allocate the reference before validation, and never accept a caller supplied correlation ID. */
export function observedAction(
  handler: (ctx: ActionCtx, request: Request) => Promise<Observed>,
  transport?: string,
) {
  return httpAction(async (ctx, original) => {
    const requestId = crypto.randomUUID(),
      started = Date.now();
    const headers = new Headers(original.headers);
    const proxied = Object.values(apiProxyHeaders).some((name) => headers.has(name));
    for (const name of Object.values(apiProxyHeaders)) headers.delete(name);
    headers.set("X-Request-Id", requestId);
    const request = new Request(original, { headers });
    let observed: Observed;
    // Set for a ticket or key call with a signed address: what is unknown counts against it.
    let misses: { budget: MissBudget; ip: string } | null = null;
    // The admitted API key and the signed address: `recordRequest` writes the access record
    // and the telemetry together after the route (#568, #641).
    let admittedKey: { keyId: Id<"apiKeys">; organizationId: Id<"organizations"> } | null = null;
    let clientIp: string | null = null;
    let unexpected: string | null = null;
    try {
      // Calls through the public REST address carry the client IP signed by the Worker.
      // An installation refuses direct calls; elsewhere they stay accepted without a record.
      // A forged or stale signature is always refused.
      let ip: string | null = null;
      const { accounts, installation, siteUrl } = requirePlatformEnvironment();
      if (proxied || installation) {
        ip = proxied && accounts.proxy ? await verifyApiRequest(original, accounts.secret) : null;
        if (!ip) return errorJson(requestId, refusal("INVALID_REQUEST"));
      }
      const bearer = request.headers.get("Authorization") ?? "";
      // An address that keeps presenting unknown tickets or keys waits before any lookup, valid
      // ones included: telling them apart is the lookup being saved. Only the installation has a
      // trusted address; elsewhere direct calls carry none and stay unlimited here. Preflights
      // carry neither.
      const budget: MissBudget | null = ticketTransport(transport)
        ? "ticket-miss"
        : !transport && apiKey.test(bearer)
          ? "key-miss"
          : null;
      if (ip && budget && request.method !== "OPTIONS") {
        const wait = await missWait(ctx, budget, ip);
        if (wait > 0) {
          // Refused before the shared log below: keep the refusals of this abuse visible.
          console.info(
            JSON.stringify({
              type: "http",
              requestId,
              route: transport ?? "api-key",
              status: 429,
              durationMs: Date.now() - started,
            }),
          );
          const origin = request.headers.get("Origin");
          return errorJson(requestId, refusal("RATE_LIMITED"), {
            "Retry-After": String(wait),
            ...(origin && origin === siteUrl
              ? {
                  "Access-Control-Allow-Origin": origin,
                  Vary: "Origin",
                  "Access-Control-Expose-Headers": "Retry-After, X-Request-Id",
                }
              : {}),
          });
        }
        misses = { budget, ip };
      }
      clientIp = ip;
      let actor: string | undefined;
      // Admission precedes parsing, domain IO and per-request telemetry.
      const downloadToken = request.headers.get("X-Download-Token") ?? "";
      let retryAfter = 0;
      if (!transport && apiKey.test(bearer)) {
        const admission = await ctx.runQuery(internal.usage.restAdmissionScope, {
          keyHash: await hashApiKey(bearer.slice(7)),
        });
        if (admission === "unknown" && misses) await noteMiss(ctx, misses, requestId);
        // A cached admission may outlive the key: the clock here decides the expiry.
        if (typeof admission === "string" || admission.expiresAt <= Date.now())
          return errorJson(requestId, refusal("INVALID_API_KEY"));
        actor = admission.actor;
        admittedKey = { keyId: admission.keyId, organizationId: admission.organizationId };
        if (request.method === "GET" && admission.chargeReads)
          await ctx.runMutation(internal.usage.chargeRestRead, {
            organizationId: admission.organizationId,
            requestId,
            route: routeName(request),
          });
        retryAfter = await admitRestRequest(
          ctx,
          admission.organizationId,
          admission.actor,
          requestId,
        );
      } else if (
        request.method === "GET" &&
        downloadToken.length === 72 &&
        (transport === "documentDownload" || transport === "exportDownload")
      ) {
        const admission = await ctx.runQuery(internal.usage.downloadAdmissionScope, {
          tokenHash: await hashApiKey(downloadToken),
          kind: transport,
          now: Date.now(),
        });
        if (admission) {
          actor = admission.actor;
          retryAfter = await admitRestRequest(
            ctx,
            admission.organizationId,
            admission.actor,
            requestId,
          );
        }
      }
      // A ticket or a rate-limited call records its access here; an admitted key, with its
      // telemetry after the route.
      if (ip && actor && (!admittedKey || retryAfter > 0))
        try {
          await ctx.runMutation(internal.accessRecords.recordActor, { actor, ip });
        } catch {
          console.warn(JSON.stringify({ type: "access_record_unavailable", requestId }));
        }
      if (retryAfter > 0) {
        const origin = request.headers.get("Origin");
        return errorJson(requestId, refusal("RATE_LIMITED"), {
          "Retry-After": String(retryAfter),
          ...(origin && origin === siteUrl
            ? {
                "Access-Control-Allow-Origin": origin,
                Vary: "Origin",
                "Access-Control-Expose-Headers": "Retry-After, X-Request-Id",
              }
            : {}),
        });
      }
      observed = await handler(ctx, request);
    } catch (error) {
      observed = errorJson(requestId, publicError(error));
      // A ConvexError is an answer of the domain; anything else is unexpected and reaches the
      // operator (#665) with the route name only, never the message.
      if (!(error instanceof ConvexError))
        unexpected = error instanceof Error ? error.name : "Error";
    }
    const { response, operationId, eventId }: { response: Response } & References =
      observed instanceof Response ? { response: observed } : observed;
    let route = transport ?? "unmatched";
    try {
      route = transport ?? matchRoute(request.method, new URL(request.url).pathname)?.name ?? route;
    } catch {
      /* Do not copy paths or parser errors into logs. */
    }
    if (misses?.budget === "ticket-miss" && (await ticketMissed(response)))
      await noteMiss(ctx, misses, requestId);
    if (unexpected)
      await recordPlatformError(
        ctx,
        {
          source: "convex",
          kind: unexpected,
          where: `rest:${route}`,
          sha: buildSha ?? undefined,
        },
        "server",
      );
    const durationMs = Date.now() - started;
    console.info(
      JSON.stringify({ type: "http", requestId, route, status: response.status, durationMs }),
    );
    if (admittedKey) {
      try {
        await ctx.runMutation(internal.observability.recordRequest, {
          ...admittedKey,
          ...(clientIp ? { ip: clientIp } : {}),
          requestId,
          route,
          status: response.status,
          durationMs,
          read: request.method === "GET",
          ...(operationId ? { operationId } : {}),
          ...(eventId ? { eventId } : {}),
        });
      } catch {
        // A telemetry failure must not turn a committed command into an apparent failure.
        console.warn(JSON.stringify({ type: "telemetry_unavailable", requestId, route }));
        // The access record went down with it: a read total that kept conflicting (#641) must
        // not cost the Marco Civil record, so it is written again on its own.
        if (clientIp)
          try {
            await ctx.runMutation(internal.accessRecords.recordActor, {
              actor: `key:${admittedKey.keyId}`,
              ip: clientIp,
            });
          } catch {
            console.warn(JSON.stringify({ type: "access_record_unavailable", requestId }));
          }
      }
    }
    response.headers.set("X-Request-Id", requestId);
    return response;
  });
}
