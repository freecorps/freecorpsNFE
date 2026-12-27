import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "../lib/convex-query";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { usageArgs, usageAsOf } from "../lib/page-queries";
import { formatDateTime, formatInteger, formatBrasiliaInstant } from "../lib/format";
import { environmentNames, type ProductEnvironment } from "../lib/deployment";
import { useProductEnvironment } from "../lib/product-environment";
import { controlProps, FormField, Select } from "../ui/form";
import { Icon, type IconName } from "../ui/icons";
import { counted, formatBytes, usedPercent } from "./usage-format";
import { usageNames } from "./usage-names";
import {
  planEnded,
  planLimit,
  productionExcluded,
} from "../../../../platform/convex/lib/usageValues";
import { PlanCardContext, Plans } from "./plans";
import { PlanBilling, PlanCardAction, type CardRequest } from "./plans-billing";
import { Callout, Page, PageHeader, SkeletonBlock, StatusBadge } from "../ui/layout";

/** Explicação em linguagem de usuário e o critério técnico de contagem; o nome vem de `usageNames`. */
const descriptions: Record<Row["metric"], [string, string]> = {
  imports: [
    "Cada arquivo XML recebido conta uma vez, mesmo recusado na leitura ou repetido: uma importação com dez arquivos conta dez.",
    "Um arquivo confirmado. Nova tentativa da mesma intenção não conta novamente.",
  ],
  documents: [
    "Notas diferentes que entraram na plataforma. Reenviar a mesma nota não soma.",
    "Identidades documentais publicadas pela primeira vez na medição. Duplicatas não somam.",
  ],
  captures: [
    "Cada busca de notas no fisco conta uma vez, seja a automática ou a recuperação por chave, mesmo se precisar ser conferida de novo.",
    "Uma consulta lógica de distribuição. Reconciliação da mesma intenção não cria outra unidade.",
  ],
  registry: [
    "Cada consulta de CNPJ feita a uma fonte externa conta, inclusive quando a resposta não chegou com certeza. Consultas já guardadas não somam.",
    "Despachos à fonte, incluindo resultado incerto. Respostas de cache não somam.",
  ],
  bytes: [
    "Tamanho dos arquivos enviados neste período, não o total guardado desde o início.",
    "Bytes dos originais e lotes brutos aceitos no período. Não representa todo o estoque histórico.",
  ],
  deliveries: [
    "Cada aviso enviado ao seu sistema conta uma vez por destino. Novas tentativas do mesmo aviso não somam.",
    "Um evento por destino. Retentativas e reenvios da mesma entrega não somam.",
  ],
  attempts: [
    "Quantas vezes a plataforma executou ou repetiu trabalho em segundo plano. Serve para acompanhar a operação e não tem cota.",
    "Execuções, retomadas e tentativas de webhook. Medição operacional, sem cota comercial.",
  ],
  issuances: [
    "Cada NFS-e ou NF-e autorizada conta uma vez, inclusive no simulador do Sandbox. Recusas, novas tentativas e cancelamentos não somam. Sem cota.",
    "Uma unidade por NFS-e ou NF-e autorizada. Rejeições, retentativas e cancelamentos não somam. Medição sem cota.",
  ],
};
/**
 * Em Produção, um plano com cota de notas (o Essencial, ADR 0010) conta os documentos únicos como
 * notas novas e limita por elas as importações e as consultas de captura.
 */
const notesDescription: [string, string] = [
  "Cada nota que entrou em Produção neste mês, por importação ou captura, conta uma vez por empresa. Resumo, XML completo e eventos da mesma nota contam uma vez só. Ao chegar ao limite, novas importações e consultas de captura são recusadas; o que já foi aceito entra inteiro.",
  "Uma nota nova por empresa, publicada pela primeira vez na medição: a NF-e pela chave de acesso, a NFS-e pelo número. Reprocessamento, resumo, XML completo e eventos da mesma nota não somam; a mesma nota em outra empresa soma. Os reservados são arquivos de importação aguardando processamento: cada um ocupa uma nota até ser processado ou expirar.",
];
type Overview = FunctionReturnType<typeof api.usage.overview>;
type Row = Overview["environments"]["sandbox"][number];
/**
 * The end of a quota period as the server named it (ADR 0012): the instant the next one starts, so
 * it reads as the renewal, never as a last day. Below the select, whose option would be cut (#1509).
 * A civil month that a plan's anchor replaced halfway still names its next 1st: no end is said.
 */
function periodEnd({ period, current }: Overview) {
  if (period.endsAt === null) return undefined;
  const running = period.key === current?.key;
  if (!running && current && period.endsAt > current.startsAt) return undefined;
  return `${running ? "Renova" : "Terminou"} em ${formatBrasiliaInstant(period.endsAt)}.`;
}
/**
 * Where `asOf` moves so the current period follows the plan: the latest instant between `asOf`
 * and `now` that changes it, the current period's end or the plan's anchor or start (a plan
 * assigned after `asOf`). Null when none passed.
 */
function followAsOf(data: Overview, asOf: number, clock: number) {
  const now = Math.max(clock, Date.now());
  const marks = [data.current?.endsAt, data.plan?.periodAnchor, data.plan?.startsAt].filter(
    (mark): mark is number => typeof mark === "number" && mark > asOf && mark <= now,
  );
  return marks.length ? Math.max(...marks) : null;
}
/** Whether the plan limits Production by new notes instead of imports and captures. */
const byNotes = (plan: Overview["plan"], environment: ProductEnvironment) =>
  environment === "production" && plan?.limits.notes !== undefined;
/**
 * The units only an import or a capture spends: a plan without Production admits none there, so
 * they are out of the plan, `bytes` included, whatever its number says (#1509).
 */
const barredIn = (plan: Overview["plan"], metric: Row["metric"], environment: ProductEnvironment) =>
  environment === "production" &&
  productionExcluded(plan) &&
  ["imports", "documents", "captures", "bytes"].includes(metric);
/** The plan's limit of the metric in the environment's balance; null without a quota. */
const limitOf = (plan: Overview["plan"], metric: Row["metric"], environment: ProductEnvironment) =>
  barredIn(plan, metric, environment)
    ? 0
    : metric === "documents"
      ? byNotes(plan, environment)
        ? plan!.limits.notes!
        : null
      : planLimit(plan, metric, environment);
/** Whether a quota is used up. A limit of zero keeps the unit out of the plan instead (#1509). */
const usedUp = (limit: number | null, used: number) => !!limit && used >= limit;
const reached = (plan: Overview["plan"], environment: ProductEnvironment, rows: Row[]) =>
  rows.some((row) => usedUp(limitOf(plan, row.metric, environment), row.committed + row.reserved));
/**
 * Whether the plan is outside its term now. A subscription update can activate a plan between the
 * periodic clock ticks, so the time is read here, again for each plan: read in the component, the
 * React Compiler would keep the first render's (#166).
 */
function outOfForce(plan: Overview["plan"], clock: number) {
  const now = Math.max(clock, Date.now());
  return !!plan && (now < plan.startsAt || planEnded(plan, now));
}
const environments: ProductEnvironment[] = ["sandbox", "production"];
export function Usage({ org, contextKey }: { org: Organization; contextKey: string }) {
  const [clock, setClock] = useState(Date.now);
  const [asOf, setAsOf] = useState(() => usageAsOf());
  /** A past period chosen in the list, by its key; null follows the current one. */
  const [chosen, setChosen] = useState<string | null>(null);
  /** The plan a row of "Escolha seu plano" asked Cobrança to subscribe by card (#759). */
  const [cardRequest, setCardRequest] = useState<CardRequest | null>(null);
  const { environment, offered } = useProductEnvironment();
  // Only advances presentation of calendar/vigency. Usage itself comes from a subscription.
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const data = useQuery(
    api.usage.overview,
    usageArgs({ org, contextKey }, asOf, chosen ?? undefined),
  );
  // The notice of an unpaid plan links here (#1041): the section shows only after the answer, so
  // the router's own jump to the anchor may come too early. Once, on arrival.
  const plans = useRef<HTMLHeadingElement>(null),
    arrived = useRef(false);
  const loaded = !!data;
  useEffect(() => {
    if (!loaded || arrived.current || window.location.hash !== "#usage-plans") return;
    arrived.current = true;
    plans.current?.scrollIntoView?.({ block: "start" });
  }, [loaded]);
  // The current period ended, or a plan started or was anchored after `asOf`: ask at that instant.
  // Ajustado durante o render; `follow` só existe depois de `asOf`, então a troca termina.
  const follow = data ? followAsOf(data, asOf, clock) : null;
  if (follow !== null) setAsOf(follow);
  const end = data && periodEnd(data);
  const header = (
    <PageHeader
      title="Uso e plano"
      description="Quanto a organização usou no período, o que está reservado e o plano que a limita. Vigência e períodos no horário de Brasília."
      actions={
        <div className="gestao-period">
          <FormField
            id="usage-period"
            label="Período de consumo, no horário de Brasília"
            help={end}
          >
            <Select
              {...controlProps("usage-period", undefined, !!end)}
              disabled={!data}
              value={data?.period.key ?? ""}
              onChange={(event) => {
                const key = event.target.value;
                // The period holding `asOf` follows the clock; any other stays as chosen.
                setChosen(key === data?.current?.key ? null : key);
              }}
            >
              {(data?.recent ?? []).map((period) => (
                <option key={period.key} value={period.key}>
                  Desde {formatBrasiliaInstant(period.startsAt)}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      }
    />
  );
  if (!data)
    return (
      <Page>
        {header}
        <SkeletonBlock label="Carregando consumo e limites…" lines={4} />
      </Page>
    );
  const plan = data.plan;
  const inactive = outOfForce(plan, clock);
  const updated = Math.max(
    0,
    ...[...data.environments.sandbox, ...data.environments.production].map(
      (row) => row.updatedAt ?? 0,
    ),
  );
  // The environment chosen in the shell; a limit reached in the other one is still said here.
  const other = environments.find((value) => value !== environment)!;
  return (
    <Page>
      {header}
      {/* An unpaid plan has its own notice above every page, with the deadline (#1041). */}
      {inactive && !org.delinquency ? (
        <Callout tone="danger" role="alert" title="Plano fora da vigência">
          Novas operações estão bloqueadas. Documentos e exportações autorizadas continuam
          disponíveis.
        </Callout>
      ) : null}
      <section className="ui-section" aria-labelledby="usage-plans">
        <div className="ui-section__header">
          <h2 ref={plans} id="usage-plans" className="ui-section__title app-anchor">
            Plano e cobrança
          </h2>
          <p className="ui-section__description">
            O plano atual, como a organização paga por ele e os planos à venda.
          </p>
        </div>
        <PlanSummary plan={plan} inactive={inactive} updated={updated} />
        <PlanBilling org={org} contextKey={contextKey} request={cardRequest} />
        <PlanCardContext
          value={(tier, cycle) => (
            <PlanCardAction org={org} tier={tier} cycle={cycle} onRequest={setCardRequest} />
          )}
        >
          <Plans org={org} contextKey={contextKey} />
        </PlanCardContext>
      </section>
      <section className="ui-card ui-card--flush usage-units" aria-labelledby="usage-units">
        <header className="ui-card__header">
          <div>
            <h2 id="usage-units" className="ui-card__title">
              Consumo no período
            </h2>
            <p className="ui-card__description">
              {byNotes(plan, environment)
                ? productionExcluded(plan)
                  ? excludedLead
                  : notesLead
                : lead[environment][plan ? "plan" : "metering"]}
            </p>
          </div>
        </header>
        {offered?.includes(other) && reached(plan, other, data.environments[other]) ? (
          <p className="usage-other" role="status">
            <Icon name="warning" />
            Limite atingido em {environmentNames[other]}. Troque o ambiente na lateral para ver o
            consumo de lá.
          </p>
        ) : null}
        <div className="usage-rows">
          {data.environments[environment].map((row) => (
            <Metric key={row.metric} environment={environment} plan={plan} row={row} />
          ))}
        </div>
        <p className="usage-note">
          Os valores são unidades de uso, não uma fatura. A medição começa com esta funcionalidade e
          não reconstitui operações anteriores. Reservas pertencem ao período em que foram aceitas,
          mesmo quando a conclusão ocorre no mês seguinte.
        </p>
      </section>
    </Page>
  );
}

/**
 * The plan in one card: its name and state on the first line, then three facts side by side
 * (term, concurrency, last aggregation). Without a plan, a sentence says what that means.
 */
function PlanSummary({
  plan,
  inactive,
  updated,
}: {
  plan: Overview["plan"];
  inactive: boolean;
  updated: number;
}) {
  const facts: { term: string; value: ReactNode; note?: string }[] = [];
  if (plan)
    facts.push(
      {
        term: "Vigência",
        value:
          plan.endsAt === null
            ? `Sem vencimento, a partir de ${formatBrasiliaInstant(plan.startsAt)}. ${
                // Without an anchor the quotas follow the civil UTC month (ADR 0012): its start,
                // 00:00 UTC on the 1st, is 21:00 of the last day in Brasília.
                plan.periodAnchor === undefined
                  ? "As cotas renovam todo mês, às 21:00 do último dia, no horário de Brasília."
                  : "As cotas renovam a cada mês do plano."
              }`
            : `${formatBrasiliaInstant(plan.startsAt)} até ${formatBrasiliaInstant(plan.endsAt)}`,
      },
      { term: usageNames.concurrency, value: formatInteger(plan.concurrency) },
    );
  facts.push(
    updated
      ? {
          term: "Última agregação",
          value: formatDateTime(updated),
          note: "Totais atualizados pelas operações confirmadas no servidor.",
        }
      : { term: "Última agregação", value: "Ainda não há consumo registrado neste período." },
  );
  return (
    <section className="ui-card usage-plan" aria-labelledby="usage-plan">
      <div className="usage-plan__head">
        <span className="usage-plan__mark" aria-hidden="true">
          <Icon name="gauge" />
        </span>
        <div className="usage-plan__name">
          <p className="usage-plan__eyebrow">Plano atual</p>
          <h3 id="usage-plan">{plan?.name ?? "Medição sem plano definido"}</h3>
        </div>
        <StatusBadge tone={!plan ? "neutral" : inactive ? "danger" : "success"}>
          {!plan ? "Em medição" : inactive ? "Fora da vigência" : "Plano vigente"}
        </StatusBadge>
      </div>
      {plan ? null : (
        <p className="usage-plan__note">
          Esta organização está em medição, sem cotas comerciais configuradas. {captureNeedsPlan}
        </p>
      )}
      <dl className="usage-plan__facts">
        {facts.map((fact) => (
          <div key={fact.term} className="usage-fact">
            <dt>{fact.term}</dt>
            <dd>
              {fact.value}
              {fact.note ? <span className="usage-fact__note">{fact.note}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The mark of each unit, so the rows are told apart before their names are read. */
const metricIcons: Record<string, IconName> = {
  imports: "upload",
  documents: "document",
  captures: "download",
  registry: "search",
  bytes: "layers",
  deliveries: "code",
  attempts: "clock",
  issuances: "receipt",
};
/**
 * A production capture queries the Receita only under a plan with finite `captures` and `bytes`
 * quotas, the free tier included (#429): "sem cota" there never means a capture without limit.
 */
const captureNeedsPlan =
  "Novas consultas de captura de NF-e em Produção exigem um plano atribuído com cotas de consultas e de bytes.";
const captureQuota = (environment: ProductEnvironment, metric: Row["metric"]) =>
  environment === "production" && (metric === "captures" || metric === "bytes");
const notesLead =
  "Saldo próprio de Produção. Neste plano, importações e consultas de captura em Produção contam pelas notas novas do mês, não por arquivos ou consultas. O consumo do Sandbox não entra nesta conta.";
const excludedLead =
  "O plano atual não inclui Produção: importações, consultas de captura e emissões novas exigem um plano que a inclua. O consumo do Sandbox não entra nesta conta.";
/** Whose balance the panel shows, before the numbers (#429). */
const lead: Record<ProductEnvironment, { plan: string; metering: string }> = {
  sandbox: {
    plan: "Saldo próprio do Sandbox, com os mesmos limites do plano. O consumo de Produção não entra nesta conta.",
    metering: "Medição do Sandbox, sem cota. O consumo de Produção é medido à parte.",
  },
  production: {
    plan: "Saldo próprio de Produção, com os mesmos limites do plano. O consumo do Sandbox não entra nesta conta.",
    metering: `Medição de Produção. ${captureNeedsPlan} O consumo do Sandbox é medido à parte.`,
  },
};
/**
 * One unit in one row: the name and what is reserved on the left, the bar in the middle and the
 * number on the right. What the unit counts stays one click away, in "Como conta"; a reached
 * limit or a capture without quota is said under the row, in the warning colour.
 */
function Metric({
  environment,
  plan,
  row,
}: {
  environment: ProductEnvironment;
  plan: Overview["plan"];
  row: Row;
}) {
  const limit = limitOf(plan, row.metric, environment);
  // Imports and captures of a plan limited by notes count toward the notes, not a quota of their own.
  const inNotes =
    byNotes(plan, environment) && (row.metric === "imports" || row.metric === "captures");
  // The number, the bar and the quota count the same thing: confirmed plus reserved.
  const used = row.committed + row.reserved;
  const full = usedUp(limit, used);
  // Produção out of the plan: the card's description says so once, above these rows.
  const barred = barredIn(plan, row.metric, environment);
  const excluded = limit === 0;
  const share = limit ? usedPercent(used, limit) : 0;
  const bytes = row.metric === "bytes";
  const amount = (value: number) => (bytes ? formatBytes(value) : formatInteger(value));
  const notes = row.metric === "documents" && byNotes(plan, environment);
  const title = usageNames[notes ? "notes" : row.metric];
  const [plain, technical] = notes ? notesDescription : descriptions[row.metric];
  const id = `usage-${environment}-${row.metric}`;
  const split = bytes
    ? `${formatBytes(row.committed)} confirmados e ${formatBytes(row.reserved)} reservados`
    : `${counted(row.committed, "confirmado", "confirmados")} e ${counted(row.reserved, "reservado", "reservados")}`;
  const stopped = limit === null && !inNotes && captureQuota(environment, row.metric);
  const [about, setAbout] = useState(false);
  return (
    <article
      className="gestao-metric"
      aria-labelledby={id}
      data-state={full ? "full" : share >= 80 ? "warning" : undefined}
    >
      <span className="gestao-metric__icon" aria-hidden="true">
        <Icon name={metricIcons[row.metric] ?? "gauge"} />
      </span>
      <div className="gestao-metric__name">
        <h3 id={id} className="gestao-metric__label">
          {title}
        </h3>
        <p className="gestao-meta">{row.reserved ? split : "Nada reservado"}</p>
      </div>
      <div className="gestao-metric__bar">
        {limit ? (
          <div
            className="gestao-meter"
            data-state={full ? "full" : share >= 80 ? "warning" : undefined}
          >
            <span className="gestao-meter__track" aria-hidden="true">
              {share > 0 ? (
                <span className="gestao-meter__fill" style={{ width: `${share}%` }} />
              ) : null}
            </span>
            <span>{share}% usado</span>
          </div>
        ) : null}
      </div>
      <p className="gestao-metric__value">
        {amount(used)}
        <span>
          {excluded
            ? "fora do plano"
            : limit !== null
              ? `de ${amount(limit)}`
              : inNotes
                ? "na cota de notas"
                : "sem cota"}
        </span>
      </p>
      <button
        type="button"
        className="gestao-metric__toggle"
        aria-expanded={about}
        aria-controls={`${id}-about`}
        // Oito "Como conta" na tela: o nome diz de qual unidade (#658).
        aria-label={`Como conta: ${title}`}
        onClick={() => setAbout((open) => !open)}
      >
        Como conta
        <Icon name="chevronDown" />
      </button>
      <div id={`${id}-about`} className="gestao-metric__about" hidden={!about}>
        <p>{plain}</p>
        <p>
          {technical} Unidade <code>{row.metric}</code>.
          {bytes ? ` ${exactBytes(row, limit || null)}` : null}
        </p>
      </div>
      {(inNotes && !excluded) || stopped || full || (excluded && !barred) ? (
        <div className="gestao-metric__notes">
          {excluded && !barred ? (
            <p className="gestao-meta">
              O plano não inclui esta unidade em {environmentNames[environment]}. Novas operações
              que a consomem exigem mudança de plano.
            </p>
          ) : null}
          {inNotes && !excluded ? (
            <p className="gestao-meta">
              Em Produção, este plano limita as notas novas, não{" "}
              {row.metric === "imports" ? "os arquivos importados" : "as consultas"}.
            </p>
          ) : null}
          {stopped ? (
            <p className="gestao-metric__warning">
              Sem esta cota no plano, novas consultas de captura de NF-e em Produção ficam paradas.
            </p>
          ) : null}
          {full ? (
            <p className="gestao-metric__warning" role="status">
              Limite atingido em {environmentNames[environment]}. Novas operações deste ambiente que
              consomem esta unidade aguardam disponibilidade ou mudança de plano. O outro ambiente
              segue com o próprio saldo.
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
/** The bytes as stored, for whoever needs the number behind "9,6 KB". */
function exactBytes(row: Row, limit: number | null) {
  const committed = counted(row.committed, "byte confirmado", "bytes confirmados");
  const reserved = counted(row.reserved, "reservado", "reservados");
  const of = limit === null ? "" : `, de um limite de ${counted(limit, "byte", "bytes")}`;
  return `Valor exato: ${committed} e ${reserved}${of}.`;
}
