# Conexão Stripe

A conexão Stripe emite NFS-e a partir das cobranças pagas no Stripe, sem código
no app consumidor. O Stripe manda os webhooks direto para a plataforma, que
confere a assinatura, lê o cliente e o valor do próprio evento e pede a emissão
em nome do projeto. A decisão está na
[ADR 0006](../adr/0006-conexao-stripe.md); a emissão segue
[ISSUANCE.md](ISSUANCE.md), com o mesmo gate de produção, cofre e transporte.
No perfil hospedado a nota sai pelo transporte simulado, sem validade fiscal.

A cobrança dos planos da própria Freecorps por cartão é outra integração, com
conta, chave e endpoint próprios: [BILLING.md](BILLING.md).

## Peças

| Peça                                                      | Onde                                                                                   |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Tabelas `stripeConnections` e `stripeEvents`              | `platform/convex/lib/stripeSchema.ts`                                                  |
| Assinatura, leitura do evento e montagem do pedido (puro) | `platform/convex/lib/stripeEvent.ts`                                                   |
| Rua e número da linha única do endereço (puro)            | `platform/convex/lib/stripeAddress.ts`                                                 |
| Acesso da conexão como origem de operação                 | `platform/convex/lib/stripeAccess.ts`                                                  |
| Console e processamento                                   | `platform/convex/stripe.ts`                                                            |
| Endpoint `POST /v1/stripe/connections/{id}/events`        | `platform/convex/stripeRest.ts`                                                        |
| Tela                                                      | Projeto → Stripe, em `apps/console/src/stripe/stripe.tsx` e nos módulos `stripe-*.tsx` |

## Configurar

Só owner e admin que gerenciam o projeto criam e alteram a conexão, porque ela
emite sozinha. Antes:

- a empresa tem perfil NFS-e com e-mail do prestador e as atividades que a
  conexão vai usar;
- a concessão do projeto para a empresa tem `documents:issue` no ambiente, e
  `documents:cancel` se o reembolso for cancelar a nota.

Passos no console (Projeto → Stripe):

1. Criar a conexão: empresa, ambiente, para quem o software vende (nacional,
   exterior ou os dois) e a atividade de cada mercado.
2. No Stripe, em Developers → Webhooks → Add endpoint, colar a URL
   `https://api.nfe.freecorps.com.br/v1/stripe/connections/{id}/events` e
   selecionar os eventos:
   - `invoice.paid`
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `charge.refunded`
   - `charge.dispute.closed`
   - `invoice_payment.paid` (liga a fatura ao pagamento; a partir da API
     2025-03-31 o `invoice.paid` não traz mais o `payment_intent`)

   Endpoint criado antes deste evento entrar na lista: quando chega uma fatura
   sem o pagamento ligado e nenhum `invoice_payment.paid`, a conexão guarda
   `unlinkedInvoiceAt` e o guia do console avisa ("Falta o evento
   invoice_payment.paid no endpoint") até o primeiro `invoice_payment.paid`
   (`paymentLinkAt`). Selecione o evento no endpoint e, para faturas já
   reembolsadas, reenvie os `invoice_payment.paid` delas pelo painel do Stripe.

3. Copiar o "Signing secret" (`whsec_…`) do endpoint e colar no console. O
   segredo fica cifrado (`FNFE_WEBHOOK_MASTER_KEY`, contexto `stripe:{id}`) e
   não volta a aparecer.
4. Enviar um evento de teste. A tela mostra o último evento recebido, com
   precisão de um minuto, e a última falha de assinatura. A conexão só regrava
   o horário do último evento depois de um minuto ou quando há falha mais
   recente, para que eventos simultâneos não disputem o mesmo documento (#396).
   Chamada sem `Stripe-Signature`, ou com o cabeçalho malformado, recebe 400 e
   não entra no guia: o Stripe sempre assina, então ela vem de terceiros.

Salvar a conexão grava as épocas do projeto e da concessão em vigor. Revogar a
concessão ou desativar o projeto para a conexão; conceder de novo só a reativa
quando um owner ou admin salvar de novo. Em `production` no site, criar ou
reativar a conexão exige a liberação da emissão valendo
(`ISSUANCE_PRODUCTION_DISABLED`, [ISSUANCE.md](ISSUANCE.md)).

### Configuração

| Campo                                        | Efeito                                                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `market`                                     | `domestic`, `export` ou `both`. Com `both`, o país do endereço do cliente decide: `BR` é nacional. Cliente fora do mercado é ignorado (`OUT_OF_MARKET`). |
| `domesticActivityCode`, `exportActivityCode` | Atividade do perfil NFS-e de cada mercado; o `cIndOp` vem dela.                                                                                          |
| `description`                                | Texto da nota. `{itens}`: descrições das linhas da fatura; `{cobranca}`: número da fatura ou id do Stripe; `{periodo}`: competência `MM/AAAA`.           |
| `issRate`                                    | Alíquota de ISS das notas nacionais de empresa fora do Simples. Nunca vai na exportação.                                                                 |
| `invoices`, `checkouts`                      | Faturas pagas (assinaturas) e Checkout avulso pago. Checkout que gera fatura emite uma vez só ([Um pagamento, uma nota](#um-pagamento-uma-nota)).        |
| `foreignWithoutNif`                          | Cliente estrangeiro sem tax id: `hold` segura o evento; `not_required` emite com `nifAbsence` 2.                                                         |
| `refundPolicy`                               | `notify` marca "cancelamento sugerido"; `cancel` pede o cancelamento sozinha.                                                                            |
| `products`                                   | Ids `prod_…` (até 50) das cobranças desta conexão, para a conta Stripe compartilhada por mais de uma aplicação ([Escopo](#escopo-por-produto)).          |

### Escopo por produto

Uma conta Stripe pode cobrar por mais de uma aplicação, e o endpoint recebe os
eventos de todas. Sem `products`, padrão das conexões criadas antes do escopo
(#745), toda cobrança paga do endpoint emite, como sempre emitiu. Com a lista,
a conexão emite só a cobrança cujas linhas são todas de um produto dela: o
`prod_…` do Stripe, ou o id que a conta escolheu ao criar o produto. O
servidor confere o escopo ao gravar o evento e de novo antes de pedir a
emissão, inclusive na liberação por uma pessoa e depois de mudar a lista.

O produto de cada linha da fatura vem de `lines.data[].pricing.price_details.product`
(API 2025-03-31 em diante), `price.product` ou `plan.product` (versões
anteriores). Primeira cobrança da assinatura, renovação, ajuste proporcional e
taxa de implantação (`add_invoice_items` com um `price`) trazem o produto na
linha; inclua na lista o produto da taxa, se ele for outro.

| As linhas da cobrança                                                                               | Resultado                           |
| --------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Todas de produtos da lista                                                                          | Emite                               |
| Todas de outros produtos                                                                            | `ignored` com `OUT_OF_SCOPE`        |
| Da lista e de fora dela                                                                             | `failed` com `STRIPE_SCOPE_MIXED`   |
| Sem produto em alguma linha, `lines.has_more`, mais de 20 produtos, ou evento sem linhas (Checkout) | `failed` com `STRIPE_SCOPE_UNKNOWN` |

A fatura mista nunca vai inteira para uma aplicação por causa de uma linha. O
evento retido pelo escopo espera uma pessoa com escrita na empresa: "Tentar
novamente", com confirmação no console, grava quem liberou em
`scopeConfirmedBy` e emite pelo valor inteiro da cobrança; completar o tomador
não vale como confirmação. Liberada numa conexão, a mesma cobrança retida em
outra conexão da empresa e do ambiente fica `DUPLICATE_CHARGE`. O
`OUT_OF_SCOPE` não se libera; para emiti-lo, inclua o produto na lista antes
de o evento chegar. Reentregar o mesmo evento não faz nada: a linha
é deduplicada pelo id do Stripe.

O evento do Checkout (`checkout.session.*`) não traz as linhas. Com a lista
preenchida, o Checkout avulso fica retido; para que ele emita sozinho, crie a
sessão com `invoice_creation: { enabled: true }` e mantenha as faturas ligadas
em `invoices`: a fatura da sessão traz as linhas, decide pelo escopo e emite,
e o checkout fica `CHECKOUT_INVOICED` ([Um pagamento, uma nota](#um-pagamento-uma-nota)).
O Checkout de assinatura já emite pela fatura.

Reembolso e disputa acham a nota pelo PaymentIntent da cobrança desta conexão.
A cobrança `OUT_OF_SCOPE` não tem nota aqui: o reembolso dela fica
`NO_ISSUANCE`. O reembolso total de uma cobrança retida pelo escopo a impede de
sair, como o de qualquer cobrança retida.

## O que precisa vir do Stripe

A plataforma não chama a API do Stripe. Tudo vem do evento:

| Dado                    | Fatura (`invoice.paid`)           | Checkout (`checkout.session.*`)   |
| ----------------------- | --------------------------------- | --------------------------------- |
| Valor e moeda           | `amount_paid`, `currency`         | `amount_total`, `currency`        |
| Nome e e-mail           | `customer_name`, `customer_email` | `customer_details.name`, `.email` |
| Endereço                | `customer_address`                | `customer_details.address`        |
| Tax ids                 | `customer_tax_ids`                | `customer_details.tax_ids`        |
| Ligação com o reembolso | `invoice_payment.paid`            | `payment_intent`                  |

A nota sai pelo que foi pago. Na fatura, `amount_paid` já desconta o saldo de
crédito do cliente (`starting_balance`) aplicado a ela: o crédito fica fora da
nota, e uma fatura toda coberta por crédito fica `ignored` com `ZERO_AMOUNT`. O
crédito de um ajuste manual funciona como desconto; o de um downgrade ou de uma
nota de crédito vem de uma cobrança que já teve nota pelo valor cheio, e
tributá-lo de novo dobraria a base.

O valor vem em unidades mínimas do Stripe e é gravado na unidade da moeda:
centésimos na maioria, unidade inteira nas moedas sem casas decimais (JPY,
KRW, CLP e as demais da lista do Stripe, exceto UGX, que a API manda em
centésimos) e milésimos em BHD, JOD, KWD, OMR e TND. Um checkout de 1000 JPY
aparece como "JPY 1.000" e falha com `STRIPE_CURRENCY_UNSUPPORTED`: só emitem
BRL no nacional e USD, CAD, EUR ou GBP na exportação.

Exportação exige nome, linha 1, cidade, CEP/postal code e país; o estado fica
`N/A` quando falta. A linha 2 (unidade, sala, andar) vai para o complemento
(`xCpl`), com os espaços repetidos reduzidos a um, e o bairro (`xBairro`,
obrigatório na DPS) fica `N/A`, porque o endereço do exterior no Stripe não tem
bairro (#744). Linha 2 com mais de 156 caracteres, o limite de `xCpl`, deixa o
evento pendente com `complement` em `missing`, sem cortar a unidade. O NIF é o
primeiro tax id não brasileiro. Moeda USD, CAD, EUR ou GBP.

Nacional exige nome, CPF ou CNPJ (`br_cpf` ou `br_cnpj`), linha 1, CEP, cidade e
UF. O CPF ou CNPJ chega como foi digitado no Stripe; a emissão automática tira a
máscara e passa as letras do CNPJ alfanumérico para maiúsculas, como o console,
e o servidor valida o resultado. Dígitos que não conferem falham o evento com
`ISSUANCE_TAKER_DOCUMENT_INVALID`. O município sai da tabela de municípios pela cidade e UF; sem um resultado
único, o evento fica pendente. Moeda BRL. Bairro vem da linha 2 ou fica "Não
informado".

O número sai da linha 1: "Rua das Flores, 120" e "548 Market St" separam; sem
número, o pedido automático usa `S/N`. A tela de completar o tomador usa a mesma
regra (`platform/convex/lib/stripeAddress.ts`), mas deixa o número em branco
para a pessoa preencher. A tela traz o complemento, opcional nos dois mercados:
no exterior, vem preenchido com a linha 2 e o bairro em branco, que a nota leva
como `N/A`; no Brasil, a linha 2 segue no bairro. Um tomador já completado
reabre com o complemento salvo. O CPF ou CNPJ digitado nessa tela aceita o CNPJ
alfanumérico: o console tira a pontuação e passa as letras para maiúsculas, como
no formulário de emissão, e o servidor valida o resultado.

No app que cobra:

```ts
// Checkout avulso
await stripe.checkout.sessions.create({
  mode: "payment",
  billing_address_collection: "required",
  tax_id_collection: { enabled: true },
  customer_update: { address: "auto", name: "auto" }, // com customer existente
  // ...
});
```

### Data da fatura

Quando a [regra de câmbio](ISSUANCE.md#regra-de-câmbio) do perfil NFS-e usa a
data da fatura, a exportação automática manda `invoiceDate`, a data em
Brasília da própria fatura do Stripe: `effective_at`, a data que o PDF da
fatura imprime; sem ela, `status_transitions.finalized_at`; sem as duas,
`created`. O Checkout avulso usa a data do pagamento, mesmo quando também gera
fatura (`invoice_creation`), porque o evento da sessão não traz a data dela; um
evento gravado antes da #381 também usa a do pagamento. O dia é o civil de
Brasília: o PDF do Stripe imprime a data no fuso da conta e pode diferir em um
dia numa fatura emitida à noite. Com a regra pela data da
emissão, o pedido vai sem `invoiceDate`. A regra é lida no mesmo instante do
pedido, então a mudança no perfil vale para a próxima emissão, inclusive a de
um evento retido que for liberado depois.

A fatura de assinatura copia o endereço e os tax ids do Customer quando é
finalizada. O Customer precisa tê-los antes disso, por exemplo com
`billing_address_collection: "required"` e `tax_id_collection` no Checkout em
modo `subscription`.

## Eventos

Cada evento com assinatura válida vira uma linha de `stripeEvents`,
deduplicada pelo id do Stripe. A resposta é 200 depois do registro, seja qual
for o resultado; 400 para assinatura ou corpo inválido; 404 para conexão sem
segredo ou inexistente; 413 (`EVENT_TOO_LARGE`) para corpo acima de 1 MB
(`MAX_EVENT_BYTES`), contado nos bytes lidos: a leitura para no limite, com ou
sem `Content-Length`, antes de conferir a assinatura ou registrar falha no
guia. Tipos fora da lista recebem 200 e não são gravados.

| Estado         | Significado                                                 |
| -------------- | ----------------------------------------------------------- |
| `queued`       | Registrado, a caminho da emissão.                           |
| `issued`       | Virou emissão; o estado fiscal é o da emissão.              |
| `pending_data` | Falta dado do tomador (`missing`). Nenhum número reservado. |
| `ignored`      | Não gera nota (`code`).                                     |
| `failed`       | A emissão recusou o pedido (`code`).                        |
| `refund`       | Reembolso ou disputa, com o que foi feito (`code`).         |

Códigos de `ignored`: `ZERO_AMOUNT`, `NOT_PAID`, `CHECKOUT_NOT_PAYMENT` (o
checkout de assinatura gera a nota pela fatura), `CHECKOUT_INVOICED` (o
checkout também gera fatura, que emite), `OUT_OF_MARKET`, `LIVEMODE_MISMATCH`,
`TRIGGER_DISABLED`, `OUT_OF_SCOPE` (as linhas são todas de produtos fora do
[escopo](#escopo-por-produto)), `DUPLICATE_CHARGE`, `CONNECTION_DISABLED`,
`EVENT_MALFORMED`, `PAYMENT_LINKED` (o `invoice_payment.paid` guardou a ligação
fatura → PaymentIntent), `PAYMENT_NOT_LINKED` (fatura paga fora do Stripe),
`CHARGE_REVERSED` (reembolso total ou disputa perdida chegou antes da emissão;
liberar a cobrança depois é recusado com `STRIPE_CHARGE_REVERSED`).

Códigos de `failed`: `STRIPE_ACTIVITY_MISSING`, `STRIPE_CURRENCY_UNSUPPORTED`,
`STRIPE_SCOPE_MIXED` e `STRIPE_SCOPE_UNKNOWN` ([escopo](#escopo-por-produto)),
`NOT_FOUND` (conexão sem a concessão em dia) e qualquer código da emissão
([ISSUANCE.md](ISSUANCE.md#códigos-de-erro)).

Códigos de `refund`: `PARTIAL_REFUND`, `DISPUTE_NOT_LOST`, `DISPUTE_PARTIAL`
(disputa perdida com `amount` menor que o valor da cobrança: fica registrada,
como o reembolso parcial, e não cancela nem retém a nota),
`NO_ISSUANCE`,
`ISSUANCE_STOPPED` (a cobrança estava retida e não será emitida),
`CANCEL_SUGGESTED`, `CANCEL_WAITING` (a nota ainda está em processamento; o
cancelamento é pedido quando ela for autorizada), `CANCEL_QUEUED`,
`CANCEL_REQUESTED`, `ISSUANCE_REJECTED` (o fisco rejeitou a nota, não há o que
cancelar), `ALREADY_CANCELLED` ou o código da recusa do cancelamento. A linha
da cobrança ganha `refundAction`: `suggested`, `waiting`, `requested` ou
`failed`; a do reembolso ganha `failed` quando o cancelamento é recusado, e a
nota segue válida até alguém cancelá-la pela emissão. Uma sugestão ou espera
vira `ISSUANCE_REJECTED` se a nota for rejeitada depois.

### Um pagamento, uma nota

Um Checkout avulso com `invoice_creation: { enabled: true }` (ou um Payment Link
com fatura) chega duas vezes: como `checkout.session.*` (`cs_…`) e como
`invoice.paid` (`in_…`) da fatura que a sessão criou. Com as faturas ligadas, a
fatura emite e o checkout fica `ignored` com `CHECKOUT_INVOICED`; com as faturas
desligadas, o checkout emite e a fatura fica com `TRIGGER_DISABLED`. A decisão
sai de `invoice_creation` ou `invoice` da própria sessão, então não depende da
ordem de chegada nem de o `invoice.paid` trazer o PaymentIntent (desde a API
2025-03-31 ele vem só do `invoice_payment.paid`). Como proteção extra, uma
cobrança cujo PaymentIntent já está numa linha emitida, na fila, pendente ou com
falha fica `DUPLICATE_CHARGE`.

Quando o checkout cede a nota, ela depende do `invoice.paid`: o endpoint
precisa receber esse evento (passo 2 de [Configurar](#configurar)), senão o
checkout fica `CHECKOUT_INVOICED` e nenhuma nota sai. O tomador vem dos campos
da fatura (`customer_*`), que o Stripe copia do Customer ao finalizá-la; o
Checkout precisa gravar endereço e tax ids no Customer (`customer_update` com
Customer existente), ou o evento fica pendente. Mudar os gatilhos entre a
chegada do checkout e a da fatura pode deixar o pagamento sem nota ou com duas.

A chave de idempotência da emissão é `stripe:{in_…|cs_…}`, no namespace do
projeto. Depois de uma rejeição do fisco, "Tentar novamente" usa
`stripe:{id}:{n}`, porque o número rejeitado já foi gasto. O cancelamento usa
`stripe-cancel:{ch_…|dp_…}` com motivo 9.

### Liberar um evento

Uma pessoa com escrita na empresa (`owner`, `admin`, `operator`) completa o
tomador de um evento pendente ou com falha (`stripe.completeEvent`) ou tenta de
novo (`stripe.retryEvent`). A emissão continua saindo sob a concessão da
conexão, e quem liberou fica em `completedBy`.

## Ambientes

A conexão de `production` só aceita `livemode: true`. A de `sandbox` aceita os
dois, para acompanhar cobranças reais com transporte simulado. O modo de teste e
o real do Stripe têm endpoints e segredos separados, então cada conexão recebe
um modo por vez; para os dois, crie duas conexões.

## Testar localmente com o Stripe CLI

O [Stripe CLI](https://docs.stripe.com/stripe-cli) entrega eventos reais de uma
conta de teste ao backend local do worktree. Use só conta ou sandbox de teste.

1. Instale (`winget install Stripe.StripeCli`, `brew install stripe/stripe-cli/stripe`
   ou `scoop install stripe`) e entre na conta de teste com `stripe login`.
2. Suba a plataforma com `bun run dev` e anote a URL do site do Convex local
   (`VITE_CONVEX_SITE_URL`, um endereço `http://127.0.0.1:…`).
3. No console, crie a conexão Stripe no ambiente Sandbox e copie o id dela da
   URL do endpoint mostrada no guia.
4. Pegue o segredo da escuta e cole-o como Signing secret da conexão. O segredo
   é o mesmo enquanto a conta e a máquina forem as mesmas:

   ```sh
   stripe listen --print-secret
   ```

5. Encaminhe os eventos que a conexão trata:

   ```sh
   stripe listen \
     --events invoice.paid,checkout.session.completed,checkout.session.async_payment_succeeded,charge.refunded,charge.dispute.closed,invoice_payment.paid \
     --forward-to "$SITE/v1/stripe/connections/$CONEXAO/events"
   ```

6. Em outro terminal, dispare os eventos e acompanhe a lista da conexão:

   ```sh
   stripe trigger checkout.session.completed
   stripe trigger invoice.paid
   stripe trigger charge.refunded
   ```

Os eventos de `stripe trigger` saem com dados genéricos do Stripe: sem endereço
e tax id completos, a cobrança fica em `pending_data`, o que também exercita a
liberação pelo console. Para ver o corpo exato que o Stripe manda (por exemplo,
se o `invoice.paid` da versão de API da conta traz `payment_intent` ou
`payments`), abra o evento com `stripe events retrieve <evt_…>`.

A cobrança da plataforma (`/v1/billing/stripe/events`, [BILLING.md](BILLING.md))
segue o mesmo caminho: `STRIPE_BILLING_WEBHOOK_SECRET` do backend local recebe o
segredo de `stripe listen --print-secret` e `--forward-to` aponta para
`$SITE/v1/billing/stripe/events`.

## Retenção

`stripeConnections` e `stripeEvents` são `closure`. O encerramento da
organização desativa as conexões e, ao fim da janela, apaga conexões e eventos.

## O que não está provado

- Nenhum evento real do Stripe chegou à plataforma; os testes usam eventos
  sintéticos assinados (`platform/convex/stripe.test.ts`).
- O formato de `invoice.paid` muda com a versão da API do endpoint. Na API
  `2026-10-28.endive` (conferida com o Stripe CLI em 08/12/2026) ele não traz
  `payment_intent` nem `payments`; a ligação vem do `invoice_payment.paid`. A
  leitura ainda aceita `payment_intent` e `payments` das versões antigas.
- Um reembolso total ou disputa perdida que chegue antes do
  `invoice_payment.paid` da fatura fica `NO_ISSUANCE` até a ligação chegar;
  então segue a política da conexão (sugere ou pede o cancelamento, ou impede a
  emissão da cobrança retida) e o código da linha muda.
- A disputa perdida só cancela quando o `amount` dela cobre o valor da
  cobrança, na mesma moeda. O Stripe avisa que o valor disputado pode diferir
  do cobrado também por variação cambial; uma disputa da cobrança inteira que
  chegue alguns centavos menor fica `DISPUTE_PARTIAL`, e o cancelamento, se
  couber, é feito pela emissão. A comparação é com a cobrança, sem somar
  reembolsos parciais anteriores.
- Que todo Checkout com `invoice_creation` gera um `invoice.paid` vem da
  documentação do Stripe, não de um evento real.
- Um evento perdido (endpoint fora do ar por mais de 3 dias) não é buscado no
  Stripe; reenvie pelo painel do Stripe.
- O caminho do produto na linha da fatura (`pricing.price_details.product` na
  API 2025-03-31 em diante) vem da referência da API do Stripe; os testes usam
  faturas sintéticas, nenhuma entregue pelo Stripe.
