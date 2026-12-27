import { v, type Infer } from "convex/values";
import { add, decimal } from "@freecorps/fiscal-core";
import type { ProductEnvironment } from "./environmentAccess";
import type { nfseConference } from "./exportSchema";

/**
 * Export of the NFS-e a company issued in one competence (#746), for the accounting close. It
 * runs on the export job (`exports.ts`): each step writes one ZIP with the preserved XMLs, byte
 * for byte, and one CSV fragment of the conference report; the console joins the fragments in
 * sequence. The counts and sums travel in the checkpoint and end in `documentExports.conference`.
 */
export type NfseConference = Infer<typeof nfseConference>;
export type NfseCheckpoint = {
  phase: "nfse" | "done";
  /** Cursor of the company's issuances, by request time, from the competence's first day. */
  cursor: string | null;
  conference: NfseConference;
};

export function initialNfseCheckpoint(): NfseCheckpoint {
  return {
    phase: "nfse",
    cursor: null,
    conference: {
      notes: 0,
      authorized: 0,
      cancelled: 0,
      processing: 0,
      rejected: 0,
      cancellationPending: 0,
      paused: 0,
      failed: 0,
      cancellationStopped: 0,
      unavailable: 0,
      complete: true,
      totals: [],
    },
  };
}

/**
 * First instant of the competence month in Brasília (UTC−3, no daylight saving since 2019). The
 * DPS competence is never after its issue date, which is never after the request (E0015,
 * `buildSnapshot`): no issuance of the competence was requested before this instant.
 * The offset must match `hojeBrasilia` in `packages/fiscal-nfse/src/dps.ts`, which dates the
 * request; `exportNfse.test.ts` checks both sides of midnight.
 */
export function competenceStart(competence: string) {
  const [year, month] = competence.split("-").map(Number) as [number, number];
  return Date.UTC(year, month - 1, 1, 3);
}

/** One issuance of the competence, as `exportNfse.read` hands it to the worker. */
export const nfseEntry = v.object({
  issuanceId: v.id("issuances"),
  state: v.union(
    v.literal("processing"),
    v.literal("authorized"),
    v.literal("rejected"),
    v.literal("cancelled"),
  ),
  cancellation: v.union(
    v.literal("processing"),
    v.literal("registered"),
    v.literal("rejected"),
    v.null(),
  ),
  /** The pending request, issuance or cancellation, whose operation stopped: it needs a person. */
  stopped: v.union(v.literal("paused"), v.literal("failed"), v.null()),
  series: v.string(),
  number: v.number(),
  nfseNumber: v.union(v.string(), v.null()),
  accessKey: v.union(v.string(), v.null()),
  competence: v.string(),
  issueDate: v.string(),
  currency: v.string(),
  amount: v.string(),
  brl: v.union(v.string(), v.null()),
  /** `in_…`/`cs_…` of the Stripe charge that asked for the issuance (ADR 0006). */
  chargeReference: v.union(v.string(), v.null()),
  code: v.union(v.string(), v.null()),
  /** XMLs the note must carry in the ZIP, under their path. */
  files: v.array(
    v.object({
      path: v.string(),
      storageId: v.id("_storage"),
      sha256: v.string(),
      size: v.number(),
    }),
  ),
  /** An XML the note should carry has no preserved copy. */
  missing: v.boolean(),
});
export type NfseEntry = Infer<typeof nfseEntry>;

/** Base name of the note's files: the access key, or the DPS when the key is unusable. */
function baseName(entry: Pick<NfseEntry, "accessKey" | "series" | "number">) {
  return entry.accessKey && /^[0-9A-Za-z]{1,60}$/.test(entry.accessKey)
    ? `NFSe_${entry.accessKey}`
    : `DPS_${entry.series.replace(/[^0-9A-Za-z]/g, "")}_${entry.number}`;
}
/** Valid notes at `autorizadas/`; cancelled ones and their events apart, at `canceladas/`. */
export function nfsePath(
  entry: Pick<NfseEntry, "accessKey" | "series" | "number">,
  role: "nfse" | "cancel-event",
  cancelled: boolean,
) {
  const name = baseName(entry);
  return role === "cancel-event"
    ? `canceladas/${name}_evento_cancelamento.xml`
    : `${cancelled ? "canceladas" : "autorizadas"}/${name}.xml`;
}

/**
 * The report's names. A stopped issuance reads as in the console's Emissões (`issuanceStatus`);
 * `exportNfse.test.ts` compares the two.
 */
const situations: Record<NfseEntry["state"] | "paused" | "failed", string> = {
  authorized: "Autorizada",
  cancelled: "Cancelada",
  processing: "Aguardando o fisco",
  paused: "Pausada",
  failed: "Sem desfecho",
  rejected: "Rejeitada",
};
/** The file leaves the console for someone else: it says by itself that it has no fiscal value. */
const environments: Record<ProductEnvironment, string> = {
  sandbox: "Sandbox: sem validade fiscal",
  production: "Produção",
};
/** Decimal text with a comma, as spreadsheets in pt-BR read it; never through a float. */
const brDecimal = (value: string | null) => (value === null ? "" : value.replace(".", ","));
/**
 * A spreadsheet runs a cell that starts with one of these as a formula, quoted or not. The
 * apostrophe makes it text; a decimal, negative included, is a number and stays as it is.
 */
const FORMULA = /^[=+\-@\t\r]/;
const DECIMAL = /^-?\d+(?:,\d+)?$/;
function field(text: string) {
  const value = FORMULA.test(text) && !DECIMAL.test(text) ? `'${text}` : text;
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
const line = (values: string[]) => values.map(field).join(";");

export const REPORT_COLUMNS = [
  "situacao",
  "serie_dps",
  "numero_dps",
  "numero_nfse",
  "chave_acesso",
  "competencia",
  "data_emissao_dps",
  "valor_reais",
  "moeda",
  "valor_origem",
  "referencia_cobranca",
  "arquivo_xml",
  "evento_cancelamento",
  "observacao",
  // New columns go last: whoever reads the file by position keeps the others.
  "ambiente",
];
/** The report's first line, after a BOM so spreadsheets read UTF-8. */
export const reportHeader = () => `﻿${line(REPORT_COLUMNS)}`;

function notes(entry: NfseEntry, available: boolean) {
  const out: string[] = [];
  if (entry.state === "authorized" && entry.cancellation === "processing")
    out.push(
      entry.stopped === "paused"
        ? "Cancelamento pausado na plataforma"
        : entry.stopped === "failed"
          ? "Cancelamento sem desfecho"
          : "Cancelamento aguardando o fisco",
    );
  if (entry.state === "authorized" && entry.cancellation === "rejected")
    out.push("Cancelamento rejeitado pelo fisco");
  if (entry.state === "processing")
    out.push(
      entry.stopped === "paused"
        ? "Parada na plataforma até uma pessoa retomar: sem XML no lote"
        : entry.stopped === "failed"
          ? "Sem resposta registrada do fisco, procure o suporte antes de emitir de novo: sem XML no lote"
          : "Aguardando autorização: sem XML no lote",
    );
  if (entry.state === "rejected")
    out.push(`DPS rejeitada${entry.code ? ` (${entry.code})` : ""}: sem XML no lote`);
  if (!available) out.push("XML indisponível: confira as colunas dos arquivos");
  return out.join("; ");
}
/** The note's report line. `available`: its XMLs were read and checked and are in the ZIP. */
/** `zipped`: the paths this note put in the ZIP; a missing or differing file leaves a blank. */
export function reportRow(
  entry: NfseEntry,
  available: boolean,
  zipped: string[],
  environment: ProductEnvironment,
) {
  const cancelled = entry.state === "cancelled";
  const listed = (path: string) => (zipped.includes(path) ? path : "");
  return line([
    situations[entry.state === "processing" && entry.stopped ? entry.stopped : entry.state],
    entry.series,
    String(entry.number),
    entry.nfseNumber ?? "",
    entry.accessKey ?? "",
    entry.competence,
    entry.issueDate,
    brDecimal(entry.brl),
    entry.currency,
    brDecimal(entry.amount),
    entry.chargeReference ?? "",
    listed(nfsePath(entry, "nfse", cancelled)),
    cancelled ? listed(nfsePath(entry, "cancel-event", true)) : "",
    notes(entry, available),
    environments[environment],
  ]);
}

/** Adds the note to the counts and, authorized or cancelled, to the exact sums. */
export function accumulate(
  conference: NfseConference,
  entry: NfseEntry,
  available: boolean,
): NfseConference {
  const next = { ...conference, notes: conference.notes + 1 };
  next[entry.state] += 1;
  // Absent in the checkpoint of an export that started before these counts (#1514).
  if (entry.state === "processing" && entry.stopped)
    next[entry.stopped] = (next[entry.stopped] ?? 0) + 1;
  if (entry.state === "authorized" && entry.cancellation === "processing") {
    next.cancellationPending += 1;
    if (entry.stopped) next.cancellationStopped = (next.cancellationStopped ?? 0) + 1;
  }
  const expectsFiles = entry.state === "authorized" || entry.state === "cancelled";
  if (expectsFiles && !available) next.unavailable += 1;
  if (entry.state === "authorized" || entry.state === "cancelled") {
    const situation = entry.state;
    const totals = [...conference.totals];
    const index = totals.findIndex(
      (row) => row.situation === situation && row.currency === entry.currency,
    );
    const prior = totals[index] ?? {
      situation,
      currency: entry.currency,
      count: 0,
      amount: "0",
      brl: "0",
    };
    const sum = (left: string, right: string | null) =>
      right === null ? left : add(decimal(left), decimal(right)).declared;
    const row = {
      ...prior,
      count: prior.count + 1,
      amount: sum(prior.amount, entry.amount),
      brl: sum(prior.brl, entry.brl),
    };
    if (index < 0) totals.push(row);
    else totals[index] = row;
    next.totals = totals;
  }
  return next;
}
/** Complete: no pending note or cancellation and every expected XML in the ZIP. */
export function finishConference(conference: NfseConference): NfseConference {
  return {
    ...conference,
    complete:
      conference.processing === 0 &&
      conference.cancellationPending === 0 &&
      conference.unavailable === 0,
  };
}
/** The summary closing the report: counts, sums per situation and currency, and the verdict. */
export function reportSummary(conference: NfseConference, environment: ProductEnvironment) {
  const { paused = 0, failed = 0, cancellationStopped = 0 } = conference;
  const totals = [...conference.totals].sort(
    (a, b) => a.situation.localeCompare(b.situation) || a.currency.localeCompare(b.currency),
  );
  return [
    "",
    line(["resumo", "quantidade", "moeda", "valor_origem", "valor_reais"]),
    line(["Notas na competência", String(conference.notes), "", "", ""]),
    line(["Autorizadas", String(conference.authorized), "", "", ""]),
    line(["Canceladas", String(conference.cancelled), "", "", ""]),
    line(["Aguardando o fisco", String(conference.processing - paused - failed), "", "", ""]),
    line(["Rejeitadas", String(conference.rejected), "", "", ""]),
    line([
      "Cancelamentos aguardando o fisco",
      String(conference.cancellationPending - cancellationStopped),
      "",
      "",
      "",
    ]),
    line(["XML indisponível", String(conference.unavailable), "", "", ""]),
    line(["Pausadas", String(paused), "", "", ""]),
    line(["Sem desfecho", String(failed), "", "", ""]),
    line(["Cancelamentos parados na plataforma", String(cancellationStopped), "", "", ""]),
    line(["Ambiente", environments[environment], "", "", ""]),
    ...totals.map((row) =>
      line([
        `Total ${row.situation === "authorized" ? "autorizadas" : "canceladas"}`,
        String(row.count),
        row.currency,
        brDecimal(row.amount),
        brDecimal(row.brl),
      ]),
    ),
    line([
      "Lote",
      conference.complete ? "completo" : "incompleto: confira as observações",
      "",
      "",
      "",
    ]),
  ];
}
