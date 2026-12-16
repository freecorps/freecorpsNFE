import { useState, type FormEvent } from "react";
import { formatBrasiliaInstant, formatCompetence, todayInBrasilia } from "../lib/format";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "../lib/convex-query";
import { nfseProfileArgs } from "../lib/page-queries";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { DEFAULT_DESCRIPTION } from "../../../../platform/convex/lib/stripeValues";
import type { Organization } from "../organizations/organizations";
import { Feedback } from "../projects/project-sections";
import { useAsyncAction } from "../lib/async-action";
import { scopeLabels } from "../projects/integration-controls";
import { Button } from "../ui/button";
import { RadioCard } from "../ui/choice";
import { Checkbox, FormField, Input, Select, Textarea, controlProps } from "../ui/form";
import { Callout, SkeletonBlock } from "../ui/layout";
import { errorMessages, stripeError, type Config, type Connection } from "./stripe-shared";

// Configuration of a connection: the draft edited by the form and the config the server receives.

type Profile = NonNullable<FunctionReturnType<typeof api.nfseProfiles.get>>;

const modes = [
  [
    "all",
    "Faturas e Checkout avulso",
    "Inclui assinaturas, faturas avulsas e compras pelo Checkout.",
  ],
  [
    "subscriptions",
    "Só assinaturas",
    "Faturas pagas com identificação da assinatura, inclusive renovações.",
  ],
  [
    "invoices",
    "Todas as faturas",
    "Inclui assinaturas e faturas avulsas, mesmo as geradas pelo Checkout.",
  ],
  ["checkouts", "Só Checkout avulso", "Compras pagas no Checkout, sem assinaturas."],
] as const;

export function modeLabel(connection: Connection) {
  const mode = draftOf(connection).mode;
  return modes.find(([value]) => value === mode)?.[1];
}

export type ConfigDraft = {
  name: string;
  startDay: string;
  market: Config["market"];
  domesticActivityCode: string;
  exportActivityCode: string;
  description: string;
  issRate: string;
  mode: (typeof modes)[number][0];
  foreignWithoutNif: Config["foreignWithoutNif"];
  refundPolicy: Config["refundPolicy"];
  /** `prod_…` ids, one per line or separated by commas or spaces. */
  products: string;
  nifExceptions: string;
  active: boolean;
};
export function draftOf(connection?: Pick<Connection, "name" | "config" | "active">): ConfigDraft {
  const c = connection?.config;
  return {
    name: connection?.name ?? "Stripe",
    startDay: "",
    market: c?.market ?? "domestic",
    domesticActivityCode: c?.domesticActivityCode ?? "",
    exportActivityCode: c?.exportActivityCode ?? "",
    description: c?.description ?? DEFAULT_DESCRIPTION,
    issRate: c?.issRate?.replace(".", ",") ?? "",
    mode:
      !c || (c.invoices && c.checkouts)
        ? "all"
        : c.subscriptionsOnly
          ? "subscriptions"
          : c.invoices
            ? "invoices"
            : "checkouts",
    foreignWithoutNif: c?.foreignWithoutNif ?? "hold",
    refundPolicy: c?.refundPolicy ?? "notify",
    products: (c?.products ?? []).join("\n"),
    nifExceptions: (c?.nifExceptions ?? []).join("\n"),
    active: connection?.active ?? true,
  };
}
/** The config the server receives; fields of a market the connection does not sell to are left out. */
export function configOf(d: ConfigDraft): Config {
  const domestic = d.market !== "export";
  const exported = d.market !== "domestic";
  const rate = d.issRate.trim().replace(",", ".");
  const products = productsOf(d.products);
  const nifExceptions = d.nifExceptions
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  return {
    market: d.market,
    ...(domestic ? { domesticActivityCode: d.domesticActivityCode } : {}),
    ...(exported ? { exportActivityCode: d.exportActivityCode } : {}),
    description: d.description.trim(),
    ...(domestic && rate ? { issRate: rate } : {}),
    invoices: d.mode !== "checkouts",
    checkouts: d.mode === "all" || d.mode === "checkouts",
    ...(d.mode === "subscriptions" ? { subscriptionsOnly: true } : {}),
    foreignWithoutNif: d.foreignWithoutNif,
    ...(exported && d.foreignWithoutNif === "hold" && nifExceptions.length
      ? { nifExceptions }
      : {}),
    refundPolicy: d.refundPolicy,
    ...(products.length ? { products } : {}),
  };
}
/** The ids typed in the scope field, without blanks or repeats; the server validates them. */
export function productsOf(text: string) {
  return [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
}
/** Same substitution the server does, over a sample charge. */
export function descriptionPreview(template: string, now = Date.now()) {
  const month = formatCompetence(todayInBrasilia(now).slice(0, 7));
  const text = template
    .replaceAll("{itens}", "Plano Pro (mensal)")
    .replaceAll("{cobranca}", "A1B2C3-0001")
    .replaceAll("{periodo}", month)
    .replace(/\s+/g, " ")
    .trim();
  return text || "Serviço";
}

export function ConfigForm({
  org,
  contextKey,
  companyId,
  connection,
  grantScopes,
  editable,
  submitLabel,
  onSubmit,
}: {
  org: Organization;
  contextKey: string;
  companyId: Id<"companies">;
  connection?: Connection;
  grantScopes: readonly string[];
  editable: boolean;
  submitLabel: string;
  onSubmit: (draft: ConfigDraft) => Promise<void>;
}) {
  const profile = useQuery(api.nfseProfiles.get, nfseProfileArgs({ org, contextKey }, companyId));
  const [draft, setDraft] = useState(() => draftOf(connection)),
    [notice, setNotice] = useState("");
  const { busy, error, run } = useAsyncAction(stripeError);
  const id = connection ? `stripe-edit-${connection.id}` : "stripe-create";
  function set<K extends keyof ConfigDraft>(key: K, value: ConfigDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice("");
    await run(() => onSubmit(draft), { done: () => setNotice("Configuração salva.") });
  }
  if (profile === undefined) return <SkeletonBlock label="Carregando perfil NFS-e…" />;
  const domestic = draft.market !== "export";
  const exported = draft.market !== "domestic";
  return (
    <form className="ui-form" onSubmit={submit} aria-busy={busy}>
      {editable ? null : (
        <Callout tone="info">
          Só proprietários e administradores alteram a conexão, porque ela emite nota sozinha. Você
          vê a configuração em modo leitura.
        </Callout>
      )}
      {profile ? null : <Callout tone="warning">{errorMessages.NFSE_PROFILE_REQUIRED}</Callout>}
      {profile && !profile.issuerEmail ? (
        <Callout tone="warning">{errorMessages.STRIPE_ISSUER_EMAIL_REQUIRED}</Callout>
      ) : null}
      <fieldset
        className="gestao-fieldset"
        aria-label="Configuração da conexão"
        disabled={busy || !editable}
      >
        <div className="ui-stack">
          <FormField id={`${id}-name`} label="Nome da conexão">
            <Input
              id={`${id}-name`}
              required
              maxLength={100}
              value={draft.name}
              onChange={(e) => set("name", e.target.value)}
            />
          </FormField>
          <div className="ui-field">
            <p className="ui-label" id={`${id}-market`}>
              Para quem o software vende
            </p>
            <div className="ui-choice-group" role="radiogroup" aria-labelledby={`${id}-market`}>
              <RadioCard
                name={`${id}-market`}
                label="Nacional"
                help="Clientes no Brasil, em reais."
                checked={draft.market === "domestic"}
                onChange={() => set("market", "domestic")}
              />
              <RadioCard
                name={`${id}-market`}
                label="Exterior"
                help="Exportação de serviço, em moeda estrangeira."
                checked={draft.market === "export"}
                onChange={() => set("market", "export")}
              />
              <RadioCard
                name={`${id}-market`}
                label="Os dois"
                help="O país do endereço do cliente decide: BR é nacional, os demais são exportação."
                checked={draft.market === "both"}
                onChange={() => set("market", "both")}
              />
            </div>
          </div>
          <div className="gestao-grid gestao-grid--even">
            {domestic ? (
              <ActivitySelect
                id={`${id}-domestic`}
                label="Atividade das vendas nacionais"
                profile={profile}
                value={draft.domesticActivityCode}
                onChange={(v) => set("domesticActivityCode", v)}
              />
            ) : null}
            {exported ? (
              <ActivitySelect
                id={`${id}-export`}
                label="Atividade das vendas ao exterior"
                profile={profile}
                value={draft.exportActivityCode}
                onChange={(v) => set("exportActivityCode", v)}
              />
            ) : null}
            {domestic ? (
              <FormField
                id={`${id}-iss`}
                label="Alíquota do ISS (%)"
                optional
                help="Deixe em branco no Simples Nacional sem retenção. A conexão emite sempre sem ISS retido."
              >
                <Input
                  {...controlProps(`${id}-iss`, undefined, true)}
                  inputMode="decimal"
                  placeholder="Ex.: 2,5"
                  maxLength={7}
                  value={draft.issRate}
                  onChange={(e) => set("issRate", e.target.value)}
                />
              </FormField>
            ) : null}
          </div>
          <FormField
            id={`${id}-description`}
            label="Descrição do serviço na nota"
            help={
              <>
                Use <code>{"{itens}"}</code> (linhas da fatura), <code>{"{cobranca}"}</code> (número
                da fatura ou id do Stripe) e <code>{"{periodo}"}</code> (competência, MM/AAAA).
              </>
            }
          >
            <Textarea
              {...controlProps(`${id}-description`, undefined, true)}
              required
              rows={2}
              maxLength={2000}
              value={draft.description}
              onChange={(e) => set("description", e.target.value)}
            />
          </FormField>
          <p className="ui-help fiscal-preview" aria-live="polite">
            Prévia: {descriptionPreview(draft.description)}
          </p>
          {connection ? (
            <p className="ui-help">
              {connection.paidFrom === undefined
                ? "Esta conexão não tem data de início para os pagamentos."
                : `Pagamentos a partir de ${formatBrasiliaInstant(connection.paidFrom)} (Brasília). Pagamentos anteriores são ignorados.`}
            </p>
          ) : (
            <FormField
              id={`${id}-start`}
              label="Emitir para pagamentos a partir de"
              optional
              help="Em branco, vale o momento da criação. Uma data inclui o dia inteiro desde 00h de Brasília. Depois de criar a conexão, o início não pode mudar."
            >
              <Input
                {...controlProps(`${id}-start`, undefined, true)}
                type="date"
                value={draft.startDay}
                onChange={(e) => set("startDay", e.target.value)}
              />
            </FormField>
          )}
          <Callout tone="warning">
            Se outro sistema já emite notas para essas cobranças, inclusive pela API, encerre a
            emissão nele antes de começar aqui. A mesma cobrança pode gerar duas notas.
          </Callout>
          <div className="ui-field">
            <p className="ui-label" id={`${id}-mode`}>
              Para quais cobranças emitir?
            </p>
            <div className="ui-choice-group" role="radiogroup" aria-labelledby={`${id}-mode`}>
              {modes.map(([mode, label, help]) => (
                <RadioCard
                  key={mode}
                  name={`${id}-mode`}
                  label={label}
                  help={help}
                  checked={draft.mode === mode}
                  onChange={() => set("mode", mode)}
                />
              ))}
            </div>
            {connection && draft.mode !== draftOf(connection).mode ? (
              <Callout tone="warning">
                Confira os eventos do webhook no Stripe ao trocar de modalidade. Uma cobrança em
                andamento pode ficar sem nota ou gerar duas.
              </Callout>
            ) : null}
          </div>
          <FormField
            id={`${id}-products`}
            label="Produtos desta conexão"
            optional
            help={
              <>
                Ids <code>prod_…</code> do Stripe, um por linha. Com a lista, só emitem as faturas
                em que toda linha é de um desses produtos; as de outros produtos ficam ignoradas e
                as mistas, ou sem produto nas linhas, como o checkout avulso, esperam alguém
                liberar. Em branco, valem todos os produtos da modalidade escolhida.
              </>
            }
          >
            <Textarea
              {...controlProps(`${id}-products`, undefined, true)}
              rows={2}
              spellCheck={false}
              placeholder="prod_…"
              value={draft.products}
              onChange={(e) => set("products", e.target.value)}
            />
          </FormField>
          {connection?.config.nifExceptions?.length &&
          (!exported || draft.foreignWithoutNif !== "hold") ? (
            <Callout tone="warning">
              Ao salvar, você revoga todas as dispensas individuais de NIF desta conexão. Para
              mantê-las, selecione Exterior ou Os dois e escolha Segurar o evento.
            </Callout>
          ) : null}
          {exported ? (
            <div className="ui-field">
              <p className="ui-label" id={`${id}-nif`}>
                Cliente do exterior sem NIF (tax ID)
              </p>
              <div className="ui-choice-group" role="radiogroup" aria-labelledby={`${id}-nif`}>
                <RadioCard
                  name={`${id}-nif`}
                  label="Segurar o evento"
                  help="Fica pendente de dados até alguém informar o NIF ou o motivo."
                  checked={draft.foreignWithoutNif === "hold"}
                  onChange={() => set("foreignWithoutNif", "hold")}
                />
                <RadioCard
                  name={`${id}-nif`}
                  label="Emitir como “NIF não exigido”"
                  help="Para países que não exigem identificação fiscal do tomador."
                  checked={draft.foreignWithoutNif === "not_required"}
                  onChange={() => set("foreignWithoutNif", "not_required")}
                />
              </div>
              {draft.foreignWithoutNif === "hold" ? (
                <FormField
                  id={`${id}-exceptions`}
                  label="Clientes dispensados de NIF"
                  optional
                  help={
                    <>
                      Ao salvar, você confirma o motivo 2 (NIF não exigido) para novas cobranças
                      desses clientes. Informe até 50, um por linha, com o ID e o modo do Stripe
                      (real ou teste). Para uma conta conectada, acrescente o ID da conta. Em
                      produção, use apenas real. Apague a linha e salve para revogar a dispensa
                      antes do envio.
                    </>
                  }
                >
                  <Textarea
                    {...controlProps(`${id}-exceptions`, undefined, true)}
                    rows={3}
                    spellCheck={false}
                    placeholder={"cus_ABC real\ncus_DEF teste acct_XYZ"}
                    value={draft.nifExceptions}
                    onChange={(e) => set("nifExceptions", e.target.value)}
                  />
                </FormField>
              ) : null}
            </div>
          ) : null}
          <div className="ui-field">
            <p className="ui-label" id={`${id}-refund`}>
              Reembolso total ou disputa perdida
            </p>
            <div className="ui-choice-group" role="radiogroup" aria-labelledby={`${id}-refund`}>
              <RadioCard
                name={`${id}-refund`}
                label="Só avisar"
                help="Marca a nota como “Cancelamento sugerido”; uma pessoa decide."
                checked={draft.refundPolicy === "notify"}
                onChange={() => set("refundPolicy", "notify")}
              />
              <RadioCard
                name={`${id}-refund`}
                label="Cancelar a nota automaticamente"
                help={`Exige ${scopeLabels["documents:cancel"]} (documents:cancel) na concessão da empresa.`}
                checked={draft.refundPolicy === "cancel"}
                onChange={() => set("refundPolicy", "cancel")}
              />
            </div>
            {draft.refundPolicy === "cancel" && !grantScopes.includes("documents:cancel") ? (
              <p className="ui-help">
                A concessão desta empresa ainda não tem documents:cancel: o servidor vai recusar.
              </p>
            ) : null}
            <p className="ui-help">
              Reembolso parcial e disputa perdida de parte da cobrança nunca cancelam; só ficam
              registrados.
            </p>
          </div>
          {connection ? (
            <Checkbox
              label="Conexão ativa"
              help="Desativada, os eventos ficam registrados como ignorados e nenhuma nota sai."
              checked={draft.active}
              onChange={(e) => set("active", e.target.checked)}
            />
          ) : null}
          {connection?.environment === "production" &&
          connection.secretSet &&
          !connection.active &&
          draft.active ? (
            <Checkbox
              required
              label="Entendo que reativar a conexão permite emitir NFS-e automaticamente para cobranças reais."
            />
          ) : null}
        </div>
      </fieldset>
      <Feedback error={error} />
      {notice ? (
        <Callout tone="success" role="status">
          {notice}
        </Callout>
      ) : null}
      {editable ? (
        <div className="gestao-submit">
          <Button type="submit" variant="primary" loading={busy} loadingLabel="Salvando…">
            {submitLabel}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function ActivitySelect({
  id,
  label,
  profile,
  value,
  onChange,
}: {
  id: string;
  label: string;
  profile: Profile | null;
  value: string;
  onChange: (value: string) => void;
}) {
  const activities = profile?.activities ?? [];
  const known = activities.some((a) => a.code === value);
  return (
    <FormField id={id} label={label} help="Atividades do perfil NFS-e da empresa.">
      <Select
        {...controlProps(id, undefined, true)}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Escolha uma atividade</option>
        {value && !known ? <option value={value}>{value} (fora do perfil atual)</option> : null}
        {activities.map((a) => (
          <option key={a.code} value={a.code}>
            {a.label} ({a.code})
          </option>
        ))}
      </Select>
    </FormField>
  );
}
