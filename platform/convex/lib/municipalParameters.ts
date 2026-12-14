import { decimal, quantize } from "@freecorps/fiscal-core";
import { hojeBrasilia } from "@freecorps/fiscal-nfse/pure";
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { NfseActivity } from "./nfseProfileValues";
import type { MunicipalRate, MunicipalReading, MunicipalWorld } from "./municipalParameterValues";

/**
 * Municipal parameters of the national NFS-e (#815): the ISS rates each municipality set in the
 * ADN ("Parâmetros Municipais") for a full service code, as the operator probe read them
 * (`issuanceProbe.verify` with `parameters`). Only the probe writes them; nothing here calls the
 * authority. The issuance and the profile check against the reading when there is one, and go
 * on as before when there is none.
 */

/** The full service code the ADN keys parameters by. */
export const serviceCodeOf = (cTribNac: string, cTribMun?: string) =>
  `${cTribNac.slice(0, 2)}.${cTribNac.slice(2, 4)}.${cTribNac.slice(4, 6)}.${cTribMun ?? "000"}`;

const SERVICE_CODE = /^\d{2}\.\d{2}\.\d{2}\.\d{3}$/;
const DAY = /^(\d{4}-\d{2}-\d{2})(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * The rate as exact text. The ADN answers `Aliq` as a JSON number; its shortest decimal spelling
 * is the value the authority wrote, so it goes through text, never arithmetic.
 */
function rateText(value: unknown) {
  const spelled =
    typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  if (!/^\d{1,3}(?:\.\d{1,4})?$/.test(spelled)) return null;
  return quantize(decimal(spelled), 4, "reject");
}
function dayOf(value: unknown) {
  return typeof value === "string" ? (DAY.exec(value)?.[1] ?? null) : null;
}

/**
 * Rates per full service code of a 2xx body of `aliquota` or `historicoaliquotas`:
 * `{ "aliquotas": { "01.05.01.001": [{ "Aliq": 2.0, "DtIni": "...", "DtFim": null }] } }`. An
 * entry without a readable rate or start is left out; a body in another shape gives nothing.
 */
export function ratesByService(body: string): Map<string, MunicipalRate[]> {
  const found = new Map<string, MunicipalRate[]>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return found;
  }
  const table =
    parsed && typeof parsed === "object" && "aliquotas" in parsed ? parsed.aliquotas : null;
  if (!table || typeof table !== "object" || Array.isArray(table)) return found;
  for (const [code, entries] of Object.entries(table)) {
    if (!SERVICE_CODE.test(code) || !Array.isArray(entries)) continue;
    const rates: MunicipalRate[] = [];
    for (const entry of entries as unknown[]) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const rate = rateText(item.Aliq);
      const from = dayOf(item.DtIni);
      const until = item.DtFim === null || item.DtFim === undefined ? null : dayOf(item.DtFim);
      if (!rate || !from || (item.DtFim != null && !until)) continue;
      if (!rates.some((r) => r.rate === rate && r.from === from && r.until === until))
        rates.push({ rate, from, until });
    }
    if (rates.length) found.set(code, [...(found.get(code) ?? []), ...rates]);
  }
  return found;
}

/** A 404 of the service with its own JSON (`mensagem`), not of a proxy or a missing route. */
export function authorityNoData(status: number | null, body: string | null) {
  if (status !== 404 || !body) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return (
      !!parsed &&
      typeof parsed === "object" &&
      "mensagem" in parsed &&
      typeof parsed.mensagem === "string"
    );
  } catch {
    return false;
  }
}

export type ParameterAnswer = {
  query: string;
  status: number | null;
  body: string | null;
};
/**
 * What one probe run of one world says about the service it asked for and any other code the
 * answers carried. Rates of 2xx answers mark their codes `parametrized`. The asked code is
 * `absent` only when nothing gave it a rate and `historicoaliquotas`, the query without a
 * competence, answered the authority's 404: a 404 of `aliquota` speaks of one competence only.
 */
export function readingsOf(serviceCode: string, answers: ParameterAnswer[]) {
  const rates = new Map<string, MunicipalRate[]>();
  for (const answer of answers) {
    if (answer.status === null || answer.status < 200 || answer.status > 299 || !answer.body)
      continue;
    for (const [code, items] of ratesByService(answer.body))
      for (const item of items) {
        const list = rates.get(code) ?? [];
        if (
          !list.some((r) => r.rate === item.rate && r.from === item.from && r.until === item.until)
        )
          list.push(item);
        rates.set(code, list);
      }
  }
  const readings: {
    serviceCode: string;
    status: "parametrized" | "absent";
    rates: MunicipalRate[];
  }[] = [...rates].map(([code, list]) => ({
    serviceCode: code,
    status: "parametrized",
    rates: list.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)),
  }));
  const history = answers.find((answer) => answer.query === "historicoaliquotas");
  if (!rates.has(serviceCode) && history && authorityNoData(history.status, history.body))
    readings.push({ serviceCode, status: "absent", rates: [] });
  // The asked code first, so a bound on the kept readings never drops it.
  return readings.sort(
    (a, b) => Number(b.serviceCode === serviceCode) - Number(a.serviceCode === serviceCode),
  );
}

export function municipalReadingOf(
  ctx: QueryCtx,
  world: MunicipalWorld,
  municipalityCode: string,
  serviceCode: string,
) {
  return ctx.db
    .query("nfseMunicipalParameters")
    .withIndex("by_world_and_municipalityCode_and_serviceCode", (q) =>
      q.eq("world", world).eq("municipalityCode", municipalityCode).eq("serviceCode", serviceCode),
    )
    .unique();
}

/** The rate in force on a day (`AAAA-MM-DD`), or null when no period of the reading covers it. */
export function rateOn(reading: Pick<MunicipalReading, "rates" | "readAt">, day: string) {
  const period = reading.rates.find(
    (item) => item.from <= day && (item.until === null || item.until >= day),
  );
  if (!period) return null;
  // A closed period is history. An open one is only what the authority answered on the day of the
  // reading, so it holds for the rest of that year and no further (`concludes`).
  return period.until !== null || concludes(reading, day) ? period.rate : null;
}

/**
 * Whether a reading speaks for a day: any day up to the end of the year it was read (Brasília).
 * A rise of the ISS only takes effect in the following year (CF, art. 150, III, "b" and "c"), so
 * an open rate and an absent code read this year still hold this year; past it, the reading says
 * nothing and the request goes on unchecked until the probe reads again. A cut or a new code
 * within the year still needs a new reading, which the refusal's message dates.
 */
export const concludes = (reading: Pick<MunicipalReading, "readAt">, day: string) =>
  day.slice(0, 4) <= hojeBrasilia(new Date(reading.readAt)).slice(0, 4);

const brDay = (iso: string) => iso.split("-").reverse().join("/");
const brReadAt = (epoch: number) =>
  new Date(epoch - 3 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join("/");
const percent = (rate: string) => `${rate.replace(/\.?0+$/, "").replace(".", ",")}%`;

/**
 * Profile check, at saving: a `cTribMun` the municipality has no rate for in the production
 * reading is refused, pointing to the activity. Without a reading, nothing is concluded.
 */
export async function checkProfileCodes(
  ctx: QueryCtx,
  municipalityCode: string,
  activities: NfseActivity[],
  now: number,
) {
  for (const [index, activity] of activities.entries()) {
    if (!activity.cTribMun) continue;
    const serviceCode = serviceCodeOf(activity.cTribNac, activity.cTribMun);
    const reading = await municipalReadingOf(ctx, "producao", municipalityCode, serviceCode);
    if (reading?.status === "absent" && concludes(reading, hojeBrasilia(new Date(now))))
      throw new ConvexError({
        code: "NFSE_MUNICIPAL_CODE_UNKNOWN",
        activity: index,
        field: "cTribMun",
        message: unknownCodeMessage(serviceCode, reading),
      });
  }
}
const unknownCodeMessage = (serviceCode: string, reading: Doc<"nfseMunicipalParameters">) =>
  `O município não parametrizou o código ${serviceCode} na Sefin Nacional (leitura de ${brReadAt(reading.readAt)}). Confira o código de tributação municipal da atividade com a contabilidade.`;

/** What the snapshot freezes of the reading the acceptance used. */
export type MunicipalCheck = {
  world: MunicipalWorld;
  serviceCode: string;
  status: "parametrized" | "absent";
  readAt: number;
  sha256: string;
  /** Rate in force on `dCompet`; null when the reading has no period covering it. */
  rate: string | null;
};

/**
 * Acceptance check, before any number is reserved. `serviceCode` is the code the DPS declares:
 * with its `cTribMun` when the DPS carries one, otherwise with the complement `000`. A DPS without
 * `cTribMun` is never refused for an absent `000`: the Sefin authorized such notes for codes
 * parametrized only with a complement. The rate is compared only when the request states one
 * under the municipal rule (`municipalRate`), and only when a period covers `dCompet`.
 */
export function checkIssuance(args: {
  reading: Doc<"nfseMunicipalParameters"> | null;
  serviceCode: string;
  carriesCTribMun: boolean;
  dCompet: string;
  issRate: string | undefined;
  municipalRate: boolean;
}): MunicipalCheck | null {
  const { reading } = args;
  if (!reading) return null;
  const rate = reading.status === "parametrized" ? rateOn(reading, args.dCompet) : null;
  if (reading.status === "absent" && args.carriesCTribMun && concludes(reading, args.dCompet))
    throw new ConvexError({
      code: "NFSE_MUNICIPAL_CODE_UNKNOWN",
      missing: ["cTribMun"],
      message: unknownCodeMessage(args.serviceCode, reading),
    });
  if (
    args.municipalRate &&
    args.issRate !== undefined &&
    rate !== null &&
    quantize(decimal(args.issRate), 4, "reject") !== rate
  )
    throw new ConvexError({
      code: "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
      field: "issRate",
      message: `A alíquota de ${percent(args.issRate)} não confere com a de ${percent(rate)} que o município parametrizou na Sefin Nacional para o código ${args.serviceCode} em ${brDay(args.dCompet)} (leitura de ${brReadAt(reading.readAt)}).`,
    });
  return {
    world: reading.world,
    serviceCode: reading.serviceCode,
    status: reading.status,
    readAt: reading.readAt,
    sha256: reading.sha256,
    rate,
  };
}
