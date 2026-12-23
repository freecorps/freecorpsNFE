import { useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { STRIPE_EVENT_TYPES } from "../../../../platform/convex/lib/stripeValues";
import { api } from "../../../../platform/convex/_generated/api";
import { Feedback } from "../projects/project-sections";
import { useAsyncAction } from "../lib/async-action";
import { apiOrigin } from "../lib/api-origin";
import { CopyButton } from "../projects/integration-controls";
import { formatBrasiliaInstant, formatDateTime } from "../lib/format";
import { Button } from "../ui/button";
import { Disclosure } from "../ui/disclosure";
import { errorCode } from "../lib/errors";
import { useRecentLogin } from "../session/recent-login";
import { Checkbox, errorText, FormField, Input, invalidFields, useFieldErrors } from "../ui/form";
import { Callout, Card, StatusBadge } from "../ui/layout";
import {
  connectionStatus,
  errorMessages,
  modeLabel,
  stripeError,
  type Config,
  type Connection,
} from "./stripe-shared";

// Setup guide: the steps in the Stripe dashboard, the signing secret and the data the charge
// must carry.

function eventsFor(config: Config) {
  return STRIPE_EVENT_TYPES.filter((type) => {
    if (type.startsWith("checkout.")) return config.checkouts;
    if (type === "invoice.paid") return config.invoices;
    return true;
  });
}

export function stripeWebhookUrl(connectionId: string, origin = apiOrigin()) {
  return `${origin}/v1/stripe/connections/${connectionId}/events`;
}

function Code({ label, value }: { label: string; value: string }) {
  return (
    <div className="gestao-code">
      <pre tabIndex={0} role="region" aria-label={label}>
        <code>{value}</code>
      </pre>
      <CopyButton value={value} label={`Copiar ${label.toLowerCase()}`} />
    </div>
  );
}

export function SetupGuide({
  connection,
  manager,
  companyName,
  archived = false,
}: {
  connection: Connection;
  manager: boolean;
  companyName: string;
  /** Archived company (#1040): the secret is replaced, never set for the first time. */
  archived?: boolean;
}) {
  const status = connectionStatus(connection);
  const url = stripeWebhookUrl(connection.id);
  const config = connection.config;
  const sandbox = connection.environment === "sandbox";
  const steps = (
    <ol className="gestao-steps">
      <li>
        <div>
          <h3>Confira a empresa e as cobranças</h3>
          <p>
            <strong>{companyName}</strong> · {modeLabel(config)}
            {config.domesticActivityCode
              ? ` · atividade nacional ${config.domesticActivityCode}`
              : ""}
            {config.exportActivityCode
              ? ` · atividade no exterior ${config.exportActivityCode}`
              : ""}
            {config.products?.length
              ? ` · produtos ${config.products.join(", ")}`
              : " · todos os produtos da modalidade escolhida"}
            .
          </p>
          <p>
            {connection.paidFrom === undefined
              ? "Sem data de início definida."
              : `Pagamentos a partir de ${formatBrasiliaInstant(connection.paidFrom)} (Brasília).`}{" "}
            Confira os dados em Configuração antes de prosseguir.
          </p>
        </div>
      </li>
      <li>
        <div>
          <h3>Cadastre o endpoint no Stripe</h3>
          <p>
            No painel do Stripe, abra <strong>Developers → Webhooks → Add endpoint</strong> (nas
            contas novas, <strong>Workbench → Webhooks → Create an event destination</strong>, com
            eventos da sua conta) e cole esta URL:
          </p>
          <Code label="URL do endpoint" value={url} />
        </div>
      </li>
      <li>
        <div>
          <h3>Selecione exatamente estes eventos</h3>
          <p>
            Outros tipos são aceitos e descartados, sem registro. Sem <code>charge.refunded</code> e{" "}
            <code>charge.dispute.closed</code>, reembolsos e disputas não chegam à nota.
          </p>
          <Code label="Lista de eventos" value={eventsFor(config).join("\n")} />
        </div>
      </li>
      <li>
        <div>
          <h3>Cole o Signing secret</h3>
          <p>
            Na página do endpoint criado, clique em <strong>Reveal</strong> no{" "}
            <strong>Signing secret</strong> (começa com <code>whsec_</code>) e cole aqui. Ele fica
            cifrado e não volta a aparecer.
          </p>
          {archived && !connection.secretSet ? (
            <p className="gestao-help">
              Uma empresa arquivada não recebe o primeiro segredo da conexão.
            </p>
          ) : (
            <SecretForm connection={connection} manager={manager} />
          )}
        </div>
      </li>
      <li>
        <div>
          <h3>{sandbox ? "Simule uma cobrança paga" : "Acompanhe a primeira venda real"}</h3>
          {sandbox ? (
            <p>
              Faça uma cobrança no modo de teste do Stripe com os produtos e dados do cliente que
              pretende usar. Em <strong>Eventos recebidos</strong>, confira se faltam dados e se a
              simulação foi autorizada. Para emitir de verdade, crie outra conexão em Produção com o
              endpoint e o segredo do modo real.
            </p>
          ) : (
            <p>
              Em <strong>Eventos recebidos</strong>, abra a DPS da primeira cobrança e confira a
              autorização da NFS-e. Eventos de teste são ignorados em Produção.
            </p>
          )}
        </div>
      </li>
    </ol>
  );
  return (
    <Card
      title="Passo a passo no Stripe"
      description={
        sandbox
          ? "Sandbox · Simule a emissão sem validade fiscal."
          : "Produção · Cobranças reais podem gerar notas com validade fiscal."
      }
      actions={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
    >
      <div className="ui-stack">
        <Callout
          tone={status.tone === "neutral" ? "info" : status.tone}
          role="status"
          title={status.label}
        >
          {status.detail}
        </Callout>
        {connection.paymentLinkMissing ? (
          <Callout tone="warning" title="Falta o evento invoice_payment.paid no endpoint">
            Faturas chegaram sem o pagamento ligado e o Stripe não mandou nenhum
            invoice_payment.paid. Sem ele, um reembolso total ou uma disputa perdida não acha a nota
            da fatura. No Stripe, edite o endpoint desta conexão e selecione também
            invoice_payment.paid: os reembolsos que chegarem depois da ligação passam a achar a
            nota.
          </Callout>
        ) : null}
        {status.tone === "success" ? (
          <Disclosure summary="Rever o passo a passo">{steps}</Disclosure>
        ) : (
          steps
        )}
      </div>
    </Card>
  );
}

function SecretForm({ connection, manager }: { connection: Connection; manager: boolean }) {
  const production = connection.environment === "production";
  // The secret alone never re-pins the access: a connection stopped by it stays stopped (#1008).
  const activating = production && connection.state === "active" && !connection.secretSet;
  const setSecret = useMutation(api.stripe.setSigningSecret);
  const { guard, dialog } = useRecentLogin();
  const [value, setValue] = useState(""),
    // The secret on screen when the person started typing, not the one that arrived since.
    [revision, setRevision] = useState(connection.secretRevision),
    [notice, setNotice] = useState("");
  const secretId = `stripe-secret-${connection.id}`,
    acceptId = `stripe-accept-${connection.id}`;
  const { busy, error, run } = useAsyncAction((failure) => {
    const code = errorCode(failure);
    if (code === "STRIPE_CONNECTION_CHANGED") {
      // Typing again is the new confirmation, now over the secret someone else saved.
      setValue("");
      return "Outra pessoa trocou o segredo desta conexão enquanto você preenchia. Confira com ela e, se ainda quiser trocar, cole o segredo de novo.";
    }
    return fields.place(
      code === "STRIPE_SECRET_INVALID" ? secretId : undefined,
      stripeError(failure),
    );
  });
  const fields = useFieldErrors(busy);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice("");
    const missing = {
      [acceptId]: "Marque a confirmação para salvar o segredo e ativar a conexão.",
      [secretId]: errorMessages.STRIPE_SECRET_INVALID!,
    };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    await run(
      () =>
        guard(() =>
          setSecret({ connectionId: connection.id, expectedRevision: revision, secret: value }),
        ),
      {
        done: () => {
          setValue("");
          setNotice(
            connection.state === "disabled"
              ? "Segredo salvo. A conexão continua desativada."
              : connection.state !== "active"
                ? "Segredo salvo. A conexão continua parada e não emite até alguém salvar a configuração."
                : production
                  ? "Segredo salvo. Confira a próxima cobrança real em Eventos recebidos."
                  : "Segredo salvo. Faça uma cobrança de teste para conferir a simulação.",
          );
        },
      },
    );
  }
  const state = connection.secretSetAt
    ? `Configurado em ${formatDateTime(connection.secretSetAt)}.${connection.config.nifExceptions?.length ? " Ao salvar outro segredo, você revoga as dispensas de NIF desta conexão." : ""}`
    : "Ainda não configurado.";
  if (!manager)
    return (
      <p className="gestao-help">{state} Só proprietários e administradores trocam o segredo.</p>
    );
  return (
    <>
      {dialog}
      <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
        {activating ? (
          <Callout tone="warning" title="Antes de ativar em Produção">
            <p>
              Teste primeiro no Sandbox. Confira a empresa, os produtos do modo real e a data de
              início. Verifique se outro sistema já emite essas notas.
            </p>
            <div className="ui-field">
              <Checkbox
                {...fields.control(acceptId)}
                required
                disabled={busy}
                label="Entendo que, ao salvar o segredo, cobranças reais poderão gerar NFS-e automaticamente."
              />
              {errorText(acceptId, fields.errors[acceptId])}
            </div>
          </Callout>
        ) : null}
        <FormField
          id={secretId}
          label="Signing secret"
          help={state}
          error={fields.errors[secretId]}
        >
          <div className="gestao-secret">
            <Input
              {...fields.control(secretId, true)}
              name="secret"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="whsec_…"
              required
              value={value}
              onChange={(e) => {
                if (!value) setRevision(connection.secretRevision);
                setValue(e.target.value);
              }}
              disabled={busy}
            />
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Salvando…">
              {connection.secretSet
                ? "Trocar segredo"
                : activating
                  ? "Salvar e ativar"
                  : "Salvar segredo"}
            </Button>
          </div>
        </FormField>
        <Feedback error={error} />
        {notice ? (
          <Callout tone="success" role="status">
            {notice}
          </Callout>
        ) : null}
      </form>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// What the charge must carry

const checkoutExample = `const session = await stripe.checkout.sessions.create({
  mode: "payment", // assinatura: "subscription" (a nota sai do invoice.paid)
  customer: customerId, // opcional; sem ele, o Checkout cria o cliente
  billing_address_collection: "required",
  tax_id_collection: { enabled: true },
  customer_update: { address: "auto", name: "auto" }, // grava no Customer (exige customer)
  line_items: [{ price: "price_…", quantity: 1 }],
  success_url: "https://seu-app.com.br/obrigado",
});`;
const customerExample = `// Antes da fatura ser finalizada: o invoice.paid leva a foto do cliente nesse momento.
await stripe.customers.update(customerId, {
  name: "Cliente Exemplo Ltda",
  address: {
    line1: "Rua das Flores, 120", // rua, número
    line2: "Centro", // bairro
    city: "Campinas",
    state: "SP",
    postal_code: "13010-000",
    country: "BR",
  },
});
await stripe.customers.createTaxId(customerId, { type: "br_cnpj", value: "11444777000161" });`;

export function DataGuide({ market }: { market: Config["market"] }) {
  const domestic = (
    <div>
      <h3 className="gestao-heading">Cliente nacional</h3>
      <ul>
        <li>Nome.</li>
        <li>
          CPF ou CNPJ como tax ID do cliente, do tipo <code>br_cpf</code> ou <code>br_cnpj</code>.
        </li>
        <li>Endereço com linha 1 (rua, número), CEP, cidade e UF; o bairro vai na linha 2.</li>
        <li>Moeda BRL.</li>
      </ul>
    </div>
  );
  const exported = (
    <div>
      <h3 className="gestao-heading">Cliente no exterior</h3>
      <ul>
        <li>Nome.</li>
        <li>Endereço completo: linha 1, cidade, postal code e país; estado (state) recomendado.</li>
        <li>
          Tax ID do cliente (NIF), opcional conforme a configuração “Cliente do exterior sem NIF”.
        </li>
        <li>Moeda USD, CAD, EUR ou GBP, convertida pela PTAX.</li>
      </ul>
    </div>
  );
  return (
    <Card
      title="Informações que precisam vir do Stripe"
      description="A nota usa o que o Stripe mandou no evento. Peça esses dados no momento da cobrança."
    >
      <div className="ui-stack">
        <div className="gestao-grid gestao-grid--even">
          {market !== "export" ? domestic : null}
          {market !== "domestic" ? exported : null}
        </div>
        <Callout tone="info" title="Faltou algum dado?">
          O evento fica como <strong>Pendente de dados</strong>, sem gastar número de DPS. Uma
          pessoa completa os campos em Eventos recebidos e libera a emissão.
          {market === "both"
            ? " Com os dois mercados, o país do endereço decide: BR é nacional."
            : ""}
        </Callout>
        <Disclosure summary="Como pedir esses dados no Stripe">
          <div className="ui-stack">
            <p>
              <strong>Checkout:</strong> exija o endereço de cobrança e ligue a coleta de tax ID.
              Com um Customer existente, <code>customer_update</code> grava nome e endereço nele.
            </p>
            <Code label="Exemplo de Checkout" value={checkoutExample} />
            <p>
              <strong>Assinaturas e faturas:</strong> os dados precisam estar no Customer (endereço
              e tax IDs) antes de a fatura ser finalizada, porque o <code>invoice.paid</code> leva a
              foto em <code>customer_address</code> e <code>customer_tax_ids</code>.
            </p>
            <Code label="Exemplo de Customer" value={customerExample} />
          </div>
        </Disclosure>
      </div>
    </Card>
  );
}
