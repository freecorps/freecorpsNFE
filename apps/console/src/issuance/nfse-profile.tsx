import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { useQuery } from "../lib/convex-query";
import { nfseProfileArgs } from "../lib/page-queries";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { ErrorSummary, controlProps, focusField, type FieldErrors } from "../lib/field";
import { ErrorBoundary } from "../lib/route-errors";
import {
  CTRIBMUN_AT_SEFIN_LABEL,
  MAX_ACTIVITIES,
  activityOptionLabels,
  type ActivityOption,
  activityFields,
  activityId,
  apuracaoLabels,
  argsOf,
  comExtChanged,
  comExtLabels,
  draftOf,
  emptyActivity,
  fieldOrder,
  FORMER_SIMPLES_LABEL,
  formerSimplesShown,
  ibsCbsNote,
  pisCofinsFields,
  pisCofinsText,
  profileError,
  profileErrorField,
  regimeLabels,
  simplesLabels,
  validateProfile,
  type Activity,
  type Draft,
} from "./nfse-profile-draft";
import { MunicipalityField, MunicipalityName, TableBoundary } from "./nfse-municipality-field";
import {
  COM_EXT_CHOICES,
  COM_EXT_DEFAULT_CODES,
  COM_EXT_FIELDS,
  comExtChoiceValid,
  type ComExtField,
} from "../../../../platform/convex/lib/nfseProfileRules";
import { DpsNumbering } from "./dps-numbering";
import {
  exchangeRuleIn,
  exchangeRuleText,
  quoteLabels,
  referenceLabels,
  roundingLabels,
} from "./exchange-rule";
import { formatDateTime, formatRate } from "../lib/format";
import { useTodayInBrasilia } from "../lib/product-components";
import { draftDifferences, hasDraft, useFormDraft, type DraftScope } from "../lib/form-drafts";
import { DraftConflictNotice, DraftRecovered } from "../companies/draft-notices";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  ConfirmDialog,
  DescriptionList,
  Disclosure,
  FormField,
  Input,
  Select,
  SkeletonBlock,
  StatusBadge,
  Textarea,
} from "../ui";

type Company = NonNullable<FunctionReturnType<typeof api.companies.get>>;
type Profile = NonNullable<FunctionReturnType<typeof api.nfseProfiles.get>>;

/** Width of each activity field in the six-column grid of the form. */
const activitySpan: Record<(typeof activityFields)[number]["key"], number> = {
  code: 2,
  label: 4,
  cnae: 2,
  lc116Item: 2,
  cTribNac: 2,
  nbs: 3,
  cTribMun: 3,
  ibsCIndOp: 2,
  ibsCst: 2,
  ibsCClassTrib: 2,
  approxTaxFederal: 2,
  approxTaxState: 2,
  approxTaxMunicipal: 2,
};
const draftScope = (org: Organization, company: Company): DraftScope => ({
  membershipId: org.membershipId,
  membershipVersion: org.membershipVersion,
  organizationId: org.id,
  companyId: company.id,
  accessVersion: company.accessVersion,
});
const topLabels: Record<string, string> = {
  municipalRegistration: "Inscrição municipal",
  issuerEmail: "E-mail do prestador",
  municipalityCode: "Código IBGE do município",
  opSimpNac: "Situação no Simples Nacional",
  regApTribSN: "Regime de apuração no Simples Nacional",
  formerSimples: FORMER_SIMPLES_LABEL,
  regEspTrib: "Regime especial de tributação",
  dpsSeries: "Série da DPS",
  campinasDpsSeries: "Série da DPS em Campinas",
  exchangeQuote: "Cotação PTAX",
  exchangeRounding: "Arredondamento em reais",
  exchangeReference: "Data de referência da PTAX",
};
const choiceLabels: Record<string, Record<string | number, string>> = {
  opSimpNac: simplesLabels,
  regApTribSN: apuracaoLabels,
  formerSimples: { "": "Não", yes: "Sim" },
  regEspTrib: regimeLabels,
  exchangeQuote: quoteLabels,
  exchangeRounding: roundingLabels,
  exchangeReference: referenceLabels,
};
/** The conflict's comparison in the form's own words. */
function profileDifferences(theirs: Draft, mine: Draft) {
  return draftDifferences("nfse-profile", theirs, mine).map(({ path, theirs, mine }) => {
    if (path.length === 3) {
      const [, index, key] = path;
      if (key in comExtLabels) {
        const field = key as ComExtField;
        const show = (value: string) =>
          (COM_EXT_CHOICES[field] as Record<string, string>)[value] ?? value;
        return {
          field: `Atividade ${index + 1}: exportação, ${comExtLabels[field].toLowerCase()}`,
          theirs: show(theirs),
          mine: show(mine),
        };
      }
      if (key in activityOptionLabels) {
        const show = (value: string) => (value ? "Sim" : "Não");
        return {
          field: `Atividade ${index + 1}: ${activityOptionLabels[key as ActivityOption]}`,
          theirs: show(theirs),
          mine: show(mine),
        };
      }
      if (key === "pisCofinsCst" || key === "pisCofinsRetention") {
        const options = new Map(pisCofinsFields[key].options);
        const show = (value: string) => options.get(value) ?? (value || "Não informado");
        return {
          field: `Atividade ${index + 1}: ${pisCofinsFields[key].label}`,
          theirs: show(theirs),
          mine: show(mine),
        };
      }
      const label =
        activityFields.find((item) => item.key === key)?.label.replace(" (opcional)", "") ??
        "Descrição padrão do serviço";
      return { field: `Atividade ${index + 1}: ${label}`, theirs, mine };
    }
    const [field] = path;
    const show = (value: string) =>
      choiceLabels[field]?.[value] ?? choiceLabels[field]?.[Number(value)] ?? value;
    return { field: topLabels[field] ?? field, theirs: show(theirs), mine: show(mine) };
  });
}

/**
 * The export group (`comExt`) of an activity: only an export DPS carries it. Closed while it
 * keeps the defaults; opens by itself when a code differs or a field inside has an error, so
 * the error summary can reach it.
 */
function ComExtFields({
  index,
  activity,
  errors,
  onChange,
}: {
  index: number;
  activity: Activity;
  errors: FieldErrors;
  onChange: (field: ComExtField, value: string) => void;
}) {
  const [open, setOpen] = useState(() => comExtChanged(activity));
  // Each refusal is a new `errors` object: one naming a field here reopens the section, even
  // after the person closed it, so the error summary's link reaches the field.
  const [seen, setSeen] = useState(errors);
  if (seen !== errors) {
    setSeen(errors);
    if (COM_EXT_FIELDS.some((field) => errors[activityId(index, field)])) setOpen(true);
  }
  return (
    <Disclosure
      summary={`Exportação: grupo comExt${comExtChanged(activity) ? " (fora do padrão)" : ""}`}
      open={open}
      onOpenChange={setOpen}
    >
      <p className="ui-help">
        O padrão é o que a plataforma sempre enviou: transfronteiriço, sem vínculo, nenhum mecanismo
        de apoio, sem movimentação temporária de bens e sem envio ao MDIC. A plataforma não envia o
        número da declaração de importação ou de exportação.
      </p>
      <div className="company-form-grid">
        {COM_EXT_FIELDS.map((field) => {
          const id = activityId(index, field);
          return (
            <div key={field} data-span={3}>
              <FormField id={id} label={comExtLabels[field]} error={errors[id]}>
                <Select
                  {...controlProps(id, errors[id])}
                  value={activity[field]}
                  onChange={(e) => onChange(field, e.target.value)}
                >
                  {/* A recovered draft may hold a code off the list: show it as it is, so the
                      select and what would be sent agree, and the validation names it. */}
                  {!comExtChoiceValid(field, activity[field]) && (
                    <option value={activity[field]}>
                      {activity[field] || "(vazio)"}: código fora do leiaute
                    </option>
                  )}
                  {Object.entries(COM_EXT_CHOICES[field] as Record<string, string>).map(
                    ([code, text]) => (
                      <option key={code} value={code}>
                        {code}: {text}
                        {code === COM_EXT_DEFAULT_CODES[field] ? " (padrão)" : ""}
                      </option>
                    ),
                  )}
                </Select>
              </FormField>
            </div>
          );
        })}
      </div>
    </Disclosure>
  );
}

/** Removing an activity drops what was typed in it, so it asks first. */
function RemoveActivity({ index, onRemove }: { index: number; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ui-actions">
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Remover atividade {index + 1}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remover a atividade ${index + 1} do formulário?`}
        description="Os dados digitados nesta atividade se perdem. O perfil salvo só muda quando você salvar."
        confirmLabel="Confirmar remoção"
        busyLabel="Removendo…"
        onConfirm={async () => {
          onRemove();
          return "";
        }}
        returnFocusTo={() =>
          document.getElementById(`nfse-activity-${Math.max(0, index - 1)}-legend`)
        }
      />
    </div>
  );
}

function ProfileForm({
  org,
  company,
  contextKey,
  profile,
  focus,
  onSaved,
  onCancel,
}: {
  org: Organization;
  company: Company;
  contextKey: string;
  profile: Profile | null;
  /** Opened by the person (the focus goes to the first field), not recovered after a reconnect. */
  focus: boolean;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const save = useMutation(api.nfseProfiles.save);
  // Edits survive a reconnect (in memory) and a newer version is a conflict, not an overwrite.
  const recovery = useFormDraft("nfse-profile", draftScope(org, company), {
    version: profile?.version ?? 0,
    values: draftOf(profile),
  });
  const draft = recovery.values;
  const [busy, setBusy] = useState(false),
    [errors, setErrors] = useState<FieldErrors>({}),
    [general, setGeneral] = useState(""),
    [attempt, setAttempt] = useState(0),
    // Activities are keyed by position: a removal remounts the export sections, so each one
    // starts from its own activity (open when off the defaults), not from the one it replaced.
    [removals, setRemovals] = useState(0);
  // A save sent before a reconnect, still without an answer: nothing to edit until it comes.
  const waiting = recovery.saving && !busy;
  const locked = busy || waiting;
  useEffect(() => {
    if (focus) focusField("nfse-municipality");
  }, [focus]);
  const ibsCbs = ibsCbsNote(draft.opSimpNac, useTodayInBrasilia());
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    recovery.edit({ ...draft, [key]: value });
  const setActivity = (index: number, key: keyof Activity, value: string) =>
    recovery.edit({
      ...draft,
      activities: draft.activities.map((a, i) => (i === index ? { ...a, [key]: value } : a)),
    });
  function refuse(found: FieldErrors, message = "") {
    setErrors(found);
    setGeneral(message);
    setAttempt((n) => n + 1);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || recovery.conflict || recovery.saving) return;
    const found = validateProfile(draft, company.address.state);
    if (Object.keys(found).length) return refuse(found);
    setErrors({});
    setGeneral("");
    setBusy(true);
    // The answer settles the draft even if a drop unmounts this form meanwhile.
    recovery.submitting();
    try {
      const result = await save({
        organizationId: org.id,
        companyId: company.id,
        expectedVersion: recovery.baseVersion,
        ...argsOf(draft),
      });
      recovery.saved();
      onSaved(
        result.changed
          ? `Perfil salvo na versão ${result.version}. Próximo passo: confira a numeração da DPS.`
          : "Nenhuma alteração para salvar.",
      );
    } catch (error) {
      recovery.failed();
      const field = profileErrorField(error, draft);
      const message = profileError(error);
      if (field) refuse({ [field]: message.replace(/^Atividade \d+: /, "") });
      else refuse({}, message);
    } finally {
      setBusy(false);
    }
  }
  const field = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: {
      help?: string;
      max: number;
      numeric?: boolean;
      type?: string;
      optional?: boolean;
      span: number;
    },
  ) => (
    <div data-span={options.span}>
      <FormField
        id={id}
        label={label}
        optional={options.optional}
        error={errors[id]}
        help={options.help}
      >
        <Input
          {...controlProps(id, errors[id], options.help)}
          className={options.numeric ? "ui-mono" : undefined}
          type={options.type ?? "text"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={locked}
          maxLength={options.max}
          inputMode={options.numeric ? "numeric" : "text"}
          autoComplete="off"
        />
      </FormField>
    </div>
  );
  const select = <K extends "opSimpNac" | "regApTribSN" | "regEspTrib">(
    id: string,
    label: string,
    key: K,
    labels: Record<number, string>,
    span: number,
  ) => (
    <div data-span={span}>
      <FormField id={id} label={label} error={errors[id]}>
        <Select
          {...controlProps(id, errors[id])}
          value={draft[key]}
          disabled={locked}
          onChange={(e) => set(key, Number(e.target.value) as Draft[K])}
        >
          {Object.entries(labels).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </Select>
      </FormField>
    </div>
  );
  const choice = <K extends "exchangeQuote" | "exchangeRounding" | "exchangeReference">(
    id: string,
    label: string,
    key: K,
    labels: Record<Draft[K], string>,
  ) => (
    <div data-span={2}>
      <FormField id={id} label={label} error={errors[id]}>
        <Select
          {...controlProps(id, errors[id])}
          value={draft[key]}
          disabled={locked}
          onChange={(e) => set(key, e.target.value as Draft[K])}
        >
          {(Object.entries(labels) as Array<[Draft[K], string]>).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </Select>
      </FormField>
    </div>
  );
  // While saving, a new version may be this very save arriving before its answer.
  const blocked = !!recovery.conflict && !busy;
  return (
    <form onSubmit={submit} aria-busy={busy} className="ui-form" noValidate>
      {blocked && recovery.conflict ? (
        <DraftConflictNotice
          subject="o perfil de emissão"
          differences={profileDifferences(recovery.conflict.theirs, draft)}
          onKeep={recovery.keepMine}
          onDiscard={recovery.takeTheirs}
        />
      ) : recovery.restored ? (
        <DraftRecovered onDiscard={recovery.discard} />
      ) : null}
      <ErrorSummary
        id="nfse-profile-errors"
        title={profile ? "O perfil não foi salvo" : "O perfil não foi criado"}
        errors={errors}
        fields={fieldOrder(draft)}
        general={general}
        focusKey={attempt}
      />
      <div className="company-form-grid">
        <MunicipalityField
          org={org}
          company={company}
          contextKey={contextKey}
          value={draft.municipalityCode}
          error={errors["nfse-municipality"]}
          disabled={locked}
          onChange={(code) => set("municipalityCode", code)}
        />
      </div>
      <div className="company-form-section">
        <h3 className="company-form-section__title">Regime tributário</h3>
        <div className="company-form-grid">
          {field(
            "nfse-registration",
            "Inscrição municipal",
            draft.municipalRegistration,
            (v) => set("municipalRegistration", v),
            {
              help: "Deixe em branco se o município não exigir a inscrição na DPS. O canal de Campinas exige.",
              max: 20,
              optional: true,
              span: 2,
            },
          )}
          {select("nfse-simples", "Situação no Simples Nacional", "opSimpNac", simplesLabels, 2)}
          {select("nfse-regime", "Regime especial de tributação", "regEspTrib", regimeLabels, 2)}
          {draft.opSimpNac === 3 &&
            select(
              "nfse-apuracao",
              "Regime de apuração no Simples Nacional",
              "regApTribSN",
              apuracaoLabels,
              6,
            )}
          {formerSimplesShown(draft) && (
            <div>
              <Checkbox
                id="nfse-former-simples"
                checked={draft.formerSimples === "yes"}
                disabled={locked}
                onChange={(e) => set("formerSimples", e.target.checked ? "yes" : "")}
                label={FORMER_SIMPLES_LABEL}
                help="Marque só se a empresa era optante em 01/11/2026 ou depois e já emitia pelo Emissor Nacional. Os demais não optantes de São Paulo emitem pela Nota Fiscal Paulistana, que a plataforma não atende. Confirme com a contabilidade."
              />
            </div>
          )}
        </div>
      </div>
      <div className="company-form-section">
        <h3 className="company-form-section__title">Série e contato</h3>
        <div className="company-form-grid">
          {field("nfse-series", "Série da DPS", draft.dpsSeries, (v) => set("dpsSeries", v), {
            help: "Usada nas emissões pela Sefin Nacional, o canal padrão. De um a cinco dígitos. Zeros à esquerda são ignorados. Se a empresa já emitiu DPS nesta série fora da plataforma, defina o número inicial no passo 2, depois de salvar.",
            max: 5,
            numeric: true,
            span: 2,
          })}
          {field(
            "nfse-campinas-series",
            "Série da DPS em Campinas",
            draft.campinasDpsSeries,
            (v) => set("campinasDpsSeries", v),
            {
              help: "Usada só quando a emissão vai ao canal de Campinas (IMA), que depende do município, do regime, da atividade e da data. Entre 10001 e 49999. Sem ela, esse canal usa a série acima se estiver nessa faixa.",
              max: 5,
              numeric: true,
              optional: true,
              span: 2,
            },
          )}
          {field(
            "nfse-email",
            "E-mail do prestador",
            draft.issuerEmail,
            (v) => set("issuerEmail", v),
            {
              help: "Vai na DPS quando o pedido de emissão não trouxer outro e-mail.",
              max: 80,
              type: "email",
              optional: true,
              span: 2,
            },
          )}
        </div>
      </div>
      <div className="company-form-section">
        <h3 className="company-form-section__title">Regra de câmbio da exportação</h3>
        <p className="ui-help">
          Vale para serviço faturado em moeda estrangeira: o valor em reais da DPS sai da PTAX do
          Banco Central, do dia útil anterior à data de referência, a da emissão da DPS ou a da
          fatura. Qual regra a receita de exportação exige não está confirmado; siga a orientação do
          contador da empresa. O padrão é a cotação de venda do dia útil anterior à emissão da DPS,
          com o valor arredondado ao centavo mais próximo. Com a data da fatura, cada pedido de
          exportação informa essa data, inclusive o da integração pela API, que precisa do SDK 0.3.0
          ou acima para enviá-la. Cada pedido congela a regra em vigor quando é aceito.
        </p>
        <div className="company-form-grid">
          {choice("nfse-exchange-quote", "Cotação PTAX", "exchangeQuote", quoteLabels)}
          {choice(
            "nfse-exchange-rounding",
            "Arredondamento em reais",
            "exchangeRounding",
            roundingLabels,
          )}
          {choice(
            "nfse-exchange-reference",
            "Data de referência da PTAX",
            "exchangeReference",
            referenceLabels,
          )}
        </div>
      </div>
      <div className="company-form-section">
        <h3 className="company-form-section__title">Atividades</h3>
        <p className="ui-help">
          A alíquota de ISS não fica no perfil: ela será informada por competência em cada pedido de
          emissão.
        </p>
        <p className="ui-help">{ibsCbs.requirement}</p>
        {ibsCbs.export && <p className="ui-help">{ibsCbs.export}</p>}
        {draft.activities.map((activity, index) => (
          <fieldset key={index} className="company-fieldset" disabled={locked}>
            <legend id={`nfse-activity-${index}-legend`} tabIndex={-1}>
              Atividade {index + 1}
            </legend>
            <div className="company-form-grid">
              {activityFields.map((item) => {
                const id = activityId(index, item.key);
                const field = (
                  <div
                    key={item.key}
                    data-span={activitySpan[item.key]}
                    // Short codes pair up on the phone.
                    data-compact={item.max <= 5 || undefined}
                  >
                    <FormField
                      id={id}
                      label={item.label.replace(" (opcional)", "")}
                      optional={item.optional}
                      error={errors[id]}
                      help={item.help}
                    >
                      <Input
                        {...controlProps(id, errors[id], item.help)}
                        className={item.numeric ? "ui-mono" : undefined}
                        value={activity[item.key]}
                        onChange={(e) => setActivity(index, item.key, e.target.value)}
                        maxLength={item.max}
                        inputMode={item.decimal ? "decimal" : item.numeric ? "numeric" : "text"}
                        autoComplete="off"
                      />
                    </FormField>
                  </div>
                );
                if (item.key !== "cTribMun") return field;
                // The option depends on the municipal code, so it sits right below it; without
                // `data-span` it takes the whole row, under the NBS and municipal code pair.
                return (
                  <Fragment key={item.key}>
                    {field}
                    <div>
                      <Checkbox
                        id={activityId(index, "cTribMunAtSefin")}
                        checked={activity.cTribMunAtSefin === "yes"}
                        onChange={(e) =>
                          setActivity(index, "cTribMunAtSefin", e.target.checked ? "yes" : "")
                        }
                        label={CTRIBMUN_AT_SEFIN_LABEL}
                        help="Sem esta opção, só o canal de Campinas recebe o código municipal. Confirme com a contabilidade: um código que o município não parametrizou para o serviço pode ser recusado."
                      />
                    </div>
                  </Fragment>
                );
              })}
              {(["pisCofinsCst", "pisCofinsRetention"] as const).map((key) => {
                const id = activityId(index, key);
                const item = pisCofinsFields[key];
                const help =
                  key === "pisCofinsCst"
                    ? "Com o CST, a DPS leva o grupo de PIS/COFINS só com ele e o tipo de retenção, sem bases nem valores. Confirme com a contabilidade."
                    : "Só os tipos sem retenção federal. Exige o CST.";
                return (
                  <div key={key} data-span={key === "pisCofinsCst" ? 4 : 2}>
                    <FormField id={id} label={item.label} optional error={errors[id]} help={help}>
                      <Select
                        {...controlProps(id, errors[id], help)}
                        value={activity[key]}
                        onChange={(e) => setActivity(index, key, e.target.value)}
                      >
                        <option value="">{item.empty}</option>
                        {item.options.map(([value, text]) => (
                          <option key={value} value={value}>
                            {text}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                  </div>
                );
              })}
              <fieldset
                className="fiscal-subfieldset"
                aria-describedby={`nfse-activity-${index}-export-help`}
              >
                <legend className="fiscal-sublegend">Só na exportação</legend>
                <p id={`nfse-activity-${index}-export-help`} className="ui-help">
                  Valem para os pedidos de exportação desta atividade; a emissão nacional os ignora.
                  Confirme com a contabilidade antes de mudar.
                </p>
                <Checkbox
                  id={activityId(index, "cPaisPrestacaoFromTaker")}
                  checked={activity.cPaisPrestacaoFromTaker === "yes"}
                  onChange={(e) =>
                    setActivity(index, "cPaisPrestacaoFromTaker", e.target.checked ? "yes" : "")
                  }
                  label={activityOptionLabels.cPaisPrestacaoFromTaker}
                  help="Sem esta opção, o local da prestação é o município do prestador."
                />
                <Checkbox
                  id={activityId(index, "cPaisResultOmitted")}
                  checked={activity.cPaisResultOmitted === "yes"}
                  onChange={(e) =>
                    setActivity(index, "cPaisResultOmitted", e.target.checked ? "yes" : "")
                  }
                  label={activityOptionLabels.cPaisResultOmitted}
                  help="Sem esta opção, a DPS informa o país do tomador como o país onde o resultado do serviço se verifica."
                />
                <ComExtFields
                  key={removals}
                  index={index}
                  activity={activity}
                  errors={errors}
                  onChange={(field, value) => setActivity(index, field, value)}
                />
              </fieldset>
              <div>
                <FormField
                  id={activityId(index, "description")}
                  label="Descrição padrão do serviço"
                  optional
                  error={errors[activityId(index, "description")]}
                >
                  <Textarea
                    {...controlProps(
                      activityId(index, "description"),
                      errors[activityId(index, "description")],
                    )}
                    value={activity.description}
                    onChange={(e) => setActivity(index, "description", e.target.value)}
                    maxLength={1000}
                    rows={3}
                  />
                </FormField>
              </div>
            </div>
            {draft.activities.length > 1 && (
              <RemoveActivity
                index={index}
                onRemove={() => {
                  recovery.edit({
                    ...draft,
                    activities: draft.activities.filter((_, i) => i !== index),
                  });
                  setErrors({});
                  setRemovals((n) => n + 1);
                }}
              />
            )}
          </fieldset>
        ))}
        {draft.activities.length < MAX_ACTIVITIES ? (
          <div className="ui-actions">
            <Button
              icon="plus"
              disabled={locked}
              onClick={() => {
                const index = draft.activities.length;
                set("activities", [...draft.activities, { ...emptyActivity }]);
                requestAnimationFrame(() => focusField(activityId(index, "code")));
              }}
            >
              Adicionar atividade
            </Button>
          </div>
        ) : (
          <p className="ui-help">O perfil aceita até {MAX_ACTIVITIES} atividades.</p>
        )}
      </div>
      <div className="company-form-footer">
        <div className="ui-actions">
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            loadingLabel="Salvando…"
            disabled={blocked || waiting}
            aria-describedby={busy ? "nfse-busy" : blocked ? "nfse-conflict-reason" : undefined}
          >
            {profile ? "Salvar perfil" : "Criar perfil"}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              recovery.close();
              onCancel();
            }}
          >
            Cancelar
          </Button>
        </div>
        {blocked && (
          <p id="nfse-conflict-reason" className="ui-help">
            Escolha entre manter suas alterações ou usar a versão salva antes de salvar.
          </p>
        )}
        {locked && (
          <p id="nfse-busy" className="ui-help" role="status">
            Aguardando o servidor conferir e salvar o perfil.
          </p>
        )}
      </div>
    </form>
  );
}

function ProfileSummary({ profile, municipality }: { profile: Profile; municipality?: ReactNode }) {
  return (
    <div className="ui-stack">
      <DescriptionList
        items={[
          {
            term: "Código IBGE do município",
            value: (
              <>
                <span className="ui-mono">{profile.municipalityCode}</span>
                {municipality}
              </>
            ),
          },
          {
            term: "Inscrição municipal",
            value: profile.municipalRegistration ? (
              <span className="ui-mono">{profile.municipalRegistration}</span>
            ) : (
              <span className="ui-help">Não informada</span>
            ),
          },
          {
            term: "Simples Nacional",
            value: (
              <>
                {simplesLabels[profile.opSimpNac]}
                {profile.regApTribSN !== undefined && ` · ${apuracaoLabels[profile.regApTribSN]}`}
                {profile.formerSimples && (
                  <span className="ui-help company-block">{FORMER_SIMPLES_LABEL}.</span>
                )}
              </>
            ),
          },
          { term: "Regime especial de tributação", value: regimeLabels[profile.regEspTrib] },
          {
            term: "Série da DPS",
            value: (
              <>
                <span className="ui-mono">{profile.dpsSeries}</span>
                <span className="ui-help company-block">Sefin Nacional, o canal padrão.</span>
              </>
            ),
          },
          {
            term: "Série da DPS em Campinas",
            value: (
              <>
                {profile.campinasDpsSeries ? (
                  <span className="ui-mono">{profile.campinasDpsSeries}</span>
                ) : (
                  <span className="ui-help">Não informada</span>
                )}
                <span className="ui-help company-block">
                  Só no canal de Campinas (IMA). Sem ela, esse canal usa a série da DPS se estiver
                  entre 10001 e 49999.
                </span>
              </>
            ),
          },
          {
            term: "E-mail do prestador",
            value: profile.issuerEmail ?? <span className="ui-help">Não informado</span>,
          },
          {
            term: "Regra de câmbio da exportação",
            value: (
              <>
                {exchangeRuleText(exchangeRuleIn(profile))}.
                {!profile.exchangeRule && (
                  <span className="ui-help company-block">Regra padrão da plataforma.</span>
                )}
              </>
            ),
          },
        ]}
      />
      <div className="company-form-section">
        <h3 className="company-form-section__title">Atividades</h3>
        <ul className="company-rows company-rows--inset">
          {profile.activities.map((activity) => (
            <li key={activity.code}>
              <p className="company-row__title">
                {activity.label}
                <StatusBadge>
                  <span className="ui-mono">{activity.code}</span>
                </StatusBadge>
              </p>
              <p className="company-row__meta">
                CNAE {activity.cnae} · LC 116 {activity.lc116Item} · Tributação nacional{" "}
                {activity.cTribNac}
                {activity.nbs && ` · NBS ${activity.nbs}`}
                {activity.cTribMun &&
                  ` · Tributação municipal ${activity.cTribMun}${activity.cTribMunAtSefin ? ", também na Sefin Nacional" : ""}`}
              </p>
              {(activity.cPaisPrestacaoFromTaker ||
                activity.cPaisResultOmitted ||
                activity.comExt) && (
                <p className="company-row__meta">
                  Na exportação:{" "}
                  {[
                    activity.cPaisPrestacaoFromTaker && "local da prestação no país do tomador",
                    activity.cPaisResultOmitted && "sem país do resultado",
                    ...COM_EXT_FIELDS.map((field) => {
                      const code = activity.comExt && String(activity.comExt[field]);
                      return (
                        code &&
                        `${comExtLabels[field].toLowerCase()} ${(COM_EXT_CHOICES[field] as Record<string, string>)[code] ?? code}`
                      );
                    }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
              {activity.ibsCbs && (
                <p className="company-row__meta">
                  IBS/CBS: operação {activity.ibsCbs.cIndOp} · CST {activity.ibsCbs.cst} ·
                  classificação {activity.ibsCbs.cClassTrib}
                </p>
              )}
              {activity.approxTaxRates && (
                <p className="company-row__meta">
                  Tributos aproximados: federais {formatRate(activity.approxTaxRates.federal)} ·
                  estaduais {formatRate(activity.approxTaxRates.state)} · municipais{" "}
                  {formatRate(activity.approxTaxRates.municipal ?? "0.00")}
                </p>
              )}
              {activity.pisCofins && (
                <p className="company-row__meta">
                  PIS/COFINS:{" "}
                  {pisCofinsText(activity.pisCofins.cst, activity.pisCofins.tpRetPisCofins ?? "")}
                </p>
              )}
              {activity.description && <p className="ui-help">{activity.description}</p>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ProfileContent({
  org,
  company,
  contextKey,
}: {
  org: Organization;
  company: Company;
  contextKey: string;
}) {
  const profile = useQuery(api.nfseProfiles.get, nfseProfileArgs({ org, contextKey }, company.id));
  // A draft recovered after a reconnect reopens the form with it, without moving the focus.
  const [message, setMessage] = useState(""),
    [editing, setEditing] = useState<false | "opened" | "recovered">(() =>
      hasDraft("nfse-profile", draftScope(org, company)) ? "recovered" : false,
    );
  const openerRef = useRef<HTMLButtonElement>(null);
  if (profile === undefined)
    return (
      <Card label="Perfil de emissão">
        <SkeletonBlock label="Carregando perfil de emissão…" />
      </Card>
    );
  const manage = company.capabilities.manage && !company.archived;
  const close = (text: string) => {
    setEditing(false);
    setMessage(text);
    requestAnimationFrame(() => openerRef.current?.focus());
  };
  const open = (
    <Button
      ref={openerRef}
      size="sm"
      variant={profile ? "secondary" : "primary"}
      onClick={() => {
        setMessage("");
        setEditing("opened");
      }}
    >
      {profile ? "Editar perfil" : "Criar perfil de emissão"}
    </Button>
  );
  return (
    <>
      <Card
        title="1. Perfil de emissão"
        description={
          editing
            ? "Os campos só mudam no servidor quando você salvar. O servidor confere as mesmas regras de novo."
            : profile
              ? `Versão ${profile.version}, atualizada em ${formatDateTime(profile.updatedAt)}.`
              : company.archived
                ? "Nenhum perfil configurado."
                : manage
                  ? "Nenhum perfil configurado. Crie o perfil para liberar a emissão desta empresa."
                  : "Nenhum perfil configurado. Um proprietário ou administrador pode criá-lo."
        }
        actions={!editing && manage ? open : null}
      >
        <div className="ui-stack">
          {message && (
            <Callout tone="success" role="status">
              {message}
            </Callout>
          )}
          {editing && manage ? (
            // A newer version reaches the open form as a conflict (form-drafts.ts), not a remount.
            <ProfileForm
              key="form"
              org={org}
              company={company}
              contextKey={contextKey}
              profile={profile}
              focus={editing === "opened"}
              onSaved={close}
              onCancel={() => close("")}
            />
          ) : profile ? (
            <ProfileSummary
              profile={profile}
              municipality={
                <span className="ui-help company-block">
                  <TableBoundary key={profile.municipalityCode}>
                    <MunicipalityName
                      org={org}
                      company={company}
                      contextKey={contextKey}
                      code={profile.municipalityCode}
                    />
                  </TableBoundary>
                </span>
              }
            />
          ) : (
            <p className="ui-help">
              O perfil reúne município, regime tributário, série da DPS e as atividades que a
              emissão usa.
            </p>
          )}
          {!manage && (
            <p className="ui-help">
              {company.archived
                ? "O perfil de uma empresa arquivada não pode ser alterado."
                : "Somente leitura: apenas proprietários e administradores alteram o perfil de emissão."}
            </p>
          )}
        </div>
      </Card>
      <Card
        title="2. Numeração da DPS"
        description={
          profile
            ? "Cada série tem numeração própria em cada ambiente. Ela começa no número 1 ou no que você definir antes da primeira emissão da série naquele ambiente; depois disso, o número inicial trava."
            : undefined
        }
      >
        {profile ? (
          <DpsNumbering
            org={org}
            company={company}
            contextKey={contextKey}
            manage={manage}
            profileSeries={[profile.dpsSeries, profile.campinasDpsSeries]}
          />
        ) : company.archived ? (
          <p className="ui-help">Sem perfil de emissão, não há numeração.</p>
        ) : (
          <p className="ui-help">
            Disponível depois de salvar o perfil. Nele, quem administra a empresa define o primeiro
            número de cada série, caso a empresa já tenha emitido DPS fora da plataforma. Esse
            número trava na primeira emissão da série em cada ambiente.
          </p>
        )}
      </Card>
    </>
  );
}

/** Issuing profile of a declared company. The demonstration company has none. */
export function NfseProfile(props: { org: Organization; company: Company; contextKey: string }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      {props.company.archived ? null : (
        <div role="note">
          <Callout tone="info" title="Salvar o perfil não emite nada">
            Este perfil guarda os dados fiscais que a emissão usa; salvar não emite nem envia nada
            ao fisco. A emissão em sandbox, com o simulador no lugar do fisco e sem validade fiscal,
            fica na tela Emissões NFS-e do menu. Produção fica desligada até a emissão real ser
            ativada para a empresa.
          </Callout>
        </div>
      )}
      <ErrorBoundary
        key={attempt}
        fallback={
          <Callout
            tone="danger"
            role="alert"
            title="Não foi possível carregar o perfil de emissão"
            actions={<Button onClick={() => setAttempt((n) => n + 1)}>Tentar novamente</Button>}
          >
            Confira sua conexão e o acesso à empresa antes de tentar novamente.
          </Callout>
        }
      >
        <ProfileContent {...props} />
      </ErrorBoundary>
    </>
  );
}
