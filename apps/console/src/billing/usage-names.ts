import type { UsageMetric } from "../../../../platform/convex/lib/usageValues";

/**
 * The name of each unit the server counts or limits, read by the consumption, the plan offers, the
 * contracting step and the site's prices, so a quota is never sold under one name and counted
 * under another (#1515). No runtime import: vite.config.ts loads it with the landing.
 */
export const usageNames = {
  imports: "Arquivos importados",
  documents: "Documentos únicos",
  notes: "Notas novas",
  captures: "Consultas de captura",
  registry: "Consultas de CNPJ",
  bytes: "Volume recebido",
  deliveries: "Avisos por webhook",
  attempts: "Tentativas técnicas",
  issuances: "Notas emitidas",
  concurrency: "Operações simultâneas",
} satisfies Record<UsageMetric | "notes" | "concurrency", string>;

/** What the plan stores, and the reads and downloads it admits, under the same rule. */
export const capacityNames = {
  filesBytes: "Arquivos armazenados",
  databaseBytes: "Dados dos documentos armazenados",
  downloadsBytes: "Downloads",
  restReads: "Leituras pela API",
};
