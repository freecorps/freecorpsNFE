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

1. Criar a conexão: empresa, para quem o software vende (nacional, exterior ou
   os dois) e a atividade de cada mercado. A conexão nasce no ambiente escolhido
   na lateral, como a chave de API, e o formulário só oferece as empresas
   concedidas ao projeto nele (#1516). A lista mostra as conexões dos dois
   ambientes, e nenhuma muda de ambiente depois de criada.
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

   Num endpoint criado antes de `invoice_payment.paid` entrar na lista, o guia
   do console avisa que falta o evento. Selecione-o no endpoint e, para
   faturas já reembolsadas, reenvie os `invoice_payment.paid` delas pelo
   painel do Stripe.

3. Copiar o "Signing secret" (`whsec_…`) do endpoint e colar no console. O
   segredo fica cifrado (`FNFE_WEBHOOK_MASTER_KEY`, contexto `stripe:{id}`) e
   não volta a aparecer.
4. No Sandbox, pagar uma cobrança de teste da modalidade escolhida e conferir
   a DPS em **Eventos recebidos**. “Simulação autorizada” indica sucesso sem
   validade fiscal.
5. Para operar em Produção, escolher Produção na lateral, criar outra conexão,
   conferir empresa, início, modalidade e produtos e usar o endpoint e o segredo do modo real. Eventos
   de teste são ignorados. Acompanhar a autorização da primeira venda real
   pela DPS. A confirmação que o Painel pede ao ativar uma conexão de Produção
   é só do formulário: as condições de emissão da empresa valem no servidor.

   O guia mostra o estado do webhook só com as entregas e falhas desde o
   segredo atual. Chamada sem `Stripe-Signature`, ou com o cabeçalho
   malformado, recebe 400 e não entra no guia: o Stripe sempre assina, então
   ela vem de terceiros. Depois da primeira entrega, a conexão só regrava o
   horário do guia a cada minuto ou com falha mais recente, para que eventos
   simultâneos não disputem o mesmo documento (#396).

   O segredo novo vale a partir do instante em que é salvo (#1046). O evento
   conferido com o anterior e gravado depois disso fica no histórico sem emitir
   nem cancelar: a cobrança para em `STRIPE_SECRET_CHANGED` até alguém usar
   **Tentar novamente**, e o reembolso total no máximo sugere o cancelamento,
   mesmo com a política automática. O que já estava gravado antes da troca
   segue. Duas pessoas trocando ao mesmo tempo: a segunda recebe conflito e
   cola o segredo de novo.

Salvar a conexão grava as épocas do projeto e da concessão em vigor. Revogar a
concessão ou desativar o projeto para a conexão; conceder de novo só a reativa
quando um owner ou admin salvar de novo. Como o `active` gravado não muda, a
listagem calcula o estado pelas épocas (`integrationStateOf`) e o Painel mostra
"Sem acesso" ou "Precisa confirmar" em vez de "Ativa" (#1008). Tirar só
`documents:cancel` de uma concessão ativa não muda a época: a conexão segue
emitindo, e com a política de cancelar a listagem avisa por `cancelRefused`
(#1059). Salvar só o
segredo não fixa as épocas. Em `production` no site, criar ou reativar a
conexão exige a liberação da emissão valendo
(`ISSUANCE_PRODUCTION_DISABLED`, [ISSUANCE.md](ISSUANCE.md)). Na
[empresa arquivada](#empresa-arquivada), criar e reativar são recusados em
qualquer ambiente. "Precisa confirmar" também aparece na conexão
[à espera de confirmação](#à-espera-de-confirmação), mas por outro campo, que
não tira a autoridade dela.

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

Os campos da conexão estão em `platform/convex/lib/stripeSchema.ts`. O que não
se lê no schema: com o mercado `both`, o país do endereço do cliente decide
(`BR` é nacional) e o cliente fora do mercado é ignorado (`OUT_OF_MARKET`); o
`cIndOp` vem da atividade do perfil NFS-e escolhida para cada mercado; a
alíquota de ISS (`issRate`) só vale para nota nacional de empresa fora do
Simples e nunca vai na exportação. Cliente estrangeiro sem tax id segue
`foreignWithoutNif`: `hold` segura o evento e `not_required` emite com
`nifAbsence` 2. No reembolso, `refundPolicy` `notify` só marca "cancelamento
sugerido"; `cancel` pede o cancelamento sozinha.

### Dispensa de NIF por cliente

Com **Segurar o evento** (`hold`, padrão do Painel), um proprietário ou
administrador pode confirmar o motivo 2 para clientes específicos em
**Clientes dispensados de NIF**, uma linha por cliente, com o modo do Stripe
(`cus_ABC real` ou `cus_ABC teste`) e, em conta conectada, a conta
(`cus_ABC real acct_XYZ`). Produção só admite o modo real. A dispensa casa com o
`customer`, o modo e a conta do evento assinado; sem `account`, vale só a conta
direta do endpoint, e eventos com `context` não usam dispensas individuais. Um
NIF informado prevalece.

Salvar a lista só vale para eventos novos. A troca do segredo do endpoint
revoga a lista, pois a conta pode mudar, e salvar o mercado Nacional ou a regra
geral `not_required` também. Uma revogação impede novos envios automáticos que
dependam daquela confirmação, mesmo após reinclusão, e não desfaz um envio já
feito. A auditoria liga inclusão e remoção pelo identificador da confirmação,
sem gravar o cliente no log.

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

O valor vem em unidades mínimas do Stripe e é gravado na unidade da moeda,
que nem sempre tem duas casas (a lista do Stripe tem exceções, como UGX). Só
emitem BRL no nacional e USD, CAD, EUR ou GBP na exportação; outra moeda falha
com `STRIPE_CURRENCY_UNSUPPORTED`.

Na exportação, a linha 2 do endereço vai para o complemento (`xCpl`) e o
bairro, obrigatório na DPS, fica `N/A`, porque o endereço do exterior no Stripe
não tem bairro (#744). Uma linha 2 maior que o limite de `xCpl` deixa o evento
pendente, sem cortar a unidade. O NIF é o primeiro tax id não brasileiro. No
nacional, o CPF ou CNPJ (`br_cpf` ou `br_cnpj`) chega como foi digitado no
Stripe; a emissão tira a máscara e o servidor valida o resultado. O município
sai da tabela pela cidade e UF; sem um resultado único, o evento fica
pendente. O número sai da linha 1 (`platform/convex/lib/stripeAddress.ts`);
sem número, o pedido automático usa `S/N`, mas a tela de completar o tomador
deixa o número em branco para a pessoa preencher.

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
for o resultado. Os estados,
as transições permitidas e o limite de tamanho do corpo estão em
`platform/convex/lib/stripeValues.ts`; o corpo grande é recusado antes de
conferir a assinatura.

O registro agenda, na mesma transação, a etapa que emite ou cancela
(`stripe.processEvent`). A etapa é uma mutation agendada, que o Convex garante
executar uma vez e repete sozinho depois de erro interno da plataforma; uma
action agendada roda no máximo uma vez e, perdida, deixava o evento `queued`
ou o `CANCEL_QUEUED` parado. A emissão ou o cancelamento roda como
subtransação: um erro lançado por ela, recusa ou defeito, desfaz o que ela
gravou e deixa a linha `failed` (ou `refundAction: failed`) com o `code`
(`STRIPE_PROCESSING_FAILED` quando o erro não traz um), visível no console.
Esse erro não se repete sozinho, porque repetir uma recusa só a repetiria.

O que os códigos não dizem sozinhos:

- Um reembolso total ou uma disputa perdida que chega antes da emissão impede
  a nota (`CHARGE_REVERSED`), e liberar a cobrança depois é recusado.
- Uma disputa perdida com `amount` menor que o do pagamento fica registrada
  como o reembolso parcial (`DISPUTE_PARTIAL`) e não cancela nem retém a
  nota.
- O reembolso de um dos pagamentos de uma fatura também é `PARTIAL_REFUND`, e
  sem a prova do resto fica `CANCEL_UNCONFIRMED`
  ([Fatura com mais de um pagamento](#fatura-com-mais-de-um-pagamento)).
- Com a nota ainda em processamento, o cancelamento espera a autorização
  (`CANCEL_WAITING`). Recusado o cancelamento, a nota segue válida até alguém
  cancelá-la pela emissão.
- A linha grava só o que o reembolso fez (`CANCEL_REQUESTED`). O desfecho é lido
  do último cancelamento da nota, também do que uma pessoa pediu pela DPS, e
  aparece como confirmado, rejeitado, não enviado, em reconciliação, parado
  ou sem desfecho (#1351). A rejeição só responde às linhas que pediram o
  cancelamento: a sugestão continua valendo (prova:
  `platform/convex/stripe.test.ts` › "rejeitado pelo fisco traz o motivo; o novo
  pedido feito pela DPS vale nas duas linhas").
- O reembolso ou a disputa que chega com um cancelamento da nota em andamento
  não pede outro, nem quando a conexão perdeu a permissão de cancelar.

### Fatura com mais de um pagamento

O `charge.refunded` diz que o reembolso é total em relação à cobrança dele, não
à fatura, que pode ter vários pagamentos. A nota sai pelo valor da fatura
inteira, então o cancelamento automático só acontece quando os pagamentos
devolvidos somam o `amount_paid` dela, na mesma moeda (#1349). O valor de cada
pagamento vem do `amount_paid` do `invoice_payment.paid`:

- **Tudo devolvido**, em qualquer ordem e em eventos separados: o último segue
  `refundPolicy`, e a nota é cancelada uma vez. Se o reembolso de outro
  pagamento chegou quando a conexão não podia cancelar (#1347), só sugere.
- **Todos os pagamentos conhecidos e um não devolvido:** fica registrado, sem
  cancelar nem sugerir.
- **Não dá para saber** (falta uma ligação, parte foi paga fora do Stripe, a
  moeda é outra): `CANCEL_UNCONFIRMED`, que sugere e pede para conferir no
  Stripe. A ligação que chega depois resolve a dúvida. A cobrança ainda sem nota
  continua retida, e a nota que sair dela leva a sugestão.

A lista `payments` do `invoice.paid` não vale como prova: o Stripe só a manda
por `expand`, e ela pode vir cortada (prova: `platform/convex/stripe.test.ts` ›
"sem saber se voltou tudo, só sugere: %s").

### Conexão desligada à mão

Desligada, a conexão ignora os pagamentos novos com `CONNECTION_DISABLED`, e
religar não os recupera. Os reembolsos e as disputas perdidas continuam valendo
(#1087), assim como a ligação da fatura ao pagamento, sem a qual o reembolso não
acha a cobrança: a cobrança retida fica `CHARGE_REVERSED` e nunca emite, mesmo
depois de religar. Nada é cancelado nesse estado: para a nota que já existe, o
cancelamento é só sugerido (`CANCEL_SUGGESTED`), mesmo com `refundPolicy:
"cancel"`, e religar não o pede sozinho (prova:
`platform/convex/stripe.test.ts` › "desligada, o reembolso só sugere cancelar a
nota autorizada, e religar não cancela sozinho").

O reembolso que chega antes da ligação da fatura espera por ela em `NO_ISSUANCE`
e guarda a política da chegada (`refundPolicy` do evento). É essa que vale quando
a ligação vem, mesmo que alguém tenha religado a conexão ou trocado a política
no intervalo (#1347). Quando o cancelamento seria recusado na chegada, o evento
guarda `notify`: conexão desligada, concessão revogada ou sem
`documents:cancel`, produção bloqueada pela Freecorps ou cortada. A ligação que
chega com a conexão desligada só sugere, e o reembolso gravado antes desse campo
também (prova:
`platform/convex/stripe.test.ts` › "reembolso antes da ligação da fatura vale
pela política da chegada: %s (#1347)").

O reembolso descartado antes da #1087 não foi guardado: confira no Stripe antes
de tentar de novo uma cobrança antiga retida numa conexão que já ficou
desligada.

### Empresa arquivada

[Arquivar a empresa](COMPANIES.md#arquivar-e-reativar) (#1040) não desliga a
conexão. Ela continua recebendo e deduplicando os eventos, para nenhum pagamento
se perder:

| Pagamento                    | Resultado                                           | Depois de reativar a empresa           |
| ---------------------------- | --------------------------------------------------- | -------------------------------------- |
| Repetido                     | A linha que já existe, sem efeito novo              | Igual                                  |
| Fora das regras da conexão   | `ignored`, com o código de sempre                   | Continua ignorado                      |
| Pronto para emitir           | `failed` com `COMPANY_ARCHIVED`, sem gastar número  | Uma pessoa tenta de novo; não sai só   |
| Com dado faltando            | `pending_data`, com o que falta                     | Uma pessoa completa                    |
| Reembolsado antes da nota    | `ignored` com `CHARGE_REVERSED`                     | Nunca emite (`STRIPE_CHARGE_REVERSED`) |
| Reembolsado com nota emitida | Cancela ou sugere cancelar, conforme `refundPolicy` | Igual                                  |

Reativar a empresa deixa as conexões dela
[à espera de confirmação](#à-espera-de-confirmação).

Completar e tentar de novo são recusados com `COMPANY_ARCHIVED` antes de mexer
no evento, como em [Liberar um evento](#liberar-um-evento). O primeiro
segredo de assinatura também é recusado, porque é ele que abre o recebimento.
Editar, trocar o segredo e desligar a conexão seguem permitidos.

### À espera de confirmação

Uma conexão ligada espera a confirmação de uma pessoa (`awaitingConfirmationAt`,
com `stripe.connection_held` na auditoria) depois de:

- a empresa ser reativada (#1040), em qualquer ambiente;
- a emissão real ser ativada de novo (#1355), só a de Produção
  ([ISSUANCE.md](ISSUANCE.md#liberação-da-emissão-real)).

Ela não é desligada: `active` também é o que deixa terminar o cancelamento já
aceito e o que registra um reembolso. Desligada, a operação na fila ficaria
presa, e um reembolso perdido deixaria emitir uma cobrança já devolvida. Até a
confirmação:

- o pagamento pronto para emitir fica `failed` com
  `STRIPE_CONNECTION_UNCONFIRMED`, sem gastar número, e completar ou tentar de
  novo é recusado com o mesmo código;
- depois dela, nenhuma cobrança parada sai sozinha, nem a recusada durante a
  retirada (`ISSUANCE_PRODUCTION_DISABLED`): uma pessoa tenta de novo cada uma
  (provas: `platform/convex/stripe.test.ts` › "reativada, a cobrança nova espera
  a confirmação e sai depois dela, sem se perder" e
  `platform/convex/stripeRelease.test.ts` › "na liberação seguinte, a cobrança
  espera a confirmação de uma pessoa, e nada sai em lote");
- em Produção, a nota já pedida e ainda não autorizada segue
  [a regra da liberação](ISSUANCE.md#liberação-da-emissão-real); a única que
  volta a andar sozinha depois da confirmação é a que já tinha sido enviada e
  que o fisco não encontra. Numa espera longa, a operação dela esgota as
  consultas e pausa com `RECONCILIATION_REQUIRED`: confirmar não a retoma.
  Quem cuida da integração a retoma pela API, como diz a nota em Emissões, porque
  o Painel recusa a operação de um projeto (`INTEGRATION_RECORD`);
- o reembolso segue `refundPolicy`, como sempre.

Confirmar é um Proprietário ou Administrador salvar a conexão ativa; em
`production`, com a emissão liberada antes. A nova liberação muda a versão da
conexão, inclusive da que já esperava, então a tela aberta antes dela recebe
conflito em vez de confirmar.
Repetir o ciclo mantém a espera e o primeiro motivo, e salvar com a empresa
arquivada só edita. O Painel mostra a espera e o motivo na conexão, e a tela da
emissão real conta as que esperam. A API REST, os webhooks e os e-mails não
trazem o estado de nenhuma conexão Stripe.

Reverter o código que criou `awaitingConfirmationAt` ou
`awaitingConfirmationCause` pede cuidado depois da primeira espera gravada. O
schema antigo recusa o campo, e o deploy para; manter só o campo no schema
publica, mas o código antigo ignora a espera e volta a emitir sozinho. Mantenha
o campo e a trava, ou desligue as conexões em espera e limpe o campo antes de
reverter.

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
a conexão procura a cobrança já emitida na empresa e no ambiente, pelo mesmo id,
pelo mesmo PaymentIntent ou pela fatura que o Checkout criou. A busca é pelo
índice da cobrança, não pela lista de conexões, para não depender de quantas o
plano permite (#1014). Se outra conexão já a emitiu, a linha fica `ignored` com `DUPLICATE_CHARGE` e o reembolso
segue só a conexão que emitiu.
A primeira a emitir fica com a nota; se o fisco rejeitar essa NFS-e, ela
deixa de contar, e a próxima conexão que emitir, em outro projeto, fica com o
pagamento. A linha que já ficou `ignored` não se libera: corrija ou tente de
novo pela conexão que emitiu. Se uma conexão emite só faturas e a outra só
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
projeto. Depois de uma rejeição do fisco, corrigir ou tentar de novo usa
`stripe:{id}:{n}`, porque o número rejeitado já foi gasto. O cancelamento usa
`stripe-cancel:{ch_…|dp_…}` com motivo 9.

### Chave compartilhada com a API

Se o sistema envia `POST /v1/issuances` para uma cobrança do Stripe, use desde
a primeira tentativa o mesmo projeto, empresa, ambiente e `Idempotency-Key`
da conexão. O SDK 0.4.0, ainda não publicado, oferece `stripeIssuanceKey(id)`.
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
de agir: enquanto ela puder valer, liberar o evento repete a falha. Rejeitada,
na mesma empresa e ambiente, a liberação passa para a primeira chave livre (`stripe:{id}:{n}`; prova:
`platform/convex/stripe.test.ts` › "a tentativa gasta por outro pedido só é
pulada depois que a nota dele é rejeitada").

Mantenha um único emissor por cobrança. A chave compartilhada protege a
transição e não concilia pedidos enviados antes com outra chave. Preserve
as chaves anteriores nas retentativas e configure a data de início para
excluir as cobranças já tratadas.

### Liberar um evento

Uma pessoa com escrita na empresa (`owner`, `admin`, `operator`) completa o
tomador de um evento pendente ou com falha (`stripe.completeEvent`) ou tenta de
novo (`stripe.retryEvent`). A emissão continua saindo sob a concessão da
conexão, e quem liberou fica em `completedBy`.

Depois da rejeição do fisco, as duas valem de novo: "Corrigir dados" abre o
formulário com o tomador que foi na nota rejeitada, e "Tentar novamente" repete
o pedido (#1352). Só a NFS-e `rejected` prova que não há nota; em processamento,
incerta, autorizada, em cancelamento ou cancelada, as duas são recusadas. Quem
libera em segundo lugar encontra o evento na fila e também é recusado (prova:
`platform/convex/stripe.test.ts` › "clique duplo e duas pessoas ao mesmo tempo
fazem um pedido só, com os dados do primeiro"). Corrigir pelo formulário de
Emissões criaria uma nota fora da linha do Stripe, que o reembolso não acha.

A conexão que não emite é recusada antes de mexer no evento: desativada
(`STRIPE_CONNECTION_DISABLED`), sem acesso à empresa
(`STRIPE_CONNECTION_REVOKED`), à espera de confirmação
(`STRIPE_CONNECTION_UNCONFIRMED`) ou de `production` sem a emissão liberada
(`ISSUANCE_PRODUCTION_DISABLED`). Se a recusa viesse só da emissão, a nova
tentativa já teria subido `attempt` e desfeito a ligação com a nota rejeitada.

A linha liga só a nota da tentativa atual, a que o reembolso cancela. As
rejeitadas antes dela são achadas pela chave de idempotência de cada tentativa,
o que também recupera as que perderam a ligação antes da #1352; as 10 últimas
aparecem no evento, e todas ficam em Emissões.

O motivo da rejeição aparece na linha, com os rótulos de Emissões e o texto do
fisco literal (#1353). O `developer` abre a tela para configurar a integração,
mas não lê documento fiscal: não recebe a mensagem do fisco, nem a do
cancelamento, vê a DPS sem link e não tem ação sobre o evento. A nota leva
`rejections: null`, que não é a lista vazia de uma recusa sem mensagem (prova:
`platform/convex/stripe.test.ts` › "a mensagem do fisco vai a quem lê a emissão;
ao Desenvolvedor do projeto, só o código (#1353)").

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

1. Instale o CLI e entre na conta de teste com `stripe login`.
2. Suba a plataforma com `bun run dev` e anote a URL do site do Convex local
   (`VITE_CONVEX_SITE_URL`, um endereço `http://127.0.0.1:…`).
3. No console, com o Sandbox na lateral, crie a conexão Stripe e copie o id dela da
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

O roteiro cria uma organização local, uma empresa fictícia do Simples e uma
conexão de exportação, e no Stripe de teste clientes fictícios em CAD e um
relógio de teste, apagado no fim. As chamadas ao Stripe passam pelo CLI, que
usa o próprio login: o roteiro não lê chave. O relatório
`.ci-results/747/report.json` guarda estados, códigos, valores e versões, sem
ids do Stripe nem segredo. Cada cenário afirma o resultado esperado, e um
desvio encerra o ensaio com código de saída 1. A rodada de 12/12/2026 está na
#747.

O que o ensaio mostrou do Stripe:

- Na assinatura, o `invoice_payment.paid` sai no mesmo segundo do
  `invoice.paid`. Na fatura avulsa paga por `/pay`, sai dezenas de segundos
  depois, e um estorno logo depois do pagamento chega antes da ligação. A
  ordem varia: o roteiro afirma a ordem (`refundBeforeLink`) e, quando a
  ligação chega primeiro, termina `failed`; basta rodar de novo.
- A linha da fatura traz o produto em `pricing.price_details.product` na
  assinatura, na renovação, no ajuste proporcional e no item avulso.
- No ensaio, `effective_at`, `finalized_at` e `created` caem no mesmo dia, então
  ele não distingue qual dos três a leitura da [data da fatura](#data-da-fatura)
  usou.
- Empresa fora do Simples com atividade do subitem 1.05 tem a exportação
  recusada com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED` (Ato Conjunto 4/2026,
  [ISSUANCE.md](ISSUANCE.md#códigos-de-erro)); por isso a empresa fictícia é
  do Simples.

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
  `amount` dela cobre o valor do pagamento, na mesma moeda. O Stripe avisa que o
  valor disputado pode diferir do cobrado também por variação cambial; uma
  disputa da cobrança inteira que chegue alguns centavos menor fica
  `DISPUTE_PARTIAL`, e o cancelamento, se couber, é feito pela emissão. A
  comparação é com o pagamento, sem somar reembolsos parciais anteriores.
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
- Fatura com dois pagamentos (#1349): os eventos de uma fatura real do modo de
  teste, na `2026-11-18.endive`, passaram pelo código no `convex-test`, sem o
  endpoint. Os dois `charge.refunded` saíram antes das duas ligações.
- Um evento perdido (endpoint fora do ar por mais de 3 dias) não é buscado no
  Stripe; reenvie pelo painel do Stripe.
