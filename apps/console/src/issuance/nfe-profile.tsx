import { useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "../lib/convex-query";
import { REFUSED_FALLBACK, errorCode, messageForError } from "../lib/errors";
import { controlProps } from "../lib/field";
import { formatDateTime } from "../lib/format";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { Button } from "../ui/button";
import { FormField, Input, Select } from "../ui/form";
import { Callout, Card, DescriptionList, SkeletonBlock, StatusBadge } from "../ui/layout";

type Profile = NonNullable<FunctionReturnType<typeof api.nfeIssuanceConsole.profile>>;
type Sequence = FunctionReturnType<typeof api.nfeIssuanceConsole.sequences>[number];
export type NfeScope = { organizationId: Id<"organizations">; companyId: Id<"companies"> };
type Field = "stateRegistration" | "taxRegime" | "series" | "cityCode" | "phone";

/** `NFE_PROFILE_INVALID` names the refused field; each one says what the server accepts. */
export const nfeFieldMessages: Record<Field | "start", string> = {
  stateRegistration: "Informe a inscrição estadual com 2 a 14 dígitos (pontos e traços saem).",
  taxRegime: "Escolha o Simples Nacional (CRT 1) ou o regime normal (CRT 3).",
  series: "Informe uma série de 0 a 889.",
  cityCode: "Informe o código IBGE de 7 dígitos de um município da UF da empresa.",
  phone: "Informe o telefone com DDD, de 6 a 14 dígitos, ou deixe em branco.",
  start: "Informe um número inteiro entre 1 e 999999999.",
};
const commonRefusals: Record<string, string> = {
  DEMONSTRATION_READ_ONLY:
    "A empresa de demonstração é só leitura. Escolha uma empresa declarada para configurar a NF-e.",
  ACCESS_DENIED: "Somente proprietários e administradores com acesso à empresa alteram a NF-e.",
};
const profileMessages: Record<string, string> = {
  ...commonRefusals,
  NFE_PROFILE_INVALID: "Confira os campos destacados.",
  NFE_PROFILE_CHANGED:
    "O perfil NF-e mudou enquanto você editava. Cancele para ver a versão atual, ou salve de novo para substituí-la pelos dados do formulário.",
};
const startMessages: Record<string, string> = {
  ...commonRefusals,
  NFE_START_LOCKED:
    "A plataforma já reservou um número nesta série; o número inicial não muda mais.",
  NFE_PROFILE_REQUIRED: "Salve o perfil NF-e antes de definir a numeração.",
  NFE_PROFILE_INVALID: nfeFieldMessages.start,
};
/** The field a refusal of the server names, or "" when it names none. */
export function refusedField(error: unknown): string {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  return data && typeof data === "object" && "field" in data && typeof data.field === "string"
    ? data.field
    : "";
}

const taxRegimeLabels: Record<string, string> = {
  "1": "1 — Simples Nacional",
  "3": "3 — Regime normal",
};
const taxRegimeHelp =
  "Simples Nacional ou regime normal. Excesso de sublimite (CRT 2) e MEI (CRT 4) ainda não emitem.";
const empty = { stateRegistration: "", taxRegime: "3", series: "1", cityCode: "", phone: "" };
type Draft = typeof empty;

/**
 * The company's NF-e profile (ADR 0016, §8): every member with access to the company reads it;
 * owners and admins change it. Hiding the form is guidance only, `saveProfile` decides.
 */
export function NfeProfileCard({
  scope,
  manage,
  demonstration,
  archived = false,
}: {
  scope: NfeScope;
  /** Owner or admin of the organization, as `consoleCompany.context` answered. */
  manage: boolean;
  demonstration: boolean;
  /** Archived company (#1040): the profile is only read. */
  archived?: boolean;
}) {
  const profile = useQuery(api.nfeIssuanceConsole.profile, scope);
  const [editing, setEditing] = useState(false);
  const editable = manage && !demonstration && !archived;
  const who = demonstration
    ? "A empresa de demonstração não tem perfil NF-e."
    : archived
      ? "O perfil NF-e de uma empresa arquivada não pode ser alterado."
      : manage
        ? null
        : "Somente proprietários e administradores alteram o perfil NF-e.";
  return (
    <Card
      title="Perfil NF-e"
      description="Dados do emitente que a empresa não guarda no cadastro. Cada emissão congela o perfil do momento em que foi aceita."
      actions={
        editable && profile && !editing ? (
          <Button onClick={() => setEditing(true)}>Editar perfil</Button>
        ) : null
      }
    >
      {profile === undefined ? (
        <SkeletonBlock label="Carregando o perfil NF-e…" lines={2} />
      ) : editing || (profile === null && editable) ? (
        <ProfileForm
          scope={scope}
          profile={profile}
          onDone={() => setEditing(false)}
          cancellable={!!profile}
        />
      ) : profile === null ? (
        <p className="ui-help">
          A empresa ainda não tem perfil NF-e, e a API recusa a emissão com
          <code className="ui-mono"> NFE_PROFILE_REQUIRED</code> até que ele exista. {who ?? ""}
        </p>
      ) : (
        <div className="ui-stack">
          <DescriptionList
            items={[
              {
                term: "Inscrição estadual",
                value: <span className="ui-mono">{profile.stateRegistration}</span>,
              },
              {
                term: "Regime tributário (CRT)",
                value: taxRegimeLabels[profile.taxRegime] ?? profile.taxRegime,
              },
              { term: "Série", value: <span className="ui-mono">{profile.series}</span> },
              {
                term: "Município (código IBGE)",
                value: <span className="ui-mono">{profile.cityCode}</span>,
              },
              {
                term: "Telefone",
                value: profile.phone ? <span className="ui-mono">{profile.phone}</span> : "—",
              },
              { term: "Atualizado em", value: formatDateTime(profile.updatedAt) },
            ]}
          />
          {who ? <p className="ui-help">{who}</p> : null}
        </div>
      )}
    </Card>
  );
}

function ProfileForm({
  scope,
  profile,
  onDone,
  cancellable,
}: {
  scope: NfeScope;
  profile: Profile | null;
  onDone: () => void;
  cancellable: boolean;
}) {
  const save = useMutation(api.nfeIssuanceConsole.saveProfile);
  const [draft, setDraft] = useState<Draft>(() =>
    profile
      ? {
          stateRegistration: profile.stateRegistration,
          taxRegime: profile.taxRegime,
          series: profile.series,
          cityCode: profile.cityCode,
          phone: profile.phone ?? "",
        }
      : empty,
  );
  // The version the person started from: a change by someone else in between is refused
  // (`NFE_PROFILE_CHANGED`) instead of silently overwritten.
  const [base, setBase] = useState(profile?.version ?? 0);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (field: Field) => (value: string) => setDraft((d) => ({ ...d, [field]: value }));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFeedback(null);
    setErrors({});
    setBusy(true);
    try {
      const phone = draft.phone.trim();
      const result = await save({
        ...scope,
        stateRegistration: draft.stateRegistration,
        taxRegime: draft.taxRegime,
        series: draft.series,
        cityCode: draft.cityCode,
        ...(phone ? { phone } : {}),
        expectedVersion: base,
      });
      setBase(result.version);
      if (cancellable) onDone();
      else
        setFeedback({
          error: false,
          text: result.changed ? "Perfil NF-e salvo." : "Nada mudou no perfil NF-e.",
        });
    } catch (error) {
      const code = errorCode(error);
      const field = refusedField(error);
      if (code === "NFE_PROFILE_INVALID" && Object.hasOwn(nfeFieldMessages, field)) {
        setErrors({ [field]: nfeFieldMessages[field as Field] });
        document.getElementById(`nfe-profile-${field}`)?.focus();
      }
      if (code === "NFE_PROFILE_CHANGED") setBase(profile?.version ?? base);
      setFeedback({
        error: true,
        text: messageForError(
          error,
          profileMessages,
          "Não foi possível salvar. Confira sua conexão e tente novamente.",
          REFUSED_FALLBACK,
        ),
      });
    } finally {
      setBusy(false);
    }
  }
  const field = (
    id: Field,
    label: string,
    props: { help?: string; optional?: boolean; maxLength?: number; inputMode?: "numeric" | "tel" },
  ) => (
    <FormField
      id={`nfe-profile-${id}`}
      label={label}
      help={props.help}
      error={errors[id]}
      optional={props.optional}
    >
      <Input
        {...controlProps(`nfe-profile-${id}`, errors[id], props.help)}
        className="ui-mono"
        value={draft[id]}
        onChange={(e) => set(id)(e.target.value)}
        disabled={busy}
        maxLength={props.maxLength}
        inputMode={props.inputMode}
        autoComplete="off"
      />
    </FormField>
  );
  return (
    <form
      onSubmit={submit}
      aria-busy={busy}
      className="ui-form"
      noValidate
      aria-label="Perfil NF-e"
    >
      <div className="company-form-grid">
        <div data-span={3}>
          {field("stateRegistration", "Inscrição estadual", {
            maxLength: 20,
            inputMode: "numeric",
          })}
        </div>
        <div data-span={3}>
          <FormField
            id="nfe-profile-taxRegime"
            label="Regime tributário (CRT)"
            help={taxRegimeHelp}
            error={errors.taxRegime}
          >
            <Select
              {...controlProps("nfe-profile-taxRegime", errors.taxRegime, taxRegimeHelp)}
              value={draft.taxRegime}
              onChange={(e) => set("taxRegime")(e.target.value)}
              disabled={busy}
            >
              <option value="1">{taxRegimeLabels["1"]}</option>
              <option value="3">{taxRegimeLabels["3"]}</option>
            </Select>
          </FormField>
        </div>
        <div data-span={2}>
          {field("series", "Série", { help: "De 0 a 889.", maxLength: 3, inputMode: "numeric" })}
        </div>
        <div data-span={4}>
          {field("cityCode", "Município (código IBGE)", {
            help: "Sete dígitos; os dois primeiros são os da UF da empresa.",
            maxLength: 7,
            inputMode: "numeric",
          })}
        </div>
        <div data-span={3}>
          {field("phone", "Telefone", { optional: true, maxLength: 20, inputMode: "tel" })}
        </div>
      </div>
      {feedback && (
        <Callout
          tone={feedback.error ? "danger" : "success"}
          role={feedback.error ? "alert" : "status"}
        >
          <p>{feedback.text}</p>
        </Callout>
      )}
      <div className="ui-actions">
        <Button type="submit" variant="primary" loading={busy} loadingLabel="Salvando…">
          Salvar perfil NF-e
        </Button>
        {cancellable ? (
          <Button variant="ghost" onClick={onDone} disabled={busy}>
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Sandbox numbering of the NF-e: the first number of a series changes only until the platform
 * reserves one (`NFE_START_LOCKED`); the server enforces it, the form explains it.
 */
export function NfeNumbering({
  scope,
  manage,
  demonstration,
  archived = false,
}: {
  scope: NfeScope;
  manage: boolean;
  demonstration: boolean;
  archived?: boolean;
}) {
  const rows = useQuery(api.nfeIssuanceConsole.sequences, scope);
  const setStart = useMutation(api.nfeIssuanceConsole.setStart);
  const [selected, setSelected] = useState(""),
    [start, setStartValue] = useState(""),
    [busy, setBusy] = useState(false),
    [fieldError, setFieldError] = useState(""),
    [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const body = () => {
    if (rows === undefined) return <SkeletonBlock label="Carregando a numeração…" lines={2} />;
    const open = rows.filter((row) => !row.locked);
    const target = open.find((row) => row.series === selected) ?? open[0];
    async function submit(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      if (!target || busy) return;
      setFeedback(null);
      const value = start.trim();
      if (!/^[1-9]\d{0,8}$/.test(value)) {
        setFieldError(value ? nfeFieldMessages.start : "Informe o número inicial da série.");
        document.getElementById("nfe-start-number")?.focus();
        return;
      }
      setFieldError("");
      setBusy(true);
      try {
        const result = await setStart({ ...scope, series: target.series, start: Number(value) });
        setFeedback({
          error: false,
          text: result.changed
            ? `A série ${result.series} começa no número ${result.start}.`
            : "O número inicial já era esse.",
        });
      } catch (error) {
        const text = messageForError(
          error,
          startMessages,
          "Não foi possível salvar. Confira sua conexão e tente novamente.",
          REFUSED_FALLBACK,
        );
        if (errorCode(error) === "NFE_PROFILE_INVALID") setFieldError(text);
        else setFeedback({ error: true, text });
      } finally {
        setBusy(false);
      }
    }
    const help =
      "Se a empresa já emitiu NF-e com esta série fora da plataforma, informe o próximo número livre. Ele trava na primeira emissão da série.";
    return (
      <div className="ui-stack">
        {rows.length === 0 ? (
          <p className="ui-help">
            {archived
              ? "Sem perfil NF-e, não há numeração."
              : "Salve o perfil NF-e para ver a numeração da série."}
          </p>
        ) : (
          <ul className="company-rows company-rows--inset">
            {rows.map((row: Sequence) => (
              <li key={row.series}>
                <p className="company-row__title">
                  Série {row.series} · Sandbox{" "}
                  <StatusBadge tone={row.locked ? "warning" : "success"}>
                    {row.locked ? "Numeração em uso" : "Número inicial livre"}
                  </StatusBadge>
                </p>
                <p className="company-row__meta">
                  Começa em {row.start} · próximo número {row.next}
                  {row.startSetAt ? ` · início definido em ${formatDateTime(row.startSetAt)}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
        {demonstration ? null : !manage || archived ? (
          <p className="ui-help">
            {archived
              ? "O número inicial de uma empresa arquivada não pode ser alterado."
              : "Somente proprietários e administradores definem o número inicial."}
          </p>
        ) : rows.length > 0 && open.length === 0 ? (
          <p className="ui-help">
            Todas as séries já têm número reservado: o início não muda mais.
          </p>
        ) : target ? (
          <form onSubmit={submit} aria-busy={busy} className="ui-form" noValidate>
            <div className="company-form-grid">
              <div data-span={2}>
                <FormField id="nfe-start-series" label="Série">
                  <Select
                    {...controlProps("nfe-start-series")}
                    value={target.series}
                    disabled={busy}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {open.map((row) => (
                      <option key={row.series} value={row.series}>
                        Série {row.series}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>
              <div data-span={4}>
                <FormField
                  id="nfe-start-number"
                  label="Número inicial"
                  error={fieldError}
                  help={help}
                >
                  <Input
                    {...controlProps("nfe-start-number", fieldError, help)}
                    className="ui-mono"
                    value={start}
                    onChange={(e) => setStartValue(e.target.value)}
                    disabled={busy}
                    maxLength={9}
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
                <p>{feedback.text}</p>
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
  };
  return (
    <Card
      title="Numeração do sandbox"
      description="Série e número são reservados quando a API aceita a emissão e nunca se repetem, nem quando a nota é rejeitada."
    >
      {body()}
    </Card>
  );
}
