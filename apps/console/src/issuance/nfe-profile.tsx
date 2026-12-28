import { useRef, useState, type FormEvent } from "react";
import { useAction, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "../lib/convex-query";
import { REFUSED_FALLBACK, errorCode, messageForError } from "../lib/errors";
import { controlProps, useFocusOnRequest } from "../lib/field";
import { formatDateTime, formatBytes } from "../lib/format";
import { useOpenForm } from "../lib/open-form";
import { focusLost } from "../lib/screen";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { Button, buttonClass } from "../ui/button";
import { Icon } from "../ui/icons";
import { FormField, Input, Select } from "../ui/form";
import { Callout, Card, DescriptionList, SkeletonBlock, StatusBadge } from "../ui/layout";
import { useStartNumber } from "./start-number";

type Profile = NonNullable<FunctionReturnType<typeof api.nfeIssuanceConsole.profile>>;
type Sequence = FunctionReturnType<typeof api.nfeIssuanceConsole.sequences>[number];
export type NfeScope = { organizationId: Id<"organizations">; companyId: Id<"companies"> };
type Field = "stateRegistration" | "taxRegime" | "regularIbsCbs" | "series" | "cityCode" | "phone";

/** `NFE_PROFILE_INVALID` names the refused field; each one says what the server accepts. */
export const nfeFieldMessages: Record<Field | "start", string> = {
  stateRegistration: "Informe a inscrição estadual com 2 a 14 dígitos (pontos e traços saem).",
  taxRegime: "Escolha o Simples Nacional (CRT 1) ou o regime normal (CRT 3).",
  regularIbsCbs: "O regime regular do IBS e da CBS só se declara no Simples Nacional (CRT 1).",
  series: "Informe uma série de 0 a 889.",
  cityCode: "Informe o código IBGE de 7 dígitos de um município da UF da empresa.",
  phone: "Informe o telefone com DDD, de 6 a 14 dígitos, ou deixe em branco.",
  start: "Informe um número inteiro entre 1 e 999999999.",
};
/** The series of the profile and of the voiding, which only names series issued here. */
export const SERIES_HELP = "De 0 a 889.";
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
/** The refusal names the series: by the time it arrives, the form may show another one. */
const startMessages = (series: string): Record<string, string> => ({
  ...commonRefusals,
  NFE_START_LOCKED: `A plataforma já reservou um número na série ${series}; o número inicial não muda mais.`,
  NFE_PROFILE_REQUIRED: "Salve o perfil NF-e antes de definir a numeração.",
  NFE_PROFILE_INVALID: nfeFieldMessages.start,
});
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
/** How the Simples pays IBS and CBS: `regularIbsCbs` of the profile, "sim" in the form. */
const ibsCbsLabels = {
  nao: "Dentro do Simples Nacional",
  sim: "Pelo regime regular",
} as const;
const ibsCbsHelp =
  "Escolha o regime regular só se a empresa fez essa opção. Ela decide o grupo de IBS e CBS que cada item da nota leva.";
const empty = {
  stateRegistration: "",
  taxRegime: "3",
  regularIbsCbs: "nao",
  series: "1",
  cityCode: "",
  phone: "",
};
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
  // What the save did, said here: the form leaves as soon as the profile is saved.
  const [saved, setSaved] = useState("");
  const [closed, setClosed] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  // Editing takes the place of its button, which comes back when the form closes.
  const edit = useRef<HTMLButtonElement>(null);
  useOpenForm(editing, "nfe-profile-stateRegistration", () => edit.current ?? title.current);
  // The form takes the focus with it. On the first profile it leaves with the server's new profile,
  // not with the answer; whoever moved on to another control stays there.
  useFocusOnRequest(profile && !editing ? closed : null, () => {
    if (focusLost()) title.current?.focus();
  });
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
      titleRef={title}
      description="Dados do emitente que a empresa não guarda no cadastro. Cada emissão congela o perfil do momento em que foi aceita."
      actions={
        editable && profile && !editing ? (
          <Button
            ref={edit}
            onClick={() => {
              setSaved("");
              setEditing(true);
            }}
          >
            Editar perfil
          </Button>
        ) : null
      }
    >
      {profile === undefined ? (
        <SkeletonBlock label="Carregando o perfil NF-e…" lines={2} />
      ) : editing || (profile === null && editable) ? (
        <ProfileForm
          scope={scope}
          profile={profile}
          onDone={(message) => {
            setSaved(message);
            setEditing(false);
            setClosed((n) => n + 1);
          }}
          cancellable={!!profile}
        />
      ) : profile === null ? (
        <p className="ui-help">
          A empresa ainda não tem perfil NF-e, e a API recusa a emissão com
          <code className="ui-mono"> NFE_PROFILE_REQUIRED</code> até que ele exista. {who ?? ""}
        </p>
      ) : (
        <div className="ui-stack">
          {saved ? (
            <Callout tone="success" role="status">
              <p>{saved}</p>
            </Callout>
          ) : null}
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
              ...(profile.taxRegime === "1"
                ? [
                    {
                      term: "IBS e CBS",
                      value: ibsCbsLabels[profile.regularIbsCbs ? "sim" : "nao"],
                    },
                  ]
                : []),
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
  /** Saved, with what to say, or given up, with nothing. */
  onDone: (message: string) => void;
  cancellable: boolean;
}) {
  const save = useMutation(api.nfeIssuanceConsole.saveProfile);
  const [draft, setDraft] = useState<Draft>(() =>
    profile
      ? {
          stateRegistration: profile.stateRegistration,
          taxRegime: profile.taxRegime,
          regularIbsCbs: profile.regularIbsCbs ? "sim" : "nao",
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
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (field: Field) => (value: string) => setDraft((d) => ({ ...d, [field]: value }));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFailure("");
    setErrors({});
    setBusy(true);
    try {
      const phone = draft.phone.trim();
      const result = await save({
        ...scope,
        stateRegistration: draft.stateRegistration,
        taxRegime: draft.taxRegime,
        // The choice is hidden outside the Simples, so it is not sent either.
        ...(draft.taxRegime === "1" && draft.regularIbsCbs === "sim"
          ? { regularIbsCbs: true }
          : {}),
        series: draft.series,
        cityCode: draft.cityCode,
        ...(phone ? { phone } : {}),
        expectedVersion: base,
      });
      setBase(result.version);
      onDone(result.changed ? "Perfil NF-e salvo." : "Nada mudou no perfil NF-e.");
    } catch (error) {
      const code = errorCode(error);
      const field = refusedField(error);
      if (code === "NFE_PROFILE_INVALID" && Object.hasOwn(nfeFieldMessages, field)) {
        setErrors({ [field]: nfeFieldMessages[field as Field] });
        document.getElementById(`nfe-profile-${field}`)?.focus();
      }
      if (code === "NFE_PROFILE_CHANGED") setBase(profile?.version ?? base);
      setFailure(
        messageForError(
          error,
          profileMessages,
          "Não foi possível salvar. Confira sua conexão e tente novamente.",
          REFUSED_FALLBACK,
        ),
      );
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
        {draft.taxRegime === "1" ? (
          <div data-span={6}>
            <FormField
              id="nfe-profile-regularIbsCbs"
              label="IBS e CBS"
              help={ibsCbsHelp}
              error={errors.regularIbsCbs}
            >
              <Select
                {...controlProps("nfe-profile-regularIbsCbs", errors.regularIbsCbs, ibsCbsHelp)}
                value={draft.regularIbsCbs}
                onChange={(e) => set("regularIbsCbs")(e.target.value)}
                disabled={busy}
              >
                <option value="nao">{ibsCbsLabels.nao}</option>
                <option value="sim">{ibsCbsLabels.sim}</option>
              </Select>
            </FormField>
          </div>
        ) : null}
        <div data-span={2}>
          {field("series", "Série", { help: SERIES_HELP, maxLength: 3, inputMode: "numeric" })}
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
      {failure && (
        <Callout tone="danger" role="alert">
          <p>{failure}</p>
        </Callout>
      )}
      <div className="ui-actions">
        <Button type="submit" variant="primary" loading={busy} loadingLabel="Salvando…">
          Salvar perfil NF-e
        </Button>
        {cancellable ? (
          <Button variant="ghost" onClick={() => onDone("")} disabled={busy}>
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** `MAX_DANFE_LOGO_BYTES` of `@freecorps/fiscal-nfe`: the form says it, `setLogo` decides. */
const LOGO_MAX_BYTES = 128 * 1024;
const logoMessages: Record<string, string> = {
  ...commonRefusals,
  ACCESS_DENIED:
    "Somente proprietários e administradores com acesso à empresa alteram a logomarca.",
  NFE_PROFILE_REQUIRED: "Salve o perfil NF-e antes de enviar a logomarca.",
  NFE_LOGO_INVALID:
    "O DANFE não aceita esta imagem. Envie um PNG ou JPEG comum, sem animação, com até 1 milhão de pixels e 2000 de lado.",
  NFE_LOGO_INCOMPLETE:
    "O arquivo da imagem está incompleto ou danificado. Exporte a logomarca de novo e envie outra vez.",
  NFE_LOGO_TOO_LARGE: "A imagem passa de 128 KB. Reduza o tamanho e envie de novo.",
  COMPANY_ARCHIVED: "A logomarca de uma empresa arquivada não pode ser alterada.",
};

/** A data URL, the only image source the console's CSP accepts besides its own files. */
function dataUrl(bytes: ArrayBuffer, format: "png" | "jpeg") {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000)
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return `data:image/${format};base64,${btoa(binary)}`;
}

/**
 * The logo printed on the DANFE of the NF-e the company issues here (#1129). Imported and
 * captured notes never get it; the server decides that, and who may change the logo.
 */
export function NfeLogoCard({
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
  const logo = useQuery(api.nfeIssuanceConsole.logo, scope);
  const profile = useQuery(api.nfeIssuanceConsole.profile, scope);
  const setLogo = useAction(api.nfeLogoWorker.setLogo);
  const removeLogo = useMutation(api.nfeIssuanceConsole.removeLogo);
  const [busy, setBusy] = useState(false),
    [fileName, setFileName] = useState(""),
    [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const editable = manage && !demonstration && !archived && !!profile;
  async function run(action: () => Promise<string>) {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      setFeedback({ error: false, text: await action() });
    } catch (error) {
      setFeedback({
        error: true,
        text: messageForError(
          error,
          logoMessages,
          "Não foi possível salvar. Confira sua conexão e tente novamente.",
          REFUSED_FALLBACK,
        ),
      });
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = (form.elements.namedItem("logo") as HTMLInputElement | null)?.files?.[0];
    if (!file) {
      setFeedback({ error: true, text: "Escolha uma imagem PNG ou JPEG." });
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setFeedback({ error: true, text: logoMessages.NFE_LOGO_TOO_LARGE! });
      return;
    }
    await run(async () => {
      const result = await setLogo({ ...scope, bytes: await file.arrayBuffer() });
      form.reset();
      setFileName("");
      return result.changed
        ? "Logomarca salva. Os próximos DANFEs das NF-e emitidas saem com ela."
        : "Esta já é a logomarca da empresa.";
    });
  }
  const who = demonstration
    ? "A empresa de demonstração não tem logomarca."
    : archived
      ? logoMessages.COMPANY_ARCHIVED
      : !manage
        ? "Somente proprietários e administradores alteram a logomarca."
        : profile === null
          ? logoMessages.NFE_PROFILE_REQUIRED
          : null;
  return (
    <Card
      title="Logomarca no DANFE"
      description="Sai no quadro do emitente do DANFE das NF-e que a empresa emite aqui. Notas importadas ou capturadas de fornecedores nunca recebem a logomarca."
    >
      {logo === undefined || profile === undefined ? (
        <SkeletonBlock label="Carregando a logomarca…" lines={2} />
      ) : (
        <div className="ui-stack">
          {logo ? (
            <div className="ui-stack">
              <img
                src={dataUrl(logo.bytes, logo.format)}
                alt="Logomarca atual do DANFE"
                className="nfe-logo-preview"
              />
              <p className="ui-help">
                {logo.format.toUpperCase()} de {logo.width} × {logo.height} pixels,{" "}
                {formatBytes(logo.size)} · enviada em {formatDateTime(logo.updatedAt)}
              </p>
            </div>
          ) : (
            <p className="ui-help">Sem logomarca: o DANFE sai só com o nome e o endereço.</p>
          )}
          {editable ? (
            <form onSubmit={submit} aria-busy={busy} className="ui-form" noValidate>
              <div className="ui-field">
                <label className="ui-label" htmlFor="nfe-logo-file">
                  Imagem
                </label>
                <div className="company-file">
                  <input
                    id="nfe-logo-file"
                    name="logo"
                    type="file"
                    accept="image/png,image/jpeg"
                    disabled={busy}
                    aria-describedby="nfe-logo-name nfe-logo-help"
                    onChange={(event) => setFileName(event.target.files?.[0]?.name ?? "")}
                  />
                  <span className={buttonClass({ size: "sm" })} aria-hidden="true">
                    <Icon name="upload" />
                    Escolher arquivo
                  </span>
                  <span id="nfe-logo-name" className="company-file__name">
                    {fileName || "Nenhum arquivo escolhido"}
                  </span>
                </div>
                <p id="nfe-logo-help" className="ui-help">
                  PNG ou JPEG de até 128 KB, 1 milhão de pixels (1000 × 1000) e 2000 de lado. A
                  proporção é mantida.
                </p>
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
                <Button type="submit" loading={busy} loadingLabel="Enviando…">
                  {logo ? "Trocar logomarca" : "Enviar logomarca"}
                </Button>
                {logo ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      run(async () =>
                        (await removeLogo(scope)).changed
                          ? "Logomarca retirada. Os próximos DANFEs saem sem ela."
                          : "A empresa já não tinha logomarca.",
                      )
                    }
                  >
                    Retirar logomarca
                  </Button>
                ) : null}
              </div>
            </form>
          ) : who ? (
            <p className="ui-help">{who}</p>
          ) : null}
        </div>
      )}
    </Card>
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
  const profile = useQuery(api.nfeIssuanceConsole.profile, scope);
  const setStart = useMutation(api.nfeIssuanceConsole.setStart);
  const form = useStartNumber(rows, {
    seriesId: "nfe-start-series",
    numberId: "nfe-start-number",
    maxDigits: 9,
    chooseMessage: "Escolha a série.",
    invalidMessage: nfeFieldMessages.start,
    invalidCode: "NFE_PROFILE_INVALID",
    refusals: ({ series }) => startMessages(series),
    saved: ({ series }, start) => `A série ${series} começa no número ${start}.`,
    save: ({ series }, start) => setStart({ ...scope, series, start }),
  });
  const { open, target, lost, busy, seriesError, fieldError, feedback } = form;
  const body = () => {
    if (rows === undefined) return <SkeletonBlock label="Carregando a numeração…" lines={2} />;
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
                  <StatusBadge
                    tone={row.next === null ? "danger" : row.locked ? "warning" : "success"}
                  >
                    {row.next === null
                      ? "Série esgotada"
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
                  {row.startSetAt ? ` · início definido em ${formatDateTime(row.startSetAt)}` : ""}
                </p>
                {row.next === null && !archived && row.series === profile?.series ? (
                  <p className="ui-help">
                    {manage
                      ? "A API recusa novas emissões nesta série. Para continuar emitindo, escolha outra série no perfil NF-e."
                      : "A API recusa novas emissões nesta série até que um proprietário ou administrador escolha outra no perfil NF-e."}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {lost && manage && !archived ? (
          <Callout tone="warning" role="status">
            <p>
              {lost.reserved
                ? `A série ${lost.series} teve um número reservado, e o início dela não muda mais.`
                : `A série ${lost.series} saiu da numeração, porque o perfil NF-e mudou.`}
              {open.length > 0 ? " Escolha a série e informe o número." : ""}
            </p>
          </Callout>
        ) : null}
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
        ) : open.length > 0 ? (
          <form onSubmit={form.submit} aria-busy={busy} className="ui-form" noValidate>
            <div className="company-form-grid">
              <div data-span={2}>
                <FormField id="nfe-start-series" label="Série" error={seriesError}>
                  <Select
                    {...controlProps("nfe-start-series", seriesError)}
                    value={target?.series ?? ""}
                    disabled={busy}
                    onChange={(e) => form.choose(open.find((row) => row.series === e.target.value))}
                  >
                    {target ? null : (
                      <option value="" disabled>
                        Escolha
                      </option>
                    )}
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
                    value={form.start}
                    onChange={(e) => form.type(e.target.value)}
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
