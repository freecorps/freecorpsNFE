import { useMutation } from "convex/react";
import { useQuery } from "../lib/convex-query";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { controlProps } from "../lib/field";
import { profileMessages } from "./nfse-profile-draft";
import { useStartNumber } from "./start-number";
import { Button, Callout, FormField, Input, Select, SkeletonBlock, StatusBadge } from "../ui";

type Company = NonNullable<FunctionReturnType<typeof api.companies.get>>;

const environmentLabels = { sandbox: "Sandbox", production: "Produção" } as const;
/** "série 1 do sandbox": the same series counts apart in each environment. */
const place = (row: { series: string; environment: keyof typeof environmentLabels }) =>
  `série ${row.series} ${row.environment === "sandbox" ? "do sandbox" : "da produção"}`;
const startMessages = {
  INVALID_DPS_START: "Informe um número inteiro entre 1 e 999999999999999.",
  INVALID_DPS_SERIES: "Escolha uma série do perfil salvo.",
  NFSE_PROFILE_REQUIRED: "Salve o perfil antes de definir a numeração.",
  DEMONSTRATION_READ_ONLY: profileMessages.DEMONSTRATION_READ_ONLY!,
  ACCESS_DENIED: profileMessages.ACCESS_DENIED!,
  UNAUTHENTICATED: profileMessages.UNAUTHENTICATED!,
} satisfies Record<string, string>;

/**
 * DPS numbering per series and environment. The first number can change only until the
 * platform reserves one; the server enforces it, the form explains it.
 */
export function DpsNumbering({
  org,
  company,
  contextKey,
  manage,
  profileSeries,
}: {
  org: Organization;
  company: Company;
  contextKey: string;
  manage: boolean;
  /** Series the saved profile issues with; the others only keep their history. */
  profileSeries: Array<string | undefined>;
}) {
  const rows = useQuery(api.nfseProfiles.sequences, {
    organizationId: org.id,
    companyId: company.id,
    contextKey,
  });
  const setStart = useMutation(api.nfseProfiles.setDpsStart);
  // The server sets the start of the profile's series only; the others are history (#1292).
  const inProfile = (row: { series: string }) => profileSeries.includes(row.series);
  const current = rows?.filter(inProfile);
  const form = useStartNumber(current, {
    seriesId: "nfse-start-series",
    numberId: "nfse-start-number",
    maxDigits: 15,
    chooseMessage: "Escolha a série e o ambiente.",
    invalidMessage: startMessages.INVALID_DPS_START,
    invalidCode: "INVALID_DPS_START",
    refusals: (row) => ({
      ...startMessages,
      DPS_START_LOCKED: `A plataforma já reservou um número na ${place(row)}; o número inicial não muda mais.`,
    }),
    saved: (row, start) => `A ${place(row)} começa no número ${start}.`,
    save: ({ environment, series }, start) =>
      setStart({ organizationId: org.id, companyId: company.id, environment, series, start }),
  });
  if (!rows || !current) return <SkeletonBlock label="Carregando numeração da DPS…" lines={2} />;
  const { open, target, lost, busy, seriesError, fieldError, feedback } = form;
  const key = (row: (typeof rows)[number]) => `${row.environment}:${row.series}`;
  // Locked series leave the select; say so instead of letting them vanish silently.
  const seriesHelp =
    open.length < current.length
      ? "Séries com numeração em uso não aparecem aqui: o número inicial delas já travou."
      : undefined;
  const startHelp =
    "Se a empresa já emitiu DPS com esta série fora da plataforma, informe o próximo número livre. Ele trava na primeira emissão da série neste ambiente.";
  return (
    <div className="ui-stack">
      {rows.length === 0 ? (
        <p className="ui-help">Salve o perfil para ver a numeração das séries.</p>
      ) : (
        <ul className="company-rows company-rows--inset">
          {rows.map((row) => (
            <li key={key(row)}>
              <p className="company-row__title">
                Série {row.series} · {environmentLabels[row.environment]}
                <StatusBadge
                  tone={
                    row.next === null
                      ? "danger"
                      : !inProfile(row)
                        ? "neutral"
                        : row.locked
                          ? "warning"
                          : "success"
                  }
                >
                  {row.next === null
                    ? "Série esgotada"
                    : !inProfile(row)
                      ? "Fora do perfil"
                      : row.locked
                        ? "Numeração em uso"
                        : "Número inicial livre"}
                </StatusBadge>
              </p>
              <p className="company-row__meta">
                Começa em {row.start} ·{" "}
                {row.next === null
                  ? "o último número possível já foi reservado"
                  : `próximo número ${row.next}`}
              </p>
              {!inProfile(row) ? (
                <p className="ui-help">
                  Esta série não está em uso, porque não está no perfil de emissão. A numeração dela
                  fica guardada.
                </p>
              ) : row.next === null ? (
                !company.archived ? (
                  <p className="ui-help">
                    {manage
                      ? "Novas emissões nesta série e ambiente são recusadas. Para continuar emitindo, escolha outra série no perfil de emissão."
                      : "Novas emissões nesta série e ambiente são recusadas até que um proprietário ou administrador escolha outra série no perfil de emissão."}
                  </p>
                ) : null
              ) : row.locked || !company.archived ? (
                <p className="ui-help">
                  {row.locked
                    ? "Travado: a plataforma já reservou um número nesta série e ambiente."
                    : "Pode mudar até a primeira emissão nesta série e ambiente."}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {lost && manage ? (
        <Callout tone="warning" role="status">
          {lost.reserved
            ? `A ${place(lost)} teve um número reservado, e o início dela não muda mais.`
            : `A ${place(lost)} saiu do perfil de emissão durante a edição.`}
          {open.length > 0 ? " Escolha a série e o ambiente e informe o número." : ""}
        </Callout>
      ) : null}
      {!manage ? (
        <p className="ui-help">
          {company.archived
            ? "O número inicial de uma empresa arquivada não pode ser alterado."
            : "Somente proprietários e administradores definem o número inicial."}
        </p>
      ) : current.length > 0 && open.length === 0 ? (
        <p className="ui-help">
          Todas as séries do perfil já têm número reservado nos dois ambientes, então o número
          inicial não muda mais.
        </p>
      ) : open.length > 0 ? (
        <form
          onSubmit={form.submit}
          aria-busy={busy}
          className="ui-form company-form-section"
          noValidate
        >
          <h3 className="company-form-section__title">Definir o número inicial</h3>
          <div className="company-form-grid">
            <div data-span={2}>
              <FormField
                id="nfse-start-series"
                label="Série e ambiente"
                help={seriesHelp}
                error={seriesError}
              >
                <Select
                  {...controlProps("nfse-start-series", seriesError, seriesHelp)}
                  value={target ? key(target) : ""}
                  disabled={busy}
                  onChange={(e) => form.choose(open.find((row) => key(row) === e.target.value))}
                >
                  {target ? null : (
                    <option value="" disabled>
                      Escolha
                    </option>
                  )}
                  {open.map((row) => (
                    <option key={key(row)} value={key(row)}>
                      Série {row.series} · {environmentLabels[row.environment]}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <div data-span={4}>
              <FormField
                id="nfse-start-number"
                label="Número inicial"
                error={fieldError}
                help={startHelp}
              >
                <Input
                  {...controlProps("nfse-start-number", fieldError, startHelp)}
                  className="ui-mono"
                  value={form.start}
                  onChange={(e) => form.type(e.target.value)}
                  disabled={busy}
                  maxLength={15}
                  inputMode="numeric"
                  autoComplete="off"
                />
              </FormField>
            </div>
          </div>
          {feedback && (
            <Callout
              tone={feedback.error ? "danger" : "success"}
              role={feedback.error ? "alert" : "status"}
            >
              {feedback.text}
            </Callout>
          )}
          <div className="ui-actions">
            <Button type="submit" loading={busy} loadingLabel="Salvando…">
              Definir número inicial
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
