import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { normalizeCnpj, type CompanyAddress } from "@freecorps/contracts/companies";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import { useQueries } from "../lib/convex-query";
import { ErrorSummary, controlProps } from "../lib/field";
import { UsageGuidance } from "../billing/usage-errors";
import { formatCep, formatDate, formatDateTime } from "../lib/format";
import { companyMessages, errorText } from "./company-feedback";
import { errorCode } from "../lib/errors";
import { leaveForm, useLeaveGuard } from "../lib/leave-guard";
import {
  CREATE_ANCHOR,
  CompanyFields,
  companyErrors,
  companyFieldOrder,
  emptyCompany,
  focusCreate,
  useCompanyForm,
  type CompanyValues,
} from "./company-form";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  DescriptionList,
  FormField,
  Input,
  buttonClass,
} from "../ui";

// Registration starts with the CNPJ (#511): the lookup fills name and address for review, each
// field chosen by the person; the manual fill is always one click away. Consulted data lives only
// in this component's state, never in the address bar or the browser's storage.
//
// Each field shows either the consulted value, while its box is ticked and the reviewed lookup
// still applies, or what the person typed (possibly nothing). There is no third state, so text
// from the source is saved as typed only after the person edits it.

type Preview = FunctionReturnType<typeof api.registry.lookupStatus>;
type State = Preview["state"];
/** `failed`: the query failed for another reason; `gone`: the lookup no longer exists for us. */
type Notice = State | "failed" | "gone";
type Field = "name" | "address";
const fieldsOf: Field[] = ["name", "address"];

/** A title read aloud as a notice ends like a sentence; on screen it is a heading, without the period. */
const sentence = (text: string) => (/[.…?!]$/.test(text) ? text : `${text}.`);
const stateCopy: Record<
  Notice,
  { title: string; body?: string; tone: "info" | "warning"; retry?: boolean }
> = {
  pending: {
    tone: "info",
    title: "Consultando o CNPJ na fonte…",
    body: "Os dados aparecem aqui assim que a fonte responder. Se preferir, preencha manualmente.",
  },
  found: { tone: "info", title: "Cadastro encontrado. Revise os dados antes de salvar." },
  not_found: {
    tone: "warning",
    title: "CNPJ não encontrado na base da fonte",
    body: "Cadastros recentes podem ainda não constar na base publicada. Preencha os dados manualmente.",
  },
  unavailable: {
    tone: "warning",
    title: "Não foi possível obter os dados deste CNPJ agora",
    body: "Consulte novamente em alguns minutos ou preencha os dados manualmente.",
    retry: true,
  },
  unsupported_format: {
    tone: "info",
    title: "A fonte ainda não consulta este formato de CNPJ",
    body: "O cadastro aceita o CNPJ alfanumérico: preencha os dados manualmente.",
  },
  quota: {
    tone: "warning",
    title: "A consulta cadastral atingiu o limite do plano",
    body: "O cadastro não depende da consulta: preencha os dados manualmente.",
  },
  expired: {
    tone: "warning",
    title: "Os dados desta consulta venceram",
    body: "Consulte novamente para revisar dados atuais ou preencha os dados manualmente.",
    retry: true,
  },
  gone: {
    tone: "warning",
    title: "Esta consulta não está mais disponível",
    body: "Consulte novamente ou preencha os dados manualmente.",
    retry: true,
  },
  failed: {
    tone: "warning",
    title: "Não foi possível acompanhar esta consulta",
    body: "Consulte novamente ou preencha os dados manualmente.",
    retry: true,
  },
};
/** States after which the consulted values under review no longer apply. */
const voids: Notice[] = [
  "not_found",
  "unavailable",
  "unsupported_format",
  "quota",
  "expired",
  "gone",
];
const addressLine = (a: CompanyAddress) =>
  `${a.street}, ${a.number}${a.complement ? `, ${a.complement}` : ""} · ${a.district} · ${a.city}/${a.state} · CEP ${formatCep(a.postalCode)}`;
const addressKeys = Object.keys(emptyCompany().address) as Array<keyof CompanyAddress>;
/** The CNPJ's letters and digits, without punctuation: formatting alone does not change it. */
const cnpjKey = (value: string) => value.replace(/[^0-9a-z]/gi, "").toUpperCase();
const existingText =
  "Empresa já cadastrada nesta organização. Os dados existentes foram preservados.";
const archivedText =
  "Esta empresa já está cadastrada nesta organização e está arquivada. Os dados e o histórico dela foram preservados.";
const incompleteText = "A fonte devolveu um endereço incompleto. Preencha o endereço manualmente.";
/** The consulted address passes the same checks as a typed one. */
const completeAddress = (data: CompanyValues) =>
  !Object.keys(companyErrors(data)).some((key) => key !== "company-name" && key !== "company-cnpj");

/** One state of the lookup, shown next to its actions; `found` shows the review instead. */
function StateNotice({
  state,
  org,
  actions,
}: {
  state: Notice;
  org: Organization;
  actions: (retry: boolean) => ReactNode;
}) {
  const copy = stateCopy[state];
  if (state === "found") return null;
  return (
    <Callout tone={copy.tone} title={copy.title} actions={actions(copy.retry ?? false)}>
      {state === "quota" ? (
        <>
          <UsageGuidance code="QUOTA_EXCEEDED" org={org} />{" "}
        </>
      ) : null}
      {copy.body}
    </Callout>
  );
}
/**
 * Live state of the lookup on screen, `null` without one. `useQueries` hands a failed query back
 * instead of throwing, so the form reads it in the same render. The server deletes a lookup 24
 * hours after it was made, and its id then reads as denied, as would a lost permission: both say
 * the lookup is no longer available (`gone`). Any other failure only offers a new lookup.
 */
function useLookupStatus(
  organizationId: Organization["id"],
  lookupId: Id<"registryLookups"> | null,
): { state: Notice; preview: Preview | null } | null {
  const result = useQueries(
    lookupId
      ? { status: { query: api.registry.lookupStatus, args: { organizationId, lookupId } } }
      : {},
  ).status as Preview | Error | undefined;
  if (!lookupId) return null;
  if (result instanceof Error) {
    const gone = ["ACCESS_DENIED", "NOT_FOUND"].includes(errorCode(result));
    return { state: gone ? "gone" : "failed", preview: null };
  }
  return { state: result?.state ?? "pending", preview: result ?? null };
}
/**
 * The answer or the failure of `run`, thrown or rejected. The form's handlers await through it:
 * the compiler does not yet handle `try` with `finally`, nor conditionals inside `try`, in a
 * component. A promise is taken as is, without an extra turn before its answer is handled.
 */
function settle<T>(
  run: () => T | PromiseLike<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  let request: Promise<T>;
  try {
    request = Promise.resolve(run());
  } catch (error) {
    request = Promise.reject(error);
  }
  return request.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error }),
  );
}
/** Address subfields copied from the consulted address, with what was typed before them. */
type Copied = { before: CompanyAddress; keys: ReadonlySet<keyof CompanyAddress> };
/** The review block leaves: a focus on its boxes goes to the CNPJ field. */
function focusCnpjOnLeave(node: HTMLFieldSetElement) {
  return () => {
    if (node.contains(document.activeElement)) document.getElementById("company-cnpj")?.focus();
  };
}

export function CreateCompany({
  org,
  headingRef,
  onCancel,
}: {
  org: Organization;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onCancel: () => void;
}) {
  const create = useMutation(api.companies.create),
    lookup = useMutation(api.registry.lookup),
    navigate = useNavigate();
  const form = useCompanyForm();
  const [cnpj, setCnpj] = useState("");
  const [manual, setManual] = useState(false);
  const [consulting, setConsulting] = useState(false);
  const [lookupId, setLookupId] = useState<Id<"registryLookups"> | null>(null);
  const [lookupError, setLookupError] = useState<{ text: string; retry: boolean } | null>(null);
  const [existingCompanyId, setExistingCompanyId] = useState<Id<"companies"> | null>(null),
    [existingNote, setExistingNote] = useState("");
  /**
   * What the person typed; a field without a ticked, current consulted value shows this. With it,
   * the address subfields copied from the consulted address when the person edited one of them,
   * and what was typed before: they leave with the lookup, the edited ones stay. `reverted` says
   * why the consulted values left the fields, shown until the next lookup, and `notice` is the
   * status line. One state, so a handler that resumes after an `await` restores from the copies
   * made meanwhile and says so from them, in the order the updates were asked for.
   */
  const [entry, setEntry] = useState<{
    typed: CompanyValues;
    copied: Copied | null;
    reverted: string;
    notice: string;
  }>(() => ({ typed: emptyCompany(), copied: null, reverted: "", notice: "" }));
  const { typed, reverted, notice } = entry;
  /** A registration whose answer was lost: the server may have saved the company. */
  const [unconfirmed, setUnconfirmed] = useState(false);
  const guard = useLeaveGuard({
    // A CNPJ already registered is no longer something to lose: the form points to its company.
    value: { cnpj: existingCompanyId ? "" : cnpj, typed },
    sent: form.busy || unconfirmed,
    description: form.busy
      ? "O cadastro já foi enviado, e sair não o cancela. Se o servidor o aceitar, a empresa aparece em Empresas."
      : unconfirmed
        ? "Um envio ficou sem resposta, e sair não o cancela. Confira em Empresas se o cadastro foi salvo."
        : "Os dados do cadastro não ficam guardados. Ao sair, o que você preencheu se perde.",
  });
  const setNotice = (text: string) => setEntry((e) => ({ ...e, notice: text }));
  const setReverted = (text: string) => setEntry((e) => ({ ...e, reverted: text }));
  const [use, setUse] = useState<Record<Field, boolean>>({ name: false, address: false });
  /** The found answer under review: its values fill the ticked fields and go with its version. */
  const [reviewed, setReviewed] = useState<Preview | null>(null);
  /** Lookups whose answer stopped applying: their live answer is not reviewed again. */
  const [voided, setVoided] = useState<ReadonlySet<string>>(() => new Set());
  /** The lookup state last acted on (`lookupId:state`), `null` without a lookup on screen. */
  const [seen, setSeen] = useState<string | null>(null);
  /** Key of the attempt without a definitive answer: retrying it returns the same lookup. */
  const attempt = useRef<{ cnpj: string; key: string } | null>(null);
  /** The CNPJ in the field now: an answer for another CNPJ is ignored. */
  const currentCnpj = useRef("");
  const existingRef = useRef<HTMLDivElement>(null);
  /** The CNPJ the lookup on screen was made for. */
  const lookupCnpj = useRef("");
  const status = useLookupStatus(org.id, lookupId);
  const live = status?.state ?? null;
  // The form only exists once asked for, by the button or by the first steps' link.
  useEffect(() => focusCreate(headingRef.current), [headingRef]);

  const data = reviewed?.data ?? null;
  const active = (field: Field) => use[field] && data !== null;
  const values: CompanyValues = {
    name: active("name") ? data!.name : typed.name,
    address: active("address") ? data!.address : typed.address,
  };

  /**
   * The consulted values stop applying: every ticked field goes back to what was typed, said
   * visibly with `reason`.
   */
  function revert(reason = "") {
    const ticked = fieldsOf.some(active);
    setEntry((e) => {
      const address = { ...e.typed.address };
      for (const key of e.copied?.keys ?? []) address[key] = e.copied!.before[key];
      const said = (ticked || e.copied) && reason;
      return {
        typed: e.copied ? { ...e.typed, address } : e.typed,
        copied: null,
        reverted: said ? reason : e.reverted,
        notice: said ? `${reason} Os campos voltaram ao que você digitou.` : e.notice,
      };
    });
    if (reviewed) {
      const id = reviewed.lookupId;
      setVoided((v) => new Set(v).add(id));
    }
    setReviewed(null);
    setUse((u) => (u.name || u.address ? { name: false, address: false } : u));
  }
  /**
   * Ticks the fields with nothing typed (or already showing consulted values); a typed value stays
   * until the person ticks its box. An incomplete consulted address is never ticked by itself.
   * Once per lookup: a later version of the cache is not applied silently.
   */
  function review(found: Preview) {
    if (!found.data || reviewed?.lookupId === found.lookupId || voided.has(found.lookupId)) return;
    const take = {
      name: active("name") || !typed.name.trim(),
      address:
        completeAddress(found.data) &&
        (active("address") || Object.values(typed.address).every((text) => !text.trim())),
    };
    setUse(take);
    setReviewed(found);
    setManual(true);
    if (!completeAddress(found.data))
      setNotice(`${sentence(stateCopy.found.title)} ${incompleteText}`);
  }
  // Each new state of the lookup, adjusted during the render that shows it: announced (a voided
  // lookup that reads found again is not offered for review, so nothing to announce), reviewed
  // when found, and a state that voids the answer under review (expired, deleted, or a newer
  // lookup that found nothing) puts the typed values back.
  const liveKey = status && `${lookupId}:${status.state}`;
  if (liveKey !== seen) {
    setSeen(liveKey);
    if (status) {
      const found = status.state === "found";
      if (!(found && lookupId && voided.has(lookupId)))
        setNotice(sentence(stateCopy[status.state].title));
      if (found && status.preview) review(status.preview);
      if (voids.includes(status.state) && reviewed)
        revert("Os dados consultados deixaram de valer.");
    }
  }

  function showManual() {
    setManual(true);
    requestAnimationFrame(() => document.getElementById("company-name")?.focus());
  }
  async function consult() {
    if (consulting) return;
    const normalized = normalizeCnpj(cnpj);
    if (!normalized)
      return form.refuse({
        "company-cnpj": cnpj.trim() ? companyMessages.INVALID_CNPJ! : "Informe o CNPJ da empresa.",
      });
    form.clear();
    if (attempt.current?.cnpj !== normalized)
      attempt.current = { cnpj: normalized, key: crypto.randomUUID() };
    const key = attempt.current.key;
    setConsulting(true);
    setLookupError(null);
    setExistingCompanyId(null);
    setReverted("");
    setLookupId(null);
    setNotice("");
    lookupCnpj.current = cnpjKey(normalized);
    const stale = () => cnpjKey(currentCnpj.current) !== cnpjKey(normalized);
    const outcome = await settle(() => lookup({ organizationId: org.id, cnpj, key }));
    setConsulting(false);
    if (outcome.ok) {
      const result = outcome.value;
      attempt.current = null;
      if (stale()) return;
      if (result.kind === "existing") {
        revert();
        showExisting(result);
      } else setLookupId(result.lookupId);
      return;
    }
    const error = outcome.error;
    // A server refusal ends the attempt; a lost answer keeps its key for the retry.
    const lost = !(error instanceof ConvexError);
    if (!lost) attempt.current = null;
    if (stale()) return;
    revert("A nova consulta não foi concluída.");
    const code = errorCode(error);
    if (code === "INVALID_CNPJ") form.refuse({ "company-cnpj": companyMessages.INVALID_CNPJ! });
    else
      setLookupError({
        retry: lost,
        text:
          code === "RATE_LIMITED"
            ? "Muitas consultas em pouco tempo. Aguarde um minuto para consultar de novo ou preencha os dados manualmente."
            : lost
              ? "Não foi possível confirmar a consulta. Consultar de novo retoma a mesma solicitação, sem nova cobrança."
              : errorText(error),
      });
  }
  /**
   * The consulting buttons are disabled while consulting, and retry buttons leave with their
   * notice: the focus goes to the CNPJ field first.
   */
  function consultAgain() {
    document.getElementById("company-cnpj")?.focus();
    void consult();
  }
  /** The CNPJ is of a company already here: the way on is its page. */
  function showExisting(company: { companyId: Id<"companies">; archived?: true }) {
    const text = company.archived ? archivedText : existingText;
    setExistingCompanyId(company.companyId);
    setExistingNote(text);
    setNotice(text);
  }
  function choose(field: Field, checked: boolean) {
    setUse((u) => ({ ...u, [field]: checked }));
  }
  function edit(key: "name" | keyof CompanyAddress, value: string) {
    const field: Field = key === "name" ? "name" : "address";
    // The edited text, over what the field showed, becomes the person's own value. Editing one
    // subfield of the consulted address copies the others, remembered as copied.
    const consulted = key !== "name" && active("address") ? data!.address : null;
    setEntry((e) => {
      const { typed: t, copied: earlier } = e;
      if (key === "name") return { ...e, typed: { ...t, name: value } };
      let copies = earlier;
      if (consulted) {
        // A second copy (re-ticked, edited again) keeps what the person had typed before the
        // first one: subfields still marked as copied hold source text, not their own.
        const before = { ...t.address };
        for (const other of earlier?.keys ?? []) before[other] = earlier!.before[other];
        copies = { before, keys: new Set(addressKeys.filter((other) => other !== key)) };
      } else if (earlier?.keys.has(key)) {
        const keys = new Set(earlier.keys);
        keys.delete(key);
        copies = { ...earlier, keys };
      }
      return {
        ...e,
        typed: { ...t, address: { ...(consulted ?? t.address), [key]: value } },
        copied: copies,
      };
    });
    if (active(field)) {
      setUse((u) => ({ ...u, [field]: false }));
      setNotice(
        `${field === "name" ? "Nome alterado" : "Endereço alterado"}: será salvo como valor digitado, sem a origem da consulta.`,
      );
    }
  }
  function changeCnpj(value: string) {
    setCnpj(value);
    currentCnpj.current = value;
    // Punctuation alone keeps the CNPJ, its lookup and what was consulted.
    if (cnpjKey(value) === lookupCnpj.current && (lookupId || reviewed || existingCompanyId))
      return;
    revert("O CNPJ mudou e os dados consultados deixaram de valer.");
    setLookupId(null);
    setExistingCompanyId(null);
    setLookupError(null);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.busy || consulting || awaiting) return;
    if (!manual) return void consult();
    setExistingCompanyId(null);
    setReverted("");
    const input = { cnpj, ...values };
    const found = companyErrors(input);
    if (Object.keys(found).length) return form.refuse(found);
    const fields = fieldsOf.filter(active);
    const registry =
      reviewed && reviewed.cacheVersion !== null && fields.length
        ? { lookupId: reviewed.lookupId, expectedCacheVersion: reviewed.cacheVersion, fields }
        : undefined;
    form.clear();
    form.setBusy(true);
    const saved = await settle(() =>
      create({ organizationId: org.id, ...input, ...(registry && { registry }) }),
    );
    setUnconfirmed(!saved.ok && !(saved.error instanceof ConvexError));
    if (saved.ok && saved.value.reused) {
      // Nothing typed was saved, so an exit waiting for the answer still waits. The way on is the
      // existing company, which takes the CNPJ out of the guarded value.
      guard.release({ cnpj: "", typed });
      form.setBusy(false);
      showExisting(saved.value);
      // The save button leaves; the focus goes to the company that already exists.
      requestAnimationFrame(() => existingRef.current?.querySelector("a")?.focus());
      return;
    }
    if (saved.ok && !guard.finish({ cnpj, typed })) return form.setBusy(false);
    const companyId = saved.ok ? saved.value.companyId : null;
    const outcome = companyId
      ? await settle(() =>
          navigate({
            to: "/app/$organizationSlug/companies/$companyId",
            params: { organizationSlug: org.slug, companyId },
          }),
        )
      : saved;
    form.setBusy(false);
    if (outcome.ok) return;
    const error = outcome.error;
    const code = errorCode(error);
    // A lookup deleted after 24 hours reads as denied: the same way out as a changed cache.
    if (registry && (code === "REGISTRY_CHANGED" || code === "ACCESS_DENIED"))
      revert("Os dados consultados mudaram ou venceram. Nada foi salvo.");
    else if (
      registry?.fields.includes("address") &&
      ["INVALID_ADDRESS", "INVALID_COMPANY"].includes(code)
    )
      form.refuse(
        {},
        "O endereço consultado está incompleto ou fora do padrão. Desmarque “Usar endereço” e complete os campos manualmente.",
      );
    else form.reject(error);
  }
  const retryButton = (
    <Button
      size="sm"
      icon="search"
      loading={consulting}
      loadingLabel="Consultando…"
      onClick={consultAgain}
    >
      Consultar novamente
    </Button>
  );
  const stateActions = (retry: boolean) => (
    <>
      {retry ? retryButton : null}
      {manual ? null : (
        <Button size="sm" onClick={showManual}>
          Preencher manualmente
        </Button>
      )}
    </>
  );
  // One "Preencher manualmente" at a time: the notice's, when there is one.
  const noticeShown = Boolean(lookupError) || (live !== null && live !== "found");
  // A lookup still running would make a save send the previous one's version for nothing.
  const awaiting = live === "pending";
  return (
    <Card
      id={CREATE_ANCHOR}
      title="Cadastrar uma empresa"
      titleRef={headingRef}
      description="Comece pelo CNPJ: a consulta preenche nome e endereço para você revisar. Um CNPJ já cadastrado abre a mesma empresa, preservando os dados existentes."
    >
      <form className="ui-form" onSubmit={submit} aria-busy={form.busy} noValidate>
        <ErrorSummary
          id="create-company-errors"
          title="A empresa não foi salva"
          errors={form.errors}
          fields={companyFieldOrder}
          general={form.general}
          focusKey={form.attempt}
        />
        <p className="ui-visually-hidden" role="status">
          {notice}
        </p>
        <div className="company-form-grid">
          <div data-span={2}>
            <FormField
              id="company-cnpj"
              label="CNPJ"
              error={form.errors["company-cnpj"]}
              help="Numérico ou alfanumérico, com ou sem pontuação."
            >
              <Input
                {...controlProps("company-cnpj", form.errors["company-cnpj"], true)}
                className="ui-mono"
                name="cnpj"
                value={cnpj}
                onChange={(event) => changeCnpj(event.target.value)}
                // Enter in the CNPJ always consults; saving is the button's.
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  void consult();
                }}
                readOnly={consulting}
                maxLength={18}
                disabled={form.busy}
                autoCapitalize="characters"
                autoComplete="off"
              />
            </FormField>
          </div>
          <div className="ui-actions">
            <Button
              icon="search"
              variant={manual ? "secondary" : "primary"}
              disabled={form.busy}
              loading={consulting}
              loadingLabel="Consultando…"
              onClick={consultAgain}
            >
              Consultar CNPJ
            </Button>
            {manual || noticeShown || existingCompanyId ? null : (
              <Button onClick={showManual}>Preencher manualmente</Button>
            )}
          </div>
        </div>
        {lookupError ? (
          <Callout tone="warning" role="alert" actions={stateActions(lookupError.retry)}>
            {lookupError.text}
          </Callout>
        ) : null}
        {live ? <StateNotice state={live} org={org} actions={stateActions} /> : null}
        {reverted ? (
          <Callout
            tone="warning"
            role="alert"
            title={reverted}
            actions={noticeShown ? null : retryButton}
          >
            Os campos voltaram ao que você digitou. Consulte o CNPJ novamente para usar os dados da
            fonte.
          </Callout>
        ) : null}
        {existingCompanyId && (
          <div ref={existingRef}>
            <Callout
              tone="info"
              actions={
                <Link
                  className={buttonClass({ size: "sm" })}
                  to="/app/$organizationSlug/companies/$companyId"
                  params={{ organizationSlug: org.slug, companyId: existingCompanyId }}
                >
                  Ver empresa cadastrada
                </Link>
              }
            >
              {existingNote}
            </Callout>
          </div>
        )}
        {reviewed && data ? (
          <fieldset ref={focusCnpjOnLeave} className="company-plain-fieldset company-lookup">
            <legend className="ui-label">Dados consultados</legend>
            <DescriptionList
              items={[
                { term: "Razão social", value: data.name },
                { term: "Situação cadastral", value: data.status },
                { term: "Endereço", value: addressLine(data.address) },
              ]}
            />
            <p className="ui-help">
              Fonte:{" "}
              <a className="ui-link" href={reviewed.sourceUrl} target="_blank" rel="noreferrer">
                OpenCNPJ
              </a>
              {reviewed.consultedAt
                ? `, consultado em ${formatDateTime(reviewed.consultedAt)}`
                : ""}
              {reviewed.sourceUpdatedAt
                ? `; base da Receita Federal de ${formatDate(reviewed.sourceUpdatedAt)}`
                : ""}
              . Situação cadastral não comprova regularidade nem concede acesso fiscal.
            </p>
            {completeAddress(data) ? null : <Callout tone="warning">{incompleteText}</Callout>}
            <Checkbox
              checked={use.name}
              disabled={form.busy}
              onChange={(event) => choose("name", event.target.checked)}
              label="Usar nome"
              help="Preenche o nome da empresa com a razão social consultada. Desmarcar volta ao que você digitou."
            />
            <Checkbox
              checked={use.address}
              disabled={form.busy || !completeAddress(data)}
              onChange={(event) => choose("address", event.target.checked)}
              label="Usar endereço"
              help={
                completeAddress(data)
                  ? "Preenche o endereço com o consultado. Alterar um campo depois salva o endereço como digitado."
                  : "Indisponível: a fonte devolveu um endereço incompleto. Preencha o endereço manualmente."
              }
            />
          </fieldset>
        ) : null}
        {manual ? (
          <div className="company-form-grid">
            <CompanyFields
              values={values}
              onEdit={edit}
              disabled={form.busy}
              errors={form.errors}
            />
          </div>
        ) : null}
        <div className="company-form-footer">
          <p className="ui-help">
            Você pode começar sem certificado. O cadastro não concede acesso fiscal.
          </p>
          <div className="ui-actions">
            <Button disabled={form.busy} onClick={() => leaveForm(onCancel)}>
              Cancelar
            </Button>
            {manual && !existingCompanyId ? (
              <Button
                type="submit"
                variant="primary"
                disabled={consulting || awaiting}
                loading={form.busy}
                loadingLabel="Salvando…"
              >
                Salvar empresa
              </Button>
            ) : null}
          </div>
        </div>
        {guard.dialog}
      </form>
    </Card>
  );
}
