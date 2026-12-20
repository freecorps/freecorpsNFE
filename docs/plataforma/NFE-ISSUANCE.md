# Emissão de NF-e 55

A plataforma emite NF-e modelo 55 só no `sandbox`, sem validade fiscal: com o
autorizador simulado (#593, fatia 3 da
[ADR 0016](../adr/0016-primeira-emissao-nfe-55.md)) ou, para as empresas que o
deployment lista, na homologação da SEFAZ da UF do emitente, `tpAmb` 2 (#594,
fatia 4; [Homologação da SEFAZ](#homologação-da-sefaz)). O núcleo puro da
fatia 2 (#592) fica em `@freecorps/fiscal-nfe/issuance`: pedido conferido,
`NFe` 4.00 montado, chave de acesso, assinatura e a mesma validação da
importação antes de qualquer envio. O cancelamento e a inutilização (#595)
saem pelo autorizador que decidiu a emissão, o simulado ou a homologação da
SEFAZ ([Cancelamento e inutilização](#cancelamento-e-inutilização)).

## Versões conferidas em 18/12/2026

A ADR 0016 deixou para esta fatia a conferência do MOC e das NTs no
[Portal da NF-e](https://www.nfe.fazenda.gov.br/portal/). Lidas em 18/12/2026:

| Documento                                 | Versão vigente                                    | Efeito na montagem                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MOC, Anexo I (leiaute e regras)           | 7.0                                               | Regras de chave, `cNF` (897), nome do destinatário em homologação (598), totais (531 a 610) e a tolerância de R$ 0,01 nas multiplicações                                                                  |
| NT 2025.002 (RTC)                         | v1.61, 09/12/2026                                 | Grupo `IBSCBS` e `IBSCBSTot` como a importação os lê. `vItem` e `vNFTot` passam a ser exigidos em 29/03/2027 (homologação) e 26/04/2027 (produção): ficam fora da montagem até lá                         |
| NT 2026.004 (CNPJ alfanumérico)           | v1.01, 08/06/2026                                 | Nenhum: `accessKeyDigit` já segue o cálculo, e o teste emite com o CNPJ alfanumérico do manual da RFB                                                                                                     |
| NT 2026.007 (contribuintes só de IBS/CBS) | v1.11, 30/10/2026                                 | Nenhum: trata de quem não é contribuinte do ICMS, fora do CRT 3                                                                                                                                           |
| Esquemas XML                              | PL 010i v1.02, 07/12/2026 (e PL 010h, 13/11/2026) | A montagem valida pelo PL 010g fixado, como a importação. O 010h e o 010i só acrescentam elementos opcionais fora do recorte; o XML do corpus também passou no XSD do 010i, conferido fora do repositório |

Nenhuma divergência muda o recorte da ADR 0016. Trazer o PL 010i ao catálogo
é decisão de [NFE-SCHEMAS.md](NFE-SCHEMAS.md), porque muda também a validação
da importação.

## Pedido e numeração

O pedido (`NfeIssueRequest`) é o que o integrador informa; a numeração
(`NfeAssignment`: ambiente, série, número, `cNF`, instante e `verProc`) é da
plataforma. `checkNfeRequest` confere só o pedido, para rodar antes de reservar
número; `buildNfe` confere os dois. A mesma entrada dá os mesmos bytes, mas a
plataforma guarda o XML assinado e nunca remonta o de um número reservado
(ADR 0016, §4).

`dhEmi` sai em hora de Brasília (`-03:00` fixo), e o ano e mês da chave saem
dele: um instante de 01/12 às 02h30 UTC é 30/11 na chave. Em homologação, o
`tpAmb` é 2 e o nome do destinatário é trocado pelo literal da regra 598; o
pedido não precisa saber disso. O núcleo também monta `tpAmb` 1: quem recusa
a produção nesta entrega é a plataforma (ADR 0016, §7), antes de chamá-lo.

## Grupos aceitos

O conjunto fechado do CRT 3 nesta entrega (`ACCEPTED` no código). Grupo fora
dele é recusado com `NFE_ISSUE_GROUP_UNSUPPORTED`; operação fora do recorte,
com `NFE_ISSUE_OPERATION_UNSUPPORTED`.

| Grupo         | Aceito                                                                               | Fica de fora                                                                 |
| ------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| ICMS          | `ICMS00` e `ICMS20` com `modBC` 3; `ICMS40` com CST 40 e 41                          | ST (10, 30, 60, 70), suspensão (50), diferimento (51), 90, FCP e desoneração |
| PIS e COFINS  | Alíquota (CST 01, 02) e não tributado (04, 06, 07, 08, 09)                           | ST (05), por quantidade, `Outr` (49 a 99)                                    |
| IBS e CBS     | CST 000, `cClassTrib` 000001, sem diferimento, devolução nem redução                 | Os demais CST e classificações                                               |
| IPI e II      | —                                                                                    | Os grupos inteiros; `vIPI` e `vII` saem zerados                              |
| Transporte    | `modFrete` 0 (por conta do emitente) e 9 (sem frete), sem transportadora nem volumes | Frete do destinatário e de terceiros                                         |
| Pagamento     | `tPag` 01, 02, 05, 15 e 16, soma igual a `vNF`                                       | Cartão e PIX (pedem o grupo `card`), 90, 99 e troco                          |
| Intermediador | `indIntermed` 0                                                                      | `infIntermed`                                                                |

## Coerência

Nada é calculado: o pedido traz cada valor e os totais, e a conferência só os
compara, com os helpers decimais de `fiscal-core`.

- **Multiplicações** (`vProd` contra `qCom × vUnCom`, `vICMS`, `vPIS`,
  `vCOFINS`, `vIBSUF`, `vIBSMun` e `vCBS` contra base × alíquota): produto
  arredondado a duas casas, com tolerância de R$ 0,01 para mais ou para menos,
  como pedem o MOC (nota \*4) e a NT 2025.002. Fora dela:
  `NFE_ISSUE_ITEM_TOTAL_MISMATCH` ou `NFE_ISSUE_TAX_AMOUNT_MISMATCH`.
- **Somas** (`vIBS` do item; cada campo do `ICMSTot` e do `IBSCBSTot`; `vNF`;
  pagamentos): exatas, sem tolerância, como as regras de totais.
  `vNF = vProd − vDesc + vFrete + vSeg + vOutro`, porque o recorte não tem ST,
  IPI, II nem serviço.
- A base do IBS/CBS não é comparada com o `vProd`: a NT 2026.008 retirou a
  regra UB16-10.

A recusa é um `NfeError` com `code` e `field` (o caminho no pedido, como
`items[0].icms.amount`). Os códigos são `NFE_ISSUE_*`; os de forma são
`NFE_ISSUE_FIELD_INVALID`, `NFE_ISSUE_VALUE_INVALID` e
`NFE_ISSUE_TEXT_INVALID` (texto fora do Latin-1 ou com espaço nas pontas, que
o `TString` do XSD recusaria).

## Assinatura e validação

`signNfe` assina o `infNFe` com o perfil que `verifyNfeSignature` aceita
(C14N, RSA-SHA1, SHA-1). `prepareNfe` monta, assina e passa o resultado por
`processNfe`: XSD, identidade da chave, assinatura e normalização têm de passar,
e o documento lido de volta tem de ter a chave, o emitente e o ambiente do
pedido; senão, `NFE_ISSUE_SELF_CHECK_FAILED` com a etapa. A assinatura é
conferida só contra o certificado embutido: cadeia ICP-Brasil e o CNPJ do A1
ficam com a plataforma (#593).

Assinatura válida, aceite local, autorização em homologação e autorização em
produção são provas diferentes (ADR 0016, §9). Esta fatia prova só as duas
primeiras, com corpus e certificado sintéticos (`packages/fiscal-nfe/issuance.test.ts`).

## Emissão no sandbox

Entradas: `POST /v1/nfe-issuances` (REST e `client.nfes` no SDK), leitura e
lista pela REST e pelo painel, em Emissões NF-e. O painel mostra o perfil, a
numeração e as emissões, mas não emite. Decisões que o código não mostra:

- **Escopos próprios.** `nfe:issue` emite e lê; `nfe:cancel` cancela,
  inutiliza e lê. `documents:issue` e `documents:cancel` são da NFS-e e não
  alcançam a NF-e: sem o escopo na concessão do projeto a empresa responde
  `NOT_FOUND`; com ele na concessão e fora da chave, `SCOPE_DENIED`. Membros
  seguem os papéis da NFS-e; perfil e número inicial, só Proprietário e
  Administrador.
- **Produção recusada antes de tudo.** `NFE_ISSUANCE_PRODUCTION_UNAVAILABLE`
  sai logo depois de identificar o chamador, antes de olhar a empresa, e o
  `environmentServed` não atende os escopos NF-e fora do sandbox. Nada aqui lê
  `FNFE_ISSUANCE_FISCAL` nem as liberações da NFS-e e da captura.
- **Idempotência pelo hash.** A operação guarda só o SHA-256 do pedido
  canônico, porque o pedido inteiro (até 256 KiB, 990 itens) passaria do
  limite de 32 KiB da operação; o pedido inteiro fica no snapshot da emissão.
  Mesma chave e mesmo corpo devolvem a mesma emissão; outro corpo,
  `IDEMPOTENCY_CONFLICT`.
- **Número nunca volta.** Pedido, empresa e perfil são conferidos antes de
  reservar; depois da reserva, rejeição e denegação mantêm o número. Só o
  número rejeitado se inutiliza; o denegado fica consumido pelo fisco. `nfeSequences` fica na cerca do arquivo
  econômico, como `dpsSequences`, e a empresa com emissão NF-e não pode ser
  excluída.
- **Bytes únicos.** O `NFe` assinado é guardado antes do primeiro envio e
  nunca remontado. Cada tentativa relê os bytes e confere o SHA-256; arquivo
  ausente ou alterado deixa a emissão reconciliando, sem envio. Com algo já
  enviado, a tentativa consulta pela chave primeiro, e só "não consta" libera
  o reenvio dos mesmos bytes. O protocolo só vale se a chave, o `tpAmb` e o
  `digVal` forem os do XML guardado.
- **Estado só depois da resposta persistida.** `authorized` e `denied` saem do
  checkpoint da operação, depois de `recordProtocol` gravar o `nfeProc`;
  `rejected`, da rejeição gravada sob o claim. A autorização vira original do
  acervo (`source: "issued-xml"`) e passa pelo mesmo processamento da
  importação: o documento tem a identidade de uma NF-e importada, e importar
  o mesmo `nfeProc` depois converge para ele. A denegação fica só entre os
  artefatos da emissão.
- **Ponto de troca do provedor.** `nfeTransportFor` escolhe o transporte no
  aceite, e o worker (`withAuthorizer`) escolhe o assinador e o autorizador
  pelo valor congelado: o simulado ou a homologação da SEFAZ, com o A1 do
  cofre. Um transporte desconhecido nunca sai para a rede.
- **Assinatura sintética.** No simulado, o `NFe` é assinado por uma chave
  autoassinada do processo, para que a importação confira a assinatura de
  verdade. Ela não identifica a empresa e nunca assina fora do simulado.

O autorizador simulado responde pelos marcadores em `additionalInfo`:
`[simular:rejeicao]`, `[simular:denegacao]`, `[simular:indisponivel]`,
`[simular:timeout]` (resposta perdida, achada pela consulta),
`[simular:perda]` (envio perdido, a consulta não acha e os mesmos bytes saem
de novo) e `[simular:duplicidade]` (a consulta atrasa, o reenvio recebe
duplicidade e a consulta seguinte acha a nota). Prova:
`platform/convex/nfeIssuance.test.ts`, com transporte simulado; nada disso
prova autorização no fisco.

## Homologação da SEFAZ

Só a homologação (`tpAmb` 2) de uma UF existe nesta entrega: a da SEFAZ-SP,
a do primeiro emitente. Endpoints, a única origem e a raiz TLS ficam na tabela
fixa de `packages/fiscal-nfe/src/issuance/authorities.ts`; nenhuma URL de
produção entra nela. Decisões que o código não mostra:

- **Gate próprio, só no deployment.** A empresa vai à homologação com
  `FNFE_NFE_SANDBOX_TRANSPORT=sefaz-homologacao` **e** o id dela em
  `FNFE_NFE_HOMOLOGATION_COMPANIES`, no perfil `PRODUCT_ENV=sandbox`. Uma das
  duas sozinha, outro valor ou lista malformada não lista ninguém, e toda
  empresa fica no simulado. As variáveis da NFS-e, da captura e
  `FNFE_ISSUANCE_FISCAL` não abrem a NF-e. Não há liberação pelo console nem
  por API key (ADR 0016, §7). Roteiro: [emissao-nfe-homologacao.md](../operacao/emissao-nfe-homologacao.md).
- **Três leituras do mesmo gate.** O aceite congela o transporte; o envio
  (`markSubmitted`) e o cofre (`nfeCertificateAllowed`) leem a lista de novo.
  Empresa retirada: nada sai, nem a consulta. O que nunca foi enviado é
  rejeitado; o que já foi enviado fica incerto e, esgotadas as tentativas,
  pausa até alguém retomar a reconciliação com a empresa de volta na lista. O simulado é sempre servido no sandbox,
  porque não sai da plataforma: incluir a empresa na lista não trava as
  emissões simuladas em andamento.
- **Recusa antes do número.** Com a homologação, UF sem autorizador responde
  `NFE_AUTHORIZER_UF_UNSUPPORTED` e empresa sem A1 ativo próprio,
  `CERTIFICATE_UNAVAILABLE`. O A1 é fixado na operação no aceite; o cofre o
  audita sob `nfe-transport`, separado da NFS-e e da captura.
- **Raiz TLS fixada.** O servidor da SEFAZ-SP apresenta cadeia ICP-Brasil
  (Raiz Brasileira v10), que o Node não traz. A raiz vai no `ca` da chamada; se
  o fisco trocar a cadeia, o status falha antes do envio e a emissão espera. O
  PEM fica em `platform/convex/lib/nfeIssuanceTrust.ts`, e a tabela do pacote
  só o nomeia: o pacote publicado recusa certificado embutido.
- **Ordem da tentativa e o lease.** Com algo já enviado: recibo guardado
  primeiro (enquanto o lote processa, a chave responde 217), depois a chave;
  recibo sem resposta ainda consulta a chave, mas só a nota achada decide, e a
  217 não libera reenvio com o lote em aberto. Antes de marcar um envio, o
  status precisa responder 107; fora disso, sem nada enviado, a emissão espera
  sem gastar tentativa, para uma manutenção longa da SEFAZ não esgotar a
  operação. Cada chamada termina antes do fim do lease de 60 s da operação,
  que não se renova, e o envio só sai se o seu limite inteiro ainda cabe nele:
  passado o lease, a decisão de uma resposta recebida não seria gravada e
  outro claim poderia consultar com o envio ainda no ar.
- **O que cada resposta decide.** Envio: `protNFe` 100/150 e denegação viram
  protocolo; 204 (duplicidade) vai à consulta; 539 (outra chave no mesmo
  número) e as demais rejeições são definitivas; 108, 109, 286, 656 e 999 esperam
  sem gastar a nota; 103 guarda o recibo. Consulta: só a 217 com o `chNFe`
  ecoado igual libera o reenvio dos mesmos bytes; nota cancelada (101, 151,
  155), 562, 613 e qualquer outra coisa ficam incertas, porque nada aqui
  cancela. Todo `protNFe` precisa ter a chave e o `tpAmb` 2 da emissão, e o
  aceito precisa repetir o `digVal` do XML guardado; o `nfeProc` leva os bytes
  do `protNFe` como o fisco os mandou.
- **Um runtime para os três.** A abertura do A1 e a chamada cortada no lease
  ficam em `platform/convex/lib/nfeSefazRuntime.ts`; a autorização, o
  cancelamento e a inutilização passam por ali, e uma correção nele vale
  para os três.

Prova: `packages/fiscal-nfe/issuance-sefaz.test.ts` (pedidos e leitura de cada
cStat) e `platform/convex/nfeIssuanceHomologation.test.ts` (gate, recusas
antes do número, autorização, resposta perdida, duplicidade, 539, reenvio só
depois da 217, recibo, serviço parado, empresa retirada e o cofre), com
transporte controlado e A1 sintético. Autorização real em homologação é outra
prova (ADR 0016, §9).

## Cancelamento e inutilização

Entradas: `POST /v1/nfe-issuances/{issuanceId}/cancellation` e
`.../voiding` (REST e `client.nfes.cancelIssuance` e `voidIssuance` no SDK,
escopo `nfe:cancel`), e no painel o detalhe da emissão e a lista de
inutilizações. Os dois pedidos criam uma operação, como a emissão, e passam
pelo mesmo ponto de troca: `withEventIo` escolhe o autorizador pelo
transporte congelado da emissão, o simulado ou a homologação da SEFAZ. Um
pedido cujo transporte o deployment não serve mais à empresa é recusado
(`NFE_EVENT_TRANSPORT_UNAVAILABLE`). Decisões que o código não mostra:

- **`nSeqEvento` é sempre 1.** A ADR 0016 (§6) diz que um novo pedido de
  cancelamento depois de uma rejeição "sai com a sequência seguinte do
  evento". O MOC (regra P15-10, rejeição 594) aceita só `nSeqEvento` 1 para o
  110111, então cada pedido assina um evento novo com a mesma sequência 1 e o
  mesmo `Id`. A `sequence` crescente fica no pedido guardado e na API, e o
  evento rejeitado nunca é reenviado.
- **Prazo de 24 horas** desde o `dhRecbto` da autorização, conferido no aceite
  (`NFE_CANCEL_DEADLINE_EXPIRED`) e de novo pelo autorizador simulado, que
  rejeita com 501 o evento que chega depois. Pedido aceito no prazo e enviado
  fora dele vira cancelamento rejeitado, e a nota continua autorizada.
- **Estado só depois do registro.** A emissão continua `authorized` até o
  `retEvento` 135 ou 155 ser gravado com o `procEventoNFe`; então vira
  `cancelled`, e o `procEventoNFe` passa pelo processamento da importação,
  que cancela o documento publicado. Com algo enviado, a tentativa consulta
  pela chave antes de reenviar e só aceita o evento cujo digest é o do XML
  guardado; 573 (duplicidade) sem o evento na consulta fica inconclusivo.
- **Inutilização só de número rejeitado.** Autorizado, denegado, cancelado,
  em processamento, já inutilizado ou nunca reservado é recusado; isso inclui
  a rejeição local depois da reserva, que não tem chave. A chave de API
  inutiliza só o número de uma emissão rejeitada do próprio projeto; a faixa
  (até 20 números) é do painel, com Proprietário ou Administrador, e pode
  cobrir emissões de vários projetos da empresa. Por isso a emissão lista e
  baixa os XML da inutilização só quando todos os números dela são do mesmo
  projeto; numa faixa entre projetos, cada emissão mostra só o estado e o
  protocolo, e a faixa, a justificativa e os hashes dos XML ficam na lista do
  painel, que ainda não baixa XML. Cada projeto recebe o webhook da sua
  emissão.
- **Reenvio da inutilização.** O `inutNFe` não tem consulta. O reenvio leva os
  mesmos bytes, e 563 com a faixa e o protocolo da primeira homologação
  conclui sem segundo efeito (`duplicate`). 241 e 256 (faixa já usada ou com
  outra inutilização) deixam a operação inconclusiva e o número retido, sem
  liberar a faixa. A rejeição libera os números para outro pedido.
- **XML guardados.** O evento assinado (`cancel-event`), o pedido de
  inutilização (`void-request`) e o `ProcInutNFe` (`void-proc`) ficam com a
  emissão, como os da autorização. O `procEventoNFe` vira original do acervo
  (`issued-xml`), como o `nfeProc`.

### Na homologação da SEFAZ

A emissão decidida na homologação cancela e inutiliza pela mesma
homologação, com o mesmo gate de três leituras da autorização. O que muda:

- **A1 fixado no aceite, cofre próprio.** O pedido exige o autorizador da UF
  do emitente (`NFE_AUTHORIZER_UF_UNSUPPORTED`) e o A1 ativo da empresa
  (`CERTIFICATE_UNAVAILABLE`) antes de criar a operação, e fixa o A1 nela. O
  cofre abre o A1 de `nfe.cancel` e `nfe.void` sob `nfe-transport` só para o
  pedido da própria operação, com todas as emissões cobertas na homologação
  e a faixa inteira ainda retida; sem esse ramo, a operação cairia na
  política da captura.
- **A consulta do cancelamento.** O `NFeConsultaProtocolo4` traz os
  `procEventoNFe` da chave. Um 110111 com o digest do evento guardado
  registra; o de outro digest fica `NFE_EVENT_MISMATCH`, sem reenvio. Só a
  nota ainda autorizada (100 ou 150) sem o evento é ausência; cancelada sem o
  evento, `retCancNFe` ou um elemento que a leitura não reconhece ficam
  incertos.
- **Rejeição depois de um envio incerto.** Rejeição do evento (ou do lote)
  num reenvio não prova que o primeiro envio falhou: a tentativa consulta a
  chave na hora e só rejeita se o evento não consta. Na inutilização, que não
  tem consulta, a rejeição de um reenvio deixa a faixa retida
  (`NFE_VOIDING_REJECTED_AFTER_RESEND`), como 241 e 256. 136 e serviço que não
  processou (108, 109, 286, 656, 999) não decidem nada.
- **Número ocupado.** A emissão rejeitada com 539 tem o número usado por
  outra NF-e no fisco: a inutilização é recusada no aceite.
- **Lease.** Antes de marcar o envio, a tentativa precisa de lease para o
  status, o envio e, num reenvio de cancelamento, a consulta que pode
  seguir; senão espera, como na autorização.

A operação incerta pausa depois das tentativas, com o número ou a nota
retidos; retomar reconsulta antes de qualquer reenvio. Uma ação para liberar
241, 256, `NFE_VOIDING_REJECTED_AFTER_RESEND` e `NFE_EVENT_MISMATCH` por
decisão do operador ainda não existe.

O autorizador simulado lê os marcadores na justificativa:
`[simular:rejeicao]`, `[simular:indisponivel]`, `[simular:timeout]` (resposta
perdida; no cancelamento a consulta acha o evento, na inutilização o reenvio
recebe 563) e `[simular:perda]` (envio perdido; os mesmos bytes saem de
novo). Prova: `platform/convex/nfeEvents.test.ts` e
`packages/fiscal-nfe/events.test.ts`, com transporte simulado, e
`platform/convex/nfeEventsHomologation.test.ts` e
`packages/fiscal-nfe/issuance-sefaz.test.ts`, com transporte controlado e A1
sintético; nada disso prova cancelamento ou inutilização no fisco
(ADR 0016, §9).
