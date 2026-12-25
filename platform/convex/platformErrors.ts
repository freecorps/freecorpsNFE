import { RateLimiter } from "@freecorps/convex-rate-limiter";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  httpAction,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { requirePlatformEnvironment } from "./environment";
import { deliverMail } from "./lib/accountMail";
import { captureAlertDestination } from "./lib/captureSupervision";
import { DAY } from "./lib/operationalAudit";
import { boundedAuthBody, digest, ipBucket, verifyAuthRequest } from "../auth-transport";
import { parseErrorReport, type ErrorReport } from "../error-report";
import { recordPlatformError } from "./lib/platformErrorReport";

/**
 * Unexpected errors reach the operator without anyone opening a panel (#665). The console and
 * the Worker post to the Worker's `/api/errors`, which signs and relays here (`/errors`); the REST
 * wrapper records its own unexpected exceptions directly (`recordPlatformError`). Each distinct
 * error (`errorFingerprintInput`, plus the `occasion` its caller gives) is one row and one e-mail to the operation's addresses
 * (`FNFE_CAPTURE_ALERT_EMAIL`, the same as the capture alerts); it e-mails again when it comes
 * back after a day of silence, or on its next occurrence when the last one could not be sent
 * (hourly ceiling, no address). Runbook: docs/operacao/monitoramento.md.
 */
export const RUNBOOK = "docs/operacao/monitoramento.md#erro-inesperado";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A row leaves this long after its last occurrence. */
export const RETENTION = 30 * DAY;
/** An error that comes back after this long without occurrences e-mails again. */
export const REALERT_AFTER = DAY;
/**
 * Distinct errors accepted per hour, per channel: beyond, only the log line. The browser's
 * reports are unauthenticated and anyone can fill its ceilings; the server's keep their own.
 */
export const NEW_HOURLY_LIMIT = 50;
/** Error e-mails handed over per hour, per channel. */
export const MAIL_HOURLY_LIMIT = 10;
/** Reports a client address may relay per minute. */
const CLIENT_MINUTE_LIMIT = 10;
const BODY_LIMIT = 4_096;

const source = v.union(v.literal("console"), v.literal("worker"), v.literal("convex"));
const report = v.object({
  source,
  kind: v.string(),
  where: v.string(),
  message: v.optional(v.string()),
  frame: v.optional(v.string()),
  sha: v.optional(v.string()),
});
const channel = v.union(v.literal("browser"), v.literal("server"));
type Channel = "browser" | "server";
const delivery = v.union(v.literal("sent"), v.literal("failed"), v.literal("uncertain"));
const limiter = new RateLimiter(components.rateLimiter);

/**
 * Records one occurrence. The caller already sanitized the report; this saneia again, since the
 * fingerprint and the e-mail come from what is stored. An occurrence less than a minute after the
 * last one is not written, so a loop of the same error does not contend on its row.
 */
export const record = internalMutation({
  args: { report, channel, fingerprint: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const clean = parseErrorReport(args.report);
    if (!clean || !/^[a-f0-9]{64}$/.test(args.fingerprint)) return null;
    const now = Date.now();
    const line = {
      type: "platform_error",
      source: clean.source,
      channel: args.channel,
      kind: clean.kind,
      where: clean.where,
      fingerprint: args.fingerprint.slice(0, 12),
    };
    const row = await ctx.db
      .query("platformErrors")
      .withIndex("by_fingerprint", (q) => q.eq("fingerprint", args.fingerprint))
      .unique();
    if (row) {
      if (now - row.lastAt < MINUTE) return null;
      const returned = now - row.lastAt >= REALERT_AFTER;
      await ctx.db.patch("platformErrors", row._id, {
        count: row.count + 1,
        lastAt: now,
        ...(clean.sha ? { sha: clean.sha } : {}),
        ...(clean.frame ? { frame: clean.frame } : {}),
      });
      console.warn(JSON.stringify({ ...line, repeated: true, returned }));
      // An error whose e-mail did not go (ceiling of the hour, no address, a refusal of the
      // provider, a delivery that never ran) tries again on its next occurrence: one that never
      // stops would otherwise never complete a day of silence. `uncertain` may have arrived.
      const undelivered =
        row.delivery === "suppressed" ||
        row.delivery === "unconfigured" ||
        row.delivery === "failed" ||
        (row.delivery === "pending" && now - (row.alertedAt ?? 0) >= HOUR);
      if (returned || undelivered) await alert(ctx, row._id, args.channel, now);
      return null;
    }
    const recent = await ctx.db
      .query("platformErrors")
      .withIndex("by_channel_and_firstAt", (q) =>
        q.eq("channel", args.channel).gt("firstAt", now - HOUR),
      )
      .take(NEW_HOURLY_LIMIT);
    if (recent.length >= NEW_HOURLY_LIMIT) {
      console.warn(JSON.stringify({ ...line, dropped: true }));
      return null;
    }
    const errorId = await ctx.db.insert("platformErrors", {
      fingerprint: args.fingerprint,
      channel: args.channel,
      ...clean,
      count: 1,
      firstAt: now,
      lastAt: now,
      delivery: "pending",
    });
    console.warn(JSON.stringify(line));
    await alert(ctx, errorId, args.channel, now);
    await ctx.scheduler.runAfter(RETENTION, internal.platformErrors.expire, { errorId });
    return null;
  },
});

/** Hands the error to `deliver`, within the hourly ceiling, or says why it was not sent. */
async function alert(
  ctx: MutationCtx,
  errorId: Id<"platformErrors">,
  channel: Channel,
  now: number,
) {
  if (!captureAlertDestination()) {
    await ctx.db.patch("platformErrors", errorId, { delivery: "unconfigured" });
    return;
  }
  const sent = await ctx.db
    .query("platformErrors")
    .withIndex("by_channel_and_alertedAt", (q) =>
      q.eq("channel", channel).gt("alertedAt", now - HOUR),
    )
    .take(MAIL_HOURLY_LIMIT);
  if (sent.length >= MAIL_HOURLY_LIMIT) {
    await ctx.db.patch("platformErrors", errorId, { delivery: "suppressed" });
    return;
  }
  await ctx.db.patch("platformErrors", errorId, { delivery: "pending", alertedAt: now });
  await ctx.scheduler.runAfter(0, internal.platformErrors.deliver, { errorId, alertedAt: now });
}

/** Deletes a row 30 days after its last occurrence, or waits for that day. */
export const expire = internalMutation({
  args: { errorId: v.id("platformErrors") },
  returns: v.null(),
  handler: async (ctx, { errorId }) => {
    const row = await ctx.db.get("platformErrors", errorId);
    if (!row) return null;
    const due = row.lastAt + RETENTION;
    if (due > Date.now()) {
      await ctx.scheduler.runAt(due, internal.platformErrors.expire, { errorId });
      return null;
    }
    await ctx.db.delete("platformErrors", errorId);
    return null;
  },
});

export const pendingMail = internalQuery({
  args: { errorId: v.id("platformErrors"), alertedAt: v.number() },
  returns: v.union(
    v.null(),
    v.object({ ...report.fields, channel, count: v.number(), firstAt: v.number() }),
  ),
  handler: async (ctx, { errorId, alertedAt }) => {
    const row = await ctx.db.get("platformErrors", errorId);
    if (!row || row.alertedAt !== alertedAt || row.delivery !== "pending") return null;
    const { source, channel, kind, where, message, frame, sha, count, firstAt } = row;
    return { source, channel, kind, where, message, frame, sha, count, firstAt };
  },
});

export const finishMail = internalMutation({
  args: { errorId: v.id("platformErrors"), alertedAt: v.number(), delivery },
  returns: v.null(),
  handler: async (ctx, { errorId, alertedAt, delivery }) => {
    const row = await ctx.db.get("platformErrors", errorId);
    if (row?.alertedAt === alertedAt && row.delivery === "pending")
      await ctx.db.patch("platformErrors", errorId, { delivery });
    return null;
  },
});

/** The e-mail of one error: what and where, with the runbook; nothing of a customer. */
export function errorMail(
  error: Pick<
    Doc<"platformErrors">,
    "source" | "channel" | "kind" | "where" | "count" | "firstAt"
  > &
    Partial<Pick<Doc<"platformErrors">, "message" | "frame" | "sha">>,
) {
  const origin = { console: "console", worker: "Worker", convex: "backend" }[error.source];
  return {
    // A browser report is unauthenticated: the subject says so before anything it chose.
    subject: `[Freecorps NF-e]${error.channel === "browser" ? " [navegador]" : ""} Erro inesperado no ${origin}: ${error.kind} em ${error.where}`,
    text: [
      `Um erro inesperado aconteceu no ${origin}.`,
      "",
      `Tipo: ${error.kind}`,
      `Onde: ${error.where}`,
      // A browser report is unauthenticated: anyone can send one through the Worker.
      `Relatado por: ${error.channel === "browser" ? "navegador, sem autenticação" : "servidor"}`,
      ...(error.message ? [`Mensagem (sem dados): ${error.message}`] : []),
      ...(error.frame ? [`Quadro do bundle: ${error.frame}`] : []),
      `Revisão: ${error.sha ?? "desconhecida"}`,
      `Primeira vez: ${new Date(error.firstAt).toISOString()}`,
      `Ocorrências até agora: ${error.count}`,
      "",
      `O que fazer: ${RUNBOOK}`,
    ].join("\n"),
  };
}

/**
 * Sends one error's e-mail once. A timeout or an unreadable answer is `uncertain` and is not
 * sent again: the provider may have accepted it. The log line carries the delivery, never the
 * addresses.
 */
export const deliver = internalAction({
  args: { errorId: v.id("platformErrors"), alertedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { errorId, alertedAt }) => {
    const error: (ErrorReport & { channel: Channel; count: number; firstAt: number }) | null =
      await ctx.runQuery(internal.platformErrors.pendingMail, { errorId, alertedAt });
    if (!error) return null;
    const destination = captureAlertDestination();
    let result: "sent" | "failed" | "uncertain" = "failed";
    if (destination) {
      const { subject, text } = errorMail(error);
      try {
        result = await deliverMail(
          destination.service,
          {
            from: destination.from,
            name: "Freecorps Fiscal · Operação",
            to: destination.to,
            subject,
            text,
            idempotencyKey: `platform-error/${errorId}/${alertedAt}`,
          },
          { timeoutMs: 15_000, retries: 0 },
        );
      } catch {
        result = "uncertain";
      }
    }
    if (result !== "sent")
      console.warn(JSON.stringify({ type: "platform_error_delivery", delivery: result }));
    await ctx.runMutation(internal.platformErrors.finishMail, {
      errorId,
      alertedAt,
      delivery: result,
    });
    return null;
  },
});

/**
 * `/errors`: the reports the Worker relays, signed with the proxy secret over the exact body
 * (`signAuthRequest`). Only an installation with the signed proxy accepts them; anything else,
 * a forged or stale signature included, is refused without reading further. The signed client
 * address only limits how many reports it relays a minute; it is not stored. The Worker relays
 * the browser's reports (`console`, `convex`) and its own (`worker`), so the source says the
 * channel: the relay refuses `worker` from a browser.
 */
// freecorps-access: assinatura — relato do Worker, assinado com o segredo do proxy; sem dado de organização
export const errorReportRoute = httpAction(async (ctx, request) => {
  const { accounts } = requirePlatformEnvironment();
  if (!accounts.proxy) return new Response(null, { status: 404 });
  // The route is public on the deployment's address: read at most 32 KiB, never the whole body.
  let body: Uint8Array;
  try {
    body = await boundedAuthBody(request);
  } catch {
    return new Response(null, { status: 413 });
  }
  if (body.byteLength > BODY_LIMIT) return new Response(null, { status: 413 });
  const ip = await verifyAuthRequest(request, body, accounts.secret);
  if (!ip) return new Response(null, { status: 403 });
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return new Response(null, { status: 400 });
  }
  const clean = parseErrorReport(input);
  if (!clean) return new Response(null, { status: 400 });
  // The Worker's own reports have their own bucket: a browser flood does not silence them.
  const allowed = await limiter.limit(ctx, "platform-error", {
    key: await digest(`${clean.source === "worker" ? "worker" : "browser"}|${ipBucket(ip)}`),
    config: {
      kind: "fixed window",
      rate: CLIENT_MINUTE_LIMIT,
      capacity: CLIENT_MINUTE_LIMIT,
      period: MINUTE,
      start: 0,
    },
  });
  if (!allowed.ok) return new Response(null, { status: 429 });
  await recordPlatformError(ctx, clean, clean.source === "worker" ? "server" : "browser");
  return new Response(null, { status: 204 });
});
