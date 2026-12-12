> **Versão 1.8 publicada em 13/12/2026.** O texto atual é o arquivo
> [`termos-de-uso-2026-12-13.md`](../termos/arquivo/termos-de-uso-2026-12-13.md),
> com a [cláusula de operadora](OPERADORA-DRAFT.md) no fim. Ela descreve a
> subida do anual para qualquer plano anual maior, inclusive do Essencial, e
> chama o console de painel e a dona das chaves de projeto
> ([versão 1.8](#versão-18-de-13122026)). A 1.7,
> [`termos-de-uso-2026-12-12.md`](../termos/arquivo/termos-de-uso-2026-12-12.md),
> foi publicada em 12/12/2026 e troca o plano Gratuito pelo plano Sandbox, só
> de teste, e leva a Produção aos planos pagos, a partir do Essencial
> ([versão 1.7](#versão-17-de-12122026)). A 1.6,
> [`termos-de-uso-2026-12-11.md`](../termos/arquivo/termos-de-uso-2026-12-11.md),
> foi publicada em 11/12/2026 e descreve a emissão real de NFS-e e os modelos
> novos da importação ([versão 1.6](#versão-16-de-11122026)). A 1.5,
> [`termos-de-uso-2026-12-09.md`](../termos/arquivo/termos-de-uso-2026-12-09.md),
> foi publicada em 09/12/2026 e traz a guarda só com a conta ativa
> ([decisão](#decisão-de-09122026)). A 1.4,
> [`termos-de-uso-2026-11-09.md`](../termos/arquivo/termos-de-uso-2026-11-09.md),
> foi publicada em 09/11/2026 e troca a Blacksmith pelo GitHub nos itens 7 e 8
> da cláusula. A 1.3,
> [`termos-de-uso-2026-11-05.md`](../termos/arquivo/termos-de-uso-2026-11-05.md),
> foi publicada em 05/11/2026 (#169), a 1.2,
> [`termos-de-uso-2026-11-04.md`](../termos/arquivo/termos-de-uso-2026-11-04.md),
> em 04/11/2026 (ADR 0012), a 1.1,
> [`termos-de-uso-2026-11-02.md`](../termos/arquivo/termos-de-uso-2026-11-02.md),
> em 02/11/2026 (#142), e a 1.0,
> [`termos-de-uso-2026-11-01.md`](../termos/arquivo/termos-de-uso-2026-11-01.md),
> em 01/11/2026 (#428). Cada arquivo é a única cópia do seu
> texto: o console mostra a versão em vigor no aceite e nas páginas públicas
> `/termos` e `/termos/uso/<versão>`, e o servidor guarda o SHA-256 em
> `TERMS_OF_USE_ARCHIVE`. Versões, hash e o que acontece com quem não aceita
> estão em [Termos](../termos/README.md#termos-de-uso). Este documento guarda
> só a origem de cada afirmação e as decisões; uma mudança do texto é uma
> versão nova, num arquivo novo.

Estes termos tratam do serviço que a Freecorps opera. O uso do código em
infraestrutura própria segue a licença do repositório
([LICENSING.md](../../LICENSING.md)), não este texto.

## De onde vem cada afirmação

| Seção | Fonte                                                                                                                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | [README](../../README.md#o-que-dá-para-fazer), [ACCEPTANCE.md](ACCEPTANCE.md#capacidades-e-limites), [ISSUANCE.md](../plataforma/ISSUANCE.md), [LAUNCH.md](LAUNCH.md), ADR 0007, §3, e ADR 0013          |
| 2     | [ADR 0007](../adr/0007-captura-fiscal-no-site.md), §1 e §2, a tabela "Efeito" de [CAPTURE.md](../plataforma/CAPTURE.md#liberação-fiscal-no-site) e [ADR 0013](../adr/0013-emissao-fiscal-no-site.md)     |
| 3     | [ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md), [PROJECTS.md](../plataforma/PROJECTS.md) e [ACCOUNT-EMAIL.md](../plataforma/ACCOUNT-EMAIL.md)                                                        |
| 4     | [ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md), §6, [USAGE.md](../plataforma/USAGE.md#admissão-e-recuperação)                                                                                    |
| 5     | [USAGE.md](../plataforma/USAGE.md#plano-e-autorização) e [EXPORTS.md](../plataforma/EXPORTS.md): a exportação não depende de plano nem de cota                                                           |
| 6     | D04 e D05 em [RETENTION.md](../plataforma/RETENTION.md#proposta-operacional-de-06102026): RPO e RTO são metas internas, "não é SLA contratado"; [OPERATIONS.md](../plataforma/OPERATIONS.md)             |
| 8     | `captureRelease.set`, `issuanceFiscal.set` e as retiradas de emergência da [captura](../operacao/captura-fiscal.md) e da [emissão](../plataforma/ISSUANCE.md#liberação-da-emissão-real)                  |
| 9     | [Encerramento implementado](../plataforma/RETENTION.md#encerramento-implementado-d01), [Minha conta](../plataforma/RIGHTS.md#exclusão-de-conta) e [ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md) |

## Decisões de 28/10/2026

O dono decidiu na #428:

- **Contratação:** aceite no console, com versão e SHA-256 registrados por
  organização, como nos termos da captura; a cláusula de operadora é parte
  destes termos. O fluxo de aceite no console existe desde a #586, sem
  versão em vigor até a publicação
  ([ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#termos-de-uso)).
- **Foro:** comarca de Campinas/SP, sede da Freecorps.
- **Lacunas:** cláusulas usuais de SaaS B2B, comparadas com os textos
  publicados de plataformas parecidas.
- **Aprovação, na #586:** a Freecorps não tem assessoria jurídica. O
  mantenedor leu as cláusulas propostas e as aprovou como estão, assumindo o
  risco, como fez com a licença em 20/10
  ([DISTRIBUTION.md](../licenses/DISTRIBUTION.md#decisões-do-mantenedor-em-20102026)).

| Tema                    | Proposta                                                | Referência de mercado lida em 28/10/2026                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Suporte e manutenção    | E-mail sem prazo garantido; 48 h de aviso de manutenção | [Focus NFe](https://focusnfe.com.br/termos-de-uso/), cl. 3.1, e [eNotas](https://enotas.com.br/termos-de-uso), cl. 5.2: só canais eletrônicos; nenhuma fixa antecedência de manutenção. Prazo: decisão de 27/10 |
| Suspensão               | Motivos listados, 5 dias para corrigir, contestação     | Focus NFe, cl. 6.3, e [Qive](https://qive.com.br/termos-de-uso) suspendem sem aviso nem contestação; aqui há os dois                                                                                            |
| Encerramento            | 30 dias sem motivo; falta de pagamento depois de 60     | Focus NFe, cl. 12.1, e Qive: 30 dias de aviso; eNotas, cl. 4.6.4: cancelamento com 30 dias de atraso                                                                                                            |
| Responsabilidade        | Teto dos 12 meses pagos, sem lucros cessantes           | Qive: teto do pago nos 12 meses anteriores; Focus NFe, cl. 11.1, exclui lucros cessantes                                                                                                                        |
| Alterações              | 30 dias de aviso; quem não aceitar sai sem multa        | [Webmania](https://webmania.com.br/termos-de-uso/): sair antes da vigência; Qive: 30 dias para variação de preço                                                                                                |
| Cobrança                | Pré-pago, sem carência, sem reembolso parcial           | Qive: sem devolução, acesso até o fim do ciclo; eNotas, cl. 4.6.2: bloqueio após 7 dias; [proposta de planos](../plataforma/PLATFORM-PLAN-PROPOSAL.md#condições-de-contratação)                                 |
| Abuso do plano gratuito | Aviso, 10 dias para esclarecer, 30 para regularizar     | Qive suspende o uso fraudulento do teste; as outras não tratam                                                                                                                                                  |

Em 29/10/2026 a seção 5A foi alinhada às regras de cobrança que o mantenedor
decidiu em 28/10 na #556 ([BILLING.md](../plataforma/BILLING.md#políticas-decididas-em-28102026)):
mês civil UTC com primeira mensalidade integral, renovação do cartão no dia 1,
upgrade pela diferença integral, um meio de pagamento por vez, inadimplência
sem carência (a carência de 7 dias da proposta anterior saiu) e reembolso e
contestação sem efeito automático no plano, analisados pela equipe.

## Decisões de 01/11/2026

O mantenedor decidiu na #428:

- **Texto completo na 1.0.** A seção 5A traz o mensal e o anual, e a seção 9
  traz o arquivamento e a organização só com Sandbox, cada trecho condicionado
  à venda no console ou à ativação, com aviso. Assim a oferta do catálogo
  (#549), do anual (#690) e da custódia fria (#691) não exige outra versão dos
  termos. O preço não está no texto: vale o que o console mostra na
  contratação.
- **Sem revisão jurídica.** As regras do anual (ADR 0010, decisão 9) e as da
  custódia fria entram aprovadas pelo mantenedor como estão, sem advogado,
  como em 28/10. A Freecorps não tem assessoria jurídica; o mantenedor assume
  o risco. Isso substitui a revisão jurídica que a ADR 0010 pedia para a seção
  5A, inclusive a confirmação do arrependimento nas renovações e no upgrade.
- **Textos públicos.** Termos e política ficam em páginas abertas sem login
  (`/termos` e `/privacidade`), ligadas no rodapé do site.
- **Prova do corte.** O aviso, o recebimento, o aceite e a auditoria se provam
  na instalação; o corte de quem não aceita, que só ocorre em 01/12/2026, se
  prova em teste com relógio simulado e numa instalação local com uma versão
  de data anterior (evidência).

## Decisão de 02/11/2026

O mantenedor retirou a importação de lotes NFS-e ABRASF (#142) e pediu a
versão 1.1 na hora. Ela muda só a seção 1: a importação passa a ser só de
NF-e modelo 55, e as NFS-e ABRASF já importadas continuam para leitura,
download e exportação
([IMPORTS.md](../plataforma/IMPORTS.md#lotes-nfs-e-abrasf-retirados)). A
publicação segue a seção 11: aviso por e-mail e no console, e 30 dias para o
aceite, até 02/12/2026.

## Decisão de 03/11/2026

O dono aprovou em 03/11/2026, sem revisão jurídica, o texto da versão 1.2:
o primeiro parágrafo da seção 5 e a seção 5A inteira. O resto do texto é o
da 1.1. A fonte é a [ADR 0012](../adr/0012-periodo-por-aniversario.md), que
leva toda assinatura paga e as cotas dela ao aniversário da contratação e
pedia uma versão nova dos termos
([Consequências](../adr/0012-periodo-por-aniversario.md#consequências)).

- **Seção 5, primeiro parágrafo.** As cotas do Gratuito seguem o mês civil
  UTC; as dos planos pagos, o mês da assinatura.
- **Seção 5A.** Os planos pagos são só por cartão, pela Stripe; o Pix
  assistido está desligado desde 03/11/2026, e a escolha do meio de pagamento
  sai. Cada mês da assinatura vai da data e hora da contratação ao mesmo dia
  e hora do mês seguinte, no horário UTC, com o ajuste ao último dia num mês
  mais curto. O mensal e o anual são cobrados na contratação e renovam no
  aniversário; o anual deixa de esperar o dia 1 seguinte, e a contratação
  recusada antes do início sai. O upgrade não muda a data de renovação. Na
  rescisão do anual fora dos 7 dias, os meses contados e o acesso seguem o
  mês da assinatura, com os mesmos valores. A falha de pagamento, quitada no
  primeiro mês da assinatura do novo período, devolve o plano até o fim desse
  período sem mudar a data de renovação.

A versão 1.2 entrou no console em 04/11/2026, com o aviso e os 30 dias da
seção 11: as organizações aceitam até 04/12/2026.

## Decisão de 04/11/2026

Na #108, o mantenedor decidiu que uma NF-e importada no Sandbox com `tpAmb`
1 no XML conta como Produção para a guarda, e a plataforma passou a guardá-la
([RETENTION.md](../plataforma/RETENTION.md#organização-sem-produção-decidido-em-27102026)).
A versão 1.2 ainda dizia que o Sandbox não tem efeito fiscal; a #169 pede a
versão 1.3, que muda só isto:

- **Seção 2.** O Sandbox tira o efeito fiscal da emissão de NFS-e, que é
  simulada, não da NF-e importada, que não perde a validade que tiver.
- **Seção 9, primeiro parágrafo.** Uma nota recebida conta como dado de
  Produção, mesmo guardada no Sandbox, salvo quando o XML a declara emitida
  em homologação.
- **Seção 9, "Organização só com Sandbox".** O mesmo critério; o texto diz
  que nenhum documento da organização tem validade fiscal.
- **Cláusula de operadora, item 11.** Remete ao critério da seção 9.

A publicação segue a seção 11: aviso por e-mail e no console, e 30 dias para
o aceite, até 05/12/2026.

## Decisão de 09/12/2026

O dono decidiu na [#492](https://github.com/freecorps/freecorpsNFE/issues/492)
que a Freecorps guarda os documentos fiscais só enquanto a organização está
ativa ([ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md)), e aprovou na
PR da [#495](https://github.com/freecorps/freecorpsNFE/issues/495), sem
revisão jurídica, o texto da versão 1.5. O resto do texto é o da 1.4.

- **Seção 4.** A guarda exigida por lei é obrigação do emitente e do
  destinatário, "pelo prazo da legislação aplicável", com o CTN, art. 173,
  como exemplo (ADR 0014, §6). O texto não fixa os 11 anos citados para o
  Ajuste SINIEF 2/2025.
- **Seção 5A, falha de pagamento.** Sem carência: bloqueio de entradas e
  operações novas no vencimento, leitura e exportação até o 70º dia, aviso no
  vencimento e antes do fim do prazo, e encerramento no 70º dia (ADR 0014,
  §2). O pagamento recuperado até o 70º dia reabre o uso sem mudar a data
  de renovação, e depois do cancelamento pela Stripe a contratação de um
  plano no console até o 70º dia também reabre.
- **Seção 8.** A suspensão não conta prazo de apagamento, e a falta de
  pagamento não é suspensão.
- **Seção 9.** XML e PDF guardados por 5 anos da emissão enquanto a
  organização está ativa (ADR 0014, §1); o encerramento apaga os documentos
  fiscais ao fim da janela de exportação, e a Freecorps guarda só o que é
  dela (§4); o encerramento por falta de pagamento passa ao 70º dia; o
  Gratuito parado por 12 meses recebe aviso, tem 60 dias contados do aviso e
  é encerrado (§3), salvo a organização só com Sandbox, que segue a regra
  própria de 90 dias; sai o arquivamento com custódia fria da ADR 0009. A
  organização só com Sandbox continua como estava, com a definição de dado de
  Produção que antes ficava no primeiro parágrafo.
- **Cláusula de operadora, itens 1 e 11.** Sai a guarda em favor do cliente
  depois do encerramento e o pedido de apagamento antecipado, que perdeu o
  objeto.

A regra vale também para quem encerrou sob a D01 (ADR 0014, §5); o expurgo
dessas organizações espera o "vai" do dono
([#499](https://github.com/freecorps/freecorpsNFE/issues/499);
[runbook](../operacao/expurgo-encerrados.md)). A publicação
segue a seção 11: aviso por e-mail e no console, e 30 dias para o aceite, até
08/01/2027.

## Versão 1.6, de 11/12/2026

A [#703](https://github.com/freecorps/freecorpsNFE/issues/703) mostrou que a
1.5 descreve um serviço menor do que o de hoje. A 1.6 corrige a descrição sem
mudar prazos, preços, guarda nem cobrança; o texto segue para aprovação do
dono na PR, sem revisão jurídica. Cada mudança e a fonte que a sustenta:

| Onde                                | Mudança                                                                                                                  | Fonte                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Título e seção 1                    | Nome comercial Freecorps Fiscal                                                                                          | [ARQUITETURA.md](../ARQUITETURA.md), "Marca e distribuição", decisão de 18/10/2026                                                                             |
| Seção 1, importação                 | NFC-e 65, CT-e 57 e CT-e OS 67, além da NF-e 55                                                                          | `documentModel` em `packages/contracts/src/external.ts` (#540, #560)                                                                                           |
| Seção 1, emissão                    | Sandbox sem validade fiscal; Produção pela Sefin Nacional, com validade, para a empresa que libera no console            | [ISSUANCE.md](../plataforma/ISSUANCE.md#ambientes-e-transporte), `PRODUCTION_ORIGINS` em `issuanceWorker.ts`, ADR 0013 e os termos `emissao-fiscal-2026-12-06` |
| Seção 1, fora do serviço            | Sai "emissão de nota com validade fiscal"; entram NF-e, NFC-e e CT-e e a escolha de alíquotas e classificação            | A emissão usa os dados que a empresa informa ([ISSUANCE.md](../plataforma/ISSUANCE.md#issuanceinput)); a captura é só da distribuição de NF-e                  |
| Seção 2                             | Produção também para a empresa que liberou a emissão real                                                                | `requireProductionGate` em `issuance.ts` e `environmentIsolation.test.ts`                                                                                      |
| Seção 4                             | Emitir só por empresa representada; conferir os dados da NFS-e antes de emitir                                           | Termos da emissão, segundo parágrafo                                                                                                                           |
| Seção 4, segurança                  | Canal `seguranca@nfe.freecorps.com.br`                                                                                   | `apps/console/public/.well-known/security.txt` e [SECURITY.md](../../SECURITY.md)                                                                              |
| Seção 5A                            | "Upgrade" e "Downgrade" viram "Mudança para um plano maior" e "menor"                                                    | Só redação                                                                                                                                                     |
| Seções 6 e 10                       | O fisco na emissão; a Sefin Nacional e os dados das notas pedidas pelo cliente                                           | [ISSUANCE.md](../plataforma/ISSUANCE.md#transmissão-e-reconciliação)                                                                                           |
| Seção 8                             | Suspensão da emissão real; ela para também cancelamento e novas tentativas                                               | `emergency_withdraw` em [ISSUANCE.md](../plataforma/ISSUANCE.md#liberação-da-emissão-real)                                                                     |
| Cláusula, itens 1 a 4               | Emissão e cancelamento a pedido do cliente; DPS e DANFSe; os modelos novos; o fisco como autoridade                      | [ISSUANCE.md](../plataforma/ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria)                                                                           |
| Seções 1 e 4, cláusula, itens 3 e 4 | Conexão Stripe: emissão automática a cada pagamento avisado, configurações a conferir e os dados dos clientes do cliente | [STRIPE.md](../plataforma/STRIPE.md) e `stripeEvents.taker` em `platform/convex/lib/stripeSchema.ts`                                                           |
| Cláusula, item 12, e anexo          | Auditoria da emissão; parada geral da emissão; verificação em duas etapas opcional                                       | `issuanceEvents`, `FNFE_ISSUANCE_FISCAL` e o plugin `twoFactor` em `platform/convex/auth.ts`                                                                   |

A emissão de NFS-e é medida (`issuances`) sem cota de plano, e a seção 5
continua sem citá-la entre as cotas. A publicação segue a seção 11: o aviso
por e-mail sai na publicação, e as organizações que já existiam têm até
10/01/2027, meia-noite de Brasília, para aceitar, inclusive as que ainda não
tinham aceitado a 1.5. Os prazos que a 1.5 trouxe continuam contados de
08/01/2027 (`DELINQUENCY_EFFECTIVE_AT` e `FREE_IDLE_FROM`): a 1.6 repete
essas regras sem mudá-las.

## Versão 1.7, de 12/12/2026

A [#708](https://github.com/freecorps/freecorpsNFE/issues/708) trocou o plano
de entrada: o dono decidiu em 11/12/2026 que o antigo Gratuito vira o plano
Sandbox, a R$ 0 e só para teste, e que a Produção passa a pedir um plano pago,
a partir do Essencial, de R$ 50 por mês no cartão (PR
[#721](https://github.com/freecorps/freecorpsNFE/pull/721)). A 1.6 ainda
falava do Gratuito nas seções 5 e 9. A 1.7 muda só isso; o texto segue para
aprovação do dono na PR, sem revisão jurídica
([#719](https://github.com/freecorps/freecorpsNFE/issues/719)). Cada mudança
e a fonte que a sustenta:

| Onde                           | Mudança                                                                                                                                          | Fonte                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seção 5, primeiro parágrafo    | O plano Sandbox no lugar do Gratuito; os planos pagos começam no Essencial; o mês civil UTC vale para o Sandbox                                  | `PLATFORM_PLANS` em `platform/convex/lib/planCatalog.ts` (`free` com o nome Sandbox, `essential` pago) e [ADR 0012](../adr/0012-periodo-por-aniversario.md)     |
| Seção 5, parágrafo novo        | O Sandbox não tem custo e não admite importação, captura nem emissão novas em Produção; para isso, plano pago ou atribuído que inclua a Produção | `notes: 0` do Sandbox, `requireNotes`, `capturePlanMissing` e `requireProductionPlan` em `platform/convex/lib/usageCore.ts`; [USAGE.md](../plataforma/USAGE.md) |
| Seção 5, medição               | A captura sem plano pede plano com cotas que incluam a Produção, não mais "inclusive o Gratuito"                                                 | `capturePlanMissing`, que recusa também o Sandbox                                                                                                               |
| Seção 5, prazo e multiplicação | "Sem prazo de teste" e a proibição de multiplicar o plano gratuito passam ao Sandbox                                                             | Decisão da #708: o Sandbox fica sem custo e sem vencimento                                                                                                      |
| Seção 9, guarda                | A guarda com a conta ativa cita o plano Sandbox no lugar do Gratuito                                                                             | [ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md), §1                                                                                                      |
| Seção 9, inatividade           | O encerramento por 12 meses sem atividade vale para a organização com dados de Produção no plano Sandbox ou sem plano                            | `refusal` do tipo `free_idle` em `platform/convex/sandboxClosure.ts` e [Gratuito parado](../plataforma/ORGANIZATIONS.md#gratuito-parado)                        |

O preço do Essencial fica fora do texto, como o dos outros planos: vale o que
o console mostra na contratação (seção 5). A seção 5A não muda: o Essencial
segue as regras dos planos pagos, e o anual dele ainda não está à venda
([BILLING.md](../plataforma/BILLING.md)). Uma linha de plano gravada antes da #708 mantém os
limites da ativação ([USAGE.md](../plataforma/USAGE.md)); a única
organização no antigo Gratuito com Produção é a da própria Freecorps.

A 1.7 descreve o catálogo da #721: a PR dos termos só é mergeada depois dela,
no dia em que entra no console, porque `since` conta os 30 dias. A publicação
segue a seção 11: o aviso por e-mail sai na publicação, e as organizações que
já existiam têm até 11/01/2027, meia-noite de Brasília, para aceitar,
inclusive as que ainda não tinham aceitado a 1.6. Os prazos que a 1.5 trouxe
continuam contados de 08/01/2027 (`DELINQUENCY_EFFECTIVE_AT` e
`FREE_IDLE_FROM`).

## Versão 1.8, de 13/12/2026

A PR [#724](https://github.com/freecorps/freecorpsNFE/pull/724) pôs à venda o
Essencial anual e deixou o anual subir para qualquer plano anual maior, mais
de uma vez no mesmo período. A 1.7 só descrevia a subida do Intermediário
para o Grande, e o arrependimento devolvia "o período e a renovação ao
Intermediário", errado para quem saiu do Essencial. A 1.8 também aplica aos
termos a troca de nomes da
[#736](https://github.com/freecorps/freecorpsNFE/issues/736): a pessoa lê
"painel", e "projeto" nomeia a dona das chaves. O texto segue para aprovação
do dono na PR, sem revisão jurídica. Cada mudança e a fonte que a sustenta:

| Onde                                  | Mudança                                                                                                                                                                                                                              | Fonte                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Seção 5A, mudança para um plano maior | O anual sobe para qualquer anual maior (Essencial para Intermediário ou Grande; Intermediário para Grande), pela diferença dos anuais a partir do plano do mês em curso, mais de uma vez                                             | `termUpgradeCents` e `upgradeTerm`; [Upgrade do anual](../plataforma/BILLING.md#upgrade-do-anual)                       |
| Seção 5A, arrependimento              | Cada mudança desfeita em 7 dias volta ao plano anterior a ela, da última para a primeira, cada uma no próprio prazo; a renovação volta junto só se ainda não foi cobrada (`undoTermUpgrade` só troca o preço com `endsAt` no futuro) | `plans:undoTermUpgrade`; [Rescisão do anual](../plataforma/BILLING.md#rescisão-do-anual)                                |
| Seção 5A, reembolso depois dos 7 dias | Antes da conta dos meses usados, voltam inteiras as mudanças ainda nos 7 dias, da última para a primeira; a mais recente fora do prazo não volta, e as devolvidas saem do total (`rescindOne` em `platform/convex/lib/planCore.ts`)  | `termRescission` em `platform/convex/lib/planTerms.ts`; [Rescisão do anual](../plataforma/BILLING.md#rescisão-do-anual) |
| Todo o texto                          | "Painel" no lugar de "console"                                                                                                                                                                                                       | [#672](https://github.com/freecorps/freecorpsNFE/issues/672) e #736                                                     |
| Seção 9 e item 11 da cláusula         | O encerramento desativa os projetos, os webhooks e as conexões Stripe e revoga as chaves; "projetos" no lugar de "integrações" na lista do que é apagado                                                                             | `organizationClosure.revoke` em `platform/convex/organizationClosure.ts`                                                |
| Item 5 da cláusula e anexo técnico    | "Painel de administração do Convex" no lugar de "painel do deployment", para não confundir com o painel do cliente                                                                                                                   | Item 7 da cláusula, que já nomeia o Convex                                                                              |

A soma de duas subidas no mesmo mês "não passa" da subida direta, em vez de "é igual": cada cobrança arredonda para baixo, e só com os preços atuais a soma bate ao centavo.

O prazo de 7 dias é conferido quando a equipe desfaz a mudança ou rescinde (`withinWithdrawal` com o instante da ação), não quando o cliente pede; a 1.8 não muda isso, que vale desde a 1.0 também para a cobrança anual.

Os preços continuam fora do texto, salvo o exemplo do Intermediário que já
estava na 1.7: vale o que o painel mostra na contratação (seção 5). A 1.8
precisa entrar no console no dia de `since`, porque ele conta os 30 dias da
seção 11: se a PR for mergeada em outro dia, o arquivo, a versão e as datas
mudam para o dia da publicação. As organizações que já existiam têm até
12/01/2027, meia-noite de Brasília, para aceitar, inclusive as que ainda não
tinham aceitado a 1.7. Os prazos que a 1.5 trouxe continuam contados de
08/01/2027 (`DELINQUENCY_EFFECTIVE_AT` e `FREE_IDLE_FROM`).

A política de privacidade recebe a mesma troca de nomes na 1.4, publicada
junto, de 13/12/2026, sem mudar o tratamento
([versão 1.4](PRIVACY-DRAFT.md#versão-14-de-13122026)). O dono decidiu em
12/12/2026 publicar a troca agora, e não esperar outro motivo, como a #736
previa; a #774, que trazia a 5A, foi juntada a esta PR (#756).
