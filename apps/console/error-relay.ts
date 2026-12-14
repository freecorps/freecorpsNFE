import { boundedAuthBody, clientIp, signAuthRequest } from "../../platform/auth-transport";
import { parseErrorReport, type ErrorReport } from "../../platform/error-report";

/**
 * Relé dos erros inesperados (#665). O console manda o relato a `/api/errors` do próprio
 * endereço; o Worker confere origem e tamanho, saneia (`parseErrorReport`), assina o corpo exato
 * com o segredo do proxy, como a autenticação, e entrega a `/errors` do backend depois de
 * responder. O Worker relata do mesmo jeito uma exceção própria (`reportWorkerError`). Nada do
 * pedido original segue: nem cookie, nem cabeçalho, nem endereço; o IP assinado só limita
 * quantos relatos um cliente faz por minuto no backend, que não o guarda.
 */
export const ERROR_PATH = "/api/errors";
const BODY_LIMIT = 4_096;
const TIMEOUT_MS = 10_000;

export type RelayTarget = { site: string; consoleOrigin: string; secret: string | undefined };
type WaitUntil = (promise: Promise<unknown>) => void;

export async function relayClientError(
  request: Request & { cf?: unknown },
  target: RelayTarget,
  waitUntil: WaitUntil,
) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const origin = request.headers.get("origin");
  if (
    new URL(request.url).origin !== target.consoleOrigin ||
    origin !== target.consoleOrigin ||
    request.headers.get("sec-fetch-site") === "cross-site"
  )
    return new Response(null, { status: 403 });
  const ip = clientIp(request.headers.get("cf-connecting-ip"));
  if (!request.cf || !ip) return new Response(null, { status: 503 });
  if (Number(request.headers.get("content-length") ?? 0) > BODY_LIMIT)
    return new Response(null, { status: 413 });
  // Lê no máximo 32 KiB; um cliente que aborta o envio é recusa dele, não defeito do Worker.
  let bytes: Uint8Array;
  try {
    bytes = await boundedAuthBody(request);
  } catch {
    return new Response(null, { status: 413 });
  }
  if (bytes.byteLength > BODY_LIMIT) return new Response(null, { status: 413 });
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return new Response(null, { status: 400 });
  }
  // O navegador relata o próprio erro e o erro do backend que ele viu; "worker" é só do Worker.
  const report = parseErrorReport(input, ["console", "convex"]);
  if (!report) return new Response(null, { status: 400 });
  waitUntil(forward(report, ip, target));
  return new Response(null, { status: 204 });
}

/** O relato de uma exceção do próprio Worker, com a parte que falhou (`api`, `auth`, `asset`). */
/** Relatos do Worker já feitos neste isolate, com a hora: o mesmo erro sai uma vez por minuto. */
const recentWorkerErrors = new Map<string, number>();

export function reportWorkerError(
  error: unknown,
  where: string,
  request: Request,
  target: RelayTarget,
  waitUntil: WaitUntil,
) {
  const report = parseErrorReport({
    source: "worker",
    kind: error instanceof Error ? error.name : "Error",
    where: `worker:${where}`,
    message: error instanceof Error ? error.message : "",
  });
  if (!report) return;
  // Uma falha sistemática (toda requisição) não vira um relato por requisição.
  const key = [report.where, report.kind, report.message].join("|");
  const now = Date.now();
  if (now - (recentWorkerErrors.get(key) ?? -Infinity) < 60_000) return;
  if (recentWorkerErrors.size > 100) recentWorkerErrors.clear();
  recentWorkerErrors.set(key, now);
  const ip = clientIp(request.headers.get("cf-connecting-ip")) ?? "127.0.0.1";
  waitUntil(forward(report, ip, target));
}

/** Entrega assinada; uma falha aqui só se perde, sem repetir nem afetar a resposta já dada. */
async function forward(report: ErrorReport, ip: string, target: RelayTarget) {
  if (!target.secret || !/^[a-f0-9]{64}$/.test(target.secret)) return;
  try {
    const body = new TextEncoder().encode(JSON.stringify(report));
    const request = new Request(`${target.site}/errors`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      redirect: "manual",
    });
    for (const [name, value] of Object.entries(
      await signAuthRequest(request, body, ip, target.secret),
    ))
      request.headers.set(name, value);
    await fetch(request, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "manual" });
  } catch {
    /* O alerta é o melhor esforço: o monitor externo cobre o backend fora do ar. */
  }
}
