# Cobrança das assinaturas

A Freecorps cobra os planos pagos da plataforma só por cartão, pelo Stripe:
primeira mensalidade integral, upgrade pela diferença integral, downgrade e
cancelamento na renovação (#556, 27/10/2026). Mensal e anual correm de
aniversário a aniversário da contratação
([ADR 0012](../adr/0012-periodo-por-aniversario.md)). O catálogo, com cotas e
preços em [`planCatalog.ts`](../../platform/convex/lib/planCatalog.ts), e o
anual estão ligados na produção desde 09/12/2026 (#35). Toda contratação passa
por `requirePlanAdmissions`: sem `platformPlanSettings.enabled` e janela de
admissão aberta, nada é vendido.

**Só o cartão.** Em 03/11/2026 o mantenedor decidiu não aceitar Pix, e o Pix
assistido saiu do código em 09/11/2026 (#125). As regras de Pix das ADRs 0010
e 0012 ficam nelas só como registro da decisão.

Não confundir com a [conexão Stripe](STRIPE.md) (ADR 0006): ela recebe os
pagamentos dos apps consumidores para pedir emissão de NFS-e em nome deles.
Esta cobrança é da própria Freecorps, com conta, chave e endpoint próprios.

## Peças

| Peça                                                               | Onde                                                                    |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Tabelas `billing*`                                                 | `platform/convex/lib/billingSchema.ts`                                  |
| Cliente da API, leitura de fatura e assinatura, regra de concessão | `platform/convex/lib/billingStripe.ts`                                  |
| Aplicação de fatura paga ao plano ou ao termo anual                | `platform/convex/lib/billingCore.ts`                                    |
| Checkout, console, reconciliação e eventos                         | `platform/convex/billing.ts`, endpoint em `billingRest.ts`              |
| Termo anual: prazo, reembolso e upgrade (puro); gravação; início   | `lib/annualTerms.ts`, `lib/planTerms.ts`, `lib/planCore.ts`, `plans.ts` |
| Tela                                                               | Uso e plano, `apps/console/src/billing/plans.tsx` e `plans-billing.tsx` |

## O servidor manda

O console só manda a intenção (plano, ciclo e chave de idempotência). O servidor
confere papel, organização, catálogo e admissão, calcula o valor e cria a sessão
de Checkout com o preço que ele escolheu. O retorno do navegador
(`?cobranca=retorno`) só pede uma nova conferência; o plano muda quando uma
**fatura paga** é lida de volta da API do Stripe. A volta pelo link de cancelar
(`?cobranca=cancelado`) não pede nada e não afirma nada sobre a cobrança: a
sessão pode estar paga em outra aba ou ainda aberta (#1300; prova:
`apps/console/src/billing/hire.test.tsx` › "a volta pelo link de cancelar não
afirma nada sobre a cobrança nem consulta o Stripe (#1300)").

Em Uso e plano, `?cobranca=` sai do endereço depois de lido (#1403). O `retorno`
só sai quando a conferência responde: se ela falha ou a conexão cai no meio, ele
fica, e a recarga ou a reconexão confere de novo (prova:
`apps/console/src/billing/plans-billing.test.tsx` › "a conferência do retorno que
falha ou cai com a conexão fica no endereço até o Stripe responder (#1403)"). Na
etapa de contratação ele fica até o plano ser confirmado: sem ele, uma recarga
durante a espera ofereceria pagar de novo, ou diria que nada foi cobrado.

- **Papéis.** `owner` e `admin` contratam, mudam, cancelam e abrem o portal
  (`requireManager`). Os demais papéis não veem a cobrança; login sem
  membership e outra organização são recusados.
- **Preços.** Antes de cada uso o servidor confere que os preços das lookup
  keys ([Configuração](#configuração)) estão ativos, em BRL, licenciados e com
  o valor exato do catálogo. Um preço alterado no Stripe sem o catálogo para a
  venda daquele tier (`BILLING_UNAVAILABLE`), sem cobrar nada; os outros tiers
  continuam à venda e as faturas deles continuam conferidas.
- **Organização e cliente.** Cada organização tem um Customer por modo do
  Stripe. O id do Customer é o único vínculo que volta do Stripe; metadados de
  outra organização numa fatura deste Customer bloqueiam a fatura
  (`ORGANIZATION_MISMATCH`), e um Customer desconhecido é ignorado.

## Contratação e ciclo

A pessoa pode escolher o plano pago já no cadastro, mas nada é cobrado antes
de a organização existir: depois de criá-la, quem a administra cai na etapa de
contratação (`/app/<slug>/contratar`), que leva ao Checkout ou segue no
Sandbox. O endereço de retorno sai do servidor
([frontend.md](../desenvolvimento/frontend.md)).

O mensal é cobrado na contratação e vai do instante do pagamento ao mesmo dia
e horário do mês seguinte, em UTC. O Stripe ancora a assinatura nesse instante
(`billing_cycle_anchor`) e renova sempre contando da âncora: assinada em 31/01
às 10:00:07 UTC, ela renova em 28/02 e depois em 31/03, no mesmo horário.

| Situação                                    | Cartão mensal                                                                                                                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contratar sem plano pago em vigor           | Checkout em modo `subscription` só com o preço recorrente do tier: a mensalidade integral é cobrada no pagamento, sem item avulso, cupom nem pró-rata.                                               |
| Termo anual em vigor ou agendado            | Espera o fim do último termo (`ANNUAL_TERM_ACTIVE`, com `availableAt`). O cartão não tem início adiado.                                                                                              |
| Mensal do cartão em vigor, renovação parada | Uma assinatura nova seria um segundo plano pago: `PLAN_UNAVAILABLE`. A renovação é "Retomar renovação".                                                                                              |
| Renovação                                   | Fatura `subscription_cycle` no aniversário: concede um mês da âncora, com o preço do catálogo.                                                                                                       |
| Upgrade com assinatura que renova           | Checkout em modo `payment` pela diferença integral do mês do plano; ao pagar, o plano sobe até o mesmo fim e a assinatura passa ao preço maior com `proration_behavior: none` e a âncora inalterada. |
| Downgrade                                   | `changeRenewal`: confere que o uso cabe e troca o preço da próxima renovação; o mês pago não muda.                                                                                                   |
| Cancelamento                                | `cancel_at_period_end`: sem multa, sem reembolso proporcional; o período pago continua. "Retomar renovação" desfaz antes do fim.                                                                     |
| Encerramento da organização                 | A assinatura é cancelada na hora no Stripe, sem reembolso automático do mês pago.                                                                                                                    |

O upgrade é recusado a 45 minutos do fim do mês (`PERIOD_CLOSING`), e a
sessão expira antes do fim: o pagamento e a troca de preço não atravessam a
renovação. Assinaturas anteriores à fatia 2a da ADR 0012 têm a âncora no dia 1
às 00:00 UTC e continuam renovando nos meses civis, com as chaves `AAAA-MM`.

### Cancelar com a renovação recusada

Cancelar ou retomar a renovação não mexe na fatura recusada: ela segue aberta e
o Stripe mantém o calendário de tentativas. Paga a tempo, concede o período
inteiro, salvo as [retenções](#como-uma-fatura-vira-plano); no fim dele a
assinatura termina ou, retomada, renova. Se todas falham, o Stripe cancela a
assinatura e para de tentar, mas a fatura continua pagável e, paga tarde demais,
fica retida.
Por isso, em `past_due`, `periodEnd` é o fim de um período ainda não pago: a
tela mostra a cobrança em aberto no lugar dele (#1251; prova:
`apps/console/src/billing/plans-billing.test.tsx` › "cancelar a renovação do
$cycle em atraso diz que a cobrança recusada continua, e a tela segue o que foi
gravado (#1251)"). Conferido em modo de teste em 25/12/2026, com relógio de
teste, no mensal e no anual (a retomada, só no mensal). A exceção é a
[substituída por outra assinatura](#renovação-não-paga-e-nova-assinatura).

### Cancelar logo depois do aniversário

No aniversário o Stripe já abre o período novo, com a fatura em rascunho, e só
a cobra cerca de uma hora depois. Cancelar a renovação nesse intervalo vale
para o período seguinte: a fatura é cobrada do mesmo jeito. A conta guarda essa
cobrança em `pendingRenewal`, e a tela a mostra, sem dizer que nada será
cobrado (#1415; prova: `platform/convex/billingRenewalPending.test.ts` ›
"cancelada a renovação com a fatura %s, a conta diz que ela ainda vem").
Conferido em modo de teste em 26/12/2026, com relógio de teste: cancelada a
renovação no intervalo, o cartão bom foi cobrado e o ruim, recusado. Encerrada a
assinatura na hora, o rascunho fica lá e nunca é cobrado, por isso só conta o de
uma assinatura viva.

Pago um anual nesse intervalo, a conferência
[cancela a mensalidade antes da cobrança](#mensalidade-ainda-em-rascunho).

### Troca de plano na renovação do mensal

`renewalTier` é a intenção gravada antes de falar com o Stripe; a próxima
cobrança só muda quando a assinatura lida de volta mostra o preço novo
(`subscription.tier`). Enquanto os dois diferem, a tela mostra o preço que o
Stripe ainda cobra e pedir o mesmo plano de novo é aceito. Um timeout não prova
que a troca falhou, por isso o pedido não é desfeito: a conferência agendada com
ele lê o Stripe, envia a troca se ainda faltar e se repete até dar certo (#1250;
prova: `platform/convex/billingRenewalSwitch.test.ts` › "sem ninguém tentar de
novo, a conferência se repete sozinha até o Stripe confirmar").

### Período da fatura mensal

Cada fatura mensal é conferida contra a âncora da assinatura (invariante 6 da
ADR 0012): a linha no preço mensal precisa cobrir exatamente um mês da âncora,
na primeira fatura e em cada renovação; fora disso, fica `blocked` com
`INVOICE_UNEXPECTED`. A âncora vem da leitura das assinaturas do Customer, ou
da assinatura lida pelo id quando a lista não a trouxe, que também é gravada na
conta. Sem âncora conhecida, a fatura não é registrada (`ANCHOR_UNKNOWN`) e
volta na conferência seguinte.
A linha de `usagePlans` concedida leva `periodAnchor` igual à âncora, e as
cotas viram nos aniversários ([USAGE.md](USAGE.md#período-de-cota)).

Se a troca de preço de um upgrade pago não chegar ao Stripe antes da fatura do
aniversário, a renovação sai pelo tier anterior. O dinheiro entrou por esse
preço, então o mês é concedido nesse tier, mas a concessão fica `applied` com
`RENEWAL_BELOW_UPGRADE` e aparece em `billing:overview` (`reviews`) até
`billing:resolveReview`. Uma pessoa combina com o cliente a diferença ou o
reembolso.

### Como uma fatura vira plano

Cada fatura paga é pesada uma vez (`billingGrants.invoiceId`) e termina em um
de três estados:

- `applied`: plano ativado por `activateCatalogPlan` até o fim do período
  comprado; uma fatura anual cria um termo.
- `skipped`: nada a fazer, como um mês já pago cobrado R$ 0 ou um plano mais
  longo que a equipe atribuiu. Uma fatura antiga nunca encurta o plano; se o
  plano mais longo foi pago no cartão, ela é um pagamento duplicado.
- `blocked`: o dinheiro entrou e uma pessoa resolve, por reembolso no painel
  do Stripe ou ajuste por `usage:assignPlan`, e marca com
  `billing:resolveReview`. Entram aqui o pagamento duplicado, atrasado, de
  valor, moeda ou preço desconhecidos, a fatura fora do formato esperado, a
  organização errada ou encerrada, o plano personalizado e a recusa da
  admissão. Uma fatura mensal paga para um mês coberto por um termo anual fica
  `blocked` com `ANNUAL_TERM_ACTIVE`, nunca `SUPERSEDED`. Enquanto ninguém
  resolve, [nenhum Checkout abre](#pagamento-retido-e-contratação).

Fatura não paga não é registrada e volta a ser lida na próxima conferência. A
conferência lê as faturas da mais nova para a mais antiga até a página que traz
uma fatura já pesada. Assim, uma renovação paga durante uma falha da
conferência continua sendo lida depois de faturas mais novas.

O Stripe aceita o pagamento de uma fatura antiga muito depois, e o aviso pode se
perder. Por isso cada conferência anota as faturas que leu e ainda não se
resolveram (`billingConferences.unsettledInvoices`), e as seguintes leem cada
uma pelo id, por mais novas que haja na frente (#1318; prova:
`platform/convex/billingUnsettledInvoices.test.ts` › "sem aviso, a conferência
pesa todas as antigas pagas e deixa de lê-las"). A fatura só sai da lista
pesada, anulada ou apagada no Stripe. A primeira conferência de uma conta sem
essa lista lê o histórico uma vez, até 200 faturas. A antiga lida pelo id não
aparece no aviso de pagamento recusado da tela, que fala do plano de agora.

## Políticas decididas em 28/10/2026

- **Inadimplência: sem carência.** Renovação recusada não estende o plano: ele
  vence no fim do mês pago, novas entradas param e leitura e exportação
  continuam. O Stripe tenta de novo (Smart Retries); o pagamento recuperado
  ativa o mês inteiro, sem pró-rata. Esgotadas as tentativas, a assinatura é
  cancelada pelo Stripe. A tela mostra a fatura aberta com o link de
  pagamento. Desde a #497
  ([ADR 0014, §2](../adr/0014-guarda-so-com-a-conta-ativa.md#2-inadimplência-bloqueio-no-vencimento-e-70-dias-para-exportar)),
  leitura e exportação continuam só até o 70º dia depois do vencimento, e
  então a organização é encerrada sem guarda dos documentos fiscais
  ([inadimplência](ORGANIZATIONS.md#inadimplência) das organizações).
  Contratar um plano pelo painel encerra a inadimplência na hora, e desistir do
  anual não a reabre (#1375); o plano atribuído a encerra só na verificação
  seguinte.
- **Reembolso e contestação: só sinalizam.** `charge.refunded`,
  `charge.dispute.created` e `charge.dispute.closed` de um Customer conhecido
  ficam em `billingEvents` com `review: true` e aparecem como "Em análise pela
  equipe" desde a primeira tentativa, mesmo que a conferência com o Stripe
  falhe. O plano não muda, e uma contratação nova não espera por eles. Reembolso
  é sempre manual, pelo painel do Stripe.
- **Termos.** Estas regras estão na seção 5A dos termos de uso desde a versão
  [1.0](../termos/arquivo/termos-de-uso-2026-11-01.md) (01/11/2026, #428).

## Período por aniversário, decidido em 03/11/2026

O dono decidiu que toda assinatura paga, mensal ou anual, corre do instante da
contratação ao mesmo dia e horário do mês ou do ano seguinte e renova nesse
aniversário; que o anual no cartão começa e é cobrado na contratação; e que as
cotas dos planos pagos seguem o mês da assinatura
([ADR 0012](../adr/0012-periodo-por-aniversario.md)). Isso substituiu o mês
civil UTC, a renovação no dia 1 e o anual que começava no dia 1 do mês
seguinte. A decisão está implementada, e a seção 5A dos
[termos de uso 1.2](../termos/arquivo/termos-de-uso-2026-11-04.md), no console
desde 04/11/2026, descreve este modelo.

## Decisões do catálogo

Vindas da proposta comercial aprovada na #429 (27/10/2026) e da #708
(11/12/2026), que trocou o Gratuito pelo Sandbox, sem Produção, e criou o
Essencial como entrada paga em Produção:

- Não há implantação obrigatória. A consultoria de integração é opcional, a
  R$ 180/h, e não financia a operação do plano. O Personalizado é por
  orçamento, sem piso público, com cotas finitas fixadas em `usage:assignPlan`.
- A gratuidade não se multiplica: criar contas ou organizações para somar
  Sandboxes e fugir de um plano pago é proibido. O produto limita o Sandbox a
  uma organização por proprietário e uma empresa por organização, mas não
  identifica controle comum entre CNPJs; não anuncie a regra como bloqueio
  automático. Suspeita exige revisão manual e chance de esclarecimento.
- O suporte não varia por plano: um canal por e-mail, sem prazo garantido, para
  todas as organizações ([PUBLIC.md](PUBLIC.md#ajuda-e-condições-de-acesso-519)).
  Metas de suporte e SLA não são anunciadas antes de medidas.
- Limite, downgrade ou cancelamento nunca apaga histórico nem encurta a
  [guarda](RETENTION.md); cancelar o plano e encerrar a organização são ações
  distintas.
- A [empresa arquivada](COMPANIES.md#arquivar-e-reativar) continua ocupando a
  vaga do plano (#1040): conta no limite e no downgrade. Assim não há rodízio de
  empresas a evitar, e reativar nunca esbarra no limite.
- A empresa de demonstração não ocupa vaga. Ela não emite nem captura e tem CNPJ
  fixo, um por organização, então não multiplica o plano; contada, ela travava
  quem a explorava e depois contratava o Essencial, de uma empresa (prova:
  `platform/convex/plans.test.ts` › "keeps the plan's company slot for a real company after the demonstration one").

## Janela de admissão

`admissionsUntil`, em `platformPlanSettings`, limita só a **nova reserva** de
capacidade: o primeiro plano de uma organização e o upgrade, que reservam mais
estoque ou subsídio. Quem já tem a reserva renova, volta ao cartão ou desce de
plano depois que a janela fecha. A regra fica em `allocateOffer`
(`platform/convex/lib/planCore.ts`), que todos os caminhos de contratação e a
fatura paga usam. O mantenedor a decidiu em 29/10/2026 na #549. Antes, a
renovação depois da janela ficava `blocked` para a equipe, já paga.

Os totais reservados ficam na mesma linha global de `platformPlanSettings`.
Entre as contratações, só a nova reserva os grava, serializada contra o estoque
exato. A renovação, a descida e a volta ao cartão mantêm a reserva e apenas
leem a linha, então renovações de organizações diferentes não conflitam nela
(#573; prova: `platform/convex/billingReconcileContention.test.ts` ›
"conciliações concorrentes de organizações diferentes renovam sem escrever na
linha global de totais").

## Plano anual

O anual dá 12 meses pelo preço de 10
([ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md), decisões 4.2
e 9). O Sandbox não tem anual. O anual de cada tier só é vendido com o preço
anual dele conferido no Stripe; sem ele, só aquele anual é recusado
(`BILLING_UNAVAILABLE`).

- **Interruptor.** `platformPlanSettings.annual`, desligado quando ausente,
  só muda pela mutation interna `plans:configureAnnual`, com versão esperada e
  evidência, e exige o catálogo ligado. Desligar interrompe só a venda nova: a
  fatura anual paga depois continua virando termo, porque o dinheiro já entrou.
- **Prazo.** O termo começa em qualquer instante e termina no aniversário, 12
  meses depois. O mês do termo é contado sempre do início, com o dia limitado
  ao último dia do mês: um termo de 31/01 às 10:00 vira o mês em 28/02 (29/02
  no bissexto) e em 31/03.
- **Âncora da cadeia.** A âncora é o `billing_cycle_anchor` da assinatura
  (invariante 6). Cada termo renovado grava a âncora da cadeia, e os meses, o
  fim e a âncora das cotas contam dela: uma cadeia de 29/02/2028 renova em
  28/02/2029, e o 2º mês desse termo começa em 29/03, não em 28/03. Gravar foi
  preferido a derivar do termo anterior porque a rescisão, a renovação
  atrasada e o fim do mensal renovado deixam o termo sem um antecessor em vigor
  para consultar.
- **Um plano pago por vez.** Um termo em vigor ou agendado recusa com
  `ANNUAL_TERM_ACTIVE` a ativação mensal que ele encurtaria, a atribuição
  manual no instante coberto, o Checkout mensal e "Retomar renovação" de outra
  assinatura, que renovaria mês a mês dentro do anual. Uma fatura mensal paga
  num mês coberto fica `blocked`. No cartão, o anual substitui na hora um
  mensal em vigor do mesmo tier ou menor, sem desconto.
- **Encerramento.** Com um termo em vigor ou agendado, o owner não encerra a
  organização: o fim do anual passa pelo suporte ("Rescindir"), que calcula o
  reembolso. Rescindido o termo, o owner volta a encerrar.
- **Nenhum termo ao lado de um cartão que renova.** O Checkout anual é
  recusado enquanto uma assinatura ainda renova (`SUBSCRIPTION_RENEWING`) ou
  há outro Checkout aberto. Na outra ordem, "Retomar renovação" é recusada
  enquanto um Checkout que inicia outra assinatura ainda pode ser pago
  ([Retomada e Checkout](#retomada-e-checkout)).
- **Decisões de 30/10/2026**
  ([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6523073174)):
  - o reembolso integral em 7 dias vale para cada cobrança anual, inclusive
    as renovações;
  - "Não renovar" é do próprio cliente, sem reembolso e com os meses pagos
    mantidos; "Rescindir" passa pelo suporte, com o reembolso calculado pelo
    servidor e o acesso até o fim do mês corrente do termo
    ([ADR 0012](../adr/0012-periodo-por-aniversario.md#3-reembolso-pelo-mês-da-assinatura));
  - o upgrade do anual para um plano maior mantém a data de renovação, e a
    renovação passa a ser do plano novo.
- **Termos.** A seção 5A dos termos de uso trata o anual desde a 1.0; o
  mantenedor aprovou a redação sem revisão jurídica (#428,
  [decisões de 01/11](../v1.0/TERMS-DRAFT.md#decisões-de-01112026)).

### Termo agendado

Um termo cuja fatura foi paga antes do início dele, como uma renovação paga
antes do aniversário, fica `scheduled`: o estoque do tier é reservado na hora e
`plans:activateScheduledTerm` é agendada para o início. A ativação relê o termo
e não faz nada se ele não estiver `scheduled` ou se o início não chegou, então
pode rodar de novo ou atrasada. Se a admissão recusar, ou se a execução chegar
depois do fim do termo, o código fica em `blockedCode`, sem nova tentativa e
sem conceder nada. Um termo em vigor ou agendado mantém a organização fora do
arquivo frio.

**Operador.** Um termo `scheduled` com `blockedCode` está pago e sem plano. O
operador resolve a causa (estoque, inventário, uso acima do plano) e chama
`plans:activateScheduledTerm` com o `termId`; sem solução, rescinde o termo,
com reembolso integral ([Rescisão do anual](#rescisão-do-anual)). Como os crons
estão desligados no perfil hospedado, a mesma chamada é a conferência manual de
um termo cujo início passou sem ativação.

### Fatura anual do cartão

Uma fatura anual paga vira termo, concedido na hora até o fim do termo, com a
admissão reservada nessa concessão. A primeira fatura precisa ser a
`subscription_create` do pagamento, no valor e no preço anual conferidos do
tier. Cada fatura anual, a primeira e as renovações, só concede quando a linha
cobre exatamente um ano da âncora; senão, `INVOICE_UNEXPECTED`. A renovação no
aniversário cria o termo seguinte sem intervalo e sem nova reserva. A
deduplicação por `invoiceId` garante um termo por fatura, em qualquer ordem e
repetição.

- **A assinatura anual nunca passa a um preço mensal**, que reiniciaria a
  âncora e cobraria na hora. Ela só troca de preço anual depois de um upgrade
  pago, ou volta ao anterior quando esse upgrade é desfeito, sempre com a
  âncora inalterada. O downgrade de uma assinatura anual é recusado.
- **Retomada.** Com termos em vigor ou agendados, "Retomar renovação" só vale
  para a assinatura anual que comprou todos eles, porque ela renova o próprio
  termo. A assinatura de um termo rescindido recusa a retomada
  (`ANNUAL_TERM_RESCINDED`). Uma assinatura mensal que um anual substituiu
  também recusa (`SUBSCRIPTION_REPLACED`, #555): retomada, ela cobraria um mês
  de um plano que não comprou, dentro do acesso do anual já pago.
- **Bloqueios.** Além dos de [Como uma fatura vira plano](#como-uma-fatura-vira-plano),
  ficam `blocked`, sem termo, a fatura paga depois do 1º mês do termo, a que
  encontra outro termo cobrindo o início, a de uma assinatura cujo termo foi
  rescindido e a que encontra um mensal maior em vigor. Uma fatura anual
  bloqueada não tem plano a ajustar: o operador reembolsa pelo painel do Stripe
  e marca com `billing:resolveReview`; na renovação, cancele também a assinatura,
  que segue ativa. Com o preço anual sem conferência, a
  renovação fica `blocked` e não é pesada de novo quando o preço volta a
  conferir.

**Primeira fatura bloqueada.** Ela cobrou um ano que não virou termo, e a
assinatura cobraria de novo no aniversário. Por isso a concessão agenda
`billing:stopBlockedAnnual`, que cancela a assinatura na hora, sem pró-rata nem
crédito; o reembolso continua manual. Esgotadas as retentativas, a parada
aparece em `billing:overview` como `SUBSCRIPTION_STOP_FAILED`, e o operador
repete com `bunx convex run billing:stopBlockedAnnual` e `organizationId`,
`grantId` e `attempt: 0`. Nada é cancelado quando a assinatura já comprou um
termo em vigor ou agendado: ela renova esse termo.

### Checkout anual

`billing:checkout` com `cycle: "annual"` abre o Checkout do anual. O Stripe
cobra o 1º ano no pagamento e ancora a assinatura nesse instante. Papéis,
membership, chave de idempotência e admissão são os do mensal. O servidor cobra
o anual integral, sem desconto de um mês já pago, e a conclusão da sessão não
concede nem reserva nada: o termo nasce da fatura paga.

As recusas acontecem antes de qualquer chamada ao Stripe. Duas são decisões:

- `SUBSCRIPTION_RENEWING`: uma assinatura por cartão ainda renova, e o
  cliente precisa usar "Não renovar" antes. O servidor não cancela a renovação
  por causa de um Checkout só aberto: abandonado, ele deixaria a organização
  sem renovação, e uma repetição no meio dessa troca poderia cobrar duas vezes.
- `ANNUAL_TERM_ACTIVE`: há um termo em vigor ou agendado, mesmo no último mês
  dele. Um anual novo abre uma cadeia nova e não começa depois de outro termo;
  o termo renova pela própria assinatura.

Um anual menor que o mensal em vigor espera o fim dele (`PLAN_UNAVAILABLE`),
porque o downgrade só vale na renovação. Se a admissão recusar entre o
pagamento e a concessão, a fatura fica `blocked`, a assinatura é cancelada
antes de cobrar de novo e o reembolso é manual. Os termos 1.2 não prometem mais
o cancelamento sem cobrança: essa cobrança entra no reembolso de cobrança
indevida da seção 5A (ADR 0012, Consequências).

**Portal.** No sandbox, em 31/10/2026, "Don't cancel subscription" do portal
reativou o mensal antigo mesmo com uma assinatura anual já criada. Por isso o
portal só permite cartão e faturas, com cancelamento e troca de plano
desativados, e o servidor confere a configuração da sessão antes de entregar a
URL. Cancelamento e retomada passam pelo console.

Até a fatia 2b, o Checkout anual ancorava no dia 1 seguinte. Os nomes das
tarefas que ele agendava (`billing:recheckAnnualAdmission`,
`billing:stopRefusedAnnual` e `billing:retryAnnualStop`) continuam como funções
internas que só registram `billing.legacyAnnual` no log, para que uma tarefa
ainda na fila de um deployment de teste não falhe. Não as remova sem conferir
as filas.

### Retomada e Checkout

"Retomar renovação" e o Checkout de outra assinatura nunca seguem os dois
(#1249; prova: `platform/convex/billingResumeCheckout.test.ts` › "a retomada e o
Checkout pedidos ao mesmo tempo nunca seguem os dois"):

- **Checkout primeiro.** A retomada é recusada (`CHECKOUT_PENDING`), e a saída
  da pessoa é "Desistir". Um Checkout vencido sem leitura é conferido no Stripe
  antes, como na [vaga do Checkout](#eventos-e-reconciliação). O Checkout de
  upgrade não segura a retomada, porque não cria assinatura.
- **Retomada primeiro.** O pedido fica anotado na conta antes de ir ao Stripe, e
  o Checkout é recusado (`RENEWAL_RESUMING`) até a resposta ser lida. Sem
  resposta, ou com outra retomada ainda sem resposta, só uma conferência depois
  do prazo libera o Checkout, porque um timeout não diz se a retomada valeu.
- **Anual pago com a mensal renovando.** Só acontece por fora do Painel, como
  uma retomada feita no painel do Stripe. A conferência para a renovação da
  mensal (`cancel_at_period_end`) quando há um termo do cartão em vigor, porque
  o anual já a substituiu e cada fatura dela ficaria `blocked` com o dinheiro
  recebido.

#### Renovação não paga e nova assinatura

Paga outra assinatura, a conferência anula no Stripe a renovação recusada da
anterior, para a próxima tentativa, ou o link dela, não cobrar um período que
nada compraria. O mantenedor decidiu assim em 26/12/2026 para a mensal trocada
pelo anual, com aviso na tela antes de assinar (#1414); a troca de anual por
anual, de mensal por mensal e de anual por mensal segue a mesma regra (#1437).

- **Só com a nova concedida.** Assinatura aberta, vencida ou retida para a
  equipe não anula nada. Anular não tem volta, por isso `unpaidRenewal` exige
  que a própria fatura prove ser a renovação de uma assinatura do catálogo, sem
  nada recebido, e `replacedRenewals`, que o período pago da outra cubra agora e
  não tenha começado antes; na dúvida, ela fica como está.
- **A anterior não pode renovar.** De duas que renovam, a escolha é de uma
  pessoa (`SUBSCRIPTION_DUPLICATE`). A exceção é a mensal ao lado do anual, que a
  conferência já para sozinha.
- **Cobrada antes do anual, a mensalidade concede o mês**, que o anual do mesmo
  plano ou de um maior substitui sem desconto, como qualquer mensal em vigor. A
  tela diz isso antes de assinar. Um anual menor, já aberto no Checkout e pago
  depois dela, fica retido (`PLAN_UNAVAILABLE`).
- **Cobrada depois do anual, o dinheiro fica retido.** O Stripe recusa anular
  fatura paga, e o pagamento fica `ANNUAL_TERM_ACTIVE`, sem reembolso
  automático. Por isso as faturas são pesadas na ordem em que foram pagas, não
  na de criação: a mensalidade, mais antiga, viraria um mês que o anual descarta
  (prova: `platform/convex/billingReplacedInvoice.test.ts` › "paga depois do
  anual (%s) e lida na mesma conferência, fica retida em vez de virar um mês já
  substituído").
- **Nas outras trocas, o dinheiro também não some.** Paga depois da nova, a
  mensalidade fica retida como `DUPLICATE_PAYMENT`, e o segundo ano, como
  `ANNUAL_TERM_ACTIVE`: antes da #1437 a primeira era ignorada, e o segundo virava
  outro termo por cima do que já valia. O ano pago ao lado de um mês do cartão
  vale e substitui esse mês, como qualquer anual (prova:
  `platform/convex/billingReplacedInvoice.test.ts` › "do %s para o %s: paga depois
  da nova, o dinheiro fica retido em vez de sumir, ou compra o ano").
- **Falha.** A conferência se repete até o Stripe responder, sem desfazer a
  assinatura nova nem segurar o resto do trabalho dela: a ação que a pessoa pediu termina
  como certa, e o erro aparece em `syncRetry` de
  `operatorSummary:billingOrganization` e, se durar, no
  [aviso à equipe](#eventos-e-reconciliação) (prova:
  `platform/convex/billingReplacedInvoice.test.ts` › "sem permissão para anular,
  as ações da pessoa continuam valendo, e a anulação espera a chave"). A chamada
  vai sem chave de idempotência: anular de novo não faz nada, e a chave
  repetiria por um dia uma recusa cuja causa, como a permissão, já foi corrigida.
- **Tela.** Só diz que a fatura foi anulada depois de ler isso no Stripe. Até
  lá, não oferece o link de pagamento. O aviso fica enquanto houver um anual em
  vigor ou, na troca por um mensal, até o fim do mês que a substituiu.

Conferido em modo de teste em 26/12/2026, com relógio de teste: anulada, a
fatura perde a próxima tentativa e não aceita pagamento, a mensal volta de
`past_due` para `active` até o fim do período, e nada é cobrado depois, mesmo
com um cartão bom. Fatura em rascunho, paga ou já anulada responde 400.

##### Mensalidade ainda em rascunho

A nova assinatura paga antes da cobrança da renovação cancela também essa
renovação. O mantenedor decidiu assim em 26/12/2026 para o anual pago com a
mensalidade do mês em rascunho, e as outras trocas seguem a mesma regra (#1415).
O Stripe não anula nem apaga o rascunho de uma assinatura, então `voidInvoice`
o finaliza com `auto_advance=false` e depois anula. A ordem é o que evita a
cobrança: finalizada assim, a fatura fica aberta sem que o Stripe a tente, mesmo
que a anulação falhe, e a conferência seguinte termina (prova:
`platform/convex/billingReplacedInvoice.test.ts` › "sem resposta ao %s, nada é
cobrado, e a conferência seguinte termina"). Cobrada pelo Stripe antes do pedido,
o dinheiro fica retido, como acima. Os dois pedidos usam a escrita em Invoices.

Conferido em modo de teste em 26/12/2026, com relógio de teste: finalizada assim,
nada foi cobrado em cinco dias com um cartão bom, a anulação foi aceita e a
assinatura seguiu ativa; o rascunho deixado como estava foi cobrado em cerca de
uma hora.

#### Duas mensais que renovam

Duas mensais que renovam não têm essa regra: a conta fica com
`SUBSCRIPTION_DUPLICATE`, nenhum alerta chega ao operador, e a tela manda a
pessoa falar com o suporte.

### Upgrade do anual

O anual sobe para um plano maior no meio do termo (ADR 0010, decisão 9): o
Essencial para o Intermediário ou o Grande, e o Intermediário para o Grande
(#720). O pedido é `cycle: "annual"`, `start: "upgrade"` e o `tier` de destino.

- **Preço.** (anual do destino − anual do tier que o termo tem no mês
  corrente) × meses restantes / 12, com o mês corrente contado inteiro e o
  total arredondado para baixo uma vez (`termUpgradeCents`). Do Intermediário
  ao Grande, no 1º mês, R$ 3.500.
- **Mais de uma mudança por termo.** Cada mudança é uma cobrança própria, com
  os próprios 7 dias de arrependimento. Duas mudanças no mesmo mês somam o
  mesmo que a mudança direta.
- **Termo.** O upgrade abre um segmento do destino a partir do início do mês
  corrente do termo; no 1º mês, que ele cobre inteiro, troca o `tier`. O fim,
  a data de renovação e o início dos 7 dias da cobrança anual não mudam.
- **Estoque.** O plano sobe por `activateCatalogPlan`, que reserva o estoque
  do destino na mesma transação; sem espaço ou com a janela fechada, nada
  sobe.
- **Downgrade.** Continua recusado no meio do termo. A exceção é o upgrade
  desfeito pelo operador em 7 dias.
- **Margens.** Os 45 minutos antes do fim do mês do termo recusam
  (`PERIOD_CLOSING`), porque o preço muda com o mês. As últimas 72 horas do
  termo também recusam: a sessão expira em até 24 horas, e o pagamento deixa
  pelo menos 48 horas para a troca de preço chegar ao Stripe antes do
  aniversário.
- **Troca de preço.** Paga a fatura, a reconciliação passa a assinatura anual
  ao preço anual do novo tier, com `proration_behavior: none`, âncora
  inalterada e chave de idempotência. Com "Não renovar", a troca espera a
  retomada.
- **Renovação abaixo do upgrade.** Se a troca não chegou antes da âncora, a
  renovação sai pelo tier anterior e vira um termo dele, com
  `RENEWAL_BELOW_UPGRADE` para a equipe. Quem resolve confere o preço atual da
  assinatura no Stripe e combina com o cliente o upgrade no 1º mês do termo
  novo ou o reembolso.

### Rescisão do anual

"Não renovar" é do cliente (`billing:changeRenewal` com `cancel`). "Rescindir"
passa pelo suporte: o operador chama `plans:rescindTerm`, o servidor calcula o
reembolso e o grava no termo, e o operador devolve o dinheiro à mão pelo
painel do Stripe. A plataforma nunca chama a API de reembolso do Stripe. As
funções do operador são internas e recebem `actor` (o login do GitHub de quem
age), chave e motivo.

**Reembolso** (`rescissionCents`, `lib/annualTerms.ts`, em centavos inteiros):

- até 7 × 24 h do pagamento da cobrança anual do termo, inclusive de uma
  renovação: tudo o que o termo recebeu, e o acesso termina na hora;
- depois: o total pago menos cada mês usado, o corrente contado inteiro, pelo
  preço mensal cheio do tier que o termo tinha nesse mês, nunca negativo. O
  acesso vai até o fim do mês corrente do termo. Um Intermediário rescindido no
  4º mês devolve R$ 1.490 − 4 × R$ 149 = R$ 894; a partir do 10º mês, nada;
- termo ainda não começado ou com a ativação recusada: integral, sem acesso a
  encerrar.

**Upgrade desfeito em 7 dias** (decisão do dono de 31/10/2026, na decisão 9 da
ADR). `plans:undoTermUpgrade` desfaz o último upgrade enquanto o pagamento dele
está nos 7 dias; com mais de um, eles se desfazem do último ao primeiro. A
cobrança volta inteira, o termo e o plano voltam ao tier anterior e, no cartão,
a assinatura volta ao preço anual anterior: é a única troca para baixo que a
reconciliação faz. A cobrança desfeita fica em `references`, para a referência
nunca ser usada de novo. Uma rescisão fora dos 7 dias da cobrança anual desfaz
antes cada upgrade ainda nos 7 dias do próprio pagamento, o que nunca dá ao
cliente menos que mantê-los.

**A rescisão**, na mesma transação, marca o termo `rescinded`, encurta a linha
de plano até o fim do acesso (a organização fica sem plano depois, sem voltar
sozinha ao Sandbox), rescinde junto a renovação agendada, expira o Checkout de
upgrade aberto e agenda `billing:stopTermRenewal`, que cancela a assinatura que
comprou o termo. Esgotadas as retentativas, o termo aparece com
`SUBSCRIPTION_STOP_FAILED`, e o operador repete com
`bunx convex run billing:stopTermRenewal` e `organizationId`, `subscriptionId` e
`attempt: 0`. Enquanto isso, a assinatura ativa não torna a organização
[inadimplente](ORGANIZATIONS.md#inadimplência) (#1375). Se ela ainda cobrar, a
fatura fica `blocked` com `ANNUAL_TERM_RESCINDED`, como
[pagamento retido](#pagamento-retido-e-encerramento), à espera do reembolso.

**Estoque.** A reserva da organização não muda na rescisão, no upgrade
desfeito nem no fim do plano: `allocateOffer` só aumenta a reserva, e só o
expurgo legal a devolve. Os dados já guardados continuam ocupando o estoque, e
nada é apagado para caber no tier menor.

**Devolução.** Depois de devolver o dinheiro, o operador chama
`plans:recordTermRefund` uma vez por reembolso feito, com a referência `re_…`
do Stripe: um reembolso não passa da fatura que devolve, então o valor
calculado pode precisar de um reembolso na fatura anual e outro na do upgrade.
A devolução está completa quando a soma registrada iguala o devido; passar dele
é recusado.

Fica sem tratamento automático a volta de preço que não chega ao Stripe antes
da âncora (falha da API, ou upgrade desfeito nas últimas horas do termo): a
renovação sai pelo tier maior, sem sinalização. Quem desfaz um upgrade perto da
âncora confere o preço da assinatura no Stripe depois da reconciliação.

### Tela do anual no console

A tela mostra o que o servidor calcula (`plans:overview` e `billing:overview`)
e não deriva período nem preço. `billing:overview` lê o plano no `asOf` que o
console envia e devolve `changesAt`, o próximo instante em que a resposta muda
só pelo tempo; a tela pergunta de novo nesse instante, e não a cada minuto
(#567). Os instantes do termo aparecem no horário de Brasília
(`formatBrasiliaInstant`). Não há botão de rescisão para o cliente.

A tela esconde a assinatura mensal que um anual substituiu, mas usa sinais
próprios, que não coincidem com a regra do servidor: mantém a mensal, com
"Retomar renovação", quando há fatura em aberto, pagamento retido ou plano
ainda não em vigor no `asOf`. Quem decide a retomada é o servidor
(`SUBSCRIPTION_REPLACED`).

## Eventos e reconciliação

`POST /v1/billing/stripe/events` confere `Stripe-Signature` contra
`STRIPE_BILLING_WEBHOOK_SECRET`, lê só os seletores e registra o evento uma vez
por id. Evento de outro modo (teste num deployment real, ou o contrário) fica
`ignored` com `LIVEMODE_MISMATCH`.

O processamento não confia no conteúdo do evento: lê de novo assinaturas,
faturas e sessões abertas do Customer pela API (versão fixada
`2025-03-31.basil`) e aplica o estado atual. Por isso:

- **Repetido ou fora de ordem:** o id do evento e o id da fatura deduplicam, e
  o estado é o atual; uma fatura antiga não encurta um plano mais novo.
- **Simultâneo:** os eventos do fim de um Checkout chegam juntos. Cada
  conferência anota quando começou a ler assinaturas e faturas; a que começou
  antes da já gravada ainda pesa as faturas, mas não grava assinatura nem troca de preço.
  Assim uma leitura `incomplete` que termina depois não apaga a `active`
  (#401).
- **Sem disputa pela conta:** o registro do evento só insere em
  `billingEvents`, e a conferência grava suas marcas em `billingConferences` e
  só regrava `billingAccounts` quando o que o Stripe diz mudou (#600; prova:
  `platform/convex/billingAccountContention.test.ts` › "eventos e conferências
  simultâneos sem mudança não escrevem na conta, sem duplicar efeito").
- **Timeout ou falha do Stripe:** o evento tenta de novo com espera crescente
  e depois fica `failed`. O texto `message` do Stripe não é gravado nem
  logado. Criação de Customer, Checkout e troca de preço usam chave de
  idempotência, então repetir depois de um timeout não cria outro objeto.
- **Checkout fechado durante a criação:** abandonar, ou rescindir o anual, antes
  de o Stripe responder não tem sessão para expirar. Quando a resposta chega, a
  URL não é entregue e a expiração da sessão é pedida ao Stripe (#1186; prova:
  `platform/convex/billing.test.ts` › "Checkout abandonado enquanto o Stripe o
  cria é expirado, e a URL dele não é entregue"). Isso importa porque nada barra
  o pagamento de duas sessões: a segunda contratação mensal costuma ser
  aplicada também, e o sinal é `SUBSCRIPTION_DUPLICATE` na conta. Se foi a
  organização que encerrou com o Checkout em criação, a URL também não é
  entregue, e quem expira a sessão é `billing:stopForClosure`, com as
  retentativas dele (prova: `platform/convex/billing.test.ts` › "encerrar a
  organização enquanto o Stripe responde a %s expira a sessão, e a URL não é
  entregue (#1201)").
- **Desistência de um Checkout que já andou:** o pagamento pode terminar entre
  o clique e o pedido de expirar, e o Stripe responde 400 tanto à sessão paga
  quanto à vencida. Por isso `billing:abandonCheckout` confere o Stripe e diz o
  que houve, e a tela só afirma que nada foi cobrado com a sessão expirada
  (#1232; prova: `platform/convex/billing.test.ts` › "paga em qualquer momento
  da desistência, nunca diz que expirou nem repete o plano"). A tela envia o id
  do Checkout que mostrou, para a resposta não falar de outro aberto depois.
  Sem confirmação do Stripe, a resposta é `CHECKOUT_ABANDON_UNCONFIRMED`, e
  desistir de novo lê a situação outra vez.
- **Expiração que o Stripe não responde:** a linha local já está fechada, então
  a conferência não relê a sessão, e o link do upgrade pode ter sido entregue
  antes da rescisão. Por isso `billing:expireCheckout` repete, e o encerramento
  da organização também expira as sessões que o Stripe ainda não confirmou
  (prova: `platform/convex/billingAnnualUpgrade.test.ts` › "a expiração que o
  Stripe não respondeu é repetida e fecha a sessão (#1203)"). Esgotadas as
  retentativas, a pendência aparece como `CHECKOUT_EXPIRY_FAILED` até a sessão
  vencer.
- **Parada pedida sem configuração válida:** cancelar a assinatura (encerramento,
  rescisão, primeiro ano bloqueado) e expirar um Checkout se repetem e depois
  ficam sinalizados também com a chave inválida, ausente ou de teste sobre uma
  conta real (#1437; prova: `platform/convex/billingStopFailure.test.ts` › "%s:
  com a chave %s até o fim das repetições, fica sinalizada, e o operador a
  repete"). O que separa isso do ambiente sem cobrança é o Customer gravado: sem
  ele, nada foi vendido, e nada se repete nem é sinalizado.
- **Falha que não passa:** a parada cujas repetições acabaram e a conferência
  que falha há mais de cinco horas, por qualquer causa, chegam à equipe por
  e-mail, sem dizer de quem são
  ([o que fazer](../operacao/monitoramento.md#cobrança-que-o-stripe-não-deixa-parar-ou-conferir);
  prova: `platform/convex/billingStopFailure.test.ts` › "%s: sem permissão no
  Stripe, avisa uma vez só no fim das repetições, sem dizer de quem é").
- **Vaga do Checkout:** a recusa definitiva de uma tentativa não libera a vaga
  da sessão cuja URL outra, com a mesma chave, já entregou (prova: `platform/convex/billing.test.ts` › "recusa definitiva de
  outra tentativa não libera a vaga da sessão já entregue (#1202)"). Passado o
  limite da criação, o Checkout que toma a vaga fecha o anterior, e a resposta
  atrasada do Stripe cai no caso acima (prova: `platform/convex/billing.test.ts`
  › "resposta do Stripe depois do limite da criação não abre uma segunda sessão
  pagável (#1202)").
- **Pagamento concluído durante a conferência:** a sessão `complete` só libera
  a vaga com a fatura dela já pesada, porque o Stripe pode dar a sessão por
  concluída com o pagamento ainda em processamento. Enquanto isso um segundo
  Checkout é recusado, até a fatura ser anulada ou, no máximo,
  um dia depois de a sessão vencer. As sessões
  são lidas antes das assinaturas e faturas, e o instante da leitura é anotado
  depois delas: assim a vaga nunca se libera sem a assinatura gravada, nem pela
  conferência ultrapassada por outra (prova: `platform/convex/billing.test.ts` ›
  "sessão concluída cuja fatura %s mantém a vaga até a fatura paga"). A
  assinatura que a lista do Stripe omite é lida pelo id da fatura e gravada do
  mesmo jeito (prova: `platform/convex/billing.test.ts` › "a assinatura fora da
  lista do Stripe é gravada pela fatura antes de a vaga ser liberada").
- **Sessão vencida sem leitura:** o relógio não diz se ela foi paga no fim do
  prazo, e o aviso do Stripe pode atrasar. A tentativa seguinte de Checkout
  confere o Stripe antes de aceitar: não paga, a sessão fecha e o novo Checkout
  abre na mesma ação; paga, a tentativa é recusada, mesmo para um upgrade
  possível, porque a pessoa decidiu sem ver esse pagamento. Sem resposta do
  Stripe (`BILLING_UNAVAILABLE`), ou com o pagamento ainda em processamento
  (`CHECKOUT_UNCONFIRMED`), a vaga continua presa e repetir confere de novo (prova: `platform/convex/billing.test.ts` › "paga
  pouco antes de vencer e sem aviso, um segundo Checkout %s não é aceito").
- **Conferência que falha:** é repetida para a organização por
  reagendamento, porque os crons ficam desligados no perfil hospedado, até uma
  dar certo. Uma conferência bem-sucedida marca os eventos `failed` da
  organização como `processed`, porque fez o que eles fariam: ler o Stripe de
  novo. Ela quita todos, em lotes, mas só os do próprio modo do Stripe que
  falharam até ela começar a ler as assinaturas: a falha posterior espera a
  conferência seguinte (#1252; prova:
  `platform/convex/billingPendingReads.test.ts` › "a falha posterior à
  conferência fica, e repetir um lote não refaz nada").
  A conferência feita depois de um cancelamento ou de uma expiração também se
  repete, sem refazer o que já parou no Stripe, e a falha só dela não conta como
  `SUBSCRIPTION_STOP_FAILED` (#1342; prova:
  `platform/convex/billingStopConference.test.ts` › "encerrada a organização, a
  conferência sem resposta se repete sem cancelar de novo"). Não há limite de
  tentativas: sem sucesso, ela só para quando a conta de cobrança é apagada.
- **Entrega perdida:** uma conferência é agendada duas horas depois do fim de
  cada período pago, e "Conferir pagamento" no console lê o Stripe a qualquer
  momento.
- **Limite por pessoa:** cada ação do console que chama o Stripe tem
  orçamento próprio por gestor e responde `RATE_LIMITED` antes de chamar o
  Stripe.

### Pagamento sem leitura e encerramento

O encerramento apaga os documentos e não tem volta, então, antes de encerrar uma
organização, a Freecorps espera o Stripe dizer se algo foi pago: um Checkout
vencido (`CHECKOUT_UNCONFIRMED`, #1269) ou uma fatura (`PAYMENT_UNCONFIRMED`,
#1311). O Stripe aceita o pagamento pelo link da fatura em aberto, e até da
incobrável, com a assinatura já cancelada, conferido em modo de teste em
25/12/2026; por isso nem a fatura em aberto gravada na conta basta.

Toda organização com Customer precisa de uma conferência iniciada nas últimas 2
horas, que tenha anotado as faturas pendentes, sem evento do Stripe chegado
depois dela e ainda por processar. Sem isso, `delinquency:check`,
`closeByOperator` e `sandboxClosure:close` não encerram e agendam a conferência.
Paga, a fatura concede o plano ou fica bloqueada para uma pessoa; não paga, não
segura nada: a inadimplência confere de novo em 30 minutos e encerra, e o
operador repete alguns minutos depois, dentro das 2 horas. Um Checkout com o
pagamento ainda em processamento segura até um dia depois de vencer.

Sem resposta do Stripe, o encerramento espera 14 dias, contados da primeira
espera (`UNREAD_PAYMENT_LIMIT`), e mais um dia por uma última conferência,
porque o prazo pode ter corrido com a cobrança desligada. Se a chave só passa a
ler a sessão ou a conta depois do limite, há uma nova última conferência. O
operador que repete depois dos 14 dias recebe `waiting` mais uma vez e encerra
no dia seguinte. Só então o encerramento acontece sem resposta, com
`organization.closure-payment-unread` no log. Uma conferência que dá certo
termina a espera da fatura, e a próxima conta o prazo inteiro de novo. A sessão
ou a conta real sob uma chave de teste, que não as lê, também espera até o
limite; a de teste sob a chave real, não. Enquanto espera, o log traz
`organization.closure-payment-waiting`: se ele se repetir, confira a cobrança no
Stripe e a causa da falha (`syncRetry` em `operatorSummary:billingOrganization`)
antes do limite (prova: `platform/convex/closureCheckout.test.ts` › "sem
resposta do Stripe, a inadimplência espera até o limite e então encerra"). O
pedido do owner não espera: encerrar é decisão dele.

O que ainda escapa: um pagamento feito depois da última conferência cujo evento
não chegou antes do encerramento; e um meio assíncrono, como boleto, se a conta
do Stripe o aceitar na fatura, que segue em aberto enquanto processa.

### Pagamento retido e contratação

Um pagamento recebido que não virou plano (fatura `blocked` sem `resolvedBy`)
recusa todo Checkout da organização com `PAYMENT_UNDER_REVIEW`: mensal, anual e
upgrade. O mantenedor decidiu em 26/12/2026 que só isso segura a venda (#1333).
Reembolso, contestação, `RENEWAL_BELOW_UPGRADE` e análise já resolvida não
seguram, e fatura recusada não é pagamento recebido. O caso típico é o primeiro
ano bloqueado: a assinatura é cancelada sozinha, a tela fica sem plano nem
assinatura, e nada mais avisava a pessoa de que ela já tinha pago.

A análise também pode chegar depois do clique. O Checkout em criação não tem a
URL entregue, e o que já estava aberto é expirado no Stripe pela conferência que
reteve o pagamento, para o link antigo não cobrar de novo (prova:
`platform/convex/billingPaymentReview.test.ts` › "com um Checkout já aberto, ele
expira no Stripe e a mesma chave não devolve a URL").

**A espera só acaba com `billing:resolveReview`**, e então a contratação volta
na hora, sem outra conferência. Nada a encerra pelo tempo, e o reembolso feito no
painel do Stripe também não: marque logo depois do acerto, inclusive quando o
acerto foi um plano por `usage:assignPlan`. O operador recebe um e-mail quando
um pagamento fica retido
([monitoramento](../operacao/monitoramento.md#pagamento-retido)), e
`operatorSummary:heldPayments` lista todos.

Se a assinatura do pagamento devolvido continua ativa no Stripe, mensal ou anual,
cancele-a no acerto: ela cobraria o período seguinte e recusa outra contratação até
a pessoa usar "Cancelar renovação", como a tela explica. O aviso exige o
pagamento resolvido do próprio período (`settledWithoutPlan`), porque assinatura
ativa sem plano também é toda assinatura entre o aniversário e o pagamento da
renovação, e cancelar ali não impede essa cobrança.

Se o Stripe não confirmou a expiração do link que estava aberto, a venda e a
retomada da mensal esperam a confirmação ou o fim do prazo dele, no máximo um dia
(`CHECKOUT_UNCONFIRMED`), porque ele ainda pode ser pago.

#### Lembrete diário

Enquanto um pagamento avisado seguir sem solução por mais de um dia, o operador
recebe um e-mail por dia (`billing:remindHeldPayments`, #1432), um só para a
plataforma inteira, por mais pagamentos que esperem, e sem dizer de quem são. O
reembolso não o encerra; só `billing:resolveReview`, na hora. A
`RENEWAL_BELOW_UPGRADE` entra só depois de encerrada a organização, como no
primeiro aviso (prova: `platform/convex/platformErrors.test.ts` › "resolvido o
último, o lembrete já agendado não sai e a corrente acaba (#1432)").

A mesma corrente lembra, num e-mail próprio, a assinatura que o Stripe não
deixou cancelar (`BillingStopReminder`, #1523): a do encerramento, a do anual
rescindido e a do primeiro ano bloqueado. Ela acaba quando o operador repete a
parada e o Stripe responde (prova: `platform/convex/billingStopFailure.test.ts` ›
"%s: sem solução, lembra uma vez por dia até a parada ser repetida (#1523)"). O
Checkout que não expirou fica fora, porque a sessão dele vence em até um dia.

O lembrete se reagenda sozinho, porque os crons ficam desligados no perfil
hospedado. Quem o põe para andar é o primeiro aviso ou qualquer conferência com o
Stripe, de qualquer organização: é assim que um pagamento retido de antes dele
passa a ser lembrado, sem migração. Para não esperar uma conferência, rode
`billing:reportHeldAfterClosure` com o `organizationId` da lista e `attempt: 0`,
que também repete o primeiro aviso.

### Pagamento retido e encerramento

A Freecorps também não encerra a organização com um pagamento que espera uma
pessoa: fatura `blocked`, ou `applied` com `RENEWAL_BELOW_UPGRADE`, sem
`resolvedBy`, seja de quando for (#1291). `closeByOperator` e
`sandboxClosure:close` respondem `waiting: "HELD_PAYMENT"`, com o `grantId`, o
código e o valor de cada pagamento em `payments`, e não mudam nada;
`delinquency:check` adia um dia e traz os `grantIds` no log. Essa espera não tem
limite, porque só uma pessoa a resolve: reembolse no painel do Stripe, marque
cada um e repita o encerramento. Se o cliente fica com um plano
(`usage:assignPlan`), marque também e não encerre: o plano em vigor já recusa.

```sh
bunx convex run billing:resolveReview '{"grantId":"<id>","actor":"<login>"}' --deployment <deployment>
```

Marcar não reembolsa: faça o acerto antes.

O pedido do owner não espera, porque encerrar é decisão dele, mas a Freecorps
continua devendo o acerto (#1312). Se há pagamento retido no encerramento, ou se
um fica retido depois dele, o operador recebe um e-mail pelo canal dos
[erros inesperados](../operacao/monitoramento.md#pagamento-retido),
sem dizer de quem é. A fatura fica guardada depois do expurgo, na classe
`commercial`, até o [fim da guarda dela](RETENTION.md#encerramento-implementado-d01),
e a lista abaixo a mostra enquanto isso (prova:
`platform/convex/closureCheckout.test.ts` › "o pedido do owner não espera, avisa
o operador, e a cobrança fica na lista depois do expurgo").

```sh
bunx convex run operatorSummary:heldPayments --deployment <deployment>
```

A lista traz os pagamentos sem solução de todas as organizações, abertas,
encerradas ou expurgadas: o `grantId` para `billing:resolveReview` e o
`invoiceId` para achar a cobrança certa no Stripe, porque duas podem ter o mesmo
valor e a mesma data. Com `capped: true` há mais, que aparecem conforme estes
são resolvidos. Pelo id do Stripe, a saída não vai para issue nem PR.

### Operador

- `bunx convex run operatorSummary:billingOrganization '{"slug":"…"}'` (ou
  `organizationId`) mostra a cobrança de uma organização: plano em vigor,
  contas, assinatura, fatura em aberto, anulada ou por cobrar, Checkouts,
  faturas pesadas e eventos, sem ids do Stripe nem URL de pagamento. A saída
  pode ir para um comentário de issue.
- `operatorSummary:heldPayments` lista os pagamentos que esperam uma pessoa, em
  todas as organizações ([pagamento retido](#pagamento-retido-e-encerramento)).
- `billing:failedEvents` lista os eventos `failed`. Os sem organização (o
  Customer não pôde ser lido) esperam uma pessoa, que confere o pagamento e
  marca o evento com `billing:resolveReview`.
- `billing:failedEvents`, `billing:closureStopFailures`,
  `billing:subscriptionStopFailures`, `billing:checkoutExpiryFailures` e
  `billing:conferenceFailures` param num limite. Com `capped: true` há mais, que
  aparecem conforme estes são resolvidos (#1252).
- `billing:resolveReview` com `eventId` ou `grantId` e `actor` marca uma
  pendência como tratada fora da plataforma. O plano de um pagamento bloqueado
  é ajustado por `usage:assignPlan`, nunca editando `billingGrants`.
- O encerramento da organização agenda `billing:stopForClosure`, que lista no
  Stripe as assinaturas não canceladas do Customer, sem depender da conta
  local, e cancela cada uma; antes, expira os Checkouts que ainda podem ser
  pagos. A expiração que falha não segura o cancelamento: só ela espera a
  repetição, que também cancela a assinatura de um Checkout pago nesse meio
  tempo (#1228; prova: `platform/convex/billing.test.ts` › "o Checkout que o
  Stripe não expirou, pago depois do cancelamento, tem a assinatura nova
  cancelada na repetição (#1228)"). Esgotadas as retentativas,
  `bunx convex run billing:closureStopFailures` lista as organizações marcadas,
  e o operador repete com `billing:stopForClosure`, `organizationId` e
  `attempt: 0`. Sem `subscription_write` na chave, o Stripe responde 403 e a
  assinatura continua ativa enquanto a lista de falhas ainda está vazia,
  durante as retentativas (#653).
- `bunx convex run billing:checkoutExpiryFailures` lista os Checkouts fechados
  cuja sessão o Stripe não confirmou expirar e que ainda pode ser paga: repita
  com `billing:expireCheckout`, `organizationId`, `sessionId` e `attempt: 0`,
  que retira a marca quando o Stripe responde. Vencida a sessão, a marca sai
  sozinha.
- `bunx convex run billing:subscriptionStopFailures` lista os anuais rescindidos
  (`terms`) e os primeiros anos bloqueados (`grants`) cuja assinatura não foi
  cancelada, com o que `billing:stopTermRenewal` e `billing:stopBlockedAnnual`
  pedem. `billing:conferenceFailures` lista as conferências que falham.
- Rescisão, upgrade desfeito e devolução: `plans:rescindTerm`,
  `plans:undoTermUpgrade` e `plans:recordTermRefund`
  ([Rescisão do anual](#rescisão-do-anual)).

## Configuração

Variáveis do deployment Convex, as duas juntas ou nenhuma:

| Variável                        | Valor                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `STRIPE_BILLING_SECRET_KEY`     | Chave restrita (`rk_…`) ou secreta (`sk_…`). Chave `live` só no perfil `installation`. |
| `STRIPE_BILLING_WEBHOOK_SECRET` | `whsec_…` do endpoint `https://api.nfe.freecorps.com.br/v1/billing/stripe/events`.     |

Configuração parcial ou inválida derruba as funções de cobrança com
`Invalid platform configuration: STRIPE_BILLING`; a tela trata como cartão
indisponível. A chave restrita precisa de escrita em Customers, Checkout
Sessions, Subscriptions, Invoices e Customer Portal, e leitura de Prices e
Charges. Sem a escrita em Invoices, a mensalidade recusada
[não é anulada](#renovação-não-paga-e-nova-assinatura), a conferência se repete até a
permissão existir, e a equipe é [avisada](#eventos-e-reconciliação). Ela não lê Webhook Endpoints: a conferência abaixo usa outra chave.

No painel do Stripe, no modo de teste e no `live`, antes de ligar:

1. Criar os produtos e os preços recorrentes em BRL, licenciados, com os
   valores do catálogo: mensais `fnfe_plan_essential_monthly_brl`,
   `fnfe_plan_intermediate_monthly_brl` e `fnfe_plan_large_monthly_brl`, e
   anuais `fnfe_plan_essential_annual_brl`,
   `fnfe_plan_intermediate_annual_brl` e `fnfe_plan_large_annual_brl`. Sem o
   mensal do Intermediário ou do Grande, nenhum Checkout é vendido; sem um dos
   outros, só aquele plano e ciclo fica sem venda.
2. Criar o endpoint com os eventos `checkout.session.completed`,
   `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`,
   `invoice.payment_action_required`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`,
   `charge.refunded`, `charge.dispute.created` e `charge.dispute.closed`, e
   guardar o segredo no deployment.
3. Portal do cliente: permitir trocar cartão e ver faturas; **desligar
   cancelamento e troca de plano** na configuração padrão
   ([Portal](#checkout-anual)). `billing.portal` recusa entregar o link se a
   configuração não corresponder. Não distribuir links do portal com
   permissões mais amplas.
4. Smart Retries ligados, com janela de **3 semanas** e "cancelar a
   assinatura" depois da última tentativa. A janela cabe no mês comprado: uma
   cobrança recuperada depois dele fica `LATE_PAYMENT`, bloqueada com o
   dinheiro já recebido. E cabe com folga nos 70 dias da
   [inadimplência](ORGANIZATIONS.md#inadimplência): no 70º dia, uma assinatura
   que o Stripe ainda cobra adia o encerramento até ser cancelada. A API não
   expõe essa configuração; confira no painel.
5. Pix não é habilitado.

A plataforma cria os clientes com `preferred_locales[0]=pt-BR`, para que os
e-mails e recibos do Stripe saiam em português (#872).

Os itens 1 a 3 são conferidos só lendo a conta, sem escrever no Stripe nem no
Convex:

```sh
node scripts/billing/check-billing-stripe.mjs --key-file <arquivo absoluto> [--endpoint <url>]
```

O arquivo guarda uma chave restrita própria da conferência, só com leitura em
Prices, Webhook Endpoints e Customer portal, separada da do deployment. Sem
`--endpoint`, a URL esperada é a de produção. O comando sai com 0 se tudo
passar, 1 se algum item falhar e 2 se não conseguiu conferir, e imprime um
relatório sem chave nem ids, com os itens de conferência manual.
`scripts/billing/billing-stripe-check.test.ts` impede que essas regras se
afastem das da plataforma.

## Tarifas e tratamento fiscal

As tarifas do Stripe Brasil estão em <https://stripe.com/br/pricing>; confira
na conta antes de mudar preço. Cartão nacional mais Stripe Billing ficam perto
de 5% da mensalidade e cabem na dedução de 15% do
[modelo de custo](PLATFORM-COSTS.md#cobrança-da-mensalidade). Reembolso não
devolve as tarifas da cobrança original.

A fatura e o recibo do Stripe **não são NFS-e**. A nota da mensalidade da
Freecorps sai pelo processo fiscal próprio da empresa, fora desta integração;
a emissão da plataforma não é usada para isso.

## Retenção

As tabelas `billing*` e `platformPlanTerms` são `commercial`, como os demais
registros de planos e pagamentos: ficam até o fim da guarda fiscal e saem no
mesmo expurgo de `purgePlanRecords`.

## O que está provado e o que não está

Os testes de cobrança de `platform/convex/` e de
`apps/console/src/billing/` usam a API do Stripe simulada por `fetch` e eventos
sintéticos assinados. O que eles não cobrem foi conferido no Stripe de teste e
registrado nas issues.

### Prova hospedada e ativação do anual (#35)

Em 09/12/2026, relógios de teste do Stripe confirmaram as datas da ADR 0012
(31/01 renova em 28/02 e 31/03; 29/02/2028 renova em 28/02/2029 a 2031 e em
29/02/2032) e a troca de preço anual sem cobrança nem crédito. Na validação, a
jornada do console até o backend, com mensal, anual sobre mensal, upgrade,
rescisão em 7 dias e evento reenviado, gravou o resultado certo. No mesmo dia
o catálogo e o anual foram ligados na produção, sem compra real. O registro
está na [#35](https://github.com/freecorps/freecorpsNFE/issues/35).

### Recuperação da renovação mensal no sandbox (#653)

Em 16/12/2026 o mantenedor aceitou, no lugar da compra de teste em produção,
os fluxos no sandbox: Checkout com 3DS, troca de cartão pelo portal, renovação
recusada e recuperada numa única concessão, cancelamento pelo Stripe depois das
retentativas sem conceder o período não pago, e encerramento que cancela a
assinatura ([#653](https://github.com/freecorps/freecorpsNFE/issues/653)).

Sem prova com dinheiro real: compra, renovação, disputa, Smart Retries e o
envio automático de recibos na conta `live`. Na primeira venda legítima,
conferir a fatura no Stripe, a concessão e os eventos por
`operatorSummary:billingOrganization`, o plano no console e o recibo.
