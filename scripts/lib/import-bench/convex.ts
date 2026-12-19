import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cpus } from "node:os";
import { startBackendForSetup, stopWorktreeBackends } from "../worktree/convex-local.mjs";
import { localUrls } from "../worktree/deployment.mjs";
import { stopWorktreeNodeExecutors } from "../worktree/exec.mjs";
import { stopRecordedProcesses } from "../worktree/process-identity.mjs";
import type { worktreePaths } from "../worktree/paths.mjs";
import type { LoadId, Variant } from "./protocol";
import {
  committed,
  completions,
  end,
  isBackground,
  trace,
  type LogEntry,
  type Trace,
} from "./trace";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
/** Silêncio do app que encerra uma carga: projeção, blob e webhook terminam depois do lote. */
const QUIET_MS = 1_000;
const TIMEOUT_MS = 180_000;

type FileResult = {
  /** Ticket e envio dos bytes. */
  uploadMs: number;
  confirmMs: number;
  /** Da operação aceita ao começo da primeira tentativa. */
  queueMs: number;
  /** Da confirmação enviada ao fim da transação que publica a nota. */
  availableMs: number;
  attempts: number;
  state: string;
  code: string;
};
export type LoadResult = {
  load: LoadId;
  variant: Variant;
  startedAt: string;
  reserveMs: number;
  /** Do pedido do lote até a transação que o conclui (`import.completed`). */
  batchMs: number;
  /** Até projeção, blob do conteúdo e fila de webhook terminarem. */
  settledMs: number;
  files: FileResult[];
  trace: Omit<Trace, "lastEnd">;
  cpuMs: { backend: number; executor: number } | null;
  /** Ocupação da máquina por outros processos, em % de todos os núcleos. */
  otherCpuPct: number | null;
};
export type Reprojection = { load: LoadId; ms: number[]; spans: Trace["spans"] };
type Document = { _id: string; projectionGeneration: number };
type Processes = Record<"backend" | "executor", { cpuMs: number; peakMiB: number }>;

/** CPU acumulada e pico de memória do backend e do executor Node dele. Só há leitor no Windows. */
function sampleProcesses(port: number): Processes | null {
  if (process.platform !== "win32") return null;
  const script = `
    $b = Get-CimInstance Win32_Process -Filter "Name='convex-local-backend.exe'" | Where-Object { $_.CommandLine -match '--port ${port}\\b' } | Select-Object -First 1
    $n = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $b -and $_.ParentProcessId -eq $b.ProcessId } | Select-Object -First 1
    foreach ($p in $b, $n) { "$([long]($p.KernelModeTime + $p.UserModeTime)) $([long]$p.PeakWorkingSetSize)" }`;
  const { stdout } = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 20_000 },
  );
  // CPU em centenas de nanossegundos; pico em KiB.
  const rows = stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(" ").map(Number));
  assert.ok(rows.length === 2 && rows[0]![1], "Não li o processo do backend local");
  const read = ([cpu, peak]: number[]) => ({ cpuMs: cpu! / 10_000, peakMiB: peak! / 1024 });
  return { backend: read(rows[0]!), executor: read(rows[1]!) };
}
function machineCpu() {
  const times = cpus().map((cpu) => cpu.times);
  const all = times.reduce((ms, t) => ms + t.user + t.nice + t.sys + t.idle + t.irq, 0);
  return { all, busy: all - times.reduce((ms, t) => ms + t.idle, 0) };
}

/** Um backend local próprio da medição, com o stream de logs aberto. */
export async function startConvex(
  paths: ReturnType<typeof worktreePaths>,
  ports: { cloud: number; site: number },
) {
  const { config, processRecord } = await startBackendForSetup(paths, ports);
  const urls = localUrls(config);
  const admin = { Authorization: `Convex ${config.adminKey}` };
  const entries: LogEntry[] = [];
  let streaming = true,
    streamError: string | null = null;
  const stream = (async () => {
    let cursor = Date.now();
    while (streaming) {
      let response;
      try {
        response = await fetch(`${urls.cloud}/api/stream_function_logs?cursor=${cursor}`, {
          headers: admin,
          signal: AbortSignal.timeout(2_000),
        });
      } catch {
        continue; // A espera longa terminou sem entradas.
      }
      if (!response.ok) {
        streamError = `stream_function_logs: ${response.status}`;
        return;
      }
      const body = (await response.json()) as { entries?: LogEntry[]; newCursor?: number };
      entries.push(...(body.entries ?? []));
      cursor = body.newCursor ?? cursor;
    }
  })();

  async function call<T>(kind: string, path: string, args: object): Promise<T> {
    const response = await fetch(`${urls.cloud}/api/${kind}`, {
      method: "POST",
      headers: { ...admin, "Content-Type": "application/json" },
      body: JSON.stringify({ path, args, format: "json" }),
      signal: AbortSignal.timeout(60_000),
    });
    const result = (await response.json()) as { status: string; value: T; errorMessage?: string };
    assert.equal(result.status, "success", `${path}: ${result.errorMessage ?? response.status}`);
    return result.value;
  }

  /** Organização nova, com chave, empresa emitente das notas e um destino de webhook. */
  async function scope(cnpj: string) {
    const secret = `fnfe_${randomBytes(32).toString("base64url")}`;
    const { companyId } = await call<{ companyId: string }>(
      "mutation",
      "testing/operationProof:prepare",
      // `importProof:issuer` só aceita a organização com este prefixo.
      { keyHash: hash(secret), suffix: `import652-${randomUUID()}` },
    );
    await call("mutation", "testing/importProof:issuer", { companyId, cnpj });
    async function api<T>(path: string, body?: object, method = "POST"): Promise<T> {
      const response = await fetch(`${urls.site}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-Environment": "sandbox",
          "Idempotency-Key": randomUUID(),
          "Content-Type": "application/json",
        },
        ...(method === "POST" && { body: JSON.stringify(body ?? {}) }),
      });
      const result = (await response.json()) as { data: T; error?: { code: string } };
      assert.ok(response.ok, `${method} ${path}: ${result.error?.code ?? response.status}`);
      return result.data;
    }
    // WEBHOOK_MODE fica em `disabled`: o evento entra na fila e a entrega para antes da rede.
    const { endpoint } = await api<{ endpoint: { id: string } }>("/v1/webhook-endpoints", {
      companyId,
      name: "Destino da medição",
      url: "https://bench.invalid/hook",
      // Os eventos de documento pedem `documents:read`, que a chave da prova não tem.
      events: ["import.completed"],
    });
    return { companyId, endpointId: endpoint.id, api };
  }

  /** Espera `done` e depois o silêncio do app; devolve as execuções desde `from`. */
  async function settle(from: number, done: (counts: Trace["counts"]) => boolean) {
    const deadline = Date.now() + TIMEOUT_MS;
    let seen = 0,
      quietSince = Date.now();
    for (;;) {
      assert.equal(streamError, null, streamError ?? "");
      const window = completions(entries, from);
      const work = window.filter((entry) => !isBackground(entry)).length;
      if (work !== seen) {
        seen = work;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= QUIET_MS && done(trace(window).counts)) return window;
      assert.ok(Date.now() < deadline, "A carga não terminou no prazo.");
      await delay(100);
    }
  }

  async function assertProjected(documentId: string) {
    const { state } = await call<{ state: string }>("query", "testing/documentProof:projection", {
      documentId,
    });
    assert.equal(state, "ready", "Projeção não concluída");
  }

  async function importLoad(
    target: Awaited<ReturnType<typeof scope>>,
    load: LoadId,
    variant: Variant,
    notes: readonly Buffer[],
  ): Promise<{ result: LoadResult; documents: Document[] }> {
    const specs = notes.map((bytes, i) => ({
      name: `nota-${i}.xml`,
      size: bytes.length,
      sha256: hash(bytes),
    }));
    entries.length = 0;
    const before = sampleProcesses(ports.cloud),
      machineBefore = machineCpu();
    const from = Date.now();
    const batch = await target.api<{ importId: string; fileIds: string[] }>("/v1/imports", {
      companyId: target.companyId,
      files: specs,
    });
    const reserveMs = Date.now() - from;
    const sent: { uploadMs: number; confirmMs: number; confirmedAt: number }[] = [];
    // Como um cliente comum: um arquivo depois do outro, enquanto os confirmados processam.
    for (const [i, bytes] of notes.entries()) {
      const path = `/v1/imports/${batch.importId}/files/${batch.fileIds[i]}`;
      const uploading = performance.now();
      const ticket = await target.api<{ token: string }>(`${path}/upload`);
      const upload = await fetch(`${urls.site}/v1/import-upload`, {
        method: "POST",
        headers: { "X-Upload-Token": ticket.token },
        body: new Uint8Array(bytes),
      });
      assert.equal(upload.status, 200, "Upload recusado");
      await upload.arrayBuffer();
      const confirmedAt = Date.now(),
        confirming = performance.now();
      await target.api(`${path}/confirm`);
      sent.push({
        uploadMs: confirming - uploading,
        confirmMs: performance.now() - confirming,
        confirmedAt,
      });
    }
    const window = await settle(
      from,
      (counts) =>
        [
          "operationWorker:run",
          "documentProjectionWorker:rebuild",
          "importProcessing:storeContent",
        ].every((id) => (counts[id] ?? 0) >= notes.length) &&
        (counts["webhookDelivery:claim"] ?? 0) >= 1,
    );
    const after = sampleProcesses(ports.cloud),
      machineAfter = machineCpu();

    // Daqui em diante, fora da janela medida.
    const { lastEnd, ...spans } = trace(window);
    const completed = committed(window, "imports:complete", "import.completed", batch.importId);
    assert.ok(completed, "O lote não foi concluído.");
    // A entrega tem de ser a do evento deste lote, não a de outra rodada.
    const { items: deliveries } = await target.api<{
      items: { eventId: string; code: string | null }[];
    }>(`/v1/webhook-deliveries?endpointId=${target.endpointId}`, undefined, "GET");
    assert.ok(
      deliveries.some(
        ({ eventId, code }) =>
          code === "DELIVERY_DISABLED" &&
          completed.logLines.some((line) => line.includes(`"eventId":"${eventId}"`)),
      ),
      "O webhook do lote não chegou à entrega.",
    );
    const files: FileResult[] = [],
      documents: Document[] = [];
    for (const [i, fileId] of batch.fileIds.entries()) {
      const { document, versions } = JSON.parse(
        await call<string>("query", "testing/importProof:inspect", { fileId }),
      ) as {
        document: Document | null;
        versions: { operationId: string; contentVerifiedAt?: number; code: string }[];
      };
      const version = versions[0];
      assert.ok(document && version, "O arquivo não publicou documento.");
      // Worker que termina não prova efeito: a projeção pode ficar indisponível e o conteúdo, inline.
      assert.ok(version.contentVerifiedAt, "O conteúdo não foi gravado e relido.");
      await assertProjected(document._id);
      const published = committed(
        window,
        "operations:publish",
        "operation.succeeded",
        version.operationId,
      );
      assert.ok(published, "A publicação não aparece no log.");
      const { operation, attempts } = await call<{
        operation: { state: string; createdAt: number };
        attempts: { startedAt: number }[];
      }>("query", "testing/operationProof:inspect", { operationId: version.operationId });
      documents.push(document);
      const { confirmedAt, ...http } = sent[i]!;
      files.push({
        ...http,
        queueMs: attempts[0]!.startedAt - operation.createdAt,
        availableMs: end(published) - confirmedAt,
        attempts: attempts.length,
        state: operation.state,
        code: version.code,
      });
    }
    // Uma carga que falha depressa não é ganho: o resultado faz parte da medição.
    const code = variant === "unique" ? "IMPORTED" : "DUPLICATE";
    for (const file of files) assert.deepEqual([file.state, file.code], ["succeeded", code]);
    const errors = [...new Set(window.flatMap((entry) => entry.error ?? []))].join(" | ");
    assert.ok(!errors, `Erro em ${Object.keys(spans.errors).join(", ")}: ${errors}`);
    const cpuMs =
      before && after
        ? {
            backend: after.backend.cpuMs - before.backend.cpuMs,
            executor: after.executor.cpuMs - before.executor.cpuMs,
          }
        : null;
    const busy = machineAfter.busy - machineBefore.busy,
      all = machineAfter.all - machineBefore.all;
    return {
      documents,
      result: {
        load,
        variant,
        startedAt: new Date(from).toISOString(),
        reserveMs,
        batchMs: end(completed) - from,
        settledMs: lastEnd - from,
        files,
        trace: spans,
        cpuMs,
        otherCpuPct: cpuMs && Math.max(0, ((busy - cpuMs.backend - cpuMs.executor) / all) * 100),
      },
    };
  }

  /** Reprojeção a partir dos originais, um documento por vez, como a pedida pelo painel. */
  async function reproject(load: LoadId, documents: readonly Document[]): Promise<Reprojection> {
    entries.length = 0;
    const from = Date.now(),
      ms: number[] = [];
    for (const { _id: documentId, projectionGeneration: generation } of documents) {
      const at = performance.now();
      await call("action", "documentProjectionWorker:rebuild", {
        documentId,
        generation,
        originals: true,
      });
      ms.push(performance.now() - at);
    }
    const window = await settle(
      from,
      (counts) => (counts["documentProjectionWorker:rebuild"] ?? 0) >= documents.length,
    );
    for (const { _id } of documents) await assertProjected(_id);
    return { load, ms, spans: trace(window).spans };
  }

  return {
    scope,
    importLoad,
    reproject,
    processes: () => sampleProcesses(ports.cloud),
    async stop() {
      streaming = false;
      await stream;
      await stopRecordedProcesses(processRecord);
      await stopWorktreeBackends(paths);
      stopWorktreeNodeExecutors(paths.nodeExecutable);
    },
  };
}
