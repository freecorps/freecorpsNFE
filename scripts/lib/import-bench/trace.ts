/**
 * Etapas da importação lidas do stream de logs do Convex local (#924), sem instrumentar o
 * backend: cada execução traz início, duração e a execução que a chamou. O que uma action faz
 * entre duas chamadas (reler o original, processar, gravar um blob) é o intervalo entre elas.
 */
export type LogEntry = {
  kind: string;
  identifier: string;
  componentPath: string | null;
  executionId: string;
  parentExecutionId: string | null;
  /** Segundos desde a época. */
  executionTimestamp: number;
  /** Segundos. */
  executionTime: number;
  error: string | null;
  occInfo: unknown;
  logLines: string[];
};
export type Trace = {
  /** Duração de cada etapa, em ms. */
  spans: Record<string, number[]>;
  /** Execuções com erro definitivo, por função. */
  errors: Record<string, number>;
  /** Transações repetidas por conflito otimista, por função. */
  conflicts: Record<string, number>;
  /** Execuções terminadas, por função, sem as repetidas por conflito. */
  counts: Record<string, number>;
  /** Fim da última execução da carga, em ms desde a época. */
  lastEnd: number;
};

/**
 * O que roda fora da carga: os laços dos componentes, acordados depois do trabalho, e os vigias
 * que cada operação e entrega agenda para 1 a 2 minutos depois, que caem sobre outra rodada.
 */
const BACKGROUND = new Set(["loop:loop", "operations:recoverOne", "webhookDelivery:recover"]);
export const isBackground = (entry: LogEntry) => BACKGROUND.has(entry.identifier);
const start = (entry: LogEntry) => entry.executionTimestamp * 1000;
export const end = (entry: LogEntry) => start(entry) + entry.executionTime * 1000;

export const completions = (entries: readonly LogEntry[], from: number) =>
  entries.filter((entry) => entry.kind === "Completion" && start(entry) >= from);

/** A transação confirmada de `identifier` que registrou `action` sobre `target` no log do app. */
export const committed = (
  window: readonly LogEntry[],
  identifier: string,
  action: string,
  target?: string,
) =>
  window.find(
    (entry) =>
      entry.identifier === identifier &&
      !entry.occInfo &&
      !entry.error &&
      entry.logLines.some(
        (line) =>
          line.includes(`"action":"${action}"`) &&
          (target === undefined || line.includes(`"target":"${target}"`)),
      ),
  );

export function trace(window: readonly LogEntry[]): Trace {
  const children = new Map<string, LogEntry[]>();
  for (const entry of window) {
    if (!entry.parentExecutionId) continue;
    const siblings = children.get(entry.parentExecutionId);
    if (siblings) siblings.push(entry);
    else children.set(entry.parentExecutionId, [entry]);
  }
  const result: Trace = { spans: {}, errors: {}, conflicts: {}, counts: {}, lastEnd: 0 };
  const add = (span: string, ms: number) => (result.spans[span] ??= []).push(ms);
  const called = (parent: LogEntry, identifier: string) =>
    (children.get(parent.executionId) ?? [])
      .filter((entry) => entry.identifier === identifier)
      .sort((a, b) => start(a) - start(b));
  /** A soma das chamadas a `identifier`, com as repetições por conflito. */
  const call = (parent: LogEntry, identifier: string, span: string) => {
    const entries = called(parent, identifier);
    if (entries.length)
      add(
        span,
        entries.reduce((ms, e) => ms + e.executionTime * 1000, 0),
      );
  };
  /** Do fim de uma chamada ao começo da seguinte: o trabalho da própria action. */
  const gap = (parent: LogEntry, from: string, to: string, span: string) => {
    const before = called(parent, from).at(-1),
      after = called(parent, to)[0];
    if (before && after) add(span, Math.max(0, start(after) - end(before)));
  };
  const steps: Record<string, (entry: LogEntry) => void> = {
    "POST /v1/import-upload": (entry) => {
      add("upload.total", entry.executionTime * 1000);
      gap(entry, "importUpload:inspect", "importUpload:attach", "upload.storeOriginal");
    },
    "operationWorker:run": (entry) => {
      add("operation.total", entry.executionTime * 1000);
      call(entry, "operations:claim", "operation.claim");
      call(entry, "operations:beginEffect", "operation.beginEffect");
      call(entry, "operations:recordOutcome", "operation.recordOutcome");
      call(entry, "operations:checkpoint", "operation.checkpoint");
      call(entry, "operations:publish", "operation.publish");
    },
    "importWorker:execute": (entry) => {
      add("worker.total", entry.executionTime * 1000);
      const load = called(entry, "importProcessing:load")[0];
      if (load) add("worker.start", Math.max(0, start(load) - start(entry)));
      call(entry, "importProcessing:load", "worker.load");
      gap(entry, "importProcessing:load", "importProcessing:stage", "worker.readAndProcess");
      call(entry, "importProcessing:stage", "worker.stage");
      call(entry, "importProcessing:items", "worker.items");
    },
    // Cada arquivo agenda uma verificação do lote; só uma o conclui.
    "imports:complete": (entry) =>
      add(
        committed([entry], "imports:complete", "import.completed")
          ? "batch.complete"
          : "batch.check",
        entry.executionTime * 1000,
      ),
    "documentProjectionWorker:rebuild": (entry) => {
      add("projection.total", entry.executionTime * 1000);
      call(entry, "documentProjection:evidencePage", "projection.evidencePage");
      gap(
        entry,
        "documentProjection:evidencePage",
        "documentProjection:finish",
        "projection.compute",
      );
      call(entry, "documentProjection:finish", "projection.finish");
    },
    "importProcessing:storeContent": (entry) => {
      add("content.total", entry.executionTime * 1000);
      gap(
        entry,
        "importProcessing:contentWindow",
        "importProcessing:attachContent",
        "content.store",
      );
      call(entry, "importProcessing:attachContent", "content.attach");
      gap(
        entry,
        "importProcessing:attachContent",
        "importProcessing:verifiedContent",
        "content.readBack",
      );
      call(entry, "importProcessing:verifiedContent", "content.verified");
    },
    "webhookDelivery:dispatch": (entry) => add("webhook.enqueue", entry.executionTime * 1000),
  };
  for (const entry of window) {
    const id = entry.componentPath
      ? `${entry.componentPath}/${entry.identifier}`
      : entry.identifier;
    if (!isBackground(entry)) result.lastEnd = Math.max(result.lastEnd, end(entry));
    if (entry.error) result.errors[id] = (result.errors[id] ?? 0) + 1;
    else if (entry.occInfo) {
      result.conflicts[id] = (result.conflicts[id] ?? 0) + 1;
      continue;
    }
    result.counts[id] = (result.counts[id] ?? 0) + 1;
    steps[id]?.(entry);
  }
  return result;
}
