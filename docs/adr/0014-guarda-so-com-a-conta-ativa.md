# Guarda só com a conta ativa

Data: 09/12/2026 · Status: **Aceita** pelo dono do projeto em 09/12/2026, na
[#492](https://github.com/freecorps/freecorpsNFE/issues/492), com as respostas
registradas nos comentários da issue.

Substitui:

- na [ADR 0009](0009-custodia-fria-de-organizacoes-abertas.md), a custódia fria
  de organizações abertas e o financiamento pelo aporte (§8);
- na [ADR 0010](0010-guarda-em-camadas-e-custo-dos-planos.md), a pendência 9
  (aporte de custódia);
- em [RETENTION.md](../plataforma/RETENTION.md#guarda-após-o-encerramento-d01),
  a guarda dos documentos fiscais depois do encerramento (D01).

A camada fria por idade da nota, da ADR 0010, continua valendo para
organizações ativas.

Esta ADR registra a decisão. O código e os termos vêm nas sub-issues da #492.
Já saíram os [termos de uso 1.5](../termos/arquivo/termos-de-uso-2026-12-09.md)
(#495), os planos sem aporte na fase widen (#496), a seção 3 e o encerramento
sem guarda da seção 4 para o Gratuito parado
([#498](https://github.com/freecorps/freecorpsNFE/issues/498),
[ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#gratuito-parado)) e a
inadimplência da seção 2, com o encerramento sem guarda no 70º dia (#497).
Até cada outra ser publicada, valem o código e os documentos como estão.

## Contexto

Pela D01 de 07/10/2026, a Freecorps guarda os documentos fiscais de uma
organização encerrada até 31/12 do quinto ano seguinte, em favor do cliente.
Os termos 1.4 prometem essa guarda na §9. A ADR 0009 estendeu a guarda às
organizações abertas e paradas, com um pacote cifrado no R2. A ADR 0009 §8
financia esse pacote com um aporte que cada plano reserva na entrada: R$ 60 no
Gratuito, R$ 108 no Intermediário e R$ 280 no Grande (`custodyCents` em
`platform/convex/lib/planCatalog.ts`).

O aporte não fecha a conta. A própria ADR 0009 §8 aponta três lacunas sem
solução:

- o déficit da janela sem receita do plano pago;
- as organizações que só usaram Sandbox, que ficam quentes sem prazo;
- as linhas `closure` e `commercial` que nunca foram medidas.

O aporte também prende o catálogo: cada admissão consome um orçamento de
custódia que a Freecorps precisa separar antes de vender.

O mercado não guarda depois do fim da conta. Os termos da Focus NFe guardam
por 5 anos enquanto o serviço está ativo. Com mais de 10 dias sem pagamento, o
uso é revogado, e o cliente tem mais 60 dias para receber os XMLs. A obrigação
legal de guarda é do emitente e do destinatário (CTN, art. 173). Contratar um
serviço não a transfere.

## Decisão

### 1. Guarda enquanto a conta está ativa

XML e PDF das notas ficam guardados por 5 anos, contados da emissão, enquanto
a organização estiver ativa. Ativa quer dizer no Gratuito ou num plano pago em
dia.

A camada quente e a fria da ADR 0010 continuam como estão: a nota fria de uma
organização ativa segue acessível.

### 2. Inadimplência: bloqueio no vencimento e 70 dias para exportar

Não há carência, como já era desde 28/10/2026
([BILLING.md](../plataforma/BILLING.md#políticas-decididas-em-28102026)).
Contando do vencimento do período pago sem pagamento:

| Momento      | O que acontece                                                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vencimento   | Entradas e operações novas são bloqueadas. Leitura e exportação continuam. Aviso por e-mail.                                                                                      |
| Até o dia 70 | Pagamento recuperado reabre o uso. Aviso antes do fim do prazo. As tentativas do Smart Retries cabem nessa janela ([#497](https://github.com/freecorps/freecorpsNFE/issues/497)). |
| Dia 70       | A organização é encerrada pelo caminho da seção 4.                                                                                                                                |

O prazo final segue a prática de mercado: 10 dias sem pagamento mais 60 dias
para baixar os XMLs. O dono escolheu bloquear já no vencimento, sem esperar os
10 dias, e manteve o fim no dia 70. Por isso a janela de exportação na
inadimplência é de 70 dias, contados do vencimento.

### 3. Gratuito parado

O Gratuito não fica inadimplente. Um Gratuito sem atividade por 12 meses
recebe aviso. Sem resposta, ele segue para os 60 dias de exportação e para o
encerramento da seção 4. Atividade cancela o aviso.

Isso substitui a elegibilidade de organização aberta da ADR 0009 §1. Nenhuma
organização aberta vai mais para o pacote frio da ADR 0009.

### 4. Encerramento sem guarda dos documentos fiscais

Documentos fiscais e cadastros são apagados ao fim da janela de exportação.
No encerramento pedido pelo Proprietário, a janela continua sendo de 30 dias.
Na inadimplência, a janela são os 70 dias da seção 2; no Gratuito parado, os
60 dias da seção 3. O encerramento no fim delas já apaga, sem nova janela.

A Freecorps guarda só o que é obrigação ou defesa dela:

- registros comerciais e de cobrança;
- a classe `decision`;
- os registros de acesso;
- os pedidos de titulares;

todos com os prazos de [RETENTION.md](../plataforma/RETENTION.md). Uma
fiscalização, um processo ou um pedido formal de autoridade continua
suspendendo o expurgo, como hoje.

### 5. A regra vale também para quem já encerrou

O dono decidiu aplicar a seção 4 também às organizações encerradas antes dos
termos novos, que hoje estão sob a guarda D01.

Isso contraria a promessa dos termos 1.4, §9, feita a quem encerrou na
vigência deles. O expurgo dessas organizações é efeito de produção, roda
depois da vigência dos termos novos e só com o "vai" do dono
([#499](https://github.com/freecorps/freecorpsNFE/issues/499)).

### 6. A obrigação legal é do cliente

Os termos dizem que a guarda é obrigação do emitente e do destinatário "pelo
prazo da legislação aplicável", com o CTN, art. 173, como exemplo. O texto não
fixa o prazo de 11 anos citado para o Ajuste SINIEF 2/2025, que ainda depende
do contador e pesa sobre o cliente, não sobre a Freecorps.

### 7. Sem aporte por organização

Sai a reserva de custódia que cada plano faz na entrada. `custodyCents` deixa
de ser reservado, orçado e cobrado na reativação (`allocateOffer`,
`configure` e `resumeArchived`). Os recibos já emitidos conservam o valor como
histórico, num campo opcional. O Gratuito continua gratuito e subsidiado.

### 8. Termos de uso 1.5

Uma versão nova dos termos traz as seções 1 a 6. O dono aprova o texto na PR,
sem revisão jurídica à parte. Para as organizações que já existem, a vigência
começa 30 dias depois da publicação, com o aviso por e-mail e no console da
§11 dos termos ([#495](https://github.com/freecorps/freecorpsNFE/issues/495)).

### 9. Ordem com a #35

Esta mudança fecha antes de o catálogo ser ligado na
[#35](https://github.com/freecorps/freecorpsNFE/issues/35). Sem o aporte,
ligar o catálogo pede quatro valores: o estoque de arquivos, o estoque de
banco, o subsídio mensal do Gratuito e a janela de admissão.

## Consequências

- O custo da Freecorps deixa de crescer com organizações paradas ou
  encerradas. As lacunas da ADR 0009 §8 deixam de existir: a janela sem
  receita do pago, o Sandbox quente sem prazo e as linhas não medidas.
- O cliente perde a guarda depois do fim da conta. A tela de encerramento,
  os avisos e os termos precisam deixar claro que exportar é responsabilidade
  dele.
- O arquivo econômico e a custódia fria (`coldArchive.ts`,
  `archiveNotice.ts`, `coldArchiveRehydration*`) perdem a função de guarda
  depois do encerramento e de organização aberta parada. Na
  [#498](https://github.com/freecorps/freecorpsNFE/issues/498), saiu o
  aviso de arquivamento de organização aberta, e o arquivo passou a recusá-la;
  ficaram, sem caminho novo que os alcance, a custódia e a reidratação de um
  run aberto antigo, que nunca existiu no hospedado
  ([arquivo econômico](../operacao/arquivo-economico.md)).
- Aplicar a regra a quem já encerrou é risco jurídico aceito pelo dono
  (seção 5).

## Entrega

| Sub-issue                                                    | O que entrega                            | Depois de |
| ------------------------------------------------------------ | ---------------------------------------- | --------- |
| [#494](https://github.com/freecorps/freecorpsNFE/issues/494) | Esta ADR e os documentos que a citam     | —         |
| [#495](https://github.com/freecorps/freecorpsNFE/issues/495) | Termos de uso 1.5                        | #494      |
| [#496](https://github.com/freecorps/freecorpsNFE/issues/496) | Planos sem aporte, fase widen            | #494      |
| [#497](https://github.com/freecorps/freecorpsNFE/issues/497) | Inadimplência e 70 dias de exportação    | #495      |
| [#498](https://github.com/freecorps/freecorpsNFE/issues/498) | Gratuito parado                          | #495      |
| [#499](https://github.com/freecorps/freecorpsNFE/issues/499) | Expurgo dos encerrados sob a D01         | #497      |
| [#500](https://github.com/freecorps/freecorpsNFE/issues/500) | Migração e fase narrow de `custodyCents` | #496      |
| [#501](https://github.com/freecorps/freecorpsNFE/issues/501) | `PLATFORM-COSTS.md` sem o aporte         | #496      |

## Alternativas recusadas pelo dono

- Manter a D01 só para quem encerrou antes dos termos novos.
- Guardar sem acesso até o fim do prazo legal depois do encerramento.
- Carência de 10 dias antes do bloqueio.
- Manter a custódia fria da ADR 0009 para o Gratuito parado, paga pela
  Freecorps, ou guardar o Gratuito parado sem prazo.

## Emenda de 11/12/2026 (#708)

Decidida pelo dono do projeto em 11/12/2026. O texto acima fica como foi
decidido, e o que a emenda não cita continua valendo.

- O plano que as seções 3 e 7 chamam de Gratuito é, desde a #708, o **Sandbox**
  (chave interna `free`, R$ 0, sem Produção, subsidiado), e a entrada em
  Produção é o **Essencial**, de R$ 50,00 por mês, plano pago.
- A seção 3 (Gratuito parado) segue valendo, com o mesmo aviso (`free_idle`),
  os mesmos 12 meses sem atividade e a janela de 60 dias, para a organização
  sem plano pago com dados de Produção, como as que ficaram no antigo
  Gratuito. O texto do e-mail do aviso diz "sem plano pago".
- O Essencial é plano pago: segue a inadimplência da seção 2 (bloqueio no
  vencimento e encerramento no 70º dia), e a Freecorps não o encerra por conta
  própria enquanto estiver em vigor. A cobrança fica em
  [BILLING.md](../plataforma/BILLING.md).
