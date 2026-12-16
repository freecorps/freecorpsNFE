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
   selecionar os eventos que o Painel lista para a modalidade:
   - `invoice.paid` para faturas, inclusive na opção **Só assinaturas**
   - `checkout.session.completed` e `checkout.session.async_payment_succeeded`
     para Checkout avulso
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
4. No Sandbox, pagar uma cobrança de teste da modalidade escolhida e conferir
   a DPS em **Eventos recebidos**. “Emissão solicitada” indica que o pedido
   foi criado. “Simulação autorizada” indica sucesso sem validade fiscal.
5. Para operar em Produção, criar outra conexão, conferir empresa, início,
   modalidade e produtos e usar o endpoint e o segredo do modo real. Eventos
   de teste são ignorados. Acompanhar a autorização da primeira venda real
   pela DPS. O Painel pede confirmação ao salvar o primeiro segredo de uma
   conexão ativa de Produção ou marcar “Conexão ativa” em uma conexão
   desativada que já tem segredo. A confirmação é local ao formulário.
   Sem concessão da empresa ao projeto, o Painel substitui o guia de
   ativação por um aviso. O teste no Sandbox é recomendado e
   as condições de emissão da empresa continuam valendo no servidor.

   O guia considera apenas entregas e falhas desde a configuração do segredo
   atual para indicar o estado do webhook. A troca limpa os indicadores do
   guia e preserva o histórico de eventos. A primeira entrega válida de um
   tipo acompanhado atualiza o guia de imediato, mesmo em reenvio, sem
   repetir a emissão. Chamadas em andamento com o segredo anterior não
   alteram os indicadores da nova configuração. Depois da primeira entrega,
   a conexão só regrava o horário depois de um minuto ou quando há falha mais
   recente, para que eventos simultâneos não disputem o mesmo documento (#396).
   Chamada sem `Stripe-Signature`, ou com o cabeçalho malformado, recebe 400 e
   não entra no guia: o Stripe sempre assina, então ela vem de terceiros.

Salvar a conexão grava as épocas do projeto e da concessão em vigor. Revogar a
concessão ou desativar o projeto para a conexão; conceder de novo só a reativa
quando um owner ou admin salvar de novo. Em `production` no site, criar ou
reativar a conexão exige a liberação da emissão valendo
(`ISSUANCE_PRODUCTION_DISABLED`, [ISSUANCE.md](ISSUANCE.md)).

### Início da emissão e migração

Antes de criar a conexão, confira a última cobrança já faturada e interrompa
a emissão dessas cobranças no sistema anterior. A deduplicação entre conexões
Stripe não cobre pedidos da API com outra chave. Para cobranças novas, o
sistema pode [compartilhar a chave da primeira emissão](#chave-compartilhada-com-a-api).

Em **Emitir para pagamentos a partir de**, deixe em branco para começar no
segundo em que o servidor criar a conexão ou escolha uma data para incluir
pagamentos desde 00h de Brasília daquele dia. A conexão não busca eventos
anteriores no Stripe. Uma data passada permite tratar eventos reenviados.
Não escolha um dia inteiro se parte dele já teve notas emitidas.

O início fica fixo, mesmo após desativar e reativar a conexão. Conexões
anteriores a esse recurso continuam sem corte. Para faturas vale
`status_transitions.paid_at` ou, na ausência dele, a criação do evento.
Para Checkout vale a criação do evento que confirma o pagamento. A entrega
posterior não muda essas datas. Uma cobrança anterior fica no histórico como
`ignored` com `BEFORE_START`. Vínculos de pagamento, reembolsos e disputas
continuam sendo processados.

### Modalidade de cobrança

O padrão **Faturas e Checkout avulso** cobre os dois tipos de cobrança.
**Todas as faturas** inclui as avulsas, inclusive as geradas por Checkout.
**Só Checkout avulso** acompanha sessões em modo `payment`. As três opções
preservam as combinações anteriores de `invoices` e `checkouts`.

**Só assinaturas** exige `invoices` ligado, `checkouts` desligado e
`subscriptionsOnly: true`. A fatura precisa identificar a assinatura
em `parent.subscription_details.subscription` ou no campo legado
`subscription`, como id `sub_…` ou objeto expandido. A descrição da linha
e o motivo da cobrança não bastam. O servidor confere o vínculo ao receber
a fatura e antes de emitir, inclusive na liberação manual. Sem o vínculo,
o evento fica ignorado com `SUBSCRIPTION_REQUIRED`. Isso inclui pendências
anteriores à gravação dessa informação. Confira as pendências antes de mudar
e atualize os eventos do endpoint conforme o guia da conexão.

### Configuração

| Campo                                        | Efeito                                                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `market`                                     | `domestic`, `export` ou `both`. Com `both`, o país do endereço do cliente decide: `BR` é nacional. Cliente fora do mercado é ignorado (`OUT_OF_MARKET`). |
| `domesticActivityCode`, `exportActivityCode` | Atividade do perfil NFS-e de cada mercado; o `cIndOp` vem dela.                                                                                          |
| `description`                                | Texto da nota. `{itens}`: descrições das linhas da fatura; `{cobranca}`: número da fatura ou id do Stripe; `{periodo}`: competência `MM/AAAA`.           |
| `issRate`                                    | Alíquota de ISS das notas nacionais de empresa fora do Simples. Nunca vai na exportação.                                                                 |
| `invoices`, `checkouts`, `subscriptionsOnly` | [Modalidade de cobrança](#modalidade-de-cobrança). Checkout que gera fatura emite uma vez só ([Um pagamento, uma nota](#um-pagamento-uma-nota)).         |
| `foreignWithoutNif`                          | Cliente estrangeiro sem tax id: `hold` segura o evento; `not_required` emite com `nifAbsence` 2.                                                         |
| `refundPolicy`                               | `notify` marca "cancelamento sugerido"; `cancel` pede o cancelamento sozinha.                                                                            |
| `products`                                   | Ids `prod_…` (até 50) das cobranças desta conexão, para a conta Stripe compartilhada por mais de uma aplicação ([Escopo](#escopo-por-produto)).          |

### Dispensa de NIF por cliente

Com **Segurar o evento** (`hold`, padrão do Painel), um proprietário ou
administrador pode confirmar o motivo 2 em **Clientes dispensados de NIF**.
Em `nifExceptions`, cada linha é uma entrada, até 50 distintas por conexão.
Use `cus_ABC real` para o modo real do Stripe ou `cus_ABC teste` para o de
teste. Em conta conectada, acrescente a conta, como em `cus_ABC real acct_XYZ`.
Produção só admite o modo real. No sandbox os dois modos são separados.

A conexão usa o `customer` da fatura ou sessão assinada (ID ou objeto expandido),
o modo e a conta do evento. Sem `account`, vale só a conta direta do endpoint.
Eventos com `context` não usam dispensas individuais. Um NIF informado prevalece.
Sem correspondência, o evento aguarda dados. A regra geral `not_required`
continua disponível e dispensa todos os clientes estrangeiros sem NIF.

Salvar a lista só vale para eventos novos. O histórico continua disponível para
revisão manual. Para revogar, apague a linha e salve. A troca do segredo de um
endpoint configurado revoga a lista, pois a conta pode mudar. Salvar o mercado
Nacional ou a regra geral `not_required` também revoga a lista. O Painel avisa
antes de salvar essa mudança. Uma revogação
impede novos envios automáticos que dependam daquela confirmação, mesmo após
reinclusão. Não desfaz um envio já realizado. A auditoria liga inclusão e
remoção pelo identificador da confirmação, sem gravar o cliente no log.

### Escopo por produto

Uma conta Stripe pode cobrar por mais de uma aplicação, e o endpoint recebe os
eventos de todas. Sem `products`, padrão das conexões criadas antes do escopo
(#745), valem todos os produtos da [modalidade de cobrança](#modalidade-de-cobrança)
escolhida. A lista restringe as cobranças dessa modalidade aos produtos
indicados pelo `prod_…` do Stripe ou pelo id escolhido ao criar o produto. O
servidor confere o escopo ao gravar o evento e de novo antes de pedir a
emissão, inclusive na liberação por uma pessoa e depois de mudar a lista.

O produto de cada linha da fatura vem de `lines.data[].pricing.price_details.product`
(API 2025-03-31 em diante), `price.product` ou `plan.product` (versões
anteriores). Primeira cobrança da assinatura, renovação, ajuste proporcional e
taxa de implantação (`add_invoice_items` com um `price`) trazem o produto na
linha; inclua na lista o produto da taxa, se ele for outro.

| As linhas da cobrança incluída na modalidade                                                        | Resultado                           |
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
sessão com `invoice_creation: { enabled: true }` e escolha **Faturas e Checkout
avulso**. A fatura da sessão traz as linhas, decide pelo escopo e emite,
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

A tabela em `platform/convex/lib/stripeValues.ts` limita as transições do
evento. O registro nasce em `queued`, `ignored` ou `refund`. Da fila pode ir
para `issued`, `pending_data`, `failed` ou `ignored`. Uma pendência ou falha
pode voltar à fila por intervenção do usuário ou passar a `ignored` por
estorno. De `issued`, o usuário só pode devolver o evento à fila se a NFS-e
vinculada foi rejeitada. Os estados `ignored` e `refund` são finais.

O registro agenda, na mesma transação, a etapa que emite ou cancela
(`stripe.processEvent`). A etapa é uma mutation agendada, que o Convex garante
executar uma vez e repete sozinho depois de erro interno da plataforma; uma
action agendada roda no máximo uma vez e, perdida, deixava o evento `queued`
ou o `CANCEL_QUEUED` parado. A emissão ou o cancelamento roda como
subtransação: um erro lançado por ela, recusa ou defeito, desfaz o que ela
gravou e deixa a linha `failed` (ou `refundAction: failed`) com o `code`
(`STRIPE_PROCESSING_FAILED` quando o erro não traz um), visível no console.
Esse erro não se repete sozinho, porque repetir uma recusa só a repetiria.

| Estado         | Significado                                                 |
| -------------- | ----------------------------------------------------------- |
| `queued`       | Registrado, a caminho da emissão.                           |
| `issued`       | Virou emissão; o estado fiscal é o da emissão.              |
| `pending_data` | Falta dado do tomador (`missing`). Nenhum número reservado. |
| `ignored`      | Não gera nota (`code`).                                     |
| `failed`       | A emissão recusou o pedido (`code`).                        |
| `refund`       | Reembolso ou disputa, com o que foi feito (`code`).         |

Códigos de `ignored`: `BEFORE_START`, `ZERO_AMOUNT`, `NOT_PAID`, `CHECKOUT_NOT_PAYMENT` (o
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

O mesmo pagamento também chega a cada conexão cujo endpoint o recebe: duas
conexões da empresa e do ambiente na mesma conta Stripe, sem escopo por produto,
recebem as mesmas cobranças, inclusive em projetos diferentes. Antes de emitir,
a conexão confere as outras conexões da empresa e do ambiente; se uma delas já
emitiu a cobrança, pelo mesmo id, pelo mesmo PaymentIntent ou pela fatura que
o Checkout criou, a linha fica `ignored` com `DUPLICATE_CHARGE` e o reembolso
segue só a conexão que emitiu.
A primeira a emitir fica com a nota; se o fisco rejeitar essa NFS-e, ela
deixa de contar, e a próxima conexão que emitir, em outro projeto, fica com o
pagamento (no mesmo projeto a chave de idempotência é a mesma: emita de novo
pela primeira conexão). Se uma conexão emite só faturas e a outra só
checkouts, o Checkout com fatura emite uma nota em qualquer ordem de chegada,
mesmo com o `invoice.paid` sem PaymentIntent antes do `invoice_payment.paid`: a
linha do checkout guarda o id da fatura que a sessão traz em `invoice` (#811).
Fica sem essa ligação a sessão cujo evento ainda não nomeia a fatura (só
`invoice_creation`) e o checkout gravado antes da #811; aí só o PaymentIntent
reconhece o pagamento, e o `invoice.paid` sem ele, chegando antes da ligação,
emite de novo. Conexões que recebem os mesmos eventos devem ligar os mesmos
gatilhos ou separar as cobranças pelo
[escopo por produto](#escopo-por-produto).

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

### Chave compartilhada com a API

Se o sistema envia `POST /v1/issuances` para uma cobrança do Stripe, use desde
a primeira tentativa o mesmo projeto, empresa, ambiente e `Idempotency-Key`
da conexão. O SDK 0.3.1, ainda não publicado, oferece `stripeIssuanceKey(id)`.
Na REST, monte a chave diretamente.

Use o ID do objeto que dispara a emissão na modalidade escolhida. A função
recebe só o ID e não consulta a configuração da conexão.

| Cobrança e modalidade                                                               | ID a usar   | Exemplo de chave |
| ----------------------------------------------------------------------------------- | ----------- | ---------------- |
| Fatura aceita pela conexão, inclusive de assinatura                                 | Fatura paga | `stripe:in_1`    |
| Checkout avulso sem fatura, com Checkout habilitado                                 | Sessão paga | `stripe:cs_1`    |
| Checkout avulso com fatura em **Só Checkout avulso**                                | Sessão paga | `stripe:cs_1`    |
| Checkout avulso com fatura em **Todas as faturas** ou **Faturas e Checkout avulso** | Fatura paga | `stripe:in_1`    |

Em **Só assinaturas**, a compra avulsa fica fora do escopo. Se a emissão
depende da fatura e a sessão ainda não informa seu ID, aguarde a fatura paga.
Usar o ID da sessão e depois o da fatura cria duas chaves para a mesma venda.

O ID do evento, da assinatura ou do PaymentIntent não identifica o mesmo
pedido. A chave inteira tem limite de 128 caracteres. Não corte o ID.
Em outro projeto a reserva é independente. A chave não concede acesso.

Se os pedidos normalizados coincidirem, a segunda entrada reutiliza a DPS.
Se divergirem, por exemplo na descrição, o segundo pedido pela API recebe
HTTP 409 com `IDEMPOTENCY_CONFLICT`. Se a API chegar primeiro, o evento
divergente fica em falha com o mesmo código. Confira a DPS original antes
de agir. Uma rejeição fiscal segue o fluxo próprio de reemissão.

Mantenha um único emissor por cobrança. A chave compartilhada protege a
transição e não concilia pedidos enviados antes com outra chave. Preserve
as chaves anteriores nas retentativas e configure a data de início para
excluir as cobranças já tratadas.

### Liberar um evento

Uma pessoa com escrita na empresa (`owner`, `admin`, `operator`) completa o
tomador de um evento pendente ou com falha (`stripe.completeEvent`) ou tenta de
novo (`stripe.retryEvent`). A emissão continua saindo sob a concessão da
conexão, e quem liberou fica em `completedBy`.

Quem não é membro da organização da conexão, ao chamar pelo id de uma conexão
ou de um evento (editar, trocar o segredo, listar, completar ou liberar),
recebe `NOT_FOUND`, como para um id inexistente.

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

### Ensaio com o Stripe Sandbox

`scripts/proofs/prove-stripe-sandbox.mjs` repete, com cobranças reais do
modo de teste, o caminho inteiro: cobrança no Stripe, evento assinado pelo
`stripe listen`, registro na conexão e emissão pelo transporte simulado, sem
fisco. Com `bun run dev` aberto no worktree e o Stripe CLI logado numa conta
ou sandbox de teste (`stripe login`):

```sh
bun scripts/proofs/prove-stripe-sandbox.mjs
```

O roteiro cadastra uma conta local, cria a organização, a empresa fictícia
(Simples, ME/EPP), o perfil NFS-e com a cotação pela data da fatura, o projeto
e a conexão de exportação (`invoices` ligado, `checkouts` desligado,
`refundPolicy` `notify`, escopo com os produtos do ensaio). Ele passa o
segredo da escuta direto a `stripe.setSigningSecret`. No Stripe, cria
clientes fictícios em CAD, preços, cupons e um relógio de teste que começa 45
dias atrás, para a renovação não ter data de fatura no futuro. As chamadas ao
Stripe passam pelo CLI, que usa o próprio login: o roteiro não lê chave. O
relatório `.ci-results/747/report.json` guarda estados, códigos, valores e
versões, sem ids do Stripe, número de fatura ou segredo. A liberação da
pendência chama `stripe.completeEvent`, a mesma função da tela, sem clicar
nela. Cada cenário afirma o resultado esperado, e um desvio encerra o ensaio
com `failed` e código de saída 1. Cada execução cria outra organização local
e outros objetos no Stripe de teste; o relógio de teste, com os clientes
dele, é apagado no fim.

Resultado de 12/12/2026, contra a `main` com a #775 e a #776, API
`2026-11-18.endive` na escuta e nos eventos conferidos, Stripe CLI 1.56.1
([evidência](../v1.0/evidence/747/2026-12-12/README.md)):

| Cenário                                                                                                | Cobrança na plataforma                                                              | Emissão simulada                                                                                                          |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Assinatura, CAD 300 com 10% recorrente                                                                 | `issued`, CAD 270.00, ligada ao pagamento                                           | `authorized`, competência da fatura, cotação do dia útil anterior à data da fatura, linha 2 no complemento e bairro `N/A` |
| Renovação pelo relógio de teste                                                                        | `issued`, CAD 270.00, desconto mantido                                              | `authorized`, competência do mês seguinte                                                                                 |
| Troca de plano com `always_invoice`                                                                    | `issued`, CAD 179.50, valor líquido das duas linhas                                 | `authorized`                                                                                                              |
| Reentrega da renovação (`stripe events resend` pela escuta e o evento relido da API, assinado de novo) | 200, uma linha só                                                                   | nenhuma emissão nova                                                                                                      |
| Estorno parcial e depois o restante                                                                    | `PARTIAL_REFUND`, depois `CANCEL_SUGGESTED`                                         | segue `authorized`, marcada "cancelamento sugerido"                                                                       |
| Fatura zerada por cupom de 100%                                                                        | `ignored`, `ZERO_AMOUNT`                                                            | nenhuma                                                                                                                   |
| Sem tax id, `hold`                                                                                     | `pending_data` (`nif`); completada, `issued`; segunda liberação recusada            | uma só, `authorized`, com o complemento e o bairro digitados                                                              |
| Sem tax id, `not_required`                                                                             | `issued`                                                                            | `authorized`, `nifAbsence` 2                                                                                              |
| Fatura de produto fora do escopo                                                                       | `ignored`, `OUT_OF_SCOPE`                                                           | nenhuma                                                                                                                   |
| Estorno total de fatura avulsa antes da ligação                                                        | recebido antes da ligação; `CANCEL_SUGGESTED` quando o `invoice_payment.paid` chega | segue `authorized`, "cancelamento sugerido"                                                                               |
| Checkout avulso com só faturas                                                                         | `ignored`, `TRIGGER_DISABLED`                                                       | nenhuma                                                                                                                   |

O que o ensaio mostrou do Stripe:

- Na assinatura, o `invoice_payment.paid` sai no mesmo segundo do
  `invoice.paid`. Na fatura avulsa paga por `/pay`, sai dezenas de segundos
  depois (de 18 a 60 s nas execuções de 12/12/2026), e um estorno logo depois
  do pagamento chega antes da ligação. A ordem varia: numa execução a ligação
  chegou primeiro. O roteiro afirma a ordem (`refundBeforeLink`): nesse caso
  ele termina `failed` e basta rodar de novo.
- A linha da fatura traz o produto em `pricing.price_details.product` na
  assinatura, na renovação, no ajuste proporcional e no item avulso criado
  por `pricing[price]`.
- A data da fatura que vai à emissão é a do relógio de teste, e a competência
  é o mês dela. No ensaio, `effective_at`, `finalized_at` e `created` caem no
  mesmo dia, então ele não distingue qual dos três a leitura usou.
- Na exportação automática, a linha 2 do endereço (`Suite 200`) vai ao
  complemento e o bairro fica `N/A` (#775). Nas execuções anteriores à #775,
  ela ia para o bairro (#744).
- Empresa fora do Simples com atividade do subitem 1.05 tem a exportação de
  dezembro recusada com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED` (Ato Conjunto
  4/2026, [ISSUANCE.md](ISSUANCE.md#códigos-de-erro)); por isso a empresa
  fictícia é do Simples.

## Retenção

`stripeConnections` e `stripeEvents` são `closure`. O encerramento da
organização desativa as conexões e, ao fim da janela, apaga conexões e eventos.

## O que não está provado

O [ensaio](#ensaio-com-o-stripe-sandbox) de 12/12/2026 levou eventos reais do
Stripe Sandbox à plataforma local; os testes de `platform/convex/stripe.test.ts`
seguem com eventos sintéticos assinados. Continua sem prova com evento real:

- Endpoint cadastrado no painel do Stripe apontando para
  `https://api.nfe.freecorps.com.br`: o ensaio usou o `stripe listen` contra o
  Convex local, e nenhum evento do Stripe chegou ao hospedado.
- Autorização no fisco: a emissão foi a do transporte simulado.
- Venda nacional em BRL, com CPF ou CNPJ e município pela tabela.
- `refundPolicy` `cancel`: o ensaio usou `notify`; o pedido automático de
  cancelamento só tem os testes sintéticos.
- Disputas (`charge.dispute.closed`). A disputa perdida só cancela quando o
  `amount` dela cobre o valor da cobrança, na mesma moeda. O Stripe avisa que o
  valor disputado pode diferir do cobrado também por variação cambial; uma
  disputa da cobrança inteira que chegue alguns centavos menor fica
  `DISPUTE_PARTIAL`, e o cancelamento, se couber, é feito pela emissão. A
  comparação é com a cobrança, sem somar reembolsos parciais anteriores.
- Estorno total de uma cobrança ainda retida (`pending_data`) antes da
  ligação, que impede a emissão dela (`ISSUANCE_STOPPED`), e as faturas
  retidas pelo escopo (`STRIPE_SCOPE_MIXED`, `STRIPE_SCOPE_UNKNOWN`).
- Checkout pago pela página do Stripe: o do ensaio veio de `stripe trigger` e
  só conferiu `TRIGGER_DISABLED`. Que todo Checkout com `invoice_creation`
  gera um `invoice.paid` vem da documentação do Stripe.
- O formato de `invoice.paid` muda com a versão da API do endpoint. Na
  `2026-11-18.endive` ele não traz `payment_intent` nem `payments`, e a
  ligação vem do `invoice_payment.paid`; a leitura ainda aceita
  `payment_intent` e `payments` das versões antigas, sem evento real delas.
- Um evento perdido (endpoint fora do ar por mais de 3 dias) não é buscado no
  Stripe; reenvie pelo painel do Stripe.
